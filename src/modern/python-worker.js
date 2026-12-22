import './pyodide/pyodide.asm.js'
import { loadPyodide } from './pyodide/pyodide.mjs'
import { install } from './pyodide/assets.js'
import { createPython } from '../python.js'
import { startWorker } from './worker.js'

startWorker(async assets => {
  const indexURL = new URL('./pyodide/', import.meta.url).href
  install(assets)
  const pyodide = await loadPyodide({ indexURL, packageBaseUrl: indexURL, jsglobals: Object.create(null) })
  if (pyodide.version !== '0.29.3') throw new Error('Incorrect Pyodide version. Reinstall Code Runner.')
  return createPython(pyodide)
})
