# 30-minute runner soak

**Passed on 2026-12-22, starting 12:34:01 UTC.** The session ran for 1,800.012 seconds on Windows x64 (10.0.26300), Node 22.18.0 and React 18.3.1. No unexpected failures, watchdog trips or orphaned runners were observed. Host RSS rose by 17.90 MiB, so this run does not establish that memory use is flat.

## Results

The host settled **1,080 Run actions** in 360 rounds. Each round had a successful concurrent pair and one extra exercise. The host performed 3,150 explicit preview renders including initial mounts, 360 note round trips and 360 off/on cycles of output preservation. Of the 1,800 seconds, 250.474 seconds (13.9%) were spent in rounds, including startup and deliberate waits. This is elapsed work time, not CPU utilization.

| Run to settlement (ms) | Runs | p50 | p95 | Max |
| --- | ---: | ---: | ---: | ---: |
| JavaScript, mixed pair | 360 | 54 | 66 | 369 |
| Python, cold | 120 | 1,203 | 1,420 | 1,725 |
| Python, reused | 240 | 4 | 5 | 7 |
| JavaScript Cancel | 30 | 166 | 175 | 179 |
| Python Cancel | 30 | 164 | 175 | 175 |
| JavaScript timeout | 30 | 1,057 | 1,078 | 1,078 |
| Python timeout | 30 | 1,015 | 1,027 | 1,033 |
| JavaScript burst | 30 | 101 | 118 | 123 |
| Python burst | 30 | 5 | 7 | 7 |
| JavaScript exception | 30 | 51 | 61 | 65 |
| Python exception | 30 | 7 | 11 | 14 |
| JavaScript forced exit | 30 | 167 | 175 | 176 |
| Python forced exit | 30 | 163 | 172 | 175 |
| Note switch during JavaScript | 30 | 7 | 9 | 10 |
| Deactivation during Python | 30 | 9 | 11 | 12 |

Cancel and forced exit include a deliberate 150 ms delay before intervention. Each burst produced exactly one truncation marker after the first 200 of 500 JavaScript logs or 65,536 of 80,000 Python characters. All 60 planned exceptions and 60 forced exits surfaced the expected errors. The next mixed pair succeeded after each fault.

The supervisor received **8,718 heartbeats**, with a maximum interval of 441 ms. The host reloaded the plugin 30 times. All **660 runner processes** closed (540 JavaScript, 120 Python; at most two live simultaneously). The final resource sample contained two pipe handles and one timer, no process handles. A separate Windows process check after exit found no remaining runners or temporary profile.

| Approx. minute | Completed rounds | Post-GC host heap (MiB) | Host RSS (MiB) | Cumulative cold Python p95 (ms) |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 13 | 8.92 | 57.85 | 1,605 |
| 5 | 61 | 8.27 | 58.91 | 1,526 |
| 10 | 121 | 8.63 | 59.98 | 1,485 |
| 15 | 181 | 8.35 | 65.48 | 1,485 |
| 20 | 241 | 8.79 | 74.42 | 1,503 |
| 25 | 301 | 8.76 | 74.72 | 1,485 |
| 30 (after teardown) | 360 | 8.77 | 75.75 | 1,420 |

Across 30 samples the host's post-GC heap ranged from 8.18 to 9.12 MiB. RSS increased in steps, then stayed between 74.42 and 75.75 MiB from minute 20 onward. An independent `Win32_Process` check sampled the host 113 times at roughly 15-second intervals starting 103 seconds in: 184–194 handles and 9–11 threads, ending at 184 and 9. These snapshots can miss short-lived peaks. They do not identify the cause of RSS growth or rule out a slower leak.

## Reproduce

With dev dependencies, Node 22, `tar` and the locally built legacy archive available, run `npm run test:soak` from the repository root. To use a saved build, run `node test/soak.mjs <path-to-trusted-legacy.tgz>`. The test does not install packages, start Inkdrop or rebuild `dist`. It reads the archive once and extracts it into a new temporary directory used as the host's working directory and profile. The supervisor removes it on exit.

The test bundles `src/index.js` and its legacy transport in memory once. It loads that bundle with `__dirname` pointing at the extracted `lib`, so JavaScript runs in real Node child processes and Python runs in the packaged Pyodide child. React Test Renderer drives the Run and Cancel handlers and checks rendered output. The note context, component registry and settings store are fixtures. This does **not** measure the Inkdrop desktop UI, a browser worker, QuickJS, or the tarball's own `index.js`.

The measured session used a saved copy of `code-runner-0.1.1.tgz`. An earlier preflight loading its older `index.js` stopped before any runs because it did not register the checkout's `preserveOutput` observer. The full session used the source host and archived runner files as described above. Later rebuilds are not covered by these results.

- Archive SHA-256: `b879ee5a9ba26d7000aedef07a0fb52dd52d9602a443fe08a3de5fb0af0d6468`
- In-memory host bundle SHA-256: `7a637bf889a84018eb86f3947717e3b3a97752e6a71ab6fd8c235893df3a3dac`

## Workload and checks

- Each round starts JavaScript and Python together, rerenders both while pending, checks their distinct logs and results, switches notes and back, then disables and restores output preservation. The next round also verifies recovery from the previous one.
- A second exercise rotates through 12 cases: Cancel, a one-second timeout, output truncation, an intentional code error and an unexpected child exit in each language, then switching notes during JavaScript and reloading the plugin during Python. The exit tests kill only the child tracked for that block. Slow snippets wait asynchronously instead of spinning. The timeout setting changes after Run to check that the original deadline still applies.
- The interval between round starts is at least five seconds and at least twice the work time. A separate Node process monitors 200 ms heartbeats and completion messages. A five-second heartbeat stall or 45 seconds without progress fails the run. The host checks the expected live process count after each round and verifies child closure, registry restoration and observer removal on deactivation.
- The JSON lines on stdout include archive and in-memory bundle hashes, cumulative counts, wall-clock latencies, and roughly one sample per minute plus a final sample after teardown. Memory is for the host only; a forced GC precedes each sample. Latency runs from Run to handler settlement, including startup, intentional waits and teardown where applicable. It is not pure interpreter time or Cancel-to-stop latency.
