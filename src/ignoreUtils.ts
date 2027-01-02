import * as path from 'node:path'
import ignore from 'ignore'

export const BLOCKCLIP_IGNORE_FILENAME = '.blockclipignore'
export const MAX_LINE_LENGTH = 4096
export const MAX_PATTERN_LENGTH = 1024
export const MAX_WILDCARDS_PER_PATTERN = 128
export const MAX_RULES_PER_FILE = 2000
export const MAX_LINES_PER_FILE = 10_000
export const MAX_IGNORE_FILE_BYTES = 1024 * 1024

export interface ScopedIgnore {
  baseDir: string
  ig: ReturnType<typeof ignore>
}

function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) {
    backslashes++
  }
  return backslashes % 2 === 1
}

function hasDanglingTrailingBackslash(line: string): boolean {
  let backslashes = 0
  for (let i = line.length - 1; i >= 0 && line[i] === '\\'; i--) {
    backslashes++
  }
  return backslashes % 2 === 1
}

function countPatternWildcards(pattern: string): number {
  let wildcards = 0
  let inStarRun = false
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '\\') {
      inStarRun = false
      i++
      continue
    }
    if (ch === '*') {
      if (!inStarRun) {
        wildcards++
        inStarRun = true
      }
    } else if (ch === '?') {
      inStarRun = false
      wildcards++
    } else {
      inStarRun = false
    }
  }
  return wildcards
}

function sanitizeIgnoreLine(rawLine: string, isFirstLine: boolean): string | null {
  if (rawLine.length > MAX_LINE_LENGTH) {
    return null
  }
  const line = isFirstLine ? rawLine.replace(/^\uFEFF/, '') : rawLine
  const trimmed = line.trim()
  if (trimmed.length === 0 || line.startsWith('#') || trimmed === '!') {
    return null
  }
  if (line.includes('\0') || hasDanglingTrailingBackslash(line)) {
    return null
  }
  let core = line.startsWith('!') ? line.slice(1) : line
  if (core.endsWith('/') && !isEscapedAt(core, core.length - 1)) {
    core = core.slice(0, -1)
  }
  if (core.length === 0 || core.length > MAX_PATTERN_LENGTH) {
    return null
  }
  if (countPatternWildcards(core) > MAX_WILDCARDS_PER_PATTERN) {
    return null
  }
  return line
}

/**
 * 逐条安全加载忽略规则（与 IntelliJ 侧保持一致的行数/规则数/长度/通配符上限）：
 * 跳过非字符串、空行、注释、孤立 `!`、NUL 字符、悬空反斜杠及超限规则，
 * 避免为每条规则重复新建 `ignore()` 试跑实例，同时确保单条损坏规则不会影响其他有效规则。
 */
export function addSafeIgnorePatterns(ig: ReturnType<typeof ignore>, patterns: readonly unknown[]): boolean {
  let addedAny = false
  let linesRead = 0
  let rulesLoaded = 0

  for (const rawEntry of patterns) {
    if (linesRead >= MAX_LINES_PER_FILE || rulesLoaded >= MAX_RULES_PER_FILE) {
      break
    }
    if (typeof rawEntry !== 'string') {
      continue
    }
    let lineStart = 0
    let isFirstLine = true
    while (lineStart <= rawEntry.length && linesRead < MAX_LINES_PER_FILE && rulesLoaded < MAX_RULES_PER_FILE) {
      const nlIdx = rawEntry.indexOf('\n', lineStart)
      const lineEnd = nlIdx === -1 ? rawEntry.length : nlIdx
      const rawLine =
        lineEnd > lineStart && rawEntry.charCodeAt(lineEnd - 1) === 13
          ? rawEntry.slice(lineStart, lineEnd - 1)
          : rawEntry.slice(lineStart, lineEnd)
      linesRead++
      const sanitized = sanitizeIgnoreLine(rawLine, isFirstLine)
      isFirstLine = false
      if (sanitized) {
        try {
          ig.add(sanitized)
          rulesLoaded++
          addedAny = true
        } catch {
          // 跳过非法或不被 ignore 库支持的单条模式
        }
      }
      if (nlIdx === -1) {
        break
      }
      lineStart = nlIdx + 1
    }
  }
  return addedAny
}

export function buildUserIgnoreScope(baseDir: string, patterns: readonly unknown[]): ScopedIgnore | null {
  if (patterns.length === 0) {
    return null
  }
  const ig = ignore()
  return addSafeIgnorePatterns(ig, patterns) ? { baseDir, ig } : null
}

/**
 * 计算目标路径相对于基准目录的 POSIX 相对路径；若目标位于基准目录之外（或与基准目录相同）则返回 null。
 * 使用严格路径边界判定（`..` 或 `../`），避免误伤 `..config` 等以双点开头的合法名称。
 */
export function getRelativeSubpath(baseDir: string, targetPath: string): string | null {
  const rel = path.relative(baseDir, targetPath).replace(/\\/g, '/')
  if (!rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) {
    return null
  }
  return rel
}

function isAncestorUnignoredByLaterScope(
  rel: string,
  scope: ScopedIgnore,
  scopes: readonly ScopedIgnore[],
  startIndex: number
): boolean {
  if (startIndex >= scopes.length) {
    return false
  }
  let slashIdx = rel.indexOf('/')
  while (slashIdx !== -1) {
    const ancestorRel = rel.slice(0, slashIdx)
    if (scope.ig.test(`${ancestorRel}/`).ignored) {
      const ancestorFsPath = path.join(scope.baseDir, ancestorRel)
      let unignoredLater = false
      for (let j = startIndex; j < scopes.length; j++) {
        const laterRel = getRelativeSubpath(scopes[j].baseDir, ancestorFsPath)
        if (!laterRel) {
          continue
        }
        const laterRes = scopes[j].ig.test(`${laterRel}/`)
        if (laterRes.ignored) {
          unignoredLater = false
        } else if (laterRes.unignored) {
          unignoredLater = true
        }
      }
      if (unignoredLater) {
        return true
      }
    }
    slashIdx = rel.indexOf('/', slashIdx + 1)
  }
  return false
}

/**
 * 按由外到内的作用域顺序判定目标是否被忽略，允许内层 `.gitignore`/`.blockclipignore` 或用户自定义规则
 * 使用否定规则（`!pattern`）覆盖外层规则。
 */
export function isIgnoredByScopes(entryFsPath: string, isDirectory: boolean, scopes: ScopedIgnore[]): boolean {
  let ignored = false
  for (let i = 0; i < scopes.length; i++) {
    const scope = scopes[i]
    const rel = getRelativeSubpath(scope.baseDir, entryFsPath)
    if (!rel) {
      continue
    }
    const candidate = isDirectory ? `${rel}/` : rel
    const res = scope.ig.test(candidate)
    if (res.ignored) {
      if (rel.includes('/') && isAncestorUnignoredByLaterScope(rel, scope, scopes, i + 1)) {
        continue
      }
      ignored = true
    } else if (res.unignored) {
      ignored = false
    }
  }
  return ignored
}
