import * as fs from 'node:fs/promises'
import {
  assembleFormattedDocument,
  BLOCK_SEPARATOR,
  DEFAULT_INCLUDE_DIRECTORY_TREE,
  DEFAULT_OUTPUT_FORMAT,
  type DirectoryTreeMode,
  type ExportEntry,
  formatEntry,
  getDirectoryTreeOverhead,
  getDocumentWrapperOverhead,
  getItemSeparator,
  isBinaryBuffer,
  type OutputFormat,
  sanitizeForClipboard,
  shouldIncludeDirectoryTree
} from './formatter'

export const BINARY_HEADER_SAMPLE_SIZE = 8192
export const LARGE_FILE_HEADER_PROBE_THRESHOLD = 1024 * 1024
export const DEFAULT_FILE_READ_CONCURRENCY = 16

export type SharedFileReadResult =
  | { status: 'ok'; content: string; languageId?: string }
  | { status: 'binary' }
  | { status: 'missing' }
  | { status: 'too_large' }

export interface OpenDocumentSnapshot {
  text: string
  languageId?: string
}

export interface FileReadAdapter<TFile> {
  isUntitled: (file: TFile) => boolean
  isLocalFile: (file: TFile) => boolean
  getFsPath: (file: TFile) => string
  findOpenDocument: (file: TFile) => OpenDocumentSnapshot | undefined
  statSize: (file: TFile) => Promise<number>
  readFileBytes: (file: TFile) => Promise<Uint8Array>
  isHeaderBinary?: (file: TFile, sampleSize: number) => Promise<boolean>
}

export type ItemResolution =
  | { status: 'block'; block: string }
  | { status: 'entry'; entry: ExportEntry }
  | { status: 'missing' }
  | { status: 'too_large' }

export interface ProcessItemsResult {
  content: string
  processedCount: number
  stoppedEarly: boolean
  skippedMissingCount: number
  firstProcessedPath?: string
  cancelled: boolean
}

export interface ProcessItemsOptions<T> {
  maxLength: number
  concurrency?: number
  outputFormat?: OutputFormat
  includeDirectoryTree?: DirectoryTreeMode
  isFolderCopy?: boolean
  isCancelled?: () => boolean
  onProgress?: (processed: number, total: number, item: T) => void
  getFirstProcessedPath: (item: T) => string
  canResolveSync?: (item: T) => boolean
  resolveSync?: (item: T, remainingBudget: number) => ItemResolution | undefined
  readAsync: (item: T, remainingBudget: number) => Promise<ItemResolution>
}

/**
 * 仅打开本地文件读取前 sampleSize（默认 8KB）字节并探测是否包含 NUL 空字节。
 */
export async function isLocalFileHeaderBinary(
  fsPath: string,
  sampleSize: number = BINARY_HEADER_SAMPLE_SIZE
): Promise<boolean> {
  let handle: fs.FileHandle | undefined
  try {
    handle = await fs.open(fsPath, 'r')
    const buffer = Buffer.alloc(sampleSize)
    const { bytesRead } = await handle.read(buffer, 0, sampleSize, 0)
    return isBinaryBuffer(buffer.subarray(0, bytesRead), sampleSize)
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * 共享文件读取器（与 IntelliJ 端 readFileContentSafely 规则对齐）：
 * 1. 优先同步读取内存中已打开文档，避免不必要磁盘 I/O。
 * 2. 仅当 stat.size > remainingBudget 或 stat.size > 1 MiB 时才执行前 8KB 头探测，
 *    避免对常规源码文件重复打开两次。
 * 3. 当 stat.size > remainingBudget 时，若前 8KB 含 NUL 则返回 binary，否则直接返回 too_large 而不全量读盘。
 * 4. 其余常规文件仅执行一次 readFile + 一次 isBinaryBuffer 检查。
 */
export async function readFileWithBudget<TFile>(
  file: TFile,
  remainingBudget: number,
  adapter: FileReadAdapter<TFile>
): Promise<SharedFileReadResult> {
  const openDoc = adapter.findOpenDocument(file)
  if (openDoc) {
    if (openDoc.text.length > remainingBudget) {
      return { status: 'too_large' }
    }
    return { status: 'ok', content: openDoc.text, languageId: openDoc.languageId }
  }

  if (adapter.isUntitled(file)) {
    return { status: 'missing' }
  }

  const probeHeaderBinary = async (): Promise<boolean> => {
    if (!adapter.isLocalFile(file)) {
      return false
    }
    if (adapter.isHeaderBinary) {
      return adapter.isHeaderBinary(file, BINARY_HEADER_SAMPLE_SIZE)
    }
    return isLocalFileHeaderBinary(adapter.getFsPath(file), BINARY_HEADER_SAMPLE_SIZE)
  }

  try {
    const size = await adapter.statSize(file)
    if (size > remainingBudget) {
      return (await probeHeaderBinary()) ? { status: 'binary' } : { status: 'too_large' }
    }
    if (size > LARGE_FILE_HEADER_PROBE_THRESHOLD && (await probeHeaderBinary())) {
      return { status: 'binary' }
    }

    const bytes = await adapter.readFileBytes(file)
    if (isBinaryBuffer(bytes)) {
      return { status: 'binary' }
    }

    const content = (
      Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    ).toString('utf8')
    if (content.length > remainingBudget) {
      return { status: 'too_large' }
    }
    return { status: 'ok', content }
  } catch {
    return { status: 'missing' }
  }
}

function resolveConcurrency(concurrency?: number): number {
  if (concurrency === undefined || !Number.isFinite(concurrency)) {
    return DEFAULT_FILE_READ_CONCURRENCY
  }
  return Math.max(1, Math.floor(concurrency))
}

function estimatePathTreeUpperBound(relativePath: string): number {
  const segCount = relativePath.split(/[\\/]/).filter((s) => s.length > 0 && s !== '.').length
  if (segCount === 0) {
    return 0
  }
  return segCount * (4 * segCount + 12) + relativePath.length * 6
}

/**
 * 有界并发滑动窗口处理器：
 * - 最多预取 concurrency 个需要异步读盘的条目，控制内存与文件句柄占用；
 * - 严格按原始下标顺序提交结果、报告进度、计算格式包装、目录树与分隔符的 maxLength 预算；
 * - 一旦遇到 too_large、预算耗尽或取消，立即停止调度新的读取任务。
 */
export async function processItemsWithBoundedConcurrency<T>(
  items: readonly T[],
  options: ProcessItemsOptions<T>
): Promise<ProcessItemsResult> {
  const {
    maxLength,
    concurrency,
    outputFormat = DEFAULT_OUTPUT_FORMAT,
    includeDirectoryTree = DEFAULT_INCLUDE_DIRECTORY_TREE,
    isFolderCopy = false,
    isCancelled,
    onProgress,
    getFirstProcessedPath,
    canResolveSync,
    resolveSync,
    readAsync
  } = options

  const maxConcurrency = resolveConcurrency(concurrency)
  const isUnlimited = maxLength >= Number.MAX_SAFE_INTEGER
  const wrapperOverhead = getDocumentWrapperOverhead(outputFormat)
  const itemSeparatorLength = getItemSeparator(outputFormat).length
  const total = items.length
  const formattedBlocks: string[] = []
  const acceptedPaths: string[] = []
  let usedEntryMode = false
  let currentBodyLength = 0
  let currentTreeOverhead = 0
  let cumulativeTreeUpperBound = 128
  let stoppedEarly = false
  let skippedMissingCount = 0
  let firstProcessedPath: string | undefined

  let nextToSchedule = 0
  const inFlight = new Map<number, Promise<ItemResolution>>()

  const cancelledResult = (): ProcessItemsResult => ({
    content: '',
    processedCount: 0,
    stoppedEarly: false,
    skippedMissingCount,
    cancelled: true
  })

  const computeRemainingBudget = (): number => {
    if (isUnlimited) {
      return Number.MAX_SAFE_INTEGER
    }
    const sep = formattedBlocks.length > 0 ? itemSeparatorLength : 0
    return maxLength - wrapperOverhead - currentBodyLength - sep - currentTreeOverhead
  }

  const fillWindow = (commitIndex: number): void => {
    if (isCancelled?.()) {
      return
    }
    const budget = computeRemainingBudget()
    if (budget <= 0) {
      return
    }
    if (nextToSchedule < commitIndex) {
      nextToSchedule = commitIndex
    }
    while (nextToSchedule < total && inFlight.size < maxConcurrency && nextToSchedule - commitIndex < maxConcurrency) {
      if (isCancelled?.()) {
        return
      }
      const idx = nextToSchedule++
      const item = items[idx]
      if (canResolveSync?.(item)) {
        continue
      }
      let promise: Promise<ItemResolution>
      try {
        promise = Promise.resolve(readAsync(item, budget))
      } catch (err) {
        promise = Promise.reject(err)
      }
      // 提前挂载错误处理，防止因取消或提前截断放弃窗口内未消费的 Promise 时触发 UnhandledPromiseRejection
      promise.catch(() => {})
      inFlight.set(idx, promise)
    }
  }

  for (let i = 0; i < total; i++) {
    if (isCancelled?.()) {
      return cancelledResult()
    }

    const item = items[i]
    onProgress?.(i + 1, total, item)

    const separatorLength = formattedBlocks.length > 0 ? itemSeparatorLength : 0
    const remaining = computeRemainingBudget()
    if (remaining <= 0) {
      stoppedEarly = true
      break
    }

    let resolution: ItemResolution | undefined
    const scheduledPromise = inFlight.get(i)
    if (scheduledPromise) {
      inFlight.delete(i)
      resolution = await scheduledPromise
      if (isCancelled?.()) {
        return cancelledResult()
      }
    } else if (resolveSync) {
      resolution = resolveSync(item, remaining)
      if (resolution === undefined) {
        fillWindow(i)
        const pending = inFlight.get(i)
        if (pending) {
          inFlight.delete(i)
          resolution = await pending
        } else {
          resolution = await readAsync(item, remaining)
        }
        if (isCancelled?.()) {
          return cancelledResult()
        }
      }
    } else {
      fillWindow(i)
      const pending = inFlight.get(i)
      if (pending) {
        inFlight.delete(i)
        resolution = await pending
      } else {
        resolution = await readAsync(item, remaining)
      }
      if (isCancelled?.()) {
        return cancelledResult()
      }
    }

    if (resolution.status === 'missing') {
      skippedMissingCount++
      if (inFlight.size > 0) {
        fillWindow(i + 1)
      }
      continue
    }
    if (resolution.status === 'too_large') {
      stoppedEarly = true
      break
    }

    if (resolution.status === 'entry') {
      usedEntryMode = true
      const formattedBlock = formatEntry(resolution.entry, outputFormat)
      const nextBodyLength = currentBodyLength + separatorLength + formattedBlock.length
      const nextCount = formattedBlocks.length + 1
      const willIncludeTree = shouldIncludeDirectoryTree(includeDirectoryTree, nextCount, isFolderCopy)
      const nextTreeUpperBound = cumulativeTreeUpperBound + estimatePathTreeUpperBound(resolution.entry.relativePath)

      if (!isUnlimited) {
        if (wrapperOverhead + nextBodyLength > maxLength) {
          stoppedEarly = true
          break
        }
        if (willIncludeTree) {
          if (wrapperOverhead + nextBodyLength + nextTreeUpperBound > maxLength) {
            const candidatePaths = [...acceptedPaths, resolution.entry.relativePath]
            const exactTreeOverhead = getDirectoryTreeOverhead(candidatePaths, outputFormat)
            if (wrapperOverhead + nextBodyLength + exactTreeOverhead > maxLength) {
              stoppedEarly = true
              break
            }
            currentTreeOverhead = exactTreeOverhead
          }
        }
      }

      if (!firstProcessedPath) {
        firstProcessedPath = getFirstProcessedPath(item)
      }
      formattedBlocks.push(formattedBlock)
      acceptedPaths.push(resolution.entry.relativePath)
      currentBodyLength = nextBodyLength
      cumulativeTreeUpperBound = nextTreeUpperBound
    } else {
      if (!isUnlimited && resolution.block.length > remaining) {
        stoppedEarly = true
        break
      }

      if (!firstProcessedPath) {
        firstProcessedPath = getFirstProcessedPath(item)
      }
      formattedBlocks.push(resolution.block)
      currentBodyLength += separatorLength + resolution.block.length
    }

    if (inFlight.size > 0) {
      fillWindow(i + 1)
    }
  }

  const finalContent = usedEntryMode
    ? assembleFormattedDocument(formattedBlocks, acceptedPaths, {
        outputFormat,
        includeDirectoryTree,
        isFolderCopy
      })
    : sanitizeForClipboard(formattedBlocks.join(BLOCK_SEPARATOR))
  return {
    content: finalContent,
    processedCount: formattedBlocks.length,
    stoppedEarly,
    skippedMissingCount,
    firstProcessedPath,
    cancelled: false
  }
}
