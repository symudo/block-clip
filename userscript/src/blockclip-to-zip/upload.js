/**
 * Shared file upload dispatch (paste, native file input, drag-and-drop) and
 * attachment verification watcher for BlockClip-to-ZIP userscripts.
 */

/* global cloneInto */

import { isNode, querySelectorAllDeep, unwrap } from '../shared/dom.js'
import { escapeCssAttrValue, setNativeInputFiles, setNativeInputValue } from '../shared/files.js'

const UPLOADER_HINT_SEL =
  'form[data-type="unified-composer"], form, main, [class*="upload" i], [data-testid*="upload" i], [data-testid*="composer" i]'

const DEFAULT_ATTACHMENT_CHIP_SEL = [
  '[data-testid*="attachment" i]',
  '[data-testid*="file-tile" i]',
  '[data-testid*="composer-attachment" i]',
  'file-preview',
  'uploader-file-preview',
  '[class*="file-preview" i]',
  '[class*="attachment" i]'
].join(', ')

const DEFAULT_REMOVE_BTN_SEL = [
  'button[aria-label*="Remove" i]',
  'button[aria-label*="Delete" i]',
  'button[aria-label*="移除"]',
  'button[aria-label*="删除"]',
  'button[data-testid*="remove" i]'
].join(', ')

const DEFAULT_EDITABLE_EXCLUDE_SEL =
  '#prompt-textarea, textarea, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], rich-textarea'

export function createZipUploadEngine({
  rawWin,
  inlineBtnId,
  txtHelperHostId,
  txtHelperBtnId,
  postInjectCleanupMs = 1500,
  attachmentChipSel = DEFAULT_ATTACHMENT_CHIP_SEL,
  attachmentRemoveBtnSel = DEFAULT_REMOVE_BTN_SEL,
  actionAreaExcludeSel = '',
  nonAttachmentBtnSel = '',
  editableExcludeSel = DEFAULT_EDITABLE_EXCLUDE_SEL
}) {
  let isDispatchingSynthetic = false
  const activeDataTransfers = new Set()
  const touchedFileInputs = new Set()
  let cleanupTimer = null

  function trackDT(dt) {
    if (dt) activeDataTransfers.add(dt)
    return dt
  }

  function clearTrackedDataTransfers() {
    for (const dt of activeDataTransfers) {
      try {
        dt.items?.clear?.()
      } catch {}
      try {
        dt.clearData?.()
      } catch {}
    }
    activeDataTransfers.clear()
  }

  function clearSingleFileInputLocal(input) {
    if (!input || !input.isConnected) return
    for (const [win, el] of [
      [rawWin, unwrap(input)],
      [window, input]
    ]) {
      try {
        setNativeInputValue(win, el, '')
        if (el.files && el.files.length > 0) setNativeInputFiles(win, el, new win.DataTransfer().files)
      } catch {}
    }
  }

  function cancelScheduledCleanup() {
    if (cleanupTimer) {
      clearTimeout(cleanupTimer)
      cleanupTimer = null
    }
  }

  function clearAllResiduals() {
    cancelScheduledCleanup()
    clearTrackedDataTransfers()
    if (touchedFileInputs.size > 0) {
      for (const inp of touchedFileInputs) clearSingleFileInputLocal(inp)
      touchedFileInputs.clear()
    }
  }

  function scheduleCleanup(delayMs = postInjectCleanupMs) {
    cancelScheduledCleanup()
    cleanupTimer = setTimeout(clearAllResiduals, delayMs)
  }

  async function prepareBinaryPayload(file) {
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

  function buildDataTransfer(win, fileForWin) {
    const dt = trackDT(new win.DataTransfer())
    dt.items.add(fileForWin)
    return dt
  }

  function dispatchPasteEvent(target, prepared) {
    if (!target) return false
    const tryDispatch = (win, el, fileObj) => {
      const dt = buildDataTransfer(win, fileObj)
      const opts = new win.Object()
      opts.bubbles = true
      opts.cancelable = true
      opts.composed = true
      opts.clipboardData = dt

      const evt = new win.ClipboardEvent('paste', opts)
      if (!evt.clipboardData) {
        try {
          const desc = new win.Object()
          desc.value = dt
          desc.configurable = true
          win.Object.defineProperty(evt, 'clipboardData', desc)
        } catch {}
      } else if (evt.clipboardData.files && evt.clipboardData.files.length === 0 && evt.clipboardData.items) {
        try {
          evt.clipboardData.items.add(fileObj)
          trackDT(evt.clipboardData)
        } catch {}
      }

      isDispatchingSynthetic = true
      try {
        el.dispatchEvent(evt)
      } finally {
        isDispatchingSynthetic = false
      }
      return true
    }

    try {
      if (prepared.isPageSide) return tryDispatch(rawWin, unwrap(target), prepared.pageFile)
      return tryDispatch(window, target, prepared.rawFile)
    } catch {
      try {
        return tryDispatch(window, target, prepared.rawFile)
      } catch {
        return false
      }
    }
  }

  function dispatchDropEvent(target, prepared) {
    if (!target) return false
    const tryDispatch = (win, el, fileObj) => {
      const dt = buildDataTransfer(win, fileObj)
      for (const evType of ['dragenter', 'dragover', 'drop']) {
        const opts = new win.Object()
        opts.bubbles = true
        opts.cancelable = true
        opts.composed = true
        opts.dataTransfer = dt
        const DragCtor = typeof win.DragEvent === 'function' ? win.DragEvent : win.Event
        const evt = new DragCtor(evType, opts)
        if (!evt.dataTransfer) {
          try {
            const desc = new win.Object()
            desc.value = dt
            desc.configurable = true
            win.Object.defineProperty(evt, 'dataTransfer', desc)
          } catch {}
        }
        el.dispatchEvent(evt)
      }
      return true
    }

    try {
      if (prepared.isPageSide) return tryDispatch(rawWin, unwrap(target), prepared.pageFile)
      return tryDispatch(window, target, prepared.rawFile)
    } catch {
      try {
        return tryDispatch(window, target, prepared.rawFile)
      } catch {
        return false
      }
    }
  }

  function dispatchDragLeaveEvent(target) {
    if (!target) return
    const tryLeave = (win, el) => {
      const opts = new win.Object()
      opts.bubbles = true
      opts.cancelable = true
      opts.composed = true
      const DragCtor = typeof win.DragEvent === 'function' ? win.DragEvent : win.Event
      el.dispatchEvent(new DragCtor('dragleave', opts))
    }
    try {
      tryLeave(rawWin, unwrap(target))
      return
    } catch {}
    try {
      tryLeave(window, target)
    } catch {}
  }

  function classifyFileInputAccept(input, file) {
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
    for (const token of tokens) {
      if (token === '*' || token === '*/*') return input.multiple ? 1 : 2
      if (isZip) {
        if (token === '.zip' || token === 'application/zip' || token === 'application/x-zip-compressed') return 0
        if (token === 'application/*') return 3
      } else {
        if (token === '.md' || token === '.txt' || token === 'text/markdown' || token === 'text/plain') return 0
        if (token === 'text/*') return 3
      }
    }
    return -1
  }

  function findValidFileInputs(file, scope) {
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
          Boolean(el.closest?.(UPLOADER_HINT_SEL)) ||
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

  function dispatchNativeFileInput(inputEl, prepared) {
    if (!inputEl || !inputEl.isConnected) return false
    touchedFileInputs.add(inputEl)
    const tryAssign = (win, el, fileObj) => {
      const dt = buildDataTransfer(win, fileObj)
      setNativeInputValue(win, el, '')
      setNativeInputFiles(win, el, dt.files)
      for (const evType of ['input', 'change']) {
        const opts = new win.Object()
        opts.bubbles = true
        opts.composed = true
        el.dispatchEvent(new win.Event(evType, opts))
      }
      return true
    }
    try {
      if (prepared.isPageSide) return tryAssign(rawWin, unwrap(inputEl), prepared.pageFile)
      return tryAssign(window, inputEl, prepared.rawFile)
    } catch {
      try {
        return tryAssign(window, inputEl, prepared.rawFile)
      } catch {
        return false
      }
    }
  }

  function buildFileAttrSelector(fileName, timeStem) {
    const parts = []
    if (fileName) {
      const escName = escapeCssAttrValue(fileName).replace(/[\r\n\f]/g, ' ')
      parts.push(`[title*="${escName}"]`, `[aria-label*="${escName}"]`)
    }
    if (timeStem && fileName && fileName.includes(timeStem)) {
      const escTime = escapeCssAttrValue(timeStem).replace(/[\r\n\f]/g, ' ')
      parts.push(`[title*="${escTime}"]`, `[aria-label*="${escTime}"]`)
    }
    return parts.join(', ')
  }

  function isExcludedVerifyNode(node, hostEl, editor, txtHelperHost = null) {
    if (!node) return true
    const el = node.nodeType === 1 ? node : node.parentElement
    if (!el) return true
    if (hostEl && (el === hostEl || hostEl.contains(el))) return true
    const helperEl = txtHelperHost || document.getElementById(txtHelperHostId)
    if (helperEl && (el === helperEl || helperEl.contains(el))) return true
    if (el.id === inlineBtnId || el.closest?.(`#${inlineBtnId}`)) return true
    if (el.id === txtHelperBtnId || el.closest?.(`#${txtHelperBtnId}`)) return true
    if (editor && (el === editor || editor.contains(el))) return true
    if (editableExcludeSel && (el.matches?.(editableExcludeSel) || el.closest?.(editableExcludeSel))) return true
    return false
  }

  function countAttachmentSignals(scope, hostEl, editor, txtHelperHost = null) {
    const root = scope?.isConnected ? scope : document.body
    if (!root?.querySelectorAll) return { chipCount: 0, removeBtnCount: 0 }
    let chipCount = 0
    let removeBtnCount = 0
    try {
      for (const el of root.querySelectorAll(attachmentChipSel)) {
        if (isExcludedVerifyNode(el, hostEl, editor, txtHelperHost)) continue
        if (actionAreaExcludeSel && el.closest?.(actionAreaExcludeSel)) continue
        chipCount += 1
      }
    } catch {}
    try {
      for (const btn of root.querySelectorAll(attachmentRemoveBtnSel)) {
        if (isExcludedVerifyNode(btn, hostEl, editor, txtHelperHost)) continue
        if (actionAreaExcludeSel && btn.closest?.(actionAreaExcludeSel)) continue
        if (nonAttachmentBtnSel && btn.matches?.(nonAttachmentBtnSel)) continue
        removeBtnCount += 1
      }
    } catch {}
    return { chipCount, removeBtnCount }
  }

  function countNameHitsInScope(root, fileName, effectiveStem, hostEl, editor, txtHelperHost = null) {
    if (!root) return 0
    const matchesText = (txt) =>
      Boolean(txt && ((fileName && txt.includes(fileName)) || (effectiveStem && txt.includes(effectiveStem))))
    let count = 0
    try {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let cur = walker.nextNode()
      while (cur) {
        if (!isExcludedVerifyNode(cur, hostEl, editor, txtHelperHost)) {
          const val = cur.nodeValue || ''
          if (val && val.length <= 200 && matchesText(val)) count += 1
        }
        cur = walker.nextNode()
      }
    } catch {}
    return count
  }

  function countAttrMatchesInScope(root, attrSel, hostEl, editor, txtHelperHost = null) {
    if (!root?.querySelectorAll || !attrSel) return 0
    let count = 0
    try {
      for (const el of root.querySelectorAll(attrSel)) {
        if (!isExcludedVerifyNode(el, hostEl, editor, txtHelperHost)) count += 1
      }
    } catch {}
    return count
  }

  function createAttachmentWatcher(scope, fileName, timeStem, timeoutMs, hostEl, editor) {
    const effectiveStem = timeStem && fileName && fileName.includes(timeStem) ? timeStem : ''
    const observeRoot = scope?.isConnected ? scope : document.body
    const txtHelperHost = document.getElementById(txtHelperHostId)
    const attrSel = buildFileAttrSelector(fileName, effectiveStem)
    const beforeCounts = countAttachmentSignals(observeRoot, hostEl, editor, txtHelperHost)
    const beforeAttrCount = countAttrMatchesInScope(observeRoot, attrSel, hostEl, editor, txtHelperHost)
    const beforeNameHits = countNameHitsInScope(observeRoot, fileName, effectiveStem, hostEl, editor, txtHelperHost)
    const nameExistedBefore = beforeNameHits > 0 || beforeAttrCount > 0

    const baselineChips = new WeakSet()
    const snapshotChips = (sel) => {
      if (!sel || !observeRoot?.querySelectorAll) return
      try {
        for (const el of observeRoot.querySelectorAll(sel)) {
          if (!isExcludedVerifyNode(el, hostEl, editor, txtHelperHost)) baselineChips.add(el)
        }
      } catch {}
    }
    snapshotChips(attachmentChipSel)
    snapshotChips(attachmentRemoveBtnSel)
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
    const matchesText = (txt) =>
      Boolean(txt && ((fileName && txt.includes(fileName)) || (effectiveStem && txt.includes(effectiveStem))))

    const hasChipIncrease = () => {
      const after = countAttachmentSignals(observeRoot, hostEl, editor, txtHelperHost)
      return after.chipCount > beforeCounts.chipCount || after.removeBtnCount > beforeCounts.removeBtnCount
    }
    const attrIncreased = () =>
      Boolean(attrSel) && countAttrMatchesInScope(observeRoot, attrSel, hostEl, editor, txtHelperHost) > beforeAttrCount
    let lastNameCheckAt = 0
    const nameIncreased = (force = false) => {
      const now = performance.now()
      if (!force && now - lastNameCheckAt < 120) return false
      lastNameCheckAt = now
      return countNameHitsInScope(observeRoot, fileName, effectiveStem, hostEl, editor, txtHelperHost) > beforeNameHits
    }

    const matchesAddedNode = (node) => {
      if (!node || !isInsideScope(node) || isExcludedVerifyNode(node, hostEl, editor, txtHelperHost)) return false
      if (node.nodeType === 3) return !nameExistedBefore && matchesText(node.nodeValue)
      if (node.nodeType !== 1 || baselineChips.has(node)) return false

      const title = node.getAttribute?.('title') || ''
      const label = node.getAttribute?.('aria-label') || ''
      if ((matchesText(title) || matchesText(label)) && (!nameExistedBefore || attrIncreased())) return true
      if (attrSel) {
        try {
          if (node.matches?.(attrSel) && (!nameExistedBefore || attrIncreased())) return true
          for (const child of node.querySelectorAll(attrSel)) {
            if (
              !isExcludedVerifyNode(child, hostEl, editor, txtHelperHost) &&
              !baselineChips.has(child) &&
              (!nameExistedBefore || attrIncreased())
            ) {
              return true
            }
          }
        } catch {}
      }

      if (
        !nameExistedBefore &&
        node !== document.body &&
        node.tagName !== 'MAIN' &&
        countNameHitsInScope(node, fileName, effectiveStem, hostEl, editor, txtHelperHost) > 0
      ) {
        return true
      }

      try {
        const maybeChip =
          node.matches?.(attachmentChipSel) ||
          node.matches?.(attachmentRemoveBtnSel) ||
          Boolean(node.querySelector?.(attachmentChipSel)) ||
          Boolean(node.querySelector?.(attachmentRemoveBtnSel))
        if (maybeChip && hasChipIncrease()) return true
      } catch {}

      return false
    }

    const matchesMutatedTarget = (node) => {
      if (!node || !isInsideScope(node) || isExcludedVerifyNode(node, hostEl, editor, txtHelperHost)) return false
      if (node.nodeType === 3) return !nameExistedBefore && matchesText(node.nodeValue)
      if (node.nodeType !== 1) return false
      const title = node.getAttribute?.('title') || ''
      const label = node.getAttribute?.('aria-label') || ''
      if ((matchesText(title) || matchesText(label)) && (!nameExistedBefore || attrIncreased())) return true
      return hasChipIncrease()
    }

    const promise = new Promise((resolve) => {
      resolveFn = resolve
      obs = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (isExcludedVerifyNode(m.target, hostEl, editor, txtHelperHost)) continue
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
          attributeFilter: ['title', 'aria-label', 'data-testid']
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

  return {
    isDispatchingSynthetic: () => isDispatchingSynthetic,
    clearAllResiduals,
    scheduleCleanup,
    prepareBinaryPayload,
    dispatchPasteEvent,
    dispatchDropEvent,
    dispatchDragLeaveEvent,
    findValidFileInputs,
    dispatchNativeFileInput,
    createAttachmentWatcher
  }
}
