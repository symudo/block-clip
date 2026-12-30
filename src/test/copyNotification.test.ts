import assert from 'node:assert'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import {
  buildFilesCopyNotification,
  buildFolderCopyNotification,
  buildSelectionCopyNotification,
  buildStackCopyNotification,
  dispatchCopyNotification,
  MAX_CONTENT_SIZE_SETTING_ID,
  type NotificationTranslator
} from '../copyNotification'

const rootDir = path.resolve(__dirname, '../..')
const enBundle: Record<string, string> = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'l10n/bundle.l10n.json'), 'utf8')
)
const zhBundle: Record<string, string> = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'l10n/bundle.l10n.zh-cn.json'), 'utf8')
)

function createBundleTranslator(bundle: Record<string, string>, localeName: string): NotificationTranslator {
  return (key: string, ...args: Array<string | number>): string => {
    const template = bundle[key]
    assert.ok(template !== undefined, `Missing l10n key in ${localeName}: ${key}`)
    return template.replace(/\{(\d+)\}/g, (_match, idxStr) => {
      const idx = Number(idxStr)
      assert.ok(idx < args.length, `Missing placeholder arg {${idx}} for key "${key}" in ${localeName}`)
      return String(args[idx])
    })
  }
}

const tEn = createBundleTranslator(enBundle, 'bundle.l10n.json')
const tZh = createBundleTranslator(zhBundle, 'bundle.l10n.zh-cn.json')

describe('copyNotification', () => {
  it('formats selection copy notifications for success and size-limit warning in EN and ZH-CN', () => {
    const enOk = buildSelectionCopyNotification({
      exceededSizeLimit: false,
      fileName: '/repo/src/app.ts',
      lineRange: 'lines 1-5',
      stats: '120 B, ~30 tokens',
      maxSizeMB: 50,
      t: tEn
    })
    assert.strictEqual(enOk.severity, 'info')
    assert.strictEqual(enOk.showOpenSettings, false)
    assert.strictEqual(enOk.showClearStack, false)
    assert.strictEqual(enOk.message, 'Snippet copied: app.ts (lines 1-5) [120 B, ~30 tokens]')

    const enWarn = buildSelectionCopyNotification({
      exceededSizeLimit: true,
      fileName: '/repo/src/huge.ts',
      maxSizeMB: 50,
      t: tEn
    })
    assert.strictEqual(enWarn.severity, 'warning')
    assert.strictEqual(enWarn.showOpenSettings, true)
    assert.strictEqual(enWarn.showClearStack, false)
    assert.strictEqual(enWarn.message, "Selected content in 'huge.ts' exceeds the 50MB size limit.")

    const zhWarn = buildSelectionCopyNotification({
      exceededSizeLimit: true,
      fileName: '/repo/src/huge.ts',
      maxSizeMB: 50,
      t: tZh
    })
    assert.strictEqual(zhWarn.severity, 'warning')
    assert.strictEqual(zhWarn.showOpenSettings, true)
    assert.strictEqual(zhWarn.message, "'huge.ts' 中选中的代码内容超出 50MB 大小限制。")
  })

  it('formats file copy notifications across full, missing-only, size-limit-only, combined, and zero-copied outcomes', () => {
    // Full single file
    const single = buildFilesCopyNotification({
      processedCount: 1,
      stoppedEarly: false,
      skippedMissingCount: 0,
      skippedBySizeCount: 0,
      firstProcessedName: '/repo/src/index.ts',
      stats: '1 KB, ~250 tokens',
      maxSizeMB: 50,
      t: tEn
    })
    assert.strictEqual(single.severity, 'info')
    assert.strictEqual(single.showOpenSettings, false)
    assert.strictEqual(single.message, 'Code copied: index.ts [1 KB, ~250 tokens]')

    // Missing-only elevates to warning with exact missing count
    const missingOnlyEn = buildFilesCopyNotification({
      processedCount: 2,
      stoppedEarly: false,
      skippedMissingCount: 3,
      skippedBySizeCount: 0,
      stats: '2 KB, ~500 tokens',
      maxSizeMB: 50,
      t: tEn
    })
    assert.strictEqual(missingOnlyEn.severity, 'warning')
    assert.strictEqual(missingOnlyEn.showOpenSettings, false)
    assert.strictEqual(missingOnlyEn.message, 'Copied 2 file(s) [2 KB, ~500 tokens]. 3 missing file(s) skipped.')

    const missingOnlyZh = buildFilesCopyNotification({
      processedCount: 2,
      stoppedEarly: false,
      skippedMissingCount: 3,
      skippedBySizeCount: 0,
      stats: '2 KB, ~500 tokens',
      maxSizeMB: 50,
      t: tZh
    })
    assert.strictEqual(missingOnlyZh.message, '已复制 2 个文件 [2 KB, ~500 tokens]。已跳过 3 个缺失文件。')

    // Size-limit-only names offending basename, skipped count, and enables Open Settings
    const sizeOnlyEn = buildFilesCopyNotification({
      processedCount: 4,
      stoppedEarly: true,
      skippedMissingCount: 0,
      skippedBySizeCount: 2,
      stoppedAtPath: '/very/long/path/bundle.js',
      stats: '48 MB, ~12M tokens',
      maxSizeMB: 50,
      t: tEn
    })
    assert.strictEqual(sizeOnlyEn.severity, 'warning')
    assert.strictEqual(sizeOnlyEn.showOpenSettings, true)
    assert.strictEqual(
      sizeOnlyEn.message,
      "Copied 4 file(s) [48 MB, ~12M tokens]. Stopped at 'bundle.js' (2 skipped due to size)."
    )

    // Combined missing + size-limit
    const combinedEn = buildFilesCopyNotification({
      processedCount: 3,
      stoppedEarly: true,
      skippedMissingCount: 1,
      skippedBySizeCount: 5,
      stoppedAtPath: 'assets/big.sql',
      stats: '10 MB, ~2.5M tokens',
      maxSizeMB: 10,
      t: tEn
    })
    assert.strictEqual(combinedEn.severity, 'warning')
    assert.strictEqual(combinedEn.showOpenSettings, true)
    assert.strictEqual(
      combinedEn.message,
      "Copied 3 file(s) [10 MB, ~2.5M tokens]. Stopped at 'big.sql' (5 skipped due to size, 1 missing)."
    )

    const combinedZh = buildFilesCopyNotification({
      processedCount: 3,
      stoppedEarly: true,
      skippedMissingCount: 1,
      skippedBySizeCount: 5,
      stoppedAtPath: 'assets/big.sql',
      stats: '10 MB, ~2.5M tokens',
      maxSizeMB: 10,
      t: tZh
    })
    assert.strictEqual(
      combinedZh.message,
      "已复制 3 个文件 [10 MB, ~2.5M tokens]。在 'big.sql' 处因大小限制停止（5 项因大小跳过，1 项缺失）。"
    )

    // Zero-copied: all missing
    const zeroMissingEn = buildFilesCopyNotification({
      processedCount: 0,
      stoppedEarly: false,
      skippedMissingCount: 2,
      skippedBySizeCount: 0,
      maxSizeMB: 50,
      t: tEn
    })
    assert.strictEqual(zeroMissingEn.severity, 'warning')
    assert.strictEqual(zeroMissingEn.showOpenSettings, false)
    assert.strictEqual(zeroMissingEn.message, 'No files copied. All 2 target file(s) were missing or unreadable.')

    const zeroMissingZh = buildFilesCopyNotification({
      processedCount: 0,
      stoppedEarly: false,
      skippedMissingCount: 2,
      skippedBySizeCount: 0,
      maxSizeMB: 50,
      t: tZh
    })
    assert.strictEqual(zeroMissingZh.message, '未能复制任何文件。全部 2 个目标文件缺失或无法读取。')

    // Zero-copied: size limit (single & multiple & combined)
    const zeroSizeSingle = buildFilesCopyNotification({
      processedCount: 0,
      stoppedEarly: true,
      skippedMissingCount: 0,
      skippedBySizeCount: 1,
      stoppedAtPath: 'dump.sql',
      maxSizeMB: 50,
      t: tEn
    })
    assert.strictEqual(zeroSizeSingle.severity, 'warning')
    assert.strictEqual(zeroSizeSingle.showOpenSettings, true)
    assert.strictEqual(zeroSizeSingle.message, "No files copied. 'dump.sql' exceeds the 50MB limit.")

    const zeroSizeMulti = buildFilesCopyNotification({
      processedCount: 0,
      stoppedEarly: true,
      skippedMissingCount: 0,
      skippedBySizeCount: 3,
      stoppedAtPath: 'dump.sql',
      maxSizeMB: 50,
      t: tEn
    })
    assert.strictEqual(zeroSizeMulti.message, "No files copied. 'dump.sql' exceeds the 50MB limit (3 skipped).")

    const zeroCombined = buildFilesCopyNotification({
      processedCount: 0,
      stoppedEarly: true,
      skippedMissingCount: 2,
      skippedBySizeCount: 3,
      stoppedAtPath: 'dump.sql',
      maxSizeMB: 50,
      t: tZh
    })
    assert.strictEqual(zeroCombined.showOpenSettings, true)
    assert.strictEqual(
      zeroCombined.message,
      "未能复制任何文件。'dump.sql' 超出 50MB 限制（3 项因大小跳过，2 项缺失）。"
    )
  })

  it('formats folder copy notifications across all outcomes in EN and ZH-CN', () => {
    const missingOnly = buildFolderCopyNotification({
      folderName: 'src',
      processedCount: 5,
      stoppedEarly: false,
      skippedMissingCount: 2,
      skippedBySizeCount: 0,
      stats: '4 KB, ~1k tokens',
      maxSizeMB: 50,
      t: tEn
    })
    assert.strictEqual(missingOnly.severity, 'warning')
    assert.strictEqual(missingOnly.showOpenSettings, false)
    assert.strictEqual(
      missingOnly.message,
      "Copied 5 item(s) from folder 'src' [4 KB, ~1k tokens]. 2 missing file(s) skipped."
    )

    const sizeOnlyZh = buildFolderCopyNotification({
      folderName: 'src',
      processedCount: 5,
      stoppedEarly: true,
      skippedMissingCount: 0,
      skippedBySizeCount: 4,
      stoppedAtPath: 'src/large.json',
      stats: '49 MB, ~12M tokens',
      maxSizeMB: 50,
      t: tZh
    })
    assert.strictEqual(sizeOnlyZh.severity, 'warning')
    assert.strictEqual(sizeOnlyZh.showOpenSettings, true)
    assert.strictEqual(
      sizeOnlyZh.message,
      "已复制 src 文件夹中 5 个项目 [49 MB, ~12M tokens]。在 'large.json' 处因大小限制停止（4 项被跳过）。"
    )

    const combinedEn = buildFolderCopyNotification({
      folderName: 'src',
      processedCount: 5,
      stoppedEarly: true,
      skippedMissingCount: 1,
      skippedBySizeCount: 4,
      stoppedAtPath: 'src/large.json',
      stats: '49 MB, ~12M tokens',
      maxSizeMB: 50,
      t: tEn
    })
    assert.strictEqual(combinedEn.severity, 'warning')
    assert.strictEqual(combinedEn.showOpenSettings, true)
    assert.strictEqual(
      combinedEn.message,
      "Copied 5 item(s) from folder 'src' [49 MB, ~12M tokens]. Stopped at 'large.json' (4 skipped due to size, 1 missing)."
    )

    const zeroMissing = buildFolderCopyNotification({
      folderName: 'src',
      processedCount: 0,
      stoppedEarly: false,
      skippedMissingCount: 3,
      skippedBySizeCount: 0,
      maxSizeMB: 50,
      t: tEn
    })
    assert.strictEqual(zeroMissing.severity, 'warning')
    assert.strictEqual(zeroMissing.message, 'No files copied. All 3 target file(s) were missing or unreadable.')
  })

  it('formats Clip Stack notifications without false Copied all messages and preserves Clear Stack + Open Settings', () => {
    // Clean full copy
    const full = buildStackCopyNotification({
      processedCount: 3,
      stoppedEarly: false,
      skippedMissingCount: 0,
      skippedBySizeCount: 0,
      stats: '3 KB, ~750 tokens',
      maxSizeMB: 50,
      t: tEn
    })
    assert.strictEqual(full.severity, 'info')
    assert.strictEqual(full.showClearStack, true)
    assert.strictEqual(full.showOpenSettings, false)
    assert.strictEqual(full.message, 'Copied all 3 item(s) from clip stack [3 KB, ~750 tokens]!')

    // Missing-only: warning, never says "Copied all", preserves Clear Stack
    const missingEn = buildStackCopyNotification({
      processedCount: 2,
      stoppedEarly: false,
      skippedMissingCount: 1,
      skippedBySizeCount: 0,
      stats: '2 KB, ~500 tokens',
      maxSizeMB: 50,
      t: tEn
    })
    assert.strictEqual(missingEn.severity, 'warning')
    assert.strictEqual(missingEn.showClearStack, true)
    assert.strictEqual(missingEn.showOpenSettings, false)
    assert.strictEqual(missingEn.message.includes('Copied all'), false)
    assert.strictEqual(
      missingEn.message,
      'Copied 2 item(s) from clip stack [2 KB, ~500 tokens]. 1 missing item(s) skipped.'
    )

    const missingZh = buildStackCopyNotification({
      processedCount: 2,
      stoppedEarly: false,
      skippedMissingCount: 1,
      skippedBySizeCount: 0,
      stats: '2 KB, ~500 tokens',
      maxSizeMB: 50,
      t: tZh
    })
    assert.strictEqual(missingZh.message.includes('全部'), false)
    assert.strictEqual(missingZh.message, '已复制暂存栈中 2 项内容 [2 KB, ~500 tokens]。已跳过 1 个缺失项。')

    // Combined missing + size-limit: preserves Clear Stack AND adds Open Settings
    const combinedEn = buildStackCopyNotification({
      processedCount: 2,
      stoppedEarly: true,
      skippedMissingCount: 1,
      skippedBySizeCount: 3,
      stoppedAtPath: 'db/seed.sql',
      stats: '45 MB, ~11M tokens',
      maxSizeMB: 50,
      t: tEn
    })
    assert.strictEqual(combinedEn.severity, 'warning')
    assert.strictEqual(combinedEn.showClearStack, true)
    assert.strictEqual(combinedEn.showOpenSettings, true)
    assert.strictEqual(
      combinedEn.message,
      "Copied 2 item(s) from clip stack [45 MB, ~11M tokens]. Stopped at 'seed.sql' (3 skipped due to size, 1 missing)."
    )

    // Zero-copied: all missing
    const zeroMissingEn = buildStackCopyNotification({
      processedCount: 0,
      stoppedEarly: false,
      skippedMissingCount: 2,
      skippedBySizeCount: 0,
      maxSizeMB: 50,
      t: tEn
    })
    assert.strictEqual(zeroMissingEn.severity, 'warning')
    assert.strictEqual(zeroMissingEn.showOpenSettings, false)
    assert.strictEqual(zeroMissingEn.message, 'No readable files remain in the clip stack (2 missing).')

    const zeroMissingZh = buildStackCopyNotification({
      processedCount: 0,
      stoppedEarly: false,
      skippedMissingCount: 2,
      skippedBySizeCount: 0,
      maxSizeMB: 50,
      t: tZh
    })
    assert.strictEqual(zeroMissingZh.message, '暂存栈中没有可读的有效文件（2 项缺失）。')

    // Zero-copied: size limit
    const zeroSizeEn = buildStackCopyNotification({
      processedCount: 0,
      stoppedEarly: true,
      skippedMissingCount: 1,
      skippedBySizeCount: 2,
      stoppedAtPath: 'huge.bin.txt',
      maxSizeMB: 50,
      t: tEn
    })
    assert.strictEqual(zeroSizeEn.severity, 'warning')
    assert.strictEqual(zeroSizeEn.showOpenSettings, true)
    assert.strictEqual(
      zeroSizeEn.message,
      "No items copied from clip stack. 'huge.bin.txt' exceeds the 50MB limit (2 skipped due to size, 1 missing)."
    )
  })

  it('dispatches Clear Stack and Open Settings actions with blockClip.maxContentSizeMB', async () => {
    const plan = buildStackCopyNotification({
      processedCount: 1,
      stoppedEarly: true,
      skippedMissingCount: 0,
      skippedBySizeCount: 2,
      stoppedAtPath: 'huge.sql',
      stats: '1 KB, ~250 tokens',
      maxSizeMB: 50,
      t: tEn
    })

    let openedSetting: string | undefined
    let clearedCount = 0
    let shownButtons: string[] = []

    await dispatchCopyNotification(plan, {
      t: tEn,
      showInformationMessage: async () => undefined,
      showWarningMessage: async (_msg, ...items) => {
        shownButtons = items
        return 'Open Settings'
      },
      openSettings: (settingId) => {
        openedSetting = settingId
      },
      onClearStack: () => {
        clearedCount++
      }
    })

    assert.deepStrictEqual(shownButtons, ['Clear Stack', 'Open Settings'])
    assert.strictEqual(openedSetting, MAX_CONTENT_SIZE_SETTING_ID)
    assert.strictEqual(clearedCount, 0)

    // Clicking Clear Stack triggers onClearStack
    openedSetting = undefined
    await dispatchCopyNotification(plan, {
      t: tZh,
      showInformationMessage: async () => undefined,
      showWarningMessage: async (_msg, ...items) => {
        shownButtons = items
        return '清空暂存栈'
      },
      openSettings: (settingId) => {
        openedSetting = settingId
      },
      onClearStack: () => {
        clearedCount++
      }
    })

    assert.deepStrictEqual(shownButtons, ['清空暂存栈', '打开设置'])
    assert.strictEqual(clearedCount, 1)
    assert.strictEqual(openedSetting, undefined)
  })
})
