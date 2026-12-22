const MAX_TEXT = 65536
const TRUNCATED = '[Output truncated]'

function prefix(text, length) {
  return text.slice(0, length).replace(/[\uD800-\uDBFF]$/, '')
}

export function boundedText(text) {
  return text.length > MAX_TEXT ? `${prefix(text, MAX_TEXT)}\n${TRUNCATED}` : text
}

export function limitOutput(send) {
  let remaining = MAX_TEXT
  let count = 0
  function emit(message) {
    if (emit.full) return
    const text = message.text ?? ''
    if (count < 200 && text.length <= remaining) {
      count++
      remaining -= text.length
      send(message)
      return
    }
    emit.full = true
    if (count < 200 && remaining) send({ ...message, text: prefix(text, remaining) })
    send({ type: 'stderr', text: TRUNCATED })
  }
  emit.full = false
  return emit
}

export function serializeError(error) {
  try {
    return {
      name: boundedText(String(error?.name || 'Error')),
      message: boundedText(String(error?.message || error || 'Execution failed.')),
      stack: typeof error?.stack === 'string' ? boundedText(error.stack) : null
    }
  } catch {
    return { name: 'Error', message: 'Could not format the thrown value.', stack: null }
  }
}
