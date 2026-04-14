const util = require('node:util')

function formatValue(value) {
  if (typeof value === 'string') return value
  if (value instanceof Error) {
    return value.stack || value.message || String(value)
  }

  return util.inspect(value, {
    colors: false,
    depth: 4,
    breakLength: 80,
    maxArrayLength: 100,
    maxStringLength: 10_000
  })
}

function serializeError(error) {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack
    }
  }

  return {
    name: 'Error',
    message: formatValue(error),
    stack: null
  }
}

module.exports = {
  formatValue,
  serializeError
}
