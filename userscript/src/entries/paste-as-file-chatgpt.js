import { createChatGptAdapter } from '../adapters/chatgpt.js'
import { runPasteAsFileApp } from '../paste/app.js'
import { IS_FIREFOX } from '../shared/env.js'

const adapter = createChatGptAdapter()

runPasteAsFileApp({
  hostId: adapter.ids.pasteHostId,
  buttonId: adapter.ids.pasteInlineBtnId,
  blockClipHostId: adapter.ids.zipHostId,
  blockClipBtnId: adapter.ids.zipInlineBtnId,
  dockSyncEvent: adapter.ids.dockSyncEvent,
  storageKey: 'chatgpt_txt_helper_config_v1',
  accent: '#10a37f',
  dockZIndex: 2147483644,
  panelTitle: 'ChatGPT 转文件助手',
  panelVersion: 'v1.2.5',
  defaultConfig: {
    uploadMode: 'auto',
    lastStrategy: 'input',
    autoIntercept: true,
    threshold: 4000,
    smartName: true,
    ext: '.txt',
    btnEdge: 'right',
    btnPosPct: 42
  },
  validModes: ['paste', 'drop', 'input', 'auto'],
  modeMeta: [
    { id: 'paste', label: '⚡ 粘贴', tip: '向 ProseMirror 编辑器派发带 File 的 paste 事件，零遮罩闪烁' },
    { id: 'drop', label: '🖱️ 拖拽', tip: '向 composer 派发 dragenter/dragover/drop 事件' },
    { id: 'input', label: '📎 文件框', tip: '直接给 ChatGPT 隐藏的 input[type=file] 赋值并触发 change（最稳）' },
    { id: 'auto', label: '🔄 自动', tip: '自动检测挂载状态并依次尝试 文件框 → 粘贴 → 拖拽' }
  ],
  strategyOrder: ['input', 'paste', 'drop'],
  primaryTimeoutMs: 1400,
  fallbackTimeoutMs: 700,
  singleModeVerifyMs: 1200,
  inputReleaseDelayMs: 1500,
  otherReleaseDelayMs: 350,
  site: adapter.site,
  previewSelector: adapter.pastePreviewSelector,
  progressSelector: adapter.pasteProgressSelector,
  useGlobalObserver: true,
  useNameToken: true,
  useFileInputScoring: true,
  fileInputEvents: ['change'],
  enableUploadIdleWatch: true,
  stripHashInTitle: false,
  autoRowTooltip: '开启后，直接在 ChatGPT 输入框 Ctrl+V 粘贴超过指定字数时，将自动拦截并转为文件附件',
  darkPalette: { panel: '#212121', subtle: '#2f2f2f', input: '#2f2f2f', segBg: '#171717' },
  themeOptions: adapter.themeOptions,
  themeAttributeFilter: adapter.themeAttributeFilter,
  shellSelectors: adapter.shellSelectors,
  parentDepth: adapter.parentDepth,
  computeDockPosition: adapter.computePasteDockPosition,
  texts: {
    label: '📄 粘贴为文件',
    tooltip: '把剪贴板文本作为文件上传 (Ctrl+Shift+V / Alt+Shift+V | 打开面板: Alt+T)',
    noEditor: '未找到 ChatGPT 输入框，请先打开一个对话或新对话页面。',
    denied: IS_FIREFOX
      ? '剪贴板读取受阻：请按 Ctrl+Shift+V 免弹窗秒传，或在 about:config 开启 dom.events.testing.asyncClipboard'
      : '剪贴板访问被拒绝，请点击地址栏左侧图标允许本站访问剪贴板。',
    empty: '剪贴板为空，未检测到文本。',
    attached: '已转为文件附件',
    failed: '未检测到附件挂载，请在右侧【TXT 助手】面板切换投递模式后重试。',
    busy: '正在处理上一个附件，请稍候…',
    ffTip:
      'Firefox 提示：直接按 Ctrl+Shift+V 可免弹窗秒传；若想点按钮也免弹窗，请在 about:config 将 dom.events.testing.asyncClipboard 设为 true'
  }
})
