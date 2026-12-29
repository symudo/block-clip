import { createConcurrencyLimiter, DEFAULT_SCAN_CONCURRENCY } from './directoryScanner'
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
 * - 目录通过 collectDirectory 并发递归收集（支持实时发现回调与中途取消）
 * - 将实时进度上报与最终按选择顺序去重装配解耦，确保并发扫描时最终顺序与串行选择顺序完全一致
 */
export async function collectMixedTargets<T>(
  targets: readonly ResolvedTarget<T>[],
  options: CollectMixedTargetsOptions<T>
): Promise<CollectMixedTargetsResult<T>> {
  const { getPath, collectDirectory, isCancelled, onFileFound, isCaseInsensitive, concurrency } = options
  const discoveredKeys = new Set<string>()
  const slotResults: Array<T[] | undefined> = new Array(targets.length)

  const reportDiscovered = (file: T): void => {
    if (isCancelled?.()) {
      return
    }
    const key = normalizePathKey(getPath(file), isCaseInsensitive)
    if (!discoveredKeys.has(key)) {
      discoveredKeys.add(key)
      onFileFound?.(discoveredKeys.size)
    }
  }

  const dirLimiter = createConcurrencyLimiter(concurrency ?? DEFAULT_SCAN_CONCURRENCY)
  const dirTasks: Promise<void>[] = []

  for (let i = 0; i < targets.length; i++) {
    if (isCancelled?.()) {
      return { files: [], cancelled: true }
    }
    const target = targets[i]
    if (target.kind === 'file') {
      reportDiscovered(target.item)
      slotResults[i] = [target.item]
    } else if (target.kind === 'directory') {
      const slotIndex = i
      dirTasks.push(
        dirLimiter.run(async () => {
          if (isCancelled?.()) {
            return
          }
          const dirFiles = await collectDirectory(target.item, reportDiscovered)
          if (isCancelled?.()) {
            return
          }
          for (const file of dirFiles) {
            reportDiscovered(file)
          }
          slotResults[slotIndex] = dirFiles
        })
      )
    }
  }

  if (dirTasks.length > 0) {
    await Promise.all(dirTasks)
  }

  if (isCancelled?.()) {
    return { files: [], cancelled: true }
  }

  const seen = new Set<string>()
  const files: T[] = []
  for (const slot of slotResults) {
    if (!slot) {
      continue
    }
    for (const file of slot) {
      const key = normalizePathKey(getPath(file), isCaseInsensitive)
      if (!seen.has(key)) {
        seen.add(key)
        files.push(file)
      }
    }
  }

  return { files, cancelled: false }
}
