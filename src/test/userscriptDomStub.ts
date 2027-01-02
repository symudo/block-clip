export interface StubRect {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
  x: number
  y: number
}

export interface StubClipboardData {
  getData: (type: string) => string
  files: unknown[]
  items: unknown[]
}

export interface StubEventInit {
  isTrusted?: boolean
  target?: unknown
  key?: string
  code?: string
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  composedPath?: unknown[]
  clipboardData?: StubClipboardData
}

export interface StubEvent {
  type: string
  isTrusted: boolean
  target: unknown
  currentTarget: unknown
  defaultPrevented: boolean
  propagationStopped: boolean
  immediatePropagationStopped: boolean
  key: string
  code: string
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  repeat: boolean
  isComposing: boolean
  clipboardData?: StubClipboardData
  composedPath: () => unknown[]
  preventDefault: () => void
  stopPropagation: () => void
  stopImmediatePropagation: () => void
}

type EventListenerFn = (event: StubEvent) => void
type ListenerOptions = boolean | { capture?: boolean; once?: boolean; passive?: boolean }

interface ListenerEntry {
  listener: EventListenerFn
  capture: boolean
  once: boolean
}

const DEFAULT_COMPUTED_STYLE: Readonly<Record<string, string>> = {
  display: 'block',
  visibility: 'visible',
  opacity: '1',
  backgroundColor: 'rgba(0, 0, 0, 0)',
  borderTopLeftRadius: '0px',
  borderLeftWidth: '0px',
  borderTopWidth: '0px',
  boxShadow: 'none',
  paddingLeft: '0px'
}

function normalizeCapture(options?: ListenerOptions): boolean {
  return typeof options === 'boolean' ? options : Boolean(options?.capture)
}

export function createStubEvent(type: string, init: StubEventInit = {}): StubEvent {
  const path = init.composedPath ? [...init.composedPath] : init.target ? [init.target] : []
  const event: StubEvent = {
    type,
    isTrusted: init.isTrusted ?? false,
    target: init.target ?? null,
    currentTarget: null,
    defaultPrevented: false,
    propagationStopped: false,
    immediatePropagationStopped: false,
    key: init.key ?? '',
    code: init.code ?? '',
    altKey: init.altKey ?? false,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    shiftKey: init.shiftKey ?? false,
    repeat: false,
    isComposing: false,
    clipboardData: init.clipboardData,
    composedPath: () => [...path],
    preventDefault: () => {
      event.defaultPrevented = true
    },
    stopPropagation: () => {
      event.propagationStopped = true
    },
    stopImmediatePropagation: () => {
      event.propagationStopped = true
      event.immediatePropagationStopped = true
    }
  }
  return event
}

export class StubEventTarget {
  private readonly listeners = new Map<string, ListenerEntry[]>()

  addEventListener(type: string, listener: EventListenerFn | null | undefined, options?: ListenerOptions): void {
    if (typeof listener !== 'function') return
    const capture = normalizeCapture(options)
    const once = typeof options === 'object' && options !== null ? Boolean(options.once) : false
    let list = this.listeners.get(type)
    if (!list) {
      list = []
      this.listeners.set(type, list)
    }
    if (!list.some((entry) => entry.listener === listener && entry.capture === capture)) {
      list.push({ listener, capture, once })
    }
  }

  removeEventListener(type: string, listener: EventListenerFn | null | undefined, options?: ListenerOptions): void {
    if (typeof listener !== 'function') return
    const list = this.listeners.get(type)
    if (!list) return
    const capture = normalizeCapture(options)
    const idx = list.findIndex((entry) => entry.listener === listener && entry.capture === capture)
    if (idx !== -1) list.splice(idx, 1)
  }

  dispatchEvent(event: StubEvent): boolean {
    if (event.target === null || event.target === undefined) event.target = this
    event.currentTarget = this
    const list = this.listeners.get(event.type)
    if (!list || list.length === 0) return !event.defaultPrevented

    for (const entry of [...list]) {
      if (event.immediatePropagationStopped) break
      if (entry.once) this.removeEventListener(event.type, entry.listener, entry.capture)
      entry.listener(event)
    }
    return !event.defaultPrevented
  }
}

export class StubNode extends StubEventTarget {
  readonly nodeType: number
  parentNode: StubNode | null = null
  readonly childNodes: StubNode[] = []
  ownerDocument: StubDocument | null

  constructor(nodeType: number, ownerDocument: StubDocument | null = null) {
    super()
    this.nodeType = nodeType
    this.ownerDocument = ownerDocument
  }

  get parentElement(): StubElement | null {
    return this.parentNode instanceof StubElement ? this.parentNode : null
  }

  get firstChild(): StubNode | null {
    return this.childNodes[0] ?? null
  }

  get isConnected(): boolean {
    let cur: StubNode | null = this
    while (cur) {
      if (cur instanceof StubDocument) return true
      if (cur instanceof StubShadowRoot) return cur.host.isConnected
      cur = cur.parentNode
    }
    return false
  }

  get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value: string) {
    for (const child of this.childNodes) child.parentNode = null
    this.childNodes.length = 0
    if (value) {
      const textNode = new StubTextNode(String(value), this.ownerDocument)
      textNode.parentNode = this
      this.childNodes.push(textNode)
    }
  }

  appendChild<T extends StubNode>(child: T): T {
    if (child instanceof StubDocumentFragment && !(child instanceof StubShadowRoot)) {
      for (const grandChild of [...child.childNodes]) {
        child.removeChild(grandChild)
        this.appendChild(grandChild)
      }
      return child
    }
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  removeChild<T extends StubNode>(child: T): T {
    const idx = this.childNodes.indexOf(child)
    if (idx !== -1) {
      this.childNodes.splice(idx, 1)
      child.parentNode = null
    }
    return child
  }

  contains(other: unknown): boolean {
    if (!(other instanceof StubNode)) return false
    let cur: StubNode | null = other
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
    return false
  }

  querySelector(selector: string): StubElement | null {
    return collectMatchingElements(this, selector)[0] ?? null
  }

  querySelectorAll(selector: string): StubElement[] {
    return collectMatchingElements(this, selector)
  }
}

export class StubTextNode extends StubNode {
  private _data: string

  constructor(data: string, ownerDocument: StubDocument | null = null) {
    super(3, ownerDocument)
    this._data = data
  }

  override get textContent(): string {
    return this._data
  }

  override set textContent(value: string) {
    this._data = String(value)
  }
}

export class StubDocumentFragment extends StubNode {
  constructor(ownerDocument: StubDocument | null = null) {
    super(11, ownerDocument)
  }
}

interface ParsedAttrSelector {
  name: string
  operator: '' | '=' | '^=' | '$=' | '*='
  value: string
}

interface ParsedCompoundSelector {
  tag: string | null
  id: string | null
  classes: string[]
  attrs: ParsedAttrSelector[]
}

const UNSUPPORTED_COMBINATORS = new Set(['>', '+', '~'])

function tokenizeSelectorList(selector: string): string[][] {
  const trimmed = selector.trim()
  if (!trimmed) throw new Error('Invalid empty CSS selector')

  const chains: string[][] = []
  let chain: string[] = []
  let token = ''
  let quote = ''
  let bracketDepth = 0

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (quote) {
      token += ch
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      token += ch
    } else if (ch === '[') {
      bracketDepth++
      token += ch
    } else if (ch === ']') {
      if (bracketDepth === 0) throw new Error(`Unmatched "]" in CSS selector "${selector}"`)
      bracketDepth--
      token += ch
    } else if (bracketDepth === 0 && UNSUPPORTED_COMBINATORS.has(ch)) {
      throw new Error(`Unsupported CSS selector combinator "${ch}" in "${selector}"`)
    } else if (bracketDepth === 0 && ch === ':') {
      throw new Error(`Unsupported CSS pseudo-class/element in "${selector}"`)
    } else if (bracketDepth === 0 && ch === ',') {
      if (token) {
        chain.push(token)
        token = ''
      }
      if (chain.length === 0) throw new Error(`Empty selector segment in "${selector}"`)
      chains.push(chain)
      chain = []
    } else if (bracketDepth === 0 && /\s/.test(ch)) {
      if (token) {
        chain.push(token)
        token = ''
      }
    } else {
      token += ch
    }
  }

  if (quote) throw new Error(`Unclosed string literal in CSS selector "${selector}"`)
  if (bracketDepth !== 0) throw new Error(`Unclosed "[" in CSS selector "${selector}"`)
  if (token) chain.push(token)
  if (chain.length === 0) throw new Error(`Trailing comma in CSS selector "${selector}"`)
  chains.push(chain)
  return chains
}

function findAttributeClose(compound: string, openIdx: number): number {
  let quote = ''
  for (let i = openIdx + 1; i < compound.length; i++) {
    const ch = compound[i]
    if (quote) {
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === ']') return i
  }
  return -1
}

function parseCompoundSelector(compound: string, fullSelector: string): ParsedCompoundSelector {
  const parsed: ParsedCompoundSelector = { tag: null, id: null, classes: [], attrs: [] }
  let i = 0
  const len = compound.length

  if (i < len && compound[i] === '*') {
    parsed.tag = '*'
    i++
  } else if (i < len && /[a-zA-Z]/.test(compound[i])) {
    let end = i
    while (end < len && /[a-zA-Z0-9_-]/.test(compound[end])) end++
    parsed.tag = compound.slice(i, end).toUpperCase()
    i = end
  }

  while (i < len) {
    const ch = compound[i]
    if (ch === '#' || ch === '.') {
      i++
      let end = i
      while (end < len && /[a-zA-Z0-9_-]/.test(compound[end])) end++
      if (end === i) {
        throw new Error(`Invalid empty ${ch === '#' ? 'ID' : 'class'} selector in "${fullSelector}"`)
      }
      const ident = compound.slice(i, end)
      if (ch === '#') parsed.id = ident
      else parsed.classes.push(ident)
      i = end
    } else if (ch === '[') {
      const closeIdx = findAttributeClose(compound, i)
      if (closeIdx === -1) throw new Error(`Unclosed attribute selector in "${fullSelector}"`)
      const inner = compound.slice(i + 1, closeIdx).trim()
      const match = inner.match(/^([a-zA-Z0-9_:-]+)(?:\s*(\^=|\$=|\*=|=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]"'=<>`]+)))?$/)
      if (!match) throw new Error(`Unsupported attribute selector "[${inner}]" in "${fullSelector}"`)
      parsed.attrs.push({
        name: match[1].toLowerCase(),
        operator: (match[2] ?? '') as '' | '=' | '^=' | '$=' | '*=',
        value: match[3] ?? match[4] ?? match[5] ?? ''
      })
      i = closeIdx + 1
    } else {
      throw new Error(`Unsupported CSS selector syntax "${compound.slice(i)}" in "${fullSelector}"`)
    }
  }

  if (parsed.tag === null && parsed.id === null && parsed.classes.length === 0 && parsed.attrs.length === 0) {
    throw new Error(`Empty compound selector in "${fullSelector}"`)
  }
  return parsed
}

function parseSelectorList(selector: string): ParsedCompoundSelector[][] {
  return tokenizeSelectorList(selector).map((chain) =>
    chain.map((compound) => parseCompoundSelector(compound, selector))
  )
}

function matchesCompound(el: StubElement, parsed: ParsedCompoundSelector): boolean {
  if (parsed.tag && parsed.tag !== '*' && el.tagName !== parsed.tag) return false
  if (parsed.id !== null && el.id !== parsed.id) return false
  for (const cls of parsed.classes) {
    if (!el.classList.contains(cls)) return false
  }
  for (const attr of parsed.attrs) {
    const actual = el.getAttribute(attr.name)
    if (actual === null) return false
    if (attr.operator === '=' && actual !== attr.value) return false
    if (attr.operator === '^=' && !actual.startsWith(attr.value)) return false
    if (attr.operator === '$=' && !actual.endsWith(attr.value)) return false
    if (attr.operator === '*=' && !actual.includes(attr.value)) return false
  }
  return true
}

function matchesChain(el: StubElement, chain: ParsedCompoundSelector[]): boolean {
  if (!matchesCompound(el, chain[chain.length - 1])) return false
  let cur: StubElement | null = el.parentElement
  for (let idx = chain.length - 2; idx >= 0; idx--) {
    let matched = false
    while (cur) {
      if (matchesCompound(cur, chain[idx])) {
        matched = true
        cur = cur.parentElement
        break
      }
      cur = cur.parentElement
    }
    if (!matched) return false
  }
  return true
}

export function matchesSelector(el: StubElement, selector: string): boolean {
  return parseSelectorList(selector).some((chain) => matchesChain(el, chain))
}

function collectMatchingElements(root: StubNode, selector: string): StubElement[] {
  const chains = parseSelectorList(selector)
  const out: StubElement[] = []
  const visit = (node: StubNode) => {
    for (const child of node.childNodes) {
      if (child instanceof StubElement) {
        if (chains.some((chain) => matchesChain(child, chain))) out.push(child)
        visit(child)
      }
    }
  }
  visit(root)
  return out
}

function findElementById(root: StubNode, id: string): StubElement | null {
  for (const child of root.childNodes) {
    if (child instanceof StubElement) {
      if (child.id === id) return child
      const nested = findElementById(child, id)
      if (nested) return nested
    }
  }
  return null
}

function camelToDataAttr(prop: string): string {
  return `data-${prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`
}

export class StubClassList {
  constructor(private readonly owner: StubElement) {}

  private getTokens(): string[] {
    const raw = this.owner.getAttribute('class') ?? ''
    return raw.trim() ? raw.trim().split(/\s+/) : []
  }

  private setTokens(tokens: string[]): void {
    this.owner.setAttribute('class', tokens.join(' '))
  }

  add(...tokens: string[]): void {
    const list = this.getTokens()
    for (const token of tokens) {
      if (token && !list.includes(token)) list.push(token)
    }
    this.setTokens(list)
  }

  remove(...tokens: string[]): void {
    const toRemove = new Set(tokens)
    this.setTokens(this.getTokens().filter((t) => !toRemove.has(t)))
  }

  contains(token: string): boolean {
    return this.getTokens().includes(token)
  }

  toggle(token: string, force?: boolean): boolean {
    const has = this.contains(token)
    const shouldHave = force !== undefined ? force : !has
    if (shouldHave && !has) this.add(token)
    else if (!shouldHave && has) this.remove(token)
    return shouldHave
  }
}

const CLOSED_SHADOW_MAP = new WeakMap<StubElement, StubShadowRoot>()

export function getClosedShadowRoot(el: StubElement): StubShadowRoot | null {
  return CLOSED_SHADOW_MAP.get(el) ?? null
}

export class StubShadowRoot extends StubDocumentFragment {
  readonly mode: 'open' | 'closed'
  readonly host: StubElement
  activeElement: StubElement | null = null

  constructor(host: StubElement, mode: 'open' | 'closed') {
    super(host.ownerDocument)
    this.host = host
    this.mode = mode
  }
}

type AttachShadowCallback = (host: StubElement, mode: 'open' | 'closed', root: StubShadowRoot) => void

export class StubElement extends StubNode {
  readonly tagName: string
  private readonly attributes = new Map<string, string>()
  readonly classList: StubClassList
  readonly dataset: Record<string, string | undefined>
  readonly style: Record<string, string> = {}
  computedStyle: Record<string, string> = { ...DEFAULT_COMPUTED_STYLE }
  shadowRoot: StubShadowRoot | null = null
  value = ''
  checked = false
  disabled = false
  readOnly = false
  hidden = false
  multiple = false
  selected = false
  title = ''
  placeholder = ''
  private _rect: StubRect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }
  private readonly onAttachShadow?: AttachShadowCallback

  constructor(tagName: string, ownerDocument: StubDocument | null = null, onAttachShadow?: AttachShadowCallback) {
    super(1, ownerDocument)
    this.tagName = tagName.toUpperCase()
    this.classList = new StubClassList(this)
    this.onAttachShadow = onAttachShadow

    this.dataset = new Proxy<Record<string, string | undefined>>(
      {},
      {
        get: (_target, prop) =>
          typeof prop === 'string' ? (this.getAttribute(camelToDataAttr(prop)) ?? undefined) : undefined,
        set: (_target, prop, value) => {
          if (typeof prop !== 'string') return false
          if (value === undefined) this.removeAttribute(camelToDataAttr(prop))
          else this.setAttribute(camelToDataAttr(prop), String(value))
          return true
        },
        deleteProperty: (_target, prop) => {
          if (typeof prop !== 'string') return false
          this.removeAttribute(camelToDataAttr(prop))
          return true
        }
      }
    )
  }

  get children(): StubElement[] {
    return this.childNodes.filter((n): n is StubElement => n instanceof StubElement)
  }

  get id(): string {
    return this.getAttribute('id') ?? ''
  }

  set id(value: string) {
    this.setAttribute('id', value)
  }

  get className(): string {
    return this.getAttribute('class') ?? ''
  }

  set className(value: string) {
    this.setAttribute('class', value)
  }

  get type(): string {
    return this.getAttribute('type') ?? ''
  }

  set type(value: string) {
    this.setAttribute('type', value)
  }

  get isContentEditable(): boolean {
    const val = this.getAttribute('contenteditable')
    return val === 'true' || val === ''
  }

  get offsetWidth(): number {
    return this._rect.width
  }

  get offsetHeight(): number {
    return this._rect.height
  }

  setRect(rect: Partial<StubRect>): void {
    const left = rect.left ?? rect.x ?? this._rect.left
    const top = rect.top ?? rect.y ?? this._rect.top
    const width = rect.width ?? (rect.right !== undefined ? rect.right - left : this._rect.width)
    const height = rect.height ?? (rect.bottom !== undefined ? rect.bottom - top : this._rect.height)
    this._rect = {
      left,
      top,
      right: rect.right ?? left + width,
      bottom: rect.bottom ?? top + height,
      width,
      height,
      x: left,
      y: top
    }
  }

  getBoundingClientRect(): StubRect {
    return { ...this._rect }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name.toLowerCase(), String(value))
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name.toLowerCase())
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase())
  }

  attachShadow(init: { mode: 'open' | 'closed' }): StubShadowRoot {
    if (CLOSED_SHADOW_MAP.has(this) || this.shadowRoot) {
      throw new Error('Shadow root cannot be created on a host which already hosts a shadow tree.')
    }
    const mode = init.mode === 'open' ? 'open' : 'closed'
    const root = new StubShadowRoot(this, mode)
    if (mode === 'open') {
      this.shadowRoot = root
    } else {
      this.shadowRoot = null
      CLOSED_SHADOW_MAP.set(this, root)
    }
    this.onAttachShadow?.(this, mode, root)
    return root
  }

  matches(selector: string): boolean {
    return matchesSelector(this, selector)
  }

  closest(selector: string): StubElement | null {
    let cur: StubElement | null = this
    while (cur) {
      if (matchesSelector(cur, selector)) return cur
      cur = cur.parentElement
    }
    return null
  }

  focus(): void {
    let cur: StubNode | null = this
    let enclosingShadow: StubShadowRoot | null = null
    while (cur) {
      if (cur instanceof StubShadowRoot) {
        enclosingShadow = cur
        break
      }
      cur = cur.parentNode
    }
    if (enclosingShadow) {
      enclosingShadow.activeElement = this
      if (this.ownerDocument) this.ownerDocument.activeElement = enclosingShadow.host
    } else if (this.ownerDocument) {
      this.ownerDocument.activeElement = this
    }
  }
}

export class StubDocument extends StubNode {
  readonly documentElement: StubElement
  body: StubElement | null
  activeElement: StubElement | null = null
  visibilityState: 'visible' | 'hidden' = 'visible'
  private readonly onAttachShadow?: AttachShadowCallback

  constructor(
    options: { onAttachShadow?: AttachShadowCallback; viewportWidth?: number; viewportHeight?: number } = {}
  ) {
    super(9, null)
    this.ownerDocument = this
    this.onAttachShadow = options.onAttachShadow

    const width = options.viewportWidth ?? 1280
    const height = options.viewportHeight ?? 800
    this.documentElement = this.createElement('html')
    this.documentElement.setRect({ left: 0, top: 0, width, height })
    Object.defineProperties(this.documentElement, {
      clientWidth: { get: () => width, configurable: true },
      clientHeight: { get: () => height, configurable: true }
    })
    this.appendChild(this.documentElement)

    this.body = this.createElement('body')
    this.body.setRect({ left: 0, top: 0, width, height })
    this.documentElement.appendChild(this.body)
    this.activeElement = this.body
  }

  createElement(tagName: string): StubElement {
    return new StubElement(tagName, this, this.onAttachShadow)
  }

  createTextNode(text: string): StubTextNode {
    return new StubTextNode(text, this)
  }

  createDocumentFragment(): StubDocumentFragment {
    return new StubDocumentFragment(this)
  }

  getElementById(id: string): StubElement | null {
    return findElementById(this, id)
  }
}

export class StubWindow extends StubEventTarget {
  innerWidth: number
  innerHeight: number
  top: StubWindow
  self: StubWindow
  document: StubDocument
  location: { hostname: string; href: string }

  constructor(document: StubDocument, hostname: string, viewportWidth = 1280, viewportHeight = 800) {
    super()
    this.document = document
    this.innerWidth = viewportWidth
    this.innerHeight = viewportHeight
    this.location = { hostname, href: `https://${hostname}/` }
    this.top = this
    this.self = this
  }

  matchMedia(_query: string) {
    return { matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {} }
  }

  getSelection(): null {
    return null
  }
}

export class StubObserver {
  readonly observed = new Set<unknown>()

  constructor(private readonly callback: (records: unknown[], observer: StubObserver) => void) {}

  observe(target: unknown): void {
    this.observed.add(target)
  }

  disconnect(): void {
    this.observed.clear()
  }

  trigger(records: unknown[] = []): void {
    if (this.observed.size > 0) this.callback(records, this)
  }
}

function createTrackedObserverClass(bucket: StubObserver[]) {
  return class TrackedObserver extends StubObserver {
    constructor(cb: (records: unknown[], observer: StubObserver) => void) {
      super(cb)
      bucket.push(this)
    }
  }
}

export interface AttachShadowRecord {
  host: StubElement
  mode: 'open' | 'closed'
  root: StubShadowRoot
}

export interface DomEnvironment {
  document: StubDocument
  window: StubWindow
  attachShadowCalls: AttachShadowRecord[]
  mutationObservers: StubObserver[]
  resizeObservers: StubObserver[]
  sandboxGlobals: Record<string, unknown>
  cleanup: () => void
}

export function createDomEnvironment(
  hostname: string,
  options: {
    viewportWidth?: number
    viewportHeight?: number
    clipboardReadText?: () => Promise<string>
  } = {}
): DomEnvironment {
  const viewportWidth = options.viewportWidth ?? 1280
  const viewportHeight = options.viewportHeight ?? 800
  const attachShadowCalls: AttachShadowRecord[] = []
  const mutationObservers: StubObserver[] = []
  const resizeObservers: StubObserver[] = []
  const storage = new Map<string, string>()

  const activeTimeouts = new Set<ReturnType<typeof setTimeout>>()
  const activeIntervals = new Set<ReturnType<typeof setInterval>>()
  const activeRafs = new Map<number, ReturnType<typeof setTimeout>>()
  let rafSeq = 0

  const document = new StubDocument({
    viewportWidth,
    viewportHeight,
    onAttachShadow: (host, mode, root) => attachShadowCalls.push({ host, mode, root })
  })
  const window = new StubWindow(document, hostname, viewportWidth, viewportHeight)

  const cleanup = () => {
    for (const id of activeTimeouts) clearTimeout(id)
    activeTimeouts.clear()
    for (const id of activeIntervals) clearInterval(id)
    activeIntervals.clear()
    for (const timer of activeRafs.values()) clearTimeout(timer)
    activeRafs.clear()
    for (const obs of mutationObservers) obs.disconnect()
    for (const obs of resizeObservers) obs.disconnect()
  }

  let blobUrlSeq = 0
  const noop = () => {}

  const sandboxGlobals: Record<string, unknown> = {
    window,
    document,
    location: window.location,
    navigator: {
      userAgent: 'Mozilla/5.0 Chrome/120.0.0.0',
      platform: 'Linux x86_64',
      clipboard: { readText: options.clipboardReadText ?? (async () => '') }
    },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, val: string) => {
        storage.set(key, String(val))
      },
      removeItem: (key: string) => {
        storage.delete(key)
      }
    },
    getComputedStyle: (el: unknown) =>
      el instanceof StubElement ? { ...el.computedStyle, ...el.style } : { ...DEFAULT_COMPUTED_STYLE },
    Event: function StubDomEvent(type: string, init?: StubEventInit) {
      return createStubEvent(type, init)
    },
    Node: StubNode,
    Element: StubElement,
    HTMLElement: StubElement,
    MutationObserver: createTrackedObserverClass(mutationObservers),
    ResizeObserver: createTrackedObserverClass(resizeObservers),
    URL: {
      createObjectURL: () => `blob:stub-${++blobUrlSeq}`,
      revokeObjectURL: noop
    },
    TextEncoder,
    TextDecoder,
    Blob,
    File,
    DataView,
    Uint8Array,
    Uint32Array,
    CompressionStream: (globalThis as Record<string, unknown>).CompressionStream,
    Response,
    performance,
    Date,
    console: { log: noop, info: noop, warn: noop, error: noop, debug: noop },
    setTimeout: (fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      const id = setTimeout(() => {
        activeTimeouts.delete(id)
        fn(...args)
      }, delay)
      activeTimeouts.add(id)
      return id
    },
    clearTimeout: (id?: ReturnType<typeof setTimeout>) => {
      if (id !== undefined) {
        activeTimeouts.delete(id)
        clearTimeout(id)
      }
    },
    setInterval: (fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      const id = setInterval(fn, delay, ...args)
      activeIntervals.add(id)
      return id
    },
    clearInterval: (id?: ReturnType<typeof setInterval>) => {
      if (id !== undefined) {
        activeIntervals.delete(id)
        clearInterval(id)
      }
    },
    requestAnimationFrame: (cb: (ts: number) => void): number => {
      const id = ++rafSeq
      const timer = setTimeout(() => {
        activeRafs.delete(id)
        cb(performance.now())
      }, 0)
      activeRafs.set(id, timer)
      return id
    },
    cancelAnimationFrame: (id: number): void => {
      const timer = activeRafs.get(id)
      if (timer !== undefined) {
        clearTimeout(timer)
        activeRafs.delete(id)
      }
    }
  }

  return {
    document,
    window,
    attachShadowCalls,
    mutationObservers,
    resizeObservers,
    sandboxGlobals,
    cleanup
  }
}
