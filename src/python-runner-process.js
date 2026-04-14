const path = require('node:path')
const { loadPyodide } = require('pyodide')
const { attachJsonLineStream, writeJsonLine } = require('./utils/json-lines')
const { formatValue, serializeError } = require('./utils/format-value')

let currentRequestId = null
let pyodidePromise = null

function respond(payload) {
  writeJsonLine(process.stdout, payload)
}

function sendStream(type, text) {
  if (!currentRequestId || !text) return

  respond({
    type,
    requestId: currentRequestId,
    text
  })
}

function normalizePythonResult(value) {
  if (value == null) return ''

  if (typeof value.toJs === 'function') {
    try {
      const convertedValue = value.toJs({ dict_converter: Object.fromEntries })
      return formatValue(convertedValue)
    } catch (_error) {
      return formatValue(String(value))
    } finally {
      value.destroy?.()
    }
  }

  return formatValue(value)
}

async function getPyodide() {
  if (pyodidePromise) return pyodidePromise

  pyodidePromise = (async () => {
    const pyodidePackageDir = path.dirname(require.resolve('pyodide/package.json'))
    const pyodide = await loadPyodide({
      indexURL: pyodidePackageDir,
      stdout: message => sendStream('stdout', message),
      stderr: message => sendStream('stderr', message)
    })

    respond({ type: 'ready' })
    return pyodide
  })()

  return pyodidePromise
}

process.stdin.resume()

async function executeCode({ requestId, code }) {
  const pyodide = await getPyodide()
  const startedAt = Date.now()
  currentRequestId = requestId
  let globals = null

  try {
    globals = pyodide.runPython('dict()')
    const result = await pyodide.runPythonAsync(String(code || ''), { globals })

    respond({
      type: 'result',
      requestId,
      resultText: normalizePythonResult(result),
      durationMs: Date.now() - startedAt
    })
  } catch (error) {
    const serializedError = serializeError(error)

    respond({
      type: 'error',
      requestId,
      ...serializedError
    })
  } finally {
    globals?.destroy?.()
    currentRequestId = null
  }
}

attachJsonLineStream(
  process.stdin,
  message => {
    if (message.type === 'execute') {
      executeCode(message).catch(error => {
        const serializedError = serializeError(error)
        respond({
          type: 'error',
          requestId: message.requestId,
          ...serializedError
        })
      })
    }
  },
  error => {
    respond({
      type: 'error',
      requestId: currentRequestId,
      ...serializeError(error)
    })
  }
)

getPyodide().catch(error => {
  respond({
    type: 'error',
    requestId: null,
    ...serializeError(error)
  })
  setImmediate(() => {
    process.exit(1)
  })
})
