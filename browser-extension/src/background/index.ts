import { bytesToBase64, ChunkReassembler } from '../../../shared/chunkCodec'
import { getMimeType, makeTextFileName } from '../../../shared/fileNaming'
import {
  NATIVE_HOST_NAME,
  type NativeChunkMessage,
  type NativeRequestMessage,
  type NativeResponseMessage
} from '../../../shared/protocol'
import { extApi, isFirefoxRuntime, queryActiveTab, sendTabMessage } from '../shared/browserApi'
import type {
  BgRequest,
  ContentInjectResponse,
  HostStatusResponse,
  InstancesResponse,
  PackResultResponse
} from '../shared/messages'
import { loadSettings, saveSettings } from '../shared/settings'

interface PendingNativeCall {
  resolve: (value: any) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

class NativeBridgePool {
  private port: any = null
  private pending = new Map<string, PendingNativeCall>()
  private reassembler = new ChunkReassembler()
  private reqSeq = 0

  private ensurePort(): any {
    if (this.port) return this.port
    const port = extApi.runtime.connectNative(NATIVE_HOST_NAME)
    port.onMessage.addListener((raw: NativeResponseMessage) => this.handleMessage(raw))
    port.onDisconnect.addListener((disconnectedPort?: any) => {
      const p = disconnectedPort || port
      const errMsg =
        p?.error?.message ||
        extApi.runtime?.lastError?.message ||
        'Native Messaging host disconnected (no error message from browser)'
      this.port = null
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer)
        this.reassembler.clear(id)
        entry.reject(new Error(errMsg))
      }
      this.pending.clear()
    })
    this.port = port
    return port
  }

  private handleMessage(msg: NativeResponseMessage): void {
    if (!msg || typeof msg.id !== 'string') return
    const entry = this.pending.get(msg.id)
    if (!entry) return

    if (msg.type === 'chunk') {
      try {
        const done = this.reassembler.push(msg as NativeChunkMessage)
        if (!done) return
        clearTimeout(entry.timer)
        this.pending.delete(msg.id)
        entry.resolve({
          id: msg.id,
          type: 'packResult',
          ok: true,
          fileName: done.meta.fileName,
          mimeType: done.meta.mimeType,
          byteLength: done.meta.byteLength,
          fileCount: done.meta.fileCount,
          engine: done.meta.engine,
          sensitiveExcluded: done.meta.sensitiveExcluded,
          fallbackDisk: done.meta.fallbackDisk,
          dataBase64: bytesToBase64(done.bytes)
        })
      } catch (err) {
        clearTimeout(entry.timer)
        this.pending.delete(msg.id)
        entry.reject(err instanceof Error ? err : new Error(String(err)))
      }
      return
    }

    clearTimeout(entry.timer)
    this.pending.delete(msg.id)
    if (msg.type === 'error') {
      entry.reject(new Error(msg.error || 'Native host error'))
    } else {
      entry.resolve(msg)
    }
  }

  public request<T = any>(payload: Omit<NativeRequestMessage, 'id'>, timeoutMs = 15_000): Promise<T> {
    const id = `nm_${Date.now()}_${++this.reqSeq}`
    const fullMsg = { ...payload, id } as NativeRequestMessage
    return new Promise<T>((resolve, reject) => {
      let port: any
      try {
        port = this.ensurePort()
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)))
        return
      }
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.reassembler.clear(id)
        reject(new Error(`Native host request timed out (${timeoutMs}ms)`))
      }, timeoutMs)

      this.pending.set(id, { resolve, reject, timer })
      try {
        port.postMessage(fullMsg)
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        this.port = null
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }
}

const nativePool = new NativeBridgePool()

async function ensureContentScriptOnTab(tabId: number): Promise<void> {
  try {
    const pong = await sendTabMessage<{ ok?: boolean }>(tabId, { type: 'cs:ping' })
    if (pong?.ok) return
  } catch {
    // Not injected yet — dynamically inject for generic fallback pages
  }
  if (extApi.scripting?.executeScript) {
    await extApi.scripting.executeScript({
      target: { tabId },
      files: ['content.js']
    })
  }
}

async function resolveTargetTabId(explicitTabId?: number): Promise<number> {
  if (typeof explicitTabId === 'number' && explicitTabId >= 0) return explicitTabId
  const tab = await queryActiveTab()
  if (tab && typeof tab.id === 'number') return tab.id
  throw new Error('No active browser tab found')
}

async function injectFileIntoTab(
  tabId: number,
  fileName: string,
  mimeType: string,
  dataBase64: string,
  extra: { fileCount?: number; engine?: string; fallbackDisk?: boolean; sourceLabel?: string } = {}
): Promise<ContentInjectResponse> {
  await ensureContentScriptOnTab(tabId)
  return sendTabMessage<ContentInjectResponse>(tabId, {
    type: 'cs:injectFile',
    fileName,
    mimeType,
    dataBase64,
    ...extra
  })
}

async function handleBgRequest(msg: BgRequest): Promise<any> {
  switch (msg.type) {
    case 'bg:pingHost': {
      try {
        const pong = await nativePool.request({ type: 'ping' }, 4000)
        const resp: HostStatusResponse = {
          ok: true,
          connected: true,
          hostVersion: pong.hostVersion,
          bridgeDir: pong.bridgeDir
        }
        return resp
      } catch (err) {
        const resp: HostStatusResponse = {
          ok: false,
          connected: false,
          error: err instanceof Error ? err.message : String(err)
        }
        return resp
      }
    }

    case 'bg:listInstances': {
      try {
        const res = await nativePool.request({ type: 'listInstances' }, 5000)
        const resp: InstancesResponse = {
          ok: true,
          instances: res.instances || [],
          bridgeDir: res.bridgeDir
        }
        return resp
      } catch (err) {
        const resp: InstancesResponse = {
          ok: false,
          instances: [],
          error: err instanceof Error ? err.message : String(err)
        }
        return resp
      }
    }

    case 'bg:packOnly': {
      try {
        const packed = await nativePool.request(
          { type: 'packFromIde', instanceId: msg.instanceId, payload: msg.payload },
          20_000
        )
        const resp: PackResultResponse = {
          ok: true,
          fileName: packed.fileName,
          mimeType: packed.mimeType,
          byteLength: packed.byteLength,
          fileCount: packed.fileCount,
          engine: packed.engine,
          sensitiveExcluded: packed.sensitiveExcluded,
          fallbackDisk: packed.fallbackDisk,
          dataBase64: packed.dataBase64
        }
        return resp
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) } satisfies PackResultResponse
      }
    }

    case 'bg:packAndInject': {
      try {
        const tabId = await resolveTargetTabId(msg.tabId)
        const packed = await nativePool.request(
          { type: 'packFromIde', instanceId: msg.instanceId, payload: msg.payload },
          20_000
        )
        const injected = await injectFileIntoTab(tabId, packed.fileName, packed.mimeType, packed.dataBase64, {
          fileCount: packed.fileCount,
          engine: packed.engine,
          fallbackDisk: packed.fallbackDisk,
          sourceLabel: 'IDE'
        })
        const resp: PackResultResponse = {
          ok: injected.ok,
          fileName: packed.fileName,
          mimeType: packed.mimeType,
          byteLength: packed.byteLength,
          fileCount: packed.fileCount,
          engine: packed.engine,
          sensitiveExcluded: packed.sensitiveExcluded,
          fallbackDisk: packed.fallbackDisk,
          injected: injected.ok,
          strategy: injected.strategy,
          siteId: injected.siteId,
          error: injected.error
        }
        return resp
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) } satisfies PackResultResponse
      }
    }

    case 'bg:clearIdeStack': {
      try {
        const res = await nativePool.request({ type: 'clearIdeStack', instanceId: msg.instanceId }, 8000)
        return { ok: Boolean(res.ok), error: res.error }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    case 'bg:removeIdeStackItem': {
      try {
        const res = await nativePool.request(
          { type: 'removeIdeStackItem', instanceId: msg.instanceId, itemId: msg.itemId },
          8000
        )
        return { ok: Boolean(res.ok), error: res.error }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    case 'bg:injectTextAsFile': {
      try {
        const tabId = await resolveTargetTabId(msg.tabId)
        const settings = await loadSettings()
        const { fileName } = makeTextFileName(
          msg.text,
          msg.fileName || '',
          msg.ext || settings.defaultTextExt,
          settings.smartFileName
        )
        const bytes = new TextEncoder().encode(msg.text)
        const dataBase64 = bytesToBase64(bytes)
        const mimeType = getMimeType(fileName)
        const injected = await injectFileIntoTab(tabId, fileName, mimeType, dataBase64, {
          fileCount: 1,
          engine: 'Smart Text',
          sourceLabel: 'Text'
        })
        return {
          ok: injected.ok,
          fileName,
          byteLength: bytes.byteLength,
          strategy: injected.strategy,
          siteId: injected.siteId,
          error: injected.error
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    case 'bg:injectFile': {
      try {
        const tabId = await resolveTargetTabId(msg.tabId)
        const injected = await injectFileIntoTab(tabId, msg.fileName, msg.mimeType, msg.dataBase64, {
          fileCount: msg.fileCount,
          engine: msg.engine,
          sourceLabel: msg.sourceLabel || 'Pack'
        })
        return {
          ok: injected.ok,
          fileName: msg.fileName,
          fileCount: msg.fileCount,
          strategy: injected.strategy,
          siteId: injected.siteId,
          error: injected.error
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    case 'bg:getSettings':
      return { ok: true, settings: await loadSettings() }

    case 'bg:saveSettings':
      return { ok: true, settings: await saveSettings(msg.patch) }

    case 'bg:getActiveTabInfo': {
      const tab = await queryActiveTab()
      return { ok: true, tab }
    }

    default:
      return { ok: false, error: 'Unknown background message' }
  }
}

// Configure Chromium Side Panel auto-open on action click
if (extApi.sidePanel?.setPanelBehavior) {
  try {
    extApi.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {})
  } catch {}
}

// Firefox fallback: toggle sidebar when clicking toolbar action
if (isFirefoxRuntime() && extApi.action?.onClicked) {
  extApi.action.onClicked.addListener(() => {
    try {
      extApi.sidebarAction?.toggle?.()
    } catch {}
  })
}

// Context menus
extApi.runtime?.onInstalled?.addListener(() => {
  try {
    extApi.contextMenus?.removeAll?.(() => {
      extApi.contextMenus?.create?.({
        id: 'blockclip-paste-as-file',
        title: 'BlockClip: 剪贴板文本转为文件附件',
        contexts: ['editable', 'page']
      })
      extApi.contextMenus?.create?.({
        id: 'blockclip-inject-ide-stack',
        title: 'BlockClip: 从当前 IDE 暂存栈打包注入',
        contexts: ['editable', 'page']
      })
    })
  } catch {}
})

extApi.contextMenus?.onClicked?.addListener(async (info: any, tab: any) => {
  const tabId = tab?.id
  if (typeof tabId !== 'number') return
  if (info.menuItemId === 'blockclip-paste-as-file') {
    try {
      await ensureContentScriptOnTab(tabId)
      await sendTabMessage(tabId, { type: 'cs:triggerClipboardAsFile' })
    } catch {}
  } else if (info.menuItemId === 'blockclip-inject-ide-stack') {
    try {
      const settings = await loadSettings()
      const listed = (await handleBgRequest({ type: 'bg:listInstances' })) as InstancesResponse
      const inst = listed.instances[0]
      if (!inst) return
      const source = inst.stackCount > 0 ? 'stack' : 'activeFile'
      await handleBgRequest({
        type: 'bg:packAndInject',
        instanceId: inst.instanceId,
        tabId,
        payload: {
          source,
          format: settings.exportFormat,
          skipBinaryPlaceholders: settings.skipBinaryPlaceholders
        }
      })
    } catch {}
  }
})

// Keyboard shortcuts
extApi.commands?.onCommand?.addListener(async (command: string) => {
  const tab = await queryActiveTab()
  const tabId = tab?.id
  if (typeof tabId !== 'number') return
  if (command === 'quick-paste-as-file') {
    try {
      await ensureContentScriptOnTab(tabId)
      await sendTabMessage(tabId, { type: 'cs:triggerClipboardAsFile' })
    } catch {}
  } else if (command === 'quick-pack-ide') {
    try {
      const settings = await loadSettings()
      const listed = (await handleBgRequest({ type: 'bg:listInstances' })) as InstancesResponse
      const inst = listed.instances[0]
      if (inst) {
        const source = inst.stackCount > 0 ? 'stack' : 'activeFile'
        await handleBgRequest({
          type: 'bg:packAndInject',
          instanceId: inst.instanceId,
          tabId,
          payload: {
            source,
            format: settings.exportFormat,
            skipBinaryPlaceholders: settings.skipBinaryPlaceholders
          }
        })
      } else {
        await ensureContentScriptOnTab(tabId)
        await sendTabMessage(tabId, { type: 'cs:triggerClipboardAsFile' })
      }
    } catch {}
  }
})

extApi.runtime?.onMessage?.addListener((msg: BgRequest, _sender: any, sendResponse: (res: any) => void) => {
  if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('bg:')) return false
  const promise = handleBgRequest(msg)
  if (isFirefoxRuntime()) {
    return promise
  }
  void promise.then(sendResponse)
  return true
})
