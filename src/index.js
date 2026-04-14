const { markdownRenderer } = require('inkdrop')
const RunnableCodeBlock = require('./components/RunnableCodeBlock')
const { disposeRunners, preloadPythonRuntime } = require('./services/runners')

const SUPPORTED_LANGUAGES = ['js', 'javascript', 'py', 'python']
const previousCodeComponents = new Map()

function registerCodeComponents() {
  if (!markdownRenderer) return

  previousCodeComponents.set(
    'default',
    markdownRenderer.remarkCodeComponents.default || null
  )
  RunnableCodeBlock.setBaseCodeComponent(
    markdownRenderer.remarkCodeComponents.default || null
  )
  markdownRenderer.remarkCodeComponents.default = RunnableCodeBlock

  for (const language of SUPPORTED_LANGUAGES) {
    previousCodeComponents.set(
      language,
      markdownRenderer.remarkCodeComponents[language] || null
    )
    markdownRenderer.remarkCodeComponents[language] = RunnableCodeBlock
  }
}

function unregisterCodeComponents() {
  if (!markdownRenderer) return

  markdownRenderer.remarkCodeComponents.default =
    previousCodeComponents.get('default') || null
  RunnableCodeBlock.setBaseCodeComponent(previousCodeComponents.get('default') || null)

  for (const language of SUPPORTED_LANGUAGES) {
    markdownRenderer.remarkCodeComponents[language] =
      previousCodeComponents.get(language) || null
  }

  previousCodeComponents.clear()
}

function refreshPreview() {
  if (!inkdrop?.commands || !document?.body) return

  inkdrop.commands.dispatch(document.body, 'core:preview-render')
}

module.exports = {
  config: {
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
  },

  activate() {
    registerCodeComponents()
    refreshPreview()

    if (inkdrop.config.get('code-runner.preloadPython')) {
      preloadPythonRuntime().catch(error => {
        inkdrop.notifications.addWarning('Failed to preload the Python runtime.', {
          detail: error.message,
          dismissable: true
        })
      })
    }
  },

  deactivate() {
    unregisterCodeComponents()
    disposeRunners()
    refreshPreview()
  }
}
