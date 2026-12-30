import assert from 'node:assert/strict'
import test from 'node:test'
import {
  estimateBlockClipForChat,
  looksLikeBlockClipText,
  matchFenceStart,
  normalizePath
} from '../src/shared/blockclip-detect.js'
import { isSensitiveFile, mergeParsedFiles, parseBlockClipText } from '../src/zip/parser.js'

test('matchFenceStart handles backtick and tilde fences and rejects inline backticks', () => {
  assert.deepEqual(matchFenceStart('```ts'), { fenceChar: '`', fenceLen: 3, infoStr: 'ts' })
  assert.deepEqual(matchFenceStart('   ~~~~python'), { fenceChar: '~', fenceLen: 4, infoStr: 'python' })
  assert.equal(matchFenceStart('```foo`bar'), null)
  assert.equal(matchFenceStart('    ```indented'), null)
})

test('normalizePath strips traversal, drive letters, and illegal characters', () => {
  assert.equal(normalizePath('`src/utils/helper.ts`'), 'src/utils/helper.ts')
  assert.equal(normalizePath('C:\\repo\\..\\secret\\a.txt'), 'secret/a.txt')
  assert.equal(normalizePath('../../etc/passwd'), 'etc/passwd')
  assert.equal(normalizePath('src/foo:bar?.ts'), 'src/foo_bar_.ts')
})

test('parseBlockClipText parses multi-file snippets, ignores fake headers inside code blocks, and handles nested fences', () => {
  const input = [
    'File: src/a.md',
    '````markdown',
    'File: fake/inside.ts',
    '```ts',
    'export const x = 1',
    '```',
    '````',
    '',
    'File: src/b.py (lines 1-3)',
    '~~~python',
    'def hello():',
    '    return "hi"',
    '~~~'
  ].join('\n')

  const parsed = parseBlockClipText(input)
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0].relativePath, 'src/a.md')
  assert.match(parsed[0].content, /File: fake\/inside\.ts/)
  assert.equal(parsed[1].relativePath, 'src/b.py')
  assert.equal(parsed[1].lineRange, 'lines 1-3')
  assert.match(parsed[1].content, /def hello/)
})

test('parseBlockClipText handles unclosed fences and merges multi-slice fragments', () => {
  const input = [
    'File: src/app.ts (lines 1-2)',
    '```ts',
    'const a = 1',
    '```',
    'File: src/app.ts (lines 10-12)',
    '```ts',
    'const b = 2'
  ].join('\n')

  const parsed = parseBlockClipText(input)
  assert.equal(parsed.length, 2)
  assert.equal(parsed[1].content, 'const b = 2')

  const merged = mergeParsedFiles(parsed)
  assert.equal(merged.length, 1)
  assert.equal(merged[0].snippetsCount, 2)
  assert.match(merged[0].content, /lines 1-2/)
  assert.match(merged[0].content, /lines 10-12/)
})

test('isSensitiveFile flags .env and private key files', () => {
  assert.equal(isSensitiveFile('.env.local'), true)
  assert.equal(isSensitiveFile('config/key.pem'), true)
  assert.equal(isSensitiveFile('src/index.js'), false)
})

test('estimateBlockClipForChat and looksLikeBlockClipText agree on multi-file and long single-file BlockClip text', () => {
  const multiFile = [
    'File: src/one.js',
    '```js',
    'export const one = 1',
    '```',
    'File: src/two.js',
    '```js',
    'export const two = 2',
    '```'
  ].join('\n')

  const estMulti = estimateBlockClipForChat(multiFile)
  assert.equal(estMulti.match, true)
  assert.equal(estMulti.estimatedFiles, 2)
  assert.equal(looksLikeBlockClipText(multiFile), true)

  const shortSingle = 'File: src/one.js\n```js\nconst x = 1\n```'
  assert.equal(estimateBlockClipForChat(shortSingle).match, false)
  assert.equal(looksLikeBlockClipText(shortSingle), false)

  const longSingle = `File: src/big.js\n\`\`\`js\n${'a'.repeat(4200)}\n\`\`\``
  assert.equal(estimateBlockClipForChat(longSingle).match, true)
  assert.equal(looksLikeBlockClipText(longSingle), true)
})
