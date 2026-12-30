/**
 * Platform adapter for Paste-as-File on ChatGPT.
 */

import {
  computeChatGptDockCoords,
  findChatGptComposerBox,
  findChatGptDropTarget,
  findChatGptEditor,
  findChatGptUploadScope
} from './chatgpt-site.js'

const CHATGPT_PASTE_PREVIEW_SEL = [
  '[data-testid="composer-attachment"]',
  '[data-testid*="attachment"]',
  'div[class*="file-attachment"]',
  'div[class*="attachment-item"]'
].join(', ')

const CHATGPT_PASTE_PROGRESS_SEL = [
  '[role="progressbar"]',
  '[data-testid*="progress"]',
  '[data-testid*="uploading"]',
  'svg.animate-spin'
].join(', ')

export function createChatGptPasteAdapter() {
  return {
    hostId: 'chatgpt-txt-helper-host',
    buttonId: 'chatgpt-paste-as-file-btn',
    blockClipHostId: 'blockclip-to-zip-chatgpt-root',
    blockClipBtnId: 'blockclip-chatgpt-paste-as-zip-btn',
    storageKey: 'chatgpt_txt_helper_config_v1',
    dockSyncEvent: 'blockclip-chatgpt-dock-sync',
    themeKey: 'chatgpt',
    themeExtraSelectors: ['main'],
    versionLabel: 'v1.2.6',
    dockLabelKey: 'dockLabelChatgpt',
    panelTitleKey: 'panelTitleChatgpt',
    noEditorKey: 'noEditorChatgpt',
    modes: ['paste', 'drop', 'input', 'auto'],
    baseStrategies: ['input', 'paste', 'drop'],
    defaultLastStrategy: 'input',
    primaryTimeoutMs: 1400,
    fallbackTimeoutMs: 700,
    watchUploadIdle: true,
    shellSelectors: 'main, aside, nav',
    previewSel: CHATGPT_PASTE_PREVIEW_SEL,
    progressSel: CHATGPT_PASTE_PROGRESS_SEL,
    modeMeta: [
      { id: 'paste', labelKey: 'modePaste', tipKey: 'modePasteTip' },
      { id: 'drop', labelKey: 'modeDrop', tipKey: 'modeDropTip' },
      { id: 'input', labelKey: 'modeInput', tipKey: 'modeInputTip' },
      { id: 'auto', labelKey: 'modeAuto', tipKey: 'modeAutoTip' }
    ],
    findEditor: findChatGptEditor,
    findComposerBox: findChatGptComposerBox,
    findUploadScope: findChatGptUploadScope,
    findDropTarget: findChatGptDropTarget,
    computeDockCoords: ({ rect, vw, vh, btnW, btnH, bcWidth }) =>
      computeChatGptDockCoords({
        rect,
        vw,
        vh,
        btnW,
        btnH,
        rightOffset: bcWidth > 0 ? 4 + bcWidth + 6 : 4
      })
  }
}
