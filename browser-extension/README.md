# BlockClip 一体化 MV3 浏览器扩展

新一代一体化 **MV3 浏览器扩展**（同时支持 **Chrome / Edge / Brave 原生 Side Panel** 与 **Firefox MV3 Sidebar**）。默认采用 **100% 纯剪贴板内存打包与直注模式**——无需安装 Node.js、无需注册宿主脚本、无需本地文件系统读取权限、无需局域网权限、也不依赖自动剪贴板读取，加载扩展后通过 `Ctrl+V` 即可在浏览器内存中直接生成 ZIP 目录树 / 单文件 Markdown 并注入 AI 对话框；同时在「设置 & 进阶」中保留了可选的本地 IDE Native Messaging 直连能力。

## 支持平台与浏览器

- **浏览器**：Chrome / Edge / Brave（原生 `sidePanel`）、Firefox 121+（原生 `sidebar_action`）
- **AI 网页端**：
  - Google Gemini (`gemini.google.com`)
  - Google AI Studio (`aistudio.google.com` / `ai.dev`)
  - ChatGPT (`chatgpt.com` / `chat.openai.com`)
  - 腾讯 WorkBuddy 国内站 (`workbuddy.cn`) & 国际站 (`workbuddy.ai`)
  - 任意其他含输入/上传框的网页（通过侧边栏 / 右键菜单动态注入）

---

## 核心特性

1. **纯剪贴板代码树工作台（100% 内存构造，无需读取本地文件）**：
   - 侧边栏「代码打包」页默认常驻粘贴框，支持多次 `Ctrl+V` 分批粘贴 BlockClip 代码（兼容多文件、多切片合并与嵌套反引号），自动解析并累加到交互式文件树，同时支持把无 `File:` 头的普通代码一键作为单文件加入列表。
   - 自动高亮并默认取消勾选 `.env` / 私钥等敏感文件，支持单文件移除、全选/反选。
   - **始终可见的全局导出格式切换**：随时在 **📦 ZIP 目录树** 与 **📄 单文件 Markdown（含 ASCII 目录树 + 自适应围栏）** 之间切换，一键 **🚀 注入当前 AI 对话**（纯内存 `File` 对象注入，不触发磁盘读取）或 **📋 复制合并 MD**。
2. **网页端 `Ctrl+V` 零常驻按钮智能粘贴**：
   - 网页稳态下不注入常驻悬浮按钮，不运行持续 `MutationObserver` / `ResizeObserver` / 定时器。
   - 在 AI 网页输入框直接 `Ctrl+V` 超长纯文本（默认 ≥ 4000 字）自动提取首行命名并转为附件（支持一键「改贴原文」）。
   - 粘贴 BlockClip 代码时按全局默认格式高亮弹出轻量胶囊，点击打包 ZIP / 单文件 MD 后纯内存注入附件并自动清理输入框原文（也可在设置中开启「直接自动转附件」）。
3. **可选进阶：本地 IDE 直连（Native Messaging）**：
   - 在未限制 Native Messaging 的个人电脑上，可在「设置 & 进阶」中按需展开并连接本地 VS Code / JetBrains IDE 暂存栈（启动时绝不自动连接或报错）。

---

## 快速构建与安装指南

### 1. 构建产物（或直接下载 CI 成品包）

```bash
pnpm install
pnpm run build:all
```

构建完成后会生成：
- Chromium 扩展目录：`browser-extension/dist/chrome/`
- Firefox 扩展目录：`browser-extension/dist/firefox/`
- [可选] Native Messaging 单文件宿主与安装脚本：`native-host/dist/`

### 2. 加载浏览器扩展（即装即用）

- **Chrome / Edge / Brave**：
  1. 打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启右上角 **开发者模式**；
  2. 点击 **加载已解压的扩展程序**，选择 `browser-extension/dist/chrome`。
- **Firefox**：
  1. 打开 `about:debugging#/runtime/this-firefox`；
  2. 点击 **临时载入附加组件...**，选择 `browser-extension/dist/firefox/manifest.json`（固定 ID：`blockclip-bridge@symudo.github.io`）。

### 3. [可选] 注册 Windows Native Messaging 宿主

仅在未禁用 Native Messaging 且需要 IDE 直连的个人电脑上执行（无需管理员权限；仅用 Firefox 可省略参数）：

```powershell
powershell -ExecutionPolicy Bypass -File .\native-host\scripts\install-windows.ps1 -ChromeExtensionId "<扩展ID>"
```

卸载清理：

```powershell
powershell -ExecutionPolicy Bypass -File .\native-host\scripts\uninstall-windows.ps1
```
