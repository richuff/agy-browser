# Agy Browser Bridge（中文说明）

通过 **Chrome MV3 扩展 + Native Messaging** 将 **Google Antigravity** 直接连接到你的日常 Chrome 浏览器：**彻底告别新版 Chrome 每次外部 CDP 接入都弹的“是否允许远程调试连接”确认框**，复用现有登录态，并完整打包为 **Antigravity 插件（MCP + Skill）**。

## 工作原理

```text
Antigravity Agent ──(stdio MCP)──> mcp-server.mjs ──(127.0.0.1 + Bearer Token)──> host/native-host.mjs
                                                                                          │
                                                                           Chrome Native Messaging (stdio)
                                                                                          │
                                                                            extension/background.js (MV3)
                                                                    chrome.tabs / scripting / debugger (按需)
```

### 核心特点
- **零远程调试确认弹窗**：扩展通过 Chrome 官方 `nativeMessaging` 通道通信，不走外部 CDP 端口接入。
- **默认无黄色调试栏**：`list_tabs`、`navigate`、`snapshot`、`get_text`、`click(dom)`、`type(dom)`、`scroll`、`screenshot(tab)` 全部走 `chrome.tabs` / `chrome.scripting` / `captureVisibleTab`，日常操作甚至不会出现顶部黄条。
- **按需真实事件（CDP）**：需要 `isTrusted: true` 点击/输入、`press_key`、`eval`（绕过严格 CSP）或整页截图时，按需附着 `chrome.debugger`；结束后可调用 `browser_detach` 或在弹窗一键“解除调试栏”。
- **零 npm 依赖**：全套服务与测试仅使用 Node.js 18+ 内置模块，无需 `npm install`。
- **固定 Extension ID**：`olfmnonnpfoaddacdnileinknoegcphg`（无需手抄 ID 回填）。
- **弹窗一键暂停 / 恢复**：随时在 Chrome 扩展图标里控制 AI 权限与查看最近调用日志。

## Windows 一键安装

1. 运行安装脚本（自动注册 Chrome Native Messaging Host 并把插件复制到 `%USERPROFILE%\.gemini\config\plugins\agy-browser`）：
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1
   ```
2. 打开 Chrome → 访问 `chrome://extensions` → 开启右上角 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择本项目的 `extension` 目录。
4. 重启或刷新 Antigravity，即可在插件列表中看到 **`Agy Browser Bridge`** 并自动启用对应的 Skill 与 MCP 工具。

### 卸载

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\uninstall-windows.ps1
```

## 内置 MCP 工具清单

- `browser_status`：查看扩展连接状态、暂停开关和当前标签页
- `browser_list_tabs` / `browser_new_tab` / `browser_navigate` / `browser_switch_tab` / `browser_close_tab`：标签页管理
- `browser_snapshot`：提取页面文本摘要与可交互元素（自动分配稳定 `ref`，如 `e1`、`e2`）
- `browser_get_text`：提取正文或指定 CSS 选择器文本
- `browser_click`：支持 `ref` / `selector` / 坐标点击（默认 `mode: "dom"`）
- `browser_type`：支持输入框/文本域/富文本输入与回车提交（默认 `mode: "dom"`）
- `browser_press_key`：发送真实按键（如 `Enter`、`Escape`、`Tab`）
- `browser_scroll`：滚动页面或指定元素到可视区域
- `browser_eval`：通过 `chrome.debugger` 执行 JS 表达式
- `browser_screenshot`：截图保存为本地 PNG 文件并返回路径（避免 base64 污染上下文）
- `browser_detach`：解除 `chrome.debugger` 附着，关闭顶部调试黄条

## 安全说明

- 本地 Bridge 仅监听 `127.0.0.1` 随机端口，强制校验每次启动随机生成的 256-bit Bearer Token。
- Native Messaging Host 仅允许固定扩展 ID `olfmnonnpfoaddacdnileinknoegcphg` 连接。
- 仓库 `manifest.json` 中的 `"key"` 仅是用于固定未打包扩展 ID 的 RSA **公钥**，不包含任何私钥。

## 本地验证

```bash
npm run check
npm test
```

## 许可协议

MIT
