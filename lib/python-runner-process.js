// src/python-runner-process.js
var import_node_crypto = require("node:crypto");
var import_node_fs2 = require("node:fs");
var import_node_module = require("node:module");
var import_node_path = require("node:path");

// src/python.js
var evaluate = `
import contextvars, io, sys
from contextlib import redirect_stdout, redirect_stderr
from pyodide.code import eval_code_async

active = contextvars.ContextVar('active', default=False)
class Output(io.TextIOBase):
    def __init__(self, kind):
        self.kind = kind
    def write(self, text):
        if active.get() and write is not None:
            write(self.kind, text)
        return len(text)
    def flush(self):
        if active.get() and write is not None:
            write(self.kind, None)

token = active.set(True)
try:
    with redirect_stdout(Output('stdout')), redirect_stderr(Output('stderr')):
        result = await eval_code_async(source, globals={}, filename='<code block>')
finally:
    active.reset(token)
    write = None
result
`;
function formatPython(value) {
  if (value == null) return "";
  if (typeof value.toJs !== "function") return String(value);
  try {
    const js = value.toJs({ dict_converter: Object.fromEntries, create_pyproxies: false });
    return JSON.stringify(js, (_, v) => typeof v === "bigint" ? String(v) : v, 2) ?? String(value);
  } catch {
    return String(value);
  } finally {
    value.destroy();
  }
}
function createPython(pyodide) {
  return async function execute(code, emit) {
    let partial = "", stream;
    function flush() {
      if (partial) emit({ type: stream, text: partial });
      partial = "";
    }
    function write(type, text) {
      if (emit.full) return;
      if (type !== stream || text == null) flush();
      stream = type;
      if (!text) return;
      const input = partial + text.slice(0, 65537);
      let start = 0;
      while (!emit.full) {
        const end = input.indexOf("\n", start);
        if (end === -1) break;
        emit({ type, text: input.slice(start, end).replace(/\r$/, "") });
        start = end + 1;
      }
      partial = input.slice(start);
      if (partial.length > 65536 || text.length > 65537) {
        flush();
        if (!emit.full) emit({ type, text: text.slice(65537, 131074) });
      }
    }
    const globals = pyodide.runPython("dict()");
    try {
      globals.set("source", code);
      globals.set("write", write);
      const result = await pyodide.runPythonAsync(evaluate, { globals });
      return formatPython(result);
    } finally {
      globals.destroy();
      flush();
    }
  };
}

// src/utils/asset-hashes.js
var hashes = {
  "pyodide.js": "718d40f1c015dd25ec724cc8fc4e2325d6a45a92ae225121ff6953f224a16f72",
  "pyodide.mjs": "23213d27e9dacbda6f25f955fb38dabfc40ada082c04ee253047ea5dddcaa3b5",
  "pyodide.asm.js": "1263f02b5b26099b96112378156f242dd98b39a8201ba7765e5fe3d455c5ce91",
  "pyodide.asm.wasm": "e2f4ee75b325e35eb31bfb8c613d4dd5098f5502c156a97847686875b5025480",
  "python_stdlib.zip": "4298b6ee445cb724c3973437da47789752b9e6ff4e26619026b283ec801fc46b",
  "pyodide-lock.json": "3256ffc76388de0e37f4b34d42ab484268d1afc675179ff97b2a5bb14f84ccac",
  "quickjs.wasm": "105c3bed22d457e43e3d1c3c1c6959fda62a8fe06f0fc8a985303c3a2be72232"
};

// src/utils/json-lines.js
var import_node_fs = require("node:fs");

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
function serializeError(error) {
  try {
    return {
      name: boundedText(String(error?.name || "Error")),
      message: boundedText(String(error?.message || error || "Execution failed.")),
      stack: typeof error?.stack === "string" ? boundedText(error.stack) : null
    };
  } catch {
    return { name: "Error", message: "Could not format the thrown value.", stack: null };
  }
}

// src/runtime.js
function serve(execute, send) {
  send({ type: "ready" });
  return async function receive(message) {
    if (message?.type !== "execute") return;
    const { requestId, code } = message;
    const started = Date.now();
    let live = true;
    const emit = limitOutput((entry) => {
      if (live) send({ ...entry, requestId });
    });
    let terminal;
    try {
      const resultText = boundedText(await execute(code, emit));
      terminal = { type: "result", resultText, durationMs: Date.now() - started };
    } catch (error) {
      terminal = { type: "error", ...serializeError(error) };
    } finally {
      live = false;
    }
    send({ ...terminal, requestId });
  };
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
async function serveProcess(load) {
  const send = (message) => (0, import_node_fs.writeFileSync)(3, `${JSON.stringify(message)}
`);
  const fatal = (error) => send({ type: "fatal", message: serializeError(error).message });
  process.stdin.on("error", fatal);
  process.stdin.once("end", () => process.exit(0));
  try {
    const receive = serve(await load(), send);
    attachJsonLineStream(process.stdin, receive, fatal, Infinity);
  } catch (error) {
    process.stdin.resume();
    fatal(error);
  }
}

// src/python-runner-process.js
serveProcess(async () => {
  const indexURL = (0, import_node_path.join)(__dirname, "pyodide");
  for (const name of ["pyodide.js", "pyodide.asm.js", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"]) {
    const bytes = (0, import_node_fs2.readFileSync)((0, import_node_path.join)(indexURL, name));
    if ((0, import_node_crypto.createHash)("sha256").update(bytes).digest("hex") !== hashes[name]) {
      throw new Error(`Incorrect ${name}. Reinstall Code Runner.`);
    }
  }
  const { loadPyodide } = (0, import_node_module.createRequire)(__filename)("./pyodide/pyodide.js");
  const pyodide = await loadPyodide({ indexURL, packageBaseUrl: indexURL, jsglobals: /* @__PURE__ */ Object.create(null) });
  return createPython(pyodide);
});
