import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { PassThrough } from "node:stream";
import { encodeNativeFrame, createFrameDecoder, startNativeHost } from "../host/native-host.mjs";
import { handleRpcMessage } from "../mcp-server.mjs";

test("native frame encoder/decoder handles chunked and multi-frame streams", () => {
  const received = [];
  const errors = [];
  const decode = createFrameDecoder(
    (msg) => received.push(msg),
    (err) => errors.push(err)
  );

  const f1 = encodeNativeFrame({ type: "hello", ok: true });
  const f2 = encodeNativeFrame({ type: "request", id: "123", text: "你好世界" });
  const combined = Buffer.concat([f1, f2]);

  // Feed byte-by-byte / irregular slices
  decode(combined.subarray(0, 2));
  decode(combined.subarray(2, 11));
  decode(combined.subarray(11, f1.length + 5));
  decode(combined.subarray(f1.length + 5));

  assert.equal(errors.length, 0);
  assert.equal(received.length, 2);
  assert.deepEqual(received[0], { type: "hello", ok: true });
  assert.deepEqual(received[1], { type: "request", id: "123", text: "你好世界" });
});

test("end-to-end Native Host + Bearer Auth + MCP Server stdio flow", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-browser-test-"));
  const prevStateDir = process.env.AGY_BROWSER_STATE_DIR;
  process.env.AGY_BROWSER_STATE_DIR = tmpDir;

  const hostIn = new PassThrough();
  const hostOut = new PassThrough();
  const fakePng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]).toString("base64");

  const host = await startNativeHost({
    input: hostIn,
    output: hostOut,
    stateDir: tmpDir,
    log: () => {},
  });

  const extMessages = [];
  const decodeHostOut = createFrameDecoder((msg) => {
    extMessages.push(msg);
    if (msg.type === "request") {
      if (msg.action === "status") {
        hostIn.write(
          encodeNativeFrame({
            type: "response",
            id: msg.id,
            ok: true,
            result: { connected: true, controlEnabled: true, activeTab: { id: 1, title: "Test", url: "https://example.com" } },
          })
        );
      } else if (msg.action === "screenshot") {
        hostIn.write(
          encodeNativeFrame({
            type: "response",
            id: msg.id,
            ok: true,
            result: { mode: "tab", mimeType: "image/png", base64: fakePng, tab: { id: 1, title: "Test" } },
          })
        );
      } else {
        hostIn.write(
          encodeNativeFrame({
            type: "response",
            id: msg.id,
            ok: true,
            result: { echoedAction: msg.action, params: msg.params },
          })
        );
      }
    }
  });
  hostOut.on("data", decodeHostOut);

  // Send extension hello
  hostIn.write(encodeNativeFrame({ type: "hello", extensionId: "test-ext", version: "1.0.0", controlEnabled: true }));

  try {
    // 1. Verify unauthorized HTTP access is rejected
    const unauthRes = await fetch(`http://127.0.0.1:${host.port}/health`);
    assert.equal(unauthRes.status, 401);

    // 2. MCP initialize & tools/list
    const initResp = await handleRpcMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } });
    assert.equal(initResp.result.serverInfo.name, "agy-browser");

    const listResp = await handleRpcMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.ok(listResp.result.tools.length >= 14);

    // 3. MCP tools/call -> browser_status
    const statusResp = await handleRpcMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "browser_status", arguments: {} },
    });
    assert.ok(!statusResp.result.isError);
    const statusData = JSON.parse(statusResp.result.content[0].text);
    assert.equal(statusData.connected, true);
    assert.equal(statusData.activeTab.url, "https://example.com");

    // 4. MCP tools/call -> browser_click
    const clickResp = await handleRpcMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "browser_click", arguments: { ref: "e2", mode: "dom" } },
    });
    const clickData = JSON.parse(clickResp.result.content[0].text);
    assert.equal(clickData.echoedAction, "click");
    assert.equal(clickData.params.ref, "e2");

    // 5. MCP tools/call -> browser_screenshot saves PNG file instead of raw base64
    const shotOut = path.join(tmpDir, "shot.png");
    const shotResp = await handleRpcMessage({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "browser_screenshot", arguments: { outputPath: shotOut } },
    });
    const shotData = JSON.parse(shotResp.result.content[0].text);
    assert.equal(shotData.savedPath, shotOut);
    assert.ok(fs.existsSync(shotOut));
    assert.equal(fs.readFileSync(shotOut).toString("base64"), fakePng);
  } finally {
    host.close();
    if (prevStateDir === undefined) delete process.env.AGY_BROWSER_STATE_DIR;
    else process.env.AGY_BROWSER_STATE_DIR = prevStateDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
