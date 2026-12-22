import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test, { after, before } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { createRunners } from '../src/services/runners.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const scratch = join(root, '.amp/in/legacy')
await mkdir(scratch, { recursive: true })
const outdir = await mkdtemp(join(scratch, 'fixture-'))
after(() => rm(outdir, { recursive: true, force: true }))
let createTransport
before(async () => {
  await writeFile(join(outdir, 'package.json'), '{"type":"commonjs"}')
  await build({
    absWorkingDir: root,
    sourcemap: 'inline',
    entryPoints: ['src/legacy/transport.js', 'src/javascript-runner-process.js', 'src/python-runner-process.js'],
    entryNames: '[name]', outdir, bundle: true, platform: 'node', format: 'cjs', target: 'node18'
  })
  createTransport = createRequire(import.meta.url)(join(outdir, 'transport.js')).createTransport
})

function execute(t, code, language = 'js') {
  const logs = []
  let transport
  const outcome = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Runner did not respond')), 15000)
    t.after(() => clearTimeout(timeout))
    transport = createTransport(language, message => {
      if (message.type === 'ready') transport.send({ type: 'execute', requestId: 17, code })
      else if (['log', 'stdout', 'stderr'].includes(message.type)) logs.push(message)
      else resolve(message)
    }, reject)
  })
  t.after(() => transport.close())
  return { transport, outcome, logs }
}

test('only the protocol pipe carries messages; console and CommonJS exports use Node inspection', async t => {
  const { outcome, logs } = execute(t, `
    process.stdout.write('{"type":"result","requestId":17,"resultText":"fake"}\\n')
    console.warn('data', { list: [1, 2] })
    exports.answer = await Promise.resolve(require('node:path').basename('hello.js'))
  `)
  const { durationMs, ...result } = await outcome
  assert.deepEqual(logs, [{ type: 'log', level: 'warn', requestId: 17, text: 'data { list: [ 1, 2 ] }' }])
  assert.deepEqual(result, { type: 'result', requestId: 17, resultText: "{ answer: 'hello.js' }" })
  assert.ok(Number.isFinite(durationMs) && durationMs >= 0)
})

test('return takes precedence over module.exports, including across pipe chunks', async t => {
  const text = '☕'.repeat(23000)
  const { outcome } = execute(t, `module.exports = false; return '${text}'`)
  assert.equal((await outcome).resultText, text)
})

test('a loop cannot strand earlier output and the truncation marker in the child queue', async t => {
  const runners = createRunners(createTransport)
  t.after(runners.disposeRunners)
  const output = []
  const request = runners.runCode({ language: 'js', timeoutMs: 1000,
    code: `console.log('x'.repeat(70000)); while(true){}`,
    onEvent: e => output.push(e.text) })
  await assert.rejects(request.promise, { code: 'RUN_TIMEOUT' })
  assert.equal(output[0]?.length, 65536)
  assert.equal(output[1], '[Output truncated]')
})

test('runtime and syntax errors point to the original code block', async t => {
  const { outcome } = execute(t, 'await Promise.resolve()\nthrow new TypeError("bad input")')
  const { stack, ...error } = await outcome
  assert.deepEqual(error, { type: 'error', requestId: 17, name: 'TypeError', message: 'bad input' })
  assert.match(stack, /inkdrop-code-runner\.js:2:/)
  const syntax = await execute(t, 'const = 1').outcome
  assert.equal(syntax.name, 'SyntaxError')
  assert.match(syntax.stack, /inkdrop-code-runner\.js:1/)
})

test('a real unexpected process exit fails the transport', async t => {
  const { outcome } = execute(t, `require('node:process').exit(23)`)
  await assert.rejects(outcome, /exited.*23/i)
})

test('spawn can fail before Node creates the pipes', async t => {
  const child = new EventEmitter()
  t.mock.method(childProcess, 'spawn', () => child)
  const errors = []
  const transport = createTransport('js', assert.fail, error => errors.push(error))
  const failure = new Error('EMFILE')
  child.emit('error', failure)
  child.emit('close')
  await transport.close()
  assert.deepEqual(errors, [failure])
})

test('a missing local Python runtime reports a fatal startup error, not ready', async t => {
  const { outcome } = execute(t, '3 + 4', 'py')
  const error = await outcome
  assert.equal(error.type, 'fatal')
  assert.match(error.message, /pyodide\.js/)
})

test('local Python streams output without exposing Node globals through js', async t => {
  const assets = join(outdir, 'pyodide')
  await mkdir(assets)
  t.after(() => rm(assets, { recursive: true, force: true }))
  for (const file of ['pyodide.js', 'pyodide.asm.js', 'pyodide.asm.wasm', 'pyodide-lock.json']) {
    await copyFile(join(root, 'node_modules/pyodide', file), join(assets, file))
  }
  const stdlib = join(assets, 'python_stdlib.zip')
  for (const corrupt of [false, true]) {
    if (corrupt) await writeFile(stdlib, 'wrong version')
    const failure = await execute(t, '3 + 4', 'py').outcome
    assert.equal(failure.type, 'fatal')
    assert.match(failure.message, /python_stdlib\.zip/)
  }
  await copyFile(join(root, 'node_modules/pyodide/python_stdlib.zip'), stdlib)
  const { outcome, logs } = execute(t, `import js, sys
assert not hasattr(js, 'process') and not hasattr(js, 'require')
print('hello')
print('warning', file=sys.stderr)
6 * 7`, 'py')
  assert.equal((await outcome).resultText, '42')
  assert.deepEqual(logs, [
    { type: 'stdout', requestId: 17, text: 'hello' },
    { type: 'stderr', requestId: 17, text: 'warning' }
  ])
})

test('close reaps a runner even when a timer would keep it alive', async t => {
  const { transport, outcome } = execute(t, 'setInterval(() => {}, 1000); return process.pid')
  const pid = Number((await outcome).resultText)
  assert.ok(pid > 0 && pid !== process.pid)
  assert.ok(process.kill(pid, 0))
  const closed = transport.close()
  assert.equal(transport.close(), closed)
  await closed
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})

test('closing before ready absorbs pending errors and detaches listeners', async t => {
  const spawn = t.mock.method(childProcess, 'spawn')
  const notifications = []
  const capture = value => notifications.push(value)
  const transport = createTransport('js', capture, capture)
  const child = spawn.mock.calls[0].result
  const closed = transport.close()
  const sources = [child, child.stdin, child.stdio[3]]
  for (const source of sources) source.emit('error', new Error('late'))
  await closed
  assert.deepEqual(notifications, [])
  assert.ok(child.stdin.closed && child.stdio[3].closed)
  for (const source of sources) assert.equal(source.listenerCount('error'), 0)
  assert.equal(child.stdio[3].listenerCount('data'), 0)
})
