#!/usr/bin/env node
/**
 * Verifies WCAG 2.2 AA color contrast ratios for all companion userscript themes.
 * - Normal text pairs (SC 1.4.3): >= 4.5:1
 * - Non-text UI borders & focus rings (SC 1.4.11): >= 3.0:1
 */

import { contrastRatio, PASTE_THEMES, ZIP_THEMES } from './src/shared/contrast.js'

const failures = []
let checked = 0

function assertPair(label, fg, bg, minRatio) {
  checked++
  const ratio = contrastRatio(fg, bg)
  if (!Number.isFinite(ratio) || ratio < minRatio) {
    failures.push(
      `${label}: ${fg} on ${bg} => ${Number.isFinite(ratio) ? ratio.toFixed(2) : 'NaN'}:1 (min ${minRatio}:1)`
    )
  }
}

function checkZipPalette(name, p) {
  assertPair(`${name} text on bg`, p.text, p.bg, 4.5)
  assertPair(`${name} text on surface`, p.text, p.surface, 4.5)
  assertPair(`${name} text on inputBg`, p.text, p.inputBg, 4.5)
  assertPair(`${name} textDim on bg`, p.textDim, p.bg, 4.5)
  assertPair(`${name} textDim on surface`, p.textDim, p.surface, 4.5)
  assertPair(`${name} primaryOnFill on primaryFill`, p.primaryOnFill, p.primaryFill, 4.5)
  assertPair(`${name} primaryOnFill on primaryHover`, p.primaryOnFill, p.primaryHover, 4.5)
  assertPair(`${name} primaryFg on bg`, p.primaryFg, p.bg, 4.5)
  assertPair(`${name} primaryFg on surface`, p.primaryFg, p.surface, 4.5)
  assertPair(`${name} tagFg on tagBg`, p.tagFg, p.tagBg, 4.5)
  assertPair(`${name} dockFg on dockBgSolid`, p.dockFg, p.dockBgSolid, 4.5)
  assertPair(`${name} successFg on bg`, p.successFg, p.bg, 4.5)
  assertPair(`${name} successFg on successBg`, p.successFg, p.successBg, 4.5)
  assertPair(`${name} errorFg on bg`, p.errorFg, p.bg, 4.5)
  assertPair(`${name} errorFg on surface`, p.errorFg, p.surface, 4.5)
  assertPair(`${name} warnText on bg`, p.warnText, p.bg, 4.5)
  assertPair(`${name} warnText on warnBg`, p.warnText, p.warnBg, 4.5)
  assertPair(`${name} borderStrong on bg`, p.borderStrong, p.bg, 3.0)
  assertPair(`${name} borderStrong on surface`, p.borderStrong, p.surface, 3.0)
  assertPair(`${name} focusRingOuter on focusRingInner`, p.focusRingOuter, p.focusRingInner, 3.0)
}

function checkPastePalette(name, theme, modeName) {
  const p = theme[modeName]
  const label = `${name}.${modeName}`
  assertPair(`${label} textMain on bgPanel`, p.textMain, p.bgPanel, 4.5)
  assertPair(`${label} textMain on bgSubtle`, p.textMain, p.bgSubtle, 4.5)
  assertPair(`${label} textMain on bgInput`, p.textMain, p.bgInput, 4.5)
  assertPair(`${label} textMuted on bgPanel`, p.textMuted, p.bgPanel, 4.5)
  assertPair(`${label} textMuted on bgSubtle`, p.textMuted, p.bgSubtle, 4.5)
  assertPair(`${label} accentOnFill on accentFill`, theme.accentOnFill, theme.accentFill, 4.5)
  assertPair(`${label} accentFg on bgPanel`, p.accentFg, p.bgPanel, 4.5)
  assertPair(`${label} accentFg on bgSubtle`, p.accentFg, p.bgSubtle, 4.5)
  assertPair(`${label} accentFg on segActive`, p.accentFg, p.segActive, 4.5)
  assertPair(`${label} errorFg on bgPanel`, p.errorFg, p.bgPanel, 4.5)
  assertPair(`${label} toastFg on toastSuccessBg`, p.toastFg, p.toastSuccessBg, 4.5)
  assertPair(`${label} toastFg on toastErrorBg`, p.toastFg, p.toastErrorBg, 4.5)
  assertPair(`${label} toastFg on toastWarnBg`, p.toastFg, p.toastWarnBg, 4.5)
  assertPair(`${label} toastFg on toastInfoBg`, p.toastFg, p.toastInfoBg, 4.5)
  assertPair(`${label} borderIn on bgPanel`, p.borderIn, p.bgPanel, 3.0)
  assertPair(`${label} borderIn on bgInput`, p.borderIn, p.bgInput, 3.0)
  assertPair(`${label} focusRingOuter on focusRingInner`, p.focusRingOuter, p.focusRingInner, 3.0)
}

for (const [themeName, modes] of Object.entries(ZIP_THEMES)) {
  checkZipPalette(`zip.${themeName}.light`, modes.light)
  checkZipPalette(`zip.${themeName}.dark`, modes.dark)
}

for (const [themeName, theme] of Object.entries(PASTE_THEMES)) {
  checkPastePalette(`paste.${themeName}`, theme, 'light')
  checkPastePalette(`paste.${themeName}`, theme, 'dark')
}

if (failures.length > 0) {
  console.error(`Contrast check FAILED (${failures.length}/${checked} pairs):`)
  for (const f of failures) console.error(`  - ${f}`)
  process.exitCode = 1
} else {
  console.log(`Contrast check PASSED (${checked}/${checked} pairs meet WCAG 2.2 AA).`)
}
