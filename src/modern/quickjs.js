import variant from '@jitl/quickjs-wasmfile-release-sync'
import { newQuickJSWASMModuleFromVariant, newVariant, Scope } from 'quickjs-emscripten-core'
import { limitOutput } from '../utils/format-value.js'

// Run setup separately from the block. Its closures stay private to QuickJS;
// JSON-encoded strings preserve embedded NULs across the C string boundary.
const setup = String.raw`write => {
  const { stringify } = JSON
  const { String, Error, RegExp, Date, ArrayBuffer } = globalThis

  function printable(value) {
    if (typeof value === 'bigint') return value + 'n'
    if (typeof value === 'function') return value.name ? '[Function: ' + value.name + ']' : '[Function]'
    if (typeof value === 'symbol' || value instanceof RegExp) return String(value)
    if (value instanceof Date) return value.toJSON() || 'Invalid Date'
    if (value instanceof Error) return String(value) + '\n' + (value.stack || '')
    if (ArrayBuffer.isView(value)) {
      return value.constructor.name + ' [' + Array.from(value, printable).join(', ') + ']'
    }
    return value
  }

  function format(value) {
    try {
      const item = printable(value)
      if (item === null || typeof item !== 'object') return String(item)
      const parents = []
      return stringify(item, function (key, child) {
        const next = printable(child)
        if (next && typeof next === 'object') {
          while (parents.length && parents.at(-1) !== this) parents.pop()
          if (parents.includes(next)) return '[Circular]'
          parents.push(next)
        }
        return next
      }, 2) ?? String(item)
    } catch {
      return '[Unprintable]'
    }
  }

  let full = false
  globalThis.console = {}
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    console[level] = (...args) => {
      if (!full) full = write(level, stringify(String(args.map(format).join(' '))))
    }
  }

  // Keep callbacks, arguments and IDs inside the guest. The host only sleeps
  // until the next deadline, so no native timers survive block completion.
  const timers = new Map()
  const now = Date.now
  let nextId = 1
  const schedule = repeat => (callback, delay, ...args) => {
    if (typeof callback !== 'function') throw new TypeError('Expected a timer callback')
    const ms = Math.min(2147483647, Math.max(1, Math.trunc(delay) || 0))
    const id = nextId++
    timers.set(id, { id, callback, args, repeat, ms, due: now() + ms })
    return id
  }
  globalThis.setTimeout = schedule(false)
  globalThis.setInterval = schedule(true)
  globalThis.setImmediate = (callback, ...args) => setTimeout(callback, 0, ...args)
  globalThis.clearTimeout = globalThis.clearInterval = globalThis.clearImmediate = id => {
    timers.delete(id)
  }

  function tick() {
    let first
    for (const timer of timers.values()) {
      if (!first || timer.due < first.due) first = timer
    }
    if (!first) return -1
    const time = now()
    if (first.due > time) return first.due - time
    if (first.repeat) first.due = time + first.ms
    else timers.delete(first.id)
    const { callback, args } = first
    callback(...args)
    return 0
  }

  return {
    tick,
    result: value => stringify(value === undefined ? '' : format(value)),
    failure: error => stringify(error instanceof Error
      ? [String(error.name), String(error.message), String(error.stack || '')]
      : ['Error', format(error), ''])
  }
}`

export async function createJavaScript(wasmBinary) {
  if (!(wasmBinary instanceof ArrayBuffer)) throw new TypeError('QuickJS requires WASM bytes')
  const quickjs = await newQuickJSWASMModuleFromVariant(newVariant(variant, {
    wasmBinary,
    // Avoid resolving a relative URL against a blob: worker URL.
    locateFile: name => name
  }))

  return async function execute(code, emit) {
    return Scope.withScopeAsync(async scope => {
      const vm = scope.manage(quickjs.newContext())
      vm.runtime.setMemoryLimit(64 * 1024 * 1024)
      const output = limitOutput(emit)
      const write = scope.manage(vm.newFunction('write', (level, text) => {
        output({ type: 'log', level: vm.getString(level), text: JSON.parse(vm.getString(text)) })
        return output.full ? vm.true : vm.false
      }))
      const initialize = scope.manage(vm.unwrapResult(vm.evalCode(setup)))
      const api = scope.manage(vm.unwrapResult(vm.callFunction(initialize, vm.undefined, write)))
      const result = scope.manage(vm.getProp(api, 'result'))
      const failure = scope.manage(vm.getProp(api, 'failure'))
      const tick = scope.manage(vm.getProp(api, 'tick'))

      function unwrap({ value, error }) {
        if (!error) return value
        const details = vm.callFunction(failure, vm.undefined, scope.manage(error))
        if (details.error) {
          details.error.dispose()
          throw new Error('Could not format JavaScript exception')
        }
        const [name, message, stack] = JSON.parse(vm.getString(scope.manage(details.value)))
        const exception = new Error(message || name)
        exception.name = name
        exception.stack = exception + '\n' + (stack || '    at code-block.js')
        throw exception
      }

      const source = `(async () => {${code}\n})()`
      const promise = scope.manage(unwrap(vm.evalCode(source, 'code-block.js', { type: 'global' })))
      while (true) {
        unwrap(vm.runtime.executePendingJobs())
        const state = vm.getPromiseState(promise)
        if (state.type !== 'pending') {
          const value = scope.manage(unwrap(state))
          const text = scope.manage(unwrap(vm.callFunction(result, vm.undefined, value)))
          return JSON.parse(vm.getString(text))
        }
        const wait = unwrap(vm.callFunction(tick, vm.undefined)).consume(h => vm.getNumber(h))
        // No timers and an unresolved promise: only the controller can end the run.
        if (wait < 0) return new Promise(() => {})
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait))
      }
    })
  }
}
