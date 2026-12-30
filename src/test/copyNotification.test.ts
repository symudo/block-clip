import assert from 'node:assert'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import {
  buildFilesCopyNotification,
  buildFolderCopyNotification,
  buildSelectionTooLargeNotification,
  buildStackCopyNotification,
  formatOmittedPathsSummary,
  getDisplayFileName,
  type OmissionInfo,
  type TranslateFn
} from '../copyNotification'

const rootDir = path.resolve(__dirname, '..', '..')
const enBundle = JSON.parse(fs.readFileSync(path.join(rootDir, 'l10n', 'bundle.l10n.json'), 'utf8')) as Record<
  string,
  string
>
const zhBundle = JSON.parse(fs.readFileSync(path.join(rootDir, 'l10n', 'bundle.l10n.zh-cn.json'), 'utf8')) as Record<
  string,
  string
>

function makeBundleTranslator(bundle: Record<string, string>, bundleName: string): TranslateFn {
  return (key, ...args) => {
    assert.strictEqual(typeof bundle[key], 'string', `Missing l10n key in ${bundleName}: ${JSON.stringify(key)}`)
    const template = bundle[key]
    return template.replace(/\{(\d+)\}/g, (_match, index) => String(args[Number(index)] ?? ''))
  }
}

function extractPlaceholders(template: string): string[] {
  const matches = template.match(/\{\d+\}/g) ?? []
  return Array.from(new Set(matches)).sort()
}

describe('copyNotification & l10n bundles', () => {
  const enT = makeBundleTranslator(enBundle, 'bundle.l10n.json')
  const zhT = makeBundleTranslator(zhBundle, 'bundle.l10n.zh-cn.json')

  it('keeps EN and ZH-CN l10n bundles in exact key and placeholder parity', () => {
    const enKeys = Object.keys(enBundle).sort()
    const zhKeys = Object.keys(zhBundle).sort()
    assert.deepStrictEqual(zhKeys, enKeys)

    for (const key of enKeys) {
      assert.deepStrictEqual(
        extractPlaceholders(zhBundle[key]),
        extractPlaceholders(enBundle[key]),
        `Placeholder mismatch for key: ${key}`
      )
    }
  })

  it('extracts display file names across POSIX and Windows paths', () => {
    assert.strictEqual(getDisplayFileName('src/components/LargeFile.ts'), 'LargeFile.ts')
    assert.strictEqual(getDisplayFileName('src\\nested\\Big.sql'), 'Big.sql')
    assert.strictEqual(getDisplayFileName('Untitled-1'), 'Untitled-1')
    assert.strictEqual(getDisplayFileName(undefined), '')
  })

  it('formats omitted paths summary grouped by reason in EN and ZH-CN', () => {
    const enSummary = formatOmittedPathsSummary(['src/deleted.ts'], ['src/huge.sql', 'src/tail.ts'], enT)
    assert.ok(enSummary?.includes('Missing or unreadable (1):'))
    assert.ok(enSummary?.includes('- src/deleted.ts'))
    assert.ok(enSummary?.includes('Skipped due to size limit (2):'))
    assert.ok(enSummary?.includes('- src/huge.sql'))
    assert.ok(enSummary?.includes('- src/tail.ts'))

    const zhSummary = formatOmittedPathsSummary(['src/deleted.ts'], ['src/huge.sql'], zhT)
    assert.ok(zhSummary?.includes('缺失或不可读 (1):'))
    assert.ok(zhSummary?.includes('因大小限制跳过 (1):'))
  })

  it('preserves info notifications when zero omissions occur', () => {
    const cleanSingle: OmissionInfo = {
      processedCount: 1,
      stoppedEarly: false,
      skippedMissingCount: 0,
      skippedMissingPaths: [],
      skippedLimitCount: 0,
      skippedLimitPaths: []
    }
    const singleDesc = buildFilesCopyNotification(
      cleanSingle,
      { sizeMB: 50, contentStats: '1.0 KB', singleCopiedName: 'app.ts' },
      enT
    )
    assert.strictEqual(singleDesc.severity, 'info')
    assert.strictEqual(singleDesc.message, 'Code copied: app.ts [1.0 KB]')
    assert.strictEqual(singleDesc.showOpenSettings, false)
    assert.strictEqual(singleDesc.omittedSummary, undefined)

    const cleanStack: OmissionInfo = { ...cleanSingle, processedCount: 3 }
    const stackDesc = buildStackCopyNotification(cleanStack, { sizeMB: 50, contentStats: '3.0 KB' }, enT)
    assert.strictEqual(stackDesc.severity, 'info')
    assert.strictEqual(stackDesc.message, 'Copied all 3 item(s) from clip stack [3.0 KB]!')
  })

  it('elevates missing-file copies to warnings and never says Copied all on Clip Stack', () => {
    const missingResult: OmissionInfo = {
      processedCount: 2,
      stoppedEarly: false,
      skippedMissingCount: 1,
      skippedMissingPaths: ['src/deleted.ts'],
      skippedLimitCount: 0,
      skippedLimitPaths: []
    }

    for (const [lang, t] of [
      ['en', enT],
      ['zh', zhT]
    ] as const) {
      const filesDesc = buildFilesCopyNotification(missingResult, { sizeMB: 50, contentStats: '2.0 KB' }, t)
      assert.strictEqual(filesDesc.severity, 'warning', `files ${lang}`)
      assert.strictEqual(filesDesc.showOpenSettings, false)
      assert.ok(filesDesc.message.includes('2'))
      assert.ok(filesDesc.message.includes('1'))
      assert.ok(filesDesc.omittedSummary?.includes('src/deleted.ts'))

      const folderDesc = buildFolderCopyNotification(
        missingResult,
        { folderName: 'src', sizeMB: 50, contentStats: '2.0 KB' },
        t
      )
      assert.strictEqual(folderDesc.severity, 'warning', `folder ${lang}`)
      assert.ok(folderDesc.message.includes('src'))
      assert.ok(folderDesc.message.includes('1'))

      const stackDesc = buildStackCopyNotification(missingResult, { sizeMB: 50, contentStats: '2.0 KB' }, t)
      assert.strictEqual(stackDesc.severity, 'warning', `stack ${lang}`)
      assert.strictEqual(stackDesc.message.includes('Copied all'), false)
      assert.strictEqual(stackDesc.message.includes('全部'), false)
      assert.ok(stackDesc.message.includes('2'))
      assert.ok(stackDesc.message.includes('1'))
      assert.ok(stackDesc.omittedSummary?.includes('src/deleted.ts'))
    }
  })

  it('formats partial-limit, combined missing+limit, zero-copied, and selection-too-large warnings in EN and ZH-CN', () => {
    const partialLimit: OmissionInfo = {
      processedCount: 4,
      stoppedEarly: true,
      skippedMissingCount: 0,
      skippedMissingPaths: [],
      skippedLimitCount: 3,
      skippedLimitPaths: ['data/dump.sql', 'data/a.ts', 'data/b.ts'],
      blockingPath: 'data/dump.sql'
    }

    const combined: OmissionInfo = {
      ...partialLimit,
      skippedMissingCount: 2,
      skippedMissingPaths: ['old/a.ts', 'old/b.ts']
    }

    const zeroSingle: OmissionInfo = {
      processedCount: 0,
      stoppedEarly: true,
      skippedMissingCount: 0,
      skippedMissingPaths: [],
      skippedLimitCount: 1,
      skippedLimitPaths: ['big/huge.sql'],
      blockingPath: 'big/huge.sql'
    }

    const zeroMulti: OmissionInfo = {
      processedCount: 0,
      stoppedEarly: true,
      skippedMissingCount: 1,
      skippedMissingPaths: ['gone.ts'],
      skippedLimitCount: 3,
      skippedLimitPaths: ['big/huge.sql', 'a.ts', 'b.ts'],
      blockingPath: 'big/huge.sql'
    }

    for (const t of [enT, zhT]) {
      const filesPartial = buildFilesCopyNotification(partialLimit, { sizeMB: 50, contentStats: '49.0 MB' }, t)
      assert.strictEqual(filesPartial.severity, 'warning')
      assert.strictEqual(filesPartial.showOpenSettings, true)
      assert.ok(filesPartial.message.includes('dump.sql'))
      assert.ok(filesPartial.message.includes('3'))
      assert.ok(filesPartial.message.includes('50'))

      const folderCombined = buildFolderCopyNotification(
        combined,
        { folderName: 'repo', sizeMB: 50, contentStats: '48.5 MB' },
        t
      )
      assert.strictEqual(folderCombined.severity, 'warning')
      assert.strictEqual(folderCombined.showOpenSettings, true)
      assert.ok(folderCombined.message.includes('dump.sql'))
      assert.ok(folderCombined.message.includes('2'))
      assert.ok(folderCombined.message.includes('3'))
      assert.strictEqual(folderCombined.omittedCount, 5)

      const stackZeroSingle = buildStackCopyNotification(zeroSingle, { sizeMB: 50 }, t)
      assert.strictEqual(stackZeroSingle.severity, 'warning')
      assert.strictEqual(stackZeroSingle.showOpenSettings, true)
      assert.ok(stackZeroSingle.message.includes('huge.sql'))
      assert.ok(stackZeroSingle.message.includes('50'))

      const filesZeroMulti = buildFilesCopyNotification(zeroMulti, { sizeMB: 25 }, t)
      assert.strictEqual(filesZeroMulti.severity, 'warning')
      assert.strictEqual(filesZeroMulti.showOpenSettings, true)
      assert.ok(filesZeroMulti.message.includes('huge.sql'))
      assert.ok(filesZeroMulti.message.includes('25'))
      assert.ok(filesZeroMulti.message.includes('3'))

      const selectionTooLarge = buildSelectionTooLargeNotification('src/App.tsx', 10, t)
      assert.strictEqual(selectionTooLarge.severity, 'warning')
      assert.strictEqual(selectionTooLarge.showOpenSettings, true)
      assert.ok(selectionTooLarge.message.includes('App.tsx'))
      assert.ok(selectionTooLarge.message.includes('10'))
    }
  })
})
