import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { ZIP_I18N } from '../src/blockclip-to-zip/i18n.js'
import { computeCrc32, createNativeZipBlob, createSingleMarkdownBlob } from '../src/blockclip-to-zip/packer.js'
import {
  estimateBlockClipForChat,
  isSensitiveFile,
  mergeParsedFiles,
  normalizePath,
  parseBlockClipText
} from '../src/blockclip-to-zip/parser.js'
import { getMimeType, makeFileName, sanitizeBaseName } from '../src/paste-as-file/filename.js'
import { PASTE_I18N } from '../src/paste-as-file/i18n.js'
import { contrastRatio, PASTE_THEMES, ZIP_THEMES } from '../src/shared/contrast.js'
import { createTranslator, detectLocale, normalizeLang } from '../src/shared/i18n.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const USERSCRIPT_DIR = path.resolve(__dirname, '..')

describe('BlockClip parser', () => {
  it('parses fenced code blocks with File: path headers', () => {
    const sample = [
      'File: src/app.ts',
      '```ts',
      'export const x = 1',
      '```',
      '',
      'File: src/utils/math.ts',
      '```ts',
      'export const add = (a: number, b: number) => a + b',
      '```'
    ].join('\n')

    const parsed = parseBlockClipText(sample)
    assert.equal(parsed.length, 2)
    assert.equal(parsed[0].relativePath, 'src/app.ts')
    assert.equal(parsed[0].content, 'export const x = 1')
    assert.equal(parsed[1].relativePath, 'src/utils/math.ts')
  })

  it('handles nested triple backticks inside 4-backtick fences', () => {
    const sample = ['File: docs/guide.md', '````markdown', '# Title', '```js', 'console.log(1)', '```', '````'].join(
      '\n'
    )

    const parsed = parseBlockClipText(sample)
    assert.equal(parsed.length, 1)
    assert.equal(parsed[0].relativePath, 'docs/guide.md')
    assert.ok(parsed[0].content.includes('```js'))
  })

  it('normalizes paths and rejects traversal / invalid segments', () => {
    assert.equal(normalizePath('src/index.ts'), 'src/index.ts')
    assert.equal(normalizePath('./src\\nested//file.js'), 'src/nested/file.js')
    assert.equal(normalizePath('../../../etc/passwd'), 'etc/passwd')
    assert.equal(normalizePath('C:\\repo\\src\\main.ts'), 'repo/src/main.ts')
    assert.equal(normalizePath(''), '')
    assert.equal(normalizePath('../..'), '')
  })

  it('detects sensitive files', () => {
    assert.equal(isSensitiveFile('.env'), true)
    assert.equal(isSensitiveFile('config/.env.production'), true)
    assert.equal(isSensitiveFile('keys/id_rsa'), true)
    assert.equal(isSensitiveFile('certs/server.pem'), true)
    assert.equal(isSensitiveFile('src/index.ts'), false)
  })

  it('merges parsed file slices by relativePath', () => {
    const merged = mergeParsedFiles([
      { relativePath: 'a.ts', content: 'old', language: 'ts', isBinaryPlaceholder: false },
      { relativePath: 'a.ts', content: 'new', language: 'ts', isBinaryPlaceholder: false },
      { relativePath: 'b.ts', content: 'two', language: 'ts', isBinaryPlaceholder: false }
    ])
    assert.equal(merged.length, 2)
    assert.equal(merged.find((f) => f.relativePath === 'a.ts')?.content, 'old\n\nnew')
  })

  it('estimates BlockClip payloads for chat paste interception', () => {
    const multi = ['File: a.ts', '```ts', 'const a = 1', '```', 'File: b.ts', '```ts', 'const b = 2', '```'].join('\n')
    const est = estimateBlockClipForChat(multi)
    assert.equal(est.match, true)
    assert.equal(est.estimatedFiles, 2)

    const plain = 'Hello world, this is just a regular chat message.'
    assert.equal(estimateBlockClipForChat(plain).match, false)
  })
})

describe('BlockClip ZIP & Markdown packer', () => {
  it('computes IEEE 802.3 CRC32 accurately', () => {
    const bytes = new TextEncoder().encode('123456789')
    assert.equal(computeCrc32(bytes), 0xcbf43926)
  })

  it('builds a valid PKZIP archive with local, central, and EOCD signatures', async () => {
    const files = [
      { relativePath: 'src/hello.ts', content: 'console.log("hello")\n' },
      { relativePath: '文档/说明.md', content: '# 中文测试\n' }
    ]
    const result = await createNativeZipBlob(files)
    assert.ok(result?.blob instanceof Blob)
    assert.equal(result.blob.type, 'application/zip')
    const buf = new Uint8Array(await result.blob.arrayBuffer())
    // Local file header signature: PK\x03\x04
    assert.equal(buf[0], 0x50)
    assert.equal(buf[1], 0x4b)
    assert.equal(buf[2], 0x03)
    assert.equal(buf[3], 0x04)
    // General purpose bit flag bit 11 (UTF-8 = 0x0800)
    const flags = buf[6] | (buf[7] << 8)
    assert.equal(flags & 0x0800, 0x0800)
    // End of central directory signature: PK\x05\x06
    const eocdOffset = buf.length - 22
    assert.equal(buf[eocdOffset], 0x50)
    assert.equal(buf[eocdOffset + 1], 0x4b)
    assert.equal(buf[eocdOffset + 2], 0x05)
    assert.equal(buf[eocdOffset + 3], 0x06)
  })

  it('builds a single Markdown bundle with adaptive fences', async () => {
    const blob = await createSingleMarkdownBlob([
      { relativePath: 'README.md', content: '```js\nalert(1)\n```', language: 'markdown' },
      { relativePath: 'src/index.ts', content: 'export default 42', language: 'ts' }
    ])
    assert.ok(blob instanceof Blob)
    const text = await blob.text()
    assert.ok(text.includes('````markdown') || text.includes('````md'))
    assert.ok(text.includes('README.md'))
    assert.ok(text.includes('src/index.ts'))
  })
})

describe('Paste-as-File filename utilities', () => {
  it('sanitizes filenames and preserves Unicode without splitting surrogate pairs', () => {
    assert.equal(sanitizeBaseName('  hello:world/test?  '), 'hello_world_test')
    const emojiStr = '🚀'.repeat(40)
    const sanitized = sanitizeBaseName(emojiStr)
    assert.ok(sanitized.length > 0)
    // Ensure no unpaired surrogate code units
    assert.equal(/[\uD800-\uDFFF]/.test(sanitized.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')), false)
  })

  it('generates valid filenames and MIME types', () => {
    const { fileName: name1 } = makeFileName('# My Title\nBody', '', '.md', { smartName: true })
    assert.ok(name1.endsWith('.md'))
    assert.ok(name1.includes('My_Title'))

    const { fileName: name2 } = makeFileName('hello world', '.md', '.txt', { smartName: false })
    assert.ok(name2.endsWith('.md'))

    assert.equal(getMimeType('notes.md'), 'text/markdown')
    assert.equal(getMimeType('data.json'), 'application/json')
    assert.equal(getMimeType('script.py'), 'text/x-python')
  })
})

describe('Bilingual EN/ZH i18n', () => {
  it('detects locale from explicit preference and navigator languages', () => {
    assert.equal(normalizeLang('en'), 'en')
    assert.equal(normalizeLang('zh-CN'), 'zh-CN')
    assert.equal(normalizeLang('invalid'), 'auto')

    assert.equal(detectLocale('en', { languages: ['zh-CN'] }), 'en')
    assert.equal(detectLocale('zh-CN', { languages: ['en-US'] }), 'zh-CN')
    assert.equal(detectLocale('auto', { languages: ['zh-CN', 'en'] }), 'zh-CN')
    assert.equal(detectLocale('auto', { languages: ['zh-TW'] }), 'zh-CN')
    assert.equal(detectLocale('auto', { languages: ['en-US', 'zh-CN'] }), 'en')
    assert.equal(detectLocale('auto', { languages: ['fr-FR'] }), 'en')
  })

  it('interpolates placeholders and falls back cleanly', () => {
    const t = createTranslator(ZIP_I18N, () => 'en')
    const enMsg = t('dockMovedAnnouncement', { edge: 'left', pct: 40 })
    assert.ok(enMsg.includes('left'))
    assert.ok(enMsg.includes('40'))
    const tZh = createTranslator(ZIP_I18N, () => 'zh-CN')
    const zhMsg = tZh('dockMovedAnnouncement', { edge: '左', pct: 40 })
    assert.ok(zhMsg.includes('40'))
    assert.notEqual(enMsg, zhMsg)
    assert.equal(t('nonexistentKey'), 'nonexistentKey')
  })

  function extractPlaceholders(str) {
    return Array.from(new Set((str.match(/\{[a-zA-Z0-9_]+\}/g) || []).sort()))
  }

  for (const [dictName, dict] of [
    ['ZIP_I18N', ZIP_I18N],
    ['PASTE_I18N', PASTE_I18N]
  ]) {
    it(`${dictName} has 100% key and placeholder parity between en and zh-CN`, () => {
      const enKeys = Object.keys(dict.en).sort()
      const zhKeys = Object.keys(dict['zh-CN']).sort()
      assert.deepEqual(enKeys, zhKeys, `${dictName} key mismatch`)

      for (const key of enKeys) {
        const enPh = extractPlaceholders(dict.en[key])
        const zhPh = extractPlaceholders(dict['zh-CN'][key])
        assert.deepEqual(enPh, zhPh, `${dictName}.${key} placeholder mismatch: EN=${enPh} vs ZH=${zhPh}`)
        assert.ok(dict.en[key].trim().length > 0, `${dictName}.en.${key} must not be empty`)
        assert.ok(dict['zh-CN'][key].trim().length > 0, `${dictName}['zh-CN'].${key} must not be empty`)
      }
    })
  }
})

describe('WCAG 2.2 AA contrast tokens', () => {
  it('computes known WCAG luminance contrast ratios accurately', () => {
    assert.equal(Math.round(contrastRatio('#ffffff', '#000000')), 21)
    assert.equal(contrastRatio('#123456', '#123456'), 1)
  })

  it('meets >= 4.5:1 text and >= 3.0:1 UI control contrast across all themes', () => {
    for (const [name, modes] of Object.entries(ZIP_THEMES)) {
      for (const [mode, p] of Object.entries(modes)) {
        assert.ok(contrastRatio(p.text, p.bg) >= 4.5, `zip.${name}.${mode} text/bg`)
        assert.ok(contrastRatio(p.textDim, p.surface) >= 4.5, `zip.${name}.${mode} textDim/surface`)
        assert.ok(contrastRatio(p.primaryOnFill, p.primaryFill) >= 4.5, `zip.${name}.${mode} primaryFill`)
        assert.ok(contrastRatio(p.primaryFg, p.bg) >= 4.5, `zip.${name}.${mode} primaryFg/bg`)
        assert.ok(contrastRatio(p.borderStrong, p.bg) >= 3.0, `zip.${name}.${mode} borderStrong/bg`)
      }
    }
    for (const [name, theme] of Object.entries(PASTE_THEMES)) {
      assert.ok(contrastRatio(theme.accentOnFill, theme.accentFill) >= 4.5, `paste.${name} accentFill`)
      for (const mode of ['light', 'dark']) {
        const p = theme[mode]
        assert.ok(contrastRatio(p.textMain, p.bgPanel) >= 4.5, `paste.${name}.${mode} textMain/bgPanel`)
        assert.ok(contrastRatio(p.textMuted, p.bgSubtle) >= 4.5, `paste.${name}.${mode} textMuted/bgSubtle`)
        assert.ok(contrastRatio(p.accentFg, p.bgPanel) >= 4.5, `paste.${name}.${mode} accentFg/bgPanel`)
        assert.ok(contrastRatio(p.borderIn, p.bgPanel) >= 3.0, `paste.${name}.${mode} borderIn/bgPanel`)
      }
    }
  })
})

describe('Generated userscript bundles contract', () => {
  const bundles = [
    {
      file: 'blockclip-to-zip.user.js',
      namespace: 'https://github.com/symudo/block-clip',
      storageKey: 'blockclip_to_zip_prefs_v3',
      hostId: 'blockclip-to-zip-root'
    },
    {
      file: 'blockclip-to-zip-chatgpt.user.js',
      namespace: 'https://github.com/symudo/block-clip',
      storageKey: 'blockclip_to_zip_chatgpt_prefs_v1',
      hostId: 'blockclip-to-zip-chatgpt-root'
    },
    {
      file: 'paste-as-file-gemini.user.js',
      namespace: 'https://serdarvural.dev/userscripts',
      storageKey: 'gemini_aistudio_txt_helper_config_v8',
      hostId: 'gemini-txt-helper-host'
    },
    {
      file: 'paste-as-file-chatgpt.user.js',
      namespace: 'https://chatgpt.com/userscripts',
      storageKey: 'chatgpt_txt_helper_config_v1',
      hostId: 'chatgpt-txt-helper-host'
    }
  ]

  for (const b of bundles) {
    it(`${b.file} has valid metadata, CSP safety, i18n, a11y, and placement controls`, () => {
      const content = fs.readFileSync(path.join(USERSCRIPT_DIR, b.file), 'utf8')
      assert.ok(content.startsWith('// ==UserScript==\n'), 'Must start with ==UserScript==')
      assert.ok(content.includes('// ==/UserScript=='), 'Must contain ==/UserScript==')
      assert.ok(content.includes(`// @namespace    ${b.namespace}`), 'Must preserve @namespace')
      assert.ok(content.includes('// @name         '), 'Must have English default @name')
      assert.ok(content.includes('// @name:zh-CN   '), 'Must have @name:zh-CN')
      assert.ok(content.includes('// @description  '), 'Must have English default @description')
      assert.ok(content.includes('// @description:zh-CN  '), 'Must have @description:zh-CN')
      assert.equal(content.includes('@require'), false, 'Must not use @require')

      // Preserved storage keys & host IDs
      assert.ok(content.includes(b.storageKey), 'Must preserve storage key')
      assert.ok(content.includes(b.hostId), 'Must preserve host ID')

      // Strict Trusted Types & CSP safety
      assert.equal(/\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b|\bdocument\.write\b/.test(content), false)
      assert.equal(/\beval\s*\(/.test(content), false)

      // Accessibility & focus-visible (no outline: none suppression)
      assert.equal(/outline\s*:\s*(none|0)\b/i.test(content), false, 'Must not suppress focus outlines')
      assert.ok(content.includes(':focus-visible'), 'Must include :focus-visible styling')
      assert.ok(content.includes('prefers-contrast: more'), 'Must support prefers-contrast: more')
      assert.ok(content.includes('forced-colors: active'), 'Must support forced-colors: active')
      assert.ok(content.includes('aria-modal'), 'Must set aria-modal on dialog')
      assert.ok(content.includes('aria-labelledby'), 'Must set aria-labelledby on dialog')
      assert.ok(content.includes('aria-pressed'), 'Must manage aria-pressed on segmented controls')
      assert.ok(content.includes('aria-live'), 'Must mount ARIA live regions')

      // Single-pointer placement & keyboard nudging
      assert.ok(content.includes('stepPrevAria'), 'Must include single-pointer step-previous button')
      assert.ok(content.includes('stepNextAria'), 'Must include single-pointer step-next button')
      assert.ok(content.includes('resetPanelAria'), 'Must include single-pointer panel reset button')
      assert.ok(content.includes('ArrowLeft'), 'Must support arrow-key nudging')
    })
  }
})
