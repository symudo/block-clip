import { estimateBlockClipForChat } from '../shared/blockclip-detect.js'
import { readClipboardActive } from '../shared/clipboard.js'
import { applyDockTabPosition, createComposerDockController, positionPanelNearDock } from '../shared/dock.js'
import { injectShadowStyles, isEventFromHost } from '../shared/dom.js'
import { clampNumber, formatBytes, IS_FIREFOX, isNode, nextPaint, utf8ByteLength } from '../shared/env.js'
import { boot, createRouteLifecycle } from '../shared/lifecycle.js'
import { isPageDark } from '../shared/theme.js'
import {
  clearSingleFileInput,
  createResidualManager,
  dispatchInputEventSafe,
  setNativeTextValue
} from '../shared/transfer.js'
import { buildArtifact } from './archive.js'
import { mergeParsedFiles, parseBlockClipText } from './parser.js'
import { createZipPrefsStore } from './prefs.js'
import { buildZipStyles } from './styles.js'
import {
  createZipAttachmentWatcher,
  dispatchDragLeaveEvent,
  dispatchZipDrop,
  dispatchZipFileInput,
  dispatchZipPaste,
  findValidFileInputs,
  prepareBinaryPayload
} from './uploader.js'

const LARGE_TEXT_THRESHOLD = 250 * 1024
const PREVIEW_CHAR_LIMIT = 2400
const SINGLE_MODE_VERIFY_MS = 1200
const PRIMARY_TIMEOUT_MS = 1300
const POST_INJECT_CLEANUP_MS = 800
const SWEEP_MS = 800
const MISSING_EDITOR_GRACE_MS = 350
const OBSERVER_THROTTLE_MS = 180
const OBSERVER_WINDOW_MS = 4000
const DRAG_THRESHOLD_PX = 5

const BOOL_PROPS = new Set(['disabled', 'checked', 'readOnly', 'hidden', 'multiple', 'selected'])
const METHOD_LABELS = { paste: '粘贴模式', input: '原生上传', drop: '拖放模式' }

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

export function runBlockClipZipApp(options) {
  if (window.top !== window.self) return

  const {
    adapter,
    version,
    storageKey,
    validUploadModes,
    baseStrategies,
    defaultUploadMode,
    fallbackTimeoutMs = 650,
    supportsDrop = false,
    resetInputValueFirst = false,
    useDeleteInputType = false,
    showGeminiLimitBanner = false,
    logPrefix = '[BlockClip]',
    deliveryRowLabel = '附件投递模式',
    deliveryMeta,
    copy,
    theme
  } = options

  const HOST_ID = adapter.ids.zipHostId
  const INLINE_BTN_ID = adapter.ids.zipInlineBtnId
  const DOCK_SYNC_EVENT = adapter.ids.dockSyncEvent
  if (document.getElementById(HOST_ID)) return

  const SITE = adapter.site
  const DEFAULT_PREFS = {
    uploadMode: defaultUploadMode,
    exportMode: 'zip',
    autoPackOnPaste: true,
    skipBinaryPlaceholders: true,
    autoCloseAfterInject: true,
    autoInterceptChatPaste: false,
    sideTabEdge: 'right',
    sideTabPosPct: 54
  }

  const { loadPrefs, savePrefs } = createZipPrefsStore({
    storageKey,
    validUploadModes,
    defaultPrefs: DEFAULT_PREFS
  })

  const prefs = loadPrefs()
  let preferredStrategy = SITE.defaultStrategy
  let isDispatchingSynthetic = false
  let busy = false

  const residuals = createResidualManager(POST_INJECT_CLEANUP_MS)
  const cssText = buildZipStyles(theme)

  function init() {
    if (document.getElementById(HOST_ID)) return

    const hostEl = document.createElement('div')
    hostEl.id = HOST_ID
    ;(document.body || document.documentElement).appendChild(hostEl)

    const shadow = hostEl.attachShadow({ mode: 'open' })
    injectShadowStyles(shadow, cssText)

    let themeRafId = 0
    function syncTheme() {
      const nextTheme = isPageDark(adapter.themeOptions) ? 'dark' : 'light'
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
    let pendingChatPasteText = ''
    let pendingChatPasteTarget = null
    let dockBtn = null

    function revokeCurrentUrl() {
      if (currentArtifactUrl) {
        URL.revokeObjectURL(currentArtifactUrl)
        currentArtifactUrl = null
      }
    }

    function syncPanelPos(marginPx = 14) {
      positionPanelNearDock(panelEl, {
        edge: prefs.sideTabEdge,
        posPct: prefs.sideTabPosPct,
        marginPx,
        defaultWidth: theme.panelWidth,
        defaultHeight: 360,
        manuallyDragged: panelManuallyDragged
      })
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

    function attachPanelDrag(handleEl, targetEl, dragOpts = {}) {
      const { ignoreSelector = null, marginPx = 14 } = dragOpts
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
      safeEl('button', { type: 'button', className: 'bc-pill-close', title: '忽略', onClick: hidePastePill }, '✕')
    )

    function showPastePill(fileCount, text, targetEl) {
      clearTimeout(pastePillTimer)
      pendingChatPasteText = text
      pendingChatPasteTarget = targetEl || null
      pillTextEl.textContent = `📦 检测到 BlockClip 代码 (${fileCount} 个文件)`
      pastePillEl.classList.add('show')
      pastePillTimer = setTimeout(hidePastePill, 7500)
    }

    function hidePastePill() {
      clearTimeout(pastePillTimer)
      pendingChatPasteText = ''
      pendingChatPasteTarget = null
      pastePillEl.classList.remove('show')
    }

    function tryRemovePastedTextFromTarget(target, pastedText) {
      if (!target || !target.isConnected || !pastedText) return false
      const inputType = useDeleteInputType ? 'deleteContentBackward' : ''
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
            dispatchInputEventSafe(target, inputType)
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
              dispatchInputEventSafe(editable, inputType)
            }
            return true
          }
        }
      } catch {}
      return false
    }

    async function injectAttachmentToPage(artifact) {
      residuals.cancelScheduledCleanup()
      const editor = SITE.findEditor()
      if (!editor) return { ok: false, reason: copy.noEditorReason }

      if (document.activeElement !== editor) {
        try {
          editor.focus({ preventScroll: true })
        } catch {}
        await nextPaint()
      }

      const scope = SITE.findUploadScope(editor)
      const prepared = await prepareBinaryPayload(artifact.file)

      const runPaste = async (timeoutMs) => {
        showProgress('正在粘贴注入附件...', 90, `${artifact.name} (${formatBytes(artifact.blob.size)}) · 粘贴模式`)
        const watcher = createZipAttachmentWatcher(
          adapter,
          scope,
          artifact.name,
          artifact.timeStem,
          timeoutMs,
          hostEl,
          editor
        )
        const ok = dispatchZipPaste(
          editor,
          prepared,
          residuals,
          () => {
            isDispatchingSynthetic = true
          },
          () => {
            isDispatchingSynthetic = false
          }
        )
        if (!ok) {
          watcher.cancel()
          return false
        }
        return await watcher.promise
      }

      const runFileInput = async (timeoutMs) => {
        const inputs = findValidFileInputs(artifact.file, scope, adapter.uploaderHintSelector)
        if (inputs.length === 0) return false
        showProgress(
          '正在通过文件域上传...',
          92,
          `${artifact.name} (${formatBytes(artifact.blob.size)}) · ${copy.inputStageLabel}`
        )
        for (const inp of inputs) {
          const watcher = createZipAttachmentWatcher(
            adapter,
            scope,
            artifact.name,
            artifact.timeStem,
            timeoutMs,
            hostEl,
            editor
          )
          if (!dispatchZipFileInput(inp, prepared, residuals, resetInputValueFirst)) {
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
        showProgress('正在拖放注入附件...', 94, `${artifact.name} (${formatBytes(artifact.blob.size)}) · 拖放模式`)
        const watcher = createZipAttachmentWatcher(
          adapter,
          scope,
          artifact.name,
          artifact.timeStem,
          timeoutMs,
          hostEl,
          editor
        )
        if (!dispatchZipDrop(dropTarget, prepared, residuals)) {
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
          return ok ? { ok: true, method: 'paste' } : { ok: false, reason: copy.pasteFailReason }
        }
        if (prefs.uploadMode === 'input') {
          const ok = await runFileInput(SINGLE_MODE_VERIFY_MS)
          return ok ? { ok: true, method: 'input' } : { ok: false, reason: copy.inputFailReason }
        }
        if (supportsDrop && prefs.uploadMode === 'drop') {
          const ok = await runDrop(SINGLE_MODE_VERIFY_MS)
          return ok ? { ok: true, method: 'drop' } : { ok: false, reason: copy.dropFailReason }
        }

        const order = [preferredStrategy, ...baseStrategies.filter((s) => s !== preferredStrategy)]
        for (let i = 0; i < order.length; i++) {
          const strategy = order[i]
          const timeout = i === 0 ? PRIMARY_TIMEOUT_MS : fallbackTimeoutMs
          const ok = await runStrategy(strategy, timeout)
          if (ok) {
            preferredStrategy = strategy
            return { ok: true, method: strategy }
          }
        }
        return { ok: false, reason: copy.allFailReason }
      } finally {
        residuals.scheduleCleanup(POST_INJECT_CLEANUP_MS)
      }
    }

    const sideTabBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-side-tab',
        dataset: { edge: prefs.sideTabEdge },
        title: '自由拖动吸附上下左右四边 · 点击打开 BlockClip 面板 (Alt+B) | 剪贴板一键秒传 (Alt+Shift+Z)',
        onClick: () => {
          if (performance.now() < Number(sideTabBtn.dataset.bcSuppressUntil || 0)) {
            delete sideTabBtn.dataset.bcSuppressUntil
            return
          }
          setPanelOpen(true)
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
      if (geminiLimitAlertEl) geminiLimitAlertEl.style.display = 'none'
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
      requestAnimationFrame(() => dock.syncComposerDock(true))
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
        onClick: runInstantFromClipboard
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
          requestAnimationFrame(() => syncPanelPos(14))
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
        onClick: async () => {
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

    const geminiLimitText = showGeminiLimitBanner ? safeEl('span', {}) : null
    const geminiSwitchMdBtn = showGeminiLimitBanner
      ? safeEl(
          'button',
          {
            type: 'button',
            className: 'bc-alert-btn',
            onClick: () => {
              if (outerBusy) return
              prefs.exportMode = 'single_md'
              savePrefs(prefs)
              syncModeUI()
              rebuildCurrentSelection(true)
            }
          },
          '切为单文件 .md'
        )
      : null
    const geminiLimitAlertEl = showGeminiLimitBanner
      ? safeEl('div', { className: 'bc-alert' }, geminiLimitText, geminiSwitchMdBtn)
      : null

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
      if (geminiSwitchMdBtn) geminiSwitchMdBtn.disabled = outerBusy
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
      showNotice('未检测到附件挂载', 'error', res.reason || '请切换投递模式或下载后手动上传', 3800)
      return false
    }

    const injectBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-btn-sub bc-btn-inject',
        title: copy.injectBtnTitle,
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
          requestAnimationFrame(() => syncPanelPos(14))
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
      if (geminiLimitAlertEl) {
        if (adapter.isGemini && prefs.exportMode === 'zip' && selectedCount > 10) {
          geminiLimitText.textContent = `💡 当前含 ${selectedCount} 个文件，若 Gemini 拒收大数量 ZIP 可切为单文件`
          geminiLimitAlertEl.style.display = 'flex'
        } else {
          geminiLimitAlertEl.style.display = 'none'
        }
      }
    }

    resultContainer.appendChild(safeEl('div', { className: 'bc-summary-row' }, summaryTextEl, statBadgeEl))
    resultContainer.appendChild(sensitiveAlertEl)
    if (geminiLimitAlertEl) resultContainer.appendChild(geminiLimitAlertEl)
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
          requestAnimationFrame(() => syncPanelPos(14))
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
        requestAnimationFrame(() => syncPanelPos(14))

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
          console.error(`${logPrefix} 打包出错:`, err)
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
        console.error(`${logPrefix} 解析处理出错:`, err)
        showNotice('解析处理失败', 'error', err?.message || String(err), 3200)
        return null
      } finally {
        if (!keepBusyOuter) {
          setOuterBusy(false)
          syncModeUI()
        }
      }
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
        return await performInjectArtifact(artifact)
      } catch (err) {
        console.error(`${logPrefix} 秒传出错:`, err)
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
        showNotice(copy.noEditorTitle, 'error', copy.noEditorSub, 2600)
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
          console.error(`${logPrefix} 剪贴板读取异常:`, err)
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
        return await performInjectArtifact(artifact)
      } catch (err) {
        console.error(`${logPrefix} 一键剪贴板秒传异常:`, err)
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

    const panelHeaderEl = safeEl(
      'div',
      { className: 'bc-header', title: '按住标题栏可上下拖动面板位置' },
      safeEl(
        'div',
        { className: 'bc-title-wrap' },
        safeEl('span', { className: 'bc-drag-hint' }, '⋮⋮'),
        safeEl('span', { className: 'bc-title' }, '📦 BlockClip to ZIP'),
        safeEl('span', { className: 'bc-tag' }, adapter.tagLabel),
        safeEl('span', { style: { fontSize: '10.5px', opacity: '0.65' } }, version)
      ),
      safeEl('div', { className: 'bc-actions' }, settingsBtn, clearBtn, closeBtn)
    )

    const panelEl = safeEl(
      'div',
      { className: 'bc-panel hidden' },
      panelHeaderEl,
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
          { className: 'bc-delivery-row' },
          safeEl('span', {}, deliveryRowLabel),
          safeEl('div', { className: 'bc-seg' }, deliveryBtns)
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
          syncPanelPos(14)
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
        title: copy.dockBtnTitle
      },
      prefs.exportMode === 'zip' ? '📦 粘贴为ZIP' : '📄 粘贴为MD'
    )
    dockBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault()
    })
    dockBtn.addEventListener('click', (e) => {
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

    const dock = createComposerDockController({
      getHost: () => hostEl,
      getDockBtn: () => dockBtn,
      findEditor: () => SITE.findEditor(),
      findComposerBox: (editor) => SITE.findComposerBox(editor),
      computeDockPosition: adapter.computeZipDockPosition,
      shellSelectors: adapter.shellSelectors,
      parentDepth: adapter.parentDepth,
      missingEditorGraceMs: MISSING_EDITOR_GRACE_MS,
      onDockHidden: () => setPublishedDockWidth(0),
      onDocked: (btnW, forceNotify) => {
        if (forceNotify) {
          hostEl.dataset.bcDockWidth = String(Math.round(btnW))
          try {
            window.dispatchEvent(new Event(DOCK_SYNC_EVENT))
          } catch {}
        } else {
          setPublishedDockWidth(btnW)
        }
      }
    })

    const isFromHost = (e) => isEventFromHost(e, hostEl)

    window.addEventListener(
      'keydown',
      (e) => {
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
        if (e.key === 'Escape' && isOpen) {
          if (e.isComposing || e.key === 'Process') return
          if (shadow.activeElement === nameInputEl) return
          e.preventDefault()
          e.stopPropagation()
          setPanelOpen(false)
        }
      },
      true
    )

    window.addEventListener(
      'paste',
      (e) => {
        if (isDispatchingSynthetic || !e.isTrusted || isFromHost(e)) return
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
      if (isOpen) syncPanelPos(14)
      dock.syncComposerDock()
    }

    window.addEventListener('resize', () => {
      requestAnimationFrame(syncAllPositions)
    })

    let themeObserverActive = false
    const themeObserver = new MutationObserver(() => {
      scheduleSyncTheme()
    })
    const colorSchemeMedia = window.matchMedia?.('(prefers-color-scheme: dark)')
    colorSchemeMedia?.addEventListener?.('change', scheduleSyncTheme)

    function startThemeObserver() {
      if (themeObserverActive) return
      themeObserverActive = true
      if (document.body) {
        themeObserver.observe(document.body, { attributes: true, attributeFilter: adapter.themeAttributeFilter })
      }
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: adapter.themeAttributeFilter
      })
    }

    function stopThemeObserver() {
      if (themeObserverActive) {
        themeObserverActive = false
        themeObserver.disconnect()
      }
      if (themeRafId) {
        cancelAnimationFrame(themeRafId)
        themeRafId = 0
      }
    }

    const lifecycle = createRouteLifecycle({
      dock,
      isEventFromHost: isFromHost,
      observerThrottleMs: OBSERVER_THROTTLE_MS,
      observerWindowMs: OBSERVER_WINDOW_MS,
      sweepMs: SWEEP_MS,
      onHrefChange: () => {
        if (!busy) hidePastePill()
      },
      onWake: () => {
        if (!busy) residuals.clearAllResiduals()
        startThemeObserver()
        syncTheme()
        syncAllPositions()
      },
      onSleep: () => {
        stopThemeObserver()
      },
      onPageHide: (e) => {
        if (autoCloseTimer) {
          clearTimeout(autoCloseTimer)
          autoCloseTimer = null
        }
        residuals.clearAllResiduals()
        hidePastePill()
        stopThemeObserver()
        if (!e.persisted) revokeCurrentUrl()
      },
      onBeforeUnload: () => {
        residuals.clearAllResiduals()
        stopThemeObserver()
      },
      onPopOrHash: () => {
        if (!busy) {
          residuals.clearAllResiduals()
          hidePastePill()
        }
      }
    })

    lifecycle.bindLifecycleEvents()
    startThemeObserver()
    lifecycle.startSweep()

    shadow.appendChild(hudEl)
    shadow.appendChild(pastePillEl)
    shadow.appendChild(dockBtn)
    shadow.appendChild(panelEl)
    shadow.appendChild(sideTabBtn)

    syncModeUI()
    lifecycle.onRouteOrWake(8000, true)
    requestAnimationFrame(syncAllPositions)
  }

  boot(init)
}
