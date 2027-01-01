# BlockClip 配套油猴脚本集 (Tampermonkey Userscripts)

专为 AI 网页对话端深度定制的 **四套独立油猴脚本**，覆盖 **Google Gemini / Google AI Studio** 与 **ChatGPT 网页版** 两大平台，支持「**BlockClip 代码目录树还原打包 ZIP/MD**」与「**剪贴板/长文本一键转文件秒传**」两类高频场景，且**同平台双脚本可同时开启、零冲突、零卡顿协同工作**。

| 脚本文件 | 类型 | 适配平台 | 版本 | 默认投递策略 | 一键安装 / 源码 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [`blockclip-to-zip.user.js`](./blockclip-to-zip.user.js) | **BlockClip to ZIP** | **Google Gemini** (`gemini.google.com`) & **Google AI Studio** (`aistudio.google.com` / `ai.dev`) | `v3.1.13` | **自动**（按 快速粘贴 → 文件上传 自动回退并记忆） | [Raw 直链](https://raw.githubusercontent.com/symudo/block-clip/main/userscript/blockclip-to-zip.user.js) |
| [`blockclip-to-zip-chatgpt.user.js`](./blockclip-to-zip-chatgpt.user.js) | **BlockClip to ZIP** | **ChatGPT 网页版** (`chatgpt.com` / `chat.openai.com`) | `v1.1.7` | **自动**（按 快速粘贴 → 文件上传 → 拖放 三通道回退并记忆） | [Raw 直链](https://raw.githubusercontent.com/symudo/block-clip/main/userscript/blockclip-to-zip-chatgpt.user.js) |
| [`paste-as-file-gemini.user.js`](./paste-as-file-gemini.user.js) | **长文本转文件助手** | **Google Gemini** (`gemini.google.com`) & **Google AI Studio** (`aistudio.google.com` / `ai.dev`) | `v8.3.13` | **自动**（首选快速粘贴，失败自动切换拖放 / 文件上传） | [Raw 直链](https://raw.githubusercontent.com/symudo/block-clip/main/userscript/paste-as-file-gemini.user.js) |
| [`paste-as-file-chatgpt.user.js`](./paste-as-file-chatgpt.user.js) | **长文本转文件助手** | **ChatGPT 网页版** (`chatgpt.com` / `chat.openai.com`) | `v1.2.7` | **自动**（按 文件上传 → 快速粘贴 → 拖放 三通道回退并记忆） | [Raw 直链](https://raw.githubusercontent.com/symudo/block-clip/main/userscript/paste-as-file-chatgpt.user.js) |

---

## 🤝 同页双脚本零卡顿 & 零冲突协同架构

在同一个网页中同时启用「**BlockClip to ZIP**」与「**长文本转文件助手**」时，四套脚本均内置以下深度优化，彻底杜绝长对话流式输出时的页面卡顿与事件互抢：

1. **全系 Shadow DOM 对话框外框磁吸 & 零卡顿监听（告别切对话丢按钮/乱飞）**：
   - **四套脚本统一架构**：彻底脱离站点 React / Angular 输入框内部 DOM，快捷按钮直接置于各自 **Shadow DOM** 中，通过 `ResizeObserver`（自动跳过 `display: contents` 包装层并联动侧栏容器）+ GPU `translate3d` **自动磁吸在对话框外框边缘并排对齐**（ChatGPT 位于输入框正上方右沿，Gemini 对话/Spark 模式位于输入框左下角，Gemini Agent 模式与 AI Studio 因底边紧贴视口自动翻转至左上角外沿；支持 Spark 分栏双输入框随焦点无缝跟随，双开自动错位零重叠），无论切模式、切对话、侧边栏开关还是官方前端改版，绝不消失、绝不遮挡、绝不飞到页面侧边。
   - 仅在切对话、导航点击、发送消息或锚点缺失时开启短窗监听，稳态下断开 `MutationObserver`；标签页切后台（`visibilitychange`）时自动暂停所有观察者与定时器，主题监听移除高频 `style` 属性监听。
2. **宿主隔离与附件检测互认（零假阳性）**：
   - **Gemini / AI Studio 组**：`blockclip-to-zip-root` ↔ `gemini-txt-helper-host` 双向互认忽略；
   - **ChatGPT 组**：`blockclip-to-zip-chatgpt-root` ↔ `chatgpt-txt-helper-host` 双向互认忽略；
   - 附件挂载观察者优先锁定输入区局部容器，并严格排除自身宿主、对方脚本宿主与主输入框正文，避免把对方的 HUD 提示或粘贴正文误判为附件上传成功。
3. **粘贴拦截智能分工（`data-bc-auto-intercept` 实时协议）**：
   - BlockClip 在宿主节点实时暴露 `data-bc-auto-intercept="1"|"0"` 开关状态：仅当 BlockClip **开启**「聊天框粘贴自动转附件」且粘贴内容为 **BlockClip 代码格式**时，长文本助手自动放行由 BlockClip 打包 ZIP/MD 秒传；若 BlockClip 未开启该开关，超长文本仍由长文本助手兜底转为文件附件，彻底杜绝双放行导致长文直接糊进输入框。
   - 粘贴 **普通超长文本**（包括从 Word/WPS/网页复制时伴生预览图项的长文本）时，均由长文本助手自动转为 `.txt`/`.md` 附件；纯截图与本地文件依然 100% 放行给站点原生上传。
4. **极简贴边半隐藏、四边自由吸附 & 快捷键零冲突**：
   - 边缘按钮瘦身为极简 `TXT` / `ZIP` 标签，默认停靠右侧上下错开（`42%` / `54%`）且**平时自动半隐藏仅露 `7px` 色条**，不遮挡右侧滚动条，鼠标悬停即平滑完整滑出；
   - 支持**上下左右四边自由拖动吸附**（贴左/右自动竖排、贴上/下自动横排，记忆所在边与位置），点击后主面板**自动跟随所贴边缘就近弹出**；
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
- **多通道上传与防丢失校验**：支持自动 / 快速粘贴 / 拖放 / 文件上传，并带附件挂载校验，杜绝静默失败丢失文本。
- **100% 兼容 Trusted Types / 严格 CSP**：全原生 DOM + `adoptedStyleSheets` 构建，零 `innerHTML` / `eval` / 外部 CDN。

---

## 🚀 安装步骤

1. **准备浏览器脚本管理器**：
   确保浏览器已安装 [Tampermonkey](https://www.tampermonkey.net/)、[Violentmonkey](https://violentmonkey.github.io/) 或 [ScriptCat](https://scriptcat.org/)。
2. **按需点击上方表格中的 Raw 直链安装**（或新建脚本复制对应 `.user.js` 源码保存）：
   - **Gemini / AI Studio 常用组合**：`blockclip-to-zip.user.js` + `paste-as-file-gemini.user.js`
   - **ChatGPT 网页版常用组合**：`blockclip-to-zip-chatgpt.user.js` + `paste-as-file-chatgpt.user.js`
   - 四份脚本可全部同时安装，各自按域名隔离运行，互不冲突。
