/**
 * Shared site DOM selectors and dock geometry for ChatGPT (chatgpt.com / chat.openai.com).
 */

import { isVisibleOnce, lastVisible } from '../shared/dom.js'

const CHATGPT_EDITOR_SELECTORS = [
  'div.ProseMirror[contenteditable="true"]',
  'div#prompt-textarea.ProseMirror[contenteditable="true"]',
  '#prompt-textarea[contenteditable="true"]',
  'textarea#prompt-textarea',
  'textarea#mobile-composer-prompt',
  'form div[contenteditable="true"][role="textbox"]',
  'div[contenteditable="true"][role="textbox"]',
  'form textarea[data-id="root"]',
  'form textarea[placeholder]',
  'form textarea'
]

const EXCLUDE_EDITOR_SEL = 'dialog, [role="dialog"], [role="search"], [data-testid^="conversation-turn-"]'

export function findChatGptEditor() {
  const active = document.activeElement
  if (
    active &&
    isVisibleOnce(active) &&
    !active.disabled &&
    !active.readOnly &&
    !active.closest?.(EXCLUDE_EDITOR_SEL) &&
    CHATGPT_EDITOR_SELECTORS.some((s) => active.matches?.(s))
  ) {
    return active
  }
  return lastVisible(CHATGPT_EDITOR_SELECTORS, EXCLUDE_EDITOR_SEL)
}

export function findChatGptUploadScope(editor) {
  if (!editor) return document.body
  const explicit = editor.closest('form[data-type="unified-composer"]') || editor.closest('form')
  if (explicit) return explicit
  let el = editor
  for (let i = 0; i < 5 && el.parentElement; i++) {
    if (el.parentElement === document.body || el.parentElement.tagName === 'MAIN') break
    el = el.parentElement
  }
  return el || document.body
}

export function findChatGptComposerBox(editorArg = null) {
  const editor = editorArg || findChatGptEditor()
  if (!editor || !editor.isConnected) return null
  const vw = window.innerWidth || document.documentElement.clientWidth || 1280
  const vh = window.innerHeight || document.documentElement.clientHeight || 800
  const isReasonable = (el) => {
    if (!el || !el.isConnected) return false
    const r = el.getBoundingClientRect()
    return r.width >= 180 && r.height >= 36 && r.height <= vh * 0.72
  }
  const bg = editor.closest('#composer-background')
  if (bg && isReasonable(bg)) return bg
  const fieldset = editor.closest('form fieldset')
  if (fieldset && isReasonable(fieldset) && fieldset.getBoundingClientRect().width <= vw * 0.88) {
    return fieldset
  }
  const form = editor.closest('form[data-type="unified-composer"]') || editor.closest('form')
  if (form && isReasonable(form)) {
    const formRect = form.getBoundingClientRect()
    if (formRect.width <= vw * 0.88) return form
    let cur = editor.parentElement
    let best = form
    while (cur && cur !== form) {
      if (isReasonable(cur)) {
        const cr = cur.getBoundingClientRect()
        if (cr.width >= 240 && cr.width < formRect.width - 24 && cr.height >= formRect.height * 0.7) {
          best = cur
        }
      }
      cur = cur.parentElement
    }
    return best
  }
  if (isReasonable(editor.parentElement)) return editor.parentElement
  return isReasonable(editor) ? editor : null
}

export function findChatGptDropTarget(editor, scope) {
  return scope || editor?.closest('form') || editor || document.body
}

export function computeChatGptDockCoords({ rect, vw, vh, btnW, btnH, rightOffset = 4 }) {
  const rawX = rect.right - rightOffset - btnW
  const x = Math.round(Math.min(Math.max(8, rawX), Math.max(8, vw - btnW - 8)))
  let rawY = rect.top - btnH - 6
  if (rawY < 8) rawY = rect.bottom + 6
  const y = Math.round(Math.min(Math.max(8, rawY), Math.max(8, vh - btnH - 4)))
  return { x, y }
}
