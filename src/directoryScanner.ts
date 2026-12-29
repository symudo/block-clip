import * as fs from 'node:fs/promises'
import { isSensitiveFile, normalizePathKey } from './formatter'
import { isIgnoredByScopes, type ScopedIgnore } from './ignoreUtils'

export const DEFAULT_SCAN_CONCURRENCY = 8

export interface ConcurrencyLimiter {
  run<T>(task: () => Promise<T>): Promise<T>
}

export function createConcurrencyLimiter(maxConcurrency: number = DEFAULT_SCAN_CONCURRENCY): ConcurrencyLimiter {
  const limit =
    Number.isFinite(maxConcurrency) && maxConcurrency >= 1 ? Math.floor(maxConcurrency) : DEFAULT_SCAN_CONCURRENCY
  let active = 0
  const queue: Array<() => void> = []

  const dequeue = (): void => {
    while (active < limit && queue.length > 0) {
      const next = queue.shift()
      next?.()
    }
  }

  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const execute = (): void => {
          active++
          let promise: Promise<T>
          try {
            promise = task()
          } catch (error) {
            active--
            dequeue()
            reject(error)
            return
          }
          promise.then(
            (value) => {
              active--
              dequeue()
              resolve(value)
            },
            (error) => {
              active--
              dequeue()
              reject(error)
            }
          )
        }

        if (active < limit) {
          execute()
        } else {
          queue.push(execute)
        }
      })
    }
  }
}

export interface DirectoryEntry {
  name: string
  isDirectory: boolean
  isFile: boolean
}

export interface DirectoryScannerFs<T> {
  getFsPath: (uri: T) => string
  joinPath: (dir: T, name: string) => T
  readDirectory: (dir: T) => Promise<DirectoryEntry[]>
  loadIgnoreScope: (dir: T) => Promise<ScopedIgnore | null>
  realpath?: (fsPath: string) => Promise<string>
}

export interface LoadAncestorIgnoreScopesOptions {
  limiter?: ConcurrencyLimiter
  concurrency?: number
  isCancelled?: () => boolean
}

/**
 * 并发加载严格父级目录的 `.gitignore` 作用域，保持由外到内的作用域顺序。
 * 若中途取消则返回 null。
 */
export async function loadAncestorIgnoreScopes<T>(
  ancestorDirs: readonly T[],
  loadScope: (dir: T) => Promise<ScopedIgnore | null>,
  options: LoadAncestorIgnoreScopesOptions = {}
): Promise<ScopedIgnore[] | null> {
  const { isCancelled } = options
  if (isCancelled?.()) {
    return null
  }
  if (ancestorDirs.length === 0) {
    return []
  }

  const limiter = options.limiter ?? createConcurrencyLimiter(options.concurrency ?? DEFAULT_SCAN_CONCURRENCY)
  const loaded = await Promise.all(
    ancestorDirs.map((dir) =>
      limiter.run(async () => {
        if (isCancelled?.()) {
          return null
        }
        try {
          return await loadScope(dir)
        } catch {
          return null
        }
      })
    )
  )

  if (isCancelled?.()) {
    return null
  }

  const scopes: ScopedIgnore[] = []
  for (const scope of loaded) {
    if (scope) {
      scopes.push(scope)
    }
  }
  return scopes
}

export interface ScanDirectoryTreeOptions<T> {
  rootDir: T
  initialScopes: ScopedIgnore[]
  fs: DirectoryScannerFs<T>
  visitedRealDirs?: Set<string>
  limiter?: ConcurrencyLimiter
  concurrency?: number
  isCancelled?: () => boolean
  onFileFound?: (totalFound: number, fileUri: T) => void
  counter?: { count: number }
  isCaseInsensitive?: boolean
}

/**
 * 带共享并发上限与按需 `.gitignore` 加载的目录树扫描器：
 * - 先调用 `readDirectory`，仅在目录项包含 `.gitignore` 文件且尚未加载该目录作用域时才读取 `.gitignore`
 * - 并发上限仅作用于叶子级文件系统操作，在调度子目录前释放槽位，避免深层目录递归死锁
 * - 按原始目录项槽位回填并展平结果，确保输出文件顺序与串行扫描完全一致
 */
export async function scanDirectoryTree<T>(options: ScanDirectoryTreeOptions<T>): Promise<T[]> {
  const {
    rootDir,
    initialScopes,
    fs: fsOps,
    isCancelled,
    onFileFound,
    isCaseInsensitive,
    visitedRealDirs = new Set<string>(),
    counter = { count: 0 }
  } = options
  const limiter = options.limiter ?? createConcurrencyLimiter(options.concurrency ?? DEFAULT_SCAN_CONCURRENCY)
  const resolveRealpath = fsOps.realpath ?? ((p: string) => fs.realpath(p))

  const scanDir = async (directoryUri: T, scopes: ScopedIgnore[]): Promise<T[]> => {
    if (isCancelled?.()) {
      return []
    }

    const dirData = await limiter.run(async () => {
      if (isCancelled?.()) {
        return null
      }

      const dirFsPath = fsOps.getFsPath(directoryUri)
      let realDirKey: string
      try {
        realDirKey = normalizePathKey(await resolveRealpath(dirFsPath), isCaseInsensitive)
      } catch {
        realDirKey = normalizePathKey(dirFsPath, isCaseInsensitive)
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
        entries = await fsOps.readDirectory(directoryUri)
      } catch {
        return null
      }

      if (isCancelled?.()) {
        return null
      }

      let activeScopes = scopes
      const dirKey = normalizePathKey(dirFsPath, isCaseInsensitive)
      const hasScopeForDir = scopes.some((s) => normalizePathKey(s.baseDir, isCaseInsensitive) === dirKey)
      const hasGitIgnoreFile = entries.some((entry) => entry.name === '.gitignore' && entry.isFile)

      if (!hasScopeForDir && hasGitIgnoreFile) {
        let localScope: ScopedIgnore | null = null
        try {
          localScope = await fsOps.loadIgnoreScope(directoryUri)
        } catch {
          localScope = null
        }
        if (isCancelled?.()) {
          return null
        }
        if (localScope) {
          activeScopes = [...scopes, localScope]
        }
      }

      return { entries, activeScopes }
    })

    if (!dirData || isCancelled?.()) {
      return []
    }

    const { entries, activeScopes } = dirData
    const slotResults: Array<T[] | undefined> = new Array(entries.length)
    const childTasks: Promise<void>[] = []

    for (let i = 0; i < entries.length; i++) {
      if (isCancelled?.()) {
        return []
      }

      const entry = entries[i]
      const entryUri = fsOps.joinPath(directoryUri, entry.name)
      const entryFsPath = fsOps.getFsPath(entryUri)

      if (isIgnoredByScopes(entryFsPath, entry.isDirectory, activeScopes)) {
        continue
      }

      if (entry.isDirectory) {
        const slotIndex = i
        childTasks.push(
          scanDir(entryUri, activeScopes).then((subFiles) => {
            slotResults[slotIndex] = subFiles
          })
        )
      } else if (entry.isFile) {
        if (isSensitiveFile(entryFsPath)) {
          continue
        }
        slotResults[i] = [entryUri]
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

    const allFiles: T[] = []
    for (const slot of slotResults) {
      if (!slot) {
        continue
      }
      for (const file of slot) {
        allFiles.push(file)
      }
    }

    return allFiles
  }

  return scanDir(rootDir, initialScopes)
}
