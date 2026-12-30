import { looksLikeBlockClipText } from '../shared/blockclip-detect.js'
import { readClipboardActive } from '../shared/clipboard.js'
import { applyDockTabPosition, createComposerDockController, positionPanelNearDock } from '../shared/dock.js'
import { clipboardHasFile, deepActiveElement, h, isEditableElement, isEventFromHost } from '../shared/dom.js'
import { formatBytes, IS_FIREFOX, IS_MAC, isElement, isNode, nextFrame, noop, utf8ByteLength } from '../shared/env.js'
import { boot, createRouteLifecycle } from '../shared/lifecycle.js'
import { isPageDark } from '../shared/theme.js'
import { createResidualManager } from '../shared/transfer.js'
import { clampPct, createPasteConfigStore, EXTS, MAX_AUTO_THRESHOLD, MIN_AUTO_THRESHOLD, STRATEGIES } from './config.js'
import { countLinesFast, createFileNameGenerator } from './filename.js'
import { dispatchDropText, dispatchFileInputText, dispatchPasteText, waitForAttachment } from './uploader.js'

export function runPasteAsFileApp(options) {
  const {
    hostId,
    buttonId,
    blockClipHostId,
    blockClipBtnId,
    dockSyncEvent,
    storageKey,
    accent,
    dockZIndex = 2147483643,
    panelTitle,
    panelVersion,
    defaultConfig,
    validModes,
    modeMeta,
    strategyOrder = STRATEGIES,
    primaryTimeoutMs = 1300,
    fallbackTimeoutMs = 650,
    singleModeVerifyMs = 1200,
    inputReleaseDelayMs = 800,
    otherReleaseDelayMs = 250,
    sweepMs = 800,
    missingEditorGraceMs = 350,
    observerThrottleMs = 180,
    observerWindowMs = 4000,
    site,
    previewSelector,
    progressSelector,
    useGlobalObserver = false,
    useNameToken = false,
    useFileInputScoring = false,
    fileInputEvents = ['input', 'change'],
    enableUploadIdleWatch = false,
    stripHashInTitle = false,
    autoRowTooltip,
    darkPalette = { panel: '#1e1f22', subtle: '#2b2d31', input: '#2b2d31', segBg: '#141517' },
    themeOptions = {},
    themeAttributeFilter = ['class', 'data-theme', 'data-color-scheme'],
    shellSelectors = 'main, chat-app, ms-app, [data-testid="vega-shell"], .chunk-editor-main',
    parentDepth = 4,
    computeDockPosition,
    texts
  } = options

  if (window.top !== window.self) return
  if (document.getElementById(hostId)) return

  const configStore = createPasteConfigStore({ storageKey, defaultConfig, validModes })
  const config = configStore.loadConfig()
  const saveConfig = () => configStore.saveConfig(config)
  const makeFileName = createFileNameGenerator({ stripHashInTitle })

  let preferredStrategy = config.uploadMode === 'auto' ? config.lastStrategy : config.uploadMode
  let ffTipShown = false
  let busy = false
  let isDispatchingSynthetic = false

  const residuals = createResidualManager()

  // 上传进度跟踪（ChatGPT 启用）
  let uploadIdleTimer = null
  function cancelUploadIdle() {
    if (uploadIdleTimer) {
      clearTimeout(uploadIdleTimer)
      uploadIdleTimer = null
    }
  }

  function watchUploadIdle(scope, fileName) {
    if (!enableUploadIdleWatch) return
    cancelUploadIdle()
    if (!scope || !scope.isConnected) return
    const started = performance.now()
    const hasProgress = () => {
      if (!scope.isConnected) return false
      try {
        return Boolean(scope.querySelector(progressSelector))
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

  let host = null
  let hostShadow = null
  let dockBtn = null
  let activeToast = null
  let activeToastTimer = null
  let panelApi = null

  function notify(msg, type = 'info', duration = 2200) {
    if (activeToastTimer) {
      clearTimeout(activeToastTimer)
      activeToastTimer = null
    }
    if (activeToast) {
      activeToast.remove()
      activeToast = null
    }
    const toast = h('div', {
      text: msg,
      style: {
        position: 'fixed',
        bottom: '24px',
        left: '50%',
        transform: 'translateX(-50%)',
        maxWidth: '86vw',
        backgroundColor: type === 'error' ? '#c5221f' : accent,
        color: '#ffffff',
        padding: '8px 16px',
        borderRadius: '8px',
        fontSize: '13px',
        fontWeight: '500',
        zIndex: '2147483647',
        boxShadow: '0 4px 12px rgba(0,0,0,0.28)',
        pointerEvents: 'none',
        transition: 'opacity 0.2s ease',
        fontFamily: 'system-ui, -apple-system, sans-serif'
      }
    })
    const container = hostShadow || document.body || document.documentElement
    if (!container) return
    container.appendChild(toast)
    activeToast = toast
    activeToastTimer = setTimeout(() => {
      toast.style.opacity = '0'
      setTimeout(() => {
        if (activeToast === toast) activeToast = null
        toast.remove()
      }, 220)
    }, duration)
  }

  function acquireLock() {
    if (busy) {
      notify(texts.busy, 'info', 1400)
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
    return mode === 'input' ? inputReleaseDelayMs : otherReleaseDelayMs
  }

  async function attachTextAsFile(text, attachOpts = {}) {
    const {
      editorOverride = null,
      customName = '',
      ext = config.ext,
      silent = false,
      onSuccess = null,
      onFail = null,
      lockHeld = false
    } = attachOpts

    if (!lockHeld && !acquireLock()) return false
    busy = true
    setBtnBusy(true)

    const failure = () => {
      notify(texts.failed, 'error', 2800)
      if (typeof onFail === 'function') onFail()
      return false
    }

    try {
      const editor = editorOverride || site.findEditor()
      if (!editor) {
        notify(texts.noEditor, 'error')
        if (typeof onFail === 'function') onFail()
        return false
      }
      if (!text || !text.trim()) {
        notify(texts.empty, 'error')
        if (typeof onFail === 'function') onFail()
        return false
      }

      if (document.activeElement !== editor) {
        try {
          editor.focus({ preventScroll: true })
        } catch {
          editor.focus?.()
        }
        await nextFrame()
      }

      const { fileName, timeStem } = makeFileName(text, customName, ext, { smartName: config.smartName })
      const scope = site.findUploadScope(editor)

      const success = (prefix) => {
        if (!silent) {
          const msg = prefix ? `${prefix} ${texts.attached}：${fileName}` : `${texts.attached}：${fileName}`
          notify(msg)
        }
        if (typeof onSuccess === 'function') onSuccess(fileName)
        if (!silent) watchUploadIdle(scope, fileName)
        return true
      }

      const runStrategy = async (name, timeout) => {
        const waiter = waitForAttachment({
          scope,
          fileName,
          timeStem,
          timeoutMs: timeout,
          editor,
          host,
          dockBtn,
          buttonId,
          blockClipHostId,
          blockClipBtnId,
          previewSelector,
          progressSelector,
          useGlobalObserver,
          useNameToken
        })
        let result = { ok: false, release: noop }
        if (name === 'input') {
          result = dispatchFileInputText(text, fileName, scope, {
            residuals,
            useScoring: useFileInputScoring,
            events: fileInputEvents
          })
        } else if (name === 'paste') {
          result = dispatchPasteText(editor, text, fileName, {
            residuals,
            onBeforeDispatch: () => {
              isDispatchingSynthetic = true
            },
            onAfterDispatch: () => {
              isDispatchingSynthetic = false
            }
          })
        } else {
          result = dispatchDropText(site.findDropTarget(editor), text, fileName, { residuals })
        }

        if (!result.ok) {
          waiter.cancel()
          return false
        }

        residuals.scheduleRelease(result.release, releaseDelayFor(name))
        return await waiter.promise
      }

      if (config.uploadMode !== 'auto') {
        const mode = config.uploadMode
        const ok = await runStrategy(mode, singleModeVerifyMs)
        if (!ok) return failure()
        const prefix = mode === 'drop' ? '🖱️' : mode === 'input' ? '📎' : '⚡'
        return success(prefix)
      }

      const order = [preferredStrategy, ...strategyOrder.filter((k) => k !== preferredStrategy)]
      for (let i = 0; i < order.length; i++) {
        const name = order[i]
        const timeout = i === 0 ? primaryTimeoutMs : fallbackTimeoutMs
        if (await runStrategy(name, timeout)) {
          preferredStrategy = name
          if (config.lastStrategy !== name) {
            config.lastStrategy = name
            saveConfig()
          }
          const prefix = enableUploadIdleWatch ? (name === 'drop' ? '🖱️' : name === 'input' ? '📎' : '⚡') : ''
          return success(prefix)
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
    if (!acquireLock()) return
    const editor = site.findEditor()
    if (!editor) {
      busy = false
      notify(texts.noEditor, 'error')
      return
    }
    setBtnBusy(true)

    let text
    try {
      const result = await readClipboardActive({ detectSlowPrompt: IS_FIREFOX && !ffTipShown })
      text = result.text
      if (result.slowPrompt && IS_FIREFOX && !ffTipShown) {
        ffTipShown = true
        notify(texts.ffTip, 'info', 4200)
      }
    } catch {
      busy = false
      setBtnBusy(false)
      notify(texts.denied, 'error', 3600)
      return
    }

    await attachTextAsFile(text, { editorOverride: editor, customName, onSuccess, onFail, lockHeld: true })
  }

  function detectDark() {
    return isPageDark(themeOptions)
  }

  function createFloatingPanel() {
    host = h('div', {
      id: hostId,
      style: { position: 'fixed', zIndex: '2147483645', top: '0', left: '0' }
    })
    const mountParent = document.body || document.documentElement
    if (!mountParent) return null
    mountParent.appendChild(host)
    const shadow = host.attachShadow({ mode: 'open' })
    hostShadow = shadow

    const cssText = [
      '* { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }',
      'button { transition: opacity 0.15s ease, background-color 0.15s ease; }',
      'button:hover { opacity: 0.92; }',
      `.txt-dock-tab { position: fixed; margin: 0; background: ${accent}; color: #ffffff; border: 1px solid rgba(255,255,255,0.24); font-size: 11px; font-weight: 700; letter-spacing: 1px; line-height: 1; cursor: grab; user-select: none; touch-action: none; opacity: 0.72; box-shadow: 0 2px 10px rgba(0,0,0,0.24); transition: transform 0.14s ease, opacity 0.14s ease, border-radius 0.14s ease; }`,
      '.txt-dock-tab:hover, .txt-dock-tab:focus-visible { opacity: 1; outline: none; }',
      '.txt-dock-tab[data-edge="right"] { writing-mode: vertical-rl; padding: 7px 4px; border-right: none; border-radius: 6px 0 0 6px; transform: translate(calc(100% - 7px), -50%); }',
      '.txt-dock-tab[data-edge="right"]:hover, .txt-dock-tab[data-edge="right"]:focus-visible { transform: translate(0, -50%); }',
      '.txt-dock-tab[data-edge="left"] { writing-mode: vertical-rl; padding: 7px 4px; border-left: none; border-radius: 0 6px 6px 0; transform: translate(calc(-100% + 7px), -50%); }',
      '.txt-dock-tab[data-edge="left"]:hover, .txt-dock-tab[data-edge="left"]:focus-visible { transform: translate(0, -50%); }',
      '.txt-dock-tab[data-edge="top"] { writing-mode: horizontal-tb; padding: 4px 8px; border-top: none; border-radius: 0 0 6px 6px; transform: translate(-50%, calc(-100% + 7px)); }',
      '.txt-dock-tab[data-edge="top"]:hover, .txt-dock-tab[data-edge="top"]:focus-visible { transform: translate(-50%, 0); }',
      '.txt-dock-tab[data-edge="bottom"] { writing-mode: horizontal-tb; padding: 4px 8px; border-bottom: none; border-radius: 6px 6px 0 0; transform: translate(-50%, calc(100% - 7px)); }',
      '.txt-dock-tab[data-edge="bottom"]:hover, .txt-dock-tab[data-edge="bottom"]:focus-visible { transform: translate(-50%, 0); }',
      '.txt-dock-tab.dragging { cursor: grabbing; opacity: 1; transition: none; border: 1px solid rgba(255,255,255,0.34); border-radius: 6px; transform: translate(-50%, -50%) !important; }',
      `.txt-composer-dock-btn { position: fixed; top: 0; left: 0; margin: 0; display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 10px; border-radius: 999px; background: rgba(38, 38, 42, 0.86); color: #f4f4f5; border: 1px solid rgba(255, 255, 255, 0.16); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); font-size: 12px; font-weight: 500; line-height: 1; white-space: nowrap; cursor: pointer; user-select: none; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22); z-index: ${dockZIndex}; opacity: 0.92; transition: opacity 0.14s ease, background-color 0.14s ease, border-color 0.14s ease, visibility 0.14s ease; }`,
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
      const styleEl = document.createElement('style')
      styleEl.textContent = cssText
      shadow.appendChild(styleEl)
    }

    dockBtn = h('button', {
      id: buttonId,
      type: 'button',
      className: 'txt-composer-dock-btn hidden',
      text: texts.label,
      title: texts.tooltip,
      'aria-label': texts.tooltip
    })
    dockBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      triggerActivePasteAsFile()
    })
    shadow.appendChild(dockBtn)

    const toggleBtn = h('button', {
      type: 'button',
      className: 'txt-dock-tab',
      text: 'TXT',
      title: '单击打开转文件面板 (Alt+T) | 拖动可吸附四边任意位置',
      'aria-label': '打开转文件助手面板'
    })

    const panel = h('div', {
      style: {
        position: 'fixed',
        width: '360px',
        maxWidth: 'calc(100vw - 24px)',
        borderRadius: '12px',
        boxShadow: '0 8px 32px rgba(0,0,0,0.32)',
        display: 'none',
        flexDirection: 'column',
        overflow: 'hidden'
      }
    })

    const titleWrap = h(
      'span',
      {
        style: { fontSize: '14px', fontWeight: '600', display: 'inline-flex', alignItems: 'center', gap: '6px' }
      },
      [
        panelTitle,
        h('small', { text: panelVersion, style: { fontWeight: 'normal', fontSize: '11px', opacity: '0.7' } })
      ]
    )
    const closeBtn = h('button', {
      type: 'button',
      text: '✕',
      title: '关闭 (Esc)',
      style: {
        background: 'none',
        border: 'none',
        fontSize: '15px',
        cursor: 'pointer',
        padding: '0 4px',
        lineHeight: '1'
      }
    })
    const header = h(
      'div',
      {
        style: {
          padding: '12px 14px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderBottom: '1px solid transparent'
        }
      },
      [titleWrap, closeBtn]
    )

    const nameInput = h('input', {
      type: 'text',
      placeholder: '自定义文件名 (留空智能提取首行)',
      style: {
        flex: '1',
        minWidth: '0',
        padding: '7px 10px',
        fontSize: '13px',
        borderRadius: '6px',
        outline: 'none'
      }
    })
    const extSelect = h(
      'select',
      {
        title: '文件扩展名',
        style: {
          width: '76px',
          padding: '7px 4px',
          fontSize: '13px',
          borderRadius: '6px',
          outline: 'none',
          cursor: 'pointer'
        }
      },
      EXTS.map((ext) => h('option', { value: ext, text: ext }))
    )
    extSelect.value = config.ext

    const nameRow = h('div', { style: { display: 'flex', gap: '8px' } }, [nameInput, extSelect])

    const textarea = h('textarea', {
      placeholder: '在此粘贴长文本、代码、日志… (Ctrl+Enter 快捷提交)',
      style: {
        width: '100%',
        height: '148px',
        resize: 'vertical',
        padding: '10px',
        fontSize: '13px',
        lineHeight: '1.45',
        borderRadius: '6px',
        outline: 'none',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
      }
    })

    const statsText = h('span', { text: '0 字符 · 0 行 · 0 B' })
    const smartCheckbox = h('input', {
      type: 'checkbox',
      checked: config.smartName,
      style: { cursor: 'pointer', margin: '0' }
    })
    const smartLabel = h(
      'label',
      {
        title: '未填自定义文件名时，自动提取正文首行作为文件名',
        style: { display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: 'pointer', userSelect: 'none' }
      },
      [smartCheckbox, h('span', { text: '首行智能命名' })]
    )
    const metaRow = h(
      'div',
      {
        style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '11.5px' }
      },
      [statsText, smartLabel]
    )

    const segContainer = h('div', {
      style: { display: 'flex', borderRadius: '6px', padding: '2px', gap: '2px' }
    })
    const modeButtons = modeMeta.map((m) => {
      const btn = h('button', {
        type: 'button',
        text: m.label,
        title: m.tip,
        'data-mode': m.id,
        style: {
          flex: '1',
          padding: '5px 4px',
          fontSize: '11.5px',
          fontWeight: '500',
          border: 'none',
          borderRadius: '4px',
          cursor: 'pointer'
        }
      })
      segContainer.appendChild(btn)
      return btn
    })

    const autoCheckbox = h('input', {
      type: 'checkbox',
      checked: config.autoIntercept,
      style: { cursor: 'pointer', margin: '0' }
    })
    const autoLabel = h(
      'label',
      {
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          gap: '5px',
          cursor: 'pointer',
          userSelect: 'none',
          fontSize: '12px'
        }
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
        width: '66px',
        padding: '2px 5px',
        fontSize: '11.5px',
        borderRadius: '4px',
        outline: 'none',
        textAlign: 'center'
      }
    })
    const thresholdWrap = h(
      'span',
      {
        style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11.5px' }
      },
      ['>', thresholdInput, '字']
    )

    const autoRow = h(
      'div',
      {
        title: autoRowTooltip,
        style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' }
      },
      [autoLabel, thresholdWrap]
    )

    const settingsBox = h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          padding: '8px 10px',
          borderRadius: '8px'
        }
      },
      [segContainer, autoRow]
    )

    const clipBtn = h('button', {
      type: 'button',
      text: '读取剪贴板秒传',
      title: '快捷键: Ctrl+Shift+V / Alt+Shift+V',
      style: {
        flex: '1',
        padding: '8px 10px',
        fontSize: '12.5px',
        fontWeight: '600',
        borderRadius: '6px',
        cursor: 'pointer'
      }
    })

    const dropBtn = h('button', {
      type: 'button',
      text: enableUploadIdleWatch ? '转为文件放入输入框' : '转为文件粘贴入框',
      title: '快捷键: Ctrl + Enter',
      style: {
        flex: '1.4',
        padding: '8px 10px',
        fontSize: '13px',
        fontWeight: '600',
        color: '#ffffff',
        backgroundColor: accent,
        border: 'none',
        borderRadius: '6px',
        cursor: 'pointer'
      }
    })

    const clearBtn = h('button', {
      type: 'button',
      text: '清空',
      style: {
        padding: '8px 10px',
        fontSize: '12.5px',
        borderRadius: '6px',
        cursor: 'pointer'
      }
    })

    const btnRow = h('div', { style: { display: 'flex', gap: '8px' } }, [clipBtn, dropBtn, clearBtn])

    const statusDiv = h('div', {
      style: { fontSize: '12px', minHeight: '16px', lineHeight: '1.3' }
    })

    const body = h(
      'div',
      {
        style: { padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '10px' }
      },
      [nameRow, textarea, metaRow, settingsBox, btnRow, statusDiv]
    )

    panel.appendChild(header)
    panel.appendChild(body)
    shadow.appendChild(toggleBtn)
    shadow.appendChild(panel)

    let lastAppliedDark = null
    function applyTheme() {
      const dark = detectDark()
      lastAppliedDark = dark
      host.dataset.theme = dark ? 'dark' : 'light'
      const bgPanel = dark ? darkPalette.panel : '#ffffff'
      const bgSubtle = dark ? darkPalette.subtle : '#f4f4f5'
      const bgInput = dark ? darkPalette.input : '#fafafa'
      const textMain = dark ? '#f4f4f5' : '#18181b'
      const textMuted = dark ? '#a1a1aa' : '#71717a'
      const borderCol = dark ? '#3f3f46' : '#e4e4e7'
      const borderIn = dark ? '#52525b' : '#d4d4d8'
      const segBg = dark ? darkPalette.segBg : '#e4e4e7'
      const segActive = dark ? '#3f3f46' : '#ffffff'

      panel.style.backgroundColor = bgPanel
      panel.style.color = textMain
      panel.style.border = `1px solid ${borderCol}`
      panel.style.colorScheme = dark ? 'dark' : 'light'

      closeBtn.style.color = textMuted
      header.style.borderBottomColor = borderCol

      ;[nameInput, extSelect, textarea, thresholdInput].forEach((el) => {
        el.style.backgroundColor = bgInput
        el.style.color = textMain
        el.style.border = `1px solid ${borderIn}`
      })

      metaRow.style.color = textMuted
      settingsBox.style.backgroundColor = bgSubtle
      settingsBox.style.border = `1px solid ${borderCol}`
      segContainer.style.backgroundColor = segBg

      modeButtons.forEach((b) => {
        const active = b.dataset.mode === config.uploadMode
        b.style.backgroundColor = active ? segActive : 'transparent'
        b.style.color = active ? textMain : textMuted
        b.style.boxShadow = active ? '0 1px 3px rgba(0,0,0,0.18)' : 'none'
      })

      ;[clipBtn, clearBtn].forEach((b) => {
        b.style.backgroundColor = bgSubtle
        b.style.color = textMain
        b.style.border = `1px solid ${borderIn}`
      })
    }

    function updateModeUI() {
      dropBtn.textContent =
        config.uploadMode === 'drop'
          ? '转为文件拖入框内'
          : config.uploadMode === 'input'
            ? '写入文件框上传'
            : enableUploadIdleWatch
              ? '转为文件放入输入框'
              : '转为文件粘贴入框'
      applyTheme()
    }

    function setStatus(msg, isError = false) {
      statusDiv.style.color = isError ? '#ef4444' : accent
      statusDiv.textContent = msg
    }

    let statsRafId = 0
    function updateStats() {
      const val = textarea.value
      const chars = val.length
      const lines = countLinesFast(val)
      const bytes = utf8ByteLength(val)
      statsText.textContent = `${chars.toLocaleString()} 字符 · ${lines.toLocaleString()} 行 · ${formatBytes(bytes)}`
    }

    function scheduleStatsUpdate() {
      if (statsRafId) return
      statsRafId = requestAnimationFrame(() => {
        statsRafId = 0
        updateStats()
      })
    }

    let autoCloseTimer = null
    const clearAutoClose = () => {
      if (autoCloseTimer) {
        clearTimeout(autoCloseTimer)
        autoCloseTimer = null
      }
    }

    function syncDockTab() {
      applyDockTabPosition(toggleBtn, config.btnEdge, config.btnPosPct, 12)
    }

    function syncPanelPos() {
      positionPanelNearDock(panel, {
        edge: config.btnEdge,
        posPct: config.btnPosPct,
        marginPx: 14,
        defaultWidth: 360,
        defaultHeight: 410
      })
    }

    function isPanelOpen() {
      return panel.style.display !== 'none'
    }

    function openPanel() {
      clearAutoClose()
      applyTheme()
      panel.style.display = 'flex'
      syncPanelPos()
      updateStats()
      textarea.focus()
    }

    function closePanel() {
      clearAutoClose()
      panel.style.display = 'none'
    }

    let resizeRafId = 0
    window.addEventListener('resize', () => {
      if (resizeRafId) return
      resizeRafId = requestAnimationFrame(() => {
        resizeRafId = 0
        if (!toggleBtn.classList.contains('dragging')) syncDockTab()
        if (isPanelOpen()) syncPanelPos()
      })
    })

    ;['paste', 'keydown', 'keyup', 'input'].forEach((evtName) => {
      panel.addEventListener(evtName, (e) => e.stopPropagation(), false)
    })

    modeButtons.forEach((btn) => {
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

    let suppressClickUntil = 0
    toggleBtn.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return
      const pointerId = e.pointerId
      const rect = toggleBtn.getBoundingClientRect()
      const startX = e.clientX
      const startY = e.clientY
      const startCenterX = rect.left + rect.width / 2
      const startCenterY = rect.top + rect.height / 2
      let curCenterX = startCenterX
      let curCenterY = startCenterY
      let moved = false
      let finished = false
      try {
        toggleBtn.setPointerCapture(pointerId)
      } catch {}

      const onMove = (ev) => {
        if (ev.pointerId !== pointerId) return
        const dx = ev.clientX - startX
        const dy = ev.clientY - startY
        if (!moved && Math.hypot(dx, dy) > 6) {
          moved = true
          toggleBtn.classList.add('dragging')
          toggleBtn.style.right = 'auto'
          toggleBtn.style.bottom = 'auto'
        }
        if (moved) {
          const vw = window.innerWidth || document.documentElement.clientWidth || 1280
          const vh = window.innerHeight || document.documentElement.clientHeight || 800
          curCenterX = Math.min(vw - 12, Math.max(12, startCenterX + dx))
          curCenterY = Math.min(vh - 12, Math.max(12, startCenterY + dy))
          toggleBtn.style.left = `${Math.round(curCenterX)}px`
          toggleBtn.style.top = `${Math.round(curCenterY)}px`
        }
      }

      const finish = (ev) => {
        if (finished) return
        if (ev && ev.pointerId !== undefined && ev.pointerId !== pointerId) return
        finished = true
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', finish)
        window.removeEventListener('pointercancel', finish)
        window.removeEventListener('blur', finish)
        try {
          if (toggleBtn.hasPointerCapture?.(pointerId)) toggleBtn.releasePointerCapture(pointerId)
        } catch {}

        if (moved) {
          toggleBtn.classList.remove('dragging')
          suppressClickUntil = performance.now() + 260
          const vw = window.innerWidth || document.documentElement.clientWidth || 1280
          const vh = window.innerHeight || document.documentElement.clientHeight || 800
          const dists = [
            { edge: 'left', d: curCenterX },
            { edge: 'right', d: vw - curCenterX },
            { edge: 'top', d: curCenterY },
            { edge: 'bottom', d: vh - curCenterY }
          ]
          dists.sort((a, b) => a.d - b.d)
          const nearest = dists[0].edge
          config.btnEdge = nearest
          config.btnPosPct =
            nearest === 'left' || nearest === 'right'
              ? clampPct((curCenterY / vh) * 100, defaultConfig.btnPosPct)
              : clampPct((curCenterX / vw) * 100, defaultConfig.btnPosPct)
          syncDockTab()
          if (isPanelOpen()) syncPanelPos()
          saveConfig()
        }
      }

      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', finish)
      window.addEventListener('pointercancel', finish)
      window.addEventListener('blur', finish)
    })

    toggleBtn.addEventListener('click', (e) => {
      e.preventDefault()
      if (performance.now() < suppressClickUntil) {
        suppressClickUntil = 0
        return
      }
      isPanelOpen() ? closePanel() : openPanel()
    })

    closeBtn.addEventListener('click', closePanel)
    textarea.addEventListener('input', scheduleStatsUpdate)

    extSelect.addEventListener('change', () => {
      config.ext = extSelect.value
      saveConfig()
    })

    smartCheckbox.addEventListener('change', () => {
      config.smartName = smartCheckbox.checked
      saveConfig()
    })

    autoCheckbox.addEventListener('change', () => {
      config.autoIntercept = autoCheckbox.checked
      saveConfig()
    })

    thresholdInput.addEventListener('change', () => {
      const val = parseInt(thresholdInput.value, 10)
      config.threshold =
        Number.isFinite(val) && val >= MIN_AUTO_THRESHOLD ? Math.min(MAX_AUTO_THRESHOLD, val) : defaultConfig.threshold
      thresholdInput.value = String(config.threshold)
      saveConfig()
    })

    clearBtn.addEventListener('click', () => {
      textarea.value = ''
      nameInput.value = ''
      setStatus('')
      updateStats()
      textarea.focus()
    })

    dropBtn.addEventListener('click', async () => {
      const content = textarea.value
      if (!content.trim()) {
        setStatus('请先粘贴或输入内容。', true)
        return
      }
      setStatus('正在转为文件并上传…')
      await attachTextAsFile(content, {
        customName: nameInput.value,
        ext: extSelect.value,
        onSuccess: (fn) => {
          setStatus(`✅ 已作为附件放入：${fn}`)
          clearAutoClose()
          autoCloseTimer = setTimeout(() => {
            autoCloseTimer = null
            textarea.value = ''
            nameInput.value = ''
            setStatus('')
            updateStats()
            closePanel()
          }, 550)
        },
        onFail: () => setStatus('投递失败，请尝试切换上方的投递模式。', true)
      })
    })

    clipBtn.addEventListener('click', () => {
      setStatus('正在读取剪贴板…')
      triggerActivePasteAsFile(
        nameInput.value,
        (fn) => setStatus(`✅ 剪贴板已秒传：${fn}`),
        () => setStatus('投递失败，请切换投递模式重试。', true)
      )
    })

    panel.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault()
        dropBtn.click()
      }
    })

    let themeObserver = null
    let themeWatching = false
    const refreshTheme = () => {
      if (lastAppliedDark !== null && detectDark() === lastAppliedDark) return
      applyTheme()
    }

    const startThemeWatch = () => {
      if (themeWatching) return
      if (!themeObserver) themeObserver = new MutationObserver(refreshTheme)
      themeWatching = true
      try {
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: themeAttributeFilter
        })
        if (document.body) {
          themeObserver.observe(document.body, {
            attributes: true,
            attributeFilter: themeAttributeFilter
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
    updateModeUI()
    syncDockTab()

    return {
      openPanel,
      closePanel,
      isPanelOpen,
      refreshTheme,
      startThemeWatch,
      stopThemeWatch
    }
  }

  const dockController = createComposerDockController({
    getHost: () => host,
    getDockBtn: () => dockBtn,
    findEditor: () => site.findEditor(),
    findComposerBox: (editor) => site.findComposerBox(editor),
    computeDockPosition: (args) => {
      const bcHost = document.getElementById(blockClipHostId)
      const bcWidth = bcHost ? Number(bcHost.dataset.bcDockWidth) || 0 : 0
      return computeDockPosition({ ...args, bcWidth })
    },
    shellSelectors,
    parentDepth,
    missingEditorGraceMs
  })

  function init() {
    try {
      panelApi = createFloatingPanel()
    } catch (err) {
      console.error('[PasteAsFile] 面板初始化失败:', err)
    }

    const lifecycle = createRouteLifecycle({
      dock: dockController,
      isEventFromHost: (e) => isEventFromHost(e, host),
      sweepMs,
      observerThrottleMs,
      observerWindowMs,
      onHrefChange: () => cancelUploadIdle(),
      onPageHide: () => {
        cancelUploadIdle()
        residuals.clearAllResiduals()
        panelApi?.stopThemeWatch?.()
      },
      onBeforeUnload: () => {
        cancelUploadIdle()
        residuals.clearAllResiduals()
        panelApi?.stopThemeWatch?.()
      },
      onWake: () => {
        if (!busy) residuals.clearAllResiduals()
        panelApi?.startThemeWatch?.()
        panelApi?.refreshTheme?.()
      },
      onSleep: () => {
        panelApi?.stopThemeWatch?.()
      }
    })

    window.addEventListener(dockSyncEvent, () => dockController.scheduleDockSync())
    lifecycle.bindLifecycleEvents()
    lifecycle.startSweep()
    lifecycle.onRouteOrWake(observerWindowMs, true)

    // 快捷键与原生 Paste 拦截通道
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

    function isBlockClipAutoInterceptActive() {
      const bcHost = document.getElementById(blockClipHostId)
      return Boolean(bcHost && bcHost.dataset.bcAutoIntercept === '1')
    }

    window.addEventListener(
      'paste',
      (e) => {
        if (isDispatchingSynthetic) return
        if (isEventFromHost(e, host)) return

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

        if (!config.autoIntercept || !e.isTrusted) return
        const cd = e.clipboardData
        if (!cd) return

        const text = cd.getData('text/plain')
        if (!text || text.length < config.threshold) return

        if (isBlockClipAutoInterceptActive() && looksLikeBlockClipText(text)) return

        const editor = site.findEditor()
        if (!editor) return
        const target = e.target
        const active = document.activeElement
        const inEditor =
          target === editor ||
          active === editor ||
          (isNode(active) && editor.contains(active)) ||
          (isNode(target) && editor.contains(target))
        if (!inEditor) return

        if (busy) return

        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()

        attachTextAsFile(text, { editorOverride: editor })
      },
      true
    )

    window.addEventListener(
      'keydown',
      (e) => {
        if (e.repeat) return
        if (e.isComposing || e.keyCode === 229) return

        if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyT') {
          if (!panelApi) return
          e.preventDefault()
          e.stopPropagation()
          panelApi.isPanelOpen() ? panelApi.closePanel() : panelApi.openPanel()
          return
        }

        if (e.key === 'Escape' && panelApi && panelApi.isPanelOpen()) {
          const active = deepActiveElement()
          if (isElement(active) && active.tagName === 'SELECT') return
          e.preventDefault()
          panelApi.closePanel()
          return
        }

        if (isEventFromHost(e, host)) return

        const isV = (e.key && e.key.toLowerCase() === 'v') || e.code === 'KeyV'
        if (!isV) return

        const isTriggerCombo = IS_MAC
          ? (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey
          : e.ctrlKey && !e.metaKey && e.shiftKey && !e.altKey
        const isAltTrigger = e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey
        if (!isTriggerCombo && !isAltTrigger) return

        const editor = site.findEditor()
        const active = document.activeElement
        const target = e.target

        if (isTriggerCombo) {
          const activeOutsideEditor =
            active &&
            isEditableElement(active) &&
            editor &&
            active !== editor &&
            !editor.contains(active) &&
            active !== document.body
          if (activeOutsideEditor) return

          if (IS_MAC) {
            e.preventDefault()
            e.stopPropagation()
            triggerActivePasteAsFile()
            return
          }

          if (editor && (target === editor || active === editor || (isNode(active) && editor.contains(active)))) {
            disarmNativePaste()
            nativePasteArmedUntil = performance.now() + 450
            nativePasteFallbackTimer = setTimeout(() => {
              if (performance.now() < nativePasteArmedUntil) {
                disarmNativePaste()
                swallowUntil = performance.now() + 500
                triggerActivePasteAsFile()
              }
            }, 120)
            return
          }

          e.preventDefault()
          e.stopPropagation()
          triggerActivePasteAsFile()
          return
        }

        if (isAltTrigger) {
          e.preventDefault()
          e.stopPropagation()
          triggerActivePasteAsFile()
        }
      },
      true
    )
  }

  boot(init)
}
