const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { attachJsonLineStream } = require('../utils/json-lines')

function createRunnerError(message, code, detail) {
  const error = new Error(message)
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

function runJavaScript({ code, timeoutMs, onEvent }) {
  const scriptPath = resolveRunnerScriptPath('javascript-runner-process.js')
  const child = spawnNodeProcess(scriptPath)
  let settled = false
  let cancelled = false
  let timedOut = false
  let stderr = ''
  let timer = null

  const cleanupStream = attachJsonLineStream(
    child.stdout,
    message => {
      if (message.type === 'log') {
        onEvent?.(message)
        return
      }

      if (message.type === 'result' && !settled) {
        settled = true
        if (timer) clearTimeout(timer)
        cleanup()
        resolver?.(message)
        return
      }

      if (message.type === 'error' && !settled) {
        settled = true
        if (timer) clearTimeout(timer)
        cleanup()
        rejecter?.(
          createRunnerError(message.message, 'EXECUTION_FAILED', message)
        )
      }
    },
    (error, rawLine) => {
      stderr += `${error.message}\n${rawLine}\n`
    }
  )

  child.stderr.setEncoding('utf8')
  child.stderr.on('data', chunk => {
    stderr += chunk
  })

  let resolver = null
  let rejecter = null

  const cleanup = () => {
    cleanupStream()
    child.removeAllListeners()
  }

  const promise = new Promise((resolve, reject) => {
    resolver = resolve
    rejecter = reject

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return
        timedOut = true
        killChildProcess(child)
      }, timeoutMs)
    }

    child.on('error', error => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      cleanup()
      reject(error)
    })

    child.on('exit', (exitCode, signalCode) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      cleanup()

      if (cancelled) {
        reject(
          createRunnerError('JavaScript execution cancelled.', 'RUN_CANCELLED')
        )
        return
      }

      if (timedOut) {
        reject(
          createRunnerError(
            `JavaScript execution timed out after ${timeoutMs} ms.`,
            'RUN_TIMEOUT'
          )
        )
        return
      }

      reject(
        createRunnerError(
          'JavaScript runner exited unexpectedly.',
          'RUNNER_EXIT',
          {
            exitCode,
            signalCode,
            stderr: stderr.trim()
          }
        )
      )
    })
  })

  child.stdin.end(JSON.stringify({ code }))

  return {
    promise,
    cancel() {
      if (settled || cancelled) return
      cancelled = true
      killChildProcess(child)
    }
  }
}

module.exports = {
  runJavaScript
}
