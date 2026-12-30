import { buildFileAttrSelector } from '../shared/dom.js'
import { isElement, isNode, noop } from '../shared/env.js'
import { dispatchDropEvent, dispatchNativeFileInput, dispatchPasteEvent } from '../shared/transfer.js'
import { getMimeType } from './filename.js'

export function createTransferPayload(win, text, fileName, residuals) {
  const parts = new win.Array()
  parts.push(text)
  const opts = new win.Object()
  opts.type = getMimeType(fileName)
  opts.lastModified = Date.now()
  const file = new win.File(parts, fileName, opts)
  const dt = residuals.trackDT(new win.DataTransfer())
  dt.items.add(file)
  return { dt, file }
}

export function inputAcceptsText(input) {
  if (!input || input.disabled || input.webkitdirectory || input.hasAttribute?.('webkitdirectory')) return false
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

export function pickFileInput(scope, { useScoring = false } = {}) {
  const roots = scope && scope !== document.body ? [scope, document] : [document]

  if (!useScoring) {
    for (const root of roots) {
      for (const inp of root.querySelectorAll('input[type="file"]')) {
        if (inputAcceptsText(inp)) return inp
      }
    }
    return null
  }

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
    if (!inputAcceptsText(input)) continue
    const sc = score(input)
    if (sc > bestScore) {
      best = input
      bestScore = sc
    }
  }
  return bestScore >= 2 ? best : null
}

export function dispatchPasteText(target, text, fileName, { residuals, onBeforeDispatch, onAfterDispatch }) {
  return dispatchPasteEvent(target, (win) => createTransferPayload(win, text, fileName, residuals), {
    preferPageSide: true,
    residuals,
    onBeforeDispatch,
    onAfterDispatch
  })
}

export function dispatchDropText(target, text, fileName, { residuals }) {
  return dispatchDropEvent(target, (win) => createTransferPayload(win, text, fileName, residuals), {
    preferPageSide: true,
    residuals,
    emitDragLeaveOnEnd: true
  })
}

export function dispatchFileInputText(
  text,
  fileName,
  scope,
  { residuals, useScoring = false, events = ['input', 'change'] }
) {
  const targetInput = pickFileInput(scope, { useScoring })
  if (!targetInput) return { ok: false, release: noop }
  return dispatchNativeFileInput(targetInput, (win) => createTransferPayload(win, text, fileName, residuals), {
    preferPageSide: true,
    residuals,
    events,
    clearOnRelease: true
  })
}

export function buildNameToken(fileName) {
  const token = String(fileName || '')
    .replace(/\.[A-Za-z0-9]{1,8}$/, '')
    .trim()
  return token.length >= 3 ? token : ''
}

export function waitForAttachment({
  scope,
  fileName,
  timeStem,
  timeoutMs,
  editor = null,
  host = null,
  dockBtn = null,
  buttonId,
  blockClipHostId,
  blockClipBtnId,
  previewSelector,
  progressSelector,
  useGlobalObserver = false,
  useNameToken = false
}) {
  const root = scope?.isConnected ? scope : document.body
  const nameToken = useNameToken ? buildNameToken(fileName) : fileName
  const stemToken = timeStem && fileName && fileName.includes(timeStem) ? timeStem : ''
  const attrSel = buildFileAttrSelector(nameToken, stemToken)

  const selfBtn = dockBtn?.isConnected ? dockBtn : document.getElementById(buttonId)
  const blockClipHost = document.getElementById(blockClipHostId)
  const blockClipBtn = document.getElementById(blockClipBtnId)

  const isIgnoredNode = (node) => {
    if (!isNode(node)) return false
    const el = node.nodeType === 1 ? node : node.parentElement
    if (!el) return false
    if (host && (el === host || host.contains(el))) return true
    if (selfBtn && (el === selfBtn || selfBtn.contains(el))) return true
    if (blockClipHost && (el === blockClipHost || blockClipHost.contains(el))) return true
    if (blockClipBtn && (el === blockClipBtn || blockClipBtn.contains(el))) return true
    if (el.id === buttonId || el.id === blockClipBtnId) return true
    if (el.closest && (el.closest(`#${buttonId}`) || el.closest(`#${blockClipBtnId}`))) return true
    return false
  }

  const inEditor = (node) => Boolean(editor) && isNode(node) && (node === editor || editor.contains(node))

  const textHit = (value) => {
    if (!value || typeof value !== 'string') return false
    if (nameToken && value.includes(nameToken)) return true
    if (stemToken && value.includes(stemToken)) return true
    return false
  }

  const countSelectorNodes = (targetRoot, selector) => {
    if (!targetRoot?.querySelectorAll || !selector) return 0
    let count = 0
    try {
      for (const el of targetRoot.querySelectorAll(selector)) {
        if (!isIgnoredNode(el) && !inEditor(el)) count++
      }
    } catch {
      return 0
    }
    return count
  }

  const countNameHits = () => {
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

  const attrCountRoot = useGlobalObserver ? document : root
  const baselinePreview = countSelectorNodes(root, previewSelector)
  const baselineAttr = countSelectorNodes(attrCountRoot, attrSel)
  const nameBaseline = countNameHits()
  const nameExistedBefore = nameBaseline > 0

  const baselineChips = new WeakSet()
  const snapshotRoot = useGlobalObserver ? document : root
  const snapshotChips = (sel) => {
    if (!sel || !snapshotRoot?.querySelectorAll) return
    try {
      for (const el of snapshotRoot.querySelectorAll(sel)) {
        if (!isIgnoredNode(el)) baselineChips.add(el)
      }
    } catch {}
  }
  snapshotChips(previewSelector)
  snapshotChips(attrSel)
  if (!useGlobalObserver && progressSelector) snapshotChips(progressSelector)

  const hasNewChip = (el) => {
    if (!isElement(el) || !el.querySelectorAll) return false
    try {
      if (el.matches(previewSelector) && !baselineChips.has(el)) return true
      for (const chip of el.querySelectorAll(previewSelector)) {
        if (!isIgnoredNode(chip) && !baselineChips.has(chip)) return true
      }
    } catch {}
    return false
  }

  const countIncreased = () => countSelectorNodes(root, previewSelector) > baselinePreview
  const attrIncreased = () => Boolean(attrSel) && countSelectorNodes(attrCountRoot, attrSel) > baselineAttr
  let lastNameCheckAt = 0
  const nameIncreased = (force = false) => {
    const now = performance.now()
    if (!force && now - lastNameCheckAt < 120) return false
    lastNameCheckAt = now
    return countNameHits() > nameBaseline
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
    if (textHit(title) || textHit(label)) {
      if (useGlobalObserver || !nameExistedBefore || attrIncreased()) return true
    }
    if (attrSel) {
      try {
        if (el.matches(attrSel) && (useGlobalObserver || !nameExistedBefore || attrIncreased())) return true
      } catch {}
    }

    if (allowText) {
      if (!useGlobalObserver && progressSelector) {
        try {
          if (el.matches(previewSelector) && countIncreased()) return true
          if (hasNewChip(el) && (countIncreased() || attrIncreased())) return true
          if (el.matches(progressSelector)) return true
          for (const prog of el.querySelectorAll(progressSelector)) {
            if (!isIgnoredNode(prog) && !baselineChips.has(prog)) return true
          }
        } catch {}
        if (!nameExistedBefore && el !== document.body && el.tagName !== 'MAIN') {
          const txt = el.textContent || ''
          if (txt.length <= 4000 && textHit(txt)) return true
        }
      } else {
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
            if (el.querySelector(previewSelector) && countIncreased()) return true
          } catch {}
        }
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
    if (countIncreased() || attrIncreased() || nameIncreased(false)) finish(true)
  })

  if (useGlobalObserver) {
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
            const sel = attrSel ? `${previewSelector},${attrSel}` : previewSelector
            if (node.matches(sel) && chipCarriesName(node)) return finish(true)
            for (const chip of node.querySelectorAll(sel)) {
              if (chipCarriesName(chip)) return finish(true)
            }
          } catch {}
        }
      }
      if (countIncreased() || attrIncreased() || nameIncreased(false)) finish(true)
    })
  }

  try {
    primaryObs.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['title', 'aria-label']
    })
    if (useGlobalObserver && root !== document.body) {
      globalObs.observe(document.body, { childList: true, subtree: true })
    }
  } catch {
    finish(false)
    return { promise, cancel: () => finish(false) }
  }

  timer = setTimeout(() => {
    finish(countIncreased() || attrIncreased() || nameIncreased(true))
  }, timeoutMs)

  return {
    promise,
    cancel: () => finish(false)
  }
}
