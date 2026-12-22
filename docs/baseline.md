# Code Runner 0.1.0 baseline

The archived commit `48d67c6b8c56816be43f4a7e2de72230d41345ed` passed all **21 shared cases**. The original also lost requests during Python startup, reused output across notes and left JavaScript processes running after completion. Those are observations of the old release, **not** compatibility requirements.

## Reproduce the original

Use a fresh scratch directory, with `/.amp/in/` already locally excluded and the repository's development dependencies installed. In PowerShell from the repository root:

```powershell
$base = '.amp\in\baseline'
New-Item -ItemType Directory -Path $base -ErrorAction Stop | Out-Null
git archive --format=tar --output=.amp/in/baseline/original.tar 48d67c6b8c56816be43f4a7e2de72230d41345ed
tar -xf "$base\original.tar" -C $base
Remove-Item -LiteralPath "$base\original.tar"
Push-Location $base
try {
  npm ci --no-audit --no-fund
  npm run build
} finally { Pop-Location }
node test\baseline.mjs
```

If the archive is already built, run only the last command. The [harness](../test/baseline.mjs) loads its `lib/index.js` in memory, exposes the bundle's internal `require_runners()` to the test, and supplies a synthetic Inkdrop host and React test renderer. It runs the real archived JavaScript and Pyodide children. It does not use Inkdrop, real notes, an account, a profile, a browser or an external execution service.

The CLI forks the probe under a separate 120 s watchdog. The probe records child PIDs, checks actual exit or signal status independently of plugin listeners, and kills remaining children in `finally`. The supervisor also tracks outstanding PIDs for abnormal exit. The slow snippets are finite. The 350 ms pending checks below are bounded observations, not claims of infinite waits.

Recorded on Windows x64 10.0.26300, Node 22.18.0, npm 10.9.3, esbuild 0.28.0, Pyodide 0.29.3, React and react-test-renderer 18.3.1. Archive/extract took 77 ms, `npm ci` 1,028 ms and build 393 ms. The final CLI run took **15,326 ms** under supervision (15,376 ms including Node startup/exit). All **28 runner processes exited**, including one explicitly killed by the probe. Timings below are wall-clock observations, not performance targets.

## Shared adapter checks

Importing the module does not run the CLI or require the archive. Pass each adapter's `runCode` function to `await checkCorpus(runCode, 'legacy')` or `await checkCorpus(runCode, 'modern')` from `test/baseline.mjs`. The caller owns adapter setup and disposal. The function returns per-case wall milliseconds. The archive CLI uses `'baseline'`; the measurements here are **only** for that variant.

Every case supplies nonblank code and asserts its own expected result or rejection and complete ordered event sequence. No backend supplies the expected values for another. Successful durations must be finite and nonnegative. Request IDs, stack traces, engine-specific error wording and exact durations can vary. Thrown errors must retain the original failure text. The corpus checks `RUN_TIMEOUT` against a 1,000 ms deadline (50 ms early tolerance), cancels only after the `started` event, and applies its own 30 s watchdog per case.

| Original cases | Asserted outcome | Wall ms, in order |
| --- | --- | --- |
| README JS, Python | `log: hello from js` then `{ value: 5 }`; `stdout: hello from python` then `7` | 39, 1,314 |
| JS await, expression without return | Plain `café` then a newline and `☕`; empty result | 38, 40 |
| JS console levels | `info: one 1`, `warn: two`, `error: three`, `debug: four`, result `false` | 40 |
| JS throw, syntax | `EXECUTION_FAILED` for both; only the throw logs `before` and contains `js failure` | 39, 38 |
| Python streams, dictionary | stdout `one`, stderr `two`, stdout `three`, result `éclair`; `{ items: [ 2, 'a' ] }` | 2, 2 |
| Python assignment, next run | Empty result, then `absent` (fresh globals) | 1, 1 |
| Python raise, syntax | `EXECUTION_FAILED` for both; only the raise prints `before` and contains `py failure` | 5, 2 |
| JS timeout, recovery, cancel, recovery | `RUN_TIMEOUT` during synchronous work, `42`, `RUN_CANCELLED` during an async wait, `42` | 1,010, 37, 41, 35 |
| Python timeout, recovery, cancel, recovery | Same codes and results as JS; cancellation marker is stdout rather than a console log | 1,011, 1,286, 10, 1,310 |

**Allowed formatting differences:** The JS README object retains Node inspection in legacy and becomes two-space pretty JSON in modern. The Python dictionary becomes two-space pretty JSON in both new adapters. Both strings and all event text remain plain. The test asserts the exact multiline representations; it does not parse both as equivalent or trim whitespace.

## Original-only observations

- **Activation and settings.** Activation installed one renderer for `default`, `js`, `javascript`, `py` and `python`. Both activation and deactivation dispatched `core:preview-render`. Deactivation restored existing entries but left previously absent aliases as `null`. Activating twice then deactivating once left the wrapper installed. Defaults were integer `timeoutMs = 10000` (minimum `1000`), boolean `preserveOutput = true` and boolean `preloadPython = false`. Enabling preload started one Python child on activation and the next run reused it.
- **Preview and print.** SQL delegated to the prior default. Uppercase `JS` rendered idle without execution. Run showed log and result, or `Completed with no output.` Running disabled Run and exposed Cancel. Cancel and a configured 1,000 ms timeout displayed the corresponding JavaScript errors. Print disabled Run, hid cached output and showed `Execution is disabled in print mode.` Even calling the disabled handler directly started no process.
- **Cache.** Remount restored `visible` and `Aa`. Keeping language, title, line and source fixed but changing synthetic note ID also restored them. Even changing `return "Aa"` to `return "BB"` restored `Aa`: the two sources collide under the original 31-based hash. Disabling preservation removed the output on remount.
- **Python concurrency.** Two calls in the same turn, both warm and cold, returned `22` for the second while the first (`11`, 200 ms timeout) was still pending 350 ms later. A third returned `33`. Once execution had visibly started, another request correctly rejected with `RUNNER_BUSY`, but cancelling that refused handle cancelled the active request. A previously completed handle also cancelled a later active request.
- **Python startup and disposal.** A cold `55` succeeded in 1,364 ms despite a 200 ms execution timeout: the timer starts after readiness. Immediate cold cancellation followed by `77` took 1,188 ms and reused the same child. Deactivation during execution rejected Python with `RUNNER_STOPPED`. Deactivation during startup stopped the child but left both preload and the waiting request pending at 350 ms.
- **JavaScript processes.** An in-flight JS run still returned `late` after deactivation. `module.exports` and built-in `node:path` worked; raw stdout/stderr produced no output events. The exposed `process.exit()` rejected with `EXECUTION_FAILED`; an unresolved promise with no live event source produced `RUNNER_EXIT`. A five-second timer kept a child alive 1,200 ms after it returned `done`, despite cancellation, disposal and a 1,000 ms timeout. The probe terminated that child explicitly.
