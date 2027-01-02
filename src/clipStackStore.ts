import {
  mapFileReadResultToItemResolution,
  type ProcessItemsResult,
  processItemsWithBoundedConcurrency,
  type SharedFileReadResult
} from './fileReader'
import { formatFileBlock, isBinaryFile, MAX_CONTENT_LENGTH, normalizePathKey, sanitizeForClipboard } from './formatter'

export interface StackEntry {
  id: string
  fsPath: string
  relativePath: string
  language: string
  isSnippet: boolean
  isRawBlock?: boolean
  lineRange?: string
  snippetContent?: string
  previewText: string
  addedAt: number
  estimatedTokens?: number
}

export type FileReadResult = SharedFileReadResult

export type FormatAllResult = ProcessItemsResult

export interface FormatAllOptions<T> {
  isCancelled?: () => boolean
  onProgress?: (processed: number, total: number, item: T) => void
  concurrency?: number
}

export class ClipStackStore<T extends StackEntry = StackEntry> {
  private items: T[] = []
  private lastClearedSnapshot: T[] | null = null

  public addItem(item: T): void {
    this.lastClearedSnapshot = null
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
    this.lastClearedSnapshot = null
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
    const popped = this.items.pop()
    if (popped !== undefined) {
      this.lastClearedSnapshot = null
    }
    return popped
  }

  public removeById(id: string): boolean {
    const prevLength = this.items.length
    this.items = this.items.filter((i) => i.id !== id)
    const removed = this.items.length < prevLength
    if (removed) {
      this.lastClearedSnapshot = null
    }
    return removed
  }

  public removeByPath(fsPath: string): number {
    const targetKey = normalizePathKey(fsPath)
    const prevLength = this.items.length
    this.items = this.items.filter((i) => normalizePathKey(i.fsPath) !== targetKey)
    const removed = prevLength - this.items.length
    if (removed > 0) {
      this.lastClearedSnapshot = null
    }
    return removed
  }

  public removeByDirectory(dirPath: string): number {
    const dirPrefix = `${normalizePathKey(dirPath).replace(/\/+$/, '')}/`
    const prevLength = this.items.length
    this.items = this.items.filter((i) => !normalizePathKey(i.fsPath).startsWith(dirPrefix))
    const removed = prevLength - this.items.length
    if (removed > 0) {
      this.lastClearedSnapshot = null
    }
    return removed
  }

  public clear(): number {
    if (this.items.length === 0) {
      return 0
    }
    this.lastClearedSnapshot = [...this.items]
    const clearedCount = this.items.length
    this.items = []
    return clearedCount
  }

  public restoreLastCleared(): number {
    if (!this.lastClearedSnapshot || this.lastClearedSnapshot.length === 0 || this.items.length > 0) {
      return 0
    }
    this.items = [...this.lastClearedSnapshot]
    this.lastClearedSnapshot = null
    return this.items.length
  }

  public getItems(): T[] {
    return [...this.items]
  }

  public count(): number {
    return this.items.length
  }

  public totalEstimatedTokens(): number {
    let total = 0
    for (const item of this.items) {
      if (
        typeof item.estimatedTokens === 'number' &&
        Number.isFinite(item.estimatedTokens) &&
        item.estimatedTokens > 0
      ) {
        total += item.estimatedTokens
      }
    }
    return total
  }

  public async formatAll(
    readFileContent: (item: T, remainingBudget: number) => Promise<FileReadResult>,
    maxLength: number = MAX_CONTENT_LENGTH,
    options?: FormatAllOptions<T>
  ): Promise<FormatAllResult> {
    // 拷贝快照，防止异步读盘期间暂存栈被修改/清空导致遍历越界
    const itemsSnapshot = [...this.items]

    return processItemsWithBoundedConcurrency(itemsSnapshot, {
      maxLength,
      concurrency: options?.concurrency,
      isCancelled: options?.isCancelled,
      onProgress: options?.onProgress,
      getFirstProcessedPath: (item) => item.fsPath,
      canResolveSync: (item) => Boolean(item.isRawBlock) || item.isSnippet || isBinaryFile(item.fsPath),
      resolveSync: (item) => {
        if (item.isRawBlock) {
          return {
            status: 'block',
            block: sanitizeForClipboard(item.snippetContent ?? '')
          }
        }
        if (!item.isSnippet && isBinaryFile(item.fsPath)) {
          return { status: 'block', block: `File: ${item.relativePath}\n` }
        }
        if (item.isSnippet) {
          return {
            status: 'block',
            block: formatFileBlock(item.relativePath, item.language, item.snippetContent ?? '', item.lineRange)
          }
        }
        return undefined
      },
      readAsync: async (item, remainingBudget) => {
        const readResult = await readFileContent(item, remainingBudget)
        return mapFileReadResultToItemResolution(readResult, item.relativePath, (content) =>
          formatFileBlock(item.relativePath, item.language, content, item.lineRange)
        )
      }
    })
  }
}
