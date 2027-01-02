import * as path from 'node:path'
import * as vscode from 'vscode'
import { createConcurrencyLimiter, DEFAULT_DIRECTORY_READ_CONCURRENCY } from './concurrency'
import { collectFolderFileUris, type GitIgnoreScopeCache } from './directoryTraversal'
import { createExplorerSelectionResolver } from './explorerSelection'
import {
  mapFileReadResultToItemResolution,
  type ProcessItemsResult,
  processItemsWithBoundedConcurrency
} from './fileReader'
import { formatFileBlock, formatStats, getLanguage, isBinaryFile } from './formatter'
import { collectMixedTargets, type ResolvedTarget } from './targetCollector'
import { createOpenDocumentIndex, findOpenDocument, readVscodeFileWithBudget } from './vscodeFileReader'
import {
  createItemProgressCallback,
  createScanProgressCallback,
  getMaxContentConfig,
  getRelativePath,
  type ProgressReporter
} from './workspaceUtils'

export async function processUris(
  uris: vscode.Uri[],
  maxLength: number,
  progress?: ProgressReporter,
  token?: vscode.CancellationToken
): Promise<ProcessItemsResult> {
  const reportItem = progress ? createItemProgressCallback(progress) : undefined
  const openDocIndex = createOpenDocumentIndex()

  return processItemsWithBoundedConcurrency(uris, {
    maxLength,
    isCancelled: () => Boolean(token?.isCancellationRequested),
    onProgress: reportItem
      ? (processed, total, uri) => {
          const displayName = uri.scheme === 'untitled' ? getRelativePath(uri) : path.basename(uri.fsPath)
          reportItem(processed, total, displayName)
        }
      : undefined,
    getFirstProcessedPath: (uri) => (uri.scheme === 'untitled' ? getRelativePath(uri) : uri.fsPath),
    canResolveSync: (uri) =>
      (uri.scheme !== 'untitled' && isBinaryFile(uri.fsPath)) ||
      uri.scheme === 'untitled' ||
      findOpenDocument(uri, openDocIndex) !== undefined,
    resolveSync: (uri, remainingBudget) => {
      const relativePath = getRelativePath(uri)
      if (uri.scheme !== 'untitled' && isBinaryFile(uri.fsPath)) {
        return { status: 'block', block: `File: ${relativePath}\n` }
      }
      const openDoc = findOpenDocument(uri, openDocIndex)
      if (openDoc) {
        const fileContent = openDoc.getText()
        if (Buffer.byteLength(fileContent, 'utf8') > remainingBudget) {
          return { status: 'too_large' }
        }
        const language = getLanguage(uri.fsPath, openDoc.languageId)
        return { status: 'block', block: formatFileBlock(relativePath, language, fileContent) }
      }
      if (uri.scheme === 'untitled') {
        return { status: 'missing' }
      }
      return undefined
    },
    readAsync: async (uri, remainingBudget) => {
      const relativePath = getRelativePath(uri)
      const readResult = await readVscodeFileWithBudget(uri, remainingBudget, openDocIndex)
      return mapFileReadResultToItemResolution(readResult, relativePath, (content, languageId) => {
        const language = getLanguage(uri.fsPath, languageId)
        return formatFileBlock(relativePath, language, content)
      })
    }
  })
}

export function resolveTargetUris(clickedUri?: vscode.Uri, allSelectedUris?: vscode.Uri[]): vscode.Uri[] {
  if (allSelectedUris && allSelectedUris.length > 0) {
    return allSelectedUris
  }
  if (clickedUri) {
    return [clickedUri]
  }
  if (vscode.window.activeTextEditor?.document.uri) {
    return [vscode.window.activeTextEditor.document.uri]
  }
  return []
}

const resolveExplorerSelectedPaths = createExplorerSelectionResolver({
  readClipboard: () => vscode.env.clipboard.readText(),
  writeClipboard: (value) => vscode.env.clipboard.writeText(value),
  copyFilePath: () => vscode.commands.executeCommand('copyFilePath')
})

export async function resolveExplorerSelectedUris(): Promise<vscode.Uri[]> {
  const copiedPaths = await resolveExplorerSelectedPaths()
  return copiedPaths.map((fsPath) => vscode.Uri.file(fsPath))
}

export async function classifyTargetUris(targetUris: vscode.Uri[]): Promise<ResolvedTarget<vscode.Uri>[]> {
  const statResults = await Promise.allSettled(
    targetUris.map((uri) =>
      uri.scheme === 'untitled'
        ? Promise.resolve({ type: vscode.FileType.File } as vscode.FileStat)
        : vscode.workspace.fs.stat(uri)
    )
  )
  return targetUris.map((item, index) => {
    const res = statResults[index]
    if (res.status !== 'fulfilled') {
      return { item, kind: 'unknown' as const }
    }
    if ((res.value.type & vscode.FileType.Directory) !== 0) {
      return { item, kind: 'directory' as const }
    }
    if ((res.value.type & vscode.FileType.File) !== 0) {
      return { item, kind: 'file' as const }
    }
    return { item, kind: 'unknown' as const }
  })
}

export async function collectTargetFileUris(
  resolvedTargets: readonly ResolvedTarget<vscode.Uri>[],
  progress?: ProgressReporter,
  token?: vscode.CancellationToken
): Promise<{ files: vscode.Uri[]; cancelled: boolean }> {
  const onScanFile = progress ? createScanProgressCallback(progress) : undefined
  const scopeCache: GitIgnoreScopeCache = new Map()
  const limiter = createConcurrencyLimiter(DEFAULT_DIRECTORY_READ_CONCURRENCY)
  return collectMixedTargets(resolvedTargets, {
    getPath: (uri) => (uri.scheme === 'file' ? uri.fsPath : uri.toString()),
    collectDirectory: (dirUri, onDiscoverFile) =>
      collectFolderFileUris(
        dirUri,
        vscode.workspace.getWorkspaceFolder(dirUri),
        onDiscoverFile ? (_count, fileUri) => onDiscoverFile(fileUri) : undefined,
        token,
        { count: 0 },
        { scopeCache, limiter }
      ),
    isCancelled: () => Boolean(token?.isCancellationRequested),
    onFileFound: onScanFile,
    concurrency: DEFAULT_DIRECTORY_READ_CONCURRENCY
  })
}

export async function copyMixedTargetUris(targetUris: vscode.Uri[]): Promise<void> {
  const resolvedTargets = await classifyTargetUris(targetUris)
  const hasDirectory = resolvedTargets.some((t) => t.kind === 'directory')
  const { sizeMB, maxLength } = getMaxContentConfig()

  let runResult: { cancelled: boolean; empty: boolean; firstFileUri?: vscode.Uri; result?: ProcessItemsResult }

  if (hasDirectory) {
    runResult = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: vscode.l10n.t('Copying selected files...'),
        cancellable: true
      },
      async (progress, token) => {
        const collected = await collectTargetFileUris(resolvedTargets, progress, token)
        if (collected.cancelled || token.isCancellationRequested) {
          return { cancelled: true, empty: false }
        }
        if (collected.files.length === 0) {
          return { cancelled: false, empty: true }
        }
        const res = await processUris(collected.files, maxLength, progress, token)
        return {
          cancelled: Boolean(res.cancelled),
          empty: false,
          firstFileUri: collected.files[0],
          result: res
        }
      }
    )
  } else {
    const { files: fileUris } = await collectTargetFileUris(resolvedTargets)
    if (fileUris.length === 0) {
      vscode.window.showWarningMessage(vscode.l10n.t('No valid files found in the selection.'))
      return
    }

    const res =
      fileUris.length > 1
        ? await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: vscode.l10n.t('Copying selected files...'),
              cancellable: true
            },
            (progress, token) => processUris(fileUris, maxLength, progress, token)
          )
        : await processUris(fileUris, maxLength)

    runResult = {
      cancelled: Boolean(res.cancelled),
      empty: false,
      firstFileUri: fileUris[0],
      result: res
    }
  }

  if (runResult.cancelled) {
    return
  }
  if (runResult.empty || !runResult.result) {
    vscode.window.showWarningMessage(vscode.l10n.t('No valid files found in the selection.'))
    return
  }

  const { content: finalContent, processedCount, stoppedEarly, firstProcessedPath } = runResult.result

  if (processedCount === 0) {
    vscode.window.showWarningMessage(
      stoppedEarly
        ? vscode.l10n.t('No files copied. File size exceeds the {0}MB limit.', sizeMB)
        : vscode.l10n.t('No valid files found in the selection.')
    )
    return
  }

  await vscode.env.clipboard.writeText(finalContent)
  const contentStats = formatStats(finalContent)

  if (stoppedEarly) {
    vscode.window.showWarningMessage(
      vscode.l10n.t(
        'Copied {0} file(s) [{1}]. Some files were skipped due to size limits.',
        processedCount,
        contentStats
      )
    )
  } else if (processedCount > 1) {
    vscode.window.showInformationMessage(
      vscode.l10n.t('Copied contents of {0} file(s) [{1}].', processedCount, contentStats)
    )
  } else {
    const copiedName = path.basename(firstProcessedPath ?? runResult.firstFileUri?.fsPath ?? '')
    vscode.window.showInformationMessage(vscode.l10n.t('Code copied: {0} [{1}]', copiedName, contentStats))
  }
}
