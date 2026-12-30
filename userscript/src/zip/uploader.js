import { buildFileAttrSelector, querySelectorAllDeep } from '../shared/dom.js'
import { isNode, rawWin } from '../shared/env.js'
import {
  dispatchDragLeaveEvent,
  dispatchDropEvent,
  dispatchNativeFileInput,
  dispatchPasteEvent
} from '../shared/transfer.js'

export async function prepareBinaryPayload(file) {
  const needPageFile = rawWin !== window && Boolean(rawWin.File && rawWin.Uint8Array)
  if (!needPageFile) return { pageFile: file, rawFile: file, isPageSide: false }
  try {
    const srcBytes = new Uint8Array(await file.arrayBuffer())
    let pageBytes = null
    if (typeof cloneInto === 'function') {
      try {
        pageBytes = cloneInto(srcBytes, rawWin)
      } catch {}
    }
    if (!pageBytes) {
      pageBytes = new rawWin.Uint8Array(srcBytes.length)
      pageBytes.set(srcBytes)
    }
    const parts = new rawWin.Array()
    parts.push(pageBytes)
    const opts = new rawWin.Object()
    opts.type = file.type || 'application/octet-stream'
    opts.lastModified = file.lastModified || Date.now()
    const pageFile = new rawWin.File(parts, file.name, opts)
    return { pageFile, rawFile: file, isPageSide: true }
  } catch {
    return { pageFile: file, rawFile: file, isPageSide: false }
  }
}

export function classifyFileInputAccept(input, file) {
  if (
    !input ||
    !input.isConnected ||
    input.disabled ||
    input.webkitdirectory ||
    input.hasAttribute('webkitdirectory')
  ) {
    return -1
  }
  const accept = (input.getAttribute('accept') || '').trim().toLowerCase()
  const isWildcard = !accept || accept === '*' || accept === '*/*'
  if (isWildcard) return input.multiple ? 1 : 2

  const isZip = file.name.toLowerCase().endsWith('.zip') || file.type === 'application/zip'
  const tokens = accept.split(',').map((s) => s.trim())
  for (const t of tokens) {
    if (t === '*' || t === '*/*') return input.multiple ? 1 : 2
    if (isZip) {
      if (t === '.zip' || t === 'application/zip' || t === 'application/x-zip-compressed') return 0
      if (t === 'application/*') return 3
    } else {
      if (t === '.md' || t === '.txt' || t === 'text/markdown' || t === 'text/plain') return 0
      if (t === 'text/*') return 3
    }
  }
  return -1
}

export function findValidFileInputs(file, scope, uploaderHintSelector) {
  const seen = new Set()
  const scopedEntries = []
  if (scope?.isConnected) {
    let candidates = Array.from(scope.querySelectorAll('input[type="file"]'))
    if (candidates.length === 0) candidates = querySelectorAllDeep('input[type="file"]', scope)
    for (const el of candidates) {
      if (seen.has(el)) continue
      const rank = classifyFileInputAccept(el, file)
      if (rank >= 0) {
        seen.add(el)
        scopedEntries.push({ el, rank })
      }
    }
  }
  if (scopedEntries.length > 0) {
    scopedEntries.sort((a, b) => a.rank - b.rank)
    return scopedEntries.map((item) => item.el)
  }

  const collectFallback = (candidates) => {
    const matched = []
    for (const el of candidates) {
      if (seen.has(el)) continue
      const rank = classifyFileInputAccept(el, file)
      if (rank < 0) continue
      const inRelevantContainer =
        scope === document.body ||
        Boolean(el.closest?.(uploaderHintSelector)) ||
        /upload|attach|file/i.test(`${el.name || ''} ${el.id || ''} ${el.getAttribute('aria-label') || ''}`)
      if (!inRelevantContainer) continue
      seen.add(el)
      matched.push({ el, rank })
    }
    return matched
  }

  let fallbackEntries = collectFallback(document.querySelectorAll('input[type="file"]'))
  if (fallbackEntries.length === 0) {
    fallbackEntries = collectFallback(querySelectorAllDeep('input[type="file"]', document, [], { remaining: 4000 }))
  }
  fallbackEntries.sort((a, b) => a.rank - b.rank)
  return fallbackEntries.map((item) => item.el)
}

export function createZipAttachmentWatcher(adapter, scope, fileName, timeStem, timeoutMs, hostEl, editor = null) {
  const effectiveStem = timeStem && fileName && fileName.includes(timeStem) ? timeStem : ''
  const observeRoot = scope?.isConnected ? scope : document.body
  const attrSel = buildFileAttrSelector(fileName, effectiveStem)
  const { zipInlineBtnId, pasteHostId, pasteInlineBtnId } = adapter.ids
  const txtHelperHost = document.getElementById(pasteHostId)
  const selfInlineBtn = document.getElementById(zipInlineBtnId)
  const txtHelperBtn = document.getElementById(pasteInlineBtnId)
  const signals = adapter.zipAttachmentSignals || null
  const previewSel = adapter.zipPreviewSelector || ''

  const isExcluded = (node) => {
    if (!node) return true
    const el = node.nodeType === 1 ? node : node.parentElement
    if (!el) return true
    if (hostEl && (el === hostEl || hostEl.contains(el))) return true
    if (selfInlineBtn && (el === selfInlineBtn || selfInlineBtn.contains(el))) return true
    const helperEl = txtHelperHost || document.getElementById(pasteHostId)
    if (helperEl && (el === helperEl || helperEl.contains(el))) return true
    if (txtHelperBtn && (el === txtHelperBtn || txtHelperBtn.contains(el))) return true
    if (el.id === zipInlineBtnId || el.closest?.(`#${zipInlineBtnId}`)) return true
    if (el.id === pasteInlineBtnId || el.closest?.(`#${pasteInlineBtnId}`)) return true
    if (editor && (el === editor || editor.contains(el))) return true
    if (
      signals?.editableExcludeSelector &&
      (el.matches?.(signals.editableExcludeSelector) || el.closest?.(signals.editableExcludeSelector))
    ) {
      return true
    }
    return false
  }

  const matchesText = (txt) =>
    Boolean(txt && ((fileName && txt.includes(fileName)) || (effectiveStem && txt.includes(effectiveStem))))

  const countSelector = (root, sel) => {
    if (!root?.querySelectorAll || !sel) return 0
    let count = 0
    try {
      for (const el of root.querySelectorAll(sel)) {
        if (!isExcluded(el)) count += 1
      }
    } catch {}
    return count
  }

  const countSignals = () => {
    if (!signals) {
      return { chipCount: countSelector(observeRoot, previewSel), removeBtnCount: 0 }
    }
    let chipCount = 0
    let removeBtnCount = 0
    try {
      for (const el of observeRoot.querySelectorAll(signals.chipSelector)) {
        if (isExcluded(el) || el.closest?.(signals.actionAreaExcludeSelector)) continue
        chipCount += 1
      }
    } catch {}
    try {
      for (const btn of observeRoot.querySelectorAll(signals.removeBtnSelector)) {
        if (isExcluded(btn) || btn.closest?.(signals.actionAreaExcludeSelector)) continue
        if (btn.matches?.(signals.nonAttachmentBtnSelector)) continue
        removeBtnCount += 1
      }
    } catch {}
    return { chipCount, removeBtnCount }
  }

  const countNameHits = (root) => {
    if (!root) return 0
    let count = 0
    try {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let cur = walker.nextNode()
      while (cur) {
        if (!isExcluded(cur)) {
          const val = cur.nodeValue || ''
          if (val && val.length <= 200 && matchesText(val)) count += 1
        }
        cur = walker.nextNode()
      }
    } catch {}
    return count
  }

  const beforeSignals = countSignals()
  const beforeAttrCount = countSelector(observeRoot, attrSel)
  const beforeNameHits = countNameHits(observeRoot)
  const nameExistedBefore = beforeNameHits > 0 || (Boolean(signals) && beforeAttrCount > 0)

  const baselineChips = new WeakSet()
  const snapshotChips = (sel) => {
    if (!sel || !observeRoot?.querySelectorAll) return
    try {
      for (const el of observeRoot.querySelectorAll(sel)) {
        if (!isExcluded(el)) baselineChips.add(el)
      }
    } catch {}
  }
  if (signals) {
    snapshotChips(signals.chipSelector)
    snapshotChips(signals.removeBtnSelector)
  } else {
    snapshotChips(previewSel)
  }
  snapshotChips(attrSel)

  let settled = false
  let obs = null
  let timer = null
  let resolveFn = null

  const finish = (ok) => {
    if (settled) return
    settled = true
    if (obs) {
      obs.disconnect()
      obs = null
    }
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (resolveFn) resolveFn(ok)
  }

  const isInsideScope = (node) => Boolean(!scope || (isNode(node) && scope.contains(node)))
  const hasChipIncrease = () => {
    const after = countSignals()
    return after.chipCount > beforeSignals.chipCount || after.removeBtnCount > beforeSignals.removeBtnCount
  }
  const attrIncreased = () => Boolean(attrSel) && countSelector(observeRoot, attrSel) > beforeAttrCount
  let lastNameCheckAt = 0
  const nameIncreased = (force = false) => {
    const now = performance.now()
    if (!force && now - lastNameCheckAt < 120) return false
    lastNameCheckAt = now
    return countNameHits(observeRoot) > beforeNameHits
  }

  const matchesAddedNode = (node) => {
    if (!node || !isInsideScope(node) || isExcluded(node)) return false
    if (node.nodeType === 3) return !nameExistedBefore && matchesText(node.nodeValue)
    if (node.nodeType !== 1 || baselineChips.has(node)) return false

    const title = node.getAttribute?.('title') || ''
    const label = node.getAttribute?.('aria-label') || ''
    if ((matchesText(title) || matchesText(label)) && (!nameExistedBefore || attrIncreased())) return true

    if (attrSel) {
      try {
        if (node.matches?.(attrSel) && (!nameExistedBefore || attrIncreased())) return true
        for (const child of node.querySelectorAll(attrSel)) {
          if (!isExcluded(child) && !baselineChips.has(child) && (!nameExistedBefore || attrIncreased())) {
            return true
          }
        }
      } catch {}
    }

    if (!nameExistedBefore && node !== document.body && node.tagName !== 'MAIN' && countNameHits(node) > 0) {
      return true
    }

    try {
      const checkSel = signals ? `${signals.chipSelector}, ${signals.removeBtnSelector}` : previewSel
      if (checkSel) {
        const maybeChip = node.matches?.(checkSel) || Boolean(node.querySelector?.(checkSel))
        if (maybeChip && hasChipIncrease()) return true
      }
    } catch {}

    return false
  }

  const matchesMutatedTarget = (node) => {
    if (!node || !isInsideScope(node) || isExcluded(node)) return false
    if (node.nodeType === 3) return !nameExistedBefore && matchesText(node.nodeValue)
    if (node.nodeType !== 1) return false
    const title = node.getAttribute?.('title') || ''
    const label = node.getAttribute?.('aria-label') || ''
    if ((matchesText(title) || matchesText(label)) && (!nameExistedBefore || attrIncreased())) return true
    return signals ? hasChipIncrease() : false
  }

  const promise = new Promise((resolve) => {
    resolveFn = resolve

    obs = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (isExcluded(m.target)) continue
        if (m.type === 'characterData' || m.type === 'attributes') {
          if (matchesMutatedTarget(m.target)) return finish(true)
        } else {
          for (const node of m.addedNodes) {
            if (matchesAddedNode(node)) return finish(true)
          }
        }
      }
      if (hasChipIncrease() || attrIncreased() || nameIncreased(false)) finish(true)
    })

    if (observeRoot) {
      obs.observe(observeRoot, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: signals ? ['title', 'aria-label', 'data-testid'] : ['title', 'aria-label']
      })
    }

    timer = setTimeout(() => {
      finish(hasChipIncrease() || attrIncreased() || nameIncreased(true))
    }, timeoutMs)
  })

  return {
    promise,
    cancel: () => finish(false)
  }
}

export function dispatchZipPaste(target, prepared, residuals, onBeforeDispatch, onAfterDispatch) {
  return dispatchPasteEvent(
    target,
    (win, isPageWin) => {
      const file = isPageWin && prepared.isPageSide ? prepared.pageFile : prepared.rawFile
      const dt = residuals.buildDataTransfer(win, file)
      return { dt, file }
    },
    {
      preferPageSide: prepared.isPageSide,
      residuals,
      onBeforeDispatch,
      onAfterDispatch
    }
  ).ok
}

export function dispatchZipDrop(target, prepared, residuals) {
  return dispatchDropEvent(
    target,
    (win, isPageWin) => {
      const file = isPageWin && prepared.isPageSide ? prepared.pageFile : prepared.rawFile
      const dt = residuals.buildDataTransfer(win, file)
      return { dt, file }
    },
    {
      preferPageSide: prepared.isPageSide,
      residuals,
      emitDragLeaveOnEnd: false
    }
  ).ok
}

export function dispatchZipFileInput(inputEl, prepared, residuals, resetValueFirst = false) {
  return dispatchNativeFileInput(
    inputEl,
    (win, isPageWin) => {
      const file = isPageWin && prepared.isPageSide ? prepared.pageFile : prepared.rawFile
      const dt = residuals.buildDataTransfer(win, file)
      return { dt, file }
    },
    {
      preferPageSide: prepared.isPageSide,
      residuals,
      resetValueFirst,
      events: ['input', 'change'],
      clearOnRelease: false
    }
  ).ok
}

export { dispatchDragLeaveEvent }
