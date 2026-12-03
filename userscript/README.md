# BlockClip 配套油猴脚本集 (Tampermonkey Userscripts)

专为 AI 网页对话端深度定制的 **四套独立油猴脚本**，覆盖 **Google Gemini / Google AI Studio** 与 **ChatGPT 网页版** 两大平台，支持「**BlockClip 代码目录树还原打包 ZIP/MD**」与「**剪贴板/长文本一键转文件秒传**」两类高频场景，且**同平台双脚本可同时开启、零冲突、零卡顿协同工作**。

| 脚本文件 | 类型 | 适配平台 | 版本 | 默认投递策略 | 一键安装 / 源码 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [`blockclip-to-zip.user.js`](./blockclip-to-zip.user.js) | **BlockClip to ZIP** | **Google Gemini** (`gemini.google.com`) & **Google AI Studio** (`aistudio.google.com` / `ai.dev`) | `v3.1.3` | 粘贴优先（支持 粘贴 / 原生上传 / 自动兜底） | [Raw 直链](https://raw.githubusercontent.com/symudo/block-clip/main/userscript/blockclip-to-zip.user.js) |
| [`blockclip-to-zip-chatgpt.user.js`](./blockclip-to-zip-chatgpt.user.js) | **BlockClip to ZIP** | **ChatGPT 网页版** (`chatgpt.com` / `chat.openai.com`) | `v1.1.0` | **自动兜底**（按 粘贴 → 原生上传 → 拖放 三通道回退并记忆） | [Raw 直链](https://raw.githubusercontent.com/symudo/block-clip/main/userscript/blockclip-to-zip-chatgpt.user.js) |
| [`paste-as-file-gemini.user.js`](./paste-as-file-gemini.user.js) | **长文本转文件助手** | **Google Gemini** (`gemini.google.com`) & **Google AI Studio** (`aistudio.google.com` / `ai.dev`) | `v8.3.3` | 粘贴优先（支持 粘贴 / 拖拽 / 自动兜底） | [Raw 直链](https://raw.githubusercontent.com/symudo/block-clip/main/userscript/paste-as-file-gemini.user.js) |
| [`paste-as-file-chatgpt.user.js`](./paste-as-file-chatgpt.user.js) | **长文本转文件助手** | **ChatGPT 网页版** (`chatgpt.com` / `chat.openai.com`) | `v1.2.0` | **自动兜底**（按 文件框 → 粘贴 → 拖拽 三通道回退并记忆） | [Raw 直链](https://raw.githubusercontent.com/symudo/block-clip/main/userscript/paste-as-file-chatgpt.user.js) |

---

## 🤝 同页双脚本零卡顿 & 零冲突协同架构

在同一个网页中同时启用「**BlockClip to ZIP**」与「**长文本转文件助手**」时，四套脚本均内置以下深度优化，彻底杜绝长对话流式输出时的页面卡顿与事件互抢：

1. **按需短窗 DOM 监听（告别常驻全树扫描）**：
   - 不再在 `document.body` 上常驻全树 `MutationObserver`；仅在页面初始化、SPA 路由跳转（`navigatesuccess` / `popstate` / `hashchange`）或按钮失效时开启 5 秒短窗监听，工具栏内嵌按钮挂载稳定后立即 `disconnect()`。
   - 巡检间隔收敛至 `3.5s`，内嵌稳态下仅执行零回流的 `isConnected` 检查，每 3 轮才执行一次可见性校验；标签页切到后台（`visibilitychange`）时自动暂停观察者与定时器。
   - 主题监听器彻底移除高频触发的 `style` 属性监听（仅监听 `class` / `data-theme` / `data-color-scheme`），隐藏态关闭 `backdrop-filter` 避免额外合成层开销。
2. **宿主隔离与附件检测互认（零假阳性）**：
   - **Gemini / AI Studio 组**：`blockclip-to-zip-root` ↔ `gemini-txt-helper-host` 双向互认忽略；
   - **ChatGPT 组**：`blockclip-to-zip-chatgpt-root` ↔ `chatgpt-txt-helper-host` 双向互认忽略；
   - 附件挂载观察者优先锁定输入区局部容器，并严格排除自身宿主、对方脚本宿主与主输入框正文，避免把对方的 HUD 提示或粘贴正文误判为附件上传成功。
3. **粘贴拦截智能分工**：
   - 在对话框粘贴 **BlockClip 代码格式**（多文件 `File:` 或大体积单文件代码块）时，长文本助手自动识别并**放行**给 BlockClip 脚本打包还原目录树；
   - 粘贴 **普通超长文本**（日志、报错堆栈、长文章等）时，BlockClip 脚本自动放行给长文本助手转为 `.txt`/`.md` 附件。
4. **UI 位置与快捷键零冲突**：
   - 侧边标签默认位置上下错开：`TXT 助手` 位于 `42%`，`ZIP 助手` 位于 `56%`（均可自由上下拖动记忆）；
   - 快捷键完全错开：
     - **BlockClip to ZIP**：`Alt + B`（开关面板）、`Alt + Shift + Z`（剪贴板一键打包秒传）
     - **长文本转文件助手**：`Alt + T`（开关面板）、`Ctrl + Shift + V`（macOS 支持 `Cmd/Ctrl + Shift + V`）/ `Alt + Shift + V`（剪贴板一键转文件秒传）

---

## 🌟 核心特性一览

### A. BlockClip to ZIP 系列（`blockclip-to-zip*.user.js`）
- **零 CDN 原生流式 DEFLATE 压缩**：内置浏览器原生 `CompressionStream('deflate-raw')` 压缩引擎（标准 CRC32 / PKZIP 帧头 / 7-bit DOS 年份钳制 / 4GB 与 65535 文件上限校验），无外部依赖，不支持环境自动平滑降级为 `Native STORE`。
- **围栏感知解析与切片合并**：精准识别 `File: path/to/file.ext` 与自适应反引号/波浪线围栏（忽略代码块内假 `File:` 与未闭合游离围栏），自动净化路径穿越、按目录层级还原，并自动合并同文件多个行号切片。
- **双导出模式**：支持 **📦 ZIP 压缩包** 与 **📄 单文件 .md**（附带 ASCII 目录树与自适应反引号围栏，适合绕过平台单次文件数限制）。
- **大文本内存直通 & 敏感文件防护**：超 250 KB 自动内存直通不阻塞文本框渲染；自动标出 `.env`、私钥、证书并支持一键排除重打包；64 KB 极速预检杜绝数 MB 普通文本粘贴卡顿。

### B. 剪贴板/长文本转文件粘贴助手系列（`paste-as-file-*.user.js`）
- **工具栏内嵌秒传 + 侧边悬浮面板**：在输入栏内嵌 **`📄 粘贴为文件`**（ChatGPT 版为 **`📄 文件`**）按钮，并配备右侧可拖动 `TXT 助手` 面板，支持自定义文件名与扩展名（`.txt` / `.md` / `.json` / `.csv` / `.py` / `.log`）。
- **超长原生粘贴自动拦截**：在聊天框直接 `Ctrl+V` 超过阈值字数的普通文本时，自动拦截并转为文件附件（可自由配置字数阈值，范围 `200 ~ 200000`）。
- **智能首行命名 & 安全清洗**：自动截取前 1024 字符首行生成安全文件名（Unicode 码点安全截断不劈断 Emoji，支持纯扩展名如 `.md` 快捷指定后缀）。
- **多通道投递与防丢失校验**：粘贴 / 拖拽 / 原生文件框 / 自动兜底，并带附件挂载校验，杜绝静默失败丢失文本。
- **100% 兼容 Trusted Types / 严格 CSP**：全原生 DOM + `adoptedStyleSheets` 构建，零 `innerHTML` / `eval` / 外部 CDN。

---

## 🚀 安装步骤

1. **准备浏览器脚本管理器**：
   确保浏览器已安装 [Tampermonkey](https://www.tampermonkey.net/)、[Violentmonkey](https://violentmonkey.github.io/) 或 [ScriptCat](https://scriptcat.org/)。
2. **按需点击上方表格中的 Raw 直链安装**（或新建脚本复制对应 `.user.js` 源码保存）：
   - **Gemini / AI Studio 常用组合**：`blockclip-to-zip.user.js` + `paste-as-file-gemini.user.js`
   - **ChatGPT 网页版常用组合**：`blockclip-to-zip-chatgpt.user.js` + `paste-as-file-chatgpt.user.js`
   - 四份脚本可全部同时安装，各自按域名隔离运行，互不冲突。
