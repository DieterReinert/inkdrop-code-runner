import { startWorker } from './worker.js'
import { createJavaScript } from './quickjs.js'

startWorker(assets => createJavaScript(assets['quickjs.wasm']))
