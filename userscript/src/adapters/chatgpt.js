import { isVisibleOnce, lastVisible } from '../shared/dom.js'

const CHATGPT_EDITOR_SELECTORS = [
  'div.ProseMirror[contenteditable="true"]',
  'div#prompt-textarea.ProseMirror[contenteditable="true"]',
  '#prompt-textarea[contenteditable="true"]',
  '#prompt-textarea',
  'textarea#prompt-textarea',
  'textarea#mobile-composer-prompt',
  'form div[contenteditable="true"][role="textbox"]',
  'div[contenteditable="true"][role="textbox"]',
  'form textarea[data-id="root"]',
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

export function createChatGptAdapter() {
  const site = {
    defaultStrategy: 'paste',
    strategyOrder: ['input', 'paste', 'drop'],
    findEditor: () => {
      const active = document.activeElement
      if (
        active?.matches &&
        CHATGPT_EDITOR_SELECTORS.some((s) => active.matches(s)) &&
        isVisibleOnce(active) &&
        !active.closest?.(EXCLUDE_EDITOR_SEL) &&
        !active.disabled &&
        !active.readOnly
      ) {
        return active
      }
      return lastVisible(CHATGPT_EDITOR_SELECTORS, EXCLUDE_EDITOR_SEL)
    },
    findComposerBox: (editorArg = null) => {
      const editor = editorArg || site.findEditor()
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
    findDropTarget: (editor) => composerScopeOf(editor) || editor?.closest('form') || editor,
    findUploadScope: (editor) => {
      if (!editor) return document.body
      const explicit =
        composerScopeOf(editor) ||
        document.querySelector('#composer-background') ||
        editor.closest('[data-testid="composer"]')
      if (explicit) return explicit
      let el = editor
      for (let i = 0; i < 5 && el.parentElement; i++) {
        if (el.parentElement === document.body || el.parentElement.tagName === 'MAIN') break
        el = el.parentElement
      }
      return el || document.body
    }
  }

  return {
    platform: 'chatgpt',
    isGemini: false,
    isAiStudio: false,
    tagLabel: 'ChatGPT',
    ids: {
      zipHostId: 'blockclip-to-zip-chatgpt-root',
      zipInlineBtnId: 'blockclip-chatgpt-paste-as-zip-btn',
      pasteHostId: 'chatgpt-txt-helper-host',
      pasteInlineBtnId: 'chatgpt-paste-as-file-btn',
      dockSyncEvent: 'blockclip-chatgpt-dock-sync'
    },
    site,
    shellSelectors: 'main, aside, nav',
    parentDepth: 6,
    uploaderHintSelector:
      'form[data-type="unified-composer"], form, main, [class*="upload" i], [data-testid*="upload" i], [data-testid*="composer" i]',
    themeOptions: {
      rootFirst: true,
      fallbackSelector: 'main',
      checkLightToken: true
    },
    themeAttributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-oled'],
    zipAttachmentSignals: {
      chipSelector: [
        '[data-testid*="attachment" i]',
        '[data-testid*="file-tile" i]',
        '[data-testid*="composer-attachment" i]'
      ].join(', '),
      removeBtnSelector: [
        'button[aria-label*="Remove" i]',
        'button[aria-label*="Delete" i]',
        'button[aria-label*="移除"]',
        'button[aria-label*="删除"]',
        'button[data-testid*="remove" i]'
      ].join(', '),
      actionAreaExcludeSelector: '[data-testid="composer-footer-actions"], [data-testid="composer-trailing-actions"]',
      nonAttachmentBtnSelector:
        '#composer-submit-button, #composer-plus-btn, [data-testid="send-button"], [data-testid="composer-speech-button"], [data-testid="composer-plus-btn"], [type="submit"]',
      editableExcludeSelector:
        '#prompt-textarea, textarea, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'
    },
    pastePreviewSelector: [
      '[data-testid="composer-attachment"]',
      '[data-testid*="attachment"]',
      'div[class*="file-attachment"]',
      'div[class*="attachment-item"]'
    ].join(','),
    pasteProgressSelector: [
      '[role="progressbar"]',
      '[data-testid*="progress"]',
      '[data-testid*="uploading"]',
      'svg.animate-spin'
    ].join(','),
    computeZipDockPosition: ({ rect, vw, vh, btnW, btnH }) => {
      const rawX = rect.right - 4 - btnW
      let rawY = rect.top - btnH - 6
      if (rawY < 8) rawY = rect.bottom + 6
      const x = Math.round(Math.min(Math.max(8, rawX), Math.max(8, vw - btnW - 8)))
      const y = Math.round(Math.min(Math.max(8, rawY), Math.max(8, vh - btnH - 8)))
      return { x, y, key: `${x},${y},${btnW}` }
    },
    computePasteDockPosition: ({ rect, vw, vh, btnW, btnH }) => {
      const bcHost = document.getElementById('blockclip-to-zip-chatgpt-root')
      const bcWidth = bcHost ? Number(bcHost.dataset.bcDockWidth) || 0 : 0
      const rightOffset = bcWidth > 0 ? 4 + bcWidth + 6 : 4
      const rawX = rect.right - rightOffset - btnW
      let rawY = rect.top - btnH - 6
      if (rawY < 8) rawY = rect.bottom + 6
      const x = Math.round(Math.min(Math.max(8, rawX), Math.max(8, vw - btnW - 8)))
      const y = Math.round(Math.min(Math.max(8, rawY), Math.max(8, vh - btnH - 8)))
      return { x, y, key: `${x},${y},${btnW},${bcWidth}` }
    }
  }
}
