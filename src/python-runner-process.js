import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { createPython } from './python.js'
import { hashes } from './utils/asset-hashes.js'
import { serveProcess } from './utils/json-lines.js'

serveProcess(async () => {
  const indexURL = join(__dirname, 'pyodide')
  // An incomplete stdlib can abort Emscripten before it reports a useful error.
  for (const name of ['pyodide.js', 'pyodide.asm.js', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json']) {
    const bytes = readFileSync(join(indexURL, name))
    if (createHash('sha256').update(bytes).digest('hex') !== hashes[name]) {
      throw new Error(`Incorrect ${name}. Reinstall Code Runner.`)
    }
  }
  const { loadPyodide } = createRequire(__filename)('./pyodide/pyodide.js')
  const pyodide = await loadPyodide({ indexURL, packageBaseUrl: indexURL, jsglobals: Object.create(null) })
  return createPython(pyodide)
})
