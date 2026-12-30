import assert from 'node:assert'
import { describe, it } from 'node:test'
import {
  addLineNumbers,
  buildDirectoryTree,
  DEFAULT_MAX_CONTENT_SIZE_MB,
  escapeXmlAttr,
  escapeXmlText,
  estimateTokens,
  formatBinaryBlock,
  formatBytes,
  formatFileBlock,
  formatLineRange,
  formatSingleBlockDocument,
  formatStats,
  getCodeFence,
  getLanguage,
  isBinaryBuffer,
  isBinaryFile,
  isSensitiveFile,
  normalizePathKey,
  OutputDocumentBuilder,
  parseStartLineOneBased,
  resolveMaxContentLength,
  sanitizeForClipboard,
  wrapXmlCdata
} from '../formatter'

describe('Formatter & Helpers', () => {
  it('identifies binary files by extension and by NUL bytes in content', () => {
    assert.strictEqual(isBinaryFile('image.png'), true)
    assert.strictEqual(isBinaryFile('data.sqlite'), true)
    assert.strictEqual(isBinaryFile('cache.db'), true)
    assert.strictEqual(isBinaryFile('/proj/.DS_Store'), true)
    assert.strictEqual(isBinaryFile('script.ts'), false)
    assert.strictEqual(isBinaryFile('README.md'), false)

    // 模拟 SQLite 或无后缀插件数据文件（前 8KB 含 0x00 空字节）
    assert.strictEqual(isBinaryBuffer(Buffer.from('SQLite format 3\u0000more')), true)
    assert.strictEqual(isBinaryBuffer(new Uint8Array([0x41, 0x42, 0x00, 0x43])), true)
    assert.strictEqual(isBinaryBuffer(Buffer.from('export const msg = "你好世界";\n', 'utf8')), false)

    // 剪贴板写入兜底清洗 NUL
    assert.strictEqual(sanitizeForClipboard('abc\u0000def\u0000ghi'), 'abcdefghi')
    assert.strictEqual(sanitizeForClipboard('clean text'), 'clean text')
  })

  it('identifies sensitive files while allowing safe env templates', () => {
    assert.strictEqual(isSensitiveFile('/proj/.env'), true)
    assert.strictEqual(isSensitiveFile('/proj/.env.local'), true)
    assert.strictEqual(isSensitiveFile('/proj/.env.production'), true)
    assert.strictEqual(isSensitiveFile('/proj/cert/server.pem'), true)
    assert.strictEqual(isSensitiveFile('/proj/private.key'), true)
    assert.strictEqual(isSensitiveFile('/home/.ssh/id_rsa'), true)

    assert.strictEqual(isSensitiveFile('/proj/.env.example'), false)
    assert.strictEqual(isSensitiveFile('/proj/.env.sample'), false)
    assert.strictEqual(isSensitiveFile('/proj/.env.template'), false)
    assert.strictEqual(isSensitiveFile('/proj/.env.dist'), false)
    assert.strictEqual(isSensitiveFile('/proj/src/env.ts'), false)
  })

  it('resolves languages properly including extensionless filenames', () => {
    assert.strictEqual(getLanguage('main.py'), 'python')
    assert.strictEqual(getLanguage('app.tsx'), 'typescriptreact')
    assert.strictEqual(getLanguage('Cargo.toml'), 'toml')
    assert.strictEqual(getLanguage('unknown.xyz'), 'xyz')
    assert.strictEqual(getLanguage('noext'), 'plaintext')
    assert.strictEqual(getLanguage('file.txt', 'typescript'), 'typescript')

    // 无扩展名特殊文件名
    assert.strictEqual(getLanguage('/proj/Dockerfile'), 'dockerfile')
    assert.strictEqual(getLanguage('/proj/Dockerfile.prod'), 'dockerfile')
    assert.strictEqual(getLanguage('/proj/Makefile'), 'makefile')
    assert.strictEqual(getLanguage('/proj/CMakeLists.txt'), 'cmake')
  })

  it('normalizes path keys for cross-case comparison', () => {
    assert.strictEqual(normalizePathKey('D:\\Repo\\Src\\App.ts', true), 'd:/repo/src/app.ts')
    assert.strictEqual(normalizePathKey('d:/Repo/Src/App.ts', true), 'd:/repo/src/app.ts')
    assert.strictEqual(normalizePathKey('/repo/Src/App.ts', false), '/repo/Src/App.ts')
  })

  it('calculates adaptive code fences correctly', () => {
    assert.strictEqual(getCodeFence('const a = 1;'), '```')
    assert.strictEqual(getCodeFence('```js\nconst a = 1;\n```'), '````')
    assert.strictEqual(getCodeFence('````markdown\n```\n````'), '`````')
  })

  it('formats line ranges and fixes trailing-newline off-by-one', () => {
    assert.strictEqual(formatLineRange(0, 0, 10), 'line 1')
    assert.strictEqual(formatLineRange(9, 14, 5), 'lines 10-15')
    assert.strictEqual(formatLineRange(9, 15, 0), 'lines 10-15')
    assert.strictEqual(formatLineRange(9, 10, 0), 'line 10')
  })

  it('estimates tokens and formats size stats accurately', () => {
    assert.strictEqual(estimateTokens(''), 0)
    assert.strictEqual(estimateTokens('abcd'), 1)
    assert.strictEqual(estimateTokens('a'.repeat(400)), 100)
    assert.ok(estimateTokens('你好世界测试代码') >= 5)

    assert.strictEqual(formatBytes(512), '512 B')
    assert.strictEqual(formatBytes(2048), '2.0 KB')
    assert.strictEqual(formatBytes(2 * 1024 * 1024), '2.00 MB')

    const stats = formatStats('console.log("hello world");')
    assert.match(stats, /\d+(\.\d+)? (B|KB|MB), ~\d+(\.\d+k)? tokens/)
  })

  it('formats whole file block properly', () => {
    const formatted = formatFileBlock('src/app.ts', 'typescript', 'console.log("hello");')
    assert.ok(formatted.startsWith('File: src/app.ts\n\n```typescript\n'))
    assert.ok(formatted.endsWith('```\n'))
  })

  it('formats snippet block with lineRange properly', () => {
    const formatted = formatFileBlock('src/app.ts', 'typescript', 'console.log("part");', 'lines 10-15')
    assert.ok(formatted.startsWith('File: src/app.ts (lines 10-15)\n\n```typescript\n'))
    assert.ok(formatted.endsWith('```\n'))
  })

  it('resolves custom max content size in MB including unlimited (0) and invalid values', () => {
    assert.strictEqual(resolveMaxContentLength(50), 50 * 1024 * 1024)
    assert.strictEqual(resolveMaxContentLength(100), 100 * 1024 * 1024)
    assert.strictEqual(resolveMaxContentLength(0), Number.MAX_SAFE_INTEGER)
    assert.strictEqual(resolveMaxContentLength(-5), Number.MAX_SAFE_INTEGER)
    assert.strictEqual(resolveMaxContentLength(Number.NaN), DEFAULT_MAX_CONTENT_SIZE_MB * 1024 * 1024)
  })

  it('escapes XML attributes, text, and CDATA safely including </file> and ]]>', () => {
    assert.strictEqual(escapeXmlAttr('a&b<c>d"e\'f'), 'a&amp;b&lt;c&gt;d&quot;e&apos;f')
    assert.strictEqual(escapeXmlText('1 < 2 & 3 > 0'), '1 &lt; 2 &amp; 3 &gt; 0')

    const tricky = 'const end = "</file>";\nconst cdata = "]]>";'
    const wrapped = wrapXmlCdata(tricky)
    assert.ok(wrapped.startsWith('<![CDATA[\n'))
    assert.ok(wrapped.endsWith('\n]]>'))
    assert.ok(wrapped.includes('</file>'))
    assert.ok(wrapped.includes(']]]]><![CDATA[>'))
    assert.strictEqual(wrapXmlCdata(''), '<![CDATA[]]>')

    const xmlBlock = formatFileBlock('src/"a&b".ts', 'typescript', tricky, 'lines 5-6', { outputStyle: 'xml' })
    assert.ok(xmlBlock.startsWith('<file path="src/&quot;a&amp;b&quot;.ts" line_range="lines 5-6">\n'))
    assert.ok(xmlBlock.endsWith('\n</file>'))
    assert.ok(xmlBlock.includes(']]]]><![CDATA[>'))

    const binaryXml = formatBinaryBlock('assets/logo&1.png', { outputStyle: 'xml' })
    assert.strictEqual(binaryXml, '<file path="assets/logo&amp;1.png" binary="true" />')
  })

  it('prefixes 1-based line numbers for full files and snippets without phantom trailing lines', () => {
    assert.strictEqual(parseStartLineOneBased(undefined), 1)
    assert.strictEqual(parseStartLineOneBased('line 1'), 1)
    assert.strictEqual(parseStartLineOneBased('lines 42-50'), 42)

    assert.strictEqual(addLineNumbers(''), '')
    assert.strictEqual(addLineNumbers('const a = 1;\nconst b = 2;'), '1: const a = 1;\n2: const b = 2;')
    assert.strictEqual(addLineNumbers('const a = 1;\nconst b = 2;\n'), '1: const a = 1;\n2: const b = 2;\n')
    assert.strictEqual(addLineNumbers('return x;\nreturn y;', 10), '10: return x;\n11: return y;')
    assert.strictEqual(addLineNumbers('a\r\nb\r\n', 3), '3: a\r\n4: b\r\n')

    const mdSnippet = formatFileBlock('src/app.ts', 'typescript', 'const a = 1;\nconst b = 2;', 'lines 10-11', {
      showLineNumbers: true
    })
    assert.strictEqual(
      mdSnippet,
      'File: src/app.ts (lines 10-11)\n\n```typescript\n10: const a = 1;\n11: const b = 2;\n```\n'
    )
  })

  it('builds deterministic ASCII directory trees with directories first and deduplication', () => {
    assert.strictEqual(buildDirectoryTree([]), '')
    assert.strictEqual(buildDirectoryTree(['README.md']), '└── README.md')

    const tree = buildDirectoryTree(['src/b.ts', 'README.md', 'src/a.ts', 'src\\utils\\helper.ts', 'src/a.ts'])
    assert.strictEqual(
      tree,
      ['├── src/', '│   ├── utils/', '│   │   └── helper.ts', '│   ├── a.ts', '│   └── b.ts', '└── README.md'].join(
        '\n'
      )
    )
  })

  it('formats single snippet document identically to legacy Markdown under defaults and emits full XML when configured', () => {
    const legacy = formatFileBlock('src/app.ts', 'typescript', 'const x = 1;', 'line 7')
    const defaultDoc = formatSingleBlockDocument('src/app.ts', 'typescript', 'const x = 1;', 'line 7')
    assert.strictEqual(defaultDoc, legacy)

    const xmlDoc = formatSingleBlockDocument('src/app.ts', 'typescript', 'const x = 1;\nconst y = 2;', 'lines 7-8', {
      outputStyle: 'xml',
      includeDirectoryTree: true,
      showLineNumbers: true,
      headerInstructions: 'Focus on <performance> & safety.'
    })
    assert.ok(xmlDoc.startsWith('<blockclip>\n'))
    assert.ok(xmlDoc.includes('<instruction>\nFocus on &lt;performance&gt; &amp; safety.\n</instruction>'))
    assert.ok(xmlDoc.includes('<file_summary>\n'))
    assert.ok(xmlDoc.includes('<directory_structure>\n└── src/\n    └── app.ts\n</directory_structure>'))
    assert.ok(
      xmlDoc.includes(
        '<file path="src/app.ts" line_range="lines 7-8">\n<![CDATA[\n7: const x = 1;\n8: const y = 2;\n]]>\n</file>'
      )
    )
    assert.ok(xmlDoc.endsWith('\n</files>\n</blockclip>\n'))
  })

  it('accounts for headers, directory tree, XML wrappers, and line numbers against maxLength', () => {
    const options = {
      outputStyle: 'xml' as const,
      includeDirectoryTree: true,
      showLineNumbers: true,
      headerInstructions: 'Review carefully.'
    }
    const block1 = formatFileBlock('src/a.ts', 'typescript', 'const a = 1;', undefined, options)
    const block2 = formatFileBlock('src/b.ts', 'typescript', 'const b = 2;', undefined, options)

    const fullBuilder = new OutputDocumentBuilder(Number.MAX_SAFE_INTEGER, options)
    assert.strictEqual(fullBuilder.tryAdd('src/a.ts', block1), true)
    assert.strictEqual(fullBuilder.tryAdd('src/b.ts', block2), true)
    const fullOutput = fullBuilder.build()

    const oneFileBuilder = new OutputDocumentBuilder(Number.MAX_SAFE_INTEGER, options)
    assert.strictEqual(oneFileBuilder.tryAdd('src/a.ts', block1), true)
    const oneFileOutput = oneFileBuilder.build()

    // Exact budget for 1 file -> 2nd file rejected, total length <= budget, tree only contains a.ts
    const limitedBuilder = new OutputDocumentBuilder(oneFileOutput.length, options)
    assert.strictEqual(limitedBuilder.tryAdd('src/a.ts', block1), true)
    assert.strictEqual(limitedBuilder.tryAdd('src/b.ts', block2), false)
    const limitedOutput = limitedBuilder.build()
    assert.strictEqual(limitedOutput.length, oneFileOutput.length)
    assert.ok(limitedOutput.includes('a.ts'))
    assert.ok(!limitedOutput.includes('b.ts'))

    // Budget 1 char smaller than 1 file -> 0 files accepted
    const tooSmallBuilder = new OutputDocumentBuilder(oneFileOutput.length - 1, options)
    assert.strictEqual(tooSmallBuilder.tryAdd('src/a.ts', block1), false)
    assert.strictEqual(tooSmallBuilder.count(), 0)
    assert.strictEqual(tooSmallBuilder.build(), '')

    // Exact budget for both files -> both accepted
    const exactBothBuilder = new OutputDocumentBuilder(fullOutput.length, options)
    assert.strictEqual(exactBothBuilder.tryAdd('src/a.ts', block1), true)
    assert.strictEqual(exactBothBuilder.tryAdd('src/b.ts', block2), true)
    assert.strictEqual(exactBothBuilder.build(), fullOutput)
  })
})
