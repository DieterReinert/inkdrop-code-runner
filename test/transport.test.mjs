import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { attachJsonLineStream, writeJsonLine } from '../src/utils/json-lines.js'
import { createRunners } from '../src/services/runners.js'
import { install, readAsset } from '../src/modern/assets.js'
import { startWorker } from '../src/modern/worker.js'

const hooks = registerHooks({
  resolve(id, context, next) {
    if (id === 'inkdrop') return { shortCircuit: true, url: 'data:text/javascript,export {win32 as path} from "node:path"' }
    return next(id, context)
  }
})
const { createTransport } = await import('../src/modern/transport.js')
hooks.deregister()

test('JSON lines preserve all UTF-8 splits, multi-line data and message order', () => {
  const expected = [{ text: '🎶\n漢字\r\n{"type":"ready"}' }, { type: 'result' }]
  const bytes = Buffer.from(expected.map(m => JSON.stringify(m) + '\r\n').join(''))
  for (let split = 0; split <= bytes.length; split++) {
    const stream = new PassThrough(), received = []
    const detach = attachJsonLineStream(stream, message => received.push(message), assert.fail)
    stream.write(bytes.subarray(0, split))
    stream.write(bytes.subarray(split))
    assert.deepEqual(received, expected)
    detach()
    assert.equal(stream.listenerCount('data'), 0)
    stream.end('{}\n')
    assert.deepEqual(received, expected)
  }
})

test('broken frames stop delivery, including a huge unterminated line', () => {
  for (const chunk of ['\n{}\n', 'not-json\n{}\n', 'x'.repeat(2 ** 21)]) {
    const stream = new PassThrough(), failures = []
    const detach = attachJsonLineStream(stream, assert.fail, error => failures.push(error))
    stream.write(chunk)
    detach()
    assert.equal(failures.length, 1)
    assert.throws(() => writeJsonLine(stream, { bad: 3n }), /BigInt/)
    stream.destroy()
  }
})

function workerFixture(t, readFile) {
  const workers = []
  globalThis.Worker = class {
    constructor(url, options) {
      assert.equal(options.type, 'module')
      assert.match(url.pathname, /\/(javascript|python)-worker\.js$/)
      this.started = Promise.withResolvers()
      workers.push(this)
    }
    postMessage(data, transfer) {
      this.data = structuredClone(data, { transfer })
      this.started.resolve(this.data)
    }
    terminate() {
      assert.equal(this.onerror, null)
      assert.equal(this.onmessageerror, null)
      assert.ok(!this.dead)
      this.dead = true
      this.data?.port.close()
    }
  }
  const env = { packages: { getLoadedPackage: () => ({ path: 'C:\\試験 空白\\code-runner' }) }, fs: { readFile } }
  const controller = createRunners((...args) => createTransport(...args, env))
  t.after(async () => {
    delete globalThis.Worker
    await controller.disposeRunners()
    assert.ok(workers.every(w => w.dead))
  })
  return { workers, ...controller, run: () => controller.runCode({ language: 'js', code: 'return 7' }) }
}

test('only the requested view is transferred, not adjacent bytes from the host', async t => {
  const { workers, run } = workerFixture(t, async path => {
    assert.equal(path, 'C:\\試験 空白\\code-runner\\lib\\quickjs.wasm')
    return Buffer.from([1, 2, 3, 4]).subarray(1, 3)
  })
  const request = run()
  const outcome = request.promise.catch(error => error)
  const { port, assets } = await Promise.race([workers[0].started.promise, outcome.then(value => { throw value })])
  assert.deepEqual([...new Uint8Array(assets['quickjs.wasm'])], [2, 3])
  port.onmessage = ({ data }) => port.postMessage({ type: 'result', requestId: data.requestId, resultText: '7' })
  port.postMessage({ type: 'ready' })
  assert.equal((await outcome).resultText, '7')
})

test('broken worker channels and shutdown during reads retire only their own generation', async t => {
  const read = Promise.withResolvers()
  const { workers, run, preloadPythonRuntime, disposeRunners } = workerFixture(t, () => read.promise)
  const first = run()
  workers[0].onmessageerror()
  await assert.rejects(first.promise, /Invalid message/)
  const second = run()
  workers[1].onerror({ preventDefault() {}, message: 'blocked by policy' })
  await assert.rejects(second.promise, /blocked by policy/)
  const preload = preloadPythonRuntime()
  await disposeRunners()
  await assert.rejects(preload, { code: 'RUNNER_STOPPED' })
  read.resolve(new Uint8Array(8))
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(workers.every(w => w.dead && !w.data))
})

test('workers report initialization, port and WASM failures without retrying', async t => {
  globalThis.self = {}
  t.after(() => { delete globalThis.self })
  const received = []
  const port = { postMessage: m => received.push(m) }
  startWorker(async () => { throw Error('WASM compilation failed') })
  await self.onmessage({ data: { port, assets: {} } })
  assert.equal(self.onmessage, null)
  port.onmessageerror()
  assert.deepEqual(received, [{ type: 'fatal', message: 'WASM compilation failed' },
    { type: 'fatal', message: 'Could not read the execution request.' }])
  startWorker(async () => async () => '7')
  await self.onmessage({ data: { port, assets: {} } })
  await port.onmessage({ data: { type: 'execute', requestId: 42, code: '3+4' } })
  assert.equal(received.at(-1).requestId, 42)
  assert.equal(received.at(-1).resultText, '7')
})

test('Pyodide assets are one-shot and unknown URLs have no network fallback', async () => {
  const url = new URL('../src/modern/a.wasm', import.meta.url)
  const assets = { 'a.wasm': new ArrayBuffer(8) }
  install(assets)
  assert.deepEqual(assets, {})
  assert.equal((await readAsset(url)).headers.get('content-type'), 'application/wasm')
  await assert.rejects(readAsset(url), /not bundled/)
  await assert.rejects(readAsset('https://example.invalid/python'), /not bundled/)
})
