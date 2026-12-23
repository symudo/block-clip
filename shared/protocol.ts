export const BRIDGE_PROTOCOL_VERSION = 1
export const NATIVE_HOST_NAME = 'com.symudo.blockclip'
export const FIREFOX_ADDON_ID = 'blockclip-bridge@symudo.github.io'

export type IdeKind = 'vscode' | 'jetbrains'
export type ExportFormat = 'zip' | 'single_md'
export type PackSource = 'stack' | 'activeFile' | 'activeSelection' | 'openTabs' | 'customItems'
export type UploadMode = 'auto' | 'paste' | 'input' | 'drop'

export interface BridgeFileRef {
  id: string
  fsPath: string
  relativePath: string
  language: string
  isSnippet: boolean
  lineRange?: string
  previewText?: string
  estimatedBytes?: number
  isSensitive?: boolean
  isDirty?: boolean
  addedAt?: number
}

export interface ActiveEditorSnapshot {
  fsPath: string
  relativePath: string
  language: string
  isDirty: boolean
  estimatedBytes: number
  isSensitive: boolean
  hasSelection: boolean
  selectionLineRange?: string
  selectionBytes?: number
  selectionPreview?: string
}

export interface IdeInstanceState {
  protocolVersion: number
  instanceId: string
  pid: number
  ide: IdeKind
  ideVersion: string
  workspaceName: string
  workspacePath: string
  updatedAt: number
  stackItems: BridgeFileRef[]
  activeEditor: ActiveEditorSnapshot | null
  openTabs: BridgeFileRef[]
}

export interface IdeInstanceSummary {
  instanceId: string
  pid: number
  ide: IdeKind
  ideVersion: string
  workspaceName: string
  workspacePath: string
  updatedAt: number
  stackCount: number
  openTabsCount: number
  hasActiveEditor: boolean
  hasSelection: boolean
  state: IdeInstanceState
}

export interface PackRequestPayload {
  source: PackSource
  format: ExportFormat
  selectedIds?: string[]
  excludePaths?: string[]
  skipBinaryPlaceholders?: boolean
  customFileName?: string
}

export type BridgeRpcAction = 'pack' | 'clearStack' | 'removeStackItem' | 'ping'

export interface BridgeRequest {
  reqId: string
  action: BridgeRpcAction
  createdAt: number
  payload?: PackRequestPayload | { id: string } | Record<string, unknown>
}

export interface BridgeResponse {
  reqId: string
  ok: boolean
  error?: string
  fileName?: string
  mimeType?: string
  byteLength?: number
  fileCount?: number
  engine?: string
  binaryFile?: string
  sensitiveExcluded?: number
  fallbackDisk?: boolean
  removed?: boolean
}

export type NativeRequestMessage =
  | { id: string; type: 'ping' }
  | { id: string; type: 'listInstances' }
  | { id: string; type: 'packFromIde'; instanceId: string; payload: PackRequestPayload }
  | { id: string; type: 'clearIdeStack'; instanceId: string }
  | { id: string; type: 'removeIdeStackItem'; instanceId: string; itemId: string }

export interface NativeChunkMessage {
  id: string
  type: 'chunk'
  seq: number
  total: number
  dataBase64: string
  fileName?: string
  mimeType?: string
  byteLength?: number
  fileCount?: number
  engine?: string
  sensitiveExcluded?: number
  fallbackDisk?: boolean
}

export type NativeResponseMessage =
  | { id: string; type: 'pong'; hostVersion: string; bridgeDir: string; protocolVersion: number }
  | { id: string; type: 'instances'; instances: IdeInstanceSummary[]; bridgeDir: string }
  | {
      id: string
      type: 'packResult'
      ok: true
      fileName: string
      mimeType: string
      byteLength: number
      fileCount: number
      engine: string
      sensitiveExcluded: number
      fallbackDisk?: boolean
      dataBase64: string
    }
  | NativeChunkMessage
  | { id: string; type: 'actionResult'; ok: boolean; error?: string }
  | { id: string; type: 'error'; error: string }
