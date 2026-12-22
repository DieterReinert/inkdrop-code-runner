import { createRequire } from 'node:module'
import path from 'node:path'
import { inspect } from 'node:util'
import vm from 'node:vm'
import { serveProcess } from './utils/json-lines.js'

function formatValue(value) {
  if (typeof value === 'string') return value
  if (value instanceof Error) return value.stack || value.message || String(value)
  return inspect(value, {
    colors: false, depth: 4, breakLength: 80, maxArrayLength: 100, maxStringLength: 10_000
  })
}

function createConsole(emit) {
  const methods = ['log', 'info', 'warn', 'error', 'debug']

  return methods.reduce((consoleObject, method) => {
    consoleObject[method] = (...args) => {
      if (!emit.full) emit({ type: 'log', level: method, text: args.map(formatValue).join(' ') })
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

async function execute(code, emit) {
  const codeFilename = path.join(process.cwd(), 'inkdrop-code-runner.js')
  const localRequire = createRequire(codeFilename)
  const moduleReference = { exports: {} }
  const initialExports = moduleReference.exports

  const sandbox = {
    console: createConsole(emit),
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
    lineOffset: -1
  })

  const result = await script.runInContext(context)
  if (result !== undefined) return formatValue(result)
  const exported = moduleReference.exports
  if (exported === initialExports && !Object.keys(exported).length) return ''
  return exported === undefined ? '' : formatValue(exported)
}

serveProcess(() => execute)
