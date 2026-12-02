# BlockClip to ZIP 油猴脚本 (Tampermonkey Userscript)

专为 AI 网页对话端深度定制的代码还原、原生流式压缩打包与无闪烁秒传增强脚本，现已提供 **两套独立脚本**（各自拥有独立 DOM 宿主与偏好存储键，可按需同时安装、互不干扰）：

| 脚本文件 | 适配平台 | 版本 | 默认投递策略 |
| :--- | :--- | :--- | :--- |
| [`blockclip-to-zip.user.js`](./blockclip-to-zip.user.js) | **Google Gemini** (`gemini.google.com`) & **Google AI Studio** (`aistudio.google.com` / `ai.dev`) | `v3.1.2` | 粘贴优先（支持 粘贴 / 原生上传 / 自动兜底） |
| [`blockclip-to-zip-chatgpt.user.js`](./blockclip-to-zip-chatgpt.user.js) | **ChatGPT 网页版** (`chatgpt.com` / `chat.openai.com`) | `v1.0.0` | **自动兜底**（按 粘贴 → 原生上传 → 拖放 三通道自动回退并记忆成功通道） |

---

## 🌟 核心特性

### 1. 📂 目录层级还原与零 CDN 原生流式压缩引擎
- **零外部依赖原生 DEFLATE 压缩**：内置浏览器原生 `CompressionStream('deflate-raw')` 流式压缩引擎（自动计算标准 CRC32 与 PKZIP 帧头，带 7-bit DOS 年份钳制与 4GB / 65535 文件上限校验），彻底摆脱第三方 CDN 依赖与沙箱卡死；不支持环境自动平滑降级为 `Native STORE`。
- **智能 Markdown 切割与切片合并**：围栏感知解析器精准提取 `File: path/to/file.ext` 及其自适应反引号/波浪线围栏（忽略代码块内部的 `File:` 字样），自动净化路径穿越、还原深层目录结构，并将同一文件的多个片段（如 `lines 10-25`、`lines 50-80`）附带对应语言注释分隔合并入同一文件。
- **双导出模式随心切换**：
  - **📦 ZIP 压缩包模式**：自动还原完整目录树，适合 AI 理解项目工程结构。
  - **📄 单文件 .md 模式**：自动构建带 ASCII 目录树与自适应围栏的代码合集包（Gemini 场景下可绕过单次 ZIP 文件数限制）。

### 2. ⚡ 工具栏内嵌秒传 & 全程可视化进度 HUD
- **工具栏原生内嵌按钮**：直接在聊天输入框底部工具栏内嵌 **`📦 粘贴为ZIP`** / **`📄 粘贴为MD`** 按钮（若插槽不可用或 React 重绘遮挡，自动平滑降级为可上下拖动的悬浮按钮，SPA 切对话自动重挂载）。
- **多通道无闪烁附件投递**：
  - **Gemini & AI Studio 版**：支持 **⚡ 粘贴（默认，零闪烁）** / **📂 原生上传** / **🔄 自动兜底**。
  - **ChatGPT 专属版**：深度适配 React + ProseMirror 架构（`#prompt-textarea` `contenteditable` 与 `textarea` 回退），支持 **🔄 自动（默认，粘贴 → 原生上传 → 拖放三通道自动回退并记忆成功通道）**、**⚡ 粘贴**、**📂 原生上传**（兼容 React 原生 `HTMLInputElement.prototype.files` setter）、**🧲 拖放**（合成 `dragenter`/`dragover`/`drop` 并在失败时补发 `dragleave` 清理蒙层），且附件渲染校验严格排除输入框正文与自身 Shadow DOM，杜绝假阳性。
- **全程可视化进度 HUD**：解析、压缩、上传每一阶段均有顶部毛玻璃进度条与百分比反馈，并自动跟随页面深浅色主题切换。

### 3. 🚀 极速直通、聊天框智能感知与自由拖动
- **全键盘闭环**：
  - **`Alt + Shift + Z`**：无需展开面板，直接读取剪贴板 -> 解析打包 -> 秒传附件（与 IDE 插件 `Alt+Shift+S` / `Alt+Shift+X` 无缝衔接）。
  - **`Alt + B`**：一键展开 / 收起右侧 `ZIP 助手` 面板。
  - **`Esc`**：快速收起面板（重命名输入框内按 `Esc` 仅取消重命名，兼容中文输入法组合态）。
- **聊天框粘贴自动感知**：在对话框中直接粘贴多文件或大体积单文件 BlockClip 代码时，底部浮现 **`[ ⚡ 转为附件秒传 ]`** 胶囊（也可在偏好设置中开启“聊天框粘贴 BlockClip 自动转附件”，在 ChatGPT 中可抢先接管并避免自动转成普通 `pasted.txt`）。
- **侧边标签与面板上下自由拖动**：按住右侧 `ZIP 助手` 侧边标签或面板标题栏可任意上下拖动并持久化记忆位置；卡片文件名支持瞬时重命名；面板内隔离 `Ctrl/Cmd+Enter` 防止误发对话消息。

### 4. 🛡️ 跨浏览器兼容与极致安全防线
- **100% 兼容 Chrome / Edge / Firefox**：通过 `@grant unsafeWindow` 与 `cloneInto` 穿透 Firefox Xray Vision 沙箱。
- **大文本内存直通**：文本超过 250 KB 自动走内存直通区，文本框仅渲染前 2400 字符预览，杜绝大文本 DOM 卡顿。
- **敏感文件识别与一键排除**：自动标出 `.env`、私钥、证书文件（保留 `.env.example` 等安全模板），支持一键排除并立即锁态防抖重打包，杜绝误发敏感文件。
- **100% 免疫 Trusted Types**：全量采用原生 DOM API 构建，零 `innerHTML`。

---

## 🚀 安装步骤

1. **准备浏览器脚本管理器**：
   确保浏览器已安装 [Tampermonkey](https://www.tampermonkey.net/)、[Violentmonkey](https://violentmonkey.github.io/) 或 [ScriptCat](https://scriptcat.org/)。
2. **按需安装对应平台脚本**：
   - 打开脚本管理器控制面板，点击 **“新建脚本”**；
   - **Gemini / AI Studio 用户**：复制 [`blockclip-to-zip.user.js`](./blockclip-to-zip.user.js) 的全部代码并粘贴保存；
   - **ChatGPT 网页版用户**：复制 [`blockclip-to-zip-chatgpt.user.js`](./blockclip-to-zip-chatgpt.user.js) 的全部代码并粘贴保存。
   - 两份脚本可同时安装，互不冲突。

---

## 💡 使用指南

| 场景 | 推荐操作 |
| :--- | :--- |
| **极速秒传（最推荐）** | 在 IDE 用 BlockClip 复制好代码后，切到 Gemini / AI Studio / ChatGPT，直接点击输入框旁的 **`📦 粘贴为ZIP`** 按钮或按 **`Alt + Shift + Z`**。 |
| **精细筛选与重命名** | 点击屏幕右侧 **`ZIP 助手`** 标签（或按 **`Alt + B`**）展开面板，勾选/排除文件、修改附件文件名，再点 **“⚡ 一键添加到附件”** 或 **“💾 下载”**。 |
| **聊天框直接 Ctrl+V** | 直接在对话框按 `Ctrl+V` 粘贴代码，点击底部弹出的 **`[ ⚡ 转为附件秒传 ]`** 胶囊（或在设置开启自动拦截转换）。 |
| **绕过 ZIP 文件数限制** | 文件数量较多时，在面板顶部切换为 **`📄 单文件 .md`** 模式后秒传。 |
