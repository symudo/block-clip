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
