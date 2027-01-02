// ==UserScript==
// @name         剪贴板/长文本转文件粘贴助手 (Gemini & AI Studio 全浏览器丝滑终极版 Pro)
// @namespace    https://serdarvural.dev/userscripts
// @version      8.3.13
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
// ==/UserScript==

;(() => {
  if (window.top !== window.self) return

  const HOST_ID = 'gemini-txt-helper-host'
  const BUTTON_ID = 'gemini-paste-as-file-btn'
  const BLOCKCLIP_HOST_ID = 'blockclip-to-zip-root'
  const BLOCKCLIP_BTN_ID = 'blockclip-paste-as-zip-btn'
  const DOCK_SYNC_EVENT = 'blockclip-gemini-dock-sync'
  const ACCENT = '#137333'
  const ACCENT_DARK_TEXT = '#34d399'
  const ERROR_LIGHT = '#b91c1c'
  const ERROR_DARK = '#f87171'
  if (document.getElementById(HOST_ID)) return

  const IS_FIREFOX = /Firefox\//i.test(navigator.userAgent)
  const IS_MAC = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)
  const rawWin =
    (typeof unsafeWindow !== 'undefined' && (unsafeWindow.wrappedJSObject || unsafeWindow)) ||
    window.wrappedJSObject ||
    window

  const unwrap = (el) => (el?.wrappedJSObject ? el.wrappedJSObject : el)
  const noop = () => {}
  const isNode = (n) => Boolean(n) && typeof n.nodeType === 'number'
  const isElement = (n) => isNode(n) && n.nodeType === 1

  // ------------------------------------------------------------------
  // 持久化配置管理（逐字段白名单归一化）
  // ------------------------------------------------------------------
  const STORAGE_KEY = 'gemini_aistudio_txt_helper_config_v8'
  const MODES = ['paste', 'drop', 'auto']
  const STRATEGIES = ['paste', 'drop', 'input']
  const EXTS = ['.txt', '.md', '.json', '.csv', '.py', '.log']
  const VALID_EDGES = ['left', 'right', 'top', 'bottom']
  const MIN_AUTO_THRESHOLD = 200
  const MAX_AUTO_THRESHOLD = 200000

  const defaultConfig = {
    uploadMode: 'auto', // 'paste' (粘贴模式，零闪烁) | 'drop' (拖拽模式) | 'auto' (首选粘贴并自动兜底)
    lastStrategy: 'paste', // 自动模式下记住上次成功通道
    autoIntercept: true, // 是否开启原生 Ctrl+V 超长文本自动转文件
    threshold: 4000, // 自动转文件字数阈值
    smartName: true, // 是否提取首行作为文件名
    ext: '.txt', // 默认文件扩展名
    btnEdge: 'right', // 吸附边缘：left | right | top | bottom
    btnPosPct: 42 // 沿吸附边缘的位置百分比（与 BlockClip 54% 错开）
  }

  function clampPct(val, fallback) {
    const n = Number(val)
    if (!Number.isFinite(n)) return fallback
    return Number(Math.min(95, Math.max(5, n)).toFixed(2))
  }

  function migrateLegacyBtnTop(rawTop, fallback) {
    if (typeof rawTop !== 'string') return fallback
    const s = rawTop.trim()
    const pctMatch = s.match(/^(\d{1,3}(?:\.\d+)?)%$/)
    if (pctMatch) return clampPct(pctMatch[1], fallback)
    const pxMatch = s.match(/^(\d{1,4}(?:\.\d+)?)px$/)
    if (pxMatch) {
      const vh = window.innerHeight || document.documentElement.clientHeight || 800
      return clampPct((Number(pxMatch[1]) / vh) * 100, fallback)
    }
    return fallback
  }

  function normalizeConfig(raw) {
    const cfg = { ...defaultConfig }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return cfg
    if (MODES.includes(raw.uploadMode)) cfg.uploadMode = raw.uploadMode
    if (STRATEGIES.includes(raw.lastStrategy)) cfg.lastStrategy = raw.lastStrategy
    if (typeof raw.autoIntercept === 'boolean') cfg.autoIntercept = raw.autoIntercept
    if (typeof raw.smartName === 'boolean') cfg.smartName = raw.smartName
    if (EXTS.includes(raw.ext)) cfg.ext = raw.ext
    const th = Number(raw.threshold)
    if (Number.isFinite(th)) cfg.threshold = Math.min(MAX_AUTO_THRESHOLD, Math.max(MIN_AUTO_THRESHOLD, Math.round(th)))
    if (VALID_EDGES.includes(raw.btnEdge)) cfg.btnEdge = raw.btnEdge
    if (raw.btnPosPct !== undefined) {
      cfg.btnPosPct = clampPct(raw.btnPosPct, defaultConfig.btnPosPct)
    } else if (raw.btnTop !== undefined) {
      cfg.btnPosPct = migrateLegacyBtnTop(raw.btnTop, defaultConfig.btnPosPct)
    }
    return cfg
  }

  let config = { ...defaultConfig }
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved) config = normalizeConfig(JSON.parse(saved))
  } catch {
    config = { ...defaultConfig }
  }

  function saveConfig() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(config))
    } catch {}
  }

  const T = {
    label: '📄 粘贴为文件',
    tooltip: '将剪贴板文本作为文件秒传 (快捷键: Ctrl+Shift+V / Alt+Shift+V | 打开面板: Alt+T)',
    noEditor: '未找到输入框，请确认当前处于对话或 Playground 页面。',
    denied: IS_FIREFOX
      ? '剪贴板读取受阻：请按 Ctrl+Shift+V 免弹窗秒传，或在 about:config 开启 dom.events.testing.asyncClipboard'
      : '剪贴板访问被拒绝，请在地址栏左侧图标中允许本站访问剪贴板。',
    empty: '剪贴板为空，未检测到文本。',
    attached: '已秒传为文件附件',
    failed: '未检测到附件挂载，请在右侧【TXT 助手】高级设置中切换上传方式后重试。',
    busy: '正在处理上一个附件，请稍候…',
    ffTip:
      '💡 提示：Firefox 下按 Ctrl+Shift+V 可免点第二次直接秒传；或在 about:config 将 dom.events.testing.asyncClipboard 设为 true 永久解锁鼠标一键秒传。'
  }

  const SINGLE_MODE_VERIFY_MS = 1200
  const PRIMARY_TIMEOUT_MS = 1300
  const FALLBACK_TIMEOUT_MS = 650
  const SWEEP_MS = 800
  const MISSING_EDITOR_GRACE_MS = 350
  const OBSERVER_THROTTLE_MS = 180
  const OBSERVER_WINDOW_MS = 4000

  let ffTipShown = false
  let busy = false
  let isDispatchingSynthetic = false // 同步事件防重入锁（无惧 Firefox XrayWrapper）

  // ------------------------------------------------------------------
  // 基础 DOM 与安全元素构建器（零 innerHTML，100% 兼容 Trusted Types）
  // ------------------------------------------------------------------
  function h(tag, props = {}, children = []) {
    const node = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null) continue
      if (k === 'style' && typeof v === 'object') {
        Object.assign(node.style, v)
      } else if (k === 'text') {
        node.textContent = String(v)
      } else if (k === 'dataset' && typeof v === 'object') {
        Object.assign(node.dataset, v)
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v)
      } else if (k in node && k !== 'list') {
        node[k] = v
      } else {
        node.setAttribute(k, String(v))
      }
    }
    const list = Array.isArray(children) ? children : [children]
    for (const child of list) {
      if (child === null || child === undefined || child === false) continue
      if (typeof child === 'string' || typeof child === 'number') {
        node.appendChild(document.createTextNode(String(child)))
      } else {
        node.appendChild(child)
      }
    }
    return node
  }

  function deepActiveElement() {
    let active = document.activeElement
    while (active) {
      const root = active === host ? hostShadow : active.shadowRoot
      if (!root?.activeElement || root.activeElement === active) break
      active = root.activeElement
    }
    return active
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
      const nodes = root.querySelectorAll(sel)
      for (let i = nodes.length - 1; i >= 0; i--) {
        const node = nodes[i]
        if (excludeSelector && node.closest(excludeSelector)) continue
        if (isVisibleOnce(node)) return node
      }
    }
    return null
  }

  function countLinesFast(str) {
    if (!str) return 0
    let count = 1
    for (let i = 0, len = str.length; i < len; i++) {
      if (str.charCodeAt(i) === 10) count++
    }
    return count
  }

  // 纯码点循环统计 UTF-8 字节数，零内存分配
  function utf8ByteLength(str) {
    if (!str) return 0
    let bytes = 0
    for (let i = 0, n = str.length; i < n; i++) {
      const c = str.charCodeAt(i)
      if (c < 0x80) {
        bytes += 1
      } else if (c < 0x800) {
        bytes += 2
      } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < n) {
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

  function formatBytes(str) {
    const bytes = utf8ByteLength(str)
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / 1048576).toFixed(2)} MB`
  }

  function nextFrame() {
    return Promise.race([
      new Promise((resolve) => requestAnimationFrame(() => resolve())),
      new Promise((resolve) => setTimeout(resolve, 32))
    ])
  }

  function hasVisualCardBox(el) {
    if (!el || !el.isConnected) return false
    try {
      const cs = getComputedStyle(el)
      const radius = parseFloat(cs.borderTopLeftRadius) || 0
      if (radius < 8) return false
      const hasBorder = (parseFloat(cs.borderLeftWidth) || 0) > 0 || (parseFloat(cs.borderTopWidth) || 0) > 0
      const hasShadow = Boolean(cs.boxShadow && cs.boxShadow !== 'none')
      const bg = cs.backgroundColor || ''
      const m = bg.match(/rgba?\(\s*[\d.]+[,\s]+[\d.]+[,\s]+[\d.]+(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i)
      const alpha = m ? (m[1] === undefined ? 1 : m[1].endsWith('%') ? parseFloat(m[1]) / 100 : parseFloat(m[1])) : 0
      return hasBorder || hasShadow || alpha > 0.05
    } catch {
      return false
    }
  }

  function resolveCompactComposerBox(editor, candidateSelectors, options = {}) {
    if (!editor || !editor.isConnected) return null
    const { preferVisualCard = false } = options
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280
    const vh = window.innerHeight || document.documentElement.clientHeight || 800
    const isReasonable = (el) => {
      if (!el || !el.isConnected) return false
      const r = el.getBoundingClientRect()
      return r.width >= 180 && r.height >= 36 && r.height <= vh * 0.72
    }
    let outer = null
    for (const sel of candidateSelectors) {
      const hit = editor.closest(sel)
      if (hit && isReasonable(hit)) {
        outer = hit
        break
      }
    }
    if (outer) {
      if (preferVisualCard) {
        let cur = editor
        let visualCard = null
        for (let depth = 0; depth < 8 && cur && cur !== document.body && cur.tagName !== 'MAIN'; depth++) {
          if (cur !== editor && isReasonable(cur) && hasVisualCardBox(cur)) {
            visualCard = cur
          }
          if (cur === outer) break
          cur = cur.parentElement
        }
        if (visualCard) return visualCard
      }
      const outerRect = outer.getBoundingClientRect()
      // 仅当命中的是最外层满宽容器时才向内找居中输入框卡片，且要求高度接近外框避免误缩到上半截文本区
      if (outerRect.width <= vw * 0.88) return outer
      let cur = editor.parentElement
      let best = outer
      while (cur && cur !== outer) {
        if (isReasonable(cur)) {
          const cr = cur.getBoundingClientRect()
          if (cr.width >= 240 && cr.width < outerRect.width - 24 && cr.height >= outerRect.height * 0.7) {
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

  // ------------------------------------------------------------------
  // 站点专属适配器 (Gemini & Google AI Studio)
  // ------------------------------------------------------------------
  const ADAPTERS = {
    gemini: {
      defaultStrategy: 'paste',

      findEditor: () => {
        const selectors = [
          'div.ql-editor[role="textbox"]',
          'rich-textarea div[contenteditable="true"]',
          'div[contenteditable="true"][role="textbox"]'
        ]
        const active = document.activeElement
        if (active && isVisibleOnce(active) && selectors.some((s) => active.matches?.(s))) {
          return active
        }
        return lastVisible(selectors)
      },

      findComposerBox: (editor) =>
        resolveCompactComposerBox(editor, [
          '[data-testid="vega-composer"]',
          'fieldset.input-area-fieldset',
          '.text-input-field.simplified-input-area',
          '.text-input-field',
          'input-area-v2',
          '.input-area',
          '.input-area-container',
          'fieldset',
          'input-container',
          'form'
        ]),

      findDropTarget: (editor) =>
        document.querySelector('[xapfileselectordropzone]') ||
        editor?.closest('[data-testid="vega-composer"]') ||
        editor?.closest('.text-input-field') ||
        editor?.closest('rich-textarea') ||
        editor,

      findUploadScope: (editor) => {
        const explicit =
          editor.closest('[data-testid="vega-composer"]') ||
          editor.closest('[data-testid="vega-shell"]') ||
          editor.closest('input-container') ||
          editor.closest('fieldset') ||
          editor.closest('form') ||
          editor.closest('.input-area-container')
        if (explicit) return explicit

        let el = editor
        for (let i = 0; i < 5 && el.parentElement; i++) {
          if (el.parentElement === document.body || el.parentElement.tagName === 'MAIN') break
          el = el.parentElement
        }
        return el || document.body
      }
    },

    aistudio: {
      defaultStrategy: 'paste',

      findEditor: () => {
        const selectors = [
          'ms-prompt-box textarea',
          'ms-prompt-input-wrapper textarea',
          '.prompt-box-container textarea',
          'footer ms-autosize-textarea textarea',
          'textarea[aria-label="Enter a prompt"]',
          'textarea[aria-label="Type something"]',
          'textarea[formcontrolname="promptText"]',
          'ms-prompt-box div[contenteditable="true"]',
          'ms-chunk-input textarea',
          'footer textarea'
        ]
        const active = document.activeElement
        if (
          active &&
          isVisibleOnce(active) &&
          !active.closest('ms-system-instructions') &&
          selectors.some((s) => active.matches?.(s))
        ) {
          return active
        }
        return lastVisible(selectors, 'ms-system-instructions')
      },

      findComposerBox: (editor) =>
        resolveCompactComposerBox(
          editor,
          [
            '.prompt-box-container',
            '.composer-surface',
            '.prompt-input-wrapper-container',
            'ms-prompt-input-wrapper',
            'ms-prompt-box',
            'ms-chunk-input',
            'footer'
          ],
          { preferVisualCard: true }
        ),

      findDropTarget: (editor) =>
        document.querySelector('[xapfileselectordropzone]') ||
        editor?.closest('.prompt-box-container') ||
        editor?.closest('ms-prompt-box') ||
        editor?.closest('ms-prompt-input-wrapper') ||
        editor?.closest('ms-chunk-editor') ||
        document.querySelector('ms-chunk-editor') ||
        editor,

      findUploadScope: (editor) =>
        editor.closest('.prompt-box-container') ||
        editor.closest('ms-prompt-box') ||
        editor.closest('ms-prompt-input-wrapper') ||
        editor.closest('ms-chunk-input') ||
        editor.closest('footer') ||
        editor.closest('ms-chunk-editor') ||
        document.body
    }
  }

  const SITE = location.hostname.includes('gemini.google.com') ? ADAPTERS.gemini : ADAPTERS.aistudio
  let preferredStrategy = config.uploadMode === 'auto' ? config.lastStrategy : SITE.defaultStrategy

  // ------------------------------------------------------------------
  // 剪贴板读取（主动读取通道，GM 失败自动降级到标准 Clipboard API）
  // ------------------------------------------------------------------
  async function readClipboardActive() {
    try {
      if (typeof GM !== 'undefined' && GM && typeof GM.getClipboard === 'function') {
        const text = await GM.getClipboard('text/plain')
        if (typeof text === 'string') return text
      }
    } catch {}
    try {
      if (typeof GM_getClipboard === 'function') {
        const text = await GM_getClipboard('text/plain')
        if (typeof text === 'string') return text
      }
    } catch {}
    if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      const t0 = performance.now()
      const text = await navigator.clipboard.readText()
      if (IS_FIREFOX && !ffTipShown && performance.now() - t0 > 220) {
        ffTipShown = true
        setTimeout(() => notify(T.ffTip, 'info', 4500), 600)
      }
      return text
    }
    throw new DOMException('NO_CLIPBOARD_API', 'NotAllowedError')
  }

  // ------------------------------------------------------------------
  // 零残留生命周期管理（每次投递独立定时器 + 统一 flush）
  // ------------------------------------------------------------------
  const activeDataTransfers = new Set()
  const touchedFileInputs = new Set()
  const pendingReleases = new Set()

  function trackDT(dt) {
    if (dt) activeDataTransfers.add(dt)
    return dt
  }

  function releaseDT(dt) {
    if (!dt) return
    try {
      if (dt.items && typeof dt.items.clear === 'function') dt.items.clear()
    } catch {}
    try {
      if (typeof dt.clearData === 'function') dt.clearData()
    } catch {}
    activeDataTransfers.delete(dt)
  }

  function scheduleRelease(fn, delayMs) {
    if (typeof fn !== 'function') return
    const record = { timer: 0, fn }
    record.timer = setTimeout(
      () => {
        pendingReleases.delete(record)
        try {
          fn()
        } catch {}
      },
      Math.max(0, delayMs)
    )
    pendingReleases.add(record)
  }

  function flushReleases() {
    for (const record of Array.from(pendingReleases)) {
      clearTimeout(record.timer)
      pendingReleases.delete(record)
      try {
        record.fn()
      } catch {}
    }
  }

  function clearSingleFileInput(input) {
    if (!input) return
    for (const [win, el] of [
      [rawWin, unwrap(input)],
      [window, input]
    ]) {
      try {
        el.value = ''
        if (el.files && el.files.length > 0) {
          el.files = new win.DataTransfer().files
        }
      } catch {}
    }
  }

  function clearAllResiduals() {
    flushReleases()
    for (const dt of Array.from(activeDataTransfers)) releaseDT(dt)
    activeDataTransfers.clear()
    for (const inp of Array.from(touchedFileInputs)) clearSingleFileInput(inp)
    touchedFileInputs.clear()
  }

  // ------------------------------------------------------------------
  // 智能文件名生成（清洗 + 纯扩展名识别 + Unicode 码点安全截断）
  // ------------------------------------------------------------------
  let lastStamp = ''
  let sameSecondSeq = 0
  const ILLEGAL_NAME_CHARS = /[\\/:*?"<>|\p{Cc}]/gu
  const PURE_EXT_RE = /^\s*\.([A-Za-z][A-Za-z0-9]{0,7})\s*$/

  function sanitizeBaseName(raw) {
    const cleaned = String(raw || '')
      .replace(ILLEGAL_NAME_CHARS, '_')
      .replace(/\s+/g, ' ')
      .replace(/^[.\s_]+|[.\s_]+$/g, '')
    return Array.from(cleaned).slice(0, 80).join('')
  }

  function hasRealExtension(name) {
    return /\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(name)
  }

  function makeFileName(text = '', customName = '', ext = config.ext) {
    const d = new Date()
    const p = (n) => String(n).padStart(2, '0')
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
    const shortStamp = `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
    if (stamp === lastStamp) {
      sameSecondSeq += 1
    } else {
      lastStamp = stamp
      sameSecondSeq = 1
    }
    const suffix = sameSecondSeq > 1 ? `_${sameSecondSeq}` : ''
    const timeStem = `${shortStamp}${suffix}`

    const rawName = String(customName || '')
    const pureExtMatch = rawName.match(PURE_EXT_RE)
    let effectiveExt = ext
    if (pureExtMatch) effectiveExt = `.${pureExtMatch[1].toLowerCase()}`

    let base = pureExtMatch ? '' : sanitizeBaseName(rawName)
    if (!base && config.smartName && text) {
      // 仅截取前 1024 字符提取首行，避免百万字长文全量 split 分配巨型数组
      const headChunk = text.slice(0, 1024)
      const firstLineMatch = headChunk.match(/[^\r\n\s][^\r\n]*/)
      const firstLine = firstLineMatch ? firstLineMatch[0].trim() : ''
      const cleanTitle = sanitizeBaseName(firstLine.replace(/[#\s]+/g, '_'))
      const safeTitle = Array.from(cleanTitle).slice(0, 12).join('')
      if (safeTitle) {
        base = `${safeTitle}_${timeStem}`
      }
    }

    if (!base) {
      base = `剪贴板文本_${stamp}${suffix}`
    }

    if (!hasRealExtension(base)) {
      base += effectiveExt
    }

    return { fileName: base, timeStem }
  }

  function getMimeType(fileName) {
    const lower = fileName.toLowerCase()
    if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'text/markdown'
    if (lower.endsWith('.json')) return 'application/json'
    if (lower.endsWith('.csv')) return 'text/csv'
    if (lower.endsWith('.py')) return 'text/x-python'
    return 'text/plain'
  }

  function createTransferPayload(win, text, fileName) {
    const parts = new win.Array()
    parts.push(text)

    const fileOpts = new win.Object()
    fileOpts.type = getMimeType(fileName)

    const file = new win.File(parts, fileName, fileOpts)
    const dt = trackDT(new win.DataTransfer())
    dt.items.add(file)
    return { dt, file }
  }

  function dispatchPasteEvent(target, text, fileName) {
    if (!target) return { ok: false, release: noop }
    let dispatched = false
    let payload = null
    let extraDT = null

    const tryDispatch = (win, el) => {
      const { dt, file } = createTransferPayload(win, text, fileName)
      payload = dt
      const opts = new win.Object()
      opts.bubbles = true
      opts.cancelable = true
      opts.composed = true
      opts.clipboardData = dt

      const evt = new win.ClipboardEvent('paste', opts)
      if (!evt.clipboardData) {
        try {
          win.Object.defineProperty(evt, 'clipboardData', { value: dt, configurable: true })
        } catch {}
      } else if (evt.clipboardData.files && evt.clipboardData.files.length === 0 && evt.clipboardData.items) {
        try {
          evt.clipboardData.items.add(file)
          trackDT(evt.clipboardData)
          extraDT = evt.clipboardData
        } catch {}
      }

      isDispatchingSynthetic = true
      try {
        el.dispatchEvent(evt)
      } finally {
        isDispatchingSynthetic = false
      }
      dispatched = true
    }

    try {
      tryDispatch(rawWin, unwrap(target))
    } catch {
      if (!dispatched) {
        if (payload) releaseDT(payload)
        payload = null
        if (extraDT) releaseDT(extraDT)
        extraDT = null
        try {
          tryDispatch(window, target)
        } catch {}
      }
    }

    if (!dispatched) {
      if (payload) releaseDT(payload)
      if (extraDT) releaseDT(extraDT)
      return { ok: false, release: noop }
    }
    return {
      ok: true,
      release: () => {
        releaseDT(payload)
        if (extraDT && extraDT !== payload) releaseDT(extraDT)
      }
    }
  }

  function dispatchDropEvent(target, text, fileName) {
    if (!target) return { ok: false, release: noop }
    let dispatched = false
    let payload = null

    const tryDispatch = (win, el) => {
      const { dt } = createTransferPayload(win, text, fileName)
      payload = dt
      const fire = (type, dataTransfer) => {
        const opts = new win.Object()
        opts.bubbles = true
        opts.cancelable = type !== 'dragleave' && type !== 'dragend'
        opts.composed = true
        opts.dataTransfer = dataTransfer
        let evt
        try {
          evt = new win.DragEvent(type, opts)
        } catch {
          return false
        }
        if (!evt.dataTransfer) {
          try {
            win.Object.defineProperty(evt, 'dataTransfer', { value: dataTransfer, configurable: true })
          } catch {}
        }
        try {
          el.dispatchEvent(evt)
          return true
        } catch {
          return false
        }
      }

      fire('dragenter', dt)
      fire('dragover', dt)
      dispatched = fire('drop', dt)

      let emptyDT = null
      try {
        emptyDT = new win.DataTransfer()
      } catch {}
      fire('dragleave', emptyDT || dt)
      fire('dragend', emptyDT || dt)
    }

    try {
      tryDispatch(rawWin, unwrap(target))
    } catch {}
    if (!dispatched) {
      if (payload) releaseDT(payload)
      payload = null
      try {
        tryDispatch(window, target)
      } catch {}
    }

    if (!dispatched) {
      if (payload) releaseDT(payload)
      return { ok: false, release: noop }
    }
    return {
      ok: true,
      release: () => releaseDT(payload)
    }
  }

  function inputAcceptsText(input) {
    if (!input || input.disabled || input.webkitdirectory || input.hasAttribute('webkitdirectory')) return false
    const accept = (input.accept || '').toLowerCase().trim()
    if (!accept) return true
    const parts = accept
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (parts.length === 0) return true
    const textish = parts.some(
      (p) => p === '*' || p === '*/*' || p.includes('text/') || /\.(txt|md|markdown|csv|json|log|py)$/.test(p)
    )
    if (textish) return true
    const allMedia = parts.every(
      (p) =>
        /^(image|audio|video)\//.test(p) || /\.(png|jpe?g|gif|webp|avif|heic|bmp|mp4|mov|webm|mp3|wav|m4a|ogg)$/.test(p)
    )
    return !allMedia
  }

  function dispatchNativeFileInput(text, fileName, scope) {
    const roots = scope && scope !== document.body ? [scope, document] : [document]
    let targetInput = null
    for (const root of roots) {
      for (const inp of root.querySelectorAll('input[type="file"]')) {
        if (inputAcceptsText(inp)) {
          targetInput = inp
          break
        }
      }
      if (targetInput) break
    }
    if (!targetInput) return { ok: false, release: noop }

    touchedFileInputs.add(targetInput)
    let payload = null
    let dispatched = false

    const tryAssign = (win, el) => {
      const { dt } = createTransferPayload(win, text, fileName)
      payload = dt
      let assigned = false
      try {
        el.files = dt.files
        assigned = Boolean(el.files && el.files.length > 0)
      } catch {}
      if (!assigned) {
        const desc = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'files')
        if (desc?.set) {
          desc.set.call(el, dt.files)
          assigned = Boolean(el.files && el.files.length > 0)
        }
      }
      if (!assigned) throw new Error('FILE_ASSIGN_FAILED')
      for (const evType of ['input', 'change']) {
        const opts = new win.Object()
        opts.bubbles = true
        opts.composed = true
        el.dispatchEvent(new win.Event(evType, opts))
      }
      dispatched = true
    }

    try {
      tryAssign(rawWin, unwrap(targetInput))
    } catch {
      if (!dispatched) {
        if (payload) releaseDT(payload)
        payload = null
        try {
          tryAssign(window, targetInput)
        } catch {}
      }
    }

    if (!dispatched) {
      clearSingleFileInput(targetInput)
      touchedFileInputs.delete(targetInput)
      if (payload) releaseDT(payload)
      return { ok: false, release: noop }
    }
    return {
      ok: true,
      release: () => {
        clearSingleFileInput(targetInput)
        touchedFileInputs.delete(targetInput)
        releaseDT(payload)
      }
    }
  }

  // ------------------------------------------------------------------
  // 瞬时附件挂载检测（防文本丢失校验 & auto 自动兜底模式共用）
  // ------------------------------------------------------------------
  const PREVIEW_SEL = [
    'uploader-file-preview',
    'file-preview',
    '[data-test-id*="file-preview"]',
    '[data-test-id*="attachment"]',
    'ms-prompt-media',
    'ms-file-chip',
    'ms-media-chip',
    'ms-chunk-media'
  ].join(',')

  const PROGRESS_SEL = '[role="progressbar"], mat-progress-bar, mat-progress-spinner, mat-spinner'

  function escapeCssAttrValue(str) {
    return String(str)
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/[\r\n\f]/g, ' ')
  }

  function buildFileAttrSelector(fileName, effectiveStem) {
    const parts = []
    if (fileName) {
      const escName = escapeCssAttrValue(fileName)
      parts.push(`[title*="${escName}"]`, `[aria-label*="${escName}"]`)
    }
    if (effectiveStem) {
      const escTime = escapeCssAttrValue(effectiveStem)
      parts.push(`[title*="${escTime}"]`, `[aria-label*="${escTime}"]`)
    }
    return parts.join(', ')
  }

  function countSelectorNodes(root, selector, isIgnoredFn) {
    if (!root?.querySelectorAll || !selector) return 0
    let count = 0
    try {
      for (const el of root.querySelectorAll(selector)) {
        if (!isIgnoredFn?.(el)) count++
      }
    } catch {
      return 0
    }
    return count
  }

  function countNameHits(root, matchesTextFn, isIgnoredFn) {
    if (!root) return 0
    let count = 0
    try {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (isIgnoredFn?.(node)) return NodeFilter.FILTER_SKIP
          const v = node.nodeValue || ''
          if (!v || v.length > 200) return NodeFilter.FILTER_SKIP
          return matchesTextFn(v) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
        }
      })
      while (walker.nextNode()) count++
    } catch {}
    return count
  }

  function waitForAttachment(scope, fileName, timeStem, timeoutMs, editor = null) {
    const observeRoot = scope?.isConnected ? scope : document.body
    const effectiveStem = timeStem && fileName && fileName.includes(timeStem) ? timeStem : ''
    const attrSel = buildFileAttrSelector(fileName, effectiveStem)

    const selfBtn = dockBtn?.isConnected ? dockBtn : document.getElementById(BUTTON_ID)
    const blockClipHost = document.getElementById(BLOCKCLIP_HOST_ID)
    const blockClipBtn = document.getElementById(BLOCKCLIP_BTN_ID)
    const isIgnoredNode = (node) =>
      Boolean(
        node &&
          ((host && (node === host || (isNode(node) && host.contains(node)))) ||
            (selfBtn && (node === selfBtn || (isNode(node) && selfBtn.contains(node)))) ||
            (blockClipHost && (node === blockClipHost || (isNode(node) && blockClipHost.contains(node)))) ||
            (blockClipBtn && (node === blockClipBtn || (isNode(node) && blockClipBtn.contains(node)))) ||
            (editor && (node === editor || (isNode(node) && editor.contains(node)))))
      )

    const matchesText = (txt) =>
      Boolean(txt && ((fileName && txt.includes(fileName)) || (effectiveStem && txt.includes(effectiveStem))))

    const baselinePreview = countSelectorNodes(observeRoot, PREVIEW_SEL, isIgnoredNode)
    const baselineAttr = countSelectorNodes(observeRoot, attrSel, isIgnoredNode)
    const baselineNameHits = countNameHits(observeRoot, matchesText, isIgnoredNode)
    const nameExistedBefore = baselineNameHits > 0

    // 基线芯片快照：防止框架重渲染旧预览卡片时被误判为本次新上传
    const baselineChips = new WeakSet()
    const snapshotChips = (sel) => {
      if (!sel || !observeRoot?.querySelectorAll) return
      try {
        for (const el of observeRoot.querySelectorAll(sel)) {
          if (!isIgnoredNode(el)) baselineChips.add(el)
        }
      } catch {}
    }
    snapshotChips(PREVIEW_SEL)
    snapshotChips(attrSel)
    snapshotChips(PROGRESS_SEL)

    const hasNewChip = (el) => {
      if (!isElement(el) || !el.querySelectorAll) return false
      try {
        for (const chip of el.querySelectorAll(PREVIEW_SEL)) {
          if (!isIgnoredNode(chip) && !baselineChips.has(chip)) return true
        }
        if (attrSel) {
          for (const chip of el.querySelectorAll(attrSel)) {
            if (!isIgnoredNode(chip) && !baselineChips.has(chip)) return true
          }
        }
      } catch {}
      return false
    }

    const countIncreased = () => countSelectorNodes(observeRoot, PREVIEW_SEL, isIgnoredNode) > baselinePreview
    const attrIncreased = () => countSelectorNodes(observeRoot, attrSel, isIgnoredNode) > baselineAttr
    let lastNameCheckAt = 0
    const nameIncreased = (force = false) => {
      const now = performance.now()
      if (!force && now - lastNameCheckAt < 120) return false
      lastNameCheckAt = now
      return countNameHits(observeRoot, matchesText, isIgnoredNode) > baselineNameHits
    }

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

    const matchesNode = (node, allowText = true) => {
      if (!node || isIgnoredNode(node)) return false
      if (node.nodeType === 3) return !nameExistedBefore && matchesText(node.nodeValue)
      if (node.nodeType !== 1) return false
      if (baselineChips.has(node)) return false

      const title = node.getAttribute?.('title') || ''
      const label = node.getAttribute?.('aria-label') || ''
      if (matchesText(title) || matchesText(label)) {
        if (!nameExistedBefore || attrIncreased()) return true
      }

      if (attrSel) {
        try {
          if (node.matches?.(attrSel) && (!nameExistedBefore || attrIncreased())) return true
        } catch {}
      }

      if (allowText) {
        try {
          if (node.matches?.(PREVIEW_SEL) && countIncreased()) return true
          if (hasNewChip(node) && (countIncreased() || attrIncreased())) return true
          if (node.matches?.(PROGRESS_SEL)) return true
          for (const prog of node.querySelectorAll(PROGRESS_SEL)) {
            if (!isIgnoredNode(prog) && !baselineChips.has(prog)) return true
          }
        } catch {}

        if (!nameExistedBefore && node !== document.body && node.tagName !== 'MAIN') {
          const txt = node.textContent || ''
          if (txt.length <= 4000 && matchesText(txt)) return true
        }
      }
      return false
    }

    const promise = new Promise((resolve) => {
      resolveFn = resolve

      obs = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (isIgnoredNode(m.target)) continue
          if (m.type === 'characterData') {
            if (!nameExistedBefore && matchesText(m.target.nodeValue)) return finish(true)
          } else if (m.type === 'attributes') {
            if (matchesNode(m.target, false)) return finish(true)
          } else {
            for (const node of m.addedNodes) {
              if (matchesNode(node, true)) return finish(true)
            }
          }
        }
        if (countIncreased() || attrIncreased() || nameIncreased(false)) finish(true)
      })

      // 优先仅监听输入/上传局部容器，避免 AI Studio / Gemini 长对话历史 DOM 变更导致主线程过载
      obs.observe(observeRoot, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['title', 'aria-label']
      })

      timer = setTimeout(() => {
        finish(countIncreased() || attrIncreased() || nameIncreased(true))
      }, timeoutMs)
    })

    return {
      promise,
      cancel: () => finish(false)
    }
  }

  // ------------------------------------------------------------------
  // Toast 提示（优先挂载于 ShadowRoot 内部，单实例防重叠、零宿主 DOM 污染）
  // ------------------------------------------------------------------
  let host = null
  let hostShadow = null
  let activeToast = null
  let toastFadeTimer = null
  let toastRemoveTimer = null

  function notify(message, type = 'info', durationMs = 1800) {
    const mountRoot = hostShadow || document.body || document.documentElement
    if (!mountRoot) return

    if (toastFadeTimer) clearTimeout(toastFadeTimer)
    if (toastRemoveTimer) clearTimeout(toastRemoveTimer)
    if (activeToast) {
      activeToast.remove()
      activeToast = null
    }

    const el = h('div', {
      text: message,
      style: {
        position: 'fixed',
        top: '24px',
        left: '50%',
        transform: 'translateX(-50%)',
        maxWidth: '86vw',
        backgroundColor: type === 'error' ? '#c5221f' : '#1e8e3e',
        color: '#ffffff',
        padding: '8px 16px',
        borderRadius: '8px',
        zIndex: '2147483647',
        boxShadow: '0 4px 14px rgba(0, 0, 0, 0.28)',
        fontSize: '13px',
        fontWeight: '500',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        pointerEvents: 'none',
        transition: 'opacity 0.18s ease, transform 0.18s ease',
        opacity: '1'
      }
    })

    activeToast = el
    mountRoot.appendChild(el)

    toastFadeTimer = setTimeout(() => {
      el.style.opacity = '0'
      el.style.transform = 'translateX(-50%) translateY(-6px)'
    }, durationMs)

    toastRemoveTimer = setTimeout(() => {
      el.remove()
      if (activeToast === el) activeToast = null
    }, durationMs + 250)
  }

  // ------------------------------------------------------------------
  // 核心文件附加执行器（粘贴直发 / 拖拽直发 / 自动兜底）
  // ------------------------------------------------------------------
  function acquireLock() {
    if (busy) {
      notify(T.busy, 'error')
      return false
    }
    busy = true
    return true
  }

  function setBtnBusy(flag) {
    if (!dockBtn) return
    dockBtn.classList.toggle('busy', Boolean(flag))
  }

  function releaseDelayFor(mode) {
    return mode === 'input' ? 800 : 250
  }

  async function attachTextAsFile(text, options = {}) {
    const {
      editorOverride = null,
      customName = '',
      onSuccess = null,
      onFail = null,
      silent = false,
      lockHeld = false
    } = options

    if (!lockHeld && !acquireLock()) return false
    busy = true
    setBtnBusy(true)

    try {
      const editor = editorOverride || SITE.findEditor()
      if (!editor) {
        notify(T.noEditor, 'error')
        return false
      }

      if (!text || !text.trim()) {
        notify(T.empty, 'error')
        return false
      }

      const { fileName, timeStem } = makeFileName(text, customName, config.ext)

      if (document.activeElement !== editor) {
        try {
          editor.focus({ preventScroll: true })
        } catch {}
        await nextFrame()
      }

      const scope = SITE.findUploadScope(editor)

      const runStrategy = async (name, timeout) => {
        const waiter = waitForAttachment(scope, fileName, timeStem, timeout, editor)
        let result = { ok: false, release: noop }
        if (name === 'paste') {
          result = dispatchPasteEvent(editor, text, fileName)
        } else if (name === 'drop') {
          result = dispatchDropEvent(SITE.findDropTarget(editor), text, fileName)
        } else {
          result = dispatchNativeFileInput(text, fileName, scope)
        }
        if (!result.ok) {
          waiter.cancel()
          return false
        }
        scheduleRelease(result.release, releaseDelayFor(name))
        return await waiter.promise
      }

      // 模式 1：粘贴文件模式（默认，派发粘贴事件并瞬时校验附件挂载）
      if (config.uploadMode === 'paste') {
        if (await runStrategy('paste', SINGLE_MODE_VERIFY_MS)) {
          if (!silent) notify(`⚡ ${T.attached}：${fileName}`)
          if (typeof onSuccess === 'function') onSuccess(fileName)
          return true
        }
        notify(T.failed, 'error', 2800)
        if (typeof onFail === 'function') onFail()
        return false
      }

      // 模式 2：模拟拖拽模式
      if (config.uploadMode === 'drop') {
        if (await runStrategy('drop', SINGLE_MODE_VERIFY_MS)) {
          if (!silent) notify(`🖱️ ${T.attached}：${fileName}`)
          if (typeof onSuccess === 'function') onSuccess(fileName)
          return true
        }
        notify(T.failed, 'error', 2800)
        if (typeof onFail === 'function') onFail()
        return false
      }

      // 模式 3：自动检测兜底模式（依次尝试 paste -> drop -> input）
      const order = [preferredStrategy, ...STRATEGIES.filter((k) => k !== preferredStrategy)]
      for (let i = 0; i < order.length; i++) {
        const name = order[i]
        const timeout = i === 0 ? PRIMARY_TIMEOUT_MS : FALLBACK_TIMEOUT_MS
        if (await runStrategy(name, timeout)) {
          if (preferredStrategy !== name) {
            preferredStrategy = name
            config.lastStrategy = name
            saveConfig()
          }
          if (!silent) notify(`${T.attached}：${fileName}`)
          if (typeof onSuccess === 'function') onSuccess(fileName)
          return true
        }
      }

      notify(T.failed, 'error', 2800)
      if (typeof onFail === 'function') onFail()
      return false
    } catch (err) {
      console.error('[PasteAsFile] 附件投递异常:', err)
      notify(T.failed, 'error', 2800)
      if (typeof onFail === 'function') onFail()
      return false
    } finally {
      busy = false
      setBtnBusy(false)
    }
  }

  async function triggerActivePasteAsFile(customName = '', onSuccess = null, onFail = null) {
    if (!acquireLock()) return
    const editor = SITE.findEditor()
    if (!editor) {
      busy = false
      notify(T.noEditor, 'error')
      return
    }
    setBtnBusy(true)

    let text
    try {
      text = await readClipboardActive()
    } catch (err) {
      busy = false
      setBtnBusy(false)
      notify(T.denied, 'error', 3200)
      console.error('[PasteAsFile] 剪贴板读取异常:', err)
      return
    }

    await attachTextAsFile(text, { editorOverride: editor, customName, onSuccess, onFail, lockHeld: true })
  }

  // ------------------------------------------------------------------
  // Shadow DOM 悬浮面板 + 对话框外框磁吸按钮（全纯 DOM + CSSOM 构建，彻底免疫 CSP）
  // ------------------------------------------------------------------
  let toggleBtn
  let panel
  let dockBtn = null
  let observedComposerBox = null
  let missingEditorSince = 0
  let lastDockKey = ''

  function parseBgLuma(el) {
    if (!el) return null
    try {
      const bg = getComputedStyle(el).backgroundColor
      const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/)
      if (m) {
        const alpha = m[4] !== undefined ? parseFloat(m[4]) : 1
        if (alpha > 0.1) {
          return 0.2126 * +m[1] + 0.7152 * +m[2] + 0.0722 * +m[3]
        }
      }
    } catch {}
    return null
  }

  function isPageDark() {
    const root = document.documentElement
    const body = document.body
    for (const el of [body, root]) {
      if (!el) continue
      const cls = typeof el.className === 'string' ? el.className.toLowerCase().trim() : ''
      if (cls) {
        const tokens = cls.split(/\s+/)
        if (tokens.includes('dark-theme') || tokens.includes('theme-dark') || tokens.includes('dark')) {
          return true
        }
        if (tokens.includes('light-theme') || tokens.includes('theme-light')) {
          return false
        }
      }
      const dataTheme = (el.getAttribute('data-theme') || el.getAttribute('data-color-scheme') || '').toLowerCase()
      if (dataTheme === 'dark') return true
      if (dataTheme === 'light') return false
    }
    for (const el of [body, root]) {
      if (!el) continue
      try {
        const cs = (getComputedStyle(el).colorScheme || '').trim().toLowerCase()
        if (cs === 'dark') return true
        if (cs === 'light') return false
      } catch {}
    }
    for (const el of [body, root, document.querySelector('chat-app, ms-app, main')]) {
      const luma = parseBgLuma(el)
      if (luma !== null) return luma < 128
    }
    return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches)
  }

  function buildSidePanel() {
    host = h('div', {
      id: HOST_ID,
      style: {
        position: 'fixed',
        zIndex: '2147483646',
        top: '0',
        left: '0',
        width: '0',
        height: '0'
      }
    })

    const shadow = host.attachShadow({ mode: 'closed' })
    hostShadow = shadow

    const cssText = [
      '* { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }',
      'button { transition: opacity 0.15s ease, background-color 0.15s ease; }',
      'button:hover { opacity: 0.92; }',
      `.txt-dock-tab { position: fixed; margin: 0; min-width: 24px; min-height: 24px; display: inline-flex; align-items: center; justify-content: center; background: ${ACCENT}; color: #ffffff; border: 1px solid rgba(255,255,255,0.24); font-size: 11px; font-weight: 700; letter-spacing: 1px; line-height: 1; cursor: grab; user-select: none; touch-action: none; opacity: 1; box-shadow: 0 2px 10px rgba(0,0,0,0.24); transition: transform 0.14s ease, opacity 0.14s ease, border-radius 0.14s ease; }`,
      '.txt-dock-tab:hover, .txt-dock-tab:focus-visible { opacity: 1; }',
      '.txt-dock-tab:focus-visible { outline: 2px solid #ffffff; outline-offset: -3px; }',
      '.txt-dock-tab[data-edge="right"] { writing-mode: vertical-rl; padding: 8px 6px; border-right: none; border-radius: 6px 0 0 6px; transform: translate(calc(100% - 24px), -50%); }',
      '.txt-dock-tab[data-edge="right"]:hover, .txt-dock-tab[data-edge="right"]:focus-visible { transform: translate(0, -50%); }',
      '.txt-dock-tab[data-edge="left"] { writing-mode: vertical-rl; padding: 8px 6px; border-left: none; border-radius: 0 6px 6px 0; transform: translate(calc(-100% + 24px), -50%); }',
      '.txt-dock-tab[data-edge="left"]:hover, .txt-dock-tab[data-edge="left"]:focus-visible { transform: translate(0, -50%); }',
      '.txt-dock-tab[data-edge="top"] { writing-mode: horizontal-tb; padding: 6px 10px; border-top: none; border-radius: 0 0 6px 6px; transform: translate(-50%, calc(-100% + 24px)); }',
      '.txt-dock-tab[data-edge="top"]:hover, .txt-dock-tab[data-edge="top"]:focus-visible { transform: translate(-50%, 0); }',
      '.txt-dock-tab[data-edge="bottom"] { writing-mode: horizontal-tb; padding: 6px 10px; border-bottom: none; border-radius: 6px 6px 0 0; transform: translate(-50%, calc(100% - 24px)); }',
      '.txt-dock-tab[data-edge="bottom"]:hover, .txt-dock-tab[data-edge="bottom"]:focus-visible { transform: translate(-50%, 0); }',
      '.txt-dock-tab.dragging { cursor: grabbing; opacity: 1; transition: none; border: 1px solid rgba(255,255,255,0.34); border-radius: 6px; transform: translate(-50%, -50%) !important; }',
      '.txt-icon-btn { background: transparent; border: none; min-width: 24px; min-height: 24px; padding: 2px 6px; border-radius: 4px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; color: inherit; }',
      '.txt-pos-bar { display: none; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; padding: 6px 8px; border-radius: 6px; margin-bottom: 8px; font-size: 11px; }',
      '.txt-pos-bar.open { display: flex; }',
      '.txt-pos-group { display: inline-flex; align-items: center; gap: 4px; }',
      '.txt-edge-btn { border: none; min-width: 24px; min-height: 24px; padding: 2px 6px; border-radius: 4px; font-size: 11px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }',
      '.txt-composer-dock-btn { position: fixed; top: 0; left: 0; margin: 0; display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 10px; border-radius: 999px; background: rgba(38, 38, 42, 0.86); color: #f4f4f5; border: 1px solid rgba(255, 255, 255, 0.16); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); font-size: 12px; font-weight: 500; line-height: 1; white-space: nowrap; cursor: pointer; user-select: none; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22); z-index: 2147483643; opacity: 0.92; transition: opacity 0.14s ease, background-color 0.14s ease, border-color 0.14s ease, visibility 0.14s ease; }',
      ':host([data-theme="light"]) .txt-composer-dock-btn { background: rgba(255, 255, 255, 0.9); color: #18181b; border-color: rgba(15, 23, 42, 0.14); box-shadow: 0 2px 8px rgba(15, 23, 42, 0.08); }',
      '.txt-composer-dock-btn:hover { opacity: 1; background: rgba(56, 56, 62, 0.94); border-color: rgba(255, 255, 255, 0.3); }',
      ':host([data-theme="light"]) .txt-composer-dock-btn:hover { background: rgba(244, 244, 245, 0.98); border-color: rgba(15, 23, 42, 0.28); }',
      '.txt-composer-dock-btn.busy { opacity: 0.5; cursor: progress; }',
      '.txt-composer-dock-btn.hidden { opacity: 0; visibility: hidden; pointer-events: none; }'
    ].join('\n')
    let styleInjected = false
    try {
      if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in shadow) {
        const sheet = new CSSStyleSheet()
        sheet.replaceSync(cssText)
        shadow.adoptedStyleSheets = [sheet]
        styleInjected = true
      }
    } catch {}
    if (!styleInjected) {
      try {
        const styleEl = document.createElement('style')
        styleEl.textContent = cssText
        shadow.appendChild(styleEl)
      } catch {}
    }

    toggleBtn = h('button', {
      type: 'button',
      className: 'txt-dock-tab',
      text: 'TXT',
      title: '点击打开 TXT 助手面板 (Alt+T) / 拖动或方向键调整四边位置',
      'aria-label': '打开 TXT 助手面板，聚焦后可使用方向键调整吸附位置',
      dataset: { edge: config.btnEdge }
    })

    const versionSmall = h('small', { text: 'v8.3.13', style: { fontWeight: 'normal', fontSize: '11px' } })

    const headerMoveBtn = h('button', {
      type: 'button',
      className: 'txt-icon-btn txt-move-btn',
      text: '⋮⋮',
      title: '移动面板：点击展开位置控制，聚焦后可用方向键微调（Shift+方向键切换吸附边）',
      'aria-label': '移动面板位置',
      'aria-expanded': 'false',
      style: { fontSize: '12px', lineHeight: '1' }
    })

    const titleText = h(
      'span',
      {
        style: { fontSize: '14px', fontWeight: '600', display: 'inline-flex', alignItems: 'center', gap: '6px' }
      },
      [headerMoveBtn, 'Gemini / AI Studio 转文件助手', versionSmall]
    )

    const dockCycleBtn = h('button', {
      type: 'button',
      className: 'txt-icon-btn txt-dock-cycle-btn',
      text: '⇄',
      title: '单次点击切换停靠边缘（右→下→左→上）',
      'aria-label': '切换停靠边缘',
      style: { fontSize: '13px', lineHeight: '1' }
    })

    const closeBtn = h('button', {
      type: 'button',
      className: 'txt-icon-btn',
      text: '×',
      title: '关闭 (Esc)',
      'aria-label': '关闭面板',
      style: {
        fontSize: '20px',
        lineHeight: '1'
      }
    })

    const headerActions = h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } }, [
      dockCycleBtn,
      closeBtn
    ])

    const headerRow = h(
      'div',
      {
        style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }
      },
      [titleText, headerActions]
    )

    const stepBtns = [
      { dx: -24, dy: 0, label: '←', title: '向左移动面板', step: 'left' },
      { dx: 0, dy: -24, label: '↑', title: '向上移动面板', step: 'up' },
      { dx: 0, dy: 24, label: '↓', title: '向下移动面板', step: 'down' },
      { dx: 24, dy: 0, label: '→', title: '向右移动面板', step: 'right' }
    ].map((item) => {
      const btn = h('button', {
        type: 'button',
        className: 'txt-icon-btn txt-step-btn',
        text: item.label,
        title: item.title,
        'aria-label': item.title,
        dataset: { step: item.step },
        style: { fontSize: '12px', lineHeight: '1' }
      })
      btn.addEventListener('click', () => stepMovePanel(item.dx, item.dy))
      return btn
    })

    const edgeBtns = [
      { edge: 'left', label: '左' },
      { edge: 'top', label: '上' },
      { edge: 'bottom', label: '下' },
      { edge: 'right', label: '右' }
    ].map((item) => {
      const btn = h('button', {
        type: 'button',
        className: 'txt-edge-btn',
        text: item.label,
        title: `吸附到${item.label}边`,
        dataset: { edge: item.edge }
      })
      btn.addEventListener('click', () => setDockEdge(item.edge))
      return btn
    })

    const posBar = h('div', { className: 'txt-pos-bar' }, [
      h('div', { className: 'txt-pos-group' }, [h('span', { text: '位置' }), ...stepBtns]),
      h('div', { className: 'txt-pos-group' }, [h('span', { text: '吸附' }), ...edgeBtns])
    ])

    const fileNameInput = h('input', {
      type: 'text',
      placeholder: '留空则提取首行智能命名...',
      style: {
        flex: '1',
        minWidth: '0',
        padding: '6px 10px',
        fontSize: '12px',
        borderRadius: '6px',
        outline: 'none',
        border: '1px solid #d4d4d8'
      }
    })

    const extSelect = h(
      'select',
      {
        title: '选择文件扩展名',
        style: {
          padding: '6px 8px',
          fontSize: '12px',
          borderRadius: '6px',
          outline: 'none',
          border: '1px solid #d4d4d8',
          cursor: 'pointer'
        }
      },
      EXTS.map((ext) => h('option', { value: ext, text: ext }))
    )
    extSelect.value = config.ext

    const nameRow = h(
      'div',
      {
        style: { display: 'flex', gap: '6px', marginBottom: '8px' }
      },
      [fileNameInput, extSelect]
    )

    const textArea = h('textarea', {
      placeholder: '在此粘贴长文本 (Ctrl+Enter 立即转文件放入输入框)...',
      style: {
        width: '100%',
        height: '155px',
        padding: '10px',
        fontSize: '13px',
        lineHeight: '1.5',
        borderRadius: '8px',
        resize: 'vertical',
        outline: 'none',
        border: '1px solid #d4d4d8',
        boxSizing: 'border-box'
      }
    })

    const metaCount = h('span', { text: '0 字 · 0 行 · 0 B' })
    const clearBtn = h('button', {
      type: 'button',
      text: '清空内容',
      style: {
        background: 'transparent',
        border: 'none',
        cursor: 'pointer',
        fontSize: '12px',
        textDecoration: 'underline',
        minHeight: '24px',
        padding: '2px 4px',
        color: 'inherit'
      }
    })

    const metaBar = h(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          margin: '6px 0 10px',
          fontSize: '12px'
        }
      },
      [metaCount, clearBtn]
    )

    const modeMeta = [
      { id: 'auto', label: '🔄 自动', tip: '自动选择最稳妥的上传方式，失败时自动切换重试（推荐）' },
      { id: 'paste', label: '⚡ 快速粘贴', tip: '以剪贴板粘贴方式直接添加附件，界面无闪烁' },
      { id: 'drop', label: '🧲 拖放', tip: '模拟将文件拖放到对话框中上传' }
    ]

    const segContainer = h('div', {
      style: {
        display: 'flex',
        padding: '2px',
        borderRadius: '6px',
        gap: '2px'
      }
    })

    const modeBtns = modeMeta.map((m) => {
      const b = h('button', {
        type: 'button',
        text: m.label,
        title: m.tip,
        dataset: { mode: m.id },
        style: {
          border: 'none',
          fontSize: '11px',
          minWidth: '24px',
          minHeight: '24px',
          padding: '4px 7px',
          borderRadius: '4px',
          cursor: 'pointer',
          fontWeight: '500'
        }
      })
      segContainer.appendChild(b)
      return b
    })

    const modeRow = h(
      'div',
      {
        style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }
      },
      [h('span', { text: '上传方式' }), segContainer]
    )

    let isAdvancedOpen = false
    const advancedArrow = h('span', { text: '▸', style: { fontSize: '11px' } })
    const advancedToggleBtn = h(
      'button',
      {
        type: 'button',
        title: '展开或收起高级上传设置',
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          width: '100%',
          background: 'transparent',
          border: 'none',
          minHeight: '24px',
          padding: '4px 0 0',
          cursor: 'pointer',
          fontSize: '11.5px',
          color: 'inherit'
        }
      },
      [h('span', { text: '高级设置' }), advancedArrow]
    )
    advancedToggleBtn.setAttribute('aria-expanded', 'false')

    const advancedBox = h(
      'div',
      {
        style: {
          display: 'none',
          flexDirection: 'column',
          gap: '8px',
          paddingTop: '6px'
        }
      },
      [modeRow]
    )

    advancedToggleBtn.addEventListener('click', () => {
      isAdvancedOpen = !isAdvancedOpen
      advancedBox.style.display = isAdvancedOpen ? 'flex' : 'none'
      advancedArrow.textContent = isAdvancedOpen ? '▾' : '▸'
      advancedToggleBtn.setAttribute('aria-expanded', String(isAdvancedOpen))
      requestAnimationFrame(() => positionPanelNearDock())
    })

    const autoCheckbox = h('input', { type: 'checkbox', checked: config.autoIntercept })
    const autoLabel = h(
      'label',
      {
        style: { display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', userSelect: 'none' }
      },
      [autoCheckbox, h('span', { text: '网页原生粘贴超长自动转附件' })]
    )

    const thresholdInput = h('input', {
      type: 'number',
      min: String(MIN_AUTO_THRESHOLD),
      max: String(MAX_AUTO_THRESHOLD),
      step: '500',
      value: String(config.threshold),
      style: {
        width: '58px',
        padding: '2px 6px',
        fontSize: '12px',
        borderRadius: '4px',
        textAlign: 'center',
        border: '1px solid #d4d4d8'
      }
    })

    const thresholdWrap = h(
      'span',
      {
        style: { display: 'inline-flex', alignItems: 'center', gap: '4px' }
      },
      ['≥', thresholdInput, '字']
    )

    const autoRow = h(
      'div',
      {
        title: '开启后，直接在网页对话输入框 Ctrl+V 粘贴超过指定字数时，将自动拦截并转为文件附件',
        style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' }
      },
      [autoLabel, thresholdWrap]
    )

    const settingBox = h(
      'div',
      {
        style: {
          borderRadius: '8px',
          padding: '8px 10px',
          marginBottom: '12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          fontSize: '12px'
        }
      },
      [autoRow, advancedToggleBtn, advancedBox]
    )

    const clipBtn = h('button', {
      type: 'button',
      text: '读取剪贴板直传',
      title: '跳过渲染，直接读取剪贴板极速生成文件 (同 Ctrl+Shift+V)',
      style: {
        flex: '1',
        padding: '8px 10px',
        fontSize: '12px',
        fontWeight: '500',
        borderRadius: '6px',
        cursor: 'pointer',
        border: '1px solid #d4d4d8'
      }
    })

    const dropBtn = h('button', {
      type: 'button',
      text: '转为文件粘贴入框',
      title: '快捷键: Ctrl + Enter',
      style: {
        flex: '1.4',
        padding: '8px 12px',
        fontSize: '13px',
        fontWeight: '600',
        color: '#ffffff',
        backgroundColor: ACCENT,
        border: 'none',
        borderRadius: '6px',
        cursor: 'pointer'
      }
    })

    const btnGroup = h('div', { style: { display: 'flex', gap: '8px' } }, [clipBtn, dropBtn])
    const statusDiv = h('div', {
      style: { marginTop: '8px', fontSize: '12px', minHeight: '16px', textAlign: 'center' }
    })

    panel = h(
      'div',
      {
        style: {
          display: 'none',
          position: 'fixed',
          right: '16px',
          top: '50%',
          transform: 'translateY(-50%)',
          width: '390px',
          maxWidth: 'calc(100vw - 32px)',
          maxHeight: '92vh',
          overflowY: 'auto',
          borderRadius: '12px',
          boxShadow: '0 12px 36px rgba(0, 0, 0, 0.3)',
          padding: '16px',
          boxSizing: 'border-box',
          fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
        }
      },
      [headerRow, posBar, nameRow, textArea, metaBar, settingBox, btnGroup, statusDiv]
    )

    dockBtn = h('button', {
      id: BUTTON_ID,
      type: 'button',
      className: 'txt-composer-dock-btn hidden',
      text: T.label,
      title: T.tooltip
    })
    dockBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault()
    })
    dockBtn.addEventListener('click', (e) => {
      if (!e.isTrusted) return
      e.preventDefault()
      e.stopPropagation()
      triggerActivePasteAsFile()
    })

    shadow.appendChild(dockBtn)
    shadow.appendChild(toggleBtn)
    shadow.appendChild(panel)

    let lastAppliedDark = null
    let lastStatusError = false
    let panelManuallyMoved = false
    function applyTheme() {
      const dark = isPageDark()
      lastAppliedDark = dark
      host.dataset.theme = dark ? 'dark' : 'light'
      const bgPanel = dark ? '#1e1f22' : '#ffffff'
      const bgSubtle = dark ? '#2b2d31' : '#f4f4f5'
      const bgInput = dark ? '#2b2d31' : '#fafafa'
      const textMain = dark ? '#f4f4f5' : '#18181b'
      const textMuted = dark ? '#a1a1aa' : '#475569'
      const borderCol = dark ? '#3f3f46' : '#e4e4e7'
      const borderIn = dark ? '#52525b' : '#d4d4d8'
      const segBg = dark ? '#141517' : '#e4e4e7'
      const segActive = dark ? '#3f3f46' : '#ffffff'

      panel.style.backgroundColor = bgPanel
      panel.style.color = textMain
      panel.style.border = `1px solid ${borderCol}`
      panel.style.colorScheme = dark ? 'dark' : 'light'

      versionSmall.style.color = textMuted
      headerMoveBtn.style.color = textMuted
      dockCycleBtn.style.color = textMuted
      closeBtn.style.color = textMuted
      metaBar.style.color = textMuted
      posBar.style.backgroundColor = bgSubtle
      posBar.style.color = textMuted
      stepBtns.forEach((btn) => {
        btn.style.color = textMain
      })
      edgeBtns.forEach((btn) => {
        const active = btn.dataset.edge === config.btnEdge
        btn.style.backgroundColor = active ? ACCENT : 'transparent'
        btn.style.color = active ? '#ffffff' : textMuted
        btn.setAttribute('aria-pressed', String(active))
      })
      if (statusDiv.textContent) {
        statusDiv.style.color = lastStatusError ? (dark ? ERROR_DARK : ERROR_LIGHT) : dark ? ACCENT_DARK_TEXT : ACCENT
      }

      ;[fileNameInput, extSelect, thresholdInput].forEach((el) => {
        el.style.backgroundColor = bgInput
        el.style.color = textMain
        el.style.border = `1px solid ${borderIn}`
        el.style.colorScheme = dark ? 'dark' : 'light'
      })

      textArea.style.backgroundColor = bgPanel
      textArea.style.color = textMain
      textArea.style.border = `1px solid ${borderIn}`
      textArea.style.colorScheme = dark ? 'dark' : 'light'

      settingBox.style.backgroundColor = bgSubtle
      advancedToggleBtn.style.color = textMuted
      advancedToggleBtn.style.borderTop = `1px solid ${borderCol}`
      segContainer.style.backgroundColor = segBg

      clipBtn.style.backgroundColor = bgSubtle
      clipBtn.style.color = textMain
      clipBtn.style.border = `1px solid ${borderIn}`

      modeBtns.forEach((btn) => {
        const active = btn.dataset.mode === config.uploadMode
        btn.style.backgroundColor = active ? segActive : 'transparent'
        btn.style.color = active ? textMain : textMuted
        btn.style.boxShadow = active ? '0 1px 3px rgba(0,0,0,0.16)' : 'none'
      })
    }

    function updateModeUI() {
      dropBtn.textContent = config.uploadMode === 'drop' ? '转为文件拖入框内' : '转为文件粘贴入框'
      applyTheme()
    }

    function setStatus(msg, isError = false) {
      lastStatusError = Boolean(isError)
      const dark = lastAppliedDark !== null ? lastAppliedDark : isPageDark()
      statusDiv.style.color = lastStatusError ? (dark ? ERROR_DARK : ERROR_LIGHT) : dark ? ACCENT_DARK_TEXT : ACCENT
      statusDiv.textContent = msg
    }

    let metaDebounceTimer = null
    function computeMetaNow() {
      const val = textArea.value
      if (!val) {
        metaCount.textContent = '0 字 · 0 行 · 0 B'
        return
      }
      const lines = countLinesFast(val)
      metaCount.textContent = `${val.length.toLocaleString()} 字 · ${lines} 行 · ${formatBytes(val)}`
    }

    function updateMeta() {
      const len = textArea.value.length
      if (len > 10000) {
        if (metaDebounceTimer) clearTimeout(metaDebounceTimer)
        metaDebounceTimer = setTimeout(computeMetaNow, 100)
      } else {
        computeMetaNow()
      }
    }

    let autoCloseTimer = null
    const clearAutoClose = () => {
      if (autoCloseTimer) {
        clearTimeout(autoCloseTimer)
        autoCloseTimer = null
      }
    }

    function applyDockTabPosition(edge, posPct, marginPx = 12) {
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280
      const vh = window.innerHeight || document.documentElement.clientHeight || 800
      toggleBtn.dataset.edge = edge
      toggleBtn.style.left = 'auto'
      toggleBtn.style.right = 'auto'
      toggleBtn.style.top = 'auto'
      toggleBtn.style.bottom = 'auto'
      if (edge === 'left' || edge === 'right') {
        const halfH = (toggleBtn.offsetHeight || 44) / 2
        const minY = Math.min(vh / 2, halfH + marginPx)
        const maxY = Math.max(vh / 2, vh - halfH - marginPx)
        const y = Math.min(maxY, Math.max(minY, (posPct / 100) * vh))
        toggleBtn.style.top = `${Math.round(y)}px`
        toggleBtn.style[edge] = '0'
      } else {
        const halfW = (toggleBtn.offsetWidth || 44) / 2
        const minX = Math.min(vw / 2, halfW + marginPx)
        const maxX = Math.max(vw / 2, vw - halfW - marginPx)
        const x = Math.min(maxX, Math.max(minX, (posPct / 100) * vw))
        toggleBtn.style.left = `${Math.round(x)}px`
        toggleBtn.style[edge] = '0'
      }
    }

    function positionPanelNearDock(marginPx = 14) {
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280
      const vh = window.innerHeight || document.documentElement.clientHeight || 800
      const rect = panel.getBoundingClientRect()
      const w = panel.offsetWidth || rect.width || 390
      const h = panel.offsetHeight || rect.height || 360
      let left
      let top
      if (panelManuallyMoved && panel.style.left && panel.style.top) {
        left = parseFloat(panel.style.left)
        top = parseFloat(panel.style.top)
        if (!Number.isFinite(left)) left = vw - w - marginPx
        if (!Number.isFinite(top)) top = (vh - h) / 2
      } else {
        const edge = config.btnEdge
        const pct = config.btnPosPct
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
      panel.style.left = `${Math.round(clampedLeft)}px`
      panel.style.top = `${Math.round(clampedTop)}px`
      panel.style.right = 'auto'
      panel.style.bottom = 'auto'
      panel.style.transform = 'none'
    }

    const EDGE_CYCLE = ['right', 'bottom', 'left', 'top']

    function setDockEdge(nextEdge) {
      if (!VALID_EDGES.includes(nextEdge)) return
      config.btnEdge = nextEdge
      applyDockTabPosition(config.btnEdge, config.btnPosPct)
      saveConfig()
      applyTheme()
      if (panel.style.display !== 'none') {
        panelManuallyMoved = false
        positionPanelNearDock()
      }
    }

    function moveDockTabByArrow(key, shiftKey) {
      const stepPct = 5
      const curEdge = config.btnEdge
      if (shiftKey) {
        const edgeMap = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' }
        setDockEdge(edgeMap[key])
        return
      }
      if (curEdge === 'left' || curEdge === 'right') {
        if (key === 'ArrowLeft') {
          setDockEdge('left')
          return
        }
        if (key === 'ArrowRight') {
          setDockEdge('right')
          return
        }
        if (key === 'ArrowUp') {
          if (config.btnPosPct <= 5) {
            setDockEdge('top')
            return
          }
          config.btnPosPct = clampPct(config.btnPosPct - stepPct, config.btnPosPct)
        } else if (key === 'ArrowDown') {
          if (config.btnPosPct >= 95) {
            setDockEdge('bottom')
            return
          }
          config.btnPosPct = clampPct(config.btnPosPct + stepPct, config.btnPosPct)
        }
      } else {
        if (key === 'ArrowUp') {
          setDockEdge('top')
          return
        }
        if (key === 'ArrowDown') {
          setDockEdge('bottom')
          return
        }
        if (key === 'ArrowLeft') {
          if (config.btnPosPct <= 5) {
            setDockEdge('left')
            return
          }
          config.btnPosPct = clampPct(config.btnPosPct - stepPct, config.btnPosPct)
        } else if (key === 'ArrowRight') {
          if (config.btnPosPct >= 95) {
            setDockEdge('right')
            return
          }
          config.btnPosPct = clampPct(config.btnPosPct + stepPct, config.btnPosPct)
        }
      }
      applyDockTabPosition(config.btnEdge, config.btnPosPct)
      saveConfig()
      applyTheme()
    }

    function stepMovePanel(dx, dy, marginPx = 14) {
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280
      const vh = window.innerHeight || document.documentElement.clientHeight || 800
      const rect = panel.getBoundingClientRect()
      const w = panel.offsetWidth || rect.width || 390
      const h = panel.offsetHeight || rect.height || 360
      const curLeft = Number.isFinite(parseFloat(panel.style.left)) ? parseFloat(panel.style.left) : rect.left
      const curTop = Number.isFinite(parseFloat(panel.style.top)) ? parseFloat(panel.style.top) : rect.top
      const nextLeft = Math.min(Math.max(marginPx, curLeft + dx), Math.max(marginPx, vw - w - marginPx))
      const nextTop = Math.min(Math.max(marginPx, curTop + dy), Math.max(marginPx, vh - h - marginPx))
      panelManuallyMoved = true
      panel.style.left = `${Math.round(nextLeft)}px`
      panel.style.top = `${Math.round(nextTop)}px`
      panel.style.right = 'auto'
      panel.style.bottom = 'auto'
      panel.style.transform = 'none'
    }

    function openPanel() {
      clearAutoClose()
      panelManuallyMoved = false
      applyTheme()
      setStatus('')
      panel.style.display = 'block'
      toggleBtn.style.display = 'none'
      positionPanelNearDock()
      textArea.focus()
    }

    function closePanel() {
      clearAutoClose()
      panel.style.display = 'none'
      toggleBtn.style.display = 'block'
      applyDockTabPosition(config.btnEdge, config.btnPosPct)
    }

    updateModeUI()
    const mountParent = document.body || document.documentElement
    if (mountParent) mountParent.appendChild(host)
    applyDockTabPosition(config.btnEdge, config.btnPosPct)
    window.addEventListener('resize', () => {
      requestAnimationFrame(() => {
        applyDockTabPosition(config.btnEdge, config.btnPosPct)
        if (panel.style.display !== 'none') positionPanelNearDock()
      })
    })
    ;['paste', 'keydown', 'keyup', 'input'].forEach((evtName) => {
      panel.addEventListener(evtName, (e) => e.stopPropagation(), false)
    })

    modeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        config.uploadMode = btn.dataset.mode
        if (config.uploadMode !== 'auto') {
          preferredStrategy = config.uploadMode
          config.lastStrategy = config.uploadMode
        }
        updateModeUI()
        saveConfig()
      })
    })

    // PointerEvent + setPointerCapture：二维自由拖动 → 松手就近吸附上下左右四边，严格抑制松手误开面板
    let suppressClickUntil = 0
    toggleBtn.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return
      const pointerId = e.pointerId
      const startX = e.clientX
      const startY = e.clientY
      const rect = toggleBtn.getBoundingClientRect()
      const startCenterX = rect.left + rect.width / 2
      const startCenterY = rect.top + rect.height / 2
      let curCenterX = startCenterX
      let curCenterY = startCenterY
      let moved = false
      let finished = false
      try {
        toggleBtn.setPointerCapture(pointerId)
      } catch {}

      const onMove = (moveEvt) => {
        if (moveEvt.pointerId !== pointerId) return
        const dx = moveEvt.clientX - startX
        const dy = moveEvt.clientY - startY
        if (!moved && Math.max(Math.abs(dx), Math.abs(dy)) > 4) {
          moved = true
          toggleBtn.classList.add('dragging')
        }
        if (!moved) return
        moveEvt.preventDefault()
        const vw = window.innerWidth || document.documentElement.clientWidth || 1280
        const vh = window.innerHeight || document.documentElement.clientHeight || 800
        curCenterX = Math.min(vw - 12, Math.max(12, startCenterX + dx))
        curCenterY = Math.min(vh - 12, Math.max(12, startCenterY + dy))
        toggleBtn.style.left = `${Math.round(curCenterX)}px`
        toggleBtn.style.top = `${Math.round(curCenterY)}px`
        toggleBtn.style.right = 'auto'
        toggleBtn.style.bottom = 'auto'
      }

      const finish = () => {
        if (finished) return
        finished = true
        toggleBtn.removeEventListener('pointermove', onMove)
        toggleBtn.removeEventListener('pointerup', finish)
        toggleBtn.removeEventListener('pointercancel', finish)
        toggleBtn.removeEventListener('lostpointercapture', finish)
        window.removeEventListener('blur', finish)
        try {
          if (toggleBtn.hasPointerCapture?.(pointerId)) toggleBtn.releasePointerCapture(pointerId)
        } catch {}
        if (moved) {
          toggleBtn.classList.remove('dragging')
          suppressClickUntil = performance.now() + 400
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
              ? clampPct((curCenterY / vh) * 100, config.btnPosPct)
              : clampPct((curCenterX / vw) * 100, config.btnPosPct)
          config.btnEdge = nextEdge
          config.btnPosPct = nextPct
          applyDockTabPosition(nextEdge, nextPct)
          saveConfig()
        }
      }

      toggleBtn.addEventListener('pointermove', onMove)
      toggleBtn.addEventListener('pointerup', finish)
      toggleBtn.addEventListener('pointercancel', finish)
      toggleBtn.addEventListener('lostpointercapture', finish)
      window.addEventListener('blur', finish)
    })

    toggleBtn.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        e.stopPropagation()
        moveDockTabByArrow(e.key, Boolean(e.shiftKey))
      }
    })

    headerMoveBtn.addEventListener('click', () => {
      const open = posBar.classList.toggle('open')
      headerMoveBtn.setAttribute('aria-expanded', String(open))
      requestAnimationFrame(() => positionPanelNearDock())
    })

    headerMoveBtn.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        e.stopPropagation()
        if (e.shiftKey) {
          const edgeMap = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' }
          setDockEdge(edgeMap[e.key])
        } else {
          const deltaMap = {
            ArrowLeft: [-24, 0],
            ArrowRight: [24, 0],
            ArrowUp: [0, -24],
            ArrowDown: [0, 24]
          }
          const [dx, dy] = deltaMap[e.key]
          stepMovePanel(dx, dy)
        }
      }
    })

    dockCycleBtn.addEventListener('click', () => {
      const idx = EDGE_CYCLE.indexOf(config.btnEdge)
      setDockEdge(EDGE_CYCLE[(idx + 1) % EDGE_CYCLE.length])
    })

    toggleBtn.addEventListener('click', (e) => {
      e.preventDefault()
      if (performance.now() < suppressClickUntil) {
        suppressClickUntil = 0
        return
      }
      openPanel()
    })

    closeBtn.addEventListener('click', closePanel)

    extSelect.addEventListener('change', () => {
      config.ext = extSelect.value
      saveConfig()
    })
    autoCheckbox.addEventListener('change', () => {
      config.autoIntercept = autoCheckbox.checked
      saveConfig()
    })
    thresholdInput.addEventListener('change', () => {
      const val = parseInt(thresholdInput.value, 10)
      config.threshold = Number.isFinite(val)
        ? Math.min(MAX_AUTO_THRESHOLD, Math.max(MIN_AUTO_THRESHOLD, val))
        : defaultConfig.threshold
      thresholdInput.value = String(config.threshold)
      saveConfig()
    })

    textArea.addEventListener('input', updateMeta)

    clearBtn.addEventListener('click', () => {
      textArea.value = ''
      fileNameInput.value = ''
      computeMetaNow()
      setStatus('')
      textArea.focus()
    })

    async function handleManualSubmit() {
      const content = textArea.value
      if (!content.trim()) {
        setStatus('请先在上方粘贴文本内容', true)
        return
      }
      await attachTextAsFile(content, {
        customName: fileNameInput.value,
        onSuccess: (finalName) => {
          setStatus(`已成功放入：${finalName}`)
          textArea.value = ''
          fileNameInput.value = ''
          computeMetaNow()
          clearAutoClose()
          autoCloseTimer = setTimeout(closePanel, 550)
        },
        onFail: () => {
          setStatus('未检测到附件挂载，内容已保留，请重试或在高级设置中切换上传方式', true)
        }
      })
    }

    dropBtn.addEventListener('click', handleManualSubmit)

    clipBtn.addEventListener('click', (e) => {
      if (!e.isTrusted) return
      triggerActivePasteAsFile(
        fileNameInput.value,
        (finalName) => {
          setStatus(`已从剪贴板直传：${finalName}`)
          fileNameInput.value = ''
          clearAutoClose()
          autoCloseTimer = setTimeout(closePanel, 550)
        },
        () => {
          setStatus('未检测到附件挂载，请在高级设置中切换上传方式后重试', true)
        }
      )
    })

    panel.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault()
        handleManualSubmit()
      }
    })

    // 跟随站点主题切换同步面板与磁吸按钮（按 lastAppliedDark 去重，不监听高频 style 属性）
    let themeObserver = null
    let themeObserverActive = false
    const refreshTheme = () => {
      if (lastAppliedDark !== null && isPageDark() === lastAppliedDark) return
      applyTheme()
    }

    function startThemeWatch() {
      if (themeObserverActive) return
      if (!themeObserver) themeObserver = new MutationObserver(refreshTheme)
      themeObserverActive = true
      try {
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['class', 'data-theme', 'data-color-scheme']
        })
        if (document.body) {
          themeObserver.observe(document.body, {
            attributes: true,
            attributeFilter: ['class', 'data-theme', 'data-color-scheme']
          })
        }
      } catch {}
    }

    function stopThemeWatch() {
      if (!themeObserverActive) return
      themeObserverActive = false
      if (themeObserver) themeObserver.disconnect()
    }

    try {
      const mq = window.matchMedia('(prefers-color-scheme: dark)')
      if (mq.addEventListener) mq.addEventListener('change', refreshTheme)
      else if (mq.addListener) mq.addListener(refreshTheme)
    } catch {}

    startThemeWatch()

    return {
      openPanel,
      closePanel,
      isPanelOpen: () => panel.style.display !== 'none',
      startThemeWatch,
      stopThemeWatch,
      refreshTheme
    }
  }

  // ------------------------------------------------------------------
  // Shadow DOM 对话框外框磁吸定位（零侵入 Gemini/AI Studio DOM + 与 BlockClip 自动并排）
  // ------------------------------------------------------------------
  let boxResizeObserver = null
  let dockSyncRafId = 0

  function hideDockBtn() {
    if (!dockBtn) return
    if (!dockBtn.classList.contains('hidden')) dockBtn.classList.add('hidden')
    lastDockKey = 'hidden'
  }

  function watchComposerBox(box) {
    if (observedComposerBox === box) return
    if (boxResizeObserver) {
      boxResizeObserver.disconnect()
      if (box?.isConnected) {
        try {
          boxResizeObserver.observe(box)
          let p = box.parentElement
          for (let i = 0; i < 4 && p && p !== document.body; i++) {
            const pr = p.getBoundingClientRect()
            if (pr.width > 0 && pr.height > 0) {
              boxResizeObserver.observe(p)
              break
            }
            p = p.parentElement
          }
          for (const shell of document.querySelectorAll(
            'main, chat-app, ms-app, [data-testid="vega-shell"], .chunk-editor-main'
          )) {
            if (shell && shell !== box) boxResizeObserver.observe(shell)
          }
        } catch {}
      }
    }
    observedComposerBox = box || null
  }

  function syncComposerDock() {
    const mountParent = document.body || document.documentElement
    if (host && mountParent && !host.isConnected) {
      mountParent.appendChild(host)
    }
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
    const btnW = dockBtn.offsetWidth || Math.round(dockBtn.getBoundingClientRect().width) || 96
    const btnH = dockBtn.offsetHeight || Math.round(dockBtn.getBoundingClientRect().height) || 26

    const bcHost = document.getElementById(BLOCKCLIP_HOST_ID)
    const bcWidth = bcHost ? Number(bcHost.dataset.bcDockWidth) || 0 : 0
    const leftOffset = bcWidth > 0 ? bcWidth + 6 : 0

    const padLeft =
      SITE === ADAPTERS.aistudio && !hasVisualCardBox(box) ? parseFloat(getComputedStyle(box).paddingLeft) || 0 : 0
    const rawX = rect.left + padLeft + leftOffset
    const spaceBelow = vh - rect.bottom
    // 下方留白足以完整容纳按钮且零接触底边(>= btnH+4)时贴左下角，否则(如 Agent/AI Studio)翻转至左上角外沿
    let rawY = spaceBelow >= btnH + 4 ? Math.min(rect.bottom + 8, vh - btnH - 4) : rect.top - btnH - 8
    if (rawY < 8) rawY = Math.min(rect.bottom + 6, vh - btnH - 4)

    const x = Math.round(Math.min(Math.max(8, rawX), Math.max(8, vw - btnW - 8)))
    const y = Math.round(Math.min(Math.max(8, rawY), Math.max(8, vh - btnH - 4)))
    const key = `${x},${y},${btnW},${bcWidth}`

    if (dockBtn.classList.contains('hidden')) dockBtn.classList.remove('hidden')
    if (key !== lastDockKey) {
      dockBtn.style.transform = `translate3d(${x}px, ${y}px, 0)`
      lastDockKey = key
    }
    return 'docked'
  }

  function scheduleDockSync() {
    if (dockSyncRafId) return
    dockSyncRafId = requestAnimationFrame(() => {
      dockSyncRafId = 0
      syncComposerDock()
    })
  }

  if (typeof ResizeObserver === 'function') {
    boxResizeObserver = new ResizeObserver(() => {
      scheduleDockSync()
    })
  }

  // ------------------------------------------------------------------
  // BlockClip 格式精准识别（与 BlockClip 侧保持同源围栏感知判定，避免双脚本互抢）
  // ------------------------------------------------------------------
  const BC_HEADER_RE = /^File:\s*(.+?)(?:\s*\((lines?\s*[\d\s,-]+)\))?\s*$/i
  const BC_FENCE_START_RE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/

  function matchFenceStart(line) {
    if (!line) return null
    const m = line.match(BC_FENCE_START_RE)
    if (!m) return null
    const fenceStr = m[1]
    const infoStr = (m[2] || '').trim()
    if (fenceStr[0] === '`' && infoStr.includes('`')) return null
    return { fenceChar: fenceStr[0], fenceLen: fenceStr.length }
  }

  function looksLikeBlockClipText(text) {
    if (!text || text.length < 32) return false
    const sample = text.length > 65536 ? text.slice(0, 65536) : text
    const clean = (sample.charCodeAt(0) === 0xfeff ? sample.slice(1) : sample).replace(/\r\n?/g, '\n')
    if (!/file:/i.test(clean)) return false
    if (!/^ {0,3}(`{3,}|~{3,})/m.test(clean)) return false

    const lines = clean.split('\n')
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

      if (BC_HEADER_RE.test(line)) {
        headerCount++
        hasPendingHeader = true
        continue
      }

      const fence = matchFenceStart(line)
      if (fence) {
        if (hasPendingHeader) {
          fencedHeaderCount++
          hasPendingHeader = false
        }
        inFence = true
        fenceEndRe = new RegExp(`^ {0,3}${fence.fenceChar}{${fence.fenceLen},}\\s*$`)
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

    if (headerCount >= 2 && fencedHeaderCount >= 1) return true
    if (
      headerCount === 1 &&
      fencedHeaderCount === 1 &&
      text.length >= 4096 &&
      firstNonEmptyLine &&
      BC_HEADER_RE.test(firstNonEmptyLine)
    ) {
      return true
    }
    return false
  }

  // ------------------------------------------------------------------
  // 统一启动入口（容错隔离，保证任一模块异常不牵连核心功能）
  // ------------------------------------------------------------------
  let panelApi = null

  function boot() {
    try {
      panelApi = buildSidePanel()
    } catch (err) {
      console.error('[PasteAsFile] 侧边悬浮面板构建失败:', err)
    }

    try {
      let checkQueued = false
      let domCheckTimer = null
      let domCheckRafId = 0
      let lastCheckTime = 0
      let observerActive = false
      let observerSleepTimer = null
      let routeClickTimers = []
      let forceWatchUntil = 0
      let sweepTimer = null
      let lastHref = location.href

      function clearRouteClickTimers() {
        for (const id of routeClickTimers) clearTimeout(id)
        routeClickTimers = []
      }

      function stopObserver() {
        if (observerSleepTimer) {
          clearTimeout(observerSleepTimer)
          observerSleepTimer = null
        }
        clearRouteClickTimers()
        forceWatchUntil = 0
        if (observerActive) {
          observer.disconnect()
          observerActive = false
        }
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

      function isDockHealthy() {
        return Boolean(
          observedComposerBox?.isConnected && (!host || host.isConnected) && !dockBtn?.classList.contains('hidden')
        )
      }

      function startWatchWindow(durationMs = OBSERVER_WINDOW_MS, force = false) {
        if (document.visibilityState !== 'visible' || !document.body) return
        if (force) forceWatchUntil = Math.max(forceWatchUntil, performance.now() + durationMs)
        if (!force && performance.now() >= forceWatchUntil && isDockHealthy()) {
          stopObserver()
          return
        }
        if (!observerActive) {
          observer.observe(document.body, { childList: true, subtree: true })
          observerActive = true
        }
        if (observerSleepTimer) clearTimeout(observerSleepTimer)
        observerSleepTimer = setTimeout(stopObserver, durationMs)
      }

      function runMountCheck() {
        const state = syncComposerDock()
        if (state === 'docked' && performance.now() >= forceWatchUntil) {
          stopObserver()
        }
        return state
      }

      // 仅在切对话/锚点丢失时短窗监听 DOM；稳态下靠 ResizeObserver + 低频坐标对齐，零卡顿
      const observer = new MutationObserver(() => {
        const hrefChanged = location.href !== lastHref
        if (hrefChanged) {
          lastHref = location.href
          forceWatchUntil = Math.max(forceWatchUntil, performance.now() + OBSERVER_WINDOW_MS)
        }
        const inForceWindow = performance.now() < forceWatchUntil
        if (!hrefChanged && !inForceWindow && isDockHealthy()) {
          stopObserver()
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
              stopObserver()
            }
          })
        }, delay)
      })

      function onRouteOrWake(windowMs = OBSERVER_WINDOW_MS, force = false) {
        const hrefChanged = location.href !== lastHref
        if (hrefChanged) {
          lastHref = location.href
        }
        const needForce = force || hrefChanged
        const state = runMountCheck()
        if (needForce || state !== 'docked') {
          startWatchWindow(windowMs, needForce)
        }
      }

      function startSweep() {
        if (sweepTimer) return
        sweepTimer = setInterval(() => {
          if (document.visibilityState !== 'visible') return
          if (location.href !== lastHref) {
            onRouteOrWake(OBSERVER_WINDOW_MS, true)
            return
          }
          const state = runMountCheck()
          if (state !== 'docked') startWatchWindow(OBSERVER_WINDOW_MS, false)
        }, SWEEP_MS)
      }

      function stopSweep() {
        if (sweepTimer) {
          clearInterval(sweepTimer)
          sweepTimer = null
        }
      }

      window.addEventListener(DOCK_SYNC_EVENT, scheduleDockSync)
      window.addEventListener('resize', scheduleDockSync)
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

      for (const evtName of ['pagehide', 'beforeunload']) {
        window.addEventListener(
          evtName,
          () => {
            clearAllResiduals()
            stopObserver()
            watchComposerBox(null)
            stopSweep()
            panelApi?.stopThemeWatch?.()
          },
          true
        )
      }

      for (const evtName of ['pageshow', 'popstate', 'hashchange']) {
        window.addEventListener(
          evtName,
          () => {
            if (!busy) clearAllResiduals()
            panelApi?.startThemeWatch?.()
            panelApi?.refreshTheme?.()
            startSweep()
            onRouteOrWake(OBSERVER_WINDOW_MS, true)
          },
          true
        )
      }

      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          if (!busy) clearAllResiduals()
          panelApi?.startThemeWatch?.()
          panelApi?.refreshTheme?.()
          startSweep()
          onRouteOrWake(OBSERVER_WINDOW_MS)
        } else {
          stopObserver()
          watchComposerBox(null)
          stopSweep()
          panelApi?.stopThemeWatch?.()
        }
      })

      startSweep()
      onRouteOrWake(8000, true)
      requestAnimationFrame(syncComposerDock)
    } catch (err) {
      console.error('[PasteAsFile] 按钮磁吸定位初始化失败:', err)
    }

    // ----------------------------------------------------------------
    // 快捷键与原生 Paste 拦截通道
    // ----------------------------------------------------------------
    let nativePasteArmedUntil = 0
    let swallowUntil = 0
    let nativePasteFallbackTimer = null

    function disarmNativePaste() {
      nativePasteArmedUntil = 0
      if (nativePasteFallbackTimer) {
        clearTimeout(nativePasteFallbackTimer)
        nativePasteFallbackTimer = null
      }
    }

    function isEventFromHost(e) {
      if (!host) return false
      if (e.target === host || e.target === unwrap(host)) return true
      try {
        if (e.composedPath) {
          const path = e.composedPath()
          if (path.includes(host) || path.includes(unwrap(host))) return true
        }
      } catch {}
      return isNode(e.target) && host.contains(e.target)
    }

    // 仅当 BlockClip 宿主存在且明确开启了「聊天框粘贴自动转附件」时，才将 BlockClip 文本交由其自动接管
    function isBlockClipAutoInterceptEnabled() {
      const bcHost = document.getElementById(BLOCKCLIP_HOST_ID)
      return Boolean(bcHost && bcHost.dataset.bcAutoIntercept === '1')
    }

    function isEditableElement(el) {
      if (!isElement(el)) return false
      const tag = el.tagName
      if (tag === 'TEXTAREA') return !el.disabled && !el.readOnly
      if (tag === 'INPUT') {
        const type = (el.type || 'text').toLowerCase()
        return (
          !el.disabled && !el.readOnly && ['text', 'search', 'url', 'tel', 'email', 'password', 'number'].includes(type)
        )
      }
      return Boolean(el.isContentEditable)
    }

    function clipboardHasFile(cd) {
      if (!cd) return false
      try {
        if (cd.files && cd.files.length > 0) return true
        if (cd.items) {
          for (const it of Array.from(cd.items)) {
            if (it && it.kind === 'file') return true
          }
        }
      } catch {}
      return false
    }

    window.addEventListener('blur', disarmNativePaste, true)

    window.addEventListener(
      'paste',
      (e) => {
        if (isDispatchingSynthetic) return
        if (isEventFromHost(e)) return

        // 情况 0：已程序化处理，吞并迟到的原生 paste 避免重复粘进输入框
        if (e.isTrusted && performance.now() < swallowUntil) {
          if (clipboardHasFile(e.clipboardData)) {
            swallowUntil = 0
            return
          }
          swallowUntil = 0
          e.preventDefault()
          e.stopPropagation()
          e.stopImmediatePropagation()
          return
        }

        // 情况 1：Ctrl+Shift+V 借道原生 Paste 免弹窗秒传
        if (e.isTrusted && performance.now() < nativePasteArmedUntil) {
          disarmNativePaste()
          const cd = e.clipboardData
          const text = cd ? cd.getData('text/plain') : ''
          if (clipboardHasFile(cd) && !text.trim()) return

          e.preventDefault()
          e.stopPropagation()
          e.stopImmediatePropagation()

          attachTextAsFile(text)
          return
        }

        // 情况 2：网页原生粘贴超长文本自动转附件（严格限定仅当焦点在主对话编辑器内时生效）
        if (!config.autoIntercept || !e.isTrusted) return
        const cd = e.clipboardData
        if (!cd) return

        const text = cd.getData('text/plain')
        // 仅当纯文本未达阈值时放行文件/截图；若纯文本本身超长（如 Word/WPS/网页附带预览图），仍应转为文件附件
        if (!text || text.length < config.threshold) return

        // 仅当 BlockClip 已开启「聊天框粘贴自动转附件」且文本为 BlockClip 格式时放行，避免双放行导致长文糊进输入框
        if (isBlockClipAutoInterceptEnabled() && looksLikeBlockClipText(text)) return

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

        // 正忙时不拦截，避免 preventDefault 后吞掉用户粘贴
        if (busy) return

        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()

        attachTextAsFile(text, {
          editorOverride: editor,
          silent: true,
          onSuccess: (finalName) => {
            notify(`⚡ 已自动将 ${text.length.toLocaleString()} 字长文转为附件：${finalName}`)
          }
        })
      },
      true
    )

    window.addEventListener(
      'keydown',
      (e) => {
        if (!e.isTrusted) return
        if (e.repeat) return
        if (e.isComposing || e.keyCode === 229) return

        // Alt + T：开关右侧 TXT 助手面板（全局随时可用）
        if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyT') {
          if (!panelApi) return
          e.preventDefault()
          e.stopPropagation()
          if (panelApi.isPanelOpen()) panelApi.closePanel()
          else panelApi.openPanel()
          return
        }

        // 面板打开时，支持全局按 Escape 关闭面板（下拉框展开时不抢）
        if (e.key === 'Escape' && panelApi && panelApi.isPanelOpen()) {
          const active = deepActiveElement()
          if (isElement(active) && active.tagName === 'SELECT') return
          e.preventDefault()
          e.stopPropagation()
          panelApi.closePanel()
          return
        }

        // 若当前键盘事件源自右侧 TXT 助手面板内部，放行面板自身快捷键（如粘贴/全选）
        if (isEventFromHost(e)) return

        const isV = (e.key && e.key.toLowerCase() === 'v') || e.code === 'KeyV'
        if (!isV) return

        // 先校验修饰键组合，避免普通输入字母 v 时触发全页 DOM 扫描与强制重排
        const isTriggerCombo = IS_MAC
          ? (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey
          : e.ctrlKey && !e.metaKey && e.shiftKey && !e.altKey
        const isAltShiftV = e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey
        if (!isTriggerCombo && !isAltShiftV) return

        const editor = SITE.findEditor()
        if (!editor) return

        // 若焦点正在页面其他输入框（如 System Instructions、搜索框、重命名框），不劫持快捷键
        const active = document.activeElement
        if (
          active &&
          active !== document.body &&
          active !== editor &&
          !editor.contains(active) &&
          isEditableElement(active)
        ) {
          return
        }

        if (isTriggerCombo) {
          if (IS_MAC) {
            e.preventDefault()
            e.stopPropagation()
            e.stopImmediatePropagation()
            triggerActivePasteAsFile()
            return
          }
          if (document.activeElement !== editor) {
            try {
              editor.focus({ preventScroll: true })
            } catch {}
          }
          e.stopPropagation()
          e.stopImmediatePropagation()

          disarmNativePaste()
          nativePasteArmedUntil = performance.now() + 250
          nativePasteFallbackTimer = setTimeout(() => {
            if (nativePasteArmedUntil > 0) {
              disarmNativePaste()
              swallowUntil = performance.now() + 400
              triggerActivePasteAsFile()
            }
          }, 120)
          return
        }

        // Alt+Shift+V：主动读取剪贴板
        if (isAltShiftV) {
          e.preventDefault()
          e.stopPropagation()
          triggerActivePasteAsFile()
        }
      },
      true
    )
  }

  if (document.body) {
    boot()
  } else {
    document.addEventListener('DOMContentLoaded', boot, { once: true })
  }
})()
