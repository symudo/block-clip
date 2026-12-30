import { hasVisualCardBox, isVisibleOnce, lastVisible, resolveCompactComposerBox } from '../shared/dom.js'

const GEMINI_EDITOR_SELECTORS = [
  'div.ql-editor[role="textbox"]',
  'rich-textarea div[contenteditable="true"]',
  'div[contenteditable="true"][role="textbox"]'
]

const AISTUDIO_EDITOR_SELECTORS = [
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

export function createGeminiAdapter() {
  const isGemini = typeof location !== 'undefined' ? location.hostname.includes('gemini.google.com') : true
  const isAiStudio = !isGemini

  const geminiSite = {
    defaultStrategy: 'paste',
    strategyOrder: ['paste', 'drop', 'input'],
    findEditor: () => {
      const active = document.activeElement
      if (active && isVisibleOnce(active) && GEMINI_EDITOR_SELECTORS.some((s) => active.matches?.(s))) {
        return active
      }
      return lastVisible(GEMINI_EDITOR_SELECTORS)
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
        editor.closest('.input-area-container') ||
        editor.closest('form')
      if (explicit) return explicit
      let el = editor
      for (let i = 0; i < 5 && el.parentElement; i++) {
        if (el.parentElement === document.body || el.parentElement.tagName === 'MAIN') break
        el = el.parentElement
      }
      return el || document.body
    }
  }

  const aiStudioSite = {
    defaultStrategy: 'paste',
    strategyOrder: ['paste', 'drop', 'input'],
    findEditor: () => {
      const active = document.activeElement
      if (
        active &&
        isVisibleOnce(active) &&
        !active.closest('ms-system-instructions') &&
        AISTUDIO_EDITOR_SELECTORS.some((s) => active.matches?.(s))
      ) {
        return active
      }
      return lastVisible(AISTUDIO_EDITOR_SELECTORS, 'ms-system-instructions')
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

  const site = isGemini ? geminiSite : aiStudioSite

  return {
    platform: 'gemini',
    isGemini,
    isAiStudio,
    tagLabel: isAiStudio ? 'AI Studio' : 'Gemini',
    ids: {
      zipHostId: 'blockclip-to-zip-root',
      zipInlineBtnId: 'blockclip-paste-as-zip-btn',
      pasteHostId: 'gemini-txt-helper-host',
      pasteInlineBtnId: 'gemini-paste-as-file-btn',
      dockSyncEvent: 'blockclip-gemini-dock-sync'
    },
    site,
    shellSelectors: 'main, chat-app, ms-app, [data-testid="vega-shell"], .chunk-editor-main',
    parentDepth: 4,
    uploaderHintSelector:
      'input-container, .input-area-container, ms-prompt-box, ms-prompt-input-wrapper, ms-chunk-input, ms-chunk-editor, [class*="upload" i], [data-test-id*="upload" i]',
    themeOptions: {
      rootFirst: false,
      fallbackSelector: 'chat-app, ms-app, main',
      checkLightToken: false
    },
    themeAttributeFilter: ['class', 'data-theme', 'data-color-scheme'],
    zipPreviewSelector: [
      'uploader-file-preview',
      '[data-test-id*="file-preview"]',
      'ms-prompt-media',
      'ms-file-chip',
      'ms-media-chip',
      'ms-chunk-media'
    ].join(','),
    pastePreviewSelector: [
      'uploader-file-preview',
      'file-preview',
      '[data-test-id*="file-preview"]',
      '[data-test-id*="attachment"]',
      'ms-prompt-media',
      'ms-file-chip',
      'ms-media-chip',
      'ms-chunk-media'
    ].join(','),
    pasteProgressSelector: '[role="progressbar"], mat-progress-bar, mat-progress-spinner, mat-spinner',
    computeZipDockPosition: ({ box, rect, vw, vh, btnW, btnH }) => {
      const padLeft = isAiStudio && !hasVisualCardBox(box) ? parseFloat(getComputedStyle(box).paddingLeft) || 0 : 0
      const rawX = rect.left + padLeft
      const spaceBelow = vh - rect.bottom
      let rawY = spaceBelow >= btnH + 4 ? Math.min(rect.bottom + 8, vh - btnH - 4) : rect.top - btnH - 8
      if (rawY < 8) rawY = Math.min(rect.bottom + 6, vh - btnH - 4)
      const x = Math.round(Math.min(Math.max(8, rawX), Math.max(8, vw - btnW - 8)))
      const y = Math.round(Math.min(Math.max(8, rawY), Math.max(8, vh - btnH - 4)))
      return { x, y, key: `${x},${y},${btnW}` }
    },
    computePasteDockPosition: ({ box, rect, vw, vh, btnW, btnH }) => {
      const bcHost = document.getElementById('blockclip-to-zip-root')
      const bcWidth = bcHost ? Number(bcHost.dataset.bcDockWidth) || 0 : 0
      const leftOffset = bcWidth > 0 ? bcWidth + 6 : 0
      const padLeft = isAiStudio && !hasVisualCardBox(box) ? parseFloat(getComputedStyle(box).paddingLeft) || 0 : 0
      const rawX = rect.left + padLeft + leftOffset
      const spaceBelow = vh - rect.bottom
      let rawY = spaceBelow >= btnH + 4 ? Math.min(rect.bottom + 8, vh - btnH - 4) : rect.top - btnH - 8
      if (rawY < 8) rawY = Math.min(rect.bottom + 6, vh - btnH - 4)
      const x = Math.round(Math.min(Math.max(8, rawX), Math.max(8, vw - btnW - 8)))
      const y = Math.round(Math.min(Math.max(8, rawY), Math.max(8, vh - btnH - 4)))
      return { x, y, key: `${x},${y},${btnW},${bcWidth}` }
    }
  }
}
