export const extApi: any =
  typeof (globalThis as any).browser !== 'undefined' ? (globalThis as any).browser : (globalThis as any).chrome

export const isFirefoxRuntime = (): boolean =>
  typeof (globalThis as any).browser !== 'undefined' &&
  typeof (globalThis as any).browser?.sidebarAction !== 'undefined'

export function storageGet<T>(key: string): Promise<T | undefined> {
  return new Promise((resolve) => {
    try {
      const res = extApi?.storage?.local?.get(key, (items: Record<string, unknown>) => {
        resolve(items?.[key] as T | undefined)
      })
      if (res && typeof res.then === 'function') {
        res
          .then((items: Record<string, unknown>) => resolve(items?.[key] as T | undefined))
          .catch(() => resolve(undefined))
      }
    } catch {
      resolve(undefined)
    }
  })
}

export function storageSet(key: string, value: unknown): Promise<void> {
  return new Promise((resolve) => {
    try {
      const res = extApi?.storage?.local?.set({ [key]: value }, () => resolve())
      if (res && typeof res.then === 'function') {
        res.then(() => resolve()).catch(() => resolve())
      }
    } catch {
      resolve()
    }
  })
}

export function queryActiveTab(): Promise<{ id?: number; url?: string; title?: string } | null> {
  return new Promise((resolve) => {
    try {
      const res = extApi?.tabs?.query({ active: true, currentWindow: true }, (tabs: any[]) => {
        resolve(tabs?.[0] ?? null)
      })
      if (res && typeof res.then === 'function') {
        res.then((tabs: any[]) => resolve(tabs?.[0] ?? null)).catch(() => resolve(null))
      }
    } catch {
      resolve(null)
    }
  })
}

export function sendTabMessage<T = any>(tabId: number, message: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    try {
      const res = extApi?.tabs?.sendMessage(tabId, message, (response: T) => {
        const lastErr = extApi?.runtime?.lastError
        if (lastErr) reject(new Error(lastErr.message || String(lastErr)))
        else resolve(response)
      })
      if (res && typeof res.then === 'function') {
        res.then(resolve).catch(reject)
      }
    } catch (err) {
      reject(err)
    }
  })
}

export function sendRuntimeMessage<T = any>(message: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    try {
      const res = extApi?.runtime?.sendMessage(message, (response: T) => {
        const lastErr = extApi?.runtime?.lastError
        if (lastErr) reject(new Error(lastErr.message || String(lastErr)))
        else resolve(response)
      })
      if (res && typeof res.then === 'function') {
        res.then(resolve).catch(reject)
      }
    } catch (err) {
      reject(err)
    }
  })
}
