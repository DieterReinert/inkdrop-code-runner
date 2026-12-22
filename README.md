# Code Runner plugin for Inkdrop

Click **Run** on a JavaScript or Python fence in Markdown preview. Logs appear below the code, followed by the result, an error or a no-output message. **Cancel** stops the running block. Opening, editing, printing and restoring a preview never run the code.

**Run only code you trust.** In particular, JavaScript on older Inkdrop releases can read and change files with your account's permissions. Review code before running a shared or synced note.

## Choose the package for your desktop

| Inkdrop | Plugin version | JavaScript | Python |
| --- | --- | --- | --- |
| 5.8.0 to 6.4.x | `code-runner@0.1.1` (CommonJS) | Node.js child process | Pyodide child process |
| 6.5.0 to 6.x | `code-runner@0.2.0` (ES modules) | QuickJS in a worker | Pyodide in a worker |

Install **code-runner** in Inkdrop Preferences. If you already use the plugin, check for updates there. When upgrading to Inkdrop 6.5 or later, switch to 0.2.0. **JavaScript now runs in QuickJS on 6.5+.** Replace `module.exports` with `return` and check the [runtime differences](#what-runs-locally) before running blocks that use Node.

Older desktops may hide the plugin in the Install list. To install a specific version or roll back, quit Inkdrop and use the current `ipm` CLI. Set `INKDROP_VERSION` to your actual desktop version in a new terminal. For example, on Inkdrop 6.4.0 in PowerShell:

```powershell
$env:INKDROP_VERSION = '6.4.0'
ipm install code-runner@0.1.1
```

On Inkdrop 6.5.1, use `6.5.1` and `code-runner@0.2.0` instead. Close that terminal afterwards. To roll back across 6.5, restore the older desktop and reinstall 0.1.1. Keep only one copy enabled. Both builds use the same preference keys. Neither targets Inkdrop 7. Windows and Linux desktop checks cover 6.3.0, 6.4.0, 6.5.0 and 6.5.1. Earlier versions remain compatibility targets, not verified desktop builds.

For a local build, verify `dist/code-runner-<version>.tgz` against `dist/legacy.sha256` or `dist/modern.sha256`. With Inkdrop closed, back up the old `packages/code-runner` outside the packages directory. Extract the archive and move its inner `package` directory to `packages/code-runner` in the Inkdrop data directory. Do not overlay files or link the development checkout. Restart Inkdrop and try both examples below.

Getting the plugin or development dependencies may require a connection. After installation the examples work offline, without npm, system Python, an execution service or a CDN. If startup fails, check the version, re-extract the complete package and retry. Do not loosen the app's security settings.

## Usage

### JavaScript

````markdown
```js
console.log('hello from js')
return { value: 5 }
```
````

### Python

````markdown
```python
print("hello from python")
3 + 4
```
````

The first block logs `hello from js` and returns an object with `value` set to `5`. The second prints `hello from python` and returns `7`. Fence names `js`, `javascript`, `py` and `python` are case-insensitive. Empty and print-mode blocks have disabled controls. Inkdrop renders ordinary code and other languages as before.

## Settings

You can configure the plugin from Inkdrop Preferences:

- `timeoutMs` (10,000, minimum 1,000): sampled at Run. Startup has its own 30-second deadline. The execution clock starts when the ready runtime receives work from the controller. The first terminal event handled by the controller wins, even at the deadline. The displayed duration measures execution and formatting inside the runtime, excluding startup.
- `preserveOutput` (on): keep the last 32 completed outputs in memory when reopening a preview. Turning it off clears the cache. New results still stay visible on the current block through autosave. No output is written to your note. Restarting or disabling the plugin clears the cache too. Matches require a note ID, position, title, language and exact code. Ambiguous duplicates, missing identity or source over 16,384 UTF-16 units can cause a cache miss. Changing a block or leaving its preview can cancel its run.
- `preloadPython` (off): initialize the interpreter on activation, without executing note code. A Python Run during startup shares that initialization.

## What runs locally

JavaScript is an async function body. Use `return` for a result. Both variants support promises, `await`, `console.log/info/warn/error/debug` and callback timers (`setTimeout`, `setInterval`, `setImmediate` and their clear functions). Timers do not keep a completed block alive. Four independent JavaScript blocks may run alongside one Python block. Further requests get a busy message, never a queue.

- **Modern:** each block gets a fresh QuickJS context (quickjs-emscripten 0.32.0). No `require`, `module.exports`, `process`, `Buffer`, Node packages, filesystem, DOM, worker messaging or web APIs such as `fetch`, `URL` or WebSocket are provided to JS. Use `return` instead of exports. Structured results generally display as indented JSON. The 64 MiB QuickJS allocation limit does not cap the entire worker or app.
- **Legacy:** `require`, `module.exports` fallback, Node modules available from the working directory, `process`, `Buffer`, filesystem, network and the host Node version's `fetch` are available. There is no DOM. Values use Node inspection. A separate process and the `process.exit()` guard are **not a sandbox**. The plugin cannot undo side effects or manage external programs a snippet launches.

Both packages include Pyodide **0.29.3** and its Python standard library subset. Final expressions, top-level `await`, stdout and stderr work. `None` produces no result. Modules such as `statistics` work offline. The lock index is not a collection of wheels: optional packages such as NumPy, native extensions and socket support are not supplied. There is no automatic package installation. Python's `js` module starts with an empty globals object, without the Inkdrop environment, browser network APIs or Node globals. Pyodide still has JS interop and a virtual filesystem. Workers separate computation from preview, not trusted from hostile code.

Python reuses its interpreter with fresh globals per block. Imported modules, background tasks and virtual files can survive; finish your tasks within the block. Late task output is discarded. Cancellation, timeout or a crash discards the runtime. The next Run starts a new one without replaying earlier code.

Each run retains up to 200 output entries and 65,536 UTF-16 units of stream text, plus a separate 65,536-unit result or error. Excess output displays `[Output truncated]`. Output is plain text. Scroll the output area for long results; the controls stay outside it.

## Development

Use the [source repository](https://github.com/DieterReinert/inkdrop-code-runner) with Node 22.18.0 and npm 10.9.3:

```sh
npm ci
npm run build
npm test
npm run test:archives
```

The private root is tooling only. `npm run build:legacy` and `npm run build:modern` each replace only their own `dist` output. Neither install tree needs `node_modules`. See `docs/verification.md` and `docs/registry.md` in the source tree for integration prerequisites, results, limitations and release order. See `licenses/common/NOTICE.txt` and the variant notices for bundled software and corresponding source.
