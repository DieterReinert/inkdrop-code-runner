# Code Runner plugin for Inkdrop

Run JavaScript and Python code blocks inline in the Inkdrop preview.

The plugin adds a `Run` button to supported fenced code blocks and renders output below the block.

Repository: [DieterReinert/inkdrop-code-runner](https://github.com/DieterReinert/inkdrop-code-runner)

## Features

- Manual inline execution for fenced `js`, `javascript`, `py`, and `python` blocks
- Node-style JavaScript execution in a separate process
- Python execution via Pyodide, so no local Python installation is required
- Inline output, result, error, and cancel states
- Output can persist across preview rerenders

## Install

```sh
ipm install code-runner
```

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

Open the preview and click `Run`.

## Supported languages

- `js`
- `javascript`
- `py`
- `python`

Language matching is case-insensitive, so `JS` and `Python` also work.

## Settings

You can configure the plugin from Inkdrop Preferences:

- `timeoutMs`: Maximum execution time before a block is cancelled
- `preserveOutput`: Keep the last output visible when the preview rerenders
- `preloadPython`: Start the Python runtime when the plugin activates

## Notes and limitations

- JavaScript runs with Node-style capabilities. Treat code blocks as trusted local code.
- Python runs on Pyodide, which is great for standard Python code but does not provide full native CPython package support.
- Execution is disabled in print mode.
- The plugin is designed for Inkdrop `>=5.8.0 <7.0.0`.

## Development

Install dependencies:

```sh
npm install
```

Build the package:

```sh
npm run build
```

## Changelog

See [Releases](https://github.com/DieterReinert/inkdrop-code-runner/releases).
