import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as drain } from 'node:timers/promises'
import fc from 'fast-check'
import { createRunners, normalizeLanguage, normalizeTimeout } from '../src/services/runners.js'
import { blockKey, rememberOutput } from '../src/services/output-cache.js'
import { limitOutput } from '../src/utils/format-value.js'

const extended = process.env.EXTENDED === '1'
const properties = extended ? 50_000 : 1_000
const transformations = extended ? 10_000 : 250
const sequences = extended ? 5_000 : 100
const options = numRuns => ({
  numRuns, seed: Number(process.env.FC_SEED ?? 0x51a7e), path: process.env.FC_PATH ?? '',
  includeErrorInReport: true
})

const unicode = fc.string({ unit: 'binary', maxLength: 12 })
const language = fc.constantFrom('js', 'javascript', 'py', 'python')
const milliseconds = fc.oneof(fc.integer(), fc.double(),
  fc.constantFrom(undefined, null, NaN, Infinity, '2500', 999, 1000, 1001, 2147483648))
const units = fc.oneof(fc.integer({ min: 0, max: 70_000 }), fc.constantFrom(65534, 65535, 65536, 65537))
const marker = { type: 'stderr', text: '[Output truncated]' }

// Shrink compact descriptions rather than 65,536-character counterexamples.
const stream = fc.record({
  samples: fc.array(unicode, { minLength: 1, maxLength: 6 }),
  before: fc.oneof(fc.integer({ min: 0, max: 204 }), fc.constantFrom(0, 1, 198, 199, 200, 201)),
  units, together: fc.boolean(), tail: unicode
})

function checkOutput({ samples, before, units, together, tail }) {
  const texts = Array.from({ length: before }, (_, i) => samples[i % samples.length])
  const body = 'x'.repeat(Math.max(0, units - texts.join('').length))
  if (together) texts.push(body + '🚀' + tail)
  else texts.push(body, '🚀' + tail)
  const kinds = [{ type: 'log', level: 'info' }, { type: 'stdout' }, { type: 'stderr' }]
  const messages = texts.map((text, i) => ({ ...kinds[i % 3], text }))

  // The oracle finds the first invalid prefix of the whole input, independently
  // of the limiter's per-message counters. Inputs contain Unicode scalars only.
  let size = 0
  const cut = texts.findIndex((text, i) => i === 200 || (size += text.length) > 65536)
  const expected = messages.slice(0, cut < 0 ? messages.length : cut)
  if (cut >= 0) {
    const room = 65536 - texts.slice(0, cut).join('').length
    if (cut < 200 && room > 0) {
      const part = texts[cut].slice(0, room)
      expected.push({ ...messages[cut], text: part.isWellFormed() ? part : part.slice(0, -1) })
    }
    expected.push(marker)
  }
  const actual = []
  const emit = limitOutput(message => actual.push(message))
  assert.equal(emit.full, false)
  for (const [i, message] of messages.entries()) {
    emit({ ...message })
    assert.equal(emit.full, cut >= 0 && i >= cut)
  }
  assert.deepEqual(actual, expected)
}

const block = fc.record({
  note: unicode, title: unicode, line: fc.integer({ min: 1, max: 100_000 }),
  lang: fc.constantFrom('js', 'py'), body: unicode
})

function checkIdentity({ note, title, line, lang, body }) {
  const metadata = { _id: `note:${note}` }
  const props = { lineAt: line, title }
  const code = `${body}Aa\n`
  const key = blockKey({ metadata }, props, lang, code)
  const keys = [key,
    blockKey({ metadata: { _id: metadata._id + ':' } }, props, lang, code),
    blockKey({ metadata }, { ...props, lineAt: line + 1 }, lang, code),
    blockKey({ metadata }, { ...props, title: title + ':' }, lang, code),
    blockKey({ metadata }, props, lang === 'js' ? 'py' : 'js', code),
    blockKey({ metadata }, props, lang, `${body}BB\n`) // old hash collision
  ]
  assert.ok(keys.every(key => key != null))
  assert.equal(new Set(keys).size, keys.length)

  const node = { type: 'code', lang: lang === 'js' ? 'JavaScript' : 'PYTHON',
    value: code.slice(0, -1), position: { start: { line } } }
  const inferred = (...children) => blockKey({ metadata, mdast: {
    type: 'root', children: [{ type: 'blockquote', children }]
  } }, { meta: { title } }, lang, code)
  const cache = new Map()
  rememberOutput(cache, key, 'saved')
  assert.equal(cache.get(inferred(node)), 'saved')
  const ambiguous = inferred(node, { ...node, position: { start: { line: line + 1 } } })
  assert.equal(ambiguous, null)
  assert.equal(blockKey({}, props, lang, code), null)
  rememberOutput(cache, ambiguous, 'unsafe')
  assert.equal(cache.size, 1)
}

test(`properties: normalization, output prefixes and cache identity (${properties})`, () => {
  fc.assert(fc.property(fc.oneof(language, unicode), milliseconds, stream, block, (name, ms, input, identity) => {
    const canonical = /^(js|javascript)$/i.test(name.trim()) ? 'js'
      : /^(py|python)$/i.test(name.trim()) ? 'py' : null
    assert.equal(normalizeLanguage(name), canonical)
    const expected = !Number.isFinite(ms) ? 10000 : ms < 1000 ? 1000
      : ms > 2147483647 ? 2147483647 : Math.floor(ms)
    assert.equal(normalizeTimeout(ms), expected)
    checkOutput(input)
    checkIdentity(identity)
  }), options(properties))
})

function joinedOutput(chunks) {
  const out = []
  const emit = limitOutput(message => out.push(message))
  for (const text of chunks) emit({ type: 'stdout', text })
  if (emit.full) assert.deepEqual(out.pop(), marker)
  return { text: out.map(m => m.text).join(''), full: emit.full }
}

const terminals = ['result', 'error', 'cancel', 'timeout', 'dispose']
const withFailure = [...terminals, 'fail']

test(`metamorphic: settings, output, preload and stale messages (${transformations})`, async t => {
  const timers = installClock(t)
  const end = fc.constantFrom(...withFailure)
  await fc.assert(fc.asyncProperty(language, milliseconds, units, unicode, end, async (name, ms, n, tail, op) => {
    assert.equal(normalizeLanguage(` \t${name.toUpperCase()}\n`), normalizeLanguage(name))
    assert.equal(normalizeTimeout(normalizeTimeout(ms)), normalizeTimeout(ms))
    const left = 'a' + 'b'.repeat(n)
    const right = '🎲' + tail
    const original = joinedOutput([left + right])
    assert.deepEqual(joinedOutput([left, right]), original)
    const saturated = [left, right, 'z'.repeat(65537)]
    const prefix = joinedOutput(saturated)
    assert.equal(prefix.full, true)
    assert.deepEqual(joinedOutput([...saturated, right, left]), prefix)

    // Preloading Python changes which port handles JS, but not the observation
    // of either language. Unrelated messages must not change a live request.
    const kind = name.startsWith('j') ? 'js' : 'py'
    const port = kind === 'py' ? 0 : 1
    const event = { type: 'stdout', text: tail }
    const plain = await replay(timers, [[kind], ['ready', 0], ['emit', 0, event], [op, 0, 0]])
    const noisy = await replay(timers, [['preload'], [kind], ['ready', port], ['wrongId', port],
      ['emit', port, event], [op, port, 0]])
    assert.deepEqual(noisy, plain)
  }), options(transformations))
})

// The model knows only admission, owners and externally visible history. Port
// and handle numbers are allocation ordinals, never production request IDs.
const initial = () => ({ stopped: false, ports: [], runs: [], preloads: [] })
const rejection = {
  cancel: 'RUN_CANCELLED', timeout: 'RUN_TIMEOUT', expire: 'STARTUP_TIMEOUT',
  error: 'EXECUTION_FAILED', fail: 'RUNNER_ERROR', dispose: 'RUNNER_STOPPED'
}

function advance(state, [op, i, value]) {
  const { ports, runs, preloads } = state
  if (op === 'activate') {
    state.stopped = false
  } else if (op === 'js' || op === 'py' || op === 'preload') {
    const language = op === 'js' ? 'js' : 'py'
    const live = ports.filter(p => p.language === language && !p.closed)
    const busy = language === 'py' ? live[0]?.owner != null : live.length >= 4
    const refused = state.stopped ? 'RUNNER_STOPPED' : busy && op !== 'preload' ? 'RUNNER_BUSY' : null
    if (op === 'preload') preloads.push(refused ?? (live[0]?.ready ? 'ready' : null))
    else runs.push({ outcome: refused, events: [] })
    if (refused) return
    let port = language === 'py' && live[0]
    if (!port) {
      port = { language, ready: false, closed: false, owner: null, sent: [] }
      ports.push(port)
    }
    if (op !== 'preload') {
      port.owner = runs.length - 1
      if (port.ready) port.sent.push(port.owner)
    }
  } else if (op === 'dispose') {
    state.stopped = true
    for (const port of ports) {
      port.closed = true
      port.owner = null
    }
    for (const run of runs) run.outcome ??= 'RUNNER_STOPPED'
    state.preloads = preloads.map(x => x ?? 'RUNNER_STOPPED')
  } else if (!['stale', 'obsolete', 'wrongId'].includes(op)) {
    const port = ports[i]
    const owner = runs[port.owner]
    if (op === 'emit') {
      owner.events.push(value)
      return
    }
    if (op === 'ready') {
      port.ready = true
      if (owner) port.sent.push(port.owner)
    } else {
      if (owner) owner.outcome = op === 'result' ? [`value:${port.owner}`, 7] : rejection[op]
      port.owner = null
      port.closed = port.language === 'js' || !['result', 'error'].includes(op)
    }
    if (port.language === 'py') state.preloads = preloads.map(x => x ?? (port.ready ? 'ready' : rejection[op]))
  }
}

// Deliberately retain callbacks after clearTimeout so a losing deadline can
// still be delivered. No wall-clock sleeps or changes to the controller API.
function installClock(t) {
  const live = new Set()
  const saved = { setTimeout, clearTimeout }
  t.after(() => Object.assign(globalThis, saved))
  globalThis.setTimeout = (fn, ms) => {
    const timer = { ms, fire() { live.delete(timer); fn() } }
    live.add(timer)
    return timer
  }
  globalThis.clearTimeout = timer => live.delete(timer)
  return live
}

function fixture(timers) {
  const ports = [], handles = [], runs = [], preloads = []
  function transport(language, receive, fail) {
    const port = {
      language, receive, fail, closes: 0, sent: [],
      send(message) { port.sent.push(message) },
      close() {
        port.closes++
        if (language === 'js') return Promise.resolve()
      }
    }
    ports.push(port)
    return port
  }
  let controller = createRunners(transport)

  function deliver([op, i, value]) {
    const port = ports[i]
    const requestId = port?.sent.at(-1)?.requestId
    if (op === 'activate') controller = createRunners(transport)
    else if (op === 'js' || op === 'py') {
      const id = runs.length
      const run = { outcome: null, events: [] }
      runs.push(run)
      const handle = controller.runCode({
        language: op, code: `code:${id}`, timeoutMs: 1000 + id,
        onEvent: ({ requestId, ...event }) => run.events.push(event)
      })
      handles.push({ cancel: handle.cancel })
      handle.promise.then(
        result => { run.outcome = [result.resultText, result.durationMs] },
        error => { run.outcome = error.code }
      )
    } else if (op === 'preload') {
      const id = preloads.push(null) - 1
      controller.preloadPythonRuntime().then(
        () => { preloads[id] = 'ready' }, error => { preloads[id] = error.code }
      )
    } else if (op === 'dispose') {
      controller.disposeRunners()
      assert.equal(timers.size, 0)
    } else if (op === 'ready') port.receive({ type: 'ready' })
    else if (op === 'emit') port.receive({ ...value, requestId })
    else if (op === 'result') port.receive({ type: 'result', requestId, resultText: `value:${value}`, durationMs: 7 })
    else if (op === 'error') port.receive({ type: 'error', requestId, message: 'execution failed' })
    else if (op === 'fail') port.fail(Error('lost connection'))
    else if (op === 'cancel') handles[value].cancel()
    else if (op === 'timeout' || op === 'expire') port.timer.fire()
    else if (op === 'obsolete') {
      handles[i].cancel()
      handles[i].timer?.fire()
    } else if (op === 'stale' || op === 'wrongId') {
      const id = op === 'wrongId' ? port.sent.at(-2)?.requestId ?? requestId + 1 : requestId
      port.receive({ type: 'ready' })
      port.receive({ type: 'stdout', requestId: id, text: 'obsolete' })
      port.receive({ type: 'result', requestId: id, resultText: 'obsolete', durationMs: 0 })
      port.receive({ type: 'error', requestId: id, message: 'obsolete' })
      if (op === 'stale') {
        port.timer.fire()
        port.fail(Error('stale exit'))
      }
    } else assert.fail(`Unknown command: ${op}`)
    if (port && (op === 'result' || op in rejection)) {
      assert.ok(!timers.has(port.timer), 'deadline not cleared synchronously')
    }
  }

  function compare(expected) {
    assert.deepEqual(runs, expected.runs)
    assert.deepEqual(preloads, expected.preloads)
    assert.equal(ports.length, expected.ports.length)
    let active = 0
    for (const [i, p] of expected.ports.entries()) {
      const actual = ports[i]
      assert.equal(actual.language, p.language)
      assert.equal(actual.closes, Number(p.closed))
      assert.equal(actual.sent.length, p.sent.length)
      const ids = new Set()
      for (const [j, owner] of p.sent.entries()) {
        const { type, code, requestId } = actual.sent[j]
        assert.equal(type, 'execute')
        assert.equal(code, `code:${owner}`)
        assert.ok(Number.isInteger(requestId) && !ids.has(requestId))
        ids.add(requestId)
      }
      if (p.closed || (p.ready && p.owner == null)) continue
      const ms = p.ready ? 1000 + p.owner : 30000
      if (actual.timer?.ms !== ms) actual.timer = [...timers].findLast(timer => timer.ms === ms)
      assert.ok(timers.has(actual.timer), `missing ${ms} ms deadline on port ${i}`)
      if (p.ready) handles[p.owner].timer = actual.timer
      active++
    }
    assert.equal(timers.size, active)
  }

  return { deliver, compare, runs }
}

// Draw only enabled commands. In particular, a late message always targets a
// real old port, and a cancel always has a handle (including refused handles).
function choices(state, bounded) {
  const { runs, ports, stopped } = state
  if (stopped) return bounded ? [] : [['activate'], ['activate'], ['js'], ['py'], ['preload']]
  const commands = bounded && runs.length === 2 ? [] : [['py'], ['js']]
  if (!bounded) commands.push(['preload'], ['js'], ['js'], ['py'])
  if (ports.some(p => !p.closed)) commands.push(['dispose'])
  for (const [i, port] of ports.entries()) {
    if (port.closed) continue
    const { owner, ready } = port
    commands.push(['fail', i])
    if (!ready) {
      commands.push(['ready', i], ['expire', i])
      if (!bounded) commands.push(['ready', i], ['ready', i])
    }
    if (owner == null) continue
    commands.push(['cancel', i, owner])
    if (!ready) continue
    commands.push(['result', i, owner], ['error', i], ['timeout', i], ['wrongId', i])
    const n = runs[owner].events.length
    const text = `${owner}:${n}`
    if (!bounded || n === 0) commands.push(['emit', i, { type: 'stdout', text }])
    if (!bounded) commands.push(['emit', i, { type: 'stderr', text }], ['emit', i, { type: 'log', level: 'warn', text }])
  }
  if (!bounded) {
    const old = ports.findLastIndex(p => p.closed)
    const done = runs.findLastIndex(r => r.outcome !== null)
    if (old !== -1) commands.push(['stale', old])
    if (done !== -1) commands.push(['obsolete', done])
  }
  return commands
}

async function replay(timers, steps) {
  const actual = fixture(timers)
  const model = initial()
  const trace = []
  try {
    for (const step of [...steps, ['dispose']]) {
      let command = step
      if (typeof step === 'number') {
        const enabled = choices(model, false)
        command = enabled[step % enabled.length]
      }
      trace.push(command)
      advance(model, command)
      actual.deliver(command)
      await drain()
      actual.compare(model)
    }
    return actual.runs
  } catch (cause) {
    timers.clear() // isolate the next shrink attempt
    throw new Error(`Trace: ${JSON.stringify(trace)}\n${cause.message}`, { cause })
  }
}

test(`state machine: admission, routing, recovery and shutdown (${sequences})`, async t => {
  const timers = installClock(t)
  const moves = fc.array(fc.nat(65535), { minLength: 4, maxLength: 100, size: 'max' })
  let commands = 0, longest = 0
  await fc.assert(fc.asyncProperty(moves, async steps => {
    await replay(timers, steps)
    commands += steps.length
    longest = Math.max(longest, steps.length)
  }), options(sequences))
  t.diagnostic(`${commands} generated commands (excluding teardown); longest trace: ${longest}`)
})

test('bounded interleavings: explore each two-run state once, replay every edge', async t => {
  const timers = installClock(t)
  const queue = [{ state: initial(), trace: [] }]
  const visited = new Set([JSON.stringify(initial())])
  let edges = 0, merged = 0
  for (const { state, trace } of queue) {
    for (const command of choices(state, true)) {
      const next = structuredClone(state)
      advance(next, command)
      const path = [...trace, command]
      await replay(timers, path)
      edges++
      const key = JSON.stringify(next)
      if (!visited.has(key)) {
        visited.add(key)
        queue.push({ state: next, trace: path })
      } else if (command[0] !== 'wrongId') merged++
    }
  }
  assert.ok(merged > 0, 'no distinct orders reached the same state')
  assert.ok(queue.some(({ state }) => state.ports.length === 2 && state.ports.every(p => p.ready && p.owner != null)))
  assert.ok(queue.some(({ state }) => state.ports[0]?.sent.length === 2))
  t.diagnostic(`${visited.size} states, ${edges} replayed edges, ${merged} merged paths excluding self-loops`)
})

function* permutations(items) {
  if (!items.length) yield []
  for (const item of items) {
    for (const rest of permutations(items.filter(x => x !== item))) yield [item, ...rest]
  }
}

test('first terminal wins: all 120 orders and all 720 including transport failure', async t => {
  const timers = installClock(t)
  let races = 0
  for (const entries of [terminals, withFailure]) {
    const orders = [...permutations(entries)]
    assert.equal(new Set(orders.map(order => order.join())).size, entries === terminals ? 120 : 720)
    for (const language of ['js', 'py']) {
      for (const race of orders) {
        const actual = fixture(timers)
        const model = initial()
        for (const step of [[language], ['ready', 0]]) {
          actual.deliver(step)
          advance(model, step)
          await drain()
          actual.compare(model)
        }
        advance(model, [race[0], 0, 0])
        advance(model, ['dispose'])
        for (const op of race) {
          actual.deliver([op, 0, 0])
          actual.deliver(['emit', 0, { type: 'stdout', text: 'late' }])
        }
        await drain()
        actual.compare(model)
        races++
      }
    }
  }
  assert.equal(races, 2 * (120 + 720))
})

if (process.env.EXTENDED === '1') {
  test('three-way interactions: Python startup, shutdown, replacement and simultaneous blocks', async t => {
    const timers = installClock(t)
    // Cold, preloading, warm × one or two owners attempted × cancel target.
    for (const start of [[], [['preload']], [['preload'], ['ready', 0]]]) {
      for (const concurrent of [false, true]) {
        for (const cancel of concurrent ? ['neither', 'owner', 'refused'] : ['neither', 'owner']) {
          const steps = [...start, ['py']]
          if (concurrent) steps.push(['py'])
          if (cancel === 'refused') steps.push(['obsolete', 1])
          if (cancel === 'owner') steps.push(['cancel', 0, 0], ['stale', 0])
          else {
            if (start.length !== 2) steps.push(['ready', 0])
            steps.push(['result', 0, 0])
          }
          await replay(timers, steps)
        }
      }
    }
    // Shutdown with or without reactivation, on either side of readiness,
    // with preload alone, a pending Python owner, or both languages pending.
    for (const reload of [false, true]) for (const ready of [false, true]) {
      for (const pending of [[], [['py']], [['py'], ['js']]]) {
        const steps = [['preload'], ...pending]
        if (ready) steps.push(['ready', 0])
        steps.push(['dispose'])
        if (reload) steps.push(['activate'], ['py'])
        steps.push(['stale', 0])
        if (reload) {
          const next = pending.length === 2 ? 2 : 1
          steps.push(['ready', next], ['result', next, pending.length])
        }
        await replay(timers, steps)
      }
    }
    // Each old callback must be inert before, during and after replacement work.
    for (const timeout of ['expire', 'timeout']) for (const stage of [0, 1, 2]) {
      for (const late of ['obsolete', 'stale']) {
        const steps = [['py']]
        if (timeout === 'timeout') steps.push(['ready', 0])
        steps.push([timeout, 0], ['py'], ['ready', 1], ['result', 1, 1])
        steps.splice(steps.length - 2 + stage, 0, [late, 0])
        await replay(timers, steps)
      }
    }
    // First block cancelled or completed, second crashes early or while running.
    // A third, independent JS block must always succeed.
    for (const second of ['js', 'py']) for (const cancel of [false, true]) {
      for (const ready of [false, true]) {
        const steps = [['js'], [second], ['js'], ['ready', 0], ['ready', 2]]
        if (ready) steps.push(['ready', 1])
        if (cancel) steps.push(['cancel', 0, 0])
        steps.push(['fail', 1], ['stale', 1])
        if (!cancel) steps.push(['result', 0, 0])
        steps.push(['result', 2, 2])
        await replay(timers, steps)
      }
    }
  })
}
