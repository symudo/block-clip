import { noop, rawWin, unwrap } from './env.js'

export function setNativeInputValue(win, el, nextValue) {
  try {
    const proto = win.HTMLInputElement?.prototype || HTMLInputElement.prototype
    const desc = Object.getOwnPropertyDescriptor(proto, 'value')
    if (desc && typeof desc.set === 'function') {
      desc.set.call(el, nextValue)
      return
    }
  } catch {}
  el.value = nextValue
}

export function setNativeInputFiles(win, el, fileList) {
  try {
    const proto = win.HTMLInputElement?.prototype || HTMLInputElement.prototype
    const desc = Object.getOwnPropertyDescriptor(proto, 'files')
    if (desc && typeof desc.set === 'function') {
      desc.set.call(el, fileList)
      return
    }
  } catch {}
  el.files = fileList
}

export function setNativeTextValue(el, nextValue) {
  try {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const desc = Object.getOwnPropertyDescriptor(proto, 'value')
    if (desc && typeof desc.set === 'function') {
      desc.set.call(el, nextValue)
      return
    }
  } catch {}
  el.value = nextValue
}

export function dispatchInputEventSafe(el, inputType = '') {
  if (!el) return
  const tryDispatch = (win, target) => {
    if (inputType && typeof win.InputEvent === 'function') {
      const opts = new win.Object()
      opts.bubbles = true
      opts.composed = true
      opts.inputType = inputType
      target.dispatchEvent(new win.InputEvent('input', opts))
      return true
    }
    const opts = new win.Object()
    opts.bubbles = true
    opts.composed = true
    target.dispatchEvent(new win.Event('input', opts))
    return true
  }
  try {
    tryDispatch(rawWin, unwrap(el))
    return
  } catch {}
  try {
    tryDispatch(window, el)
  } catch {}
}

export function clearSingleFileInput(input) {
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

export function createResidualManager(defaultCleanupDelayMs = 800) {
  const activeDataTransfers = new Set()
  const touchedFileInputs = new Set()
  const pendingReleases = new Set()
  let cleanupTimer = null

  function trackDT(dt) {
    if (dt) activeDataTransfers.add(dt)
    return dt
  }

  function releaseDT(dt) {
    if (!dt) return
    try {
      dt.items?.clear?.()
    } catch {}
    try {
      dt.clearData?.()
    } catch {}
    activeDataTransfers.delete(dt)
  }

  function clearTrackedDataTransfers() {
    for (const dt of Array.from(activeDataTransfers)) releaseDT(dt)
    activeDataTransfers.clear()
  }

  function scheduleRelease(fn, delayMs) {
    const entry = { timer: null, fn }
    entry.timer = setTimeout(() => {
      pendingReleases.delete(entry)
      try {
        fn()
      } catch {}
    }, delayMs)
    pendingReleases.add(entry)
  }

  function flushReleases() {
    for (const entry of Array.from(pendingReleases)) {
      clearTimeout(entry.timer)
      try {
        entry.fn()
      } catch {}
    }
    pendingReleases.clear()
  }

  function cancelScheduledCleanup() {
    if (cleanupTimer) {
      clearTimeout(cleanupTimer)
      cleanupTimer = null
    }
  }

  function clearAllResiduals() {
    cancelScheduledCleanup()
    flushReleases()
    clearTrackedDataTransfers()
    if (touchedFileInputs.size > 0) {
      for (const inp of Array.from(touchedFileInputs)) clearSingleFileInput(inp)
      touchedFileInputs.clear()
    }
  }

  function scheduleCleanup(delayMs = defaultCleanupDelayMs) {
    cancelScheduledCleanup()
    cleanupTimer = setTimeout(clearAllResiduals, delayMs)
  }

  function trackFileInput(inputEl) {
    if (inputEl) touchedFileInputs.add(inputEl)
  }

  function untrackFileInput(inputEl) {
    if (inputEl) touchedFileInputs.delete(inputEl)
  }

  function buildDataTransfer(win, fileForWin) {
    const dt = trackDT(new win.DataTransfer())
    dt.items.add(fileForWin)
    return dt
  }

  return {
    trackDT,
    releaseDT,
    clearTrackedDataTransfers,
    scheduleRelease,
    flushReleases,
    cancelScheduledCleanup,
    clearAllResiduals,
    scheduleCleanup,
    trackFileInput,
    untrackFileInput,
    buildDataTransfer
  }
}

export function dispatchPasteEvent(target, createPayload, options = {}) {
  if (!target) return { ok: false, release: noop }
  const { preferPageSide = true, residuals = null, onBeforeDispatch = null, onAfterDispatch = null } = options

  let dispatched = false
  let payload = null
  let extraDT = null

  const attempt = (win, el, isPageWin) => {
    const { dt, file } = createPayload(win, isPageWin)
    payload = dt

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
    } else if (evt.clipboardData.items && evt.clipboardData.files && evt.clipboardData.files.length === 0) {
      try {
        evt.clipboardData.items.add(file)
        residuals?.trackDT?.(evt.clipboardData)
        extraDT = evt.clipboardData
      } catch {}
    }

    onBeforeDispatch?.()
    try {
      el.dispatchEvent(evt)
    } finally {
      onAfterDispatch?.()
    }
    dispatched = true
  }

  const primaryWin = preferPageSide ? rawWin : window
  const primaryEl = preferPageSide ? unwrap(target) : target

  try {
    attempt(primaryWin, primaryEl, preferPageSide)
  } catch {
    if (!dispatched && preferPageSide) {
      if (payload) residuals?.releaseDT?.(payload)
      payload = null
      if (extraDT) residuals?.releaseDT?.(extraDT)
      extraDT = null
      try {
        attempt(window, target, false)
      } catch {}
    }
  }

  if (!dispatched) {
    if (payload) residuals?.releaseDT?.(payload)
    if (extraDT) residuals?.releaseDT?.(extraDT)
    return { ok: false, release: noop }
  }

  return {
    ok: true,
    release: () => {
      residuals?.releaseDT?.(payload)
      if (extraDT) residuals?.releaseDT?.(extraDT)
    }
  }
}

export function dispatchDropEvent(target, createPayload, options = {}) {
  if (!target) return { ok: false, release: noop }
  const { preferPageSide = true, residuals = null, emitDragLeaveOnEnd = false } = options

  let dispatched = false
  let payload = null

  const attempt = (win, el, isPageWin) => {
    const { dt } = createPayload(win, isPageWin)
    payload = dt

    const fire = (type, dataTransfer) => {
      const opts = new win.Object()
      opts.bubbles = true
      opts.cancelable = true
      opts.composed = true
      if (dataTransfer) opts.dataTransfer = dataTransfer

      let evt
      try {
        const DragCtor = typeof win.DragEvent === 'function' ? win.DragEvent : win.Event
        evt = new DragCtor(type, opts)
      } catch {
        evt = new win.Event(type, opts)
      }
      if (dataTransfer && !evt.dataTransfer) {
        try {
          const desc = new win.Object()
          desc.value = dataTransfer
          desc.configurable = true
          win.Object.defineProperty(evt, 'dataTransfer', desc)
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

    if (emitDragLeaveOnEnd) {
      let emptyDT = null
      try {
        emptyDT = new win.DataTransfer()
      } catch {}
      fire('dragleave', emptyDT)
      fire('dragend', emptyDT)
    }
  }

  const primaryWin = preferPageSide ? rawWin : window
  const primaryEl = preferPageSide ? unwrap(target) : target

  try {
    attempt(primaryWin, primaryEl, preferPageSide)
  } catch {}

  if (!dispatched && preferPageSide) {
    if (payload) residuals?.releaseDT?.(payload)
    payload = null
    try {
      attempt(window, target, false)
    } catch {}
  }

  if (!dispatched) {
    if (payload) residuals?.releaseDT?.(payload)
    return { ok: false, release: noop }
  }

  return {
    ok: true,
    release: () => residuals?.releaseDT?.(payload)
  }
}

export function dispatchDragLeaveEvent(target) {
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

export function dispatchNativeFileInput(inputEl, createPayload, options = {}) {
  if (!inputEl || !inputEl.isConnected) return { ok: false, release: noop }
  const {
    preferPageSide = true,
    residuals = null,
    resetValueFirst = false,
    events = ['input', 'change'],
    clearOnRelease = false
  } = options

  residuals?.trackFileInput?.(inputEl)

  let payload = null
  let assigned = false
  let dispatched = false

  const attempt = (win, el, isPageWin) => {
    const { dt } = createPayload(win, isPageWin)
    payload = dt

    if (resetValueFirst) {
      setNativeInputValue(win, el, '')
    }
    try {
      el.files = dt.files
      assigned = Boolean(el.files && el.files.length > 0)
    } catch {}

    if (!assigned) {
      setNativeInputFiles(win, el, dt.files)
      assigned = Boolean(el.files && el.files.length > 0)
    }
    if (!assigned) throw new Error('FILE_ASSIGN_FAILED')

    for (const evType of events) {
      const opts = new win.Object()
      opts.bubbles = true
      opts.composed = true
      el.dispatchEvent(new win.Event(evType, opts))
    }
    dispatched = true
  }

  const primaryWin = preferPageSide ? rawWin : window
  const primaryEl = preferPageSide ? unwrap(inputEl) : inputEl

  try {
    attempt(primaryWin, primaryEl, preferPageSide)
  } catch {
    if (!dispatched && preferPageSide) {
      if (payload) residuals?.releaseDT?.(payload)
      payload = null
      assigned = false
      try {
        attempt(window, inputEl, false)
      } catch {}
    }
  }

  if (!dispatched) {
    if (payload) residuals?.releaseDT?.(payload)
    return { ok: false, release: noop }
  }

  return {
    ok: true,
    release: () => {
      residuals?.releaseDT?.(payload)
      if (clearOnRelease) {
        clearSingleFileInput(inputEl)
        residuals?.untrackFileInput?.(inputEl)
      }
    }
  }
}
