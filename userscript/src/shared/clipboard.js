import { IS_FIREFOX } from './env.js'

export async function readClipboardActive(options = {}) {
  const { onFirefoxPrompt } = options
  try {
    if (typeof GM !== 'undefined' && GM && typeof GM.getClipboard === 'function') {
      const text = await GM.getClipboard('text/plain')
      if (typeof text === 'string') return text
    }
  } catch {}
  try {
    if (typeof GM_getClipboard === 'function') {
      const text = await GM_getClipboard('text/plain')
      if (typeof text === 'string') return text
    }
  } catch {}
  if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
    const t0 = performance.now()
    const text = await navigator.clipboard.readText()
    if (IS_FIREFOX && typeof onFirefoxPrompt === 'function' && performance.now() - t0 > 350) {
      onFirefoxPrompt()
    }
    return text
  }
  throw new Error('CLIPBOARD_UNAVAILABLE')
}
