import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { attachJsonLineStream, writeJsonLine } from '../utils/json-lines.js'

export const jsLabel = 'Node.js'

export function createTransport(language, receive, fail) {
  const script = language === 'js' ? 'javascript-runner-process.js' : 'python-runner-process.js'
  let child
  let closing = false
  try {
    child = spawn(process.execPath, [join(__dirname, script)], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore', 'pipe']
    })
  } catch (error) {
    const closed = Promise.resolve()
    queueMicrotask(() => { if (!closing) fail(error) })
    return { send() {}, close() { closing = true; return closed } }
  }

  function onError(error) {
    if (closing) return
    close()
    fail(error)
  }

  function onExit(code, signal) {
    onError(new Error(`Runner exited unexpectedly (${signal ?? code}).`))
  }

  // A spawn error such as EMFILE can leave the child without stdio.
  const input = child.stdin
  const output = child.stdio?.[3]
  const detach = output && attachJsonLineStream(output, receive, onError)
  child.once('exit', onExit)

  // In-flight writes can still emit errors after kill() or 'exit'. Keep the
  // guards until both pipes and the process have actually closed.
  const sources = [child, input, output].filter(Boolean)
  const closed = Promise.all(sources.map(source => {
    source.on('error', onError)
    return new Promise(resolve => source.once('close', resolve))
  })).then(() => {
    child.off('exit', onExit)
    for (const source of sources) source.off('error', onError)
  })

  function close() {
    if (!closing) {
      closing = true
      detach?.()
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      input?.destroy()
      output?.destroy()
    }
    return closed
  }

  return {
    send(message) {
      if (!closing && input) writeJsonLine(input, message)
    },
    close
  }
}
