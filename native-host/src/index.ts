import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { bytesToBase64, MAX_BINARY_CHUNK_BYTES, splitBytesIntoChunks } from '../../shared/chunkCodec'
import { BRIDGE_PROTOCOL_VERSION, type NativeRequestMessage, type NativeResponseMessage } from '../../shared/protocol'
import { LocalBridgeClient } from './bridgeClient'
import { attachNativeReader, NativeMessageWriter } from './framing'

const HOST_VERSION = '1.0.1'

function resolveLogFilePath(): string {
  const override = process.env.BLOCKCLIP_HOST_LOG?.trim()
  if (override) return path.resolve(override)
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA?.trim() || path.join(os.homedir(), 'AppData', 'Local')
    return path.join(localAppData, 'BlockClip', 'native-host', 'host.log')
  }
  return path.join(os.homedir(), '.blockclip', 'host.log')
}

function appendHostLog(line: string): void {
  try {
    const logPath = resolveLogFilePath()
    fs.mkdirSync(path.dirname(logPath), { recursive: true })
    // Rotate if log exceeds 512 KB
    try {
      const stat = fs.statSync(logPath)
      if (stat.size > 512 * 1024) {
        fs.writeFileSync(logPath, '', 'utf8')
      }
    } catch {}
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] [pid:${process.pid}] ${line}\n`, 'utf8')
  } catch {
    // Logging must never crash stdio framing
  }
}

async function handleRequest(rawMsg: unknown, client: LocalBridgeClient, writer: NativeMessageWriter): Promise<void> {
  const msg = rawMsg as Partial<NativeRequestMessage> | null
  const id = typeof msg?.id === 'string' ? msg.id : 'unknown'

  const send = async (resp: NativeResponseMessage) => {
    await writer.send(resp)
  }

  try {
    if (!msg || typeof msg.type !== 'string') {
      await send({ id, type: 'error', error: 'Invalid Native Messaging request payload' })
      return
    }

    switch (msg.type) {
      case 'ping': {
        await send({
          id,
          type: 'pong',
          hostVersion: HOST_VERSION,
          bridgeDir: client.bridgeRoot,
          protocolVersion: BRIDGE_PROTOCOL_VERSION
        })
        return
      }

      case 'listInstances': {
        const instances = await client.listInstances()
        await send({
          id,
          type: 'instances',
          instances,
          bridgeDir: client.bridgeRoot
        })
        return
      }

      case 'packFromIde': {
        if (!msg.instanceId || !msg.payload) {
          await send({ id, type: 'error', error: 'Missing instanceId or payload' })
          return
        }
        const packed = await client.packFromIde(msg.instanceId, msg.payload)
        if (packed.bytes.byteLength <= MAX_BINARY_CHUNK_BYTES) {
          await send({
            id,
            type: 'packResult',
            ok: true,
            fileName: packed.fileName,
            mimeType: packed.mimeType,
            byteLength: packed.bytes.byteLength,
            fileCount: packed.fileCount,
            engine: packed.engine,
            sensitiveExcluded: packed.sensitiveExcluded,
            fallbackDisk: packed.fallbackDisk,
            dataBase64: bytesToBase64(packed.bytes)
          })
          return
        }

        const chunks = splitBytesIntoChunks(id, packed.bytes, {
          fileName: packed.fileName,
          mimeType: packed.mimeType,
          byteLength: packed.bytes.byteLength,
          fileCount: packed.fileCount,
          engine: packed.engine,
          sensitiveExcluded: packed.sensitiveExcluded,
          fallbackDisk: packed.fallbackDisk
        })
        for (const chunk of chunks) {
          await send(chunk)
        }
        return
      }

      case 'clearIdeStack': {
        if (!msg.instanceId) {
          await send({ id, type: 'error', error: 'Missing instanceId' })
          return
        }
        const { response } = await client.sendRpc(msg.instanceId, 'clearStack', {})
        await send({ id, type: 'actionResult', ok: response.ok, error: response.error })
        return
      }

      case 'removeIdeStackItem': {
        if (!msg.instanceId || !msg.itemId) {
          await send({ id, type: 'error', error: 'Missing instanceId or itemId' })
          return
        }
        const { response } = await client.sendRpc(msg.instanceId, 'removeStackItem', { id: msg.itemId })
        await send({ id, type: 'actionResult', ok: response.ok, error: response.error })
        return
      }

      default: {
        await send({
          id,
          type: 'error',
          error: `Unsupported request type: ${String((msg as { type?: unknown }).type)}`
        })
      }
    }
  } catch (err) {
    const errText = err instanceof Error ? err.message : String(err)
    appendHostLog(`request error (${String(msg?.type)}): ${errText}`)
    await send({
      id,
      type: 'error',
      error: errText
    })
  }
}

export function startNativeHost(bridgeRoot?: string): void {
  const client = new LocalBridgeClient(bridgeRoot)
  const writer = new NativeMessageWriter(process.stdout)
  appendHostLog(`started v${HOST_VERSION} node=${process.version} bridgeDir=${client.bridgeRoot}`)

  process.on('uncaughtException', (err) => {
    appendHostLog(`uncaughtException: ${err.stack || err.message}`)
  })
  process.on('unhandledRejection', (reason) => {
    appendHostLog(`unhandledRejection: ${String(reason)}`)
  })

  attachNativeReader(
    process.stdin,
    (msg) => handleRequest(msg, client, writer),
    (err) => {
      appendHostLog(`fatal read error: ${err.message}`)
      process.stderr.write(`[blockclip-host] fatal read error: ${err.message}\n`)
      process.exit(1)
    },
    () => {
      appendHostLog('stdin closed, exiting cleanly')
      process.exit(0)
    }
  )
}

startNativeHost()
