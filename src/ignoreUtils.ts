import * as path from 'node:path'
import ignore from 'ignore'

export const BLOCKCLIP_IGNORE_FILENAME = '.blockclipignore'

export interface ScopedIgnore {
  baseDir: string
  ig: ReturnType<typeof ignore>
}

function hasDanglingTrailingBackslash(line: string): boolean {
  let backslashes = 0
  for (let i = line.length - 1; i >= 0 && line[i] === '\\'; i--) {
    backslashes++
  }
  return backslashes % 2 === 1
}

/**
 * 逐条安全加载用户自定义忽略规则：跳过非字符串、空行、注释、孤立 `!`、NUL 字符、
 * 悬空反斜杠以及会被 `ignore` 库拒绝的异常模式，确保单条损坏规则不会影响其他有效规则或中断遍历。
 */
export function addSafeIgnorePatterns(ig: ReturnType<typeof ignore>, patterns: readonly unknown[]): boolean {
  let addedAny = false
  for (const rawEntry of patterns) {
    if (typeof rawEntry !== 'string') {
      continue
    }
    const lines = rawEntry.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = i === 0 ? lines[i].replace(/^\uFEFF/, '') : lines[i]
      const trimmed = line.trim()
      if (trimmed.length === 0 || line.startsWith('#') || trimmed === '!') {
        continue
      }
      if (line.includes('\0') || hasDanglingTrailingBackslash(line)) {
        continue
      }
      try {
        const probe = ignore()
        probe.add(line)
        probe.test('__blockclip_probe__')
        ig.add(line)
        addedAny = true
      } catch {
        // 跳过非法或不被 ignore 库支持的单条模式
      }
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

/**
 * 按由外到内的作用域顺序判定目标是否被忽略，允许内层 `.gitignore` 使用否定规则（`!pattern`）覆盖外层规则。
 */
export function isIgnoredByScopes(entryFsPath: string, isDirectory: boolean, scopes: ScopedIgnore[]): boolean {
  let ignored = false
  for (const scope of scopes) {
    const rel = getRelativeSubpath(scope.baseDir, entryFsPath)
    if (!rel) {
      continue
    }
    const candidate = isDirectory ? `${rel}/` : rel
    const res = scope.ig.test(candidate)
    if (res.ignored) {
      ignored = true
    } else if (res.unignored) {
      ignored = false
    }
  }
  return ignored
}
