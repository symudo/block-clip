/**
 * Bilingual EN / zh-CN localization runtime shared across all companion userscripts.
 */

export const VALID_LANGS = ['auto', 'en', 'zh-CN']

export function normalizeLang(raw) {
  if (raw === 'en' || raw === 'zh-CN' || raw === 'auto') return raw
  if (typeof raw === 'string' && raw.toLowerCase().startsWith('zh')) return 'zh-CN'
  return 'auto'
}

export function detectLocale(savedLang = 'auto', nav = typeof navigator !== 'undefined' ? navigator : null) {
  const pref = normalizeLang(savedLang)
  if (pref === 'en' || pref === 'zh-CN') return pref

  const candidates = []
  if (nav) {
    if (Array.isArray(nav.languages)) {
      for (const l of nav.languages) {
        if (typeof l === 'string' && l.trim()) candidates.push(l.trim())
      }
    }
    if (typeof nav.language === 'string' && nav.language.trim()) {
      candidates.push(nav.language.trim())
    }
  }
  if (candidates.length > 0) {
    const primary = candidates[0].toLowerCase()
    if (primary.startsWith('zh')) return 'zh-CN'
  }
  return 'en'
}

export function formatTemplate(template, params) {
  if (!params || typeof template !== 'string') return String(template ?? '')
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key) => {
    return Object.hasOwn(params, key) ? String(params[key]) : match
  })
}

export function createTranslator(dictionary, getLocale) {
  return function t(key, params) {
    const locale = getLocale()
    const table = dictionary[locale] || dictionary.en || {}
    const fallback = dictionary.en || {}
    const raw = Object.hasOwn(table, key) ? table[key] : Object.hasOwn(fallback, key) ? fallback[key] : key
    return formatTemplate(raw, params)
  }
}

export const SHARED_I18N = {
  en: {
    langLabel: 'Language',
    langAuto: 'Auto',
    langEn: 'EN',
    langZh: '中文',
    langGroupAria: 'Interface language',
    placementLabel: 'Dock position',
    placementGroupAria: 'Dock tab and panel position controls',
    edgeLeft: 'Left',
    edgeRight: 'Right',
    edgeTop: 'Top',
    edgeBottom: 'Bottom',
    edgeLeftAria: 'Dock tab to left edge',
    edgeRightAria: 'Dock tab to right edge',
    edgeTopAria: 'Dock tab to top edge',
    edgeBottomAria: 'Dock tab to bottom edge',
    stepPrev: '−',
    stepNext: '+',
    stepPrevAria: 'Move dock tab earlier along edge',
    stepNextAria: 'Move dock tab later along edge',
    resetPanel: 'Reset',
    resetPanelAria: 'Reset panel position next to dock tab',
    dockMovedAnnouncement: 'Dock tab moved to {edge} edge at {pct}%',
    panelMovedAnnouncement: 'Panel moved to {x}, {y}',
    panelResetAnnouncement: 'Panel position reset'
  },
  'zh-CN': {
    langLabel: '界面语言',
    langAuto: 'Auto',
    langEn: 'EN',
    langZh: '中文',
    langGroupAria: '界面语言切换',
    placementLabel: '停靠位置',
    placementGroupAria: '停靠标签与面板位置控制',
    edgeLeft: '左',
    edgeRight: '右',
    edgeTop: '上',
    edgeBottom: '下',
    edgeLeftAria: '停靠标签到左边缘',
    edgeRightAria: '停靠标签到右边缘',
    edgeTopAria: '停靠标签到上边缘',
    edgeBottomAria: '停靠标签到下边缘',
    stepPrev: '−',
    stepNext: '+',
    stepPrevAria: '沿边缘向前微调标签位置',
    stepNextAria: '沿边缘向后微调标签位置',
    resetPanel: '复位',
    resetPanelAria: '将面板位置复位到标签附近',
    dockMovedAnnouncement: '标签已移动到{edge}边缘 {pct}%',
    panelMovedAnnouncement: '面板已移动到 {x}, {y}',
    panelResetAnnouncement: '面板位置已复位'
  }
}
