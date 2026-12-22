import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const block = 'components/RunnableCodeBlock.js'
const cache = 'services/output-cache.js'
const runners = 'services/runners.js'
const format = 'utils/format-value.js'
const python = 'python.js'
const js = 'modern/quickjs.js'
const legacy = 'legacy/transport.js'
const regressions = 'mutation-regressions'

// ID, source under src/, single replacement, test file, unique test name
// prefix and a fragment of the specific assertion that should catch it.
const cases = [
  ['autorun', block, 'mounted.current = true',
    'mounted.current = true; if (!disabledReason) runCode({ language, code }).promise.catch(() => {})',
    'ui', 'manual execution', 'f.ports.length, 0'],
  ['preload-execute', 'index.js', 'runners.preloadPythonRuntime().catch',
    "runners.preloadPythonRuntime().then(() => runners.runCode({ language: 'py', code: '7' }).promise).catch",
    'ui', 'no implicit execution', 'py.request, undefined'],
  ['print-execute', block, 'mounted.current = true',
    'mounted.current = true; if (disabledReason) runCode({ language, code }).promise.catch(() => {})',
    'ui', 'no implicit execution', 'f.ports.length, 1'],
  ['restore-execute', block, 'mounted.current = true',
    'mounted.current = true; if (cache.has(cacheKey)) runCode({ language, code }).promise.catch(() => {})',
    'ui', 'no implicit execution', 'f.ports.length, 2'],
  ['refresh-execute', block, 'const running = local.status',
    'if (mounted.current) runCode({ language, code }).promise.catch(() => {}); const running = local.status',
    'ui', 'no implicit execution', 'f.ports.length, 1'],
  ['autosave-reset', block, 'local.preserve === preserve', 'false',
    'ui', 'an autosave rerender', 'Python runner: missing python_stdlib.zip'],
  ['one-click-twice', block, 'const handle = runCode({',
    'runCode({ language, code }).promise.catch(() => {}); const handle = runCode({',
    'ui', 'no implicit execution', 'f.ports.length, 2'],
  ['inline', block, 'props.fenced === false || ', '',
    'ui', 'manual execution', 'f.buttons().length, 0'],
  ['unknown-language', runners, 'default: return null', "default: return 'js'",
    'ui', 'manual execution', 'f.buttons().length, 0'],
  ['print', block, 'if (context?.printMode)', 'if (false)',
    'ui', 'manual execution', 'f.buttons()[0].props.disabled, true'],
  ['blank', block, '!code.trim()', '!code',
    'ui', 'manual execution', 'f.buttons()[0].props.disabled, true'],
  ['double-click', block, 'disabledReason || active.current', 'disabledReason',
    'ui', 'manual execution', 'f.ports.length, 1'],
  ['activate-twice', 'index.js', 'if (current) return', '',
    'ui', 'activation is idempotent', 'observers.has(key), false'],
  ['restore-owner', 'index.js', 'if (registry[name] !== Block) return', '',
    'ui', 'activation is idempotent', 'python: replacement'],
  ['restore-absent', 'index.js', 'delete registry[name]', 'registry[name] = undefined',
    'ui', 'activation is idempotent', 'python: replacement'],
  ['rollback', 'index.js', '    unregister(session)', '',
    'ui', 'an interrupted install', '{ ...components }, before'],
  ['stale-activation', 'index.js', 'current === session', 'Boolean(current)',
    'ui', 'preload warns', 'f.warnings.length, 1'],
  ['preload-opt-in', 'index.js', "if (get('preloadPython'))", 'if (true)',
    'ui', 'activation is idempotent', 'deepEqual(ports, [])'],
  ['cache-note', cache, '[note, line, title, language]', '[line, title, language]',
    'ui', 'unique nested', 'commits, [[]]'],
  ['cache-line', cache, '[note, line, title, language]', '[note, title, language]',
    'ui', 'unique nested', 'commits, [[]]'],
  ['cache-language', cache, '[note, line, title, language]', '[note, line, title]',
    'ui', 'unique nested', 'commits, [[]]'],
  ['cache-title', cache, '[note, line, title, language]', '[note, line, language]',
    regressions, 'title changes', "key('first'), key('second')"],
  ['cache-source', cache, 'language]) + code',
    'language]) + Array.from(code).reduce((hash, c) => (31 * hash + c.charCodeAt(0)) | 0, 0)',
    'ui', 'unique nested', 'commits, [[]]'],
  ['cache-ambiguous', cache, 'index.has(key) ? null : line', 'line',
    'ui', 'no note', 'f.entries(), []'],
  ['cache-unknown', cache, 'if (key == null) return', '',
    'ui', 'no note', 'f.entries(), []'],
  ['cache-eviction', cache, 'cache.size > MAX_ENTRIES', 'cache.size >= MAX_ENTRIES',
    'ui', 'legacy line positions', "f.entries(), ['1']"],
  ['cache-disabled', block, 'if (keep) rememberOutput', 'rememberOutput',
    regressions, 'output produced while preservation', 'writes.mock.callCount(), 0'],
  ['stale-ui-cancel', block, 'onClick={state.cancel}', 'onClick={() => active.current?.cancel()}',
    'ui', 'cancel preserves', "'diagnostic'"],
  ['unmount', block, 'active.current?.cancel()', '',
    'ui', 'identity changes', 'old.closed, 1'],
  ['stale-write', block, '\n      if (!isActive() || active.current !== request) return', '\n      if (!isActive()) return',
    'ui', 'identity changes', 'f.entries(), []'],
  ['ui-timeout', block, "timeoutMs: get('timeoutMs')", 'timeoutMs: 10000',
    'ui', 'changing preserveOutput', 'f.deadlines.values()], [1001]'],
  ['receiver-limit', runners, 'emit: limitOutput(message => onEvent?.(message))', 'emit: onEvent',
    'ui', 'output remains bounded', 'entries.length, 202'],
  ['ui-result', block, "boundedText(resultText || '')", 'resultText',
    'ui', 'output remains bounded', 'entries.at(-1),'],
  ['preload-share', runners, "if (language === 'py' && python) return python", '',
    'controller', 'preload shares Python', 'transports.length, 1'],
  ['cold-busy', runners, 'if (runtime.owner) throw', 'if (runtime.ready && runtime.owner) throw',
    'generated', 'bounded interleavings', 'runs, expected.runs'],
  ['busy-cancel', runners, 'cancel() {}', 'cancel() { if (runtime?.owner) finish(runtime, error, null, true) }',
    regressions, 'a refused cancellation', 'doesNotReject(first.promise)'],
  ['wrong-id', runners, ' || request.requestId !== message.requestId', '',
    'generated', 'bounded interleavings', 'runs, expected.runs'],
  ['reused-id', runners, 'requestId: ++nextId', 'requestId: nextId',
    'generated', 'bounded interleavings', '!ids.has(requestId)'],
  ['stale-cancel', runners, 'if (runtime.owner !== request) return', 'if (!runtime.owner) return',
    'controller', 'preload shares Python', 'py.closed, 0'],
  ['stale-timeout', runners, 'if (runtime.owner !== owner) return', 'if (!runtime.owner) return',
    regressions, 'a refused cancellation', 'doesNotReject(next.promise)'],
  ['cancel-close', runners, 'execution cancelled.`), null, true)', 'execution cancelled.`), null)',
    'generated', 'bounded interleavings', 'deadline not cleared synchronously'],
  ['cold-restart', runners, 'if (runtime === python)', 'if (runtime === python && runtime.ready)',
    'generated', 'bounded interleavings', 'ports.length, expected.ports.length'],
  ['js-cap', runners, '>= 4', '> 4',
    regressions, 'Python does not consume', 'languages, ['],
  ['js-slots', runners, 'live.size - Number(!!python)', 'live.size',
    regressions, 'Python does not consume', 'languages, ['],
  ['js-close', runners, 'terminate || runtime !== python', 'terminate',
    'generated', 'bounded interleavings', 'actual.closes, Number(p.closed)'],
  ['early-dispatch', runners, 'if (runtime.ready) dispatch(runtime)', 'dispatch(runtime)',
    'generated', 'bounded interleavings', 'actual.sent.length, p.sent.length'],
  ['startup-deadline', runners, '}, 30000)', '}, 30001)',
    'generated', 'bounded interleavings', 'timers.has(actual.timer)'],
  ['startup-error', runners, "failure('STARTUP_TIMEOUT'", "failure('RUN_TIMEOUT'",
    'controller', 'deadlines are independent', 'assert.rejects(b.promise'],
  ['dispose-preload', runners, 'runtime.preload?.reject(error)', 'runtime.preload?.resolve()',
    'controller', 'disposal during initialization', 'assert.rejects(p,'],
  ['dispose-owner', runners, 'finish(runtime, stopped(), null, true)', 'close(runtime, stopped())',
    'generated', 'bounded interleavings', 'runs, expected.runs'],
  ['timeout-min', runners, 'Math.max(1000,', 'Math.max(999,',
    'controller', 'deadlines are independent', 'map(normalizeTimeout)'],
  ['timeout-max', runners, 'Math.min(2147483647, Math.trunc(ms))', 'Math.trunc(ms)',
    regressions, 'overflowing a signed timer', 'normalizeTimeout(2147483648)'],
  ['deadline', runners, '}, timeoutMs)', '}, timeoutMs + 1)',
    'controller', 'deadlines are independent', 'assert.rejects(a.promise'],
  ['timeout-close', runners, '${timeoutMs} ms.`), null, true)', '${timeoutMs} ms.`), null)',
    'controller', 'deadlines are independent', 'transports[0].closed, 1'],
  ['event-limit', format, 'count < 200 && text.length', 'count <= 200 && text.length',
    'controller', 'producer stops', 'out.length, 203'],
  ['text-limit', format, 'text.length <= remaining', 'text.length < remaining',
    'controller', 'output limits', 'out.length, n >'],
  ['unicode', format, ".replace(/[\\uD800-\\uDBFF]$/, '')", '',
    'controller', 'output limits', 'out[0].length, 65535'],
  ['cumulative', format, 'remaining -= text.length', '',
    regressions, 'stdout and stderr share', 'events.slice(1)'],
  ['late-output', 'runtime.js', 'if (live) send', 'send',
    regressions, 'a completed request', 'messages.map'],
  ['event-owner', 'runtime.js', '...entry, requestId', 'requestId, ...entry',
    regressions, 'a completed request', 'messages.map'],
  ['result-limit', 'runtime.js', 'boundedText(await execute(code, emit))', 'await execute(code, emit)',
    regressions, 'a completed request', 'messages[2].resultText'],
  ['py-destroy', python, 'value.destroy()', '',
    'python', 'conversion always', 'disposed, 1'],
  ['py-proxies', python, 'create_pyproxies: false', 'create_pyproxies: true',
    regressions, 'successful Python', 'options.create_pyproxies, false'],
  ['py-delayed', python, 'default=False', 'default=True',
    'python', 'real Python', 'entries, [['],
  ['py-globals', python, 'globals={}', "globals=sys.__dict__.setdefault('_code_globals', {})",
    'python', 'real Python', 'in globals()'],
  ['py-stream', python, 'type !== stream || text == null', 'text == null',
    'python', 'real Python', 'entries.splice(0)'],
  ['js-context', js, 'scope.manage(quickjs.newContext())', 'quickjs.vm ??= quickjs.newContext()',
    'quickjs', 'every execution', "result, '[]'"],
  ['js-null', js, 'value === undefined', 'value == null',
    'quickjs', 'only explicit returns', "execute('return null')"],
  ['js-error', js, 'exception.name = name', '',
    'quickjs', 'guest errors', "execute('const = 1')"],
  ['js-console', js, 'level: vm.getString(level)', "level: 'log'",
    'quickjs', 'console is synchronous', 'events, ['],
  ['js-stop-format', js, 'if (!full) full = write', 'full = write',
    'quickjs', 'console truncates', "result, 'false'"],
  ['js-clear', js, 'timers.delete(id)', 'timers.has(id)',
    'quickjs', 'timers pass arguments', 'events, ['],
  ['node-exports', 'javascript-runner-process.js', 'if (result !== undefined)', 'if (result !== undefined && moduleReference.exports === initialExports)',
    'legacy', 'return takes precedence', '(await outcome).resultText, text'],
  ['exit-code', legacy, 'signal ?? code', 'signal',
    'legacy', 'a real unexpected process exit', 'assert.rejects(outcome'],
  ['pipe-detach', legacy, 'detach?.()', '',
    'legacy', 'closing before ready', "listenerCount('data')"],
  ['kill-process', legacy, "child.kill('SIGKILL')", 'void 0',
    regressions, 'legacy close interrupts', "signals, ['SIGKILL']"],
  ['wait-for-exit', legacy, '[child, input, output]', '[input, output]',
    regressions, 'legacy close interrupts', 'closed, false'],
  ['fatal-startup', 'utils/json-lines.js', "type: 'fatal'", "type: 'error'",
    'legacy', 'a missing local Python', "error.type, 'fatal'"]
]

// Also used as the node:test reporter in the supervised process. Follow the
// cause chain through replay wrappers; never infer a kill from TAP prose.
export default async function* report(events) {
  for await (const { type, data } of events) {
    if (type !== 'test:pass' && type !== 'test:fail') continue
    const error = data.details.error
    let line
    if (error?.failureType === 'testCodeFailure') {
      for (let cause = error.cause; cause; cause = cause.cause) {
        if (cause.code === 'ERR_ASSERTION') {
          const frame = cause.stack.match(/[\\/]([\w-]+\.test\.mjs):(\d+):/)
          if (frame && data.file.endsWith(frame[1])) line = Number(frame[2])
          break
        }
      }
    }
    yield JSON.stringify({ name: data.name, pass: type === 'test:pass' && !data.skip && !data.todo,
      line, message: (error?.cause?.message ?? error?.message)?.slice(0, 240) }) + '\n'
  }
}

async function probe(cwd, suite, prefix) {
  // The real child fixture stages this package by path, not module resolution.
  if (suite === 'legacy') {
    cpSync(resolve(import.meta.dirname, '../node_modules/pyodide'), join(cwd, 'node_modules/pyodide'), { recursive: true })
  }
  const args = ['--test', '--experimental-test-isolation=none', `--test-reporter=${import.meta.url}`]
  if (prefix) args.push('--test-name-pattern', `^${prefix}`)
  args.push(`test/${suite}.test.mjs`)
  const windows = process.platform === 'win32'
  const child = spawn(process.execPath, args, {
    cwd, detached: !windows, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_OPTIONS: '', EXTENDED: '0', FC_SEED: '0x51a7e', FC_PATH: '' }
  })
  let stdout = '', stderr = '', expired = false
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-1200) })
  const timer = setTimeout(() => {
    expired = true
    if (windows) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { timeout: 5000, windowsHide: true })
      child.kill('SIGKILL')
    } else {
      process.kill(-child.pid, 'SIGKILL')
    }
  }, suite === 'python' ? 45000 : 15000)
  const [status, signal] = await once(child, 'close').finally(() => clearTimeout(timer))
  if (expired || signal || !stdout.trim()) throw Error(`${suite}: ${expired ? 'timeout' : signal ?? status} ${stderr}`)
  const results = stdout.trim().split('\n').map(line => JSON.parse(line))
  return { status, results, stderr }
}

async function campaign() {
  const started = performance.now()
  const root = resolve(import.meta.dirname, '..')
  const scratch = join(root, '.amp/in/mutations')
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, 'campaign-'))
  const clean = join(dir, 'clean')
  const counts = { killed: 0, survived: 0, invalid: 0 }
  try {
    const suites = new Set(cases.map(row => row[4]))
    for (const item of ['package.json', 'src', ...Array.from(suites, s => `test/${s}.test.mjs`)]) {
      cpSync(join(root, item), join(clean, item), { recursive: true, dereference: true })
    }
    for (const suite of suites) {
      const { status, results, stderr } = await probe(clean, suite)
      const failed = results.filter(r => !r.pass)
      if (status || failed.length) throw Error(`Red baseline: ${suite} ${JSON.stringify(failed)} ${stderr}`)
      for (const [, , , , file, prefix] of cases) {
        if (file === suite && results.filter(r => r.name.startsWith(prefix)).length !== 1) {
          throw Error(`Expected one baseline test: ${file} / ${prefix}`)
        }
      }
      console.log(`green ${suite}: ${results.length}`)
    }
    for (const [id, file, from, to, suite, prefix, assertion] of cases) {
      const cwd = join(dir, id)
      for (const item of ['package.json', 'src', 'test']) {
        cpSync(join(clean, item), join(cwd, item), { recursive: true })
      }
      try {
        const path = join(cwd, 'src', file)
        const source = readFileSync(path, 'utf8')
        if (from === to || source.split(from).length !== 2) throw Error(`Expected one edit: ${file} / ${from}`)
        writeFileSync(path, source.replace(from, () => to))
        const { status, results } = await probe(cwd, suite, prefix)
        const [result] = results
        if (results.length !== 1 || !result.name.startsWith(prefix)) throw Error(JSON.stringify(results))
        const line = readFileSync(join(cwd, `test/${suite}.test.mjs`), 'utf8').split('\n')[result.line - 1]
        const verdict = status === 0 && result.pass ? 'survived'
          : status === 1 && line?.includes(assertion) ? 'killed' : 'invalid'
        counts[verdict]++
        console.log(verdict, id, `${suite}:${result.line ?? '-'}`, line?.trim() ?? result.message ?? '')
      } catch (error) {
        counts.invalid++
        console.error('invalid', id, error.message)
      } finally {
        rmSync(cwd, { recursive: true, force: true, maxRetries: 3 })
      }
    }
    if (counts.survived || counts.invalid) process.exitCode = 1
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    console.log(counts, `${Math.round(performance.now() - started)} ms`)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) await campaign()
