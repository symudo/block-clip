import { createGeminiAdapter } from '../adapters/gemini.js'
import { runBlockClipZipApp } from '../zip/app.js'

const adapter = createGeminiAdapter()

runBlockClipZipApp({
  adapter,
  version: '3.1.11',
  storageKey: 'blockclip_to_zip_prefs_v3',
  validUploadModes: ['paste', 'input', 'auto'],
  baseStrategies: ['paste', 'input'],
  defaultUploadMode: 'paste',
  fallbackTimeoutMs: 650,
  supportsDrop: false,
  resetInputValueFirst: false,
  useDeleteInputType: false,
  showGeminiLimitBanner: true,
  logPrefix: '[BlockClip]',
  deliveryRowLabel: '附件投递模式',
  deliveryMeta: [
    { id: 'paste', label: '⚡ 粘贴(无闪烁)', tip: '直接向输入框派发粘贴文件事件，零遮罩闪烁且极速响应' },
    { id: 'input', label: '📂 原生上传', tip: '通过原生文件选择框直接挂载，不触发粘贴与遮罩' },
    { id: 'auto', label: '🔄 自动兜底', tip: '自动检测挂载状态并依次尝试 粘贴 -> 原生上传' }
  ],
  copy: {
    noEditorReason: '未找到 Gemini/AI Studio 对话输入框，请先打开对话或 Playground 页面',
    inputStageLabel: '原生上传模式',
    pasteFailReason: '粘贴通道未检测到附件挂载，请切换投递模式或重试',
    inputFailReason: '原生上传通道未检测到附件挂载，请切换投递模式或重试',
    dropFailReason: '拖放通道未检测到附件挂载，请切换投递模式或重试',
    allFailReason: '所有投递通道均未检测到附件挂载，请手动点击下载 ZIP 后上传',
    injectBtnTitle: '将打包后的 ZIP 或单文件 Markdown 直接挂载到当前 Gemini / AI Studio 对话输入框',
    noEditorTitle: '未找到对话输入框',
    noEditorSub: '请先打开 Gemini 对话或 AI Studio Playground 页面',
    dockBtnTitle: '一键读取剪贴板中的 BlockClip 代码，打包为 ZIP / 单文件 MD 并秒传至对话框 (Alt+Shift+Z | 面板: Alt+Z)'
  },
  theme: {
    primary: '#3b82f6',
    primaryHover: '#2563eb',
    spinnerBorder: 'rgba(59, 130, 246, 0.25)',
    barGradientEnd: '#60a5fa',
    tabShadow: '0 2px 10px rgba(37, 99, 235, 0.28)',
    dockBg: 'rgba(30, 58, 138, 0.78)',
    dockColor: '#dbeafe',
    dockBorder: 'rgba(96, 165, 250, 0.34)',
    dockZIndex: 2147483643,
    dockLightBg: 'rgba(239, 246, 255, 0.94)',
    dockLightColor: '#1d4ed8',
    dockLightBorder: 'rgba(59, 130, 246, 0.28)',
    dockHoverBg: 'rgba(37, 99, 235, 0.92)',
    dockHoverBorder: 'rgba(147, 197, 253, 0.6)',
    dockLightHoverBg: 'rgba(219, 234, 254, 0.98)',
    dockLightHoverBorder: 'rgba(37, 99, 235, 0.45)',
    panelWidth: 445,
    tagBg: 'rgba(59, 130, 246, 0.16)',
    tagColor: '#60a5fa',
    tagBorder: 'rgba(59, 130, 246, 0.3)',
    tagLightColor: '#2563eb',
    quickBorder: 'rgba(59, 130, 246, 0.35)',
    quickBg: 'rgba(59, 130, 246, 0.12)',
    quickColor: '#60a5fa',
    quickHoverBg: 'rgba(59, 130, 246, 0.22)',
    largeBadgeBg: 'rgba(59, 130, 246, 0.12)',
    largeBadgeBorder: 'rgba(59, 130, 246, 0.25)',
    largeBadgeColor: '#93c5fd',
    largeBadgeLightColor: '#1d4ed8',
    injectBg: 'rgba(16, 185, 129, 0.14)',
    injectBorder: 'rgba(16, 185, 129, 0.35)',
    injectColor: '#10b981',
    injectHoverBg: 'rgba(16, 185, 129, 0.24)'
  }
})
