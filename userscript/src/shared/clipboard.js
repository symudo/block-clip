/**
 * Active clipboard reader supporting Tampermonkey/Violentmonkey GM APIs
 * and standard navigator.clipboard.readText().
 */

/* global GM_getClipboard, GM */

export async function readClipboardActive() {
  if (typeof GM_getClipboard === 'function') {
    try {
      const val = await GM_getClipboard()
      if (typeof val === 'string') return val
    } catch {}
  }
  if (typeof GM !== 'undefined' && typeof GM?.getClipboard === 'function') {
    try {
      const val = await GM.getClipboard()
      if (typeof val === 'string') return val
    } catch {}
  }
  if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
    return await navigator.clipboard.readText()
  }
  throw new Error('Clipboard read API is unavailable')
}
