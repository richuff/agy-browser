const HOST_NAME = "com.richuff.agy_browser";
const KEEPALIVE_ALARM = "agy-browser-keepalive";
const DEBUGGER_VERSION = "1.3";
const MAX_LOGS = 20;

let nativePort = null;
let reconnectTimer = null;
let reconnectDelayMs = 1000;
let bridgeMeta = { port: null, connectedAt: null, lastError: null };
let controlEnabled = true;
const attachedTabs = new Set();
const actionLogs = [];

chrome.storage.local.get({ controlEnabled: true }, (data) => {
  controlEnabled = Boolean(data.controlEnabled);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.controlEnabled) {
    controlEnabled = Boolean(changes.controlEnabled.newValue);
  }
});

chrome.debugger.onDetach.addListener((source) => {
  if (source && typeof source.tabId === "number") {
    attachedTabs.delete(source.tabId);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  attachedTabs.delete(tabId);
});

function addLog(action, ok, detail) {
  actionLogs.unshift({
    time: new Date().toLocaleTimeString(),
    action,
    ok,
    detail: detail ? String(detail).slice(0, 120) : "",
  });
  if (actionLogs.length > MAX_LOGS) actionLogs.length = MAX_LOGS;
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  const delay = reconnectDelayMs;
  reconnectDelayMs = Math.min(reconnectDelayMs * 2, 15000);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectNative();
  }, delay);
}

function sendNative(msg) {
  if (!nativePort) return false;
  try {
    nativePort.postMessage(msg);
    return true;
  } catch (err) {
    bridgeMeta.lastError = err?.message || String(err);
    return false;
  }
}

function connectNative() {
  if (nativePort) return;
  try {
    const port = chrome.runtime.connectNative(HOST_NAME);
    nativePort = port;
    bridgeMeta.lastError = null;
    bridgeMeta.connectedAt = Date.now();
    reconnectDelayMs = 1000;

    port.onMessage.addListener((message) => {
      void handleNativeMessage(message);
    });

    port.onDisconnect.addListener(() => {
      const err = chrome.runtime.lastError?.message || "disconnected";
      if (nativePort === port) {
        nativePort = null;
      }
      bridgeMeta.port = null;
      bridgeMeta.lastError = err;
      addLog("disconnect", false, err);
      scheduleReconnect();
    });

    port.postMessage({
      type: "hello",
      extensionId: chrome.runtime.id,
      version: chrome.runtime.getManifest().version,
      controlEnabled,
    });
    addLog("connect", true, `Connected to ${HOST_NAME}`);
  } catch (err) {
    nativePort = null;
    bridgeMeta.lastError = err?.message || String(err);
    addLog("connect", false, bridgeMeta.lastError);
    scheduleReconnect();
  }
}

chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM && !nativePort) {
    connectNative();
  }
});

chrome.runtime.onStartup.addListener(() => connectNative());
chrome.runtime.onInstalled.addListener(() => connectNative());
connectNative();

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "popup:getState") {
    sendResponse({
      connected: Boolean(nativePort),
      extensionId: chrome.runtime.id,
      hostName: HOST_NAME,
      controlEnabled,
      bridgePort: bridgeMeta.port,
      connectedAt: bridgeMeta.connectedAt,
      lastError: bridgeMeta.lastError,
      attachedTabs: Array.from(attachedTabs),
      logs: actionLogs.slice(0, 10),
    });
    return true;
  }
  if (msg?.type === "popup:reconnect") {
    if (nativePort) {
      try {
        nativePort.disconnect();
      } catch {}
      nativePort = null;
    }
    reconnectDelayMs = 1000;
    connectNative();
    setTimeout(() => {
      sendResponse({ connected: Boolean(nativePort), lastError: bridgeMeta.lastError });
    }, 300);
    return true;
  }
  if (msg?.type === "popup:setEnabled") {
    controlEnabled = Boolean(msg.enabled);
    chrome.storage.local.set({ controlEnabled });
    addLog("toggle", true, controlEnabled ? "AI control enabled" : "AI control paused");
    sendResponse({ controlEnabled });
    return true;
  }
  if (msg?.type === "popup:detachAll") {
    void detachAllTabs().then((count) => sendResponse({ detached: count }));
    return true;
  }
  return false;
});

async function handleNativeMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "ready") {
    bridgeMeta.port = msg.port ?? null;
    return;
  }
  if (msg.type !== "request" || !msg.id) return;

  const { id, action, params = {} } = msg;
  if (action !== "status" && !controlEnabled) {
    addLog(action, false, "paused by user");
    sendNative({
      type: "response",
      id,
      ok: false,
      error: "AI browser control is currently paused in the Agy Browser Bridge extension popup.",
    });
    return;
  }

  try {
    const result = await dispatchAction(action, params);
    addLog(action, true, params.url || params.ref || params.selector || "");
    sendNative({ type: "response", id, ok: true, result });
  } catch (err) {
    const errorMsg = err?.message || String(err);
    addLog(action, false, errorMsg);
    sendNative({ type: "response", id, ok: false, error: errorMsg });
  }
}

async function resolveTab(tabId) {
  if (typeof tabId === "number") {
    return await chrome.tabs.get(tabId);
  }
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (active) return active;
  const [fallback] = await chrome.tabs.query({ active: true });
  if (fallback) return fallback;
  throw new Error("No active browser tab found.");
}

async function waitForTabComplete(tabId, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete") return tab;
    await new Promise((r) => setTimeout(r, 200));
  }
  return await chrome.tabs.get(tabId);
}

async function ensureDebugger(tabId) {
  if (attachedTabs.has(tabId)) return;
  try {
    await chrome.debugger.attach({ tabId }, DEBUGGER_VERSION);
    attachedTabs.add(tabId);
  } catch (err) {
    const msg = err?.message || String(err);
    if (msg.includes("Already attached")) {
      attachedTabs.add(tabId);
      return;
    }
    throw new Error(`Failed to attach debugger to tab ${tabId}: ${msg}`);
  }
}

async function sendCdp(tabId, method, commandParams = {}) {
  await ensureDebugger(tabId);
  return await chrome.debugger.sendCommand({ tabId }, method, commandParams);
}

async function detachAllTabs() {
  const ids = Array.from(attachedTabs);
  let detached = 0;
  for (const tabId of ids) {
    try {
      await chrome.debugger.detach({ tabId });
      detached++;
    } catch {}
    attachedTabs.delete(tabId);
  }
  return detached;
}

function summarizeTab(tab) {
  return {
    id: tab.id,
    windowId: tab.windowId,
    index: tab.index,
    title: tab.title || "",
    url: tab.url || "",
    active: Boolean(tab.active),
    status: tab.status || "",
  };
}

function normalizeKey(key) {
  const map = {
    Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
    Tab: { key: "Tab", code: "Tab", keyCode: 9 },
    Escape: { key: "Escape", code: "Escape", keyCode: 27 },
    Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
    Delete: { key: "Delete", code: "Delete", keyCode: 46 },
    Space: { key: " ", code: "Space", keyCode: 32, text: " " },
    ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
    ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
    ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
    ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
    Home: { key: "Home", code: "Home", keyCode: 36 },
    End: { key: "End", code: "End", keyCode: 35 },
    PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
    PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  };
  if (map[key]) return map[key];
  const ch = String(key || "");
  return {
    key: ch,
    code: ch.length === 1 && /[a-z]/i.test(ch) ? `Key${ch.toUpperCase()}` : ch,
    keyCode: ch.length === 1 ? ch.toUpperCase().charCodeAt(0) : 0,
    text: ch.length === 1 ? ch : undefined,
  };
}

async function execInTab(tabId, func, args = []) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func,
    args,
  });
  if (!results || !results.length) {
    throw new Error("Script execution returned no result.");
  }
  return results[0].result;
}

async function dispatchAction(action, params) {
  switch (action) {
    case "status": {
      let activeTab = null;
      try {
        activeTab = summarizeTab(await resolveTab());
      } catch {}
      return {
        connected: Boolean(nativePort),
        controlEnabled,
        extensionId: chrome.runtime.id,
        version: chrome.runtime.getManifest().version,
        bridgePort: bridgeMeta.port,
        attachedTabs: Array.from(attachedTabs),
        activeTab,
      };
    }

    case "list_tabs": {
      const tabs = await chrome.tabs.query({});
      return { tabs: tabs.map(summarizeTab) };
    }

    case "new_tab": {
      const url = params.url || "about:blank";
      const tab = await chrome.tabs.create({ url, active: params.active !== false });
      if (params.waitForLoad && url !== "about:blank") {
        return { tab: summarizeTab(await waitForTabComplete(tab.id, params.timeoutMs || 15000)) };
      }
      return { tab: summarizeTab(tab) };
    }

    case "navigate": {
      const tab = await resolveTab(params.tabId);
      if (!params.url) throw new Error("Missing required parameter: url");
      await chrome.tabs.update(tab.id, { url: params.url });
      if (params.waitForLoad !== false) {
        const loaded = await waitForTabComplete(tab.id, params.timeoutMs || 15000);
        return { tab: summarizeTab(loaded) };
      }
      return { tab: summarizeTab(await chrome.tabs.get(tab.id)) };
    }

    case "switch_tab": {
      if (typeof params.tabId !== "number") throw new Error("Missing required parameter: tabId");
      const tab = await chrome.tabs.update(params.tabId, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
      return { tab: summarizeTab(tab) };
    }

    case "close_tab": {
      const tab = await resolveTab(params.tabId);
      await chrome.tabs.remove(tab.id);
      attachedTabs.delete(tab.id);
      return { closedTabId: tab.id };
    }

    case "snapshot": {
      const tab = await resolveTab(params.tabId);
      const maxElements = Math.min(Math.max(Number(params.maxElements) || 120, 10), 400);
      const maxTextChars = Math.min(Math.max(Number(params.maxTextChars) || 4000, 200), 20000);
      const snap = await execInTab(
        tab.id,
        (limit, textLimit) => {
          const isVisible = (el) => {
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return false;
            const style = window.getComputedStyle(el);
            return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
          };
          const selector = [
            "a[href]",
            "button",
            "input",
            "textarea",
            "select",
            "[role='button']",
            "[role='link']",
            "[role='tab']",
            "[role='menuitem']",
            "[role='checkbox']",
            "[role='switch']",
            "[contenteditable='true']",
          ].join(",");
          const nodes = Array.from(document.querySelectorAll(selector)).filter(isVisible);
          const elements = [];
          let idx = 1;
          for (const el of nodes) {
            if (elements.length >= limit) break;
            const ref = `e${idx++}`;
            el.setAttribute("data-agy-ref", ref);
            const rect = el.getBoundingClientRect();
            const label = (
              el.getAttribute("aria-label") ||
              el.getAttribute("placeholder") ||
              el.getAttribute("title") ||
              el.innerText ||
              el.value ||
              ""
            )
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 100);
            elements.push({
              ref,
              tag: el.tagName.toLowerCase(),
              type: el.getAttribute("type") || undefined,
              role: el.getAttribute("role") || undefined,
              label,
              href: el.tagName === "A" ? (el.getAttribute("href") || "").slice(0, 160) : undefined,
              checked: typeof el.checked === "boolean" ? el.checked : undefined,
              rect: {
                x: Math.round(rect.left + rect.width / 2),
                y: Math.round(rect.top + rect.height / 2),
                w: Math.round(rect.width),
                h: Math.round(rect.height),
              },
            });
          }
          const bodyText = (document.body?.innerText || "").replace(/\n{3,}/g, "\n\n").trim();
          return {
            title: document.title,
            url: location.href,
            viewport: { width: window.innerWidth, height: window.innerHeight, scrollY: Math.round(window.scrollY) },
            elementCount: elements.length,
            totalMatched: nodes.length,
            elements,
            textPreview: bodyText.slice(0, textLimit),
            textTruncated: bodyText.length > textLimit,
          };
        },
        [maxElements, maxTextChars]
      );
      return { tab: summarizeTab(tab), ...snap };
    }

    case "get_text": {
      const tab = await resolveTab(params.tabId);
      const maxChars = Math.min(Math.max(Number(params.maxChars) || 12000, 200), 50000);
      const res = await execInTab(
        tab.id,
        (selector, limit) => {
          const root = selector ? document.querySelector(selector) : document.body;
          if (!root) return { found: false, text: "" };
          const text = (root.innerText || root.textContent || "").replace(/\n{3,}/g, "\n\n").trim();
          return {
            found: true,
            title: document.title,
            url: location.href,
            length: text.length,
            truncated: text.length > limit,
            text: text.slice(0, limit),
          };
        },
        [params.selector || null, maxChars]
      );
      if (!res.found) throw new Error(`Selector not found: ${params.selector}`);
      return res;
    }

    case "click": {
      const tab = await resolveTab(params.tabId);
      const mode = params.mode || "dom";

      if (mode === "cdp" && typeof params.x === "number" && typeof params.y === "number") {
        await sendCdp(tab.id, "Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: params.x,
          y: params.y,
          button: "left",
          clickCount: 1,
        });
        await sendCdp(tab.id, "Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: params.x,
          y: params.y,
          button: "left",
          clickCount: 1,
        });
        return { clicked: true, mode: "cdp", x: params.x, y: params.y };
      }

      if (!params.ref && !params.selector && !(typeof params.x === "number" && typeof params.y === "number")) {
        throw new Error("Provide ref, selector, or x/y coordinates.");
      }

      const targetInfo = await execInTab(
        tab.id,
        (ref, selector, x, y, shouldClick) => {
          let el = null;
          if (ref) el = document.querySelector(`[data-agy-ref="${CSS.escape(ref)}"]`);
          else if (selector) el = document.querySelector(selector);
          else el = document.elementFromPoint(x, y);
          if (!el) return { found: false };
          el.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
          const rect = el.getBoundingClientRect();
          if (shouldClick) {
            el.focus?.();
            el.click();
          }
          return {
            found: true,
            tag: el.tagName.toLowerCase(),
            label: (el.getAttribute("aria-label") || el.innerText || "").trim().slice(0, 80),
            x: Math.round(rect.left + rect.width / 2),
            y: Math.round(rect.top + rect.height / 2),
          };
        },
        [params.ref || null, params.selector || null, params.x ?? null, params.y ?? null, mode !== "cdp"]
      );

      if (!targetInfo.found) {
        throw new Error(`Target not found (ref=${params.ref || ""}, selector=${params.selector || ""}).`);
      }

      if (mode === "cdp") {
        await sendCdp(tab.id, "Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: targetInfo.x,
          y: targetInfo.y,
          button: "left",
          clickCount: 1,
        });
        await sendCdp(tab.id, "Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: targetInfo.x,
          y: targetInfo.y,
          button: "left",
          clickCount: 1,
        });
      }
      return { clicked: true, mode, ...targetInfo };
    }

    case "type": {
      const tab = await resolveTab(params.tabId);
      if (typeof params.text !== "string") throw new Error("Missing required parameter: text");
      const mode = params.mode || "dom";
      const clear = params.clear !== false;
      const submit = Boolean(params.submit);

      const focusRes = await execInTab(
        tab.id,
        (ref, selector, text, shouldClear, useDomWrite, shouldSubmit) => {
          let el = null;
          if (ref) el = document.querySelector(`[data-agy-ref="${CSS.escape(ref)}"]`);
          else if (selector) el = document.querySelector(selector);
          else el = document.activeElement;
          if (!el) return { found: false };
          el.scrollIntoView({ behavior: "instant", block: "center" });
          el.focus?.();

          if (shouldClear) {
            if ("value" in el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) {
              const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
              setter ? setter.call(el, "") : (el.value = "");
              el.dispatchEvent(new Event("input", { bubbles: true }));
            } else if (el.isContentEditable) {
              el.textContent = "";
            }
          }

          if (useDomWrite) {
            if ("value" in el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) {
              const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
              const nextVal = shouldClear ? text : `${el.value}${text}`;
              setter ? setter.call(el, nextVal) : (el.value = nextVal);
              el.dispatchEvent(new Event("input", { bubbles: true }));
              el.dispatchEvent(new Event("change", { bubbles: true }));
            } else if (el.isContentEditable) {
              el.textContent = shouldClear ? text : `${el.textContent}${text}`;
              el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
            }
            if (shouldSubmit) {
              const form = el.closest?.("form");
              if (form) form.requestSubmit ? form.requestSubmit() : form.submit();
              else el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
            }
          }
          return { found: true, tag: el.tagName.toLowerCase() };
        },
        [params.ref || null, params.selector || null, params.text, clear, mode !== "cdp", submit]
      );

      if (!focusRes.found) {
        throw new Error(`Input target not found (ref=${params.ref || ""}, selector=${params.selector || ""}).`);
      }

      if (mode === "cdp") {
        await sendCdp(tab.id, "Input.insertText", { text: params.text });
        if (submit) {
          await sendCdp(tab.id, "Input.dispatchKeyEvent", {
            type: "keyDown",
            key: "Enter",
            code: "Enter",
            windowsVirtualKeyCode: 13,
            text: "\r",
          });
          await sendCdp(tab.id, "Input.dispatchKeyEvent", {
            type: "keyUp",
            key: "Enter",
            code: "Enter",
            windowsVirtualKeyCode: 13,
          });
        }
      }
      return { typed: true, mode, length: params.text.length, submit, tag: focusRes.tag };
    }

    case "press_key": {
      const tab = await resolveTab(params.tabId);
      if (!params.key) throw new Error("Missing required parameter: key");
      const info = normalizeKey(params.key);
      await sendCdp(tab.id, "Input.dispatchKeyEvent", {
        type: "keyDown",
        key: info.key,
        code: info.code,
        windowsVirtualKeyCode: info.keyCode,
        nativeVirtualKeyCode: info.keyCode,
        text: info.text,
      });
      await sendCdp(tab.id, "Input.dispatchKeyEvent", {
        type: "keyUp",
        key: info.key,
        code: info.code,
        windowsVirtualKeyCode: info.keyCode,
        nativeVirtualKeyCode: info.keyCode,
      });
      return { pressed: true, key: params.key };
    }

    case "scroll": {
      const tab = await resolveTab(params.tabId);
      const amount = Number(params.amount) || 600;
      const direction = params.direction || "down";
      const res = await execInTab(
        tab.id,
        (dir, px, ref, selector) => {
          if (ref || selector) {
            const el = ref
              ? document.querySelector(`[data-agy-ref="${CSS.escape(ref)}"]`)
              : document.querySelector(selector);
            if (!el) return { found: false };
            el.scrollIntoView({ behavior: "instant", block: "center" });
            return { found: true, scrollY: Math.round(window.scrollY) };
          }
          if (dir === "top") window.scrollTo(0, 0);
          else if (dir === "bottom") window.scrollTo(0, document.documentElement.scrollHeight);
          else if (dir === "up") window.scrollBy(0, -px);
          else window.scrollBy(0, px);
          return {
            found: true,
            scrollY: Math.round(window.scrollY),
            scrollHeight: document.documentElement.scrollHeight,
          };
        },
        [direction, amount, params.ref || null, params.selector || null]
      );
      if (!res.found) throw new Error("Scroll target not found.");
      return res;
    }

    case "eval": {
      const tab = await resolveTab(params.tabId);
      if (!params.expression) throw new Error("Missing required parameter: expression");
      const res = await sendCdp(tab.id, "Runtime.evaluate", {
        expression: params.expression,
        awaitPromise: params.awaitPromise !== false,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || "JS evaluation error";
        throw new Error(msg);
      }
      return { value: res.result?.value, type: res.result?.type };
    }

    case "screenshot": {
      const tab = await resolveTab(params.tabId);
      const mode = params.mode || "tab";
      if (mode === "cdp") {
        const shot = await sendCdp(tab.id, "Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: Boolean(params.fullPage),
        });
        return { tab: summarizeTab(tab), mode: "cdp", mimeType: "image/png", base64: shot.data };
      }
      await chrome.tabs.update(tab.id, { active: true });
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
      const base64 = dataUrl.replace(/^data:image\/png;base64,/, "");
      return { tab: summarizeTab(tab), mode: "tab", mimeType: "image/png", base64 };
    }

    case "detach": {
      if (typeof params.tabId === "number") {
        try {
          await chrome.debugger.detach({ tabId: params.tabId });
        } catch {}
        attachedTabs.delete(params.tabId);
        return { detached: 1, tabId: params.tabId };
      }
      const count = await detachAllTabs();
      return { detached: count };
    }

    default:
      throw new Error(`Unknown browser action: ${action}`);
  }
}
