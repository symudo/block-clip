import * as path from 'node:path'
import * as vscode from 'vscode'
import { isSensitivePath } from '../../shared/blockclipParser'
import type { ActiveEditorSnapshot, BridgeFileRef, PackRequestPayload } from '../../shared/protocol'
import type { ClipStackManager } from '../clipStack'
import { formatLineRange, getLanguage, isBinaryBuffer, isBinaryFile, normalizePathKey } from '../formatter'
import { type BridgeResolvedContent, IdeBridgeServer } from './ideBridgeServer'

function getWorkspaceRelativePath(uri: vscode.Uri): string {
  if (uri.scheme === 'untitled') {
    return path.basename(uri.path) || uri.toString()
  }
  const folder = vscode.workspace.getWorkspaceFolder(uri)
  if (!folder) return path.basename(uri.fsPath)
  const rel = path.relative(folder.uri.fsPath, uri.fsPath).replace(/\\/g, '/')
  if ((vscode.workspace.workspaceFolders?.length ?? 0) > 1) {
    return rel ? `${folder.name}/${rel}` : folder.name
  }
  return rel
}

function findOpenDocument(uri: vscode.Uri): vscode.TextDocument | undefined {
  const targetStr = uri.toString()
  const targetKey = normalizePathKey(uri.fsPath)
  return vscode.workspace.textDocuments.find(
    (d) =>
      d.uri.toString() === targetStr || (d.uri.scheme === uri.scheme && normalizePathKey(d.uri.fsPath) === targetKey)
  )
}

async function readUriPreferDirty(uri: vscode.Uri): Promise<{ content: string; isBinary: boolean } | null> {
  const openDoc = findOpenDocument(uri)
  if (openDoc) {
    return { content: openDoc.getText(), isBinary: false }
  }
  if (uri.scheme === 'untitled') return null
  if (isBinaryFile(uri.fsPath)) {
    return { content: '', isBinary: true }
  }
  try {
    const bytes = await vscode.workspace.fs.readFile(uri)
    if (isBinaryBuffer(bytes)) {
      return { content: '', isBinary: true }
    }
    return { content: Buffer.from(bytes).toString('utf8'), isBinary: false }
  } catch {
    return null
  }
}

export class VsCodeIdeBridge implements vscode.Disposable {
  private readonly server: IdeBridgeServer
  private readonly disposables: vscode.Disposable[] = []

  constructor(private readonly stackManager: ClipStackManager) {
    this.server = new IdeBridgeServer({
      ide: 'vscode',
      ideVersion: vscode.version,
      getWorkspaceInfo: () => {
        const first = vscode.workspace.workspaceFolders?.[0]
        return {
          name: vscode.workspace.name || first?.name || 'VS Code',
          fsPath: first?.uri.fsPath || ''
        }
      },
      getStackItems: () => this.collectStackItems(),
      getActiveEditor: () => this.collectActiveEditor(),
      getOpenTabs: () => this.collectOpenTabs(),
      readItemsForPack: (payload) => this.readItemsForPack(payload),
      clearStack: () => this.stackManager.clear(),
      removeStackItem: (id) => this.stackManager.removeById(id)
    })

    this.disposables.push(
      this.stackManager.onDidChange(() => this.server.scheduleStateSync(80)),
      vscode.window.onDidChangeActiveTextEditor(() => this.server.scheduleStateSync(150)),
      vscode.window.onDidChangeTextEditorSelection(() => this.server.scheduleStateSync(220)),
      vscode.workspace.onDidChangeTextDocument(() => this.server.scheduleStateSync(500)),
      vscode.window.tabGroups.onDidChangeTabs(() => this.server.scheduleStateSync(150))
    )
  }

  public getBridgeRoot(): string {
    return this.server.bridgeRoot
  }

  public async start(): Promise<void> {
    await this.server.start()
  }

  private collectStackItems(): BridgeFileRef[] {
    return this.stackManager.getItems().map((item) => {
      const openDoc = findOpenDocument(item.uri)
      const estimatedBytes = item.isSnippet
        ? Buffer.byteLength(item.snippetContent || '', 'utf8')
        : openDoc
          ? Buffer.byteLength(openDoc.getText(), 'utf8')
          : undefined
      return {
        id: item.id,
        fsPath: item.fsPath,
        relativePath: item.relativePath,
        language: item.language,
        isSnippet: item.isSnippet,
        lineRange: item.lineRange,
        previewText: item.previewText,
        estimatedBytes,
        isSensitive: isSensitivePath(item.relativePath),
        isDirty: Boolean(openDoc?.isDirty),
        addedAt: item.addedAt
      }
    })
  }

  private collectActiveEditor(): ActiveEditorSnapshot | null {
    const editor = vscode.window.activeTextEditor
    if (!editor) return null
    const doc = editor.document
    if (doc.uri.scheme !== 'file' && doc.uri.scheme !== 'untitled') return null

    const relativePath = getWorkspaceRelativePath(doc.uri)
    const hasSelection = !editor.selection.isEmpty
    const selectionText = hasSelection ? doc.getText(editor.selection) : ''
    const selectionLineRange = hasSelection
      ? formatLineRange(editor.selection.start.line, editor.selection.end.line, editor.selection.end.character)
      : undefined

    return {
      fsPath: doc.uri.fsPath,
      relativePath,
      language: getLanguage(doc.uri.fsPath) || doc.languageId || 'plaintext',
      isDirty: doc.isDirty,
      estimatedBytes: Buffer.byteLength(doc.getText(), 'utf8'),
      isSensitive: isSensitivePath(relativePath),
      hasSelection,
      selectionLineRange,
      selectionBytes: hasSelection ? Buffer.byteLength(selectionText, 'utf8') : undefined,
      selectionPreview: hasSelection ? selectionText.trim().slice(0, 80) : undefined
    }
  }

  private collectOpenTabs(): BridgeFileRef[] {
    const refs: BridgeFileRef[] = []
    const seen = new Set<string>()
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const input = tab.input as { uri?: vscode.Uri } | undefined
        const uri = input?.uri
        if (!uri || (uri.scheme !== 'file' && uri.scheme !== 'untitled')) continue
        const key = normalizePathKey(uri.fsPath || uri.toString())
        if (seen.has(key)) continue
        seen.add(key)

        const relativePath = getWorkspaceRelativePath(uri)
        const openDoc = findOpenDocument(uri)
        refs.push({
          id: `tab:${key}`,
          fsPath: uri.fsPath,
          relativePath,
          language: getLanguage(uri.fsPath) || openDoc?.languageId || 'plaintext',
          isSnippet: false,
          estimatedBytes: openDoc ? Buffer.byteLength(openDoc.getText(), 'utf8') : undefined,
          isSensitive: isSensitivePath(relativePath),
          isDirty: Boolean(openDoc?.isDirty)
        })
      }
    }
    return refs
  }

  private async readItemsForPack(payload: PackRequestPayload): Promise<BridgeResolvedContent[]> {
    const selectedSet = payload.selectedIds && payload.selectedIds.length > 0 ? new Set(payload.selectedIds) : null
    const results: BridgeResolvedContent[] = []

    if (payload.source === 'activeSelection') {
      const editor = vscode.window.activeTextEditor
      if (!editor || editor.selection.isEmpty) return []
      const doc = editor.document
      const relativePath = getWorkspaceRelativePath(doc.uri)
      const lineRange = formatLineRange(
        editor.selection.start.line,
        editor.selection.end.line,
        editor.selection.end.character
      )
      results.push({
        relativePath,
        language: getLanguage(doc.uri.fsPath) || doc.languageId || 'plaintext',
        content: doc.getText(editor.selection),
        isBinary: false,
        lineRange
      })
      return results
    }

    if (payload.source === 'activeFile') {
      const editor = vscode.window.activeTextEditor
      if (!editor) return []
      const doc = editor.document
      results.push({
        relativePath: getWorkspaceRelativePath(doc.uri),
        language: getLanguage(doc.uri.fsPath) || doc.languageId || 'plaintext',
        content: doc.getText(),
        isBinary: false
      })
      return results
    }

    if (payload.source === 'openTabs') {
      const tabs = this.collectOpenTabs()
      for (const tab of tabs) {
        if (selectedSet && !selectedSet.has(tab.id)) continue
        const uri = vscode.Uri.file(tab.fsPath)
        const data = await readUriPreferDirty(uri)
        if (!data) continue
        results.push({
          relativePath: tab.relativePath,
          language: tab.language,
          content: data.content,
          isBinary: data.isBinary
        })
      }
      return results
    }

    // Default: 'stack' or 'customItems'
    for (const item of this.stackManager.getItems()) {
      if (selectedSet && !selectedSet.has(item.id)) continue
      if (item.isSnippet) {
        results.push({
          relativePath: item.relativePath,
          language: item.language,
          content: item.snippetContent || '',
          isBinary: false,
          lineRange: item.lineRange
        })
      } else {
        const data = await readUriPreferDirty(item.uri)
        if (!data) continue
        results.push({
          relativePath: item.relativePath,
          language: item.language,
          content: data.content,
          isBinary: data.isBinary
        })
      }
    }
    return results
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose()
    }
    void this.server.dispose()
  }
}
