# Code Runner changes

The Inkdrop registry published [0.1.1](https://api.inkdrop.app/v2/packages/code-runner/versions/0.1.1) and [0.2.0](https://api.inkdrop.app/v2/packages/code-runner/versions/0.2.0) on 2026-12-22. Both use the same `code-runner` package name.

## 0.2.0 (Inkdrop 6.5.0 to 6.x)

- Load as native ES modules and use Inkdrop's React. Run snippets in dedicated module workers with local WebAssembly assets.
- JavaScript now runs in QuickJS. Use `return` instead of `module.exports`. Node globals, npm modules, filesystem access and browser networking APIs are unavailable to JS. See the [migration notes](README.md#what-runs-locally) before upgrading.
- Keep the `code-runner` settings namespace. Install this build when crossing the 6.5 boundary. Do not keep both copies enabled.

## 0.1.1 (Inkdrop 5.8.0 to 6.4.x)

- Retain CommonJS, Node-style JavaScript and separate runner processes. Bundle the Python runtime so installation does not need to resolve it from npm.
- Separate protocol replies from stdout. Reap JavaScript children and close pipes even when timers are still scheduled.

## Both releases

- Keep Pyodide 0.29.3. Isolate globals and output by invocation. Reserve the single Python slot during startup, share preload and reject overlapping runs without cancelling the owner.
- Stop on cancellation or timeout, dispose pending work on deactivation and discard obsolete replies. Limit concurrent JavaScript to four blocks.
- Scope cached output to the note, fence position, title, language and exact source. Skip unreliable matches. Bound output, mark truncation and keep Cancel outside the scrolling output.
- Keep results and errors visible through autosave even when output preservation is off. Show Python traceback locations relative to the code block.
- Load the plugin stylesheet from Inkdrop's styles directory. Restore previous renderer registrations only while Code Runner owns them.

## 0.1.0

Original CommonJS release. See [baseline observations](docs/baseline.md) and the [release verification](docs/verification.md).
