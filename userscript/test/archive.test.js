import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildBacktickFence,
  buildDirectoryTreeText,
  computeCrc32,
  createNativeZipBlob,
  createSingleMarkdownBlob
} from '../src/zip/archive.js'

test('computeCrc32 matches standard IEEE 802.3 CRC-32 test vector', () => {
  const bytes = new TextEncoder().encode('123456789')
  assert.equal(computeCrc32(bytes), 0xcbf43926)
})

test('buildBacktickFence avoids colliding with existing backtick runs', () => {
  assert.equal(buildBacktickFence('const x = 1'), '```')
  assert.equal(buildBacktickFence('```js\ncode\n```'), '````')
  assert.equal(buildBacktickFence('````\nnested\n````'), '`````')
})

test('buildDirectoryTreeText renders deterministic ASCII directory tree', () => {
  const tree = buildDirectoryTreeText([
    { relativePath: 'src/utils/a.ts' },
    { relativePath: 'README.md' },
    { relativePath: 'src/index.ts' }
  ])
  assert.match(tree, /src\//)
  assert.match(tree, /index\.ts/)
  assert.match(tree, /README\.md/)
})

test('createNativeZipBlob produces valid PKZIP structure with UTF-8 entries', async () => {
  const files = [
    { relativePath: 'src/hello.txt', content: 'Hello BlockClip! '.repeat(40), language: 'text', isBinary: false },
    { relativePath: '中文/测试.md', content: '# 标题\n内容', language: 'markdown', isBinary: false }
  ]

  const result = await createNativeZipBlob(files)
  assert.ok(result?.blob)
  assert.match(result.engine, /^Native (DEFLATE|STORE)$/)

  const buf = new Uint8Array(await result.blob.arrayBuffer())
  const dv = new DataView(buf.buffer)

  // Local file header signature: PK\x03\x04
  assert.equal(dv.getUint32(0, true), 0x04034b50)

  // Locate EOCD signature: PK\x05\x06 at the end (no comment => 22 bytes from end)
  const eocdOffset = buf.length - 22
  assert.equal(dv.getUint32(eocdOffset, true), 0x06054b50)

  // 2 entries
  const entryCount = dv.getUint16(eocdOffset + 8, true)
  assert.equal(entryCount, 2)

  // Central directory starts at offset specified in EOCD
  const cdOffset = dv.getUint32(eocdOffset + 16, true)
  assert.equal(dv.getUint32(cdOffset, true), 0x02014b50)
})

test('createSingleMarkdownBlob combines files with directory tree and collision-safe fences', async () => {
  const blob = await createSingleMarkdownBlob([
    { relativePath: 'src/demo.md', content: '```js\nconsole.log(1)\n```', language: 'markdown', isBinary: false },
    { relativePath: 'src/app.ts', content: 'export const ok = true', language: 'ts', isBinary: false }
  ])
  const text = await blob.text()
  assert.match(text, /# BlockClip Project Bundle/)
  assert.match(text, /> Total Files: 2/)
  assert.match(text, /## Directory Structure/)
  assert.match(text, /### File: `src\/demo\.md`/)
  assert.match(text, /````markdown/)
  assert.match(text, /### File: `src\/app\.ts`/)
})
