#!/usr/bin/env node
/**
 * Builds the 4 standalone companion userscripts from userscript/src/ using esbuild.
 *
 * Usage:
 *   node userscript/build.mjs          # Build and write userscript/*.user.js
 *   node userscript/build.mjs --check  # Verify userscript/*.user.js are up to date
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const CHECK_ONLY = process.argv.includes('--check')

const TARGETS = [
  {
    name: 'blockclip-to-zip.user.js',
    entry: path.join(__dirname, 'src/entries/blockclip-to-zip.js'),
    out: path.join(__dirname, 'blockclip-to-zip.user.js'),
    header: `// ==UserScript==
// @name         BlockClip to ZIP for Gemini & AI Studio (Pro)
// @name:zh-CN   BlockClip to ZIP for Gemini & AI Studio (丝滑无闪烁 Pro)
// @namespace    https://github.com/symudo/block-clip
// @version      3.1.12
// @description  Restores BlockClip-copied code into directory trees and packs them as ZIP or single-file Markdown attachments with a zero-CDN native streaming DEFLATE engine, Shadow DOM composer-docked instant upload, progress HUD, auto-fallback delivery, chat paste interception, 4-edge docking, bilingual EN/ZH UI, and WCAG 2.2 AA accessibility.
// @description:zh-CN  将 BlockClip 复制的代码还原为目录层级并打包为 ZIP（或单文件 Markdown 附件），内置原生流式 DEFLATE 压缩引擎(零CDN/彻底修复沙箱卡死)，融合【Shadow DOM 对话框外框磁吸秒传】+【全程可视化进度 HUD】+【粘贴无闪烁/原生Input/自动兜底】+【聊天框自动转附件】+【四边半隐藏自由吸附】+【双脚本并排防卡顿协同】+【中英双语与无障碍支持】，100% 兼容 Chrome/Edge/Firefox 与 Trusted Types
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
    name: 'blockclip-to-zip-chatgpt.user.js',
    entry: path.join(__dirname, 'src/entries/blockclip-to-zip-chatgpt.js'),
    out: path.join(__dirname, 'blockclip-to-zip-chatgpt.user.js'),
    header: `// ==UserScript==
// @name         BlockClip to ZIP for ChatGPT (Pro)
// @name:zh-CN   BlockClip to ZIP for ChatGPT (丝滑无闪烁 Pro)
// @namespace    https://github.com/symudo/block-clip
// @version      1.1.6
// @description  Restores BlockClip-copied code into directory trees and packs them as ZIP or single-file Markdown attachments for ChatGPT (chatgpt.com / chat.openai.com) with a zero-CDN streaming DEFLATE engine, Shadow DOM composer-docked instant upload, progress HUD, 3-channel auto-fallback (paste/input/drop), chat paste interception, 4-edge docking, bilingual EN/ZH UI, and WCAG 2.2 AA accessibility.
// @description:zh-CN  专为 ChatGPT 网页版（chatgpt.com / chat.openai.com）定制的代码还原与原生流式压缩打包助手：将 BlockClip 复制的代码还原为目录层级并打包为 ZIP（或单文件 Markdown 附件），内置零 CDN 流式 DEFLATE 压缩引擎，融合【Shadow DOM 对话框外框磁吸秒传】+【全程可视化进度 HUD】+【粘贴/原生上传/拖放三通道自动兜底】+【聊天框自动转附件】+【四边半隐藏自由吸附】+【双脚本并排协同防卡顿】+【中英双语与无障碍支持】，100% 兼容 Chrome/Edge/Firefox 与 Trusted Types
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
    name: 'paste-as-file-gemini.user.js',
    entry: path.join(__dirname, 'src/entries/paste-as-file-gemini.js'),
    out: path.join(__dirname, 'paste-as-file-gemini.user.js'),
    header: `// ==UserScript==
// @name         Paste as File Helper for Gemini & AI Studio (Pro)
// @name:zh-CN   剪贴板/长文本转文件粘贴助手 (Gemini & AI Studio 全浏览器丝滑终极版 Pro)
// @namespace    https://serdarvural.dev/userscripts
// @version      8.3.12
// @description  Pure native DOM (100% TrustedHTML CSP compatible): converts clipboard or long text into file attachments on Gemini & AI Studio with Shadow DOM composer-docked upload, 4-edge floating panel, long-paste interception, dual-script coordination with BlockClip, bilingual EN/ZH UI, and WCAG 2.2 AA accessibility.
// @description:zh-CN  全原生 DOM 构建(100% 兼容 TrustedHTML CSP)：融合【Shadow DOM 对话框外框磁吸秒传】+【四边半隐藏悬浮面板】+【原生超长粘贴自动转附件】+【与 BlockClip 双脚本并排防卡顿协同】+【中英双语与无障碍支持】，支持粘贴模式(零遮罩闪烁)/拖拽模式/自动兜底切换。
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
    name: 'paste-as-file-chatgpt.user.js',
    entry: path.join(__dirname, 'src/entries/paste-as-file-chatgpt.js'),
    out: path.join(__dirname, 'paste-as-file-chatgpt.user.js'),
    header: `// ==UserScript==
// @name         Paste as File Helper for ChatGPT (Pro)
// @name:zh-CN   剪贴板/长文本转文件粘贴助手 (ChatGPT 网页版 Pro)
// @namespace    https://chatgpt.com/userscripts
// @version      1.2.6
// @description  Converts clipboard or long text into file attachments for ChatGPT with Shadow DOM composer-docked instant upload, 4-edge floating panel, long-paste interception, dual-script coordination with BlockClip, 4 delivery modes (paste/drop/input/auto), bilingual EN/ZH UI, and WCAG 2.2 AA accessibility.
// @description:zh-CN  把剪贴板或长文本一键变成文件附件塞进 ChatGPT 输入框：Shadow DOM 对话框外框磁吸秒传 + 四边半隐藏悬浮面板 + 原生超长粘贴自动转附件 + 双脚本并排协同防卡顿 + 中英双语与无障碍支持。纯原生 DOM 构建，兼容 Trusted Types / 严格 CSP；支持 粘贴 / 拖拽 / 文件框 / 自动兜底 四种投递模式。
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

const GENERATED_NOTICE =
  '// NOTE: Auto-generated from userscript/src/ via `pnpm run build:userscripts`. Do not edit directly.'

async function buildTarget(target) {
  const result = await esbuild.build({
    entryPoints: [target.entry],
    bundle: true,
    format: 'iife',
    minify: false,
    target: ['es2020'],
    charset: 'utf8',
    write: false,
    logLevel: 'silent'
  })

  if (result.errors.length > 0) {
    throw new Error(`esbuild failed for ${target.name}: ${result.errors.map((e) => e.text).join('; ')}`)
  }

  const body = result.outputFiles[0].text.replace(/\r\n/g, '\n')
  return `${target.header}\n\n${GENERATED_NOTICE}\n\n${body}`
}

async function main() {
  let stale = false
  for (const target of TARGETS) {
    const built = await buildTarget(target)
    if (CHECK_ONLY) {
      const existing = fs.existsSync(target.out) ? fs.readFileSync(target.out, 'utf8').replace(/\r\n/g, '\n') : null
      if (existing !== built) {
        console.error(`[stale] userscript/${target.name} is out of date. Run \`pnpm run build:userscripts\`.`)
        stale = true
      } else {
        console.log(`[ok] userscript/${target.name}`)
      }
    } else {
      fs.writeFileSync(target.out, built, 'utf8')
      const kb = (Buffer.byteLength(built, 'utf8') / 1024).toFixed(1)
      console.log(`[built] userscript/${target.name} (${kb} KB)`)
    }
  }

  if (CHECK_ONLY && stale) {
    process.exitCode = 1
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
