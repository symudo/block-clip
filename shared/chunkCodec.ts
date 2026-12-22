import type { NativeChunkMessage } from './protocol'

/**
 * Chrome Native Messaging limits each Host -> Extension JSON message to 1 MB.
 * 512 KB binary becomes ~683 KB in base64, comfortably below 1 MB including JSON metadata.
 */
export const MAX_BINARY_CHUNK_BYTES = 512 * 1024

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
  }
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length))
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

export function base64ToBytes(base64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(base64, 'base64')
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  }
  const binary = atob(base64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

export interface ChunkMeta {
  fileName: string
  mimeType: string
  byteLength: number
  fileCount: number
  engine: string
  sensitiveExcluded: number
  fallbackDisk?: boolean
}

export function splitBytesIntoChunks(
  id: string,
  bytes: Uint8Array,
  meta: ChunkMeta,
  chunkSize = MAX_BINARY_CHUNK_BYTES
): NativeChunkMessage[] {
  const safeChunkSize = Math.max(1024, chunkSize)
  const total = Math.max(1, Math.ceil(bytes.byteLength / safeChunkSize))
  const chunks: NativeChunkMessage[] = []
  for (let seq = 0; seq < total; seq++) {
    const start = seq * safeChunkSize
    const end = Math.min(bytes.byteLength, start + safeChunkSize)
    const slice = bytes.subarray(start, end)
    const msg: NativeChunkMessage = {
      id,
      type: 'chunk',
      seq,
      total,
      dataBase64: bytesToBase64(slice)
    }
    if (seq === 0) {
      msg.fileName = meta.fileName
      msg.mimeType = meta.mimeType
      msg.byteLength = meta.byteLength
      msg.fileCount = meta.fileCount
      msg.engine = meta.engine
      msg.sensitiveExcluded = meta.sensitiveExcluded
      if (meta.fallbackDisk) msg.fallbackDisk = true
    }
    chunks.push(msg)
  }
  return chunks
}

export interface ReassembledPayload {
  bytes: Uint8Array
  meta: ChunkMeta
}

export class ChunkReassembler {
  private pending = new Map<
    string,
    {
      total: number
      received: number
      parts: Array<Uint8Array | undefined>
      meta: ChunkMeta | null
    }
  >()

  public push(msg: NativeChunkMessage): ReassembledPayload | null {
    let bucket = this.pending.get(msg.id)
    if (!bucket) {
      bucket = {
        total: msg.total,
        received: 0,
        parts: new Array(msg.total),
        meta: null
      }
      this.pending.set(msg.id, bucket)
    }

    if (msg.seq < 0 || msg.seq >= bucket.total) {
      this.pending.delete(msg.id)
      throw new Error(`Invalid chunk sequence ${msg.seq}/${bucket.total}`)
    }

    if (msg.seq === 0) {
      bucket.meta = {
        fileName: msg.fileName || 'blockclip.zip',
        mimeType: msg.mimeType || 'application/octet-stream',
        byteLength: msg.byteLength ?? 0,
        fileCount: msg.fileCount ?? 0,
        engine: msg.engine || 'unknown',
        sensitiveExcluded: msg.sensitiveExcluded ?? 0,
        fallbackDisk: msg.fallbackDisk
      }
    }

    if (!bucket.parts[msg.seq]) {
      bucket.parts[msg.seq] = base64ToBytes(msg.dataBase64)
      bucket.received += 1
    }

    if (bucket.received < bucket.total) {
      return null
    }

    this.pending.delete(msg.id)
    let totalBytes = 0
    for (const part of bucket.parts) {
      if (!part) throw new Error(`Missing chunk in payload ${msg.id}`)
      totalBytes += part.byteLength
    }

    const merged = new Uint8Array(totalBytes)
    let offset = 0
    for (const part of bucket.parts) {
      if (!part) continue
      merged.set(part, offset)
      offset += part.byteLength
    }

    const meta = bucket.meta ?? {
      fileName: 'blockclip.zip',
      mimeType: 'application/octet-stream',
      byteLength: totalBytes,
      fileCount: 0,
      engine: 'unknown',
      sensitiveExcluded: 0
    }

    if (meta.byteLength > 0 && meta.byteLength !== totalBytes) {
      throw new Error(`Reassembled byte length mismatch: expected ${meta.byteLength}, got ${totalBytes}`)
    }

    return { bytes: merged, meta: { ...meta, byteLength: totalBytes } }
  }

  public clear(id: string): void {
    this.pending.delete(id)
  }
}
