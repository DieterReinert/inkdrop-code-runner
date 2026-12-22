import assert from 'node:assert/strict'
import { fork, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileFunction } from 'node:vm'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { install } from './install.mjs'
import { checkCorpus } from './baseline.mjs'
import { inventory } from '../scripts/distribution.mjs'
import { createRunners } from '../src/services/runners.js'

const benchmark = process.argv.includes('--performance')
// An event-loop stall in the test host must not disable its own supervisor.
if (!process.send) {
  const windows = process.platform === 'win32'
  const host = fork(new URL(import.meta.url), process.argv.slice(2), { detached: !windows })
  const timer = setTimeout(() => {
    console.error('Integration supervisor expired')
    if (windows) spawnSync('taskkill', ['/PID', String(host.pid), '/T', '/F'])
    else process.kill(-host.pid, 'SIGKILL')
  }, 180000)
  const [code] = await once(host, 'exit')
  clearTimeout(timer)
  process.exit(code ?? 1)
}
const temp = mkdtempSync(join(tmpdir(), 'Code Runner 検証 '))
const errors = [], remote = [], reads = new Set()
let browser, legacy
try {
  const original = install(temp, 'legacy')
  const bundle = await build({ entryPoints: ['src/legacy/transport.js'], bundle: true, format: 'cjs', platform: 'node', write: false })
  const mod = {}
  compileFunction(bundle.outputFiles[0].text, ['module', 'require', '__dirname'])(mod, createRequire(import.meta.url), join(original, 'lib'))
  legacy = createRunners(mod.exports.createTransport)
  if (!benchmark) console.log('Legacy', await checkCorpus(legacy.runCode, 'legacy'))
  await exercise('legacy', legacy.runCode)
  await legacy.disposeRunners()
  if (benchmark) {
    legacy = createRunners(mod.exports.createTransport)
    const start = performance.now()
    await legacy.preloadPythonRuntime()
    console.log('Legacy preload ms', performance.now() - start)
    await legacy.disposeRunners()
  }

  const root = install(temp, 'modern')
  const files = new Set(inventory(root))
  const host = await build({ entryPoints: ['test/browser-host.js'], bundle: true, write: false, format: 'esm', external: ['inkdrop'] })
  browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--host-resolver-rules=MAP * ~NOTFOUND'] })
  const context = await browser.newContext({ serviceWorkers: 'block', deviceScaleFactor: 1.5, viewport: { width: 800, height: 640 } })
  const page = await context.newPage()
  const closed = []
  page.on('worker', worker => closed.push(once(worker, 'close')))
  const cdp = await context.newCDPSession(page)
  async function memory(stage) {
    if (!benchmark) return
    await cdp.send('HeapProfiler.collectGarbage')
    const { usedSize } = await cdp.send('Runtime.getHeapUsage')
    const { documents, nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters')
    console.log(stage, { usedSize, documents, nodes, jsEventListeners })
  }
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'warning' || m.type() === 'error') errors.push(m.text().slice(0, 300)) })
  page.setDefaultTimeout(15000)
  // An in-memory origin allows import maps and Web Crypto with no HTTP server.
  const base = 'https://offline.invalid'
  let fault
  await context.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== base) { remote.push(url.origin); return route.abort() }
    const file = decodeURIComponent(url.pathname).replace(/^\/Code Runner ノート\//, '')
    reads.add(file)
    if (file === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-inline'; connect-src 'self'; worker-src 'self'">
      <script type="importmap">{"imports":{"react":"/react.js","inkdrop":"/inkdrop.js"}}</script>
      <link rel="stylesheet" href="/Code Runner ノート/styles/code-runner.css">
      <style>body {margin:20px;font:16px system-ui;color:var(--fg,#252629);background:var(--bg,white)}
      main>div>pre{margin:0;padding:16px;white-space:pre-wrap;overflow-wrap:anywhere}button{font:inherit}</style><main></main>` })
    if (file === '/inkdrop.js') return route.fulfill({ contentType: 'text/javascript', body: `export const path={join:(...parts)=>parts.join('/')}` })
    if (file === '/react.js') return route.fulfill({ contentType: 'text/javascript', body: 'export default fixture.React' })
    if (file === 'lib/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: host.outputFiles[0].text })
    if (!files.has(file) || fault === 'missing' && file.endsWith('stdlib.zip')) return route.fulfill({ status: 404 })
    const body = readFileSync(join(root, file))
    if (fault === 'corrupt' && file.endsWith('.wasm')) body[0] ^= 1
    const contentType = fault === 'mime' && file.endsWith('-worker.js') ? 'text/plain' :
      file.endsWith('js') ? 'text/javascript' : file.endsWith('css') ? 'text/css' : 'application/octet-stream'
    await route.fulfill({ contentType, body })
  })
  const listeners = new Map()
  let next = 0
  await page.exposeFunction('eventFromWorker', (id, event) => listeners.get(id)?.(event))
  function runCode({ onEvent, ...options }) {
    const id = ++next
    listeners.set(id, onEvent)
    const promise = page.evaluate(params => fixture.execute(params), { id, options }).then(({ result, error }) => {
      if (error) throw Object.assign(new Error(error.message), error)
      return result
    }).finally(() => listeners.delete(id))
    return { promise, cancel() { return page.evaluate(id => fixture.cancel(id), id) } }
  }
  await page.goto(base)
  const activation = await page.evaluate(async () => {
    await import('/Code Runner ノート/lib/fixture.js')
    window.plugin = await import('/Code Runner ノート/lib/index.js')
    const now = performance.now()
    plugin.activate(fixture.env)
    return [performance.now() - now, typeof process, typeof require, typeof Buffer, typeof window.inkdrop]
  })
  assert.deepEqual(activation.slice(1), Array(4).fill('undefined'))
  console.log('Chromium', browser.version(), 'activation (ms)', activation[0])
  for (const count of [1, 10, 100]) {
    const samples = await page.evaluate(n => Array.from({ length: 10 }, (_, i) => {
      fixture.render([])
      return fixture.render(Array.from({ length: n }, () => ['js', 'return 7']), String(i))
    }), count)
    console.log('preview', count, stats(samples))
  }
  assert.equal(await page.evaluate(() => fixture.metrics.created), 0)
  await page.evaluate(() => fixture.render([]))
  await memory('Before workers')
  if (!benchmark) console.log('Modern', await checkCorpus(runCode, 'modern'))
  await exercise('modern', runCode)
  await page.evaluate(() => fixture.controller.disposeRunners())
  await memory('After controller disposal')
  if (benchmark) console.log('Modern preload ms', await page.evaluate(async () => {
    const start = performance.now()
    await fixture.controllerForPreload.preloadPythonRuntime()
    const duration = performance.now() - start
    await fixture.controllerForPreload.disposeRunners()
    return duration
  }))
  await checkPreview(page)
  assert.deepEqual(errors, [])
  for (const [mode, message] of [['missing', /404/], ['corrupt', /Incorrect pyodide.asm.wasm/], ['mime', /python-worker/]]) {
    fault = mode
    await page.evaluate(() => fixture.render([['py', '3+4']]))
    await page.getByRole('button', { name: 'Run', exact: true }).click()
    await page.locator('.code-runner__entry--error').filter({ hasText: message }).waitFor()
    fault = null
    await page.getByRole('button', { name: 'Run', exact: true }).click()
    await page.locator('.code-runner__entry--result').filter({ hasText: '7' }).waitFor()
    await page.evaluate(async () => { await plugin.deactivate(); plugin.activate(fixture.env) })
  }
  const metrics = await page.evaluate(async () => { fixture.render([]); await plugin.deactivate(); return fixture.metrics })
  await Promise.all(closed)
  assert.equal(page.workers().length, 0)
  console.log('Observed worker exits:', closed.length)
  for (const [language, times] of Object.entries(await page.evaluate(() => fixture.startup))) {
    console.log('Modern worker creation to ready', language, stats(times))
  }
  await memory('After preview disposal')
  if (benchmark) {
    // Compare quiescent snapshots after Playwright and React have warmed up.
    // Do not include the debugger-induced pauses in the heartbeat figures.
    for (let batch = 0; batch < 3; batch++) {
      await page.evaluate(async () => {
        for (let i = 0; i < 20; i++) {
          plugin.activate(fixture.env)
          fixture.render([['js', 'return 7']], String(i))
          document.querySelector('button').click()
          while (!document.querySelector('.code-runner__entry--result')) {
            if (document.querySelector('.code-runner__entry--error')) throw Error('JS cycle failed')
            await new Promise(requestAnimationFrame)
          }
          fixture.render([])
          await plugin.deactivate()
        }
      })
      await Promise.all(closed)
      assert.equal(page.workers().length, 0)
      await memory(`After ${(batch + 1) * 20} more cycles`)
      const chunks = []
      const collect = ({ chunk }) => chunks.push(chunk)
      cdp.on('HeapProfiler.addHeapSnapshotChunk', collect)
      await cdp.send('HeapProfiler.takeHeapSnapshot')
      cdp.off('HeapProfiler.addHeapSnapshotChunk', collect)
      const { snapshot, nodes, strings } = JSON.parse(chunks.join(''))
      const { node_fields: fields, node_types: types } = snapshot.meta
      const counts = { Worker: 0, MessagePort: 0, MessageChannel: 0, ArrayBuffer: 0 }
      for (let i = 0; i < nodes.length; i += fields.length) {
        const name = strings[nodes[i + fields.indexOf('name')]]
        if (types[0][nodes[i]] === 'object' && Object.hasOwn(counts, name)) counts[name]++
      }
      console.log('Post-GC objects', counts)
    }
    const totals = await page.evaluate(() => [fixture.metrics.created, fixture.metrics.closed])
    assert.deepEqual(totals, [metrics.created + 60, metrics.closed + 60])
  }
  assert.equal(metrics.created, metrics.closed)
  assert.deepEqual(remote, [])
  console.log('Modern lifecycle', metrics, 'local paths only', [...reads])
} finally {
  if (errors.length) console.log('Browser diagnostics', errors.slice(-6))
  await browser?.close()
  await legacy?.disposeRunners()
  rmSync(temp, { recursive: true, force: true })
}

function stats(samples) {
  const sorted = samples.slice().sort((a,b) => a-b)
  const percentile = q => +sorted[Math.ceil(q * sorted.length) - 1].toFixed(2)
  return { n: sorted.length, median: percentile(.5), p95: sorted.length >= 20 ? percentile(.95) : undefined }
}

async function exercise(variant, runCode) {
  const run = (language, code, onEvent) => runCode({ language, code, onEvent, timeoutMs: 2500 })
  const js = () => run('js', 'return 42').promise
  const py = () => run('py', 'import statistics\nstatistics.mean([40,44])').promise
  for (const f of [js, py]) {
    const samples = [], guest = []
    for (let i = 0; i < (benchmark ? 21 : 3); i++) {
      const start = performance.now()
      const value = await f()
      assert.equal(value.resultText, '42')
      guest.push(value.durationMs)
      samples.push(performance.now() - start)
    }
    console.log(variant, f.name, 'first', samples.shift().toFixed(2), 'subsequent', stats(samples), 'guest', stats(guest.slice(1)))
  }
  const mixed = await Promise.all([js(), py(), js()])
  assert.deepEqual(mixed.map(x => x.resultText), ['42','42','42'])
  // Signal the barrier from inside the interpreter, not from an optimistic
  // host-side timer. A rejected handle must not cancel that interpreter.
  const gate = Promise.withResolvers()
  const active = run('python', 'import asyncio\nprint("waiting")\nawait asyncio.Event().wait()', () => gate.resolve())
  const cancelled = assert.rejects(active.promise, { code: 'RUN_CANCELLED' })
  await Promise.race([gate.promise, active.promise])
  const refused = run('PY', '23')
  await assert.rejects(refused.promise, { code: 'RUNNER_BUSY' })
  await refused.cancel()
  const survivors = await Promise.allSettled([js(), run('js', 'throw Error("independent")').promise, js()])
  assert.deepEqual(survivors.map(s => s.value?.resultText ?? s.reason.code), ['42', 'EXECUTION_FAILED', '42'])
  await active.cancel()
  await cancelled
  const warmup = run('py', 'import asyncio\nawait asyncio.sleep(0)\n7')
  const coldBusy = run('python', '8')
  await assert.rejects(coldBusy.promise, { code: 'RUNNER_BUSY' })
  await coldBusy.cancel()
  assert.equal((await warmup.promise).resultText, '7')
  await assert.rejects(run('py', 'import numpy').promise, /ModuleNotFoundError/)
  assert.equal((await run('PYTHON', 'import js\nany(hasattr(js, x) for x in ("require", "inkdrop", "fetch", "process"))').promise).resultText, 'false')
  const structured = await run('py', "{'items': [[x, x * 2] for x in range(1000)]}").promise
  assert.deepEqual(JSON.parse(structured.resultText).items.at(-1), [999, 1998])
  for (const [language, code] of [['js', 'while (true) {}'], ['py', 'while True: pass']]) {
    const stuck = runCode({ language, code, timeoutMs: 1000 })
    const other = language === 'js' ? py() : js()
    await Promise.all([assert.rejects(stuck.promise, { code: 'RUN_TIMEOUT' }),
      other.then(x => assert.equal(x.resultText, '42'))])
    const start = performance.now()
    assert.equal((await (language === 'js' ? js() : py())).resultText, '42')
    console.log(variant, language, 'timeout recovery ms', (performance.now() - start).toFixed(2))
  }
  for (const [language, code] of [['js', 'console.log("started");while(true){}'], ['py', 'print("started")\nwhile True: pass']]) {
    let start
    const loop = run(language, code, () => { start = performance.now(); loop.cancel() })
    await assert.rejects(loop.promise, { code: 'RUN_CANCELLED' })
    assert.ok(start)
    const end = performance.now()
    assert.equal((await (language === 'js' ? js() : py())).resultText, '42')
    console.log(variant, language, 'loop cancel ms', (end-start).toFixed(2), 'recovery ms', (performance.now()-end).toFixed(2))
  }
  for (const [language, code] of [['js','for(let i=0;i<10000;i++)console.log(i);return 0'], ['py','for i in range(10000): print(i)\n0']]) {
    const events = []
    assert.equal((await run(language, code, m => events.push(m.text)).promise).resultText, '0')
    assert.equal(events.length, 201)
    assert.equal(events[199], '199')
    assert.match(events[200], /truncated/)
  }
}

async function checkPreview(page) {
  mkdirSync('.amp/in/artifacts', { recursive: true })
  const capture = name => page.screenshot({ path: `.amp/in/artifacts/${name}.png`, fullPage: true })
  const render = (blocks, note, print) => page.evaluate(args => fixture.render(...args), [blocks, note, print])
  const examples = [['JS', `console.log('hello from js')\nreturn { value: 5 }`], ['python', 'print("hello from python")\n3 + 4']]
  const click = () => page.getByRole('button', { name: 'Run', exact: true }).first().click()
  const result = page.locator('.code-runner__entry--result')
  const error = page.locator('.code-runner__entry--error')
  await render(examples, 'A')
  await capture('ready')
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Run')
  assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'solid')
  await page.keyboard.press('Enter')
  await result.first().waitFor()
  await page.getByRole('button', { name: 'Run', exact: true }).nth(1).click()
  await result.nth(1).waitFor()
  assert.equal(await result.nth(1).innerText(), '7')
  await capture('results')
  await render(examples, 'B')
  assert.equal(await result.count(), 0)
  await render(examples, 'A')
  assert.equal(await result.count(), 2)
  await render(examples, 'A', true)
  assert.equal(await page.locator('button:disabled').count(), 2)
  await capture('print')
  await render([['js', 'for(let i=0;i<10000;i++)console.log(i); while(true){}']], 'burst')
  await page.evaluate(() => {
    window.changes = 0
    window.observer = new MutationObserver(() => changes++)
    observer.observe(document.querySelector('.code-runner__output'), { childList: true, subtree: true })
  })
  const start = performance.now()
  await click()
  await page.getByText('[Output truncated]', { exact: true }).waitFor()
  const burst = performance.now()
  const commits = await page.evaluate(() => { observer.disconnect(); return changes })
  assert.equal(await page.locator('.code-runner__entry--log').count(), 200)
  await page.getByRole('button', { name: 'Cancel' }).click()
  await error.filter({ hasText: 'cancelled' }).waitFor()
  console.log('Burst to DOM ms', (burst - start).toFixed(2), 'DOM batches', commits, 'Cancel to UI ms', (performance.now() - burst).toFixed(2))
  await page.setViewportSize({ width: 390, height: 560 })
  await page.addStyleTag({ content: 'body{--bg:#202126;--fg:#eee;zoom:1.2}' })
  await render([['js','console.log("안녕 🌍"); while(true){}']],'A')
  await click()
  await page.locator('.code-runner__entry--log').waitFor()
  const cancel = page.getByRole('button', { name: 'Cancel' })
  await cancel.focus()
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Cancel')
  await capture('running')
  await page.keyboard.press('Space')
  await error.filter({ hasText: 'cancelled' }).waitFor()
  await capture('cancelled')
  await page.evaluate(() => fixture.settings.set('code-runner.timeoutMs', 1000))
  await render([['js','await new Promise(() => {})']],'A')
  await click()
  await error.filter({ hasText: 'timed out after 1000' }).waitFor()
  await capture('timeout')
  await render([['py',`def f():\n    raise ValueError('خطأ 日本語')\nf()`]], 'A')
  await click()
  await error.filter({ hasText: 'ValueError' }).waitFor()
  await capture('traceback')
  await render([['js',`console.log('<button>noop</button>'); return '字'.repeat(5000)`]], 'A')
  await click(); await result.waitFor()
  assert.equal(await page.locator('button').count(), 1)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await capture('wrapped')
  await render([['js','// no output']], 'A')
  await click(); await page.getByText('Completed with no output.').waitFor()
  await capture('empty')
  await page.evaluate(() => plugin.deactivate())
  await page.evaluate(() => plugin.activate(fixture.env))
}
