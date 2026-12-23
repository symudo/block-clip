import { estimateBlockClipForChat, mergeParsedFiles, parseBlockClipText } from '../../../shared/blockclipParser'
import { base64ToBytes, bytesToBase64 } from '../../../shared/chunkCodec'
import { formatBytes, inferArchiveFileName, utf8ByteLength } from '../../../shared/fileNaming'
import { buildSingleMarkdownText } from '../../../shared/markdownPacker'
import type { BridgeFileRef, ExportFormat, IdeInstanceSummary, PackSource, UploadMode } from '../../../shared/protocol'
import { buildZipArchive } from '../../../shared/zipBuilder'
import { extApi, sendRuntimeMessage } from '../shared/browserApi'
import type { HostStatusResponse, InstancesResponse, PackResultResponse } from '../shared/messages'
import { DEFAULT_SETTINGS, type ExtensionSettings } from '../shared/settings'

const isDemoMode = new URLSearchParams(location.search).get('demo') === '1'

const DEMO_INSTANCES: IdeInstanceSummary[] = [
  {
    instanceId: 'vscode-demo-1',
    pid: 12345,
    ide: 'vscode',
    ideVersion: '1.96.0',
    workspaceName: 'block-clip',
    workspacePath: 'D:\\Projects\\block-clip',
    updatedAt: Date.now(),
    stackCount: 3,
    openTabsCount: 2,
    hasActiveEditor: true,
    hasSelection: true,
    state: {
      protocolVersion: 1,
      instanceId: 'vscode-demo-1',
      pid: 12345,
      ide: 'vscode',
      ideVersion: '1.96.0',
      workspaceName: 'block-clip',
      workspacePath: 'D:\\Projects\\block-clip',
      updatedAt: Date.now(),
      stackItems: [
        {
          id: 'item-1',
          fsPath: 'D:\\Projects\\block-clip\\src\\extension.ts',
          relativePath: 'src/extension.ts',
          language: 'typescript',
          isSnippet: false,
          estimatedBytes: 18420,
          isDirty: true,
          isSensitive: false
        },
        {
          id: 'item-2',
          fsPath: 'D:\\Projects\\block-clip\\src\\clipStack.ts',
          relativePath: 'src/clipStack.ts',
          language: 'typescript',
          isSnippet: true,
          lineRange: 'lines 20-68',
          estimatedBytes: 2140,
          isDirty: false,
          isSensitive: false
        },
        {
          id: 'item-3',
          fsPath: 'D:\\Projects\\block-clip\\.env.local',
          relativePath: '.env.local',
          language: 'dotenv',
          isSnippet: false,
          estimatedBytes: 312,
          isDirty: false,
          isSensitive: true
        }
      ],
      activeEditor: {
        fsPath: 'D:\\Projects\\block-clip\\src\\extension.ts',
        relativePath: 'src/extension.ts',
        language: 'typescript',
        isDirty: true,
        estimatedBytes: 18420,
        isSensitive: false,
        hasSelection: true,
        selectionLineRange: 'lines 45-92',
        selectionBytes: 1580,
        selectionPreview: 'export function activate(context: vscode.ExtensionContext) ...'
      },
      openTabs: [
        {
          id: 'tab-1',
          fsPath: 'D:\\Projects\\block-clip\\src\\extension.ts',
          relativePath: 'src/extension.ts',
          language: 'typescript',
          isSnippet: false,
          estimatedBytes: 18420,
          isDirty: true,
          isSensitive: false
        },
        {
          id: 'tab-2',
          fsPath: 'D:\\Projects\\block-clip\\shared\\zipBuilder.ts',
          relativePath: 'shared/zipBuilder.ts',
          language: 'typescript',
          isSnippet: false,
          estimatedBytes: 5120,
          isDirty: false,
          isSensitive: false
        }
      ]
    }
  }
]

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T

let settings: ExtensionSettings = { ...DEFAULT_SETTINGS }
let hostStatus: HostStatusResponse = { ok: false, connected: false }
let instances: IdeInstanceSummary[] = []
let selectedInstanceId = ''
let currentSource: PackSource = 'stack'
let selectedFormat: ExportFormat = 'zip'
const uncheckedIds = new Set<string>()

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

function diagnoseHostError(rawErr: string): string {
  const lower = (rawErr || '').toLowerCase()
  if (lower.includes('not found') || lower.includes('no such native application')) {
    return '建议：浏览器未找到注册表项 com.symudo.blockclip。请确认运行了 install-windows.ps1，若使用的是非 Chrome/Edge 浏览器或刚注册完，请点扩展卡片「重新加载」或重启浏览器。'
  }
  if (lower.includes('forbidden') || lower.includes('not allowed') || lower.includes('access')) {
    return `建议：扩展 ID 与注册表清单不匹配！请用下方当前扩展 ID (${getExtensionId()}) 重新运行 install-windows.ps1。`
  }
  if (lower.includes('exited')) {
    return '建议：宿主进程启动后立刻退出（常见原因：Node.js 路径失效、旧版 .cmd 中文用户名路径乱码、或 cmd.exe AutoRun 输出干扰）。请重新运行新版 install-windows.ps1 查看自检结果，并检查 %LOCALAPPDATA%\\BlockClip\\native-host\\host.log。'
  }
  if (lower.includes('timed out')) {
    return '建议：宿主已拉起但未收到 pong（通常是 cmd.exe AutoRun 往 stdout 打印了杂项文字破坏了 4 字节协议头）。请运行新版 install-windows.ps1 查看 [TEST] 自检输出。'
  }
  return '建议：请重新运行新版 install-windows.ps1，观察末尾 [TEST] 自检是否输出 [PASS]，或点击「复制诊断信息」反馈排查。'
}

function buildDiagnosticsText(): string {
  return [
    `Browser: ${navigator.userAgent}`,
    `Extension ID: ${getExtensionId()}`,
    `Host Connected: ${hostStatus.connected}`,
    `Host Version: ${hostStatus.hostVersion || 'N/A'}`,
    `Host Error: ${hostStatus.error || 'None'}`,
    `Bridge Dir: ${hostStatus.bridgeDir || '%LOCALAPPDATA%\\BlockClip\\bridge'}`,
    `IDE Instances: ${instances.length}`
  ].join('\n')
}

function getCurrentInstance(): IdeInstanceSummary | null {
  return instances.find((i) => i.instanceId === selectedInstanceId) ?? instances[0] ?? null
}

function getActiveItems(inst: IdeInstanceSummary | null): BridgeFileRef[] {
  if (!inst) return []
  if (currentSource === 'stack') return inst.state.stackItems || []
  if (currentSource === 'openTabs') return inst.state.openTabs || []
  if (currentSource === 'activeFile' && inst.state.activeEditor) {
    const ae = inst.state.activeEditor
    return [
      {
        id: 'active-file',
        fsPath: ae.fsPath,
        relativePath: ae.relativePath,
        language: ae.language,
        isSnippet: false,
        estimatedBytes: ae.estimatedBytes,
        isSensitive: ae.isSensitive,
        isDirty: ae.isDirty
      }
    ]
  }
  if (currentSource === 'activeSelection' && inst.state.activeEditor?.hasSelection) {
    const ae = inst.state.activeEditor
    return [
      {
        id: 'active-selection',
        fsPath: ae.fsPath,
        relativePath: ae.relativePath,
        language: ae.language,
        isSnippet: true,
        lineRange: ae.selectionLineRange,
        previewText: ae.selectionPreview,
        estimatedBytes: ae.selectionBytes,
        isSensitive: ae.isSensitive,
        isDirty: ae.isDirty
      }
    ]
  }
  return []
}

function renderHostBadge(): void {
  const pill = $('host-status')
  const errBox = $('host-error-box')
  if (hostStatus.connected) {
    pill.dataset.state = 'connected'
    pill.textContent = `已连接宿主 v${hostStatus.hostVersion || '1.0'} · ${instances.length} 个 IDE`
    $('setup-card').classList.add('hidden')
    $('ide-connected-view').classList.remove('hidden')
    errBox.classList.add('hidden')
  } else {
    pill.dataset.state = 'disconnected'
    pill.textContent = '未连接 Native Host'
    $('setup-card').classList.remove('hidden')
    $('ide-connected-view').classList.add('hidden')
    const rawErr = hostStatus.error || '未知错误（未收到浏览器返回详情）'
    errBox.classList.remove('hidden')
    errBox.textContent = `当前扩展 ID：${getExtensionId()}\n浏览器报错：${rawErr}\n${diagnoseHostError(rawErr)}`
  }

  const cmd = buildInstallCommand()
  $('install-cmd-box').textContent = cmd
  $('diag-install-cmd').textContent = cmd

  const diag = $('diag-info')
  diag.replaceChildren()
  const rows = [
    `扩展 ID: ${getExtensionId()}`,
    `Native Host 状态: ${hostStatus.connected ? `在线 (v${hostStatus.hostVersion || '1.0'})` : `离线 (${hostStatus.error || '未注册'})`}`,
    `Bridge 目录: ${hostStatus.bridgeDir || '%LOCALAPPDATA%\\BlockClip\\bridge'}`
  ]
  for (const line of rows) {
    const div = document.createElement('div')
    div.textContent = line
    diag.appendChild(div)
  }
}

function renderIdeWorkspaceSelect(): void {
  const select = $<HTMLSelectElement>('ide-select')
  select.replaceChildren()

  if (instances.length === 0) {
    $('ide-empty-hint').classList.remove('hidden')
    const opt = document.createElement('option')
    opt.value = ''
    opt.textContent = '未检测到活跃 IDE 实例'
    select.appendChild(opt)
    selectedInstanceId = ''
  } else {
    $('ide-empty-hint').classList.add('hidden')
    if (!instances.some((i) => i.instanceId === selectedInstanceId)) {
      selectedInstanceId = instances[0].instanceId
    }
    for (const inst of instances) {
      const opt = document.createElement('option')
      opt.value = inst.instanceId
      const icon = inst.ide === 'jetbrains' ? 'JB' : 'VS Code'
      opt.textContent = `${icon} · ${inst.workspaceName} (栈:${inst.stackCount} / 标签:${inst.openTabsCount})`
      if (inst.instanceId === selectedInstanceId) opt.selected = true
      select.appendChild(opt)
    }
  }

  const inst = getCurrentInstance()
  $('badge-stack').textContent = String(inst?.stackCount ?? 0)
  $('badge-tabs').textContent = String(inst?.openTabsCount ?? 0)
  renderFileList()
}

function renderFileList(): void {
  const inst = getCurrentInstance()
  const items = getActiveItems(inst)
  const container = $('file-list')
  container.replaceChildren()

  const clearBtn = $('btn-clear-stack')
  if (currentSource === 'stack' && items.length > 0 && inst) {
    clearBtn.classList.remove('hidden')
  } else {
    clearBtn.classList.add('hidden')
  }

  const sensitiveItems = items.filter((it) => it.isSensitive && !uncheckedIds.has(it.id))
  const banner = $('sensitive-banner')
  if (sensitiveItems.length > 0) {
    banner.classList.remove('hidden')
    $('sensitive-text').textContent = `⚠️ 包含 ${sensitiveItems.length} 个敏感文件（如 .env / 密钥）`
  } else {
    banner.classList.add('hidden')
  }

  if (items.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'card muted'
    empty.textContent =
      currentSource === 'stack'
        ? '当前 IDE 暂存栈为空。可在 IDE 中按 Alt+Shift+S 暂存代码，或切换到「当前文件 / 已开标签」。'
        : currentSource === 'activeSelection'
          ? '当前 IDE 编辑器没有选中代码片段。'
          : '暂无可拉取的文件。'
    container.appendChild(empty)
    return
  }

  for (const item of items) {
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

    if (item.language) addTag(item.language)
    if (item.isSnippet && item.lineRange) addTag(item.lineRange)
    if (typeof item.estimatedBytes === 'number') addTag(formatBytes(item.estimatedBytes))
    if (item.isDirty) addTag('未保存', 'dirty')
    if (item.isSensitive) addTag('敏感', 'sensitive-tag')

    meta.append(pathEl, sub)
    row.append(cb, meta)

    if (currentSource === 'stack' && inst) {
      const rmBtn = document.createElement('button')
      rmBtn.type = 'button'
      rmBtn.className = 'link-btn danger-text'
      rmBtn.title = '从 IDE 暂存栈移除'
      rmBtn.textContent = '✕'
      rmBtn.addEventListener('click', async (ev) => {
        ev.preventDefault()
        ev.stopPropagation()
        if (isDemoMode) {
          inst.state.stackItems = inst.state.stackItems.filter((x) => x.id !== item.id)
          inst.stackCount = inst.state.stackItems.length
          renderIdeWorkspaceSelect()
          return
        }
        await sendRuntimeMessage({ type: 'bg:removeIdeStackItem', instanceId: inst.instanceId, itemId: item.id })
        await refreshHostAndInstances()
      })
      row.appendChild(rmBtn)
    }

    container.appendChild(row)
  }
}

async function refreshHostAndInstances(): Promise<void> {
  if (isDemoMode) {
    hostStatus = {
      ok: true,
      connected: true,
      hostVersion: '1.0.0',
      bridgeDir: 'C:\\Users\\Demo\\AppData\\Local\\BlockClip\\bridge'
    }
    instances = DEMO_INSTANCES
    applyDefaultSensitiveExclusions()
    renderHostBadge()
    renderIdeWorkspaceSelect()
    setStatus('演示模式：已加载模拟 IDE 工作区与 Clip Stack')
    return
  }

  try {
    hostStatus = await sendRuntimeMessage<HostStatusResponse>({ type: 'bg:pingHost' })
    if (hostStatus.connected) {
      const res = await sendRuntimeMessage<InstancesResponse>({ type: 'bg:listInstances' })
      instances = res.instances || []
      applyDefaultSensitiveExclusions()
      setStatus(`已同步 ${instances.length} 个活跃 IDE 工作区`)
    } else {
      instances = []
      setStatus(`未连接到 Native Host：${hostStatus.error || '请先执行 Windows 注册脚本'}`)
    }
  } catch (err) {
    hostStatus = { ok: false, connected: false, error: err instanceof Error ? err.message : String(err) }
    instances = []
    setStatus(`检测失败：${hostStatus.error}`)
  }
  renderHostBadge()
  renderIdeWorkspaceSelect()
}

function applyDefaultSensitiveExclusions(): void {
  if (!settings.excludeSensitiveByDefault) return
  for (const inst of instances) {
    for (const item of [...(inst.state.stackItems || []), ...(inst.state.openTabs || [])]) {
      if (item.isSensitive) uncheckedIds.add(item.id)
    }
  }
}

function buildPackPayload(): { selectedIds: string[]; excludePaths: string[]; customFileName: string } | null {
  const inst = getCurrentInstance()
  if (!inst) return null
  const items = getActiveItems(inst)
  const selectedIds: string[] = []
  const excludePaths: string[] = []
  for (const it of items) {
    if (uncheckedIds.has(it.id)) excludePaths.push(it.relativePath)
    else selectedIds.push(it.id)
  }
  return {
    selectedIds,
    excludePaths,
    customFileName: $<HTMLInputElement>('ide-custom-name').value.trim()
  }
}

async function handleIdePack(downloadOnly: boolean): Promise<void> {
  const inst = getCurrentInstance()
  if (!inst) {
    setStatus('请先打开 VS Code / JetBrains 工作区')
    return
  }
  const packInfo = buildPackPayload()
  if (!packInfo || packInfo.selectedIds.length === 0) {
    setStatus('请至少勾选 1 个文件')
    return
  }

  if (isDemoMode) {
    setStatus(`演示模式：已将 ${packInfo.selectedIds.length} 个文件打包为 ${selectedFormat.toUpperCase()} 并准备注入`)
    return
  }

  const btn = $('btn-inject-ide') as HTMLButtonElement
  btn.disabled = true
  setStatus(`正在从 ${inst.workspaceName} 实时打包 ${packInfo.selectedIds.length} 个文件…`)

  try {
    const payload = {
      source: currentSource,
      format: selectedFormat,
      selectedIds: packInfo.selectedIds,
      excludePaths: packInfo.excludePaths,
      skipBinaryPlaceholders: settings.skipBinaryPlaceholders,
      customFileName: packInfo.customFileName || undefined
    }

    const res = await sendRuntimeMessage<PackResultResponse>({
      type: downloadOnly ? 'bg:packOnly' : 'bg:packAndInject',
      instanceId: inst.instanceId,
      payload
    })

    if (!res.ok) {
      setStatus(`❌ 失败：${res.error || '未知错误'}`)
      return
    }

    if (downloadOnly && res.dataBase64 && res.fileName) {
      const bytes = base64ToBytes(res.dataBase64)
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      const blob = new Blob([buf], { type: res.mimeType || 'application/octet-stream' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = res.fileName
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      setStatus(`✅ 已下载 ${res.fileName} (${formatBytes(res.byteLength || bytes.byteLength)})`)
    } else {
      setStatus(
        `✅ 已注入 ${res.fileName} (${res.fileCount || 0} 文件 · ${formatBytes(res.byteLength || 0)} · ${res.strategy || 'auto'})`
      )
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
      `检测到 BlockClip 代码格式（约 ${probe.estimatedFiles} 个文件），可直接还原目录树打包：`
  } else {
    hint.classList.add('hidden')
  }
}

async function handleTextBlockClipPack(format: ExportFormat): Promise<void> {
  const raw = $<HTMLTextAreaElement>('text-input').value
  const parsed = parseBlockClipText(raw)
  let merged = mergeParsedFiles(parsed)
  if (settings.skipBinaryPlaceholders) merged = merged.filter((m) => !m.isBinary)
  if (settings.excludeSensitiveByDefault) merged = merged.filter((m) => !m.isSensitive)
  if (merged.length === 0) {
    setStatus('未解析到有效代码块')
    return
  }

  let fileName: string
  let mimeType: string
  let bytes: Uint8Array
  if (format === 'single_md') {
    const md = buildSingleMarkdownText(merged, 'BlockClip Bundle')
    bytes = new TextEncoder().encode(md)
    fileName = inferArchiveFileName(
      merged.map((m) => m.relativePath),
      '.md',
      $<HTMLInputElement>('text-custom-name').value
    ).fileName
    mimeType = 'text/markdown'
  } else {
    const zip = await buildZipArchive(merged.map((m) => ({ relativePath: m.relativePath, content: m.content })))
    bytes = zip.bytes
    fileName = inferArchiveFileName(
      merged.map((m) => m.relativePath),
      '.zip',
      $<HTMLInputElement>('text-custom-name').value
    ).fileName
    mimeType = 'application/zip'
  }

  if (isDemoMode) {
    setStatus(`演示模式：已打包 ${fileName} (${formatBytes(bytes.byteLength)})`)
    return
  }

  const tabRes = await sendRuntimeMessage<{ ok: boolean; tab?: { id?: number } }>({ type: 'bg:getActiveTabInfo' })
  if (!tabRes.tab?.id) {
    setStatus('未找到当前活动标签页')
    return
  }
  const injectRes = await extApi.tabs.sendMessage(tabRes.tab.id, {
    type: 'cs:injectFile',
    fileName,
    mimeType,
    dataBase64: bytesToBase64(bytes),
    fileCount: merged.length
  })
  setStatus(
    injectRes?.ok
      ? `✅ 已注入 ${fileName} (${merged.length} 文件)`
      : `❌ 注入失败：${injectRes?.error || '请刷新目标网页'}`
  )
}

async function syncSettingsToUi(): Promise<void> {
  if (!isDemoMode) {
    const res = await sendRuntimeMessage<{ ok: boolean; settings?: ExtensionSettings }>({ type: 'bg:getSettings' })
    if (res?.settings) settings = res.settings
  }
  selectedFormat = settings.exportFormat
  document.querySelectorAll<HTMLButtonElement>('#format-segmented .seg').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.format === selectedFormat)
  })
  $<HTMLSelectElement>('set-upload-mode').value = settings.uploadMode
  $<HTMLInputElement>('set-auto-long').checked = settings.autoInterceptLongText
  $<HTMLInputElement>('set-threshold').value = String(settings.longTextThreshold)
  $<HTMLInputElement>('set-auto-bc').checked = settings.autoInterceptBlockClip
  $<HTMLInputElement>('set-smart-name').checked = settings.smartFileName
  $<HTMLInputElement>('set-exclude-sensitive').checked = settings.excludeSensitiveByDefault
  $<HTMLInputElement>('set-skip-binary').checked = settings.skipBinaryPlaceholders
  $<HTMLSelectElement>('text-ext-select').value = settings.defaultTextExt
}

async function persistSettings(patch: Partial<ExtensionSettings>): Promise<void> {
  settings = { ...settings, ...patch }
  if (!isDemoMode) {
    const res = await sendRuntimeMessage<{ ok: boolean; settings?: ExtensionSettings }>({
      type: 'bg:saveSettings',
      patch
    })
    if (res?.settings) settings = res.settings
  }
  setStatus('设置已保存')
}

function bindEvents(): void {
  // Top-level tabs
  document.querySelectorAll<HTMLButtonElement>('.tabs .tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab || 'ide'
      document.querySelectorAll('.tabs .tab').forEach((t) => t.classList.toggle('active', t === btn))
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${target}`))
    })
  })

  // Source pills
  document.querySelectorAll<HTMLButtonElement>('#source-pills .pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentSource = (btn.dataset.source as PackSource) || 'stack'
      document.querySelectorAll('#source-pills .pill').forEach((p) => p.classList.toggle('active', p === btn))
      renderFileList()
    })
  })

  // Format selector
  document.querySelectorAll<HTMLButtonElement>('#format-segmented .seg').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedFormat = btn.dataset.format === 'single_md' ? 'single_md' : 'zip'
      document.querySelectorAll('#format-segmented .seg').forEach((s) => s.classList.toggle('active', s === btn))
      void persistSettings({ exportFormat: selectedFormat })
    })
  })

  $('ide-select').addEventListener('change', (e) => {
    selectedInstanceId = (e.target as HTMLSelectElement).value
    renderIdeWorkspaceSelect()
  })

  $('btn-refresh').addEventListener('click', () => void refreshHostAndInstances())
  $('btn-retry-host').addEventListener('click', () => void refreshHostAndInstances())

  const copyInstallCmd = async () => {
    try {
      await navigator.clipboard.writeText(buildInstallCommand())
      setStatus('已复制 Windows 注册命令到剪贴板')
    } catch {
      setStatus('请手动选中上方命令框复制')
    }
  }
  $('btn-copy-install').addEventListener('click', () => void copyInstallCmd())
  $('btn-copy-diag-cmd').addEventListener('click', () => void copyInstallCmd())
  $('btn-copy-diag').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(buildDiagnosticsText())
      setStatus('已复制完整诊断信息到剪贴板')
    } catch {
      setStatus('无法自动复制，请直接框选上方报错文本复制')
    }
  })

  $('btn-select-all').addEventListener('click', () => {
    for (const item of getActiveItems(getCurrentInstance())) uncheckedIds.delete(item.id)
    renderFileList()
  })
  $('btn-select-none').addEventListener('click', () => {
    for (const item of getActiveItems(getCurrentInstance())) {
      if (uncheckedIds.has(item.id)) uncheckedIds.delete(item.id)
      else uncheckedIds.add(item.id)
    }
    renderFileList()
  })
  $('btn-exclude-sensitive').addEventListener('click', () => {
    for (const item of getActiveItems(getCurrentInstance())) {
      if (item.isSensitive) uncheckedIds.add(item.id)
    }
    renderFileList()
  })
  $('btn-clear-stack').addEventListener('click', async () => {
    const inst = getCurrentInstance()
    if (!inst) return
    if (isDemoMode) {
      inst.state.stackItems = []
      inst.stackCount = 0
      renderIdeWorkspaceSelect()
      return
    }
    await sendRuntimeMessage({ type: 'bg:clearIdeStack', instanceId: inst.instanceId })
    await refreshHostAndInstances()
    setStatus('已清空 IDE 暂存栈')
  })

  $('btn-inject-ide').addEventListener('click', () => void handleIdePack(false))
  $('btn-download-ide').addEventListener('click', () => void handleIdePack(true))

  // Tab 2: Text to File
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
      setStatus('无法自动读取剪贴板，请直接点击文本框按 Ctrl+V')
    }
  })
  $('btn-inject-text').addEventListener('click', async () => {
    const text = $<HTMLTextAreaElement>('text-input').value
    if (!text.trim()) {
      setStatus('请先输入或粘贴文本内容')
      return
    }
    const fileName = $<HTMLInputElement>('text-custom-name').value.trim()
    const ext = $<HTMLSelectElement>('text-ext-select').value
    if (isDemoMode) {
      setStatus(`演示模式：已转换 ${text.length} 字为 ${fileName || `paste${ext}`} 并准备注入`)
      return
    }
    const res = await sendRuntimeMessage<{ ok: boolean; fileName?: string; error?: string }>({
      type: 'bg:injectTextAsFile',
      text,
      fileName,
      ext
    })
    setStatus(res.ok ? `✅ 已转为文件注入：${res.fileName}` : `❌ 注入失败：${res.error || '未知错误'}`)
  })
  $('btn-text-bc-zip').addEventListener('click', () => void handleTextBlockClipPack('zip'))
  $('btn-text-bc-md').addEventListener('click', () => void handleTextBlockClipPack('single_md'))

  // Tab 3: Settings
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
}

async function boot(): Promise<void> {
  bindEvents()
  await syncSettingsToUi()
  await refreshHostAndInstances()
  updateTextStats()

  // Lightweight periodic refresh while side panel is open and visible
  if (!isDemoMode) {
    setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshHostAndInstances()
      }
    }, 5000)
  }
}

void boot()
