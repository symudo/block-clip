/**
 * Parses newline-delimited file system paths produced by VS Code's built-in `copyFilePath` command.
 * Trims surrounding whitespace, drops empty lines, and deduplicates while preserving order.
 */
export function parseCopiedFilePaths(rawText: string): string[] {
  if (!rawText) {
    return []
  }

  const seen = new Set<string>()
  const result: string[] = []
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || seen.has(trimmed)) {
      continue
    }
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}

export interface ExplorerSelectionResolverDeps {
  readClipboard: () => PromiseLike<string>
  writeClipboard: (value: string) => PromiseLike<void>
  copyFilePath: () => PromiseLike<unknown>
}

/**
 * Creates a serialized resolver for VS Code Explorer file selection.
 * Queues concurrent calls behind an internal async lock so overlapping invocations
 * cannot interleave clipboard save/clear/copyFilePath/read/restore steps.
 */
export function createExplorerSelectionResolver(deps: ExplorerSelectionResolverDeps): () => Promise<string[]> {
  let queue: Promise<void> = Promise.resolve()

  const runOnce = async (): Promise<string[]> => {
    let previousClipboard: string | undefined
    try {
      previousClipboard = await deps.readClipboard()
    } catch {
      previousClipboard = undefined
    }

    try {
      await deps.writeClipboard('')
      await deps.copyFilePath()
      const copiedPaths = await deps.readClipboard()
      return parseCopiedFilePaths(copiedPaths)
    } catch {
      return []
    } finally {
      if (previousClipboard !== undefined) {
        try {
          await deps.writeClipboard(previousClipboard)
        } catch {
          // Best-effort clipboard restoration; never break resolution or deadlock the queue.
        }
      }
    }
  }

  return () => {
    const previous = queue
    let release = () => {}
    queue = new Promise<void>((resolve) => {
      release = resolve
    })

    return previous.then(async () => {
      try {
        return await runOnce()
      } finally {
        release()
      }
    })
  }
}
