import * as path from 'node:path'

export const DEFAULT_MAX_CONTENT_SIZE_MB = 50
export const MAX_CONTENT_LENGTH = DEFAULT_MAX_CONTENT_SIZE_MB * 1024 * 1024
export const BLOCK_SEPARATOR = '\n\n---\n\n'

export type OutputFormat = 'markdown' | 'xml' | 'json' | 'plain'
export type DirectoryTreeMode = 'auto' | 'always' | 'never'

export const DEFAULT_OUTPUT_FORMAT: OutputFormat = 'markdown'
export const DEFAULT_INCLUDE_DIRECTORY_TREE: DirectoryTreeMode = 'auto'

export interface ExportEntry {
  relativePath: string
  language: string
  content: string
  lineRange?: string
  binary: boolean
}

export interface FormatDocumentOptions {
  outputFormat?: OutputFormat
  includeDirectoryTree?: DirectoryTreeMode
  isFolderCopy?: boolean
}

export function resolveOutputFormat(value: unknown): OutputFormat {
  if (value === 'markdown' || value === 'xml' || value === 'json' || value === 'plain') {
    return value
  }
  return DEFAULT_OUTPUT_FORMAT
}

export function resolveIncludeDirectoryTree(value: unknown): DirectoryTreeMode {
  if (value === 'auto' || value === 'always' || value === 'never') {
    return value
  }
  return DEFAULT_INCLUDE_DIRECTORY_TREE
}

export function shouldIncludeDirectoryTree(mode: DirectoryTreeMode, itemCount: number, isFolderCopy = false): boolean {
  if (itemCount <= 0) {
    return false
  }
  if (mode === 'always') {
    return true
  }
  if (mode === 'never') {
    return false
  }
  return isFolderCopy || itemCount >= 2
}

/**
 * 将用户配置的 MB 上限换算为最大字符/字节数。
 * 0 或负数表示无限制（Number.MAX_SAFE_INTEGER）；非有限数字回退默认值。
 */
export function resolveMaxContentLength(sizeMB: number): number {
  if (!Number.isFinite(sizeMB)) {
    return MAX_CONTENT_LENGTH
  }
  if (sizeMB <= 0) {
    return Number.MAX_SAFE_INTEGER
  }
  return Math.floor(sizeMB * 1024 * 1024)
}

export const binaryFileExtensions = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'bmp',
  'svg',
  'mp3',
  'wav',
  'ogg',
  'flac',
  'mp4',
  'webm',
  'mkv',
  'avi',
  'mov',
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'zip',
  'rar',
  '7z',
  'gz',
  'tar',
  'bz2',
  'exe',
  'dll',
  'so',
  'dylib',
  'app',
  'dmg',
  'class',
  'jar',
  'war',
  'ear',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  'db',
  'sqlite',
  'sqlite3',
  'bin',
  'dat',
  'ldb',
  'sst',
  'wal',
  'shm',
  'idx',
  'pack',
  'wasm',
  'node',
  'pyc',
  'pyo',
  'o',
  'a',
  'lib',
  'pdb',
  'hprof',
  'parquet',
  'avro',
  'pb',
  'lockb',
  'ds_store'
])

const sensitiveExtensions = new Set(['pem', 'key', 'p12', 'pfx', 'jks', 'keystore'])

const sensitiveExactNames = new Set(['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', '.npmrc', '.pypirc', '.netrc'])

const safeEnvSuffixes = ['.example', '.sample', '.template', '.dist']

const fileNameToLanguageMap: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  gnumakefile: 'makefile',
  'cmakelists.txt': 'cmake',
  gemfile: 'ruby',
  rakefile: 'ruby',
  vagrantfile: 'ruby',
  jenkinsfile: 'groovy',
  justfile: 'just'
}

export const extensionToLanguageMap: Record<string, string> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  jsx: 'javascriptreact',
  tsx: 'typescriptreact',
  py: 'python',
  rs: 'rust',
  rb: 'ruby',
  cs: 'csharp',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  yaml: 'yaml',
  json: 'json',
  jsonc: 'jsonc',
  html: 'html',
  htm: 'html',
  css: 'css',
  scss: 'scss',
  sass: 'sass',
  less: 'less',
  vue: 'vue',
  svelte: 'svelte',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  cpp: 'cpp',
  c: 'c',
  h: 'c',
  hpp: 'cpp',
  sql: 'sql',
  md: 'markdown',
  xml: 'xml',
  toml: 'toml',
  dockerfile: 'dockerfile'
}

/**
 * 归一化路径用于相等性比较（在 Windows 上兼容盘符及大小写差异）。
 */
export function normalizePathKey(filePath: string, isCaseInsensitive: boolean = process.platform === 'win32'): string {
  const normalized = filePath.replace(/\\/g, '/')
  return isCaseInsensitive ? normalized.toLowerCase() : normalized
}

export function isBinaryFile(filePath: string): boolean {
  const baseName = path.basename(filePath).toLowerCase()
  if (baseName === '.ds_store') {
    return true
  }
  const extension = path.extname(baseName).substring(1)
  return binaryFileExtensions.has(extension)
}

/**
 * 与 Git 相同的内容级二进制探测：扫描前 sampleSize（默认 8KB）字节中是否包含 NUL (0x00) 空字节。
 * 彻底识别无扩展名或未知后缀的数据/数据库/缓存文件，防止写入系统剪贴板时触发 NUL 截断。
 */
export function isBinaryBuffer(bytes: Uint8Array, sampleSize = 8192): boolean {
  const limit = Math.min(bytes.length, sampleSize)
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 0) {
      return true
    }
  }
  return false
}

/**
 * 写入系统剪贴板前的兜底清洗：移除任何 NUL (\0) 字符，防止 Windows CF_UNICODETEXT 剪贴板截断后续文本。
 */
export function sanitizeForClipboard(text: string): string {
  return text.includes('\u0000') ? text.split('\u0000').join('') : text
}

/**
 * 判断是否为常见敏感文件（如 .env、密钥证书等）。
 * 保留 .env.example / .env.sample / .env.template / .env.dist 模板文件。
 */
export function isSensitiveFile(filePath: string): boolean {
  const baseName = path.basename(filePath).toLowerCase()

  if (sensitiveExactNames.has(baseName)) {
    return true
  }

  if (baseName === '.env' || baseName.startsWith('.env.')) {
    return !safeEnvSuffixes.some((suffix) => baseName.endsWith(suffix))
  }

  const extension = path.extname(baseName).substring(1)
  return sensitiveExtensions.has(extension)
}

export function getLanguage(filePath: string, knownLanguageId?: string): string {
  if (knownLanguageId && knownLanguageId !== 'plaintext') {
    return knownLanguageId
  }

  const baseName = path.basename(filePath).toLowerCase()
  if (fileNameToLanguageMap[baseName]) {
    return fileNameToLanguageMap[baseName]
  }
  if (baseName.startsWith('dockerfile.')) {
    return 'dockerfile'
  }

  const extension = path.extname(baseName).substring(1)
  if (extension) {
    return extensionToLanguageMap[extension] || extension
  }
  return 'plaintext'
}

export function getCodeFence(content: string): string {
  const matches = content.match(/`{3,}/g)
  if (!matches) {
    return '```'
  }
  let maxBackticks = 3
  for (const match of matches) {
    if (match.length >= maxBackticks) {
      maxBackticks = match.length + 1
    }
  }
  return '`'.repeat(maxBackticks)
}

/**
 * 计算人类可读的行号范围（1-based），自动修正跨行选区停在下一行行首导致的 Off-by-one 问题。
 */
export function formatLineRange(startLineZeroBased: number, endLineZeroBased: number, endCharacter: number): string {
  const startLine = startLineZeroBased + 1
  let endLine = endLineZeroBased + 1
  if (endLineZeroBased > startLineZeroBased && endCharacter === 0) {
    endLine -= 1
  }
  if (endLine < startLine) {
    endLine = startLine
  }
  return startLine === endLine ? `line ${startLine}` : `lines ${startLine}-${endLine}`
}

/**
 * 轻量级 Token 粗略估算（零外部依赖）：
 * ASCII 约 4 字符 ≈ 1 token，非 ASCII（如中日韩文字）约 1.5 字符 ≈ 1 token。
 */
export function estimateTokens(text: string): number {
  if (!text) {
    return 0
  }
  let asciiCount = 0
  let nonAsciiCount = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) <= 0x7f) {
      asciiCount++
    } else {
      nonAsciiCount++
    }
  }
  return Math.max(1, Math.ceil(asciiCount / 4 + nonAsciiCount / 1.5))
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function formatTokenCount(tokens: number): string {
  if (tokens >= 1000) {
    return `~${(tokens / 1000).toFixed(1)}k tokens`
  }
  return `~${tokens} tokens`
}

export function formatStats(text: string): string {
  const byteSize = Buffer.byteLength(text, 'utf8')
  const tokens = estimateTokens(text)
  return `${formatBytes(byteSize)}, ${formatTokenCount(tokens)}`
}

export function formatFileBlock(relativePath: string, language: string, content: string, lineRange?: string): string {
  const header = lineRange ? `File: ${relativePath} (${lineRange})` : `File: ${relativePath}`
  const fence = getCodeFence(content)
  return `${header}\n\n${fence}${language}\n${content}\n${fence}\n`
}

interface DirectoryTreeNode {
  name: string
  children: Map<string, DirectoryTreeNode>
}

function compareTreeNodes(a: DirectoryTreeNode, b: DirectoryTreeNode): number {
  const aIsDir = a.children.size > 0
  const bIsDir = b.children.size > 0
  if (aIsDir !== bIsDir) {
    return aIsDir ? -1 : 1
  }
  if (a.name < b.name) {
    return -1
  }
  if (a.name > b.name) {
    return 1
  }
  return 0
}

function renderTreeChildren(childrenMap: Map<string, DirectoryTreeNode>, prefix: string, lines: string[]): void {
  const children = Array.from(childrenMap.values()).sort(compareTreeNodes)
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    const isLast = i === children.length - 1
    const connector = isLast ? '└── ' : '├── '
    const isDir = child.children.size > 0
    lines.push(`${prefix}${connector}${isDir ? `${child.name}/` : child.name}`)
    if (isDir) {
      renderTreeChildren(child.children, `${prefix}${isLast ? '    ' : '│   '}`, lines)
    }
  }
}

/**
 * 根据实际包含的相对路径列表生成确定性、按目录优先字典序排列的 ASCII 目录树。
 */
export function buildDirectoryTree(relativePaths: readonly string[]): string {
  const root: DirectoryTreeNode = { name: '', children: new Map() }

  for (const rawPath of relativePaths) {
    const segments = rawPath
      .replace(/\\/g, '/')
      .split('/')
      .filter((seg) => seg.length > 0 && seg !== '.')
    if (segments.length === 0) {
      continue
    }
    let current = root
    for (const seg of segments) {
      let next = current.children.get(seg)
      if (!next) {
        next = { name: seg, children: new Map() }
        current.children.set(seg, next)
      }
      current = next
    }
  }

  if (root.children.size === 0) {
    return ''
  }

  const lines: string[] = []
  renderTreeChildren(root.children, '', lines)
  return lines.join('\n')
}

function stripInvalidXmlChars(text: string): string {
  let result = ''
  let lastIndex = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    const isInvalid = code <= 0x08 || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f)
    if (isInvalid) {
      if (i > lastIndex) {
        result += text.slice(lastIndex, i)
      }
      lastIndex = i + 1
    }
  }
  if (lastIndex === 0) {
    return text
  }
  if (lastIndex < text.length) {
    result += text.slice(lastIndex)
  }
  return result
}

export function escapeXmlText(text: string): string {
  const cleaned = stripInvalidXmlChars(text)
  return cleaned.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function escapeXmlAttr(value: string): string {
  return escapeXmlText(value).replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

const XML_WRAPPER_PREFIX = '<blockclip>\n<files>\n'
const XML_WRAPPER_SUFFIX = '\n</files>\n</blockclip>\n'
const JSON_WRAPPER_PREFIX = '{\n  "files": [\n'
const JSON_WRAPPER_SUFFIX = '\n  ]\n}\n'
const PLAIN_DIVIDER = '================'

export function getDocumentWrapperOverhead(outputFormat: OutputFormat): number {
  switch (outputFormat) {
    case 'markdown':
      return 0
    case 'plain':
      return 1
    case 'xml':
      return XML_WRAPPER_PREFIX.length + XML_WRAPPER_SUFFIX.length
    case 'json':
      return JSON_WRAPPER_PREFIX.length + JSON_WRAPPER_SUFFIX.length
  }
}

export function getItemSeparator(outputFormat: OutputFormat): string {
  switch (outputFormat) {
    case 'markdown':
      return BLOCK_SEPARATOR
    case 'plain':
      return '\n\n'
    case 'xml':
      return '\n'
    case 'json':
      return ',\n'
  }
}

export function formatEntry(entry: ExportEntry, outputFormat: OutputFormat = DEFAULT_OUTPUT_FORMAT): string {
  const cleanContent = sanitizeForClipboard(entry.content)
  switch (outputFormat) {
    case 'markdown':
      if (entry.binary) {
        return `File: ${entry.relativePath}\n`
      }
      return formatFileBlock(entry.relativePath, entry.language, cleanContent, entry.lineRange)
    case 'xml': {
      const pathAttr = escapeXmlAttr(entry.relativePath)
      const linesAttr = entry.lineRange ? ` lines="${escapeXmlAttr(entry.lineRange)}"` : ''
      if (entry.binary) {
        return `<file path="${pathAttr}"${linesAttr} binary="true" />`
      }
      const langAttr = escapeXmlAttr(entry.language)
      return `<file path="${pathAttr}" language="${langAttr}"${linesAttr}>\n${escapeXmlText(cleanContent)}\n</file>`
    }
    case 'json': {
      const jsonObj: Record<string, unknown> = {
        path: entry.relativePath,
        language: entry.language
      }
      if (entry.lineRange !== undefined) {
        jsonObj.lineRange = entry.lineRange
      }
      jsonObj.binary = entry.binary
      jsonObj.content = entry.binary ? '' : cleanContent
      return JSON.stringify(jsonObj, null, 2)
        .split('\n')
        .map((line) => `    ${line}`)
        .join('\n')
    }
    case 'plain': {
      if (entry.binary) {
        return `${PLAIN_DIVIDER}\nFile: ${entry.relativePath} (binary)\n${PLAIN_DIVIDER}`
      }
      const header = entry.lineRange
        ? `File: ${entry.relativePath} (${entry.lineRange})`
        : `File: ${entry.relativePath}`
      return `${PLAIN_DIVIDER}\n${header}\n${PLAIN_DIVIDER}\n${cleanContent}`
    }
  }
}

export function formatDirectoryTreeSection(tree: string, outputFormat: OutputFormat): string {
  if (!tree) {
    return ''
  }
  switch (outputFormat) {
    case 'markdown': {
      const fence = getCodeFence(tree)
      return `Directory Structure:\n\n${fence}text\n${tree}\n${fence}\n`
    }
    case 'xml':
      return `<directory_structure>\n${escapeXmlText(tree)}\n</directory_structure>`
    case 'json':
      return `  "directoryTree": ${JSON.stringify(tree)},`
    case 'plain':
      return `${PLAIN_DIVIDER}\nDirectory Structure\n${PLAIN_DIVIDER}\n${tree}`
  }
}

export function getDirectoryTreeOverhead(relativePaths: readonly string[], outputFormat: OutputFormat): number {
  const tree = buildDirectoryTree(relativePaths)
  if (!tree) {
    return 0
  }
  const section = formatDirectoryTreeSection(tree, outputFormat)
  switch (outputFormat) {
    case 'markdown':
      return section.length + BLOCK_SEPARATOR.length
    case 'plain':
      return section.length + 2
    case 'xml':
    case 'json':
      return section.length + 1
  }
}

export function assembleFormattedDocument(
  formattedEntries: readonly string[],
  relativePaths: readonly string[],
  options?: FormatDocumentOptions
): string {
  if (formattedEntries.length === 0) {
    return ''
  }
  const outputFormat = options?.outputFormat ?? DEFAULT_OUTPUT_FORMAT
  const includeMode = options?.includeDirectoryTree ?? DEFAULT_INCLUDE_DIRECTORY_TREE
  const includeTree = shouldIncludeDirectoryTree(includeMode, formattedEntries.length, options?.isFolderCopy ?? false)
  const tree = includeTree ? buildDirectoryTree(relativePaths) : ''
  const treeSection = tree ? formatDirectoryTreeSection(tree, outputFormat) : ''
  const body = formattedEntries.join(getItemSeparator(outputFormat))

  let output: string
  switch (outputFormat) {
    case 'markdown':
      output = treeSection ? `${treeSection}${BLOCK_SEPARATOR}${body}` : body
      break
    case 'plain':
      output = `${treeSection ? `${treeSection}\n\n${body}` : body}\n`
      break
    case 'xml': {
      const parts = ['<blockclip>']
      if (treeSection) {
        parts.push(treeSection)
      }
      parts.push('<files>')
      parts.push(body)
      parts.push('</files>')
      parts.push('</blockclip>\n')
      output = parts.join('\n')
      break
    }
    case 'json': {
      const parts = ['{']
      if (treeSection) {
        parts.push(treeSection)
      }
      parts.push('  "files": [')
      parts.push(body)
      parts.push('  ]')
      parts.push('}\n')
      output = parts.join('\n')
      break
    }
  }
  return sanitizeForClipboard(output)
}

export function formatDocument(entries: readonly ExportEntry[], options?: FormatDocumentOptions): string {
  if (entries.length === 0) {
    return ''
  }
  const outputFormat = options?.outputFormat ?? DEFAULT_OUTPUT_FORMAT
  const formattedEntries = entries.map((entry) => formatEntry(entry, outputFormat))
  const relativePaths = entries.map((entry) => entry.relativePath)
  return assembleFormattedDocument(formattedEntries, relativePaths, options)
}
