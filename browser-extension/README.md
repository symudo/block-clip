# BlockClip 浏览器直连扩展 & 零网络 Native Messaging 宿主

新一代一体化 **MV3 浏览器扩展**（同时支持 **Chrome / Edge / Brave 原生 Side Panel** 与 **Firefox MV3 Sidebar**），通过 **100% 零网络、零本地端口、零局域网权限** 的 Native Messaging 管道直连本地 **VS Code / JetBrains IDE**，并内置纯网页端长文本/BlockClip 智能粘贴转文件引擎。

## 支持平台与浏览器

- **浏览器**：Chrome / Edge / Brave（原生 `sidePanel`）、Firefox 121+（原生 `sidebar_action`）
- **AI 网页端**：
  - Google Gemini (`gemini.google.com`)
  - Google AI Studio (`aistudio.google.com` / `ai.dev`)
  - ChatGPT (`chatgpt.com` / `chat.openai.com`)
  - 腾讯 WorkBuddy 国内站 (`workbuddy.cn`) & 国际站 (`workbuddy.ai`)
  - 任意其他含输入/上传框的网页（通过侧边栏 / 右键菜单手动兜底）
- **IDE 双端**：VS Code（`src/bridge/`）与 JetBrains 全系列 IDE（`intellij-plugin/.../bridge/`），支持多窗口并存与随时切换。

---

## 核心特性

1. **零网络 / 零局域网直连 IDE**：
   - 浏览器扩展 ↔ `blockclip-host.cjs` 走标准 `stdin/stdout` 4 字节长度头帧协议（自动 512 KB 分片突破 Chrome 1 MB 消息上限）。
   - `blockclip-host.cjs` ↔ IDE 走本机共享目录原子快照与事件文件 RPC（Windows 默认 `%LOCALAPPDATA%\BlockClip\bridge\`），不监听任何 TCP 端口，不受代理、防火墙或“禁止访问局域网”策略影响。
2. **三类实时数据源 & Dirty Buffer 优先**：
   - 实时同步 **Clip Stack 暂存栈**、**当前激活文件 / 选中代码片段**、**所有已打开编辑器标签页 (Open Tabs)**。
   - 优先读取 IDE 内存中尚未 `Ctrl+S` 保存的最新代码，并支持在侧边栏按文件勾选、高亮并一键排除 `.env` / 私钥等敏感文件、远程清空或删除暂存项。
   - 支持 **📦 ZIP 目录树** 与 **📄 单文件 Markdown（含 ASCII 目录树 + 自适应围栏）** 双模式直传注入，全程不污染系统剪贴板。
3. **页面 0 常驻按钮，零卡顿智能粘贴**：
   - 页面稳态下不注入任何常驻 DOM、不运行持续 `MutationObserver` / `ResizeObserver` / 定时器。
   - 在 AI 对话框直接 `Ctrl+V` 超长纯文本（默认 ≥ 4000 字）自动转为 `.txt`/`.md`/`.json`/`.csv`/`.py`/`.log` 附件（支持一键「改贴原文」）；粘贴 BlockClip 文本自动弹出固定视口胶囊一键打包 ZIP / 单文件 MD。

---

## 快速构建与 Windows 安装指南

### 1. 构建产物

```bash
pnpm install
pnpm run build:all
```

构建完成后会生成：
- Chromium 扩展目录：`browser-extension/dist/chrome/`
- Firefox 扩展目录：`browser-extension/dist/firefox/`
- Native Messaging 单文件宿主与安装脚本：`native-host/dist/`

### 2. 加载浏览器扩展

- **Chrome / Edge / Brave**：
  1. 打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启右上角 **开发者模式**；
  2. 点击 **加载已解压的扩展程序**，选择 `browser-extension/dist/chrome`；
  3. 记录卡片上生成的 32 位 **扩展 ID**（或打开扩展侧边栏直接一键复制安装命令）。
- **Firefox**：
  1. 打开 `about:debugging#/runtime/this-firefox`；
  2. 点击 **临时载入附加组件...**，选择 `browser-extension/dist/firefox/manifest.json`（固定 ID：`blockclip-bridge@symudo.github.io`）。

### 3. 注册 Windows Native Messaging 宿主（无需管理员权限）

在 PowerShell 中运行（把 `<扩展ID>` 替换为上一步复制的 ID；若只用 Firefox 可省略参数）：

```powershell
powershell -ExecutionPolicy Bypass -File .\native-host\scripts\install-windows.ps1 -ChromeExtensionId "<扩展ID>"
```

脚本会自动将宿主复制至 `%LOCALAPPDATA%\BlockClip\native-host\`，并仅在当前用户注册表 `HKCU:\Software\...\NativeMessagingHosts\com.symudo.blockclip` 下完成 Chrome / Edge / Brave / Firefox 注册。

卸载清理：

```powershell
powershell -ExecutionPolicy Bypass -File .\native-host\scripts\uninstall-windows.ps1
```
