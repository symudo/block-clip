export type TranslateFn = (message: string, ...args: Array<string | number>) => string

export interface OmissionInfo {
  processedCount: number
  stoppedEarly: boolean
  skippedMissingCount: number
  skippedMissingPaths: readonly string[]
  skippedLimitCount: number
  skippedLimitPaths: readonly string[]
  blockingPath?: string
}

export interface CopyNotificationDescriptor {
  severity: 'info' | 'warning'
  message: string
  showOpenSettings: boolean
  omittedSummary?: string
  omittedCount: number
}

export function getDisplayFileName(filePath?: string): string {
  if (!filePath) {
    return ''
  }
  const segments = filePath.split(/[/\\]/).filter(Boolean)
  return segments[segments.length - 1] ?? filePath
}

export function formatOmittedPathsSummary(
  skippedMissingPaths: readonly string[],
  skippedLimitPaths: readonly string[],
  t: TranslateFn
): string | undefined {
  const sections: string[] = []
  if (skippedMissingPaths.length > 0) {
    const header = t('Missing or unreadable ({0}):', skippedMissingPaths.length)
    sections.push(`${header}\n${skippedMissingPaths.map((p) => `- ${p}`).join('\n')}`)
  }
  if (skippedLimitPaths.length > 0) {
    const header = t('Skipped due to size limit ({0}):', skippedLimitPaths.length)
    sections.push(`${header}\n${skippedLimitPaths.map((p) => `- ${p}`).join('\n')}`)
  }
  return sections.length > 0 ? sections.join('\n\n') : undefined
}

export function buildSelectionTooLargeNotification(
  filePath: string,
  sizeMB: number,
  t: TranslateFn
): CopyNotificationDescriptor {
  const fileName = getDisplayFileName(filePath)
  return {
    severity: 'warning',
    message: t("Selected content in '{0}' exceeds the {1}MB size limit.", fileName, sizeMB),
    showOpenSettings: true,
    omittedCount: 0
  }
}

export function buildFilesCopyNotification(
  result: OmissionInfo,
  options: {
    sizeMB: number
    contentStats?: string
    singleCopiedName?: string
  },
  t: TranslateFn
): CopyNotificationDescriptor {
  const { sizeMB, contentStats = '', singleCopiedName = '' } = options
  const omittedSummary = formatOmittedPathsSummary(result.skippedMissingPaths, result.skippedLimitPaths, t)
  const omittedCount = result.skippedMissingPaths.length + result.skippedLimitPaths.length
  const blockingName = getDisplayFileName(result.blockingPath)
  const limitSkipped = result.skippedLimitCount > 0 ? result.skippedLimitCount : 1

  if (result.processedCount === 0) {
    if (result.stoppedEarly) {
      let message: string
      if (result.skippedMissingCount > 0) {
        message = t(
          "No files copied. {0} missing, and '{1}' exceeded the {2}MB limit ({3} skipped).",
          result.skippedMissingCount,
          blockingName,
          sizeMB,
          limitSkipped
        )
      } else if (limitSkipped > 1) {
        message = t(
          "No files copied. '{0}' exceeded the {1}MB limit ({2} skipped).",
          blockingName,
          sizeMB,
          limitSkipped
        )
      } else {
        message = t("No files copied. '{0}' exceeds the {1}MB size limit.", blockingName, sizeMB)
      }
      return {
        severity: 'warning',
        message,
        showOpenSettings: true,
        omittedSummary,
        omittedCount
      }
    }
    if (result.skippedMissingCount > 0) {
      return {
        severity: 'warning',
        message: t('No files copied. {0} file(s) missing or unreadable.', result.skippedMissingCount),
        showOpenSettings: false,
        omittedSummary,
        omittedCount
      }
    }
    return {
      severity: 'warning',
      message: t('No valid files found in the selection.'),
      showOpenSettings: false,
      omittedCount: 0
    }
  }

  if (result.stoppedEarly && result.skippedMissingCount > 0) {
    return {
      severity: 'warning',
      message: t(
        "Copied {0} file(s) [{1}]. {2} missing, {3} skipped at '{4}' ({5}MB limit).",
        result.processedCount,
        contentStats,
        result.skippedMissingCount,
        limitSkipped,
        blockingName,
        sizeMB
      ),
      showOpenSettings: true,
      omittedSummary,
      omittedCount
    }
  }

  if (result.stoppedEarly) {
    return {
      severity: 'warning',
      message: t(
        "Copied {0} file(s) [{1}]. {2} skipped at '{3}' ({4}MB limit).",
        result.processedCount,
        contentStats,
        limitSkipped,
        blockingName,
        sizeMB
      ),
      showOpenSettings: true,
      omittedSummary,
      omittedCount
    }
  }

  if (result.skippedMissingCount > 0) {
    return {
      severity: 'warning',
      message: t(
        'Copied {0} file(s) [{1}]. {2} missing or unreadable file(s) skipped.',
        result.processedCount,
        contentStats,
        result.skippedMissingCount
      ),
      showOpenSettings: false,
      omittedSummary,
      omittedCount
    }
  }

  if (result.processedCount > 1) {
    return {
      severity: 'info',
      message: t('Copied contents of {0} file(s) [{1}].', result.processedCount, contentStats),
      showOpenSettings: false,
      omittedCount: 0
    }
  }

  return {
    severity: 'info',
    message: t('Code copied: {0} [{1}]', singleCopiedName, contentStats),
    showOpenSettings: false,
    omittedCount: 0
  }
}

export function buildFolderCopyNotification(
  result: OmissionInfo,
  options: {
    folderName: string
    sizeMB: number
    contentStats?: string
  },
  t: TranslateFn
): CopyNotificationDescriptor {
  const { folderName, sizeMB, contentStats = '' } = options
  const omittedSummary = formatOmittedPathsSummary(result.skippedMissingPaths, result.skippedLimitPaths, t)
  const omittedCount = result.skippedMissingPaths.length + result.skippedLimitPaths.length
  const blockingName = getDisplayFileName(result.blockingPath)
  const limitSkipped = result.skippedLimitCount > 0 ? result.skippedLimitCount : 1

  if (result.processedCount === 0) {
    if (result.stoppedEarly) {
      let message: string
      if (result.skippedMissingCount > 0) {
        message = t(
          "No files copied. {0} missing, and '{1}' exceeded the {2}MB limit ({3} skipped).",
          result.skippedMissingCount,
          blockingName,
          sizeMB,
          limitSkipped
        )
      } else if (limitSkipped > 1) {
        message = t(
          "No files copied. '{0}' exceeded the {1}MB limit ({2} skipped).",
          blockingName,
          sizeMB,
          limitSkipped
        )
      } else {
        message = t("No files copied. '{0}' exceeds the {1}MB size limit.", blockingName, sizeMB)
      }
      return {
        severity: 'warning',
        message,
        showOpenSettings: true,
        omittedSummary,
        omittedCount
      }
    }
    if (result.skippedMissingCount > 0) {
      return {
        severity: 'warning',
        message: t(
          "No files copied from folder '{0}'. {1} file(s) missing or unreadable.",
          folderName,
          result.skippedMissingCount
        ),
        showOpenSettings: false,
        omittedSummary,
        omittedCount
      }
    }
    return {
      severity: 'warning',
      message: t('The selected folder is empty or contains no copyable files.'),
      showOpenSettings: false,
      omittedCount: 0
    }
  }

  if (result.stoppedEarly && result.skippedMissingCount > 0) {
    return {
      severity: 'warning',
      message: t(
        "Copied {1} item(s) from folder '{0}' [{2}]. {3} missing, {4} skipped at '{5}' ({6}MB limit).",
        folderName,
        result.processedCount,
        contentStats,
        result.skippedMissingCount,
        limitSkipped,
        blockingName,
        sizeMB
      ),
      showOpenSettings: true,
      omittedSummary,
      omittedCount
    }
  }

  if (result.stoppedEarly) {
    return {
      severity: 'warning',
      message: t(
        "Copied {1} item(s) from folder '{0}' [{2}]. {3} skipped at '{4}' ({5}MB limit).",
        folderName,
        result.processedCount,
        contentStats,
        limitSkipped,
        blockingName,
        sizeMB
      ),
      showOpenSettings: true,
      omittedSummary,
      omittedCount
    }
  }

  if (result.skippedMissingCount > 0) {
    return {
      severity: 'warning',
      message: t(
        "Copied {1} item(s) from folder '{0}' [{2}]. {3} missing or unreadable file(s) skipped.",
        folderName,
        result.processedCount,
        contentStats,
        result.skippedMissingCount
      ),
      showOpenSettings: false,
      omittedSummary,
      omittedCount
    }
  }

  return {
    severity: 'info',
    message: t("Copied {1} item(s) from folder '{0}' [{2}].", folderName, result.processedCount, contentStats),
    showOpenSettings: false,
    omittedCount: 0
  }
}

export function buildStackCopyNotification(
  result: OmissionInfo,
  options: {
    sizeMB: number
    contentStats?: string
  },
  t: TranslateFn
): CopyNotificationDescriptor {
  const { sizeMB, contentStats = '' } = options
  const omittedSummary = formatOmittedPathsSummary(result.skippedMissingPaths, result.skippedLimitPaths, t)
  const omittedCount = result.skippedMissingPaths.length + result.skippedLimitPaths.length
  const blockingName = getDisplayFileName(result.blockingPath)
  const limitSkipped = result.skippedLimitCount > 0 ? result.skippedLimitCount : 1

  if (result.processedCount === 0) {
    if (result.stoppedEarly) {
      let message: string
      if (result.skippedMissingCount > 0) {
        message = t(
          "No items copied from clip stack. {0} missing, and '{1}' exceeded the {2}MB limit ({3} skipped).",
          result.skippedMissingCount,
          blockingName,
          sizeMB,
          limitSkipped
        )
      } else if (limitSkipped > 1) {
        message = t(
          "No items copied from clip stack. '{0}' exceeded the {1}MB limit ({2} skipped).",
          blockingName,
          sizeMB,
          limitSkipped
        )
      } else {
        message = t("No items copied from clip stack. '{0}' exceeds the {1}MB size limit.", blockingName, sizeMB)
      }
      return {
        severity: 'warning',
        message,
        showOpenSettings: true,
        omittedSummary,
        omittedCount
      }
    }
    if (result.skippedMissingCount > 0) {
      return {
        severity: 'warning',
        message: t('No readable files remain in the clip stack ({0} missing).', result.skippedMissingCount),
        showOpenSettings: false,
        omittedSummary,
        omittedCount
      }
    }
    return {
      severity: 'warning',
      message: t('No readable files remain in the clip stack.'),
      showOpenSettings: false,
      omittedCount: 0
    }
  }

  if (result.stoppedEarly && result.skippedMissingCount > 0) {
    return {
      severity: 'warning',
      message: t(
        "Copied {0} item(s) from clip stack [{1}]. {2} missing, {3} skipped at '{4}' ({5}MB limit).",
        result.processedCount,
        contentStats,
        result.skippedMissingCount,
        limitSkipped,
        blockingName,
        sizeMB
      ),
      showOpenSettings: true,
      omittedSummary,
      omittedCount
    }
  }

  if (result.stoppedEarly) {
    return {
      severity: 'warning',
      message: t(
        "Copied {0} item(s) from clip stack [{1}]. {2} skipped at '{3}' ({4}MB limit).",
        result.processedCount,
        contentStats,
        limitSkipped,
        blockingName,
        sizeMB
      ),
      showOpenSettings: true,
      omittedSummary,
      omittedCount
    }
  }

  if (result.skippedMissingCount > 0) {
    return {
      severity: 'warning',
      message: t(
        'Copied {0} item(s) from clip stack [{1}]. {2} missing item(s) skipped.',
        result.processedCount,
        contentStats,
        result.skippedMissingCount
      ),
      showOpenSettings: false,
      omittedSummary,
      omittedCount
    }
  }

  return {
    severity: 'info',
    message: t('Copied all {0} item(s) from clip stack [{1}]!', result.processedCount, contentStats),
    showOpenSettings: false,
    omittedCount: 0
  }
}
