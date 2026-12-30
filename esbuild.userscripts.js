const esbuild = require('esbuild')
const path = require('node:path')

const TARGETS = [
  {
    entry: 'userscript/src/entries/blockclip-to-zip-gemini.js',
    outfile: 'userscript/blockclip-to-zip.user.js',
    banner: `// ==UserScript==
// @name         BlockClip to ZIP for Gemini & AI Studio (丝滑无闪烁 Pro)
// @namespace    https://github.com/symudo/block-clip
// @version      3.1.11
// @description  将 BlockClip 复制的代码还原为目录层级并打包为 ZIP（或单文件 Markdown 附件），内置原生流式 DEFLATE 压缩引擎(零CDN/彻底修复沙箱卡死)，融合【Shadow DOM 对话框外框磁吸秒传】+【全程可视化进度 HUD】+【粘贴无闪烁/原生Input/自动兜底】+【聊天框自动转附件】+【四边半隐藏自由吸附】+【双脚本并排防卡顿协同】，100% 兼容 Chrome/Edge/Firefox 与 Trusted Types
// @author       六月的雨
// @license      MIT
// @match        *://gemini.google.com/*
// @match        *://aistudio.google.com/*
// @match        *://ai.dev/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=gemini.google.com
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_getClipboard
// @grant        GM.getClipboard
// @grant        unsafeWindow
// @run-at       document-idle
// @noframes
// ==/UserScript==`
  },
  {
    entry: 'userscript/src/entries/blockclip-to-zip-chatgpt.js',
    outfile: 'userscript/blockclip-to-zip-chatgpt.user.js',
    banner: `// ==UserScript==
// @name         BlockClip to ZIP for ChatGPT (丝滑无闪烁 Pro)
// @namespace    https://github.com/symudo/block-clip
// @version      1.1.5
// @description  专为 ChatGPT 网页版（chatgpt.com / chat.openai.com）定制的代码还原与原生流式压缩打包助手：将 BlockClip 复制的代码还原为目录层级并打包为 ZIP（或单文件 Markdown 附件），内置零 CDN 流式 DEFLATE 压缩引擎，融合【Shadow DOM 对话框外框磁吸秒传】+【全程可视化进度 HUD】+【粘贴/原生上传/拖放三通道自动兜底】+【聊天框自动转附件】+【四边半隐藏自由吸附】+【双脚本并排协同防卡顿】，100% 兼容 Chrome/Edge/Firefox 与 Trusted Types
// @author       六月的雨
// @license      MIT
// @match        *://chatgpt.com/*
// @match        *://*.chatgpt.com/*
// @match        *://chat.openai.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=chatgpt.com
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_getClipboard
// @grant        GM.getClipboard
// @grant        unsafeWindow
// @run-at       document-idle
// @noframes
// ==/UserScript==`
  },
  {
    entry: 'userscript/src/entries/paste-as-file-gemini.js',
    outfile: 'userscript/paste-as-file-gemini.user.js',
    banner: `// ==UserScript==
// @name         剪贴板/长文本转文件粘贴助手 (Gemini & AI Studio 全浏览器丝滑终极版 Pro)
// @namespace    https://serdarvural.dev/userscripts
// @version      8.3.11
// @description  全原生 DOM 构建(100% 兼容 TrustedHTML CSP)：融合【Shadow DOM 对话框外框磁吸秒传】+【四边半隐藏悬浮面板】+【原生超长粘贴自动转附件】+【与 BlockClip 双脚本并排防卡顿协同】，支持粘贴模式(零遮罩闪烁)/拖拽模式/自动兜底切换。
// @author       Serdar Vural / 六月的雨
// @license      MIT
// @icon         data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A//www.w3.org/2000/svg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Crect%20width%3D%2724%27%20height%3D%2724%27%20rx%3D%275%27%20fill%3D%27%231e8e3e%27/%3E%3Cpath%20d%3D%27M8%205.5h5.2L17%209.3V18a1.2%201.2%200%200%201-1.2%201.2H8A1.2%201.2%200%200%201%206.8%2018V6.7A1.2%201.2%200%200%201%208%205.5z%27%20fill%3D%27%23fff%27/%3E%3Cpath%20d%3D%27M9.2%2012h5.4M9.2%2014.4h5.4M9.2%2016.8h3.2%27%20stroke%3D%27%231e8e3e%27%20stroke-width%3D%271.2%27%20stroke-linecap%3D%27round%27/%3E%3C/svg%3E
// @match        *://gemini.google.com/*
// @match        *://aistudio.google.com/*
// @match        *://ai.dev/*
// @grant        GM_getClipboard
// @grant        GM.getClipboard
// @grant        unsafeWindow
// @run-at       document-idle
// @noframes
// ==/UserScript==`
  },
  {
    entry: 'userscript/src/entries/paste-as-file-chatgpt.js',
    outfile: 'userscript/paste-as-file-chatgpt.user.js',
    banner: `// ==UserScript==
// @name         剪贴板/长文本转文件粘贴助手 (ChatGPT 网页版 Pro)
// @namespace    https://chatgpt.com/userscripts
// @version      1.2.5
// @description  把剪贴板或长文本一键变成文件附件塞进 ChatGPT 输入框：Shadow DOM 对话框外框磁吸秒传 + 四边半隐藏悬浮面板 + 原生超长粘贴自动转附件 + 双脚本并排协同防卡顿。纯原生 DOM 构建，兼容 Trusted Types / 严格 CSP；支持 粘贴 / 拖拽 / 文件框 / 自动兜底 四种投递模式。
// @author       Serdar Vural / 六月的雨
// @license      MIT
// @icon         data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A//www.w3.org/2000/svg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Crect%20width%3D%2724%27%20height%3D%2724%27%20rx%3D%275%27%20fill%3D%27%2310a37f%27/%3E%3Cpath%20d%3D%27M8%205.5h5.2L17%209.3V18a1.2%201.2%200%200%201-1.2%201.2H8A1.2%201.2%200%200%201%206.8%2018V6.7A1.2%201.2%200%200%201%208%205.5z%27%20fill%3D%27%23fff%27/%3E%3Cpath%20d%3D%27M9.2%2012h5.4M9.2%2014.4h5.4M9.2%2016.8h3.2%27%20stroke%3D%27%2310a37f%27%20stroke-width%3D%271.2%27%20stroke-linecap%3D%27round%27/%3E%3C/svg%3E
// @match        *://chatgpt.com/*
// @match        *://*.chatgpt.com/*
// @match        *://chat.openai.com/*
// @grant        GM_getClipboard
// @grant        GM.getClipboard
// @grant        unsafeWindow
// @run-at       document-idle
// @noframes
// ==/UserScript==`
  }
]

async function buildUserscripts() {
  const rootDir = __dirname
  await Promise.all(
    TARGETS.map((target) =>
      esbuild.build({
        entryPoints: [path.resolve(rootDir, target.entry)],
        outfile: path.resolve(rootDir, target.outfile),
        bundle: true,
        format: 'iife',
        minify: false,
        platform: 'browser',
        target: ['es2020'],
        charset: 'utf8',
        legalComments: 'none',
        banner: {
          js: `${target.banner}\n`
        }
      })
    )
  )
}

buildUserscripts().catch((err) => {
  console.error(err)
  process.exit(1)
})
