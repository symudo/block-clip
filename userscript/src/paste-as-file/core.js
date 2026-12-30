/**
 * Shared runtime core for Paste-as-File companion userscripts (Gemini / AI Studio & ChatGPT).
 */

/* global unsafeWindow */

import { estimateBlockClipForChat } from '../blockclip-to-zip/parser.js'
import {
  attachPanelKeyboardNudge,
  attachTabKeyboardNudge,
  createDialogController,
  createLiveRegionManager,
  createPlacementBar,
  setupSegmentedGroup
} from '../shared/a11y.js'
import { readClipboardActive } from '../shared/clipboard.js'
import { PASTE_THEMES } from '../shared/contrast.js'
import {
  applyDockTabPosition,
  attachEdgeDockDrag,
  attachPanelDrag,
  clampPct,
  createComposerBoxWatcher,
  dispatchDockSyncEvent,
  isBlockClipAutoInterceptActive,
  migrateLegacyBtnTop,
  positionPanelNearDock,
  VALID_DOCK_EDGES
} from '../shared/docking.js'
import { deepActiveElement, h, injectShadowStyles, isNode } from '../shared/dom.js'
import { countLinesFast, formatBytes, nextFrame } from '../shared/files.js'
import { createTranslator, detectLocale, normalizeLang, VALID_LANGS } from '../shared/i18n.js'
import { createThemeWatcher, isPageDark } from '../shared/theme.js'
import { makeFileName, SUPPORTED_EXTS } from './filename.js'
import { PASTE_I18N } from './i18n.js'
import { buildPasteCss } from './styles.js'
import { createPasteUploadEngine } from './upload.js'

const MIN_AUTO_THRESHOLD = 200
const MAX_AUTO_THRESHOLD = 200000

export function runPasteAsFile(adapter) {
  if (window.top !== window.self) return
  if (document.getElementById(adapter.hostId)) return

  const IS_FIREFOX = /Firefox\//i.test(navigator.userAgent)
  const IS_MAC = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)
  const rawWin = typeof unsafeWindow !== 'undefined' && unsafeWindow ? unsafeWindow : window
  const palette = PASTE_THEMES[adapter.themeKey] || PASTE_THEMES.gemini

  const MODES = adapter.modes || ['paste', 'drop', 'auto']
  const baseStrategies = adapter.baseStrategies || ['paste', 'drop']

  const defaultConfig = {
    uploadMode: 'auto',
    lastStrategy: adapter.defaultLastStrategy || 'paste',
    autoIntercept: true,
    threshold: 3000,
    smartName: true,
    ext: '.txt',
    btnEdge: 'right',
    btnPosPct: 42,
    lang: 'auto'
  }

  function normalizeConfig(raw) {
    const cfg = { ...defaultConfig }
    if (!raw || typeof raw !== 'object') return cfg
    if (MODES.includes(raw.uploadMode)) cfg.uploadMode = raw.uploadMode
    if (baseStrategies.includes(raw.lastStrategy)) cfg.lastStrategy = raw.lastStrategy
    if (typeof raw.autoIntercept === 'boolean') cfg.autoIntercept = raw.autoIntercept
    const th = Number(raw.threshold)
    if (Number.isFinite(th)) cfg.threshold = Math.min(MAX_AUTO_THRESHOLD, Math.max(MIN_AUTO_THRESHOLD, Math.round(th)))
    if (typeof raw.smartName === 'boolean') cfg.smartName = raw.smartName
    if (SUPPORTED_EXTS.includes(raw.ext)) cfg.ext = raw.ext
    if (VALID_DOCK_EDGES.has(raw.btnEdge)) cfg.btnEdge = raw.btnEdge
    if (raw.btnPosPct !== undefined) cfg.btnPosPct = clampPct(raw.btnPosPct, defaultConfig.btnPosPct)
    else if (raw.btnTop !== undefined) cfg.btnPosPct = migrateLegacyBtnTop(raw.btnTop, defaultConfig.btnPosPct)
    cfg.lang = normalizeLang(raw.lang)
    return cfg
  }

  let config = { ...defaultConfig }
  try {
    const saved = localStorage.getItem(adapter.storageKey)
    if (saved) config = normalizeConfig(JSON.parse(saved))
  } catch {}

  function saveConfig() {
    try {
      localStorage.setItem(adapter.storageKey, JSON.stringify(config))
    } catch {}
  }

  const getLocale = () => detectLocale(config.lang)
  const t = createTranslator(PASTE_I18N, getLocale)

  let host = null
  let hostShadow = null
  let dockBtn = null
  let toggleBtn = null
  let panel = null
  let liveRegion = null
  let busy = false
  let preferredStrategy = config.lastStrategy

  const uploadEngine = createPasteUploadEngine({
    rawWin,
    getHost: () => host,
    buttonId: adapter.buttonId,
    blockClipHostId: adapter.blockClipHostId,
    blockClipBtnId: adapter.blockClipBtnId,
    previewSel: adapter.previewSel,
    progressSel: adapter.progressSel
  })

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

    const dark = isPageDark(adapter.themeExtraSelectors || ['main'])
    const themeTokens = dark ? palette.dark : palette.light
    const bgColor =
      type === 'error'
        ? themeTokens.toastErrorBg
        : type === 'warn'
          ? themeTokens.toastWarnBg
          : themeTokens.toastSuccessBg

    const el = h('div', {
      text: message,
      role: type === 'error' || type === 'warn' ? 'alert' : 'status',
      'aria-live': type === 'error' || type === 'warn' ? 'assertive' : 'polite',
      style: {
        position: 'fixed',
        top: '24px',
        left: '50%',
        transform: 'translateX(-50%)',
        maxWidth: '86vw',
        backgroundColor: bgColor,
        color: themeTokens.toastFg,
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

    if (liveRegion) {
      if (type === 'error' || type === 'warn') liveRegion.announceAssertive(message)
      else liveRegion.announcePolite(message)
    }

    toastFadeTimer = setTimeout(() => {
      el.style.opacity = '0'
      el.style.transform = 'translateX(-50%) translateY(-6px)'
    }, durationMs)

    toastRemoveTimer = setTimeout(() => {
      el.remove()
      if (activeToast === el) activeToast = null
    }, durationMs + 220)
  }

  function acquireLock() {
    if (busy) {
      notify(t('busyWait'), 'warn', 1400)
      return false
    }
    busy = true
    setBtnBusy(true)
    return true
  }

  function setBtnBusy(flag) {
    if (dockBtn) dockBtn.classList.toggle('busy', Boolean(flag))
  }

  function releaseDelayFor(mode) {
    if (mode === 'input') return 1800
    if (mode === 'drop') return 1500
    return 1200
  }

  async function attachTextAsFile(text, options = {}) {
    if (!text || !text.trim()) {
      notify(t('emptyClip'), 'warn')
      return false
    }
    const editor = adapter.findEditor()
    if (!editor) {
      notify(t(adapter.noEditorKey), 'error', 2800)
      return false
    }
    if (!acquireLock()) return false

    const { customName = '', onSuccess = null, onFail = null } = options
    const { fileName, timeStem } = makeFileName(text, customName, config.ext, {
      smartName: config.smartName,
      defaultPrefix: t('defaultFilePrefix')
    })

    const scope = adapter.findUploadScope(editor)
    const dropTarget = adapter.findDropTarget(editor, scope)

    let plan
    if (config.uploadMode === 'auto') {
      const first = baseStrategies.includes(preferredStrategy) ? preferredStrategy : baseStrategies[0]
      plan = [first, ...baseStrategies.filter((m) => m !== first)]
    } else {
      plan = [config.uploadMode]
    }

    let ok = false
    try {
      uploadEngine.clearAllResiduals()
      if (adapter.watchUploadIdle) uploadEngine.cancelUploadIdle()

      for (let i = 0; i < plan.length; i++) {
        const mode = plan[i]
        const timeoutMs = i === 0 ? adapter.primaryTimeoutMs || 1300 : adapter.fallbackTimeoutMs || 650

        if (mode === 'paste') {
          try {
            editor.focus({ preventScroll: true })
          } catch {}
          await nextFrame()
        }

        const watcher = uploadEngine.waitForAttachment(scope, fileName, timeStem, timeoutMs, editor)
        let res
        if (mode === 'paste') res = uploadEngine.dispatchPasteEvent(editor, text, fileName)
        else if (mode === 'drop') res = uploadEngine.dispatchDropEvent(dropTarget || editor, text, fileName)
        else res = uploadEngine.dispatchNativeFileInput(text, fileName, scope)

        if (!res.ok) {
          watcher.cancel()
          continue
        }

        const attached = await watcher.promise
        if (attached) {
          uploadEngine.scheduleRelease(res.release, releaseDelayFor(mode))
          preferredStrategy = mode
          if (config.lastStrategy !== mode) {
            config.lastStrategy = mode
            saveConfig()
          }
          ok = true
          if (adapter.watchUploadIdle) {
            uploadEngine.watchUploadIdle(scope, fileName, (name) => {
              notify(t('uploadComplete', { name }), 'info', 1500)
            })
          }
          break
        }
        res.release()
      }

      if (ok) {
        notify(`${t('attached')}: ${fileName}`, 'info', 2000)
        if (typeof onSuccess === 'function') onSuccess(fileName)
      } else {
        notify(t('uploadFailed'), 'error', 3000)
        if (typeof onFail === 'function') onFail()
      }
      return ok
    } finally {
      busy = false
      setBtnBusy(false)
    }
  }

  async function triggerActivePasteAsFile(customName = '', onSuccess = null, onFail = null) {
    let text
    try {
      text = await readClipboardActive()
    } catch {
      notify(IS_FIREFOX ? t('clipDeniedFx') : t('clipDenied'), 'error', 3600)
      return false
    }
    if (!text || !text.trim()) {
      notify(t('emptyClip'), 'warn', 2000)
      return false
    }
    return await attachTextAsFile(text, { customName, onSuccess, onFail })
  }

  function buildSidePanel() {
    host = h('div', {
      id: adapter.hostId,
      style: {
        position: 'fixed',
        zIndex: '2147483646',
        top: '0',
        left: '0',
        width: '0',
        height: '0'
      }
    })

    const shadow = host.attachShadow({ mode: 'open' })
    hostShadow = shadow
    injectShadowStyles(shadow, buildPasteCss(adapter.themeKey))
    liveRegion = createLiveRegionManager(shadow)

    toggleBtn = h('button', {
      type: 'button',
      className: 'txt-dock-tab',
      text: t('sideTabText'),
      title: t('sideTabTitle'),
      'aria-label': t('sideTabAria'),
      dataset: { edge: config.btnEdge }
    })

    const panelTitleSpan = h('span', { id: 'txt-panel-title', text: t(adapter.panelTitleKey) })
    const versionSmall = h('small', {
      text: adapter.versionLabel,
      style: { fontWeight: 'normal', fontSize: '11px' }
    })
    const titleText = h(
      'span',
      {
        style: { fontSize: '14px', fontWeight: '600', display: 'inline-flex', alignItems: 'center', gap: '6px' }
      },
      [panelTitleSpan, versionSmall]
    )

    const closeBtn = h('button', {
      type: 'button',
      text: '×',
      title: t('closeBtnTitle'),
      'aria-label': t('closeBtnAria'),
      style: {
        background: 'transparent',
        border: 'none',
        fontSize: '20px',
        lineHeight: '1',
        cursor: 'pointer',
        minWidth: '28px',
        minHeight: '28px',
        padding: '2px 6px',
        borderRadius: '4px',
        color: 'inherit'
      }
    })

    const headerRow = h(
      'div',
      {
        title: t('panelHeaderTitle'),
        tabindex: '0',
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '10px',
          cursor: 'grab',
          userSelect: 'none',
          touchAction: 'none',
          borderRadius: '6px'
        }
      },
      [titleText, closeBtn]
    )

    const fileNameInput = h('input', {
      type: 'text',
      'aria-label': t('fileNameLabel'),
      placeholder: t('fileNamePlaceholder'),
      style: {
        flex: '1',
        minWidth: '0',
        padding: '6px 10px',
        fontSize: '12px',
        borderRadius: '6px',
        border: '1px solid #768096'
      }
    })

    const extSelect = h(
      'select',
      {
        title: t('extSelectTitle'),
        'aria-label': t('extSelectLabel'),
        style: {
          padding: '6px 8px',
          fontSize: '12px',
          borderRadius: '6px',
          border: '1px solid #768096',
          cursor: 'pointer'
        }
      },
      SUPPORTED_EXTS.map((ext) => h('option', { value: ext, text: ext }))
    )
    extSelect.value = config.ext

    const nameRow = h('div', { style: { display: 'flex', gap: '6px', marginBottom: '8px' } }, [
      fileNameInput,
      extSelect
    ])

    const textArea = h('textarea', {
      'aria-label': t('textareaLabel'),
      placeholder: t('textareaPlaceholder'),
      style: {
        width: '100%',
        height: '155px',
        padding: '10px',
        fontSize: '13px',
        lineHeight: '1.5',
        borderRadius: '8px',
        resize: 'vertical',
        border: '1px solid #768096',
        boxSizing: 'border-box'
      }
    })

    const metaCount = h('span', { text: t('metaEmpty') })
    const clearBtn = h('button', {
      type: 'button',
      text: t('clearBtn'),
      style: {
        background: 'transparent',
        border: 'none',
        cursor: 'pointer',
        fontSize: '12px',
        textDecoration: 'underline',
        padding: '2px 4px',
        minHeight: '24px',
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

    const modeMeta = adapter.modeMeta || [
      { id: 'auto', labelKey: 'modeAuto', tipKey: 'modeAutoTip' },
      { id: 'paste', labelKey: 'modePaste', tipKey: 'modePasteTip' },
      { id: 'drop', labelKey: 'modeDrop', tipKey: 'modeDropTip' }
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
        className: 'txt-seg-btn',
        text: t(m.labelKey),
        title: t(m.tipKey),
        dataset: { mode: m.id, labelKey: m.labelKey, tipKey: m.tipKey }
      })
      segContainer.appendChild(b)
      return b
    })
    const modeSegGroup = setupSegmentedGroup(segContainer, modeBtns, t('modeGroupAria'))
    const modeLabelSpan = h('span', { text: t('modeLabel') })

    const modeRow = h(
      'div',
      {
        style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }
      },
      [modeLabelSpan, segContainer]
    )

    const langSegContainer = h('div', {
      style: {
        display: 'flex',
        padding: '2px',
        borderRadius: '6px',
        gap: '2px'
      }
    })
    const langBtns = VALID_LANGS.map((code) => {
      const labelKey = code === 'auto' ? 'langAuto' : code === 'en' ? 'langEn' : 'langZh'
      const btn = h('button', {
        type: 'button',
        className: 'txt-seg-btn',
        text: t(labelKey),
        dataset: { lang: code, labelKey },
        onClick: () => {
          if (config.lang === code) return
          config.lang = code
          saveConfig()
          applyLocaleUI()
        }
      })
      langSegContainer.appendChild(btn)
      return btn
    })
    const langSegGroup = setupSegmentedGroup(langSegContainer, langBtns, t('langGroupAria'))
    const langLabelSpan = h('span', { text: t('langLabel') })
    const langRow = h(
      'div',
      {
        style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }
      },
      [langLabelSpan, langSegContainer]
    )

    let panelManuallyDragged = false

    const placementBar = createPlacementBar({
      prefix: 'txt',
      getEdge: () => config.btnEdge,
      getPct: () => config.btnPosPct,
      onSelectEdge: (edge) => {
        config.btnEdge = edge
        panelManuallyDragged = false
        applyDockTabPosition(toggleBtn, config.btnEdge, config.btnPosPct)
        if (panel.style.display !== 'none') positionPanel()
        saveConfig()
        placementBar.syncState()
        applyTheme()
        liveRegion.announcePolite(
          t('dockMovedAnnouncement', {
            edge: t(`edge${edge.charAt(0).toUpperCase() + edge.slice(1)}`),
            pct: Math.round(config.btnPosPct)
          })
        )
      },
      onStepPct: (delta) => {
        config.btnPosPct = clampPct(config.btnPosPct + delta, config.btnPosPct)
        panelManuallyDragged = false
        applyDockTabPosition(toggleBtn, config.btnEdge, config.btnPosPct)
        if (panel.style.display !== 'none') positionPanel()
        saveConfig()
        placementBar.syncState()
        liveRegion.announcePolite(
          t('dockMovedAnnouncement', {
            edge: t(`edge${config.btnEdge.charAt(0).toUpperCase() + config.btnEdge.slice(1)}`),
            pct: Math.round(config.btnPosPct)
          })
        )
      },
      onResetPanel: () => {
        panelManuallyDragged = false
        positionPanel()
        liveRegion.announcePolite(t('panelResetAnnouncement'))
      },
      t
    })

    let isAdvancedOpen = false
    const advancedLabelSpan = h('span', { text: t('advancedToggle') })
    const advancedArrow = h('span', { text: '▸', 'aria-hidden': 'true', style: { fontSize: '11px' } })
    const advancedToggleBtn = h(
      'button',
      {
        type: 'button',
        title: t('advancedToggleTitle'),
        'aria-expanded': 'false',
        'aria-controls': 'txt-advanced-box',
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          width: '100%',
          background: 'transparent',
          border: 'none',
          padding: '6px 0 0',
          minHeight: '26px',
          cursor: 'pointer',
          fontSize: '11.5px',
          color: 'inherit'
        }
      },
      [advancedLabelSpan, advancedArrow]
    )

    const advancedBox = h(
      'div',
      {
        id: 'txt-advanced-box',
        style: {
          display: 'none',
          flexDirection: 'column',
          gap: '8px',
          paddingTop: '6px'
        }
      },
      [modeRow, langRow, placementBar.containerEl]
    )

    advancedToggleBtn.addEventListener('click', () => {
      isAdvancedOpen = !isAdvancedOpen
      advancedBox.style.display = isAdvancedOpen ? 'flex' : 'none'
      advancedArrow.textContent = isAdvancedOpen ? '▾' : '▸'
      advancedToggleBtn.setAttribute('aria-expanded', String(isAdvancedOpen))
      requestAnimationFrame(() => positionPanel())
    })

    const autoCheckbox = h('input', { type: 'checkbox', checked: config.autoIntercept })
    const autoLabelSpan = h('span', { text: t('autoInterceptLabel') })
    const autoLabel = h(
      'label',
      {
        style: { display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', userSelect: 'none' }
      },
      [autoCheckbox, autoLabelSpan]
    )

    const thresholdInput = h('input', {
      type: 'number',
      min: String(MIN_AUTO_THRESHOLD),
      max: String(MAX_AUTO_THRESHOLD),
      step: '500',
      value: String(config.threshold),
      'aria-label': t('thresholdAria'),
      style: {
        width: '62px',
        padding: '2px 6px',
        fontSize: '12px',
        borderRadius: '4px',
        textAlign: 'center',
        border: '1px solid #768096'
      }
    })
    const thresholdPrefixSpan = h('span', { text: t('thresholdPrefix') })
    const thresholdSuffixSpan = h('span', { text: t('thresholdSuffix') })
    const thresholdWrap = h(
      'span',
      {
        style: { display: 'inline-flex', alignItems: 'center', gap: '4px' }
      },
      [thresholdPrefixSpan, thresholdInput, thresholdSuffixSpan]
    )

    const autoRow = h(
      'div',
      {
        title: t('autoInterceptTitle'),
        style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }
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
      text: t('clipBtn'),
      title: t('clipBtnTitle'),
      style: {
        flex: '1',
        padding: '8px 10px',
        fontSize: '12px',
        fontWeight: '500',
        borderRadius: '6px',
        cursor: 'pointer',
        border: '1px solid #768096'
      }
    })

    const dropBtn = h('button', {
      type: 'button',
      text: t('submitBtnPaste'),
      title: t('submitBtnTitle'),
      style: {
        flex: '1.4',
        padding: '8px 12px',
        fontSize: '13px',
        fontWeight: '600',
        color: palette.accentOnFill,
        backgroundColor: palette.accentFill,
        border: 'none',
        borderRadius: '6px',
        cursor: 'pointer'
      }
    })

    const btnGroup = h('div', { style: { display: 'flex', gap: '8px' } }, [clipBtn, dropBtn])
    const statusDiv = h('div', {
      role: 'status',
      'aria-live': 'polite',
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
      [headerRow, nameRow, textArea, metaBar, settingBox, btnGroup, statusDiv]
    )

    const dialogCtrl = createDialogController({
      panelEl: panel,
      fallbackTriggerEl: toggleBtn,
      titleId: 'txt-panel-title'
    })

    dockBtn = h('button', {
      id: adapter.buttonId,
      type: 'button',
      className: 'txt-composer-dock-btn hidden',
      text: t(adapter.dockLabelKey),
      title: t('dockTooltip')
    })
    dockBtn.addEventListener('pointerdown', (e) => e.preventDefault())
    dockBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      triggerActivePasteAsFile()
    })

    shadow.appendChild(dockBtn)
    shadow.appendChild(toggleBtn)
    shadow.appendChild(panel)

    let lastAppliedDark = null
    let lastStatusError = false

    function applyTheme() {
      const dark = isPageDark(adapter.themeExtraSelectors || ['main'])
      lastAppliedDark = dark
      host.dataset.theme = dark ? 'dark' : 'light'
      const th = dark ? palette.dark : palette.light

      panel.style.backgroundColor = th.bgPanel
      panel.style.color = th.textMain
      panel.style.border = `1px solid ${th.borderCol}`
      panel.style.colorScheme = dark ? 'dark' : 'light'

      versionSmall.style.color = th.textMuted
      closeBtn.style.color = th.textMuted
      metaBar.style.color = th.textMuted

      for (const el of [fileNameInput, extSelect, thresholdInput]) {
        el.style.backgroundColor = th.bgInput
        el.style.color = th.textMain
        el.style.border = `1px solid ${th.borderIn}`
        el.style.colorScheme = dark ? 'dark' : 'light'
      }

      textArea.style.backgroundColor = th.bgPanel
      textArea.style.color = th.textMain
      textArea.style.border = `1px solid ${th.borderIn}`
      textArea.style.colorScheme = dark ? 'dark' : 'light'

      settingBox.style.backgroundColor = th.bgSubtle
      settingBox.style.color = th.textMain
      advancedToggleBtn.style.color = th.textMuted
      advancedToggleBtn.style.borderTop = `1px solid ${th.borderCol}`

      for (const container of [segContainer, langSegContainer, placementBar.controlsEl]) {
        container.style.backgroundColor = th.segBg
        container.style.borderRadius = '6px'
        container.style.padding = '2px'
      }

      clipBtn.style.backgroundColor = th.bgSubtle
      clipBtn.style.color = th.textMain
      clipBtn.style.border = `1px solid ${th.borderIn}`

      for (const btn of modeBtns) {
        const active = btn.dataset.mode === config.uploadMode
        btn.style.backgroundColor = active ? th.segActive : 'transparent'
        btn.style.color = active ? th.textMain : th.textMuted
        btn.style.boxShadow = active ? '0 1px 3px rgba(0,0,0,0.16)' : 'none'
      }

      for (const btn of langBtns) {
        const active = btn.dataset.lang === config.lang
        btn.style.backgroundColor = active ? th.segActive : 'transparent'
        btn.style.color = active ? th.textMain : th.textMuted
        btn.style.boxShadow = active ? '0 1px 3px rgba(0,0,0,0.16)' : 'none'
      }

      for (const btn of placementBar.allButtons) {
        const active = btn.dataset.edge && btn.dataset.edge === config.btnEdge
        btn.style.backgroundColor = active ? th.segActive : 'transparent'
        btn.style.color = active ? th.textMain : th.textMuted
        btn.style.boxShadow = active ? '0 1px 3px rgba(0,0,0,0.16)' : 'none'
      }

      if (statusDiv.textContent) {
        statusDiv.style.color = lastStatusError ? th.errorFg : th.accentFg
      }
    }

    function updateModeUI() {
      dropBtn.textContent = config.uploadMode === 'drop' ? t('submitBtnDrop') : t('submitBtnPaste')
      modeSegGroup.syncPressed(config.uploadMode)
      langSegGroup.syncPressed(config.lang, (btn) => btn.dataset.lang)
      placementBar.syncState()
      applyTheme()
    }

    function setStatus(msg, isError = false) {
      lastStatusError = Boolean(isError)
      const dark = isPageDark(adapter.themeExtraSelectors || ['main'])
      const th = dark ? palette.dark : palette.light
      statusDiv.style.color = isError ? th.errorFg : th.accentFg
      statusDiv.setAttribute('role', isError ? 'alert' : 'status')
      statusDiv.setAttribute('aria-live', isError ? 'assertive' : 'polite')
      statusDiv.textContent = msg
      if (msg) {
        if (isError) liveRegion.announceAssertive(msg)
        else liveRegion.announcePolite(msg)
      }
    }

    let metaDebounceTimer = null
    function computeMetaNow() {
      const val = textArea.value
      if (!val) {
        metaCount.textContent = t('metaEmpty')
        return
      }
      const lines = countLinesFast(val)
      metaCount.textContent = t('metaStats', {
        chars: val.length.toLocaleString(),
        lines,
        size: formatBytes(val)
      })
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

    function positionPanel(marginPx = 14) {
      positionPanelNearDock(panel, {
        edge: config.btnEdge,
        pct: config.btnPosPct,
        manuallyDragged: panelManuallyDragged,
        marginPx,
        defaultWidth: 390,
        defaultHeight: 360
      })
    }

    function openPanel(triggerEl = null) {
      clearAutoClose()
      dialogCtrl.recordTrigger(triggerEl)
      panelManuallyDragged = false
      applyTheme()
      setStatus('')
      panel.style.display = 'block'
      toggleBtn.style.display = 'none'
      positionPanel()
      textArea.focus({ preventScroll: true })
    }

    function closePanel(skipFocusRestore = false) {
      clearAutoClose()
      const wasOpen = panel.style.display !== 'none'
      panel.style.display = 'none'
      toggleBtn.style.display = 'block'
      applyDockTabPosition(toggleBtn, config.btnEdge, config.btnPosPct)
      if (wasOpen) dialogCtrl.restoreFocus(skipFocusRestore)
    }

    function applyLocaleUI() {
      panelTitleSpan.textContent = t(adapter.panelTitleKey)
      headerRow.title = t('panelHeaderTitle')
      toggleBtn.textContent = t('sideTabText')
      toggleBtn.title = t('sideTabTitle')
      toggleBtn.setAttribute('aria-label', t('sideTabAria'))
      closeBtn.title = t('closeBtnTitle')
      closeBtn.setAttribute('aria-label', t('closeBtnAria'))
      fileNameInput.placeholder = t('fileNamePlaceholder')
      fileNameInput.setAttribute('aria-label', t('fileNameLabel'))
      extSelect.title = t('extSelectTitle')
      extSelect.setAttribute('aria-label', t('extSelectLabel'))
      textArea.placeholder = t('textareaPlaceholder')
      textArea.setAttribute('aria-label', t('textareaLabel'))
      clearBtn.textContent = t('clearBtn')
      modeLabelSpan.textContent = t('modeLabel')
      modeSegGroup.setAriaLabel(t('modeGroupAria'))
      for (const btn of modeBtns) {
        btn.textContent = t(btn.dataset.labelKey)
        btn.title = t(btn.dataset.tipKey)
      }
      langLabelSpan.textContent = t('langLabel')
      langSegGroup.setAriaLabel(t('langGroupAria'))
      for (const btn of langBtns) {
        btn.textContent = t(btn.dataset.labelKey)
      }
      advancedLabelSpan.textContent = t('advancedToggle')
      advancedToggleBtn.title = t('advancedToggleTitle')
      autoLabelSpan.textContent = t('autoInterceptLabel')
      autoRow.title = t('autoInterceptTitle')
      thresholdPrefixSpan.textContent = t('thresholdPrefix')
      thresholdSuffixSpan.textContent = t('thresholdSuffix')
      thresholdInput.setAttribute('aria-label', t('thresholdAria'))
      clipBtn.textContent = t('clipBtn')
      clipBtn.title = t('clipBtnTitle')
      dropBtn.title = t('submitBtnTitle')
      dockBtn.textContent = t(adapter.dockLabelKey)
      dockBtn.title = t('dockTooltip')
      placementBar.updateLocale()
      computeMetaNow()
      updateModeUI()
      requestAnimationFrame(() => {
        syncComposerDock()
        dispatchDockSyncEvent(adapter.dockSyncEvent)
      })
    }

    const mountParent = document.body || document.documentElement
    if (mountParent) mountParent.appendChild(host)
    applyLocaleUI()
    applyDockTabPosition(toggleBtn, config.btnEdge, config.btnPosPct)

    window.addEventListener('resize', () => {
      requestAnimationFrame(() => {
        applyDockTabPosition(toggleBtn, config.btnEdge, config.btnPosPct)
        if (panel.style.display !== 'none') positionPanel()
      })
    })
    for (const evtName of ['paste', 'keydown', 'keyup', 'input']) {
      panel.addEventListener(evtName, (e) => e.stopPropagation(), false)
    }

    for (const btn of modeBtns) {
      btn.addEventListener('click', () => {
        config.uploadMode = btn.dataset.mode
        if (config.uploadMode !== 'auto') {
          preferredStrategy = config.uploadMode
          config.lastStrategy = config.uploadMode
        }
        updateModeUI()
        saveConfig()
      })
    }

    attachEdgeDockDrag(toggleBtn, {
      thresholdPx: 4,
      getPct: () => config.btnPosPct,
      onSnap: (nextEdge, nextPct) => {
        config.btnEdge = nextEdge
        config.btnPosPct = nextPct
        applyDockTabPosition(toggleBtn, nextEdge, nextPct)
        saveConfig()
        placementBar.syncState()
        applyTheme()
      }
    })

    attachTabKeyboardNudge(toggleBtn, {
      getState: () => ({ edge: config.btnEdge, pct: config.btnPosPct }),
      setState: (nextEdge, nextPct) => {
        config.btnEdge = nextEdge
        config.btnPosPct = nextPct
        applyDockTabPosition(toggleBtn, nextEdge, nextPct)
        saveConfig()
        placementBar.syncState()
        applyTheme()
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

    attachPanelDrag(headerRow, panel, {
      ignoreSelector: 'button, input, textarea, select, a, label',
      marginPx: 14,
      thresholdPx: 5,
      onDragStart: () => {
        panelManuallyDragged = true
      }
    })

    attachPanelKeyboardNudge(headerRow, panel, {
      marginPx: 14,
      onMoved: (x, y) => {
        panelManuallyDragged = true
        liveRegion.announcePolite(t('panelMovedAnnouncement', { x, y }))
      }
    })

    toggleBtn.addEventListener('click', (e) => {
      e.preventDefault()
      const until = Number(toggleBtn.dataset.bcSuppressUntil || 0)
      if (until && performance.now() < until) return
      openPanel(toggleBtn)
    })

    closeBtn.addEventListener('click', () => closePanel())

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
        setStatus(t('manualEmpty'), true)
        return
      }
      await attachTextAsFile(content, {
        customName: fileNameInput.value,
        onSuccess: (finalName) => {
          setStatus(t('manualSuccess', { name: finalName }))
          textArea.value = ''
          fileNameInput.value = ''
          computeMetaNow()
          clearAutoClose()
          autoCloseTimer = setTimeout(() => closePanel(true), 550)
        },
        onFail: () => {
          setStatus(t('manualFail'), true)
        }
      })
    }

    dropBtn.addEventListener('click', handleManualSubmit)

    clipBtn.addEventListener('click', () => {
      triggerActivePasteAsFile(
        fileNameInput.value,
        (finalName) => {
          setStatus(t('clipSuccess', { name: finalName }))
          fileNameInput.value = ''
          clearAutoClose()
          autoCloseTimer = setTimeout(() => closePanel(true), 550)
        },
        () => {
          setStatus(t('clipFail'), true)
        }
      )
    })

    panel.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault()
        handleManualSubmit()
      }
    })

    const themeWatcher = createThemeWatcher(() => {
      const nextDark = isPageDark(adapter.themeExtraSelectors || ['main'])
      if (lastAppliedDark !== null && nextDark === lastAppliedDark) return
      applyTheme()
    })
    themeWatcher.start()

    return {
      openPanel,
      closePanel,
      isPanelOpen: () => panel.style.display !== 'none',
      startThemeWatch: () => themeWatcher.start(),
      stopThemeWatch: () => themeWatcher.stop(),
      refreshTheme: () => applyTheme()
    }
  }

  let dockSyncRafId = 0
  let lastDockKey = ''
  let missingEditorSince = 0
  const boxWatcher = createComposerBoxWatcher(adapter.shellSelectors, () => scheduleDockSync())

  function hideDockBtn() {
    if (!dockBtn) return
    if (!dockBtn.classList.contains('hidden')) dockBtn.classList.add('hidden')
    lastDockKey = 'hidden'
  }

  function syncComposerDock() {
    const mountParent = document.body || document.documentElement
    if (host && mountParent && !host.isConnected) mountParent.appendChild(host)
    if (!dockBtn) return 'none'

    const editor = adapter.findEditor()
    const box = editor ? adapter.findComposerBox(editor) : null
    if (!editor || !box) {
      boxWatcher.watch(null)
      const now = performance.now()
      if (!missingEditorSince) missingEditorSince = now
      if (now - missingEditorSince >= 1500) hideDockBtn()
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
    const btnW = dockBtn.offsetWidth || Math.round(dockBtn.getBoundingClientRect().width) || 96
    const btnH = dockBtn.offsetHeight || Math.round(dockBtn.getBoundingClientRect().height) || 26

    const bcHost = document.getElementById(adapter.blockClipHostId)
    const bcWidth = Number(bcHost?.dataset?.bcDockWidth || 0)

    const { x, y } = adapter.computeDockCoords({ box, rect, vw, vh, btnW, btnH, bcWidth })
    const key = `${x},${y},${btnW}`

    if (dockBtn.classList.contains('hidden')) dockBtn.classList.remove('hidden')
    if (key !== lastDockKey) {
      dockBtn.style.transform = `translate3d(${x}px, ${y}px, 0)`
      lastDockKey = key
    }
    return 'docked'
  }

  function scheduleDockSync() {
    if (dockSyncRafId || document.hidden) return
    dockSyncRafId = requestAnimationFrame(() => {
      dockSyncRafId = 0
      syncComposerDock()
    })
  }

  function boot() {
    if (document.getElementById(adapter.hostId)) return
    const ui = buildSidePanel()

    let domObs = null
    let domObsStopTimer = 0
    const stopDomWatch = () => {
      if (domObsStopTimer) {
        clearTimeout(domObsStopTimer)
        domObsStopTimer = 0
      }
      if (domObs) domObs.disconnect()
    }
    const startDomWatch = (windowMs = 6000) => {
      if (document.hidden) return
      if (!domObs) domObs = new MutationObserver(() => scheduleDockSync())
      try {
        domObs.observe(document.body || document.documentElement, { childList: true, subtree: true })
      } catch {}
      if (domObsStopTimer) clearTimeout(domObsStopTimer)
      domObsStopTimer = setTimeout(stopDomWatch, windowMs)
    }

    window.addEventListener(
      'keydown',
      (e) => {
        if (e.repeat) return
        const key = (e.key || '').toLowerCase()
        const code = e.code || ''
        if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (code === 'KeyT' || key === 't')) {
          e.preventDefault()
          e.stopPropagation()
          if (ui.isPanelOpen()) ui.closePanel()
          else ui.openPanel()
          return
        }
        if (e.key === 'Escape' && ui.isPanelOpen()) {
          if (e.isComposing || e.key === 'Process') return
          e.preventDefault()
          e.stopPropagation()
          ui.closePanel()
          return
        }
        const primaryMod = IS_MAC ? e.metaKey || e.ctrlKey : e.ctrlKey
        if (
          ((primaryMod && e.shiftKey && !e.altKey) || (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey)) &&
          (code === 'KeyV' || key === 'v')
        ) {
          const active = deepActiveElement()
          if (host && active && host.contains(active)) return
          e.preventDefault()
          e.stopPropagation()
          triggerActivePasteAsFile()
        }
      },
      true
    )

    window.addEventListener(
      'paste',
      (e) => {
        if (uploadEngine.isDispatchingSynthetic() || !e.isTrusted) return
        if (!config.autoIntercept) return
        if (host && isNode(e.target) && (e.target === host || host.contains(e.target))) return

        const editor = adapter.findEditor()
        if (!editor) return
        const target = e.target
        if (!isNode(target) || (target !== editor && !editor.contains(target))) return

        const cd = e.clipboardData
        if (!cd) return
        const text = cd.getData('text/plain')
        if (!text || text.length < config.threshold) return

        // Yield to BlockClip when BlockClip auto-intercept is active and content is BlockClip format
        if (isBlockClipAutoInterceptActive(adapter.blockClipHostId) && estimateBlockClipForChat(text).match) {
          return
        }

        e.preventDefault()
        e.stopImmediatePropagation()
        attachTextAsFile(text)
      },
      true
    )

    window.addEventListener('resize', scheduleDockSync)
    window.addEventListener('scroll', scheduleDockSync, true)
    window.addEventListener('focusin', scheduleDockSync, true)
    window.addEventListener('popstate', () => {
      startDomWatch(8000)
      scheduleDockSync()
    })
    window.addEventListener('hashchange', () => {
      startDomWatch(8000)
      scheduleDockSync()
    })
    window.addEventListener(adapter.dockSyncEvent, scheduleDockSync)
    document.addEventListener(
      'click',
      (e) => {
        if (host && isNode(e.target) && (e.target === host || host.contains(e.target))) return
        startDomWatch(3500)
        scheduleDockSync()
      },
      true
    )
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        stopDomWatch()
        ui.stopThemeWatch()
      } else {
        ui.startThemeWatch()
        ui.refreshTheme()
        startDomWatch(4000)
        scheduleDockSync()
      }
    })

    startDomWatch(8000)
    syncComposerDock()
    setTimeout(syncComposerDock, 600)
    setTimeout(syncComposerDock, 1800)
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true })
  } else {
    boot()
  }
}
