import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as path from 'node:path'
import * as zlib from 'node:zlib'
import { isSensitivePath, normalizePath } from '../../shared/blockclipParser'
import { inferArchiveFileName } from '../../shared/fileNaming'
import { buildSingleMarkdownText } from '../../shared/markdownPacker'
import {
  BRIDGE_PROTOCOL_VERSION,
  type BridgeFileRef,
  type BridgeRequest,
  type BridgeResponse,
  type IdeInstanceState,
  type IdeInstanceSummary,
  type PackRequestPayload
} from '../../shared/protocol'
import { buildZipArchive } from '../../shared/zipBuilder'
import { resolveBridgeRootDir, resolveInstancesDir } from './bridgePath'

const STALE_HEARTBEAT_MS = 120_000
const DEAD_CLEANUP_AGE_MS = 300_000
const DEFAULT_RPC_TIMEOUT_MS = 8_000
const RPC_POLL_INTERVAL_MS = 40

export interface PackedPayload {
  bytes: Uint8Array
  fileName: string
  mimeType: string
  fileCount: number
  engine: string
  sensitiveExcluded: number
  fallbackDisk?: boolean
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    // EPERM means the process exists but belongs to another user/elevation level
    return code === 'EPERM'
  }
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath)
  await fsp.mkdir(dir, { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  await fsp.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8')
  await fsp.rename(tmpPath, filePath)
}

function isBinaryContent(buf: Buffer): boolean {
  const len = Math.min(buf.length, 8192)
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true
  }
  return false
}

export class LocalBridgeClient {
  public readonly bridgeRoot: string
  public readonly instancesDir: string

  constructor(bridgeRoot?: string) {
    this.bridgeRoot = bridgeRoot ? path.resolve(bridgeRoot) : resolveBridgeRootDir()
    this.instancesDir = resolveInstancesDir(this.bridgeRoot)
  }

  public async listInstances(): Promise<IdeInstanceSummary[]> {
    let dirEntries: fs.Dirent[]
    try {
      dirEntries = await fsp.readdir(this.instancesDir, { withFileTypes: true })
    } catch {
      return []
    }

    const now = Date.now()
    const active: IdeInstanceSummary[] = []

    for (const dirent of dirEntries) {
      if (!dirent.isDirectory()) continue
      const instDir = path.join(this.instancesDir, dirent.name)
      const statePath = path.join(instDir, 'state.json')
      try {
        const raw = await fsp.readFile(statePath, 'utf8')
        const state = JSON.parse(raw) as IdeInstanceState
        if (!state || typeof state.instanceId !== 'string') continue

        const ageMs = now - (Number(state.updatedAt) || 0)
        const alive = isPidAlive(state.pid)
        if (!alive || ageMs > STALE_HEARTBEAT_MS) {
          if (!alive || ageMs > DEAD_CLEANUP_AGE_MS) {
            void fsp.rm(instDir, { recursive: true, force: true }).catch(() => {})
          }
          continue
        }

        active.push({
          instanceId: state.instanceId,
          pid: state.pid,
          ide: state.ide,
          ideVersion: state.ideVersion || '',
          workspaceName: state.workspaceName || path.basename(state.workspacePath || '') || 'Workspace',
          workspacePath: state.workspacePath || '',
          updatedAt: state.updatedAt,
          stackCount: Array.isArray(state.stackItems) ? state.stackItems.length : 0,
          openTabsCount: Array.isArray(state.openTabs) ? state.openTabs.length : 0,
          hasActiveEditor: Boolean(state.activeEditor),
          hasSelection: Boolean(state.activeEditor?.hasSelection),
          state
        })
      } catch {
        // Ignore partially written or unreadable instance directories
      }
    }

    active.sort((a, b) => b.updatedAt - a.updatedAt)
    return active
  }

  public async getInstanceState(instanceId: string): Promise<IdeInstanceState | null> {
    const safeId = path.basename(instanceId)
    const statePath = path.join(this.instancesDir, safeId, 'state.json')
    try {
      const raw = await fsp.readFile(statePath, 'utf8')
      const state = JSON.parse(raw) as IdeInstanceState
      if (!state || !isPidAlive(state.pid)) return null
      return state
    } catch {
      return null
    }
  }

  public async sendRpc(
    instanceId: string,
    action: BridgeRequest['action'],
    payload?: BridgeRequest['payload'],
    timeoutMs = DEFAULT_RPC_TIMEOUT_MS
  ): Promise<{ response: BridgeResponse; binaryBytes?: Uint8Array }> {
    const safeId = path.basename(instanceId)
    const instDir = path.join(this.instancesDir, safeId)
    const reqDir = path.join(instDir, 'requests')
    const resDir = path.join(instDir, 'responses')
    await fsp.mkdir(reqDir, { recursive: true })
    await fsp.mkdir(resDir, { recursive: true })

    const reqId = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`
    const reqPath = path.join(reqDir, `${reqId}.json`)
    const resPath = path.join(resDir, `${reqId}.json`)

    const reqBody: BridgeRequest = {
      reqId,
      action,
      createdAt: Date.now(),
      payload
    }

    await atomicWriteJson(reqPath, reqBody)

    try {
      const response = await this.waitForResponseFile(resDir, resPath, timeoutMs)
      let binaryBytes: Uint8Array | undefined
      if (response.ok && response.binaryFile) {
        const safeBin = path.basename(response.binaryFile)
        const binPath = path.join(resDir, safeBin)
        try {
          const buf = await fsp.readFile(binPath)
          binaryBytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
        } finally {
          void fsp.rm(binPath, { force: true }).catch(() => {})
        }
      }
      return { response, binaryBytes }
    } finally {
      void fsp.rm(reqPath, { force: true }).catch(() => {})
      void fsp.rm(resPath, { force: true }).catch(() => {})
    }
  }

  private waitForResponseFile(resDir: string, resPath: string, timeoutMs: number): Promise<BridgeResponse> {
    return new Promise<BridgeResponse>((resolve, reject) => {
      let settled = false
      let watcher: fs.FSWatcher | null = null

      const cleanup = () => {
        if (watcher) {
          watcher.close()
          watcher = null
        }
        clearInterval(pollTimer)
        clearTimeout(timeoutTimer)
      }

      const tryRead = async () => {
        if (settled) return
        try {
          const raw = await fsp.readFile(resPath, 'utf8')
          const parsed = JSON.parse(raw) as BridgeResponse
          if (!settled) {
            settled = true
            cleanup()
            resolve(parsed)
          }
        } catch {
          // Not ready yet
        }
      }

      try {
        watcher = fs.watch(resDir, (_eventType, filename) => {
          if (!filename || filename === path.basename(resPath)) {
            void tryRead()
          }
        })
        watcher.on('error', () => {
          // Fall back to polling
        })
      } catch {
        // Polling will handle it
      }

      const pollTimer = setInterval(() => {
        void tryRead()
      }, RPC_POLL_INTERVAL_MS)

      const timeoutTimer = setTimeout(() => {
        if (!settled) {
          settled = true
          cleanup()
          reject(new Error(`IDE RPC timed out after ${timeoutMs}ms`))
        }
      }, timeoutMs)

      void tryRead()
    })
  }

  public async packFromIde(
    instanceId: string,
    payload: PackRequestPayload,
    rpcTimeoutMs = DEFAULT_RPC_TIMEOUT_MS
  ): Promise<PackedPayload> {
    try {
      const { response, binaryBytes } = await this.sendRpc(instanceId, 'pack', payload, rpcTimeoutMs)
      if (response.ok && binaryBytes && response.fileName) {
        return {
          bytes: binaryBytes,
          fileName: response.fileName,
          mimeType: response.mimeType || (payload.format === 'zip' ? 'application/zip' : 'text/markdown;charset=utf-8'),
          fileCount: response.fileCount ?? 0,
          engine: response.engine || 'IDE Live Bridge',
          sensitiveExcluded: response.sensitiveExcluded ?? 0,
          fallbackDisk: false
        }
      }
      if (!response.ok && response.error) {
        throw new Error(response.error)
      }
    } catch (rpcErr) {
      // Fallback to direct disk read only for file-backed sources when IDE RPC times out
      if (payload.source === 'activeSelection') {
        throw rpcErr
      }
      const fallback = await this.packFromDiskFallback(instanceId, payload)
      if (fallback) return fallback
      throw rpcErr
    }

    throw new Error('IDE returned empty payload')
  }

  private async packFromDiskFallback(instanceId: string, payload: PackRequestPayload): Promise<PackedPayload | null> {
    const state = await this.getInstanceState(instanceId)
    if (!state) return null

    const excludeSet = new Set((payload.excludePaths || []).map((p) => normalizePath(p)))
    const selectedSet = payload.selectedIds && payload.selectedIds.length > 0 ? new Set(payload.selectedIds) : null

    let refs: BridgeFileRef[] = []
    if (payload.source === 'stack') {
      refs = state.stackItems || []
    } else if (payload.source === 'openTabs') {
      refs = state.openTabs || []
    } else if (payload.source === 'activeFile' && state.activeEditor) {
      refs = [
        {
          id: 'active',
          fsPath: state.activeEditor.fsPath,
          relativePath: state.activeEditor.relativePath,
          language: state.activeEditor.language,
          isSnippet: false,
          isSensitive: state.activeEditor.isSensitive
        }
      ]
    } else if (payload.source === 'customItems') {
      refs = [...(state.stackItems || []), ...(state.openTabs || [])]
    }

    if (selectedSet) {
      refs = refs.filter((r) => selectedSet.has(r.id))
    }

    const entries: Array<{ relativePath: string; language: string; content: string; isBinary: boolean }> = []
    const seenPaths = new Set<string>()
    let sensitiveExcluded = 0

    for (const ref of refs) {
      const cleanRel = normalizePath(ref.relativePath)
      if (!cleanRel || seenPaths.has(cleanRel)) continue
      if (excludeSet.has(cleanRel)) {
        if (isSensitivePath(cleanRel)) sensitiveExcluded++
        continue
      }
      seenPaths.add(cleanRel)
      try {
        const buf = await fsp.readFile(ref.fsPath)
        if (isBinaryContent(buf)) {
          if (payload.skipBinaryPlaceholders !== false) continue
          entries.push({
            relativePath: cleanRel,
            language: ref.language || 'plaintext',
            content: `[Binary file omitted: ${cleanRel}]\n`,
            isBinary: true
          })
        } else {
          entries.push({
            relativePath: cleanRel,
            language: ref.language || 'plaintext',
            content: buf.toString('utf8'),
            isBinary: false
          })
        }
      } catch {
        // File might be untitled or deleted
      }
    }

    if (entries.length === 0) return null

    if (payload.format === 'single_md') {
      const md = buildSingleMarkdownText(entries, state.workspaceName || 'BlockClip Context')
      const bytes = new TextEncoder().encode(md)
      const { fileName } = inferArchiveFileName(
        entries.map((e) => e.relativePath),
        '.md',
        payload.customFileName || '',
        state.workspaceName || ''
      )
      return {
        bytes,
        fileName,
        mimeType: 'text/markdown',
        fileCount: entries.length,
        engine: 'Disk Fallback Markdown',
        sensitiveExcluded,
        fallbackDisk: true
      }
    }

    const zip = await buildZipArchive(
      entries.map((e) => ({ relativePath: e.relativePath, content: e.content })),
      {
        deflateRaw: (raw) => {
          const buf = zlib.deflateRawSync(raw)
          return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
        }
      }
    )
    const { fileName } = inferArchiveFileName(
      entries.map((e) => e.relativePath),
      '.zip',
      payload.customFileName || '',
      state.workspaceName || ''
    )
    return {
      bytes: zip.bytes,
      fileName,
      mimeType: 'application/zip',
      fileCount: zip.fileCount,
      engine: `Disk Fallback (${zip.engine})`,
      sensitiveExcluded,
      fallbackDisk: true
    }
  }

  public getProtocolVersion(): number {
    return BRIDGE_PROTOCOL_VERSION
  }
}
