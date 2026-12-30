import assert from 'node:assert/strict'
import test from 'node:test'
import { clampPct, migrateLegacyBtnTop, normalizeConfig } from '../src/paste/config.js'
import {
  countLinesFast,
  createFileNameGenerator,
  getMimeType,
  hasRealExtension,
  sanitizeBaseName
} from '../src/paste/filename.js'

test('clampPct and migrateLegacyBtnTop normalize edge positions safely', () => {
  assert.equal(clampPct(-10), 4)
  assert.equal(clampPct(150), 96)
  assert.equal(clampPct('not-a-number', 42), 42)
  assert.equal(migrateLegacyBtnTop('55%', 42), 55)
  assert.equal(migrateLegacyBtnTop('400px', 42, 800), 50)
  assert.equal(migrateLegacyBtnTop('invalid', 42), 42)
})

test('normalizeConfig enforces allowlists and bounds on persisted settings', () => {
  const defaultCfg = {
    uploadMode: 'auto',
    lastStrategy: 'paste',
    autoIntercept: true,
    threshold: 4000,
    smartName: true,
    ext: '.txt',
    btnEdge: 'right',
    btnPosPct: 42
  }
  const normalized = normalizeConfig(
    {
      uploadMode: 'invalid',
      lastStrategy: 'drop',
      autoIntercept: false,
      threshold: 50,
      ext: '.exe',
      btnEdge: 'top',
      btnTop: '60%'
    },
    defaultCfg,
    ['paste', 'drop', 'auto']
  )

  assert.equal(normalized.uploadMode, 'auto')
  assert.equal(normalized.lastStrategy, 'drop')
  assert.equal(normalized.autoIntercept, false)
  assert.equal(normalized.threshold, 200)
  assert.equal(normalized.ext, '.txt')
  assert.equal(normalized.btnEdge, 'top')
  assert.equal(normalized.btnPosPct, 60)
})

test('sanitizeBaseName strips illegal chars and truncates by Unicode code points', () => {
  assert.equal(sanitizeBaseName('  ..hello:world/test..  '), 'hello_world_test')
  const emojiName = '🚀'.repeat(90)
  const sanitized = sanitizeBaseName(emojiName)
  assert.equal(Array.from(sanitized).length, 80)
  assert.equal(sanitized, '🚀'.repeat(80))
})

test('hasRealExtension distinguishes real extensions from version numbers', () => {
  assert.equal(hasRealExtension('notes.md'), true)
  assert.equal(hasRealExtension('spec_v1.2'), false)
  assert.equal(hasRealExtension('archive.123'), false)
})

test('createFileNameGenerator handles pure extension, smart title, and same-second dedup', () => {
  const gen = createFileNameGenerator({ stripHashInTitle: true })
  const fixedNow = new Date(2026, 4, 10, 9, 8, 7)

  const first = gen('# My Title\nBody line', '.md', '.txt', { smartName: true, now: fixedNow })
  assert.equal(first.fileName, 'My_Title_090807.md')
  assert.equal(first.timeStem, '090807')

  const second = gen('# My Title\nBody line', '.md', '.txt', { smartName: true, now: fixedNow })
  assert.equal(second.fileName, 'My_Title_090807_2.md')
  assert.equal(second.timeStem, '090807_2')

  const fallback = gen('   ', '', '.json', { smartName: false, now: fixedNow })
  assert.equal(fallback.fileName, '剪贴板文本_20260510_090807_3.json')
})

test('countLinesFast and getMimeType return expected values', () => {
  assert.equal(countLinesFast(''), 0)
  assert.equal(countLinesFast('a\nb\nc'), 3)
  assert.equal(getMimeType('doc.md'), 'text/markdown')
  assert.equal(getMimeType('data.json'), 'application/json')
  assert.equal(getMimeType('script.py'), 'text/x-python')
  assert.equal(getMimeType('plain.txt'), 'text/plain')
})
