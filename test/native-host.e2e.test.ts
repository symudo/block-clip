import * as assert from 'node:assert/strict'
import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from 'node:child_process'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { encodeNativeFrame, NativeFrameDecoder } from '../native-host/src/framing.ts'
import { base64ToBytes, ChunkReassembler } from '../shared/chunkCodec.ts'
import type { BridgeFileRef, NativeChunkMessage, NativeResponseMessage } from '../shared/protocol.ts'
import { IdeBridgeServer } from '../src/bridge/ideBridgeServer.ts'

class NativeHostHarness {
  private readonly proc: ChildProcessWithoutNullStreams
  private readonly decoder = new NativeFrameDecoder()
  private readonly reassembler = new ChunkReassembler()
  private readonly pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  private seq = 0

  constructor(hostScript: string, bridgeDir: string) {
    this.proc = spawn(process.execPath, [hostScript], {
      env: { ...process.env, BLOCKCLIP_BRIDGE_DIR: bridgeDir },
      stdio: ['pipe', 'pipe', 'pipe']
    })

    this.proc.stdout.on('data', (chunk: Buffer) => {
      const msgs = this.decoder.push(chunk) as NativeResponseMessage[]
      for (const msg of msgs) {
        const waiter = this.pending.get(msg.id)
        if (!waiter) continue
        if (msg.type === 'chunk') {
          const assembled = this.reassembler.push(msg as NativeChunkMessage)
          if (assembled) {
            this.pending.delete(msg.id)
            waiter.resolve({
              id: msg.id,
              type: 'packResult',
              ok: true,
              ...assembled.meta,
              bytes: assembled.bytes
            })
          }
          continue
        }
        this.pending.delete(msg.id)
        if (msg.type === 'error') {
          waiter.reject(new Error(msg.error))
        } else {
          waiter.resolve(msg)
        }
      }
    })
  }

  public request<T = any>(payload: Record<string, unknown>): Promise<T> {
    const id = `e2e_${++this.seq}`
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.proc.stdin.write(encodeNativeFrame({ ...payload, id }))
    })
  }

  public close(): void {
    this.proc.stdin.end()
    this.proc.kill()
  }
}

describe('End-to-End Zero-Network Native Messaging Host <-> IdeBridgeServer', () => {
  let tmpRoot = ''
  let bridgeDir = ''
  let workspaceDir = ''
  let host: NativeHostHarness
  let ideServer: IdeBridgeServer
  let stackItems: BridgeFileRef[] = []
  let dirtyContents = new Map<string, string>()

  before(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'blockclip-e2e-'))
    bridgeDir = path.join(tmpRoot, 'bridge')
    workspaceDir = path.join(tmpRoot, 'workspace')
    await fsp.mkdir(path.join(workspaceDir, 'src'), { recursive: true })

    const diskFile = path.join(workspaceDir, 'src', 'hello.ts')
    const envFile = path.join(workspaceDir, '.env.local')
    await fsp.writeFile(diskFile, 'export const version = "disk-old"\n', 'utf8')
    await fsp.writeFile(envFile, 'SECRET_TOKEN=top-secret\n', 'utf8')

    // Simulate unsaved dirty buffer in IDE memory!
    dirtyContents.set('src/hello.ts', 'export const version = "dirty-in-memory-v2"\n')

    stackItems = [
      {
        id: 'stack-1',
        fsPath: diskFile,
        relativePath: 'src/hello.ts',
        language: 'typescript',
        isSnippet: false,
        isDirty: true,
        isSensitive: false,
        estimatedBytes: 44
      },
      {
        id: 'stack-2',
        fsPath: envFile,
        relativePath: '.env.local',
        language: 'dotenv',
        isSnippet: false,
        isDirty: false,
        isSensitive: true,
        estimatedBytes: 24
      }
    ]

    ideServer = new IdeBridgeServer(
      {
        ide: 'vscode',
        ideVersion: '1.96.0',
        getWorkspaceInfo: () => ({ name: 'demo-workspace', fsPath: workspaceDir }),
        getStackItems: () => stackItems,
        getActiveEditor: () => ({
          fsPath: diskFile,
          relativePath: 'src/hello.ts',
          language: 'typescript',
          isDirty: true,
          estimatedBytes: 44,
          isSensitive: false,
          hasSelection: true,
          selectionLineRange: 'lines 1-1',
          selectionBytes: 44,
          selectionPreview: 'export const version = "dirty-in-memory-v2"'
        }),
        getOpenTabs: () => [stackItems[0]],
        readItemsForPack: async (payload) => {
          if (payload.source === 'activeSelection') {
            return [
              {
                relativePath: 'src/hello.ts',
                language: 'typescript',
                content: 'export const selected = true\n',
                isBinary: false,
                lineRange: 'lines 1-1'
              }
            ]
          }
          if (payload.customFileName === 'huge-chunk-test') {
            // Generate > 1.2 MB of pseudo-random incompressible text to force multi-chunk Native Messaging streaming!
            const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
            let seed = 1337
            const buf = new Array<string>(1_250_000)
            for (let i = 0; i < buf.length; i++) {
              seed = (seed * 1664525 + 1013904223) >>> 0
              buf[i] = chars[seed % chars.length]
            }
            return [
              {
                relativePath: 'data/large-random.txt',
                language: 'plaintext',
                content: buf.join(''),
                isBinary: false
              }
            ]
          }

          const selectedSet =
            payload.selectedIds && payload.selectedIds.length > 0 ? new Set(payload.selectedIds) : null
          return stackItems
            .filter((it) => !selectedSet || selectedSet.has(it.id))
            .map((it) => ({
              relativePath: it.relativePath,
              language: it.language,
              content: dirtyContents.get(it.relativePath) ?? fs.readFileSync(it.fsPath, 'utf8'),
              isBinary: false
            }))
        },
        clearStack: () => {
          stackItems = []
        },
        removeStackItem: (id) => {
          const beforeLen = stackItems.length
          stackItems = stackItems.filter((i) => i.id !== id)
          return stackItems.length < beforeLen
        }
      },
      { bridgeRoot: bridgeDir, instanceId: 'vscode-e2e-live' }
    )
    await ideServer.start()

    // Seed a stale dead-PID JetBrains instance directory to confirm auto-cleanup
    const deadDir = path.join(bridgeDir, 'instances', 'jetbrains-dead-999999')
    await fsp.mkdir(deadDir, { recursive: true })
    await fsp.writeFile(
      path.join(deadDir, 'state.json'),
      JSON.stringify({
        protocolVersion: 1,
        instanceId: 'jetbrains-dead-999999',
        pid: 999999,
        ide: 'jetbrains',
        ideVersion: '2024.1',
        workspaceName: 'dead-ws',
        workspacePath: '/nonexistent',
        updatedAt: Date.now() - 600_000,
        stackItems: [],
        activeEditor: null,
        openTabs: []
      }),
      'utf8'
    )

    const hostBundle = path.resolve(process.cwd(), 'native-host/dist/blockclip-host.cjs')
    assert.ok(fs.existsSync(hostBundle), 'Expected native-host/dist/blockclip-host.cjs to exist')
    host = new NativeHostHarness(hostBundle, bridgeDir)
  })

  after(async () => {
    host?.close()
    await ideServer?.dispose()
    if (tmpRoot) await fsp.rm(tmpRoot, { recursive: true, force: true })
  })

  it('responds to ping and discovers only live IDE instances while purging dead PIDs', async () => {
    const pong = await host.request({ type: 'ping' })
    assert.equal(pong.type, 'pong')
    assert.equal(pong.bridgeDir, bridgeDir)

    const listed = await host.request({ type: 'listInstances' })
    assert.equal(listed.type, 'instances')
    assert.equal(listed.instances.length, 1)
    assert.equal(listed.instances[0].instanceId, 'vscode-e2e-live')
    assert.equal(listed.instances[0].stackCount, 2)
  })

  it('packs Dirty Buffer ZIP via live IDE RPC and excludes sensitive files cleanly', async () => {
    const res = await host.request({
      type: 'packFromIde',
      instanceId: 'vscode-e2e-live',
      payload: {
        source: 'stack',
        format: 'zip',
        excludePaths: ['.env.local']
      }
    })

    assert.equal(res.ok, true)
    assert.equal(res.fileCount, 1)
    assert.equal(res.sensitiveExcluded, 1)
    assert.equal(res.fallbackDisk, false)

    const zipBytes = res.bytes ? res.bytes : base64ToBytes(res.dataBase64)
    const zipPath = path.join(tmpRoot, 'dirty-out.zip')
    await fsp.writeFile(zipPath, zipBytes)

    const pyOut = execFileSync(
      'python3',
      [
        '-c',
        `import zipfile, json, sys
with zipfile.ZipFile(sys.argv[1], 'r') as zf:
    assert zf.testzip() is None
    print(json.dumps({n: zf.read(n).decode('utf-8') for n in zf.namelist()}))`,
        zipPath
      ],
      { encoding: 'utf8' }
    )
    const files = JSON.parse(pyOut) as Record<string, string>
    assert.deepEqual(Object.keys(files), ['src/hello.ts'])
    assert.equal(files['src/hello.ts'], 'export const version = "dirty-in-memory-v2"\n')
  })

  it('streams >1MB binary ZIP across multiple 512KB Native Messaging chunks and decompresses cleanly', async () => {
    const res = await host.request({
      type: 'packFromIde',
      instanceId: 'vscode-e2e-live',
      payload: {
        source: 'stack',
        format: 'zip',
        customFileName: 'huge-chunk-test'
      }
    })

    assert.equal(res.ok, true)
    assert.ok(res.bytes instanceof Uint8Array, 'Expected multi-chunk response to be reassembled into Uint8Array')
    assert.ok(res.bytes.byteLength > 512 * 1024, `Expected >512KB compressed zip, got ${res.bytes.byteLength}`)

    const zipPath = path.join(tmpRoot, 'huge-out.zip')
    await fsp.writeFile(zipPath, res.bytes)
    const lengthStr = execFileSync(
      'python3',
      [
        '-c',
        `import zipfile, sys
with zipfile.ZipFile(sys.argv[1], 'r') as zf:
    assert zf.testzip() is None
    print(len(zf.read('data/large-random.txt')))`,
        zipPath
      ],
      { encoding: 'utf8' }
    ).trim()
    assert.equal(Number(lengthStr), 1_250_000)
  })

  it('supports removeIdeStackItem and clearIdeStack live RPC mutations', async () => {
    const rmRes = await host.request({
      type: 'removeIdeStackItem',
      instanceId: 'vscode-e2e-live',
      itemId: 'stack-2'
    })
    assert.equal(rmRes.ok, true)

    const afterRm = await host.request({ type: 'listInstances' })
    assert.equal(afterRm.instances[0].stackCount, 1)

    const clearRes = await host.request({
      type: 'clearIdeStack',
      instanceId: 'vscode-e2e-live'
    })
    assert.equal(clearRes.ok, true)

    const afterClear = await host.request({ type: 'listInstances' })
    assert.equal(afterClear.instances[0].stackCount, 0)
  })

  it('falls back to reading files from disk when an IDE instance does not answer RPC within timeout', async () => {
    const { LocalBridgeClient } = await import('../native-host/src/bridgeClient.ts')
    const unresponsiveDir = path.join(bridgeDir, 'instances', 'jetbrains-busy-livepid')
    await fsp.mkdir(unresponsiveDir, { recursive: true })
    const diskFile = path.join(workspaceDir, 'src', 'hello.ts')
    await fsp.writeFile(
      path.join(unresponsiveDir, 'state.json'),
      JSON.stringify({
        protocolVersion: 1,
        instanceId: 'jetbrains-busy-livepid',
        pid: process.pid,
        ide: 'jetbrains',
        ideVersion: '2024.1',
        workspaceName: 'busy-ws',
        workspacePath: workspaceDir,
        updatedAt: Date.now(),
        stackItems: [
          {
            id: 'jb-1',
            fsPath: diskFile,
            relativePath: 'src/hello.ts',
            language: 'typescript',
            isSnippet: false,
            isSensitive: false
          }
        ],
        activeEditor: null,
        openTabs: []
      }),
      'utf8'
    )

    const client = new LocalBridgeClient(bridgeDir)
    const packed = await client.packFromIde('jetbrains-busy-livepid', { source: 'stack', format: 'single_md' }, 250)
    assert.equal(packed.fallbackDisk, true)
    assert.equal(packed.fileCount, 1)
    const mdText = new TextDecoder().decode(packed.bytes)
    assert.match(mdText, /export const version = "disk-old"/)
  })
})
