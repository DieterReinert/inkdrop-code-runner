import React from 'react'
import { blockKey, rememberOutput } from '../services/output-cache.js'
import { boundedText } from '../utils/format-value.js'

const { useContext, useLayoutEffect, useRef, useState } = React
const DefaultContext = React.createContext({})
const idle = { status: 'idle', entries: [] }

function codeText(children) {
  if (typeof children === 'string') return children
  if (Array.isArray(children) && children.every(line => typeof line === 'string')) {
    return children.join('\n')
  }
  return ''
}

function formatDuration(ms) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`
}

function errorText(error) {
  const frame = error.message.indexOf('  File "<code block>"')
  if (error.detail?.name === 'PythonError' && frame >= 0) {
    return boundedText(`Traceback (most recent call last):\n${error.message.slice(frame)}`)
  }
  const stack = error.detail?.stack
  if (!stack) return boundedText(error.message)
  return boundedText(stack.includes(error.message) ? stack : `${error.message}\n${stack}`)
}

function Output({ state }) {
  const { status, entries, resultText, errorText } = state
  const kind = errorText ? 'error' : 'result'
  return (
    <div className="code-runner__output" aria-busy={status === 'running'}
      role="region" aria-label="Execution output" tabIndex={status === 'idle' ? undefined : 0}>
      {status === 'idle' && (
        <div className="code-runner__status">Run this block to execute it inline.</div>
      )}
      {entries.length > 0 && (
        <div className="code-runner__panel">
          {entries.map((entry, index) => (
            <pre key={index} className={`code-runner__entry code-runner__entry--${entry.type}`}>
              {entry.text}
            </pre>
          ))}
        </div>
      )}
      {status === 'success' && !entries.length && !resultText && (
        <div className="code-runner__status" role="status">Completed with no output.</div>
      )}
      {(resultText || errorText) && (
        <div className={`code-runner__panel code-runner__panel--${kind}`}>
          <div className="code-runner__panel-title" role="status">{errorText ? 'Error' : 'Result'}</div>
          <pre className={`code-runner__entry code-runner__entry--${kind}`}>
            {errorText || resultText}
          </pre>
        </div>
      )}
    </div>
  )
}

export function createRunnableCodeBlock({ Context = DefaultContext, Base, normalizeLanguage,
  jsLabel, runCode, get, isActive, cache }) {
  let temporaryKey = 0

  function InlineRunner({ language, code, cacheKey, disabledReason, children }) {
    const [local, setLocal] = useState(idle)
    const mounted = useRef(false)
    const active = useRef(null)
    const running = local.status === 'running'

    // Inkdrop replaces the source element on autosave. The keyed block stays
    // mounted, so its own result remains readable even with caching disabled.
    const preserve = get('preserveOutput')
    const state = running || local.preserve === preserve
      ? local
      : (preserve && cache.get(cacheKey)) || idle
    useLayoutEffect(() => {
      if (!preserve) cache.clear()
      if (local.preserve != null && local.preserve !== preserve) setLocal(idle)
    }, [local.preserve, preserve])

    useLayoutEffect(() => {
      mounted.current = true
      return () => {
        mounted.current = false
        if (active.current?.frame != null) cancelAnimationFrame(active.current.frame)
        active.current?.cancel()
        active.current = null
      }
    }, [])

    async function run() {
      if (!isActive() || !mounted.current || disabledReason || active.current) return
      cache.delete(cacheKey)
      const request = {}
      active.current = request
      const entries = []
      function display() {
        request.frame = null
        if (isActive() && active.current === request) {
          setLocal({ status: 'running', entries: entries.slice(), cancel: request.cancel })
        }
      }
      let output
      try {
        const handle = runCode({
          language, code, timeoutMs: get('timeoutMs'),
          onEvent({ type, text }) {
            if (!isActive() || active.current !== request) return
            entries.push({ type, text })
            if (typeof requestAnimationFrame !== 'function') display()
            else request.frame ??= requestAnimationFrame(display)
          }
        })
        request.cancel = handle.cancel
        display()
        const { resultText, durationMs } = await handle.promise
        output = { status: 'success', entries, resultText: boundedText(resultText || ''), durationMs }
      } catch (error) {
        output = { status: 'error', entries, errorText: errorText(error) }
      } finally {
        if (request.frame != null) cancelAnimationFrame(request.frame)
      }
      if (!isActive() || active.current !== request) return
      active.current = null
      const keep = get('preserveOutput')
      if (keep) rememberOutput(cache, cacheKey, output)
      setLocal({ ...output, preserve: keep })
    }

    return (
      <div className="code-runner">
        <div className="code-runner__toolbar">
          <div className="code-runner__meta">
            <span className="code-runner__runtime">{language === 'js' ? jsLabel : 'Pyodide'}</span>
            {Number.isFinite(state.durationMs) && (
              <span className="code-runner__duration">{formatDuration(state.durationMs)}</span>
            )}
          </div>
          <div className="code-runner__actions">
            <button className="code-runner__button" type="button" onClick={run}
              disabled={Boolean(disabledReason) || running}>
              {running ? 'Running...' : 'Run'}
            </button>
            {running && (
              <button className="code-runner__button code-runner__button--secondary" type="button"
                onClick={state.cancel}>
                Cancel
              </button>
            )}
          </div>
        </div>
        {children}
        {disabledReason ? (
          <div className="code-runner__status">{disabledReason}</div>
        ) : <Output state={state} />}
      </div>
    )
  }

  return function RunnableCodeBlock(props) {
    const context = useContext(Context)
    const code = codeText(props.children)
    const language = normalizeLanguage(props.lang)
    const source = Base ? <Base {...props} /> : (
      <pre className="code-runner__fallback"><code className={props.className}>{code}</code></pre>
    )
    if (!language || props.fenced === false || !isActive()) return source

    let disabledReason
    if (context?.printMode) disabledReason = 'Execution is disabled in print mode.'
    else if (!code.trim()) disabledReason = 'This block has no code to run.'
    const cacheKey = disabledReason ? null : blockKey(context, props, language, code)
    // Unknown identities must not even inherit local React state on reuse.
    const key = cacheKey ?? ++temporaryKey
    return (
      <InlineRunner key={key} cacheKey={cacheKey} language={language} code={code} disabledReason={disabledReason}>
        {source}
      </InlineRunner>
    )
  }
}
