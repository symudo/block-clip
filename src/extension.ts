import type * as vscode from 'vscode'
import { ClipStackManager } from './clipStack'
import { registerClipStackCommands } from './clipStackCommands'
import { registerCopyCommands } from './copyCommands'

export { collectTargetFileUris } from './clipboardExporter'
export {
  type ConcurrencyLimiter,
  createConcurrencyLimiter,
  DEFAULT_DIRECTORY_READ_CONCURRENCY
} from './concurrency'
export {
  type CollectFolderOptions,
  collectFolderFileUris,
  type GitIgnoreScopeCache
} from './directoryTraversal'

export function activate(context: vscode.ExtensionContext) {
  const stackManager = ClipStackManager.getInstance()

  context.subscriptions.push(
    ...registerCopyCommands(),
    ...registerClipStackCommands(stackManager),
    stackManager.getStatusBarItem()
  )
}

export function deactivate() {
  ClipStackManager.resetInstance()
}
