import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { cp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { extract } from 'tar'
import { sha256, variants } from '../scripts/distribution.mjs'
import { install } from './install.mjs'
import { desktopMatrix, disablePlugin, verifyCases } from './desktop-matrix.mjs'

const linux = process.platform === 'linux'

// The official Windows builds try to register inkdrop:// even in test mode.
// Stop that OS write before first launch and disallow outbound main-process TCP.
// This changes neither renderer/worker privileges nor CSP.
async function protectTestHost(endpoint) {
  const socket = new WebSocket(endpoint)
  await once(socket, 'open')
  let id = 0
  const send = (method, params) => socket.send(JSON.stringify({ id: ++id, method, params }))
  try {
    await new Promise((ok, fail) => {
      socket.onmessage = ({ data }) => {
        const message = JSON.parse(data)
        if (message.method === 'Debugger.paused') {
          send('Debugger.evaluateOnCallFrame', {
            callFrameId: message.params.callFrames[0].callFrameId,
            expression: `(() => {
              const { app, dialog } = require('electron')
              dialog.showErrorBox = (title, message) => console.error('TEST_HOST_ERROR', title, message)
              const { Socket } = require('node:net')
              const connect = Socket.prototype.connect
              Socket.prototype.connect = function (...args) {
                const options = Array.isArray(args[0]) ? args[0][0] : args[0]
                if (options?.path) return connect.apply(this, args)
                console.warn('TEST_BLOCKED_TCP', options?.host || 'unknown')
                return this.destroy()
              }
              const noop = () => false
              app.setAsDefaultProtocolClient = noop
              return app.setAsDefaultProtocolClient === noop && process.env.INKDROP_TEST_MODE === '1'
            })()`
          })
        } else if (message.id === 3) {
          if (!message.result?.result?.value) return fail(Error('Cannot isolate desktop test'))
          send('Debugger.resume')
          ok()
        }
      }
      send('Debugger.enable')
      send('Runtime.runIfWaitingForDebugger')
    })
  } finally { socket.close() }
}

async function launch(exe, profile, version, cases, original, expectedTimeout) {
  const child = spawn(exe, ['--inspect-brk=127.0.0.1:0', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:1'], {
    detached: linux, stdio: ['ignore', 'ignore', 'pipe'], env: {
      ...process.env, INKDROP_USER_DATA_PATH: profile, INKDROP_HOME: profile,
      XDG_CONFIG_HOME: profile, XDG_CACHE_HOME: join(profile, 'cache'), XDG_DATA_HOME: join(profile, 'data'),
      XDG_RUNTIME_DIR: profile, XDG_STATE_HOME: join(profile, 'state'),
      INKDROP_TEST_MODE: '1', APPDATA: profile, LOCALAPPDATA: profile, USERPROFILE: profile, HOME: profile
    }
  })
  const endpoints = ['Debugger', 'DevTools'].map(prefix => new Promise(resolve => {
    child.stderr.on('data', chunk => {
      const found = String(chunk).match(new RegExp(`${prefix} listening on (ws://\\S+)`))
      if (found) resolve(found[1])
    })
  }))
  const blocked = new Set()
  let diagnostics = ''
  child.stderr.on('data', chunk => {
    diagnostics = (diagnostics + chunk).slice(-3000)
    if (/TEST_HOST_ERROR|FATAL:|error while loading/.test(String(chunk))) console.error(String(chunk).slice(0, 600))
    for (const match of String(chunk).matchAll(/TEST_BLOCKED_TCP (\S+)/g)) blocked.add(match[1])
  })
  function stop() {
    if (!child.pid || child.exitCode !== null || child.signalCode) return
    if (linux) process.kill(-child.pid, 'SIGKILL')
    else spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'])
  }
  const exited = once(child, 'exit').then(([code, signal]) => { throw Error(`Desktop exited: ${signal || code}`) })
  const timer = setTimeout(() => { console.error('Desktop supervisor expired'); stop() }, 90000)
  let browser, page
  try {
    await Promise.race([endpoints[0].then(protectTestHost), exited])
    browser = await chromium.connectOverCDP(await Promise.race([endpoints[1], exited]))
    const context = browser.contexts()[0]
    page = context.pages()[0] ?? await context.waitForEvent('page')
    page.setDefaultTimeout(12000)
    page.on('request', request => {
      const u = new URL(request.url())
      if (/^https?:/.test(u.protocol)) blocked.add(u.hostname)
    })
    page.on('console', m => { if (/code-runner|pyodide|QuickJS/i.test(m.text())) console.log(m.text().slice(0, 200)) })
    page.on('pageerror', error => console.log('Renderer exception:', error.message))
    page.on('dialog', dialog => { console.log('Test host dialog:', dialog.type()); dialog.dismiss() })
    await page.waitForFunction(() => !!window.inkdrop?.packages?.getActivePackage('code-runner'))
    assert.equal(await page.evaluate(() => inkdrop.userDataPath), profile)
    const details = await page.evaluate(() => ({
      version: inkdrop.packages.getLoadedPackage('code-runner').metadata.version,
      origin: location.origin, csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content,
      renderer: typeof require, node: globalThis.process?.versions.node, electron: globalThis.process?.versions.electron,
      config: inkdrop.config.get('code-runner'), styles: inkdrop.packages.getLoadedPackage('code-runner').stylesheets.length
    }))
    console.log(version, details)
    assert.equal(details.version, original ? '0.1.0' : variants[version.startsWith('6.5.') ? 'modern' : 'legacy'].version)
    assert.equal(details.config.timeoutMs, expectedTimeout)
    assert.equal(details.config.preloadPython, expectedTimeout === 1000)
    if (cases) await verifyCases(page, profile, cases)
    else await verifyPreview(page, version, original)
    console.log('Blocked or attempted host requests:', [...blocked])
  } catch (error) {
    console.error(version, diagnostics, browser?.contexts().flatMap(c => c.pages().map(p => p.url())))
    if (page && !page.isClosed()) {
      console.log(await page.evaluate(() => ({
        visibility: document.visibilityState, ready: document.readyState, host: typeof window.inkdrop,
        loaded: !!window.inkdrop?.packages?.getLoadedPackage('code-runner'), text: document.body?.innerText.slice(-850)
      })).catch(() => 'Page unavailable'))
      await page.screenshot({ path: '.amp/in/desktop-debug.png', timeout: 3000 }).catch(() => {})
    }
    throw error
  } finally {
    stop()
    await browser?.close()
    clearTimeout(timer)
  }
}

let originalNote
async function verifyPreview(page, version, original) {
  const command = (name, params) => page.evaluate(([name, params]) => {
    inkdrop.commands.dispatch(document.body, name, params)
  }, [name, params])
  const body = "```JS\nconsole.log('hello from js')\nreturn { value: 5 }\n```\n\n```python\nprint('hello from python')\n3 + 4\n```"
  const blocks = page.locator('.code-runner')
  const results = blocks.locator('.code-runner__entry--result')
  const errors = blocks.locator('.code-runner__entry--error')
  const run = index => blocks.nth(index).getByRole('button', { name: 'Run', exact: true }).click()
  const id = () => page.evaluate(() => inkdrop.store.getState().editingNote?._id)
  async function newNote() {
    const previous = await id()
    await command('core:new-note')
    await page.waitForFunction(previous => {
      const id = inkdrop.store.getState().editingNote?._id
      return !!inkdrop.getActiveEditor() && !!id && id !== previous
    }, previous)
    await command('editor:set-doc', { body })
    await command('view:show-side-by-side')
    await blocks.nth(1).waitFor()
    await command('core:save-note')
    await page.waitForFunction(body => inkdrop.store.getState().editingNote.body === body, body)
    return id()
  }
  const modern = version.startsWith('6.5.')
  let first
  if (originalNote) {
    await command('core:open-note', { noteId: originalNote })
    await page.waitForFunction(([id, text]) => inkdrop.store.getState().editingNote?._id === id &&
      inkdrop.getActiveEditor()?.state.doc.toString() === text, [originalNote, body])
    await command('view:show-side-by-side')
    await blocks.nth(1).waitFor()
    first = originalNote
  } else {
    first = await newNote()
    if (original) originalNote = first
  }
  assert.equal(await results.count(), 0)
  if (!original) {
    assert.equal(await blocks.first().locator('.code-runner__toolbar').evaluate(el => getComputedStyle(el).display), 'flex')
    assert.deepEqual(await blocks.locator('.code-runner__runtime').allTextContents(), [modern ? 'QuickJS' : 'Node.js', 'Pyodide'])
  }
  if (original) await page.evaluate(() => { inkdrop.config.set('code-runner.timeoutMs', 2345) })
  for (let index = 0; index < 2; index++) {
    const block = blocks.nth(index)
    await run(index)
    await block.locator('.code-runner__entry--result,.code-runner__entry--error').waitFor()
    if (await block.locator('.code-runner__entry--error').count()) {
      assert.fail(await block.locator('.code-runner__entry--error').innerText())
    }
    assert.match(await block.locator('.code-runner__entry--log,.code-runner__entry--stdout').innerText(), index ? /hello from python/ : /hello from js/)
    assert.match(await results.nth(index).innerText(), index ? /^7$/ : /value.*5/)
  }
  console.log('README examples passed')
  if (original) return
  if (modern) {
    const worker = page.workers().find(w => w.url().endsWith('/python-worker.js'))
    assert.ok(worker, 'Python worker should stay warm after the example')
    console.log('Installed module worker', await worker.evaluate(() => ({
      url: location.href, origin: self.origin, secure: self.isSecureContext,
      process: typeof process, require: typeof require
    })))
  }
  await page.screenshot({ path: `.amp/in/artifacts/inkdrop-${version}${linux ? '-linux' : ''}.png` })
  const second = await newNote()
  assert.notEqual(first, second)
  assert.equal(await results.count(), 0)
  await command('core:open-note', { noteId: first })
  await page.waitForFunction(id => inkdrop.store.getState().editingNote?._id === id, first)
  await command('view:show-side-by-side')
  await results.nth(1).waitFor()
  assert.equal(await results.nth(1).innerText(), '7')
  assert.equal(await page.evaluate(() => inkdrop.getActiveEditor().state.doc.toString()), body)
  console.log('A/B/A cache passed')
  const printed = await page.evaluate(async modern => {
    const { exportUtils } = modern ? await import('inkdrop') : require('inkdrop')
    const processor = await exportUtils.getProcessorForNote(inkdrop.store.getState().editingNote)
    return processor.stringify({ printMode: true })
  }, version.startsWith('6.5.'))
  assert.equal(printed.match(/Execution is disabled in print mode/g)?.length, 2)
  assert.doesNotMatch(printed, /code-runner__entry--result/)
  console.log('Print renderer passed')
  await command('core:open-note', { noteId: second })
  await page.waitForFunction(id => inkdrop.store.getState().editingNote?._id === id, second)
  await command('view:show-side-by-side')
  await results.first().waitFor({ state: 'detached' })
  const set = (key, value) => page.evaluate(([k, v]) => { inkdrop.config.set(`code-runner.${k}`, v) }, [key, value])
  const edit = async (lang, source, match) => {
    await command('editor:set-doc', { body: '```' + lang + '\n' + source + '\n```' })
    await blocks.filter({ hasText: match }).waitFor()
    await run(0)
  }
  const capabilities = 'return [typeof inkdrop, typeof document, typeof require, typeof process, typeof fetch].join(",")'
  await edit('js', capabilities, 'typeof inkdrop')
  await results.waitFor()
  assert.equal(await results.innerText(), modern ? 'undefined,undefined,undefined,undefined,undefined' : 'undefined,undefined,function,object,function')
  await edit('py', 'import js\nany(hasattr(js, name) for name in ("inkdrop", "fetch", "process", "require"))', 'hasattr')
  await results.filter({ hasText: /^false$/ }).waitFor()
  await edit('py', 'value = 0\n1 / value', '1 / value')
  await errors.filter({ hasText: /line 2[\s\S]*ZeroDivisionError/ }).waitFor()
  console.log('Runtime capabilities and traceback passed')
  await set('timeoutMs', 1000)
  for (const [lang, loop, recover, marker] of [
    ['js', 'console.log("started"); while(true){}', 'return await Promise.resolve(42)', 'Promise.resolve'],
    ['py', 'print("started")\nwhile True: pass', 'import statistics\nstatistics.mean([41, 43])', 'statistics.mean']
  ]) {
    await edit(lang, loop, 'started')
    await blocks.locator('.code-runner__entry--log,.code-runner__entry--stdout').waitFor()
    await blocks.getByRole('button', { name: 'Cancel' }).click()
    await errors.filter({ hasText: 'cancelled' }).waitFor()
    await run(0)
    await errors.filter({ hasText: 'timed out after 1000 ms' }).waitFor()
    await edit(lang, recover, marker)
    await results.filter({ hasText: '42' }).waitFor()
    console.log(lang, 'cancel, timeout and recovery passed')
  }
  await edit('javascript', 'throw Error("sample")', 'sample')
  await errors.filter({ hasText: 'sample' }).waitFor()
  await set('preloadPython', true)
  await disablePlugin(page)
  await page.evaluate(async () => { await inkdrop.packages.enablePackage('code-runner') })
  await blocks.waitFor()
  assert.equal(await errors.count(), 0)
  await edit('Python', '6 * 7', '6 * 7')
  await results.filter({ hasText: '42' }).waitFor()
  console.log('Error, disable, re-enable and preload passed')
}

assert.ok(linux || process.platform === 'win32')
mkdirSync('.amp/in/artifacts', { recursive: true })
const versions = process.argv.slice(2)
const matrix = versions[0] === '--matrix' ? desktopMatrix() : null
const upgrade = versions[0] === '--upgrade'
const passed = []
const profiles = new Set()
try {
  const shared = mkdtempSync(join(tmpdir(), 'Inkdrop 検証 '))
  profiles.add(shared)
  const sequence = upgrade ? ['6.4.0', '6.4.0', '6.5.0', '6.5.1', '6.5.1', '6.4.0'] : versions
  const groups = matrix?.groups ?? (sequence.length ? sequence : ['6.5.1']).map(host => ({ host }))
  for (const [index, { host: version, path, cases }] of groups.entries()) {
    const profile = path ? mkdtempSync(join(tmpdir(), path === 'plain' ? 'Inkdrop' : 'Inkdrop 検証 ')) : shared
    profiles.add(profile)
    assert.ok(['6.3.0', '6.4.0', '6.5.0', '6.5.1'].includes(version), 'Use a verified build with INKDROP_TEST_MODE')
    const exe = linux ? join(process.env.INKDROP_TEST_BUILDS, version, 'opt/Inkdrop/inkdrop') :
      version === '6.3.0' ? 'C:\\Program Files\\Inkdrop\\Inkdrop.exe' : resolve('.amp/in', version, 'app/Inkdrop.exe')
    assert.ok(existsSync(exe), `Extract the signed ${version} build at ${exe}`)
    const original = upgrade && index === 0
    if (original) {
      const file = '.amp/in/registry/original.tgz'
      assert.equal(sha256(readFileSync(file)), '7db4a51ad71ca2490373b2549c892f9c993dfcd21806ea02a22738bbb782c542')
      const root = join(profile, 'packages/code-runner')
      mkdirSync(root, { recursive: true })
      await extract({ file, cwd: root, strip: 1 })
      for (const pkg of ['pyodide', 'ws']) {
        await cp(`.amp/in/baseline/node_modules/${pkg}`, join(root, 'node_modules', pkg), { recursive: true })
        assert.ok(existsSync(join(root, 'node_modules', pkg, 'package.json')))
      }
    } else if (!upgrade || version !== sequence[index - 1] || index === 1) {
      install(profile, version.startsWith('6.5.') ? 'modern' : 'legacy')
    }
    const expected = !index || cases ? 10000 : upgrade && index === 1 ? 2345 : 1000
    await launch(exe, profile, version, cases, original, expected)
    if (cases) passed.push(...cases)
  }
  matrix?.verify(passed)
} finally {
  for (const profile of profiles) rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
}
