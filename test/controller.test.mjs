import test from 'node:test'
import assert from 'node:assert/strict'
import { createRunners, normalizeTimeout } from '../src/services/runners.js'
import { serve } from '../src/runtime.js'
import { limitOutput, serializeError } from '../src/utils/format-value.js'

function setup(t) {
  const transports = []
  const controller = createRunners((language, receive, fail) => {
    const fake = {
      language, receive, fail, closed: 0, sent: [],
      send(message) { this.sent.push(message) },
      close() { this.closed++ },
      ready() { receive({ type: 'ready' }) },
      result(text = '7') { receive({ type: 'result', resultText: text, requestId: this.sent.at(-1).requestId }) }
    }
    transports.push(fake)
    return fake
  })
  t.after(controller.disposeRunners)
  return { ...controller, transports, run: (language = 'py', onEvent) => controller.runCode({ language, code: '3+4', onEvent, timeoutMs: 1000 }) }
}

test('preload shares Python; busy and obsolete handles never cancel the next owner', async t => {
  const { run, preloadPythonRuntime, transports } = setup(t)
  const preload = preloadPythonRuntime()
  const a = run(), b = run('Python')
  assert.equal(transports.length, 1)
  await assert.rejects(b.promise, { code: 'RUNNER_BUSY' })
  b.cancel()
  const [py] = transports
  py.ready(); py.ready()
  await preload
  assert.equal(py.sent.length, 1)
  py.result()
  assert.equal((await a.promise).resultText, '7')
  const c = run()
  a.cancel()
  await Promise.resolve()
  assert.equal(py.closed, 0)
  py.receive({ type: 'error', requestId: py.sent[0].requestId, message: 'obsolete' })
  py.result('8')
  assert.equal((await c.promise).resultText, '8')
})

test('disposal during initialization settles all waiters; late ready cannot dispatch', async t => {
  const { run, transports, preloadPythonRuntime, disposeRunners } = setup(t)
  const pending = [preloadPythonRuntime(), run().promise, run('js').promise]
  disposeRunners(); disposeRunners()
  for (const transport of transports) {
    transport.ready()
    assert.equal(transport.sent.length, 0)
    assert.equal(transport.closed, 1)
  }
  for (const p of [...pending, run().promise]) await assert.rejects(p, { code: 'RUNNER_STOPPED' })
})

test('shutdown waits for a previously cancelled child to close its last stream', async () => {
  const barrier = Promise.withResolvers()
  const runners = createRunners(() => ({ close: () => barrier.promise }))
  const a = runners.runCode({ language: 'js', code: '' })
  const cancelled = assert.rejects(a.promise, { code: 'RUN_CANCELLED' })
  a.cancel()
  let closed = false
  const shutdown = runners.disposeRunners().then(() => { closed = true })
  await new Promise(resolve => setImmediate(resolve))
  const early = closed
  barrier.resolve()
  await Promise.all([shutdown, cancelled])
  assert.equal(early, false)
})

test('cancelled generation cannot send output or crash its replacement', async t => {
  const { run, transports } = setup(t)
  const a = run(), logs = []
  a.cancel(); a.cancel()
  await assert.rejects(a.promise, { code: 'RUN_CANCELLED' })
  const b = run('py', m => logs.push(m.text))
  const [first, next] = transports
  next.ready(); first.ready()
  await Promise.resolve()
  const requestId = next.sent[0].requestId
  first.receive({ requestId, type: 'stdout', text: 'wrong' })
  first.fail(new Error('wrong'))
  next.receive({ requestId, type: 'stdout', text: 'ok' })
  next.result()
  next.receive({ requestId, type: 'stdout', text: 'late' })
  assert.deepEqual(logs, ['ok'])
  assert.equal((await b.promise).resultText, '7')
})

test('deadlines are independent, including at the exact 1,000 ms boundary', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  assert.deepEqual([undefined, 999, 1000, 1001, NaN, 10000].map(normalizeTimeout), [10000, 1000, 1000, 1001, 10000, 10000])
  const { run, transports } = setup(t)
  const a = run()
  t.mock.timers.tick(29999)
  transports[0].ready()
  await Promise.resolve()
  t.mock.timers.tick(999)
  assert.equal(transports[0].closed, 0)
  t.mock.timers.tick(1)
  transports[0].result()
  await assert.rejects(a.promise, { code: 'RUN_TIMEOUT' })
  assert.equal(transports[0].closed, 1)
  const b = run()
  t.mock.timers.tick(30001)
  await assert.rejects(b.promise, { code: 'STARTUP_TIMEOUT' })
})

test('construction, initialization, dispatch and exit failures release ownership', async t => {
  const bad = createRunners(() => { throw Error('blocked') })
  await assert.rejects(bad.runCode({ language: 'js', code: 'return 1' }).promise, /blocked/)
  const { run, transports, preloadPythonRuntime } = setup(t)
  const init = preloadPythonRuntime()
  transports[0].receive({ type: 'fatal', message: 'missing assets' })
  await assert.rejects(init, /missing assets/)
  const a = run()
  transports[1].send = () => { throw Error('broken pipe') }
  transports[1].ready()
  await assert.rejects(a.promise, /broken pipe/)
  const b = run()
  transports[2].fail(Error('exit'))
  await assert.rejects(b.promise, /exit/)
  assert.deepEqual(transports.map(x => x.closed), [1, 1, 1])
})

test('JavaScript has four independent slots, separate from Python', async t => {
  const { run, transports } = setup(t)
  const batch = Array.from({ length: 4 }, () => run('js'))
  await assert.rejects(run('js').promise, { code: 'RUNNER_BUSY' })
  batch.push(run())
  batch[1].cancel()
  await assert.rejects(batch[1].promise, { code: 'RUN_CANCELLED' })
  for (const [i, port] of transports.entries()) {
    if (i === 1) continue
    port.ready(); await Promise.resolve(); port.result(String(i))
    assert.equal((await batch[i].promise).resultText, String(i))
  }
})

test('output limits keep exact prefixes, one marker, and complete Unicode characters', () => {
  for (const n of [65535, 65536, 65537]) {
    const out = [], emit = limitOutput(m => out.push(m.text))
    emit({ type: 'log', text: 'x'.repeat(n) })
    assert.equal(out[0].length, Math.min(n, 65536))
    assert.equal(out.length, n > 65536 ? 2 : 1)
  }
  const out = [], emit = limitOutput(m => out.push(m.text))
  emit({ type: 'log', text: 'x'.repeat(65535) + '😀' })
  assert.equal(out[0].length, 65535)
  assert.match(out[1], /truncated/)
  assert.ok(serializeError({ toString() { throw Error() } }).message)
})

test('producer stops a log flood and discards output after completion', async () => {
  const out = []
  let late
  const receive = serve(async (_, emit) => {
    late = emit
    for (let i = 0; i < 500; i++) emit({ type: 'stdout', text: String(i) })
    return '0'
  }, m => out.push(m))
  await receive({ type: 'execute', requestId: 4, code: '0' })
  late({ type: 'stdout', text: 'late' })
  assert.equal(out.length, 203)
  assert.equal(out[200].text, '199')
  assert.match(out[201].text, /truncated/)
  assert.equal(out[202].resultText, '0')
})
