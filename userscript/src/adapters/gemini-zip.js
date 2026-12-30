/**
 * Platform adapter for BlockClip to ZIP on Gemini & AI Studio.
 */

import {
  computeGeminiDockCoords,
  findGeminiComposerBox,
  findGeminiDropTarget,
  findGeminiEditor,
  findGeminiUploadScope,
  isGeminiHost
} from './gemini-site.js'

const GEMINI_PREVIEW_SEL = [
  'uploader-file-preview',
  '[data-test-id*="file-preview"]',
  'ms-prompt-media',
  'ms-file-chip',
  'ms-media-chip',
  'ms-chunk-media'
].join(', ')

export function createGeminiZipAdapter() {
  return {
    hostId: 'blockclip-to-zip-root',
    inlineBtnId: 'blockclip-paste-as-zip-btn',
    txtHelperHostId: 'gemini-txt-helper-host',
    txtHelperBtnId: 'gemini-paste-as-file-btn',
    storageKey: 'blockclip_to_zip_prefs_v3',
    dockSyncEvent: 'blockclip-gemini-dock-sync',
    themeKey: 'gemini',
    themeExtraSelectors: ['main', 'chat-app', 'ms-app'],
    platformTag: 'Gemini / AI Studio',
    versionLabel: 'v3.1.12',
    panelWidthPx: 445,
    validUploadModes: ['auto', 'paste', 'input'],
    baseStrategies: ['paste', 'input'],
    defaultStrategy: 'paste',
    fallbackTimeoutMs: 650,
    showGeminiLimitHint: isGeminiHost(),
    shellSelectors: 'main, chat-app, ms-app, [data-testid="vega-shell"], .chunk-editor-main',
    attachmentChipSel: GEMINI_PREVIEW_SEL,
    attachmentRemoveBtnSel: null,
    actionAreaExcludeSel: null,
    nonAttachmentBtnSel: null,
    editableExcludeSel: null,
    deliveryModes: [
      { id: 'auto', labelKey: 'deliveryAuto', tipKey: 'deliveryAutoTip' },
      { id: 'paste', labelKey: 'deliveryPaste', tipKey: 'deliveryPasteTip' },
      { id: 'input', labelKey: 'deliveryInput', tipKey: 'deliveryInputTip' }
    ],
    findEditor: findGeminiEditor,
    findComposerBox: findGeminiComposerBox,
    findUploadScope: findGeminiUploadScope,
    findDropTarget: findGeminiDropTarget,
    computeDockCoords: ({ box, rect, vw, vh, btnW, btnH }) =>
      computeGeminiDockCoords({ box, rect, vw, vh, btnW, btnH, leftOffset: 0 })
  }
}
