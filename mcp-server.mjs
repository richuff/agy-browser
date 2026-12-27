import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const SERVER_NAME = "agy-browser";
const SERVER_VERSION = "1.4.0";
const DEFAULT_STATE_DIR = path.join(os.homedir(), ".gemini", "agy-browser");
const SCREENSHOT_DIR = path.join(DEFAULT_STATE_DIR, "screenshots");

const TOOLS = [
  {
    name: "browser_status",
    description: "Check whether the Agy Browser Bridge Chrome extension is connected and ready, plus the active tab summary.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "browser_list_tabs",
    description: "List open Chrome tabs across windows (id, title, url, active, windowId).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "browser_new_tab",
    description: "Open a new tab in the user's Chrome browser (defaults to silent background mode inside the Agy tab group).",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "URL to open (default about:blank)." },
        active: { type: "boolean", description: "Bring the new tab to the foreground (default false for silent background operation)." },
        grouped: { type: "boolean", description: "Override whether to place the tab into the Agy tab group." },
        waitForLoad: { type: "boolean", description: "Wait until page status is complete (default false)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_navigate",
    description: "Navigate the active or specified Chrome tab to a URL and optionally wait for load completion.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Target URL." },
        tabId: { type: "number", description: "Optional tab ID (defaults to active tab)." },
        waitForLoad: { type: "boolean", description: "Wait until page load completes (default true)." },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "browser_switch_tab",
    description: "Switch to a Chrome tab by tabId without stealing OS window focus unless focusWindow=true.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID." },
        focusWindow: { type: "boolean", description: "Also bring the Chrome window to the OS foreground (default false)." },
      },
      required: ["tabId"],
      additionalProperties: false,
    },
  },
  {
    name: "browser_close_tab",
    description: "Close a Chrome tab by tabId (defaults to active tab).",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional tab ID to close." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_snapshot",
    description: "Inspect interactive elements on the page (assigns stable data-agy-ref values like e1, e2) plus a concise text preview.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional tab ID." },
        maxElements: { type: "number", description: "Max interactive elements to return (default 120)." },
        maxTextChars: { type: "number", description: "Max preview characters (default 4000)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_get_text",
    description: "Extract visible text from the page body or a specific CSS selector.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional tab ID." },
        selector: { type: "string", description: "Optional CSS selector." },
        maxChars: { type: "number", description: "Max text length (default 12000)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_click",
    description: "Click an element by ref (from browser_snapshot), CSS selector, or viewport coordinates (x, y). Default mode='dom' avoids Chrome's debugger banner; use mode='cdp' for trusted mouse events.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional tab ID." },
        ref: { type: "string", description: "Element ref from browser_snapshot (e.g. 'e3')." },
        selector: { type: "string", description: "CSS selector." },
        x: { type: "number", description: "Viewport X coordinate." },
        y: { type: "number", description: "Viewport Y coordinate." },
        mode: { type: "string", enum: ["dom", "cdp"], description: "Click mode (default 'dom')." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_type",
    description: "Type text into an input, textarea, or contenteditable element by ref or selector.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional tab ID." },
        ref: { type: "string", description: "Element ref from browser_snapshot." },
        selector: { type: "string", description: "CSS selector." },
        text: { type: "string", description: "Text to enter." },
        clear: { type: "boolean", description: "Clear existing value first (default true)." },
        submit: { type: "boolean", description: "Submit form / press Enter afterward (default false)." },
        mode: { type: "string", enum: ["dom", "cdp"], description: "Typing mode (default 'dom')." },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "browser_press_key",
    description: "Dispatch a trusted keyboard key press via chrome.debugger (e.g. Enter, Escape, Tab, ArrowDown).",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional tab ID." },
        key: { type: "string", description: "Key name (e.g. 'Enter', 'Escape', 'Tab')." },
      },
      required: ["key"],
      additionalProperties: false,
    },
  },
  {
    name: "browser_scroll",
    description: "Scroll the page up/down/top/bottom or scroll a specific element into view.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional tab ID." },
        direction: { type: "string", enum: ["down", "up", "top", "bottom"], description: "Scroll direction (default 'down')." },
        amount: { type: "number", description: "Pixels to scroll for up/down (default 600)." },
        ref: { type: "string", description: "Optional element ref to scroll into view." },
        selector: { type: "string", description: "Optional CSS selector to scroll into view." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_eval",
    description: "Evaluate a JavaScript expression inside the page context via chrome.debugger Runtime.evaluate and return its JSON value.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional tab ID." },
        expression: { type: "string", description: "JavaScript expression to run." },
        awaitPromise: { type: "boolean", description: "Await returned Promise (default true)." },
      },
      required: ["expression"],
      additionalProperties: false,
    },
  },
  {
    name: "browser_screenshot",
    description: "Capture a PNG screenshot of the tab and save it to disk without stealing tab focus unless activate=true.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional tab ID." },
        outputPath: { type: "string", description: "Optional destination PNG path." },
        mode: { type: "string", enum: ["tab", "cdp"], description: "Capture mode: 'tab' (active tab, no banner) or 'cdp' (background capture / fullPage)." },
        fullPage: { type: "boolean", description: "Capture beyond viewport when mode='cdp'." },
        activate: { type: "boolean", description: "Switch to the tab before capture when mode='tab' (default false; background tabs silently use cdp)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_detach",
    description: "Detach chrome.debugger from a tab (or all tabs) so Chrome hides the yellow 'started debugging this browser' banner.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional tab ID; omit to detach all tabs." },
      },
      additionalProperties: false,
    },
  },
];

function getBridgeFile() {
  const stateDir = process.env.AGY_BROWSER_STATE_DIR || DEFAULT_STATE_DIR;
  return path.join(stateDir, "bridge.json");
}

function readBridgeInfo() {
  const file = getBridgeFile();
  if (!fs.existsSync(file)) {
    throw new Error(
      `Agy Browser Bridge is not connected (missing ${file}). Make sure Chrome is running with the Agy Browser Bridge extension loaded and enabled.`
    );
  }
  const info = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!info.port || !info.token) {
    throw new Error(`Invalid bridge state file: ${file}`);
  }
  return info;
}

function postBridge(info, pathname, payload, timeoutMs = 35000) {
  return new Promise((resolve, reject) => {
    const body = payload ? JSON.stringify(payload) : null;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: info.port,
        path: pathname,
        method: body ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${info.token}`,
          ...(body
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(body),
              }
            : {}),
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            const parsed = JSON.parse(text);
            if (res.statusCode >= 400 || parsed.ok === false) {
              reject(new Error(parsed.error || `Bridge HTTP ${res.statusCode}`));
              return;
            }
            resolve(parsed);
          } catch (err) {
            reject(new Error(`Invalid JSON from bridge: ${err.message}`));
          }
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("Bridge request timed out.")));
    req.on("error", (err) => reject(new Error(`Cannot reach Agy Browser Bridge at 127.0.0.1:${info.port}: ${err.message}`)));
    if (body) req.write(body);
    req.end();
  });
}

async function handleToolCall(name, args = {}) {
  if (!name.startsWith("browser_")) {
    throw new Error(`Unknown tool: ${name}`);
  }
  const action = name.slice("browser_".length);
  const info = readBridgeInfo();
  const response = await postBridge(info, "/command", { action, params: args });
  const result = response.result;

  if (action === "screenshot" && result?.base64) {
    const stateDir = process.env.AGY_BROWSER_STATE_DIR || DEFAULT_STATE_DIR;
    const destDir = path.join(stateDir, "screenshots");
    fs.mkdirSync(destDir, { recursive: true });
    const outPath = args.outputPath
      ? path.resolve(args.outputPath)
      : path.join(destDir, `screenshot-${Date.now()}.png`);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const buf = Buffer.from(result.base64, "base64");
    fs.writeFileSync(outPath, buf);
    return {
      savedPath: outPath,
      bytes: buf.length,
      mode: result.mode,
      tab: result.tab,
    };
  }

  return result;
}

function sendJsonRpc(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

export async function handleRpcMessage(msg) {
  if (!msg || typeof msg !== "object") return null;
  const { id, method, params } = msg;

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return null;
  }

  if (method === "initialize") {
    const protocolVersion = params?.protocolVersion || "2024-11-05";
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      },
    };
  }

  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
  }

  if (method === "tools/call") {
    try {
      const data = await handleToolCall(params?.name || "", params?.arguments || {});
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: err?.message || String(err) }],
        },
      };
    }
  }

  if (typeof id === "undefined") return null;
  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      sendJsonRpc({ jsonrpc: "2.0", id: null, error: { code: -32700, message: `Parse error: ${err.message}` } });
      return;
    }
    const resp = await handleRpcMessage(parsed);
    if (resp) sendJsonRpc(resp);
  });
}

export { TOOLS, readBridgeInfo, postBridge, SCREENSHOT_DIR };
