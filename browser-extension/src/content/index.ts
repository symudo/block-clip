import { estimateBlockClipForChat, mergeParsedFiles, parseBlockClipText } from '../../../shared/blockclipParser'
import { base64ToBytes } from '../../../shared/chunkCodec'
import {
  formatBytes,
  getMimeType,
  inferArchiveFileName,
  makeTextFileName,
  utf8ByteLength
} from '../../../shared/fileNaming'
import { buildSingleMarkdownText } from '../../../shared/markdownPacker'
import type { ExportFormat } from '../../../shared/protocol'
import { buildZipArchive } from '../../../shared/zipBuilder'
import { extApi } from '../shared/browserApi'
import type { ContentInjectResponse, ContentRequest } from '../shared/messages'
import { loadSettings, saveSettings } from '../shared/settings'
import { resolveSiteAdapter } from './adapters/registry'
import { deliverFileToPage, isDispatchingSyntheticEvent } from './delivery'
import { LazyOverlay } from './overlay'

declare global {
  interface Window {
    __blockClipContentLoaded?: boolean
  }
}

function insertPlainTextIntoEditor(editor: HTMLElement | null, text: string): void {
  if (!editor) return
  editor.focus()
  if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
    const start = editor.selectionStart ?? editor.value.length
    const end = editor.selectionEnd ?? editor.value.length
    const next = `${editor.value.slice(0, start)}${text}${editor.value.slice(end)}`
    editor.value = next
    editor.selectionStart = editor.selectionEnd = start + text.length
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    return
  }
  try {
    document.execCommand('insertText', false, text)
  } catch {
    editor.textContent = `${editor.textContent || ''}${text}`
    editor.dispatchEvent(new Event('input', { bubbles: true }))
  }
}

function removePastedTextFromEditor(editor: HTMLElement | null, pastedText: string): void {
  if (!editor || !pastedText) return
  const normPasted = pastedText.replace(/\r\n/g, '\n')

  if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
    const val = editor.value
    let idx = val.lastIndexOf(pastedText)
    let len = pastedText.length
    if (idx < 0 && normPasted !== pastedText) {
      idx = val.lastIndexOf(normPasted)
      len = normPasted.length
    }
    if (idx >= 0) {
      editor.value = `${val.slice(0, idx)}${val.slice(idx + len)}`
      editor.selectionStart = editor.selectionEnd = idx
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    }
    return
  }

  const currentNorm = (editor.innerText || editor.textContent || '').replace(/\r\n/g, '\n').trim()
  if (!currentNorm) return
  editor.focus()

  if (currentNorm === normPasted.trim()) {
    try {
      const sel = window.getSelection()
      if (sel) {
        const range = document.createRange()
        range.selectNodeContents(editor)
        sel.removeAllRanges()
        sel.addRange(range)
        if (document.execCommand('delete')) {
          editor.dispatchEvent(new Event('input', { bubbles: true }))
          return
        }
      }
    } catch {}
    editor.textContent = ''
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    return
  }

  // If the user had prompt text alongside the pasted BlockClip block, undo the paste when possible
  try {
    const beforeLen = currentNorm.length
    if (beforeLen >= normPasted.trim().length && document.execCommand('undo')) {
      const afterNorm = (editor.innerText || editor.textContent || '').replace(/\r\n/g, '\n').trim()
      if (afterNorm.length < beforeLen) {
        editor.dispatchEvent(new Event('input', { bubbles: true }))
      }
    }
  } catch {}
}

export function initContentScript(): void {
  if (window.__blockClipContentLoaded) return
  window.__blockClipContentLoaded = true

  const adapter = resolveSiteAdapter(location.hostname)
  const overlay = new LazyOverlay()
  let busy = false

  async function rememberStrategy(strategy: 'paste' | 'input' | 'drop'): Promise<void> {
    try {
      const settings = await loadSettings()
      if (settings.lastStrategyBySite[adapter.id] !== strategy) {
        await saveSettings({
          lastStrategyBySite: { ...settings.lastStrategyBySite, [adapter.id]: strategy }
        })
      }
    } catch {}
  }

  async function deliverFileWithFeedback(file: File, label: string): Promise<ContentInjectResponse> {
    if (busy) {
      overlay.showToast('正在处理上一个附件，请稍候…', 'info', 1800)
      return { ok: false, error: 'Busy' }
    }
    busy = true
    try {
      const settings = await loadSettings()
      const preferred = settings.lastStrategyBySite[adapter.id]
      const res = await deliverFileToPage({
        adapter,
        file,
        uploadMode: settings.uploadMode,
        preferredChannel: preferred
      })
      if (res.ok) {
        if (res.strategy) void rememberStrategy(res.strategy)
        overlay.showToast(`✅ ${label}: ${file.name} (${formatBytes(file.size)})`, 'success', 2800)
        return { ok: true, siteId: adapter.id, strategy: res.strategy }
      }
      overlay.showToast(`⚠️ ${res.error || '未能挂载附件'}`, 'error', 3600)
      return { ok: false, siteId: adapter.id, error: res.error }
    } finally {
      busy = false
    }
  }

  async function packBlockClipTextAndDeliver(
    rawText: string,
    format: ExportFormat,
    editorToClean: HTMLElement | null = null
  ): Promise<void> {
    const settings = await loadSettings()
    const parsed = parseBlockClipText(rawText)
    let merged = mergeParsedFiles(parsed)
    if (settings.skipBinaryPlaceholders) {
      merged = merged.filter((m) => !m.isBinary)
    }
    if (settings.excludeSensitiveByDefault) {
      merged = merged.filter((m) => !m.isSensitive)
    }
    if (merged.length === 0) {
      overlay.showToast('未解析到可打包的有效代码文件', 'error', 2600)
      return
    }

    if (format === 'single_md') {
      const mdText = buildSingleMarkdownText(merged, 'BlockClip Code Bundle')
      const { fileName } = inferArchiveFileName(
        merged.map((m) => m.relativePath),
        '.md'
      )
      const file = new File([mdText], fileName, { type: 'text/markdown' })
      if (editorToClean) removePastedTextFromEditor(editorToClean, rawText)
      const res = await deliverFileWithFeedback(file, `已合并 ${merged.length} 个文件`)
      if (!res.ok && editorToClean) insertPlainTextIntoEditor(editorToClean, rawText)
      return
    }

    const zip = await buildZipArchive(merged.map((m) => ({ relativePath: m.relativePath, content: m.content })))
    const { fileName } = inferArchiveFileName(
      merged.map((m) => m.relativePath),
      '.zip'
    )
    const zipBuffer = zip.bytes.buffer.slice(
      zip.bytes.byteOffset,
      zip.bytes.byteOffset + zip.bytes.byteLength
    ) as ArrayBuffer
    const file = new File([zipBuffer], fileName, { type: 'application/zip' })
    if (editorToClean) removePastedTextFromEditor(editorToClean, rawText)
    const res = await deliverFileWithFeedback(file, `已打包 ${zip.fileCount} 个文件 (${zip.engine})`)
    if (!res.ok && editorToClean) insertPlainTextIntoEditor(editorToClean, rawText)
  }

  async function deliverPlainTextAsFile(text: string, customName = ''): Promise<void> {
    const settings = await loadSettings()
    const { fileName } = makeTextFileName(text, customName, settings.defaultTextExt, settings.smartFileName)
    const file = new File([text], fileName, { type: getMimeType(fileName) })
    await deliverFileWithFeedback(file, '已转为文件附件')
  }

  // Keep a lightweight cached copy of settings in memory for synchronous paste decisions
  let cachedSettings = {
    autoInterceptLongText: true,
    autoInterceptBlockClip: false,
    longTextThreshold: 4000,
    exportFormat: 'zip' as ExportFormat
  }

  void loadSettings().then((s) => {
    cachedSettings = {
      autoInterceptLongText: s.autoInterceptLongText,
      autoInterceptBlockClip: s.autoInterceptBlockClip,
      longTextThreshold: s.longTextThreshold,
      exportFormat: s.exportFormat
    }
  })

  extApi?.storage?.onChanged?.addListener?.((changes: Record<string, any>) => {
    const next = changes?.blockclip_ext_settings_v1?.newValue
    if (next) {
      cachedSettings = {
        autoInterceptLongText: Boolean(next.autoInterceptLongText),
        autoInterceptBlockClip: Boolean(next.autoInterceptBlockClip),
        longTextThreshold: Number(next.longTextThreshold) || 4000,
        exportFormat: next.exportFormat === 'single_md' ? 'single_md' : 'zip'
      }
    }
  })

  // Zero-persistent-DOM smart paste capture listener
  window.addEventListener(
    'paste',
    (e: ClipboardEvent) => {
      if (isDispatchingSyntheticEvent() || busy) return
      const cd = e.clipboardData
      if (!cd) return

      // Pure image/file pastes always pass through natively
      const hasNativeFile = Array.from(cd.items || []).some((it) => it.kind === 'file')
      const text = cd.getData('text/plain') || ''
      if (!text) return
      if (hasNativeFile && text.length < 400) return

      const editor = adapter.findEditor(document)
      if (!editor) return
      const target = e.target as Node | null
      const active = document.activeElement
      const inEditor =
        target === editor ||
        active === editor ||
        (active && editor.contains(active)) ||
        (target && editor.contains(target))
      if (!inEditor) return

      const bcProbe = estimateBlockClipForChat(text)
      if (bcProbe.match) {
        if (cachedSettings.autoInterceptBlockClip) {
          e.preventDefault()
          e.stopPropagation()
          e.stopImmediatePropagation()
          const fmt = cachedSettings.exportFormat
          void packBlockClipTextAndDeliver(text, fmt).then(() => {
            overlay.showToast(`已自动转为${fmt === 'single_md' ? '单文件 MD' : 'ZIP 压缩包'}附件`, 'success', 3600, {
              label: '改贴原文',
              onClick: () => insertPlainTextIntoEditor(editor, text)
            })
          })
        } else {
          const zipBtn = {
            label: '📦 打包 ZIP',
            primary: cachedSettings.exportFormat !== 'single_md',
            onClick: () => void packBlockClipTextAndDeliver(text, 'zip', editor)
          }
          const mdBtn = {
            label: '📄 单文件 MD',
            primary: cachedSettings.exportFormat === 'single_md',
            onClick: () => void packBlockClipTextAndDeliver(text, 'single_md', editor)
          }
          overlay.showActionPill(
            `检测到 BlockClip 代码 (${bcProbe.estimatedFiles} 个文件 · ${formatBytes(utf8ByteLength(text))})`,
            cachedSettings.exportFormat === 'single_md' ? [mdBtn, zipBtn] : [zipBtn, mdBtn]
          )
        }
        return
      }

      if (cachedSettings.autoInterceptLongText && text.length >= cachedSettings.longTextThreshold) {
        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()
        void deliverPlainTextAsFile(text).then(() => {
          overlay.showToast(`已将 ${text.length.toLocaleString()} 字长文本转为附件`, 'success', 3500, {
            label: '改贴原文',
            onClick: () => insertPlainTextIntoEditor(editor, text)
          })
        })
      }
    },
    true
  )

  // Handle commands from Background / Side Panel
  const useFirefoxPromise = typeof (globalThis as any).browser !== 'undefined'
  extApi?.runtime?.onMessage?.addListener?.((msg: ContentRequest, _sender: any, sendResponse: (resp: any) => void) => {
    if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('cs:')) return false

    if (msg.type === 'cs:ping') {
      const pong = { ok: true, siteId: adapter.id, displayName: adapter.displayName }
      if (useFirefoxPromise) return Promise.resolve(pong)
      sendResponse(pong)
      return false
    }

    if (msg.type === 'cs:injectFile') {
      const bytes = base64ToBytes(msg.dataBase64)
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      const file = new File([buf], msg.fileName, { type: msg.mimeType || getMimeType(msg.fileName) })
      const label =
        msg.sourceLabel === 'IDE'
          ? `IDE 直连注入${msg.fileCount ? ` (${msg.fileCount} 文件)` : ''}${msg.fallbackDisk ? ' [磁盘兜底]' : ''}`
          : '已注入文件'
      const promise = deliverFileWithFeedback(file, label)
      if (useFirefoxPromise) return promise
      void promise.then(sendResponse)
      return true
    }

    if (msg.type === 'cs:triggerClipboardAsFile') {
      const promise = (async () => {
        try {
          const text = await navigator.clipboard.readText()
          if (!text || !text.trim()) {
            overlay.showToast('剪贴板为空，未检测到文本', 'info', 2200)
            return { ok: false, error: 'Empty clipboard' }
          }
          const parsed = parseBlockClipText(text)
          if (parsed.length > 0) {
            await packBlockClipTextAndDeliver(text, msg.format || cachedSettings.exportFormat)
          } else {
            await deliverPlainTextAsFile(text, msg.customName || '')
          }
          return { ok: true, siteId: adapter.id }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err)
          overlay.showToast(
            '页面直接读剪贴板受限，请点工具栏 BlockClip 侧边栏「一键读剪贴板」或直接 Ctrl+V',
            'error',
            3600
          )
          return { ok: false, error: errMsg }
        }
      })()
      if (useFirefoxPromise) return promise
      void promise.then(sendResponse)
      return true
    }

    return false
  })
}

initContentScript()
