---
name: agy-browser
description: Control the user's everyday Chrome browser via the Agy Browser Bridge extension (Native Messaging + MCP) without triggering Chrome's remote-debugging confirmation popup. Use when inspecting, navigating, clicking, typing, evaluating JS, or taking screenshots of tabs where the user's existing login state is needed.
---

# Agy Browser Bridge

Use the `agy-browser_browser-bridge` MCP tools to drive the user's live Chrome browser through the **Agy Browser Bridge** MV3 extension (Native Messaging). This avoids Chrome's external CDP remote-debugging confirmation popup while reusing existing tabs and login state.

## Recommended Workflow

1. **Check connectivity first**: Call `browser_status` before assuming the bridge is ready.
   - If the error says `bridge.json` is missing, tell the user to ensure Chrome is running with the `Agy Browser Bridge` extension loaded and enabled (`scripts/install-windows.ps1` registers the Native Messaging Host).
   - If `controlEnabled` is `false`, ask the user to flip the toggle ON in the extension popup.
2. **Discover tabs**: Call `browser_list_tabs` to find existing tabs before opening duplicates. Use `browser_new_tab` or `browser_navigate` only as needed.
3. **Inspect before acting**: Call `browser_snapshot` to obtain compact text previews and stable `ref` IDs (`e1`, `e2`, ...) for visible interactive elements. Prefer `browser_get_text` with a CSS selector when only article/body text is needed.
4. **Interact cleanly (banner-free by default)**:
   - Use `browser_click` and `browser_type` with default `mode: "dom"` first — it runs via `chrome.scripting` without showing Chrome's yellow debugger banner.
   - Switch to `mode: "cdp"` (or `browser_press_key` / `browser_eval`) only when a site requires trusted (`isTrusted: true`) events or CSP blocks inline execution.
5. **Screenshots without context bloat**: `browser_screenshot` saves PNG files to disk and returns `{ savedPath, bytes, tab }`. Prefer `mode: "tab"` (default, no debugger banner); use `mode: "cdp"` with `fullPage: true` only when full-page capture is needed.
6. **Clean up debugger banner**: Whenever you used `mode: "cdp"`, `browser_press_key`, or `browser_eval`, call `browser_detach` after finishing so Chrome dismisses the "started debugging this browser" bar.

## Tool Reference

- `browser_status` — connection state, toggle status, active tab
- `browser_list_tabs` / `browser_new_tab` / `browser_navigate` / `browser_switch_tab` / `browser_close_tab`
- `browser_snapshot` / `browser_get_text`
- `browser_click` (`ref` | `selector` | `x,y`, `mode: "dom"|"cdp"`)
- `browser_type` (`ref` | `selector`, `text`, `clear`, `submit`, `mode: "dom"|"cdp"`)
- `browser_press_key` (`key`, uses CDP)
- `browser_scroll` (`direction`, `amount`, or `ref`/`selector`)
- `browser_eval` (`expression`, uses CDP `Runtime.evaluate`)
- `browser_screenshot` (`outputPath`, `mode: "tab"|"cdp"`, `fullPage`)
- `browser_detach` (`tabId?`)

## Silent Operation Rules (Mandatory)

- **Never steal the user's mouse, keyboard, or OS window focus**: Do not click the Chrome extension toolbar icon or popup via desktop automation.
- **Stay in the background by default**: Use `browser_new_tab` with default `active: false` (opens inside the blue `Agy` tab group) unless the user explicitly asks to bring a tab to the front. Leave `focusWindow: false` on `browser_switch_tab` and `activate: false` on `browser_screenshot`.
- **Silent reconnect if `bridge.json` disappears**: If a multi-profile close deleted `bridge.json` while a Chrome window is still open, restart only the orphaned `native-host.mjs` Node process so the extension auto-reconnects in the background — never simulate mouse clicks on Chrome UI.

## Guardrails

- Never read passwords, cookies, or tokens unless the user explicitly asks for debugging that site's auth state.
- Never solve or bypass CAPTCHAs / anti-bot challenges; pause and ask the user to complete them in Chrome.
- Respect the user's pause toggle in the extension popup — never attempt to bypass it.
