// ==UserScript==
// @name         BlockClip to ZIP for ChatGPT (丝滑无闪烁 Pro)
// @namespace    https://github.com/symudo/block-clip
// @version      1.1.7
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
// ==/UserScript==

;(() => {
  if (window.top !== window.self) return

  const HOST_ID = 'blockclip-to-zip-chatgpt-root'
  const INLINE_BTN_ID = 'blockclip-chatgpt-paste-as-zip-btn'
  const TXT_HELPER_HOST_ID = 'chatgpt-txt-helper-host'
  const TXT_HELPER_BTN_ID = 'chatgpt-paste-as-file-btn'
  if (document.getElementById(HOST_ID)) return

  const STORAGE_KEY = 'blockclip_to_zip_chatgpt_prefs_v1'
  const SCRIPT_VERSION = 'v1.1.7'
  const DOCK_SYNC_EVENT = 'blockclip-chatgpt-dock-sync'
  const LARGE_TEXT_THRESHOLD = 250 * 1024
  const SINGLE_FILE_INTERCEPT_MIN_CHARS = 4096
  const PREVIEW_CHAR_LIMIT = 2400
  const SINGLE_MODE_VERIFY_MS = 1200
  const PRIMARY_TIMEOUT_MS = 1300
  const FALLBACK_TIMEOUT_MS = 900
  const POST_INJECT_CLEANUP_MS = 800
  const SWEEP_MS = 800
  const MISSING_EDITOR_GRACE_MS = 350
  const OBSERVER_THROTTLE_MS = 180
  const OBSERVER_WINDOW_MS = 4000
  const DRAG_THRESHOLD_PX = 5
  const ZIP_MAX_ENTRIES = 65535
  const ZIP_MAX_UINT32 = 0xffffffff

  const IS_FIREFOX = /firefox/i.test(navigator.userAgent)

  const rawWin =
    (typeof unsafeWindow !== 'undefined' && (unsafeWindow.wrappedJSObject || unsafeWindow)) ||
    window.wrappedJSObject ||
    window
  const unwrap = (el) => (el?.wrappedJSObject ? el.wrappedJSObject : el)
  const isNode = (n) => Boolean(n) && typeof n.nodeType === 'number'
  const isElement = (n) => isNode(n) && n.nodeType === 1
  const SHARED_ENCODER = new TextEncoder()

  const VALID_UPLOAD_MODES = new Set(['auto', 'paste', 'input', 'drop'])
  const VALID_EXPORT_MODES = new Set(['zip', 'single_md'])
  const VALID_EDGES = new Set(['left', 'right', 'top', 'bottom'])
  const BASE_STRATEGIES = ['paste', 'input', 'drop']

  const DEFAULT_PREFS = {
    uploadMode: 'auto',
    exportMode: 'zip',
    autoPackOnPaste: true,
    skipBinaryPlaceholders: true,
    autoCloseAfterInject: true,
    autoInterceptChatPaste: false,
    autoDismissPastePill: true,
    sideTabEdge: 'right',
    sideTabPosPct: 54
  }

  function clampNumber(val, min, max, fallback) {
    const n = Number(val)
    if (!Number.isFinite(n)) return fallback
    return Math.min(max, Math.max(min, n))
  }

  function sanitizePrefs(rawObj) {
    const src = rawObj && typeof rawObj === 'object' && !Array.isArray(rawObj) ? rawObj : {}
    const legacyTop = src.sideTabPosPct !== undefined ? src.sideTabPosPct : src.sideTabTopPct
    return {
      uploadMode: VALID_UPLOAD_MODES.has(src.uploadMode) ? src.uploadMode : DEFAULT_PREFS.uploadMode,
      exportMode: VALID_EXPORT_MODES.has(src.exportMode) ? src.exportMode : DEFAULT_PREFS.exportMode,
      autoPackOnPaste: typeof src.autoPackOnPaste === 'boolean' ? src.autoPackOnPaste : DEFAULT_PREFS.autoPackOnPaste,
      skipBinaryPlaceholders:
        typeof src.skipBinaryPlaceholders === 'boolean'
          ? src.skipBinaryPlaceholders
          : DEFAULT_PREFS.skipBinaryPlaceholders,
      autoCloseAfterInject:
        typeof src.autoCloseAfterInject === 'boolean' ? src.autoCloseAfterInject : DEFAULT_PREFS.autoCloseAfterInject,
      autoInterceptChatPaste:
        typeof src.autoInterceptChatPaste === 'boolean'
          ? src.autoInterceptChatPaste
          : DEFAULT_PREFS.autoInterceptChatPaste,
      autoDismissPastePill:
        typeof src.autoDismissPastePill === 'boolean' ? src.autoDismissPastePill : DEFAULT_PREFS.autoDismissPastePill,
      sideTabEdge: VALID_EDGES.has(src.sideTabEdge) ? src.sideTabEdge : DEFAULT_PREFS.sideTabEdge,
      sideTabPosPct: clampNumber(legacyTop, 5, 95, DEFAULT_PREFS.sideTabPosPct)
    }
  }

  function loadPrefs() {
    try {
      let raw = typeof GM_getValue === 'function' ? GM_getValue(STORAGE_KEY, null) : null
      if (!raw) raw = localStorage.getItem(STORAGE_KEY)
      if (!raw) return { ...DEFAULT_PREFS }
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
      return sanitizePrefs(parsed)
    } catch {
      return { ...DEFAULT_PREFS }
    }
  }

  function savePrefs(p) {
    try {
      const serialized = JSON.stringify(sanitizePrefs(p))
      if (typeof GM_setValue === 'function') GM_setValue(STORAGE_KEY, serialized)
      localStorage.setItem(STORAGE_KEY, serialized)
    } catch {}
  }

  const prefs = loadPrefs()

  const BOOL_PROPS = new Set(['disabled', 'checked', 'readOnly', 'hidden', 'multiple', 'selected'])

  function safeEl(tag, props, ...children) {
    const el = document.createElement(tag)
    if (props) {
      for (const [key, val] of Object.entries(props)) {
        if (val === undefined || val === null) continue
        if (key === 'className') el.className = val
        else if (key === 'style' && typeof val === 'object') Object.assign(el.style, val)
        else if (key === 'dataset' && typeof val === 'object') Object.assign(el.dataset, val)
        else if (key.startsWith('on') && typeof val === 'function') el.addEventListener(key.slice(2).toLowerCase(), val)
        else if (key === 'textContent') el.textContent = String(val)
        else if (key === 'value') el.value = String(val)
        else if (BOOL_PROPS.has(key)) el[key] = Boolean(val)
        else el.setAttribute(key, String(val))
      }
    }
    for (const child of children) {
      if (child === undefined || child === null || child === false) continue
      if (typeof child === 'string' || typeof child === 'number') {
        el.appendChild(document.createTextNode(String(child)))
      } else if (isNode(child)) {
        el.appendChild(child)
      } else if (Array.isArray(child)) {
        for (const item of child) {
          if (isNode(item)) el.appendChild(item)
          else if (item !== undefined && item !== null && item !== false) {
            el.appendChild(document.createTextNode(String(item)))
          }
        }
      }
    }
    return el
  }

  function nextPaint() {
    return new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        resolve()
      }
      const fallback = setTimeout(finish, 50)
      requestAnimationFrame(() => {
        clearTimeout(fallback)
        setTimeout(finish, 0)
      })
    })
  }

  function encodeUtf8(str) {
    return SHARED_ENCODER.encode(str)
  }

  function utf8ByteLength(str) {
    if (!str) return 0
    let bytes = 0
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i)
      if (code < 0x80) {
        bytes += 1
      } else if (code < 0x800) {
        bytes += 2
      } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        const next = str.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4
          i++
        } else {
          bytes += 3
        }
      } else {
        bytes += 3
      }
    }
    return bytes
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
    const k = 1024
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1)
    return `${parseFloat((bytes / k ** i).toFixed(2))} ${sizes[i]}`
  }

  function isVisibleOnce(el) {
    if (!el || !el.isConnected) return false
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) return false
    try {
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false
      if (parseFloat(cs.opacity) <= 0.01) return false
    } catch {}
    return true
  }

  function lastVisible(selectors, excludeSelector = null, root = document) {
    for (const sel of selectors) {
      let nodes
      try {
        nodes = root.querySelectorAll(sel)
      } catch {
        continue
      }
      for (let i = nodes.length - 1; i >= 0; i--) {
        const node = nodes[i]
        if (excludeSelector && node.closest?.(excludeSelector)) continue
        if (isVisibleOnce(node)) return node
      }
    }
    return null
  }

  function querySelectorAllDeep(selector, root = document, results = [], budget = { remaining: 4000 }) {
    if (!root || budget.remaining <= 0) return results
    try {
      const matched = root.querySelectorAll(selector)
      for (const node of matched) results.push(node)
    } catch {}
    const all = root.querySelectorAll('*')
    for (const el of all) {
      if (--budget.remaining <= 0) break
      if (el.id === HOST_ID || el.id === TXT_HELPER_HOST_ID) continue
      if (el.shadowRoot) querySelectorAllDeep(selector, el.shadowRoot, results, budget)
    }
    return results
  }

  const EDITOR_SELECTORS = [
    'div.ProseMirror[contenteditable="true"]',
    'div#prompt-textarea.ProseMirror[contenteditable="true"]',
    '#prompt-textarea[contenteditable="true"]',
    'textarea#prompt-textarea',
    'textarea#mobile-composer-prompt',
    'form div[contenteditable="true"][role="textbox"]',
    'div[contenteditable="true"][role="textbox"]',
    'form textarea[data-id="root"]',
    'form textarea[placeholder]',
    'form textarea'
  ]
  const EXCLUDE_EDITOR_SEL = 'dialog, [role="dialog"], [role="search"], [data-testid^="conversation-turn-"]'

  const SITE = {
    defaultStrategy: 'paste',
    findEditor: () => {
      const active = document.activeElement
      if (
        active &&
        isVisibleOnce(active) &&
        !active.disabled &&
        !active.readOnly &&
        !active.closest?.(EXCLUDE_EDITOR_SEL) &&
        EDITOR_SELECTORS.some((s) => active.matches?.(s))
      ) {
        return active
      }
      return lastVisible(EDITOR_SELECTORS, EXCLUDE_EDITOR_SEL)
    },
    findUploadScope: (editor) => {
      if (!editor) return document.body
      const explicit = editor.closest('form[data-type="unified-composer"]') || editor.closest('form')
      if (explicit) return explicit
      let el = editor
      for (let i = 0; i < 5 && el.parentElement; i++) {
        if (el.parentElement === document.body || el.parentElement.tagName === 'MAIN') break
        el = el.parentElement
      }
      return el || document.body
    },
    findComposerBox: (editorArg = null) => {
      const editor = editorArg || SITE.findEditor()
      if (!editor || !editor.isConnected) return null
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280
      const vh = window.innerHeight || document.documentElement.clientHeight || 800
      const isReasonable = (el) => {
        if (!el || !el.isConnected) return false
        const r = el.getBoundingClientRect()
        return r.width >= 180 && r.height >= 36 && r.height <= vh * 0.72
      }
      const bg = editor.closest('#composer-background')
      if (bg && isReasonable(bg)) return bg
      const fieldset = editor.closest('form fieldset')
      if (fieldset && isReasonable(fieldset) && fieldset.getBoundingClientRect().width <= vw * 0.88) {
        return fieldset
      }
      const form = editor.closest('form[data-type="unified-composer"]') || editor.closest('form')
      if (form && isReasonable(form)) {
        const formRect = form.getBoundingClientRect()
        // 当 form 本身即为居中圆角输入框卡片时直接锚定，避免多行换行时误缩到内部文本列
        if (formRect.width <= vw * 0.88) return form
        let cur = editor.parentElement
        let best = form
        while (cur && cur !== form) {
          if (isReasonable(cur)) {
            const cr = cur.getBoundingClientRect()
            if (cr.width >= 240 && cr.width < formRect.width - 24 && cr.height >= formRect.height * 0.7) {
              best = cur
            }
          }
          cur = cur.parentElement
        }
        return best
      }
      if (isReasonable(editor.parentElement)) return editor.parentElement
      return isReasonable(editor) ? editor : null
    }
  }

  let preferredStrategy = SITE.defaultStrategy

  function parseBgLuma(el) {
    if (!el) return null
    try {
      const bg = getComputedStyle(el).backgroundColor
      const m = bg.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i)
      if (m) {
        let alpha = 1
        if (m[4] !== undefined) {
          alpha = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4])
        }
        if (alpha > 0.1) return 0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3])
      }
    } catch {}
    return null
  }

  function isPageDark() {
    const root = document.documentElement
    const body = document.body
    for (const el of [root, body]) {
      if (!el) continue
      const cls = typeof el.className === 'string' ? el.className.toLowerCase().trim() : ''
      if (cls) {
        const tokens = cls.split(/\s+/)
        if (tokens.includes('dark') || tokens.includes('dark-theme') || tokens.includes('theme-dark')) return true
        if (tokens.includes('light') || tokens.includes('light-theme') || tokens.includes('theme-light')) return false
      }
      const dataTheme = (el.getAttribute('data-theme') || el.getAttribute('data-color-scheme') || '').toLowerCase()
      if (dataTheme === 'dark') return true
      if (dataTheme === 'light') return false
    }
    for (const el of [root, body]) {
      if (!el) continue
      try {
        const cs = (getComputedStyle(el).colorScheme || '').trim().toLowerCase()
        if (cs === 'dark') return true
        if (cs === 'light') return false
      } catch {}
    }
    for (const el of [body, root, document.querySelector('main')]) {
      const luma = parseBgLuma(el)
      if (luma !== null) return luma < 128
    }
    return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches)
  }

  async function readClipboardActive() {
    let lastErr = null
    if (typeof GM !== 'undefined' && typeof GM.getClipboard === 'function') {
      try {
        const res = await GM.getClipboard('text/plain')
        if (typeof res === 'string') return res
      } catch (err) {
        lastErr = err
      }
    }
    if (typeof GM_getClipboard === 'function') {
      try {
        const res = await GM_getClipboard('text/plain')
        if (typeof res === 'string') return res
      } catch (err) {
        lastErr = err
      }
    }
    if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      try {
        return await navigator.clipboard.readText()
      } catch (err) {
        lastErr = err
      }
    }
    throw lastErr || new DOMException('NO_CLIPBOARD_API', 'NotAllowedError')
  }

  const FILE_HEADER_REGEX = /^File:\s*(.+?)(?:\s*\((lines?\s*[\d\s,-]+)\))?\s*$/i
  const FENCE_START_REGEX = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/

  function matchFenceStart(line) {
    if (!line) return null
    const m = line.match(FENCE_START_REGEX)
    if (!m) return null
    const fenceStr = m[1]
    const infoStr = (m[2] || '').trim()
    if (fenceStr[0] === '`' && infoStr.includes('`')) return null
    return { fenceChar: fenceStr[0], fenceLen: fenceStr.length, infoStr }
  }

  function buildFenceEndRegex(fenceChar, fenceLen) {
    return new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`)
  }

  function normalizePath(filePath) {
    if (!filePath) return ''
    let normalized = String(filePath).trim()
    if (
      normalized.length >= 2 &&
      normalized[0] === normalized[normalized.length - 1] &&
      (normalized[0] === '`' || normalized[0] === '"' || normalized[0] === "'")
    ) {
      normalized = normalized.slice(1, -1).trim()
    }
    normalized = normalized.replace(/\\/g, '/').replace(/^[a-zA-Z]:\/+/, '')
    const segments = []
    for (const rawSeg of normalized.split('/')) {
      const seg = rawSeg.trim()
      if (!seg || seg === '.') continue
      if (seg === '..') {
        if (segments.length > 0) segments.pop()
        continue
      }
      const cleaned = seg.replace(/[\p{Cc}<>:"|?*]/gu, '_')
      if (cleaned && cleaned !== '.' && cleaned !== '..') segments.push(cleaned)
    }
    return segments.join('/')
  }

  function estimateBlockClipForChat(text) {
    if (!text || text.length < 24) return { match: false, estimatedFiles: 0 }
    // 仅截取前 64KB 做特征预检，避免粘贴数 MB 普通文本时全量 split 阻塞主线程
    const sample = text.length > 65536 ? text.slice(0, 65536) : text
    if (!/file:/i.test(sample)) return { match: false, estimatedFiles: 0 }
    const clean = (sample.charCodeAt(0) === 0xfeff ? sample.slice(1) : sample).replace(/\r\n?/g, '\n')
    if (!/^ {0,3}(`{3,}|~{3,})/m.test(clean)) return { match: false, estimatedFiles: 0 }

    const lines = clean.split('\n')
    const uniquePaths = new Set()
    let headerCount = 0
    let fencedHeaderCount = 0
    let hasPendingHeader = false
    let inFence = false
    let fenceEndRe = null
    let firstNonEmptyLine = null

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (firstNonEmptyLine === null && line.trim() !== '') firstNonEmptyLine = line

      if (inFence) {
        if (fenceEndRe?.test(line)) {
          inFence = false
          fenceEndRe = null
        }
        continue
      }

      const fileMatch = line.match(FILE_HEADER_REGEX)
      if (fileMatch) {
        headerCount++
        hasPendingHeader = true
        const p = normalizePath(fileMatch[1])
        if (p) uniquePaths.add(p)
        continue
      }

      const fence = matchFenceStart(line)
      if (fence) {
        if (hasPendingHeader) {
          fencedHeaderCount++
          hasPendingHeader = false
        }
        inFence = true
        fenceEndRe = buildFenceEndRegex(fence.fenceChar, fence.fenceLen)
        continue
      }

      if (hasPendingHeader && line.trim() === '---') {
        let upcoming = null
        for (let j = i + 1; j < lines.length; j++) {
          if (lines[j].trim() !== '') {
            upcoming = lines[j]
            break
          }
        }
        if (!matchFenceStart(upcoming)) hasPendingHeader = false
      }
    }

    if (headerCount >= 2 && uniquePaths.size >= 1 && fencedHeaderCount >= 1) {
      return { match: true, estimatedFiles: uniquePaths.size }
    }

    if (
      headerCount === 1 &&
      uniquePaths.size === 1 &&
      fencedHeaderCount === 1 &&
      text.length >= SINGLE_FILE_INTERCEPT_MIN_CHARS &&
      firstNonEmptyLine &&
      FILE_HEADER_REGEX.test(firstNonEmptyLine)
    ) {
      return { match: true, estimatedFiles: 1 }
    }

    return { match: false, estimatedFiles: 0 }
  }

  function parseBlockClipText(rawText) {
    if (!rawText || !rawText.trim()) return []
    const normalizedText = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
    const lines = normalizedText.split('\n')
    const results = []
    let currentFile = null
    let inCodeBlock = false
    let fenceEndRegex = null
    let codeLines = []

    function finalizeCurrentFile() {
      if (!currentFile || !currentFile.relativePath) {
        currentFile = null
        inCodeBlock = false
        fenceEndRegex = null
        codeLines = []
        return
      }
      const cleanPath = normalizePath(currentFile.relativePath)
      if (cleanPath) {
        results.push({
          relativePath: cleanPath,
          lineRange: currentFile.lineRange,
          language: currentFile.language || 'plaintext',
          content: codeLines.join('\n'),
          isBinary: Boolean(currentFile.isBinary)
        })
      }
      currentFile = null
      inCodeBlock = false
      fenceEndRegex = null
      codeLines = []
    }

    function nextNonEmptyLine(startIdx) {
      for (let j = startIdx; j < lines.length; j++) {
        if (lines[j].trim() !== '') return lines[j]
      }
      return null
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (inCodeBlock) {
        if (fenceEndRegex?.test(line)) finalizeCurrentFile()
        else codeLines.push(line)
        continue
      }
      const fileMatch = line.match(FILE_HEADER_REGEX)
      if (fileMatch) {
        if (currentFile) {
          if (!currentFile.hasCodeBlock) currentFile.isBinary = true
          finalizeCurrentFile()
        }
        currentFile = {
          relativePath: fileMatch[1].trim(),
          lineRange: fileMatch[2] ? fileMatch[2].trim() : undefined,
          language: 'plaintext',
          isBinary: false,
          hasCodeBlock: false
        }
        continue
      }
      if (currentFile) {
        const fence = matchFenceStart(line)
        if (fence) {
          fenceEndRegex = buildFenceEndRegex(fence.fenceChar, fence.fenceLen)
          const langToken = fence.infoStr ? fence.infoStr.split(/\s+/)[0] : 'plaintext'
          currentFile.language = langToken || 'plaintext'
          currentFile.hasCodeBlock = true
          inCodeBlock = true
          codeLines = []
          continue
        }
        if (line.trim() === '---') {
          const upcoming = nextNonEmptyLine(i + 1)
          if (matchFenceStart(upcoming)) continue
          currentFile.isBinary = true
          finalizeCurrentFile()
        }
      } else {
        const strayFence = matchFenceStart(line)
        if (strayFence) {
          const endRe = buildFenceEndRegex(strayFence.fenceChar, strayFence.fenceLen)
          let closedAt = lines.length - 1
          for (let j = i + 1; j < lines.length; j++) {
            if (endRe.test(lines[j])) {
              closedAt = j
              break
            }
          }
          i = closedAt
        }
      }
    }
    if (currentFile) {
      if (!inCodeBlock && !currentFile.hasCodeBlock) currentFile.isBinary = true
      finalizeCurrentFile()
    }
    return results
  }

  const HASH_COMMENT_EXACT = new Set([
    'dockerfile',
    'makefile',
    'gnumakefile',
    'jenkinsfile',
    '.gitignore',
    '.dockerignore',
    '.env'
  ])
  const HASH_COMMENT_LANGS = new Set([
    'py',
    'pyi',
    'python',
    'sh',
    'bash',
    'zsh',
    'fish',
    'shell',
    'yaml',
    'yml',
    'rb',
    'ruby',
    'pl',
    'perl',
    'r',
    'toml',
    'ini',
    'conf',
    'cfg',
    'properties',
    'ps1',
    'powershell',
    'tf',
    'hcl',
    'dockerfile',
    'makefile'
  ])
  const HTML_COMMENT_LANGS = new Set(['html', 'htm', 'xml', 'svg', 'vue', 'svelte', 'md', 'markdown'])
  const DASH_COMMENT_LANGS = new Set(['sql', 'lua', 'hs', 'haskell', 'elm'])
  const BLOCK_COMMENT_LANGS = new Set(['css', 'scss', 'less'])

  function getCommentBlock(relativePath, language, commentText) {
    const baseName = (relativePath.split('/').pop() || '').toLowerCase()
    const dotIdx = baseName.lastIndexOf('.')
    const ext = dotIdx > 0 ? baseName.slice(dotIdx + 1) : ''
    const key = ext || (language || '').toLowerCase()

    if (
      HASH_COMMENT_EXACT.has(baseName) ||
      baseName.startsWith('dockerfile.') ||
      baseName.startsWith('.env.') ||
      HASH_COMMENT_LANGS.has(key)
    ) {
      return `# ==================== ${commentText} ====================`
    }
    if (HTML_COMMENT_LANGS.has(key)) return `<!-- ==================== ${commentText} ==================== -->`
    if (DASH_COMMENT_LANGS.has(key)) return `-- ==================== ${commentText} ====================`
    if (BLOCK_COMMENT_LANGS.has(key)) return `/* ==================== ${commentText} ==================== */`
    if (key === 'bat' || key === 'cmd') return `REM ==================== ${commentText} ====================`
    return `// ==================== ${commentText} ====================`
  }

  const CODE_SOURCE_EXTS = new Set([
    'ts',
    'tsx',
    'js',
    'jsx',
    'mjs',
    'cjs',
    'py',
    'pyi',
    'java',
    'kt',
    'kts',
    'go',
    'rs',
    'c',
    'cc',
    'cpp',
    'cxx',
    'h',
    'hh',
    'hpp',
    'cs',
    'php',
    'rb',
    'swift',
    'scala',
    'dart',
    'vue',
    'svelte',
    'astro',
    'css',
    'scss',
    'sass',
    'less',
    'html',
    'htm',
    'md',
    'markdown',
    'sql'
  ])

  function isSensitiveFile(relativePath) {
    const lower = relativePath.toLowerCase()
    const base = lower.split('/').pop() || ''
    if (/^\.env(\..+)?$/.test(base)) return !/\.(example|sample|template|dist)$/.test(base)
    if (/\.(pem|key|p12|pfx|jks|keystore|kdbx)$/.test(base)) return true
    if (/^(id_rsa|id_ed25519|id_ecdsa|id_dsa|\.npmrc|\.pypirc|\.netrc|\.htpasswd)$/.test(base)) return true
    if (
      /(secret|credential|private[_-]?key)/.test(base) &&
      !/(\.example|\.sample|\.template|\.mock|\.test\.|\.spec\.)/.test(base)
    ) {
      const dotIdx = base.lastIndexOf('.')
      const ext = dotIdx > 0 ? base.slice(dotIdx + 1) : ''
      if (!ext || !CODE_SOURCE_EXTS.has(ext)) return true
    }
    return false
  }

  function mergeParsedFiles(files) {
    const fileMap = new Map()
    for (const file of files) {
      if (!file.relativePath) continue
      const existing = fileMap.get(file.relativePath)
      if (!existing) {
        fileMap.set(file.relativePath, {
          language: file.language || 'plaintext',
          snippets: [{ lineRange: file.lineRange, content: file.content }],
          isBinary: file.isBinary
        })
      } else {
        const isIncomingEmptyPlaceholder = file.isBinary && !file.content
        const isExistingEmptyPlaceholder = existing.isBinary && existing.snippets.every((s) => !s.content)
        if (isIncomingEmptyPlaceholder && !isExistingEmptyPlaceholder) {
          continue
        }
        if (isExistingEmptyPlaceholder && !isIncomingEmptyPlaceholder) {
          existing.snippets = [{ lineRange: file.lineRange, content: file.content }]
          existing.isBinary = false
        } else {
          existing.snippets.push({ lineRange: file.lineRange, content: file.content })
          if (!file.isBinary) existing.isBinary = false
        }
        if (existing.language === 'plaintext' && file.language && file.language !== 'plaintext') {
          existing.language = file.language
        }
      }
    }

    const mergedList = []
    for (const [relativePath, data] of fileMap.entries()) {
      if (data.isBinary && data.snippets.every((s) => !s.content)) {
        mergedList.push({
          relativePath,
          language: data.language,
          content: '',
          byteSize: 0,
          isBinary: true,
          isSensitive: isSensitiveFile(relativePath),
          snippetsCount: data.snippets.length,
          selected: true
        })
        continue
      }

      let content = ''
      if (data.snippets.length === 1 && !data.snippets[0].lineRange) {
        content = data.snippets[0].content
      } else {
        const sections = []
        for (const snippet of data.snippets) {
          if (snippet.lineRange) {
            sections.push(
              `${getCommentBlock(relativePath, data.language, `BlockClip Snippet (${snippet.lineRange})`)}\n${snippet.content}`
            )
          } else {
            sections.push(snippet.content)
          }
        }
        content = sections.join('\n\n')
      }

      mergedList.push({
        relativePath,
        language: data.language,
        content,
        byteSize: utf8ByteLength(content),
        isBinary: false,
        isSensitive: isSensitiveFile(relativePath),
        snippetsCount: data.snippets.length,
        selected: true
      })
    }

    const dirPrefixes = new Set()
    const usedPaths = new Set()
    for (const item of mergedList) {
      usedPaths.add(item.relativePath)
      const parts = item.relativePath.split('/')
      for (let i = 1; i < parts.length; i++) dirPrefixes.add(parts.slice(0, i).join('/'))
    }
    for (const item of mergedList) {
      if (dirPrefixes.has(item.relativePath)) {
        usedPaths.delete(item.relativePath)
        let candidate = `${item.relativePath}_file`
        let seq = 2
        while (dirPrefixes.has(candidate) || usedPaths.has(candidate)) {
          candidate = `${item.relativePath}_file_${seq++}`
        }
        item.relativePath = candidate
        usedPaths.add(candidate)
      }
    }

    mergedList.sort((a, b) => {
      const aParts = a.relativePath.split('/')
      const bParts = b.relativePath.split('/')
      const minLen = Math.min(aParts.length, bParts.length)
      for (let i = 0; i < minLen; i++) {
        const aIsDir = i < aParts.length - 1
        const bIsDir = i < bParts.length - 1
        if (aIsDir !== bIsDir) return aIsDir ? -1 : 1
        const cmp = aParts[i].localeCompare(bParts[i], undefined, { numeric: true, sensitivity: 'base' })
        if (cmp !== 0) return cmp
      }
      return aParts.length - bParts.length
    })

    return mergedList
  }

  let lastStamp = ''
  let sameSecondSeq = 0

  function inferSmartFilename(files, ext, customName = '') {
    const now = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    const datePart = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
    const timePart = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
    const stamp = `${datePart}_${timePart}`

    if (stamp === lastStamp) sameSecondSeq += 1
    else {
      lastStamp = stamp
      sameSecondSeq = 1
    }
    const timeStem = `${timePart}${sameSecondSeq > 1 ? `_${sameSecondSeq}` : ''}`

    const cleanedCustom = String(customName || '')
      .trim()
      .replace(/[\\/:*?"<>|]/g, '_')
      .replace(/\.(zip|md|txt)$/i, '')
    if (cleanedCustom) return { name: `${cleanedCustom}.${ext}`, timeStem: '' }

    if (files.length > 0) {
      const topDirs = new Set()
      let allInSubdir = true
      for (const f of files) {
        const slashIdx = f.relativePath.indexOf('/')
        if (slashIdx === -1) {
          allInSubdir = false
          break
        }
        topDirs.add(f.relativePath.slice(0, slashIdx))
      }
      if (allInSubdir && topDirs.size === 1) {
        const rootName = Array.from(topDirs)[0].replace(/[^a-zA-Z0-9._\u4e00-\u9fa5-]/g, '_')
        if (rootName && rootName.length <= 40) return { name: `${rootName}_${timeStem}.${ext}`, timeStem }
      }
    }
    return { name: `blockclip_${datePart}_${timeStem}.${ext}`, timeStem }
  }

  const CRC32_TABLE = (() => {
    const table = new Uint32Array(256)
    for (let i = 0; i < 256; i++) {
      let c = i
      for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      table[i] = c >>> 0
    }
    return table
  })()

  function computeCrc32(bytes) {
    let crc = 0xffffffff
    for (let i = 0; i < bytes.length; i++) crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
    return (crc ^ 0xffffffff) >>> 0
  }

  let deflateRawAvailable = typeof CompressionStream === 'function' && typeof Response === 'function'
  let deflateEverSucceeded = false
  let deflateConsecutiveFailures = 0

  async function tryDeflateRaw(bytes) {
    if (!deflateRawAvailable || bytes.length < 64) return null
    let cs
    try {
      cs = new CompressionStream('deflate-raw')
    } catch {
      deflateRawAvailable = false
      return null
    }
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(cs)
      const buf = await new Response(stream).arrayBuffer()
      const out = new Uint8Array(buf)
      deflateEverSucceeded = true
      deflateConsecutiveFailures = 0
      return out.length > 0 && out.length < bytes.length ? out : null
    } catch {
      deflateConsecutiveFailures += 1
      if (!deflateEverSucceeded && deflateConsecutiveFailures >= 3) deflateRawAvailable = false
      return null
    }
  }

  async function createNativeZipBlob(items, onProgress, shouldAbort) {
    if (items.length > ZIP_MAX_ENTRIES) {
      throw new Error(`文件数量超过标准 ZIP 上限 (${ZIP_MAX_ENTRIES})，请分批或切换为单文件 Markdown 模式。`)
    }

    const now = new Date()
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
    const dosYear = Math.min(127, Math.max(0, now.getFullYear() - 1980))
    const dosDate = (dosYear << 9) | ((now.getMonth() + 1) << 5) | now.getDate()

    const localChunks = []
    const centralChunks = []
    let offset = 0
    let usedDeflate = false
    const total = items.length || 1
    let lastReportTs = 0

    for (let idx = 0; idx < items.length; idx++) {
      if (shouldAbort?.()) return null
      const item = items[idx]
      const nameBytes = encodeUtf8(item.relativePath)
      if (nameBytes.length > 0xffff) {
        throw new Error(`文件路径过长，超过 ZIP 规范上限：${item.relativePath.slice(0, 60)}...`)
      }
      const rawBytes = encodeUtf8(item.isBinary && !item.content ? '' : item.content)
      const crc = computeCrc32(rawBytes)
      const uncompressedSize = rawBytes.length

      const compressed = await tryDeflateRaw(rawBytes)
      if (shouldAbort?.()) return null
      const method = compressed ? 8 : 0
      const payloadBytes = compressed || rawBytes
      const compressedSize = payloadBytes.length
      if (compressed) usedDeflate = true
      const nameLen = nameBytes.length

      if (
        uncompressedSize > ZIP_MAX_UINT32 ||
        compressedSize > ZIP_MAX_UINT32 ||
        offset > ZIP_MAX_UINT32 ||
        offset + 30 + nameLen + compressedSize > ZIP_MAX_UINT32
      ) {
        throw new Error('压缩包体积超过标准 ZIP 4GB 上限。')
      }

      const localHdr = new Uint8Array(30)
      const lv = new DataView(localHdr.buffer)
      lv.setUint32(0, 0x04034b50, true)
      lv.setUint16(4, 20, true)
      lv.setUint16(6, 0x0800, true)
      lv.setUint16(8, method, true)
      lv.setUint16(10, dosTime, true)
      lv.setUint16(12, dosDate, true)
      lv.setUint32(14, crc, true)
      lv.setUint32(18, compressedSize, true)
      lv.setUint32(22, uncompressedSize, true)
      lv.setUint16(26, nameLen, true)
      lv.setUint16(28, 0, true)
      localChunks.push(localHdr, nameBytes, payloadBytes)

      const centralHdr = new Uint8Array(46)
      const cv = new DataView(centralHdr.buffer)
      cv.setUint32(0, 0x02014b50, true)
      cv.setUint16(4, 20, true)
      cv.setUint16(6, 20, true)
      cv.setUint16(8, 0x0800, true)
      cv.setUint16(10, method, true)
      cv.setUint16(12, dosTime, true)
      cv.setUint16(14, dosDate, true)
      cv.setUint32(16, crc, true)
      cv.setUint32(20, compressedSize, true)
      cv.setUint32(24, uncompressedSize, true)
      cv.setUint16(28, nameLen, true)
      cv.setUint16(30, 0, true)
      cv.setUint16(32, 0, true)
      cv.setUint16(34, 0, true)
      cv.setUint16(36, 0, true)
      cv.setUint32(38, 0, true)
      cv.setUint32(42, offset, true)
      centralChunks.push(centralHdr, nameBytes)

      offset += 30 + nameLen + compressedSize

      const nowTs = performance.now()
      if (idx === items.length - 1 || nowTs - lastReportTs >= 35) {
        lastReportTs = nowTs
        if (typeof onProgress === 'function') onProgress(Math.round(((idx + 1) / total) * 100), item.relativePath)
        if (idx < items.length - 1) await nextPaint()
      }
    }

    if (shouldAbort?.()) return null

    let centralSize = 0
    for (const chunk of centralChunks) centralSize += chunk.length
    if (centralSize > ZIP_MAX_UINT32) throw new Error('ZIP 中央目录体积超过规范上限。')

    const eocd = new Uint8Array(22)
    const ev = new DataView(eocd.buffer)
    ev.setUint32(0, 0x06054b50, true)
    ev.setUint16(4, 0, true)
    ev.setUint16(6, 0, true)
    ev.setUint16(8, items.length, true)
    ev.setUint16(10, items.length, true)
    ev.setUint32(12, centralSize, true)
    ev.setUint32(16, offset, true)
    ev.setUint16(20, 0, true)

    return {
      blob: new Blob([...localChunks, ...centralChunks, eocd], { type: 'application/zip' }),
      engine: usedDeflate ? 'Native DEFLATE' : 'Native STORE'
    }
  }

  function buildDirectoryTreeText(items) {
    const root = new Map()
    for (const item of items) {
      const parts = item.relativePath.split('/')
      let node = root
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]
        const isFile = i === parts.length - 1
        if (!node.has(part)) node.set(part, isFile ? null : new Map())
        if (!isFile) {
          const next = node.get(part)
          if (next instanceof Map) node = next
        }
      }
    }
    const lines = []
    function walk(map, prefix) {
      const entries = Array.from(map.entries())
      entries.forEach(([name, child], idx) => {
        const isLast = idx === entries.length - 1
        lines.push(`${prefix}${isLast ? '└── ' : '├── '}${name}${child ? '/' : ''}`)
        if (child) walk(child, prefix + (isLast ? '    ' : '│   '))
      })
    }
    walk(root, '')
    return lines.join('\n')
  }

  function buildBacktickFence(text) {
    const matches = text ? text.match(/`{3,}/g) : null
    let fenceLen = 3
    if (matches) {
      for (const m of matches) if (m.length >= fenceLen) fenceLen = m.length + 1
    }
    return '`'.repeat(fenceLen)
  }

  async function createSingleMarkdownBlob(items, onProgress, shouldAbort) {
    const treeText = buildDirectoryTreeText(items)
    const treeFence = buildBacktickFence(treeText)
    const parts = [
      '# BlockClip Project Bundle',
      '',
      `> Total Files: ${items.length}`,
      '',
      '## Directory Structure',
      `${treeFence}text`,
      treeText,
      treeFence,
      '',
      '## Files',
      ''
    ]
    const total = items.length || 1
    let lastReportTs = 0
    for (let idx = 0; idx < items.length; idx++) {
      if (shouldAbort?.()) return null
      const item = items[idx]
      const pathBackticks = item.relativePath.match(/`+/g)
      let inlineTickLen = 1
      if (pathBackticks) {
        for (const m of pathBackticks) if (m.length >= inlineTickLen) inlineTickLen = m.length + 1
      }
      const inlineTicks = '`'.repeat(inlineTickLen)
      const needsPad = item.relativePath.startsWith('`') || item.relativePath.endsWith('`')
      const wrappedPath = needsPad ? ` ${item.relativePath} ` : item.relativePath
      parts.push(`### File: ${inlineTicks}${wrappedPath}${inlineTicks}`)
      if (item.isBinary && !item.content) {
        parts.push('_Binary file placeholder (empty)_', '')
      } else {
        const fence = buildBacktickFence(item.content)
        const lang = item.language && item.language !== 'plaintext' ? item.language : ''
        parts.push(`${fence}${lang}`, item.content, fence, '')
      }
      const nowTs = performance.now()
      if (idx === items.length - 1 || nowTs - lastReportTs >= 35) {
        lastReportTs = nowTs
        if (typeof onProgress === 'function') onProgress(Math.round(((idx + 1) / total) * 100), item.relativePath)
        if (idx < items.length - 1) await nextPaint()
      }
    }
    if (shouldAbort?.()) return null
    return new Blob([parts.join('\n')], { type: 'text/markdown;charset=utf-8' })
  }

  async function buildArtifact(items, exportMode, customName, onProgress, shouldAbort) {
    if (exportMode === 'single_md') {
      const { name, timeStem } = inferSmartFilename(items, 'md', customName)
      const blob = await createSingleMarkdownBlob(items, onProgress, shouldAbort)
      if (!blob) return null
      const file = new File([blob], name, { type: 'text/markdown' })
      return { blob, file, name, timeStem, mime: 'text/markdown', engine: 'Markdown' }
    }
    const { name, timeStem } = inferSmartFilename(items, 'zip', customName)
    const zipRes = await createNativeZipBlob(items, onProgress, shouldAbort)
    if (!zipRes) return null
    const { blob, engine } = zipRes
    const file = new File([blob], name, { type: 'application/zip' })
    return { blob, file, name, timeStem, mime: 'application/zip', engine }
  }

  let isDispatchingSynthetic = false
  let busy = false
  const activeDataTransfers = new Set()
  const touchedFileInputs = new Set()
  let cleanupTimer = null

  function trackDT(dt) {
    if (dt) activeDataTransfers.add(dt)
    return dt
  }

  function clearTrackedDataTransfers() {
    for (const dt of activeDataTransfers) {
      try {
        dt.items?.clear?.()
      } catch {}
      try {
        dt.clearData?.()
      } catch {}
    }
    activeDataTransfers.clear()
  }

  function setNativeInputValue(win, el, nextValue) {
    try {
      const proto = win.HTMLInputElement?.prototype || HTMLInputElement.prototype
      const desc = Object.getOwnPropertyDescriptor(proto, 'value')
      if (desc && typeof desc.set === 'function') {
        desc.set.call(el, nextValue)
        return
      }
    } catch {}
    el.value = nextValue
  }

  function setNativeInputFiles(win, el, fileList) {
    try {
      const proto = win.HTMLInputElement?.prototype || HTMLInputElement.prototype
      const desc = Object.getOwnPropertyDescriptor(proto, 'files')
      if (desc && typeof desc.set === 'function') {
        desc.set.call(el, fileList)
        return
      }
    } catch {}
    el.files = fileList
  }

  function clearSingleFileInput(input) {
    if (!input || !input.isConnected) return
    for (const [win, el] of [
      [rawWin, unwrap(input)],
      [window, input]
    ]) {
      try {
        setNativeInputValue(win, el, '')
        if (el.files && el.files.length > 0) setNativeInputFiles(win, el, new win.DataTransfer().files)
      } catch {}
    }
  }

  function cancelScheduledCleanup() {
    if (cleanupTimer) {
      clearTimeout(cleanupTimer)
      cleanupTimer = null
    }
  }

  function clearAllResiduals() {
    cancelScheduledCleanup()
    clearTrackedDataTransfers()
    if (touchedFileInputs.size > 0) {
      for (const inp of touchedFileInputs) clearSingleFileInput(inp)
      touchedFileInputs.clear()
    }
  }

  function scheduleCleanup(delayMs = POST_INJECT_CLEANUP_MS) {
    cancelScheduledCleanup()
    cleanupTimer = setTimeout(clearAllResiduals, delayMs)
  }

  function dispatchInputEventSafe(el, inputType = '') {
    if (!el) return
    const tryDispatch = (win, target) => {
      if (inputType && typeof win.InputEvent === 'function') {
        const opts = new win.Object()
        opts.bubbles = true
        opts.composed = true
        opts.inputType = inputType
        target.dispatchEvent(new win.InputEvent('input', opts))
        return true
      }
      const opts = new win.Object()
      opts.bubbles = true
      opts.composed = true
      target.dispatchEvent(new win.Event('input', opts))
      return true
    }
    try {
      tryDispatch(rawWin, unwrap(el))
      return
    } catch {}
    try {
      tryDispatch(window, el)
    } catch {}
  }

  function setNativeTextValue(el, nextValue) {
    try {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      const desc = Object.getOwnPropertyDescriptor(proto, 'value')
      if (desc && typeof desc.set === 'function') {
        desc.set.call(el, nextValue)
        return
      }
    } catch {}
    el.value = nextValue
  }

  async function prepareBinaryPayload(file) {
    const needPageFile = rawWin !== window && Boolean(rawWin.File && rawWin.Uint8Array)
    if (!needPageFile) return { pageFile: file, rawFile: file, isPageSide: false }
    try {
      const srcBytes = new Uint8Array(await file.arrayBuffer())
      let pageBytes = null
      if (typeof cloneInto === 'function') {
        try {
          pageBytes = cloneInto(srcBytes, rawWin)
        } catch {}
      }
      if (!pageBytes) {
        pageBytes = new rawWin.Uint8Array(srcBytes.length)
        pageBytes.set(srcBytes)
      }
      const parts = new rawWin.Array()
      parts.push(pageBytes)
      const opts = new rawWin.Object()
      opts.type = file.type || 'application/octet-stream'
      opts.lastModified = file.lastModified || Date.now()
      const pageFile = new rawWin.File(parts, file.name, opts)
      return { pageFile, rawFile: file, isPageSide: true }
    } catch {
      return { pageFile: file, rawFile: file, isPageSide: false }
    }
  }

  function buildDataTransfer(win, fileForWin) {
    const dt = trackDT(new win.DataTransfer())
    dt.items.add(fileForWin)
    return dt
  }

  function dispatchPasteEvent(target, prepared) {
    if (!target) return false
    const tryDispatch = (win, el, fileObj) => {
      const dt = buildDataTransfer(win, fileObj)
      const opts = new win.Object()
      opts.bubbles = true
      opts.cancelable = true
      opts.composed = true
      opts.clipboardData = dt

      const evt = new win.ClipboardEvent('paste', opts)
      if (!evt.clipboardData) {
        try {
          const desc = new win.Object()
          desc.value = dt
          desc.configurable = true
          win.Object.defineProperty(evt, 'clipboardData', desc)
        } catch {}
      } else if (evt.clipboardData.files && evt.clipboardData.files.length === 0 && evt.clipboardData.items) {
        try {
          evt.clipboardData.items.add(fileObj)
          trackDT(evt.clipboardData)
        } catch {}
      }

      isDispatchingSynthetic = true
      try {
        el.dispatchEvent(evt)
      } finally {
        isDispatchingSynthetic = false
      }
      return true
    }

    try {
      if (prepared.isPageSide) return tryDispatch(rawWin, unwrap(target), prepared.pageFile)
      return tryDispatch(window, target, prepared.rawFile)
    } catch {
      try {
        return tryDispatch(window, target, prepared.rawFile)
      } catch {
        return false
      }
    }
  }

  function dispatchDropEvent(target, prepared) {
    if (!target) return false
    const tryDispatch = (win, el, fileObj) => {
      const dt = buildDataTransfer(win, fileObj)
      for (const evType of ['dragenter', 'dragover', 'drop']) {
        const opts = new win.Object()
        opts.bubbles = true
        opts.cancelable = true
        opts.composed = true
        opts.dataTransfer = dt
        const DragCtor = typeof win.DragEvent === 'function' ? win.DragEvent : win.Event
        const evt = new DragCtor(evType, opts)
        if (!evt.dataTransfer) {
          try {
            const desc = new win.Object()
            desc.value = dt
            desc.configurable = true
            win.Object.defineProperty(evt, 'dataTransfer', desc)
          } catch {}
        }
        el.dispatchEvent(evt)
      }
      return true
    }

    try {
      if (prepared.isPageSide) return tryDispatch(rawWin, unwrap(target), prepared.pageFile)
      return tryDispatch(window, target, prepared.rawFile)
    } catch {
      try {
        return tryDispatch(window, target, prepared.rawFile)
      } catch {
        return false
      }
    }
  }

  function dispatchDragLeaveEvent(target) {
    if (!target) return
    const tryLeave = (win, el) => {
      const opts = new win.Object()
      opts.bubbles = true
      opts.cancelable = true
      opts.composed = true
      const DragCtor = typeof win.DragEvent === 'function' ? win.DragEvent : win.Event
      el.dispatchEvent(new DragCtor('dragleave', opts))
    }
    try {
      tryLeave(rawWin, unwrap(target))
      return
    } catch {}
    try {
      tryLeave(window, target)
    } catch {}
  }

  function classifyFileInputAccept(input, file) {
    if (
      !input ||
      !input.isConnected ||
      input.disabled ||
      input.webkitdirectory ||
      input.hasAttribute('webkitdirectory')
    ) {
      return -1
    }
    const accept = (input.getAttribute('accept') || '').trim().toLowerCase()
    const isWildcard = !accept || accept === '*' || accept === '*/*'
    if (isWildcard) return input.multiple ? 1 : 2

    const isZip = file.name.toLowerCase().endsWith('.zip') || file.type === 'application/zip'
    const tokens = accept.split(',').map((s) => s.trim())
    for (const t of tokens) {
      if (t === '*' || t === '*/*') return input.multiple ? 1 : 2
      if (isZip) {
        if (t === '.zip' || t === 'application/zip' || t === 'application/x-zip-compressed') return 0
        if (t === 'application/*') return 3
      } else {
        if (t === '.md' || t === '.txt' || t === 'text/markdown' || t === 'text/plain') return 0
        if (t === 'text/*') return 3
      }
    }
    return -1
  }

  const UPLOADER_HINT_SEL =
    'form[data-type="unified-composer"], form, main, [class*="upload" i], [data-testid*="upload" i], [data-testid*="composer" i]'

  function findValidFileInputs(file, scope) {
    const seen = new Set()
    const scopedEntries = []
    if (scope?.isConnected) {
      let candidates = Array.from(scope.querySelectorAll('input[type="file"]'))
      if (candidates.length === 0) candidates = querySelectorAllDeep('input[type="file"]', scope)
      for (const el of candidates) {
        if (seen.has(el)) continue
        const rank = classifyFileInputAccept(el, file)
        if (rank >= 0) {
          seen.add(el)
          scopedEntries.push({ el, rank })
        }
      }
    }
    if (scopedEntries.length > 0) {
      scopedEntries.sort((a, b) => a.rank - b.rank)
      return scopedEntries.map((item) => item.el)
    }

    const collectFallback = (candidates) => {
      const matched = []
      for (const el of candidates) {
        if (seen.has(el)) continue
        const rank = classifyFileInputAccept(el, file)
        if (rank < 0) continue
        const inRelevantContainer =
          scope === document.body ||
          Boolean(el.closest?.(UPLOADER_HINT_SEL)) ||
          /upload|attach|file/i.test(`${el.name || ''} ${el.id || ''} ${el.getAttribute('aria-label') || ''}`)
        if (!inRelevantContainer) continue
        seen.add(el)
        matched.push({ el, rank })
      }
      return matched
    }

    let fallbackEntries = collectFallback(document.querySelectorAll('input[type="file"]'))
    if (fallbackEntries.length === 0) {
      fallbackEntries = collectFallback(querySelectorAllDeep('input[type="file"]', document, [], { remaining: 4000 }))
    }
    fallbackEntries.sort((a, b) => a.rank - b.rank)
    return fallbackEntries.map((item) => item.el)
  }

  function dispatchNativeFileInput(inputEl, prepared) {
    if (!inputEl || !inputEl.isConnected) return false
    touchedFileInputs.add(inputEl)
    const tryAssign = (win, el, fileObj) => {
      const dt = buildDataTransfer(win, fileObj)
      // 先静默重置 value 防止同名重复上传被 React 忽略
      setNativeInputValue(win, el, '')
      setNativeInputFiles(win, el, dt.files)
      for (const evType of ['input', 'change']) {
        const opts = new win.Object()
        opts.bubbles = true
        opts.composed = true
        el.dispatchEvent(new win.Event(evType, opts))
      }
      return true
    }
    try {
      if (prepared.isPageSide) return tryAssign(rawWin, unwrap(inputEl), prepared.pageFile)
      return tryAssign(window, inputEl, prepared.rawFile)
    } catch {
      try {
        return tryAssign(window, inputEl, prepared.rawFile)
      } catch {
        return false
      }
    }
  }

  const ATTACHMENT_CHIP_SEL = [
    '[data-testid*="attachment" i]',
    '[data-testid*="file-tile" i]',
    '[data-testid*="composer-attachment" i]'
  ].join(', ')

  const ATTACHMENT_REMOVE_BTN_SEL = [
    'button[aria-label*="Remove" i]',
    'button[aria-label*="Delete" i]',
    'button[aria-label*="移除"]',
    'button[aria-label*="删除"]',
    'button[data-testid*="remove" i]'
  ].join(', ')

  const ACTION_AREA_EXCLUDE_SEL = '[data-testid="composer-footer-actions"], [data-testid="composer-trailing-actions"]'
  const NON_ATTACHMENT_BTN_SEL =
    '#composer-submit-button, #composer-plus-btn, [data-testid="send-button"], [data-testid="composer-speech-button"], [data-testid="composer-plus-btn"], [type="submit"]'
  const EDITABLE_EXCLUDE_SEL =
    '#prompt-textarea, textarea, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'

  function escapeCssAttrValue(str) {
    return String(str)
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/[\r\n\f]/g, ' ')
  }

  function buildFileAttrSelector(fileName, timeStem) {
    const parts = []
    if (fileName) {
      const escName = escapeCssAttrValue(fileName)
      parts.push(`[title*="${escName}"]`, `[aria-label*="${escName}"]`)
    }
    if (timeStem && fileName && fileName.includes(timeStem)) {
      const escTime = escapeCssAttrValue(timeStem)
      parts.push(`[title*="${escTime}"]`, `[aria-label*="${escTime}"]`)
    }
    return parts.join(', ')
  }

  function isExcludedVerifyNode(node, hostEl, editor, txtHelperHost = null) {
    if (!node) return true
    const el = node.nodeType === 1 ? node : node.parentElement
    if (!el) return true
    if (hostEl && (el === hostEl || hostEl.contains(el))) return true
    const helperEl = txtHelperHost || document.getElementById(TXT_HELPER_HOST_ID)
    if (helperEl && (el === helperEl || helperEl.contains(el))) return true
    if (el.id === INLINE_BTN_ID || el.closest?.(`#${INLINE_BTN_ID}`)) return true
    if (el.id === TXT_HELPER_BTN_ID || el.closest?.(`#${TXT_HELPER_BTN_ID}`)) return true
    if (editor && (el === editor || editor.contains(el))) return true
    if (el.matches?.(EDITABLE_EXCLUDE_SEL) || el.closest?.(EDITABLE_EXCLUDE_SEL)) return true
    return false
  }

  function countAttachmentSignals(scope, hostEl, editor, txtHelperHost = null) {
    const root = scope?.isConnected ? scope : document.body
    if (!root?.querySelectorAll) return { chipCount: 0, removeBtnCount: 0 }
    let chipCount = 0
    let removeBtnCount = 0
    try {
      for (const el of root.querySelectorAll(ATTACHMENT_CHIP_SEL)) {
        if (isExcludedVerifyNode(el, hostEl, editor, txtHelperHost)) continue
        if (el.closest?.(ACTION_AREA_EXCLUDE_SEL)) continue
        chipCount += 1
      }
    } catch {}
    try {
      for (const btn of root.querySelectorAll(ATTACHMENT_REMOVE_BTN_SEL)) {
        if (isExcludedVerifyNode(btn, hostEl, editor, txtHelperHost)) continue
        if (btn.closest?.(ACTION_AREA_EXCLUDE_SEL)) continue
        if (btn.matches?.(NON_ATTACHMENT_BTN_SEL)) continue
        removeBtnCount += 1
      }
    } catch {}
    return { chipCount, removeBtnCount }
  }

  function countNameHitsInScope(root, fileName, effectiveStem, hostEl, editor, txtHelperHost = null) {
    if (!root) return 0
    const matchesText = (txt) =>
      Boolean(txt && ((fileName && txt.includes(fileName)) || (effectiveStem && txt.includes(effectiveStem))))
    let count = 0
    try {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let cur = walker.nextNode()
      while (cur) {
        if (!isExcludedVerifyNode(cur, hostEl, editor, txtHelperHost)) {
          const val = cur.nodeValue || ''
          if (val && val.length <= 200 && matchesText(val)) count += 1
        }
        cur = walker.nextNode()
      }
    } catch {}
    return count
  }

  function countAttrMatchesInScope(root, attrSel, hostEl, editor, txtHelperHost = null) {
    if (!root?.querySelectorAll || !attrSel) return 0
    let count = 0
    try {
      for (const el of root.querySelectorAll(attrSel)) {
        if (!isExcludedVerifyNode(el, hostEl, editor, txtHelperHost)) count += 1
      }
    } catch {}
    return count
  }

  function createAttachmentWatcher(scope, fileName, timeStem, timeoutMs, hostEl, editor) {
    const effectiveStem = timeStem && fileName && fileName.includes(timeStem) ? timeStem : ''
    const observeRoot = scope?.isConnected ? scope : document.body
    const txtHelperHost = document.getElementById(TXT_HELPER_HOST_ID)
    const attrSel = buildFileAttrSelector(fileName, effectiveStem)
    const beforeCounts = countAttachmentSignals(observeRoot, hostEl, editor, txtHelperHost)
    const beforeAttrCount = countAttrMatchesInScope(observeRoot, attrSel, hostEl, editor, txtHelperHost)
    const beforeNameHits = countNameHitsInScope(observeRoot, fileName, effectiveStem, hostEl, editor, txtHelperHost)
    const nameExistedBefore = beforeNameHits > 0 || beforeAttrCount > 0

    // 基线芯片快照：防止 React 重挂旧附件芯片时造成同名重传假阳性
    const baselineChips = new WeakSet()
    const snapshotChips = (sel) => {
      if (!sel || !observeRoot?.querySelectorAll) return
      try {
        for (const el of observeRoot.querySelectorAll(sel)) {
          if (!isExcludedVerifyNode(el, hostEl, editor, txtHelperHost)) baselineChips.add(el)
        }
      } catch {}
    }
    snapshotChips(ATTACHMENT_CHIP_SEL)
    snapshotChips(ATTACHMENT_REMOVE_BTN_SEL)
    snapshotChips(attrSel)

    let settled = false
    let obs = null
    let timer = null
    let resolveFn = null

    const finish = (ok) => {
      if (settled) return
      settled = true
      if (obs) {
        obs.disconnect()
        obs = null
      }
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      if (resolveFn) resolveFn(ok)
    }

    const isInsideScope = (node) => Boolean(!scope || (isNode(node) && scope.contains(node)))
    const matchesText = (txt) =>
      Boolean(txt && ((fileName && txt.includes(fileName)) || (effectiveStem && txt.includes(effectiveStem))))

    const hasChipIncrease = () => {
      const after = countAttachmentSignals(observeRoot, hostEl, editor, txtHelperHost)
      return after.chipCount > beforeCounts.chipCount || after.removeBtnCount > beforeCounts.removeBtnCount
    }
    const attrIncreased = () =>
      Boolean(attrSel) && countAttrMatchesInScope(observeRoot, attrSel, hostEl, editor, txtHelperHost) > beforeAttrCount
    let lastNameCheckAt = 0
    const nameIncreased = (force = false) => {
      const now = performance.now()
      if (!force && now - lastNameCheckAt < 120) return false
      lastNameCheckAt = now
      return countNameHitsInScope(observeRoot, fileName, effectiveStem, hostEl, editor, txtHelperHost) > beforeNameHits
    }

    const matchesAddedNode = (node) => {
      if (!node || !isInsideScope(node) || isExcludedVerifyNode(node, hostEl, editor, txtHelperHost)) return false
      if (node.nodeType === 3) return !nameExistedBefore && matchesText(node.nodeValue)
      if (node.nodeType !== 1 || baselineChips.has(node)) return false

      const title = node.getAttribute?.('title') || ''
      const label = node.getAttribute?.('aria-label') || ''
      if ((matchesText(title) || matchesText(label)) && (!nameExistedBefore || attrIncreased())) return true
      if (attrSel) {
        try {
          if (node.matches?.(attrSel) && (!nameExistedBefore || attrIncreased())) return true
          for (const child of node.querySelectorAll(attrSel)) {
            if (
              !isExcludedVerifyNode(child, hostEl, editor, txtHelperHost) &&
              !baselineChips.has(child) &&
              (!nameExistedBefore || attrIncreased())
            ) {
              return true
            }
          }
        } catch {}
      }

      if (
        !nameExistedBefore &&
        node !== document.body &&
        node.tagName !== 'MAIN' &&
        countNameHitsInScope(node, fileName, effectiveStem, hostEl, editor, txtHelperHost) > 0
      ) {
        return true
      }

      try {
        const maybeChip =
          node.matches?.(ATTACHMENT_CHIP_SEL) ||
          node.matches?.(ATTACHMENT_REMOVE_BTN_SEL) ||
          Boolean(node.querySelector?.(ATTACHMENT_CHIP_SEL)) ||
          Boolean(node.querySelector?.(ATTACHMENT_REMOVE_BTN_SEL))
        if (maybeChip && hasChipIncrease()) return true
      } catch {}

      return false
    }

    const matchesMutatedTarget = (node) => {
      if (!node || !isInsideScope(node) || isExcludedVerifyNode(node, hostEl, editor, txtHelperHost)) return false
      if (node.nodeType === 3) return !nameExistedBefore && matchesText(node.nodeValue)
      if (node.nodeType !== 1) return false
      const title = node.getAttribute?.('title') || ''
      const label = node.getAttribute?.('aria-label') || ''
      if ((matchesText(title) || matchesText(label)) && (!nameExistedBefore || attrIncreased())) return true
      return hasChipIncrease()
    }

    const promise = new Promise((resolve) => {
      resolveFn = resolve

      obs = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (isExcludedVerifyNode(m.target, hostEl, editor, txtHelperHost)) continue
          if (m.type === 'characterData' || m.type === 'attributes') {
            if (matchesMutatedTarget(m.target)) return finish(true)
          } else {
            for (const node of m.addedNodes) {
              if (matchesAddedNode(node)) return finish(true)
            }
          }
        }
        if (hasChipIncrease() || attrIncreased() || nameIncreased(false)) finish(true)
      })

      if (observeRoot) {
        obs.observe(observeRoot, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['title', 'aria-label', 'data-testid']
        })
      }

      timer = setTimeout(() => {
        finish(hasChipIncrease() || attrIncreased() || nameIncreased(true))
      }, timeoutMs)
    })

    return {
      promise,
      cancel: () => finish(false)
    }
  }

  const CSS_TEXT = `
    :host {
      all: initial;
      position: fixed;
      top: 0;
      left: 0;
      width: 0;
      height: 0;
      z-index: 2147483647;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      font-size: 13px;
      line-height: 1.5;
      color: var(--bc-text);
      --bc-bg: rgba(24, 27, 34, 0.96);
      --bc-surface: rgba(38, 43, 54, 0.88);
      --bc-input-bg: rgba(14, 16, 22, 0.82);
      --bc-border: rgba(255, 255, 255, 0.12);
      --bc-text: #e6edf3;
      --bc-text-dim: #9aa5b4;
      --bc-primary: #047857;
      --bc-primary-hover: #065f46;
      --bc-accent-text: #34d399;
      --bc-success-text: #34d399;
      --bc-error-text: #f87171;
      --bc-warn-bg: rgba(245, 158, 11, 0.14);
      --bc-warn-border: rgba(245, 158, 11, 0.38);
      --bc-warn-text: #fbbf24;
      --bc-shadow: 0 14px 38px rgba(0, 0, 0, 0.52), 0 2px 10px rgba(0, 0, 0, 0.28);
      --bc-scroll-thumb: rgba(255, 255, 255, 0.22);
    }
    :host([data-theme="light"]) {
      --bc-bg: rgba(255, 255, 255, 0.97);
      --bc-surface: rgba(243, 246, 250, 0.95);
      --bc-input-bg: rgba(248, 250, 252, 0.98);
      --bc-border: rgba(15, 23, 42, 0.12);
      --bc-text: #0f172a;
      --bc-text-dim: #475569;
      --bc-accent-text: #065f46;
      --bc-success-text: #065f46;
      --bc-error-text: #b91c1c;
      --bc-warn-bg: rgba(245, 158, 11, 0.12);
      --bc-warn-border: rgba(217, 119, 6, 0.35);
      --bc-warn-text: #92400e;
      --bc-shadow: 0 14px 36px rgba(15, 23, 42, 0.18), 0 2px 10px rgba(15, 23, 42, 0.08);
      --bc-scroll-thumb: rgba(15, 23, 42, 0.22);
    }
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    ::-webkit-scrollbar { width: 6px; height: 6px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: var(--bc-scroll-thumb); border-radius: 999px; }

    .bc-hud {
      position: fixed; top: 18px; left: 50%; transform: translate(-50%, -18px);
      width: min(410px, calc(100vw - 28px)); background: var(--bc-bg); color: var(--bc-text);
      border: 1px solid var(--bc-border); border-radius: 12px; padding: 10px 14px;
      box-shadow: var(--bc-shadow);
      backdrop-filter: none; -webkit-backdrop-filter: none;
      opacity: 0; visibility: hidden; pointer-events: none;
      transition: opacity 0.2s ease, transform 0.22s cubic-bezier(0.16, 1, 0.3, 1), visibility 0.2s;
      z-index: 2147483647; display: flex; flex-direction: column; gap: 6px;
    }
    .bc-hud.show {
      opacity: 1; visibility: visible; transform: translate(-50%, 0);
      backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
    }
    .bc-hud[data-state="success"] { border-color: rgba(16, 185, 129, 0.5); }
    .bc-hud[data-state="error"] { border-color: rgba(239, 68, 68, 0.55); }
    .bc-hud[data-state="warn"] { border-color: rgba(245, 158, 11, 0.55); }
    .bc-hud-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 12.5px; font-weight: 600; }
    .bc-hud-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
    .bc-hud-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bc-hud-pct { font-variant-numeric: tabular-nums; font-size: 11.5px; color: var(--bc-accent-text); flex-shrink: 0; }
    .bc-hud[data-state="success"] .bc-hud-pct { color: var(--bc-success-text); }
    .bc-hud[data-state="error"] .bc-hud-pct { color: var(--bc-error-text); }
    .bc-hud[data-state="warn"] .bc-hud-pct { color: var(--bc-warn-text); }
    .bc-hud-sub { font-size: 11px; color: var(--bc-text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bc-spinner {
      width: 14px; height: 14px; border-radius: 50%;
      border: 2px solid rgba(16, 163, 127, 0.25); border-top-color: #10a37f;
      animation: bcSpin 0.75s linear infinite; flex-shrink: 0;
    }
    @keyframes bcSpin { to { transform: rotate(360deg); } }
    .bc-bar-track { width: 100%; height: 5px; border-radius: 999px; background: rgba(128, 128, 128, 0.22); overflow: hidden; }
    .bc-bar-fill { height: 100%; width: 0%; border-radius: 999px; background: linear-gradient(90deg, #10a37f, #34d399); transition: width 0.14s ease, background 0.2s ease; }
    .bc-hud[data-state="success"] .bc-bar-fill { background: #10b981; }
    .bc-hud[data-state="error"] .bc-bar-fill { background: #ef4444; }
    .bc-hud[data-state="warn"] .bc-bar-fill { background: #f59e0b; }

    .bc-paste-pill {
      position: fixed; bottom: 24px; left: 50%; transform: translate(-50%, 16px);
      background: var(--bc-bg); color: var(--bc-text); border: 1px solid var(--bc-border);
      backdrop-filter: none; -webkit-backdrop-filter: none; border-radius: 999px;
      padding: 7px 10px 7px 14px; box-shadow: var(--bc-shadow); display: flex; align-items: center;
      gap: 10px; font-size: 12px; opacity: 0; visibility: hidden; pointer-events: none;
      transition: opacity 0.2s ease, transform 0.22s ease, visibility 0.2s; z-index: 2147483646;
    }
    .bc-paste-pill.show {
      opacity: 1; visibility: visible; pointer-events: auto; transform: translate(-50%, 0);
      backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
    }
    .bc-pill-btn { border: none; border-radius: 999px; min-height: 24px; padding: 4px 10px; background: var(--bc-primary); color: #fff; font-size: 11px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
    .bc-pill-btn:hover { background: var(--bc-primary-hover); }
    .bc-pill-close { border: none; background: transparent; color: var(--bc-text-dim); cursor: pointer; min-width: 24px; min-height: 24px; padding: 2px 6px; font-size: 13px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; }
    .bc-pill-close:hover { color: var(--bc-text); }

    .bc-side-tab {
      position: fixed; margin: 0;
      min-width: 24px; min-height: 24px;
      background: linear-gradient(180deg, #047857 0%, #065f46 100%); color: #ffffff;
      border: 1px solid rgba(255, 255, 255, 0.24);
      cursor: grab; font-size: 11px; font-weight: 700; letter-spacing: 1px; line-height: 1;
      box-shadow: 0 2px 10px rgba(4, 120, 87, 0.32); user-select: none; touch-action: none;
      opacity: 1; z-index: 2147483645;
      display: inline-flex; align-items: center; justify-content: center;
      transition: opacity 0.14s ease, transform 0.14s ease, border-radius 0.14s ease;
    }
    .bc-side-tab:hover, .bc-side-tab:focus-visible { opacity: 1; }
    .bc-side-tab:focus-visible { outline: 2px solid #ffffff; outline-offset: -3px; }
    .bc-side-tab[data-edge="right"] { writing-mode: vertical-rl; padding: 8px 6px; border-right: none; border-radius: 6px 0 0 6px; transform: translate(calc(100% - 24px), -50%); }
    .bc-side-tab[data-edge="right"]:hover, .bc-side-tab[data-edge="right"]:focus-visible { transform: translate(0, -50%); }
    .bc-side-tab[data-edge="left"] { writing-mode: vertical-rl; padding: 8px 6px; border-left: none; border-radius: 0 6px 6px 0; transform: translate(calc(-100% + 24px), -50%); }
    .bc-side-tab[data-edge="left"]:hover, .bc-side-tab[data-edge="left"]:focus-visible { transform: translate(0, -50%); }
    .bc-side-tab[data-edge="top"] { writing-mode: horizontal-tb; padding: 6px 10px; border-top: none; border-radius: 0 0 6px 6px; transform: translate(-50%, calc(-100% + 24px)); }
    .bc-side-tab[data-edge="top"]:hover, .bc-side-tab[data-edge="top"]:focus-visible { transform: translate(-50%, 0); }
    .bc-side-tab[data-edge="bottom"] { writing-mode: horizontal-tb; padding: 6px 10px; border-bottom: none; border-radius: 6px 6px 0 0; transform: translate(-50%, calc(100% - 24px)); }
    .bc-side-tab[data-edge="bottom"]:hover, .bc-side-tab[data-edge="bottom"]:focus-visible { transform: translate(-50%, 0); }
    .bc-side-tab.dragging { cursor: grabbing; opacity: 1; transition: none; border: 1px solid rgba(255, 255, 255, 0.36); border-radius: 6px; transform: translate(-50%, -50%) !important; }
    .bc-side-tab.hidden { display: none; }

    .bc-composer-dock-btn {
      position: fixed; top: 0; left: 0; margin: 0;
      display: inline-flex; align-items: center; gap: 4px;
      height: 26px; padding: 0 10px; border-radius: 999px;
      background: rgba(16, 163, 127, 0.2); color: #d1fae5;
      border: 1px solid rgba(16, 163, 127, 0.48);
      backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
      font-family: inherit; font-size: 12px; font-weight: 500; line-height: 1;
      white-space: nowrap; cursor: pointer; user-select: none;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22);
      z-index: 2147483644; opacity: 0.92;
      transition: opacity 0.14s ease, background-color 0.14s ease, border-color 0.14s ease, visibility 0.14s ease;
    }
    :host([data-theme="light"]) .bc-composer-dock-btn {
      background: rgba(16, 163, 127, 0.12); color: #065f46;
      border-color: rgba(16, 163, 127, 0.38);
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.08);
    }
    .bc-composer-dock-btn:hover { opacity: 1; background: rgba(16, 163, 127, 0.32); border-color: rgba(16, 163, 127, 0.72); }
    :host([data-theme="light"]) .bc-composer-dock-btn:hover { background: rgba(16, 163, 127, 0.22); border-color: rgba(16, 163, 127, 0.58); }
    .bc-composer-dock-btn.busy { opacity: 0.5; cursor: progress; }
    .bc-composer-dock-btn.hidden { opacity: 0; visibility: hidden; pointer-events: none; }

    .bc-panel {
      position: fixed; right: 16px; top: 50%; transform: none;
      width: 452px; max-width: calc(100vw - 28px); max-height: calc(100vh - 36px);
      background: var(--bc-bg); backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px);
      border: 1px solid var(--bc-border); border-radius: 14px; box-shadow: var(--bc-shadow);
      display: flex; flex-direction: column; overflow: hidden;
      transition: opacity 0.2s ease, transform 0.2s cubic-bezier(0.16, 1, 0.3, 1), visibility 0.2s;
      z-index: 2147483644;
    }
    .bc-panel.dragging { transition: none; }
    .bc-panel.hidden {
      opacity: 0; visibility: hidden; transform: scale(0.96); pointer-events: none;
      backdrop-filter: none; -webkit-backdrop-filter: none;
    }
    .bc-header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 11px 14px; border-bottom: 1px solid var(--bc-border); background: rgba(128, 128, 128, 0.05); flex-shrink: 0;
      cursor: grab; user-select: none; touch-action: none;
    }
    .bc-panel.dragging .bc-header { cursor: grabbing; }
    .bc-title-wrap { display: flex; align-items: center; gap: 7px; min-width: 0; }
    .bc-drag-hint { font-size: 11px; color: var(--bc-text-dim); line-height: 1; }
    .bc-title { font-weight: 600; font-size: 13.5px; color: var(--bc-text); white-space: nowrap; }
    .bc-tag { font-size: 10px; padding: 1px 6px; background: rgba(16, 163, 127, 0.16); color: var(--bc-accent-text); border-radius: 4px; border: 1px solid rgba(16, 163, 127, 0.34); white-space: nowrap; }
    .bc-actions { display: flex; align-items: center; gap: 4px; }
    .bc-icon-btn { background: transparent; border: none; color: var(--bc-text-dim); min-width: 24px; min-height: 24px; padding: 4px 7px; border-radius: 6px; cursor: pointer; font-size: 13px; display: inline-flex; align-items: center; justify-content: center; transition: background 0.15s, color 0.15s; }
    .bc-icon-btn:hover:not(:disabled) { background: rgba(128, 128, 128, 0.14); color: var(--bc-text); }
    .bc-icon-btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .bc-pos-bar { display: none; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; padding: 6px 10px; border-bottom: 1px solid var(--bc-border); background: var(--bc-surface); font-size: 11px; color: var(--bc-text-dim); }
    .bc-pos-bar.open { display: flex; }
    .bc-pos-group { display: inline-flex; align-items: center; gap: 4px; }

    .bc-body { padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; overflow-y: auto; scrollbar-width: thin; scrollbar-color: var(--bc-scroll-thumb) transparent; }
    .bc-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .bc-seg { display: inline-flex; background: var(--bc-surface); border: 1px solid var(--bc-border); border-radius: 8px; padding: 2px; gap: 2px; }
    .bc-seg-btn { border: none; background: transparent; color: var(--bc-text-dim); min-width: 24px; min-height: 24px; padding: 3px 8px; font-size: 11px; font-weight: 500; border-radius: 6px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; transition: all 0.15s; white-space: nowrap; }
    .bc-seg-btn.active { background: var(--bc-primary); color: #fff; }
    .bc-seg-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .bc-quick-btn { border: 1px solid rgba(16, 163, 127, 0.44); background: rgba(16, 163, 127, 0.14); color: var(--bc-success-text); border-radius: 7px; min-height: 24px; padding: 4px 10px; font-size: 11px; font-weight: 600; cursor: pointer; transition: all 0.15s; }
    .bc-quick-btn:hover:not(:disabled) { background: rgba(16, 163, 127, 0.24); }
    .bc-quick-btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .bc-delivery-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-top: 6px; margin-top: 2px; border-top: 1px solid var(--bc-border); font-size: 11.5px; flex-wrap: wrap; }
    .bc-input-header { display: flex; justify-content: space-between; align-items: center; font-size: 11px; color: var(--bc-text-dim); margin-bottom: 4px; }
    .bc-paste-btn { color: var(--bc-accent-text); background: transparent; border: none; cursor: pointer; font-size: 11px; font-weight: 500; min-height: 24px; padding: 2px 6px; border-radius: 4px; display: inline-flex; align-items: center; }
    .bc-paste-btn:hover:not(:disabled) { text-decoration: underline; }
    .bc-paste-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .bc-large-badge { display: none; align-items: center; justify-content: space-between; gap: 8px; font-size: 11px; padding: 5px 9px; margin-bottom: 5px; border-radius: 6px; background: rgba(16, 163, 127, 0.14); border: 1px solid rgba(16, 163, 127, 0.34); color: var(--bc-accent-text); }
    .bc-textarea { width: 100%; height: 104px; background: var(--bc-input-bg); border: 1px solid var(--bc-border); border-radius: 8px; padding: 9px; color: var(--bc-text); font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; resize: vertical; outline: none; transition: border-color 0.18s; scrollbar-width: thin; scrollbar-color: var(--bc-scroll-thumb) transparent; }
    .bc-textarea:focus { border-color: var(--bc-primary); }
    .bc-btn-primary { width: 100%; padding: 8px 14px; background: var(--bc-primary); border: none; border-radius: 8px; color: #fff; font-weight: 600; font-size: 12.5px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px; transition: background 0.15s; }
    .bc-btn-primary:hover:not(:disabled) { background: var(--bc-primary-hover); }
    .bc-btn-primary:disabled { opacity: 0.65; cursor: not-allowed; }

    .bc-inline-progress { display: none; flex-direction: column; gap: 5px; padding: 8px 10px; border-radius: 8px; background: var(--bc-surface); border: 1px solid var(--bc-border); }
    .bc-inline-progress.show { display: flex; }
    .bc-inline-progress-head { display: flex; justify-content: space-between; align-items: center; font-size: 11.5px; font-weight: 500; gap: 8px; }
    .bc-inline-progress-msg { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bc-inline-progress-pct { font-variant-numeric: tabular-nums; color: var(--bc-accent-text); flex-shrink: 0; }

    .bc-alert { display: none; padding: 7px 10px; border-radius: 8px; font-size: 11px; background: var(--bc-warn-bg); border: 1px solid var(--bc-warn-border); color: var(--bc-warn-text); align-items: center; justify-content: space-between; gap: 8px; }
    .bc-alert-btn { border: 1px solid currentColor; background: transparent; color: inherit; font-size: 10.5px; min-width: 24px; min-height: 24px; padding: 2px 7px; border-radius: 5px; cursor: pointer; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; }
    .bc-alert-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .bc-result-box { padding: 11px; background: var(--bc-surface); border: 1px solid var(--bc-border); border-radius: 10px; display: none; flex-direction: column; gap: 9px; }
    .bc-summary-row { display: flex; justify-content: space-between; align-items: center; font-size: 12px; font-weight: 600; }
    .bc-stat-badge { color: var(--bc-success-text); background: rgba(16, 185, 129, 0.14); border: 1px solid rgba(16, 185, 129, 0.32); padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; }

    .bc-file-card { padding: 9px 11px; border-radius: 8px; border: 1px solid var(--bc-border); background: var(--bc-input-bg); display: flex; align-items: center; gap: 10px; }
    .bc-file-card.dimmed { opacity: 0.45; pointer-events: none; }
    .bc-file-icon { font-size: 22px; flex-shrink: 0; }
    .bc-file-info { flex: 1; min-width: 0; }
    .bc-name-input { width: 100%; background: transparent; border: 1px solid transparent; border-radius: 4px; color: var(--bc-text); font-size: 12.5px; font-weight: 600; padding: 2px 5px; margin-left: -5px; outline: none; text-overflow: ellipsis; }
    .bc-name-input:hover { border-color: var(--bc-border); }
    .bc-name-input:focus { background: var(--bc-surface); border-color: var(--bc-primary); }
    .bc-file-desc { font-size: 11px; color: var(--bc-text-dim); margin-top: 1px; }

    .bc-button-group { display: flex; gap: 8px; }
    .bc-btn-sub { flex: 1; padding: 7px 10px; border-radius: 7px; font-size: 12px; font-weight: 500; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 5px; transition: all 0.15s; border: 1px solid var(--bc-border); background: rgba(128, 128, 128, 0.08); color: var(--bc-text); }
    .bc-btn-sub:hover:not(:disabled) { background: rgba(128, 128, 128, 0.16); }
    .bc-btn-sub:disabled { opacity: 0.55; cursor: not-allowed; }
    .bc-btn-inject { background: rgba(16, 163, 127, 0.18); border-color: rgba(16, 163, 127, 0.46); color: var(--bc-success-text); font-weight: 600; }
    .bc-btn-inject:hover:not(:disabled) { background: rgba(16, 163, 127, 0.28); }

    .bc-tree-toggle { font-size: 11px; color: var(--bc-text-dim); cursor: pointer; display: flex; align-items: center; justify-content: space-between; padding: 3px 0; user-select: none; }
    .bc-tree-toggle:hover { color: var(--bc-text); }
    .bc-tree-list { max-height: 155px; overflow-y: auto; background: var(--bc-input-bg); border: 1px solid var(--bc-border); border-radius: 6px; padding: 5px 6px; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; display: none; flex-direction: column; gap: 2px; scrollbar-width: thin; scrollbar-color: var(--bc-scroll-thumb) transparent; }
    .bc-tree-item { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 2px 4px; border-radius: 4px; color: var(--bc-text); }
    .bc-tree-item:hover { background: rgba(128, 128, 128, 0.1); }
    .bc-tree-item.dimmed { opacity: 0.5; }
    .bc-tree-left { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
    .bc-tree-check { accent-color: var(--bc-primary); cursor: pointer; flex-shrink: 0; }
    .bc-tree-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bc-tree-dir { color: var(--bc-text-dim); }
    .bc-tree-badges { display: flex; align-items: center; gap: 5px; flex-shrink: 0; }
    .bc-tree-badge { font-size: 10px; color: var(--bc-text-dim); }
    .bc-tree-warn { font-size: 9.5px; padding: 0 4px; border-radius: 3px; background: var(--bc-warn-bg); color: var(--bc-warn-text); border: 1px solid var(--bc-warn-border); }

    .bc-settings { display: none; flex-direction: column; gap: 6px; padding: 9px 10px; background: var(--bc-surface); border: 1px solid var(--bc-border); border-radius: 8px; font-size: 11.5px; }
    .bc-settings.open { display: flex; }
    .bc-setting-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; cursor: pointer; user-select: none; color: var(--bc-text); }
    .bc-setting-row input { accent-color: var(--bc-primary); cursor: pointer; }
    .bc-footer-hint { font-size: 10.5px; color: var(--bc-text-dim); text-align: center; padding-top: 2px; }
  `

  function boot() {
    if (document.getElementById(HOST_ID)) return

    const hostEl = document.createElement('div')
    hostEl.id = HOST_ID
    ;(document.body || document.documentElement).appendChild(hostEl)

    const shadow = hostEl.attachShadow({ mode: 'closed' })
    try {
      if ('adoptedStyleSheets' in shadow && typeof CSSStyleSheet === 'function') {
        const sheet = new CSSStyleSheet()
        sheet.replaceSync(CSS_TEXT)
        shadow.adoptedStyleSheets = [sheet]
      } else {
        throw new Error('fallback')
      }
    } catch {
      const styleEl = document.createElement('style')
      styleEl.textContent = CSS_TEXT
      shadow.appendChild(styleEl)
    }

    let themeRafId = 0
    function syncTheme() {
      const nextTheme = isPageDark() ? 'dark' : 'light'
      if (hostEl.getAttribute('data-theme') !== nextTheme) hostEl.setAttribute('data-theme', nextTheme)
    }
    function scheduleSyncTheme() {
      if (themeRafId) return
      themeRafId = requestAnimationFrame(() => {
        themeRafId = 0
        syncTheme()
      })
    }
    function syncAutoInterceptAttr() {
      hostEl.dataset.bcAutoIntercept = prefs.autoInterceptChatPaste ? '1' : '0'
    }
    syncTheme()
    syncAutoInterceptAttr()

    let isOpen = false
    let panelManuallyDragged = false
    let autoCloseTimer = null
    let isTreeExpanded = false
    let rawTextMemory = null
    let parsedFiles = []
    let currentArtifact = null
    let currentArtifactUrl = null
    let customFileName = ''
    let outerBusy = false
    let innerBusy = false
    let repackToken = 0
    let repackTimer = null
    let hudHideTimer = null
    let pastePillTimer = null
    let pastePillVisible = false
    let pastePillHovered = false
    let pastePillFocused = false
    let pendingChatPasteText = ''
    let pendingChatPasteTarget = null

    let dockBtn = null
    let observedComposerBox = null
    let missingEditorSince = 0
    let lastDockKey = ''
    let lastObservedHref = location.href

    function revokeCurrentUrl() {
      if (currentArtifactUrl) {
        URL.revokeObjectURL(currentArtifactUrl)
        currentArtifactUrl = null
      }
    }

    function applyDockTabPosition(el, edge, posPct, marginPx = 12) {
      if (!el) return
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280
      const vh = window.innerHeight || document.documentElement.clientHeight || 800
      el.dataset.edge = edge
      el.style.left = 'auto'
      el.style.right = 'auto'
      el.style.top = 'auto'
      el.style.bottom = 'auto'
      if (edge === 'left' || edge === 'right') {
        const halfH = (el.offsetHeight || 44) / 2
        const minY = Math.min(vh / 2, halfH + marginPx)
        const maxY = Math.max(vh / 2, vh - halfH - marginPx)
        const y = Math.min(maxY, Math.max(minY, (posPct / 100) * vh))
        el.style.top = `${Math.round(y)}px`
        el.style[edge] = '0'
      } else {
        const halfW = (el.offsetWidth || 44) / 2
        const minX = Math.min(vw / 2, halfW + marginPx)
        const maxX = Math.max(vw / 2, vw - halfW - marginPx)
        const x = Math.min(maxX, Math.max(minX, (posPct / 100) * vw))
        el.style.left = `${Math.round(x)}px`
        el.style[edge] = '0'
      }
    }

    function positionPanelNearDock(marginPx = 14) {
      if (!panelEl) return
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280
      const vh = window.innerHeight || document.documentElement.clientHeight || 800
      const rect = panelEl.getBoundingClientRect()
      const w = panelEl.offsetWidth || rect.width || 452
      const h = panelEl.offsetHeight || rect.height || 360
      let left
      let top
      if (panelManuallyDragged && panelEl.style.left && panelEl.style.top) {
        left = parseFloat(panelEl.style.left)
        top = parseFloat(panelEl.style.top)
        if (!Number.isFinite(left)) left = vw - w - marginPx
        if (!Number.isFinite(top)) top = (vh - h) / 2
      } else {
        const edge = prefs.sideTabEdge
        const pct = prefs.sideTabPosPct
        if (edge === 'left') {
          left = marginPx
          top = (pct / 100) * vh - h / 2
        } else if (edge === 'right') {
          left = vw - w - marginPx
          top = (pct / 100) * vh - h / 2
        } else if (edge === 'top') {
          left = (pct / 100) * vw - w / 2
          top = marginPx
        } else {
          left = (pct / 100) * vw - w / 2
          top = vh - h - marginPx
        }
      }
      const clampedLeft = Math.min(Math.max(marginPx, left), Math.max(marginPx, vw - w - marginPx))
      const clampedTop = Math.min(Math.max(marginPx, top), Math.max(marginPx, vh - h - marginPx))
      panelEl.style.left = `${Math.round(clampedLeft)}px`
      panelEl.style.top = `${Math.round(clampedTop)}px`
      panelEl.style.right = 'auto'
      panelEl.style.bottom = 'auto'
    }

    function attachEdgeDockDrag(tabEl) {
      let pointerId = null
      let startX = 0
      let startY = 0
      let startCenterX = 0
      let startCenterY = 0
      let curCenterX = 0
      let curCenterY = 0
      let dragged = false
      let suppressClickUntil = 0

      tabEl.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return
        pointerId = e.pointerId
        startX = e.clientX
        startY = e.clientY
        const rect = tabEl.getBoundingClientRect()
        startCenterX = rect.left + rect.width / 2
        startCenterY = rect.top + rect.height / 2
        curCenterX = startCenterX
        curCenterY = startCenterY
        dragged = false
        try {
          tabEl.setPointerCapture(pointerId)
        } catch {}
      })

      tabEl.addEventListener('pointermove', (e) => {
        if (pointerId === null || e.pointerId !== pointerId) return
        const dx = e.clientX - startX
        const dy = e.clientY - startY
        if (!dragged && Math.max(Math.abs(dx), Math.abs(dy)) >= DRAG_THRESHOLD_PX) {
          dragged = true
          tabEl.classList.add('dragging')
        }
        if (!dragged) return
        e.preventDefault()
        const vw = window.innerWidth || document.documentElement.clientWidth || 1280
        const vh = window.innerHeight || document.documentElement.clientHeight || 800
        curCenterX = Math.min(vw - 12, Math.max(12, startCenterX + dx))
        curCenterY = Math.min(vh - 12, Math.max(12, startCenterY + dy))
        tabEl.style.left = `${Math.round(curCenterX)}px`
        tabEl.style.top = `${Math.round(curCenterY)}px`
        tabEl.style.right = 'auto'
        tabEl.style.bottom = 'auto'
      })

      const finishDrag = (e) => {
        if (pointerId === null || (e?.pointerId !== undefined && e.pointerId !== pointerId)) return
        try {
          if (tabEl.hasPointerCapture?.(pointerId)) tabEl.releasePointerCapture(pointerId)
        } catch {}
        pointerId = null
        if (dragged) {
          tabEl.classList.remove('dragging')
          suppressClickUntil = performance.now() + 350
          tabEl.dataset.bcSuppressUntil = String(suppressClickUntil)
          const vw = window.innerWidth || document.documentElement.clientWidth || 1280
          const vh = window.innerHeight || document.documentElement.clientHeight || 800
          const dists = [
            ['left', curCenterX],
            ['right', vw - curCenterX],
            ['top', curCenterY],
            ['bottom', vh - curCenterY]
          ]
          dists.sort((a, b) => a[1] - b[1])
          const nextEdge = dists[0][0]
          const nextPct =
            nextEdge === 'left' || nextEdge === 'right'
              ? Number(clampNumber((curCenterY / vh) * 100, 5, 95, prefs.sideTabPosPct).toFixed(2))
              : Number(clampNumber((curCenterX / vw) * 100, 5, 95, prefs.sideTabPosPct).toFixed(2))
          prefs.sideTabEdge = nextEdge
          prefs.sideTabPosPct = nextPct
          applyDockTabPosition(tabEl, nextEdge, nextPct)
          savePrefs(prefs)
          syncEdgeButtonsUI()
        }
        dragged = false
      }

      tabEl.addEventListener('pointerup', finishDrag)
      tabEl.addEventListener('pointercancel', finishDrag)
      tabEl.addEventListener('lostpointercapture', finishDrag)
      tabEl.addEventListener(
        'click',
        (e) => {
          if (performance.now() < suppressClickUntil) {
            suppressClickUntil = 0
            delete tabEl.dataset.bcSuppressUntil
            e.preventDefault()
            e.stopPropagation()
            e.stopImmediatePropagation()
          }
        },
        true
      )
    }

    function attachPanelDrag(handleEl, targetEl, options = {}) {
      const { ignoreSelector = null, marginPx = 14 } = options
      let pointerId = null
      let startX = 0
      let startY = 0
      let startLeft = 0
      let startTop = 0
      let dragged = false

      handleEl.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return
        if (ignoreSelector && e.target?.closest?.(ignoreSelector)) return
        pointerId = e.pointerId
        startX = e.clientX
        startY = e.clientY
        const rect = targetEl.getBoundingClientRect()
        startLeft = rect.left
        startTop = rect.top
        dragged = false
        try {
          handleEl.setPointerCapture(pointerId)
        } catch {}
      })

      handleEl.addEventListener('pointermove', (e) => {
        if (pointerId === null || e.pointerId !== pointerId) return
        const dx = e.clientX - startX
        const dy = e.clientY - startY
        if (!dragged && Math.max(Math.abs(dx), Math.abs(dy)) >= DRAG_THRESHOLD_PX) {
          dragged = true
          panelManuallyDragged = true
          targetEl.classList.add('dragging')
        }
        if (!dragged) return
        e.preventDefault()
        const vw = window.innerWidth || document.documentElement.clientWidth || 1280
        const vh = window.innerHeight || document.documentElement.clientHeight || 800
        const w = targetEl.offsetWidth || targetEl.getBoundingClientRect().width
        const h = targetEl.offsetHeight || targetEl.getBoundingClientRect().height
        const nextLeft = Math.min(Math.max(marginPx, startLeft + dx), Math.max(marginPx, vw - w - marginPx))
        const nextTop = Math.min(Math.max(marginPx, startTop + dy), Math.max(marginPx, vh - h - marginPx))
        targetEl.style.left = `${Math.round(nextLeft)}px`
        targetEl.style.top = `${Math.round(nextTop)}px`
        targetEl.style.right = 'auto'
        targetEl.style.bottom = 'auto'
      })

      const finishDrag = (e) => {
        if (pointerId === null || (e?.pointerId !== undefined && e.pointerId !== pointerId)) return
        try {
          if (handleEl.hasPointerCapture?.(pointerId)) handleEl.releasePointerCapture(pointerId)
        } catch {}
        pointerId = null
        if (dragged) targetEl.classList.remove('dragging')
        dragged = false
      }

      handleEl.addEventListener('pointerup', finishDrag)
      handleEl.addEventListener('pointercancel', finishDrag)
      handleEl.addEventListener('lostpointercapture', finishDrag)
    }

    const EDGE_CYCLE = ['right', 'bottom', 'left', 'top']

    function setDockEdge(nextEdge, tabEl = sideTabBtn) {
      if (!VALID_EDGES.has(nextEdge)) return
      prefs.sideTabEdge = nextEdge
      applyDockTabPosition(tabEl, prefs.sideTabEdge, prefs.sideTabPosPct, 12)
      savePrefs(prefs)
      syncEdgeButtonsUI()
      if (isOpen) {
        panelManuallyDragged = false
        positionPanelNearDock(14)
      }
    }

    function moveDockTabByArrow(key, shiftKey, tabEl = sideTabBtn) {
      const stepPct = 5
      const curEdge = prefs.sideTabEdge
      if (shiftKey) {
        const edgeMap = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' }
        setDockEdge(edgeMap[key], tabEl)
        return
      }
      if (curEdge === 'left' || curEdge === 'right') {
        if (key === 'ArrowLeft') {
          setDockEdge('left', tabEl)
          return
        }
        if (key === 'ArrowRight') {
          setDockEdge('right', tabEl)
          return
        }
        if (key === 'ArrowUp') {
          if (prefs.sideTabPosPct <= 5) {
            setDockEdge('top', tabEl)
            return
          }
          prefs.sideTabPosPct = Number(
            clampNumber(prefs.sideTabPosPct - stepPct, 5, 95, prefs.sideTabPosPct).toFixed(2)
          )
        } else if (key === 'ArrowDown') {
          if (prefs.sideTabPosPct >= 95) {
            setDockEdge('bottom', tabEl)
            return
          }
          prefs.sideTabPosPct = Number(
            clampNumber(prefs.sideTabPosPct + stepPct, 5, 95, prefs.sideTabPosPct).toFixed(2)
          )
        }
      } else {
        if (key === 'ArrowUp') {
          setDockEdge('top', tabEl)
          return
        }
        if (key === 'ArrowDown') {
          setDockEdge('bottom', tabEl)
          return
        }
        if (key === 'ArrowLeft') {
          if (prefs.sideTabPosPct <= 5) {
            setDockEdge('left', tabEl)
            return
          }
          prefs.sideTabPosPct = Number(
            clampNumber(prefs.sideTabPosPct - stepPct, 5, 95, prefs.sideTabPosPct).toFixed(2)
          )
        } else if (key === 'ArrowRight') {
          if (prefs.sideTabPosPct >= 95) {
            setDockEdge('right', tabEl)
            return
          }
          prefs.sideTabPosPct = Number(
            clampNumber(prefs.sideTabPosPct + stepPct, 5, 95, prefs.sideTabPosPct).toFixed(2)
          )
        }
      }
      applyDockTabPosition(tabEl, prefs.sideTabEdge, prefs.sideTabPosPct, 12)
      savePrefs(prefs)
      syncEdgeButtonsUI()
    }

    function stepMovePanel(dx, dy, marginPx = 14) {
      if (!panelEl) return
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280
      const vh = window.innerHeight || document.documentElement.clientHeight || 800
      const rect = panelEl.getBoundingClientRect()
      const w = panelEl.offsetWidth || rect.width || 452
      const h = panelEl.offsetHeight || rect.height || 360
      const curLeft = Number.isFinite(parseFloat(panelEl.style.left)) ? parseFloat(panelEl.style.left) : rect.left
      const curTop = Number.isFinite(parseFloat(panelEl.style.top)) ? parseFloat(panelEl.style.top) : rect.top
      const nextLeft = Math.min(Math.max(marginPx, curLeft + dx), Math.max(marginPx, vw - w - marginPx))
      const nextTop = Math.min(Math.max(marginPx, curTop + dy), Math.max(marginPx, vh - h - marginPx))
      panelManuallyDragged = true
      panelEl.style.left = `${Math.round(nextLeft)}px`
      panelEl.style.top = `${Math.round(nextTop)}px`
      panelEl.style.right = 'auto'
      panelEl.style.bottom = 'auto'
    }

    const hudSpinner = safeEl('span', { className: 'bc-spinner' })
    const hudIcon = safeEl('span', { style: { display: 'none', flexShrink: '0' } })
    const hudTitle = safeEl('span', { className: 'bc-hud-title', textContent: '准备中...' })
    const hudPct = safeEl('span', { className: 'bc-hud-pct', textContent: '0%' })
    const hudSub = safeEl('div', { className: 'bc-hud-sub', textContent: '' })
    const hudBarFill = safeEl('div', { className: 'bc-bar-fill' })
    const hudBarTrack = safeEl('div', { className: 'bc-bar-track' }, hudBarFill)
    const hudEl = safeEl(
      'div',
      { className: 'bc-hud', role: 'status', dataset: { state: 'working' } },
      safeEl(
        'div',
        { className: 'bc-hud-top' },
        safeEl('div', { className: 'bc-hud-left' }, hudSpinner, hudIcon, hudTitle),
        hudPct
      ),
      hudBarTrack,
      hudSub
    )

    const inlineProgMsg = safeEl('span', { className: 'bc-inline-progress-msg' })
    const inlineProgPct = safeEl('span', { className: 'bc-inline-progress-pct' })
    const inlineProgFill = safeEl('div', { className: 'bc-bar-fill' })
    const inlineProgBox = safeEl(
      'div',
      { className: 'bc-inline-progress' },
      safeEl('div', { className: 'bc-inline-progress-head' }, inlineProgMsg, inlineProgPct),
      safeEl('div', { className: 'bc-bar-track' }, inlineProgFill)
    )

    function showProgress(title, percent, subText = '') {
      clearTimeout(hudHideTimer)
      syncTheme()
      const clamped = Math.max(0, Math.min(100, Math.round(percent)))
      hudEl.dataset.state = 'working'
      hudSpinner.style.display = 'inline-block'
      hudIcon.style.display = 'none'
      hudTitle.textContent = title
      hudPct.textContent = `${clamped}%`
      hudBarTrack.style.display = 'block'
      hudBarFill.style.width = `${clamped}%`
      hudSub.textContent = subText
      hudSub.style.display = subText ? 'block' : 'none'
      hudEl.classList.add('show')

      inlineProgMsg.textContent = subText ? `${title} · ${subText}` : title
      inlineProgPct.textContent = `${clamped}%`
      inlineProgFill.style.width = `${clamped}%`
      inlineProgBox.classList.add('show')
    }

    function showNotice(title, type = 'success', subText = '', duration = 2600) {
      clearTimeout(hudHideTimer)
      syncTheme()
      const iconMap = { success: '✅', error: '❌', warn: '⚠️', info: '💡' }
      hudEl.dataset.state = type === 'info' ? 'working' : type
      hudSpinner.style.display = 'none'
      hudIcon.style.display = 'inline-block'
      hudIcon.textContent = iconMap[type] || '✅'
      hudTitle.textContent = title
      hudPct.textContent = type === 'success' ? '100%' : ''
      hudBarTrack.style.display = type === 'success' ? 'block' : 'none'
      hudBarFill.style.width = type === 'success' ? '100%' : '0%'
      hudSub.textContent = subText
      hudSub.style.display = subText ? 'block' : 'none'
      hudEl.classList.add('show')

      if (type === 'success') {
        inlineProgMsg.textContent = title
        inlineProgPct.textContent = '100%'
        inlineProgFill.style.width = '100%'
      }

      hudHideTimer = setTimeout(() => {
        hudEl.classList.remove('show')
        inlineProgBox.classList.remove('show')
      }, duration)
    }

    function hideProgressImmediate() {
      clearTimeout(hudHideTimer)
      hudEl.classList.remove('show')
      inlineProgBox.classList.remove('show')
    }

    const pillTextEl = safeEl('span', {})
    const pastePillEl = safeEl(
      'div',
      { className: 'bc-paste-pill' },
      pillTextEl,
      safeEl(
        'button',
        {
          type: 'button',
          className: 'bc-pill-btn',
          onClick: async () => {
            if (busy) {
              showNotice('正在处理上一个任务，请稍候…', 'warn', '', 1600)
              return
            }
            const text = pendingChatPasteText
            const target = pendingChatPasteTarget
            hidePastePill()
            if (text) {
              const injected = await runInstantPackAndInject(text)
              if (injected && target) {
                const removed = tryRemovePastedTextFromTarget(target, text)
                if (!removed) {
                  showNotice(
                    '附件已秒传，但输入框仍有残留代码',
                    'warn',
                    '检测到输入框含前置提示词，请手动删除多余粘贴文本',
                    3800
                  )
                }
              }
            }
          }
        },
        '⚡ 转为附件秒传'
      ),
      safeEl(
        'button',
        {
          type: 'button',
          className: 'bc-pill-close',
          title: '关闭提示 (Esc)',
          'aria-label': '关闭提示',
          onClick: hidePastePill
        },
        '✕'
      )
    )

    function pausePastePillTimer() {
      clearTimeout(pastePillTimer)
      pastePillTimer = null
    }

    function schedulePastePillAutoHide() {
      clearTimeout(pastePillTimer)
      pastePillTimer = null
      if (!pastePillVisible || !prefs.autoDismissPastePill || pastePillHovered || pastePillFocused) return
      pastePillTimer = setTimeout(hidePastePill, 7500)
    }

    pastePillEl.addEventListener('pointerenter', () => {
      pastePillHovered = true
      pausePastePillTimer()
    })
    pastePillEl.addEventListener('pointerleave', () => {
      pastePillHovered = false
      schedulePastePillAutoHide()
    })
    pastePillEl.addEventListener('focusin', () => {
      pastePillFocused = true
      pausePastePillTimer()
    })
    pastePillEl.addEventListener('focusout', (e) => {
      if (e.relatedTarget && pastePillEl.contains?.(e.relatedTarget)) return
      pastePillFocused = false
      schedulePastePillAutoHide()
    })
    pastePillEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        hidePastePill()
      }
    })

    function showPastePill(fileCount, text, targetEl) {
      pausePastePillTimer()
      pastePillVisible = true
      pastePillHovered = false
      pastePillFocused = false
      pendingChatPasteText = text
      pendingChatPasteTarget = targetEl || null
      pillTextEl.textContent = `📦 检测到 BlockClip 代码 (${fileCount} 个文件)`
      pastePillEl.classList.add('show')
      schedulePastePillAutoHide()
    }

    function hidePastePill() {
      pausePastePillTimer()
      pastePillVisible = false
      pastePillHovered = false
      pastePillFocused = false
      pendingChatPasteText = ''
      pendingChatPasteTarget = null
      pastePillEl.classList.remove('show')
    }

    function tryRemovePastedTextFromTarget(target, pastedText) {
      if (!target || !target.isConnected || !pastedText) return false
      try {
        if (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') {
          const val = target.value || ''
          if (!val.trim()) return true
          const normalizedPasted = pastedText.replace(/\r\n?/g, '\n')
          let idx = val.lastIndexOf(pastedText)
          let matchLen = pastedText.length
          if (idx === -1) {
            idx = val.lastIndexOf(normalizedPasted)
            matchLen = normalizedPasted.length
          }
          if (idx !== -1) {
            setNativeTextValue(target, val.slice(0, idx) + val.slice(idx + matchLen))
            dispatchInputEventSafe(target, 'deleteContentBackward')
            return true
          }
          return false
        }
        const editable =
          target.closest?.('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]') ||
          (target.isContentEditable ? target : null)
        if (editable) {
          const curNorm = (editable.innerText || editable.textContent || '').replace(/\r\n?/g, '\n').trim()
          if (!curNorm) return true
          const pastedNorm = pastedText.replace(/\r\n?/g, '\n').trim()
          const curCompact = curNorm.replace(/\s+/g, '')
          const pastedCompact = pastedNorm.replace(/\s+/g, '')
          if (curNorm === pastedNorm || (curCompact && curCompact === pastedCompact)) {
            editable.focus({ preventScroll: true })
            const sel = window.getSelection()
            if (sel) {
              const range = document.createRange()
              range.selectNodeContents(editable)
              sel.removeAllRanges()
              sel.addRange(range)
            }
            const deleted = Boolean(document.execCommand?.('delete'))
            const remaining = (editable.innerText || editable.textContent || '').trim()
            if (!deleted || remaining) {
              editable.replaceChildren()
              dispatchInputEventSafe(editable, 'deleteContentBackward')
            }
            return true
          }
        }
      } catch {}
      return false
    }

    async function injectAttachmentToPage(artifact) {
      cancelScheduledCleanup()
      const editor = SITE.findEditor()
      if (!editor) return { ok: false, reason: '未找到 ChatGPT 对话输入框，请确认当前处于对话页面。' }

      if (document.activeElement !== editor) {
        try {
          editor.focus({ preventScroll: true })
        } catch {}
        await nextPaint()
      }

      const scope = SITE.findUploadScope(editor)
      const prepared = await prepareBinaryPayload(artifact.file)

      const runPaste = async (timeoutMs) => {
        showProgress('正在粘贴附件...', 90, `${artifact.name} (${formatBytes(artifact.blob.size)}) · 快速粘贴`)
        const watcher = createAttachmentWatcher(scope, artifact.name, artifact.timeStem, timeoutMs, hostEl, editor)
        if (!dispatchPasteEvent(editor, prepared)) {
          watcher.cancel()
          return false
        }
        return await watcher.promise
      }

      const runFileInput = async (timeoutMs) => {
        const inputs = findValidFileInputs(artifact.file, scope)
        if (inputs.length === 0) return false
        showProgress('正在上传附件...', 92, `${artifact.name} (${formatBytes(artifact.blob.size)}) · 文件上传`)
        for (const inp of inputs) {
          const watcher = createAttachmentWatcher(scope, artifact.name, artifact.timeStem, timeoutMs, hostEl, editor)
          if (!dispatchNativeFileInput(inp, prepared)) {
            watcher.cancel()
            continue
          }
          if (await watcher.promise) return true
          if (inputs.length > 1) clearSingleFileInput(inp)
        }
        return false
      }

      const runDrop = async (timeoutMs) => {
        const dropTarget = editor?.isConnected ? editor : scope
        if (!dropTarget) return false
        showProgress('正在拖放附件...', 94, `${artifact.name} (${formatBytes(artifact.blob.size)}) · 拖放`)
        const watcher = createAttachmentWatcher(scope, artifact.name, artifact.timeStem, timeoutMs, hostEl, editor)
        if (!dispatchDropEvent(dropTarget, prepared)) {
          watcher.cancel()
          return false
        }
        const ok = await watcher.promise
        if (!ok) dispatchDragLeaveEvent(dropTarget)
        return ok
      }

      const runStrategy = (strategy, timeoutMs) => {
        if (strategy === 'paste') return runPaste(timeoutMs)
        if (strategy === 'input') return runFileInput(timeoutMs)
        return runDrop(timeoutMs)
      }

      try {
        if (prefs.uploadMode === 'paste') {
          const ok = await runPaste(SINGLE_MODE_VERIFY_MS)
          return ok
            ? { ok: true, method: 'paste' }
            : { ok: false, reason: '未检测到附件挂载，请在右侧【ZIP 助手】设置中切换为「自动」或下载后上传。' }
        }
        if (prefs.uploadMode === 'input') {
          const ok = await runFileInput(SINGLE_MODE_VERIFY_MS)
          return ok
            ? { ok: true, method: 'input' }
            : { ok: false, reason: '当前页面暂不支持文件上传方式，请在设置中切换为「自动」或「快速粘贴」重试。' }
        }
        if (prefs.uploadMode === 'drop') {
          const ok = await runDrop(SINGLE_MODE_VERIFY_MS)
          return ok
            ? { ok: true, method: 'drop' }
            : { ok: false, reason: '拖放上传未检测到附件挂载，请在设置中切换为「自动」或下载后手动上传。' }
        }

        const order = [preferredStrategy, ...BASE_STRATEGIES.filter((s) => s !== preferredStrategy)]
        for (let i = 0; i < order.length; i++) {
          const strategy = order[i]
          const timeout = i === 0 ? PRIMARY_TIMEOUT_MS : FALLBACK_TIMEOUT_MS
          const ok = await runStrategy(strategy, timeout)
          if (ok) {
            preferredStrategy = strategy
            return { ok: true, method: strategy }
          }
        }
        return { ok: false, reason: '粘贴 / 原生上传 / 拖放三通道均未检测到附件挂载，请点“下载”后手动上传。' }
      } finally {
        scheduleCleanup(POST_INJECT_CLEANUP_MS)
      }
    }

    const sideTabBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-side-tab',
        dataset: { edge: prefs.sideTabEdge },
        title: '拖动或方向键调整边缘位置 · 点击打开 BlockClip 面板 (Alt+B) | 剪贴板一键秒传 (Alt+Shift+Z)',
        'aria-label': '打开 BlockClip 面板，聚焦后可使用方向键调整吸附位置',
        onClick: () => {
          if (performance.now() < Number(sideTabBtn.dataset.bcSuppressUntil || 0)) {
            delete sideTabBtn.dataset.bcSuppressUntil
            return
          }
          setPanelOpen(true)
        },
        onKeydown: (e) => {
          if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault()
            e.stopPropagation()
            moveDockTabByArrow(e.key, Boolean(e.shiftKey), sideTabBtn)
          }
        }
      },
      'ZIP'
    )

    function resetArtifactState() {
      if (outerBusy) return
      repackToken++
      clearTimeout(repackTimer)
      repackTimer = null
      innerBusy = false
      revokeCurrentUrl()
      currentArtifact = null
      parsedFiles = []
      customFileName = ''
      isTreeExpanded = false
      treeListEl.style.display = 'none'
      treeToggleArrow.textContent = '▼'
      fileCard.classList.remove('dimmed')
      resultContainer.style.display = 'none'
      sensitiveAlertEl.style.display = 'none'
      hideProgressImmediate()
      updateBusyUI()
    }

    function getActiveRawText() {
      return rawTextMemory !== null ? rawTextMemory : textareaEl.value
    }

    function setRawText(text) {
      if (text.length >= LARGE_TEXT_THRESHOLD) {
        rawTextMemory = text
        const byteSize = utf8ByteLength(text)
        textareaEl.value = `${text.slice(0, PREVIEW_CHAR_LIMIT)}\n\n... [大文本内存直通预览，共 ${formatBytes(byteSize)}，已省略后续渲染以防卡顿] ...`
        largeTextLabel.textContent = `⚡ 已内存加载大文本 (${formatBytes(byteSize)})，零卡顿直通`
        largeBadgeEl.style.display = 'flex'
      } else {
        rawTextMemory = null
        textareaEl.value = text
        largeBadgeEl.style.display = 'none'
      }
    }

    const modeZipBtn = safeEl('button', { type: 'button', className: 'bc-seg-btn' }, '📦 ZIP 包')
    const modeMdBtn = safeEl('button', { type: 'button', className: 'bc-seg-btn' }, '📄 单文件 .md')

    const deliveryMeta = [
      { id: 'auto', label: '🔄 自动', tip: '自动按快速粘贴、文件上传、拖放依次尝试并记住可用方式（推荐）' },
      { id: 'paste', label: '⚡ 快速粘贴', tip: '以剪贴板粘贴方式直接添加附件，界面无闪烁' },
      { id: 'input', label: '📂 文件上传', tip: '通过页面的附件上传通道直接添加文件' },
      { id: 'drop', label: '🧲 拖放', tip: '模拟将文件拖放到对话框中上传' }
    ]
    const deliveryBtns = deliveryMeta.map((m) =>
      safeEl(
        'button',
        {
          type: 'button',
          className: 'bc-seg-btn',
          title: m.tip,
          dataset: { mode: m.id },
          onClick: () => {
            prefs.uploadMode = m.id
            savePrefs(prefs)
            syncModeUI()
          }
        },
        m.label
      )
    )

    function syncInlineBtnLabel() {
      if (!dockBtn) return
      dockBtn.textContent = prefs.exportMode === 'zip' ? '📦 粘贴为ZIP' : '📄 粘贴为MD'
      requestAnimationFrame(() => syncComposerDock(true))
    }

    function syncModeUI() {
      modeZipBtn.className = `bc-seg-btn${prefs.exportMode === 'zip' ? ' active' : ''}`
      modeMdBtn.className = `bc-seg-btn${prefs.exportMode === 'single_md' ? ' active' : ''}`
      deliveryBtns.forEach((btn) => {
        btn.className = `bc-seg-btn${btn.dataset.mode === prefs.uploadMode ? ' active' : ''}`
      })
      processBtn.textContent = prefs.exportMode === 'zip' ? '⚡ 还原层级并打包 ZIP' : '⚡ 合并并生成 .md 附件'
      downloadBtn.textContent = prefs.exportMode === 'zip' ? '💾 下载 ZIP' : '💾 下载 .md'
      syncInlineBtnLabel()
    }

    modeZipBtn.addEventListener('click', () => {
      if (outerBusy || prefs.exportMode === 'zip') return
      prefs.exportMode = 'zip'
      savePrefs(prefs)
      syncModeUI()
      if (parsedFiles.length > 0) rebuildCurrentSelection(false)
    })

    modeMdBtn.addEventListener('click', () => {
      if (outerBusy || prefs.exportMode === 'single_md') return
      prefs.exportMode = 'single_md'
      savePrefs(prefs)
      syncModeUI()
      if (parsedFiles.length > 0) rebuildCurrentSelection(false)
    })

    const instantClipboardBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-quick-btn',
        title: '读取剪贴板 -> 自动解析打包 -> 秒传为附件 (快捷键 Alt+Shift+Z)',
        onClick: (e) => {
          if (!e?.isTrusted) return
          return runInstantFromClipboard()
        }
      },
      '🚀 剪贴板一键秒传'
    )

    function makeSettingToggle(label, prefKey, onChangeExtra) {
      const checkbox = safeEl('input', {
        type: 'checkbox',
        checked: Boolean(prefs[prefKey]),
        onChange: () => {
          prefs[prefKey] = checkbox.checked
          savePrefs(prefs)
          if (onChangeExtra) onChangeExtra(checkbox.checked)
        }
      })
      return safeEl('label', { className: 'bc-setting-row' }, safeEl('span', {}, label), checkbox)
    }

    const settingsEl = safeEl(
      'div',
      { className: 'bc-settings' },
      makeSettingToggle('面板内粘贴后自动解析打包', 'autoPackOnPaste'),
      makeSettingToggle('默认跳过二进制占位文件', 'skipBinaryPlaceholders', (checked) => {
        if (outerBusy) return
        if (parsedFiles.length > 0) {
          for (const f of parsedFiles) if (f.isBinary) f.selected = !checked
          renderFileTree()
          scheduleRepack()
        }
      }),
      makeSettingToggle('注入附件成功后自动收起面板', 'autoCloseAfterInject'),
      makeSettingToggle(
        IS_FIREFOX ? '聊天框粘贴 BlockClip 自动转附件（Firefox 推荐）' : '聊天框粘贴 BlockClip 自动转附件',
        'autoInterceptChatPaste',
        () => syncAutoInterceptAttr()
      ),
      makeSettingToggle('底部转附件提示自动消失（7.5秒）', 'autoDismissPastePill', (checked) => {
        if (!checked) pausePastePillTimer()
        else schedulePastePillAutoHide()
      }),
      safeEl(
        'div',
        { className: 'bc-delivery-row' },
        safeEl('span', {}, '上传方式'),
        safeEl('div', { className: 'bc-seg' }, deliveryBtns)
      )
    )

    const settingsBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-icon-btn',
        title: '偏好设置',
        onClick: () => {
          settingsEl.classList.toggle('open')
          requestAnimationFrame(() => positionPanelNearDock(14))
        }
      },
      '⚙️'
    )
    const clearBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-icon-btn',
        title: '清空内容',
        onClick: () => {
          if (outerBusy) return
          rawTextMemory = null
          textareaEl.value = ''
          largeBadgeEl.style.display = 'none'
          resetArtifactState()
          showNotice('已清空内容', 'info', '', 1400)
        }
      },
      '🗑️'
    )
    const closeBtn = safeEl(
      'button',
      { type: 'button', className: 'bc-icon-btn', title: '收起面板 (Esc)', onClick: () => setPanelOpen(false) },
      '✕'
    )

    const largeTextLabel = safeEl('span', {})
    const largeClearBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-alert-btn',
        onClick: () => {
          if (outerBusy) return
          rawTextMemory = null
          textareaEl.value = ''
          largeBadgeEl.style.display = 'none'
          resetArtifactState()
        }
      },
      '清除'
    )
    const largeBadgeEl = safeEl('div', { className: 'bc-large-badge' }, largeTextLabel, largeClearBtn)

    const textareaEl = safeEl('textarea', {
      className: 'bc-textarea',
      placeholder:
        '在此 Ctrl+V 粘贴 BlockClip 导出的文本（粘贴即自动解析打包）...\n例如：\nFile: src/index.ts\n```typescript\n// ...\n```'
    })

    textareaEl.addEventListener('paste', (e) => {
      const pasted = e.clipboardData ? e.clipboardData.getData('text/plain') : ''
      if (!pasted) return
      if (busy) {
        e.preventDefault()
        showNotice('正在处理上一个任务，请稍候…', 'warn', '', 1600)
        return
      }
      if (pasted.length >= LARGE_TEXT_THRESHOLD) {
        e.preventDefault()
        setRawText(pasted)
        if (prefs.autoPackOnPaste) processRawText(pasted, true)
        return
      }
      if (rawTextMemory !== null) {
        e.preventDefault()
        setRawText(pasted)
        if (prefs.autoPackOnPaste && /^File:\s*.+/im.test(pasted)) processRawText(pasted, true)
        return
      }
      largeBadgeEl.style.display = 'none'
      if (prefs.autoPackOnPaste) {
        setTimeout(() => {
          const val = textareaEl.value
          if (val && /^File:\s*.+/im.test(val)) processRawText(val, true)
        }, 0)
      }
    })

    textareaEl.addEventListener('input', () => {
      if (rawTextMemory !== null) {
        rawTextMemory = null
        largeBadgeEl.style.display = 'none'
      }
    })

    const pasteBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-paste-btn',
        onClick: async (e) => {
          if (!e?.isTrusted) return
          if (busy) {
            showNotice('正在处理上一个任务，请稍候…', 'warn', '', 1600)
            return
          }
          let clipText
          try {
            clipText = await readClipboardActive()
          } catch {
            showNotice(
              IS_FIREFOX
                ? 'Firefox 剪贴板读取受阻：请直接在下方 Ctrl+V，或开启“聊天框粘贴自动转附件”'
                : '无法读取剪贴板，请允许剪贴板权限或直接 Ctrl+V',
              'error',
              '',
              3400
            )
            textareaEl.focus()
            return
          }
          if (!clipText || !clipText.trim()) {
            showNotice('剪贴板为空', 'warn', '', 1800)
            return
          }
          setRawText(clipText)
          if (prefs.autoPackOnPaste) await processRawText(clipText, true)
          else showNotice('已从剪贴板读取内容', 'info', '', 1600)
        }
      },
      '📋 读取剪贴板'
    )

    const sensitiveAlertText = safeEl('span', {})
    const sensitiveExcludeBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-alert-btn',
        onClick: () => {
          if (outerBusy) return
          for (const f of parsedFiles) if (f.isSensitive) f.selected = false
          renderFileTree()
          rebuildCurrentSelection(true)
        }
      },
      '一键排除'
    )
    const sensitiveAlertEl = safeEl('div', { className: 'bc-alert' }, sensitiveAlertText, sensitiveExcludeBtn)

    const resultContainer = safeEl('div', { className: 'bc-result-box' })
    const summaryTextEl = safeEl('span', { textContent: '解析完成' })
    const statBadgeEl = safeEl('span', { className: 'bc-stat-badge', textContent: '0 B' })
    const nameInputEl = safeEl('input', {
      type: 'text',
      className: 'bc-name-input',
      value: 'blockclip_files.zip',
      title: '点击可自定义附件文件名（Enter 确认）'
    })

    function renameCurrentArtifact(rawName) {
      if (!currentArtifact) return
      const cleaned = rawName.trim().replace(/[\\/:*?"<>|]/g, '_')
      if (!cleaned) {
        nameInputEl.value = currentArtifact.name
        return
      }
      const ext = prefs.exportMode === 'single_md' ? 'md' : 'zip'
      const base = cleaned.replace(/\.(zip|md|txt)$/i, '')
      if (!base) {
        nameInputEl.value = currentArtifact.name
        return
      }
      const nextName = `${base}.${ext}`
      customFileName = nextName
      if (nextName === currentArtifact.name) {
        nameInputEl.value = nextName
        return
      }
      const nextFile = new File([currentArtifact.blob], nextName, { type: currentArtifact.mime })
      const nextTimeStem =
        currentArtifact.timeStem && nextName.includes(currentArtifact.timeStem) ? currentArtifact.timeStem : ''
      currentArtifact = { ...currentArtifact, name: nextName, timeStem: nextTimeStem, file: nextFile }
      nameInputEl.value = nextName
      showNotice(`已重命名为 ${nextName}`, 'info', '', 1600)
    }

    nameInputEl.addEventListener('keydown', (e) => {
      if (e.isComposing || e.key === 'Process') return
      if (e.key === 'Enter') {
        e.preventDefault()
        nameInputEl.blur()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (currentArtifact) nameInputEl.value = currentArtifact.name
        nameInputEl.blur()
      }
    })
    nameInputEl.addEventListener('change', () => renameCurrentArtifact(nameInputEl.value))

    const fileCardIcon = safeEl('div', { className: 'bc-file-icon' }, '📦')
    const fileCardDesc = safeEl('div', {
      className: 'bc-file-desc',
      textContent: '点击文件名可重命名 · 点击下方按钮一键注入或下载'
    })
    const fileCard = safeEl(
      'div',
      { className: 'bc-file-card' },
      fileCardIcon,
      safeEl('div', { className: 'bc-file-info' }, nameInputEl, fileCardDesc)
    )

    function updateBusyUI() {
      busy = outerBusy || innerBusy
      const artifactStale = repackTimer !== null
      processBtn.disabled = busy
      instantClipboardBtn.disabled = busy
      injectBtn.disabled = busy || !currentArtifact || artifactStale
      downloadBtn.disabled = busy || !currentArtifact || artifactStale
      fileCard.classList.toggle('dimmed', !currentArtifact || artifactStale)
      modeZipBtn.disabled = outerBusy
      modeMdBtn.disabled = outerBusy
      clearBtn.disabled = outerBusy
      largeClearBtn.disabled = outerBusy
      pasteBtn.disabled = busy
      sensitiveExcludeBtn.disabled = outerBusy
      treeListEl.querySelectorAll('.bc-tree-check').forEach((cb) => {
        cb.disabled = outerBusy
      })
      if (dockBtn) {
        dockBtn.classList.toggle('busy', busy)
      }
    }

    function setOuterBusy(next) {
      outerBusy = Boolean(next)
      updateBusyUI()
    }

    const METHOD_LABELS = { paste: '快速粘贴', input: '文件上传', drop: '拖放' }

    async function performInjectArtifact(artifact) {
      if (!artifact) return false
      const res = await injectAttachmentToPage(artifact)
      if (res.ok) {
        const modeLabel = METHOD_LABELS[res.method] || '自动投递'
        showNotice(
          `已秒传附件：${artifact.name}`,
          'success',
          `${formatBytes(artifact.blob.size)} · ${modeLabel}校验通过`,
          2400
        )
        if (prefs.autoCloseAfterInject && isOpen) {
          if (autoCloseTimer) clearTimeout(autoCloseTimer)
          autoCloseTimer = setTimeout(() => {
            autoCloseTimer = null
            setPanelOpen(false)
            const editor = SITE.findEditor()
            if (editor) {
              try {
                editor.focus({ preventScroll: true })
              } catch {}
            }
          }, 300)
        }
        return true
      }
      showNotice('未检测到附件挂载', 'error', res.reason || '请在设置中切换上传方式或下载后手动上传', 3800)
      return false
    }

    const injectBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-btn-sub bc-btn-inject',
        title: '将产物无闪烁注入当前 ChatGPT 对话框附件区',
        onClick: async () => {
          if (!currentArtifact) return
          if (busy) {
            showNotice('正在处理上一个任务，请稍候…', 'warn', '', 1600)
            return
          }
          setOuterBusy(true)
          try {
            await performInjectArtifact(currentArtifact)
          } finally {
            setOuterBusy(false)
          }
        }
      },
      '⚡ 一键添加到附件'
    )

    const downloadBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-btn-sub',
        title: '下载生成的附件到本地',
        onClick: () => {
          if (!currentArtifact || !currentArtifactUrl) return
          const a = document.createElement('a')
          a.href = currentArtifactUrl
          a.download = currentArtifact.name
          a.rel = 'noopener'
          a.style.display = 'none'
          document.body.appendChild(a)
          a.click()
          setTimeout(() => {
            if (a.parentNode) a.parentNode.removeChild(a)
          }, 1500)
          showNotice(`开始下载：${currentArtifact.name}`, 'info', formatBytes(currentArtifact.blob.size), 1800)
        }
      },
      '💾 下载 ZIP'
    )

    const treeListEl = safeEl('div', { className: 'bc-tree-list' })
    const treeToggleTitle = safeEl('span', {}, '包含文件列表')
    const treeToggleArrow = safeEl('span', {}, '▼')
    const treeToggleEl = safeEl(
      'div',
      {
        className: 'bc-tree-toggle',
        onClick: () => {
          isTreeExpanded = !isTreeExpanded
          treeListEl.style.display = isTreeExpanded ? 'flex' : 'none'
          treeToggleArrow.textContent = isTreeExpanded ? '▲' : '▼'
          requestAnimationFrame(() => positionPanelNearDock(14))
        }
      },
      treeToggleTitle,
      treeToggleArrow
    )

    function scheduleRepack(delay = 280) {
      clearTimeout(repackTimer)
      repackTimer = setTimeout(() => {
        repackTimer = null
        if (!outerBusy) rebuildCurrentSelection(true)
        else updateBusyUI()
      }, delay)
      updateBusyUI()
    }

    function renderFileTree() {
      const frag = document.createDocumentFragment()
      let selectedCount = 0
      let sensitiveSelectedCount = 0

      for (const item of parsedFiles) {
        if (item.selected) {
          selectedCount++
          if (item.isSensitive) sensitiveSelectedCount++
        }
        const slashIdx = item.relativePath.lastIndexOf('/')
        const dirPart = slashIdx >= 0 ? item.relativePath.slice(0, slashIdx + 1) : ''
        const filePart = slashIdx >= 0 ? item.relativePath.slice(slashIdx + 1) : item.relativePath

        const check = safeEl('input', {
          type: 'checkbox',
          className: 'bc-tree-check',
          checked: item.selected,
          disabled: outerBusy,
          onChange: () => {
            item.selected = check.checked
            row.classList.toggle('dimmed', !item.selected)
            updateAlerts()
            scheduleRepack()
          }
        })

        const badges = []
        if (item.isSensitive) {
          badges.push(safeEl('span', { className: 'bc-tree-warn', title: '疑似密钥或敏感配置文件' }, '⚠️ 敏感'))
        }
        badges.push(
          safeEl(
            'span',
            { className: 'bc-tree-badge' },
            item.isBinary
              ? 'Binary'
              : item.snippetsCount > 1
                ? `${item.snippetsCount}段 · ${formatBytes(item.byteSize)}`
                : formatBytes(item.byteSize)
          )
        )

        const row = safeEl(
          'label',
          { className: `bc-tree-item${item.selected ? '' : ' dimmed'}` },
          safeEl(
            'span',
            { className: 'bc-tree-left', title: item.relativePath },
            check,
            safeEl(
              'span',
              { className: 'bc-tree-path' },
              dirPart ? safeEl('span', { className: 'bc-tree-dir' }, dirPart) : null,
              filePart
            )
          ),
          safeEl('span', { className: 'bc-tree-badges' }, badges)
        )
        frag.appendChild(row)
      }

      while (treeListEl.firstChild) treeListEl.removeChild(treeListEl.firstChild)
      treeListEl.appendChild(frag)
      treeToggleTitle.textContent = `包含文件列表（已选 ${selectedCount} / ${parsedFiles.length}）`
      updateAlerts(sensitiveSelectedCount, selectedCount)
    }

    function updateAlerts(sensitiveCountArg, selectedCountArg) {
      let sensitiveCount = sensitiveCountArg
      let selectedCount = selectedCountArg
      if (sensitiveCount === undefined || selectedCount === undefined) {
        sensitiveCount = 0
        selectedCount = 0
        for (const f of parsedFiles) {
          if (f.selected) {
            selectedCount++
            if (f.isSensitive) sensitiveCount++
          }
        }
      }
      treeToggleTitle.textContent = `包含文件列表（已选 ${selectedCount} / ${parsedFiles.length}）`
      if (sensitiveCount > 0) {
        sensitiveAlertText.textContent = `⚠️ 检测到 ${sensitiveCount} 个疑似敏感文件（如 .env / 密钥配置）`
        sensitiveAlertEl.style.display = 'flex'
      } else {
        sensitiveAlertEl.style.display = 'none'
      }
    }

    resultContainer.appendChild(safeEl('div', { className: 'bc-summary-row' }, summaryTextEl, statBadgeEl))
    resultContainer.appendChild(sensitiveAlertEl)
    resultContainer.appendChild(fileCard)
    resultContainer.appendChild(safeEl('div', { className: 'bc-button-group' }, injectBtn, downloadBtn))
    resultContainer.appendChild(treeToggleEl)
    resultContainer.appendChild(treeListEl)

    async function rebuildCurrentSelection(showSuccessNotice = true, keepBusyOuter = false) {
      if (!keepBusyOuter && outerBusy) return null
      clearTimeout(repackTimer)
      repackTimer = null
      const myToken = ++repackToken

      const selectedItems = parsedFiles.filter((f) => f.selected)
      if (selectedItems.length === 0) {
        revokeCurrentUrl()
        currentArtifact = null
        summaryTextEl.textContent = '未勾选任何文件'
        statBadgeEl.textContent = '0 B'
        fileCard.classList.add('dimmed')
        if (parsedFiles.length > 0) {
          resultContainer.style.display = 'flex'
          requestAnimationFrame(() => positionPanelNearDock(14))
        }
        if (!keepBusyOuter) {
          innerBusy = false
          updateBusyUI()
        }
        showNotice('未勾选任何文件，无法生成附件', 'warn', '', 2000)
        return null
      }

      if (!keepBusyOuter) {
        innerBusy = true
        updateBusyUI()
      }

      const isZip = prefs.exportMode === 'zip'
      const stageLabel = isZip ? '正在压缩打包 ZIP...' : '正在合并生成 Markdown...'
      showProgress(stageLabel, 35, `共 ${selectedItems.length} 个文件`)
      await nextPaint()

      if (myToken !== repackToken) return null

      try {
        const artifact = await buildArtifact(
          selectedItems,
          prefs.exportMode,
          customFileName,
          (pct, curFile) => {
            if (myToken !== repackToken) return
            const mappedPct = 35 + Math.round(pct * 0.5)
            const sub = curFile ? `${curFile} (${pct}%)` : `共 ${selectedItems.length} 个文件 (${pct}%)`
            showProgress(stageLabel, mappedPct, sub)
          },
          () => myToken !== repackToken
        )

        if (!artifact || myToken !== repackToken) return null

        revokeCurrentUrl()
        currentArtifact = artifact
        currentArtifactUrl = URL.createObjectURL(artifact.blob)

        const suffix = artifact.engine === 'Native STORE' ? ' · 无压缩' : ''
        summaryTextEl.textContent = `${isZip ? '还原成功' : '合并完成'} (${selectedItems.length} 个文件${suffix})`
        statBadgeEl.textContent = formatBytes(artifact.blob.size)
        nameInputEl.value = artifact.name
        fileCardIcon.textContent = isZip ? '📦' : '📄'
        fileCard.classList.remove('dimmed')
        resultContainer.style.display = 'flex'
        updateAlerts()
        requestAnimationFrame(() => positionPanelNearDock(14))

        if (showSuccessNotice) {
          showNotice(
            `已生成 ${artifact.name}`,
            'success',
            `${selectedItems.length} 个文件 · ${formatBytes(artifact.blob.size)}`,
            2200
          )
        }
        return artifact
      } catch (err) {
        if (myToken === repackToken) {
          console.error('[BlockClip-ChatGPT] 打包出错:', err)
          showNotice('打包生成失败', 'error', err?.message || String(err), 3400)
        }
        return null
      } finally {
        if (myToken === repackToken && !keepBusyOuter) {
          innerBusy = false
          updateBusyUI()
          syncModeUI()
        }
      }
    }

    async function processRawText(rawText, showSuccessNotice = true, keepBusyOuter = false) {
      if (!rawText || !rawText.trim()) {
        showNotice('未检测到文本内容', 'warn', '请先粘贴 BlockClip 导出的文本', 2000)
        return null
      }
      if (!keepBusyOuter) {
        if (busy) {
          showNotice('正在处理上一个任务，请稍候…', 'warn', '', 1600)
          return null
        }
        setOuterBusy(true)
      }

      try {
        showProgress('正在解析 BlockClip 代码结构...', 15, `原始文本 ${formatBytes(utf8ByteLength(rawText))}`)
        await nextPaint()

        const parsed = parseBlockClipText(rawText)
        if (parsed.length === 0) {
          showNotice('未匹配到 BlockClip 格式', 'error', '需包含 "File: 路径" 与代码块围栏', 3000)
          return null
        }

        showProgress(`已识别 ${parsed.length} 个片段，正在清洗合并...`, 30, '校验路径与敏感文件检测')
        await nextPaint()

        const merged = mergeParsedFiles(parsed)
        for (const item of merged) {
          if (item.isBinary && prefs.skipBinaryPlaceholders) item.selected = false
        }

        parsedFiles = merged
        customFileName = ''
        renderFileTree()
        return await rebuildCurrentSelection(showSuccessNotice, true)
      } catch (err) {
        console.error('[BlockClip-ChatGPT] 解析处理出错:', err)
        showNotice('解析处理失败', 'error', err?.message || String(err), 3200)
        return null
      } finally {
        if (!keepBusyOuter) {
          setOuterBusy(false)
          syncModeUI()
        }
      }
    }

    function countSelectedSensitiveFiles() {
      let count = 0
      for (const f of parsedFiles) {
        if (f.selected && f.isSensitive) count++
      }
      return count
    }

    function pauseInstantInjectForSensitiveReview(sensitiveCount) {
      inlineProgBox.classList.remove('show')
      updateAlerts(sensitiveCount)
      setPanelOpen(true)
      showNotice(
        `检测到 ${sensitiveCount} 个疑似敏感文件，已暂停自动上传`,
        'warn',
        '请在面板中确认，或点击「一键排除」后重新注入',
        4200
      )
      requestAnimationFrame(() => {
        try {
          sensitiveAlertEl.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
        } catch {}
      })
    }

    async function runInstantPackAndInject(rawText) {
      if (busy) {
        showNotice('正在处理上一个任务，请稍候…', 'warn', '', 1600)
        return false
      }
      setOuterBusy(true)
      try {
        setRawText(rawText)
        const artifact = await processRawText(rawText, false, true)
        if (!artifact) return false
        const sensitiveCount = countSelectedSensitiveFiles()
        if (sensitiveCount > 0) {
          pauseInstantInjectForSensitiveReview(sensitiveCount)
          return false
        }
        return await performInjectArtifact(artifact)
      } catch (err) {
        console.error('[BlockClip-ChatGPT] 秒传出错:', err)
        showNotice('秒传附件失败', 'error', err?.message || String(err), 3200)
        return false
      } finally {
        setOuterBusy(false)
        syncModeUI()
      }
    }

    async function runInstantFromClipboard() {
      if (busy) {
        showNotice('正在处理上一个任务，请稍候…', 'warn', '', 1600)
        return false
      }
      if (!SITE.findEditor()) {
        showNotice('未找到 ChatGPT 对话输入框', 'error', '请确认当前处于对话页面', 2600)
        return false
      }
      setOuterBusy(true)
      try {
        showProgress('正在读取剪贴板...', 5)
        await nextPaint()
        let clipText
        try {
          clipText = await readClipboardActive()
        } catch (err) {
          console.error('[BlockClip-ChatGPT] 剪贴板读取异常:', err)
          showNotice(
            IS_FIREFOX ? 'Firefox 剪贴板读取受阻' : '剪贴板访问被拒绝',
            'error',
            IS_FIREFOX
              ? '请开启“聊天框粘贴自动转附件”，直接 Ctrl+V 免弹窗上传'
              : '请在地址栏左侧允许剪贴板权限，或展开面板后 Ctrl+V',
            3800
          )
          return false
        }
        if (!clipText || !clipText.trim()) {
          showNotice('剪贴板为空', 'warn', '请先使用 BlockClip 复制代码', 2200)
          return false
        }
        setRawText(clipText)
        const artifact = await processRawText(clipText, false, true)
        if (!artifact) return false
        const sensitiveCount = countSelectedSensitiveFiles()
        if (sensitiveCount > 0) {
          pauseInstantInjectForSensitiveReview(sensitiveCount)
          return false
        }
        return await performInjectArtifact(artifact)
      } catch (err) {
        console.error('[BlockClip-ChatGPT] 一键剪贴板秒传异常:', err)
        showNotice('一键秒传失败', 'error', err?.message || String(err), 3200)
        return false
      } finally {
        setOuterBusy(false)
        syncModeUI()
      }
    }

    const processBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-btn-primary',
        onClick: async () => await processRawText(getActiveRawText(), true)
      },
      '⚡ 还原层级并打包 ZIP'
    )

    const edgeButtons = [
      { edge: 'left', label: '左' },
      { edge: 'top', label: '上' },
      { edge: 'bottom', label: '下' },
      { edge: 'right', label: '右' }
    ].map((item) =>
      safeEl(
        'button',
        {
          type: 'button',
          className: 'bc-seg-btn bc-edge-btn',
          dataset: { edge: item.edge },
          title: `吸附到${item.label}边`,
          onClick: () => setDockEdge(item.edge, sideTabBtn)
        },
        item.label
      )
    )

    function syncEdgeButtonsUI() {
      for (const btn of edgeButtons) {
        const active = btn.dataset.edge === prefs.sideTabEdge
        btn.className = `bc-seg-btn bc-edge-btn${active ? ' active' : ''}`
        btn.setAttribute('aria-pressed', String(active))
      }
    }
    syncEdgeButtonsUI()

    const stepButtons = [
      { dx: -24, dy: 0, label: '←', title: '向左移动面板', step: 'left' },
      { dx: 0, dy: -24, label: '↑', title: '向上移动面板', step: 'up' },
      { dx: 0, dy: 24, label: '↓', title: '向下移动面板', step: 'down' },
      { dx: 24, dy: 0, label: '→', title: '向右移动面板', step: 'right' }
    ].map((item) =>
      safeEl(
        'button',
        {
          type: 'button',
          className: 'bc-icon-btn bc-step-btn',
          dataset: { step: item.step },
          title: item.title,
          'aria-label': item.title,
          onClick: () => stepMovePanel(item.dx, item.dy, 14)
        },
        item.label
      )
    )

    const posBarEl = safeEl(
      'div',
      { className: 'bc-pos-bar' },
      safeEl('div', { className: 'bc-pos-group' }, safeEl('span', {}, '位置'), ...stepButtons),
      safeEl(
        'div',
        { className: 'bc-pos-group' },
        safeEl('span', {}, '吸附'),
        safeEl('div', { className: 'bc-seg' }, edgeButtons)
      )
    )

    const movePanelBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-icon-btn bc-drag-hint bc-move-btn',
        title: '移动面板：点击展开位置控制，聚焦后可用方向键微调位置（Shift+方向键切换吸附边）',
        'aria-label': '移动面板位置',
        'aria-expanded': 'false',
        onClick: () => {
          const open = posBarEl.classList.toggle('open')
          movePanelBtn.setAttribute('aria-expanded', String(open))
          requestAnimationFrame(() => positionPanelNearDock(14))
        },
        onKeydown: (e) => {
          if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            e.stopPropagation()
            if (e.shiftKey) {
              const edgeMap = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' }
              setDockEdge(edgeMap[e.key], sideTabBtn)
            } else {
              const deltaMap = {
                ArrowLeft: [-24, 0],
                ArrowRight: [24, 0],
                ArrowUp: [0, -24],
                ArrowDown: [0, 24]
              }
              const [dx, dy] = deltaMap[e.key]
              stepMovePanel(dx, dy, 14)
            }
          }
        }
      },
      '⋮⋮'
    )

    const dockCycleBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-icon-btn bc-dock-cycle-btn',
        title: '单次点击切换停靠边缘（右→下→左→上）',
        'aria-label': '切换停靠边缘',
        onClick: () => {
          const idx = EDGE_CYCLE.indexOf(prefs.sideTabEdge)
          const nextEdge = EDGE_CYCLE[(idx + 1) % EDGE_CYCLE.length]
          setDockEdge(nextEdge, sideTabBtn)
        }
      },
      '⇄'
    )

    const panelHeaderEl = safeEl(
      'div',
      { className: 'bc-header', title: '按住标题栏可拖动，或点击位置按钮/使用方向键移动面板' },
      safeEl(
        'div',
        { className: 'bc-title-wrap' },
        movePanelBtn,
        safeEl('span', { className: 'bc-title' }, '📦 BlockClip to ZIP'),
        safeEl('span', { className: 'bc-tag' }, 'ChatGPT'),
        safeEl('span', { style: { fontSize: '10.5px', color: 'var(--bc-text-dim)' } }, SCRIPT_VERSION)
      ),
      safeEl('div', { className: 'bc-actions' }, dockCycleBtn, settingsBtn, clearBtn, closeBtn)
    )

    const panelEl = safeEl(
      'div',
      { className: 'bc-panel hidden' },
      panelHeaderEl,
      posBarEl,
      safeEl(
        'div',
        { className: 'bc-body' },
        settingsEl,
        safeEl(
          'div',
          { className: 'bc-toolbar' },
          safeEl('div', { className: 'bc-seg' }, modeZipBtn, modeMdBtn),
          instantClipboardBtn
        ),
        safeEl(
          'div',
          {},
          safeEl('div', { className: 'bc-input-header' }, safeEl('span', {}, 'BlockClip Markdown 内容:'), pasteBtn),
          largeBadgeEl,
          textareaEl
        ),
        processBtn,
        inlineProgBox,
        resultContainer,
        safeEl(
          'div',
          { className: 'bc-footer-hint' },
          '快捷键：Alt+B 开关面板 · Alt+Shift+Z 秒传 · 标题栏/侧边标签可上下拖动'
        )
      )
    )

    attachEdgeDockDrag(sideTabBtn)
    attachPanelDrag(panelHeaderEl, panelEl, {
      ignoreSelector: 'button, input, textarea, a, label',
      marginPx: 14
    })

    for (const evType of ['paste', 'keydown', 'keyup', 'keypress', 'input']) {
      panelEl.addEventListener(evType, (e) => {
        if (evType === 'keydown') {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            if (shadow.activeElement === nameInputEl) {
              e.stopPropagation()
              return
            }
            e.preventDefault()
            e.stopPropagation()
            processRawText(getActiveRawText(), true)
            return
          }
        }
        e.stopPropagation()
      })
    }

    function setPanelOpen(nextOpen) {
      if (autoCloseTimer) {
        clearTimeout(autoCloseTimer)
        autoCloseTimer = null
      }
      isOpen = Boolean(nextOpen)
      if (isOpen) {
        panelManuallyDragged = false
        syncTheme()
        panelEl.classList.remove('hidden')
        sideTabBtn.classList.add('hidden')
        requestAnimationFrame(() => {
          positionPanelNearDock(14)
          textareaEl.focus({ preventScroll: true })
        })
      } else {
        panelEl.classList.add('hidden')
        sideTabBtn.classList.remove('hidden')
        requestAnimationFrame(() => applyDockTabPosition(sideTabBtn, prefs.sideTabEdge, prefs.sideTabPosPct, 12))
      }
    }

    dockBtn = safeEl(
      'button',
      {
        id: INLINE_BTN_ID,
        type: 'button',
        className: 'bc-composer-dock-btn hidden',
        title: '将剪贴板中的 BlockClip 代码一键打包并秒传为 ChatGPT 附件 (快捷键: Alt+Shift+Z | 面板: Alt+B)'
      },
      prefs.exportMode === 'zip' ? '📦 粘贴为ZIP' : '📄 粘贴为MD'
    )
    dockBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault()
    })
    dockBtn.addEventListener('click', (e) => {
      if (!e.isTrusted) return
      e.preventDefault()
      e.stopPropagation()
      runInstantFromClipboard()
    })

    function setPublishedDockWidth(widthPx) {
      const next = String(Math.max(0, Math.round(widthPx)))
      if (hostEl.dataset.bcDockWidth === next) return
      hostEl.dataset.bcDockWidth = next
      try {
        window.dispatchEvent(new Event(DOCK_SYNC_EVENT))
      } catch {}
    }

    function hideDockBtn() {
      if (!dockBtn) return
      if (!dockBtn.classList.contains('hidden')) dockBtn.classList.add('hidden')
      lastDockKey = 'hidden'
      setPublishedDockWidth(0)
    }

    let boxResizeObserver = null
    if (typeof ResizeObserver === 'function') {
      boxResizeObserver = new ResizeObserver(() => {
        scheduleDockSync()
      })
    }

    function watchComposerBox(box) {
      if (observedComposerBox === box) return
      if (boxResizeObserver) {
        boxResizeObserver.disconnect()
        if (box?.isConnected) {
          try {
            boxResizeObserver.observe(box)
            // 跳过 display:contents(0x0) 包装层，监听首个有尺寸的父容器及 main/aside/nav，确保侧边栏开关实时跟进
            let p = box.parentElement
            for (let i = 0; i < 6 && p && p !== document.body; i++) {
              const pr = p.getBoundingClientRect()
              if (pr.width > 0 && pr.height > 0) {
                boxResizeObserver.observe(p)
                break
              }
              p = p.parentElement
            }
            for (const shell of document.querySelectorAll('main, aside, nav')) {
              if (shell && shell !== box) boxResizeObserver.observe(shell)
            }
          } catch {}
        }
      }
      observedComposerBox = box || null
    }

    function syncComposerDock(forceNotify = false) {
      const mountParent = document.body || document.documentElement
      if (hostEl && mountParent && !hostEl.isConnected) mountParent.appendChild(hostEl)
      if (!dockBtn) return 'none'

      const editor = SITE.findEditor()
      const box = editor ? SITE.findComposerBox(editor) : null
      if (!editor || !box) {
        watchComposerBox(null)
        const now = performance.now()
        if (!missingEditorSince) missingEditorSince = now
        if (now - missingEditorSince >= MISSING_EDITOR_GRACE_MS) hideDockBtn()
        return 'none'
      }

      missingEditorSince = 0
      watchComposerBox(box)

      const rect = box.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) {
        hideDockBtn()
        return 'none'
      }

      const vw = window.innerWidth || document.documentElement.clientWidth || 1280
      const vh = window.innerHeight || document.documentElement.clientHeight || 800
      const btnW = dockBtn.offsetWidth || Math.round(dockBtn.getBoundingClientRect().width) || 104
      const btnH = dockBtn.offsetHeight || Math.round(dockBtn.getBoundingClientRect().height) || 26

      const rawX = rect.right - 4 - btnW
      let rawY = rect.top - btnH - 6
      if (rawY < 8) rawY = rect.bottom + 6

      const x = Math.round(Math.min(Math.max(8, rawX), Math.max(8, vw - btnW - 8)))
      const y = Math.round(Math.min(Math.max(8, rawY), Math.max(8, vh - btnH - 8)))
      const key = `${x},${y},${btnW}`

      if (dockBtn.classList.contains('hidden')) dockBtn.classList.remove('hidden')
      if (key !== lastDockKey) {
        dockBtn.style.transform = `translate3d(${x}px, ${y}px, 0)`
        lastDockKey = key
      }
      if (forceNotify) {
        hostEl.dataset.bcDockWidth = String(Math.round(btnW))
        try {
          window.dispatchEvent(new Event(DOCK_SYNC_EVENT))
        } catch {}
      } else {
        setPublishedDockWidth(btnW)
      }
      return 'docked'
    }

    function isEventFromHost(e) {
      if (!hostEl) return false
      if (e.target === hostEl || e.target === unwrap(hostEl)) return true
      try {
        if (e.composedPath) {
          const path = e.composedPath()
          if (path.includes(hostEl) || path.includes(unwrap(hostEl))) return true
        }
      } catch {}
      return isNode(e.target) && hostEl.contains(e.target)
    }

    window.addEventListener(
      'keydown',
      (e) => {
        if (!e.isTrusted) return
        if (e.repeat) return
        if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === 'KeyB' || e.key.toLowerCase() === 'b')) {
          e.preventDefault()
          e.stopPropagation()
          setPanelOpen(!isOpen)
          return
        }
        if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && (e.code === 'KeyZ' || e.key.toLowerCase() === 'z')) {
          e.preventDefault()
          e.stopPropagation()
          runInstantFromClipboard()
          return
        }
        if (e.key === 'Escape') {
          if (e.isComposing || e.key === 'Process') return
          if (isOpen) {
            if (shadow.activeElement === nameInputEl) return
            e.preventDefault()
            e.stopPropagation()
            setPanelOpen(false)
          } else if (pastePillVisible) {
            e.preventDefault()
            e.stopPropagation()
            hidePastePill()
          }
        }
      },
      true
    )

    window.addEventListener(
      'paste',
      (e) => {
        if (isDispatchingSynthetic || !e.isTrusted || isEventFromHost(e)) return
        const cd = e.clipboardData
        if (!cd) return
        const text = cd.getData('text/plain')
        const probe = estimateBlockClipForChat(text)
        if (!probe.match) return

        const editor = SITE.findEditor()
        if (!editor) return
        const active = document.activeElement
        const target = e.target
        let inPath = false
        try {
          inPath = Boolean(e.composedPath?.().includes(editor))
        } catch {}
        const inEditor =
          editor === active ||
          editor === target ||
          inPath ||
          (active && editor.contains(active)) ||
          (isNode(target) && editor.contains(target))
        if (!inEditor) return

        if (prefs.autoInterceptChatPaste) {
          if (busy) {
            showNotice('正在处理上一个任务，请稍候…', 'warn', '', 1600)
            return
          }
          e.preventDefault()
          e.stopPropagation()
          e.stopImmediatePropagation()
          runInstantPackAndInject(text)
        } else {
          showPastePill(probe.estimatedFiles, text, editor)
        }
      },
      true
    )

    function syncAllPositions() {
      applyDockTabPosition(sideTabBtn, prefs.sideTabEdge, prefs.sideTabPosPct, 12)
      if (isOpen) positionPanelNearDock(14)
      syncComposerDock()
    }

    let dockSyncRafId = 0
    function scheduleDockSync() {
      if (dockSyncRafId) return
      dockSyncRafId = requestAnimationFrame(() => {
        dockSyncRafId = 0
        syncComposerDock()
      })
    }

    window.addEventListener('resize', () => {
      requestAnimationFrame(syncAllPositions)
    })
    window.addEventListener('scroll', scheduleDockSync, { passive: true })
    document.addEventListener(
      'focusin',
      (e) => {
        if (!isEventFromHost(e)) scheduleDockSync()
      },
      true
    )
    document.addEventListener(
      'transitionend',
      (e) => {
        const target = e.target
        if (!observedComposerBox || !isElement(target) || isEventFromHost(e)) return
        if (target === observedComposerBox || target.contains(observedComposerBox)) scheduleDockSync()
      },
      true
    )
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isEventFromHost(e)) {
          onRouteOrWake(2500, true)
        }
      },
      true
    )

    let checkQueued = false
    let domCheckTimer = null
    let domCheckRafId = 0
    let lastCheckTime = 0
    let domObserverActive = false
    let domObserverSleepTimer = null
    let routeClickTimers = []
    let forceWatchUntil = 0
    let themeObserverActive = false
    let sweepTimer = null

    function clearRouteClickTimers() {
      for (const id of routeClickTimers) clearTimeout(id)
      routeClickTimers = []
    }

    function clearPendingDomCheck() {
      if (domCheckTimer) {
        clearTimeout(domCheckTimer)
        domCheckTimer = null
      }
      if (domCheckRafId) {
        cancelAnimationFrame(domCheckRafId)
        domCheckRafId = 0
      }
      if (dockSyncRafId) {
        cancelAnimationFrame(dockSyncRafId)
        dockSyncRafId = 0
      }
      checkQueued = false
    }

    function stopDomObserver() {
      if (domObserverSleepTimer) {
        clearTimeout(domObserverSleepTimer)
        domObserverSleepTimer = null
      }
      clearRouteClickTimers()
      forceWatchUntil = 0
      clearPendingDomCheck()
      if (domObserverActive) {
        domObserver.disconnect()
        domObserverActive = false
      }
    }

    function isDockHealthy() {
      return Boolean(observedComposerBox?.isConnected && hostEl.isConnected && !dockBtn?.classList.contains('hidden'))
    }

    function startWatchWindow(durationMs = OBSERVER_WINDOW_MS, force = false) {
      if (document.visibilityState !== 'visible' || !document.body) return
      if (force) forceWatchUntil = Math.max(forceWatchUntil, performance.now() + durationMs)
      if (!force && performance.now() >= forceWatchUntil && isDockHealthy()) {
        stopDomObserver()
        return
      }
      if (!domObserverActive) {
        domObserver.observe(document.body, { childList: true, subtree: true })
        domObserverActive = true
      }
      if (domObserverSleepTimer) clearTimeout(domObserverSleepTimer)
      domObserverSleepTimer = setTimeout(stopDomObserver, durationMs)
    }

    function runMountCheck() {
      const state = syncComposerDock()
      if (state === 'docked' && performance.now() >= forceWatchUntil) stopDomObserver()
      return state
    }

    // 仅在切对话/锚点丢失时短窗监听 DOM；稳态下靠 ResizeObserver + 低频坐标对齐，零卡顿
    const domObserver = new MutationObserver(() => {
      const hrefChanged = location.href !== lastObservedHref
      if (hrefChanged) {
        lastObservedHref = location.href
        forceWatchUntil = Math.max(forceWatchUntil, performance.now() + OBSERVER_WINDOW_MS)
        if (!busy) hidePastePill()
      }
      const inForceWindow = performance.now() < forceWatchUntil
      if (!hrefChanged && !inForceWindow && isDockHealthy()) {
        stopDomObserver()
        return
      }
      if (checkQueued) return
      checkQueued = true
      const elapsed = performance.now() - lastCheckTime
      const delay = elapsed >= OBSERVER_THROTTLE_MS ? 0 : OBSERVER_THROTTLE_MS - elapsed
      domCheckTimer = setTimeout(() => {
        domCheckTimer = null
        domCheckRafId = requestAnimationFrame(() => {
          domCheckRafId = 0
          checkQueued = false
          lastCheckTime = performance.now()
          const state = runMountCheck()
          if (performance.now() >= forceWatchUntil && state === 'docked') {
            stopDomObserver()
          }
        })
      }, delay)
    })

    const themeObserver = new MutationObserver(() => {
      scheduleSyncTheme()
    })

    const colorSchemeMedia = window.matchMedia?.('(prefers-color-scheme: dark)')
    colorSchemeMedia?.addEventListener?.('change', scheduleSyncTheme)

    function onRouteOrWake(windowMs = OBSERVER_WINDOW_MS, force = false) {
      const hrefChanged = location.href !== lastObservedHref
      if (hrefChanged) {
        lastObservedHref = location.href
        if (!busy) hidePastePill()
      }
      const needForce = force || hrefChanged
      const state = runMountCheck()
      if (needForce || state !== 'docked') startWatchWindow(windowMs, needForce)
    }

    function startObservers() {
      if (!themeObserverActive) {
        themeObserverActive = true
        // 移除高频触发的 style 属性监听，仅监听实际主题 class / data-theme / data-color-scheme / data-oled 变更
        if (document.body) {
          themeObserver.observe(document.body, {
            attributes: true,
            attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-oled']
          })
        }
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-oled']
        })
      }
      if (!sweepTimer) {
        sweepTimer = setInterval(() => {
          if (document.visibilityState !== 'visible') return
          if (location.href !== lastObservedHref) {
            onRouteOrWake(OBSERVER_WINDOW_MS, true)
            return
          }
          const state = runMountCheck()
          if (state !== 'docked') startWatchWindow(OBSERVER_WINDOW_MS, false)
        }, SWEEP_MS)
      }
    }

    function stopObservers() {
      stopDomObserver()
      watchComposerBox(null)
      if (themeObserverActive) {
        themeObserverActive = false
        themeObserver.disconnect()
      }
      if (themeRafId) {
        cancelAnimationFrame(themeRafId)
        themeRafId = 0
      }
      if (sweepTimer) {
        clearInterval(sweepTimer)
        sweepTimer = null
      }
    }

    try {
      const nav = rawWin?.navigation || window.navigation
      if (nav && typeof nav.addEventListener === 'function') {
        nav.addEventListener('navigatesuccess', () => onRouteOrWake(OBSERVER_WINDOW_MS, true))
      }
    } catch {}

    document.addEventListener(
      'click',
      (e) => {
        const target = e.target
        if (!isElement(target) || isEventFromHost(e)) return
        if (!target.closest('a[href], [role="link"], nav button, aside button, header button')) return
        clearRouteClickTimers()
        for (const ms of [120, 360, 750]) {
          routeClickTimers.push(
            setTimeout(() => {
              onRouteOrWake(OBSERVER_WINDOW_MS, ms === 120)
            }, ms)
          )
        }
      },
      true
    )

    startObservers()

    window.addEventListener(
      'pagehide',
      (e) => {
        if (autoCloseTimer) {
          clearTimeout(autoCloseTimer)
          autoCloseTimer = null
        }
        clearAllResiduals()
        hidePastePill()
        stopObservers()
        if (!e.persisted) revokeCurrentUrl()
      },
      true
    )

    window.addEventListener(
      'beforeunload',
      () => {
        clearAllResiduals()
        stopObservers()
      },
      true
    )

    window.addEventListener(
      'pageshow',
      () => {
        if (!busy) clearAllResiduals()
        startObservers()
        syncTheme()
        onRouteOrWake(OBSERVER_WINDOW_MS)
        syncAllPositions()
      },
      true
    )

    for (const evtName of ['popstate', 'hashchange']) {
      window.addEventListener(
        evtName,
        () => {
          if (!busy) clearAllResiduals()
          onRouteOrWake(OBSERVER_WINDOW_MS, true)
        },
        true
      )
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        if (!busy) clearAllResiduals()
        startObservers()
        syncTheme()
        onRouteOrWake(OBSERVER_WINDOW_MS)
        syncAllPositions()
      } else {
        stopObservers()
      }
    })

    shadow.appendChild(hudEl)
    shadow.appendChild(pastePillEl)
    shadow.appendChild(dockBtn)
    shadow.appendChild(panelEl)
    shadow.appendChild(sideTabBtn)

    syncModeUI()
    onRouteOrWake(8000, true)
    requestAnimationFrame(syncAllPositions)
  }

  if (document.body) boot()
  else document.addEventListener('DOMContentLoaded', boot, { once: true })
})()
