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

export interface StubEventInit {
  isTrusted?: boolean
  target?: unknown
  bubbles?: boolean
  cancelable?: boolean
  key?: string
  code?: string
  keyCode?: number
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  repeat?: boolean
  isComposing?: boolean
  button?: number
  pointerId?: number
  pointerType?: string
  clientX?: number
  clientY?: number
  persisted?: boolean
  composedPath?: unknown[]
  clipboardData?: {
    getData: (type: string) => string
    files: unknown[]
    items: unknown[]
  }
}

export interface StubEvent {
  type: string
  isTrusted: boolean
  target: unknown
  currentTarget: unknown
  bubbles: boolean
  cancelable: boolean
  defaultPrevented: boolean
  propagationStopped: boolean
  immediatePropagationStopped: boolean
  key: string
  code: string
  keyCode: number
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  repeat: boolean
  isComposing: boolean
  button: number
  pointerId: number
  pointerType: string
  clientX: number
  clientY: number
  persisted: boolean
  clipboardData?: {
    getData: (type: string) => string
    files: unknown[]
    items: unknown[]
  }
  composedPath: () => unknown[]
  preventDefault: () => void
  stopPropagation: () => void
  stopImmediatePropagation: () => void
}

type EventListenerFn = (event: StubEvent) => void

interface ListenerEntry {
  listener: EventListenerFn
  capture: boolean
  once: boolean
}

function normalizeCapture(options?: boolean | { capture?: boolean; once?: boolean; passive?: boolean }): boolean {
  if (typeof options === 'boolean') return options
  return Boolean(options?.capture)
}

function normalizeOnce(options?: boolean | { capture?: boolean; once?: boolean; passive?: boolean }): boolean {
  if (typeof options === 'object' && options !== null) return Boolean(options.once)
  return false
}

export function createStubEvent(type: string, init: StubEventInit = {}): StubEvent {
  const path = init.composedPath ? [...init.composedPath] : init.target ? [init.target] : []
  const event: StubEvent = {
    type,
    isTrusted: init.isTrusted ?? false,
    target: init.target ?? null,
    currentTarget: null,
    bubbles: init.bubbles ?? false,
    cancelable: init.cancelable ?? true,
    defaultPrevented: false,
    propagationStopped: false,
    immediatePropagationStopped: false,
    key: init.key ?? '',
    code: init.code ?? '',
    keyCode: init.keyCode ?? 0,
    altKey: init.altKey ?? false,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    shiftKey: init.shiftKey ?? false,
    repeat: init.repeat ?? false,
    isComposing: init.isComposing ?? false,
    button: init.button ?? 0,
    pointerId: init.pointerId ?? 1,
    pointerType: init.pointerType ?? 'mouse',
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    persisted: init.persisted ?? false,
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

  addEventListener(
    type: string,
    listener: EventListenerFn | null | undefined,
    options?: boolean | { capture?: boolean; once?: boolean; passive?: boolean }
  ): void {
    if (typeof listener !== 'function') return
    const capture = normalizeCapture(options)
    const once = normalizeOnce(options)
    let list = this.listeners.get(type)
    if (!list) {
      list = []
      this.listeners.set(type, list)
    }
    const exists = list.some((entry) => entry.listener === listener && entry.capture === capture)
    if (!exists) {
      list.push({ listener, capture, once })
    }
  }

  removeEventListener(
    type: string,
    listener: EventListenerFn | null | undefined,
    options?: boolean | { capture?: boolean }
  ): void {
    if (typeof listener !== 'function') return
    const list = this.listeners.get(type)
    if (!list) return
    const capture = normalizeCapture(options)
    const idx = list.findIndex((entry) => entry.listener === listener && entry.capture === capture)
    if (idx !== -1) list.splice(idx, 1)
  }

  dispatchEvent(event: StubEvent): boolean {
    if (event.target === null || event.target === undefined) {
      event.target = this
    }
    event.currentTarget = this
    const list = this.listeners.get(event.type)
    if (!list || list.length === 0) return !event.defaultPrevented

    for (const entry of [...list]) {
      if (event.immediatePropagationStopped) break
      if (entry.once) {
        this.removeEventListener(event.type, entry.listener, entry.capture)
      }
      entry.listener(event)
    }
    return !event.defaultPrevented
  }
}

export class StubNode extends StubEventTarget {
  readonly nodeType: number
  parentNode: StubNode | null = null
  readonly childNodes: StubNode[] = []
  ownerDocument: StubDocument | null = null

  constructor(nodeType: number, ownerDocument: StubDocument | null = null) {
    super()
    this.nodeType = nodeType
    this.ownerDocument = ownerDocument
  }

  get parentElement(): StubElement | null {
    return this.parentNode instanceof StubElement ? this.parentNode : null
  }

  get firstChild(): StubNode | null {
    return this.childNodes.length > 0 ? this.childNodes[0] : null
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
    for (const child of this.childNodes) {
      child.parentNode = null
    }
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
    if (child.parentNode) {
      child.parentNode.removeChild(child)
    }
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

function splitSelectorList(selector: string): string[] {
  const parts: string[] = []
  let current = ''
  let quote = ''
  let bracketDepth = 0
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (quote) {
      current += ch
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
    } else if (ch === '[') {
      bracketDepth++
      current += ch
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1)
      current += ch
    } else if (ch === ',' && bracketDepth === 0) {
      if (current.trim()) parts.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

function splitDescendantChain(singleSelector: string): string[] {
  const parts: string[] = []
  let current = ''
  let quote = ''
  let bracketDepth = 0
  for (let i = 0; i < singleSelector.length; i++) {
    const ch = singleSelector[i]
    if (quote) {
      current += ch
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
    } else if (ch === '[') {
      bracketDepth++
      current += ch
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1)
      current += ch
    } else if (/\s/.test(ch) && bracketDepth === 0) {
      if (current) {
        parts.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current) parts.push(current)
  return parts
}

function parseCompoundSelector(compound: string): ParsedCompoundSelector {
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
    if (ch === '#') {
      i++
      let end = i
      while (end < len && /[a-zA-Z0-9_-]/.test(compound[end])) end++
      parsed.id = compound.slice(i, end)
      i = end
    } else if (ch === '.') {
      i++
      let end = i
      while (end < len && /[a-zA-Z0-9_-]/.test(compound[end])) end++
      parsed.classes.push(compound.slice(i, end))
      i = end
    } else if (ch === '[') {
      const closeIdx = compound.indexOf(']', i + 1)
      if (closeIdx === -1) break
      const inner = compound.slice(i + 1, closeIdx).trim()
      const match = inner.match(/^([a-zA-Z0-9_:-]+)(?:\s*(\^=|\$=|\*=|=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?$/)
      if (match) {
        const name = match[1].toLowerCase()
        const operator = (match[2] ?? '') as '' | '=' | '^=' | '$=' | '*='
        const value = match[3] ?? match[4] ?? match[5] ?? ''
        parsed.attrs.push({ name, operator, value })
      }
      i = closeIdx + 1
    } else {
      i++
    }
  }

  return parsed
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

function matchesSingleSelector(el: StubElement, singleSelector: string): boolean {
  const chain = splitDescendantChain(singleSelector)
  if (chain.length === 0) return false
  if (!matchesCompound(el, parseCompoundSelector(chain[chain.length - 1]))) return false

  let cur: StubElement | null = el.parentElement
  for (let idx = chain.length - 2; idx >= 0; idx--) {
    const target = parseCompoundSelector(chain[idx])
    let matched = false
    while (cur) {
      if (matchesCompound(cur, target)) {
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
  const parts = splitSelectorList(selector)
  for (const part of parts) {
    if (matchesSingleSelector(el, part)) return true
  }
  return false
}

function collectMatchingElements(root: StubNode, selector: string, out: StubElement[] = []): StubElement[] {
  for (const child of root.childNodes) {
    if (child instanceof StubElement) {
      if (matchesSelector(child, selector)) out.push(child)
      collectMatchingElements(child, selector, out)
    }
  }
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

function dataAttrToCamel(attr: string): string {
  return attr.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
}

export class StubClassList {
  private readonly owner: StubElement

  constructor(owner: StubElement) {
    this.owner = owner
  }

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
    const list = this.getTokens().filter((t) => !toRemove.has(t))
    this.setTokens(list)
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
  adoptedStyleSheets?: unknown[]

  constructor(host: StubElement, mode: 'open' | 'closed', supportAdoptedStyleSheets: boolean) {
    super(host.ownerDocument)
    this.host = host
    this.mode = mode
    if (supportAdoptedStyleSheets) {
      this.adoptedStyleSheets = []
    }
  }

  getElementById(id: string): StubElement | null {
    return findElementById(this, id)
  }

  querySelector(selector: string): StubElement | null {
    return collectMatchingElements(this, selector)[0] ?? null
  }

  querySelectorAll(selector: string): StubElement[] {
    return collectMatchingElements(this, selector)
  }
}

export class StubElement extends StubNode {
  readonly tagName: string
  private readonly attributes = new Map<string, string>()
  readonly classList: StubClassList
  readonly dataset: Record<string, string | undefined>
  readonly style: Record<string, string> = {}
  computedStyle: Record<string, string> = {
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
  shadowRoot: StubShadowRoot | null = null
  value = ''
  checked = false
  disabled = false
  readOnly = false
  hidden = false
  multiple = false
  selected = false
  private _offsetWidth?: number
  private _offsetHeight?: number
  private _rect: StubRect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }
  private readonly onAttachShadow?: (host: StubElement, mode: 'open' | 'closed', root: StubShadowRoot) => void
  private readonly supportAdoptedStyleSheets: boolean

  constructor(
    tagName: string,
    ownerDocument: StubDocument | null = null,
    options: {
      supportAdoptedStyleSheets?: boolean
      onAttachShadow?: (host: StubElement, mode: 'open' | 'closed', root: StubShadowRoot) => void
    } = {}
  ) {
    super(1, ownerDocument)
    this.tagName = tagName.toUpperCase()
    this.classList = new StubClassList(this)
    this.supportAdoptedStyleSheets = options.supportAdoptedStyleSheets ?? false
    this.onAttachShadow = options.onAttachShadow

    this.dataset = new Proxy<Record<string, string | undefined>>(
      {},
      {
        get: (_target, prop) => {
          if (typeof prop !== 'string') return undefined
          const val = this.getAttribute(camelToDataAttr(prop))
          return val === null ? undefined : val
        },
        set: (_target, prop, value) => {
          if (typeof prop !== 'string') return false
          if (value === undefined) {
            this.removeAttribute(camelToDataAttr(prop))
          } else {
            this.setAttribute(camelToDataAttr(prop), String(value))
          }
          return true
        },
        deleteProperty: (_target, prop) => {
          if (typeof prop !== 'string') return false
          this.removeAttribute(camelToDataAttr(prop))
          return true
        },
        ownKeys: () => {
          const keys: string[] = []
          for (const key of this.attributes.keys()) {
            if (key.startsWith('data-')) keys.push(dataAttrToCamel(key))
          }
          return keys
        },
        getOwnPropertyDescriptor: (_target, prop) => {
          if (typeof prop !== 'string') return undefined
          const val = this.getAttribute(camelToDataAttr(prop))
          if (val === null) return undefined
          return { enumerable: true, configurable: true, value: val }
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

  get title(): string {
    return this.getAttribute('title') ?? ''
  }

  set title(value: string) {
    this.setAttribute('title', value)
  }

  get placeholder(): string {
    return this.getAttribute('placeholder') ?? ''
  }

  set placeholder(value: string) {
    this.setAttribute('placeholder', value)
  }

  get isContentEditable(): boolean {
    const val = this.getAttribute('contenteditable')
    return val === 'true' || val === ''
  }

  get offsetWidth(): number {
    return this._offsetWidth ?? this._rect.width
  }

  set offsetWidth(val: number) {
    this._offsetWidth = val
  }

  get offsetHeight(): number {
    return this._offsetHeight ?? this._rect.height
  }

  set offsetHeight(val: number) {
    this._offsetHeight = val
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
    const val = this.attributes.get(name.toLowerCase())
    return val === undefined ? null : val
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
    const root = new StubShadowRoot(this, mode, this.supportAdoptedStyleSheets)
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

  querySelector(selector: string): StubElement | null {
    return collectMatchingElements(this, selector)[0] ?? null
  }

  querySelectorAll(selector: string): StubElement[] {
    return collectMatchingElements(this, selector)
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
      if (this.ownerDocument) {
        this.ownerDocument.activeElement = enclosingShadow.host
      }
    } else if (this.ownerDocument) {
      this.ownerDocument.activeElement = this
    }
  }

  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body
    }
  }

  click(): void {
    this.dispatchEvent(createStubEvent('click', { isTrusted: false, target: this }))
  }

  select(): void {}

  scrollIntoView(): void {}

  setPointerCapture(): void {}

  releasePointerCapture(): void {}

  hasPointerCapture(): boolean {
    return false
  }
}

export class StubDocument extends StubNode {
  readonly documentElement: StubElement
  body: StubElement | null
  activeElement: StubElement | null = null
  visibilityState: 'visible' | 'hidden' = 'visible'
  private readonly supportAdoptedStyleSheets: boolean
  private readonly onAttachShadow?: (host: StubElement, mode: 'open' | 'closed', root: StubShadowRoot) => void

  constructor(
    options: {
      supportAdoptedStyleSheets?: boolean
      onAttachShadow?: (host: StubElement, mode: 'open' | 'closed', root: StubShadowRoot) => void
      viewportWidth?: number
      viewportHeight?: number
    } = {}
  ) {
    super(9, null)
    this.ownerDocument = this
    this.supportAdoptedStyleSheets = options.supportAdoptedStyleSheets ?? false
    this.onAttachShadow = options.onAttachShadow

    this.documentElement = this.createElement('html')
    this.documentElement.setRect({
      left: 0,
      top: 0,
      width: options.viewportWidth ?? 1280,
      height: options.viewportHeight ?? 800
    })
    this.appendChild(this.documentElement)

    this.body = this.createElement('body')
    this.body.setRect({
      left: 0,
      top: 0,
      width: options.viewportWidth ?? 1280,
      height: options.viewportHeight ?? 800
    })
    this.documentElement.appendChild(this.body)
    this.activeElement = this.body
  }

  createElement(tagName: string): StubElement {
    return new StubElement(tagName, this, {
      supportAdoptedStyleSheets: this.supportAdoptedStyleSheets,
      onAttachShadow: this.onAttachShadow
    })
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

  querySelector(selector: string): StubElement | null {
    return collectMatchingElements(this, selector)[0] ?? null
  }

  querySelectorAll(selector: string): StubElement[] {
    return collectMatchingElements(this, selector)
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

  matchMedia(_query: string): {
    matches: boolean
    addEventListener: () => void
    removeEventListener: () => void
    addListener: () => void
  } {
    return {
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {}
    }
  }

  getSelection(): null {
    return null
  }
}

export class StubMutationObserver {
  private readonly callback: (records: unknown[], observer: StubMutationObserver) => void
  readonly observed = new Set<unknown>()

  constructor(callback: (records: unknown[], observer: StubMutationObserver) => void) {
    this.callback = callback
  }

  observe(target: unknown): void {
    this.observed.add(target)
  }

  disconnect(): void {
    this.observed.clear()
  }

  takeRecords(): unknown[] {
    return []
  }

  trigger(records: unknown[] = []): void {
    if (this.observed.size === 0) return
    this.callback(records, this)
  }
}

export class StubResizeObserver {
  private readonly callback: (entries: unknown[], observer: StubResizeObserver) => void
  readonly observed = new Set<unknown>()

  constructor(callback: (entries: unknown[], observer: StubResizeObserver) => void) {
    this.callback = callback
  }

  observe(target: unknown): void {
    this.observed.add(target)
  }

  unobserve(target: unknown): void {
    this.observed.delete(target)
  }

  disconnect(): void {
    this.observed.clear()
  }

  trigger(entries: unknown[] = []): void {
    if (this.observed.size === 0) return
    this.callback(entries, this)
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
  mutationObservers: StubMutationObserver[]
  resizeObservers: StubResizeObserver[]
  storage: Map<string, string>
  sandboxGlobals: Record<string, unknown>
  cleanup: () => void
}

export function createDomEnvironment(
  hostname: string,
  options: {
    viewportWidth?: number
    viewportHeight?: number
    supportAdoptedStyleSheets?: boolean
    compressionStream?: unknown
    clipboardReadText?: () => Promise<string>
  } = {}
): DomEnvironment {
  const viewportWidth = options.viewportWidth ?? 1280
  const viewportHeight = options.viewportHeight ?? 800
  const attachShadowCalls: AttachShadowRecord[] = []
  const mutationObservers: StubMutationObserver[] = []
  const resizeObservers: StubResizeObserver[] = []
  const storage = new Map<string, string>()

  const activeTimeouts = new Set<ReturnType<typeof setTimeout>>()
  const activeIntervals = new Set<ReturnType<typeof setInterval>>()
  let rafSeq = 0
  const activeRafs = new Map<number, ReturnType<typeof setTimeout>>()

  const document = new StubDocument({
    viewportWidth,
    viewportHeight,
    supportAdoptedStyleSheets: options.supportAdoptedStyleSheets ?? false,
    onAttachShadow: (host, mode, root) => {
      attachShadowCalls.push({ host, mode, root })
    }
  })

  // Expose clientWidth / clientHeight on documentElement
  Object.defineProperty(document.documentElement, 'clientWidth', {
    get: () => viewportWidth,
    configurable: true
  })
  Object.defineProperty(document.documentElement, 'clientHeight', {
    get: () => viewportHeight,
    configurable: true
  })

  const window = new StubWindow(document, hostname, viewportWidth, viewportHeight)

  class TrackedMutationObserver extends StubMutationObserver {
    constructor(cb: (records: unknown[], observer: StubMutationObserver) => void) {
      super(cb)
      mutationObservers.push(this)
    }
  }

  class TrackedResizeObserver extends StubResizeObserver {
    constructor(cb: (entries: unknown[], observer: StubResizeObserver) => void) {
      super(cb)
      resizeObservers.push(this)
    }
  }

  const trackedSetTimeout = (fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    const id = setTimeout(() => {
      activeTimeouts.delete(id)
      fn(...args)
    }, delay)
    activeTimeouts.add(id)
    return id
  }

  const trackedClearTimeout = (id?: ReturnType<typeof setTimeout>) => {
    if (id !== undefined) {
      activeTimeouts.delete(id)
      clearTimeout(id)
    }
  }

  const trackedSetInterval = (fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    const id = setInterval(fn, delay, ...args)
    activeIntervals.add(id)
    return id
  }

  const trackedClearInterval = (id?: ReturnType<typeof setInterval>) => {
    if (id !== undefined) {
      activeIntervals.delete(id)
      clearInterval(id)
    }
  }

  const trackedRequestAnimationFrame = (cb: (ts: number) => void): number => {
    const id = ++rafSeq
    const timer = setTimeout(() => {
      activeRafs.delete(id)
      cb(performance.now())
    }, 0)
    activeRafs.set(id, timer)
    return id
  }

  const trackedCancelAnimationFrame = (id: number): void => {
    const timer = activeRafs.get(id)
    if (timer !== undefined) {
      clearTimeout(timer)
      activeRafs.delete(id)
    }
  }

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
  const StubURL = {
    createObjectURL: () => `blob:stub-${++blobUrlSeq}`,
    revokeObjectURL: () => {}
  }

  const noop = () => {}
  const silentConsole = {
    log: noop,
    info: noop,
    warn: noop,
    error: noop,
    debug: noop
  }

  const sandboxGlobals: Record<string, unknown> = {
    window,
    document,
    location: window.location,
    navigator: {
      userAgent: 'Mozilla/5.0 Chrome/120.0.0.0',
      platform: 'Linux x86_64',
      clipboard: {
        readText: options.clipboardReadText ?? (async () => '')
      }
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
    getComputedStyle: (el: unknown) => {
      if (el instanceof StubElement) {
        return { ...el.computedStyle, ...el.style }
      }
      return {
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
    },
    Event: function StubDomEvent(type: string, init?: StubEventInit) {
      return createStubEvent(type, init)
    },
    Node: StubNode,
    Element: StubElement,
    HTMLElement: StubElement,
    MutationObserver: TrackedMutationObserver,
    ResizeObserver: TrackedResizeObserver,
    URL: StubURL,
    TextEncoder,
    TextDecoder,
    Blob,
    File,
    DataView,
    Uint8Array,
    Uint32Array,
    CompressionStream:
      'compressionStream' in options
        ? options.compressionStream
        : (globalThis as Record<string, unknown>).CompressionStream,
    Response,
    performance,
    Date,
    console: silentConsole,
    setTimeout: trackedSetTimeout,
    clearTimeout: trackedClearTimeout,
    setInterval: trackedSetInterval,
    clearInterval: trackedClearInterval,
    requestAnimationFrame: trackedRequestAnimationFrame,
    cancelAnimationFrame: trackedCancelAnimationFrame
  }

  return {
    document,
    window,
    attachShadowCalls,
    mutationObservers,
    resizeObservers,
    storage,
    sandboxGlobals,
    cleanup
  }
}
