# Startup dominates short executions

On Windows x64 10.0.26300, Intel Core i9-11900K, a cold Python run took about two seconds. A reused interpreter completed the same calculation in under 15 ms at p95. Preload remains opt-in: it shifts the startup work to activation even if nobody runs Python.

Run `npm run build` then `npm run test:performance`. The following is one run of the final local archives on 2026-12-22. The desktop matrix was running concurrently. Treat these as observations, not performance guarantees or an isolated engine comparison. Legacy used real Node 22.18.0 children and modern used Chromium 145.0.7632.6 module workers with an in-memory host fixture. The preview used React 18.3.1. Modern wall time includes Playwright communication; legacy wall time includes waiting for process close when applicable. Neither number measures a real Inkdrop button click.

## Warmups and repeated measurements

Times in ms. First is one sample, then 20 repetitions. Guest duration includes formatting but excludes readiness, message delivery, React and process exit. The JS measurement returns `42`; Python imports `statistics` and calculates the mean of `[40, 44]`. JS always gets a fresh runtime.

| Build / runtime | First | Next p50 | Next p95 | Guest p50 / p95 |
| --- | ---: | ---: | ---: | ---: |
| Legacy JS | 69.32 | 61.61 | 80.09 | 1 / 1 |
| Modern JS | 38.47 | 34.91 | 43.58 | 12 / 14 |
| Legacy Python | 1,964.23 | 2.84 | 3.57 | 3 / 3 |
| Modern Python | 2,257.28 | 7.12 | 14.74 | 4 / 7 |

Modern construction to ready, including local asset reads and verification, took 22.1 ms median / 65.2 ms p95 for 32 JS starts and 1,807.1 ms median for five Python starts across workloads. Separate Python preload measured 1,780.41 ms legacy and 1,835.30 ms modern, one each. Guest timing uses millisecond resolution. Additional cases checked structured objects, a 1,000-pair Python result, 10,000 output operations, concurrent languages, JS failure alongside successful siblings, and rejected Python requests while cold and warm.

| Runtime | Cancel to settlement | Next run | Next run after timeout |
| --- | ---: | ---: | ---: |
| Legacy JS | 4.84 | 61.63 | 59.35 |
| Modern JS | 2.50 | 28.31 | 59.54 |
| Legacy Python | 14.19 | 1,965.69 | 1,702.02 |
| Modern Python | 1.37 | 1,436.27 | 1,403.16 |

Each cell is one sample. The code printed a marker before spinning. The harness cancelled at that marker, and tested a separate synchronous loop with a 1,000 ms deadline. Modern cancellation measures calling `terminate()` and settling, not OS thread destruction. The browser also observed the worker close events and a return to zero live workers.

## Rendering and retention

- Browser fixture activation took 0.3 ms once. Median synchronous mount costs over 10 trials were 0.4, 1.1 and 5.8 ms for 1, 10 and 100 blocks. The worker count stayed at zero. This measures the components, not Markdown parsing or painting.
- A `MutationObserver` recorded 10 batches before frame coalescing and 3 afterwards on the same 10,000-line JS workload. Those two trials took 122 and 143 ms to display truncation: fewer updates, no demonstrated speedup. The final sample took 88.20 ms in 3 batches, then 60.17 ms from requesting Cancel to the cancellation message. The 20 ms heartbeat's longest gap was 79 ms over 1,215 ticks, with one 71 ms main-thread long task. The workload includes test setup, screenshots and explicit GC. This does not attribute the long task to the plugin.
- The performance pass saw 50 worker creations and closes before the retention check. Three further 20-run batches mounted, executed, removed and deactivated the installed plugin. CDP heap snapshots after GC showed 2 `Worker` objects, 1 `MessagePort`, 0 `MessageChannel` and 2 `ArrayBuffer` objects each time, with no live browser workers. Object counts include prototypes and harness objects. The three samples had 61, 45 and 61 DOM nodes and 163 JS listeners each. Post-GC renderer heaps were 3,898,436, 3,929,008 and 3,945,820 bytes. Before Playwright interacted with the preview the renderer had 133 listeners after controller disposal; the difference was not cumulative over the 60 cycles. These are samples, not peak memory or a proof of zero retention.
- See the [30-minute soak](soak.md) for legacy host RSS, heap trends, heartbeat and child exit counts. Neither harness measures an entire desktop's peak memory, per-worker WASM high-water marks or every internal PyProxy. A higher RSS alone cannot identify a leak.
