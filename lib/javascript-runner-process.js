var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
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

// src/javascript-runner-process.js
var import_node_module = require("node:module");
var import_node_path = __toESM(require("node:path"), 1);
var import_node_util = require("node:util");
var import_node_vm = __toESM(require("node:vm"), 1);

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
function serve(execute2, send) {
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
      const resultText = boundedText(await execute2(code, emit));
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

// src/javascript-runner-process.js
function formatValue(value) {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack || value.message || String(value);
  return (0, import_node_util.inspect)(value, {
    colors: false,
    depth: 4,
    breakLength: 80,
    maxArrayLength: 100,
    maxStringLength: 1e4
  });
}
function createConsole(emit) {
  const methods = ["log", "info", "warn", "error", "debug"];
  return methods.reduce((consoleObject, method) => {
    consoleObject[method] = (...args) => {
      if (!emit.full) emit({ type: "log", level: method, text: args.map(formatValue).join(" ") });
    };
    return consoleObject;
  }, {});
}
function createProcessProxy() {
  return new Proxy(process, {
    get(target, property) {
      if (property === "exit") {
        return () => {
          throw new Error("process.exit() is disabled inside code blocks.");
        };
      }
      return Reflect.get(target, property);
    }
  });
}
async function execute(code, emit) {
  const codeFilename = import_node_path.default.join(process.cwd(), "inkdrop-code-runner.js");
  const localRequire = (0, import_node_module.createRequire)(codeFilename);
  const moduleReference = { exports: {} };
  const initialExports = moduleReference.exports;
  const sandbox = {
    console: createConsole(emit),
    require: localRequire,
    module: moduleReference,
    exports: moduleReference.exports,
    process: createProcessProxy(),
    Buffer,
    fetch: global.fetch,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    setImmediate,
    clearImmediate
  };
  sandbox.global = sandbox;
  sandbox.globalThis = sandbox;
  const context = import_node_vm.default.createContext(sandbox);
  const script = new import_node_vm.default.Script(`(async () => {
${code}
})()`, {
    filename: "inkdrop-code-runner.js",
    lineOffset: -1
  });
  const result = await script.runInContext(context);
  if (result !== void 0) return formatValue(result);
  const exported = moduleReference.exports;
  if (exported === initialExports && !Object.keys(exported).length) return "";
  return exported === void 0 ? "" : formatValue(exported);
}
serveProcess(() => execute);
