import { boundedText, limitOutput, serializeError } from './utils/format-value.js'

// Only the adapter writes protocol envelopes. Snippets can emit text, never IDs.
export function serve(execute, send) {
  send({ type: 'ready' })
  return async function receive(message) {
    if (message?.type !== 'execute') return
    const { requestId, code } = message
    const started = Date.now()
    let live = true
    const emit = limitOutput(entry => {
      if (live) send({ ...entry, requestId })
    })
    let terminal
    try {
      const resultText = boundedText(await execute(code, emit))
      terminal = { type: 'result', resultText, durationMs: Date.now() - started }
    } catch (error) {
      terminal = { type: 'error', ...serializeError(error) }
    } finally {
      live = false
    }
    send({ ...terminal, requestId })
  }
}
