# Code Runner release verification, 2026-12-22

**Code Runner 0.1.1 and 0.2.0 are live on the [Inkdrop registry](https://api.inkdrop.app/v2/packages/code-runner).** The downloaded packages matched all 37 legacy and 40 modern files. A real desktop with Node integration disabled, Inkdrop 5.8.x and 6.0.x, and macOS remain unverified.

The [installation guide](../README.md) covers manual replacement, rollback, settings, limits and capabilities. The [live registry checks](registry.md) show why an older desktop can resolve a compatible update but hide the plugin from its Install list. Keep legacy fixes on 0.1.x. Replace the whole package when crossing 6.5 in either direction. Do not depend on automatic downgrades or the CLI's default host version.

## What the registry delivered

Published 0.1.1 first, verified a fresh unpinned 6.4.0 installation, then published 0.2.0. These are the SHA-256 digests of the downloaded IPM tarballs, which have a different archive layout and compression from the local npm packs.

| Registry download | Bytes | SHA-256 |
| --- | ---: | --- |
| [0.1.1](https://api.inkdrop.app/v2/packages/code-runner/versions/0.1.1/tarball) | 5,570,841 | `14ae21615c130259345bf100763ec904ca348b258cee0821440436c7138f7ceb` |
| [0.2.0](https://api.inkdrop.app/v2/packages/code-runner/versions/0.2.0/tarball) | 5,828,280 | `86ba51607bfeb9fbc2c0b3509cf3fe0855db912e379dbf694780fe4b1814e6d6` |

The Windows `--upgrade` run passed again using those exact downloads, from 0.1.0 on 6.4.0 through 6.5.0 and two launches of 6.5.1, then back to 6.4.0. The desktop tests used isolated profiles with outbound connections blocked. The IPM install and update checks used the live service separately, without opening notes.

## Local build provenance

The clean starting commit was `48d67c6b8c56816be43f4a7e2de72230d41345ed`. The [baseline](baseline.md) was CommonJS 0.1.0, esbuild 0.28.0 targeting Node 18, with Pyodide 0.29.3 and ws 8.20.0 locked. Both new packages keep that esbuild and Pyodide version. The private source root is for development. Each output has a separate manifest, `main: ./lib/index.js`, styles, licenses and local runtime files. Neither needs npm scripts or runtime `node_modules`.

| Archive in `dist` | Inkdrop range | Format | Compressed / unpacked bytes |
| --- | --- | --- | ---: |
| `code-runner-0.1.1.tgz` | `>=5.8.0 <6.5.0` | CommonJS, Node 18 target | 5,564,762 / 12,532,369 |
| `code-runner-0.2.0.tgz` | `>=6.5.0 <7.0.0` | native ES modules, Chrome 120 target | 5,817,797 / 13,124,013 |

SHA-256 of the local release files:

```text
9bc8b0ca76198165b3bb95e7ac13646cae8c4a44bd5faef825253e89007106f0  code-runner-0.1.1.tgz
34ecda6804ba81fed8dcc0e18e02dc00a923d7e7bb54f018fb4e0faf8eddc78c  code-runner-0.2.0.tgz
0871dcf18a53a5b09fc626d7295794207a2d159bc03938b8690d4bd91742904f  package-lock.json
```

The Windows and Linux matrices below used the pre-release packs with SHA-256 `2eea51786c11fd01c5bf09949321ca2d70931b1bb4cbd2ecc8cdbd0d4dc6a7bf` and `7243d4947619a72016090c51218da2e6a239cf9ed5df70ea6ec43453303deee0`. On Windows 10.0.26300 x64, Node 22.18.0 and npm 10.9.3, `npm ci --no-audit --no-fund` and `npm run build` produced identical archive bytes to a second `npm ci` followed by `npm run build:modern` then `npm run build:legacy`. The npm download cache was not purged. The release rebuild changed only `README.md` in both trees, verified by SHA-256 for every file. Both rebuilt archives passed the packaged integration suite and Windows desktop checks on 6.4.0 and 6.5.1.

Git's Windows checkout initially changed line endings in 28 license files and the Python asset adapter. The source tree now pins the line endings of the lockfile and copied files. A clean checkout followed by `npm ci` and `npm run build` reproduced both release archive hashes above. The `v0.1.1` and `v0.2.0` release trees each contain one installable package. Their parent is the shared development revision. Use the `.tgz` and matching `.sha256` from GitHub Releases for manual installation.

The [archive verifier](../scripts/distribution.mjs) checks manifests, exact filenames, required assets and [hashes](../src/utils/asset-hashes.js), build inputs, imports and emitted code. [Installation](../test/install.mjs) compares every extracted file against its staging tree. All 43 legacy and 55 modern package/graph defects were rejected, and the restored controls passed. The separate offline IPM replay exercised 13 host versions × four installed states with simulated service responses, plus filtering, packing, extraction, upgrading, pinning and rollback on disk.

## Why the modern package uses two module workers

The [migration guide](https://developers.inkdrop.app/appendix/plugin-migration-to-es-modules), [6.5 announcement](https://forum.inkdrop.app/t/inkdrop-desktop-v6-5-0-japanese-support-es-modules-for-plugins/5630) and [official plugins](https://github.com/inkdropapp/plugins/tree/3dcb3412503258c9fe593ac7da2a7ff426f93f7b) distinguish ESM adoption from future Node removal. The plugin exports named `activate`, `deactivate` and `config`. The preview imports Inkdrop's modules and React. Workers do not need the window import map.

Before the migration, a minimal installed Windows 6.5.1 prototype loaded `inkdrop-plugin://installed/code-runner/index.js` from a profile containing spaces and Japanese characters. It registered a Markdown component, saw React 19.3.1 and read `timeoutMs = 10000`. A QuickJS worker resolved an awaited `8`, entered a synchronous loop and was terminated while the preview could still schedule frames. A separate worker returned Pyodide 0.29.3 and `7` for `3 + 4`. A fresh JS worker returned `8` again.

The packaged Python worker URL was `inkdrop-plugin://installed/code-runner/lib/python-worker.js`. Both the renderer and worker reported origin `file://`; the worker reported a secure context. The renderer's CSP meta tag contained `script-src 'self' 'unsafe-inline' blob: inkdrop-plugin:`. Installed `.js` and `.mjs` requests returned 200 `text/javascript; charset=utf-8`. WASM, ZIP and lock JSON requests returned 403 `text/plain; charset=utf-8`, consistent with the 6.5.1 protocol handler's extension allowlist. Actual WebAssembly compilation succeeded. The code does not change that policy.

- **JavaScript:** a native worker would avoid an engine download and provide native promises, timers and web APIs, but the real module worker also exposed `process` and `require`. Native evaluation would give snippets that environment. Instead the worker hosts [QuickJS](../licenses/modern/NOTICE-quickjs.txt) 2025-09-13 + f1139494 via quickjs-emscripten 0.32.0 (MIT). Its 503,134-byte WASM runs an async block body with guest timers, console capture, a job pump and block-relative errors. The host can terminate either kind of worker externally. The 64 MiB guest allocation limit is not a worker memory limit. We did not benchmark native eval against QuickJS after ruling out its capabilities.
- **Python:** follow the [0.29.3 worker](https://pyodide.org/en/0.29.3/usage/webworker.html) and [deployment](https://pyodide.org/en/0.29.3/usage/downloading-and-deploying.html) docs. That release ships `pyodide.asm.js`, unlike the `.asm.mjs` in the [stable guide](https://pyodide.org/en/stable/usage/webworker.html). The lock's internal `0.28.0.dev0` string does not identify the npm distribution. The build verifies the pinned upstream bytes. Two upstream dual-environment modules retain dormant Node and remote-loading code. A checked module-local prefix shadows Node detection and binds their fetch to one-shot bundled data. There is no global patch or CDN fallback. The legacy Python child verifies its files before Emscripten can abort on a missing or damaged library.
- **Transport:** [module worker URLs](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Using_web_workers) resolve from `import.meta.url`. The preview reads only fixed files with Inkdrop's `env.fs.readFile` under the installed package path, copies sliced buffers and transfers the data and a private port. Workers verify incoming asset hashes. No worker can request an arbitrary file from this interface. Legacy messages use a separate pipe, not stdout. All outputs are text. This design is for trusted code, not a security sandbox.

## What ran in the actual application

The [desktop harness](../test/desktop.mjs) launched real builds in test mode with temporary home, data, package and cache paths. It extracted the matching archive outside the checkout, drove synthetic notes over CDP and supervised only its own app process tree. No profile link, account login, security override or personal database was needed. The main-process test guard prevents protocol registration and blocks outbound TCP. Chromium also used a dead proxy and failed DNS resolution. Linux ran in a separate network namespace with only loopback. Host attempts included `sessions.bugsnag.com` and `api.inkdrop.app`. No external runtime asset request was observed.

| Inkdrop | Electron / bundled Node | Windows x64 | Ubuntu 24.04.3 x64 under WSL2 | Renderer `require` |
| --- | --- | --- | --- | --- |
| 6.3.0 | 44.7.0 / 24.21.0 | legacy passed | legacy passed | function |
| 6.4.0 | 44.10.2 / 24.22.2 | legacy passed | legacy passed | function |
| 6.5.0 | 44.10.2 / 24.22.2 | modern passed | modern passed | function |
| 6.5.1 | 44.10.2 / 24.22.2 | modern passed | modern passed | function |

Each run checked the two README results and logs, runtime labels, applied styles, two identical notes and a return to the first, unchanged source, the print renderer, JS capabilities and errors, Python traceback lines, compute-bound cancellation and timeout in each language, recovery to `42`, disable, re-enable and Python preload. Real export processing used `printMode: true`, not an OS print dialog. The supervisor ends each test session by terminating its process tree, so relaunch checks cover persisted data after process exit, not a graceful application quit.

The [offline matrix](../test/desktop-matrix.mjs) executed 25 of 6,016 feasible rows per OS (seed 334462). Each covered all 590 modeled pairs and 49 selected triples, including build × path × offline. The union of the two logs contained **626 distinct pairs**. Warm means a previous Python invocation left a checked module marker; preload can also run before the first invocation. JS is fresh per run. Only Python exercises a missing library, without preload. Print never starts a snippet, and timeout rows use 1,000 ms. Other timing and failure combinations use [controlled three-way tests](generated.md), not additional desktop rows.

**Upgrade and rollback passed on both Windows and Linux.** Each sequence started on Inkdrop 6.4.0 with the public [0.1.0 archive](https://api.inkdrop.app/v2/packages/code-runner/versions/0.1.0/tarball) and its original locked dependencies. The replacement 0.1.1 read the saved 2,345 ms timeout. The test then set a 1,000 ms timeout and enabled Python preload. Both preferences survived the switch to 0.2.0 on 6.5.0, two launches of 6.5.1 and the return to 0.1.1 on 6.4.0. All six launches on each OS reopened or created the same synthetic note, checked its source and ran both examples. The harness replaced the installed files directly; it did not exercise a live registry update.

## Independent checks and limits

- The [21-case corpus](baseline.md) passed against the archived original and both new runtimes. It checks independent expected events, error codes and results with an explicit formatting allowlist. The legacy corpus also passed on Node 18.20.8 x64 with the source controller and transport pointing to the extracted children. The real desktop checks exercise packaged entrypoints. UI comparisons use separate characterization and integration assertions, not a byte-for-byte replay of every historical UI state.
- Chromium 145.0.7632.6 loaded the extracted modern entry with no Node globals. Playwright fulfilled only a synthetic in-memory origin, without a web server. The tests observed 43 worker starts and closes, no remote reads, and recovery from a missing ZIP, mismatched WASM and wrong worker MIME. A deliberate 404 appears in the fault log. The browser fixture uses React 18.3.1. It cannot establish compatibility with a future Node-disabled Inkdrop build.
- The default suite passed 65 tests. V8/c8 reported 95.72% lines, 89.78% branches and 93.33% functions across `src`; these figures exclude execution in separately loaded browser bundles and do not credit all child entrypoints. The extended run passed 68 tests, including 500 activation cycles, 1,000 rerenders, [model and permutation checks](generated.md). [All 78 targeted source mutations](mutations.md) failed at the intended assertions.
- The browser exercised Tab and Enter on Run, Space on Cancel, keyboard focus, disabled controls, literal HTML-like output, scrolling and truncation during a 10,000-line burst. Captures cover light and dark backgrounds, 800 and 390 CSS pixel widths, 1.5 device scale, 120% CSS zoom, running, cancelled, timed out, traceback, Unicode, long lines, empty results, print and multiple blocks. These are representative checks, not a screen-reader audit, native app zoom test or exhaustive theme comparison.
- [Performance and heap samples](performance.md) cover both runtimes and the modern preview. The [30-minute legacy soak](soak.md) exercised an earlier runner archive and a source host, with 1,080 actions and 660 confirmed child closures. It does not certify these final archives or a 30-minute modern desktop session. No whole-application peak memory bound or exact count of interpreter-internal proxies was established.

## Reproduce in a disposable environment

Use Node 22.18.0, npm 10.9.3 and `tar`. Install Playwright's matching Chromium separately or set `CHROME` to its executable. Dependency and host downloads may need a network; runtime tests do not. Keep `/.amp/in/` in the local Git exclude file. See [baseline](baseline.md) for the archived checkout and [registry](registry.md) for the pinned IPM bundle. Without that bundle the registry command runs only semver checks.

```powershell
npm ci --no-audit --no-fund
npm run build
npm run test:baseline
npm run coverage
$env:EXTENDED = '1'; npm test; Remove-Item Env:EXTENDED
npm run test:archives
npm run test:registry
npm run test:integration
npm run test:mutation
npm run test:performance
npm run test:soak
```

Use only verified test-mode hosts. Windows uses `C:\Program Files\Inkdrop\Inkdrop.exe` for 6.3.0 and `.amp\in\<version>\app\Inkdrop.exe` for the others. Linux expects `$INKDROP_TEST_BUILDS/<version>/opt/Inkdrop/inkdrop` extracted from the matching amd64 Debian archive, an X display, GTK/GBM, NSS, NSPR, ALSA and `libxkbfile.so.1` (required by 6.3/6.4). Here dependencies were unpacked into a temporary library path, without system installation. Use an isolated Linux user/network namespace, bring up only `lo`, and use a disposable HOME. For `--upgrade` cache `original.tgz` in `.amp/in/registry/` (the harness verifies SHA-256 `7db4a51ad71ca2490373b2549c892f9c993dfcd21806ea02a22738bbb782c542`) and prepare the baseline dependencies first.

```sh
node test/desktop.mjs 6.3.0 6.4.0 6.5.0 6.5.1
node test/desktop.mjs --matrix
node test/desktop.mjs --upgrade
```

The [Windows](https://inkdrop-dist.s3.ap-northeast-1.amazonaws.com/releases/latest.yml) and [Linux](https://inkdrop-dist.s3.ap-northeast-1.amazonaws.com/releases/latest-linux.yml) feeds identified 6.5.1 as latest at verification. Sampled 5.8.x and 6.0.x installer URLs returned 403. That is an acquisition gap, not an incompatibility finding. No local macOS host was available. Before claiming full-range support, repeat installed checks on those releases and a genuine Node-disabled host. The live IPM checks do not test the desktop's Preferences screen.
