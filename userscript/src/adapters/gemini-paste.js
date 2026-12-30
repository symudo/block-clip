/**
 * Platform adapter for Paste-as-File on Gemini & AI Studio.
 */

import {
  computeGeminiDockCoords,
  findGeminiComposerBox,
  findGeminiDropTarget,
  findGeminiEditor,
  findGeminiUploadScope
} from './gemini-site.js'

const GEMINI_PASTE_PREVIEW_SEL = [
  'uploader-file-preview',
  'file-preview',
  '[data-test-id*="file-preview"]',
  '[data-test-id*="attachment"]',
  'ms-prompt-media',
  'ms-file-chip',
  'ms-media-chip',
  'ms-chunk-media'
].join(', ')

const GEMINI_PASTE_PROGRESS_SEL = '[role="progressbar"], mat-progress-bar, mat-progress-spinner, mat-spinner'

export function createGeminiPasteAdapter() {
  return {
    hostId: 'gemini-txt-helper-host',
    buttonId: 'gemini-paste-as-file-btn',
    blockClipHostId: 'blockclip-to-zip-root',
    blockClipBtnId: 'blockclip-paste-as-zip-btn',
    storageKey: 'gemini_aistudio_txt_helper_config_v8',
    dockSyncEvent: 'blockclip-gemini-dock-sync',
    themeKey: 'gemini',
    themeExtraSelectors: ['main', 'chat-app', 'ms-app'],
    versionLabel: 'v8.3.12',
    dockLabelKey: 'dockLabelGemini',
    panelTitleKey: 'panelTitleGemini',
    noEditorKey: 'noEditorGemini',
    modes: ['paste', 'drop', 'auto'],
    baseStrategies: ['paste', 'drop'],
    defaultLastStrategy: 'paste',
    primaryTimeoutMs: 1300,
    fallbackTimeoutMs: 650,
    watchUploadIdle: false,
    shellSelectors: 'main, chat-app, ms-app, [data-testid="vega-shell"], .chunk-editor-main',
    previewSel: GEMINI_PASTE_PREVIEW_SEL,
    progressSel: GEMINI_PASTE_PROGRESS_SEL,
    modeMeta: [
      { id: 'paste', labelKey: 'modePaste', tipKey: 'modePasteTip' },
      { id: 'drop', labelKey: 'modeDrop', tipKey: 'modeDropTip' },
      { id: 'auto', labelKey: 'modeAuto', tipKey: 'modeAutoTip' }
    ],
    findEditor: findGeminiEditor,
    findComposerBox: findGeminiComposerBox,
    findUploadScope: findGeminiUploadScope,
    findDropTarget: findGeminiDropTarget,
    computeDockCoords: ({ box, rect, vw, vh, btnW, btnH, bcWidth }) =>
      computeGeminiDockCoords({
        box,
        rect,
        vw,
        vh,
        btnW,
        btnH,
        leftOffset: bcWidth > 0 ? bcWidth + 6 : 0
      })
  }
}
