import { createChatGptAdapter } from '../adapters/chatgpt.js'
import { runBlockClipZipApp } from '../zip/app.js'

const adapter = createChatGptAdapter()

runBlockClipZipApp({
  adapter,
  version: '1.1.5',
  storageKey: 'blockclip_to_zip_chatgpt_prefs_v1',
  validUploadModes: ['auto', 'paste', 'input', 'drop'],
  baseStrategies: ['paste', 'input', 'drop'],
  defaultUploadMode: 'auto',
  fallbackTimeoutMs: 900,
  supportsDrop: true,
  resetInputValueFirst: true,
  useDeleteInputType: true,
  showGeminiLimitBanner: false,
  logPrefix: '[BlockClip-ChatGPT]',
  deliveryRowLabel: '附件投递模式 (ChatGPT)',
  deliveryMeta: [
    { id: 'auto', label: '🔄 自动兜底', tip: '自动检测 ChatGPT 附件挂载状态，依次尝试 粘贴 -> 原生上传 -> 拖放' },
    { id: 'paste', label: '⚡ 粘贴', tip: '直接向 ChatGPT 编辑器派发粘贴文件事件，无遮罩闪烁' },
    { id: 'input', label: '📂 原生上传', tip: '通过隐藏的文件选择框直接上传至 ChatGPT' },
    { id: 'drop', label: '🧲 拖放', tip: '向 ChatGPT 输入区派发文件拖放事件' }
  ],
  copy: {
    noEditorReason: '未找到 ChatGPT 输入框，请先打开或新建一个对话页面',
    inputStageLabel: 'ChatGPT 原生上传',
    pasteFailReason: '粘贴通道未检测到 ChatGPT 附件挂载，建议切换为「自动兜底」或「原生上传」',
    inputFailReason: '原生上传通道未检测到 ChatGPT 附件挂载，请切换投递模式或重试',
    dropFailReason: '拖放通道未检测到 ChatGPT 附件挂载，请切换投递模式或重试',
    allFailReason: '三种投递通道均未检测到 ChatGPT 附件挂载，请点击下载 ZIP 后手动拖入对话',
    injectBtnTitle: '将打包后的 ZIP 或单文件 Markdown 直接挂载到当前 ChatGPT 对话输入框',
    noEditorTitle: '未找到 ChatGPT 输入框',
    noEditorSub: '请先打开一个 ChatGPT 对话或新对话页面',
    dockBtnTitle:
      '一键读取剪贴板中的 BlockClip 代码，打包为 ZIP / 单文件 MD 并秒传至 ChatGPT (Alt+Shift+Z | 面板: Alt+Z)'
  },
  theme: {
    primary: '#10a37f',
    primaryHover: '#0d8a6a',
    spinnerBorder: 'rgba(16, 163, 127, 0.25)',
    barGradientEnd: '#34d399',
    tabShadow: '0 2px 10px rgba(16, 163, 127, 0.28)',
    dockBg: 'rgba(6, 78, 59, 0.82)',
    dockColor: '#d1fae5',
    dockBorder: 'rgba(52, 211, 153, 0.34)',
    dockZIndex: 2147483644,
    dockLightBg: 'rgba(236, 253, 245, 0.94)',
    dockLightColor: '#047857',
    dockLightBorder: 'rgba(16, 163, 127, 0.28)',
    dockHoverBg: 'rgba(16, 163, 127, 0.92)',
    dockHoverBorder: 'rgba(110, 231, 183, 0.6)',
    dockLightHoverBg: 'rgba(209, 250, 229, 0.98)',
    dockLightHoverBorder: 'rgba(5, 150, 105, 0.45)',
    panelWidth: 452,
    tagBg: 'rgba(16, 163, 127, 0.16)',
    tagColor: '#34d399',
    tagBorder: 'rgba(16, 163, 127, 0.3)',
    tagLightColor: '#047857',
    quickBorder: 'rgba(16, 163, 127, 0.35)',
    quickBg: 'rgba(16, 163, 127, 0.12)',
    quickColor: '#34d399',
    quickHoverBg: 'rgba(16, 163, 127, 0.22)',
    largeBadgeBg: 'rgba(16, 163, 127, 0.12)',
    largeBadgeBorder: 'rgba(16, 163, 127, 0.25)',
    largeBadgeColor: '#6ee7b7',
    largeBadgeLightColor: '#047857',
    injectBg: 'rgba(59, 130, 246, 0.14)',
    injectBorder: 'rgba(59, 130, 246, 0.35)',
    injectColor: '#3b82f6',
    injectHoverBg: 'rgba(59, 130, 246, 0.24)'
  }
})
