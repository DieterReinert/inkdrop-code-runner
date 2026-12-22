import { createTransport, jsLabel } from '#transport'
import { createRunnableCodeBlock } from './components/RunnableCodeBlock.js'
import { createRunners, normalizeLanguage } from './services/runners.js'

export const config = {
  timeoutMs: {
    title: 'Execution timeout (ms)',
    type: 'integer',
    default: 10000,
    minimum: 1000,
    description: 'Maximum execution time before a running block is cancelled.'
  },
  preserveOutput: {
    title: 'Preserve output across preview rerenders',
    type: 'boolean',
    default: true,
    description: 'Keep the last output visible when the preview rerenders.'
  },
  preloadPython: {
    title: 'Preload Python runtime',
    type: 'boolean',
    default: false,
    description: 'Start the Python runtime when the plugin activates instead of on first run.'
  }
}

let current

function refreshPreview(env) {
  const body = globalThis.document?.body
  if (body) env.commands?.dispatch(body, 'core:preview-render')
}

function unregister(session) {
  current = undefined
  let failure
  for (const undo of session.restore.reverse()) {
    try {
      undo()
    } catch (error) {
      failure ??= error
    }
  }
  return failure
}

export function activate(env = globalThis.inkdrop) {
  if (current) return
  const renderer = env?.markdownRenderer
  const registry = renderer?.remarkCodeComponents
  if (!registry) return

  const runners = createRunners((language, receive, fail) => createTransport(language, receive, fail, env))
  const cache = new Map()
  const session = { env, runners, restore: [() => cache.clear()] }
  const isActive = () => current === session
  const get = name => env.config?.get(`code-runner.${name}`) ?? config[name].default
  const Block = createRunnableCodeBlock({
    Context: renderer.Context, Base: registry.default, normalizeLanguage, jsLabel,
    runCode: runners.runCode, get, isActive, cache
  })

  current = session
  try {
    const subscription = env.config?.observe?.('code-runner.preserveOutput', enabled => {
      if (isActive() && enabled === false) cache.clear()
    })
    if (subscription) session.restore.push(() => subscription.dispose())
    for (const name of ['default', 'js', 'javascript', 'py', 'python']) {
      const owned = Object.prototype.hasOwnProperty.call(registry, name)
      const previous = registry[name]
      // Register the undo first: an accessor may write and then throw.
      session.restore.push(() => {
        if (registry[name] !== Block) return
        if (owned) registry[name] = previous
        else delete registry[name]
      })
      registry[name] = Block
    }
    refreshPreview(env)
    if (get('preloadPython')) {
      runners.preloadPythonRuntime().catch(error => {
        if (!isActive()) return
        env.notifications?.addWarning('Failed to preload the Python runtime.', {
          detail: error.message,
          dismissable: true
        })
      })
    }
  } catch (error) {
    // Registration is synchronous. Roll it back without a second dispatch or
    // an unobserved rejected promise if the same setter also fails on undo.
    unregister(session)
    throw error
  }
}

export async function deactivate() {
  if (!current) return
  const session = current
  const failure = unregister(session)
  const closing = session.runners.disposeRunners()
  try {
    refreshPreview(session.env)
  } finally {
    await closing
  }
  if (failure) throw failure
}
