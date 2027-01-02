import type * as vscode from 'vscode'
import { formatTokenCount } from './formatter'

export interface StackQuickPickItem extends vscode.QuickPickItem {
  clipId?: string
  action?: 'copy' | 'clear'
}

export interface StackItemSummary {
  id: string
  relativePath: string
  isSnippet: boolean
  lineRange?: string
  previewText?: string
  estimatedTokens?: number
}

export type TranslateFn = (message: string, ...args: Array<string | number | boolean>) => string

export function buildStackQuickPickTitle(itemCount: number, totalEstimatedTokens: number, t: TranslateFn): string {
  const totalTokensLabel = formatTokenCount(totalEstimatedTokens)
  return t('Clip Stack Manager ({0} items, {1})', itemCount, totalTokensLabel)
}

export function buildStackQuickPickItems(
  items: readonly StackItemSummary[],
  totalEstimatedTokens: number,
  deps: {
    t: TranslateFn
    separatorKind: vscode.QuickPickItemKind
    createTrashIcon: () => vscode.ThemeIcon
  }
): StackQuickPickItem[] {
  const { t, separatorKind, createTrashIcon } = deps
  const totalTokensLabel = formatTokenCount(totalEstimatedTokens)
  const qpItems: StackQuickPickItem[] = [
    {
      label: `$(copy) ${t('Copy All Stack Content to Clipboard')}`,
      description: t('{0} item(s) in stack · {1}', items.length, totalTokensLabel),
      action: 'copy'
    },
    {
      label: '',
      kind: separatorKind
    }
  ]

  items.forEach((item, index) => {
    const tag = item.isSnippet ? `(${item.lineRange})` : `(${t('Whole file')})`
    const itemTokenLabel = formatTokenCount(item.estimatedTokens ?? 0)
    qpItems.push({
      label: `${index + 1}. $(file-code) ${item.relativePath} ${tag}`,
      description: item.previewText ? `${itemTokenLabel} · ${item.previewText}` : itemTokenLabel,
      clipId: item.id,
      buttons: [
        {
          iconPath: createTrashIcon(),
          tooltip: t('Remove this item from stack')
        }
      ]
    })
  })

  qpItems.push(
    {
      label: '',
      kind: separatorKind
    },
    {
      label: `$(trash) ${t('Clear Entire Clip Stack')}`,
      action: 'clear'
    }
  )

  return qpItems
}

function matchesQuickPickFilter(
  item: Pick<StackQuickPickItem, 'label' | 'description'>,
  filterTokens: string[]
): boolean {
  const haystack = `${item.label} ${item.description ?? ''}`.toLowerCase()
  return filterTokens.every((token) => haystack.includes(token))
}

export function resolveNextActiveClipItem<T extends Pick<StackQuickPickItem, 'clipId' | 'label' | 'description'>>(
  removedClipIndex: number,
  nextItems: readonly T[],
  filterValue: string
): T | undefined {
  const clipItems = nextItems.filter((item) => item.clipId !== undefined)
  if (clipItems.length === 0) {
    return undefined
  }

  const clampedIndex = Math.min(Math.max(0, removedClipIndex), clipItems.length - 1)
  const filterTokens = filterValue
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0)

  if (filterTokens.length > 0) {
    for (let i = clampedIndex; i < clipItems.length; i++) {
      if (matchesQuickPickFilter(clipItems[i], filterTokens)) {
        return clipItems[i]
      }
    }
    for (let i = clampedIndex - 1; i >= 0; i--) {
      if (matchesQuickPickFilter(clipItems[i], filterTokens)) {
        return clipItems[i]
      }
    }
  }

  return clipItems[clampedIndex]
}
