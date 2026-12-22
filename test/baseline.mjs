import assert from 'node:assert/strict'
import { fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { compileFunction } from 'node:vm'

const filename = fileURLToPath(import.meta.url)
const archive = resolve(dirname(filename), '../.amp/in/baseline')

async function bounded(promise, name, ms = 30_000) {
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Watchdog: ${name} exceeded ${ms} ms`)), ms)
  })
  try {
    return await Promise.race([promise, deadline])
  } finally {
    clearTimeout(timer)
  }
}

// Independent oracles, not snapshots of what the first backend happened to emit.
export async function checkCorpus(runCode, variant) {
  assert.ok(['baseline', 'legacy', 'modern'].includes(variant), `Unknown variant: ${variant}`)
  const jsObject = variant === 'modern' ? '{\n  "value": 5\n}' : '{ value: 5 }'
  const pyObject = variant === 'baseline' ? "{ items: [ 2, 'a' ] }" : '{\n  "items": [\n    2,\n    "a"\n  ]\n}'
  const timings = {}

  async function check(name, language, code, { result, events = [], error, message }) {
    const start = performance.now()
    const actual = []
    const timeoutMs = error === 'RUN_TIMEOUT' ? 1000 : 20_000
    const handle = runCode({
      language, code, timeoutMs,
      onEvent({ type, level, text }) {
        actual.push(type === 'log' ? [type, level, text] : [type, text])
        // Cancel only once we know the program has actually started.
        if (error === 'RUN_CANCELLED' && text === 'started') queueMicrotask(() => handle.cancel())
      }
    })
    try {
      const outcome = bounded(handle.promise, name)
      if (error) {
        await assert.rejects(outcome, reason => {
          assert.equal(reason.code, error, name)
          assert.match(reason.message, message ?? /\S/, name)
          return true
        }, name)
      } else {
        const { resultText, durationMs } = await outcome
        assert.equal(resultText, result, name)
        assert.ok(Number.isFinite(durationMs) && durationMs >= 0, `${name}: durationMs`)
      }
      assert.deepEqual(actual, events, name)
      timings[name] = Math.round(performance.now() - start)
      if (error === 'RUN_TIMEOUT') assert.ok(timings[name] >= 950, `${name}: expired early`)
    } catch (failure) {
      handle.cancel()
      throw failure
    }
  }

  await check('JS README', 'js', "console.log('hello from js')\nreturn { value: 5 }", {
    result: jsObject, events: [['log', 'log', 'hello from js']]
  })
  await check('Python README', 'python', 'print("hello from python")\n3 + 4', {
    result: '7', events: [['stdout', 'hello from python']]
  })
  await check('JS await', 'JavaScript', 'return await Promise.resolve("café\\n☕")', { result: 'café\n☕' })
  await check('JS no return', 'JS', '3 + 4', { result: '' })
  await check('JS levels', 'javascript', `console.info('one', 1)
console.warn('two')
console.error('three')
console.debug('four')
return false`, {
    result: 'false', events: [
      ['log', 'info', 'one 1'], ['log', 'warn', 'two'],
      ['log', 'error', 'three'], ['log', 'debug', 'four']
    ]
  })
  await check('JS throw', 'js', 'console.log("before"); throw new Error("js failure")', {
    error: 'EXECUTION_FAILED', message: /js failure/, events: [['log', 'log', 'before']]
  })
  await check('JS syntax', 'js', 'const = 1', { error: 'EXECUTION_FAILED' })
  await check('Python streams', 'Py', `import sys
print('one')
print('two', file=sys.stderr)
print('three')
'éclair'`, {
    result: 'éclair', events: [['stdout', 'one'], ['stderr', 'two'], ['stdout', 'three']]
  })
  await check('Python object', 'Python', "{'items': [2, 'a']}", { result: pyObject })
  await check('Python assignment', 'py', 'corpus_local = 42', { result: '' })
  await check('Python fresh globals', 'py', "globals().get('corpus_local', 'absent')", { result: 'absent' })
  await check('Python raise', 'py', 'print("before")\nraise ValueError("py failure")', {
    error: 'EXECUTION_FAILED', message: /py failure/, events: [['stdout', 'before']]
  })
  await check('Python syntax', 'py', 'if :', { error: 'EXECUTION_FAILED' })

  // Timeout interrupts synchronous work; cancel interrupts an active async task.
  // Both programs are finite even if the adapter ignores the request.
  for (const [language, work, wait, started, recovery] of [
    ['js', 'const end = Date.now() + 5000; while (Date.now() < end) {}',
      'console.log("started"); await new Promise(r => setTimeout(r, 5000))',
      ['log', 'log', 'started'], 'return 6 * 7'],
    ['py', 'import time\nend = time.monotonic() + 5\nwhile time.monotonic() < end: pass',
      'import asyncio\nprint("started", flush=True)\nawait asyncio.sleep(5)',
      ['stdout', 'started'], '6 * 7']
  ]) {
    await check(`${language} timeout`, language, work, { error: 'RUN_TIMEOUT' })
    await check(`${language} after timeout`, language, recovery, { result: '42' })
    await check(`${language} cancel`, language, wait, { error: 'RUN_CANCELLED', events: [started] })
    await check(`${language} after cancel`, language, recovery, { result: '42' })
  }
  return timings
}

const live = child => child.exitCode === null && child.signalCode === null

// Independent of the plugin's timers and listeners (which it removes on settlement).
async function supervise() {
  const start = performance.now()
  const runners = new Set()
  const host = fork(filename, ['--probe'], { cwd: archive, execArgv: [] })
  host.on('message', ({ pid, started }) => started ? runners.add(pid) : runners.delete(pid))
  const stop = () => {
    if (live(host)) host.kill('SIGKILL')
    for (const pid of runners) {
      try { process.kill(pid, 'SIGKILL') } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    const [code, signal] = await bounded(once(host, 'close'), 'baseline process', 120_000)
    assert.equal(code, 0, `Baseline exited ${code ?? signal}`)
    assert.equal(runners.size, 0, 'Unreaped baseline runners')
    console.log(`Baseline passed in ${Math.round(performance.now() - start)} ms; no live runners`)
  } finally {
    stop()
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}

async function checkPreview(React, renderer, host, settings, children) {
  const { act, create } = renderer
  const { Context, remarkCodeComponents } = host.markdownRenderer
  const source = 'console.log("visible"); return "Aa"'
  let view
  function mount({ lang = 'JS', noteId = 'note-A', printMode = false, code = source } = {}) {
    act(() => {
      view?.unmount()
      const block = React.createElement(remarkCodeComponents.default,
        { lang, noteId, lineAt: 3, title: 'sample' }, code)
      view = create(React.createElement(Context.Provider, { value: { printMode } }, block))
    })
  }
  const buttons = () => view.root.findAllByType('button')
  const run = () => buttons()[0].props.onClick()
  const entries = () => view.root.findAllByType('pre').map(node => node.children.join(''))
  const status = () => view.root.findByProps({ className: 'code-runner__status' }).children.join('')
  try {
    mount({ lang: 'sql' })
    assert.equal(buttons().length, 0)
    assert.equal(view.root.findByType('code').children[0], source)
    mount()
    assert.equal(status(), 'Run this block to execute it inline.')
    assert.equal(children.length, 0, 'Rendering should not run code')
    await act(run)
    assert.deepEqual(entries(), ['visible', 'Aa'])
    mount()
    assert.deepEqual(entries(), ['visible', 'Aa'], 'Remount restores output')
    mount({ printMode: true })
    assert.equal(buttons()[0].props.disabled, true)
    assert.equal(status(), 'Execution is disabled in print mode.')
    await act(run)
    assert.deepEqual(entries(), [])
    assert.equal(children.length, 1, 'Print mode should not start a runner')

    // Both are historical defects, not requirements for new caches.
    mount({ noteId: 'note-B' })
    assert.deepEqual(entries(), ['visible', 'Aa'], 'Cross-note cache hit')
    mount({ code: source.replace('Aa', 'BB') })
    assert.deepEqual(entries(), ['visible', 'Aa'], 'Different code, identical 31-based hash')
    settings['code-runner.preserveOutput'] = false
    mount()
    assert.deepEqual(entries(), [])
    await act(run)
    assert.deepEqual(entries(), ['visible', 'Aa'])
    mount()
    assert.deepEqual(entries(), [])
    settings['code-runner.preserveOutput'] = true
    mount({ code: 'const n = 1' })
    await act(run)
    assert.equal(status(), 'Completed with no output.')

    const slow = 'await new Promise(r => setTimeout(r, 5000))'
    mount({ code: slow })
    let pending
    act(() => { pending = run() })
    assert.deepEqual(buttons().map(button => button.children[0]), ['Running...', 'Cancel'])
    assert.equal(buttons()[0].props.disabled, true)
    await act(async () => {
      buttons()[1].props.onClick()
      await pending
    })
    assert.deepEqual(entries(), ['JavaScript execution cancelled.'])
    settings['code-runner.timeoutMs'] = 1000
    mount({ code: slow })
    await act(run)
    assert.deepEqual(entries(), ['JavaScript execution timed out after 1000 ms.'])
    assert.equal(buttons()[0].props.disabled, false)
    console.log('Preview: manual run, fallback, print, cache hits/collisions, no output, cancel, timeout')
  } finally {
    act(() => view?.unmount())
  }
}

async function checkProcesses(runners, plugin, settings, children) {
  const js = (code, onEvent) => runners.runCode({ language: 'js', code, timeoutMs: 1000, onEvent })
  const py = (code, timeoutMs = 5000, onEvent) => runners.runCode({ language: 'py', code, timeoutMs, onEvent })
  const pending = async promise => {
    const marker = Symbol('pending')
    assert.equal(await Promise.race([promise, delay(350, marker)]), marker)
  }
  async function activePython() {
    let ready
    const started = new Promise(resolve => { ready = resolve })
    const handle = py('import asyncio\nprint("active", flush=True)\nawait asyncio.sleep(4)', 5000,
      event => { if (event.text === 'active') ready('active') })
    assert.equal(await Promise.race([started, handle.promise]), 'active')
    return handle
  }

  // A request made later is refused; two in the same turn both pass the busy check.
  for (const state of ['warm', 'cold']) {
    if (state === 'cold') runners.disposeRunners()
    const first = py('11', 200)
    const second = py('22', 200)
    assert.equal((await second.promise).resultText, '22')
    await pending(first.promise)
    assert.equal((await py('33').promise).resultText, '33')
    console.log(`Python ${state} race: 22, first still pending 350 ms later; 33 succeeded`)
  }
  const active = await activePython()
  const refused = py('44')
  await assert.rejects(refused.promise, { code: 'RUNNER_BUSY' })
  refused.cancel()
  await assert.rejects(active.promise, { code: 'RUN_CANCELLED' })

  const cold = performance.now()
  const stale = py('55', 200)
  assert.equal((await stale.promise).resultText, '55')
  const elapsed = Math.round(performance.now() - cold)
  assert.ok(elapsed > 200, 'Expected cold start to outlast the execution timer')
  console.log(`Python: cold success in ${elapsed} ms despite a 200 ms timeout`)
  const next = await activePython()
  stale.cancel()
  await assert.rejects(next.promise, { code: 'RUN_CANCELLED' })

  const cancelStart = performance.now()
  const cancelled = py('66')
  cancelled.cancel()
  await assert.rejects(cancelled.promise, { code: 'RUN_CANCELLED' })
  const runtime = children.at(-1)
  assert.equal((await py('77').promise).resultText, '77')
  assert.equal(children.at(-1), runtime)
  console.log(`Python: cold cancel + same-process recovery in ${Math.round(performance.now() - cancelStart)} ms`)
  runners.disposeRunners()

  settings['code-runner.preloadPython'] = true
  const count = children.length
  plugin.activate()
  assert.equal(children.length, count + 1, 'Preload on activation')
  await runners.preloadPythonRuntime()
  const running = await activePython()
  assert.equal(children.length, count + 1, 'Reuse the preloaded process')
  const late = js('await new Promise(r => setTimeout(r, 200)); return "late"')
  plugin.deactivate()
  await assert.rejects(running.promise, { code: 'RUNNER_STOPPED' })
  assert.equal((await late.promise).resultText, 'late')
  plugin.activate()
  const preload = runners.preloadPythonRuntime()
  const waiting = py('88')
  plugin.deactivate()
  await pending(Promise.race([preload, waiting.promise]))
  assert.ok(!live(children.at(-1)), 'Startup process terminated')
  console.log('Disposal: active Python stopped; JS returned late; startup promises pending after exit')

  const raw = []
  const result = await js(`process.stdout.write('raw out\\n')
process.stderr.write('raw err\\n')
module.exports = require('node:path').basename('folder/item')`, event => raw.push(event)).promise
  assert.equal(result.resultText, 'item')
  assert.deepEqual(raw, [])
  await assert.rejects(js('process.exit()').promise, { code: 'EXECUTION_FAILED', message: /disabled/ })
  await assert.rejects(js('await new Promise(() => {})').promise, { code: 'RUNNER_EXIT' })

  // A finite timer makes the leak observable without creating an unbounded runner.
  const leak = js('setTimeout(() => {}, 5000); return "done"')
  const child = children.at(-1)
  assert.equal((await leak.promise).resultText, 'done')
  leak.cancel()
  runners.disposeRunners()
  await delay(1200)
  assert.ok(live(child), 'JS process survived result, cancel, disposal and timeout')
  child.kill('SIGKILL')
  console.log('JS timer process still alive 1200 ms after result; forced cleanup')
}

async function probe() {
  const bundle = resolve(archive, 'lib/index.js')
  const require = createRequire(bundle)
  const React = require('react')
  const renderer = require('react-test-renderer')
  const children = []
  const exits = []
  function trackedSpawn(...args) {
    const child = spawn(...args)
    children.push(child)
    process.send({ pid: child.pid, started: true })
    exits.push((async () => {
      while (live(child)) await delay(20)
      process.send({ pid: child.pid, started: false })
    })())
    return child
  }

  const settings = {}
  const commands = []
  const components = { default: props => React.createElement('code', props), js: () => null }
  const inkdrop = {
    markdownRenderer: { Context: React.createContext({}), remarkCodeComponents: components },
    config: { get: key => settings[key] },
    commands: { dispatch: (_, command) => commands.push(command) },
    notifications: { addWarning: message => assert.fail(message) }
  }
  function hostRequire(id) {
    if (id === 'inkdrop') return inkdrop
    if (id === 'node:child_process') return { spawn: trackedSpawn }
    return require(id)
  }
  // Expose the pinned bundle's internal runner entry point to the harness only.
  const load = compileFunction(readFileSync(bundle, 'utf8') + '\nreturn require_runners()',
    ['require', 'module', '__dirname', 'inkdrop', 'document'], { filename: bundle })
  const module = {}
  const runners = load(hostRequire, module, dirname(bundle), inkdrop, { body: {} })
  const plugin = module.exports
  try {
    const { timeoutMs, preserveOutput, preloadPython } = plugin.config
    assert.deepEqual([timeoutMs.type, timeoutMs.default, timeoutMs.minimum], ['integer', 10000, 1000])
    assert.deepEqual([preserveOutput.type, preserveOutput.default], ['boolean', true])
    assert.deepEqual([preloadPython.type, preloadPython.default], ['boolean', false])
    const original = { ...components }
    plugin.activate()
    assert.notEqual(components.default, original.default)
    for (const lang of ['js', 'javascript', 'py', 'python']) assert.equal(components[lang], components.default)
    assert.deepEqual(commands, ['core:preview-render'])
    await checkPreview(React, renderer, inkdrop, settings, children)
    plugin.deactivate()
    assert.deepEqual(components, { ...original, javascript: null, py: null, python: null })
    assert.deepEqual(commands, ['core:preview-render', 'core:preview-render'])
    console.log('Corpus (wall ms):', await checkCorpus(runners.runCode, 'baseline'))
    await checkProcesses(runners, plugin, settings, children)
    settings['code-runner.preloadPython'] = false
    plugin.activate()
    const wrapped = components.default
    plugin.activate()
    plugin.deactivate()
    assert.equal(components.default, wrapped, 'Double activation loses original component')
  } finally {
    runners.disposeRunners()
    for (const child of children) {
      if (live(child)) child.kill('SIGKILL')
    }
    await bounded(Promise.all(exits), 'runner exits', 5000)
    console.log(`Confirmed exit of ${children.length} runner processes`)
  }
}

if (!process.env.NODE_TEST_CONTEXT && process.argv[1] && resolve(process.argv[1]) === filename) {
  if (process.send && process.argv[2] === '--probe') await probe()
  else await supervise()
}
