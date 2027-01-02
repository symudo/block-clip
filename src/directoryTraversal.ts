import * as fs from 'node:fs/promises'
import ignore from 'ignore'
import * as vscode from 'vscode'
import { type ConcurrencyLimiter, createConcurrencyLimiter, DEFAULT_DIRECTORY_READ_CONCURRENCY } from './concurrency'
import { isSensitiveFile, normalizePathKey } from './formatter'
import { getRelativeSubpath, isIgnoredByScopes, type ScopedIgnore } from './ignoreUtils'
import { DEFAULT_IGNORES } from './workspaceUtils'

export type GitIgnoreScopeCache = Map<string, Promise<ScopedIgnore | null>>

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

  if (includeDefaults) {
    // 并行读取 .gitignore 与 .git/info/exclude，但遵循 Git 优先级规范依次加载
    const gitignoreUri = vscode.Uri.joinPath(dirUri, '.gitignore')
    const gitExcludeUri = vscode.Uri.joinPath(dirUri, '.git', 'info', 'exclude')
    const [gitignoreBytes, gitExcludeBytes] = await Promise.all([
      vscode.workspace.fs.readFile(gitignoreUri).then(
        (bytes) => bytes,
        () => null
      ),
      vscode.workspace.fs.readFile(gitExcludeUri).then(
        (bytes) => bytes,
        () => null
      )
    ])
    if (gitignoreBytes) {
      ig.add(Buffer.from(gitignoreBytes).toString('utf8'))
      hasRules = true
    }
    if (gitExcludeBytes) {
      ig.add(Buffer.from(gitExcludeBytes).toString('utf8'))
    }
  } else {
    try {
      const gitignoreUri = vscode.Uri.joinPath(dirUri, '.gitignore')
      const bytes = await vscode.workspace.fs.readFile(gitignoreUri)
      ig.add(Buffer.from(bytes).toString('utf8'))
      hasRules = true
    } catch {
      // 无 .gitignore 时静默处理
    }
  }

  return hasRules ? { baseDir: dirUri.fsPath, ig } : null
}

function getCachedGitIgnoreScope(
  dirUri: vscode.Uri,
  includeDefaults: boolean,
  scopeCache?: GitIgnoreScopeCache
): Promise<ScopedIgnore | null> {
  if (!scopeCache) {
    return readGitIgnoreScope(dirUri, includeDefaults)
  }
  const cacheKey = `${includeDefaults ? 'defaults:' : 'local:'}${normalizePathKey(dirUri.fsPath)}`
  let pending = scopeCache.get(cacheKey)
  if (!pending) {
    pending = readGitIgnoreScope(dirUri, includeDefaults)
    scopeCache.set(cacheKey, pending)
  }
  return pending
}

async function resolveRealDirectoryKey(directoryUri: vscode.Uri): Promise<string> {
  if (directoryUri.scheme !== 'file') {
    return normalizePathKey(directoryUri.fsPath)
  }
  try {
    return normalizePathKey(await fs.realpath(directoryUri.fsPath))
  } catch {
    return normalizePathKey(directoryUri.fsPath)
  }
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

async function getAllFileUris(
  directoryUri: vscode.Uri,
  scopes: ScopedIgnore[],
  visitedRealDirs: Set<string>,
  onFileFound?: (totalFound: number, fileUri: vscode.Uri) => void,
  token?: vscode.CancellationToken,
  counter: { count: number } = { count: 0 },
  limiter: ConcurrencyLimiter = createConcurrencyLimiter(DEFAULT_DIRECTORY_READ_CONCURRENCY),
  scopeCache?: GitIgnoreScopeCache
): Promise<vscode.Uri[]> {
  if (token?.isCancellationRequested) {
    return []
  }

  const dirResult = await limiter.run(async () => {
    if (token?.isCancellationRequested) {
      return null
    }

    const [realDir, entries] = await Promise.all([
      resolveRealDirectoryKey(directoryUri),
      vscode.workspace.fs.readDirectory(directoryUri).then(
        (res) => res,
        () => null
      )
    ])

    if (token?.isCancellationRequested) {
      return null
    }

    if (visitedRealDirs.has(realDir)) {
      return null
    }
    visitedRealDirs.add(realDir)

    if (!entries) {
      return null
    }

    let activeScopes = scopes
    const dirKey = normalizePathKey(directoryUri.fsPath)
    const hasGitIgnoreEntry = entries.some(
      ([name, type]) => name === '.gitignore' && (type & vscode.FileType.File) !== 0
    )
    if (hasGitIgnoreEntry && !scopes.some((s) => normalizePathKey(s.baseDir) === dirKey)) {
      const localScope = await getCachedGitIgnoreScope(directoryUri, false, scopeCache)
      if (token?.isCancellationRequested) {
        return null
      }
      if (localScope) {
        activeScopes = [...scopes, localScope]
      }
    }

    return { entries, activeScopes }
  })

  if (!dirResult || token?.isCancellationRequested) {
    return []
  }

  const orderedSlots: Array<{ kind: 'file'; uri: vscode.Uri } | { kind: 'dir'; promise: Promise<vscode.Uri[]> }> = []
  const childPromises: Promise<vscode.Uri[]>[] = []

  for (const [name, type] of dirResult.entries) {
    if (token?.isCancellationRequested) {
      return []
    }

    if ((type & vscode.FileType.SymbolicLink) !== 0) {
      continue
    }

    const entryUri = vscode.Uri.joinPath(directoryUri, name)
    const isDir = (type & vscode.FileType.Directory) !== 0
    const isFile = (type & vscode.FileType.File) !== 0

    if (isIgnoredByScopes(entryUri.fsPath, isDir, dirResult.activeScopes)) {
      continue
    }

    if (isDir) {
      const subPromise = getAllFileUris(
        entryUri,
        dirResult.activeScopes,
        visitedRealDirs,
        onFileFound,
        token,
        counter,
        limiter,
        scopeCache
      )
      orderedSlots.push({ kind: 'dir', promise: subPromise })
      childPromises.push(subPromise)
    } else if (isFile) {
      if (isSensitiveFile(entryUri.fsPath)) {
        continue
      }
      orderedSlots.push({ kind: 'file', uri: entryUri })
      counter.count++
      onFileFound?.(counter.count, entryUri)
    }
  }

  if (childPromises.length > 0) {
    await Promise.all(childPromises)
  }

  if (token?.isCancellationRequested) {
    return []
  }

  const allFiles: vscode.Uri[] = []
  for (const slot of orderedSlots) {
    if (slot.kind === 'file') {
      allFiles.push(slot.uri)
    } else {
      const subFiles = await slot.promise
      for (const file of subFiles) {
        allFiles.push(file)
      }
    }
  }

  return allFiles
}

export interface CollectFolderOptions {
  scopeCache?: GitIgnoreScopeCache
  limiter?: ConcurrencyLimiter
  concurrency?: number
}

export async function collectFolderFileUris(
  folderUri: vscode.Uri,
  workspaceFolder: vscode.WorkspaceFolder | undefined,
  onFileFound?: (totalFound: number, fileUri: vscode.Uri) => void,
  token?: vscode.CancellationToken,
  counter: { count: number } = { count: 0 },
  options?: CollectFolderOptions
): Promise<vscode.Uri[]> {
  if (token?.isCancellationRequested) {
    return []
  }

  const isWorkspaceRoot =
    workspaceFolder !== undefined && normalizePathKey(folderUri.fsPath) === normalizePathKey(workspaceFolder.uri.fsPath)
  if (!isWorkspaceRoot && (await isSymbolicLinkUri(folderUri))) {
    return []
  }

  if (token?.isCancellationRequested) {
    return []
  }

  const scopeCache = options?.scopeCache
  const limiter =
    options?.limiter ?? createConcurrencyLimiter(options?.concurrency ?? DEFAULT_DIRECTORY_READ_CONCURRENCY)
  const scopes: ScopedIgnore[] = []

  if (workspaceFolder) {
    const relToRoot = getRelativeSubpath(workspaceFolder.uri.fsPath, folderUri.fsPath)
    const ancestorUris: vscode.Uri[] = []
    if (relToRoot) {
      const parts = relToRoot.split('/').filter(Boolean)
      let currentUri = workspaceFolder.uri
      // 收集严格父级目录，不含目标目录自身
      for (let i = 0; i < parts.length - 1; i++) {
        currentUri = vscode.Uri.joinPath(currentUri, parts[i])
        ancestorUris.push(currentUri)
      }
    }

    // 并行加载工作区根目录与所有严格父级目录的 .gitignore，再严格按由外到内顺序组装
    const loadedScopes = await Promise.all([
      getCachedGitIgnoreScope(workspaceFolder.uri, true, scopeCache),
      ...ancestorUris.map((ancestorUri) => getCachedGitIgnoreScope(ancestorUri, false, scopeCache))
    ])

    if (token?.isCancellationRequested) {
      return []
    }

    for (const scope of loadedScopes) {
      if (scope) {
        scopes.push(scope)
      }
    }

    if (relToRoot) {
      // 若用户显式选中了被父级规则或默认规则忽略的目录（如 .vscode、dist），以该目录自身为根应用忽略规则
      if (isIgnoredByScopes(folderUri.fsPath, true, scopes)) {
        const selfScope = await getCachedGitIgnoreScope(folderUri, true, scopeCache)
        if (token?.isCancellationRequested) {
          return []
        }
        return getAllFileUris(
          folderUri,
          selfScope ? [selfScope] : [],
          new Set<string>(),
          onFileFound,
          token,
          counter,
          limiter,
          scopeCache
        )
      }
    }
  } else {
    const localScope = await getCachedGitIgnoreScope(folderUri, true, scopeCache)
    if (token?.isCancellationRequested) {
      return []
    }
    if (localScope) {
      scopes.push(localScope)
    }
  }

  return getAllFileUris(folderUri, scopes, new Set<string>(), onFileFound, token, counter, limiter, scopeCache)
}
