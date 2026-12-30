export const STRATEGIES = ['paste', 'drop', 'input']
export const EXTS = ['.txt', '.md', '.json', '.csv', '.py', '.log']
export const VALID_EDGES = ['left', 'right', 'top', 'bottom']
export const MIN_AUTO_THRESHOLD = 200
export const MAX_AUTO_THRESHOLD = 200000

export function clampPct(v, fallback = 42) {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(96, Math.max(4, Math.round(n * 10) / 10)) : fallback
}

export function migrateLegacyBtnTop(rawTop, fallback = 42, viewportHeight = null) {
  if (typeof rawTop !== 'string') return fallback
  const trimmed = rawTop.trim()
  if (trimmed.endsWith('%')) return clampPct(parseFloat(trimmed), fallback)
  if (trimmed.endsWith('px')) {
    const vh =
      viewportHeight ||
      (typeof window !== 'undefined' && (window.innerHeight || document?.documentElement?.clientHeight)) ||
      800
    return clampPct((parseFloat(trimmed) / vh) * 100, fallback)
  }
  return fallback
}

export function normalizeConfig(raw, defaultConfig, validModes) {
  const cfg = { ...defaultConfig }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return cfg

  if (validModes.includes(raw.uploadMode)) cfg.uploadMode = raw.uploadMode
  if (STRATEGIES.includes(raw.lastStrategy)) cfg.lastStrategy = raw.lastStrategy
  if (typeof raw.autoIntercept === 'boolean') cfg.autoIntercept = raw.autoIntercept
  if (typeof raw.smartName === 'boolean') cfg.smartName = raw.smartName
  if (EXTS.includes(raw.ext)) cfg.ext = raw.ext

  const th = Number(raw.threshold)
  if (Number.isFinite(th)) {
    cfg.threshold = Math.min(MAX_AUTO_THRESHOLD, Math.max(MIN_AUTO_THRESHOLD, Math.round(th)))
  }

  if (VALID_EDGES.includes(raw.btnEdge)) cfg.btnEdge = raw.btnEdge
  if (raw.btnPosPct !== undefined) {
    cfg.btnPosPct = clampPct(raw.btnPosPct, defaultConfig.btnPosPct)
  } else if (typeof raw.btnTop === 'string') {
    cfg.btnPosPct = migrateLegacyBtnTop(raw.btnTop, defaultConfig.btnPosPct)
  }
  return cfg
}

export function createPasteConfigStore({ storageKey, defaultConfig, validModes }) {
  function loadConfig() {
    try {
      const saved = localStorage.getItem(storageKey)
      return saved ? normalizeConfig(JSON.parse(saved), defaultConfig, validModes) : { ...defaultConfig }
    } catch {
      return { ...defaultConfig }
    }
  }

  function saveConfig(config) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(config))
    } catch {}
  }

  return { loadConfig, saveConfig }
}
