import { execFile } from 'node:child_process'
import * as path from 'node:path'
import { getCodeFence, isSensitiveFile, MAX_CONTENT_LENGTH, normalizePathKey, sanitizeForClipboard } from './formatter'

export type GitDiffScope = 'all' | 'staged' | 'unstaged'

export type GitDiffErrorKind = 'git_not_found' | 'not_a_git_repo' | 'timeout' | 'too_large' | 'git_error'

export interface GitExecOptions {
  cwd: string
  timeoutMs: number
  maxBufferBytes: number
}

export interface GitExecOutput {
  stdout: string
  stderr: string
}

export type GitCommandRunner = (args: string[], options: GitExecOptions) => Promise<GitExecOutput>

export interface FilteredDiffResult {
  filteredDiff: string
  includedFileCount: number
  skippedSensitiveCount: number
}

export interface RunGitDiffOptions {
  cwd: string
  scope: GitDiffScope
  filePaths?: string[]
  maxLength?: number
  timeoutMs?: number
  maxBufferBytes?: number
  execGit?: GitCommandRunner
}

export type GitDiffResult =
  | {
      status: 'ok'
      content: string
      scope: GitDiffScope
      repoRoot: string
      includedFileCount: number
      skippedSensitiveCount: number
      scopedPaths: string[]
    }
  | {
      status: 'empty'
      scope: GitDiffScope
      repoRoot: string
      skippedSensitiveCount: number
    }
  | {
      status: 'too_large'
      scope: GitDiffScope
      repoRoot: string
    }
  | {
      status: 'error'
      kind: GitDiffErrorKind
      message: string
    }

export const DEFAULT_GIT_DIFF_TIMEOUT_MS = 15_000
export const MAX_GIT_DIFF_BUFFER_BYTES = 128 * 1024 * 1024
const MIN_GIT_DIFF_BUFFER_BYTES = 2 * 1024 * 1024
const GIT_DIFF_BUFFER_HEADROOM_BYTES = 1024 * 1024

interface ExecFileError extends Error {
  code?: string | number
  killed?: boolean
  signal?: NodeJS.Signals | null
  stdout?: string | Buffer
  stderr?: string | Buffer
}

export function resolveGitBufferLimit(maxLength: number, explicitMaxBufferBytes?: number): number {
  if (
    typeof explicitMaxBufferBytes === 'number' &&
    Number.isFinite(explicitMaxBufferBytes) &&
    explicitMaxBufferBytes > 0
  ) {
    return Math.min(Math.floor(explicitMaxBufferBytes), MAX_GIT_DIFF_BUFFER_BYTES)
  }
  if (!Number.isFinite(maxLength) || maxLength >= MAX_GIT_DIFF_BUFFER_BYTES) {
    return MAX_GIT_DIFF_BUFFER_BYTES
  }
  const withHeadroom = Math.max(0, Math.floor(maxLength)) + GIT_DIFF_BUFFER_HEADROOM_BYTES
  return Math.min(Math.max(withHeadroom, MIN_GIT_DIFF_BUFFER_BYTES), MAX_GIT_DIFF_BUFFER_BYTES)
}

export function defaultGitCommandRunner(args: string[], options: GitExecOptions): Promise<GitExecOutput> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd: options.cwd,
        timeout: options.timeoutMs,
        maxBuffer: options.maxBufferBytes,
        encoding: 'utf8',
        windowsHide: true,
        killSignal: 'SIGTERM'
      },
      (error, stdout, stderr) => {
        if (error) {
          const execError = error as ExecFileError
          if (execError.stdout === undefined) {
            execError.stdout = stdout
          }
          if (execError.stderr === undefined) {
            execError.stderr = stderr
          }
          reject(execError)
          return
        }
        resolve({ stdout, stderr })
      }
    )
  })
}

export function classifyGitError(error: unknown): { kind: GitDiffErrorKind; message: string } {
  const err = error as ExecFileError | undefined
  const stderr = typeof err?.stderr === 'string' ? err.stderr.trim() : ''
  const rawMessage = err instanceof Error ? err.message : String(error)
  const combined = `${stderr}\n${rawMessage}`.toLowerCase()

  if (err?.code === 'ENOENT') {
    return { kind: 'git_not_found', message: rawMessage }
  }
  if (err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || combined.includes('maxbuffer')) {
    return { kind: 'too_large', message: rawMessage }
  }
  if (err?.killed && (err?.signal === 'SIGTERM' || err?.signal === 'SIGKILL')) {
    return { kind: 'timeout', message: rawMessage }
  }
  if (combined.includes('not a git repository')) {
    return { kind: 'not_a_git_repo', message: stderr || rawMessage }
  }
  return { kind: 'git_error', message: stderr || rawMessage }
}

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const inner = trimmed.slice(1, -1)
    let result = ''
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === '\\' && i + 1 < inner.length) {
        const next = inner[i + 1]
        if (next === 't') {
          result += '\t'
          i++
        } else if (next === 'n') {
          result += '\n'
          i++
        } else if (next === 'r') {
          result += '\r'
          i++
        } else if (next === '"' || next === '\\') {
          result += next
          i++
        } else {
          result += next
          i++
        }
      } else {
        result += inner[i]
      }
    }
    return result
  }
  return trimmed
}

function stripDiffPrefix(filePath: string): string {
  if (filePath.startsWith('a/') || filePath.startsWith('b/')) {
    return filePath.slice(2)
  }
  return filePath
}

function parseQuotedPair(rest: string): [string, string] | null {
  const tokens: string[] = []
  let i = 0
  while (i < rest.length && tokens.length < 2) {
    while (i < rest.length && rest[i] === ' ') {
      i++
    }
    if (i >= rest.length) break
    if (rest[i] === '"') {
      let end = i + 1
      while (end < rest.length) {
        if (rest[end] === '\\') {
          end += 2
          continue
        }
        if (rest[end] === '"') {
          end++
          break
        }
        end++
      }
      tokens.push(unquoteGitPath(rest.slice(i, end)))
      i = end
    } else {
      let end = i
      while (end < rest.length && rest[end] !== ' ') {
        end++
      }
      tokens.push(rest.slice(i, end))
      i = end
    }
  }
  return tokens.length === 2 ? [stripDiffPrefix(tokens[0]), stripDiffPrefix(tokens[1])] : null
}

/**
 * Extracts all candidate file paths referenced by a single `diff --git` section.
 */
export function parseDiffSectionFilePaths(section: string): string[] {
  const lines = section.split(/\r?\n/)
  const headerLine = lines[0] ?? ''
  const paths = new Set<string>()

  if (headerLine.startsWith('diff --git ')) {
    const rest = headerLine.slice('diff --git '.length).trim()
    if (rest.includes('"')) {
      const pair = parseQuotedPair(rest)
      if (pair) {
        if (pair[0]) paths.add(pair[0])
        if (pair[1]) paths.add(pair[1])
      }
    } else {
      // Handle symmetric unquoted paths (including spaces): `a/<path> b/<path>`
      if (rest.length >= 5 && (rest.length - 1) % 2 === 0) {
        const mid = (rest.length - 1) / 2
        if (rest[mid] === ' ') {
          const left = rest.slice(0, mid)
          const right = rest.slice(mid + 1)
          if (left.startsWith('a/') && right.startsWith('b/') && left.slice(2) === right.slice(2)) {
            paths.add(left.slice(2))
          }
        }
      }
      if (paths.size === 0) {
        const bMarkerIdx = rest.lastIndexOf(' b/')
        if (rest.startsWith('a/') && bMarkerIdx > 2) {
          paths.add(rest.slice(2, bMarkerIdx))
          paths.add(rest.slice(bMarkerIdx + 3))
        }
      }
    }
  }

  for (let i = 1; i < Math.min(lines.length, 12); i++) {
    const line = lines[i]
    if (line.startsWith('@@ ')) {
      break
    }
    if (line.startsWith('rename from ')) {
      const p = unquoteGitPath(line.slice('rename from '.length))
      if (p) paths.add(p)
    } else if (line.startsWith('rename to ')) {
      const p = unquoteGitPath(line.slice('rename to '.length))
      if (p) paths.add(p)
    } else if (line.startsWith('copy from ')) {
      const p = unquoteGitPath(line.slice('copy from '.length))
      if (p) paths.add(p)
    } else if (line.startsWith('copy to ')) {
      const p = unquoteGitPath(line.slice('copy to '.length))
      if (p) paths.add(p)
    } else if (line.startsWith('--- ')) {
      const raw = line.slice(4).split('\t')[0]
      if (raw !== '/dev/null') {
        const p = stripDiffPrefix(unquoteGitPath(raw))
        if (p) paths.add(p)
      }
    } else if (line.startsWith('+++ ')) {
      const raw = line.slice(4).split('\t')[0]
      if (raw !== '/dev/null') {
        const p = stripDiffPrefix(unquoteGitPath(raw))
        if (p) paths.add(p)
      }
    }
  }

  return Array.from(paths)
}

/**
 * Splits unified `git diff` output by `diff --git ` boundaries and filters out any section
 * touching a sensitive file matched by `isSensitiveFile`.
 */
export function filterSensitiveDiffSections(rawDiff: string): FilteredDiffResult {
  if (!rawDiff || rawDiff.trim().length === 0) {
    return { filteredDiff: '', includedFileCount: 0, skippedSensitiveCount: 0 }
  }

  const lines = rawDiff.split(/\r?\n/)
  const sections: string[] = []
  let current: string[] = []

  for (const line of lines) {
    if (line.startsWith('diff --git ') && current.length > 0) {
      sections.push(current.join('\n'))
      current = [line]
    } else {
      current.push(line)
    }
  }
  if (current.length > 0) {
    sections.push(current.join('\n'))
  }

  const kept: string[] = []
  let skippedSensitiveCount = 0

  for (const section of sections) {
    if (section.trim().length === 0) {
      continue
    }
    const candidatePaths = parseDiffSectionFilePaths(section)
    if (candidatePaths.some((filePath) => isSensitiveFile(filePath))) {
      skippedSensitiveCount++
      continue
    }
    kept.push(section.replace(/\n+$/, ''))
  }

  return {
    filteredDiff: kept.join('\n'),
    includedFileCount: kept.length,
    skippedSensitiveCount
  }
}

/**
 * Validates that candidate file paths live inside `repoRoot` and converts them to deduplicated
 * POSIX-style relative paths suitable for passing after `--` to `git diff`.
 */
export function validateRelativeGitPaths(repoRoot: string, filePaths: readonly string[]): string[] {
  const resolvedRoot = path.resolve(repoRoot)
  const rootKey = normalizePathKey(resolvedRoot).replace(/\/+$/, '')
  const seen = new Set<string>()
  const result: string[] = []

  for (const candidate of filePaths) {
    if (!candidate || candidate.trim().length === 0) {
      continue
    }
    const resolvedCandidate = path.isAbsolute(candidate)
      ? path.resolve(candidate)
      : path.resolve(resolvedRoot, candidate)
    const candidateKey = normalizePathKey(resolvedCandidate).replace(/\/+$/, '')
    if (candidateKey === rootKey) {
      // Target is the repository root itself; return empty list to diff the whole repo
      return []
    }
    if (!candidateKey.startsWith(`${rootKey}/`)) {
      continue
    }
    const rel = path.relative(resolvedRoot, resolvedCandidate).replace(/\\/g, '/')
    if (!rel || rel === '.' || rel.startsWith('../') || rel === '..' || path.isAbsolute(rel)) {
      continue
    }
    const dedupKey = normalizePathKey(rel)
    if (!seen.has(dedupKey)) {
      seen.add(dedupKey)
      result.push(rel)
    }
  }

  return result
}

export function buildGitDiffArgs(scope: 'staged' | 'unstaged', relativePaths: readonly string[] = []): string[] {
  const args = ['-c', 'core.quotepath=false', 'diff', '--no-color', '--no-ext-diff']
  if (scope === 'staged') {
    args.push('--cached')
  }
  if (relativePaths.length > 0) {
    args.push('--', ...relativePaths)
  }
  return args
}

export function formatGitDiffSection(title: string, diffContent: string): string {
  const cleanDiff = sanitizeForClipboard(diffContent).replace(/\n+$/, '')
  const fence = getCodeFence(cleanDiff)
  return `${title}\n\n${fence}diff\n${cleanDiff}\n${fence}\n`
}

export function formatGitDiffOutput(params: {
  scope: GitDiffScope
  stagedDiff?: string
  unstagedDiff?: string
  scopedPaths?: readonly string[]
}): string {
  const suffix = params.scopedPaths && params.scopedPaths.length > 0 ? ` (${params.scopedPaths.join(', ')})` : ''
  const sections: string[] = []

  const staged = params.stagedDiff?.trim() ? params.stagedDiff : ''
  const unstaged = params.unstagedDiff?.trim() ? params.unstagedDiff : ''

  if ((params.scope === 'staged' || params.scope === 'all') && staged) {
    sections.push(formatGitDiffSection(`Git Diff: Staged Changes${suffix}`, staged))
  }
  if ((params.scope === 'unstaged' || params.scope === 'all') && unstaged) {
    sections.push(formatGitDiffSection(`Git Diff: Unstaged Changes${suffix}`, unstaged))
  }

  return sanitizeForClipboard(sections.join('\n'))
}

export async function resolveGitRepoRoot(
  cwd: string,
  options?: {
    timeoutMs?: number
    execGit?: GitCommandRunner
  }
): Promise<{ ok: true; repoRoot: string } | { ok: false; kind: GitDiffErrorKind; message: string }> {
  const runner = options?.execGit ?? defaultGitCommandRunner
  const timeoutMs = options?.timeoutMs ?? DEFAULT_GIT_DIFF_TIMEOUT_MS
  try {
    const { stdout } = await runner(['rev-parse', '--show-toplevel'], {
      cwd,
      timeoutMs,
      maxBufferBytes: 1024 * 1024
    })
    const repoRoot = stdout.trim()
    if (!repoRoot) {
      return { ok: false, kind: 'not_a_git_repo', message: 'Not a git repository' }
    }
    return { ok: true, repoRoot }
  } catch (error) {
    const classified = classifyGitError(error)
    return { ok: false, kind: classified.kind, message: classified.message }
  }
}

export async function runGitDiff(options: RunGitDiffOptions): Promise<GitDiffResult> {
  const runner = options.execGit ?? defaultGitCommandRunner
  const maxLength = options.maxLength ?? MAX_CONTENT_LENGTH
  const timeoutMs = options.timeoutMs ?? DEFAULT_GIT_DIFF_TIMEOUT_MS
  const maxBufferBytes = resolveGitBufferLimit(maxLength, options.maxBufferBytes)

  const rootRes = await resolveGitRepoRoot(options.cwd, { timeoutMs, execGit: runner })
  if (!rootRes.ok) {
    return { status: 'error', kind: rootRes.kind, message: rootRes.message }
  }

  const repoRoot = rootRes.repoRoot
  const scopedPaths =
    options.filePaths && options.filePaths.length > 0 ? validateRelativeGitPaths(repoRoot, options.filePaths) : []

  const runSingleScope = async (
    singleScope: 'staged' | 'unstaged'
  ): Promise<{ ok: true; filtered: FilteredDiffResult } | { ok: false; kind: GitDiffErrorKind; message: string }> => {
    try {
      const args = buildGitDiffArgs(singleScope, scopedPaths)
      const { stdout } = await runner(args, { cwd: repoRoot, timeoutMs, maxBufferBytes })
      return { ok: true, filtered: filterSensitiveDiffSections(stdout) }
    } catch (error) {
      const classified = classifyGitError(error)
      return { ok: false, kind: classified.kind, message: classified.message }
    }
  }

  let stagedDiff = ''
  let unstagedDiff = ''
  let includedFileCount = 0
  let skippedSensitiveCount = 0

  if (options.scope === 'staged' || options.scope === 'all') {
    const res = await runSingleScope('staged')
    if (!res.ok) {
      if (res.kind === 'too_large') {
        return { status: 'too_large', scope: options.scope, repoRoot }
      }
      return { status: 'error', kind: res.kind, message: res.message }
    }
    stagedDiff = res.filtered.filteredDiff
    includedFileCount += res.filtered.includedFileCount
    skippedSensitiveCount += res.filtered.skippedSensitiveCount
  }

  if (options.scope === 'unstaged' || options.scope === 'all') {
    const res = await runSingleScope('unstaged')
    if (!res.ok) {
      if (res.kind === 'too_large') {
        return { status: 'too_large', scope: options.scope, repoRoot }
      }
      return { status: 'error', kind: res.kind, message: res.message }
    }
    unstagedDiff = res.filtered.filteredDiff
    includedFileCount += res.filtered.includedFileCount
    skippedSensitiveCount += res.filtered.skippedSensitiveCount
  }

  if (!stagedDiff && !unstagedDiff) {
    return { status: 'empty', scope: options.scope, repoRoot, skippedSensitiveCount }
  }

  const formatted = formatGitDiffOutput({
    scope: options.scope,
    stagedDiff,
    unstagedDiff,
    scopedPaths
  })

  if (Buffer.byteLength(formatted, 'utf8') > maxLength) {
    return { status: 'too_large', scope: options.scope, repoRoot }
  }

  return {
    status: 'ok',
    content: formatted,
    scope: options.scope,
    repoRoot,
    includedFileCount,
    skippedSensitiveCount,
    scopedPaths
  }
}
