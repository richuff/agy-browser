const statusDot = document.getElementById("statusDot");
const statusText = document.getElementById("statusText");
const controlToggle = document.getElementById("controlToggle");
const cursorToggle = document.getElementById("cursorToggle");
const tabGroupToggle = document.getElementById("tabGroupToggle");
const extId = document.getElementById("extId");
const bridgePort = document.getElementById("bridgePort");
const attachedCount = document.getElementById("attachedCount");
const errorBox = document.getElementById("errorBox");
const logList = document.getElementById("logList");
const reconnectBtn = document.getElementById("reconnectBtn");
const detachBtn = document.getElementById("detachBtn");

function renderState(state) {
  if (!state) return;
  statusDot.className = `dot ${state.connected ? "online" : "offline"}`;
  statusText.textContent = state.connected
    ? state.controlEnabled
      ? "已连接 · 允许控制"
      : "已连接 · 已暂停"
    : "未连接到 Native Host";
  controlToggle.checked = Boolean(state.controlEnabled);
  cursorToggle.checked = state.showCursor !== false;
  tabGroupToggle.checked = state.useTabGroup !== false;
  extId.textContent = state.extensionId || "-";
  bridgePort.textContent = state.bridgePort ? `127.0.0.1:${state.bridgePort}` : "-";
  attachedCount.textContent = String(state.attachedTabs?.length || 0);

  if (state.lastError && !state.connected) {
    errorBox.hidden = false;
    errorBox.textContent = state.lastError;
  } else {
    errorBox.hidden = true;
    errorBox.textContent = "";
  }

  logList.innerHTML = "";
  const logs = state.logs || [];
  if (!logs.length) {
    const li = document.createElement("li");
    li.textContent = "暂无调用记录";
    logList.appendChild(li);
    return;
  }
  for (const item of logs) {
    const li = document.createElement("li");
    li.className = item.ok ? "ok" : "fail";
    const left = document.createElement("span");
    left.textContent = `${item.action}${item.detail ? ` (${item.detail})` : ""}`;
    left.style.overflow = "hidden";
    left.style.textOverflow = "ellipsis";
    left.style.whiteSpace = "nowrap";
    const right = document.createElement("span");
    right.textContent = item.time;
    right.style.flexShrink = "0";
    right.style.color = "#94a3b8";
    li.append(left, right);
    logList.appendChild(li);
  }
}

function refresh() {
  chrome.runtime.sendMessage({ type: "popup:getState" }, renderState);
}

controlToggle.addEventListener("change", () => {
  chrome.runtime.sendMessage(
    { type: "popup:setEnabled", enabled: controlToggle.checked },
    refresh
  );
});

cursorToggle.addEventListener("change", () => {
  chrome.runtime.sendMessage(
    { type: "popup:setCursor", enabled: cursorToggle.checked },
    refresh
  );
});

tabGroupToggle.addEventListener("change", () => {
  chrome.runtime.sendMessage(
    { type: "popup:setTabGroup", enabled: tabGroupToggle.checked },
    refresh
  );
});

reconnectBtn.addEventListener("click", () => {
  reconnectBtn.disabled = true;
  chrome.runtime.sendMessage({ type: "popup:reconnect" }, () => {
    reconnectBtn.disabled = false;
    refresh();
  });
});

detachBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "popup:detachAll" }, refresh);
});

refresh();
