import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import ignore from 'ignore'
import * as vscode from 'vscode'
import { ClipStackManager } from './clipStack'
import { parseCopiedFilePaths } from './explorerSelection'
import { processItemsWithBoundedConcurrency } from './fileReader'
import {
  type ConcurrencyLimiter,
  collectFolderFiles,
  createConcurrencyLimiter,
  createScopeCache,
  type DirectoryTraversalAdapter,
  type ScopeCache
} from './folderCollector'
import {
  DEFAULT_MAX_CONTENT_SIZE_MB,
  formatFileBlock,
  formatLineRange,
  formatStats,
  getLanguage,
  isBinaryFile,
  normalizePathKey,
  resolveMaxContentLength,
  sanitizeForClipboard
} from './formatter'
import type { ScopedIgnore } from './ignoreUtils'
import { collectMixedTargets, type ResolvedTarget } from './targetCollector'
import { findOpenDocument, readVscodeFileWithBudget } from './vscodeFileReader'

interface ProcessUrisResult {
  content: string
  processedCount: number
  stoppedEarly: boolean
  skippedMissingCount: number
  firstProcessedPath?: string
  cancelled?: boolean
}

type ProgressReporter = vscode.Progress<{ message?: string; increment?: number }>

const DEFAULT_IGNORES = [
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.vscode',
  '.idea',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  '.DS_Store'
]

function getMaxContentConfig(): { sizeMB: number; maxLength: number } {
  const raw = vscode.workspace
    .getConfiguration('blockClip')
    .get<number>('maxContentSizeMB', DEFAULT_MAX_CONTENT_SIZE_MB)
  const sizeMB = typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_MAX_CONTENT_SIZE_MB
  return { sizeMB, maxLength: resolveMaxContentLength(sizeMB) }
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  return String(error)
}

function getRelativePath(uri: vscode.Uri, workspaceFolder?: vscode.WorkspaceFolder): string {
  if (uri.scheme === 'untitled') {
    return path.basename(uri.path) || uri.toString()
  }
  const folder = workspaceFolder ?? vscode.workspace.getWorkspaceFolder(uri)
  if (!folder) {
    return path.basename(uri.fsPath)
  }
  const rel = path.relative(folder.uri.fsPath, uri.fsPath).replace(/\\/g, '/')
  const isMultiRoot = (vscode.workspace.workspaceFolders?.length ?? 0) > 1
  if (isMultiRoot) {
    return rel ? `${folder.name}/${rel}` : folder.name
  }
  return rel
}

async function readGitIgnoreScope(dirUri: vscode.Uri, includeDefaults = false): Promise<ScopedIgnore | null> {
  const ig = ignore()
  let hasRules = false

  if (includeDefaults) {
    ig.add(DEFAULT_IGNORES)
    hasRules = true

    // 尊重 VS Code 侧边栏资源管理器隐藏规则（files.exclude），逐条加载防止单条异常模式拖垮整组规则
    try {
      const filesExclude = vscode.workspace.getConfiguration('files', dirUri).get<Record<string, boolean>>('exclude')
      if (filesExclude && typeof filesExclude === 'object') {
        for (const [rawPattern, enabled] of Object.entries(filesExclude)) {
          if (enabled !== true) continue
          const pattern = rawPattern.trim()
          if (pattern.length === 0 || pattern.startsWith('!')) continue
          try {
            ig.add(pattern)
          } catch {
            // 忽略 ignore 库不识别的特殊 glob 模式
          }
        }
      }
    } catch {
      // 忽略配置读取异常
    }
  }

  const readOptionalUtf8 = async (uri: vscode.Uri): Promise<string | null> => {
    try {
      const bytes = await vscode.workspace.fs.readFile(uri)
      return Buffer.from(bytes).toString('utf8')
    } catch {
      return null
    }
  }

  const gitignoreUri = vscode.Uri.joinPath(dirUri, '.gitignore')
  if (includeDefaults) {
    // 并行读取 .gitignore 与 .git/info/exclude，并严格遵循 Git 优先级顺序（.git/info/exclude 后加载）
    const gitExcludeUri = vscode.Uri.joinPath(dirUri, '.git', 'info', 'exclude')
    const [gitignoreContent, gitExcludeContent] = await Promise.all([
      readOptionalUtf8(gitignoreUri),
      readOptionalUtf8(gitExcludeUri)
    ])
    if (gitignoreContent !== null) {
      ig.add(gitignoreContent)
      hasRules = true
    }
    if (gitExcludeContent !== null) {
      ig.add(gitExcludeContent)
    }
  } else {
    const gitignoreContent = await readOptionalUtf8(gitignoreUri)
    if (gitignoreContent !== null) {
      ig.add(gitignoreContent)
      hasRules = true
    }
  }

  return hasRules ? { baseDir: dirUri.fsPath, ig } : null
}

async function isSymbolicLinkUri(uri: vscode.Uri): Promise<boolean> {
  if (uri.scheme === 'file') {
    try {
      const stat = await fs.lstat(uri.fsPath)
      if (stat.isSymbolicLink()) {
        return true
      }
    } catch {
      // Fall through to workspace.fs.stat
    }
  }
  try {
    const stat = await vscode.workspace.fs.stat(uri)
    return (stat.type & vscode.FileType.SymbolicLink) !== 0
  } catch {
    return false
  }
}

const vscodeDirectoryAdapter: DirectoryTraversalAdapter<vscode.Uri> = {
  getFsPath: (uri) => uri.fsPath,
  joinPath: (base, ...segments) => vscode.Uri.joinPath(base, ...segments),
  realpath: (fsPath) => fs.realpath(fsPath),
  readDirectory: async (dirUri) => {
    const entries = await vscode.workspace.fs.readDirectory(dirUri)
    return entries.map(([name, type]) => ({
      name,
      isDirectory: (type & vscode.FileType.Directory) !== 0,
      isFile: (type & vscode.FileType.File) !== 0,
      isSymbolicLink: (type & vscode.FileType.SymbolicLink) !== 0
    }))
  },
  readGitIgnoreScope,
  isSymbolicLink: isSymbolicLinkUri
}

async function collectFolderFileUris(
  folderUri: vscode.Uri,
  workspaceFolder: vscode.WorkspaceFolder | undefined,
  onFileFound?: (totalFound: number, fileUri: vscode.Uri) => void,
  token?: vscode.CancellationToken,
  counter: { count: number } = { count: 0 },
  scopeCache?: ScopeCache,
  limiter?: ConcurrencyLimiter
): Promise<vscode.Uri[]> {
  return collectFolderFiles({
    folderUri,
    workspaceRootUri: workspaceFolder?.uri,
    adapter: vscodeDirectoryAdapter,
    scopeCache,
    limiter,
    onFileFound,
    isCancelled: () => Boolean(token?.isCancellationRequested),
    counter
  })
}

function createScanProgressCallback(progress: ProgressReporter): (totalFound: number) => void {
  let lastReportTime = 0
  return (totalFound: number) => {
    const now = Date.now()
    if (totalFound === 1 || now - lastReportTime >= 60) {
      lastReportTime = now
      progress.report({ message: vscode.l10n.t('Scanning files ({0} found)...', totalFound) })
    }
  }
}

function createItemProgressCallback(
  progress: ProgressReporter
): (current: number, total: number, label: string) => void {
  let reportedPercent = 0
  let lastReportTime = 0
  return (current: number, total: number, label: string) => {
    if (total <= 0) return
    const nextPercent = Math.min(100, (current / total) * 100)
    const now = Date.now()
    if (current === 1 || current === total || nextPercent - reportedPercent >= 1 || now - lastReportTime >= 60) {
      const increment = Math.max(0, nextPercent - reportedPercent)
      reportedPercent = nextPercent
      lastReportTime = now
      progress.report({
        increment,
        message: `(${current}/${total}) ${label}`
      })
    }
  }
}

async function processUris(
  uris: vscode.Uri[],
  maxLength: number,
  progress?: ProgressReporter,
  token?: vscode.CancellationToken
): Promise<ProcessUrisResult> {
  const reportItem = progress ? createItemProgressCallback(progress) : undefined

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
      findOpenDocument(uri) !== undefined,
    resolveSync: (uri, remainingBudget) => {
      const relativePath = getRelativePath(uri)
      if (uri.scheme !== 'untitled' && isBinaryFile(uri.fsPath)) {
        return { status: 'block', block: `File: ${relativePath}\n` }
      }
      const openDoc = findOpenDocument(uri)
      if (openDoc) {
        const fileContent = openDoc.getText()
        if (fileContent.length > remainingBudget) {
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
      const readResult = await readVscodeFileWithBudget(uri, remainingBudget)
      if (readResult.status === 'missing') {
        return { status: 'missing' }
      }
      if (readResult.status === 'too_large') {
        return { status: 'too_large' }
      }
      if (readResult.status === 'binary') {
        return { status: 'block', block: `File: ${relativePath}\n` }
      }
      const language = getLanguage(uri.fsPath, readResult.languageId)
      return { status: 'block', block: formatFileBlock(relativePath, language, readResult.content) }
    }
  })
}

function resolveTargetUris(clickedUri?: vscode.Uri, allSelectedUris?: vscode.Uri[]): vscode.Uri[] {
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

async function resolveExplorerSelectedUris(): Promise<vscode.Uri[]> {
  let previousClipboard: string | undefined
  try {
    previousClipboard = await vscode.env.clipboard.readText()
  } catch {
    previousClipboard = undefined
  }

  try {
    await vscode.env.clipboard.writeText('')
    await vscode.commands.executeCommand('copyFilePath')
    const copiedPaths = await vscode.env.clipboard.readText()
    return parseCopiedFilePaths(copiedPaths).map((fsPath) => vscode.Uri.file(fsPath))
  } catch {
    return []
  } finally {
    if (previousClipboard !== undefined) {
      await vscode.env.clipboard.writeText(previousClipboard).then(undefined, () => {})
    }
  }
}

async function classifyTargetUris(targetUris: vscode.Uri[]): Promise<ResolvedTarget<vscode.Uri>[]> {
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

async function collectTargetFileUris(
  resolvedTargets: readonly ResolvedTarget<vscode.Uri>[],
  progress?: ProgressReporter,
  token?: vscode.CancellationToken
): Promise<{ files: vscode.Uri[]; cancelled: boolean }> {
  const onScanFile = progress ? createScanProgressCallback(progress) : undefined
  const scopeCache = createScopeCache()
  const limiter = createConcurrencyLimiter()
  return collectMixedTargets(resolvedTargets, {
    getPath: (uri) => (uri.scheme === 'file' ? uri.fsPath : uri.toString()),
    collectDirectory: (dirUri, onDiscoverFile) =>
      collectFolderFileUris(
        dirUri,
        vscode.workspace.getWorkspaceFolder(dirUri),
        onDiscoverFile ? (_count, fileUri) => onDiscoverFile(fileUri) : undefined,
        token,
        undefined,
        scopeCache,
        limiter
      ),
    isCancelled: () => Boolean(token?.isCancellationRequested),
    onFileFound: onScanFile
  })
}

async function copyMixedTargetUris(targetUris: vscode.Uri[]): Promise<void> {
  const resolvedTargets = await classifyTargetUris(targetUris)
  const hasDirectory = resolvedTargets.some((t) => t.kind === 'directory')
  const { sizeMB, maxLength } = getMaxContentConfig()

  let runResult: { cancelled: boolean; empty: boolean; firstFileUri?: vscode.Uri; result?: ProcessUrisResult }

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

export function activate(context: vscode.ExtensionContext) {
  const stackManager = ClipStackManager.getInstance()

  // 0. 直接复制选中代码片段（带相对路径与行号）
  const copySelectionCommand = vscode.commands.registerCommand('copy-code-with-path.copySelection', async () => {
    const editor = vscode.window.activeTextEditor
    if (!editor || editor.selection.isEmpty) {
      vscode.window.showWarningMessage(vscode.l10n.t('No text selected in the active editor.'))
      return
    }

    try {
      const { sizeMB, maxLength } = getMaxContentConfig()
      const doc = editor.document
      const selection = editor.selection
      const snippetText = doc.getText(selection)
      const lineRange = formatLineRange(selection.start.line, selection.end.line, selection.end.character)
      const relPath = getRelativePath(doc.uri)
      const lang = getLanguage(doc.uri.fsPath, doc.languageId)
      const formatted = sanitizeForClipboard(formatFileBlock(relPath, lang, snippetText, lineRange))

      if (formatted.length > maxLength) {
        vscode.window.showWarningMessage(vscode.l10n.t('Selected content exceeds the {0}MB size limit.', sizeMB))
        return
      }

      await vscode.env.clipboard.writeText(formatted)
      const stats = formatStats(formatted)
      vscode.window.showInformationMessage(
        vscode.l10n.t('Snippet copied: {0} ({1}) [{2}]', path.basename(relPath), lineRange, stats)
      )
    } catch (error) {
      console.error(error)
      const message = getErrorMessage(error)
      vscode.window.showErrorMessage(vscode.l10n.t('Failed to copy file content: {0}', message))
    }
  })

  // 1. 复制单文件 / 多文件 / 混合目标（无参数快捷键触发且有选区时，智能复制选中片段）
  const copyCodeCommand = vscode.commands.registerCommand(
    'copy-code-with-path.copyCode',
    async (clickedUri?: vscode.Uri, allSelectedUris?: vscode.Uri[]) => {
      const editor = vscode.window.activeTextEditor
      if (!clickedUri && (!allSelectedUris || allSelectedUris.length === 0) && editor && !editor.selection.isEmpty) {
        await vscode.commands.executeCommand('copy-code-with-path.copySelection')
        return
      }

      const targetUris = resolveTargetUris(clickedUri, allSelectedUris)
      if (targetUris.length === 0 || !targetUris[0]) {
        vscode.window.showErrorMessage(
          vscode.l10n.t('Cannot get file path. Please use from the explorer or an editor tab.')
        )
        return
      }

      try {
        await copyMixedTargetUris(targetUris)
      } catch (error) {
        console.error(error)
        const message = getErrorMessage(error)
        vscode.window.showErrorMessage(vscode.l10n.t('Failed to copy file content: {0}', message))
      }
    }
  )

  // 2. 复制文件夹（支持多选文件夹或混合目标、空白处右键及命令面板自动回退到工作区根目录）
  const copyFolderCodeCommand = vscode.commands.registerCommand(
    'copy-code-with-path.copyFolderCode',
    async (folderUri?: vscode.Uri, allSelectedUris?: vscode.Uri[]) => {
      if (allSelectedUris && allSelectedUris.length > 1) {
        try {
          await copyMixedTargetUris(allSelectedUris)
        } catch (error) {
          console.error(error)
          const message = getErrorMessage(error)
          vscode.window.showErrorMessage(vscode.l10n.t('Failed to copy folder content: {0}', message))
        }
        return
      }

      let targetFolderUri = folderUri ?? allSelectedUris?.[0]
      if (!targetFolderUri) {
        const folders = vscode.workspace.workspaceFolders
        if (!folders || folders.length === 0) {
          vscode.window.showErrorMessage(vscode.l10n.t('Cannot get folder path. Please use from the file explorer.'))
          return
        }
        if (folders.length === 1) {
          targetFolderUri = folders[0].uri
        } else {
          const picked = await vscode.window.showQuickPick(
            folders.map((f) => ({
              label: f.name,
              description: f.uri.fsPath,
              uri: f.uri
            })),
            { placeHolder: vscode.l10n.t('Select a workspace root folder to copy') }
          )
          if (!picked) {
            return
          }
          targetFolderUri = picked.uri
        }
      }

      try {
        const workspaceFolder = vscode.workspace.getWorkspaceFolder(targetFolderUri)
        if (!workspaceFolder) {
          vscode.window.showErrorMessage(vscode.l10n.t('Cannot determine the workspace folder.'))
          return
        }

        const folderName = path.basename(targetFolderUri.fsPath) || targetFolderUri.fsPath
        const { sizeMB, maxLength } = getMaxContentConfig()

        const runResult = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: vscode.l10n.t("Copying files from folder '{0}'...", folderName),
            cancellable: true
          },
          async (progress, token) => {
            const onScanFile = createScanProgressCallback(progress)
            const allFileUris = await collectFolderFileUris(targetFolderUri, workspaceFolder, onScanFile, token)
            if (token.isCancellationRequested) {
              return { cancelled: true as const, empty: false, result: undefined }
            }
            if (allFileUris.length === 0) {
              return { cancelled: false as const, empty: true, result: undefined }
            }
            const res = await processUris(allFileUris, maxLength, progress, token)
            return { cancelled: Boolean(res.cancelled), empty: false, result: res }
          }
        )

        if (runResult.cancelled) {
          return
        }
        if (runResult.empty || !runResult.result) {
          vscode.window.showWarningMessage(vscode.l10n.t('The selected folder is empty or contains no copyable files.'))
          return
        }

        const { content: finalContent, processedCount, stoppedEarly } = runResult.result

        if (processedCount === 0) {
          vscode.window.showWarningMessage(
            stoppedEarly
              ? vscode.l10n.t('No files copied. File size exceeds the {0}MB limit.', sizeMB)
              : vscode.l10n.t('The selected folder is empty or contains no copyable files.')
          )
          return
        }

        await vscode.env.clipboard.writeText(finalContent)
        const contentStats = formatStats(finalContent)

        if (stoppedEarly) {
          vscode.window.showWarningMessage(
            vscode.l10n.t(
              "Copied {1} item(s) from folder '{0}' [{2}]. Some files were skipped due to size limits.",
              folderName,
              processedCount,
              contentStats
            )
          )
        } else {
          vscode.window.showInformationMessage(
            vscode.l10n.t("Copied {1} item(s) from folder '{0}' [{2}].", folderName, processedCount, contentStats)
          )
        }
      } catch (error) {
        console.error(error)
        const message = getErrorMessage(error)
        vscode.window.showErrorMessage(vscode.l10n.t('Failed to copy folder content: {0}', message))
      }
    }
  )

  // 3A. 将当前编辑器选中代码片段加入暂存栈（明确操作，绝不与侧边栏/Tab 混淆）
  const addSelectionToStackCommand = vscode.commands.registerCommand(
    'copy-code-with-path.addSelectionToStack',
    async () => {
      const editor = vscode.window.activeTextEditor
      if (!editor || editor.selection.isEmpty) {
        vscode.window.showWarningMessage(vscode.l10n.t('No text selected in the active editor.'))
        return
      }

      const doc = editor.document
      const selection = editor.selection
      const snippetText = doc.getText(selection)
      const lineRange = formatLineRange(selection.start.line, selection.end.line, selection.end.character)
      const relPath = getRelativePath(doc.uri)
      const lang = getLanguage(doc.uri.fsPath, doc.languageId)
      const preview = snippetText.trim().replace(/\s+/g, ' ').substring(0, 60)

      stackManager.addItem({
        id: `${doc.uri.fsPath}#${Date.now()}#${Math.random().toString(36).substring(2, 7)}`,
        uri: doc.uri,
        fsPath: doc.uri.fsPath,
        relativePath: relPath,
        language: lang,
        isSnippet: true,
        lineRange,
        snippetContent: snippetText,
        previewText: preview,
        addedAt: Date.now()
      })

      vscode.window.showInformationMessage(
        vscode.l10n.t('Added code snippet ({0}) to clip stack. Total: {1} item(s).', lineRange, stackManager.count())
      )
    }
  )

  // 3B. 添加文件或文件夹到暂存栈（无参数快捷键触发且有选区时，智能转调片段入栈；右键菜单明确入栈文件/文件夹）
  const handleAddToStack = async (clickedUri?: vscode.Uri, allSelectedUris?: vscode.Uri[]) => {
    const editor = vscode.window.activeTextEditor
    if (!clickedUri && (!allSelectedUris || allSelectedUris.length === 0) && editor && !editor.selection.isEmpty) {
      await vscode.commands.executeCommand('copy-code-with-path.addSelectionToStack')
      return
    }

    const targetUris = resolveTargetUris(clickedUri, allSelectedUris)
    if (targetUris.length === 0 || !targetUris[0]) {
      vscode.window.showErrorMessage(
        vscode.l10n.t('Cannot get file path. Please use from the explorer or an editor tab.')
      )
      return
    }

    try {
      const resolvedTargets = await classifyTargetUris(targetUris)
      const hasDirectory = resolvedTargets.some((t) => t.kind === 'directory')

      const { files: fileUris, cancelled } = hasDirectory
        ? await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: vscode.l10n.t('Scanning folder files for Clip Stack...'),
              cancellable: true
            },
            (progress, token) => collectTargetFileUris(resolvedTargets, progress, token)
          )
        : await collectTargetFileUris(resolvedTargets)

      if (cancelled) {
        return
      }

      if (fileUris.length === 0) {
        vscode.window.showWarningMessage(vscode.l10n.t('No valid files found in the selection.'))
        return
      }

      const now = Date.now()
      const wholeFilePreview = vscode.l10n.t('Whole file content')
      const itemsToAdd = fileUris.map((uri) => {
        const relPath = getRelativePath(uri)
        const openDoc = findOpenDocument(uri)
        const lang = getLanguage(uri.fsPath, openDoc?.languageId)
        return {
          id: normalizePathKey(uri.fsPath),
          uri,
          fsPath: uri.fsPath,
          relativePath: relPath,
          language: lang,
          isSnippet: false,
          previewText: wholeFilePreview,
          addedAt: now
        }
      })
      const addedUniqueCount = stackManager.addItems(itemsToAdd)

      vscode.window.showInformationMessage(
        vscode.l10n.t('Added {0} file(s) to clip stack. Total: {1} item(s).', addedUniqueCount, stackManager.count())
      )
    } catch (error) {
      console.error(error)
      const message = getErrorMessage(error)
      vscode.window.showErrorMessage(vscode.l10n.t('Failed to add to clip stack: {0}', message))
    }
  }

  const addToStackCommand = vscode.commands.registerCommand('copy-code-with-path.addToStack', handleAddToStack)
  const addFolderToStackCommand = vscode.commands.registerCommand(
    'copy-code-with-path.addFolderToStack',
    handleAddToStack
  )

  // 4. 从暂存栈移除当前文件或文件夹相关的所有条目
  const handleRemoveFromStack = async (clickedUri?: vscode.Uri, allSelectedUris?: vscode.Uri[]) => {
    const targetUris = resolveTargetUris(clickedUri, allSelectedUris)
    if (targetUris.length === 0 || !targetUris[0]) {
      vscode.window.showErrorMessage(vscode.l10n.t('Cannot get file path.'))
      return
    }

    let removedCount = 0
    const statResults = await Promise.allSettled(
      targetUris.map((uri) =>
        uri.scheme === 'untitled'
          ? Promise.resolve({ type: vscode.FileType.File } as vscode.FileStat)
          : vscode.workspace.fs.stat(uri)
      )
    )
    for (let i = 0; i < targetUris.length; i++) {
      const uri = targetUris[i]
      const statRes = statResults[i]
      if (statRes.status === 'fulfilled' && (statRes.value.type & vscode.FileType.Directory) !== 0) {
        removedCount += stackManager.removeByDirectory(uri)
      } else {
        removedCount += stackManager.removeByUri(uri)
      }
    }

    if (removedCount > 0) {
      vscode.window.showInformationMessage(
        vscode.l10n.t(
          'Removed {0} item(s) from clip stack. Remaining: {1} item(s).',
          removedCount,
          stackManager.count()
        )
      )
    } else {
      vscode.window.showWarningMessage(vscode.l10n.t('No matching items found in clip stack for this file.'))
    }
  }

  const removeFromStackCommand = vscode.commands.registerCommand(
    'copy-code-with-path.removeFromStack',
    handleRemoveFromStack
  )
  const removeFolderFromStackCommand = vscode.commands.registerCommand(
    'copy-code-with-path.removeFolderFromStack',
    handleRemoveFromStack
  )

  // 4B. 资源管理器快捷键辅助命令（Alt+Shift+B / Alt+Shift+S）
  const copyFromExplorerCommand = vscode.commands.registerCommand('copy-code-with-path.copyFromExplorer', async () => {
    const targetUris = await resolveExplorerSelectedUris()
    if (targetUris.length === 0) {
      vscode.window.showErrorMessage(
        vscode.l10n.t('Cannot get file path. Please use from the explorer or an editor tab.')
      )
      return
    }

    try {
      await copyMixedTargetUris(targetUris)
    } catch (error) {
      console.error(error)
      const message = getErrorMessage(error)
      vscode.window.showErrorMessage(vscode.l10n.t('Failed to copy file content: {0}', message))
    }
  })

  const addToStackFromExplorerCommand = vscode.commands.registerCommand(
    'copy-code-with-path.addToStackFromExplorer',
    async () => {
      const targetUris = await resolveExplorerSelectedUris()
      if (targetUris.length === 0) {
        vscode.window.showErrorMessage(
          vscode.l10n.t('Cannot get file path. Please use from the explorer or an editor tab.')
        )
        return
      }

      await handleAddToStack(targetUris[0], targetUris)
    }
  )

  // 5. 撤销/弹出暂存栈最后一条添加 (Pop Last Item)
  const popFromStackCommand = vscode.commands.registerCommand('copy-code-with-path.popFromStack', () => {
    const popped = stackManager.popItem()
    if (popped) {
      const desc = popped.lineRange ? `${popped.relativePath} (${popped.lineRange})` : popped.relativePath
      vscode.window.showInformationMessage(
        vscode.l10n.t('Popped last item: {0}. Remaining: {1} item(s).', desc, stackManager.count())
      )
    } else {
      vscode.window.showWarningMessage(vscode.l10n.t('Clip stack is already empty.'))
    }
  })

  // 6. 复制暂存栈中的所有代码（附带估算体积/Token 及一键清空按钮）
  const copyStackCommand = vscode.commands.registerCommand('copy-code-with-path.copyStack', async () => {
    if (stackManager.count() === 0) {
      vscode.window.showWarningMessage(vscode.l10n.t('Clip stack is empty. Add files or snippets first.'))
      return
    }

    try {
      const { sizeMB, maxLength } = getMaxContentConfig()
      const {
        content: finalContent,
        processedCount,
        stoppedEarly,
        cancelled
      } = stackManager.count() > 1
        ? await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: vscode.l10n.t('Formatting and copying Clip Stack...'),
              cancellable: true
            },
            (progress, token) => {
              const reportItem = createItemProgressCallback(progress)
              return stackManager.formatAll(maxLength, {
                isCancelled: () => token.isCancellationRequested,
                onProgress: (current, total, item) => reportItem(current, total, path.basename(item.relativePath))
              })
            }
          )
        : await stackManager.formatAll(maxLength)

      if (cancelled) {
        return
      }

      if (processedCount === 0) {
        vscode.window.showWarningMessage(
          stoppedEarly
            ? vscode.l10n.t('No items copied from clip stack. Content exceeds the {0}MB limit.', sizeMB)
            : vscode.l10n.t('No readable files remain in the clip stack.')
        )
        return
      }

      await vscode.env.clipboard.writeText(finalContent)
      const contentStats = formatStats(finalContent)
      const clearBtn = vscode.l10n.t('Clear Stack')

      const promptPromise = stoppedEarly
        ? vscode.window.showWarningMessage(
            vscode.l10n.t(
              'Copied {0} item(s) from clip stack [{1}]. Some were skipped due to size limits.',
              processedCount,
              contentStats
            ),
            clearBtn
          )
        : vscode.window.showInformationMessage(
            vscode.l10n.t('Copied all {0} item(s) from clip stack [{1}]!', processedCount, contentStats),
            clearBtn
          )

      promptPromise.then((choice) => {
        if (choice === clearBtn) {
          stackManager.clear()
          vscode.window.showInformationMessage(vscode.l10n.t('Cleared clip stack.'))
        }
      })
    } catch (error) {
      console.error(error)
      const message = getErrorMessage(error)
      vscode.window.showErrorMessage(vscode.l10n.t('Failed to copy file content: {0}', message))
    }
  })

  // 7. 清空暂存栈
  const clearStackCommand = vscode.commands.registerCommand('copy-code-with-path.clearStack', () => {
    if (stackManager.count() === 0) {
      vscode.window.showInformationMessage(vscode.l10n.t('Clip stack is already empty.'))
      return
    }
    stackManager.clear()
    vscode.window.showInformationMessage(vscode.l10n.t('Cleared clip stack.'))
  })

  // 8. 交互式查看与管理暂存栈 (QuickPick)
  const manageStackCommand = vscode.commands.registerCommand('copy-code-with-path.manageStack', async () => {
    const items = stackManager.getItems()
    if (items.length === 0) {
      vscode.window.showInformationMessage(vscode.l10n.t('Clip stack is empty. Add files or snippets first.'))
      return
    }

    interface StackQuickPickItem extends vscode.QuickPickItem {
      clipId?: string
      action?: 'copy' | 'clear'
    }

    const qpItems: StackQuickPickItem[] = [
      {
        label: `$(copy) ${vscode.l10n.t('Copy All Stack Content to Clipboard')}`,
        description: vscode.l10n.t('{0} item(s) in stack', items.length),
        action: 'copy'
      },
      {
        label: `$(trash) ${vscode.l10n.t('Clear Entire Clip Stack')}`,
        action: 'clear'
      },
      {
        label: '',
        kind: vscode.QuickPickItemKind.Separator
      }
    ]

    items.forEach((item, index) => {
      const tag = item.isSnippet ? `(${item.lineRange})` : `(${vscode.l10n.t('Whole file')})`
      qpItems.push({
        label: `${index + 1}. $(file-code) ${item.relativePath} ${tag}`,
        description: item.previewText,
        clipId: item.id,
        buttons: [
          {
            iconPath: new vscode.ThemeIcon('trash'),
            tooltip: vscode.l10n.t('Remove this item from stack')
          }
        ]
      })
    })

    const qp = vscode.window.createQuickPick<StackQuickPickItem>()
    qp.title = vscode.l10n.t('Clip Stack Manager ({0} items)', items.length)
    qp.placeholder = vscode.l10n.t('Select an item to view, or click the trash button to delete it')
    qp.items = qpItems

    qp.onDidHide(() => {
      qp.dispose()
    })

    qp.onDidTriggerItemButton((e) => {
      if (e.item.clipId) {
        stackManager.removeById(e.item.clipId)
        vscode.window.showInformationMessage(vscode.l10n.t('Removed selected item from clip stack.'))
        qp.hide()
        if (stackManager.count() > 0) {
          vscode.commands.executeCommand('copy-code-with-path.manageStack')
        }
      }
    })

    qp.onDidAccept(async () => {
      const selected = qp.selectedItems[0]
      qp.hide()
      if (!selected) return

      if (selected.action === 'copy') {
        vscode.commands.executeCommand('copy-code-with-path.copyStack')
      } else if (selected.action === 'clear') {
        vscode.commands.executeCommand('copy-code-with-path.clearStack')
      } else if (selected.clipId) {
        const item = items.find((i) => i.id === selected.clipId)
        if (item) {
          try {
            const doc = await vscode.workspace.openTextDocument(item.uri)
            const ed = await vscode.window.showTextDocument(doc)
            if (item.lineRange) {
              const match = item.lineRange.match(/\d+/)
              if (match) {
                const lineNum = Math.min(Math.max(0, parseInt(match[0], 10) - 1), Math.max(0, doc.lineCount - 1))
                const pos = new vscode.Position(lineNum, 0)
                ed.selection = new vscode.Selection(pos, pos)
                ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter)
              }
            }
          } catch {
            vscode.window.showWarningMessage(vscode.l10n.t('File no longer exists: {0}', item.relativePath))
          }
        }
      }
    })

    qp.show()
  })

  context.subscriptions.push(
    copySelectionCommand,
    copyCodeCommand,
    copyFolderCodeCommand,
    addSelectionToStackCommand,
    addToStackCommand,
    addFolderToStackCommand,
    removeFromStackCommand,
    removeFolderFromStackCommand,
    copyFromExplorerCommand,
    addToStackFromExplorerCommand,
    popFromStackCommand,
    copyStackCommand,
    clearStackCommand,
    manageStackCommand,
    stackManager.getStatusBarItem()
  )
}

export function deactivate() {
  ClipStackManager.resetInstance()
}
