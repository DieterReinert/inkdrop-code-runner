var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/index.js
var index_exports = {};
__export(index_exports, {
  activate: () => activate,
  config: () => config,
  deactivate: () => deactivate
});
module.exports = __toCommonJS(index_exports);

// src/legacy/transport.js
var import_node_child_process = require("node:child_process");
var import_node_path = require("node:path");

// src/utils/format-value.js
var MAX_TEXT = 65536;
var TRUNCATED = "[Output truncated]";
function prefix(text, length) {
  return text.slice(0, length).replace(/[\uD800-\uDBFF]$/, "");
}
function boundedText(text) {
  return text.length > MAX_TEXT ? `${prefix(text, MAX_TEXT)}
${TRUNCATED}` : text;
}
function limitOutput(send) {
  let remaining = MAX_TEXT;
  let count = 0;
  function emit(message) {
    if (emit.full) return;
    const text = message.text ?? "";
    if (count < 200 && text.length <= remaining) {
      count++;
      remaining -= text.length;
      send(message);
      return;
    }
    emit.full = true;
    if (count < 200 && remaining) send({ ...message, text: prefix(text, remaining) });
    send({ type: "stderr", text: TRUNCATED });
  }
  emit.full = false;
  return emit;
}

// src/utils/json-lines.js
function attachJsonLineStream(stream, onMessage, onError, maxLength = 125e4) {
  let buffer = "";
  const handleData = (chunk) => {
    buffer += chunk;
    while (true) {
      const end = buffer.indexOf("\n");
      if ((end === -1 ? buffer.length : end) > maxLength) {
        buffer = "";
        onError(new Error("Runner message exceeded the maximum frame length."));
        return;
      }
      if (end === -1) return;
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      try {
        onMessage(JSON.parse(line));
      } catch (error) {
        onError(error);
        return;
      }
    }
  };
  stream.setEncoding("utf8").on("data", handleData);
  return () => {
    buffer = "";
    stream.off("data", handleData);
  };
}
function writeJsonLine(stream, payload) {
  stream.write(`${JSON.stringify(payload)}
`);
}

// src/legacy/transport.js
var jsLabel = "Node.js";
function createTransport(language, receive, fail) {
  const script = language === "js" ? "javascript-runner-process.js" : "python-runner-process.js";
  let child;
  let closing = false;
  try {
    child = (0, import_node_child_process.spawn)(process.execPath, [(0, import_node_path.join)(__dirname, script)], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      windowsHide: true,
      stdio: ["pipe", "ignore", "ignore", "pipe"]
    });
  } catch (error) {
    const closed2 = Promise.resolve();
    queueMicrotask(() => {
      if (!closing) fail(error);
    });
    return { send() {
    }, close() {
      closing = true;
      return closed2;
    } };
  }
  function onError(error) {
    if (closing) return;
    close();
    fail(error);
  }
  function onExit(code, signal) {
    onError(new Error(`Runner exited unexpectedly (${signal ?? code}).`));
  }
  const input = child.stdin;
  const output = child.stdio?.[3];
  const detach = output && attachJsonLineStream(output, receive, onError);
  child.once("exit", onExit);
  const sources = [child, input, output].filter(Boolean);
  const closed = Promise.all(sources.map((source) => {
    source.on("error", onError);
    return new Promise((resolve) => source.once("close", resolve));
  })).then(() => {
    child.off("exit", onExit);
    for (const source of sources) source.off("error", onError);
  });
  function close() {
    if (!closing) {
      closing = true;
      detach?.();
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      input?.destroy();
      output?.destroy();
    }
    return closed;
  }
  return {
    send(message) {
      if (!closing && input) writeJsonLine(input, message);
    },
    close
  };
}

// src/components/RunnableCodeBlock.js
var import_react = __toESM(require("react"), 1);

// src/services/runners.js
function normalizeLanguage(language) {
  switch (String(language).trim().toLowerCase()) {
    case "js":
    case "javascript":
      return "js";
    case "py":
    case "python":
      return "py";
    default:
      return null;
  }
}
function normalizeTimeout(ms) {
  return Number.isFinite(ms) ? Math.max(1e3, Math.min(2147483647, Math.trunc(ms))) : 1e4;
}
function failure(code, message, detail) {
  return Object.assign(new Error(message), { code, detail });
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function createRunners(createTransport2) {
  const live = /* @__PURE__ */ new Set();
  const closingPorts = /* @__PURE__ */ new Set();
  let python, disposed = false, nextId = 0;
  const stopped = () => failure("RUNNER_STOPPED", "Code Runner was deactivated.");
  function close(runtime, error) {
    if (!live.delete(runtime)) return;
    if (runtime === python) python = void 0;
    clearTimeout(runtime.startup);
    runtime.preload?.reject(error);
    runtime.preload = null;
    const closing = runtime.port.close();
    if (closing) {
      closingPorts.add(closing);
      const release = () => closingPorts.delete(closing);
      closing.then(release, release);
    }
    return closing;
  }
  function finish(runtime, error, result, terminate = false) {
    const request = runtime.owner;
    runtime.owner = null;
    if (request) clearTimeout(request.timer);
    const closing = terminate || runtime !== python ? close(runtime, error) : null;
    if (!request) return closing;
    const settle = () => error ? request.reject(error) : request.resolve(result);
    if (closing) closing.then(settle, request.reject);
    else settle();
    return closing;
  }
  function dispatch(runtime) {
    const owner = runtime.owner;
    const { requestId, timeoutMs, code } = owner;
    owner.timer = setTimeout(() => {
      if (runtime.owner !== owner) return;
      finish(runtime, failure("RUN_TIMEOUT", `${runtime.name} execution timed out after ${timeoutMs} ms.`), null, true);
    }, timeoutMs);
    try {
      runtime.port.send({ type: "execute", requestId, code });
    } catch (error) {
      runtime.fail(error);
    }
  }
  function receive(runtime, message) {
    if (!live.has(runtime) || !message) return;
    if (message.type === "fatal") return runtime.fail(message);
    if (!runtime.ready) {
      if (message.type !== "ready") return;
      clearTimeout(runtime.startup);
      runtime.ready = true;
      runtime.preload?.resolve();
      runtime.preload = null;
      if (runtime.owner) dispatch(runtime);
      return;
    }
    const request = runtime.owner;
    if (!request || request.requestId !== message.requestId) return;
    switch (message.type) {
      case "stdout":
      case "stderr":
      case "log":
        if (typeof message.text === "string") request.emit(message);
        break;
      case "result":
        finish(runtime, null, message);
        break;
      case "error":
        finish(runtime, failure("EXECUTION_FAILED", message.message || "Execution failed.", message));
    }
  }
  function start(language) {
    if (disposed) throw stopped();
    if (language === "py" && python) return python;
    const name = language === "py" ? "Python" : "JavaScript";
    if (language === "js" && live.size - Number(!!python) >= 4) {
      throw failure("RUNNER_BUSY", "Four JavaScript blocks are already running.");
    }
    const runtime = { name, ready: false };
    runtime.fail = (error) => {
      if (!live.has(runtime)) return;
      finish(runtime, failure("RUNNER_ERROR", `${name} runner: ${error.message || "connection lost"}`), null, true);
    };
    runtime.port = createTransport2(language, (message) => receive(runtime, message), runtime.fail);
    live.add(runtime);
    if (language === "py") python = runtime;
    runtime.startup = setTimeout(() => {
      if (!runtime.ready && live.has(runtime)) {
        finish(runtime, failure("STARTUP_TIMEOUT", `${name} startup timed out after 30000 ms. Check the installed runtime files.`), null, true);
      }
    }, 3e4);
    return runtime;
  }
  function runCode({ language, code, timeoutMs, onEvent }) {
    const kind = normalizeLanguage(language);
    if (!kind) throw new Error(`Unsupported language: ${language}`);
    let runtime;
    try {
      runtime = start(kind);
      if (runtime.owner) throw failure("RUNNER_BUSY", "Python runner is busy. Wait for the current block to finish.");
    } catch (error) {
      return { promise: Promise.reject(error), cancel() {
      } };
    }
    const request = {
      ...deferred(),
      requestId: ++nextId,
      code,
      timeoutMs: normalizeTimeout(timeoutMs),
      emit: limitOutput((message) => onEvent?.(message))
    };
    runtime.owner = request;
    if (runtime.ready) dispatch(runtime);
    return {
      promise: request.promise,
      cancel() {
        if (runtime.owner !== request) return;
        finish(runtime, failure("RUN_CANCELLED", `${runtime.name} execution cancelled.`), null, true);
      }
    };
  }
  async function preloadPythonRuntime() {
    const runtime = start("py");
    if (runtime.ready) return;
    runtime.preload ??= deferred();
    return runtime.preload.promise;
  }
  function disposeRunners() {
    disposed = true;
    for (const runtime of live) finish(runtime, stopped(), null, true);
    return Promise.all(closingPorts);
  }
  return { runCode, preloadPythonRuntime, disposeRunners };
}

// src/services/output-cache.js
var MAX_ENTRIES = 32;
var MAX_CODE_LENGTH = 16384;
var positions = /* @__PURE__ */ new WeakMap();
function indexBlocks(root) {
  const index = /* @__PURE__ */ new Map();
  const pending = [root];
  while (pending.length) {
    const node = pending.pop();
    if (Array.isArray(node?.children)) {
      for (const child of node.children) pending.push(child);
    }
    if (node?.type !== "code" || typeof node.value !== "string" || node.value.length > MAX_CODE_LENGTH) continue;
    const language = normalizeLanguage(node.lang);
    if (!language) continue;
    const line = node.position?.start?.line;
    for (const text of [node.value, node.value + "\n"]) {
      const key = language + text;
      index.set(key, index.has(key) ? null : line);
    }
  }
  positions.set(root, index);
  return index;
}
function blockKey(context, props, language, code) {
  const note = context?.metadata?._id;
  const title = props.meta?.title ?? props.title ?? "";
  if (typeof note !== "string" || note.length > 256 || !note.trim() || typeof title !== "string" || title.length > 256 || code.length > MAX_CODE_LENGTH) return null;
  let line = props.lineAt;
  const tree = context.mdast;
  if (line == null && tree && typeof tree === "object") {
    const index = positions.get(tree) ?? indexBlocks(tree);
    line = index.get(language + code);
  }
  if (!Number.isSafeInteger(line) || line < 0) return null;
  return JSON.stringify([note, line, title, language]) + code;
}
function rememberOutput(cache, key, state) {
  if (key == null) return;
  cache.delete(key);
  cache.set(key, state);
  if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
}

// src/components/RunnableCodeBlock.js
var { useContext, useLayoutEffect, useRef, useState } = import_react.default;
var DefaultContext = import_react.default.createContext({});
var idle = { status: "idle", entries: [] };
function codeText(children) {
  if (typeof children === "string") return children;
  if (Array.isArray(children) && children.every((line) => typeof line === "string")) {
    return children.join("\n");
  }
  return "";
}
function formatDuration(ms) {
  return ms < 1e3 ? `${Math.round(ms)} ms` : `${(ms / 1e3).toFixed(2)} s`;
}
function errorText(error) {
  const frame = error.message.indexOf('  File "<code block>"');
  if (error.detail?.name === "PythonError" && frame >= 0) {
    return boundedText(`Traceback (most recent call last):
${error.message.slice(frame)}`);
  }
  const stack = error.detail?.stack;
  if (!stack) return boundedText(error.message);
  return boundedText(stack.includes(error.message) ? stack : `${error.message}
${stack}`);
}
function Output({ state }) {
  const { status, entries, resultText, errorText: errorText2 } = state;
  const kind = errorText2 ? "error" : "result";
  return /* @__PURE__ */ import_react.default.createElement(
    "div",
    {
      className: "code-runner__output",
      "aria-busy": status === "running",
      role: "region",
      "aria-label": "Execution output",
      tabIndex: status === "idle" ? void 0 : 0
    },
    status === "idle" && /* @__PURE__ */ import_react.default.createElement("div", { className: "code-runner__status" }, "Run this block to execute it inline."),
    entries.length > 0 && /* @__PURE__ */ import_react.default.createElement("div", { className: "code-runner__panel" }, entries.map((entry, index) => /* @__PURE__ */ import_react.default.createElement("pre", { key: index, className: `code-runner__entry code-runner__entry--${entry.type}` }, entry.text))),
    status === "success" && !entries.length && !resultText && /* @__PURE__ */ import_react.default.createElement("div", { className: "code-runner__status", role: "status" }, "Completed with no output."),
    (resultText || errorText2) && /* @__PURE__ */ import_react.default.createElement("div", { className: `code-runner__panel code-runner__panel--${kind}` }, /* @__PURE__ */ import_react.default.createElement("div", { className: "code-runner__panel-title", role: "status" }, errorText2 ? "Error" : "Result"), /* @__PURE__ */ import_react.default.createElement("pre", { className: `code-runner__entry code-runner__entry--${kind}` }, errorText2 || resultText))
  );
}
function createRunnableCodeBlock({
  Context = DefaultContext,
  Base,
  normalizeLanguage: normalizeLanguage2,
  jsLabel: jsLabel2,
  runCode,
  get,
  isActive,
  cache
}) {
  let temporaryKey = 0;
  function InlineRunner({ language, code, cacheKey, disabledReason, children }) {
    const [local, setLocal] = useState(idle);
    const mounted = useRef(false);
    const active = useRef(null);
    const running = local.status === "running";
    const preserve = get("preserveOutput");
    const state = running || local.preserve === preserve ? local : preserve && cache.get(cacheKey) || idle;
    useLayoutEffect(() => {
      if (!preserve) cache.clear();
      if (local.preserve != null && local.preserve !== preserve) setLocal(idle);
    }, [local.preserve, preserve]);
    useLayoutEffect(() => {
      mounted.current = true;
      return () => {
        mounted.current = false;
        if (active.current?.frame != null) cancelAnimationFrame(active.current.frame);
        active.current?.cancel();
        active.current = null;
      };
    }, []);
    async function run() {
      if (!isActive() || !mounted.current || disabledReason || active.current) return;
      cache.delete(cacheKey);
      const request = {};
      active.current = request;
      const entries = [];
      function display() {
        request.frame = null;
        if (isActive() && active.current === request) {
          setLocal({ status: "running", entries: entries.slice(), cancel: request.cancel });
        }
      }
      let output;
      try {
        const handle = runCode({
          language,
          code,
          timeoutMs: get("timeoutMs"),
          onEvent({ type, text }) {
            if (!isActive() || active.current !== request) return;
            entries.push({ type, text });
            if (typeof requestAnimationFrame !== "function") display();
            else request.frame ??= requestAnimationFrame(display);
          }
        });
        request.cancel = handle.cancel;
        display();
        const { resultText, durationMs } = await handle.promise;
        output = { status: "success", entries, resultText: boundedText(resultText || ""), durationMs };
      } catch (error) {
        output = { status: "error", entries, errorText: errorText(error) };
      } finally {
        if (request.frame != null) cancelAnimationFrame(request.frame);
      }
      if (!isActive() || active.current !== request) return;
      active.current = null;
      const keep = get("preserveOutput");
      if (keep) rememberOutput(cache, cacheKey, output);
      setLocal({ ...output, preserve: keep });
    }
    return /* @__PURE__ */ import_react.default.createElement("div", { className: "code-runner" }, /* @__PURE__ */ import_react.default.createElement("div", { className: "code-runner__toolbar" }, /* @__PURE__ */ import_react.default.createElement("div", { className: "code-runner__meta" }, /* @__PURE__ */ import_react.default.createElement("span", { className: "code-runner__runtime" }, language === "js" ? jsLabel2 : "Pyodide"), Number.isFinite(state.durationMs) && /* @__PURE__ */ import_react.default.createElement("span", { className: "code-runner__duration" }, formatDuration(state.durationMs))), /* @__PURE__ */ import_react.default.createElement("div", { className: "code-runner__actions" }, /* @__PURE__ */ import_react.default.createElement(
      "button",
      {
        className: "code-runner__button",
        type: "button",
        onClick: run,
        disabled: Boolean(disabledReason) || running
      },
      running ? "Running..." : "Run"
    ), running && /* @__PURE__ */ import_react.default.createElement(
      "button",
      {
        className: "code-runner__button code-runner__button--secondary",
        type: "button",
        onClick: state.cancel
      },
      "Cancel"
    ))), children, disabledReason ? /* @__PURE__ */ import_react.default.createElement("div", { className: "code-runner__status" }, disabledReason) : /* @__PURE__ */ import_react.default.createElement(Output, { state }));
  }
  return function RunnableCodeBlock(props) {
    const context = useContext(Context);
    const code = codeText(props.children);
    const language = normalizeLanguage2(props.lang);
    const source = Base ? /* @__PURE__ */ import_react.default.createElement(Base, { ...props }) : /* @__PURE__ */ import_react.default.createElement("pre", { className: "code-runner__fallback" }, /* @__PURE__ */ import_react.default.createElement("code", { className: props.className }, code));
    if (!language || props.fenced === false || !isActive()) return source;
    let disabledReason;
    if (context?.printMode) disabledReason = "Execution is disabled in print mode.";
    else if (!code.trim()) disabledReason = "This block has no code to run.";
    const cacheKey = disabledReason ? null : blockKey(context, props, language, code);
    const key = cacheKey ?? ++temporaryKey;
    return /* @__PURE__ */ import_react.default.createElement(InlineRunner, { key, cacheKey, language, code, disabledReason }, source);
  };
}

// src/index.js
var config = {
  timeoutMs: {
    title: "Execution timeout (ms)",
    type: "integer",
    default: 1e4,
    minimum: 1e3,
    description: "Maximum execution time before a running block is cancelled."
  },
  preserveOutput: {
    title: "Preserve output across preview rerenders",
    type: "boolean",
    default: true,
    description: "Keep the last output visible when the preview rerenders."
  },
  preloadPython: {
    title: "Preload Python runtime",
    type: "boolean",
    default: false,
    description: "Start the Python runtime when the plugin activates instead of on first run."
  }
};
var current;
function refreshPreview(env) {
  const body = globalThis.document?.body;
  if (body) env.commands?.dispatch(body, "core:preview-render");
}
function unregister(session) {
  current = void 0;
  let failure2;
  for (const undo of session.restore.reverse()) {
    try {
      undo();
    } catch (error) {
      failure2 ??= error;
    }
  }
  return failure2;
}
function activate(env = globalThis.inkdrop) {
  if (current) return;
  const renderer = env?.markdownRenderer;
  const registry = renderer?.remarkCodeComponents;
  if (!registry) return;
  const runners = createRunners((language, receive, fail) => createTransport(language, receive, fail, env));
  const cache = /* @__PURE__ */ new Map();
  const session = { env, runners, restore: [() => cache.clear()] };
  const isActive = () => current === session;
  const get = (name) => env.config?.get(`code-runner.${name}`) ?? config[name].default;
  const Block = createRunnableCodeBlock({
    Context: renderer.Context,
    Base: registry.default,
    normalizeLanguage,
    jsLabel,
    runCode: runners.runCode,
    get,
    isActive,
    cache
  });
  current = session;
  try {
    const subscription = env.config?.observe?.("code-runner.preserveOutput", (enabled) => {
      if (isActive() && enabled === false) cache.clear();
    });
    if (subscription) session.restore.push(() => subscription.dispose());
    for (const name of ["default", "js", "javascript", "py", "python"]) {
      const owned = Object.prototype.hasOwnProperty.call(registry, name);
      const previous = registry[name];
      session.restore.push(() => {
        if (registry[name] !== Block) return;
        if (owned) registry[name] = previous;
        else delete registry[name];
      });
      registry[name] = Block;
    }
    refreshPreview(env);
    if (get("preloadPython")) {
      runners.preloadPythonRuntime().catch((error) => {
        if (!isActive()) return;
        env.notifications?.addWarning("Failed to preload the Python runtime.", {
          detail: error.message,
          dismissable: true
        });
      });
    }
  } catch (error) {
    unregister(session);
    throw error;
  }
}
async function deactivate() {
  if (!current) return;
  const session = current;
  const failure2 = unregister(session);
  const closing = session.runners.disposeRunners();
  try {
    refreshPreview(session.env);
  } finally {
    await closing;
  }
  if (failure2) throw failure2;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  activate,
  config,
  deactivate
});
