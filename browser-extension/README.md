# BlockClip 一体化 MV3 浏览器扩展

新一代一体化 **MV3 浏览器扩展**（同时支持 **Chrome / Edge / Brave 原生 Side Panel** 与 **Firefox MV3 Sidebar**）。默认以 **100% 纯本地零依赖模式** 运行——无需安装 Node.js、无需注册宿主脚本、无需局域网权限、也不依赖自动剪贴板读取，加载扩展即可直接打包代码与长文本；同时在「设置 & 进阶」中保留了可选的本地 IDE Native Messaging 直连能力。

## 支持平台与浏览器

- **浏览器**：Chrome / Edge / Brave（原生 `sidePanel`）、Firefox 121+（原生 `sidebar_action`）
- **AI 网页端**：
  - Google Gemini (`gemini.google.com`)
  - Google AI Studio (`aistudio.google.com` / `ai.dev`)
  - ChatGPT (`chatgpt.com` / `chat.openai.com`)
  - 腾讯 WorkBuddy 国内站 (`workbuddy.cn`) & 国际站 (`workbuddy.ai`)
  - 任意其他含输入/上传框的网页（通过侧边栏 / 右键菜单动态注入或本地下载兜底）

---

## 核心特性

1. **纯本地代码树工作台（零脚本 / 零网络依赖）**：
   - 支持直接选择本地文件 / 整个项目文件夹（`webkitdirectory`）或拖拽目录进入侧边栏，自动过滤 `.git`、`node_modules`、`dist`、`target` 等忽略目录与二进制文件。
   - 支持手动粘贴框 `Ctrl+V` 解析 BlockClip 代码文本（兼容多文件、多切片与嵌套反引号），不依赖受限环境下的 `navigator.clipboard.readText()`。
   - 交互式文件清单，自动高亮并默认取消勾选 `.env` / 私钥等敏感文件。
   - **始终可见的全局导出格式切换**：随时在 **📦 ZIP 目录树** 与 **📄 单文件 Markdown（含 ASCII 目录树 + 自适应围栏）** 之间切换，同时提供 **🚀 注入当前 AI 对话** 与 **⬇ 下载** 双通道。
2. **长文本智能转文件**：
   - 在侧边栏或 AI 网页对话框直接 `Ctrl+V` 超长纯文本（默认 ≥ 4000 字），自动提取首行生成文件名并转为 `.txt`/`.md`/`.json`/`.csv`/`.py`/`.log` 附件（网页端支持一键「改贴原文」）。
   - 在网页端粘贴 BlockClip 代码时弹出轻量固定视口胶囊，点击打包 ZIP / 单文件 MD 后自动注入附件并清理输入框中的原文。
3. **页面 0 常驻按钮，零卡顿**：
   - 网页稳态下不注入常驻悬浮按钮，不运行持续 `MutationObserver` / `ResizeObserver` / 定时器。
4. **可选进阶：本地 IDE 直连（Native Messaging）**：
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
