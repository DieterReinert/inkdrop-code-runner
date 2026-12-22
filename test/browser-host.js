import React from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { createRunners } from '../src/services/runners.js'
import { createTransport } from '../src/modern/transport.js'

const Context = React.createContext(null)
const registry = { default: ({ children }) => React.createElement('pre', null, children) }
const settings = new Map()
const env = {
  markdownRenderer: { Context, remarkCodeComponents: registry },
  packages: { getLoadedPackage: () => ({ path: '/Code Runner ノート' }) },
  fs: { async readFile(path) {
    const response = await fetch(path)
    if (!response.ok) throw Error(`${response.status}: ${path}`)
    return new Uint8Array(await response.arrayBuffer())
  } },
  config: { get: key => settings.get(key) },
  notifications: { addWarning: (...args) => console.error(...args) }
}
const root = createRoot(document.querySelector('main'))
const startup = { js: [], py: [] }
function transport(language, receive, fail) {
  const start = performance.now()
  return createTransport(language, message => {
    if (message.type === 'ready') startup[language].push(performance.now() - start)
    receive(message)
  }, fail, env)
}
const controller = createRunners(transport)
const handles = new Map()
const metrics = { created: 0, closed: 0, longTasks: [], heartbeat: 0, maxGap: 0 }
const NativeWorker = Worker
window.Worker = class extends NativeWorker {
  constructor(...args) { super(...args); metrics.created++ }
  terminate() { metrics.closed++; super.terminate() }
}
new PerformanceObserver(list => metrics.longTasks.push(...list.getEntries().map(e => e.duration)))
  .observe({ type: 'longtask' })
let last = performance.now()
setInterval(() => {
  const now = performance.now()
  metrics.heartbeat++
  metrics.maxGap = Math.max(metrics.maxGap, now - last)
  last = now
}, 20)

window.fixture = {
  React, env, metrics, controller, settings, startup, controllerForPreload: createRunners(transport),
  render(blocks, note = 'A', printMode = false) {
    const now = performance.now()
    flushSync(() => root.render(React.createElement(Context.Provider, { value: { metadata: { _id: note }, printMode } },
      ...blocks.map(([lang, text], i) => React.createElement(registry[lang] || registry.default,
        { key: i, lineAt: i + 1, lang, fenced: true }, [text])))))
    return performance.now() - now
  },
  async execute({ id, options }) {
    const handle = controller.runCode({ ...options, onEvent: m => window.eventFromWorker(id, m) })
    handles.set(id, handle)
    try { return { result: await handle.promise } }
    catch (e) { return { error: { code: e.code, message: e.message } } }
    finally { handles.delete(id) }
  },
  cancel(id) { handles.get(id)?.cancel() }
}
