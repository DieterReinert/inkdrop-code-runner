import { writeFileSync } from 'node:fs'
import { serve } from '../runtime.js'
import { serializeError } from './format-value.js'

// Even three 64 KiB error fields escaped as JSON \uXXXX fit below this cap.
export function attachJsonLineStream(stream, onMessage, onError, maxLength = 1_250_000) {
  let buffer = ''

  const handleData = chunk => {
    buffer += chunk

    while (true) {
      const end = buffer.indexOf('\n')
      if ((end === -1 ? buffer.length : end) > maxLength) {
        buffer = ''
        onError(new Error('Runner message exceeded the maximum frame length.'))
        return
      }
      if (end === -1) return
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      try {
        onMessage(JSON.parse(line))
      } catch (error) {
        onError(error)
        return
      }
    }
  }

  stream.setEncoding('utf8').on('data', handleData)
  return () => {
    buffer = ''
    stream.off('data', handleData)
  }
}

export function writeJsonLine(stream, payload) {
  stream.write(`${JSON.stringify(payload)}\n`)
}

export async function serveProcess(load) {
  // Flush bounded replies before returning to possibly CPU-bound user code.
  // Only the disposable child writes synchronously. stdout is not a protocol.
  const send = message => writeFileSync(3, `${JSON.stringify(message)}\n`)
  const fatal = error => send({ type: 'fatal', message: serializeError(error).message })
  process.stdin.on('error', fatal)
  process.stdin.once('end', () => process.exit(0))
  try {
    const receive = serve(await load(), send)
    // The host sends source, not bounded runner output.
    attachJsonLineStream(process.stdin, receive, fatal, Infinity)
  } catch (error) {
    // Stay connected until the parent reads the initialization error and closes.
    process.stdin.resume()
    fatal(error)
  }
}
