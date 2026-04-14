const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const { formatValue, serializeError } = require('./utils/format-value')
const { writeJsonLine } = require('./utils/json-lines')

function respond(payload) {
  writeJsonLine(process.stdout, payload)
}

function createConsole() {
  const methods = ['log', 'info', 'warn', 'error', 'debug']

  return methods.reduce((consoleObject, method) => {
    consoleObject[method] = (...args) => {
      respond({
        type: 'log',
        level: method,
        text: args.map(formatValue).join(' ')
      })
    }
    return consoleObject
  }, {})
}

function createProcessProxy() {
  return new Proxy(process, {
    get(target, property) {
      if (property === 'exit') {
        return () => {
          throw new Error('process.exit() is disabled inside code blocks.')
        }
      }

      return Reflect.get(target, property)
    }
  })
}

async function main() {
  const chunks = []

  for await (const chunk of process.stdin) {
    chunks.push(chunk)
  }

  const payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  const code = String(payload.code || '')
  const startedAt = Date.now()

  const codeFilename = path.join(process.cwd(), 'inkdrop-code-runner.js')
  const localRequire = createRequire(codeFilename)
  const moduleReference = { exports: {} }
  const initialExports = moduleReference.exports

  const sandbox = {
    console: createConsole(),
    require: localRequire,
    module: moduleReference,
    exports: moduleReference.exports,
    process: createProcessProxy(),
    Buffer,
    fetch: global.fetch,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    setImmediate,
    clearImmediate
  }

  sandbox.global = sandbox
  sandbox.globalThis = sandbox

  const context = vm.createContext(sandbox)
  const script = new vm.Script(`(async () => {\n${code}\n})()`, {
    filename: 'inkdrop-code-runner.js',
    displayErrors: true
  })

  try {
    const result = await script.runInContext(context)
    const exportedValue =
      moduleReference.exports !== initialExports ||
      Object.keys(moduleReference.exports || {}).length > 0
        ? moduleReference.exports
        : undefined
    const finalValue =
      result === undefined ? exportedValue : result

    respond({
      type: 'result',
      resultText: finalValue === undefined ? '' : formatValue(finalValue),
      durationMs: Date.now() - startedAt
    })
  } catch (error) {
    const serializedError = serializeError(error)
    respond({
      type: 'error',
      ...serializedError
    })
    process.exitCode = 1
  }
}

main().catch(error => {
  const serializedError = serializeError(error)
  respond({
    type: 'error',
    ...serializedError
  })
  process.exitCode = 1
})
