import * as vscode from 'vscode'
import { type FileReadAdapter, readFileWithBudget, type SharedFileReadResult } from './fileReader'
import { normalizePathKey } from './formatter'

export interface OpenDocumentIndex {
  find: (fileUri: vscode.Uri) => vscode.TextDocument | undefined
}

function makeSchemePathKey(scheme: string, fsPath: string): string {
  return `${scheme}\0${normalizePathKey(fsPath)}`
}

export function createOpenDocumentIndex(
  documents: readonly vscode.TextDocument[] = vscode.workspace.textDocuments
): OpenDocumentIndex {
  const byUri = new Map<string, vscode.TextDocument>()
  const bySchemePath = new Map<string, vscode.TextDocument>()

  for (const doc of documents) {
    const uriKey = doc.uri.toString()
    if (!byUri.has(uriKey)) {
      byUri.set(uriKey, doc)
    }
    const schemePathKey = makeSchemePathKey(doc.uri.scheme, doc.uri.fsPath)
    if (!bySchemePath.has(schemePathKey)) {
      bySchemePath.set(schemePathKey, doc)
    }
  }

  return {
    find(fileUri: vscode.Uri): vscode.TextDocument | undefined {
      if (byUri.size === 0) {
        return undefined
      }
      const exact = byUri.get(fileUri.toString())
      if (exact) {
        return exact
      }
      return bySchemePath.get(makeSchemePathKey(fileUri.scheme, fileUri.fsPath))
    }
  }
}

export function findOpenDocument(
  fileUri: vscode.Uri,
  openDocIndex?: OpenDocumentIndex
): vscode.TextDocument | undefined {
  if (openDocIndex) {
    return openDocIndex.find(fileUri)
  }
  const targetUriStr = fileUri.toString()
  const targetKey = normalizePathKey(fileUri.fsPath)
  return vscode.workspace.textDocuments.find(
    (d) =>
      d.uri.toString() === targetUriStr ||
      (d.uri.scheme === fileUri.scheme && normalizePathKey(d.uri.fsPath) === targetKey)
  )
}

function toOpenDocumentSnapshot(openDoc: vscode.TextDocument | undefined) {
  if (!openDoc) {
    return undefined
  }
  return { text: openDoc.getText(), languageId: openDoc.languageId }
}

const vscodeFileReadAdapter: FileReadAdapter<vscode.Uri> = {
  isUntitled: (uri) => uri.scheme === 'untitled',
  isLocalFile: (uri) => uri.scheme === 'file',
  getFsPath: (uri) => uri.fsPath,
  findOpenDocument: (uri) => toOpenDocumentSnapshot(findOpenDocument(uri)),
  statSize: async (uri) => (await vscode.workspace.fs.stat(uri)).size,
  readFileBytes: async (uri) => vscode.workspace.fs.readFile(uri)
}

export async function readVscodeFileWithBudget(
  fileUri: vscode.Uri,
  remainingBudget: number,
  openDocIndex?: OpenDocumentIndex
): Promise<SharedFileReadResult> {
  const adapter = openDocIndex
    ? {
        ...vscodeFileReadAdapter,
        findOpenDocument: (uri: vscode.Uri) => toOpenDocumentSnapshot(openDocIndex.find(uri))
      }
    : vscodeFileReadAdapter
  return readFileWithBudget(fileUri, remainingBudget, adapter)
}
