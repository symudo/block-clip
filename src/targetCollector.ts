import { normalizePathKey } from './formatter'

export type TargetKind = 'file' | 'directory' | 'unknown'

export interface ResolvedTarget<T> {
  item: T
  kind: TargetKind
}

export interface CollectMixedTargetsOptions<T> {
  getPath: (item: T) => string
  collectDirectory: (dir: T, onDiscoverFile?: (file: T) => void) => Promise<T[]>
  isCancelled?: () => boolean
  onFileFound?: (uniqueCount: number) => void
  isCaseInsensitive?: boolean
  concurrency?: number
}

export interface CollectMixedTargetsResult<T> {
  files: T[]
  cancelled: boolean
}

function resolveTargetConcurrency(concurrency?: number): number {
  if (concurrency === undefined || !Number.isFinite(concurrency)) {
    return 1
  }
  return Math.max(1, Math.floor(concurrency))
}

/**
 * 按归一化路径键保序去重（首次出现优先），兼容 Windows 盘符大小写与斜杠差异。
 */
export function deduplicateByPath<T>(
  items: Iterable<T>,
  getPath: (item: T) => string,
  isCaseInsensitive?: boolean
): T[] {
  const seen = new Set<string>()
  const unique: T[] = []
  for (const item of items) {
    const key = normalizePathKey(getPath(item), isCaseInsensitive)
    if (!seen.has(key)) {
      seen.add(key)
      unique.push(item)
    }
  }
  return unique
}

/**
 * 收集并保序去重混合目标列表（普通文件 + 目录）：
 * - 普通文件直接保留（不受目录级忽略/敏感规则过滤）
 * - 目录通过 collectDirectory 递归收集（支持实时发现回调、有界并发预取与中途取消）
 * - 按 normalizePathKey 全程去重，严格按原始目标顺序提交结果并报告去重计数，
 *   避免同时选中父子目录或目录及其内部文件时重复复制或顺序漂移
 */
export async function collectMixedTargets<T>(
  targets: readonly ResolvedTarget<T>[],
  options: CollectMixedTargetsOptions<T>
): Promise<CollectMixedTargetsResult<T>> {
  const { getPath, collectDirectory, isCancelled, onFileFound, isCaseInsensitive, concurrency } = options
  const maxConcurrency = resolveTargetConcurrency(concurrency)
  const committedSeen = new Set<string>()
  const reportedSeen = new Set<string>()
  const files: T[] = []
  let reportedCount = 0

  const reportUnique = (file: T): void => {
    const key = normalizePathKey(getPath(file), isCaseInsensitive)
    if (!reportedSeen.has(key)) {
      reportedSeen.add(key)
      reportedCount++
      onFileFound?.(reportedCount)
    }
  }

  const commitUnique = (file: T): void => {
    const key = normalizePathKey(getPath(file), isCaseInsensitive)
    if (!committedSeen.has(key)) {
      committedSeen.add(key)
      files.push(file)
      reportUnique(file)
    }
  }

  let currentCommitIndex = 0
  let nextToSchedule = 0
  const inFlight = new Map<number, Promise<T[]>>()

  const fillWindow = (fromIndex: number): void => {
    if (isCancelled?.()) {
      return
    }
    if (nextToSchedule < fromIndex) {
      nextToSchedule = fromIndex
    }
    while (nextToSchedule < targets.length && inFlight.size < maxConcurrency) {
      if (isCancelled?.()) {
        return
      }
      const idx = nextToSchedule++
      const target = targets[idx]
      if (target.kind !== 'directory') {
        continue
      }
      const onDiscover = onFileFound
        ? (file: T) => {
            if (idx === currentCommitIndex && !isCancelled?.()) {
              reportUnique(file)
            }
          }
        : undefined
      let promise: Promise<T[]>
      try {
        promise = Promise.resolve(collectDirectory(target.item, onDiscover))
      } catch (err) {
        promise = Promise.reject(err)
      }
      // 提前挂载错误处理，防止因取消放弃窗口内未消费的 Promise 时触发 UnhandledPromiseRejection
      promise.catch(() => {})
      inFlight.set(idx, promise)
    }
  }

  for (let i = 0; i < targets.length; i++) {
    currentCommitIndex = i
    if (isCancelled?.()) {
      return { files: [], cancelled: true }
    }
    const target = targets[i]
    if (target.kind === 'file') {
      commitUnique(target.item)
    } else if (target.kind === 'directory') {
      fillWindow(i)
      const pending = inFlight.get(i)
      let dirFiles: T[]
      if (pending) {
        inFlight.delete(i)
        dirFiles = await pending
      } else {
        dirFiles = await collectDirectory(
          target.item,
          onFileFound
            ? (file) => {
                if (!isCancelled?.()) {
                  reportUnique(file)
                }
              }
            : undefined
        )
      }
      if (isCancelled?.()) {
        return { files: [], cancelled: true }
      }
      for (const file of dirFiles) {
        commitUnique(file)
      }
      if (inFlight.size > 0) {
        fillWindow(i + 1)
      }
    }
  }

  if (isCancelled?.()) {
    return { files: [], cancelled: true }
  }

  return { files, cancelled: false }
}
