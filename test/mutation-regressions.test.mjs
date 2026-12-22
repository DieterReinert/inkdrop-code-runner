import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { setImmediate as drain } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { compileFunction } from 'node:vm'
import { build } from 'esbuild'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { formatPython } from '../src/python.js'
import { serve } from '../src/runtime.js'
import { blockKey } from '../src/services/output-cache.js'
import { createRunners, normalizeLanguage, normalizeTimeout } from '../src/services/runners.js'
import { limitOutput } from '../src/utils/format-value.js'

async function bundle(file, require = createRequire(import.meta.url)) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL(`../src/${file}`, import.meta.url))],
    loader: { '.js': 'jsx' }, external: ['react'],
    bundle: true, platform: 'node', format: 'cjs', write: false
  })
  const module = {}
  const load = compileFunction(outputFiles[0].text, ['module', 'require', '__dirname'])
  load(module, require, '.')
  return module.exports
}

test('output produced while preservation is off stays local when reenabled', async t => {
  const { createRunnableCodeBlock } = await bundle('components/RunnableCodeBlock.js')
  let preserve = false, view
  const cache = new Map()
  const writes = t.mock.method(cache, 'set')
  const Block = createRunnableCodeBlock({
    Context: React.createContext({ metadata: { _id: 'note' } }), Base: 'code',
    normalizeLanguage, isActive: () => true, cache,
    get: key => key === 'preserveOutput' ? preserve : 1000,
    runCode: () => ({ promise: Promise.resolve({ resultText: 'local' }), cancel() {} })
  })
  const render = () => React.createElement(Block, { lang: 'js', lineAt: 0 }, 'return "local"')
  act(() => { view = create(render()) })
  t.after(() => act(() => view.unmount()))
  await act(() => view.root.findByType('button').props.onClick())
  assert.deepEqual(view.root.findByType('pre').children, ['local'])
  assert.equal(writes.mock.callCount(), 0)
  preserve = true
  act(() => view.update(render()))
  assert.equal(view.root.findAllByType('pre').length, 0)
})

test('title changes isolate output even at the same note, line and source', () => {
  const key = title => blockKey({ metadata: { _id: 'note' } }, { lineAt: 0, meta: { title } }, 'js', 'return 1')
  assert.notEqual(key('first'), key('second'))
})

test('overflowing a signed timer does not turn a long wait into 1 ms', () => {
  assert.equal(normalizeTimeout(2147483648), 2147483647)
})

test('Python does not consume any of the four JavaScript slots', async () => {
  const languages = []
  const controller = createRunners(language => {
    languages.push(language)
    return { close() {} }
  })
  const pending = ['py', 'js', 'js', 'js', 'js', 'js'].map(language =>
    controller.runCode({ language, code: '1' }).promise)
  const outcomes = Promise.allSettled(pending)
  await controller.disposeRunners()
  assert.deepEqual(languages, ['py', 'js', 'js', 'js', 'js'])
  assert.equal((await outcomes).at(-1).reason.code, 'RUNNER_BUSY')
})

test('a refused cancellation and an obsolete timeout cannot stop the Python owner', async t => {
  const timers = t.mock.method(globalThis, 'setTimeout')
  let receive, requestId
  const controller = createRunners((_, listener) => {
    receive = listener
    return { send(message) { requestId = message.requestId }, close() {} }
  })
  t.after(controller.disposeRunners)
  const run = () => controller.runCode({ language: 'py', code: '1' })
  const first = run()
  const refused = run()
  await assert.rejects(refused.promise, { code: 'RUNNER_BUSY' })
  refused.cancel()
  receive({ type: 'ready' })
  const deadline = timers.mock.calls.at(-1).arguments[0]
  receive({ type: 'result', requestId, resultText: '1' })
  await assert.doesNotReject(first.promise)
  const next = run()
  deadline()
  receive({ type: 'result', requestId, resultText: '1' })
  await assert.doesNotReject(next.promise)
})

test('stdout and stderr share one text budget', () => {
  const events = []
  const emit = limitOutput(message => events.push(message.text))
  emit({ type: 'stdout', text: 'x'.repeat(65535) })
  emit({ type: 'stderr', text: 'yz' })
  assert.deepEqual(events.slice(1), ['y', '[Output truncated]'])
})

test('a completed request rejects late output even with budget left', async () => {
  const messages = []
  let late
  const receive = serve(async (_, emit) => {
    late = emit
    emit({ type: 'stdout', requestId: -1, text: 'before' })
    return 'x'.repeat(65537)
  }, message => messages.push(message))
  await receive({ type: 'execute', requestId: 7, code: 'example' })
  late({ type: 'stdout', text: 'after' })
  assert.deepEqual(messages.map(m => [m.type, m.requestId]), [['ready', undefined], ['stdout', 7], ['result', 7]])
  assert.equal(messages[2].resultText, 'x'.repeat(65536) + '\n[Output truncated]')
})

test('successful Python conversion disables nested proxy allocation', () => {
  let options
  const result = formatPython({
    toJs(value) { options = value; return [1, false] },
    destroy() {}
  })
  // Assertions inside toJs would be caught by the representation fallback.
  assert.equal(options.create_pyproxies, false)
  assert.deepEqual(JSON.parse(result), [1, false])
})

test('legacy close interrupts a busy child once and waits for process exit', async () => {
  // A responsive child also exits on stdin EOF. Model one too busy to read it,
  // then deliver the close event explicitly instead of spinning a real child.
  const signals = []
  const child = Object.assign(new EventEmitter(), {
    pid: 1, exitCode: null, signalCode: null, stdin: new PassThrough(),
    stdio: { 3: new PassThrough() }, kill: signal => signals.push(signal)
  })
  const require = createRequire(import.meta.url)
  const { createTransport } = await bundle('legacy/transport.js', id =>
    id === 'node:child_process' ? { spawn: () => child } : require(id))
  const transport = createTransport('js', assert.fail, assert.fail)
  let closed = false
  const pending = transport.close().then(() => { closed = true })
  transport.close()
  await drain()
  assert.deepEqual(signals, ['SIGKILL'])
  assert.equal(closed, false)
  child.emit('close')
  await pending
})
