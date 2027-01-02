declare function GM_getValue<T = unknown>(name: string, defaultValue?: T): T
declare function GM_setValue(name: string, value: unknown): void
declare function GM_getClipboard(type?: string): string | Promise<string>

declare const GM: {
  getClipboard?: (type?: string) => Promise<string>
}

declare const unsafeWindow: Window & typeof globalThis

declare function cloneInto<T>(
  obj: T,
  targetScope: object,
  options?: { cloneFunctions?: boolean; wrapReflectors?: boolean }
): T

interface Window {
  wrappedJSObject?: Window & typeof globalThis
  navigation?: EventTarget
}
