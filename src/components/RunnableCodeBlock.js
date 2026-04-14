const React = require('react')
const { runCode } = require('../services/runners')
const {
  clearCachedOutput,
  getCachedOutput,
  setCachedOutput
} = require('../services/output-cache')

const { useContext, useEffect, useMemo, useRef, useState } = React
const DefaultRendererContext = React.createContext({ printMode: false })
const SUPPORTED_LANGUAGES = new Set(['js', 'javascript', 'py', 'python'])
let BaseCodeComponent = null

function createIdleRunState() {
  return {
    status: 'idle',
    entries: [],
    resultText: '',
    errorText: '',
    durationMs: null,
    runtimeLabel: null
  }
}

function getCodeFromChildren(children) {
  if (typeof children === 'string') return children
  if (Array.isArray(children) && typeof children[0] === 'string') return children[0]
  return ''
}

function hashString(value) {
  let hash = 0

  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0
  }

  return Math.abs(hash).toString(36)
}

function getConfig(key, fallbackValue) {
  const value = inkdrop?.config?.get(`code-runner.${key}`)
  return value == null ? fallbackValue : value
}

function formatDuration(durationMs) {
  if (typeof durationMs !== 'number') return null
  return durationMs < 1000
    ? `${durationMs} ms`
    : `${(durationMs / 1000).toFixed(2)} s`
}

function formatRuntimeLabel(language) {
  const normalizedLanguage = String(language || '').toLowerCase()

  if (normalizedLanguage === 'js' || normalizedLanguage === 'javascript') {
    return 'Node.js'
  }

  return 'Pyodide'
}

function normalizeLanguage(language) {
  return String(language || '').trim().toLowerCase()
}

function isRunnableLanguage(language) {
  return SUPPORTED_LANGUAGES.has(normalizeLanguage(language))
}

function toOutputEntry(message) {
  if (message.type === 'log') {
    return {
      kind: 'log',
      level: message.level || 'log',
      text: message.text || ''
    }
  }

  return {
    kind: message.type,
    level: message.type,
    text: message.text || ''
  }
}

function cloneRunState(runState) {
  return {
    ...runState,
    entries: [...runState.entries]
  }
}

function RunnableCodeBlock(props) {
  const rendererContext = inkdrop?.markdownRenderer?.Context || DefaultRendererContext
  const contextValue = useContext(rendererContext)
  const printMode = Boolean(contextValue?.printMode)
  const code = useMemo(() => getCodeFromChildren(props.children), [props.children])
  const language = props.lang || ''
  const normalizedLanguage = normalizeLanguage(language)
  const isRunnable = isRunnableLanguage(language)
  const runtimeLabel = formatRuntimeLabel(language)
  const preserveOutput = getConfig('preserveOutput', true)
  const timeoutMs = Number(getConfig('timeoutMs', 10_000))
  const cacheKey = useMemo(() => {
    const identity = `${language}:${props.lineAt || 0}:${props.title || ''}:${hashString(code)}`
    return identity
  }, [code, language, props.lineAt, props.title])

  const [runState, setRunState] = useState(() => {
    if (!preserveOutput) return createIdleRunState()
    return getCachedOutput(cacheKey) || createIdleRunState()
  })

  const runHandleRef = useRef(null)

  useEffect(() => {
    if (preserveOutput) {
      const cachedState = getCachedOutput(cacheKey)
      setRunState(cachedState || createIdleRunState())
      return
    }

    clearCachedOutput(cacheKey)
    setRunState(createIdleRunState())
  }, [cacheKey, preserveOutput])

  useEffect(() => {
    if (preserveOutput && runState.status !== 'running') {
      setCachedOutput(cacheKey, cloneRunState(runState))
    }
  }, [cacheKey, preserveOutput, runState])

  useEffect(() => {
    return () => {
      if (runHandleRef.current) {
        runHandleRef.current.cancel()
        runHandleRef.current = null
      }

      if (!preserveOutput) {
        clearCachedOutput(cacheKey)
      }
    }
  }, [cacheKey, preserveOutput])

  const handleRun = async () => {
    if (!code || printMode) return

    if (runHandleRef.current) {
      runHandleRef.current.cancel()
      runHandleRef.current = null
    }

    setRunState({
      status: 'running',
      entries: [],
      resultText: '',
      errorText: '',
      durationMs: null,
      runtimeLabel
    })

    const handle = runCode({
      language,
      code,
      timeoutMs,
      onEvent(message) {
        setRunState(previousState => ({
          ...previousState,
          entries: [...previousState.entries, toOutputEntry(message)]
        }))
      }
    })

    runHandleRef.current = handle

    try {
      const result = await handle.promise

      if (runHandleRef.current !== handle) {
        return
      }

      setRunState(previousState => ({
        ...previousState,
        status: 'success',
        resultText: result.resultText || '',
        durationMs: result.durationMs ?? null,
        runtimeLabel
      }))
    } catch (error) {
      if (runHandleRef.current !== handle) {
        return
      }

      setRunState(previousState => ({
        ...previousState,
        status: 'error',
        errorText: error.message,
        durationMs: null,
        runtimeLabel
      }))
    } finally {
      if (runHandleRef.current === handle) {
        runHandleRef.current = null
      }
    }
  }

  const handleCancel = () => {
    if (!runHandleRef.current) return
    runHandleRef.current.cancel()
  }

  const DefaultCodeComponent = BaseCodeComponent

  if (!isRunnable) {
    if (DefaultCodeComponent) {
      return <DefaultCodeComponent {...props} />
    }

    return (
      <pre className="code-runner__fallback">
        <code className={props.className}>{code}</code>
      </pre>
    )
  }

  return (
    <div className="code-runner">
      <div className="code-runner__toolbar">
        <div className="code-runner__actions">
          <button
            className="code-runner__button"
            onClick={handleRun}
            disabled={printMode || runState.status === 'running'}
            type="button"
          >
            {runState.status === 'running' ? 'Running...' : 'Run'}
          </button>
          {runState.status === 'running' && (
            <button
              className="code-runner__button code-runner__button--secondary"
              onClick={handleCancel}
              type="button"
            >
              Cancel
            </button>
          )}
        </div>
      </div>

      {DefaultCodeComponent ? (
        <DefaultCodeComponent {...props} />
      ) : (
        <pre className="code-runner__fallback">
          <code className={props.className}>{code}</code>
        </pre>
      )}

      {printMode ? (
        <div className="code-runner__status">Execution is disabled in print mode.</div>
      ) : (
        <div className="code-runner__output">
          {runState.status === 'idle' && (
            <div className="code-runner__status">
              Run this block to execute it inline.
            </div>
          )}

          {runState.entries.length > 0 && (
            <div className="code-runner__panel">
              {runState.entries.map((entry, index) => (
                <pre
                  className={`code-runner__entry code-runner__entry--${entry.kind}`}
                  key={`${entry.kind}-${index}`}
                >
                  {entry.text}
                </pre>
              ))}
            </div>
          )}

          {runState.resultText && (
            <div className="code-runner__panel code-runner__panel--result">
              <div className="code-runner__panel-title">Result</div>
              <pre className="code-runner__entry code-runner__entry--result">
                {runState.resultText}
              </pre>
            </div>
          )}

          {runState.status === 'success' &&
            runState.entries.length === 0 &&
            !runState.resultText && (
              <div className="code-runner__status">Completed with no output.</div>
            )}

          {runState.errorText && (
            <div className="code-runner__panel code-runner__panel--error">
              <div className="code-runner__panel-title">Error</div>
              <pre className="code-runner__entry code-runner__entry--error">
                {runState.errorText}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

RunnableCodeBlock.setBaseCodeComponent = component => {
  BaseCodeComponent = component || null
}

module.exports = RunnableCodeBlock
