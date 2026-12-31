import { type ItemResolution, processItemsWithBoundedConcurrency } from './fileReader'
import { formatFileBlock, isBinaryFile, MAX_CONTENT_LENGTH, normalizePathKey } from './formatter'
import {
  DEFAULT_SECRET_SCAN_MODE,
  type SecretBatchSummary,
  type SecretScanMode,
  scanTextForSecrets
} from './secretScanner'

export interface StackEntry {
  id: string
  fsPath: string
  relativePath: string
  language: string
  isSnippet: boolean
  lineRange?: string
  snippetContent?: string
  previewText: string
  addedAt: number
}

export type FileReadResult =
  | { status: 'ok'; content: string }
  | { status: 'binary' }
  | { status: 'missing' }
  | { status: 'too_large' }

export interface FormatAllResult {
  content: string
  redactedContent?: string
  processedCount: number
  stoppedEarly: boolean
  skippedMissingCount: number
  skippedSecretCount: number
  secretSummary: SecretBatchSummary
  firstProcessedPath?: string
  cancelled?: boolean
}

export interface FormatAllOptions<T> {
  isCancelled?: () => boolean
  onProgress?: (processed: number, total: number, item: T) => void
  concurrency?: number
  secretScanMode?: SecretScanMode
}

export function resolveBlockWithSecretScan(
  relativePath: string,
  language: string,
  rawContent: string,
  secretScanMode: SecretScanMode,
  lineRange?: string,
  isCancelled?: () => boolean
): ItemResolution {
  if (secretScanMode === 'off') {
    return {
      status: 'block',
      block: formatFileBlock(relativePath, language, rawContent, lineRange)
    }
  }

  const scan = scanTextForSecrets(rawContent, isCancelled)
  if (!scan.hasSecrets) {
    return {
      status: 'block',
      block: formatFileBlock(relativePath, language, rawContent, lineRange)
    }
  }

  const findingPath = lineRange ? `${relativePath} (${lineRange})` : relativePath

  if (secretScanMode === 'skip') {
    return {
      status: 'skipped_secret',
      secretFinding: { path: findingPath, scan }
    }
  }

  if (secretScanMode === 'redact') {
    return {
      status: 'block',
      block: formatFileBlock(relativePath, language, scan.redactedText, lineRange),
      secretFinding: { path: findingPath, scan }
    }
  }

  // warn mode: keep raw block as primary content and store redacted block for Copy Redacted action
  return {
    status: 'block',
    block: formatFileBlock(relativePath, language, rawContent, lineRange),
    redactedBlock: formatFileBlock(relativePath, language, scan.redactedText, lineRange),
    secretFinding: { path: findingPath, scan }
  }
}

export class ClipStackStore<T extends StackEntry = StackEntry> {
  private items: T[] = []

  public addItem(item: T): void {
    if (!item.isSnippet) {
      const targetKey = normalizePathKey(item.fsPath)
      const existingIdx = this.items.findIndex((i) => !i.isSnippet && normalizePathKey(i.fsPath) === targetKey)
      if (existingIdx !== -1) {
        this.items[existingIdx] = item
        return
      }
    }
    this.items.push(item)
  }

  /**
   * 批量入栈（O(N) 索引去重），返回本次实际唯一添加/更新的条目数。
   */
  public addItems(newItems: T[]): number {
    if (newItems.length === 0) {
      return 0
    }
    const wholeFileIndexMap = new Map<string, number>()
    this.items.forEach((existing, idx) => {
      if (!existing.isSnippet) {
        wholeFileIndexMap.set(normalizePathKey(existing.fsPath), idx)
      }
    })

    const seenKeysInBatch = new Set<string>()
    let uniqueCount = 0

    for (const item of newItems) {
      if (!item.isSnippet) {
        const key = normalizePathKey(item.fsPath)
        const existingIdx = wholeFileIndexMap.get(key)
        if (existingIdx !== undefined) {
          this.items[existingIdx] = item
        } else {
          wholeFileIndexMap.set(key, this.items.length)
          this.items.push(item)
        }
        if (!seenKeysInBatch.has(key)) {
          seenKeysInBatch.add(key)
          uniqueCount++
        }
      } else {
        this.items.push(item)
        uniqueCount++
      }
    }
    return uniqueCount
  }

  public popItem(): T | undefined {
    return this.items.pop()
  }

  public removeById(id: string): boolean {
    const prevLength = this.items.length
    this.items = this.items.filter((i) => i.id !== id)
    return this.items.length < prevLength
  }

  public removeByPath(fsPath: string): number {
    const targetKey = normalizePathKey(fsPath)
    const prevLength = this.items.length
    this.items = this.items.filter((i) => normalizePathKey(i.fsPath) !== targetKey)
    return prevLength - this.items.length
  }

  public removeByDirectory(dirPath: string): number {
    const dirPrefix = `${normalizePathKey(dirPath).replace(/\/+$/, '')}/`
    const prevLength = this.items.length
    this.items = this.items.filter((i) => !normalizePathKey(i.fsPath).startsWith(dirPrefix))
    return prevLength - this.items.length
  }

  public clear(): void {
    this.items = []
  }

  public getItems(): T[] {
    return [...this.items]
  }

  public count(): number {
    return this.items.length
  }

  public async formatAll(
    readFileContent: (item: T, remainingBudget: number) => Promise<FileReadResult>,
    maxLength: number = MAX_CONTENT_LENGTH,
    options?: FormatAllOptions<T>
  ): Promise<FormatAllResult> {
    // 拷贝快照，防止异步读盘期间暂存栈被修改/清空导致遍历越界
    const itemsSnapshot = [...this.items]
    const secretScanMode = options?.secretScanMode ?? DEFAULT_SECRET_SCAN_MODE

    return processItemsWithBoundedConcurrency(itemsSnapshot, {
      maxLength,
      concurrency: options?.concurrency,
      isCancelled: options?.isCancelled,
      onProgress: options?.onProgress,
      getFirstProcessedPath: (item) => item.fsPath,
      canResolveSync: (item) => item.isSnippet || isBinaryFile(item.fsPath),
      resolveSync: (item) => {
        if (!item.isSnippet && isBinaryFile(item.fsPath)) {
          return { status: 'block', block: `File: ${item.relativePath}\n` }
        }
        if (item.isSnippet) {
          return resolveBlockWithSecretScan(
            item.relativePath,
            item.language,
            item.snippetContent ?? '',
            secretScanMode,
            item.lineRange,
            options?.isCancelled
          )
        }
        return undefined
      },
      readAsync: async (item, remainingBudget) => {
        const readResult = await readFileContent(item, remainingBudget)
        if (readResult.status === 'missing') {
          return { status: 'missing' }
        }
        if (readResult.status === 'too_large') {
          return { status: 'too_large' }
        }
        if (readResult.status === 'binary') {
          return { status: 'block', block: `File: ${item.relativePath}\n` }
        }
        return resolveBlockWithSecretScan(
          item.relativePath,
          item.language,
          readResult.content,
          secretScanMode,
          item.lineRange,
          options?.isCancelled
        )
      }
    })
  }
}
