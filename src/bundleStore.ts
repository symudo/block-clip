import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { StackEntry } from './clipStackStore'
import { normalizePathKey } from './formatter'

export const BUNDLE_DIR_NAME = '.blockclip'
export const BUNDLE_FILE_NAME = 'bundles.json'
export const BUNDLE_SCHEMA_VERSION = 1

export interface BundleEntry {
  path: string
  isSnippet: boolean
  language?: string
  lineRange?: string
  snippetContent?: string
  previewText?: string
}

export interface ClipBundle {
  name: string
  updatedAt: string
  entries: BundleEntry[]
}

export interface BundleFile {
  version: number
  bundles: ClipBundle[]
}

export type BundleReadResult =
  | { status: 'ok'; bundles: ClipBundle[] }
  | { status: 'not_found'; bundles: ClipBundle[] }
  | { status: 'error'; bundles: ClipBundle[]; message: string }

/**
 * Normalizes a workspace-relative path to POSIX format.
 * Rejects empty paths, absolute paths, and parent directory traversal (`..`).
 */
export function normalizeBundleRelativePath(rawPath: string): string | null {
  if (typeof rawPath !== 'string') {
    return null
  }
  const trimmed = rawPath.trim()
  if (!trimmed) {
    return null
  }

  // Reject Windows drive roots (e.g., C:\...) or UNC paths
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\')) {
    return null
  }

  let normalized = trimmed.replace(/\\/g, '/')
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2)
  }
  if (normalized.startsWith('/')) {
    return null
  }

  const segments = normalized.split('/').filter((s) => s.length > 0 && s !== '.')
  if (segments.length === 0 || segments.some((s) => s === '..')) {
    return null
  }

  return segments.join('/')
}

/**
 * Converts an absolute file path to a normalized POSIX workspace-relative path.
 * Returns null if the file is outside the workspace root or cannot be normalized.
 */
export function toWorkspaceRelativePath(workspaceRoot: string, fsPath: string): string | null {
  if (!workspaceRoot || !fsPath) {
    return null
  }
  const rel = path.relative(workspaceRoot, fsPath)
  if (!rel || path.isAbsolute(rel)) {
    return null
  }
  return normalizeBundleRelativePath(rel)
}

/**
 * Resolves a normalized POSIX workspace-relative path safely within workspaceRoot.
 * Returns null if the path is invalid or escapes workspaceRoot.
 */
export function resolveWorkspacePath(workspaceRoot: string, relativePath: string): string | null {
  const normalized = normalizeBundleRelativePath(relativePath)
  if (!normalized || !workspaceRoot) {
    return null
  }
  const resolvedRoot = path.resolve(workspaceRoot)
  const resolvedTarget = path.resolve(resolvedRoot, ...normalized.split('/'))
  const relCheck = path.relative(resolvedRoot, resolvedTarget)
  if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    return null
  }
  return resolvedTarget
}

export function getBundleFilePath(workspaceRoot: string): string {
  return path.join(workspaceRoot, BUNDLE_DIR_NAME, BUNDLE_FILE_NAME)
}

export function createBundleEntriesFromStack(workspaceRoot: string, items: StackEntry[]): BundleEntry[] {
  const entries: BundleEntry[] = []
  const seenWholeFileKeys = new Set<string>()

  for (const item of items) {
    if (!item.fsPath || item.fsPath.startsWith('untitled:')) {
      continue
    }
    const relPath = toWorkspaceRelativePath(workspaceRoot, item.fsPath)
    if (!relPath) {
      continue
    }

    if (!item.isSnippet) {
      const key = normalizePathKey(relPath)
      if (seenWholeFileKeys.has(key)) {
        continue
      }
      seenWholeFileKeys.add(key)
      entries.push({
        path: relPath,
        isSnippet: false
      })
    } else {
      entries.push({
        path: relPath,
        isSnippet: true,
        language: item.language,
        lineRange: item.lineRange,
        snippetContent: item.snippetContent ?? '',
        previewText: item.previewText
      })
    }
  }

  return entries
}

function parseBundleEntry(raw: unknown): BundleEntry | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const record = raw as Record<string, unknown>
  const normalizedPath = normalizeBundleRelativePath(typeof record.path === 'string' ? record.path : '')
  if (!normalizedPath) {
    return null
  }

  const isSnippet = record.isSnippet === true
  if (!isSnippet) {
    return {
      path: normalizedPath,
      isSnippet: false
    }
  }

  return {
    path: normalizedPath,
    isSnippet: true,
    language: typeof record.language === 'string' && record.language.trim() ? record.language : undefined,
    lineRange: typeof record.lineRange === 'string' && record.lineRange.trim() ? record.lineRange : undefined,
    snippetContent: typeof record.snippetContent === 'string' ? record.snippetContent : '',
    previewText: typeof record.previewText === 'string' ? record.previewText : undefined
  }
}

export function parseBundleFile(rawJson: string): BundleReadResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch (error) {
    return {
      status: 'error',
      bundles: [],
      message: error instanceof Error ? error.message : String(error)
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      status: 'error',
      bundles: [],
      message: 'Bundle file root must be a JSON object.'
    }
  }

  const root = parsed as Record<string, unknown>
  if (!Array.isArray(root.bundles)) {
    return {
      status: 'error',
      bundles: [],
      message: 'Bundle file must contain a "bundles" array.'
    }
  }

  const bundles: ClipBundle[] = []
  const seenNames = new Set<string>()

  for (const rawBundle of root.bundles) {
    if (!rawBundle || typeof rawBundle !== 'object') {
      continue
    }
    const obj = rawBundle as Record<string, unknown>
    const name = typeof obj.name === 'string' ? obj.name.trim() : ''
    if (!name || seenNames.has(name)) {
      continue
    }
    if (!Array.isArray(obj.entries)) {
      continue
    }

    const entries: BundleEntry[] = []
    for (const rawEntry of obj.entries) {
      const parsedEntry = parseBundleEntry(rawEntry)
      if (parsedEntry) {
        entries.push(parsedEntry)
      }
    }

    seenNames.add(name)
    bundles.push({
      name,
      updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? obj.updatedAt : new Date(0).toISOString(),
      entries
    })
  }

  return { status: 'ok', bundles }
}

export function serializeBundleFile(bundles: ClipBundle[]): string {
  const fileData: BundleFile = {
    version: BUNDLE_SCHEMA_VERSION,
    bundles
  }
  return `${JSON.stringify(fileData, null, 2)}\n`
}

export function upsertBundle(
  existing: ClipBundle[],
  name: string,
  entries: BundleEntry[],
  updatedAt: string = new Date().toISOString()
): ClipBundle[] {
  const trimmedName = name.trim()
  const nextBundle: ClipBundle = {
    name: trimmedName,
    updatedAt,
    entries
  }
  const index = existing.findIndex((b) => b.name === trimmedName)
  if (index >= 0) {
    const updated = [...existing]
    updated[index] = nextBundle
    return updated
  }
  return [...existing, nextBundle]
}

export function removeBundle(existing: ClipBundle[], name: string): { bundles: ClipBundle[]; removed: boolean } {
  const trimmedName = name.trim()
  const filtered = existing.filter((b) => b.name !== trimmedName)
  return {
    bundles: filtered,
    removed: filtered.length < existing.length
  }
}

export async function readWorkspaceBundles(workspaceRoot: string): Promise<BundleReadResult> {
  const filePath = getBundleFilePath(workspaceRoot)
  let raw: string
  try {
    raw = await fs.readFile(filePath, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ENOENT') {
      return { status: 'not_found', bundles: [] }
    }
    return {
      status: 'error',
      bundles: [],
      message: error instanceof Error ? error.message : String(error)
    }
  }
  return parseBundleFile(raw)
}

export async function saveWorkspaceBundle(
  workspaceRoot: string,
  name: string,
  entries: BundleEntry[],
  updatedAt: string = new Date().toISOString()
): Promise<{ ok: true; bundles: ClipBundle[] } | { ok: false; message: string }> {
  const trimmedName = name.trim()
  if (!trimmedName) {
    return { ok: false, message: 'Bundle name cannot be empty.' }
  }

  const readResult = await readWorkspaceBundles(workspaceRoot)
  if (readResult.status === 'error') {
    return { ok: false, message: readResult.message }
  }

  const nextBundles = upsertBundle(readResult.bundles, trimmedName, entries, updatedAt)
  const filePath = getBundleFilePath(workspaceRoot)
  try {
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    await fs.writeFile(filePath, serializeBundleFile(nextBundles), 'utf8')
    return { ok: true, bundles: nextBundles }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function deleteWorkspaceBundle(
  workspaceRoot: string,
  name: string
): Promise<{ ok: true; removed: boolean; bundles: ClipBundle[] } | { ok: false; message: string }> {
  const readResult = await readWorkspaceBundles(workspaceRoot)
  if (readResult.status === 'error') {
    return { ok: false, message: readResult.message }
  }
  if (readResult.status === 'not_found') {
    return { ok: true, removed: false, bundles: [] }
  }

  const { bundles: nextBundles, removed } = removeBundle(readResult.bundles, name)
  if (!removed) {
    return { ok: true, removed: false, bundles: readResult.bundles }
  }

  const filePath = getBundleFilePath(workspaceRoot)
  try {
    await fs.writeFile(filePath, serializeBundleFile(nextBundles), 'utf8')
    return { ok: true, removed: true, bundles: nextBundles }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}
