function attachJsonLineStream(stream, onMessage, onParseError) {
  let buffer = ''

  stream.setEncoding('utf8')

  const handleData = chunk => {
    buffer += chunk

    while (buffer.includes('\n')) {
      const newLineIndex = buffer.indexOf('\n')
      const line = buffer.slice(0, newLineIndex).trim()
      buffer = buffer.slice(newLineIndex + 1)

      if (!line) continue

      try {
        onMessage(JSON.parse(line))
      } catch (error) {
        if (onParseError) {
          onParseError(error, line)
        }
      }
    }
  }

  stream.on('data', handleData)

  return () => {
    stream.off('data', handleData)
  }
}

function writeJsonLine(stream, payload) {
  stream.write(`${JSON.stringify(payload)}\n`)
}

module.exports = {
  attachJsonLineStream,
  writeJsonLine
}
