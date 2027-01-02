// ==UserScript==
// @name         剪贴板/长文本转文件粘贴助手 (ChatGPT 网页版 Pro)
// @namespace    https://chatgpt.com/userscripts
// @version      1.2.7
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
// ==/UserScript==

/*
 * 快捷键：
 *   Ctrl/Cmd + Shift + V  将剪贴板文本转为文件附件上传
 *   Alt + Shift + V       主动读取剪贴板并上传
 *   Alt + T               打开 / 关闭右侧「TXT 助手」面板
 *   Ctrl/Cmd + Enter      面板内直接转换并上传
 *   Esc                   关闭面板
 *
 * 投递模式：⚡ 粘贴 | 🖱️ 拖拽 | 📎 文件框 | 🔄 自动（默认，文件框 → 粘贴 → 拖拽）
 */

;(() => {
  const HOST_ID = 'chatgpt-txt-helper-host'
  const BUTTON_ID = 'chatgpt-paste-as-file-btn'
  const BLOCKCLIP_HOST_ID = 'blockclip-to-zip-chatgpt-root'
  const BLOCKCLIP_BTN_ID = 'blockclip-chatgpt-paste-as-zip-btn'
  const DOCK_SYNC_EVENT = 'blockclip-chatgpt-dock-sync'
  const ACCENT = '#047857'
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
  // [FIX-15] 跨 realm 安全判定，Firefox Xray 下 instanceof Node 会误判
  const isNode = (n) => Boolean(n) && typeof n.nodeType === 'number'
  const isElement = (n) => isNode(n) && n.nodeType === 1

  // ------------------------------------------------------------------
  // 持久化配置管理（[FIX-14] 逐字段白名单归一化）
  // ------------------------------------------------------------------
  const STORAGE_KEY = 'chatgpt_txt_helper_config_v1'
  const MODES = ['paste', 'drop', 'input', 'auto']
  const STRATEGIES = ['paste', 'drop', 'input']
  const EXTS = ['.txt', '.md', '.json', '.csv', '.py', '.log']
  const VALID_EDGES = ['left', 'right', 'top', 'bottom']

  const defaultConfig = {
    uploadMode: 'auto', // 'paste' | 'drop' | 'input' | 'auto'
    lastStrategy: 'input', // 上次成功的投递通道（auto 模式下优先复用）
    autoIntercept: true, // 原生 Ctrl+V 超长文本自动转文件
    threshold: 4000, // 自动转文件字数阈值
    smartName: true, // 提取首行作为文件名
    ext: '.txt', // 默认扩展名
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
    if (Number.isFinite(th)) cfg.threshold = Math.min(200000, Math.max(200, Math.round(th)))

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
    tooltip: '把剪贴板文本作为文件上传 (Ctrl+Shift+V / Alt+Shift+V | 打开面板: Alt+T)',
    noEditor: '未找到 ChatGPT 输入框，请先打开一个对话或新对话页面。',
    denied: IS_FIREFOX
      ? '剪贴板读取受阻：请按 Ctrl+Shift+V 免弹窗秒传，或在 about:config 开启 dom.events.testing.asyncClipboard'
      : '剪贴板访问被拒绝，请点击地址栏左侧图标允许本站访问剪贴板。',
    empty: '剪贴板为空，未检测到文本。',
    attached: '已转为文件附件',
    failed: '未检测到附件挂载，请在右侧【TXT 助手】高级设置中切换上传方式后重试。',
    busy: '正在处理上一个附件，请稍候…',
    ffTip:
      '💡 提示：Firefox 下按 Ctrl+Shift+V 可免点第二次直接秒传；或在 about:config 将 dom.events.testing.asyncClipboard 设为 true 永久解锁鼠标一键秒传。'
  }

  const SINGLE_MODE_VERIFY_MS = 1200
  const PRIMARY_TIMEOUT_MS = 1400
  const FALLBACK_TIMEOUT_MS = 700
  const SWEEP_MS = 800
  const MISSING_EDITOR_GRACE_MS = 350
  const OBSERVER_THROTTLE_MS = 180
  const OBSERVER_WINDOW_MS = 4000
  const MIN_AUTO_THRESHOLD = 200
  const MAX_AUTO_THRESHOLD = 200000

  let ffTipShown = false
  let busy = false
  let isDispatchingSynthetic = false // 同步事件防重入锁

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

  // [FIX-22] 焦点在 Shadow DOM 内时 document.activeElement 只会返回宿主 host，
  // 必须穿透 shadowRoot.activeElement 才能拿到真正的 <select>/<textarea>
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
    return r.width > 0 && r.height > 0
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

  // [FIX-17] 纯码点循环统计 UTF-8 字节数，避免 TextEncoder 在 10MB 文本上分配大数组
  function utf8ByteLength(str) {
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

  // [FIX-20] 后台标签页 rAF 会被挂起，和 setTimeout 竞速避免 busy 锁长时间占用
  function nextFrame() {
    return Promise.race([
      new Promise((resolve) => requestAnimationFrame(() => resolve())),
      new Promise((resolve) => setTimeout(resolve, 32))
    ])
  }

  // ------------------------------------------------------------------
  // 站点适配器（ChatGPT Web）
  //   ChatGPT 的输入框是 ProseMirror contenteditable（#prompt-textarea），
  //   老版本为 textarea#prompt-textarea，两者都兼容。
  // ------------------------------------------------------------------
  const EDITOR_SELECTORS = [
    'div.ProseMirror[contenteditable="true"]',
    'div#prompt-textarea.ProseMirror[contenteditable="true"]',
    '#prompt-textarea[contenteditable="true"]',
    '#prompt-textarea',
    'textarea#mobile-composer-prompt',
    'form div[contenteditable="true"][role="textbox"]',
    'div[contenteditable="true"][role="textbox"]',
    'textarea#prompt-textarea',
    'form textarea[placeholder]',
    'form textarea'
  ]
  const EXCLUDE_EDITOR_SEL = 'dialog, [role="dialog"], [role="search"], [data-testid^="conversation-turn-"]'

  function composerScopeOf(editor) {
    if (!editor) return null
    return (
      editor.closest('form[data-type="unified-composer"]') ||
      editor.closest('form') ||
      editor.closest('#composer-background') ||
      editor.closest('[data-testid="composer"]') ||
      null
    )
  }

  const ADAPTERS = {
    chatgpt: {
      defaultStrategy: 'auto',
      // 自动模式下优先尝试的顺序（ChatGPT 的文件框最稳定）
      strategyOrder: ['input', 'paste', 'drop'],

      findEditor: () => {
        const active = document.activeElement
        if (
          active?.matches &&
          EDITOR_SELECTORS.some((s) => active.matches(s)) &&
          isVisibleOnce(active) &&
          !active.closest?.(EXCLUDE_EDITOR_SEL) &&
          !active.disabled &&
          !active.readOnly
        ) {
          return active
        }
        // ChatGPT 输入框永远在页面最下方，取最后一个可见的
        return lastVisible(EDITOR_SELECTORS, EXCLUDE_EDITOR_SEL)
      },

      // 定位输入框外框容器，供 Shadow DOM 磁吸按钮零侵入对齐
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
      },

      // [FIX-10] 拖拽落点同样以 editor 为锚点
      findDropTarget: (editor) => composerScopeOf(editor) || editor?.closest('form') || editor,

      // 上传作用域：用于检测附件是否挂载成功
      findUploadScope: (editor) =>
        composerScopeOf(editor) ||
        document.querySelector('#composer-background') ||
        editor?.closest('[data-testid="composer"]') ||
        document.body
    }
  }

  const SITE = ADAPTERS.chatgpt
  // [FIX-21] 复用上次成功的通道，而不是每次刷新都硬编码回 input
  let preferredStrategy = config.uploadMode === 'auto' ? config.lastStrategy : config.uploadMode

  // ------------------------------------------------------------------
  // 剪贴板读取（主动读取通道，[FIX-19] GM 失败降级到标准 API）
  // ------------------------------------------------------------------
  async function readClipboardActive() {
    const tryGm = async () => {
      try {
        if (typeof GM !== 'undefined' && GM && typeof GM.getClipboard === 'function') {
          const text = await GM.getClipboard('text/plain')
          // [FIX-38] 空串也是合法结果（剪贴板为空），不要因为长度 0 就去走降级通道
          if (typeof text === 'string') return text
        }
      } catch {}
      try {
        if (typeof GM_getClipboard === 'function') {
          const text = await GM_getClipboard('text/plain')
          if (typeof text === 'string') return text
        }
      } catch {}
      return null
    }

    const gmText = await tryGm()
    if (typeof gmText === 'string') return gmText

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
  // 零残留生命周期管理（[FIX-02] 每次投递独立定时器，互不覆盖）
  // ------------------------------------------------------------------
  const activeDataTransfers = new Set()
  const touchedFileInputs = new Set()
  const pendingReleases = new Set() // { timer, fn }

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
    for (const input of Array.from(touchedFileInputs)) clearSingleFileInput(input)
    touchedFileInputs.clear()
  }

  // ------------------------------------------------------------------
  // 智能文件名生成（[FIX-09] 清洗 + 扩展名判定 + 码点截断）
  // ------------------------------------------------------------------
  let lastStamp = ''
  let sameSecondSeq = 0

  const ILLEGAL_NAME_CHARS = /[\\/:*?"<>|\p{Cc}]/gu

  function sanitizeBaseName(raw) {
    const cleaned = String(raw || '')
      .replace(ILLEGAL_NAME_CHARS, '_')
      .replace(/\s+/g, ' ')
      .replace(/^[.\s_]+|[.\s_]+$/g, '')
    // [FIX-31] 按码点截断，避免把 Emoji 劈成孤立代理字符
    return Array.from(cleaned).slice(0, 80).join('')
  }

  // 只认「点 + 字母开头」的常见扩展名，避免 需求文档_v1.2 里的 .2 被当成后缀
  function hasRealExtension(name) {
    return /\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(name)
  }

  // [FIX-31] 用户只输入扩展名（如 ".md"）时，直接把它当成目标扩展名
  // [FIX-42] 与 hasRealExtension 对齐：后缀必须以字母开头，".123" 不再被当成扩展名
  const PURE_EXT_RE = /^\s*\.([A-Za-z][A-Za-z0-9]{0,7})\s*$/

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

    // [FIX-31] 必须在清洗前判断：sanitizeBaseName 会把开头的点剥掉
    const rawName = String(customName || '')
    const pureExtMatch = rawName.match(PURE_EXT_RE)
    let effectiveExt = ext
    if (pureExtMatch) effectiveExt = `.${pureExtMatch[1].toLowerCase()}`

    let base = pureExtMatch ? '' : sanitizeBaseName(rawName)

    if (!base && config.smartName && text) {
      // 只取前 1024 字符提取首行，避免百万字长文全量 split
      const headChunk = text.slice(0, 1024)
      const firstLineMatch = headChunk.match(/[^\r\n\s][^\r\n]*/)
      const firstLine = firstLineMatch ? firstLineMatch[0].trim() : ''
      const cleanTitle = sanitizeBaseName(firstLine.replace(/\s+/g, '_'))
      // [FIX-09] 按 Unicode 码点截断，避免把 Emoji 劈成孤立代理字符
      const safeTitle = Array.from(cleanTitle).slice(0, 12).join('')
      if (safeTitle) base = `${safeTitle}_${timeStem}`
    }

    if (!base) base = `剪贴板文本_${stamp}${suffix}`

    if (!hasRealExtension(base)) base += effectiveExt

    return { fileName: base, timeStem }
  }

  function getMimeType(fileName) {
    const lower = fileName.toLowerCase()
    if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'text/markdown'
    if (lower.endsWith('.json')) return 'application/json'
    if (lower.endsWith('.csv')) return 'text/csv'
    if (lower.endsWith('.py')) return 'text/x-python'
    if (lower.endsWith('.html')) return 'text/html'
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

  // ------------------------------------------------------------------
  // 三种投递方式（[FIX-02][FIX-12] 统一返回 { ok, release }，异常收敛为 false）
  // ------------------------------------------------------------------
  function dispatchPasteEvent(target, text, fileName) {
    if (!target) return { ok: false, release: noop }

    let dispatched = false
    let payload = null
    // [FIX-40] 引擎自建的 clipboardData 也要纳入释放范围
    let extraDT = null

    const attempt = (win, el) => {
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
      } else if (evt.clipboardData.items && evt.clipboardData.files && evt.clipboardData.files.length === 0) {
        // [FIX-23] 部分引擎构造 ClipboardEvent 时会忽略 opts.clipboardData 并自建空 DataTransfer，
        // 这时必须把文件补进它自己的 clipboardData，否则 paste 通道静默失效
        try {
          evt.clipboardData.items.add(file)
          trackDT(evt.clipboardData)
          extraDT = evt.clipboardData
        } catch {}
      }

      // [FIX-24] 恢复同步防重入锁：合成 paste 会再次经过 window 捕获监听
      isDispatchingSynthetic = true
      try {
        el.dispatchEvent(evt)
      } finally {
        isDispatchingSynthetic = false
      }
      dispatched = true
    }

    try {
      attempt(rawWin, unwrap(target))
    } catch {
      if (!dispatched) {
        // [FIX-25] 回退前先释放上一次已创建的 DataTransfer，避免引用丢失导致泄漏
        if (payload) releaseDT(payload)
        payload = null
        if (extraDT) releaseDT(extraDT)
        extraDT = null
        try {
          attempt(window, target)
        } catch {}
      }
    }

    // [FIX-40] 双回退都失败时调用方不会走 release()，必须在这里自己清干净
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

    const attempt = (win, el) => {
      const { dt } = createTransferPayload(win, text, fileName)
      payload = dt

      // 构造与派发分离：单个事件失败不影响已成功的投递，也不会重投一遍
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
      // [FIX-26] 只有 drop 真的派发成功才算投递成功
      dispatched = fire('drop', dt)

      // 收尾事件用空 DataTransfer，避免残留拖拽态
      let emptyDT = null
      try {
        emptyDT = new win.DataTransfer()
      } catch {}
      fire('dragleave', emptyDT || dt)
      fire('dragend', emptyDT || dt)
    }

    try {
      attempt(rawWin, unwrap(target))
    } catch {}

    // [FIX-46] attempt 内部把 DragEvent 构造与派发异常都吃掉了，不会抛到这里，
    // 所以回退必须放在 try/catch 外面，靠 dispatched 标志判断
    if (!dispatched) {
      if (payload) releaseDT(payload)
      payload = null
      try {
        attempt(window, target)
      } catch {}
    }

    // [FIX-40] 失败态调用方不释放，这里自己兜底
    if (!dispatched) {
      if (payload) releaseDT(payload)
      return { ok: false, release: noop }
    }

    return {
      ok: true,
      release: () => releaseDT(payload)
    }
  }

  // [FIX-03] 只接受文本的文件输入框筛选
  function inputAcceptsText(input) {
    const accept = (input.accept || '').toLowerCase().trim()
    if (!accept) return true
    const parts = accept
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (parts.length === 0) return true

    // 注意：image/* 里的 * 不算「通配所有类型」，只有 * 和 */* 才算
    const isWildcardAll = (p) => p === '*' || p === '*/*'
    const textish = parts.some(
      (p) => isWildcardAll(p) || p.includes('text/') || /\.(txt|md|markdown|csv|json|log|py|html?)$/.test(p)
    )
    if (textish) return true

    // 明确只收图片/音视频的输入框直接排除
    const allMedia = parts.every(
      (p) =>
        /^(image|audio|video)\//.test(p) || /\.(png|jpe?g|gif|webp|avif|heic|bmp|mp4|mov|webm|mp3|wav|m4a|ogg)$/.test(p)
    )
    return !allMedia
  }

  // 在作用域内挑选最合适的文件输入框
  function pickFileInput(scope) {
    const roots = []
    if (scope) roots.push(scope)
    roots.push(document)

    const candidates = []
    for (const root of roots) {
      for (const input of root.querySelectorAll('input[type="file"]')) {
        if (!candidates.includes(input)) candidates.push(input)
      }
    }

    const score = (input) => {
      let s = 0
      const accept = (input.accept || '').toLowerCase()
      if (scope?.contains(input)) s += 6
      if (input.multiple) s += 2
      if (!accept) s += 2
      if (accept.includes('text') || /\.(txt|md|markdown|csv|json|log|py)/.test(accept)) s += 3
      if (accept === '*' || accept.includes('*/*')) s += 1
      // 头像上传等一次性小输入框通常位于 dialog 内
      if (input.closest('[role="dialog"]')) s -= 5
      return s
    }

    let best = null
    let bestScore = -Infinity
    for (const input of candidates) {
      // [FIX-03] 硬性过滤：禁用、明确只收媒体类型
      if (input.disabled) continue
      if (!inputAcceptsText(input)) continue
      const sc = score(input)
      if (sc > bestScore) {
        best = input
        bestScore = sc
      }
    }

    // [FIX-03] 最低分门槛，避免选中页面角落里不相干的输入框
    return bestScore >= 2 ? best : null
  }

  function dispatchNativeFileInput(text, fileName, scope) {
    const targetInput = pickFileInput(scope)
    if (!targetInput) return { ok: false, release: noop }

    touchedFileInputs.add(targetInput)

    let payload = null
    let assigned = false
    let dispatched = false

    const attempt = (win, el) => {
      const { dt } = createTransferPayload(win, text, fileName)
      payload = dt

      try {
        el.files = dt.files
        assigned = Boolean(el.files && el.files.length > 0)
      } catch {}

      if (!assigned) {
        // React / 严格模式下的兜底：走原型上的原生 setter
        const desc = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'files')
        if (desc?.set) {
          desc.set.call(el, dt.files)
          assigned = Boolean(el.files && el.files.length > 0)
        }
      }
      if (!assigned) throw new Error('FILE_ASSIGN_FAILED')

      const opts = new win.Object()
      opts.bubbles = true
      opts.composed = true
      // [FIX-27] 赋值成功不等于派发成功，两者分开判定
      el.dispatchEvent(new win.Event('change', opts))
      dispatched = true
    }

    try {
      attempt(rawWin, unwrap(targetInput))
    } catch {
      if (!dispatched) {
        if (payload) releaseDT(payload)
        payload = null
        assigned = false
        try {
          attempt(window, targetInput)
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
  // 附件挂载检测（[FIX-01][FIX-45][FIX-48] 数量快照 + 名字令牌 + 双脚本宿主隔离）
  // ------------------------------------------------------------------
  // 只保留指向「附件芯片」的结构特征，去掉过宽的 [data-testid^="file-"]
  const PREVIEW_SEL = [
    '[data-testid="composer-attachment"]',
    '[data-testid*="attachment"]',
    'div[class*="file-attachment"]',
    'div[class*="attachment-item"]'
  ].join(',')

  const PROGRESS_SEL = [
    '[role="progressbar"]',
    '[data-testid*="progress"]',
    '[data-testid*="uploading"]',
    'svg.animate-spin'
  ].join(',')

  function escapeCssAttrValue(str) {
    return String(str)
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/[\r\n\f]/g, ' ')
  }

  // 名字令牌：去掉扩展名后的主体，太短（1~2 字符）就不参与文本匹配，避免 test / 1 误报
  function buildNameToken(fileName) {
    const token = String(fileName || '')
      .replace(/\.[A-Za-z0-9]{1,8}$/, '')
      .trim()
    return token.length >= 3 ? token : ''
  }

  function buildFileAttrSelector(nameToken, timeStem) {
    const parts = []
    if (timeStem) {
      const esc = escapeCssAttrValue(timeStem)
      parts.push(`[title*="${esc}"]`, `[aria-label*="${esc}"]`)
    }
    if (nameToken) {
      const esc = escapeCssAttrValue(nameToken)
      parts.push(`[title*="${esc}"]`, `[aria-label*="${esc}"]`)
    }
    return parts.join(',')
  }

  function waitForAttachment(scope, fileName, timeStem, timeoutMs, editor = null) {
    const root = scope || document.body
    const nameToken = buildNameToken(fileName)
    // [FIX-01] 只有文件名里真的含时分秒时才匹配 timeStem（自定义名通常不含）
    const stemToken = fileName.includes(timeStem) ? timeStem : ''
    const attrSel = buildFileAttrSelector(nameToken, stemToken)
    const blockClipHost = document.getElementById(BLOCKCLIP_HOST_ID)

    // [FIX-48] 严格排除自身宿主、BlockClip 宿主及双脚本内嵌按钮，防止 HUD/提示语引起假阳性
    const isIgnoredNode = (node) => {
      if (!isNode(node)) return false
      const el = node.nodeType === 1 ? node : node.parentElement
      if (!el) return false
      if (host && (el === host || host.contains(el))) return true
      if (blockClipHost && (el === blockClipHost || blockClipHost.contains(el))) return true
      if (el.id === BUTTON_ID || el.id === BLOCKCLIP_BTN_ID) return true
      if (el.closest && (el.closest(`#${BUTTON_ID}`) || el.closest(`#${BLOCKCLIP_BTN_ID}`))) return true
      return false
    }

    const countAttachments = (targetRoot) => {
      if (!targetRoot || !targetRoot.querySelectorAll) return 0
      try {
        let count = 0
        for (const el of targetRoot.querySelectorAll(PREVIEW_SEL)) {
          if (!isIgnoredNode(el)) count++
        }
        return count
      } catch {
        return 0
      }
    }

    const countAttrMatches = () => {
      if (!attrSel) return 0
      try {
        let count = 0
        for (const el of document.querySelectorAll(attrSel)) {
          if (!isIgnoredNode(el)) count++
        }
        return count
      } catch {
        return 0
      }
    }

    const baseline = countAttachments(root)
    // [FIX-29] 同名重传时页面上可能已有同名旧芯片，必须记录属性命中的基线数量
    const baselineAttr = countAttrMatches()

    // [FIX-41] 基线芯片快照：React 重渲染会把旧芯片重新挂进 DOM，
    // 只判断「节点匹配选择器」会把旧芯片当成本次上传成功
    const baselineChips = new WeakSet()
    const snapshotChips = (sel) => {
      if (!sel) return
      try {
        document.querySelectorAll(sel).forEach((el) => {
          if (!isIgnoredNode(el)) baselineChips.add(el)
        })
      } catch {}
    }
    snapshotChips(PREVIEW_SEL)
    snapshotChips(attrSel)

    // el 内部是否存在「基线快照之外」的芯片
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

    let settled = false
    let resolveFn = null
    let primaryObs = null
    let globalObs = null
    let timer = null

    const cleanup = () => {
      if (primaryObs) primaryObs.disconnect()
      if (globalObs) globalObs.disconnect()
      if (timer) clearTimeout(timer)
      primaryObs = null
      globalObs = null
      timer = null
    }

    const promise = new Promise((resolve) => {
      resolveFn = resolve
    })

    // [FIX-30] cancel 也走 finish，避免 promise 永久 pending
    const finish = (ok) => {
      if (settled) return
      settled = true
      cleanup()
      if (resolveFn) resolveFn(ok)
    }

    // 判据 A：附件芯片数量增加（同名重传也能命中）
    const countIncreased = () => countAttachments(root) > baseline

    // 判据 A2：属性命中数量超过基线，同名旧芯片不会让兜底误判成功
    const attrIncreased = () => Boolean(attrSel) && countAttrMatches() > baselineAttr

    // 判据 B：文本 / 属性里出现本次文件名令牌
    const textHit = (value) => {
      if (!value || typeof value !== 'string') return false
      if (nameToken && value.includes(nameToken)) return true
      if (stemToken && value.includes(stemToken)) return true
      return false
    }

    // [FIX-28] 输入框自身的文本变化必须排除：智能命名取的是正文首行，
    // 一旦文本被误粘进输入框，editor 内的 characterData 会 100% 命中 nameToken
    const inEditor = (node) => Boolean(editor) && isNode(node) && (node === editor || editor.contains(node))

    // [FIX-45] 纯文本附件芯片兜底：ChatGPT 改版后附件卡片可能只是一组 Tailwind div，
    // 既没有 data-testid 也没有 title/aria-label，只有文件名文本。
    // 用 TreeWalker 数「命中本次文件名的文本节点」，只认相对基线的增量：
    // 旧卡片被 React 重新挂载时文本节点身份不变，数量也不会变，因此不会误判。
    const nameHitCount = () => {
      let n = 0
      try {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
          acceptNode(node) {
            if (isIgnoredNode(node) || inEditor(node)) return NodeFilter.FILTER_REJECT
            const v = node.nodeValue
            if (!v || v.length > 200) return NodeFilter.FILTER_SKIP
            return textHit(v) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
          }
        })
        while (walker.nextNode()) n++
      } catch {}
      return n
    }

    const nameBaseline = nameHitCount()
    // 派发前页面上是否已出现这个名字（同名重传场景）
    const nameExistedBefore = nameBaseline > 0
    let lastNameCheckAt = 0
    const nameIncreased = (force) => {
      const now = performance.now()
      if (!force && now - lastNameCheckAt < 120) return false
      lastNameCheckAt = now
      return nameHitCount() > nameBaseline
    }

    // 单个芯片节点是否带着本次文件名（用于全局观察者，避免整页误判）
    const chipCarriesName = (chip) => {
      if (!isElement(chip) || isIgnoredNode(chip) || inEditor(chip) || baselineChips.has(chip)) return false
      const title = chip.getAttribute('title') || ''
      const label = chip.getAttribute('aria-label') || ''
      if (textHit(title) || textHit(label)) return true
      const txt = chip.textContent || ''
      return txt.length <= 200 && textHit(txt)
    }

    const elementHit = (el, allowText) => {
      if (!isElement(el)) return false
      if (isIgnoredNode(el) || inEditor(el)) return false
      // [FIX-41] 旧芯片被重新挂载时不能算命中
      if (baselineChips.has(el)) return false
      const title = el.getAttribute('title') || ''
      const label = el.getAttribute('aria-label') || ''
      if (textHit(title) || textHit(label)) return true
      if (attrSel) {
        try {
          if (el.matches(attrSel)) return true
        } catch {}
      }
      if (allowText) {
        const text = el.textContent || ''
        // [FIX-45] 派发前整个 composer 里根本没出现过这个名字（绝大多数场景）：
        // 只要新节点里渲染出文件名就算成功，不要求 testid / title
        if (!nameExistedBefore && text.length <= 4000 && textHit(text)) return true
        // 同名重传：必须看到基线之外的新芯片或数量增长，防止旧芯片重挂载误判
        if (hasNewChip(el) || countIncreased() || attrIncreased()) {
          if (text.length <= 4000 && textHit(text)) return true
          if (attrSel) {
            try {
              if (el.querySelector(attrSel)) return true
            } catch {}
          }
          try {
            if (el.querySelector(PREVIEW_SEL) && countIncreased()) return true
          } catch {}
        }
      }
      return false
    }

    primaryObs = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (isIgnoredNode(m.target) || inEditor(m.target)) continue

        if (m.type === 'characterData') {
          // [FIX-45] 同名重传时纯文本命中不可信（可能是旧芯片重绘），交给批量末尾的数量判据
          if (!nameExistedBefore && textHit(m.target.nodeValue)) return finish(true)
          continue
        }
        // [FIX-28] 补上属性变更分支，否则 attributeFilter 形同虚设
        if (m.type === 'attributes') {
          if (elementHit(m.target, false)) return finish(true)
          continue
        }
        for (const node of m.addedNodes) {
          if (isIgnoredNode(node) || inEditor(node)) continue
          if (isNode(node) && node.nodeType === 3) {
            if (!nameExistedBefore && textHit(node.nodeValue)) return finish(true)
          } else if (elementHit(node, true)) {
            return finish(true)
          }
        }
      }
      if (countIncreased() || attrIncreased() || nameIncreased()) finish(true)
    })

    // 全局轻量观察者：只认「带着本次文件名」的结构特征，防止附件渲染到 composer 之外时漏检
    globalObs = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (isIgnoredNode(m.target)) continue
        for (const node of m.addedNodes) {
          if (!isElement(node) || isIgnoredNode(node) || inEditor(node)) continue
          // [FIX-41] 重新挂载的旧芯片不算新附件
          if (baselineChips.has(node)) continue
          try {
            if (attrSel && node.matches(attrSel)) return finish(true)
          } catch {}
          // [FIX-45] 全页面范围不认「无名字的附件样式节点」，只认名字对得上的芯片本身
          try {
            const sel = attrSel ? `${PREVIEW_SEL},${attrSel}` : PREVIEW_SEL
            if (node.matches(sel) && chipCarriesName(node)) return finish(true)
            for (const chip of node.querySelectorAll(sel)) {
              if (chipCarriesName(chip)) return finish(true)
            }
          } catch {}
        }
      }
      if (countIncreased() || attrIncreased() || nameIncreased()) finish(true)
    })

    try {
      primaryObs.observe(root, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['title', 'aria-label']
      })
      if (root !== document.body) {
        globalObs.observe(document.body, { childList: true, subtree: true })
      }
    } catch {
      finish(false)
      return { promise, cancel: () => finish(false) }
    }

    timer = setTimeout(() => {
      // 兜底只认「相对基线有增量」，同名旧芯片不算数
      // [FIX-45] 补 nameIncreased(true)：即使附件卡片彻底没有 testid / title，也能靠文件名文本命中
      if (countIncreased() || attrIncreased() || nameIncreased(true)) return finish(true)
      finish(false)
    }, timeoutMs)

    return {
      promise,
      cancel: () => finish(false)
    }
  }

  // 上传进度跟踪（可取消，避免切页/卸载/连续上传后定时器残留）
  let uploadIdleTimer = null
  function cancelUploadIdle() {
    if (uploadIdleTimer) {
      clearTimeout(uploadIdleTimer)
      uploadIdleTimer = null
    }
  }

  function watchUploadIdle(scope, fileName) {
    cancelUploadIdle()
    if (!scope || !scope.isConnected) return
    const started = performance.now()
    const hasProgress = () => {
      if (!scope.isConnected) return false
      try {
        return Boolean(scope.querySelector(PROGRESS_SEL))
      } catch {
        return false
      }
    }

    let seenProgress = false
    const tick = () => {
      uploadIdleTimer = null
      if (!scope.isConnected) return
      const elapsed = performance.now() - started
      if (hasProgress()) {
        seenProgress = true
      } else if (seenProgress) {
        notify(`✅ 上传完成：${fileName}`, 'info', 1500)
        return
      }
      if (!seenProgress && elapsed > 1500) return
      if (elapsed > 30000) return
      uploadIdleTimer = setTimeout(tick, 350)
    }
    uploadIdleTimer = setTimeout(tick, 300)
  }

  // ------------------------------------------------------------------
  // Toast 提示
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
        backgroundColor: type === 'error' ? '#c5221f' : ACCENT,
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
  // 并发锁（[FIX-04] 前移到读剪贴板之前，堵住授权弹窗期间的空窗）
  // ------------------------------------------------------------------
  function acquireLock() {
    if (busy) {
      notify(T.busy, 'error')
      return false
    }
    busy = true
    return true
  }

  // ------------------------------------------------------------------
  // 核心文件附加执行器
  // ------------------------------------------------------------------
  function releaseDelayFor(mode) {
    // 文件框模式要给 React onChange 留出同步读取 files 的时间
    return mode === 'input' ? 1500 : 350
  }

  // [FIX-39] 按钮忙碌态统一入口：任何路径都必须成对调用，避免停在半透明
  function setBtnBusy(flag) {
    if (!dockBtn) return
    dockBtn.classList.toggle('busy', Boolean(flag))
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

    const failure = () => {
      notify(T.failed, 'error', 2800)
      if (typeof onFail === 'function') onFail()
      return false
    }

    try {
      // [FIX-39] 前置校验全部移进 try：任何提前 return 都必须走 finally 恢复按钮，
      // 否则读剪贴板拿到的空串会让按钮永久停在 opacity 0.5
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

      const success = (prefix) => {
        if (!silent) notify(`${prefix} ${T.attached}：${fileName}`)
        if (typeof onSuccess === 'function') onSuccess(fileName)
        if (!silent) watchUploadIdle(scope, fileName)
        return true
      }

      // 统一执行一次投递：派发 → 失败立刻 cancel 观察者 → 成功等挂载
      const runStrategy = async (name, timeout) => {
        const waiter = waitForAttachment(scope, fileName, timeStem, timeout, editor)
        let result = { ok: false, release: noop }

        if (name === 'input') {
          result = dispatchNativeFileInput(text, fileName, scope)
        } else if (name === 'paste') {
          result = dispatchPasteEvent(editor, text, fileName)
        } else {
          result = dispatchDropEvent(SITE.findDropTarget(editor), text, fileName)
        }

        if (!result.ok) {
          // [FIX-02] 派发都没成功，不必干等，立即取消观察者
          waiter.cancel()
          return false
        }

        scheduleRelease(result.release, releaseDelayFor(name))
        return await waiter.promise
      }

      // 单模式
      if (config.uploadMode !== 'auto') {
        const mode = config.uploadMode
        const ok = await runStrategy(mode, SINGLE_MODE_VERIFY_MS)
        if (!ok) return failure()
        const prefix = mode === 'drop' ? '🖱️' : mode === 'input' ? '📎' : '⚡'
        return success(prefix)
      }

      // 自动兜底
      const order = [preferredStrategy, ...SITE.strategyOrder.filter((k) => k !== preferredStrategy)]
      for (let i = 0; i < order.length; i++) {
        const name = order[i]
        const timeout = i === 0 ? PRIMARY_TIMEOUT_MS : FALLBACK_TIMEOUT_MS
        if (await runStrategy(name, timeout)) {
          if (preferredStrategy !== name) {
            preferredStrategy = name
            config.lastStrategy = name
            saveConfig()
          }
          return success(name === 'drop' ? '🖱️' : name === 'input' ? '📎' : '⚡')
        }
      }

      return failure()
    } catch (err) {
      console.error('[PasteAsFile] 附件投递异常:', err)
      return failure()
    } finally {
      busy = false
      setBtnBusy(false)
    }
  }

  async function triggerActivePasteAsFile(customName = '', onSuccess = null, onFail = null) {
    // [FIX-04] 先抢锁再读剪贴板，避免授权弹窗期间的并发
    if (!acquireLock()) return

    // [FIX-35] 先校验输入框，避免在非对话页误触时先弹剪贴板授权、读完才报「找不到输入框」
    if (!SITE.findEditor()) {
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

    await attachTextAsFile(text, { customName, onSuccess, onFail, lockHeld: true })
  }

  // ------------------------------------------------------------------
  // Shadow DOM 悬浮面板 + 对话框外框磁吸按钮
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
    for (const el of [root, body]) {
      if (!el) continue
      const cls = typeof el.className === 'string' ? el.className.toLowerCase().trim() : ''
      if (cls) {
        const tokens = cls.split(/\s+/)
        if (tokens.includes('dark') || tokens.includes('dark-theme') || tokens.includes('theme-dark')) {
          return true
        }
        if (tokens.includes('light') || tokens.includes('light-theme') || tokens.includes('theme-light')) {
          return false
        }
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

    // [FIX-06] 优先 Constructable Stylesheet：未挂载的 <style> 取不到 .sheet，
    // 旧写法在严格 style-src 下必然退化成 textContent 并被 CSP 拦掉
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
      '.txt-composer-dock-btn { position: fixed; top: 0; left: 0; margin: 0; display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 10px; border-radius: 999px; background: rgba(38, 38, 42, 0.86); color: #f4f4f5; border: 1px solid rgba(255, 255, 255, 0.16); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); font-size: 12px; font-weight: 500; line-height: 1; white-space: nowrap; cursor: pointer; user-select: none; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22); z-index: 2147483644; opacity: 0.92; transition: opacity 0.14s ease, background-color 0.14s ease, border-color 0.14s ease, visibility 0.14s ease; }',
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

    const versionSmall = h('small', { text: 'v1.2.7', style: { fontWeight: 'normal', fontSize: '11px' } })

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
      [headerMoveBtn, 'ChatGPT 转文件助手', versionSmall]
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
      { id: 'auto', label: '🔄 自动', tip: '自动按文件上传、快速粘贴、拖放依次尝试并记住可用方式（推荐）' },
      { id: 'paste', label: '⚡ 快速粘贴', tip: '以剪贴板粘贴方式直接添加附件，界面无闪烁' },
      { id: 'input', label: '📂 文件上传', tip: '通过页面的附件上传通道直接添加文件（推荐）' },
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

    // [FIX-14] min 与 JS 校验下限统一为 200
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
        title: '开启后，直接在 ChatGPT 输入框 Ctrl+V 粘贴超过指定字数时，将自动拦截并转为文件附件',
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
      text: '转为文件放入输入框',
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

    // [FIX-44] 记录上次真正应用的明暗状态，避免无关属性变动触发重复重绘
    let lastAppliedDark = null
    let lastStatusError = false
    let panelManuallyMoved = false

    function applyTheme() {
      const dark = isPageDark()
      lastAppliedDark = dark
      host.dataset.theme = dark ? 'dark' : 'light'
      const bgPanel = dark ? '#212121' : '#ffffff'
      const bgSubtle = dark ? '#2f2f2f' : '#f4f4f5'
      const bgInput = dark ? '#2f2f2f' : '#fafafa'
      const textMain = dark ? '#f4f4f5' : '#18181b'
      const textMuted = dark ? '#a1a1aa' : '#475569'
      const borderCol = dark ? '#3f3f46' : '#e4e4e7'
      const borderIn = dark ? '#52525b' : '#d4d4d8'
      const segBg = dark ? '#171717' : '#e4e4e7'
      const segActive = dark ? '#3f3f46' : '#ffffff'

      panel.style.backgroundColor = bgPanel
      panel.style.color = textMain
      panel.style.border = `1px solid ${borderCol}`
      // [FIX-18] 让原生下拉框 / 滚动条跟随主题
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
      dropBtn.textContent =
        config.uploadMode === 'drop'
          ? '转为文件拖入框内'
          : config.uploadMode === 'input'
            ? '转为文件上传附件'
            : '转为文件放入输入框'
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

    // [FIX-13] 自动关闭定时器可取消，避免 550ms 内重开被误关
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
          // [FIX-43] 手动选的通道要一起写进 lastStrategy，否则切回 auto 再刷新会跳回旧通道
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

    // 鼠标单点、触摸轻点、键盘 Tab + Enter/Space 统一由此打开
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

    // [FIX-11] Esc 统一交给全局处理器（带输入法 / select 判定），这里只处理 Ctrl+Enter
    panel.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault()
        handleManualSubmit()
      }
    })

    // [FIX-32][FIX-49] 跟随站点主题切换实时重绘面板与磁吸按钮（按 lastAppliedDark 去重，支持后台暂停）
    let themeObserver = null
    let themeWatching = false
    const refreshTheme = () => {
      if (lastAppliedDark !== null && isPageDark() === lastAppliedDark) return
      applyTheme()
    }
    const startThemeWatch = () => {
      if (themeWatching) return
      if (!themeObserver) themeObserver = new MutationObserver(refreshTheme)
      themeWatching = true
      try {
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-oled']
        })
        if (document.body) {
          themeObserver.observe(document.body, {
            attributes: true,
            attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-oled']
          })
        }
      } catch {}
    }
    const stopThemeWatch = () => {
      if (!themeWatching) return
      themeWatching = false
      try {
        themeObserver?.disconnect()
      } catch {}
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
  // Shadow DOM 对话框外框磁吸定位（零侵入 ChatGPT React DOM + 与 BlockClip 自动并排）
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
    const rightOffset = bcWidth > 0 ? 4 + bcWidth + 6 : 4

    const rawX = rect.right - rightOffset - btnW
    let rawY = rect.top - btnH - 6
    if (rawY < 8) rawY = rect.bottom + 6

    const x = Math.round(Math.min(Math.max(8, rawX), Math.max(8, vw - btnW - 8)))
    const y = Math.round(Math.min(Math.max(8, rawY), Math.max(8, vh - btnH - 8)))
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
  // 启动（[FIX-47] 短窗按需监听 + ResizeObserver + 后台暂停，杜绝长对话/双脚本卡顿）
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

      function clearPendingCheck() {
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

      function stopObserver() {
        if (observerSleepTimer) {
          clearTimeout(observerSleepTimer)
          observerSleepTimer = null
        }
        clearRouteClickTimers()
        forceWatchUntil = 0
        clearPendingCheck()
        if (observerActive) {
          observer.disconnect()
          observerActive = false
        }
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
        if (state === 'docked' && performance.now() >= forceWatchUntil) stopObserver()
        return state
      }

      // 仅在切对话/锚点丢失时短窗监听 DOM；稳态下靠 ResizeObserver + 低频坐标对齐，零卡顿
      const observer = new MutationObserver(() => {
        const hrefChanged = location.href !== lastHref
        if (hrefChanged) {
          lastHref = location.href
          forceWatchUntil = Math.max(forceWatchUntil, performance.now() + OBSERVER_WINDOW_MS)
          cancelUploadIdle()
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
          cancelUploadIdle()
        }
        const needForce = force || hrefChanged
        const state = runMountCheck()
        if (needForce || state !== 'docked') startWatchWindow(windowMs, needForce)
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
            cancelUploadIdle()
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
            startSweep()
            panelApi?.startThemeWatch?.()
            panelApi?.refreshTheme?.()
            onRouteOrWake(OBSERVER_WINDOW_MS, true)
          },
          true
        )
      }

      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          if (!busy) clearAllResiduals()
          startSweep()
          panelApi?.startThemeWatch?.()
          panelApi?.refreshTheme?.()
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
    let armUntil = 0 // 窗口内到达的原生 paste 由「借道」分支消费
    let swallowUntil = 0 // 已程序化处理过，迟到的原生 paste 只吞掉、不重复上传
    let armTimer = null

    function disarmNativePaste() {
      armUntil = 0
      if (armTimer) {
        clearTimeout(armTimer)
        armTimer = null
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

    const BLOCKCLIP_FILE_HEADER_RE = /^File:\s*(.+?)(?:\s*\((lines?\s*[\d\s,-]+)\))?\s*$/i
    const BLOCKCLIP_FENCE_START_RE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/
    const BLOCKCLIP_SINGLE_FILE_MIN_CHARS = 4096

    function matchBlockClipFenceStart(line) {
      if (!line) return null
      const m = line.match(BLOCKCLIP_FENCE_START_RE)
      if (!m) return null
      const fenceStr = m[1]
      const infoStr = (m[2] || '').trim()
      if (fenceStr[0] === '`' && infoStr.includes('`')) return null
      return { fenceChar: fenceStr[0], fenceLen: fenceStr.length }
    }

    function normalizeBlockClipPath(filePath) {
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

    // 与 BlockClip ChatGPT 版的 estimateBlockClipForChat 保持同源的 64KB 围栏感知判定，
    // 确保双脚本粘贴分工零裂缝（不会出现双方同时放行或同时拦截）
    function looksLikeBlockClipText(text) {
      if (!text || text.length < 24) return false
      const sample = text.length > 65536 ? text.slice(0, 65536) : text
      if (!/file:/i.test(sample)) return false
      const clean = (sample.charCodeAt(0) === 0xfeff ? sample.slice(1) : sample).replace(/\r\n?/g, '\n')
      if (!/^ {0,3}(`{3,}|~{3,})/m.test(clean)) return false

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

        const fileMatch = line.match(BLOCKCLIP_FILE_HEADER_RE)
        if (fileMatch) {
          headerCount++
          hasPendingHeader = true
          const p = normalizeBlockClipPath(fileMatch[1])
          if (p) uniquePaths.add(p)
          continue
        }

        const fence = matchBlockClipFenceStart(line)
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
          if (!matchBlockClipFenceStart(upcoming)) hasPendingHeader = false
        }
      }

      if (headerCount >= 2 && uniquePaths.size >= 1 && fencedHeaderCount >= 1) {
        return true
      }

      if (
        headerCount === 1 &&
        uniquePaths.size === 1 &&
        fencedHeaderCount === 1 &&
        text.length >= BLOCKCLIP_SINGLE_FILE_MIN_CHARS &&
        firstNonEmptyLine &&
        BLOCKCLIP_FILE_HEADER_RE.test(firstNonEmptyLine)
      ) {
        return true
      }

      return false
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

    // 剪贴板里是否带真实文件（截图 / 本地文件），这类粘贴必须放行给原生逻辑
    function clipboardHasFile(cd) {
      if (!cd) return false
      try {
        if (cd.files && cd.files.length > 0) return true
        if (cd.items) {
          for (const item of Array.from(cd.items)) {
            if (item && item.kind === 'file') return true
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

        // 情况 0：迟到事件，只吞不处理（[FIX-05] 防止 120ms 竞态把同一份文本粘进输入框）
        if (e.isTrusted && performance.now() < swallowUntil) {
          // [FIX-33] 带文件的粘贴（截图/本地文件）永远放行；吞掉一次后立刻关窗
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

        // 情况 1：Ctrl+Shift+V 借道原生 paste 免弹窗秒传
        if (e.isTrusted && performance.now() < armUntil) {
          disarmNativePaste()
          const cd = e.clipboardData
          const text = cd ? cd.getData('text/plain') : ''
          if (clipboardHasFile(cd) && !text.trim()) return // 纯截图 / 本地文件放行

          e.preventDefault()
          e.stopPropagation()
          e.stopImmediatePropagation()

          attachTextAsFile(text)
          return
        }

        // 情况 2：原生粘贴超长文本自动转附件（仅当焦点在主输入框内）
        if (!config.autoIntercept || !e.isTrusted) return
        const cd = e.clipboardData
        if (!cd) return

        const text = cd.getData('text/plain')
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

        // [FIX-07] 正忙时不拦截，否则会 preventDefault 之后又无处理，直接吞掉用户的粘贴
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
        // [FIX-11] 输入法组合态下所有快捷键让行，避免 Esc 取消候选词时误关面板
        if (e.isComposing || e.keyCode === 229) return

        // Alt + T：开关面板
        if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyT') {
          if (!panelApi) return
          e.preventDefault()
          e.stopPropagation()
          if (panelApi.isPanelOpen()) panelApi.closePanel()
          else panelApi.openPanel()
          return
        }

        // Esc 关闭面板（下拉框展开时不抢）
        if (e.key === 'Escape' && panelApi && panelApi.isPanelOpen()) {
          const active = deepActiveElement()
          if (isElement(active) && active.tagName === 'SELECT') return
          e.preventDefault()
          e.stopPropagation()
          panelApi.closePanel()
          return
        }

        // 面板内部的按键交给面板自己处理（粘贴/全选等）
        if (isEventFromHost(e)) return

        const isV = (e.key && e.key.toLowerCase() === 'v') || e.code === 'KeyV'
        if (!isV) return

        // [FIX-34][FIX-49] 先校验修饰键组合再查 DOM，避免普通输入字母 v 触发全页扫描与强制重排；
        // 非 macOS 只认 Ctrl（Win+Shift+V 是系统快捷键，不产生原生 paste）；
        // macOS 上 Cmd/Ctrl 都接受，因为 mac 走剪贴板 API，不依赖原生 paste
        const isTriggerCombo = IS_MAC
          ? (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey
          : e.ctrlKey && !e.metaKey && e.shiftKey && !e.altKey
        const isAltShiftV = e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey
        if (!isTriggerCombo && !isAltShiftV) return

        const editor = SITE.findEditor()
        if (!editor) return

        // 焦点在其他输入框（搜索框、重命名框等）时不劫持快捷键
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

        if (!isTriggerCombo) {
          // Alt+Shift+V：主动读取剪贴板
          e.preventDefault()
          e.stopPropagation()
          triggerActivePasteAsFile()
          return
        }

        // [FIX-05] macOS 上 Ctrl/Cmd+Shift+V 不会产生原生 paste 事件，
        // 「借道」思路在 mac 上必然白等，直接走剪贴板 API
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
        armUntil = performance.now() + 250
        armTimer = setTimeout(() => {
          if (armUntil > 0) {
            disarmNativePaste()
            // [FIX-33] 已程序化处理，把随后可能迟到的原生 paste 吞掉，窗口收到 400ms
            swallowUntil = performance.now() + 400
            triggerActivePasteAsFile()
          }
        }, 120)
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
