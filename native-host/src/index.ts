import { bytesToBase64, MAX_BINARY_CHUNK_BYTES, splitBytesIntoChunks } from '../../shared/chunkCodec'
import { BRIDGE_PROTOCOL_VERSION, type NativeRequestMessage, type NativeResponseMessage } from '../../shared/protocol'
import { LocalBridgeClient } from './bridgeClient'
import { attachNativeReader, NativeMessageWriter } from './framing'

const HOST_VERSION = '1.0.0'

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
    await send({
      id,
      type: 'error',
      error: err instanceof Error ? err.message : String(err)
    })
  }
}

export function startNativeHost(bridgeRoot?: string): void {
  const client = new LocalBridgeClient(bridgeRoot)
  const writer = new NativeMessageWriter(process.stdout)

  attachNativeReader(
    process.stdin,
    (msg) => handleRequest(msg, client, writer),
    (err) => {
      process.stderr.write(`[blockclip-host] fatal read error: ${err.message}\n`)
      process.exit(1)
    },
    () => {
      process.exit(0)
    }
  )
}

startNativeHost()
