import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { createJavaScript } from '../src/modern/quickjs.js'

const wasm = await readFile(new URL(import.meta.resolve('@jitl/quickjs-wasmfile-release-sync/wasm')))
const execute = await createJavaScript(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength))

test('only explicit returns produce results, including awaited and returned promises', async () => {
  assert.equal(await execute('3 + 4'), '')
  assert.equal(await execute('return Promise.resolve(await Promise.resolve(42))'), '42')
  assert.equal(await execute('return false'), 'false')
  assert.equal(await execute('return null'), 'null')
  assert.equal(await execute('return "café\\n☕\\0after"'), 'café\n☕\0after')
  assert.equal(await execute('return { value: 5 }'), '{\n  "value": 5\n}')
})

test('every execution has fresh globals and no host, network or worker APIs', async () => {
  await execute('globalThis.stale = true')
  const result = await execute(`
    return ['stale', 'process', 'require', 'module', 'Buffer', 'fetch', 'XMLHttpRequest',
      'WebSocket', 'Worker', 'document', 'window', 'self', 'postMessage', 'close', 'inkdrop']
      .filter(name => name in globalThis)
  `)
  assert.equal(result, '[]')
  await assert.rejects(execute('return import("node:fs")'), /could not load module/)
})

test('guest errors retain their own name, message and stack without host frames', async () => {
  await assert.rejects(execute('const = 1'), { name: 'SyntaxError', stack: /code-block\.js/ })
  await assert.rejects(execute(`
    await Promise.resolve()
    function fail() { throw new TypeError('bad input') }
    fail()
  `), error => {
    assert.ok(error instanceof Error)
    assert.equal(error.name, 'TypeError')
    assert.equal(error.message, 'bad input')
    assert.match(error.stack, /TypeError: bad input\n\s+at fail \(code-block\.js:/)
    assert.doesNotMatch(error.stack, /Host:|node_modules/)
    return true
  })
  await assert.rejects(execute('throw "oops"'), { message: 'oops', stack: /oops/ })
  await assert.rejects(execute('throw undefined'), { message: 'undefined' })
  await assert.rejects(execute('return Promise.reject({ reason: 5 })'), /"reason": 5/)
})

test('console is synchronous, accepts mixed values and only emits log messages', async () => {
  const events = []
  const pending = execute(`
    console.log('a\\0b', 3, false, null, undefined)
    console.info({ type: 'result' })
    console.warn('careful')
    console.error('error')
    console.debug('debug')
    throw new Error('later')
  `, message => events.push(message))
  assert.deepEqual(events, [
    { type: 'log', level: 'log', text: 'a\0b 3 false null undefined' },
    { type: 'log', level: 'info', text: '{\n  "type": "result"\n}' },
    { type: 'log', level: 'warn', text: 'careful' },
    { type: 'log', level: 'error', text: 'error' },
    { type: 'log', level: 'debug', text: 'debug' }
  ])
  await assert.rejects(pending, /later/)
})

test('console truncates once per run and stops formatting further arguments', async () => {
  const events = []
  const result = await execute(`
    for (let i = 0; i < 202; i++) console.debug(i)
    let formatted = false
    console.error({ get costly() { formatted = true } })
    return formatted
  `, message => events.push(message.text))
  assert.equal(result, 'false')
  assert.equal(events.length, 201)
  assert.equal(events[199], '199')
  assert.match(events[200], /truncated/)

  const big = []
  await execute(`console.warn('😀'.repeat(33000)); console.log('ignored')`, m => big.push(m.text))
  assert.equal(big.length, 2)
  assert.equal(big[0], '😀'.repeat(32768))
  assert.match(big[1], /truncated/)
})

test('non-JSON values remain readable without treating shared references as cycles', async () => {
  const events = []
  const result = await execute(`
    const shared = { count: 9007199254740993n }
    const value = { left: shared, right: shared, when: new Date(0), pattern: /abc/gi,
      data: new Uint8Array([1, 2]), fn: function hello() {} }
    value.self = value
    console.log(shared.count, value.when, value.pattern, value.data, value.fn)
    return value
  `, m => events.push(m.text))
  assert.deepEqual(events, [
    '9007199254740993n 1970-01-01T00:00:00.000Z /abc/gi Uint8Array [1, 2] [Function: hello]'
  ])
  assert.deepEqual(JSON.parse(result), {
    left: { count: '9007199254740993n' }, right: { count: '9007199254740993n' },
    when: '1970-01-01T00:00:00.000Z', pattern: '/abc/gi', data: 'Uint8Array [1, 2]',
    fn: '[Function: hello]', self: '[Circular]'
  })
})

test('timers pass arguments, respect cancellation and drain promises between callbacks', { timeout: 3000 }, async () => {
  const events = []
  const result = await execute(`
    clearTimeout(setTimeout(() => console.error('cancelled'), 0))
    clearImmediate(setImmediate(() => console.error('cancelled')))
    await new Promise(resolve => setImmediate(resolve))
    return new Promise(resolve => {
      let total = 0
      const id = setInterval(async amount => {
        total += amount
        console.log(total)
        await Promise.resolve()
        console.info('microtask')
        if (total === 4) {
          clearInterval(id)
          setTimeout(resolve, 1, total + 1)
        }
      }, 1, 2)
    })
  `, m => events.push(m.text))
  assert.equal(result, '5')
  assert.deepEqual(events, ['2', 'microtask', '4', 'microtask'])
})

test('synchronous timer exceptions reject the pending block, but detached timers do not keep it alive', async () => {
  await assert.rejects(execute(`
    return new Promise(() => setTimeout(() => { throw new Error('timer failure') }))
  `), { message: 'timer failure', stack: /code-block\.js/ })
  assert.equal(await execute('setInterval(() => { throw Error("late") }, 0); return 1'), '1')
  await assert.rejects(execute('setTimeout("alert(1)")'), { name: 'TypeError' })
})
