import { normalizePathKey } from './formatter'

export interface OpenTabUriLike {
  scheme: string
  fsPath: string
}

export interface OpenTabInputLike {
  uri?: OpenTabUriLike
}

export interface OpenTabLike {
  input?: unknown
}

export interface OpenTabGroupLike {
  tabs: readonly OpenTabLike[]
}

/**
 * Extracts unique `file:` URIs from VS Code tab groups, skipping non-file, untitled,
 * diff/custom/webview tabs, and duplicate paths.
 */
export function collectOpenFileTabUris<TUri extends OpenTabUriLike>(
  tabGroups: readonly OpenTabGroupLike[],
  isTextTabInput: (input: unknown) => input is { uri: TUri }
): TUri[] {
  const seen = new Set<string>()
  const result: TUri[] = []

  for (const group of tabGroups) {
    for (const tab of group.tabs) {
      if (!isTextTabInput(tab.input)) {
        continue
      }
      const uri = tab.input.uri
      if (!uri || uri.scheme !== 'file' || !uri.fsPath) {
        continue
      }
      const key = normalizePathKey(uri.fsPath)
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      result.push(uri)
    }
  }

  return result
}
