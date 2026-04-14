const { runJavaScript } = require('./javascript-runner')
const {
  preloadPythonRuntime,
  runPython,
  disposePythonRuntime
} = require('./python-runner')
const { clearAllCachedOutput } = require('./output-cache')

function normalizeLanguage(language) {
  return String(language || '').trim().toLowerCase()
}

function runCode({ language, code, timeoutMs, onEvent }) {
  const normalizedLanguage = normalizeLanguage(language)

  if (normalizedLanguage === 'js' || normalizedLanguage === 'javascript') {
    return runJavaScript({ code, timeoutMs, onEvent })
  }

  if (normalizedLanguage === 'py' || normalizedLanguage === 'python') {
    return runPython({ code, timeoutMs, onEvent })
  }

  throw new Error(`Unsupported language: ${language}`)
}

function disposeRunners() {
  disposePythonRuntime()
  clearAllCachedOutput()
}

module.exports = {
  preloadPythonRuntime,
  runCode,
  disposeRunners
}
