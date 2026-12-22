# Source mutation results

**78 killed, 0 survived, 0 invalid** in **34,199 ms** on Windows x64, Node 22.18.0. The timer includes staging, the clean runs, all 78 isolated runs and cleanup. This is a targeted set of single source edits, not a score for every possible mutation or a test of packaged files.

## Reproduce

With the lockfile dependencies installed, run from the repository root in PowerShell:

```powershell
npm run test:mutation    # equivalent to node test\mutation.mjs
```

The [harness](../test/mutation.mjs) snapshots `src`, `package.json` and the corresponding tests under a unique `.amp\in\mutations\campaign-*` directory. It resolves development dependencies from the checkout and copies the local Pyodide package for the legacy fixture that reads it by path. Do not replace `node_modules` during a run. No install, profile, registry access, external service or production edit is needed.

The unmodified snapshot must pass every case in each selected file before any edits. This run passed **59 tests**: UI 16, mutation regressions 9, controller 9, generated 5, Python 2, QuickJS 8 and legacy 10. Generated tests use `EXTENDED=0`, `FC_SEED=0x51a7e` and an empty replay path.

Each row in `cases` specifies the exact replacement, test and expected assertion. The harness requires one source match, applies one edit to a fresh copy, then runs the named test in a separate Node process. It runs these processes serially and removes each copy in `finally`. The supervisor allows 45 seconds per Python-suite invocation and 15 seconds otherwise, with process-tree termination on expiry. Each verdict prints the mutation ID, test file, line and assertion when available.

- **Killed:** the one selected test failed with `ERR_ASSERTION` at the intended assertion, including assertions wrapped by the model replay code. Exit status alone is insufficient.
- **Survived:** the selected test passed. This does not imply every other test would pass.
- **Invalid:** a stale edit, wrong test or assertion, crash, timeout, hook failure or other inconclusive result. A red baseline aborts the campaign. Survivors and invalid outcomes both make the command fail.

## Final campaign

| Decision | Killed / tried | What the tests distinguished |
| --- | ---: | --- |
| Manual execution | 11 / 11 | Starting on mount, preload, print, refresh or cache restoration; enabling inline, unsupported, print or blank blocks; accepting a second click or dispatching twice per click |
| Activation | 6 / 6 | Duplicate registration, restoring over a replacement, leaving absent keys, missing rollback, obsolete preload warnings, unsolicited preload |
| Cache identity and retention | 9 / 9 | Note, line, language, title, exact source (`Aa` and `BB` collide under the old hash), ambiguous matches, absent identities, eviction at 32, preservation off |
| Preview lifecycle and output | 7 / 7 | Losing local errors on autosave, stale Cancel, missing unmount cancellation, stale cache write, ignoring the click-time timeout, unbounded incoming events or result |
| Ownership and cancellation | 12 / 12 | Sharing and reserving cold Python, refused and obsolete handles, wrong or reused IDs, obsolete deadlines, cancellation cleanup, replacing a failed cold runtime, four independent JS slots, closing JS after completion |
| Startup, disposal and deadlines | 9 / 9 | Early dispatch, startup deadline and error classification, settling preload and owner on disposal, minimum and maximum timeout, exact expiry, closing the timed-out runtime |
| Output and envelopes | 7 / 7 | 200-event and 65,536-unit boundaries, intact surrogate pairs, cumulative budget, post-terminal output, adapter-owned request IDs, bounded results |
| Python | 5 / 5 | Result destruction, nested proxy allocation, delayed task output, fresh globals, switching streams |
| QuickJS | 6 / 6 | Fresh contexts, `null` versus no return, exception name, console level, stopping formatting after truncation, timer cancellation |
| Legacy processes | 6 / 6 | Explicit return versus exports, unexpected exit code, listener detachment, forced termination, waiting for child close, fatal initialization failure |

## What survived during development

These four edits passed their original selected tests. Each failed on rerun against a [deterministic regression](../test/mutation-regressions.test.mjs):

| ID | Why the original check missed it | Added observation |
| --- | --- | --- |
| `late-output` | The event budget was already exhausted before the late write. | Invoke the saved emitter after completion with budget left. |
| `py-proxies` | The assertion inside `toJs` was caught by the conversion fallback. | Capture conversion options and check them outside the callback. |
| `kill-process` | A responsive child exited on stdin EOF even without a kill signal. | A controlled child stays alive until explicit close; require exactly one `SIGKILL` and wait for closure. |
| `cache-disabled` | A layout effect cleared the cache before a subsequent render could detect an erroneous write. | Start with preservation off, count writes directly, then re-enable and require no restored output. |

Exploratory runs also produced inconclusive failures, not kills. Some generated failures contained only a formatted property report, so direct cases now check refused cancellation, stale deadlines, timeout overflow and the shared stream budget. Other edits reached a different assertion first: a live startup timer after cancellation, the count of warnings after reactivation and the sampled timeout. The final rows identify those actual observations. Earlier trials are not added to the final denominator.
