import { isElement, rawWin } from './env.js'

export function createRouteLifecycle(options) {
  const {
    dock,
    isEventFromHost,
    observerThrottleMs = 180,
    observerWindowMs = 4000,
    sweepMs = 800,
    onHrefChange = null,
    onWake = null,
    onSleep = null,
    onPageHide = null,
    onBeforeUnload = null,
    onPopOrHash = null
  } = options

  let checkQueued = false
  let domCheckTimer = null
  let domCheckRafId = 0
  let lastCheckTime = 0
  let domObserverActive = false
  let domObserverSleepTimer = null
  let routeClickTimers = []
  let forceWatchUntil = 0
  let sweepTimer = null
  let lastHref = location.href

  function clearRouteClickTimers() {
    for (const id of routeClickTimers) clearTimeout(id)
    routeClickTimers = []
  }

  function clearPendingDomCheck() {
    if (domCheckTimer) {
      clearTimeout(domCheckTimer)
      domCheckTimer = null
    }
    if (domCheckRafId) {
      cancelAnimationFrame(domCheckRafId)
      domCheckRafId = 0
    }
    dock.cancelDockSyncRaf()
    checkQueued = false
  }

  function stopDomObserver() {
    if (domObserverSleepTimer) {
      clearTimeout(domObserverSleepTimer)
      domObserverSleepTimer = null
    }
    clearRouteClickTimers()
    forceWatchUntil = 0
    clearPendingDomCheck()
    if (domObserverActive) {
      domObserver.disconnect()
      domObserverActive = false
    }
  }

  function runMountCheck() {
    const state = dock.syncComposerDock()
    if (state === 'docked' && performance.now() >= forceWatchUntil) stopDomObserver()
    return state
  }

  function startWatchWindow(durationMs = observerWindowMs, force = false) {
    if (document.visibilityState !== 'visible' || !document.body) return
    if (force) forceWatchUntil = Math.max(forceWatchUntil, performance.now() + durationMs)
    if (!force && performance.now() >= forceWatchUntil && dock.isDockHealthy()) {
      stopDomObserver()
      return
    }
    if (!domObserverActive) {
      domObserver.observe(document.body, { childList: true, subtree: true })
      domObserverActive = true
    }
    if (domObserverSleepTimer) clearTimeout(domObserverSleepTimer)
    domObserverSleepTimer = setTimeout(stopDomObserver, durationMs)
  }

  const domObserver = new MutationObserver(() => {
    const hrefChanged = location.href !== lastHref
    if (hrefChanged) {
      lastHref = location.href
      forceWatchUntil = Math.max(forceWatchUntil, performance.now() + observerWindowMs)
      onHrefChange?.()
    }
    const inForceWindow = performance.now() < forceWatchUntil
    if (!hrefChanged && !inForceWindow && dock.isDockHealthy()) {
      stopDomObserver()
      return
    }
    if (checkQueued) return
    checkQueued = true
    const elapsed = performance.now() - lastCheckTime
    const delay = elapsed >= observerThrottleMs ? 0 : observerThrottleMs - elapsed
    domCheckTimer = setTimeout(() => {
      domCheckTimer = null
      domCheckRafId = requestAnimationFrame(() => {
        domCheckRafId = 0
        checkQueued = false
        lastCheckTime = performance.now()
        const state = runMountCheck()
        if (performance.now() >= forceWatchUntil && state === 'docked') {
          stopDomObserver()
        }
      })
    }, delay)
  })

  function onRouteOrWake(windowMs = observerWindowMs, force = false) {
    const hrefChanged = location.href !== lastHref
    if (hrefChanged) {
      lastHref = location.href
      onHrefChange?.()
    }
    const needForce = force || hrefChanged
    const state = runMountCheck()
    if (needForce || state !== 'docked') startWatchWindow(windowMs, needForce)
  }

  function startSweep() {
    if (sweepTimer) return
    sweepTimer = setInterval(() => {
      if (document.visibilityState !== 'visible') return
      if (location.href !== lastHref) {
        onRouteOrWake(observerWindowMs, true)
        return
      }
      const state = runMountCheck()
      if (state !== 'docked') startWatchWindow(observerWindowMs, false)
    }, sweepMs)
  }

  function stopSweep() {
    if (sweepTimer) {
      clearInterval(sweepTimer)
      sweepTimer = null
    }
  }

  function bindLifecycleEvents() {
    try {
      const nav = rawWin?.navigation || window.navigation
      if (nav && typeof nav.addEventListener === 'function') {
        nav.addEventListener('navigatesuccess', () => onRouteOrWake(observerWindowMs, true))
      }
    } catch {}

    document.addEventListener(
      'click',
      (e) => {
        const target = e.target
        if (!isElement(target) || isEventFromHost(e)) return
        if (!target.closest('a[href], [role="link"], nav button, aside button, header button')) return
        clearRouteClickTimers()
        for (const ms of [120, 360, 750]) {
          routeClickTimers.push(
            setTimeout(() => {
              onRouteOrWake(observerWindowMs, ms === 120)
            }, ms)
          )
        }
      },
      true
    )

    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isEventFromHost(e)) {
          onRouteOrWake(2500, true)
        }
      },
      true
    )

    window.addEventListener('scroll', dock.scheduleDockSync, { passive: true })
    document.addEventListener(
      'focusin',
      (e) => {
        if (!isEventFromHost(e)) dock.scheduleDockSync()
      },
      true
    )
    document.addEventListener(
      'transitionend',
      (e) => {
        const target = e.target
        const box = dock.getObservedBox()
        if (!box || !isElement(target) || isEventFromHost(e)) return
        if (target === box || target.contains(box)) dock.scheduleDockSync()
      },
      true
    )

    window.addEventListener(
      'pagehide',
      (e) => {
        stopDomObserver()
        dock.watchComposerBox(null)
        stopSweep()
        onPageHide?.(e)
      },
      true
    )

    window.addEventListener(
      'beforeunload',
      () => {
        stopDomObserver()
        dock.watchComposerBox(null)
        stopSweep()
        onBeforeUnload?.()
      },
      true
    )

    window.addEventListener(
      'pageshow',
      () => {
        startSweep()
        onWake?.()
        onRouteOrWake(observerWindowMs)
      },
      true
    )

    for (const evtName of ['popstate', 'hashchange']) {
      window.addEventListener(
        evtName,
        () => {
          onPopOrHash?.()
          onRouteOrWake(observerWindowMs, true)
        },
        true
      )
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        startSweep()
        onWake?.()
        onRouteOrWake(observerWindowMs)
      } else {
        stopDomObserver()
        dock.watchComposerBox(null)
        stopSweep()
        onSleep?.()
      }
    })
  }

  return {
    clearRouteClickTimers,
    stopDomObserver,
    startWatchWindow,
    runMountCheck,
    onRouteOrWake,
    startSweep,
    stopSweep,
    bindLifecycleEvents
  }
}

export function boot(initFn) {
  if (typeof window !== 'undefined' && window.top !== window.self) return
  if (document.body) {
    initFn()
  } else {
    document.addEventListener('DOMContentLoaded', initFn, { once: true })
  }
}
