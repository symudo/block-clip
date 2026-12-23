import type { ExportFormat, IdeInstanceSummary, PackRequestPayload } from '../../../shared/protocol'
import type { ExtensionSettings } from './settings'

export type BgRequest =
  | { type: 'bg:pingHost' }
  | { type: 'bg:listInstances' }
  | { type: 'bg:packAndInject'; instanceId: string; payload: PackRequestPayload; tabId?: number }
  | { type: 'bg:packOnly'; instanceId: string; payload: PackRequestPayload }
  | { type: 'bg:clearIdeStack'; instanceId: string }
  | { type: 'bg:removeIdeStackItem'; instanceId: string; itemId: string }
  | { type: 'bg:injectTextAsFile'; text: string; fileName?: string; ext?: string; tabId?: number }
  | {
      type: 'bg:injectFile'
      fileName: string
      mimeType: string
      dataBase64: string
      fileCount?: number
      engine?: string
      sourceLabel?: string
      tabId?: number
    }
  | { type: 'bg:getSettings' }
  | { type: 'bg:saveSettings'; patch: Partial<ExtensionSettings> }
  | { type: 'bg:getActiveTabInfo' }

export type ContentRequest =
  | {
      type: 'cs:injectFile'
      fileName: string
      mimeType: string
      dataBase64: string
      fileCount?: number
      engine?: string
      fallbackDisk?: boolean
      sourceLabel?: string
    }
  | { type: 'cs:triggerClipboardAsFile'; customName?: string; format?: ExportFormat }
  | { type: 'cs:ping' }

export interface ContentInjectResponse {
  ok: boolean
  siteId?: string
  strategy?: string
  error?: string
}

export interface HostStatusResponse {
  ok: boolean
  connected: boolean
  hostVersion?: string
  bridgeDir?: string
  error?: string
}

export interface InstancesResponse {
  ok: boolean
  instances: IdeInstanceSummary[]
  bridgeDir?: string
  error?: string
}

export interface PackResultResponse {
  ok: boolean
  fileName?: string
  mimeType?: string
  byteLength?: number
  fileCount?: number
  engine?: string
  sensitiveExcluded?: number
  fallbackDisk?: boolean
  dataBase64?: string
  injected?: boolean
  strategy?: string
  siteId?: string
  error?: string
}
