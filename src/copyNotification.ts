export type CopyNotificationSeverity = 'info' | 'warning'

export type NotificationTranslator = (message: string, ...args: Array<string | number>) => string

export const OPEN_SETTINGS_COMMAND = 'workbench.action.openSettings'
export const MAX_CONTENT_SIZE_SETTING_ID = 'blockClip.maxContentSizeMB'

export interface CopyNotificationPlan {
  severity: CopyNotificationSeverity
  message: string
  showOpenSettings: boolean
  showClearStack: boolean
}

export interface CopyOutcomeMetrics {
  processedCount: number
  stoppedEarly: boolean
  skippedMissingCount: number
  skippedBySizeCount: number
  stoppedAtPath?: string
  stats?: string
  maxSizeMB: number
}

export interface SelectionCopyNotificationInput {
  exceededSizeLimit: boolean
  fileName: string
  lineRange?: string
  stats?: string
  maxSizeMB: number
  t: NotificationTranslator
}

export interface FilesCopyNotificationInput extends CopyOutcomeMetrics {
  firstProcessedName?: string
  t: NotificationTranslator
}

export interface FolderCopyNotificationInput extends CopyOutcomeMetrics {
  folderName: string
  t: NotificationTranslator
}

export interface StackCopyNotificationInput extends CopyOutcomeMetrics {
  t: NotificationTranslator
}

export interface CopyNotificationUI {
  t: NotificationTranslator
  showInformationMessage: (message: string, ...items: string[]) => PromiseLike<string | undefined>
  showWarningMessage: (message: string, ...items: string[]) => PromiseLike<string | undefined>
  openSettings: (settingId: string) => void | PromiseLike<unknown>
  onClearStack?: () => void
}

function getBasename(filePath?: string): string {
  if (!filePath) {
    return ''
  }
  const trimmed = filePath.trim()
  if (!trimmed) {
    return ''
  }
  const parts = trimmed.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || trimmed
}

export function buildSelectionCopyNotification(input: SelectionCopyNotificationInput): CopyNotificationPlan {
  const { exceededSizeLimit, fileName, lineRange, stats, maxSizeMB, t } = input
  const displayName = getBasename(fileName)

  if (exceededSizeLimit) {
    return {
      severity: 'warning',
      message: displayName
        ? t("Selected content in '{0}' exceeds the {1}MB size limit.", displayName, maxSizeMB)
        : t('Selected content exceeds the {0}MB size limit.', maxSizeMB),
      showOpenSettings: true,
      showClearStack: false
    }
  }

  return {
    severity: 'info',
    message: t('Snippet copied: {0} ({1}) [{2}]', displayName, lineRange ?? '', stats ?? ''),
    showOpenSettings: false,
    showClearStack: false
  }
}

export function buildFilesCopyNotification(input: FilesCopyNotificationInput): CopyNotificationPlan {
  const {
    processedCount,
    stoppedEarly,
    skippedMissingCount,
    skippedBySizeCount,
    stoppedAtPath,
    firstProcessedName,
    stats,
    maxSizeMB,
    t
  } = input
  const offender = getBasename(stoppedAtPath)
  const sizeSkipped = Math.max(1, skippedBySizeCount)

  if (processedCount === 0) {
    if (stoppedEarly) {
      let message: string
      if (offender && skippedMissingCount > 0) {
        message = t(
          "No files copied. '{0}' exceeds the {1}MB limit ({2} skipped due to size, {3} missing).",
          offender,
          maxSizeMB,
          sizeSkipped,
          skippedMissingCount
        )
      } else if (offender && sizeSkipped > 1) {
        message = t("No files copied. '{0}' exceeds the {1}MB limit ({2} skipped).", offender, maxSizeMB, sizeSkipped)
      } else if (offender) {
        message = t("No files copied. '{0}' exceeds the {1}MB limit.", offender, maxSizeMB)
      } else {
        message = t('No files copied. File size exceeds the {0}MB limit.', maxSizeMB)
      }
      return {
        severity: 'warning',
        message,
        showOpenSettings: true,
        showClearStack: false
      }
    }

    if (skippedMissingCount > 0) {
      return {
        severity: 'warning',
        message: t('No files copied. All {0} target file(s) were missing or unreadable.', skippedMissingCount),
        showOpenSettings: false,
        showClearStack: false
      }
    }

    return {
      severity: 'warning',
      message: t('No valid files found in the selection.'),
      showOpenSettings: false,
      showClearStack: false
    }
  }

  const contentStats = stats ?? ''

  if (stoppedEarly) {
    let message: string
    if (offender && skippedMissingCount > 0) {
      message = t(
        "Copied {0} file(s) [{1}]. Stopped at '{2}' ({3} skipped due to size, {4} missing).",
        processedCount,
        contentStats,
        offender,
        sizeSkipped,
        skippedMissingCount
      )
    } else if (offender) {
      message = t(
        "Copied {0} file(s) [{1}]. Stopped at '{2}' ({3} skipped due to size).",
        processedCount,
        contentStats,
        offender,
        sizeSkipped
      )
    } else {
      message = t('Copied {0} file(s) [{1}]. Some files were skipped due to size limits.', processedCount, contentStats)
    }
    return {
      severity: 'warning',
      message,
      showOpenSettings: true,
      showClearStack: false
    }
  }

  if (skippedMissingCount > 0) {
    return {
      severity: 'warning',
      message: t(
        'Copied {0} file(s) [{1}]. {2} missing file(s) skipped.',
        processedCount,
        contentStats,
        skippedMissingCount
      ),
      showOpenSettings: false,
      showClearStack: false
    }
  }

  if (processedCount > 1) {
    return {
      severity: 'info',
      message: t('Copied contents of {0} file(s) [{1}].', processedCount, contentStats),
      showOpenSettings: false,
      showClearStack: false
    }
  }

  return {
    severity: 'info',
    message: t('Code copied: {0} [{1}]', getBasename(firstProcessedName), contentStats),
    showOpenSettings: false,
    showClearStack: false
  }
}

export function buildFolderCopyNotification(input: FolderCopyNotificationInput): CopyNotificationPlan {
  const {
    folderName,
    processedCount,
    stoppedEarly,
    skippedMissingCount,
    skippedBySizeCount,
    stoppedAtPath,
    stats,
    maxSizeMB,
    t
  } = input
  const offender = getBasename(stoppedAtPath)
  const sizeSkipped = Math.max(1, skippedBySizeCount)

  if (processedCount === 0) {
    if (stoppedEarly) {
      let message: string
      if (offender && skippedMissingCount > 0) {
        message = t(
          "No files copied. '{0}' exceeds the {1}MB limit ({2} skipped due to size, {3} missing).",
          offender,
          maxSizeMB,
          sizeSkipped,
          skippedMissingCount
        )
      } else if (offender && sizeSkipped > 1) {
        message = t("No files copied. '{0}' exceeds the {1}MB limit ({2} skipped).", offender, maxSizeMB, sizeSkipped)
      } else if (offender) {
        message = t("No files copied. '{0}' exceeds the {1}MB limit.", offender, maxSizeMB)
      } else {
        message = t('No files copied. File size exceeds the {0}MB limit.', maxSizeMB)
      }
      return {
        severity: 'warning',
        message,
        showOpenSettings: true,
        showClearStack: false
      }
    }

    if (skippedMissingCount > 0) {
      return {
        severity: 'warning',
        message: t('No files copied. All {0} target file(s) were missing or unreadable.', skippedMissingCount),
        showOpenSettings: false,
        showClearStack: false
      }
    }

    return {
      severity: 'warning',
      message: t('The selected folder is empty or contains no copyable files.'),
      showOpenSettings: false,
      showClearStack: false
    }
  }

  const contentStats = stats ?? ''

  if (stoppedEarly) {
    let message: string
    if (offender && skippedMissingCount > 0) {
      message = t(
        "Copied {1} item(s) from folder '{0}' [{2}]. Stopped at '{3}' ({4} skipped due to size, {5} missing).",
        folderName,
        processedCount,
        contentStats,
        offender,
        sizeSkipped,
        skippedMissingCount
      )
    } else if (offender) {
      message = t(
        "Copied {1} item(s) from folder '{0}' [{2}]. Stopped at '{3}' ({4} skipped due to size).",
        folderName,
        processedCount,
        contentStats,
        offender,
        sizeSkipped
      )
    } else {
      message = t(
        "Copied {1} item(s) from folder '{0}' [{2}]. Some files were skipped due to size limits.",
        folderName,
        processedCount,
        contentStats
      )
    }
    return {
      severity: 'warning',
      message,
      showOpenSettings: true,
      showClearStack: false
    }
  }

  if (skippedMissingCount > 0) {
    return {
      severity: 'warning',
      message: t(
        "Copied {1} item(s) from folder '{0}' [{2}]. {3} missing file(s) skipped.",
        folderName,
        processedCount,
        contentStats,
        skippedMissingCount
      ),
      showOpenSettings: false,
      showClearStack: false
    }
  }

  return {
    severity: 'info',
    message: t("Copied {1} item(s) from folder '{0}' [{2}].", folderName, processedCount, contentStats),
    showOpenSettings: false,
    showClearStack: false
  }
}

export function buildStackCopyNotification(input: StackCopyNotificationInput): CopyNotificationPlan {
  const { processedCount, stoppedEarly, skippedMissingCount, skippedBySizeCount, stoppedAtPath, stats, maxSizeMB, t } =
    input
  const offender = getBasename(stoppedAtPath)
  const sizeSkipped = Math.max(1, skippedBySizeCount)

  if (processedCount === 0) {
    if (stoppedEarly) {
      let message: string
      if (offender && skippedMissingCount > 0) {
        message = t(
          "No items copied from clip stack. '{0}' exceeds the {1}MB limit ({2} skipped due to size, {3} missing).",
          offender,
          maxSizeMB,
          sizeSkipped,
          skippedMissingCount
        )
      } else if (offender && sizeSkipped > 1) {
        message = t(
          "No items copied from clip stack. '{0}' exceeds the {1}MB limit ({2} skipped).",
          offender,
          maxSizeMB,
          sizeSkipped
        )
      } else if (offender) {
        message = t("No items copied from clip stack. '{0}' exceeds the {1}MB limit.", offender, maxSizeMB)
      } else {
        message = t('No items copied from clip stack. Content exceeds the {0}MB limit.', maxSizeMB)
      }
      return {
        severity: 'warning',
        message,
        showOpenSettings: true,
        showClearStack: false
      }
    }

    if (skippedMissingCount > 0) {
      return {
        severity: 'warning',
        message: t('No readable files remain in the clip stack ({0} missing).', skippedMissingCount),
        showOpenSettings: false,
        showClearStack: false
      }
    }

    return {
      severity: 'warning',
      message: t('No readable files remain in the clip stack.'),
      showOpenSettings: false,
      showClearStack: false
    }
  }

  const contentStats = stats ?? ''

  if (stoppedEarly) {
    let message: string
    if (offender && skippedMissingCount > 0) {
      message = t(
        "Copied {0} item(s) from clip stack [{1}]. Stopped at '{2}' ({3} skipped due to size, {4} missing).",
        processedCount,
        contentStats,
        offender,
        sizeSkipped,
        skippedMissingCount
      )
    } else if (offender) {
      message = t(
        "Copied {0} item(s) from clip stack [{1}]. Stopped at '{2}' ({3} skipped due to size).",
        processedCount,
        contentStats,
        offender,
        sizeSkipped
      )
    } else {
      message = t(
        'Copied {0} item(s) from clip stack [{1}]. Some were skipped due to size limits.',
        processedCount,
        contentStats
      )
    }
    return {
      severity: 'warning',
      message,
      showOpenSettings: true,
      showClearStack: true
    }
  }

  if (skippedMissingCount > 0) {
    return {
      severity: 'warning',
      message: t(
        'Copied {0} item(s) from clip stack [{1}]. {2} missing item(s) skipped.',
        processedCount,
        contentStats,
        skippedMissingCount
      ),
      showOpenSettings: false,
      showClearStack: true
    }
  }

  return {
    severity: 'info',
    message: t('Copied all {0} item(s) from clip stack [{1}]!', processedCount, contentStats),
    showOpenSettings: false,
    showClearStack: true
  }
}

export function dispatchCopyNotification(plan: CopyNotificationPlan, ui: CopyNotificationUI): Promise<void> {
  const buttons: string[] = []
  const clearBtn = plan.showClearStack && ui.onClearStack ? ui.t('Clear Stack') : undefined
  const openSettingsBtn = plan.showOpenSettings ? ui.t('Open Settings') : undefined

  if (clearBtn) {
    buttons.push(clearBtn)
  }
  if (openSettingsBtn) {
    buttons.push(openSettingsBtn)
  }

  const promptPromise =
    plan.severity === 'warning'
      ? ui.showWarningMessage(plan.message, ...buttons)
      : ui.showInformationMessage(plan.message, ...buttons)

  return Promise.resolve(promptPromise).then((choice) => {
    if (clearBtn && choice === clearBtn) {
      ui.onClearStack?.()
    } else if (openSettingsBtn && choice === openSettingsBtn) {
      ui.openSettings(MAX_CONTENT_SIZE_SETTING_ID)
    }
  })
}
