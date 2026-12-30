/**
 * Shared text/byte helpers and native file/input DOM utilities.
 */

import { unwrap } from './dom.js'

export function countLinesFast(str) {
  if (!str) return 0
  let lines = 1
  let pos = -1
  while (true) {
    pos = str.indexOf('\n', pos + 1)
    if (pos === -1) break
    lines++
  }
  return lines
}

export function utf8ByteLength(str) {
  if (!str) return 0
  let bytes = 0
  const len = str.length
  for (let i = 0; i < len; i++) {
    const c = str.charCodeAt(i)
    if (c < 0x80) bytes += 1
    else if (c < 0x800) bytes += 2
    else if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 < len) {
        const next = str.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4
          i++
          continue
        }
      }
      bytes += 3
    } else bytes += 3
  }
  return bytes
}

export function formatBytes(input) {
  const bytes = typeof input === 'string' ? utf8ByteLength(input) : Number(input) || 0
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function nextFrame() {
  return new Promise((resolve) => {
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      resolve()
    }
    requestAnimationFrame(done)
    setTimeout(done, 48)
  })
}

export function escapeCssAttrValue(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export function setNativeInputValue(win, el, nextValue) {
  try {
    const raw = unwrap(el)
    const proto = win?.HTMLInputElement?.prototype || HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    if (setter) setter.call(raw, nextValue)
    else raw.value = nextValue
  } catch {
    try {
      el.value = nextValue
    } catch {}
  }
}

export function setNativeInputFiles(win, el, fileList) {
  try {
    const raw = unwrap(el)
    const proto = win?.HTMLInputElement?.prototype || HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'files')?.set
    if (setter) setter.call(raw, fileList)
    else raw.files = fileList
  } catch {
    try {
      el.files = fileList
    } catch {}
  }
}

export function clearSingleFileInput(input, getPageWin = () => window) {
  if (!input) return
  try {
    const pageWin = getPageWin()
    const raw = unwrap(input)
    try {
      const emptyDt = new pageWin.DataTransfer()
      setNativeInputFiles(pageWin, raw, emptyDt.files)
    } catch {}
    setNativeInputValue(pageWin, raw, '')
  } catch {}
}

export function dispatchInputEventSafe(el, inputType = '') {
  const raw = unwrap(el)
  if (typeof InputEvent === 'function') {
    try {
      raw.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: false, inputType }))
      return
    } catch {}
  }
  try {
    raw.dispatchEvent(new Event('input', { bubbles: true }))
  } catch {}
}

export function setNativeTextValue(el, nextValue) {
  const raw = unwrap(el)
  const win = raw.ownerDocument?.defaultView || window
  const isTextArea = raw.tagName === 'TEXTAREA'
  const proto = isTextArea
    ? win?.HTMLTextAreaElement?.prototype || HTMLTextAreaElement.prototype
    : win?.HTMLInputElement?.prototype || HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (setter) setter.call(raw, nextValue)
  else raw.value = nextValue
}
