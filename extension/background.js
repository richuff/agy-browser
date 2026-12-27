const HOST_NAME = "com.richuff.agy_browser";
const KEEPALIVE_ALARM = "agy-browser-keepalive";
const DEBUGGER_VERSION = "1.3";
const MAX_LOGS = 20;

let nativePort = null;
let reconnectTimer = null;
let reconnectDelayMs = 1000;
let bridgeMeta = { port: null, connectedAt: null, lastError: null };
const TAB_GROUP_TITLE = "Agy";
const TAB_GROUP_COLOR = "blue";

let controlEnabled = true;
let showCursor = true;
let useTabGroup = true;
const attachedTabs = new Set();
const agyGroupByWindow = new Map();
const actionLogs = [];

chrome.storage.local.get({ controlEnabled: true, showCursor: true, useTabGroup: true }, (data) => {
  controlEnabled = Boolean(data.controlEnabled);
  showCursor = Boolean(data.showCursor);
  useTabGroup = Boolean(data.useTabGroup);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.controlEnabled) {
    controlEnabled = Boolean(changes.controlEnabled.newValue);
  }
  if (area === "local" && changes.showCursor) {
    showCursor = Boolean(changes.showCursor.newValue);
  }
  if (area === "local" && changes.useTabGroup) {
    useTabGroup = Boolean(changes.useTabGroup.newValue);
  }
});

if (chrome.tabGroups?.onRemoved) {
  chrome.tabGroups.onRemoved.addListener((group) => {
    for (const [winId, gid] of agyGroupByWindow.entries()) {
      if (gid === group.id) agyGroupByWindow.delete(winId);
    }
  });
}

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
  if (alarm.name === KEEPALIVE_ALARM) {
    if (!nativePort) connectNative();
    else sendNative({ type: "ping" });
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
      showCursor,
      useTabGroup,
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
  if (msg?.type === "popup:setCursor") {
    showCursor = Boolean(msg.enabled);
    chrome.storage.local.set({ showCursor });
    addLog("cursor", true, showCursor ? "Virtual cursor on" : "Virtual cursor off");
    if (!showCursor) {
      void clearCursorAllTabs();
    }
    sendResponse({ showCursor });
    return true;
  }
  if (msg?.type === "popup:setTabGroup") {
    useTabGroup = Boolean(msg.enabled);
    chrome.storage.local.set({ useTabGroup });
    addLog("tabGroup", true, useTabGroup ? "Tab group on" : "Tab group off");
    sendResponse({ useTabGroup });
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
    groupId: typeof tab.groupId === "number" && tab.groupId >= 0 ? tab.groupId : undefined,
    title: tab.title || "",
    url: tab.url || "",
    active: Boolean(tab.active),
    status: tab.status || "",
  };
}

async function ensureTabInGroup(tab) {
  if (!chrome.tabs?.group || !chrome.tabGroups?.update) return tab;
  try {
    let groupId = agyGroupByWindow.get(tab.windowId);
    if (typeof groupId === "number") {
      try {
        const existing = await chrome.tabGroups.get(groupId);
        if (existing.windowId !== tab.windowId) {
          agyGroupByWindow.delete(tab.windowId);
          groupId = undefined;
        }
      } catch {
        agyGroupByWindow.delete(tab.windowId);
        groupId = undefined;
      }
    }
    if (typeof groupId !== "number" && chrome.tabGroups.query) {
      const groups = await chrome.tabGroups.query({ windowId: tab.windowId, title: TAB_GROUP_TITLE });
      if (groups.length > 0) {
        groupId = groups[0].id;
        agyGroupByWindow.set(tab.windowId, groupId);
      }
    }
    if (typeof groupId === "number") {
      await chrome.tabs.group({ groupId, tabIds: [tab.id] });
    } else {
      groupId = await chrome.tabs.group({ tabIds: [tab.id] });
      await chrome.tabGroups.update(groupId, {
        title: TAB_GROUP_TITLE,
        color: TAB_GROUP_COLOR,
        collapsed: false,
      });
      agyGroupByWindow.set(tab.windowId, groupId);
    }
    return await chrome.tabs.get(tab.id);
  } catch {
    return tab;
  }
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function clearCursorAllTabs() {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url || /^(chrome|edge|chrome-extension|about):/i.test(tab.url)) continue;
      chrome.scripting
        .executeScript({
          target: { tabId: tab.id },
          func: () => {
            clearTimeout(window.__agyCursorTimer);
            cancelAnimationFrame(window.__agyCursorRaf);
            document.getElementById("__agy_cursor_overlay")?.remove();
          },
        })
        .catch(() => {});
    }
  } catch {}
}

async function showVisualCursor(tabId, opts = {}) {
  if (!showCursor) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      args: [
        {
          x: typeof opts.x === "number" ? opts.x : null,
          y: typeof opts.y === "number" ? opts.y : null,
          rect: opts.rect || null,
          label: opts.label ? String(opts.label).slice(0, 42) : "",
          kind: opts.kind || "move",
          ripple: Boolean(opts.ripple),
          durationMs: Number(opts.durationMs) || 2200,
          moveMs: Number(opts.moveMs) || 340,
        },
      ],
      func: (o) => {
        if (!document.body && !document.documentElement) return;
        const STYLE_ID = "__agy_cursor_style";
        const OVERLAY_ID = "__agy_cursor_overlay";
        const SVG_NS = "http://www.w3.org/2000/svg";
        const POS_KEY = "__agy_cursor_pos";

        if (!document.getElementById(STYLE_ID)) {
          const style = document.createElement("style");
          style.id = STYLE_ID;
          style.textContent = `
            #${OVERLAY_ID} {
              position: fixed;
              inset: 0;
              pointer-events: none;
              z-index: 2147483647;
              overflow: hidden;
              opacity: 1;
            }
            #${OVERLAY_ID} .agy-trail-svg {
              position: fixed;
              inset: 0;
              width: 100vw;
              height: 100vh;
              pointer-events: none;
              overflow: visible;
            }
            #${OVERLAY_ID} .agy-trail-group {
              transition: opacity 0.65s ease;
              opacity: 1;
            }
            #${OVERLAY_ID} .agy-trail-group.fade {
              opacity: 0;
            }
            #${OVERLAY_ID} .agy-box {
              position: fixed;
              border: 2px solid rgba(37, 99, 235, 0.85);
              background: rgba(59, 130, 246, 0.12);
              border-radius: 6px;
              box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.18);
              transition: all 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.35s ease;
              pointer-events: none;
            }
            #${OVERLAY_ID} .agy-ptr {
              position: fixed;
              left: 0;
              top: 0;
              width: 28px;
              height: 28px;
              filter: drop-shadow(0 3px 8px rgba(37, 99, 235, 0.45));
              will-change: transform;
              pointer-events: none;
              opacity: 0.96;
              transition: opacity 0.25s ease;
            }
            #${OVERLAY_ID} .agy-ptr.idle {
              opacity: 0.86;
              filter: drop-shadow(0 2px 6px rgba(15, 23, 42, 0.35));
            }
            #${OVERLAY_ID} .agy-badge {
              position: fixed;
              left: 0;
              top: 0;
              padding: 3px 8px;
              border-radius: 999px;
              background: linear-gradient(135deg, #2563eb, #7c3aed);
              color: #fff;
              font: 600 11px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
              letter-spacing: 0.01em;
              white-space: nowrap;
              max-width: 240px;
              overflow: hidden;
              text-overflow: ellipsis;
              box-shadow: 0 4px 12px rgba(37, 99, 235, 0.35);
              transition: opacity 0.3s ease;
              pointer-events: none;
            }
            #${OVERLAY_ID} .agy-ripple {
              position: fixed;
              width: 14px;
              height: 14px;
              margin-left: -7px;
              margin-top: -7px;
              border-radius: 50%;
              border: 2.5px solid #2563eb;
              background: rgba(59, 130, 246, 0.28);
              animation: agyCursorRipple 0.55s ease-out forwards;
              pointer-events: none;
            }
            @keyframes agyCursorRipple {
              0% { transform: scale(0.6); opacity: 0.95; }
              100% { transform: scale(3.4); opacity: 0; }
            }
          `;
          (document.head || document.documentElement).appendChild(style);
        }

        let overlay = document.getElementById(OVERLAY_ID);
        if (!overlay) {
          overlay = document.createElement("div");
          overlay.id = OVERLAY_ID;
          overlay.innerHTML = `
            <svg class="agy-trail-svg" xmlns="${SVG_NS}">
              <defs>
                <linearGradient id="agyTrailGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stop-color="#60a5fa" stop-opacity="0.35"/>
                  <stop offset="60%" stop-color="#3b82f6" stop-opacity="0.88"/>
                  <stop offset="100%" stop-color="#7c3aed" stop-opacity="1"/>
                </linearGradient>
              </defs>
            </svg>
            <div class="agy-box" style="opacity:0"></div>
            <div class="agy-ptr idle">
              <svg viewBox="0 0 28 28" width="28" height="28" fill="none" xmlns="${SVG_NS}">
                <defs>
                  <linearGradient id="agyCursorGrad" x1="2" y1="2" x2="22" y2="24" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stop-color="#3b82f6"/>
                    <stop offset="100%" stop-color="#7c3aed"/>
                  </linearGradient>
                </defs>
                <path d="M3.5 2.5L23 12.2L13.8 14.6L11.1 24L3.5 2.5Z" fill="url(#agyCursorGrad)" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/>
              </svg>
            </div>
            <div class="agy-badge" style="opacity:0"></div>
          `;
          document.documentElement.appendChild(overlay);
        }

        const svg = overlay.querySelector(".agy-trail-svg");
        const ptr = overlay.querySelector(".agy-ptr");
        const box = overlay.querySelector(".agy-box");
        const badge = overlay.querySelector(".agy-badge");

        const loadPos = () => {
          if (window.__agyCursorPos) return window.__agyCursorPos;
          try {
            const raw = sessionStorage.getItem(POS_KEY);
            if (raw) {
              const p = JSON.parse(raw);
              if (typeof p.x === "number" && typeof p.y === "number") return p;
            }
          } catch {}
          return { x: Math.round(window.innerWidth * 0.5), y: Math.round(window.innerHeight * 0.45) };
        };

        const savePos = (pos) => {
          window.__agyCursorPos = pos;
          try {
            sessionStorage.setItem(POS_KEY, JSON.stringify(pos));
          } catch {}
        };

        const placeBadgeAt = (x, y) => {
          const bx = x + 20 > window.innerWidth - 190 ? Math.max(8, x - 165) : x + 20;
          const by = y + 22 > window.innerHeight - 36 ? Math.max(8, y - 32) : y + 22;
          badge.style.transform = `translate3d(${bx}px, ${by}px, 0)`;
        };

        const prev = loadPos();
        const targetX = o.x !== null ? Math.max(4, Math.min(window.innerWidth - 4, o.x)) : prev.x;
        const targetY = o.y !== null ? Math.max(4, Math.min(window.innerHeight - 4, o.y)) : prev.y;

        const spawnRipple = (x, y) => {
          const rip = document.createElement("div");
          rip.className = "agy-ripple";
          rip.style.left = `${x}px`;
          rip.style.top = `${y}px`;
          overlay.appendChild(rip);
          setTimeout(() => rip.remove(), 600);
        };

        // Ensure pointer stays visible permanently
        overlay.style.opacity = "1";
        if (o.kind === "idle") {
          if (!overlay.dataset.init) {
            ptr.style.transform = `translate3d(${prev.x - 3}px, ${prev.y - 2}px, 0)`;
            placeBadgeAt(prev.x, prev.y);
            overlay.dataset.init = "1";
          }
          ptr.classList.add("idle");
          savePos(prev);
          return;
        }

        ptr.classList.remove("idle");
        overlay.dataset.init = "1";

        if (o.rect && o.rect.w > 0 && o.rect.h > 0) {
          const pad = 4;
          box.style.left = `${Math.max(0, o.rect.left - pad)}px`;
          box.style.top = `${Math.max(0, o.rect.top - pad)}px`;
          box.style.width = `${o.rect.w + pad * 2}px`;
          box.style.height = `${o.rect.h + pad * 2}px`;
          box.style.opacity = "1";
        } else {
          box.style.opacity = "0";
        }

        if (o.label) {
          badge.textContent = o.label;
          badge.style.opacity = "1";
        } else {
          badge.style.opacity = "0";
        }

        const dx = targetX - prev.x;
        const dy = targetY - prev.y;
        const dist = Math.hypot(dx, dy);

        cancelAnimationFrame(window.__agyCursorRaf);

        if (dist > 8 && o.moveMs > 0) {
          // Slight natural curve control point perpendicular to travel vector
          const bend = Math.min(72, Math.max(14, dist * 0.16)) * (dx >= 0 ? -1 : 1);
          const nx = -dy / dist;
          const ny = dx / dist;
          const cx = (prev.x + targetX) * 0.5 + nx * bend;
          const cy = (prev.y + targetY) * 0.5 + ny * bend;

          // Trim older trails if too many accumulate quickly
          while (svg.querySelectorAll(".agy-trail-group").length >= 4) {
            svg.querySelector(".agy-trail-group")?.remove();
          }

          const g = document.createElementNS(SVG_NS, "g");
          g.setAttribute("class", "agy-trail-group");

          const startDot = document.createElementNS(SVG_NS, "circle");
          startDot.setAttribute("cx", String(prev.x));
          startDot.setAttribute("cy", String(prev.y));
          startDot.setAttribute("r", "4");
          startDot.setAttribute("fill", "#60a5fa");
          startDot.setAttribute("opacity", "0.75");

          const glowPath = document.createElementNS(SVG_NS, "path");
          const dStr = `M ${prev.x.toFixed(1)} ${prev.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${targetX.toFixed(1)} ${targetY.toFixed(1)}`;
          glowPath.setAttribute("d", dStr);
          glowPath.setAttribute("fill", "none");
          glowPath.setAttribute("stroke", "rgba(96, 165, 250, 0.28)");
          glowPath.setAttribute("stroke-width", "7");
          glowPath.setAttribute("stroke-linecap", "round");

          const trailPath = document.createElementNS(SVG_NS, "path");
          trailPath.setAttribute("d", dStr);
          trailPath.setAttribute("fill", "none");
          trailPath.setAttribute("stroke", "url(#agyTrailGrad)");
          trailPath.setAttribute("stroke-width", "2.6");
          trailPath.setAttribute("stroke-linecap", "round");
          trailPath.setAttribute("stroke-dasharray", "6 4");

          g.appendChild(startDot);
          g.appendChild(glowPath);
          g.appendChild(trailPath);
          svg.appendChild(g);

          const totalLen = glowPath.getTotalLength();
          glowPath.style.strokeDasharray = `${totalLen}`;
          glowPath.style.strokeDashoffset = `${totalLen}`;

          const startTime = performance.now();
          const step = (now) => {
            const rawT = Math.min(1, (now - startTime) / o.moveMs);
            const t = 1 - Math.pow(1 - rawT, 3); // easeOutCubic
            const omt = 1 - t;
            const curX = omt * omt * prev.x + 2 * omt * t * cx + t * t * targetX;
            const curY = omt * omt * prev.y + 2 * omt * t * cy + t * t * targetY;

            ptr.style.transform = `translate3d(${curX - 3}px, ${curY - 2}px, 0)`;
            placeBadgeAt(curX, curY);
            glowPath.style.strokeDashoffset = `${totalLen * (1 - t)}`;

            if (rawT < 1) {
              window.__agyCursorRaf = requestAnimationFrame(step);
            } else {
              savePos({ x: targetX, y: targetY });
              if (o.ripple) spawnRipple(targetX, targetY);
              // Keep trail briefly so the movement path is clearly visible, then fade only the trail
              setTimeout(() => {
                g.classList.add("fade");
                setTimeout(() => g.remove(), 700);
              }, 1600);
            }
          };
          window.__agyCursorRaf = requestAnimationFrame(step);
        } else {
          ptr.style.transform = `translate3d(${targetX - 3}px, ${targetY - 2}px, 0)`;
          placeBadgeAt(targetX, targetY);
          savePos({ x: targetX, y: targetY });
          if (o.ripple) spawnRipple(targetX, targetY);
        }

        // Only fade highlight box and action badge; keep the cursor pointer permanently visible!
        clearTimeout(window.__agyCursorTimer);
        window.__agyCursorTimer = setTimeout(() => {
          const curOverlay = document.getElementById(OVERLAY_ID);
          if (!curOverlay) return;
          const b = curOverlay.querySelector(".agy-box");
          const bg = curOverlay.querySelector(".agy-badge");
          const p = curOverlay.querySelector(".agy-ptr");
          if (b) b.style.opacity = "0";
          if (bg) bg.style.opacity = "0";
          if (p) p.classList.add("idle");
        }, o.durationMs);
      },
    });
  } catch {
    // Ignore cursor injection failures on restricted pages (chrome://, PDF, etc.)
  }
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
        showCursor,
        useTabGroup,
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
      let tab = await chrome.tabs.create({ url, active: params.active === true });
      const shouldGroup = typeof params.grouped === "boolean" ? params.grouped : useTabGroup;
      if (shouldGroup) {
        tab = await ensureTabInGroup(tab);
      }
      if (params.waitForLoad && url !== "about:blank") {
        const loaded = await waitForTabComplete(tab.id, params.timeoutMs || 15000);
        await showVisualCursor(tab.id, { kind: "idle" });
        return { tab: summarizeTab(loaded) };
      }
      return { tab: summarizeTab(tab) };
    }

    case "navigate": {
      const tab = await resolveTab(params.tabId);
      if (!params.url) throw new Error("Missing required parameter: url");
      await chrome.tabs.update(tab.id, { url: params.url });
      if (params.waitForLoad !== false) {
        const loaded = await waitForTabComplete(tab.id, params.timeoutMs || 15000);
        await showVisualCursor(tab.id, { kind: "idle" });
        return { tab: summarizeTab(loaded) };
      }
      return { tab: summarizeTab(await chrome.tabs.get(tab.id)) };
    }

    case "switch_tab": {
      if (typeof params.tabId !== "number") throw new Error("Missing required parameter: tabId");
      const tab = await chrome.tabs.update(params.tabId, { active: true });
      if (params.focusWindow === true) {
        await chrome.windows.update(tab.windowId, { focused: true });
      }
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
        await showVisualCursor(tab.id, { x: params.x, y: params.y, label: "Click", kind: "click", ripple: true, moveMs: 340 });
        await sleep(showCursor ? 380 : 0);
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
        (ref, selector, x, y) => {
          let el = null;
          if (ref) el = document.querySelector(`[data-agy-ref="${CSS.escape(ref)}"]`);
          else if (selector) el = document.querySelector(selector);
          else el = document.elementFromPoint(x, y);
          if (!el) return { found: false };
          el.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
          const rect = el.getBoundingClientRect();
          return {
            found: true,
            tag: el.tagName.toLowerCase(),
            label: (el.getAttribute("aria-label") || el.innerText || "").replace(/\s+/g, " ").trim().slice(0, 80),
            x: Math.round(rect.left + rect.width / 2),
            y: Math.round(rect.top + rect.height / 2),
            rect: {
              left: Math.round(rect.left),
              top: Math.round(rect.top),
              w: Math.round(rect.width),
              h: Math.round(rect.height),
            },
          };
        },
        [params.ref || null, params.selector || null, params.x ?? null, params.y ?? null]
      );

      if (!targetInfo.found) {
        throw new Error(`Target not found (ref=${params.ref || ""}, selector=${params.selector || ""}).`);
      }

      const cursorLabel = targetInfo.label ? `Click · ${targetInfo.label}` : `Click <${targetInfo.tag}>`;
      await showVisualCursor(tab.id, {
        x: targetInfo.x,
        y: targetInfo.y,
        rect: targetInfo.rect,
        label: cursorLabel,
        kind: "click",
        ripple: true,
        moveMs: 340,
      });
      await sleep(showCursor ? 380 : 0);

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
      } else {
        await execInTab(
          tab.id,
          (ref, selector, x, y) => {
            let el = null;
            if (ref) el = document.querySelector(`[data-agy-ref="${CSS.escape(ref)}"]`);
            else if (selector) el = document.querySelector(selector);
            else el = document.elementFromPoint(x, y);
            if (!el) return false;
            el.focus?.();
            el.click();
            return true;
          },
          [params.ref || null, params.selector || null, params.x ?? null, params.y ?? null]
        );
      }
      const { rect: _rect, ...cleanInfo } = targetInfo;
      return { clicked: true, mode, ...cleanInfo };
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
          return {
            found: true,
            tag: el.tagName.toLowerCase(),
            label: (el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.tagName).slice(0, 40),
            x: Math.round(el.getBoundingClientRect().left + el.getBoundingClientRect().width / 2),
            y: Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2),
            rect: {
              left: Math.round(el.getBoundingClientRect().left),
              top: Math.round(el.getBoundingClientRect().top),
              w: Math.round(el.getBoundingClientRect().width),
              h: Math.round(el.getBoundingClientRect().height),
            },
          };
        },
        [params.ref || null, params.selector || null, params.text, clear, mode !== "cdp", submit]
      );

      if (!focusRes.found) {
        throw new Error(`Input target not found (ref=${params.ref || ""}, selector=${params.selector || ""}).`);
      }

      await showVisualCursor(tab.id, {
        x: focusRes.x,
        y: focusRes.y,
        rect: focusRes.rect,
        label: `Type · ${params.text.slice(0, 20)}${params.text.length > 20 ? "…" : ""}`,
        kind: "type",
        ripple: false,
      });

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
      await showVisualCursor(tab.id, { label: `Key · ${params.key}`, kind: "key", durationMs: 2200 });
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
      await showVisualCursor(tab.id, {
        label: params.ref ? `Scroll · ${params.ref}` : params.selector ? "Scroll to element" : `Scroll ${direction}`,
        kind: "scroll",
        durationMs: 1800,
      });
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
      const requestedMode = params.mode || "tab";
      if (requestedMode === "cdp" || (!tab.active && params.activate !== true)) {
        const wasAttached = attachedTabs.has(tab.id);
        const shot = await sendCdp(tab.id, "Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: Boolean(params.fullPage),
        });
        if (!wasAttached && requestedMode !== "cdp") {
          try {
            await chrome.debugger.detach({ tabId: tab.id });
          } catch {}
          attachedTabs.delete(tab.id);
        }
        return { tab: summarizeTab(tab), mode: "cdp", mimeType: "image/png", base64: shot.data };
      }
      if (!tab.active && params.activate === true) {
        await chrome.tabs.update(tab.id, { active: true });
      }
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
