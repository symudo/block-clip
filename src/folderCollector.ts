import { isSensitiveFile, normalizePathKey } from './formatter'
import { getRelativeSubpath, isIgnoredByScopes, type ScopedIgnore } from './ignoreUtils'

export const DEFAULT_DIR_TRAVERSAL_CONCURRENCY = 16

export type ScopeCache = Map<string, Promise<ScopedIgnore | null>>

export interface ConcurrencyLimiter {
  run<T>(fn: () => Promise<T>): Promise<T>
}

export interface DirectoryEntry {
  name: string
  isDirectory: boolean
  isFile: boolean
  isSymbolicLink: boolean
}

export interface DirectoryTraversalAdapter<TUri> {
  getFsPath: (uri: TUri) => string
  joinPath: (base: TUri, ...segments: string[]) => TUri
  realpath: (fsPath: string) => Promise<string>
  readDirectory: (dirUri: TUri) => Promise<DirectoryEntry[]>
  readGitIgnoreScope: (dirUri: TUri, includeDefaults: boolean) => Promise<ScopedIgnore | null>
  isSymbolicLink: (uri: TUri) => Promise<boolean>
}

export interface CollectFolderFilesOptions<TUri> {
  folderUri: TUri
  workspaceRootUri?: TUri
  adapter: DirectoryTraversalAdapter<TUri>
  scopeCache?: ScopeCache
  limiter?: ConcurrencyLimiter
  concurrency?: number
  onFileFound?: (totalFound: number, fileUri: TUri) => void
  isCancelled?: () => boolean
  counter?: { count: number }
}

export interface TraverseDirectoryOptions<TUri> {
  directoryUri: TUri
  scopes: ScopedIgnore[]
  visitedRealDirs: Set<string>
  adapter: DirectoryTraversalAdapter<TUri>
  scopeCache: ScopeCache
  limiter: ConcurrencyLimiter
  onFileFound?: (totalFound: number, fileUri: TUri) => void
  isCancelled?: () => boolean
  counter?: { count: number }
}

function resolveConcurrency(concurrency?: number): number {
  if (concurrency === undefined || !Number.isFinite(concurrency)) {
    return DEFAULT_DIR_TRAVERSAL_CONCURRENCY
  }
  return Math.max(1, Math.floor(concurrency))
}

/**
 * 轻量级有界并发控制器（FIFO 信号量）。
 * 仅用于包裹单层目录的叶子 I/O（realpath / readDirectory / readFile），在递归等待子目录前释放槽位，避免死锁。
 */
export function createConcurrencyLimiter(
  maxConcurrency: number = DEFAULT_DIR_TRAVERSAL_CONCURRENCY
): ConcurrencyLimiter {
  const limit = resolveConcurrency(maxConcurrency)
  let active = 0
  const queue: Array<() => void> = []

  const release = (): void => {
    active--
    const next = queue.shift()
    if (next) {
      next()
    }
  }

  return {
    async run<T>(fn: () => Promise<T>): Promise<T> {
      if (active >= limit) {
        await new Promise<void>((resolve) => {
          queue.push(resolve)
        })
      }
      active++
      try {
        return await fn()
      } finally {
        release()
      }
    }
  }
}

export function createScopeCache(): ScopeCache {
  return new Map<string, Promise<ScopedIgnore | null>>()
}

/**
 * 按目录路径与 includeDefaults 模式缓存 .gitignore 作用域读取 Promise，
 * 避免多文件夹选择或并发遍历时对同一祖先目录重复发起文件系统/IPC 往返。
 */
export function getCachedGitIgnoreScope<TUri>(
  cache: ScopeCache,
  dirUri: TUri,
  includeDefaults: boolean,
  getFsPath: (uri: TUri) => string,
  loader: (dirUri: TUri, includeDefaults: boolean) => Promise<ScopedIgnore | null>
): Promise<ScopedIgnore | null> {
  const key = `${includeDefaults ? 'root' : 'dir'}:${normalizePathKey(getFsPath(dirUri))}`
  const existing = cache.get(key)
  if (existing) {
    return existing
  }
  const promise = loader(dirUri, includeDefaults).catch((err) => {
    cache.delete(key)
    throw err
  })
  cache.set(key, promise)
  return promise
}

/**
 * 有界并发递归遍历目录并严格保持条目原始顺序：
 * - 仅在当前目录的叶子 I/O 阶段持有并发槽位，释放后再并发调度子目录，杜绝递归死锁；
 * - 仅当目录条目中实际存在 `.gitignore` 且当前作用域链未包含该目录时才发起读取，省去大量无谓 IPC；
 * - 通过 `visitedRealDirs` 在单线程事件循环中原子去重，防止目录循环。
 */
export async function traverseDirectoryParallel<TUri>(options: TraverseDirectoryOptions<TUri>): Promise<TUri[]> {
  const {
    directoryUri,
    scopes,
    visitedRealDirs,
    adapter,
    scopeCache,
    limiter,
    onFileFound,
    isCancelled,
    counter = { count: 0 }
  } = options

  if (isCancelled?.()) {
    return []
  }

  const dirFsPath = adapter.getFsPath(directoryUri)

  const dirReadResult = await limiter.run(
    async (): Promise<{
      entries: DirectoryEntry[]
      activeScopes: ScopedIgnore[]
    } | null> => {
      if (isCancelled?.()) {
        return null
      }

      let realDirKey: string
      try {
        realDirKey = normalizePathKey(await adapter.realpath(dirFsPath))
      } catch {
        realDirKey = normalizePathKey(dirFsPath)
      }

      if (isCancelled?.()) {
        return null
      }

      if (visitedRealDirs.has(realDirKey)) {
        return null
      }
      visitedRealDirs.add(realDirKey)

      let entries: DirectoryEntry[]
      try {
        entries = await adapter.readDirectory(directoryUri)
      } catch {
        return null
      }

      if (isCancelled?.()) {
        return null
      }

      let activeScopes = scopes
      const dirKey = normalizePathKey(dirFsPath)
      const hasLocalGitIgnore = entries.some((entry) => entry.name === '.gitignore' && !entry.isDirectory)
      if (hasLocalGitIgnore && !scopes.some((s) => normalizePathKey(s.baseDir) === dirKey)) {
        const localScope = await getCachedGitIgnoreScope(
          scopeCache,
          directoryUri,
          false,
          adapter.getFsPath,
          adapter.readGitIgnoreScope
        )
        if (isCancelled?.()) {
          return null
        }
        if (localScope) {
          activeScopes = [...scopes, localScope]
        }
      }

      return { entries, activeScopes }
    }
  )

  if (!dirReadResult || isCancelled?.()) {
    return []
  }

  const { entries, activeScopes } = dirReadResult
  type OrderedSlot = { kind: 'file'; uri: TUri } | { kind: 'dir'; files: TUri[] }
  const orderedSlots: Array<OrderedSlot | undefined> = new Array(entries.length)
  const childTasks: Promise<void>[] = []

  for (let i = 0; i < entries.length; i++) {
    if (isCancelled?.()) {
      return []
    }

    const entry = entries[i]
    if (entry.isSymbolicLink) {
      continue
    }

    const entryUri = adapter.joinPath(directoryUri, entry.name)
    const entryFsPath = adapter.getFsPath(entryUri)

    if (isIgnoredByScopes(entryFsPath, entry.isDirectory, activeScopes)) {
      continue
    }

    if (entry.isDirectory) {
      const slotIndex = i
      const task = traverseDirectoryParallel({
        directoryUri: entryUri,
        scopes: activeScopes,
        visitedRealDirs,
        adapter,
        scopeCache,
        limiter,
        onFileFound,
        isCancelled,
        counter
      }).then((subFiles) => {
        orderedSlots[slotIndex] = { kind: 'dir', files: subFiles }
      })
      childTasks.push(task)
    } else if (entry.isFile) {
      if (isSensitiveFile(entryFsPath)) {
        continue
      }
      orderedSlots[i] = { kind: 'file', uri: entryUri }
      counter.count++
      onFileFound?.(counter.count, entryUri)
    }
  }

  if (childTasks.length > 0) {
    await Promise.all(childTasks)
  }

  if (isCancelled?.()) {
    return []
  }

  const allFiles: TUri[] = []
  for (let i = 0; i < orderedSlots.length; i++) {
    const slot = orderedSlots[i]
    if (!slot) {
      continue
    }
    if (slot.kind === 'dir') {
      for (const file of slot.files) {
        allFiles.push(file)
      }
    } else {
      allFiles.push(slot.uri)
    }
  }

  return allFiles
}

/**
 * 收集单个文件夹下的所有有效文件：
 * - 并行加载工作区根作用域与所有严格父级目录的 `.gitignore` 并写入共享缓存，消除 O(D) 串行往返；
 * - 显式选中被父级/默认规则忽略的目录时，以该目录自身为根应用忽略规则；
 * - 使用有界并发递归遍历子目录并保持结果顺序确定。
 */
export async function collectFolderFiles<TUri>(options: CollectFolderFilesOptions<TUri>): Promise<TUri[]> {
  const {
    folderUri,
    workspaceRootUri,
    adapter,
    scopeCache = createScopeCache(),
    limiter = createConcurrencyLimiter(options.concurrency),
    onFileFound,
    isCancelled,
    counter = { count: 0 }
  } = options

  if (isCancelled?.()) {
    return []
  }

  const folderFsPath = adapter.getFsPath(folderUri)
  const workspaceRootFsPath = workspaceRootUri !== undefined ? adapter.getFsPath(workspaceRootUri) : undefined
  const isWorkspaceRoot =
    workspaceRootFsPath !== undefined && normalizePathKey(folderFsPath) === normalizePathKey(workspaceRootFsPath)

  if (!isWorkspaceRoot && (await adapter.isSymbolicLink(folderUri))) {
    return []
  }

  if (isCancelled?.()) {
    return []
  }

  const loadScope = (dirUri: TUri, includeDefaults: boolean): Promise<ScopedIgnore | null> =>
    getCachedGitIgnoreScope(scopeCache, dirUri, includeDefaults, adapter.getFsPath, adapter.readGitIgnoreScope)

  const scopes: ScopedIgnore[] = []

  if (workspaceRootUri !== undefined && workspaceRootFsPath !== undefined) {
    const relToRoot = getRelativeSubpath(workspaceRootFsPath, folderFsPath)
    const ancestorUris: TUri[] = []

    if (relToRoot) {
      const parts = relToRoot.split('/').filter(Boolean)
      let currentUri: TUri = workspaceRootUri
      // 仅构建严格父级目录列表，不含目标目录自身（目标目录的 .gitignore 在 traverse 中按需加载）
      for (let i = 0; i < parts.length - 1; i++) {
        currentUri = adapter.joinPath(currentUri, parts[i])
        ancestorUris.push(currentUri)
      }
    }

    // 并行加载工作区根规则与全部严格父级目录的 .gitignore（通过 scopeCache 跨多目录选择去重）
    const [rootScope, ...ancestorScopes] = await Promise.all([
      loadScope(workspaceRootUri, true),
      ...ancestorUris.map((uri) => loadScope(uri, false))
    ])

    if (isCancelled?.()) {
      return []
    }

    if (rootScope) {
      scopes.push(rootScope)
    }
    for (const midScope of ancestorScopes) {
      if (midScope) {
        scopes.push(midScope)
      }
    }

    // 若用户显式选中了被父级规则或默认规则忽略的目录（如 .vscode、dist），以该目录自身为根应用忽略规则
    if (relToRoot && isIgnoredByScopes(folderFsPath, true, scopes)) {
      const selfScope = await loadScope(folderUri, true)
      if (isCancelled?.()) {
        return []
      }
      return traverseDirectoryParallel({
        directoryUri: folderUri,
        scopes: selfScope ? [selfScope] : [],
        visitedRealDirs: new Set<string>(),
        adapter,
        scopeCache,
        limiter,
        onFileFound,
        isCancelled,
        counter
      })
    }
  } else {
    const localScope = await loadScope(folderUri, true)
    if (isCancelled?.()) {
      return []
    }
    if (localScope) {
      scopes.push(localScope)
    }
  }

  return traverseDirectoryParallel({
    directoryUri: folderUri,
    scopes,
    visitedRealDirs: new Set<string>(),
    adapter,
    scopeCache,
    limiter,
    onFileFound,
    isCancelled,
    counter
  })
}
