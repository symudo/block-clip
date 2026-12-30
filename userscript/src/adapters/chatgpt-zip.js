/**
 * Platform adapter for BlockClip to ZIP on ChatGPT.
 */

import {
  computeChatGptDockCoords,
  findChatGptComposerBox,
  findChatGptDropTarget,
  findChatGptEditor,
  findChatGptUploadScope
} from './chatgpt-site.js'

const ATTACHMENT_CHIP_SEL = [
  '[data-testid*="attachment" i]',
  '[data-testid*="file-tile" i]',
  '[data-testid*="composer-attachment" i]'
].join(', ')

const ATTACHMENT_REMOVE_BTN_SEL = [
  'button[aria-label*="Remove" i]',
  'button[aria-label*="Delete" i]',
  'button[aria-label*="移除"]',
  'button[aria-label*="删除"]',
  'button[data-testid*="remove" i]'
].join(', ')

const ACTION_AREA_EXCLUDE_SEL = '[data-testid="composer-footer-actions"], [data-testid="composer-trailing-actions"]'

const NON_ATTACHMENT_BTN_SEL =
  '#composer-submit-button, #composer-plus-btn, [data-testid="send-button"], [data-testid="composer-speech-button"], [data-testid="composer-plus-btn"], [type="submit"]'

const EDITABLE_EXCLUDE_SEL =
  '#prompt-textarea, textarea, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'

export function createChatGptZipAdapter() {
  return {
    hostId: 'blockclip-to-zip-chatgpt-root',
    inlineBtnId: 'blockclip-chatgpt-paste-as-zip-btn',
    txtHelperHostId: 'chatgpt-txt-helper-host',
    txtHelperBtnId: 'chatgpt-paste-as-file-btn',
    storageKey: 'blockclip_to_zip_chatgpt_prefs_v1',
    dockSyncEvent: 'blockclip-chatgpt-dock-sync',
    themeKey: 'chatgpt',
    themeExtraSelectors: ['main'],
    platformTag: 'ChatGPT',
    versionLabel: 'v1.1.6',
    panelWidthPx: 452,
    validUploadModes: ['auto', 'paste', 'input', 'drop'],
    baseStrategies: ['paste', 'input', 'drop'],
    defaultStrategy: 'paste',
    fallbackTimeoutMs: 900,
    showGeminiLimitHint: false,
    shellSelectors: 'main, aside, nav',
    attachmentChipSel: ATTACHMENT_CHIP_SEL,
    attachmentRemoveBtnSel: ATTACHMENT_REMOVE_BTN_SEL,
    actionAreaExcludeSel: ACTION_AREA_EXCLUDE_SEL,
    nonAttachmentBtnSel: NON_ATTACHMENT_BTN_SEL,
    editableExcludeSel: EDITABLE_EXCLUDE_SEL,
    deliveryModes: [
      { id: 'auto', labelKey: 'deliveryAuto', tipKey: 'deliveryAutoTip' },
      { id: 'paste', labelKey: 'deliveryPaste', tipKey: 'deliveryPasteTip' },
      { id: 'input', labelKey: 'deliveryInput', tipKey: 'deliveryInputTip' },
      { id: 'drop', labelKey: 'deliveryDrop', tipKey: 'deliveryDropTip' }
    ],
    findEditor: findChatGptEditor,
    findComposerBox: findChatGptComposerBox,
    findUploadScope: findChatGptUploadScope,
    findDropTarget: findChatGptDropTarget,
    computeDockCoords: ({ rect, vw, vh, btnW, btnH }) =>
      computeChatGptDockCoords({ rect, vw, vh, btnW, btnH, rightOffset: 4 })
  }
}
