// Each invocation gets a new context variable. An asyncio task inherited from
// an earlier run sees its default (False), even if it prints into the new stream.
const evaluate = `
import contextvars, io, sys
from contextlib import redirect_stdout, redirect_stderr
from pyodide.code import eval_code_async

active = contextvars.ContextVar('active', default=False)
class Output(io.TextIOBase):
    def __init__(self, kind):
        self.kind = kind
    def write(self, text):
        if active.get() and write is not None:
            write(self.kind, text)
        return len(text)
    def flush(self):
        if active.get() and write is not None:
            write(self.kind, None)

token = active.set(True)
try:
    with redirect_stdout(Output('stdout')), redirect_stderr(Output('stderr')):
        result = await eval_code_async(source, globals={}, filename='<code block>')
finally:
    active.reset(token)
    write = None
result
`

export function formatPython(value) {
  if (value == null) return ''
  if (typeof value.toJs !== 'function') return String(value)
  try {
    const js = value.toJs({ dict_converter: Object.fromEntries, create_pyproxies: false })
    return JSON.stringify(js, (_, v) => typeof v === 'bigint' ? String(v) : v, 2) ?? String(value)
  } catch {
    return String(value)
  } finally {
    value.destroy()
  }
}

export function createPython(pyodide) {
  return async function execute(code, emit) {
    let partial = '', stream
    function flush() {
      if (partial) emit({ type: stream, text: partial })
      partial = ''
    }
    function write(type, text) {
      if (emit.full) return
      if (type !== stream || text == null) flush()
      stream = type
      if (!text) return
      const input = partial + text.slice(0, 65537)
      let start = 0
      while (!emit.full) {
        const end = input.indexOf('\n', start)
        if (end === -1) break
        emit({ type, text: input.slice(start, end).replace(/\r$/, '') })
        start = end + 1
      }
      partial = input.slice(start)
      if (partial.length > 65536 || text.length > 65537) {
        flush()
        if (!emit.full) emit({ type, text: text.slice(65537, 131074) })
      }
    }
    const globals = pyodide.runPython('dict()')
    try {
      globals.set('source', code)
      globals.set('write', write)
      const result = await pyodide.runPythonAsync(evaluate, { globals })
      return formatPython(result)
    } finally {
      globals.destroy()
      flush()
    }
  }
}
