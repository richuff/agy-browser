import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const DEFAULT_STATE_DIR = path.join(os.homedir(), ".gemini", "agy-browser");
const REQUEST_TIMEOUT_MS = 30000;
const MAX_FRAME_BYTES = 20 * 1024 * 1024;

export function encodeNativeFrame(obj) {
  const payload = Buffer.from(JSON.stringify(obj), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length, 0);
  return Buffer.concat([header, payload]);
}

export function createFrameDecoder(onMessage, onError) {
  let buffer = Buffer.alloc(0);
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (length > MAX_FRAME_BYTES) {
        onError?.(new Error(`Native message frame too large: ${length} bytes`));
        buffer = Buffer.alloc(0);
        return;
      }
      if (buffer.length < 4 + length) return;
      const body = buffer.subarray(4, 4 + length).toString("utf8");
      buffer = buffer.subarray(4 + length);
      try {
        onMessage(JSON.parse(body));
      } catch (err) {
        onError?.(new Error(`Failed to parse native JSON frame: ${err.message}`));
      }
    }
  };
}

function safeTokenEqual(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isProcessAlive(pid) {
  if (typeof pid !== "number" || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

export function startNativeHost({
  input = process.stdin,
  output = process.stdout,
  stateDir = process.env.AGY_BROWSER_STATE_DIR || DEFAULT_STATE_DIR,
  port = 0,
  token = crypto.randomBytes(32).toString("hex"),
  log = (msg) => {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      fs.appendFileSync(path.join(stateDir, "host.log"), `[${new Date().toISOString()}] ${msg}\n`);
    } catch {}
  },
} = {}) {
  const bridgeFile = path.join(stateDir, "bridge.json");
  const pending = new Map();
  let extensionInfo = null;
  let server = null;
  let closed = false;
  let actualPort = null;
  let bridgeWatchTimer = null;

  const writeBridgeRecord = () => {
    if (closed || !actualPort) return;
    writeJsonAtomic(bridgeFile, {
      port: actualPort,
      token,
      pid: process.pid,
      startedAt: Date.now(),
    });
  };

  const ensureBridgeRegistered = () => {
    if (closed || !actualPort) return;
    try {
      if (!fs.existsSync(bridgeFile)) {
        writeBridgeRecord();
        log(`Restored missing bridge.json on 127.0.0.1:${actualPort}`);
        return;
      }
      const current = JSON.parse(fs.readFileSync(bridgeFile, "utf8"));
      if (current.pid === process.pid && current.token === token) return;
      if (!isProcessAlive(current.pid)) {
        writeBridgeRecord();
        log(`Reclaimed stale bridge.json from dead pid ${current.pid} -> 127.0.0.1:${actualPort}`);
      }
    } catch {
      try {
        writeBridgeRecord();
        log(`Rewrote unreadable bridge.json on 127.0.0.1:${actualPort}`);
      } catch {}
    }
  };

  const sendToExtension = (msg) => {
    if (closed) return false;
    output.write(encodeNativeFrame(msg));
    return true;
  };

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (bridgeWatchTimer) {
      clearInterval(bridgeWatchTimer);
      bridgeWatchTimer = null;
    }
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error("Native Messaging host disconnected."));
      pending.delete(id);
    }
    try {
      if (fs.existsSync(bridgeFile)) {
        const current = JSON.parse(fs.readFileSync(bridgeFile, "utf8"));
        if (current.pid === process.pid && current.token === token) {
          fs.unlinkSync(bridgeFile);
        }
      }
    } catch {}
    server?.close();
    log("Host shut down.");
  };

  const handleExtensionMessage = (msg) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "ping") {
      ensureBridgeRegistered();
      return;
    }
    if (msg.type === "hello") {
      extensionInfo = {
        extensionId: msg.extensionId || null,
        version: msg.version || null,
        controlEnabled: Boolean(msg.controlEnabled),
        connectedAt: Date.now(),
      };
      ensureBridgeRegistered();
      log(`Extension connected: ${extensionInfo.extensionId} v${extensionInfo.version}`);
      return;
    }
    if (msg.type === "response" && msg.id) {
      const entry = pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(msg.id);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(msg.error || "Extension action failed."));
    }
  };

  const callExtension = (action, params = {}, timeoutMs = REQUEST_TIMEOUT_MS) => {
    return new Promise((resolve, reject) => {
      if (closed) {
        reject(new Error("Native host is closed."));
        return;
      }
      const id = crypto.randomUUID();
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out waiting for Chrome extension response (${action}).`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      sendToExtension({ type: "request", id, action, params });
    });
  };

  server = http.createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    const authHeader = req.headers.authorization || "";
    const provided = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (!safeTokenEqual(provided, token)) {
      res.writeHead(401);
      res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
      return;
    }

    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, pid: process.pid, extension: extensionInfo }));
      return;
    }

    if (req.method === "POST" && req.url === "/command") {
      const chunks = [];
      let total = 0;
      for await (const chunk of req) {
        total += chunk.length;
        if (total > 4 * 1024 * 1024) {
          res.writeHead(413);
          res.end(JSON.stringify({ ok: false, error: "Payload too large" }));
          return;
        }
        chunks.push(chunk);
      }
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!body || typeof body.action !== "string") {
          res.writeHead(400);
          res.end(JSON.stringify({ ok: false, error: "Missing action field" }));
          return;
        }
        const timeoutMs = Number(body.timeoutMs) || REQUEST_TIMEOUT_MS;
        const result = await callExtension(body.action, body.params || {}, timeoutMs);
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, result }));
      } catch (err) {
        res.writeHead(500);
        res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
      }
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ ok: false, error: "Not found" }));
  });

  const decoder = createFrameDecoder(handleExtensionMessage, (err) => log(`Decoder error: ${err.message}`));
  input.on("data", decoder);
  input.on("end", cleanup);
  input.on("error", (err) => {
    log(`stdin error: ${err.message}`);
    cleanup();
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      actualPort = addr.port;
      writeBridgeRecord();
      bridgeWatchTimer = setInterval(ensureBridgeRegistered, 15000);
      bridgeWatchTimer.unref?.();
      sendToExtension({ type: "ready", port: actualPort });
      log(`Bridge listening on 127.0.0.1:${actualPort}`);
      resolve({ port: actualPort, token, bridgeFile, close: cleanup });
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  process.on("SIGINT", () => process.exit(0));
  process.on("SIGTERM", () => process.exit(0));
  startNativeHost().catch((err) => {
    process.stderr.write(`agy-browser native host failed: ${err.message}\n`);
    process.exit(1);
  });
}
