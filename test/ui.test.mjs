import assert from 'node:assert/strict'
import test from 'node:test'
import { rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import fc from 'fast-check'
import React from 'react'
import { act, create } from 'react-test-renderer'

// Exercise the real JSX, activation, cache and runner controller with host
// React, a fake transport, and a manual clock local to each plugin instance.
const outfile = fileURLToPath(new URL(`../.amp/in/ui-${process.pid}.cjs`, import.meta.url))
await build({
  entryPoints: [fileURLToPath(new URL('../src/index.js', import.meta.url))],
  outfile, sourcemap: 'inline',
  loader: { '.js': 'jsx' }, bundle: true, format: 'cjs',
  banner: { js: 'module.exports = function(module, require, globalThis, setTimeout, clearTimeout) {' },
  footer: { js: '}' },
  alias: { '#transport': 'test-transport' }, external: ['react', 'test-transport']
})
const load = createRequire(import.meta.url)(outfile)
rmSync(outfile)
const h = React.createElement
const source = 'return "Aa"\n'
const astBlock = (code = source, line = 3, lang = 'js') => ({
  type: 'code', lang, value: code.replace(/\n$/, ''), position: { start: { line } }
})
const base = props => h('code', props)

function fixture(t) {
  const ports = [], warnings = [], commands = [], settings = new Map(), observers = new Map()
  const errors = t.mock.method(console, 'error')
  const notices = t.mock.method(console, 'warn')
  const components = { default: base, js: () => null, py: undefined, inlineDefault: base }
  const Context = React.createContext({})
  const host = {
    markdownRenderer: { Context, remarkCodeComponents: components },
    config: {
      get: key => settings.get(key),
      observe(key, callback) {
        assert.equal(observers.has(key), false)
        observers.set(key, callback)
        callback(settings.get(key))
        return { dispose: () => observers.delete(key) }
      }
    },
    notifications: { addWarning: (...args) => warnings.push(args) },
    commands: { dispatch: (_, name) => commands.push(name) }
  }
  function set(key, value) {
    settings.set(`code-runner.${key}`, value)
    observers.get(`code-runner.${key}`)?.(value)
  }
  function createTransport(language, receive, fail, env) {
    assert.equal(env, host)
    const port = {
      language, fail, closed: 0,
      close() { this.closed++ },
      send(request) { this.request = request },
      ready() { receive({ type: 'ready' }) },
      emit(message) { receive({ requestId: this.request.requestId, ...message }) },
      done(resultText = '', durationMs = 0) { this.emit({ type: 'result', resultText, durationMs }) }
    }
    ports.push(port)
    return port
  }
  const module = {}
  const globals = { document: { body: {} } }
  const deadlines = new Map()
  function schedule(callback, ms) {
    deadlines.set(callback, ms)
    return callback
  }
  load(module, id => {
    if (id === 'react') return React
    assert.equal(id, 'test-transport')
    return { createTransport, jsLabel: 'QuickJS' }
  }, globals, schedule, timer => deadlines.delete(timer))
  const plugin = module.exports
  let view
  const buttons = () => view.root.findAllByType('button')
  const entries = () => view.root.findAllByType('pre').map(node => node.children.join(''))
  const label = name => view.root.findByProps({ className: `code-runner__${name}` }).children.join('')
  function render({ note = 'note-a', code = source, lang = 'JS', printMode = false,
    mdast = { type: 'root', children: [astBlock(code, 3, lang)] }, props = {}, onCommit } = {}) {
    const value = { metadata: note && { _id: note }, mdast, printMode }
    const block = h(components.default, { lang, fenced: true, ...props }, [code])
    const tree = h(Context.Provider, { value }, h(React.Profiler, {
      id: 'block', onRender: () => onCommit?.(entries())
    }, block))
    act(() => {
      if (view) view.update(tree)
      else view = create(tree)
    })
  }
  function unmount() {
    act(() => view?.unmount())
    view = null
  }
  function run() {
    act(() => { buttons()[0].props.onClick() })
    const port = ports.at(-1)
    port.ready()
    return port
  }
  t.after(async () => {
    unmount()
    await plugin.deactivate()
    assert.equal(observers.size, 0)
    assert.equal(deadlines.size, 0)
    assert.ok(ports.every(p => p.closed === 1), 'each transport closed once')
    assert.equal(errors.mock.callCount() + notices.mock.callCount(), 0, 'unexpected console warning or error')
  })
  return { plugin, host, globals, components, ports, warnings, commands, observers, deadlines, set,
    render, unmount, run, buttons, entries, label, root: () => view.root }
}

test('activation is idempotent; old hosts use global inkdrop; restore exactly what we still own', async t => {
  const { plugin, host, globals, components, commands, ports } = fixture(t)
  const before = { ...components }
  globals.inkdrop = host
  plugin.activate()
  const installed = components.default
  assert.notEqual(installed, base)
  plugin.activate(host)
  for (const name of ['default', 'js', 'javascript', 'py', 'python']) assert.equal(components[name], installed)
  assert.equal(components.inlineDefault, base)
  assert.deepEqual(ports, [])
  const replacement = () => null
  components.python = replacement
  await plugin.deactivate()
  await plugin.deactivate()
  assert.deepEqual(components, { ...before, python: replacement })
  assert.deepEqual(commands, ['core:preview-render', 'core:preview-render'])
})

test('an interrupted install rolls back earlier setters and permits a clean retry', async t => {
  const { plugin, host, components, observers, commands } = fixture(t)
  let stored = base, reject = true
  Object.defineProperty(components, 'py', {
    get: () => stored,
    set(value) {
      stored = value
      if (reject) throw Error('read-only registry')
    }
  })
  const before = { ...components }
  assert.throws(() => plugin.activate(host), /read-only registry/)
  assert.deepEqual({ ...components }, before)
  assert.equal(observers.size, 0)
  assert.deepEqual(commands, [])
  reject = false
  plugin.activate(host)
  assert.equal(components.py, components.default)
  reject = true
  await assert.rejects(plugin.deactivate(), /read-only registry/)
  assert.deepEqual({ ...components }, before)
})

test('missing optional host APIs use the source fallback and do not create registry keys on teardown', async t => {
  const f = fixture(t)
  delete f.components.default
  delete f.host.config
  delete f.globals.document
  f.plugin.activate()
  f.plugin.activate(f.host)
  f.render({ lang: 'sql' })
  assert.equal(f.root().findByType('code').children[0], source)
  f.render()
  assert.equal(f.buttons()[0].children[0], 'Run')
  await f.plugin.deactivate()
  assert.equal(Object.hasOwn(f.components, 'default'), false)
  assert.deepEqual(f.commands, [])
})

test('manual execution only: unsupported, inline, print and empty blocks never start a runtime', async t => {
  const f = fixture(t)
  f.plugin.activate(f.host)
  for (const options of [{ lang: 'sql' }, { props: { fenced: false } }]) {
    f.render(options)
    assert.equal(f.buttons().length, 0)
    assert.equal(f.root().findByType('code').children[0], source)
  }
  for (const options of [{ printMode: true }, { code: '  \n' }, { code: '' }]) {
    f.render(options)
    assert.equal(f.buttons()[0].props.disabled, true)
    await act(async () => f.buttons()[0].props.onClick())
    assert.deepEqual(f.entries(), [])
  }
  f.render({ lang: ' JS ', props: { meta: { title: 'sample' } } })
  assert.equal(f.root().findByType('code').props.meta.title, 'sample')
  assert.equal(f.label('runtime'), 'QuickJS')
  assert.equal(f.label('status'), 'Run this block to execute it inline.')
  assert.equal(f.ports.length, 0)
  const port = f.run()
  assert.equal(port.language, 'js')
  assert.equal(port.request.code, source)
  assert.deepEqual(f.buttons().map(b => b.children[0]), ['Running...', 'Cancel'])
  assert.equal(f.buttons()[0].props.disabled, true)
  act(() => { f.buttons()[0].props.onClick() })
  assert.equal(f.ports.length, 1)
  act(() => port.emit({ type: 'log', level: 'warn', text: '<b>plain text</b>' }))
  assert.deepEqual(f.entries(), ['<b>plain text</b>'])
  await act(async () => port.done('value', 1234))
  assert.deepEqual(f.entries(), ['<b>plain text</b>', 'value'])
  assert.equal(f.label('duration'), '1.23 s')
  f.render({ lang: 'Python' })
  assert.equal(f.label('runtime'), 'Pyodide')
  const py = f.run()
  await act(async () => py.done())
  assert.equal(f.label('status'), 'Completed with no output.')
  assert.equal(f.label('duration'), '0 ms')
})

test('no implicit execution during preload, print, preview refresh or cache restoration', async t => {
  const f = fixture(t)
  f.set('preloadPython', true)
  f.plugin.activate(f.host)
  const [py] = f.ports
  py.ready()
  await act(async () => {})
  assert.equal(py.request, undefined)
  f.render({ printMode: true })
  assert.equal(f.ports.length, 1)
  f.render()
  f.render()
  assert.equal(f.ports.length, 1)
  const js = f.run()
  assert.equal(f.ports.length, 2)
  await act(async () => js.done('saved'))
  f.unmount()
  f.render()
  assert.deepEqual(f.entries(), ['saved'])
  assert.equal(f.ports.length, 2)
  assert.equal(py.request, undefined)
})

test('unique nested mdast match persists; no stale commit on note, source, language or position changes', async t => {
  const f = fixture(t)
  f.plugin.activate(f.host)
  // Inkdrop passes no lineAt. Code comes through as [mdast.value + "\n"].
  f.render({ mdast: { children: [{ type: 'blockquote', children: [astBlock()] }] } })
  const port = f.run()
  await act(async () => port.done('note-a output', 42))
  f.unmount()
  f.render()
  assert.deepEqual(f.entries(), ['note-a output'])
  assert.equal(f.label('duration'), '42 ms')
  for (const options of [
    { note: 'note-b', props: { noteId: 'note-a' } },
    { code: source.replace('Aa', 'BB') }, // Same hash in the old cache.
    { lang: 'Py' }, { mdast: { children: [astBlock(source, 4)] } }, { printMode: true }
  ]) {
    const commits = []
    f.render({ ...options, onCommit: entries => commits.push(entries) })
    assert.deepEqual(commits, [[]])
    f.render()
    assert.deepEqual(f.entries(), ['note-a output'])
  }
  await f.plugin.deactivate()
  f.plugin.activate(f.host)
  f.render()
  assert.deepEqual(f.entries(), [])
})

test('no note, no match, ambiguous duplicate or oversized source: execute, but never reuse output', async t => {
  const f = fixture(t)
  f.plugin.activate(f.host)
  for (const options of [
    { note: null, props: { noteId: 'claimed', lineAt: 1 } },
    { mdast: null }, { mdast: { children: [astBlock('different')] } },
    { mdast: { children: [astBlock(), astBlock(source, 9, 'javascript')] } },
    { code: 'x'.repeat(16385) }
  ]) {
    f.render(options)
    assert.deepEqual(f.entries(), [])
    const port = f.run()
    assert.equal(port.request.code, options.code ?? source)
    await act(async () => port.done('local only'))
    assert.deepEqual(f.entries(), ['local only'])
    f.render(options)
    assert.deepEqual(f.entries(), [])
    f.unmount()
    f.render(options)
    assert.deepEqual(f.entries(), [])
  }
})

test('legacy line positions disambiguate identical blocks; 32 latest completions retained', async t => {
  const f = fixture(t)
  f.plugin.activate(f.host)
  const show = lineAt => f.render({ mdast: null, props: { lineAt } })
  for (let i = 0; i <= 32; i++) {
    show(i)
    assert.deepEqual(f.entries(), [])
    const port = f.run()
    await act(async () => port.done(String(i)))
  }
  show(0)
  assert.deepEqual(f.entries(), [])
  show(1)
  assert.deepEqual(f.entries(), ['1'])
})

test('changing preserveOutput clears cached results, not a live run; timeout sampled at click', async t => {
  const f = fixture(t)
  f.plugin.activate(f.host)
  f.render()
  const first = f.run()
  assert.deepEqual([...f.deadlines.values()], [10000])
  await act(async () => first.done('before'))
  f.render({ note: 'second' })
  f.set('timeoutMs', 1001)
  const pending = f.run()
  f.set('preserveOutput', false)
  f.set('timeoutMs', 3000)
  f.render({ note: 'second' })
  assert.equal(pending.closed, 0)
  assert.deepEqual([...f.deadlines.values()], [1001])
  const [expire] = f.deadlines.keys()
  await act(async () => expire())
  assert.deepEqual(f.entries(), ['JavaScript execution timed out after 1001 ms.'])
  f.render({ note: 'second' })
  assert.deepEqual(f.entries(), ['JavaScript execution timed out after 1001 ms.'])
  f.unmount()
  f.render({ note: 'second' })
  assert.deepEqual(f.entries(), [])
  f.set('preserveOutput', true)
  f.render()
  assert.deepEqual(f.entries(), [])
  f.render({ note: 'second' })
  assert.deepEqual(f.entries(), [])
})

test('an autosave rerender cannot erase a local startup error while preservation is off', async t => {
  const f = fixture(t)
  f.set('preserveOutput', false)
  f.plugin.activate(f.host)
  f.render({ lang: 'py' })
  act(() => { f.buttons()[0].props.onClick() })
  await act(async () => f.ports[0].fail(Error('missing python_stdlib.zip')))
  f.render({ lang: 'py' })
  assert.deepEqual(f.entries(), ['Python runner: missing python_stdlib.zip'])
  f.set('preserveOutput', true)
  f.render({ lang: 'py' })
  assert.deepEqual(f.entries(), [])
  f.set('preserveOutput', false)
  f.render({ lang: 'py' })
  assert.deepEqual(f.entries(), [])
})

test('a preference change without a host rerender leaves the latest result visible locally', async t => {
  const f = fixture(t)
  delete f.host.config.observe
  f.plugin.activate(f.host)
  f.render()
  const port = f.run()
  f.set('preserveOutput', false)
  await act(async () => port.done('local'))
  assert.deepEqual(f.entries(), ['local'])
  f.set('preserveOutput', true)
  f.unmount()
  f.render()
  assert.deepEqual(f.entries(), [])
})

test('cancel preserves partial output, and an old cancel cannot interrupt a retry', async t => {
  const f = fixture(t)
  f.plugin.activate(f.host)
  f.render()
  const port = f.run()
  act(() => port.emit({ type: 'stdout', text: 'partial' }))
  const cancel = f.buttons()[1].props.onClick
  await act(async () => cancel())
  assert.deepEqual(f.entries(), ['partial', 'JavaScript execution cancelled.'])
  assert.equal(f.buttons()[0].props.disabled, false)
  const retry = f.run()
  await act(async () => {
    cancel()
    port.done('obsolete')
    retry.emit({ type: 'stderr', text: 'diagnostic' })
    retry.emit({ type: 'error', message: 'failed', stack: 'line 1' })
  })
  assert.deepEqual(f.entries(), ['diagnostic', 'failed\nline 1'])
})

test('identity changes, unmount and shutdown orphan no runs, events, callbacks or cache writes', async t => {
  const f = fixture(t)
  f.plugin.activate(f.host)
  f.render()
  const oldRun = f.buttons()[0].props.onClick
  const old = f.run()
  f.render()
  assert.equal(old.closed, 0)
  f.render({ note: 'different' })
  assert.equal(old.closed, 1)
  await act(async () => {
    old.emit({ type: 'log', text: 'late log' })
    old.done('late result')
    await oldRun()
  })
  assert.equal(f.ports.length, 1)
  assert.deepEqual(f.entries(), [])
  const next = f.run()
  next.done('resolved but not yet committed')
  f.unmount()
  await act(async () => {})
  f.render({ note: 'different' })
  assert.deepEqual(f.entries(), [])
  const third = f.run()
  f.unmount()
  assert.equal(third.closed, 1)
  f.render()
  const stale = f.buttons()[0].props.onClick
  const last = f.run()
  await f.plugin.deactivate()
  assert.equal(last.closed, 1)
  f.plugin.activate(f.host)
  await act(async () => stale())
  assert.equal(f.ports.length, 4)
  f.render()
  assert.deepEqual(f.entries(), [])
})

test('output remains bounded across log floods, huge results and errors', async t => {
  const f = fixture(t)
  f.plugin.activate(f.host)
  f.render()
  const port = f.run()
  const huge = 'x'.repeat(1_000_000)
  await act(async () => {
    for (let i = 0; i < 500; i++) port.emit({ type: 'log', text: String(i) })
    port.done(huge)
  })
  const entries = f.entries()
  assert.equal(entries.length, 202)
  assert.deepEqual(entries.slice(199, 201), ['199', '[Output truncated]'])
  assert.equal(entries.at(-1), `${huge.slice(0, 65536)}\n[Output truncated]`)
  const retry = f.run()
  await act(async () => {
    retry.emit({ type: 'stdout', text: huge })
    retry.emit({ type: 'error', message: 'bad code', stack: huge })
  })
  const [log, marker, error] = f.entries()
  assert.equal(log.length, 65536)
  assert.equal(marker, '[Output truncated]')
  assert.match(error, /^bad code\n/)
  assert.equal(error.length, entries.at(-1).length)
})

test('preload warns only for a live activation; stale failures are silent across reactivation', async t => {
  const f = fixture(t)
  f.set('preloadPython', true)
  f.plugin.activate(f.host)
  assert.equal(f.ports[0].language, 'py')
  assert.equal(f.ports[0].request, undefined)
  f.ports[0].fail(Error('missing assets'))
  const closing = f.plugin.deactivate()
  f.plugin.activate(f.host)
  await closing
  assert.deepEqual(f.warnings, [])
  await act(async () => f.ports[1].fail(Error('current failure')))
  assert.equal(f.warnings.length, 1)
  const [[message, options]] = f.warnings
  assert.match(message, /preload the Python runtime/)
  assert.match(options.detail, /current failure/)
  assert.equal(options.dismissable, true)
  await f.plugin.deactivate()
  f.plugin.activate(f.host)
  await f.plugin.deactivate()
  assert.equal(f.warnings.length, 1)
})

test('preview model: terminal output follows its note and revision through edits and reloads', async t => {
  const f = fixture(t)
  const actions = fc.constantFrom('run', 'run', 'ready', 'log', 'result', 'cancel', 'timeout', 'late',
    'note', 'language', 'edit', 'line', 'title', 'preferences', 'reload', 'rerender', 'remount')
  await fc.assert(fc.asyncProperty(fc.array(actions, { minLength: 12, maxLength: 64 }), async commands => {
    const revision = { note: 0, language: 0, edit: 0, line: 0, title: 0 }
    const cache = new Map()
    let preserve = true, entries = [], pending, python, stale
    // The reference stores a small, fixed grid of revisions, without calling
    // the plugin's key, renderer, normalization or retention functions.
    const key = () => Object.values(revision).join(':')
    const render = () => f.render({
      note: `note-${revision.note}`, lang: revision.language ? 'PY' : 'JavaScript',
      code: revision.edit ? 'BB' : 'Aa', props: { lineAt: revision.line, title: String(revision.title) }
    })
    const retire = () => {
      if (!pending) return
      stale = { port: pending.port, id: pending.port.request?.requestId, cancel: f.buttons()[1].props.onClick }
      if (python === pending.port) python = null
      pending = null
    }
    f.set('preserveOutput', true)
    f.plugin.activate(f.host)
    render()
    let allocations = f.ports.length
    try {
      for (const [step, action] of commands.entries()) {
        const value = `step ${step}`
        if (action === 'run' && !pending) {
          const reuse = revision.language && python
          act(() => { f.buttons()[0].props.onClick() })
          if (!reuse) allocations++
          pending = { port: reuse || f.ports.at(-1), ready: Boolean(reuse) }
          entries = []
          cache.delete(key())
        } else if (action === 'ready' && pending) {
          pending.port.ready()
          pending.ready = true
          if (revision.language) python = pending.port
        } else if (action === 'log' && pending?.ready) {
          act(() => pending.port.emit({ type: 'stdout', text: value }))
          entries = [...entries, value]
        } else if (pending && (action === 'cancel' || pending.ready && ['timeout', 'result'].includes(action))) {
          const { port } = pending
          retire()
          const language = revision.language ? 'Python' : 'JavaScript'
          if (action === 'result') {
            await act(async () => port.done(value))
            if (revision.language) python = port
            entries = [...entries, value]
          } else {
            const stop = action === 'cancel' ? stale.cancel : [...f.deadlines.keys()][0]
            await act(async () => stop())
            const reason = action === 'cancel' ? 'cancelled' : 'timed out after 10000 ms'
            entries = [...entries, `${language} execution ${reason}.`]
          }
          if (preserve) cache.set(key(), entries)
        } else if (action === 'late' && stale) {
          await act(async () => {
            stale.cancel()
            stale.port.ready()
            if (stale.id) stale.port.emit({ requestId: stale.id, type: 'result', resultText: 'obsolete' })
          })
        } else if (Object.hasOwn(revision, action) || ['preferences', 'reload', 'rerender', 'remount'].includes(action)) {
          if (Object.hasOwn(revision, action)) {
            retire()
            revision[action] ^= 1
          } else if (action === 'preferences') {
            preserve = !preserve
            f.set('preserveOutput', preserve)
            cache.clear()
          } else if (action === 'reload' || action === 'remount') {
            retire()
            f.unmount()
            if (action === 'reload') {
              await f.plugin.deactivate()
              python = null
              cache.clear()
              f.plugin.activate(f.host)
            }
          }
          render()
          if (!pending && action !== 'rerender') entries = cache.get(key()) || []
        }
        assert.equal(f.ports.length, allocations, action)
        assert.equal(f.buttons()[0].props.disabled, Boolean(pending), action)
        assert.deepEqual(f.entries(), entries, action)
      }
    } finally {
      f.unmount()
      await f.plugin.deactivate()
    }
  }), { seed: Number(process.env.FC_SEED ?? 334462), numRuns: process.env.EXTENDED === '1' ? 500 : 50,
    path: process.env.FC_PATH ?? '', includeErrorInReport: true })
})

if (process.env.EXTENDED === '1') {
  test('three-way interactions: late output after navigation, and restoration across edits', async t => {
    const f = fixture(t)
    f.plugin.activate(f.host)
    for (const preserve of [true, false]) {
      f.set('preserveOutput', preserve)
      for (const navigate of ['switch', 'round-trip']) for (const type of ['log', 'error', 'result']) {
        const a = { note: `${navigate}-${type}-A` }
        const b = { note: `${navigate}-${type}-B` }
        f.render(b)
        const saved = f.run()
        await act(async () => saved.done('B'))
        f.render(a)
        const abandoned = f.run()
        f.render(b)
        if (navigate === 'round-trip') f.render(a)
        const expected = preserve && navigate === 'switch' ? ['B'] : []
        assert.deepEqual(f.entries(), expected)
        await act(async () => abandoned.emit({ type, resultText: 'late', message: 'late', text: 'late' }))
        assert.deepEqual(f.entries(), expected)
        f.render(b)
        assert.deepEqual(f.entries(), preserve ? ['B'] : [])
        f.render(a)
        assert.deepEqual(f.entries(), [])
      }
      for (const edit of [true, false]) for (const remount of [true, false]) {
        const note = `revision-${edit}-${remount}`
        f.render({ note })
        const saved = f.run()
        await act(async () => saved.done('original'))
        if (remount) f.unmount()
        f.render({ note, code: edit ? 'return "BB"\n' : source })
        assert.deepEqual(f.entries(), !edit && (preserve || !remount) ? ['original'] : [])
        f.render({ note })
        assert.deepEqual(f.entries(), preserve || (!edit && !remount) ? ['original'] : [])
      }
    }
    assert.equal(f.ports.length, 32, 'restoration, navigation and edits must never execute')
  })

  test('500 activations and 1,000 preview updates do not accumulate handlers or stale state', async t => {
    const f = fixture(t)
    const original = { ...f.components }
    f.render()
    for (let i = 0; i < 500; i++) {
      f.plugin.activate(f.host)
      f.render()
      assert.deepEqual(f.entries(), [])
      const port = f.run()
      await act(async () => port.done(String(i)))
      f.render({ note: 'other' })
      assert.deepEqual(f.entries(), [])
      await f.plugin.deactivate()
      assert.equal(f.observers.size, 0)
      assert.deepEqual(f.components, original)
    }
    assert.equal(f.ports.length, 500)
    assert.equal(f.commands.length, 1000)
    assert.deepEqual(f.warnings, [])
  })
}
