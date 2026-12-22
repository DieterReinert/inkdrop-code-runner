import test from 'node:test'
import assert from 'node:assert/strict'
import { loadPyodide } from 'pyodide'
import { createPython, formatPython } from '../src/python.js'

test('conversion always destroys the result, including nested proxy and conversion failures', () => {
  let disposed = 0
  const value = {
    destroy() { disposed++ },
    toJs({ create_pyproxies }) { assert.equal(create_pyproxies, false); throw Error('not convertible') },
    toString() { return 'fallback' }
  }
  assert.equal(formatPython(value), 'fallback')
  assert.equal(disposed, 1)
  value.toString = () => { throw Error('bad repr') }
  assert.throws(() => formatPython(value), /bad repr/)
  assert.equal(disposed, 2)
})

test('real Python: globals, async, streams, delayed output and recovery', { timeout: 30000 }, async () => {
  const py = await loadPyodide({ jsglobals: Object.create(null) })
  const execute = await createPython(py)
  const entries = []
  const run = code => execute(code, m => entries.push([m.type, m.text]))
  assert.equal(await run('import statistics\nstatistics.median([3,7,11])'), '7')
  assert.equal(await run('x = 1'), '')
  assert.equal(await run('"x" in globals()'), 'false')
  assert.equal(await run('None'), '')
  assert.equal(await run('0'), '0')
  assert.equal(await run('"안녕하세요 日本語 😅"'), '안녕하세요 日本語 😅')
  assert.deepEqual(JSON.parse(await run('{"a": [(1, False), {}]}')), { a: [[1, false], {}] })
  assert.equal(await run('import js\nhasattr(js, "process")'), 'false')
  await assert.rejects(run('import nonexistent_offline_package'), /ModuleNotFoundError/)
  await assert.rejects(run('if :'), /SyntaxError/)
  await assert.rejects(run('print("start")\n1/0'), /line 2[\s\S]*ZeroDivisionError/)
  await run('import sys\nprint("a",end="")\nprint("b",file=sys.stderr)\nprint("partial",end="")')
  assert.deepEqual(entries.splice(0), [['stdout','start'], ['stdout','a'], ['stderr','b'], ['stdout','partial']])
  // Signal a previous task during the next execution rather than guessing a delay.
  await run(`import asyncio
asyncio.barrier = asyncio.Event()
async def later():
    await asyncio.barrier.wait()
    print('wrong owner')
asyncio.pending_test = asyncio.create_task(later())`)
  assert.equal(await run(`import asyncio
asyncio.barrier.set()
await asyncio.pending_test
del asyncio.pending_test, asyncio.barrier
print('second')
3 + 4`), '7')
  assert.deepEqual(entries, [['stdout', 'second']])
})
