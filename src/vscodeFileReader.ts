import * as vscode from 'vscode'
import { type FileReadAdapter, readFileWithBudget, type SharedFileReadResult } from './fileReader'
import { normalizePathKey } from './formatter'

export function findOpenDocument(fileUri: vscode.Uri): vscode.TextDocument | undefined {
  const targetUriStr = fileUri.toString()
  const targetKey = normalizePathKey(fileUri.fsPath)
  return vscode.workspace.textDocuments.find(
    (d) =>
      d.uri.toString() === targetUriStr ||
      (d.uri.scheme === fileUri.scheme && normalizePathKey(d.uri.fsPath) === targetKey)
  )
}

const vscodeFileReadAdapter: FileReadAdapter<vscode.Uri> = {
  isUntitled: (uri) => uri.scheme === 'untitled',
  isLocalFile: (uri) => uri.scheme === 'file',
  getFsPath: (uri) => uri.fsPath,
  findOpenDocument: (uri) => {
    const openDoc = findOpenDocument(uri)
    if (!openDoc) {
      return undefined
    }
    return { text: openDoc.getText(), languageId: openDoc.languageId }
  },
  statSize: async (uri) => (await vscode.workspace.fs.stat(uri)).size,
  readFileBytes: async (uri) => vscode.workspace.fs.readFile(uri)
}

export async function readVscodeFileWithBudget(
  fileUri: vscode.Uri,
  remainingBudget: number
): Promise<SharedFileReadResult> {
  return readFileWithBudget(fileUri, remainingBudget, vscodeFileReadAdapter)
}
