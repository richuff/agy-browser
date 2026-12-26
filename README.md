# Agy Browser Bridge

Connect **Google Antigravity** directly to your everyday Chrome browser using a Manifest V3 extension + Chrome Native Messaging — **zero external CDP remote-debugging confirmation popups**, zero npm dependencies, full login-state reuse, bundled as an Antigravity **MCP + Skill** plugin.

[中文文档](./README.zh-CN.md)

## Why This Exists

Modern Chrome forces a "Allow remote debugging connection?" confirmation prompt whenever an external process attaches via CDP (`--remote-debugging-port` / `autoConnect`) to your daily browser profile.

`agy-browser` uses the same extension architecture used by native browser assistants:

```text
Antigravity Agent ──(stdio MCP)──> mcp-server.mjs ──(127.0.0.1 + Bearer Token)──> host/native-host.mjs
                                                                                          │
                                                                           Chrome Native Messaging (stdio)
                                                                                          │
                                                                            extension/background.js (MV3)
                                                                    chrome.tabs / scripting / debugger (on-demand)
```

- **No remote-debugging popup** on reconnect.
- **No debugger yellow bar for common actions**: `list_tabs`, `navigate`, `snapshot`, `get_text`, `click(dom)`, `type(dom)`, `scroll`, and `screenshot(tab)` use `chrome.tabs` / `chrome.scripting` / `captureVisibleTab`.
- **On-demand CDP**: `press_key`, `eval`, `click(cdp)`, `type(cdp)`, and `screenshot(cdp)` attach `chrome.debugger` only when needed; call `browser_detach` to hide the bar.
- **Zero npm dependencies**: pure Node.js 18+ built-in modules.
- **Deterministic Extension ID**: `olfmnonnpfoaddacdnileinknoegcphg` (fixed public key in `manifest.json`).
- **One-click pause switch** inside the Chrome extension popup.

## Quick Start (Windows)

```powershell
# 1. Generate icons (pre-generated in repo), register Native Messaging Host, and install the Antigravity plugin
powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1
```

2. Open Chrome → `chrome://extensions` → enable **Developer mode**.
3. Click **Load unpacked** and select `extension/`.
4. Restart or refresh Antigravity to load the `agy-browser` plugin and skill.

To uninstall:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\uninstall-windows.ps1
```

## Available MCP Tools

| Tool | Purpose |
| :--- | :--- |
| `browser_status` | Connection state, pause toggle, active tab summary |
| `browser_list_tabs` / `browser_new_tab` / `browser_navigate` / `browser_switch_tab` / `browser_close_tab` | Tab lifecycle management |
| `browser_snapshot` | Compact page text preview + interactive elements with stable `ref` (`e1`, `e2`, ...) |
| `browser_get_text` | Extract visible text from body or CSS selector |
| `browser_click` | Click by `ref`, `selector`, or `(x, y)` (`mode: "dom" \| "cdp"`) |
| `browser_type` | Fill inputs/textareas/contenteditable (`mode: "dom" \| "cdp"`) |
| `browser_press_key` | Trusted keyboard press via CDP |
| `browser_scroll` | Scroll page or element into view |
| `browser_eval` | Run JS via CDP `Runtime.evaluate` |
| `browser_screenshot` | Save PNG to disk and return file path |
| `browser_detach` | Detach `chrome.debugger` to dismiss Chrome's debugging banner |

## Development & Tests

```bash
npm run check
npm test
```

## Security Notes

- The Native Host binds strictly to `127.0.0.1` on an ephemeral port and enforces a random 256-bit Bearer token (`crypto.timingSafeEqual`).
- Only extension ID `olfmnonnpfoaddacdnileinknoegcphg` is listed in `allowed_origins`.
- The public key inside `extension/manifest.json` exists solely to stabilize the unpacked extension ID; no private key is stored or distributed.

## License

MIT
