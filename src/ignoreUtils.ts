import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import ignore from 'ignore'
import { isSensitiveFile, normalizePathKey } from './formatter'

export const DEFAULT_IGNORES = [
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.vscode',
  '.idea',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  '.DS_Store'
]

export const BLOCKCLIP_IGNORE_FILENAME = '.blockclipignore'

export interface ScopedIgnore {
  baseDir: string
  ig: ReturnType<typeof ignore>
}

export interface FilterOptions {
  customIgnorePatterns: string[]
  includePatterns: string[]
  useDefaultIgnores: boolean
  useGitignore: boolean
}

export const DEFAULT_FILTER_OPTIONS: FilterOptions = {
  customIgnorePatterns: [],
  includePatterns: [],
  useDefaultIgnores: true,
  useGitignore: true
}

export interface DirectoryEntry {
  name: string
  isDirectory: boolean
  isFile: boolean
}

export interface IgnoreFsAdapter {
  readFileUtf8(filePath: string): Promise<string | null>
  readDirectory(dirPath: string): Promise<DirectoryEntry[]>
  realpath(dirPath: string): Promise<string>
  getExtraRootIgnorePatterns?(dirPath: string): string[]
}

export const nodeFsAdapter: IgnoreFsAdapter = {
  async readFileUtf8(filePath: string): Promise<string | null> {
    try {
      return await fs.readFile(filePath, 'utf8')
    } catch {
      return null
    }
  },
  async readDirectory(dirPath: string): Promise<DirectoryEntry[]> {
    try {
      const entries = await fs.readdir(dirPath, { withFileTypes: true })
      const resolved: DirectoryEntry[] = []
      for (const entry of entries) {
        if (entry.isSymbolicLink()) {
          try {
            const st = await fs.stat(path.join(dirPath, entry.name))
            resolved.push({
              name: entry.name,
              isDirectory: st.isDirectory(),
              isFile: st.isFile()
            })
          } catch {
            // Skip broken symlinks
          }
        } else {
          resolved.push({
            name: entry.name,
            isDirectory: entry.isDirectory(),
            isFile: entry.isFile()
          })
        }
      }
      return resolved
    } catch {
      return []
    }
  },
  async realpath(dirPath: string): Promise<string> {
    return fs.realpath(dirPath)
  }
}

export interface IncludeMatcher {
  readonly isActive: boolean
  matches(relativePosixPath: string): boolean
}

function sanitizeRawPattern(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const line = raw.replace(/^\uFEFF/, '').trim()
  if (line.length === 0 || line.startsWith('#') || line.includes('\0')) {
    return null
  }
  if (line.startsWith('!') && line.slice(1).trim().length === 0) {
    return null
  }
  return line
}

function isMalformedBracketPattern(pattern: string): boolean {
  let inBracket = false
  let escaped = false
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === '\\') {
      escaped = true
      continue
    }
    if (ch === '[') {
      inBracket = true
    } else if (ch === ']' && inBracket) {
      inBracket = false
    }
  }
  return inBracket
}

/**
 * Safely adds a single ignore pattern to an `ignore` instance.
 * Invalid or malformed patterns are skipped individually without breaking valid rules.
 */
export function addPatternSafely(ig: ReturnType<typeof ignore>, rawPattern: unknown): boolean {
  const line = sanitizeRawPattern(rawPattern)
  if (!line || isMalformedBracketPattern(line)) {
    return false
  }
  try {
    const probe = ignore().add(line)
    probe.test('a/b')
    ig.add(line)
    return true
  } catch {
    return false
  }
}

/**
 * Parses an ignore file's text content line-by-line and adds valid patterns individually.
 */
export function addIgnoreContentSafely(ig: ReturnType<typeof ignore>, content: string): boolean {
  let addedAny = false
  const lines = content.split(/\r?\n/)
  for (const rawLine of lines) {
    if (addPatternSafely(ig, rawLine)) {
      addedAny = true
    }
  }
  return addedAny
}

/**
 * Compiles positive include globs into a resilient matcher.
 * Malformed or invalid patterns are skipped individually.
 */
export function createIncludeMatcher(patterns: readonly unknown[]): IncludeMatcher {
  const ig = ignore()
  let count = 0
  for (const raw of patterns) {
    const line = sanitizeRawPattern(raw)
    if (!line || line.startsWith('!') || isMalformedBracketPattern(line)) {
      continue
    }
    try {
      const probe = ignore().add(line)
      probe.test('a/b')
      ig.add(line)
      count++
    } catch {
      // Skip malformed include glob individually
    }
  }

  return {
    isActive: count > 0,
    matches(relativePosixPath: string): boolean {
      if (count === 0) {
        return true
      }
      const normalized = relativePosixPath.replace(/\\/g, '/').replace(/^\/+/, '')
      if (!normalized) {
        return false
      }
      try {
        return ig.ignores(normalized)
      } catch {
        return false
      }
    }
  }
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
 * 按由外到内的作用域顺序判定目标是否被忽略，允许内层 `.gitignore` / `.blockclipignore` 使用否定规则（`!pattern`）覆盖外层规则。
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

/**
 * Reads all applicable ignore rules for a single directory scope.
 * Precedence order within a root scope:
 * 1. DEFAULT_IGNORES (when options.useDefaultIgnores is true)
 * 2. Extra root excludes (e.g. VS Code files.exclude)
 * 3. .gitignore (when options.useGitignore is true)
 * 4. .git/info/exclude (when options.useGitignore is true)
 * 5. .blockclipignore
 * 6. options.customIgnorePatterns
 *
 * Precedence order within a subdirectory scope:
 * 1. .gitignore (when options.useGitignore is true)
 * 2. .blockclipignore
 */
export async function readIgnoreScope(
  dirPath: string,
  isRoot: boolean,
  options: FilterOptions = DEFAULT_FILTER_OPTIONS,
  fsAdapter: IgnoreFsAdapter = nodeFsAdapter
): Promise<ScopedIgnore | null> {
  const ig = ignore()
  let hasRules = false

  if (isRoot) {
    if (options.useDefaultIgnores) {
      ig.add(DEFAULT_IGNORES)
      hasRules = true
    }

    if (fsAdapter.getExtraRootIgnorePatterns) {
      try {
        for (const rawPattern of fsAdapter.getExtraRootIgnorePatterns(dirPath)) {
          const pattern = sanitizeRawPattern(rawPattern)
          if (!pattern || pattern.startsWith('!')) continue
          if (addPatternSafely(ig, pattern)) {
            hasRules = true
          }
        }
      } catch {
        // Ignore configuration read errors
      }
    }
  }

  if (options.useGitignore) {
    const gitignoreContent = await fsAdapter.readFileUtf8(path.join(dirPath, '.gitignore'))
    if (gitignoreContent !== null && addIgnoreContentSafely(ig, gitignoreContent)) {
      hasRules = true
    }

    if (isRoot) {
      // Git 优先级规范：.git/info/exclude（本地私有忽略规则）在 .gitignore 之后加载
      const gitExcludeContent = await fsAdapter.readFileUtf8(path.join(dirPath, '.git', 'info', 'exclude'))
      if (gitExcludeContent !== null && addIgnoreContentSafely(ig, gitExcludeContent)) {
        hasRules = true
      }
    }
  }

  // .blockclipignore 在 .gitignore 和 .git/info/exclude 之后加载，优先级更高
  const blockclipIgnoreContent = await fsAdapter.readFileUtf8(path.join(dirPath, BLOCKCLIP_IGNORE_FILENAME))
  if (blockclipIgnoreContent !== null && addIgnoreContentSafely(ig, blockclipIgnoreContent)) {
    hasRules = true
  }

  if (isRoot && options.customIgnorePatterns.length > 0) {
    for (const pattern of options.customIgnorePatterns) {
      if (addPatternSafely(ig, pattern)) {
        hasRules = true
      }
    }
  }

  return hasRules ? { baseDir: dirPath, ig } : null
}

async function traverseFilteredDirectory(
  dirPath: string,
  includeRootDir: string,
  scopes: ScopedIgnore[],
  includeMatcher: IncludeMatcher,
  options: FilterOptions,
  fsAdapter: IgnoreFsAdapter,
  visitedRealDirs: Set<string>,
  onFileFound?: (totalFound: number, filePath: string) => void,
  isCancelled?: () => boolean,
  counter: { count: number } = { count: 0 }
): Promise<string[]> {
  if (isCancelled?.()) {
    return []
  }

  try {
    const realDir = normalizePathKey(await fsAdapter.realpath(dirPath))
    if (visitedRealDirs.has(realDir)) {
      return []
    }
    visitedRealDirs.add(realDir)
  } catch {
    const fallbackKey = normalizePathKey(dirPath)
    if (visitedRealDirs.has(fallbackKey)) {
      return []
    }
    visitedRealDirs.add(fallbackKey)
  }

  let activeScopes = scopes
  const dirKey = normalizePathKey(dirPath)
  if (!scopes.some((s) => normalizePathKey(s.baseDir) === dirKey)) {
    const localScope = await readIgnoreScope(dirPath, false, options, fsAdapter)
    if (localScope) {
      activeScopes = [...scopes, localScope]
    }
  }

  const allFiles: string[] = []
  const entries = await fsAdapter.readDirectory(dirPath)

  for (const entry of entries) {
    if (isCancelled?.()) {
      return []
    }

    const entryPath = path.join(dirPath, entry.name)

    if (isIgnoredByScopes(entryPath, entry.isDirectory, activeScopes)) {
      continue
    }

    if (entry.isDirectory) {
      // Never prune a directory solely because it doesn't match includePatterns
      const subFiles = await traverseFilteredDirectory(
        entryPath,
        includeRootDir,
        activeScopes,
        includeMatcher,
        options,
        fsAdapter,
        visitedRealDirs,
        onFileFound,
        isCancelled,
        counter
      )
      for (const file of subFiles) {
        allFiles.push(file)
      }
    } else if (entry.isFile) {
      // Sensitive-file protection is a hard security boundary
      if (isSensitiveFile(entryPath)) {
        continue
      }
      if (includeMatcher.isActive) {
        const relToRoot = getRelativeSubpath(includeRootDir, entryPath)
        if (!relToRoot || !includeMatcher.matches(relToRoot)) {
          continue
        }
      }
      allFiles.push(entryPath)
      counter.count++
      onFileFound?.(counter.count, entryPath)
    }
  }

  return allFiles
}

export interface CollectFilteredFilesParams {
  folderPath: string
  workspaceRootPath?: string
  options?: FilterOptions
  fsAdapter?: IgnoreFsAdapter
  onFileFound?: (totalFound: number, filePath: string) => void
  isCancelled?: () => boolean
  counter?: { count: number }
}

/**
 * Collects all copyable file paths under `folderPath`, applying:
 * - Default ignores (when useDefaultIgnores is true)
 * - .gitignore & .git/info/exclude (when useGitignore is true)
 * - Cascading .blockclipignore files (outer -> inner with !negation)
 * - customIgnorePatterns at root scope
 * - includePatterns on files (root-relative POSIX paths) without pruning directories
 * - Re-rooting when an ignored folder is explicitly selected
 * - Unconditional sensitive-file filtering
 */
export async function collectFilteredFiles({
  folderPath,
  workspaceRootPath,
  options = DEFAULT_FILTER_OPTIONS,
  fsAdapter = nodeFsAdapter,
  onFileFound,
  isCancelled,
  counter = { count: 0 }
}: CollectFilteredFilesParams): Promise<string[]> {
  if (isCancelled?.()) {
    return []
  }

  const includeMatcher = createIncludeMatcher(options.includePatterns)
  const scopes: ScopedIgnore[] = []
  let includeRootDir = folderPath

  if (workspaceRootPath) {
    const isSameAsRoot = normalizePathKey(workspaceRootPath) === normalizePathKey(folderPath)
    const relToRoot = isSameAsRoot ? null : getRelativeSubpath(workspaceRootPath, folderPath)

    if (isSameAsRoot || relToRoot) {
      includeRootDir = workspaceRootPath
      const rootScope = await readIgnoreScope(workspaceRootPath, true, options, fsAdapter)
      if (rootScope) {
        scopes.push(rootScope)
      }

      if (relToRoot) {
        const parts = relToRoot.split('/').filter(Boolean)
        let currentDir = workspaceRootPath
        // Load strict parent directory scopes before checking if target folder itself is ignored
        for (let i = 0; i < parts.length - 1; i++) {
          if (isCancelled?.()) {
            return []
          }
          currentDir = path.join(currentDir, parts[i])
          const midScope = await readIgnoreScope(currentDir, false, options, fsAdapter)
          if (midScope) {
            scopes.push(midScope)
          }
        }

        // If user explicitly selected an ignored folder (e.g. .vscode, dist, or ignored by .blockclipignore),
        // re-root at that folder and load its own root-level rules (including .blockclipignore)
        if (isIgnoredByScopes(folderPath, true, scopes)) {
          const selfScope = await readIgnoreScope(folderPath, true, options, fsAdapter)
          return traverseFilteredDirectory(
            folderPath,
            folderPath,
            selfScope ? [selfScope] : [],
            includeMatcher,
            options,
            fsAdapter,
            new Set<string>(),
            onFileFound,
            isCancelled,
            counter
          )
        }

        if (isCancelled?.()) {
          return []
        }
        const targetScope = await readIgnoreScope(folderPath, false, options, fsAdapter)
        if (targetScope) {
          scopes.push(targetScope)
        }
      }
    } else {
      const localScope = await readIgnoreScope(folderPath, true, options, fsAdapter)
      if (localScope) {
        scopes.push(localScope)
      }
    }
  } else {
    const localScope = await readIgnoreScope(folderPath, true, options, fsAdapter)
    if (localScope) {
      scopes.push(localScope)
    }
  }

  return traverseFilteredDirectory(
    folderPath,
    includeRootDir,
    scopes,
    includeMatcher,
    options,
    fsAdapter,
    new Set<string>(),
    onFileFound,
    isCancelled,
    counter
  )
}
