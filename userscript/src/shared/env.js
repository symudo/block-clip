const hasWindow = typeof window !== 'undefined'
const hasNavigator = typeof navigator !== 'undefined'

export const IS_FIREFOX = hasNavigator ? /firefox/i.test(navigator.userAgent || '') : false
export const IS_MAC = hasNavigator
  ? /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '')
  : false

export const rawWin = hasWindow
  ? (typeof unsafeWindow !== 'undefined' && (unsafeWindow.wrappedJSObject || unsafeWindow)) ||
    window.wrappedJSObject ||
    window
  : globalThis

export const unwrap = (el) => (el?.wrappedJSObject ? el.wrappedJSObject : el)
export const noop = () => {}
export const isNode = (n) => Boolean(n) && typeof n.nodeType === 'number'
export const isElement = (n) => isNode(n) && n.nodeType === 1

const SHARED_ENCODER = new TextEncoder()

export function encodeUtf8(str) {
  return SHARED_ENCODER.encode(str)
}

export function clampNumber(val, min, max, fallback) {
  const n = Number(val)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

export function utf8ByteLength(str) {
  if (!str) return 0
  let bytes = 0
  for (let i = 0, n = str.length; i < n; i++) {
    const c = str.charCodeAt(i)
    if (c < 0x80) {
      bytes += 1
    } else if (c < 0x800) {
      bytes += 2
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < n) {
      const next = str.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i++
      } else {
        bytes += 3
      }
    } else {
      bytes += 3
    }
  }
  return bytes
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1)
  return `${parseFloat((bytes / k ** i).toFixed(2))} ${sizes[i]}`
}

export function nextPaint() {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== 'function') {
      setTimeout(resolve, 0)
      return
    }
    let done = false
    const finish = () => {
      if (done) return
      done = true
      resolve()
    }
    const fallback = setTimeout(finish, 50)
    requestAnimationFrame(() => {
      clearTimeout(fallback)
      setTimeout(finish, 0)
    })
  })
}

export function nextFrame() {
  if (typeof requestAnimationFrame !== 'function') {
    return new Promise((resolve) => setTimeout(resolve, 0))
  }
  return Promise.race([
    new Promise((resolve) => requestAnimationFrame(() => resolve())),
    new Promise((resolve) => setTimeout(resolve, 60))
  ])
}
