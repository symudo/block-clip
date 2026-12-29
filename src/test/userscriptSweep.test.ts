import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import vm from 'node:vm'

interface Rect {
  left: number
  top: number
  width: number
  height: number
  right: number
  bottom: number
}

interface TimerTask {
  id: number
  at: number
  interval: number | null
  fn: () => void
  cancelled: boolean
}

class VirtualClock {
  now = 0
  private nextId = 1
  private tasks = new Map<number, TimerTask>()

  setTimeout = (fn: () => void, ms = 0): number => {
    const id = this.nextId++
    const delay = Math.max(0, Number(ms) || 0)
    this.tasks.set(id, { id, at: this.now + delay, interval: null, fn, cancelled: false })
    return id
  }

  clearTimeout = (id: number): void => {
    const task = this.tasks.get(id)
    if (task) {
      task.cancelled = true
      this.tasks.delete(id)
    }
  }

  setInterval = (fn: () => void, ms = 0): number => {
    const id = this.nextId++
    const interval = Math.max(1, Number(ms) || 1)
    this.tasks.set(id, { id, at: this.now + interval, interval, fn, cancelled: false })
    return id
  }

  clearInterval = (id: number): void => {
    this.clearTimeout(id)
  }

  requestAnimationFrame = (fn: (ts: number) => void): number => {
    return this.setTimeout(() => fn(this.now), 16)
  }

  cancelAnimationFrame = (id: number): void => {
    this.clearTimeout(id)
  }

  advanceBy(ms: number): void {
    const target = this.now + ms
    let guard = 0
    while (guard++ < 10000) {
      let nextTask: TimerTask | null = null
      for (const task of this.tasks.values()) {
        if (task.cancelled || task.at > target) continue
        if (!nextTask || task.at < nextTask.at || (task.at === nextTask.at && task.id < nextTask.id)) {
          nextTask = task
        }
      }
      if (!nextTask) break
      this.now = nextTask.at
      if (nextTask.interval !== null) {
        nextTask.at = this.now + nextTask.interval
      } else {
        this.tasks.delete(nextTask.id)
      }
      nextTask.fn()
    }
    this.now = target
  }
}

class MockClassList {
  private set = new Set<string>()
  private onChange: (value: string) => void

  constructor(onChange: (value: string) => void) {
    this.onChange = onChange
  }

  syncFromString(str: string): void {
    this.set = new Set(str.split(/\s+/).filter(Boolean))
  }

  add(...tokens: string[]): void {
    for (const token of tokens) {
      if (token) this.set.add(token)
    }
    this.onChange(this.toString())
  }

  remove(...tokens: string[]): void {
    for (const token of tokens) {
      this.set.delete(token)
    }
    this.onChange(this.toString())
  }

  toggle(token: string, force?: boolean): boolean {
    const shouldAdd = force === undefined ? !this.set.has(token) : Boolean(force)
    if (shouldAdd) this.set.add(token)
    else this.set.delete(token)
    this.onChange(this.toString())
    return shouldAdd
  }

  contains(token: string): boolean {
    return this.set.has(token)
  }

  toString(): string {
    return Array.from(this.set).join(' ')
  }
}

class MockEventTarget {
  private listeners = new Map<string, Set<(e: any) => void>>()

  addEventListener(type: string, fn: (e: any) => void): void {
    if (!fn) return
    let bucket = this.listeners.get(type)
    if (!bucket) {
      bucket = new Set()
      this.listeners.set(type, bucket)
    }
    bucket.add(fn)
  }

  removeEventListener(type: string, fn: (e: any) => void): void {
    this.listeners.get(type)?.delete(fn)
  }

  dispatchEvent(event: any): boolean {
    const evt = typeof event === 'string' ? { type: event } : event
    const bucket = this.listeners.get(evt.type)
    if (bucket) {
      for (const fn of Array.from(bucket)) {
        fn(evt)
      }
    }
    return true
  }
}

function makeRect(left: number, top: number, width: number, height: number): Rect {
  return { left, top, width, height, right: left + width, bottom: top + height }
}

function matchesSimpleSelector(el: MockElement, selector: string): boolean {
  const trimmed = selector.trim()
  if (!trimmed) return false
  if (trimmed === '*') return true

  // Handle comma-separated selector list
  if (trimmed.includes(',')) {
    return trimmed.split(',').some((part) => matchesSimpleSelector(el, part))
  }

  // Handle descendant combinator (e.g. "form div[contenteditable="true"]")
  const segments = trimmed.split(/\s+/).filter(Boolean)
  if (segments.length > 1) {
    const leaf = segments[segments.length - 1]
    if (!matchesAtom(el, leaf)) return false
    let cur = el.parentElement
    for (let i = segments.length - 2; i >= 0; i--) {
      while (cur && !matchesAtom(cur, segments[i])) {
        cur = cur.parentElement
      }
      if (!cur) return false
      cur = cur.parentElement
    }
    return true
  }

  return matchesAtom(el, trimmed)
}

function matchesAtom(el: MockElement, atom: string): boolean {
  let rest = atom
  const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/)
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false
    rest = rest.slice(tagMatch[0].length)
  }

  const attrRegex = /\[([^\]=^$*]+)(?:(\^=|=)["']?([^"'\]]*)["']?)?\]/g
  let attrMatch = attrRegex.exec(rest)
  while (attrMatch) {
    const [, attrName, op, expected] = attrMatch
    const actual = el.getAttribute(attrName)
    if (actual === null) return false
    if (op === '=' && actual !== expected) return false
    if (op === '^=' && !actual.startsWith(expected)) return false
    attrMatch = attrRegex.exec(rest)
  }
  rest = rest.replace(attrRegex, '')

  const idMatches = rest.match(/#[a-zA-Z0-9_-]+/g) || []
  for (const idToken of idMatches) {
    if (el.id !== idToken.slice(1)) return false
  }

  const classMatches = rest.match(/\.[a-zA-Z0-9_-]+/g) || []
  for (const clsToken of classMatches) {
    if (!el.classList.contains(clsToken.slice(1))) return false
  }

  return true
}

class MockElement extends MockEventTarget {
  readonly nodeType = 1
  readonly tagName: string
  id = ''
  private _className = ''
  readonly classList: MockClassList
  readonly dataset: Record<string, string> = {}
  readonly style: Record<string, string> = {
    setProperty: ((k: string, v: string) => {
      this.style[k] = v
    }) as any,
    removeProperty: ((k: string) => {
      delete this.style[k]
    }) as any
  }
  readonly attributes = new Map<string, string>()
  readonly children: MockElement[] = []
  parentElement: MockElement | null = null
  shadowRoot: MockShadowRoot | null = null
  textContent = ''
  innerText = ''
  value = ''
  disabled = false
  readOnly = false
  type = ''
  rect: Rect = makeRect(0, 0, 100, 28)
  private _connected = false

  constructor(tagName: string) {
    super()
    this.tagName = tagName.toUpperCase()
    this.classList = new MockClassList((val) => {
      this._className = val
      this.attributes.set('class', val)
    })
  }

  get className(): string {
    return this._className
  }

  set className(val: string) {
    this._className = String(val || '')
    this.attributes.set('class', this._className)
    this.classList.syncFromString(this._className)
  }

  get isConnected(): boolean {
    return this._connected
  }

  setConnectedRecursive(val: boolean): void {
    this._connected = val
    for (const child of this.children) {
      child.setConnectedRecursive(val)
    }
  }

  get offsetWidth(): number {
    return this.rect.width
  }

  get offsetHeight(): number {
    return this.rect.height
  }

  getBoundingClientRect(): Rect {
    return { ...this.rect }
  }

  setAttribute(name: string, value: string): void {
    const str = String(value)
    this.attributes.set(name, str)
    if (name === 'id') this.id = str
    else if (name === 'class') this.className = str
    else if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
      this.dataset[camel] = str
    }
  }

  getAttribute(name: string): string | null {
    if (name === 'id') return this.id || null
    if (name === 'class') return this._className || null
    return this.attributes.has(name) ? (this.attributes.get(name) ?? null) : null
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
    if (name === 'id') this.id = ''
    if (name === 'class') this.className = ''
  }

  appendChild(child: any): any {
    if (!child) return child
    if (!(child instanceof MockElement)) return child
    if (child.parentElement) {
      child.remove()
    }
    child.parentElement = this
    this.children.push(child)
    child.setConnectedRecursive(this._connected)
    return child
  }

  append(...nodes: Array<MockElement | string>): void {
    for (const node of nodes) {
      if (node instanceof MockElement) this.appendChild(node)
    }
  }

  removeChild(child: MockElement): MockElement {
    const idx = this.children.indexOf(child)
    if (idx >= 0) {
      this.children.splice(idx, 1)
      child.parentElement = null
      child.setConnectedRecursive(false)
    }
    return child
  }

  remove(): void {
    if (this.parentElement) {
      this.parentElement.removeChild(this)
    } else {
      this.setConnectedRecursive(false)
    }
  }

  contains(other: any): boolean {
    let cur = other
    while (cur) {
      if (cur === this) return true
      cur = cur.parentElement
    }
    return false
  }

  matches(selector: string): boolean {
    return matchesSimpleSelector(this, selector)
  }

  closest(selector: string): MockElement | null {
    let cur: MockElement | null = this
    while (cur) {
      if (cur.matches(selector)) return cur
      cur = cur.parentElement
    }
    return null
  }

  querySelectorAll(selector: string): MockElement[] {
    const out: MockElement[] = []
    const walk = (node: MockElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] || null
  }

  attachShadow(): MockShadowRoot {
    this.shadowRoot = new MockShadowRoot(this)
    return this.shadowRoot
  }

  focus(): void {}
  blur(): void {}
  click(): void {}
  replaceChildren(...nodes: Array<MockElement | string>): void {
    for (const child of [...this.children]) child.remove()
    this.append(...nodes)
  }
}

class MockShadowRoot extends MockEventTarget {
  readonly host: MockElement
  readonly children: MockElement[] = []
  adoptedStyleSheets: any[] = []

  constructor(host: MockElement) {
    super()
    this.host = host
  }

  appendChild(child: MockElement): MockElement {
    child.parentElement = this.host
    this.children.push(child)
    child.setConnectedRecursive(this.host.isConnected)
    return child
  }

  querySelectorAll(selector: string): MockElement[] {
    const out: MockElement[] = []
    const walk = (nodes: MockElement[]) => {
      for (const child of nodes) {
        if (child.matches(selector)) out.push(child)
        walk(child.children)
      }
    }
    walk(this.children)
    return out
  }

  querySelector(selector: string): MockElement | null {
    return this.querySelectorAll(selector)[0] || null
  }

  getElementById(id: string): MockElement | null {
    return this.querySelector(`#${id}`)
  }
}

interface UserscriptSpec {
  name: string
  file: string
  hostname: string
  initialHref: string
  hostId: string
  dockBtnId: string
  createComposer: (doc: any) => { box: MockElement; editor: MockElement }
}

const USERSCRIPTS: UserscriptSpec[] = [
  {
    name: 'blockclip-to-zip (Gemini)',
    file: 'userscript/blockclip-to-zip.user.js',
    hostname: 'gemini.google.com',
    initialHref: 'https://gemini.google.com/app/chat-1',
    hostId: 'blockclip-to-zip-root',
    dockBtnId: 'blockclip-paste-as-zip-btn',
    createComposer: (doc) => {
      const box = doc.createElement('form')
      box.className = 'input-area-container'
      box.rect = makeRect(240, 620, 720, 80)
      const editor = doc.createElement('div')
      editor.className = 'ql-editor'
      editor.setAttribute('role', 'textbox')
      editor.setAttribute('contenteditable', 'true')
      editor.rect = makeRect(260, 636, 680, 44)
      box.appendChild(editor)
      return { box, editor }
    }
  },
  {
    name: 'blockclip-to-zip-chatgpt (ChatGPT)',
    file: 'userscript/blockclip-to-zip-chatgpt.user.js',
    hostname: 'chatgpt.com',
    initialHref: 'https://chatgpt.com/c/chat-1',
    hostId: 'blockclip-to-zip-chatgpt-root',
    dockBtnId: 'blockclip-chatgpt-paste-as-zip-btn',
    createComposer: (doc) => {
      const box = doc.createElement('form')
      box.setAttribute('id', 'composer-background')
      box.setAttribute('data-type', 'unified-composer')
      box.rect = makeRect(240, 620, 720, 80)
      const editor = doc.createElement('div')
      editor.className = 'ProseMirror'
      editor.setAttribute('id', 'prompt-textarea')
      editor.setAttribute('contenteditable', 'true')
      editor.setAttribute('role', 'textbox')
      editor.rect = makeRect(260, 636, 680, 44)
      box.appendChild(editor)
      return { box, editor }
    }
  },
  {
    name: 'paste-as-file-gemini (Gemini)',
    file: 'userscript/paste-as-file-gemini.user.js',
    hostname: 'gemini.google.com',
    initialHref: 'https://gemini.google.com/app/chat-1',
    hostId: 'gemini-txt-helper-host',
    dockBtnId: 'gemini-paste-as-file-btn',
    createComposer: (doc) => {
      const box = doc.createElement('form')
      box.className = 'input-area-container'
      box.rect = makeRect(240, 620, 720, 80)
      const editor = doc.createElement('div')
      editor.className = 'ql-editor'
      editor.setAttribute('role', 'textbox')
      editor.setAttribute('contenteditable', 'true')
      editor.rect = makeRect(260, 636, 680, 44)
      box.appendChild(editor)
      return { box, editor }
    }
  },
  {
    name: 'paste-as-file-chatgpt (ChatGPT)',
    file: 'userscript/paste-as-file-chatgpt.user.js',
    hostname: 'chatgpt.com',
    initialHref: 'https://chatgpt.com/c/chat-1',
    hostId: 'chatgpt-txt-helper-host',
    dockBtnId: 'chatgpt-paste-as-file-btn',
    createComposer: (doc) => {
      const box = doc.createElement('form')
      box.setAttribute('id', 'composer-background')
      box.setAttribute('data-type', 'unified-composer')
      box.rect = makeRect(240, 620, 720, 80)
      const editor = doc.createElement('div')
      editor.className = 'ProseMirror'
      editor.setAttribute('id', 'prompt-textarea')
      editor.setAttribute('contenteditable', 'true')
      editor.setAttribute('role', 'textbox')
      editor.rect = makeRect(260, 636, 680, 44)
      box.appendChild(editor)
      return { box, editor }
    }
  }
]

function mountUserscript(spec: UserscriptSpec) {
  const clock = new VirtualClock()
  const docTarget = new MockEventTarget()
  const winTarget = new MockEventTarget()

  const html = new MockElement('html')
  html.setConnectedRecursive(true)
  const head = new MockElement('head')
  const body = new MockElement('body')
  html.appendChild(head)
  html.appendChild(body)

  const main = new MockElement('main')
  main.rect = makeRect(0, 0, 1280, 800)
  body.appendChild(main)

  const documentObj: any = {
    documentElement: html,
    head,
    body,
    hidden: false,
    visibilityState: 'visible',
    activeElement: null,
    readyState: 'complete',
    createElement: (tag: string) => new MockElement(tag),
    createElementNS: (_ns: string, tag: string) => new MockElement(tag),
    createTextNode: (text: string) => ({ nodeType: 3, textContent: text }),
    createDocumentFragment: () => new MockElement('fragment'),
    getElementById: (id: string) => html.querySelector(`#${id}`),
    querySelector: (sel: string) => html.querySelector(sel),
    querySelectorAll: (sel: string) => html.querySelectorAll(sel),
    addEventListener: docTarget.addEventListener.bind(docTarget),
    removeEventListener: docTarget.removeEventListener.bind(docTarget),
    dispatchEvent: docTarget.dispatchEvent.bind(docTarget)
  }

  const initialComposer = spec.createComposer(documentObj)
  main.appendChild(initialComposer.box)

  const locationObj = {
    href: spec.initialHref,
    hostname: spec.hostname,
    origin: `https://${spec.hostname}`,
    pathname: '/app/chat-1',
    protocol: 'https:'
  }

  const mutationObservers: Array<{ active: boolean; target: any }> = []
  class MockMutationObserver {
    private entry = { active: false, target: null as any }
    constructor(_cb: (...args: any[]) => void) {
      mutationObservers.push(this.entry)
    }
    observe(target: any): void {
      this.entry.active = true
      this.entry.target = target
    }
    disconnect(): void {
      this.entry.active = false
      this.entry.target = null
    }
    takeRecords(): any[] {
      return []
    }
  }

  const resizeObservers: Array<{ cb: () => void; targets: Set<MockElement> }> = []
  class MockResizeObserver {
    private entry: { cb: () => void; targets: Set<MockElement> }
    constructor(cb: () => void) {
      this.entry = { cb, targets: new Set() }
      resizeObservers.push(this.entry)
    }
    observe(target: MockElement): void {
      this.entry.targets.add(target)
    }
    unobserve(target: MockElement): void {
      this.entry.targets.delete(target)
    }
    disconnect(): void {
      this.entry.targets.clear()
    }
  }

  class MockCSSStyleSheet {
    cssText = ''
    replaceSync(text: string): void {
      this.cssText = text
    }
  }

  class MockEvent {
    type: string
    constructor(type: string) {
      this.type = type
    }
  }

  const storageMap = new Map<string, string>()
  const localStorageObj = {
    getItem: (k: string) => (storageMap.has(k) ? (storageMap.get(k) ?? null) : null),
    setItem: (k: string, v: string) => {
      storageMap.set(k, String(v))
    },
    removeItem: (k: string) => {
      storageMap.delete(k)
    }
  }

  let syncComposerDockCalls = 0

  const windowObj: any = {
    innerWidth: 1280,
    innerHeight: 800,
    document: documentObj,
    location: locationObj,
    navigator: {
      userAgent: 'Mozilla/5.0 Chrome/125.0.0.0',
      platform: 'Linux x86_64',
      clipboard: {}
    },
    performance: {
      now: () => clock.now
    },
    localStorage: localStorageObj,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    MutationObserver: MockMutationObserver,
    ResizeObserver: MockResizeObserver,
    CSSStyleSheet: MockCSSStyleSheet,
    Event: MockEvent,
    CustomEvent: MockEvent,
    Element: MockElement,
    HTMLElement: MockElement,
    Node: MockElement,
    TextEncoder,
    TextDecoder,
    URL,
    console,
    Math,
    Date,
    Set,
    Map,
    WeakSet,
    WeakMap,
    Array,
    Object,
    Number,
    String,
    Boolean,
    Promise,
    RegExp,
    JSON,
    Error,
    TypeError,
    parseFloat,
    parseInt,
    isNaN: Number.isNaN,
    isFinite: Number.isFinite,
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      backgroundColor: 'rgb(255, 255, 255)',
      borderTopWidth: '1px',
      borderRadius: '16px',
      boxShadow: 'none',
      paddingLeft: '0px',
      colorScheme: 'light'
    }),
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {}
    }),
    addEventListener: winTarget.addEventListener.bind(winTarget),
    removeEventListener: winTarget.removeEventListener.bind(winTarget),
    dispatchEvent: winTarget.dispatchEvent.bind(winTarget),
    __recordSyncComposerDock: () => {
      syncComposerDockCalls++
    }
  }
  windowObj.window = windowObj
  windowObj.self = windowObj
  windowObj.top = windowObj
  windowObj.globalThis = windowObj
  windowObj.unsafeWindow = windowObj

  const repoRoot = path.resolve(__dirname, '..', '..')
  const fullPath = path.join(repoRoot, spec.file)
  const rawSource = fs.readFileSync(fullPath, 'utf8')

  const instrumentedSource = rawSource.replace(
    /function syncComposerDock\(([^)]*)\)\s*\{/,
    'function syncComposerDock($1) { __recordSyncComposerDock();'
  )
  assert.notStrictEqual(instrumentedSource, rawSource, `Failed to instrument syncComposerDock in ${spec.file}`)

  const context = vm.createContext(windowObj)
  vm.runInContext(instrumentedSource, context, { filename: spec.file })

  // Advance past initial 8000ms boot watch window + initial rAF so the dock stabilizes
  clock.advanceBy(8200)

  const host = documentObj.getElementById(spec.hostId) as MockElement | null
  assert.ok(host, `${spec.name}: host element #${spec.hostId} should be mounted`)
  const dockBtn = host.shadowRoot?.getElementById(spec.dockBtnId) ?? null
  assert.ok(dockBtn, `${spec.name}: dock button #${spec.dockBtnId} should exist in shadowRoot`)
  assert.strictEqual(
    dockBtn.classList.contains('hidden'),
    false,
    `${spec.name}: dock button should be visible after initial stabilization`
  )

  return {
    clock,
    document: documentObj,
    window: windowObj,
    location: locationObj,
    main,
    composer: initialComposer,
    host,
    dockBtn,
    mutationObservers,
    resizeObservers,
    getSyncCount: () => syncComposerDockCalls,
    resetSyncCount: () => {
      syncComposerDockCalls = 0
    },
    triggerResizeFor: (target: MockElement) => {
      let triggered = false
      for (const ro of resizeObservers) {
        if (ro.targets.has(target)) {
          ro.cb()
          triggered = true
        }
      }
      return triggered
    }
  }
}

describe('Userscript 800ms fallback sweep gating', () => {
  for (const spec of USERSCRIPTS) {
    describe(spec.name, () => {
      it('runs 0 syncComposerDock calls during a 5-second idle window once docked and healthy', () => {
        const env = mountUserscript(spec)
        env.resetSyncCount()

        env.clock.advanceBy(5000)

        assert.strictEqual(
          env.getSyncCount(),
          0,
          `${spec.name}: expected 0 steady-state syncComposerDock calls over 5000ms`
        )
      })

      it('exits immediately on sweep ticks when document.hidden is true or visibilityState is not visible', () => {
        const env = mountUserscript(spec)
        // Make dock unhealthy so a non-guarded sweep tick would run syncComposerDock
        env.dockBtn.classList.add('hidden')
        env.resetSyncCount()

        env.document.hidden = true
        env.document.visibilityState = 'visible'
        env.clock.advanceBy(1600)
        assert.strictEqual(env.getSyncCount(), 0, `${spec.name}: sweep should skip when document.hidden is true`)

        env.document.hidden = false
        env.document.visibilityState = 'hidden'
        env.clock.advanceBy(1600)
        assert.strictEqual(
          env.getSyncCount(),
          0,
          `${spec.name}: sweep should skip when document.visibilityState !== "visible"`
        )
      })

      it('recovers within one 800ms sweep cycle when observedComposerBox disconnects', () => {
        const env = mountUserscript(spec)
        env.resetSyncCount()

        // Disconnect original composer and mount a replacement composer at a new position
        env.composer.box.remove()
        const replacement = spec.createComposer(env.document)
        replacement.box.rect = makeRect(280, 560, 700, 80)
        env.main.appendChild(replacement.box)

        env.clock.advanceBy(800)

        assert.ok(env.getSyncCount() >= 1, `${spec.name}: sweep should run syncComposerDock after anchor disconnect`)
        assert.strictEqual(env.dockBtn.classList.contains('hidden'), false)

        // Once re-docked and healthy, subsequent idle ticks should be silent again
        env.resetSyncCount()
        env.clock.advanceBy(3200)
        assert.strictEqual(env.getSyncCount(), 0, `${spec.name}: should return to 0 calls after re-docking`)
      })

      it('recovers within one 800ms sweep cycle when dockBtn becomes hidden', () => {
        const env = mountUserscript(spec)
        env.dockBtn.classList.add('hidden')
        env.resetSyncCount()

        env.clock.advanceBy(800)

        assert.ok(env.getSyncCount() >= 1, `${spec.name}: sweep should run syncComposerDock when dockBtn is hidden`)
        assert.strictEqual(env.dockBtn.classList.contains('hidden'), false)
      })

      it('detects silent location.href changes on the next 800ms sweep tick even when dock looks healthy', () => {
        const env = mountUserscript(spec)
        env.resetSyncCount()

        env.location.href = `${spec.initialHref}-next`
        env.clock.advanceBy(800)

        assert.ok(
          env.getSyncCount() >= 1,
          `${spec.name}: sweep should call onRouteOrWake/syncComposerDock on silent URL change`
        )
      })

      it('updates dock coordinates via ResizeObserver and scheduleDockSync without relying on sweepTimer', () => {
        const env = mountUserscript(spec)
        const beforeTransform = env.dockBtn.style.transform
        env.resetSyncCount()

        env.composer.box.rect = makeRect(320, 540, 680, 80)
        const observed = env.triggerResizeFor(env.composer.box)
        assert.strictEqual(observed, true, `${spec.name}: ResizeObserver should observe the composer box`)

        // Advance only 32ms (well below SWEEP_MS = 800ms) to flush requestAnimationFrame
        env.clock.advanceBy(32)

        assert.strictEqual(env.getSyncCount(), 1, `${spec.name}: ResizeObserver should trigger scheduleDockSync`)
        assert.notStrictEqual(
          env.dockBtn.style.transform,
          beforeTransform,
          `${spec.name}: dock coordinates should update on composer resize`
        )
      })
    })
  }
})
