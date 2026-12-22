import * as assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import * as zlib from 'node:zlib'
import { encodeNativeFrame, NativeFrameDecoder } from '../native-host/src/framing.ts'
import {
  estimateBlockClipForChat,
  isSensitivePath,
  mergeParsedFiles,
  normalizePath,
  parseBlockClipText
} from '../shared/blockclipParser.ts'
import { ChunkReassembler, splitBytesIntoChunks } from '../shared/chunkCodec.ts'
import { inferArchiveFileName, makeTextFileName, utf8ByteLength } from '../shared/fileNaming.ts'
import { buildDirectoryTreeText, buildSingleMarkdownText } from '../shared/markdownPacker.ts'
import { buildZipArchive } from '../shared/zipBuilder.ts'

describe('shared/blockclipParser', () => {
  it('parses multi-file BlockClip markdown with nested fences, stray fences, binary placeholders, and snippet merging', () => {
    const raw = [
      '```txt',
      'File: fake/inside-stray-fence.ts',
      '```',
      '',
      'File: ../src/app.ts (lines 1-5)',
      '',
      '```typescript',
      'export const a = 1',
      '```',
      '',
      '---',
      '',
      'File: src/app.ts (lines 10-12)',
      '',
      '```ts',
      'export const b = 2',
      '```',
      '',
      '---',
      '',
      'File: docs/readme.md',
      '',
      '````markdown',
      '```js',
      'File: fake/inside-nested.js',
      '```',
      '````',
      '',
      '---',
      '',
      'File: assets/logo.png',
      '',
      '---',
      '',
      'File: .env.production',
      '',
      '```dotenv',
      'API_KEY=secret',
      '```'
    ].join('\n')

    const probe = estimateBlockClipForChat(raw)
    assert.equal(probe.match, true)
    assert.ok(probe.estimatedFiles >= 3)

    const parsed = parseBlockClipText(raw)
    assert.equal(parsed.length, 5)

    const merged = mergeParsedFiles(parsed)
    assert.equal(merged.length, 4)

    const app = merged.find((m) => m.relativePath === 'src/app.ts')
    assert.ok(app)
    assert.equal(app.snippetCount, 2)
    assert.match(app.content, /Snippet #1 \(lines 1-5\)/)
    assert.match(app.content, /Snippet #2 \(lines 10-12\)/)

    const readme = merged.find((m) => m.relativePath === 'docs/readme.md')
    assert.ok(readme)
    assert.match(readme.content, /File: fake\/inside-nested\.js/)

    const bin = merged.find((m) => m.relativePath === 'assets/logo.png')
    assert.ok(bin)
    assert.equal(bin.isBinary, true)

    const env = merged.find((m) => m.relativePath === '.env.production')
    assert.ok(env)
    assert.equal(env.isSensitive, true)
  })

  it('sanitizes path traversal and distinguishes sensitive vs safe env templates', () => {
    assert.equal(normalizePath('C:\\Users\\..\\src\\./index.ts'), 'src/index.ts')
    assert.equal(isSensitivePath('.env'), true)
    assert.equal(isSensitivePath('.env.local'), true)
    assert.equal(isSensitivePath('.env.example'), false)
    assert.equal(isSensitivePath('certs/server.key'), true)
    assert.equal(isSensitivePath('src/secretHelper.ts'), false)
  })
})

describe('shared/zipBuilder & markdownPacker', () => {
  it('creates a valid PKZIP archive verified byte-for-byte with Python zipfile', async () => {
    const entries = [
      { relativePath: 'src/index.ts', content: 'export const greeting = "Hello BlockClip!"\n'.repeat(20) },
      { relativePath: 'docs/中文说明.md', content: '# 中文标题\n\n测试 UTF-8 路径与内容 🚀\n' },
      { relativePath: 'tiny.txt', content: 'hi' }
    ]

    const zip = await buildZipArchive(entries, {
      deflateRaw: (raw) => {
        const buf = zlib.deflateRawSync(raw)
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
      }
    })

    assert.equal(zip.fileCount, 3)
    assert.equal(zip.engine, 'Native DEFLATE')

    const tmpZip = path.join(os.tmpdir(), `blockclip-verify-${Date.now()}.zip`)
    fs.writeFileSync(tmpZip, zip.bytes)
    try {
      const pyOut = execFileSync(
        'python3',
        [
          '-c',
          `import zipfile, json, sys
with zipfile.ZipFile(sys.argv[1], 'r') as zf:
    assert zf.testzip() is None
    out = {name: zf.read(name).decode('utf-8') for name in zf.namelist()}
print(json.dumps(out, ensure_ascii=False))`,
          tmpZip
        ],
        { encoding: 'utf8' }
      )
      const extracted = JSON.parse(pyOut) as Record<string, string>
      assert.equal(extracted['src/index.ts'], entries[0].content)
      assert.equal(extracted['docs/中文说明.md'], entries[1].content)
      assert.equal(extracted['tiny.txt'], entries[2].content)
    } finally {
      fs.rmSync(tmpZip, { force: true })
    }
  })

  it('generates single markdown with sorted ASCII tree and adaptive backtick fences', () => {
    const tree = buildDirectoryTreeText(['src/b.ts', 'src/a.ts', 'README.md'])
    assert.match(tree, /├── src\//)
    assert.match(tree, /└── README\.md/)

    const md = buildSingleMarkdownText([
      { relativePath: 'README.md', language: 'markdown', content: '```ts\nconst x = 1\n```' }
    ])
    assert.match(md, /````markdown/)
  })
})

describe('shared/fileNaming & chunkCodec & native framing', () => {
  it('handles Emoji-safe truncation, pure extension override, and UTF-8 byte counting', () => {
    const { fileName } = makeTextFileName('🚀🔥🎉你好世界测试标题超长行内容\nsecond line', '', '.txt', true)
    assert.ok(fileName.endsWith('.txt'))
    assert.ok(!/[\uD800-\uDFFF]/.test(fileName.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')))

    const pureExt = makeTextFileName('hello world', '.md', '.txt', true)
    assert.ok(pureExt.fileName.endsWith('.md'))

    const archiveName = inferArchiveFileName(['src/a.ts', 'src/b.ts'], '.zip', '', 'my-repo')
    assert.match(archiveName.fileName, /^my-repo_\d{6}(_\d+)?\.zip$/)
    assert.equal(utf8ByteLength('你好🚀'), 10)
  })

  it('splits and reassembles multi-megabyte binary payloads accurately across 512KB chunks', () => {
    const original = new Uint8Array(1_350_000)
    for (let i = 0; i < original.length; i++) original[i] = (i * 31) & 0xff

    const chunks = splitBytesIntoChunks('req-big', original, {
      fileName: 'big.zip',
      mimeType: 'application/zip',
      byteLength: original.byteLength,
      fileCount: 42,
      engine: 'Native DEFLATE',
      sensitiveExcluded: 1
    })
    assert.equal(chunks.length, 3)

    const reassembler = new ChunkReassembler()
    let result = null
    for (const ch of chunks) {
      result = reassembler.push(ch)
    }
    assert.ok(result)
    assert.equal(result.meta.fileName, 'big.zip')
    assert.equal(result.meta.fileCount, 42)
    assert.deepEqual(result.bytes, original)
  })

  it('decodes split and sticky Native Messaging 4-byte LE frames', () => {
    const f1 = encodeNativeFrame({ id: '1', type: 'ping' })
    const f2 = encodeNativeFrame({ id: '2', type: 'listInstances', note: '中文帧' })
    const combined = Buffer.concat([f1, f2])

    const decoder = new NativeFrameDecoder()
    const out: unknown[] = []
    // Feed 3 bytes at a time to stress-test partial header & payload boundaries
    for (let i = 0; i < combined.length; i += 3) {
      out.push(...decoder.push(combined.subarray(i, Math.min(i + 3, combined.length))))
    }
    assert.equal(out.length, 2)
    assert.deepEqual(out[0], { id: '1', type: 'ping' })
    assert.deepEqual(out[1], { id: '2', type: 'listInstances', note: '中文帧' })
  })
})
