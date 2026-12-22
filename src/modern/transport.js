import { path } from 'inkdrop'

export const jsLabel = 'QuickJS'

export function createTransport(language, receive, fail, env) {
  const root = env.packages.getLoadedPackage('code-runner').path
  const file = language === 'py' ? 'python-worker.js' : 'javascript-worker.js'
  const worker = new Worker(new URL(file, import.meta.url), { type: 'module' })
  const { port1, port2 } = new MessageChannel()
  let closed = false
  worker.onerror = event => {
    event.preventDefault()
    fail(new Error(`Cannot run ${file}. ${event.message || 'Check the plugin files and worker policy.'}`))
  }
  port1.onmessage = event => receive(event.data)
  port1.onmessageerror = worker.onmessageerror = () => fail(new Error(`Invalid message from ${file}.`))

  // Inkdrop 6.5 serves modules but returns 403 for every binary and JSON URL.
  // Only these fixed filenames cross the host API, never a path from a worker.
  const files = language === 'py'
    ? ['pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json']
    : ['quickjs.wasm']
  async function initialize() {
    const assets = {}
    await Promise.all(files.map(async name => {
      const dir = language === 'py' ? 'lib/pyodide' : 'lib'
      const bytes = await env.fs.readFile(path.join(root, dir, name))
      // Buffer.slice() can still share an entire allocation with unrelated data.
      assets[name] = bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : new Uint8Array(bytes).buffer
    }))
    if (!closed) worker.postMessage({ port: port2, assets }, [port2, ...Object.values(assets)])
  }
  initialize().catch(error => {
    if (!closed) fail(new Error(`Cannot load local runtime assets. Reinstall Code Runner. ${error.message}`))
  })
  return {
    send(message) { port1.postMessage(message) },
    close() {
      closed = true
      worker.onerror = worker.onmessageerror = port1.onmessage = port1.onmessageerror = null
      port1.close()
      port2.close()
      worker.terminate()
    }
  }
}
