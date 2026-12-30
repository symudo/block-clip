/**
 * Shared site DOM selectors and dock geometry for Gemini & Google AI Studio.
 */

import { hasVisualCardBox, resolveCompactComposerBox } from '../shared/docking.js'
import { isVisibleOnce, lastVisible } from '../shared/dom.js'

export function isGeminiHost() {
  return location.hostname.includes('gemini.google.com')
}

const GEMINI_EDITOR_SELECTORS = [
  'div.ql-editor[role="textbox"]',
  'rich-textarea div[contenteditable="true"]',
  'div[contenteditable="true"][role="textbox"]'
]

const AISTUDIO_EDITOR_SELECTORS = [
  'ms-prompt-box textarea',
  'ms-prompt-input-wrapper textarea',
  '.prompt-box-container textarea',
  'footer ms-autosize-textarea textarea',
  'textarea[aria-label="Enter a prompt"]',
  'textarea[aria-label="Type something"]',
  'textarea[formcontrolname="promptText"]',
  'ms-prompt-box div[contenteditable="true"]',
  'ms-chunk-input textarea',
  'footer textarea'
]

export function findGeminiEditor() {
  const isGemini = isGeminiHost()
  if (isGemini) {
    const active = document.activeElement
    if (active && isVisibleOnce(active) && GEMINI_EDITOR_SELECTORS.some((s) => active.matches?.(s))) return active
    return lastVisible(GEMINI_EDITOR_SELECTORS)
  }
  const active = document.activeElement
  if (
    active &&
    isVisibleOnce(active) &&
    !active.closest('ms-system-instructions') &&
    AISTUDIO_EDITOR_SELECTORS.some((s) => active.matches?.(s))
  ) {
    return active
  }
  return lastVisible(AISTUDIO_EDITOR_SELECTORS, 'ms-system-instructions')
}

export function findGeminiComposerBox(editor) {
  if (!editor) return null
  if (isGeminiHost()) {
    return resolveCompactComposerBox(editor, [
      '[data-testid="vega-composer"]',
      'fieldset.input-area-fieldset',
      '.text-input-field.simplified-input-area',
      '.text-input-field',
      'input-area-v2',
      '.input-area',
      '.input-area-container',
      'fieldset',
      'input-container',
      'form'
    ])
  }
  return resolveCompactComposerBox(
    editor,
    [
      '.prompt-box-container',
      '.composer-surface',
      '.prompt-input-wrapper-container',
      'ms-prompt-input-wrapper',
      'ms-prompt-box',
      'ms-chunk-input',
      'footer'
    ],
    { preferVisualCard: true }
  )
}

export function findGeminiUploadScope(editor) {
  if (!editor) return document.body
  if (isGeminiHost()) {
    const explicit =
      editor.closest('[data-testid="vega-composer"]') ||
      editor.closest('[data-testid="vega-shell"]') ||
      editor.closest('input-container') ||
      editor.closest('.input-area-container') ||
      editor.closest('form')
    if (explicit) return explicit
    let el = editor
    for (let i = 0; i < 5 && el.parentElement; i++) {
      if (el.parentElement === document.body || el.parentElement.tagName === 'MAIN') break
      el = el.parentElement
    }
    return el || document.body
  }
  return (
    editor.closest('.prompt-box-container') ||
    editor.closest('ms-prompt-box') ||
    editor.closest('ms-prompt-input-wrapper') ||
    editor.closest('ms-chunk-input') ||
    editor.closest('footer') ||
    editor.closest('ms-chunk-editor') ||
    document.body
  )
}

export function findGeminiDropTarget(editor, scope) {
  if (isGeminiHost()) {
    return (
      editor?.closest('xap-attachments-drop-zone') ||
      editor?.closest('[xap-drop-zone]') ||
      scope ||
      editor ||
      document.body
    )
  }
  return editor?.closest('ms-chunk-editor') || editor?.closest('ms-prompt-box') || scope || editor || document.body
}

export function computeGeminiDockCoords({ box, rect, vw, vh, btnW, btnH, leftOffset = 0 }) {
  const isAistudio = !isGeminiHost()
  let padLeft = 0
  if (isAistudio && box && !hasVisualCardBox(box)) {
    try {
      padLeft = parseFloat(getComputedStyle(box).paddingLeft) || 0
    } catch {
      padLeft = 0
    }
  }
  const rawX = rect.left + padLeft + leftOffset
  const x = Math.round(Math.min(Math.max(8, rawX), Math.max(8, vw - btnW - 8)))
  const spaceBelow = vh - rect.bottom
  let rawY = spaceBelow >= btnH + 4 ? Math.min(rect.bottom + 8, vh - btnH - 4) : rect.top - btnH - 8
  if (rawY < 8) rawY = Math.min(rect.bottom + 6, vh - btnH - 4)
  const y = Math.round(Math.min(Math.max(8, rawY), Math.max(8, vh - btnH - 4)))
  return { x, y }
}
