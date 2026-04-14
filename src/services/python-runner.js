const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { attachJsonLineStream, writeJsonLine } = require('../utils/json-lines')

function createRunnerError(message, code, detail) {
  const detailText =
    detail && typeof detail.stderr === 'string' && detail.stderr.trim()
      ? `\n${detail.stderr.trim()}`
      : ''
  const error = new Error(`${message}${detailText}`)
  error.code = code
  error.detail = detail
  return error
}

function killChildProcess(child) {
  if (!child || child.killed) return

  child.kill('SIGTERM')

  setTimeout(() => {
    if (!child.killed) {
      child.kill('SIGKILL')
    }
  }, 250).unref?.()
}

function spawnNodeProcess(scriptPath) {
  return spawn(process.execPath, [scriptPath], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1'
    },
    stdio: ['pipe', 'pipe', 'pipe']
  })
}

function resolveRunnerScriptPath(scriptName) {
  const candidatePaths = [
    path.join(__dirname, scriptName),
    path.join(__dirname, '..', scriptName)
  ]

  for (const candidatePath of candidatePaths) {
    if (fs.existsSync(candidatePath)) {
      return candidatePath
    }
  }

  return candidatePaths[0]
}

class PythonRunner {
  constructor() {
    this.child = null
    this.cleanupStdout = null
    this.stderr = ''
    this.readyPromise = null
    this.resolveReady = null
    this.rejectReady = null
    this.activeRequest = null
  }

  preload() {
    return this.ensureReady()
  }

  dispose() {
    if (this.activeRequest) {
      if (this.activeRequest.timer) clearTimeout(this.activeRequest.timer)
      this.activeRequest.reject(
        createRunnerError(
          'Python runner stopped because the plugin was deactivated.',
          'RUNNER_STOPPED'
        )
      )
      this.activeRequest = null
    }

    this.resetProcess()
  }

  async ensureReady() {
    if (this.readyPromise) return this.readyPromise

    const scriptPath = resolveRunnerScriptPath('python-runner-process.js')
    this.child = spawnNodeProcess(scriptPath)
    this.stderr = ''

    this.readyPromise = new Promise((resolve, reject) => {
      this.resolveReady = resolve
      this.rejectReady = reject
    })

    this.cleanupStdout = attachJsonLineStream(
      this.child.stdout,
      message => {
        this.handleMessage(message)
      },
      (error, rawLine) => {
        this.stderr += `${error.message}\n${rawLine}\n`
      }
    )

    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', chunk => {
      this.stderr += chunk
    })

    this.child.on('error', error => {
      this.failReady(error)
      this.failActiveRequest(
        createRunnerError('Failed to start the Python runner.', 'RUNNER_ERROR', {
          message: error.message
        })
      )
      this.resetProcess()
    })

    this.child.on('exit', (exitCode, signalCode) => {
      const activeError =
        this.activeRequest && !this.activeRequest.cancelled
          ? createRunnerError(
              'Python runner exited unexpectedly.',
              this.activeRequest.timedOut ? 'RUN_TIMEOUT' : 'RUNNER_EXIT',
              {
                exitCode,
                signalCode,
                stderr: this.stderr.trim()
              }
            )
          : null

      if (this.activeRequest?.cancelled) {
        if (this.activeRequest.timer) clearTimeout(this.activeRequest.timer)
        this.activeRequest.reject(
          createRunnerError('Python execution cancelled.', 'RUN_CANCELLED')
        )
      } else if (this.activeRequest?.timedOut) {
        if (this.activeRequest.timer) clearTimeout(this.activeRequest.timer)
        this.activeRequest.reject(
          createRunnerError(
            `Python execution timed out after ${this.activeRequest.timeoutMs} ms.`,
            'RUN_TIMEOUT'
          )
        )
      } else if (activeError) {
        if (this.activeRequest.timer) clearTimeout(this.activeRequest.timer)
        this.activeRequest.reject(activeError)
      }

      this.activeRequest = null
      this.failReady(
        createRunnerError('Python runner exited before becoming ready.', 'RUNNER_EXIT', {
          exitCode,
          signalCode,
          stderr: this.stderr.trim()
        })
      )
      this.resetProcess()
    })

    return this.readyPromise
  }

  run({ code, timeoutMs, onEvent }) {
    let cancelled = false

    const promise = new Promise(async (resolve, reject) => {
      if (this.activeRequest) {
        reject(
          createRunnerError(
            'Python runner is busy. Wait for the current block to finish.',
            'RUNNER_BUSY'
          )
        )
        return
      }

      try {
        await this.ensureReady()
      } catch (error) {
        reject(error)
        return
      }

      if (!this.child) {
        reject(
          createRunnerError(
            'Python runner is unavailable.',
            'RUNNER_UNAVAILABLE'
          )
        )
        return
      }

      if (cancelled) {
        reject(createRunnerError('Python execution cancelled.', 'RUN_CANCELLED'))
        return
      }

      const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const request = {
        requestId,
        resolve,
        reject,
        onEvent,
        timeoutMs,
        cancelled: false,
        timedOut: false,
        timer:
          timeoutMs > 0
            ? setTimeout(() => {
                if (!this.activeRequest || this.activeRequest.requestId !== requestId) {
                  return
                }
                this.activeRequest.timedOut = true
                killChildProcess(this.child)
              }, timeoutMs)
            : null
      }

      this.activeRequest = request
      writeJsonLine(this.child.stdin, {
        type: 'execute',
        requestId,
        code
      })
    })

    return {
      promise,
      cancel: () => {
        if (cancelled) return
        cancelled = true

        if (!this.activeRequest) return

        this.activeRequest.cancelled = true
        killChildProcess(this.child)
      }
    }
  }

  handleMessage(message) {
    if (message.type === 'ready') {
      if (this.resolveReady) {
        this.resolveReady(message)
        this.resolveReady = null
        this.rejectReady = null
      }
      return
    }

    if (message.type === 'stdout' || message.type === 'stderr') {
      if (this.activeRequest && this.activeRequest.requestId === message.requestId) {
        this.activeRequest.onEvent?.(message)
      }
      return
    }

    if (
      message.type === 'result' &&
      this.activeRequest &&
      this.activeRequest.requestId === message.requestId
    ) {
      if (this.activeRequest.timer) clearTimeout(this.activeRequest.timer)
      this.activeRequest.resolve(message)
      this.activeRequest = null
      return
    }

    if (
      message.type === 'error' &&
      this.activeRequest &&
      this.activeRequest.requestId === message.requestId
    ) {
      if (this.activeRequest.timer) clearTimeout(this.activeRequest.timer)
      this.activeRequest.reject(
        createRunnerError(message.message, 'EXECUTION_FAILED', message)
      )
      this.activeRequest = null
    }
  }

  failReady(error) {
    if (this.rejectReady) {
      this.rejectReady(error)
      this.resolveReady = null
      this.rejectReady = null
    }
  }

  failActiveRequest(error) {
    if (!this.activeRequest) return
    if (this.activeRequest.timer) clearTimeout(this.activeRequest.timer)
    this.activeRequest.reject(error)
    this.activeRequest = null
  }

  resetProcess() {
    if (this.cleanupStdout) {
      this.cleanupStdout()
      this.cleanupStdout = null
    }

    if (this.child) {
      this.child.removeAllListeners()
      killChildProcess(this.child)
      this.child = null
    }

    this.readyPromise = null
    this.resolveReady = null
    this.rejectReady = null
    this.stderr = ''
  }
}

const runner = new PythonRunner()

module.exports = {
  preloadPythonRuntime() {
    return runner.preload()
  },
  runPython(params) {
    return runner.run(params)
  },
  disposePythonRuntime() {
    runner.dispose()
  }
}
