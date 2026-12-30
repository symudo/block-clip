/**
 * Shared runtime core for BlockClip to ZIP companion userscripts (Gemini / AI Studio & ChatGPT).
 */

/* global GM_getValue, GM_setValue, unsafeWindow */

import {
  attachPanelKeyboardNudge,
  attachTabKeyboardNudge,
  createDialogController,
  createDisclosureButton,
  createLiveRegionManager,
  createPlacementBar,
  setupSegmentedGroup
} from '../shared/a11y.js'
import { readClipboardActive } from '../shared/clipboard.js'
import {
  applyDockTabPosition,
  attachEdgeDockDrag,
  attachPanelDrag,
  clampNumber,
  createComposerBoxWatcher,
  dispatchDockSyncEvent,
  positionPanelNearDock,
  VALID_DOCK_EDGES
} from '../shared/docking.js'
import { injectShadowStyles, isNode, safeEl, unwrap } from '../shared/dom.js'
import { dispatchInputEventSafe, formatBytes, nextFrame, setNativeTextValue } from '../shared/files.js'
import { createTranslator, detectLocale, normalizeLang, VALID_LANGS } from '../shared/i18n.js'
import { createThemeWatcher, isPageDark } from '../shared/theme.js'
import { ZIP_I18N } from './i18n.js'
import { buildArtifact } from './packer.js'
import { estimateBlockClipForChat, mergeParsedFiles, parseBlockClipText } from './parser.js'
import { buildZipCss } from './styles.js'
import { createZipUploadEngine } from './upload.js'

const LARGE_TEXT_THRESHOLD = 250 * 1024
const PASTE_VERIFY_TIMEOUT_MS = 1400
const POST_INJECT_CLEANUP_MS = 1500
const DRAG_THRESHOLD_PX = 5
const MISSING_EDITOR_GRACE_MS = 1500

export function runBlockClipToZip(adapter) {
  if (window.top !== window.self) return
  if (document.getElementById(adapter.hostId)) return

  const IS_FIREFOX = /Firefox\//i.test(navigator.userAgent)
  const rawWin = typeof unsafeWindow !== 'undefined' && unsafeWindow ? unsafeWindow : window
  const validUploadModes = new Set(adapter.validUploadModes || ['auto', 'paste', 'input'])
  const baseStrategies = adapter.baseStrategies || ['paste', 'input']

  const DEFAULT_PREFS = {
    exportMode: 'zip',
    uploadMode: 'auto',
    lastUploadStrategy: adapter.defaultStrategy || 'paste',
    autoPackOnPaste: true,
    skipBinaryPlaceholders: true,
    autoCloseAfterInject: true,
    autoInterceptChatPaste: true,
    sideTabEdge: 'right',
    sideTabPosPct: 54,
    lang: 'auto'
  }

  function sanitizePrefs(raw) {
    const src = raw && typeof raw === 'object' ? raw : {}
    const out = { ...DEFAULT_PREFS }
    if (src.exportMode === 'zip' || src.exportMode === 'single_md') out.exportMode = src.exportMode
    if (validUploadModes.has(src.uploadMode)) out.uploadMode = src.uploadMode
    if (baseStrategies.includes(src.lastUploadStrategy)) out.lastUploadStrategy = src.lastUploadStrategy
    if (typeof src.autoPackOnPaste === 'boolean') out.autoPackOnPaste = src.autoPackOnPaste
    if (typeof src.skipBinaryPlaceholders === 'boolean') out.skipBinaryPlaceholders = src.skipBinaryPlaceholders
    if (typeof src.autoCloseAfterInject === 'boolean') out.autoCloseAfterInject = src.autoCloseAfterInject
    if (typeof src.autoInterceptChatPaste === 'boolean') out.autoInterceptChatPaste = src.autoInterceptChatPaste
    if (VALID_DOCK_EDGES.has(src.sideTabEdge)) out.sideTabEdge = src.sideTabEdge
    out.sideTabPosPct = Number(clampNumber(src.sideTabPosPct, 5, 95, DEFAULT_PREFS.sideTabPosPct).toFixed(2))
    out.lang = normalizeLang(src.lang)
    return out
  }

  function loadPrefs() {
    try {
      if (typeof GM_getValue === 'function') {
        const stored = GM_getValue(adapter.storageKey, null)
        if (stored && typeof stored === 'object') return sanitizePrefs(stored)
        if (typeof stored === 'string') return sanitizePrefs(JSON.parse(stored))
      }
    } catch {}
    try {
      const raw = localStorage.getItem(adapter.storageKey)
      if (raw) return sanitizePrefs(JSON.parse(raw))
    } catch {}
    return { ...DEFAULT_PREFS }
  }

  function savePrefs(next) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(adapter.storageKey, next)
        return
      }
    } catch {}
    try {
      localStorage.setItem(adapter.storageKey, JSON.stringify(next))
    } catch {}
  }

  const prefs = loadPrefs()
  const getLocale = () => detectLocale(prefs.lang)
  const t = createTranslator(ZIP_I18N, getLocale)

  const uploadEngine = createZipUploadEngine({
    rawWin,
    inlineBtnId: adapter.inlineBtnId,
    txtHelperHostId: adapter.txtHelperHostId,
    txtHelperBtnId: adapter.txtHelperBtnId,
    postInjectCleanupMs: POST_INJECT_CLEANUP_MS,
    attachmentChipSel: adapter.attachmentChipSel,
    attachmentRemoveBtnSel: adapter.attachmentRemoveBtnSel,
    actionAreaExcludeSel: adapter.actionAreaExcludeSel,
    nonAttachmentBtnSel: adapter.nonAttachmentBtnSel,
    editableExcludeSel: adapter.editableExcludeSel
  })

  function boot() {
    if (document.getElementById(adapter.hostId)) return

    const hostEl = document.createElement('div')
    hostEl.id = adapter.hostId
    ;(document.body || document.documentElement).appendChild(hostEl)

    const shadow = hostEl.attachShadow({ mode: 'open' })
    injectShadowStyles(shadow, buildZipCss(adapter.themeKey, adapter.panelWidthPx || 445))

    const liveRegion = createLiveRegionManager(shadow)

    function syncTheme() {
      const nextTheme = isPageDark(adapter.themeExtraSelectors || ['main']) ? 'dark' : 'light'
      if (hostEl.getAttribute('data-theme') !== nextTheme) hostEl.setAttribute('data-theme', nextTheme)
    }
    const themeWatcher = createThemeWatcher(syncTheme)
    function syncAutoInterceptAttr() {
      hostEl.dataset.bcAutoIntercept = prefs.autoInterceptChatPaste ? '1' : '0'
    }
    syncTheme()
    syncAutoInterceptAttr()

    let isOpen = false
    let panelManuallyDragged = false
    let autoCloseTimer = null
    let rawTextMemory = null
    let parsedFiles = []
    let currentArtifact = null
    let currentArtifactUrl = null
    let customFileName = ''
    let outerBusy = false
    let innerBusy = false
    let busy = false
    let repackToken = 0
    let repackTimer = null
    let hudHideTimer = null
    let pastePillTimer = null
    let pendingChatPasteText = ''
    let pendingChatPasteTarget = null
    let pendingChatPasteCount = 0

    let dockBtn = null
    let missingEditorSince = 0
    let lastDockKey = ''

    function revokeCurrentUrl() {
      if (currentArtifactUrl) {
        URL.revokeObjectURL(currentArtifactUrl)
        currentArtifactUrl = null
      }
    }

    function positionPanel(marginPx = 14) {
      positionPanelNearDock(panelEl, {
        edge: prefs.sideTabEdge,
        pct: prefs.sideTabPosPct,
        manuallyDragged: panelManuallyDragged,
        marginPx,
        defaultWidth: adapter.panelWidthPx || 445,
        defaultHeight: 360
      })
    }

    const hudSpinner = safeEl('span', { className: 'bc-spinner', 'aria-hidden': 'true' })
    const hudIcon = safeEl('span', { style: { display: 'none', flexShrink: '0' }, 'aria-hidden': 'true' })
    const hudTitle = safeEl('span', { className: 'bc-hud-title', textContent: t('hudPreparing') })
    const hudPct = safeEl('span', { className: 'bc-hud-pct', textContent: '0%' })
    const hudSub = safeEl('div', { className: 'bc-hud-sub', textContent: '' })
    const hudBarFill = safeEl('div', { className: 'bc-bar-fill' })
    const hudBarTrack = safeEl('div', { className: 'bc-bar-track' }, hudBarFill)
    const hudEl = safeEl(
      'div',
      { className: 'bc-hud', role: 'status', 'aria-live': 'polite', dataset: { state: 'working' } },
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
      { className: 'bc-inline-progress', role: 'status', 'aria-live': 'polite' },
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

    function showNotice(title, state = 'info', subText = '', durationMs = 2400) {
      clearTimeout(hudHideTimer)
      syncTheme()
      hudEl.dataset.state = state
      hudSpinner.style.display = 'none'
      hudIcon.style.display = 'inline'
      hudIcon.textContent = state === 'success' ? '✅' : state === 'error' ? '❌' : state === 'warn' ? '⚠️' : 'ℹ️'
      hudTitle.textContent = title
      hudPct.textContent = ''
      hudBarTrack.style.display = 'none'
      hudSub.textContent = subText
      hudSub.style.display = subText ? 'block' : 'none'
      hudEl.classList.add('show')
      inlineProgBox.classList.remove('show')

      const combined = subText ? `${title}. ${subText}` : title
      if (state === 'error' || state === 'warn') {
        liveRegion.announceAssertive(combined)
      } else {
        liveRegion.announcePolite(combined)
      }

      if (durationMs > 0) {
        hudHideTimer = setTimeout(() => {
          hudEl.classList.remove('show')
        }, durationMs)
      }
    }

    function hideProgressNow() {
      clearTimeout(hudHideTimer)
      hudEl.classList.remove('show')
      inlineProgBox.classList.remove('show')
    }

    const pastePillText = safeEl('span', {})
    const pastePillConvertBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-pill-btn',
        onClick: async () => {
          const text = pendingChatPasteText
          const target = pendingChatPasteTarget
          hidePastePill()
          if (!text) return
          if (busy) {
            showNotice(t('noticeBusy'), 'warn', '', 1600)
            return
          }
          setOuterBusy(true)
          try {
            setRawText(text)
            const artifact = await processRawText(text, false, true)
            if (!artifact) return
            const sensitiveCount = countSelectedSensitiveFiles()
            if (sensitiveCount > 0) {
              pauseInstantInjectForSensitiveReview(sensitiveCount)
              return
            }
            const ok = await performInjectArtifact(artifact)
            if (ok && target?.isConnected) {
              try {
                if (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') {
                  if (target.value && target.value.length >= Math.min(text.length, 40)) {
                    setNativeTextValue(target, '')
                    dispatchInputEventSafe(target, 'deleteContentBackward')
                  }
                } else if (target.isContentEditable) {
                  const cur = target.textContent || ''
                  if (cur.length >= Math.min(text.length, 40)) {
                    target.textContent = ''
                    dispatchInputEventSafe(target, 'deleteContentBackward')
                  }
                }
              } catch {}
            }
          } finally {
            setOuterBusy(false)
          }
        }
      },
      t('pastePillBtn')
    )
    const pastePillCloseBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-pill-close',
        'aria-label': t('pastePillCloseAria'),
        onClick: () => hidePastePill()
      },
      '✕'
    )
    const pastePillEl = safeEl(
      'div',
      { className: 'bc-paste-pill', role: 'status', 'aria-live': 'polite' },
      pastePillText,
      pastePillConvertBtn,
      pastePillCloseBtn
    )

    function hidePastePill() {
      clearTimeout(pastePillTimer)
      pastePillEl.classList.remove('show')
      pendingChatPasteText = ''
      pendingChatPasteTarget = null
      pendingChatPasteCount = 0
    }

    function showPastePill(rawText, estimatedFiles, targetEl) {
      clearTimeout(pastePillTimer)
      syncTheme()
      pendingChatPasteText = rawText
      pendingChatPasteTarget = targetEl
      pendingChatPasteCount = estimatedFiles
      pastePillText.textContent = t('pastePillText', { count: estimatedFiles })
      pastePillEl.classList.add('show')
      liveRegion.announcePolite(pastePillText.textContent)
      pastePillTimer = setTimeout(hidePastePill, 9000)
    }

    function methodDisplayName(method) {
      if (method === 'paste') return t('methodPaste')
      if (method === 'drop') return t('methodDrop')
      return t('methodInput')
    }

    async function injectAttachmentToPage(artifact) {
      const editor = adapter.findEditor()
      const scope = editor ? adapter.findUploadScope(editor) : document.body
      const dropTarget = adapter.findDropTarget ? adapter.findDropTarget(editor, scope) : scope || editor

      let plan
      if (prefs.uploadMode === 'auto') {
        const preferred = baseStrategies.includes(prefs.lastUploadStrategy)
          ? prefs.lastUploadStrategy
          : baseStrategies[0]
        plan = [preferred, ...baseStrategies.filter((m) => m !== preferred)]
      } else {
        plan = [prefs.uploadMode]
      }

      uploadEngine.clearAllResiduals()
      const prepared = await uploadEngine.prepareBinaryPayload(artifact.file)

      let lastReason = ''
      for (let i = 0; i < plan.length; i++) {
        const method = plan[i]
        const timeoutMs = i === 0 ? PASTE_VERIFY_TIMEOUT_MS : adapter.fallbackTimeoutMs || 650
        showProgress(
          t('hudInjecting', { name: artifact.name }),
          70 + Math.round(((i + 1) / (plan.length + 1)) * 25),
          t('hudInjectSub', { mode: methodDisplayName(method) })
        )

        if (method === 'paste') {
          if (!editor) {
            lastReason = t('noticeNoEditor')
            continue
          }
          try {
            editor.focus({ preventScroll: true })
          } catch {}
          await nextFrame()
          const watcher = uploadEngine.createAttachmentWatcher(
            scope,
            artifact.name,
            artifact.timeStem,
            timeoutMs,
            hostEl,
            editor
          )
          const dispatched = uploadEngine.dispatchPasteEvent(editor, prepared)
          if (!dispatched) {
            watcher.cancel()
            continue
          }
          const ok = await watcher.promise
          if (ok) {
            prefs.lastUploadStrategy = 'paste'
            savePrefs(prefs)
            uploadEngine.scheduleCleanup()
            return { ok: true, method: 'paste' }
          }
        } else if (method === 'input') {
          const inputs = uploadEngine.findValidFileInputs(artifact.file, scope)
          if (inputs.length === 0) {
            lastReason = t('noticeNoFileInput')
            continue
          }
          for (const inp of inputs.slice(0, 3)) {
            const watcher = uploadEngine.createAttachmentWatcher(
              scope,
              artifact.name,
              artifact.timeStem,
              timeoutMs,
              hostEl,
              editor
            )
            const dispatched = uploadEngine.dispatchNativeFileInput(inp, prepared)
            if (!dispatched) {
              watcher.cancel()
              continue
            }
            const ok = await watcher.promise
            if (ok) {
              prefs.lastUploadStrategy = 'input'
              savePrefs(prefs)
              uploadEngine.scheduleCleanup()
              return { ok: true, method: 'input' }
            }
          }
        } else if (method === 'drop') {
          const target = dropTarget || editor || document.body
          const watcher = uploadEngine.createAttachmentWatcher(
            scope,
            artifact.name,
            artifact.timeStem,
            timeoutMs,
            hostEl,
            editor
          )
          const dispatched = uploadEngine.dispatchDropEvent(target, prepared)
          if (!dispatched) {
            watcher.cancel()
            continue
          }
          const ok = await watcher.promise
          uploadEngine.dispatchDragLeaveEvent(target)
          if (ok) {
            prefs.lastUploadStrategy = 'drop'
            savePrefs(prefs)
            uploadEngine.scheduleCleanup()
            return { ok: true, method: 'drop' }
          }
        }
      }

      uploadEngine.clearAllResiduals()
      return { ok: false, reason: lastReason }
    }

    const sideTabBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-side-tab',
        title: t('sideTabTitle'),
        'aria-label': t('sideTabAria'),
        dataset: { edge: prefs.sideTabEdge },
        onClick: () => {
          const until = Number(sideTabBtn.dataset.bcSuppressUntil || 0)
          if (until && performance.now() < until) return
          setPanelOpen(true, sideTabBtn)
        }
      },
      t('sideTabText')
    )

    const modeZipBtn = safeEl(
      'button',
      { type: 'button', className: 'bc-seg-btn', dataset: { mode: 'zip' } },
      t('modeZip')
    )
    const modeMdBtn = safeEl(
      'button',
      { type: 'button', className: 'bc-seg-btn', dataset: { mode: 'single_md' } },
      t('modeMd')
    )
    const exportSegEl = safeEl('div', { className: 'bc-seg' }, modeZipBtn, modeMdBtn)
    const exportSegGroup = setupSegmentedGroup(exportSegEl, [modeZipBtn, modeMdBtn], t('exportGroupAria'))

    const deliveryModes = adapter.deliveryModes || [
      { id: 'auto', labelKey: 'deliveryAuto', tipKey: 'deliveryAutoTip' },
      { id: 'paste', labelKey: 'deliveryPaste', tipKey: 'deliveryPasteTip' },
      { id: 'input', labelKey: 'deliveryInput', tipKey: 'deliveryInputTip' }
    ]
    const deliveryBtns = deliveryModes.map((m) =>
      safeEl(
        'button',
        {
          type: 'button',
          className: 'bc-seg-btn',
          dataset: { mode: m.id, labelKey: m.labelKey, tipKey: m.tipKey },
          title: t(m.tipKey),
          onClick: () => {
            if (outerBusy || prefs.uploadMode === m.id) return
            prefs.uploadMode = m.id
            if (m.id !== 'auto') prefs.lastUploadStrategy = m.id
            savePrefs(prefs)
            syncModeUI()
          }
        },
        t(m.labelKey)
      )
    )
    const deliverySegEl = safeEl('div', { className: 'bc-seg' }, deliveryBtns)
    const deliverySegGroup = setupSegmentedGroup(deliverySegEl, deliveryBtns, t('deliveryGroupAria'))
    const deliveryLabelEl = safeEl('span', {}, t('deliveryLabel'))

    const langBtns = VALID_LANGS.map((code) => {
      const labelKey = code === 'auto' ? 'langAuto' : code === 'en' ? 'langEn' : 'langZh'
      return safeEl(
        'button',
        {
          type: 'button',
          className: 'bc-seg-btn',
          dataset: { lang: code, labelKey },
          onClick: () => {
            if (prefs.lang === code) return
            prefs.lang = code
            savePrefs(prefs)
            applyLocaleUI()
          }
        },
        t(labelKey)
      )
    })
    const langSegEl = safeEl('div', { className: 'bc-seg' }, langBtns)
    const langSegGroup = setupSegmentedGroup(langSegEl, langBtns, t('langGroupAria'))
    const langLabelEl = safeEl('span', {}, t('langLabel'))

    const placementBar = createPlacementBar({
      prefix: 'bc',
      getEdge: () => prefs.sideTabEdge,
      getPct: () => prefs.sideTabPosPct,
      onSelectEdge: (edge) => {
        prefs.sideTabEdge = edge
        panelManuallyDragged = false
        applyDockTabPosition(sideTabBtn, prefs.sideTabEdge, prefs.sideTabPosPct)
        if (isOpen) positionPanel(14)
        savePrefs(prefs)
        placementBar.syncState()
        liveRegion.announcePolite(
          t('dockMovedAnnouncement', {
            edge: t(`edge${edge.charAt(0).toUpperCase() + edge.slice(1)}`),
            pct: Math.round(prefs.sideTabPosPct)
          })
        )
      },
      onStepPct: (delta) => {
        prefs.sideTabPosPct = Number(clampNumber(prefs.sideTabPosPct + delta, 5, 95, prefs.sideTabPosPct).toFixed(2))
        panelManuallyDragged = false
        applyDockTabPosition(sideTabBtn, prefs.sideTabEdge, prefs.sideTabPosPct)
        if (isOpen) positionPanel(14)
        savePrefs(prefs)
        placementBar.syncState()
        liveRegion.announcePolite(
          t('dockMovedAnnouncement', {
            edge: t(`edge${prefs.sideTabEdge.charAt(0).toUpperCase() + prefs.sideTabEdge.slice(1)}`),
            pct: Math.round(prefs.sideTabPosPct)
          })
        )
      },
      onResetPanel: () => {
        panelManuallyDragged = false
        positionPanel(14)
        liveRegion.announcePolite(t('panelResetAnnouncement'))
      },
      t
    })

    function syncInlineBtnLabel() {
      if (!dockBtn) return
      dockBtn.textContent = prefs.exportMode === 'zip' ? t('dockBtnZip') : t('dockBtnMd')
      dockBtn.title = t('dockBtnTitle')
    }

    function syncModeUI() {
      modeZipBtn.className = `bc-seg-btn${prefs.exportMode === 'zip' ? ' active' : ''}`
      modeMdBtn.className = `bc-seg-btn${prefs.exportMode === 'single_md' ? ' active' : ''}`
      exportSegGroup.syncPressed(prefs.exportMode)

      for (const btn of deliveryBtns) {
        btn.className = `bc-seg-btn${btn.dataset.mode === prefs.uploadMode ? ' active' : ''}`
      }
      deliverySegGroup.syncPressed(prefs.uploadMode)

      for (const btn of langBtns) {
        btn.className = `bc-seg-btn${btn.dataset.lang === prefs.lang ? ' active' : ''}`
      }
      langSegGroup.syncPressed(prefs.lang, (btn) => btn.dataset.lang)

      processBtn.textContent = prefs.exportMode === 'zip' ? t('processBtnZip') : t('processBtnMd')
      downloadBtn.textContent = prefs.exportMode === 'zip' ? t('downloadBtnZip') : t('downloadBtnMd')
      syncInlineBtnLabel()
      placementBar.syncState()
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
        title: t('instantClipBtnTitle'),
        onClick: () => runInstantFromClipboard()
      },
      t('instantClipBtn')
    )

    const settingLabelRefs = []
    function makeSettingToggle(labelKey, prefKey, onChangeExtra) {
      const labelSpan = safeEl('span', {}, t(labelKey))
      settingLabelRefs.push({ el: labelSpan, key: labelKey })
      const checkbox = safeEl('input', {
        type: 'checkbox',
        checked: Boolean(prefs[prefKey]),
        onChange: () => {
          prefs[prefKey] = checkbox.checked
          savePrefs(prefs)
          if (onChangeExtra) onChangeExtra(checkbox.checked)
        }
      })
      return safeEl('label', { className: 'bc-setting-row' }, labelSpan, checkbox)
    }

    const settingsEl = safeEl(
      'div',
      { id: 'bc-settings-drawer', className: 'bc-settings' },
      makeSettingToggle('settingAutoPack', 'autoPackOnPaste'),
      makeSettingToggle('settingSkipBinary', 'skipBinaryPlaceholders', (checked) => {
        if (outerBusy) return
        if (parsedFiles.length > 0) {
          for (const f of parsedFiles) if (f.isBinary) f.selected = !checked
          renderFileTree()
          scheduleRepack()
        }
      }),
      makeSettingToggle('settingAutoClose', 'autoCloseAfterInject'),
      makeSettingToggle(IS_FIREFOX ? 'settingAutoInterceptFx' : 'settingAutoIntercept', 'autoInterceptChatPaste', () =>
        syncAutoInterceptAttr()
      ),
      safeEl('div', { className: 'bc-delivery-row' }, deliveryLabelEl, deliverySegEl),
      safeEl('div', { className: 'bc-delivery-row' }, langLabelEl, langSegEl),
      placementBar.containerEl
    )

    const settingsBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-icon-btn',
        title: t('settingsBtnTitle'),
        'aria-label': t('settingsBtnAria'),
        'aria-expanded': 'false',
        'aria-controls': 'bc-settings-drawer',
        onClick: () => {
          const opened = settingsEl.classList.toggle('open')
          settingsBtn.setAttribute('aria-expanded', String(opened))
          requestAnimationFrame(() => positionPanel(14))
        }
      },
      '⚙️'
    )
    const clearBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-icon-btn',
        title: t('clearBtnTitle'),
        'aria-label': t('clearBtnAria'),
        onClick: () => {
          if (outerBusy) return
          rawTextMemory = null
          textareaEl.value = ''
          largeBadgeEl.style.display = 'none'
          resetArtifactState()
          showNotice(t('noticeCleared'), 'info', '', 1400)
        }
      },
      '🗑️'
    )
    const closeBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-icon-btn',
        title: t('closeBtnTitle'),
        'aria-label': t('closeBtnAria'),
        onClick: () => setPanelOpen(false)
      },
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
      t('largeClearBtn')
    )
    const largeBadgeEl = safeEl('div', { className: 'bc-large-badge' }, largeTextLabel, largeClearBtn)

    const inputLabelEl = safeEl('label', { htmlFor: 'bc-markdown-input' }, t('inputLabel'))
    const textareaEl = safeEl('textarea', {
      id: 'bc-markdown-input',
      className: 'bc-textarea',
      'aria-label': t('textareaAria'),
      placeholder: t('textareaPlaceholder')
    })

    function setRawText(text) {
      if (text && text.length >= LARGE_TEXT_THRESHOLD) {
        rawTextMemory = text
        textareaEl.value = ''
        largeTextLabel.textContent = t('largeBadgeText', {
          chars: text.length.toLocaleString(),
          size: formatBytes(text)
        })
        largeBadgeEl.style.display = 'flex'
      } else {
        rawTextMemory = null
        textareaEl.value = text || ''
        largeBadgeEl.style.display = 'none'
      }
    }

    function getActiveRawText() {
      return rawTextMemory !== null ? rawTextMemory : textareaEl.value
    }

    textareaEl.addEventListener('paste', (e) => {
      const pasted = e.clipboardData ? e.clipboardData.getData('text/plain') : ''
      if (!pasted) return
      if (busy) {
        e.preventDefault()
        showNotice(t('noticeBusy'), 'warn', '', 1600)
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
            showNotice(t('noticeBusy'), 'warn', '', 1600)
            return
          }
          let clipText
          try {
            clipText = await readClipboardActive()
          } catch {
            showNotice(
              IS_FIREFOX ? t('noticeClipDeniedFx') : t('noticeClipDenied'),
              'error',
              IS_FIREFOX ? t('noticeClipDeniedFxSub') : t('noticeClipDeniedSub'),
              3400
            )
            textareaEl.focus()
            return
          }
          if (!clipText || !clipText.trim()) {
            showNotice(t('noticeClipEmpty'), 'warn', '', 1800)
            return
          }
          setRawText(clipText)
          if (prefs.autoPackOnPaste) await processRawText(clipText, true)
          else showNotice(t('noticeClipRead'), 'info', '', 1600)
        }
      },
      t('pasteBtn')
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
      t('sensitiveExcludeBtn')
    )
    const sensitiveAlertEl = safeEl(
      'div',
      { className: 'bc-alert', role: 'alert', 'aria-live': 'assertive' },
      sensitiveAlertText,
      sensitiveExcludeBtn
    )

    const geminiLimitText = safeEl('span', {})
    const geminiSwitchMdBtn = safeEl(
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
      t('geminiSwitchMdBtn')
    )
    const geminiLimitAlertEl = safeEl(
      'div',
      { className: 'bc-alert', role: 'status', 'aria-live': 'polite' },
      geminiLimitText,
      geminiSwitchMdBtn
    )

    const resultContainer = safeEl('div', { className: 'bc-result-box' })
    const summaryTextEl = safeEl('span', { textContent: '' })
    const statBadgeEl = safeEl('span', { className: 'bc-stat-badge', textContent: '0 B' })
    const nameInputEl = safeEl('input', {
      type: 'text',
      className: 'bc-name-input',
      value: 'blockclip_files.zip',
      title: t('nameInputTitle'),
      'aria-label': t('nameInputAria')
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
      showNotice(t('noticeRenamed', { name: nextName }), 'info', '', 1600)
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

    const fileCardIcon = safeEl('div', { className: 'bc-file-icon', 'aria-hidden': 'true' }, '📦')
    const fileCardDesc = safeEl('div', {
      className: 'bc-file-desc',
      textContent: t('fileCardDesc')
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
      geminiSwitchMdBtn.disabled = outerBusy
      treeListEl.querySelectorAll('.bc-tree-check').forEach((cb) => {
        cb.disabled = outerBusy
      })
      if (dockBtn) dockBtn.classList.toggle('busy', busy)
    }

    function setOuterBusy(next) {
      outerBusy = Boolean(next)
      updateBusyUI()
    }

    async function performInjectArtifact(artifact) {
      if (!artifact) return false
      const res = await injectAttachmentToPage(artifact)
      if (res.ok) {
        showNotice(
          t('noticeAttached', { name: artifact.name }),
          'success',
          t('noticeAttachedSub', { size: formatBytes(artifact.blob.size), mode: methodDisplayName(res.method) }),
          2400
        )
        if (prefs.autoCloseAfterInject && isOpen) {
          if (autoCloseTimer) clearTimeout(autoCloseTimer)
          autoCloseTimer = setTimeout(() => {
            autoCloseTimer = null
            setPanelOpen(false, null, true)
            const editor = adapter.findEditor()
            if (editor) {
              try {
                editor.focus({ preventScroll: true })
              } catch {}
            }
          }, 300)
        }
        return true
      }
      showNotice(t('noticeAttachFailed'), 'error', res.reason || t('noticeAttachFailedSub'), 3800)
      return false
    }

    const injectBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-btn-sub bc-btn-inject',
        title: t('injectBtnTitle'),
        onClick: async () => {
          if (!currentArtifact) return
          if (busy) {
            showNotice(t('noticeBusy'), 'warn', '', 1600)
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
      t('injectBtn')
    )

    const downloadBtn = safeEl(
      'button',
      {
        type: 'button',
        className: 'bc-btn-sub',
        title: t('downloadBtnTitle'),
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
          showNotice(
            t('noticeDownloading', { name: currentArtifact.name }),
            'info',
            formatBytes(currentArtifact.blob.size),
            1800
          )
        }
      },
      t('downloadBtnZip')
    )

    const treeListEl = safeEl('div', { id: 'bc-tree-list', className: 'bc-tree-list' })
    const treeToggleTitle = safeEl('span', {}, t('treeToggleEmpty'))
    const treeToggleArrow = safeEl('span', { 'aria-hidden': 'true' }, '▼')
    const treeDisclosure = createDisclosureButton({
      className: 'bc-tree-toggle',
      labelEl: treeToggleTitle,
      arrowEl: treeToggleArrow,
      controlsId: 'bc-tree-list',
      initialExpanded: false,
      onToggle: (expanded) => {
        treeListEl.style.display = expanded ? 'flex' : 'none'
        treeToggleArrow.textContent = expanded ? '▲' : '▼'
        requestAnimationFrame(() => positionPanel(14))
      }
    })
    const treeToggleEl = treeDisclosure.button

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
          badges.push(safeEl('span', { className: 'bc-tree-warn', title: t('treeWarnTitle') }, t('treeWarnBadge')))
        }
        badges.push(
          safeEl(
            'span',
            { className: 'bc-tree-badge' },
            item.isBinary
              ? t('treeBinaryBadge')
              : item.snippetsCount > 1
                ? t('treeSnippetsBadge', { count: item.snippetsCount, size: formatBytes(item.byteSize) })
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
      treeToggleTitle.textContent = t('treeToggleLabel', { selected: selectedCount, total: parsedFiles.length })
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
      treeToggleTitle.textContent =
        parsedFiles.length > 0
          ? t('treeToggleLabel', { selected: selectedCount, total: parsedFiles.length })
          : t('treeToggleEmpty')
      if (parsedFiles.length > 0) {
        summaryTextEl.textContent = t('summaryDone', { count: parsedFiles.length, selected: selectedCount })
      }
      if (sensitiveCount > 0) {
        const msg = t('sensitiveAlert', { count: sensitiveCount })
        sensitiveAlertText.textContent = msg
        sensitiveAlertEl.style.display = 'flex'
      } else {
        sensitiveAlertEl.style.display = 'none'
      }
      if (adapter.showGeminiLimitHint && prefs.exportMode === 'zip' && selectedCount > 10) {
        geminiLimitText.textContent = t('geminiLimitAlert', { count: selectedCount })
        geminiLimitAlertEl.style.display = 'flex'
      } else {
        geminiLimitAlertEl.style.display = 'none'
      }
    }

    resultContainer.appendChild(safeEl('div', { className: 'bc-summary-row' }, summaryTextEl, statBadgeEl))
    resultContainer.appendChild(sensitiveAlertEl)
    resultContainer.appendChild(geminiLimitAlertEl)
    resultContainer.appendChild(fileCard)
    resultContainer.appendChild(safeEl('div', { className: 'bc-button-group' }, injectBtn, downloadBtn))
    resultContainer.appendChild(treeToggleEl)
    resultContainer.appendChild(treeListEl)

    function resetArtifactState() {
      clearTimeout(repackTimer)
      repackTimer = null
      repackToken++
      revokeCurrentUrl()
      parsedFiles = []
      currentArtifact = null
      customFileName = ''
      resultContainer.style.display = 'none'
      sensitiveAlertEl.style.display = 'none'
      geminiLimitAlertEl.style.display = 'none'
      treeDisclosure.setExpanded(false)
      updateBusyUI()
    }

    function countSelectedSensitiveFiles() {
      let n = 0
      for (const f of parsedFiles) if (f.selected && f.isSensitive) n++
      return n
    }

    function pauseInstantInjectForSensitiveReview(sensitiveCount) {
      setPanelOpen(true)
      treeDisclosure.setExpanded(true)
      showNotice(t('noticeSensitivePaused', { count: sensitiveCount }), 'warn', t('noticeSensitivePausedSub'), 4600)
    }

    async function rebuildCurrentSelection(showSuccessNotice = true, keepBusyOuter = false) {
      if (!keepBusyOuter && outerBusy) return null
      clearTimeout(repackTimer)
      repackTimer = null
      const myToken = ++repackToken
      const selectedItems = parsedFiles.filter((f) => f.selected)
      if (selectedItems.length === 0) {
        revokeCurrentUrl()
        currentArtifact = null
        statBadgeEl.textContent = '0 B'
        updateBusyUI()
        showNotice(t('noticeNoneSelected'), 'warn', '', 2200)
        return null
      }

      innerBusy = true
      updateBusyUI()
      try {
        const isMd = prefs.exportMode === 'single_md'
        showProgress(
          isMd
            ? t('hudPackingMd', { count: selectedItems.length })
            : t('hudPackingZip', { count: selectedItems.length }),
          20
        )
        const artifact = await buildArtifact(
          selectedItems,
          prefs.exportMode,
          customFileName,
          (pct, filePath) => {
            if (myToken !== repackToken) return
            showProgress(
              isMd
                ? t('hudPackingMd', { count: selectedItems.length })
                : t('hudPackingZip', { count: selectedItems.length }),
              20 + Math.round(pct * 0.72),
              filePath
            )
          },
          () => myToken !== repackToken,
          t
        )
        if (!artifact || myToken !== repackToken) return null

        revokeCurrentUrl()
        currentArtifact = artifact
        currentArtifactUrl = URL.createObjectURL(artifact.blob)
        fileCardIcon.textContent = isMd ? '📄' : '📦'
        nameInputEl.value = artifact.name
        statBadgeEl.textContent = formatBytes(artifact.blob.size)
        summaryTextEl.textContent = t('summaryDone', { count: parsedFiles.length, selected: selectedItems.length })
        resultContainer.style.display = 'flex'
        updateAlerts()
        if (showSuccessNotice) {
          showNotice(
            t('noticePackReady', { mode: isMd ? 'Markdown' : 'ZIP', count: selectedItems.length }),
            'success',
            t('noticePackReadySub', { size: formatBytes(artifact.blob.size), engine: artifact.engine }),
            2000
          )
        } else {
          hideProgressNow()
        }
        requestAnimationFrame(() => positionPanel(14))
        return artifact
      } catch (err) {
        if (myToken === repackToken) {
          showNotice(t('noticePackError'), 'error', err?.message || String(err), 3800)
        }
        return null
      } finally {
        if (myToken === repackToken) {
          innerBusy = false
          updateBusyUI()
        }
      }
    }

    async function processRawText(rawText, showSuccessNotice = true, keepBusyOuter = false) {
      if (!rawText || !rawText.trim()) {
        showNotice(t('noticeNoValidFiles'), 'warn', t('noticeNoValidFilesSub'), 2600)
        return null
      }
      showProgress(t('hudParsing'), 8)
      await nextFrame()
      const rawParsed = parseBlockClipText(rawText)
      if (rawParsed.length === 0) {
        showNotice(t('noticeNoValidFiles'), 'warn', t('noticeNoValidFilesSub'), 2800)
        return null
      }
      showProgress(t('hudMerging', { count: rawParsed.length }), 16)
      const merged = mergeParsedFiles(rawParsed)
      if (prefs.skipBinaryPlaceholders) {
        for (const f of merged) {
          if (f.isBinary && !f.content) f.selected = false
        }
      }
      parsedFiles = merged
      customFileName = ''
      renderFileTree()
      resultContainer.style.display = 'flex'
      return await rebuildCurrentSelection(showSuccessNotice, keepBusyOuter)
    }

    async function runInstantFromClipboard() {
      if (busy) {
        showNotice(t('noticeBusy'), 'warn', '', 1600)
        return false
      }
      setOuterBusy(true)
      try {
        let clipText
        try {
          clipText = await readClipboardActive()
        } catch (err) {
          console.error('[BlockClip] Clipboard read failed:', err)
          showNotice(
            IS_FIREFOX ? t('noticeClipDeniedFx') : t('noticeClipDenied'),
            'error',
            IS_FIREFOX ? t('noticeClipDeniedFxSub') : t('noticeClipDeniedSub'),
            3800
          )
          return false
        }
        if (!clipText || !clipText.trim()) {
          showNotice(t('noticeClipEmpty'), 'warn', t('noticeClipEmptySub'), 2200)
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
        console.error('[BlockClip] Instant clipboard attach failed:', err)
        showNotice(t('noticeInstantFail'), 'error', err?.message || String(err), 3200)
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
      t('processBtnZip')
    )

    const panelTitleEl = safeEl('span', { id: 'bc-panel-title', className: 'bc-title' }, `📦 ${t('panelTitle')}`)
    const panelHeaderEl = safeEl(
      'div',
      { className: 'bc-header', title: t('panelHeaderTitle'), tabindex: '0' },
      safeEl(
        'div',
        { className: 'bc-title-wrap' },
        safeEl('span', { className: 'bc-drag-hint', 'aria-hidden': 'true' }, '⋮⋮'),
        panelTitleEl,
        safeEl('span', { className: 'bc-tag' }, adapter.platformTag),
        safeEl('span', { className: 'bc-version' }, adapter.versionLabel)
      ),
      safeEl('div', { className: 'bc-actions' }, settingsBtn, clearBtn, closeBtn)
    )

    const footerHintEl = safeEl('div', { className: 'bc-footer-hint' }, t('footerHint'))

    const panelEl = safeEl(
      'div',
      { className: 'bc-panel hidden' },
      panelHeaderEl,
      safeEl(
        'div',
        { className: 'bc-body' },
        settingsEl,
        safeEl('div', { className: 'bc-toolbar' }, exportSegEl, instantClipboardBtn),
        safeEl(
          'div',
          {},
          safeEl('div', { className: 'bc-input-header' }, inputLabelEl, pasteBtn),
          largeBadgeEl,
          textareaEl
        ),
        processBtn,
        inlineProgBox,
        resultContainer,
        footerHintEl
      )
    )

    const dialogCtrl = createDialogController({
      panelEl,
      fallbackTriggerEl: sideTabBtn,
      titleId: 'bc-panel-title'
    })

    attachEdgeDockDrag(sideTabBtn, {
      thresholdPx: DRAG_THRESHOLD_PX,
      getPct: () => prefs.sideTabPosPct,
      onSnap: (nextEdge, nextPct) => {
        prefs.sideTabEdge = nextEdge
        prefs.sideTabPosPct = nextPct
        applyDockTabPosition(sideTabBtn, nextEdge, nextPct)
        savePrefs(prefs)
        placementBar.syncState()
      }
    })

    attachTabKeyboardNudge(sideTabBtn, {
      getState: () => ({ edge: prefs.sideTabEdge, pct: prefs.sideTabPosPct }),
      setState: (nextEdge, nextPct) => {
        prefs.sideTabEdge = nextEdge
        prefs.sideTabPosPct = nextPct
        applyDockTabPosition(sideTabBtn, nextEdge, nextPct)
        savePrefs(prefs)
        placementBar.syncState()
      },
      onAnnounce: (edge, pct) => {
        liveRegion.announcePolite(
          t('dockMovedAnnouncement', {
            edge: t(`edge${edge.charAt(0).toUpperCase() + edge.slice(1)}`),
            pct: Math.round(pct)
          })
        )
      }
    })

    attachPanelDrag(panelHeaderEl, panelEl, {
      ignoreSelector: 'button, input, textarea, select, a, label',
      marginPx: 14,
      thresholdPx: DRAG_THRESHOLD_PX,
      onDragStart: () => {
        panelManuallyDragged = true
      }
    })

    attachPanelKeyboardNudge(panelHeaderEl, panelEl, {
      marginPx: 14,
      onMoved: (x, y) => {
        panelManuallyDragged = true
        liveRegion.announcePolite(t('panelMovedAnnouncement', { x, y }))
      }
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

    function setPanelOpen(nextOpen, triggerEl = null, skipFocusRestore = false) {
      if (autoCloseTimer) {
        clearTimeout(autoCloseTimer)
        autoCloseTimer = null
      }
      const wasOpen = isOpen
      isOpen = Boolean(nextOpen)
      if (isOpen) {
        if (!wasOpen) dialogCtrl.recordTrigger(triggerEl)
        panelManuallyDragged = false
        syncTheme()
        panelEl.classList.remove('hidden')
        sideTabBtn.classList.add('hidden')
        requestAnimationFrame(() => {
          positionPanel(14)
          textareaEl.focus({ preventScroll: true })
        })
      } else {
        panelEl.classList.add('hidden')
        sideTabBtn.classList.remove('hidden')
        requestAnimationFrame(() => {
          applyDockTabPosition(sideTabBtn, prefs.sideTabEdge, prefs.sideTabPosPct, 12)
          if (wasOpen) dialogCtrl.restoreFocus(skipFocusRestore)
        })
      }
    }

    function applyLocaleUI() {
      panelTitleEl.textContent = `📦 ${t('panelTitle')}`
      panelHeaderEl.title = t('panelHeaderTitle')
      sideTabBtn.textContent = t('sideTabText')
      sideTabBtn.title = t('sideTabTitle')
      sideTabBtn.setAttribute('aria-label', t('sideTabAria'))
      settingsBtn.title = t('settingsBtnTitle')
      settingsBtn.setAttribute('aria-label', t('settingsBtnAria'))
      clearBtn.title = t('clearBtnTitle')
      clearBtn.setAttribute('aria-label', t('clearBtnAria'))
      closeBtn.title = t('closeBtnTitle')
      closeBtn.setAttribute('aria-label', t('closeBtnAria'))
      exportSegGroup.setAriaLabel(t('exportGroupAria'))
      modeZipBtn.textContent = t('modeZip')
      modeMdBtn.textContent = t('modeMd')
      deliveryLabelEl.textContent = t('deliveryLabel')
      deliverySegGroup.setAriaLabel(t('deliveryGroupAria'))
      for (const btn of deliveryBtns) {
        btn.textContent = t(btn.dataset.labelKey)
        btn.title = t(btn.dataset.tipKey)
      }
      langLabelEl.textContent = t('langLabel')
      langSegGroup.setAriaLabel(t('langGroupAria'))
      for (const btn of langBtns) {
        btn.textContent = t(btn.dataset.labelKey)
      }
      for (const ref of settingLabelRefs) {
        ref.el.textContent = t(ref.key)
      }
      instantClipboardBtn.textContent = t('instantClipBtn')
      instantClipboardBtn.title = t('instantClipBtnTitle')
      inputLabelEl.textContent = t('inputLabel')
      textareaEl.placeholder = t('textareaPlaceholder')
      textareaEl.setAttribute('aria-label', t('textareaAria'))
      pasteBtn.textContent = t('pasteBtn')
      largeClearBtn.textContent = t('largeClearBtn')
      if (rawTextMemory !== null) {
        largeTextLabel.textContent = t('largeBadgeText', {
          chars: rawTextMemory.length.toLocaleString(),
          size: formatBytes(rawTextMemory)
        })
      }
      injectBtn.textContent = t('injectBtn')
      injectBtn.title = t('injectBtnTitle')
      downloadBtn.title = t('downloadBtnTitle')
      nameInputEl.title = t('nameInputTitle')
      nameInputEl.setAttribute('aria-label', t('nameInputAria'))
      fileCardDesc.textContent = t('fileCardDesc')
      sensitiveExcludeBtn.textContent = t('sensitiveExcludeBtn')
      geminiSwitchMdBtn.textContent = t('geminiSwitchMdBtn')
      footerHintEl.textContent = t('footerHint')
      pastePillConvertBtn.textContent = t('pastePillBtn')
      pastePillCloseBtn.setAttribute('aria-label', t('pastePillCloseAria'))
      if (pendingChatPasteCount > 0) {
        pastePillText.textContent = t('pastePillText', { count: pendingChatPasteCount })
      }
      placementBar.updateLocale()
      syncModeUI()
      if (parsedFiles.length > 0) renderFileTree()
      else updateAlerts()
      requestAnimationFrame(() => syncComposerDock(true))
    }

    dockBtn = safeEl(
      'button',
      {
        id: adapter.inlineBtnId,
        type: 'button',
        className: 'bc-composer-dock-btn hidden',
        title: t('dockBtnTitle')
      },
      prefs.exportMode === 'zip' ? t('dockBtnZip') : t('dockBtnMd')
    )
    dockBtn.addEventListener('pointerdown', (e) => e.preventDefault())
    dockBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      runInstantFromClipboard()
    })

    function setPublishedDockWidth(widthPx) {
      const next = String(Math.max(0, Math.round(widthPx)))
      if (hostEl.dataset.bcDockWidth === next) return
      hostEl.dataset.bcDockWidth = next
      dispatchDockSyncEvent(adapter.dockSyncEvent)
    }

    function hideDockBtn() {
      if (!dockBtn) return
      if (!dockBtn.classList.contains('hidden')) dockBtn.classList.add('hidden')
      lastDockKey = 'hidden'
      setPublishedDockWidth(0)
    }

    const boxWatcher = createComposerBoxWatcher(adapter.shellSelectors, () => scheduleDockSync())

    function syncComposerDock(forceNotify = false) {
      const mountParent = document.body || document.documentElement
      if (hostEl && mountParent && !hostEl.isConnected) mountParent.appendChild(hostEl)
      if (!dockBtn) return 'none'

      const editor = adapter.findEditor()
      const box = editor ? adapter.findComposerBox(editor) : null
      if (!editor || !box) {
        boxWatcher.watch(null)
        const now = performance.now()
        if (!missingEditorSince) missingEditorSince = now
        if (now - missingEditorSince >= MISSING_EDITOR_GRACE_MS) hideDockBtn()
        return 'none'
      }

      missingEditorSince = 0
      boxWatcher.watch(box)

      const rect = box.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) {
        hideDockBtn()
        return 'none'
      }

      const vw = window.innerWidth || document.documentElement.clientWidth || 1280
      const vh = window.innerHeight || document.documentElement.clientHeight || 800
      const btnW = dockBtn.offsetWidth || Math.round(dockBtn.getBoundingClientRect().width) || 104
      const btnH = dockBtn.offsetHeight || Math.round(dockBtn.getBoundingClientRect().height) || 26

      const { x, y } = adapter.computeDockCoords({ box, rect, vw, vh, btnW, btnH })
      const key = `${x},${y},${btnW}`

      if (dockBtn.classList.contains('hidden')) dockBtn.classList.remove('hidden')
      if (key !== lastDockKey) {
        dockBtn.style.transform = `translate3d(${x}px, ${y}px, 0)`
        lastDockKey = key
      }
      if (forceNotify) {
        hostEl.dataset.bcDockWidth = String(Math.round(btnW))
        dispatchDockSyncEvent(adapter.dockSyncEvent)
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

    document.addEventListener(
      'paste',
      (e) => {
        if (uploadEngine.isDispatchingSynthetic() || !e.isTrusted) return
        if (isEventFromHost(e)) return
        const editor = adapter.findEditor()
        if (!editor) return
        const target = e.target
        if (!isNode(target) || (target !== editor && !editor.contains(target))) return

        const cd = e.clipboardData
        if (!cd) return
        if (cd.files && cd.files.length > 0) return
        const text = cd.getData('text/plain')
        if (!text) return

        const est = estimateBlockClipForChat(text)
        if (!est.match) return

        if (prefs.autoInterceptChatPaste) {
          e.preventDefault()
          e.stopImmediatePropagation()
          if (busy) {
            showNotice(t('noticeBusy'), 'warn', '', 1600)
            return
          }
          setOuterBusy(true)
          ;(async () => {
            try {
              setRawText(text)
              const artifact = await processRawText(text, false, true)
              if (!artifact) return
              const sensitiveCount = countSelectedSensitiveFiles()
              if (sensitiveCount > 0) {
                pauseInstantInjectForSensitiveReview(sensitiveCount)
                return
              }
              await performInjectArtifact(artifact)
            } finally {
              setOuterBusy(false)
            }
          })()
        } else {
          showPastePill(text, est.estimatedFiles, editor)
        }
      },
      true
    )

    shadow.appendChild(dockBtn)
    shadow.appendChild(sideTabBtn)
    shadow.appendChild(panelEl)
    shadow.appendChild(hudEl)
    shadow.appendChild(pastePillEl)

    applyLocaleUI()
    applyDockTabPosition(sideTabBtn, prefs.sideTabEdge, prefs.sideTabPosPct, 12)
    updateBusyUI()

    let dockSyncRafId = 0
    function scheduleDockSync() {
      if (dockSyncRafId || document.hidden) return
      dockSyncRafId = requestAnimationFrame(() => {
        dockSyncRafId = 0
        syncComposerDock()
      })
    }

    let domObs = null
    let domObsStopTimer = 0
    function stopDomWatch() {
      if (domObsStopTimer) {
        clearTimeout(domObsStopTimer)
        domObsStopTimer = 0
      }
      if (domObs) domObs.disconnect()
    }
    function startDomWatch(windowMs = 6000) {
      if (document.hidden) return
      if (!domObs) domObs = new MutationObserver(() => scheduleDockSync())
      try {
        domObs.observe(document.body || document.documentElement, { childList: true, subtree: true })
      } catch {}
      if (domObsStopTimer) clearTimeout(domObsStopTimer)
      domObsStopTimer = setTimeout(stopDomWatch, windowMs)
    }

    let lastHref = location.href
    const checkNavAndDock = () => {
      if (location.href !== lastHref) {
        lastHref = location.href
        startDomWatch(8000)
      }
      scheduleDockSync()
    }

    window.addEventListener('resize', () => {
      requestAnimationFrame(() => {
        applyDockTabPosition(sideTabBtn, prefs.sideTabEdge, prefs.sideTabPosPct, 12)
        if (isOpen) positionPanel(14)
        scheduleDockSync()
      })
    })
    window.addEventListener('scroll', scheduleDockSync, true)
    window.addEventListener('focusin', scheduleDockSync, true)
    window.addEventListener('popstate', checkNavAndDock)
    window.addEventListener('hashchange', checkNavAndDock)
    document.addEventListener(
      'click',
      (e) => {
        if (isEventFromHost(e)) return
        startDomWatch(3500)
        scheduleDockSync()
      },
      true
    )
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        stopDomWatch()
        themeWatcher.stop()
      } else {
        themeWatcher.start()
        syncTheme()
        startDomWatch(4000)
        scheduleDockSync()
      }
    })
    window.addEventListener(adapter.dockSyncEvent, () => scheduleDockSync())

    themeWatcher.start()
    startDomWatch(8000)
    syncComposerDock(true)
    setTimeout(() => syncComposerDock(true), 600)
    setTimeout(() => syncComposerDock(true), 1800)
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true })
  } else {
    boot()
  }
}
