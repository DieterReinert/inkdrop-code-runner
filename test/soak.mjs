import assert from 'node:assert/strict'
import { execFileSync, fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { compileFunction } from 'node:vm'
import { build } from 'esbuild'
import React from 'react'
import { create } from 'react-test-renderer'
import { sha256, variants } from '../scripts/distribution.mjs'

const duration = 30 * 60_000
const log = data => console.log(JSON.stringify(data))

// Supervise outside the process hosting React, so a stuck event loop cannot
// also disable the watchdog. The runtime children exit on their stdin EOF.
async function supervise(profile) {
  const archive = resolve(process.argv[2] ?? `dist/code-runner-${variants.legacy.version}.tgz`)
  const bytes = readFileSync(archive)
  execFileSync('tar', ['-xf', '-', '-C', profile], { input: bytes })
  log({ archive, sha256: sha256(bytes), node: process.version, platform: process.platform })
  const host = fork(fileURLToPath(import.meta.url), [], {
    cwd: profile, execArgv: ['--expose-gc'], windowsHide: true,
    env: { ...process.env, HOME: profile, USERPROFILE: profile, APPDATA: profile,
      LOCALAPPDATA: profile, TMP: profile, TEMP: profile, TMPDIR: profile }
  })
  let beat = performance.now(), progress = beat, beats = 0, maxGap = 0, done = false
  host.on('message', message => {
    const now = performance.now()
    if (message === 'beat') {
      if (beats++) maxGap = Math.max(maxGap, now - beat)
      beat = now
    } else {
      progress = now
      if (message === 'done') done = true
    }
  })
  const watchdog = setInterval(() => {
    const now = performance.now()
    if (now - beat > 5000 || now - progress > 45_000) {
      log({ error: 'host stalled', heartbeatAgoMs: now - beat, progressAgoMs: now - progress })
      host.kill('SIGKILL')
    }
  }, 500)
  const [code, signal] = await once(host, 'exit')
  clearInterval(watchdog)
  log({ beats, maxGapMs: Math.round(maxGap), code, signal, done })
  assert.ok(done && code === 0 && maxGap < 5000, 'soak failed or heartbeat stalled')
}

function distribution(times) {
  const sorted = times.toSorted((a, b) => a - b)
  const at = q => Math.round(sorted[Math.ceil(sorted.length * q) - 1])
  return { count: times.length, p50: at(.5), p95: at(.95), max: at(1) }
}

async function soak() {
  const live = new Set(), timings = {}, counts = { js: 0, py: 0, closed: 0, peak: 0, reloads: 0, renders: 0 }
  function track(...args) {
    const child = spawn(...args)
    const kind = args[1][0].endsWith('python-runner-process.js') ? 'py' : 'js'
    live.add(child)
    counts[kind]++
    counts.peak = Math.max(counts.peak, live.size)
    child.once('close', () => { live.delete(child); counts.closed++ })
    return child
  }

  // Bundle the checkout's activation, JSX, createRunners and createTransport
  // once. Resolve the actual runner processes and Pyodide from the tarball.
  const lib = resolve('package/lib'), require = createRequire(import.meta.url)
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/index.js'], loader: { '.js': 'jsx' }, bundle: true, write: false,
    platform: 'node', format: 'cjs', alias: { '#transport': './src/legacy/transport.js' }, external: ['react']
  })
  log({ hostBundleSha256: sha256(outputFiles[0].contents) })
  const load = compileFunction(outputFiles[0].text, ['module', 'require', '__dirname'])
  const Context = React.createContext({}), components = { default: () => null }
  const baseline = { ...components }, observers = new Map(), settings = new Map()
  const env = {
    markdownRenderer: { Context, remarkCodeComponents: components },
    config: {
      get: key => settings.get(key),
      observe(key, fn) {
        assert.ok(!observers.has(key))
        observers.set(key, fn)
        return { dispose: () => observers.delete(key) }
      }
    },
    notifications: { addWarning: (message, error) => assert.fail(`${message} ${error.detail}`) }
  }
  function set(name, value) {
    const key = `code-runner.${name}`
    settings.set(key, value)
    observers.get(key)?.(value)
  }
  let plugin, round = 0
  const views = new Set()
  function activate() {
    const module = {}
    load(module, id => id === 'node:child_process' ? { spawn: track } : require(id), lib)
    plugin = module.exports
    plugin.activate(env)
    assert.equal(observers.size, 1)
  }
  async function deactivate() {
    await plugin.deactivate()
    for (const view of views) view.unmount()
    views.clear()
    assert.deepEqual(components, baseline)
    assert.equal(observers.size, 0)
    assert.equal(live.size, 0)
  }
  function block(lang, code) {
    const h = React.createElement
    const view = create(null)
    views.add(view)
    function render(note = `note-${round}`) {
      counts.renders++
      const value = { metadata: { _id: note } }
      view.update(h(Context.Provider, { value }, h(components[lang], { lang, lineAt: 1 }, [code])))
    }
    render()
    const entries = () => view.root.findAllByType('pre').map(node => node.children.join(''))
    const buttons = () => view.root.findAllByType('button')
    function run(label) {
      const start = performance.now()
      const pending = buttons()[0].props.onClick()
      return pending.then(() => {
        ;(timings[label] ??= []).push(performance.now() - start)
        process.send('progress')
      })
    }
    return { entries, render, run, cancel: () => buttons()[1].props.onClick() }
  }

  async function mixed() {
    const js = block('js', `console.log('js'); return ${round} + 1`)
    const py = block('py', `print('py')\n${round} + 2`)
    const python = live.size ? 'pyReuse' : 'pyCold'
    const pending = Promise.all([js.run('js'), py.run(python)])
    js.render()
    py.render()
    await pending
    assert.deepEqual(js.entries(), ['js', String(round + 1)])
    assert.deepEqual(py.entries(), ['py', String(round + 2)])
    js.render('other')
    assert.deepEqual(js.entries(), [])
    js.render()
    assert.deepEqual(js.entries(), ['js', String(round + 1)])
    set('preserveOutput', false)
    js.render()
    assert.deepEqual(js.entries(), [])
    set('preserveOutput', true)
  }

  async function exercise() {
    const phase = round % 12
    const lang = phase % 2 ? 'py' : 'js'
    const slow = block(lang, lang === 'js' ? 'await new Promise(r => setTimeout(r, 10000))' :
      'import asyncio\nawait asyncio.sleep(10)')
    if (phase < 4) {
      const timeout = phase >= 2
      set('timeoutMs', timeout ? 1000 : 5000)
      const pending = slow.run(lang + (timeout ? 'Timeout' : 'Cancel'))
      set('timeoutMs', 10000)
      slow.render()
      if (!timeout) {
        await wait(150)
        slow.cancel()
      }
      await pending
      assert.match(slow.entries().at(-1), timeout ? /timed out after 1000 ms/ : /execution cancelled/)
    } else if (phase < 6) {
      const burst = block(lang, lang === 'js' ? 'for (let i=0;i<500;i++) console.log(i)' : 'print("x" * 80000)')
      await burst.run(lang + 'Burst')
      const entries = burst.entries()
      assert.equal(entries.pop(), '[Output truncated]')
      if (lang === 'js') assert.deepEqual(entries, Array.from({ length: 200 }, (_, i) => String(i)))
      else assert.deepEqual(entries, ['x'.repeat(65536)])
    } else if (phase < 8) {
      const fail = block(lang, lang === 'js' ? 'throw Error("planned")' : 'raise ValueError("planned")')
      await fail.run(lang + 'Error')
      assert.match(fail.entries()[0], /planned/)
    } else if (phase < 10) {
      const pending = slow.run(lang + 'Crash')
      await wait(150)
      const child = [...live].find(c => c.spawnargs[1].endsWith(`${lang === 'js' ? 'javascript' : 'python'}-runner-process.js`))
      assert.ok(child.kill('SIGKILL'))
      await pending
      assert.match(slow.entries()[0], /exited unexpectedly/)
    } else if (phase === 10) {
      const pending = slow.run('switch')
      slow.render('new-note')
      await pending
      assert.deepEqual(slow.entries(), [])
    } else {
      const pending = slow.run('reload')
      await deactivate()
      await pending
      counts.reloads++
      activate()
    }
  }

  const started = performance.now(), elapsed = () => performance.now() - started
  let nextSample = 60_000, activeMs = 0
  function sample() {
    global.gc()
    const { rss, heapUsed } = process.memoryUsage()
    log({ elapsedMs: Math.round(elapsed()), activeMs: Math.round(activeMs), round, ...counts,
      live: live.size, rss, heapUsed, resources: process.getActiveResourcesInfo(),
      latencyMs: Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, distribution(v)])) })
  }
  log({ started: new Date().toISOString(), duration })
  activate()
  try {
    while (elapsed() < duration) {
      const start = elapsed()
      await mixed()
      await exercise()
      for (const view of views) view.unmount()
      views.clear()
      assert.equal(live.size, [1, 3, 9, 11].includes(round % 12) ? 0 : 1)
      round++
      const work = elapsed() - start
      activeMs += work
      if (elapsed() >= nextSample) { sample(); nextSample += 60_000 }
      // No catch-up bursts when the machine is busy. At least half idle.
      await wait(Math.max(0, Math.min(duration - elapsed(), Math.max(5000 - work, work))))
    }
  } catch (error) {
    sample()
    throw error
  } finally {
    await deactivate()
  }
  sample()
  assert.equal(counts.closed, counts.js + counts.py)
  assert.ok(round >= 24 && elapsed() >= duration)
  process.send('done')
}

if (process.send) {
  const heartbeat = setInterval(() => process.send('beat'), 200)
  try { await soak() } finally { clearInterval(heartbeat) }
} else {
  const profile = mkdtempSync(join(tmpdir(), 'inkdrop-soak-'))
  try { await supervise(profile) } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  }
}
