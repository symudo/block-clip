import { clampNumber } from '../shared/env.js'

const VALID_EXPORT_MODES = new Set(['zip', 'single_md'])
const VALID_EDGES = new Set(['left', 'right', 'top', 'bottom'])

export function createZipPrefsStore({ storageKey, validUploadModes, defaultPrefs }) {
  const uploadModeSet = new Set(validUploadModes)

  function sanitizePrefs(rawObj) {
    const src = rawObj && typeof rawObj === 'object' && !Array.isArray(rawObj) ? rawObj : {}
    const legacyTop = src.sideTabPosPct !== undefined ? src.sideTabPosPct : src.sideTabTopPct
    return {
      uploadMode: uploadModeSet.has(src.uploadMode) ? src.uploadMode : defaultPrefs.uploadMode,
      exportMode: VALID_EXPORT_MODES.has(src.exportMode) ? src.exportMode : defaultPrefs.exportMode,
      autoPackOnPaste: typeof src.autoPackOnPaste === 'boolean' ? src.autoPackOnPaste : defaultPrefs.autoPackOnPaste,
      skipBinaryPlaceholders:
        typeof src.skipBinaryPlaceholders === 'boolean'
          ? src.skipBinaryPlaceholders
          : defaultPrefs.skipBinaryPlaceholders,
      autoCloseAfterInject:
        typeof src.autoCloseAfterInject === 'boolean' ? src.autoCloseAfterInject : defaultPrefs.autoCloseAfterInject,
      autoInterceptChatPaste:
        typeof src.autoInterceptChatPaste === 'boolean'
          ? src.autoInterceptChatPaste
          : defaultPrefs.autoInterceptChatPaste,
      sideTabEdge: VALID_EDGES.has(src.sideTabEdge) ? src.sideTabEdge : defaultPrefs.sideTabEdge,
      sideTabPosPct: clampNumber(legacyTop, 5, 95, defaultPrefs.sideTabPosPct)
    }
  }

  function loadPrefs() {
    try {
      let raw = typeof GM_getValue === 'function' ? GM_getValue(storageKey, null) : null
      if (!raw) raw = localStorage.getItem(storageKey)
      if (!raw) return { ...defaultPrefs }
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
      return sanitizePrefs(parsed)
    } catch {
      return { ...defaultPrefs }
    }
  }

  function savePrefs(p) {
    try {
      const serialized = JSON.stringify(sanitizePrefs(p))
      if (typeof GM_setValue === 'function') GM_setValue(storageKey, serialized)
      localStorage.setItem(storageKey, serialized)
    } catch {}
  }

  return { sanitizePrefs, loadPrefs, savePrefs }
}
