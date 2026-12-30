/**
 * Shared paste / drag-and-drop / native file-input dispatch and attachment
 * verification engine for Paste-as-File companion userscripts.
 */

import { isNode, unwrap } from '../shared/dom.js'
import { clearSingleFileInput, escapeCssAttrValue } from '../shared/files.js'
import { getMimeType } from './filename.js'

const noop = () => {}

const DEFAULT_PREVIEW_SEL = [
  '[data-testid="composer-attachment"]',
  '[data-testid*="attachment"]',
  'div[class*="file-attachment"]',
  'div[class*="attachment-item"]',
  'file-preview',
  'uploader-file-preview',
  '[class*="file-preview" i]'
].join(',')

const DEFAULT_PROGRESS_SEL = [
  '[role="progressbar"]',
  '[data-testid*="progress"]',
  '[data-testid*="uploading"]',
  'svg.animate-spin'
].join(',')

function isElement(obj) {
  return isNode(obj) && obj.nodeType === 1
}

export function createPasteUploadEngine({
  rawWin,
  getHost,
  buttonId,
  blockClipHostId,
  blockClipBtnId,
  previewSel = DEFAULT_PREVIEW_SEL,
  progressSel = DEFAULT_PROGRESS_SEL
}) {
  let isDispatchingSynthetic = false
  const activeDTs = new Set()
  const pendingReleases = new Set()
  const touchedFileInputs = new Set()

  function trackDT(dt) {
    if (dt) activeDTs.add(dt)
    return dt
  }

  function releaseDT(dt) {
    if (!dt) return
    activeDTs.delete(dt)
    try {
      dt.items?.clear?.()
    } catch {}
    try {
      dt.clearData?.()
    } catch {}
  }

  function scheduleRelease(fn, delayMs) {
    if (typeof fn !== 'function') return
    const entry = {
      fn,
      timer: setTimeout(() => {
        pendingReleases.delete(entry)
        try {
          fn()
        } catch {}
      }, delayMs)
    }
    pendingReleases.add(entry)
  }

  function flushReleases() {
    for (const entry of pendingReleases) {
      clearTimeout(entry.timer)
      try {
        entry.fn()
      } catch {}
    }
    pendingReleases.clear()
  }

  function clearAllResiduals() {
    flushReleases()
    for (const dt of Array.from(activeDTs)) releaseDT(dt)
    for (const inp of Array.from(touchedFileInputs)) {
      clearSingleFileInput(inp, () => rawWin)
    }
    touchedFileInputs.clear()
  }

  function createTransferPayload(win, text, fileName) {
    const parts = new win.Array()
    parts.push(text)
    const fileOpts = new win.Object()
    fileOpts.type = getMimeType(fileName)
    const file = new win.File(parts, fileName, fileOpts)
    const dt = trackDT(new win.DataTransfer())
    dt.items.add(file)
    return { dt, file }
  }

  function dispatchPasteEvent(target, text, fileName) {
    if (!target) return { ok: false, release: noop }

    let dispatched = false
    let payload = null
    let extraDT = null

    const attempt = (win, el) => {
      const { dt, file } = createTransferPayload(win, text, fileName)
      payload = dt

      const opts = new win.Object()
      opts.bubbles = true
      opts.cancelable = true
      opts.composed = true
      opts.clipboardData = dt

      const evt = new win.ClipboardEvent('paste', opts)
      if (!evt.clipboardData) {
        try {
          win.Object.defineProperty(evt, 'clipboardData', { value: dt, configurable: true })
        } catch {}
      } else if (evt.clipboardData.items && evt.clipboardData.files && evt.clipboardData.files.length === 0) {
        try {
          evt.clipboardData.items.add(file)
          trackDT(evt.clipboardData)
          extraDT = evt.clipboardData
        } catch {}
      }

      isDispatchingSynthetic = true
      try {
        el.dispatchEvent(evt)
      } finally {
        isDispatchingSynthetic = false
      }
      dispatched = true
    }

    try {
      attempt(rawWin, unwrap(target))
    } catch {
      if (!dispatched) {
        if (payload) releaseDT(payload)
        payload = null
        if (extraDT) releaseDT(extraDT)
        extraDT = null
        try {
          attempt(window, target)
        } catch {}
      }
    }

    if (!dispatched) {
      if (payload) releaseDT(payload)
      if (extraDT) releaseDT(extraDT)
      return { ok: false, release: noop }
    }

    return {
      ok: true,
      release: () => {
        releaseDT(payload)
        if (extraDT && extraDT !== payload) releaseDT(extraDT)
      }
    }
  }

  function dispatchDropEvent(target, text, fileName) {
    if (!target) return { ok: false, release: noop }

    let dispatched = false
    let payload = null

    const attempt = (win, el) => {
      const { dt } = createTransferPayload(win, text, fileName)
      payload = dt

      const fire = (type, dataTransfer) => {
        const opts = new win.Object()
        opts.bubbles = true
        opts.cancelable = type !== 'dragleave' && type !== 'dragend'
        opts.composed = true
        opts.dataTransfer = dataTransfer
        let evt
        try {
          evt = new win.DragEvent(type, opts)
        } catch {
          return false
        }
        if (!evt.dataTransfer) {
          try {
            win.Object.defineProperty(evt, 'dataTransfer', { value: dataTransfer, configurable: true })
          } catch {}
        }
        try {
          el.dispatchEvent(evt)
          return true
        } catch {
          return false
        }
      }

      fire('dragenter', dt)
      fire('dragover', dt)
      dispatched = fire('drop', dt)

      let emptyDT = null
      try {
        emptyDT = new win.DataTransfer()
      } catch {}
      fire('dragleave', emptyDT || dt)
      fire('dragend', emptyDT || dt)
    }

    try {
      attempt(rawWin, unwrap(target))
    } catch {}

    if (!dispatched) {
      if (payload) releaseDT(payload)
      payload = null
      try {
        attempt(window, target)
      } catch {}
    }

    if (!dispatched) {
      if (payload) releaseDT(payload)
      return { ok: false, release: noop }
    }

    return {
      ok: true,
      release: () => releaseDT(payload)
    }
  }

  function inputAcceptsText(input) {
    const accept = (input.accept || '').toLowerCase().trim()
    if (!accept) return true
    const parts = accept
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (parts.length === 0) return true

    const isWildcardAll = (p) => p === '*' || p === '*/*'
    const textish = parts.some(
      (p) => isWildcardAll(p) || p.includes('text/') || /\.(txt|md|markdown|csv|json|log|py|html?)$/.test(p)
    )
    if (textish) return true

    const allMedia = parts.every(
      (p) =>
        /^(image|audio|video)\//.test(p) || /\.(png|jpe?g|gif|webp|avif|heic|bmp|mp4|mov|webm|mp3|wav|m4a|ogg)$/.test(p)
    )
    return !allMedia
  }

  function pickFileInput(scope) {
    const roots = []
    if (scope) roots.push(scope)
    roots.push(document)

    const candidates = []
    for (const root of roots) {
      for (const input of root.querySelectorAll('input[type="file"]')) {
        if (!candidates.includes(input)) candidates.push(input)
      }
    }

    const score = (input) => {
      let s = 0
      const accept = (input.accept || '').toLowerCase()
      if (scope?.contains(input)) s += 6
      if (input.multiple) s += 2
      if (!accept) s += 2
      if (accept.includes('text') || /\.(txt|md|markdown|csv|json|log|py)/.test(accept)) s += 3
      if (accept === '*' || accept.includes('*/*')) s += 1
      if (input.closest('[role="dialog"]')) s -= 5
      return s
    }

    let best = null
    let bestScore = -Infinity
    for (const input of candidates) {
      if (input.disabled) continue
      if (!inputAcceptsText(input)) continue
      const sc = score(input)
      if (sc > bestScore) {
        best = input
        bestScore = sc
      }
    }
    return bestScore >= 2 ? best : null
  }

  function dispatchNativeFileInput(text, fileName, scope) {
    const targetInput = pickFileInput(scope)
    if (!targetInput) return { ok: false, release: noop }

    touchedFileInputs.add(targetInput)

    let payload = null
    let assigned = false
    let dispatched = false

    const attempt = (win, el) => {
      const { dt } = createTransferPayload(win, text, fileName)
      payload = dt

      try {
        el.files = dt.files
        assigned = Boolean(el.files && el.files.length > 0)
      } catch {}

      if (!assigned) {
        const desc = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'files')
        if (desc?.set) {
          desc.set.call(el, dt.files)
          assigned = Boolean(el.files && el.files.length > 0)
        }
      }
      if (!assigned) throw new Error('FILE_ASSIGN_FAILED')

      const opts = new win.Object()
      opts.bubbles = true
      opts.composed = true
      el.dispatchEvent(new win.Event('change', opts))
      dispatched = true
    }

    try {
      attempt(rawWin, unwrap(targetInput))
    } catch {
      if (!dispatched) {
        if (payload) releaseDT(payload)
        payload = null
        assigned = false
        try {
          attempt(window, targetInput)
        } catch {}
      }
    }

    if (!dispatched) {
      clearSingleFileInput(targetInput, () => rawWin)
      touchedFileInputs.delete(targetInput)
      if (payload) releaseDT(payload)
      return { ok: false, release: noop }
    }

    return {
      ok: true,
      release: () => {
        clearSingleFileInput(targetInput, () => rawWin)
        touchedFileInputs.delete(targetInput)
        releaseDT(payload)
      }
    }
  }

  function buildNameToken(fileName) {
    const token = String(fileName || '')
      .replace(/\.[A-Za-z0-9]{1,8}$/, '')
      .trim()
    return token.length >= 3 ? token : ''
  }

  function buildFileAttrSelector(nameToken, timeStem) {
    const parts = []
    if (timeStem) {
      const esc = escapeCssAttrValue(timeStem).replace(/[\r\n\f]/g, ' ')
      parts.push(`[title*="${esc}"]`, `[aria-label*="${esc}"]`)
    }
    if (nameToken) {
      const esc = escapeCssAttrValue(nameToken).replace(/[\r\n\f]/g, ' ')
      parts.push(`[title*="${esc}"]`, `[aria-label*="${esc}"]`)
    }
    return parts.join(',')
  }

  function waitForAttachment(scope, fileName, timeStem, timeoutMs, editor = null) {
    const root = scope || document.body
    const nameToken = buildNameToken(fileName)
    const stemToken = fileName.includes(timeStem) ? timeStem : ''
    const attrSel = buildFileAttrSelector(nameToken, stemToken)
    const blockClipHost = document.getElementById(blockClipHostId)
    const host = getHost()

    const isIgnoredNode = (node) => {
      if (!isNode(node)) return false
      const el = node.nodeType === 1 ? node : node.parentElement
      if (!el) return false
      if (host && (el === host || host.contains(el))) return true
      if (blockClipHost && (el === blockClipHost || blockClipHost.contains(el))) return true
      if (el.id === buttonId || el.id === blockClipBtnId) return true
      if (el.closest && (el.closest(`#${buttonId}`) || el.closest(`#${blockClipBtnId}`))) return true
      return false
    }

    const countAttachments = (targetRoot) => {
      if (!targetRoot || !targetRoot.querySelectorAll) return 0
      try {
        let count = 0
        for (const el of targetRoot.querySelectorAll(previewSel)) {
          if (!isIgnoredNode(el)) count++
        }
        return count
      } catch {
        return 0
      }
    }

    const countAttrMatches = () => {
      if (!attrSel) return 0
      try {
        let count = 0
        for (const el of document.querySelectorAll(attrSel)) {
          if (!isIgnoredNode(el)) count++
        }
        return count
      } catch {
        return 0
      }
    }

    const baseline = countAttachments(root)
    const baselineAttr = countAttrMatches()

    const baselineChips = new WeakSet()
    const snapshotChips = (sel) => {
      if (!sel) return
      try {
        document.querySelectorAll(sel).forEach((el) => {
          if (!isIgnoredNode(el)) baselineChips.add(el)
        })
      } catch {}
    }
    snapshotChips(previewSel)
    snapshotChips(attrSel)

    const hasNewChip = (el) => {
      if (!isElement(el) || !el.querySelectorAll) return false
      try {
        for (const chip of el.querySelectorAll(previewSel)) {
          if (!isIgnoredNode(chip) && !baselineChips.has(chip)) return true
        }
        if (attrSel) {
          for (const chip of el.querySelectorAll(attrSel)) {
            if (!isIgnoredNode(chip) && !baselineChips.has(chip)) return true
          }
        }
      } catch {}
      return false
    }

    let settled = false
    let resolveFn = null
    let primaryObs = null
    let globalObs = null
    let timer = null

    const cleanup = () => {
      if (primaryObs) primaryObs.disconnect()
      if (globalObs) globalObs.disconnect()
      if (timer) clearTimeout(timer)
      primaryObs = null
      globalObs = null
      timer = null
    }

    const promise = new Promise((resolve) => {
      resolveFn = resolve
    })

    const finish = (ok) => {
      if (settled) return
      settled = true
      cleanup()
      if (resolveFn) resolveFn(ok)
    }

    const countIncreased = () => countAttachments(root) > baseline
    const attrIncreased = () => Boolean(attrSel) && countAttrMatches() > baselineAttr
    const textHit = (value) => {
      if (!value || typeof value !== 'string') return false
      if (nameToken && value.includes(nameToken)) return true
      if (stemToken && value.includes(stemToken)) return true
      return false
    }

    const inEditor = (node) => Boolean(editor) && isNode(node) && (node === editor || editor.contains(node))

    const nameHitCount = () => {
      let n = 0
      try {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
          acceptNode(node) {
            if (isIgnoredNode(node) || inEditor(node)) return NodeFilter.FILTER_REJECT
            const v = node.nodeValue
            if (!v || v.length > 200) return NodeFilter.FILTER_SKIP
            return textHit(v) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
          }
        })
        while (walker.nextNode()) n++
      } catch {}
      return n
    }

    const nameBaseline = nameHitCount()
    const nameExistedBefore = nameBaseline > 0
    let lastNameCheckAt = 0
    const nameIncreased = (force) => {
      const now = performance.now()
      if (!force && now - lastNameCheckAt < 120) return false
      lastNameCheckAt = now
      return nameHitCount() > nameBaseline
    }

    const chipCarriesName = (chip) => {
      if (!isElement(chip) || isIgnoredNode(chip) || inEditor(chip) || baselineChips.has(chip)) return false
      const title = chip.getAttribute('title') || ''
      const label = chip.getAttribute('aria-label') || ''
      if (textHit(title) || textHit(label)) return true
      const txt = chip.textContent || ''
      return txt.length <= 200 && textHit(txt)
    }

    const elementHit = (el, allowText) => {
      if (!isElement(el)) return false
      if (isIgnoredNode(el) || inEditor(el)) return false
      if (baselineChips.has(el)) return false
      const title = el.getAttribute('title') || ''
      const label = el.getAttribute('aria-label') || ''
      if (textHit(title) || textHit(label)) return true
      if (attrSel) {
        try {
          if (el.matches(attrSel)) return true
        } catch {}
      }
      if (allowText) {
        const text = el.textContent || ''
        if (!nameExistedBefore && text.length <= 4000 && textHit(text)) return true
        if (hasNewChip(el) || countIncreased() || attrIncreased()) {
          if (text.length <= 4000 && textHit(text)) return true
          if (attrSel) {
            try {
              if (el.querySelector(attrSel)) return true
            } catch {}
          }
          try {
            if (el.querySelector(previewSel) && countIncreased()) return true
          } catch {}
        }
      }
      return false
    }

    primaryObs = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (isIgnoredNode(m.target) || inEditor(m.target)) continue
        if (m.type === 'characterData') {
          if (!nameExistedBefore && textHit(m.target.nodeValue)) return finish(true)
          continue
        }
        if (m.type === 'attributes') {
          if (elementHit(m.target, false)) return finish(true)
          continue
        }
        for (const node of m.addedNodes) {
          if (isIgnoredNode(node) || inEditor(node)) continue
          if (isNode(node) && node.nodeType === 3) {
            if (!nameExistedBefore && textHit(node.nodeValue)) return finish(true)
          } else if (elementHit(node, true)) {
            return finish(true)
          }
        }
      }
      if (countIncreased() || attrIncreased() || nameIncreased()) finish(true)
    })

    globalObs = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (isIgnoredNode(m.target)) continue
        for (const node of m.addedNodes) {
          if (!isElement(node) || isIgnoredNode(node) || inEditor(node)) continue
          if (baselineChips.has(node)) continue
          try {
            if (attrSel && node.matches(attrSel)) return finish(true)
          } catch {}
          try {
            const sel = attrSel ? `${previewSel},${attrSel}` : previewSel
            if (node.matches(sel) && chipCarriesName(node)) return finish(true)
            for (const chip of node.querySelectorAll(sel)) {
              if (chipCarriesName(chip)) return finish(true)
            }
          } catch {}
        }
      }
      if (countIncreased() || attrIncreased() || nameIncreased()) finish(true)
    })

    try {
      primaryObs.observe(root, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['title', 'aria-label']
      })
      if (root !== document.body) {
        globalObs.observe(document.body, { childList: true, subtree: true })
      }
    } catch {
      finish(false)
      return { promise, cancel: () => finish(false) }
    }

    timer = setTimeout(() => {
      if (countIncreased() || attrIncreased() || nameIncreased(true)) return finish(true)
      finish(false)
    }, timeoutMs)

    return {
      promise,
      cancel: () => finish(false)
    }
  }

  let uploadIdleTimer = null
  function cancelUploadIdle() {
    if (uploadIdleTimer) {
      clearTimeout(uploadIdleTimer)
      uploadIdleTimer = null
    }
  }

  function watchUploadIdle(scope, fileName, onDone) {
    cancelUploadIdle()
    if (!scope || !scope.isConnected) return
    const started = performance.now()
    const hasProgress = () => {
      if (!scope.isConnected) return false
      try {
        return Boolean(scope.querySelector(progressSel))
      } catch {
        return false
      }
    }

    let seenProgress = false
    const tick = () => {
      uploadIdleTimer = null
      if (!scope.isConnected) return
      const elapsed = performance.now() - started
      if (hasProgress()) {
        seenProgress = true
      } else if (seenProgress) {
        if (typeof onDone === 'function') onDone(fileName)
        return
      }
      if (!seenProgress && elapsed > 1500) return
      if (elapsed > 30000) return
      uploadIdleTimer = setTimeout(tick, 350)
    }
    uploadIdleTimer = setTimeout(tick, 300)
  }

  return {
    isDispatchingSynthetic: () => isDispatchingSynthetic,
    scheduleRelease,
    clearAllResiduals,
    dispatchPasteEvent,
    dispatchDropEvent,
    dispatchNativeFileInput,
    waitForAttachment,
    watchUploadIdle,
    cancelUploadIdle
  }
}
