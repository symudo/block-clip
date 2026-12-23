import {
  estimateBlockClipForChat,
  isSensitivePath,
  mergeParsedFiles,
  normalizePath,
  parseBlockClipText
} from '../../../shared/blockclipParser'
import { bytesToBase64 } from '../../../shared/chunkCodec'
import {
  formatBytes,
  getMimeType,
  inferArchiveFileName,
  makeTextFileName,
  utf8ByteLength
} from '../../../shared/fileNaming'
import { buildSingleMarkdownText } from '../../../shared/markdownPacker'
import type { ExportFormat, IdeInstanceSummary, PackSource, UploadMode } from '../../../shared/protocol'
import { buildZipArchive } from '../../../shared/zipBuilder'
import { extApi, sendRuntimeMessage } from '../shared/browserApi'
import type { HostStatusResponse, InstancesResponse, PackResultResponse } from '../shared/messages'
import { DEFAULT_SETTINGS, type ExtensionSettings } from '../shared/settings'

const isDemoMode = new URLSearchParams(location.search).get('demo') === '1'

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.vscode',
  '.idea',
  '.next',
  '.nuxt',
  '__pycache__',
  '.venv',
  'venv',
  'target'
])

const BINARY_EXTS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'bmp',
  'mp3',
  'wav',
  'mp4',
  'webm',
  'mov',
  'pdf',
  'zip',
  'rar',
  '7z',
  'gz',
  'tar',
  'exe',
  'dll',
  'so',
  'dylib',
  'class',
  'jar',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'db',
  'sqlite',
  'wasm',
  'pyc',
  'lockb',
  'ds_store'
])

interface WorkspaceFileItem {
  id: string
  relativePath: string
  language: string
  content: string
  isBinary: boolean
  isSensitive: boolean
  snippetCount: number
  byteLength: number
}

const DEMO_ITEMS: WorkspaceFileItem[] = [
  {
    id: 'demo-1',
    relativePath: 'src/extension.ts',
    language: 'typescript',
    content: 'export function activate() {\n  console.log("BlockClip ready")\n}\n',
    isBinary: false,
    isSensitive: false,
    snippetCount: 1,
    byteLength: 64
  },
  {
    id: 'demo-2',
    relativePath: 'src/clipStack.ts',
    language: 'typescript',
    content: 'export class ClipStackManager {}\n',
    isBinary: false,
    isSensitive: false,
    snippetCount: 2,
    byteLength: 33
  },
  {
    id: 'demo-3',
    relativePath: '.env.local',
    language: 'dotenv',
    content: 'SECRET_TOKEN=demo\n',
    isBinary: false,
    isSensitive: true,
    snippetCount: 1,
    byteLength: 18
  }
]

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T

let settings: ExtensionSettings = { ...DEFAULT_SETTINGS }
let items: WorkspaceFileItem[] = []
const uncheckedIds = new Set<string>()
let itemSeq = 0

// Optional IDE bridge state (never auto-connected on startup)
let ideInstances: IdeInstanceSummary[] = []
let selectedInstanceId = ''

function setStatus(text: string): void {
  $('status-bar').textContent = text
}

function getExtensionId(): string {
  try {
    return extApi?.runtime?.id || '<YOUR_EXTENSION_ID>'
  } catch {
    return '<YOUR_EXTENSION_ID>'
  }
}

function buildInstallCommand(): string {
  const extId = getExtensionId()
  if (/firefox/i.test(navigator.userAgent)) {
    return 'powershell -ExecutionPolicy Bypass -File .\\install-windows.ps1'
  }
  return `powershell -ExecutionPolicy Bypass -File .\\install-windows.ps1 -ChromeExtensionId "${extId}"`
}

function inferLanguage(relPath: string): string {
  const base = (relPath.split('/').pop() || '').toLowerCase()
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'dockerfile'
  if (base === 'makefile') return 'makefile'
  const ext = base.includes('.') ? base.split('.').pop() || '' : ''
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    jsx: 'jsx',
    mjs: 'javascript',
    cjs: 'javascript',
    py: 'python',
    java: 'java',
    kt: 'kotlin',
    go: 'go',
    rs: 'rust',
    c: 'c',
    cpp: 'cpp',
    h: 'c',
    cs: 'csharp',
    json: 'json',
    md: 'markdown',
    yml: 'yaml',
    yaml: 'yaml',
    html: 'html',
    css: 'css',
    scss: 'scss',
    vue: 'vue',
    sql: 'sql',
    sh: 'bash',
    ps1: 'powershell',
    xml: 'xml',
    toml: 'toml'
  }
  return map[ext] || ext || 'plaintext'
}

function shouldIgnoreRelativePath(relPath: string): boolean {
  const parts = normalizePath(relPath).split('/')
  return parts.some((seg) => IGNORED_DIRS.has(seg))
}

function looksBinaryByName(relPath: string): boolean {
  const base = (relPath.split('/').pop() || '').toLowerCase()
  const ext = base.includes('.') ? base.split('.').pop() || '' : ''
  return BINARY_EXTS.has(ext)
}

function hasNullByte(bytes: Uint8Array): boolean {
  const len = Math.min(bytes.byteLength, 8192)
  for (let i = 0; i < len; i++) {
    if (bytes[i] === 0) return true
  }
  return false
}

function triggerDownload(bytes: Uint8Array, fileName: string, mimeType: string): void {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const blob = new Blob([buf], { type: mimeType || 'application/octet-stream' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function mergeIntoWorkspace(incoming: WorkspaceFileItem[]): number {
  const byPath = new Map<string, number>()
  items.forEach((it, idx) => byPath.set(it.relativePath, idx))
  let added = 0

  for (const next of incoming) {
    const clean = normalizePath(next.relativePath)
    if (!clean) continue
    const normalized: WorkspaceFileItem = {
      ...next,
      relativePath: clean,
      isSensitive: isSensitivePath(clean)
    }
    const existingIdx = byPath.get(clean)
    if (existingIdx !== undefined) {
      const oldId = items[existingIdx].id
      uncheckedIds.delete(oldId)
      items[existingIdx] = normalized
    } else {
      byPath.set(clean, items.length)
      items.push(normalized)
      added++
    }
    if (normalized.isSensitive && settings.excludeSensitiveByDefault) {
      uncheckedIds.add(normalized.id)
    }
  }
  renderFileList()
  return added
}

function importBlockClipText(rawText: string, switchToPackTab = false): number {
  const parsed = parseBlockClipText(rawText)
  const merged = mergeParsedFiles(parsed)
  if (merged.length === 0) return 0

  const nextItems: WorkspaceFileItem[] = merged.map((m) => ({
    id: `bc_${++itemSeq}`,
    relativePath: m.relativePath,
    language: m.language,
    content: m.content,
    isBinary: m.isBinary,
    isSensitive: m.isSensitive,
    snippetCount: m.snippetCount,
    byteLength: utf8ByteLength(m.content)
  }))
  mergeIntoWorkspace(nextItems)

  if (switchToPackTab) {
    activateTab('pack')
  }
  setStatus(`✅ 已解析 ${merged.length} 个代码文件到文件树（当前共 ${items.length} 个）`)
  return merged.length
}

async function importLocalFiles(fileList: FileList | File[]): Promise<void> {
  const list = Array.from(fileList)
  if (list.length === 0) return

  // If a single .txt/.md file contains BlockClip formatted text, offer/auto-parse it!
  if (list.length === 1 && /\.(txt|md|markdown)$/i.test(list[0].name)) {
    const singleText = await list[0].text()
    const probe = estimateBlockClipForChat(singleText, 120)
    if (probe.match) {
      importBlockClipText(singleText)
      return
    }
  }

  const incoming: WorkspaceFileItem[] = []
  let skippedIgnored = 0

  for (const file of list) {
    const rawRel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name
    const rel = normalizePath(rawRel)
    if (!rel) continue
    if (shouldIgnoreRelativePath(rel)) {
      skippedIgnored++
      continue
    }

    if (looksBinaryByName(rel)) {
      if (settings.skipBinaryPlaceholders) {
        skippedIgnored++
        continue
      }
      incoming.push({
        id: `file_${++itemSeq}`,
        relativePath: rel,
        language: 'plaintext',
        content: `[Binary file omitted: ${rel}]\n`,
        isBinary: true,
        isSensitive: isSensitivePath(rel),
        snippetCount: 1,
        byteLength: file.size
      })
      continue
    }

    const buf = new Uint8Array(await file.arrayBuffer())
    if (hasNullByte(buf)) {
      if (settings.skipBinaryPlaceholders) {
        skippedIgnored++
        continue
      }
      incoming.push({
        id: `file_${++itemSeq}`,
        relativePath: rel,
        language: 'plaintext',
        content: `[Binary file omitted: ${rel}]\n`,
        isBinary: true,
        isSensitive: isSensitivePath(rel),
        snippetCount: 1,
        byteLength: buf.byteLength
      })
      continue
    }

    const content = new TextDecoder('utf-8').decode(buf)
    incoming.push({
      id: `file_${++itemSeq}`,
      relativePath: rel,
      language: inferLanguage(rel),
      content,
      isBinary: false,
      isSensitive: isSensitivePath(rel),
      snippetCount: 1,
      byteLength: buf.byteLength
    })
  }

  mergeIntoWorkspace(incoming)
  setStatus(
    `✅ 已导入 ${incoming.length} 个文件${skippedIgnored > 0 ? `（已自动过滤 ${skippedIgnored} 个忽略/二进制文件）` : ''}`
  )
}

async function readDroppedEntries(dataTransfer: DataTransfer): Promise<File[]> {
  const dtItems = Array.from(dataTransfer.items || [])
  const collected: File[] = []

  const walkEntry = async (entry: any, prefix: string): Promise<void> => {
    if (!entry) return
    if (entry.isFile) {
      const file = await new Promise<File | null>((resolve) => {
        try {
          entry.file(
            (f: File) => {
              const rel = prefix ? `${prefix}/${f.name}` : f.name
              try {
                Object.defineProperty(f, 'webkitRelativePath', { value: rel, configurable: true })
              } catch {}
              resolve(f)
            },
            () => resolve(null)
          )
        } catch {
          resolve(null)
        }
      })
      if (file) collected.push(file)
      return
    }
    if (entry.isDirectory) {
      if (IGNORED_DIRS.has(entry.name)) return
      const reader = entry.createReader()
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name
      const readBatch = (): Promise<any[]> =>
        new Promise((resolve) => {
          reader.readEntries(
            (entries: any[]) => resolve(entries || []),
            () => resolve([])
          )
        })
      for (;;) {
        const batch = await readBatch()
        if (batch.length === 0) break
        for (const child of batch) {
          await walkEntry(child, nextPrefix)
        }
      }
    }
  }

  let usedEntries = false
  for (const item of dtItems) {
    const entry = (item as any).webkitGetAsEntry?.()
    if (entry) {
      usedEntries = true
      await walkEntry(entry, '')
    }
  }
  if (usedEntries) return collected
  return Array.from(dataTransfer.files || [])
}

function syncFormatUi(): void {
  document.querySelectorAll<HTMLButtonElement>('#format-segmented .seg').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.format === settings.exportFormat)
  })
  $<HTMLSelectElement>('set-export-format').value = settings.exportFormat
}

function renderFileList(): void {
  const container = $('file-list')
  container.replaceChildren()

  const activeItems = settings.skipBinaryPlaceholders ? items.filter((i) => !i.isBinary) : items
  const checkedCount = activeItems.filter((i) => !uncheckedIds.has(i.id)).length
  const totalBytes = activeItems.filter((i) => !uncheckedIds.has(i.id)).reduce((sum, i) => sum + i.byteLength, 0)

  $('pack-count-label').textContent = `已选 ${checkedCount} / ${activeItems.length} 个文件 (${formatBytes(totalBytes)})`

  const sensitiveChecked = activeItems.filter((it) => it.isSensitive && !uncheckedIds.has(it.id))
  const banner = $('sensitive-banner')
  if (sensitiveChecked.length > 0) {
    banner.classList.remove('hidden')
    $('sensitive-text').textContent = `⚠️ 包含 ${sensitiveChecked.length} 个敏感文件（如 .env / 密钥）`
  } else {
    banner.classList.add('hidden')
  }

  if (activeItems.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'card muted'
    empty.textContent =
      '暂无待打包文件。点击上方「📄 选文件 / 📁 选文件夹」、直接拖入目录，或点「⌨ 手动粘贴框」粘贴 BlockClip 代码即可开始。'
    container.appendChild(empty)
    return
  }

  for (const item of activeItems) {
    const row = document.createElement('label')
    row.className = `file-row${item.isSensitive ? ' sensitive' : ''}`

    const cb = document.createElement('input')
    cb.type = 'checkbox'
    cb.checked = !uncheckedIds.has(item.id)
    cb.addEventListener('change', () => {
      if (cb.checked) uncheckedIds.delete(item.id)
      else uncheckedIds.add(item.id)
      renderFileList()
    })

    const meta = document.createElement('div')
    meta.className = 'file-meta'

    const pathEl = document.createElement('div')
    pathEl.className = 'file-path'
    pathEl.textContent = item.relativePath

    const sub = document.createElement('div')
    sub.className = 'file-sub'
    const addTag = (text: string, cls = '') => {
      const span = document.createElement('span')
      span.className = `tag ${cls}`.trim()
      span.textContent = text
      sub.appendChild(span)
    }

    addTag(item.language)
    if (item.snippetCount > 1) addTag(`${item.snippetCount} 切片`)
    addTag(formatBytes(item.byteLength))
    if (item.isSensitive) addTag('敏感', 'sensitive-tag')

    meta.append(pathEl, sub)
    row.append(cb, meta)

    const rmBtn = document.createElement('button')
    rmBtn.type = 'button'
    rmBtn.className = 'link-btn danger-text'
    rmBtn.title = '从列表移除'
    rmBtn.textContent = '✕'
    rmBtn.addEventListener('click', (ev) => {
      ev.preventDefault()
      ev.stopPropagation()
      items = items.filter((x) => x.id !== item.id)
      uncheckedIds.delete(item.id)
      renderFileList()
    })
    row.appendChild(rmBtn)

    container.appendChild(row)
  }
}

async function buildPackArtifact(): Promise<{
  bytes: Uint8Array
  fileName: string
  mimeType: string
  fileCount: number
  engine: string
} | null> {
  const chosen = items.filter((i) => !uncheckedIds.has(i.id) && (!settings.skipBinaryPlaceholders || !i.isBinary))
  if (chosen.length === 0) {
    setStatus('请先导入并至少勾选 1 个文件')
    return null
  }
  const customName = $<HTMLInputElement>('pack-custom-name').value.trim()

  if (settings.exportFormat === 'single_md') {
    const md = buildSingleMarkdownText(chosen, 'BlockClip Code Bundle')
    const bytes = new TextEncoder().encode(md)
    const { fileName } = inferArchiveFileName(
      chosen.map((c) => c.relativePath),
      '.md',
      customName
    )
    return { bytes, fileName, mimeType: 'text/markdown', fileCount: chosen.length, engine: 'Single Markdown' }
  }

  const zip = await buildZipArchive(chosen.map((c) => ({ relativePath: c.relativePath, content: c.content })))
  const { fileName } = inferArchiveFileName(
    chosen.map((c) => c.relativePath),
    '.zip',
    customName
  )
  return { bytes: zip.bytes, fileName, mimeType: 'application/zip', fileCount: zip.fileCount, engine: zip.engine }
}

async function injectBytesIntoActiveTab(
  bytes: Uint8Array,
  fileName: string,
  mimeType: string,
  fileCount: number,
  sourceLabel = 'BlockClip'
): Promise<boolean> {
  if (isDemoMode) {
    setStatus(`演示模式：已生成 ${fileName} (${fileCount} 文件 · ${formatBytes(bytes.byteLength)})`)
    return true
  }
  try {
    const injectRes = await sendRuntimeMessage<{
      ok: boolean
      strategy?: string
      error?: string
    }>({
      type: 'bg:injectFile',
      fileName,
      mimeType,
      dataBase64: bytesToBase64(bytes),
      fileCount,
      sourceLabel
    })
    if (injectRes?.ok) {
      setStatus(
        `✅ 已注入 ${fileName} (${fileCount} 文件 · ${formatBytes(bytes.byteLength)} · ${injectRes.strategy || 'auto'})`
      )
      return true
    }
    setStatus(`⚠️ 页面未接受注入：${injectRes?.error || '请刷新 AI 网页后重试，或点击「⬇ 下载」'}`)
    return false
  } catch {
    setStatus('⚠️ 当前页面未接受注入（请刷新 AI 网页，或直接点「⬇ 下载」手动上传）')
    return false
  }
}

async function handlePackAction(downloadOnly: boolean): Promise<void> {
  const btn = $<HTMLButtonElement>('btn-inject-pack')
  btn.disabled = true
  try {
    const artifact = await buildPackArtifact()
    if (!artifact) return
    if (downloadOnly) {
      triggerDownload(artifact.bytes, artifact.fileName, artifact.mimeType)
      setStatus(
        `✅ 已下载 ${artifact.fileName} (${artifact.fileCount} 文件 · ${formatBytes(artifact.bytes.byteLength)})`
      )
    } else {
      await injectBytesIntoActiveTab(artifact.bytes, artifact.fileName, artifact.mimeType, artifact.fileCount, 'Pack')
    }
  } finally {
    btn.disabled = false
  }
}

function updateTextStats(): void {
  const text = $<HTMLTextAreaElement>('text-input').value
  const bytes = utf8ByteLength(text)
  const lines = text ? text.split('\n').length : 0
  $('text-stats').textContent = `${text.length.toLocaleString()} 字符 · ${lines} 行 · ${formatBytes(bytes)}`

  const probe = estimateBlockClipForChat(text, 200)
  const hint = $('text-bc-hint')
  if (probe.match) {
    hint.classList.remove('hidden')
    $('text-bc-summary').textContent =
      `检测到 BlockClip 代码格式（约 ${probe.estimatedFiles} 个文件），可直接还原目录树：`
  } else {
    hint.classList.add('hidden')
  }
}

async function handleTextBlockClipQuick(format: ExportFormat): Promise<void> {
  const raw = $<HTMLTextAreaElement>('text-input').value
  const parsed = parseBlockClipText(raw)
  let merged = mergeParsedFiles(parsed)
  if (settings.skipBinaryPlaceholders) merged = merged.filter((m) => !m.isBinary)
  if (settings.excludeSensitiveByDefault) merged = merged.filter((m) => !m.isSensitive)
  if (merged.length === 0) {
    setStatus('未解析到有效代码块')
    return
  }

  const customName = $<HTMLInputElement>('text-custom-name').value.trim()
  if (format === 'single_md') {
    const md = buildSingleMarkdownText(merged, 'BlockClip Bundle')
    const bytes = new TextEncoder().encode(md)
    const { fileName } = inferArchiveFileName(
      merged.map((m) => m.relativePath),
      '.md',
      customName
    )
    await injectBytesIntoActiveTab(bytes, fileName, 'text/markdown', merged.length, 'Text')
  } else {
    const zip = await buildZipArchive(merged.map((m) => ({ relativePath: m.relativePath, content: m.content })))
    const { fileName } = inferArchiveFileName(
      merged.map((m) => m.relativePath),
      '.zip',
      customName
    )
    await injectBytesIntoActiveTab(zip.bytes, fileName, 'application/zip', merged.length, 'Text')
  }
}

async function handlePlainTextAction(downloadOnly: boolean): Promise<void> {
  const text = $<HTMLTextAreaElement>('text-input').value
  if (!text.trim()) {
    setStatus('请先输入或粘贴文本内容')
    return
  }
  const customName = $<HTMLInputElement>('text-custom-name').value.trim()
  const ext = $<HTMLSelectElement>('text-ext-select').value
  const { fileName } = makeTextFileName(text, customName, ext, settings.smartFileName)
  const bytes = new TextEncoder().encode(text)
  const mimeType = getMimeType(fileName)

  if (downloadOnly) {
    triggerDownload(bytes, fileName, mimeType)
    setStatus(`✅ 已下载 ${fileName} (${formatBytes(bytes.byteLength)})`)
    return
  }

  if (isDemoMode) {
    setStatus(`演示模式：已将 ${text.length} 字转为 ${fileName}`)
    return
  }

  const res = await sendRuntimeMessage<{ ok: boolean; fileName?: string; error?: string }>({
    type: 'bg:injectTextAsFile',
    text,
    fileName: customName,
    ext
  })
  setStatus(
    res?.ok ? `✅ 已转为文件注入：${res.fileName}` : `❌ 注入失败：${res?.error || '请刷新 AI 网页或点下载按钮'}`
  )
}

function activateTab(tabName: string): void {
  document.querySelectorAll<HTMLButtonElement>('.tabs .tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === tabName)
  })
  document.querySelectorAll<HTMLElement>('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `panel-${tabName}`)
  })
}

async function syncSettingsToUi(): Promise<void> {
  if (!isDemoMode) {
    try {
      const res = await sendRuntimeMessage<{ ok: boolean; settings?: ExtensionSettings }>({ type: 'bg:getSettings' })
      if (res?.settings) settings = res.settings
    } catch {}
  }
  syncFormatUi()
  $<HTMLSelectElement>('set-upload-mode').value = settings.uploadMode
  $<HTMLInputElement>('set-auto-long').checked = settings.autoInterceptLongText
  $<HTMLInputElement>('set-threshold').value = String(settings.longTextThreshold)
  $<HTMLInputElement>('set-auto-bc').checked = settings.autoInterceptBlockClip
  $<HTMLInputElement>('set-smart-name').checked = settings.smartFileName
  $<HTMLInputElement>('set-exclude-sensitive').checked = settings.excludeSensitiveByDefault
  $<HTMLInputElement>('set-skip-binary').checked = settings.skipBinaryPlaceholders
  $<HTMLSelectElement>('text-ext-select').value = settings.defaultTextExt
  $('diag-install-cmd').textContent = buildInstallCommand()
}

async function persistSettings(patch: Partial<ExtensionSettings>): Promise<void> {
  settings = { ...settings, ...patch }
  syncFormatUi()
  if (!isDemoMode) {
    try {
      const res = await sendRuntimeMessage<{ ok: boolean; settings?: ExtensionSettings }>({
        type: 'bg:saveSettings',
        patch
      })
      if (res?.settings) settings = res.settings
    } catch {}
  }
  setStatus(`设置已保存（默认格式：${settings.exportFormat === 'zip' ? 'ZIP' : '单文件 .md'}）`)
}

// Optional Native Messaging IDE Bridge (only invoked on explicit user click inside Settings)
async function connectOptionalIdeBridge(): Promise<void> {
  const statusEl = $('ide-bridge-status')
  const errEl = $('ide-bridge-error')
  const barEl = $('ide-instance-bar')
  statusEl.textContent = '正在检测本地 Native Host…'
  errEl.classList.add('hidden')

  try {
    const ping = await sendRuntimeMessage<HostStatusResponse>({ type: 'bg:pingHost' })
    if (!ping?.connected) {
      statusEl.textContent = '未连接到 Native Host（不影响纯本地打包功能）'
      errEl.classList.remove('hidden')
      errEl.textContent = `扩展 ID：${getExtensionId()}\n浏览器返回：${ping?.error || '连接被策略拒绝或未注册'}`
      barEl.classList.add('hidden')
      return
    }
    const listed = await sendRuntimeMessage<InstancesResponse>({ type: 'bg:listInstances' })
    ideInstances = listed?.instances || []
    statusEl.textContent = `✅ 已连接宿主 v${ping.hostVersion || '1.0'} · 发现 ${ideInstances.length} 个 IDE 工作区`
    barEl.classList.remove('hidden')

    const select = $<HTMLSelectElement>('ide-select')
    select.replaceChildren()
    if (ideInstances.length === 0) {
      const opt = document.createElement('option')
      opt.value = ''
      opt.textContent = '未发现活跃 IDE 窗口'
      select.appendChild(opt)
      selectedInstanceId = ''
    } else {
      selectedInstanceId = ideInstances[0].instanceId
      for (const inst of ideInstances) {
        const opt = document.createElement('option')
        opt.value = inst.instanceId
        opt.textContent = `${inst.ide === 'jetbrains' ? 'JB' : 'VS Code'} · ${inst.workspaceName} (栈:${inst.stackCount})`
        select.appendChild(opt)
      }
    }
  } catch (err) {
    statusEl.textContent = '连接异常'
    errEl.classList.remove('hidden')
    errEl.textContent = err instanceof Error ? err.message : String(err)
  }
}

async function pullAndInjectFromIde(source: PackSource): Promise<void> {
  const instId = $<HTMLSelectElement>('ide-select').value || selectedInstanceId
  if (!instId) {
    setStatus('未检测到活跃 IDE 实例')
    return
  }
  const res = await sendRuntimeMessage<PackResultResponse>({
    type: 'bg:packAndInject',
    instanceId: instId,
    payload: {
      source,
      format: settings.exportFormat,
      skipBinaryPlaceholders: settings.skipBinaryPlaceholders
    }
  })
  setStatus(
    res?.ok
      ? `✅ IDE 直连已注入 ${res.fileName} (${res.fileCount || 0} 文件)`
      : `❌ IDE 拉取失败：${res?.error || '请检查 IDE 窗口'}`
  )
}

function bindEvents(): void {
  // Top-level tabs
  document.querySelectorAll<HTMLButtonElement>('.tabs .tab').forEach((btn) => {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab || 'pack'))
  })

  // Global clear
  $('btn-clear-all').addEventListener('click', () => {
    items = []
    uncheckedIds.clear()
    renderFileList()
    setStatus('已清空待打包文件列表')
  })

  // Local file & folder pickers
  const fileInput = $<HTMLInputElement>('input-pick-files')
  const folderInput = $<HTMLInputElement>('input-pick-folder')
  $('btn-pick-files').addEventListener('click', () => fileInput.click())
  $('btn-pick-folder').addEventListener('click', () => folderInput.click())
  fileInput.addEventListener('change', () => {
    if (fileInput.files?.length) void importLocalFiles(fileInput.files)
    fileInput.value = ''
  })
  folderInput.addEventListener('change', () => {
    if (folderInput.files?.length) void importLocalFiles(folderInput.files)
    folderInput.value = ''
  })

  // Drag & drop zone
  const dropZone = $('drop-zone')
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault()
    dropZone.classList.add('dragover')
  })
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'))
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault()
    dropZone.classList.remove('dragover')
    if (e.dataTransfer) {
      void readDroppedEntries(e.dataTransfer).then((files) => {
        if (files.length > 0) void importLocalFiles(files)
      })
    }
  })

  // Clipboard & manual paste box for BlockClip
  const pasteWrap = $('bc-paste-wrap')
  const pasteInput = $<HTMLTextAreaElement>('bc-paste-input')
  $('btn-toggle-paste-box').addEventListener('click', () => {
    pasteWrap.classList.toggle('hidden')
    if (!pasteWrap.classList.contains('hidden')) pasteInput.focus()
  })

  $('btn-paste-bc').addEventListener('click', async () => {
    try {
      const txt = await navigator.clipboard.readText()
      if (!txt.trim()) {
        setStatus('剪贴板为空')
        return
      }
      const count = importBlockClipText(txt)
      if (count === 0) {
        $<HTMLTextAreaElement>('text-input').value = txt
        updateTextStats()
        activateTab('text')
        setStatus('未识别为 BlockClip 多文件格式，已自动载入「长文本转文件」')
      }
    } catch {
      pasteWrap.classList.remove('hidden')
      pasteInput.focus()
      setStatus('浏览器限制了自动读剪贴板，请直接在此输入框按 Ctrl+V 粘贴')
    }
  })

  pasteInput.addEventListener('paste', () => {
    setTimeout(() => {
      const raw = pasteInput.value
      if (!raw.trim()) return
      const count = importBlockClipText(raw)
      if (count > 0) {
        pasteInput.value = ''
        pasteWrap.classList.add('hidden')
      }
    }, 30)
  })

  $('btn-parse-bc').addEventListener('click', () => {
    const raw = pasteInput.value
    if (!raw.trim()) {
      setStatus('请先粘贴 BlockClip 代码内容')
      return
    }
    const count = importBlockClipText(raw)
    if (count > 0) {
      pasteInput.value = ''
      pasteWrap.classList.add('hidden')
    } else {
      setStatus('未检测到 File: 路径与代码围栏，普通长文本请使用「长文本转文件」')
    }
  })

  // List selection controls
  $('btn-select-all').addEventListener('click', () => {
    for (const it of items) uncheckedIds.delete(it.id)
    renderFileList()
  })
  $('btn-select-none').addEventListener('click', () => {
    for (const it of items) {
      if (uncheckedIds.has(it.id)) uncheckedIds.delete(it.id)
      else uncheckedIds.add(it.id)
    }
    renderFileList()
  })
  $('btn-exclude-sensitive').addEventListener('click', () => {
    for (const it of items) {
      if (it.isSensitive) uncheckedIds.add(it.id)
    }
    renderFileList()
  })

  // Always-visible Export Format selector (Tab 1 & Tab 3 synced)
  document.querySelectorAll<HTMLButtonElement>('#format-segmented .seg').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fmt: ExportFormat = btn.dataset.format === 'single_md' ? 'single_md' : 'zip'
      void persistSettings({ exportFormat: fmt })
    })
  })
  $('set-export-format').addEventListener('change', (e) => {
    const fmt: ExportFormat = (e.target as HTMLSelectElement).value === 'single_md' ? 'single_md' : 'zip'
    void persistSettings({ exportFormat: fmt })
  })

  $('btn-inject-pack').addEventListener('click', () => void handlePackAction(false))
  $('btn-download-pack').addEventListener('click', () => void handlePackAction(true))

  // Tab 2: Long Text
  $('text-input').addEventListener('input', updateTextStats)
  $('btn-clear-text').addEventListener('click', () => {
    $<HTMLTextAreaElement>('text-input').value = ''
    updateTextStats()
  })
  $('btn-read-clipboard').addEventListener('click', async () => {
    try {
      const txt = await navigator.clipboard.readText()
      $<HTMLTextAreaElement>('text-input').value = txt
      updateTextStats()
      setStatus(`已读取剪贴板 (${txt.length.toLocaleString()} 字)`)
    } catch {
      $<HTMLTextAreaElement>('text-input').focus()
      setStatus('自动读剪贴板受限，请直接点击下方文本框按 Ctrl+V 粘贴')
    }
  })
  $('btn-text-to-tree').addEventListener('click', () => {
    importBlockClipText($<HTMLTextAreaElement>('text-input').value, true)
  })
  $('btn-text-bc-zip').addEventListener('click', () => void handleTextBlockClipQuick('zip'))
  $('btn-text-bc-md').addEventListener('click', () => void handleTextBlockClipQuick('single_md'))
  $('btn-inject-text').addEventListener('click', () => void handlePlainTextAction(false))
  $('btn-download-text').addEventListener('click', () => void handlePlainTextAction(true))

  // Tab 3: Settings & Optional IDE Bridge
  $('set-upload-mode').addEventListener('change', (e) => {
    void persistSettings({ uploadMode: (e.target as HTMLSelectElement).value as UploadMode })
  })
  $('set-auto-long').addEventListener('change', (e) => {
    void persistSettings({ autoInterceptLongText: (e.target as HTMLInputElement).checked })
  })
  $('set-threshold').addEventListener('change', (e) => {
    void persistSettings({ longTextThreshold: Number((e.target as HTMLInputElement).value) })
  })
  $('set-auto-bc').addEventListener('change', (e) => {
    void persistSettings({ autoInterceptBlockClip: (e.target as HTMLInputElement).checked })
  })
  $('set-smart-name').addEventListener('change', (e) => {
    void persistSettings({ smartFileName: (e.target as HTMLInputElement).checked })
  })
  $('set-exclude-sensitive').addEventListener('change', (e) => {
    void persistSettings({ excludeSensitiveByDefault: (e.target as HTMLInputElement).checked })
  })
  $('set-skip-binary').addEventListener('change', (e) => {
    void persistSettings({ skipBinaryPlaceholders: (e.target as HTMLInputElement).checked })
  })
  $('text-ext-select').addEventListener('change', (e) => {
    void persistSettings({ defaultTextExt: (e.target as HTMLSelectElement).value })
  })

  $('btn-connect-ide').addEventListener('click', () => void connectOptionalIdeBridge())
  $('btn-pull-stack').addEventListener('click', () => void pullAndInjectFromIde('stack'))
  $('btn-pull-active').addEventListener('click', () => void pullAndInjectFromIde('activeFile'))
  $('btn-pull-tabs').addEventListener('click', () => void pullAndInjectFromIde('openTabs'))
  $('btn-copy-diag-cmd').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(buildInstallCommand())
      setStatus('已复制 Windows 注册命令')
    } catch {
      setStatus('请手动框选命令框复制')
    }
  })
}

async function boot(): Promise<void> {
  bindEvents()
  await syncSettingsToUi()
  if (isDemoMode) {
    mergeIntoWorkspace(DEMO_ITEMS)
    setStatus('演示模式：纯本地文件树就绪（无需任何宿主连接）')
  } else {
    renderFileList()
  }
  updateTextStats()
}

void boot()
