import { limitOutput } from '../utils/format-value.js'

export function normalizeLanguage(language) {
  switch (String(language).trim().toLowerCase()) {
    case 'js': case 'javascript': return 'js'
    case 'py': case 'python': return 'py'
    default: return null
  }
}

export function normalizeTimeout(ms) {
  return Number.isFinite(ms) ? Math.max(1000, Math.min(2147483647, Math.trunc(ms))) : 10000
}

function failure(code, message, detail) {
  return Object.assign(new Error(message), { code, detail })
}

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

export function createRunners(createTransport) {
  const live = new Set()
  const closingPorts = new Set()
  let python, disposed = false, nextId = 0
  const stopped = () => failure('RUNNER_STOPPED', 'Code Runner was deactivated.')

  // Membership is generation identity. Detach before closing: close can itself
  // deliver an exit event, and an old exit must never affect a replacement.
  function close(runtime, error) {
    if (!live.delete(runtime)) return
    if (runtime === python) python = undefined
    clearTimeout(runtime.startup)
    runtime.preload?.reject(error)
    runtime.preload = null
    const closing = runtime.port.close()
    if (closing) {
      closingPorts.add(closing)
      const release = () => closingPorts.delete(closing)
      closing.then(release, release)
    }
    return closing
  }

  function finish(runtime, error, result, terminate = false) {
    const request = runtime.owner
    runtime.owner = null
    if (request) clearTimeout(request.timer)
    const closing = terminate || runtime !== python ? close(runtime, error) : null
    if (!request) return closing
    const settle = () => error ? request.reject(error) : request.resolve(result)
    if (closing) closing.then(settle, request.reject)
    else settle()
    return closing
  }

  function dispatch(runtime) {
    const owner = runtime.owner
    const { requestId, timeoutMs, code } = owner
    owner.timer = setTimeout(() => {
      if (runtime.owner !== owner) return
      finish(runtime, failure('RUN_TIMEOUT', `${runtime.name} execution timed out after ${timeoutMs} ms.`), null, true)
    }, timeoutMs)
    try {
      runtime.port.send({ type: 'execute', requestId, code })
    } catch (error) {
      runtime.fail(error)
    }
  }

  function receive(runtime, message) {
    if (!live.has(runtime) || !message) return
    if (message.type === 'fatal') return runtime.fail(message)
    if (!runtime.ready) {
      if (message.type !== 'ready') return
      clearTimeout(runtime.startup)
      runtime.ready = true
      runtime.preload?.resolve()
      runtime.preload = null
      if (runtime.owner) dispatch(runtime)
      return
    }
    const request = runtime.owner
    if (!request || request.requestId !== message.requestId) return
    switch (message.type) {
      case 'stdout': case 'stderr': case 'log':
        if (typeof message.text === 'string') request.emit(message)
        break
      case 'result':
        finish(runtime, null, message)
        break
      case 'error':
        finish(runtime, failure('EXECUTION_FAILED', message.message || 'Execution failed.', message))
    }
  }

  function start(language) {
    if (disposed) throw stopped()
    if (language === 'py' && python) return python
    const name = language === 'py' ? 'Python' : 'JavaScript'
    if (language === 'js' && live.size - Number(!!python) >= 4) {
      throw failure('RUNNER_BUSY', 'Four JavaScript blocks are already running.')
    }
    const runtime = { name, ready: false }
    runtime.fail = error => {
      if (!live.has(runtime)) return
      finish(runtime, failure('RUNNER_ERROR', `${name} runner: ${error.message || 'connection lost'}`), null, true)
    }
    runtime.port = createTransport(language, message => receive(runtime, message), runtime.fail)
    live.add(runtime)
    if (language === 'py') python = runtime
    runtime.startup = setTimeout(() => {
      if (!runtime.ready && live.has(runtime)) {
        finish(runtime, failure('STARTUP_TIMEOUT', `${name} startup timed out after 30000 ms. Check the installed runtime files.`), null, true)
      }
    }, 30000)
    return runtime
  }

  function runCode({ language, code, timeoutMs, onEvent }) {
    const kind = normalizeLanguage(language)
    if (!kind) throw new Error(`Unsupported language: ${language}`)
    let runtime
    try {
      runtime = start(kind)
      if (runtime.owner) throw failure('RUNNER_BUSY', 'Python runner is busy. Wait for the current block to finish.')
    } catch (error) {
      return { promise: Promise.reject(error), cancel() {} }
    }
    const request = {
      ...deferred(), requestId: ++nextId, code, timeoutMs: normalizeTimeout(timeoutMs),
      emit: limitOutput(message => onEvent?.(message))
    }
    runtime.owner = request
    if (runtime.ready) dispatch(runtime)
    return {
      promise: request.promise,
      cancel() {
        if (runtime.owner !== request) return
        finish(runtime, failure('RUN_CANCELLED', `${runtime.name} execution cancelled.`), null, true)
      }
    }
  }

  async function preloadPythonRuntime() {
    const runtime = start('py')
    if (runtime.ready) return
    runtime.preload ??= deferred()
    return runtime.preload.promise
  }

  function disposeRunners() {
    disposed = true
    for (const runtime of live) finish(runtime, stopped(), null, true)
    return Promise.all(closingPorts)
  }

  return { runCode, preloadPythonRuntime, disposeRunners }
}
