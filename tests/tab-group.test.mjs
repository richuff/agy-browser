import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BG_SOURCE = fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8");

function tick(ms = 5) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createMockChrome({
  windows = [{ id: 1, type: "normal", focused: true }],
  tabs = [],
  groups = [],
  storageLocal = { controlEnabled: true, showCursor: true, useTabGroup: true },
  storageSession = {},
  asyncDelayMs = 8,
  failFirstGroupJoin = false,
} = {}) {
  const windowList = windows.map((w) => ({ ...w }));
  const tabMap = new Map(tabs.map((t) => [t.id, { ...t }]));
  const groupMap = new Map(groups.map((g) => [g.id, { ...g }]));
  const localData = { ...storageLocal };
  const sessionData = { ...storageSession };

  let nextTabId = Math.max(100, ...Array.from(tabMap.keys())) + 1;
  let nextGroupId = Math.max(500, ...Array.from(groupMap.keys())) + 1;
  let joinFailurePending = failFirstGroupJoin;

  const portMessageListeners = [];
  const groupRemovedListeners = [];
  const groupUpdatedListeners = [];
  const storageChangedListeners = [];
  const pendingResponses = new Map();
  let reqSeq = 1;

  const cleanupEmptyGroups = () => {
    for (const [gid, group] of Array.from(groupMap.entries())) {
      const hasTabs = Array.from(tabMap.values()).some((t) => t.groupId === gid);
      if (!hasTabs) {
        groupMap.delete(gid);
        for (const fn of groupRemovedListeners) fn({ ...group });
      }
    }
  };

  const mockPort = {
    onMessage: { addListener: (fn) => portMessageListeners.push(fn) },
    onDisconnect: { addListener: () => {} },
    postMessage: (msg) => {
      if (msg?.type === "response" && pendingResponses.has(msg.id)) {
        const resolve = pendingResponses.get(msg.id);
        pendingResponses.delete(msg.id);
        resolve(msg);
      }
    },
    disconnect: () => {},
  };

  const chrome = {
    runtime: {
      id: "test-extension-id",
      lastError: null,
      getManifest: () => ({ version: "1.4.2" }),
      connectNative: () => mockPort,
      onStartup: { addListener: () => {} },
      onInstalled: { addListener: () => {} },
      onMessage: { addListener: () => {} },
    },
    alarms: {
      create: () => {},
      onAlarm: { addListener: () => {} },
    },
    debugger: {
      onDetach: { addListener: () => {} },
    },
    storage: {
      local: {
        get: (defaults, cb) => {
          setTimeout(() => cb({ ...defaults, ...localData }), asyncDelayMs);
        },
        set: (patch) => {
          Object.assign(localData, patch);
          const changes = {};
          for (const [k, v] of Object.entries(patch)) changes[k] = { newValue: v };
          for (const fn of storageChangedListeners) fn(changes, "local");
        },
      },
      session: {
        get: async (keys) => {
          const out = {};
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) {
            if (k in sessionData) out[k] = sessionData[k];
          }
          return out;
        },
        set: async (patch) => {
          Object.assign(sessionData, patch);
        },
      },
      onChanged: { addListener: (fn) => storageChangedListeners.push(fn) },
    },
    windows: {
      getAll: async ({ windowTypes } = {}) => {
        await tick(asyncDelayMs);
        return windowList
          .filter((w) => !windowTypes || windowTypes.includes(w.type))
          .map((w) => ({ ...w }));
      },
      getLastFocused: async ({ windowTypes } = {}) => {
        await tick(asyncDelayMs);
        const candidates = windowList.filter((w) => !windowTypes || windowTypes.includes(w.type));
        const focused = candidates.find((w) => w.focused) || candidates[0];
        if (!focused) throw new Error("No window found");
        return { ...focused };
      },
      update: async (id, info) => {
        const win = windowList.find((w) => w.id === id);
        if (!win) throw new Error(`No window ${id}`);
        Object.assign(win, info);
        return { ...win };
      },
    },
    tabs: {
      onRemoved: { addListener: () => {} },
      create: async ({ url = "about:blank", active = false, windowId } = {}) => {
        await tick(asyncDelayMs);
        let winId = windowId;
        if (typeof winId === "number") {
          if (!windowList.some((w) => w.id === winId)) throw new Error(`No window with id: ${winId}`);
        } else {
          const focused = windowList.find((w) => w.focused) || windowList[0];
          winId = focused ? focused.id : 1;
        }
        const id = nextTabId++;
        const sameWinTabs = Array.from(tabMap.values()).filter((t) => t.windowId === winId);
        const tab = {
          id,
          windowId: winId,
          index: sameWinTabs.length,
          groupId: -1,
          title: url,
          url,
          active: Boolean(active),
          status: "complete",
        };
        tabMap.set(id, tab);
        return { ...tab };
      },
      get: async (tabId) => {
        const tab = tabMap.get(tabId);
        if (!tab) throw new Error(`No tab with id: ${tabId}`);
        return { ...tab };
      },
      query: async (filter = {}) => {
        await tick(asyncDelayMs);
        return Array.from(tabMap.values())
          .filter((t) => {
            if (typeof filter.windowId === "number" && t.windowId !== filter.windowId) return false;
            if (typeof filter.groupId === "number" && t.groupId !== filter.groupId) return false;
            if (typeof filter.active === "boolean" && t.active !== filter.active) return false;
            return true;
          })
          .map((t) => ({ ...t }));
      },
      group: async ({ groupId, tabIds, createProperties } = {}) => {
        await tick(asyncDelayMs);
        const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
        if (typeof groupId === "number") {
          if (joinFailurePending) {
            joinFailurePending = false;
            groupMap.delete(groupId);
            throw new Error(`No group with id: ${groupId}`);
          }
          const group = groupMap.get(groupId);
          if (!group) throw new Error(`No group with id: ${groupId}`);
          for (const tid of ids) {
            const tab = tabMap.get(tid);
            if (!tab) throw new Error(`No tab with id: ${tid}`);
            if (tab.windowId !== group.windowId) {
              throw new Error("Tabs cannot be grouped across windows");
            }
            tab.groupId = groupId;
          }
          cleanupEmptyGroups();
          return groupId;
        }
        const firstTab = tabMap.get(ids[0]);
        const winId = createProperties?.windowId ?? firstTab?.windowId ?? 1;
        const newId = nextGroupId++;
        groupMap.set(newId, { id: newId, windowId: winId, title: "", color: "grey", collapsed: false });
        for (const tid of ids) {
          const tab = tabMap.get(tid);
          if (!tab) throw new Error(`No tab with id: ${tid}`);
          tab.groupId = newId;
        }
        cleanupEmptyGroups();
        return newId;
      },
      remove: async (tabId) => {
        tabMap.delete(tabId);
        cleanupEmptyGroups();
      },
    },
    tabGroups: {
      onRemoved: { addListener: (fn) => groupRemovedListeners.push(fn) },
      onUpdated: { addListener: (fn) => groupUpdatedListeners.push(fn) },
      get: async (groupId) => {
        await tick(asyncDelayMs);
        const group = groupMap.get(groupId);
        if (!group) throw new Error(`No group with id: ${groupId}`);
        return { ...group };
      },
      query: async (filter = {}) => {
        await tick(asyncDelayMs);
        return Array.from(groupMap.values())
          .filter((g) => {
            if (typeof filter.windowId === "number" && g.windowId !== filter.windowId) return false;
            if (typeof filter.title === "string" && g.title !== filter.title) return false;
            return true;
          })
          .map((g) => ({ ...g }));
      },
      update: async (groupId, patch) => {
        await tick(asyncDelayMs);
        const group = groupMap.get(groupId);
        if (!group) throw new Error(`No group with id: ${groupId}`);
        Object.assign(group, patch);
        for (const fn of groupUpdatedListeners) fn({ ...group });
        return { ...group };
      },
    },
  };

  const sandbox = {
    chrome,
    console,
    setTimeout,
    clearTimeout,
    Date,
    Promise,
    Map,
    Set,
    Array,
    Object,
    Number,
    Boolean,
    String,
    Math,
    Error,
  };
  vm.runInNewContext(BG_SOURCE, sandbox, { filename: "extension/background.js" });

  const sendRequest = (action, params = {}) =>
    new Promise((resolve) => {
      const id = `req-${reqSeq++}`;
      pendingResponses.set(id, resolve);
      for (const fn of portMessageListeners) {
        fn({ type: "request", id, action, params });
      }
    });

  return {
    sendRequest,
    tabMap,
    groupMap,
    windowList,
    renameGroup: (groupId, title) => {
      const group = groupMap.get(groupId);
      if (group) {
        group.title = title;
        for (const fn of groupUpdatedListeners) fn({ ...group });
      }
    },
  };
}

test("parallel new_tab requests create strictly one Agy tab group", async () => {
  const env = createMockChrome({ asyncDelayMs: 12 });
  const responses = await Promise.all([
    env.sendRequest("new_tab", { url: "https://example.com/1" }),
    env.sendRequest("new_tab", { url: "https://example.com/2" }),
    env.sendRequest("new_tab", { url: "https://example.com/3" }),
    env.sendRequest("new_tab", { url: "https://example.com/4" }),
    env.sendRequest("new_tab", { url: "https://example.com/5" }),
  ]);

  assert.equal(responses.every((r) => r.ok), true);
  const agyGroups = Array.from(env.groupMap.values()).filter((g) => g.title === "Agy");
  assert.equal(agyGroups.length, 1);

  const expectedGroupId = agyGroups[0].id;
  for (const r of responses) {
    assert.equal(r.result.tab.groupId, expectedGroupId);
  }
});

test("reuses existing Agy group in another normal window instead of creating a second Agy group", async () => {
  const env = createMockChrome({
    windows: [
      { id: 1, type: "normal", focused: false },
      { id: 2, type: "normal", focused: true },
    ],
    groups: [{ id: 501, windowId: 1, title: "Agy", color: "blue", collapsed: false }],
    tabs: [{ id: 101, windowId: 1, index: 0, groupId: 501, url: "https://a.test", title: "A", active: false, status: "complete" }],
  });

  const resp = await env.sendRequest("new_tab", { url: "https://b.test" });
  assert.equal(resp.ok, true);
  assert.equal(resp.result.tab.windowId, 1);
  assert.equal(resp.result.tab.groupId, 501);
  assert.equal(env.groupMap.size, 1);
});

test("reuses existing Agy group after service worker restart even with case/whitespace title difference", async () => {
  const env = createMockChrome({
    groups: [{ id: 502, windowId: 1, title: " agy ", color: "blue", collapsed: true }],
    tabs: [{ id: 102, windowId: 1, index: 0, groupId: 502, url: "https://a.test", title: "A", active: false, status: "complete" }],
  });

  const resp = await env.sendRequest("new_tab", { url: "https://c.test" });
  assert.equal(resp.ok, true);
  assert.equal(resp.result.tab.groupId, 502);
  assert.equal(env.groupMap.size, 1);
});

test("consolidates pre-existing duplicate Agy groups in the same window into a single group", async () => {
  const env = createMockChrome({
    groups: [
      { id: 501, windowId: 1, title: "Agy", color: "blue", collapsed: false },
      { id: 502, windowId: 1, title: "Agy", color: "blue", collapsed: false },
      { id: 503, windowId: 1, title: "agy", color: "red", collapsed: false },
    ],
    tabs: [
      { id: 101, windowId: 1, index: 0, groupId: 501, url: "https://1.test", title: "1", active: false, status: "complete" },
      { id: 102, windowId: 1, index: 1, groupId: 502, url: "https://2.test", title: "2", active: false, status: "complete" },
      { id: 103, windowId: 1, index: 2, groupId: 503, url: "https://3.test", title: "3", active: false, status: "complete" },
    ],
  });

  const resp = await env.sendRequest("new_tab", { url: "https://4.test" });
  assert.equal(resp.ok, true);
  assert.equal(env.groupMap.size, 1);
  assert.equal(resp.result.tab.groupId, 501);
  for (const tab of env.tabMap.values()) {
    assert.equal(tab.groupId, 501);
  }
});

test("does not reuse a cached group after the user renames it away from Agy", async () => {
  const env = createMockChrome();
  const first = await env.sendRequest("new_tab", { url: "https://first.test" });
  assert.equal(first.ok, true);
  const firstGroupId = first.result.tab.groupId;

  env.renameGroup(firstGroupId, "Work");

  const second = await env.sendRequest("new_tab", { url: "https://second.test" });
  assert.equal(second.ok, true);
  assert.notEqual(second.result.tab.groupId, firstGroupId);
  assert.equal(env.groupMap.get(second.result.tab.groupId).title, "Agy");
  assert.equal(env.groupMap.get(firstGroupId).title, "Work");
});

test("recovers cleanly if the existing Agy group disappears right before joining", async () => {
  const env = createMockChrome({
    groups: [{ id: 501, windowId: 1, title: "Agy", color: "blue", collapsed: false }],
    tabs: [{ id: 101, windowId: 1, index: 0, groupId: 501, url: "https://old.test", title: "Old", active: false, status: "complete" }],
    failFirstGroupJoin: true,
  });

  const resp = await env.sendRequest("new_tab", { url: "https://new.test" });
  assert.equal(resp.ok, true);
  const agyGroups = Array.from(env.groupMap.values()).filter((g) => g.title === "Agy");
  assert.equal(agyGroups.length, 1);
  assert.equal(resp.result.tab.groupId, agyGroups[0].id);
});

test("awaits stored useTabGroup=false setting on cold start", async () => {
  const env = createMockChrome({
    storageLocal: { controlEnabled: true, showCursor: true, useTabGroup: false },
    asyncDelayMs: 15,
  });

  const resp = await env.sendRequest("new_tab", { url: "https://ungrouped.test" });
  assert.equal(resp.ok, true);
  assert.equal(resp.result.tab.groupId, undefined);
  assert.equal(env.groupMap.size, 0);
});
