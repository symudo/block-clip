import type { Readable, Writable } from 'node:stream'

const MAX_INCOMING_MESSAGE_BYTES = 16 * 1024 * 1024 // 16 MB safety guard

export function encodeNativeFrame(message: unknown): Buffer {
  const jsonBytes = Buffer.from(JSON.stringify(message), 'utf8')
  const header = Buffer.allocUnsafe(4)
  header.writeUInt32LE(jsonBytes.length, 0)
  return Buffer.concat([header, jsonBytes])
}

export class NativeFrameDecoder {
  private buffer: Buffer = Buffer.alloc(0)

  public push(chunk: Buffer): unknown[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    const messages: unknown[] = []

    while (this.buffer.length >= 4) {
      const msgLen = this.buffer.readUInt32LE(0)
      if (msgLen > MAX_INCOMING_MESSAGE_BYTES) {
        throw new Error(`Incoming Native Messaging frame exceeds limit: ${msgLen} bytes`)
      }
      if (this.buffer.length < 4 + msgLen) {
        break
      }
      const payloadBuf = this.buffer.subarray(4, 4 + msgLen)
      this.buffer = this.buffer.subarray(4 + msgLen)
      messages.push(JSON.parse(payloadBuf.toString('utf8')))
    }

    return messages
  }
}

export class NativeMessageWriter {
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly output: Writable) {}

  public send(message: unknown): Promise<void> {
    const frame = encodeNativeFrame(message)
    this.queue = this.queue.then(
      () =>
        new Promise<void>((resolve, reject) => {
          const ok = this.output.write(frame, (err) => {
            if (err) reject(err)
          })
          if (ok) {
            resolve()
          } else {
            this.output.once('drain', resolve)
            this.output.once('error', reject)
          }
        })
    )
    return this.queue
  }
}

export function attachNativeReader(
  input: Readable,
  onMessage: (msg: unknown) => void | Promise<void>,
  onError: (err: Error) => void,
  onEnd?: () => void
): void {
  const decoder = new NativeFrameDecoder()
  input.on('data', (chunk: Buffer | string) => {
    try {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      const msgs = decoder.push(buf)
      for (const msg of msgs) {
        void Promise.resolve(onMessage(msg)).catch((err) => {
          onError(err instanceof Error ? err : new Error(String(err)))
        })
      }
    } catch (err) {
      onError(err instanceof Error ? err : new Error(String(err)))
    }
  })
  input.on('error', onError)
  if (onEnd) {
    input.on('end', onEnd)
  }
}
