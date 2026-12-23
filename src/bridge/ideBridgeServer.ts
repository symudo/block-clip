import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as path from 'node:path'
import * as zlib from 'node:zlib'
import { getCommentBlock, isSensitivePath, normalizePath } from '../../shared/blockclipParser'
import { inferArchiveFileName } from '../../shared/fileNaming'
import { buildSingleMarkdownText } from '../../shared/markdownPacker'
import {
  type ActiveEditorSnapshot,
  BRIDGE_PROTOCOL_VERSION,
  type BridgeFileRef,
  type BridgeRequest,
  type BridgeResponse,
  type IdeInstanceState,
  type IdeKind,
  type PackRequestPayload
} from '../../shared/protocol'
import { buildZipArchive } from '../../shared/zipBuilder'
import { resolveBridgeRootDir } from './bridgePath'

export interface BridgeResolvedContent {
  relativePath: string
  language: string
  content: string
  isBinary: boolean
  lineRange?: string
}

export interface IdeBridgeProvider {
  ide: IdeKind
  ideVersion: string
  getWorkspaceInfo: () => { name: string; fsPath: string }
  getStackItems: () => BridgeFileRef[]
  getActiveEditor: () => ActiveEditorSnapshot | null
  getOpenTabs: () => BridgeFileRef[]
  readItemsForPack: (payload: PackRequestPayload) => Promise<BridgeResolvedContent[]>
  clearStack: () => void
  removeStackItem: (id: string) => boolean
}

async function atomicWriteFile(targetPath: string, data: string | Uint8Array): Promise<void> {
  const dir = path.dirname(targetPath)
  await fsp.mkdir(dir, { recursive: true })
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  await fsp.writeFile(tmpPath, data)
  await fsp.rename(tmpPath, targetPath)
}

export class IdeBridgeServer {
  public readonly instanceId: string
  public readonly bridgeRoot: string
  public readonly instanceDir: string
  private readonly requestsDir: string
  private readonly responsesDir: string

  private watcher: fs.FSWatcher | null = null
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private syncTimer: ReturnType<typeof setTimeout> | null = null
  private processingReqs = new Set<string>()
  private disposed = false

  constructor(
    private readonly provider: IdeBridgeProvider,
    options: { bridgeRoot?: string; instanceId?: string } = {}
  ) {
    this.bridgeRoot = options.bridgeRoot ? path.resolve(options.bridgeRoot) : resolveBridgeRootDir()
    this.instanceId = options.instanceId || `${provider.ide}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`
    this.instanceDir = path.join(this.bridgeRoot, 'instances', this.instanceId)
    this.requestsDir = path.join(this.instanceDir, 'requests')
    this.responsesDir = path.join(this.instanceDir, 'responses')
  }

  public async start(): Promise<void> {
    if (this.disposed) return
    await fsp.mkdir(this.requestsDir, { recursive: true })
    await fsp.mkdir(this.responsesDir, { recursive: true })
    await this.writeStateNow()

    try {
      this.watcher = fs.watch(this.requestsDir, (_evt, filename) => {
        if (!filename || filename.endsWith('.json')) {
          void this.scanRequests()
        }
      })
      this.watcher.on('error', () => {})
    } catch {
      // Fallback polling will still process requests
    }

    this.pollTimer = setInterval(() => {
      void this.scanRequests()
    }, 150)

    this.heartbeatTimer = setInterval(() => {
      void this.writeStateNow()
    }, 15_000)

    void this.scanRequests()
  }

  public scheduleStateSync(delayMs = 150): void {
    if (this.disposed) return
    if (this.syncTimer) clearTimeout(this.syncTimer)
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null
      void this.writeStateNow()
    }, delayMs)
  }

  public async writeStateNow(): Promise<void> {
    if (this.disposed) return
    try {
      const ws = this.provider.getWorkspaceInfo()
      const state: IdeInstanceState = {
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        instanceId: this.instanceId,
        pid: process.pid,
        ide: this.provider.ide,
        ideVersion: this.provider.ideVersion,
        workspaceName: ws.name,
        workspacePath: ws.fsPath,
        updatedAt: Date.now(),
        stackItems: this.provider.getStackItems(),
        activeEditor: this.provider.getActiveEditor(),
        openTabs: this.provider.getOpenTabs()
      }
      await atomicWriteFile(path.join(this.instanceDir, 'state.json'), JSON.stringify(state, null, 2))
    } catch {
      // Ignore transient filesystem errors
    }
  }

  private async scanRequests(): Promise<void> {
    if (this.disposed) return
    let entries: string[]
    try {
      entries = await fsp.readdir(this.requestsDir)
    } catch {
      return
    }
    for (const file of entries) {
      if (!file.endsWith('.json')) continue
      const fullPath = path.join(this.requestsDir, file)
      if (this.processingReqs.has(fullPath)) continue
      this.processingReqs.add(fullPath)
      void this.handleRequestFile(fullPath).finally(() => {
        this.processingReqs.delete(fullPath)
      })
    }
  }

  private async handleRequestFile(reqPath: string): Promise<void> {
    let req: BridgeRequest
    try {
      const raw = await fsp.readFile(reqPath, 'utf8')
      req = JSON.parse(raw) as BridgeRequest
    } catch {
      return
    }

    const reqId = req?.reqId || path.basename(reqPath, '.json')
    const resJsonPath = path.join(this.responsesDir, `${reqId}.json`)

    try {
      let response: BridgeResponse

      if (req.action === 'ping') {
        response = { reqId, ok: true }
      } else if (req.action === 'clearStack') {
        this.provider.clearStack()
        await this.writeStateNow()
        response = { reqId, ok: true }
      } else if (req.action === 'removeStackItem') {
        const id = String((req.payload as { id?: string } | undefined)?.id || '')
        const removed = id ? this.provider.removeStackItem(id) : false
        await this.writeStateNow()
        response = { reqId, ok: true, removed }
      } else if (req.action === 'pack') {
        response = await this.handlePack(reqId, (req.payload || {}) as PackRequestPayload)
      } else {
        response = { reqId, ok: false, error: `Unknown bridge action: ${String(req.action)}` }
      }

      await atomicWriteFile(resJsonPath, JSON.stringify(response))
    } catch (err) {
      const failResp: BridgeResponse = {
        reqId,
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      }
      await atomicWriteFile(resJsonPath, JSON.stringify(failResp)).catch(() => {})
    } finally {
      await fsp.rm(reqPath, { force: true }).catch(() => {})
    }
  }

  private async handlePack(reqId: string, payload: PackRequestPayload): Promise<BridgeResponse> {
    const rawItems = await this.provider.readItemsForPack(payload)
    const excludeSet = new Set((payload.excludePaths || []).map((p) => normalizePath(p)))
    let sensitiveExcluded = 0

    // Merge multiple snippets for the same relativePath cleanly
    const grouped = new Map<
      string,
      { language: string; isBinary: boolean; parts: Array<{ lineRange?: string; content: string }> }
    >()

    for (const item of rawItems) {
      const cleanRel = normalizePath(item.relativePath)
      if (!cleanRel) continue
      if (excludeSet.has(cleanRel)) {
        if (isSensitivePath(cleanRel)) sensitiveExcluded++
        continue
      }
      if (item.isBinary && payload.skipBinaryPlaceholders !== false) continue

      const existing = grouped.get(cleanRel)
      if (!existing) {
        grouped.set(cleanRel, {
          language: item.language || 'plaintext',
          isBinary: item.isBinary,
          parts: [{ lineRange: item.lineRange, content: item.content }]
        })
      } else {
        existing.parts.push({ lineRange: item.lineRange, content: item.content })
        if (!item.isBinary) existing.isBinary = false
      }
    }

    const entries: Array<{ relativePath: string; language: string; content: string; isBinary: boolean }> = []
    for (const [relativePath, group] of grouped.entries()) {
      let content: string
      if (group.isBinary) {
        content = `[Binary file omitted: ${relativePath}]\n`
      } else if (group.parts.length === 1) {
        const only = group.parts[0]
        content = only.lineRange
          ? `${getCommentBlock(relativePath, group.language, `Snippet (${only.lineRange})`)}\n${only.content}`
          : only.content
      } else {
        content = group.parts
          .map((p, idx) => {
            const label = p.lineRange ? `Snippet #${idx + 1} (${p.lineRange})` : `Snippet #${idx + 1}`
            return `${getCommentBlock(relativePath, group.language, label)}\n${p.content}`
          })
          .join('\n\n')
      }
      entries.push({ relativePath, language: group.language, content, isBinary: group.isBinary })
    }

    if (entries.length === 0) {
      return { reqId, ok: false, error: '没有可打包的有效文件（可能均已被排除或为空）' }
    }

    const ws = this.provider.getWorkspaceInfo()
    let outBytes: Uint8Array
    let fileName: string
    let mimeType: string
    let engine: string

    if (payload.format === 'single_md') {
      const md = buildSingleMarkdownText(entries, ws.name || 'BlockClip Context')
      outBytes = new TextEncoder().encode(md)
      fileName = inferArchiveFileName(
        entries.map((e) => e.relativePath),
        '.md',
        payload.customFileName || '',
        ws.name
      ).fileName
      mimeType = 'text/markdown'
      engine = 'IDE Live Markdown'
    } else {
      const zip = await buildZipArchive(
        entries.map((e) => ({ relativePath: e.relativePath, content: e.content })),
        {
          deflateRaw: (raw) => {
            const buf = zlib.deflateRawSync(raw)
            return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
          }
        }
      )
      outBytes = zip.bytes
      fileName = inferArchiveFileName(
        entries.map((e) => e.relativePath),
        '.zip',
        payload.customFileName || '',
        ws.name
      ).fileName
      mimeType = 'application/zip'
      engine = `IDE Live (${zip.engine})`
    }

    const binName = `${reqId}.bin`
    await atomicWriteFile(path.join(this.responsesDir, binName), outBytes)

    return {
      reqId,
      ok: true,
      fileName,
      mimeType,
      byteLength: outBytes.byteLength,
      fileCount: entries.length,
      engine,
      binaryFile: binName,
      sensitiveExcluded
    }
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.syncTimer) clearTimeout(this.syncTimer)
    if (this.pollTimer) clearInterval(this.pollTimer)
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    if (this.watcher) {
      this.watcher.close()
      this.watcher = null
    }
    try {
      await fsp.rm(this.instanceDir, { recursive: true, force: true })
    } catch {}
  }
}
