/**
 * WCAG 2.2 Level AA color tokens (SC 1.4.3 >= 4.5:1 text, SC 1.4.11 >= 3.0:1 UI borders)
 * split into fill/on-fill and foreground roles across light & dark themes.
 */

export const ZIP_THEMES = {
  gemini: {
    dark: {
      bg: '#181b22',
      bgAlpha: 'rgba(24, 27, 34, 0.96)',
      surface: '#262b36',
      surfaceAlpha: 'rgba(38, 43, 54, 0.92)',
      inputBg: '#0e1016',
      inputBgAlpha: 'rgba(14, 16, 22, 0.88)',
      border: 'rgba(255, 255, 255, 0.16)',
      borderStrong: '#6b7694',
      text: '#e6edf3',
      textDim: '#9aa5b4',
      primaryFill: '#2563eb',
      primaryHover: '#1d4ed8',
      primaryOnFill: '#ffffff',
      primaryFg: '#60a5fa',
      tabGradient: 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)',
      tabShadow: '0 2px 10px rgba(37, 99, 235, 0.36)',
      barGradient: 'linear-gradient(90deg, #2563eb, #60a5fa)',
      spinnerTrack: 'rgba(96, 165, 250, 0.25)',
      tagBg: '#1c2b46',
      tagFg: '#93c5fd',
      tagBorder: 'rgba(96, 165, 250, 0.42)',
      dockBg: 'rgba(37, 99, 235, 0.26)',
      dockBgSolid: '#1d3156',
      dockHoverBg: 'rgba(37, 99, 235, 0.38)',
      dockFg: '#dbeafe',
      dockBorder: 'rgba(96, 165, 250, 0.62)',
      successBg: '#173832',
      successFg: '#34d399',
      successBorder: 'rgba(52, 211, 153, 0.5)',
      errorFg: '#f87171',
      errorBorder: 'rgba(248, 113, 113, 0.55)',
      warnBg: '#362d1b',
      warnBgAlpha: 'rgba(245, 158, 11, 0.16)',
      warnBorder: 'rgba(251, 191, 36, 0.48)',
      warnText: '#fbbf24',
      focusRingInner: '#181b22',
      focusRingOuter: '#93c5fd',
      shadow: '0 14px 38px rgba(0, 0, 0, 0.52), 0 2px 10px rgba(0, 0, 0, 0.28)',
      scrollThumb: 'rgba(255, 255, 255, 0.24)'
    },
    light: {
      bg: '#ffffff',
      bgAlpha: 'rgba(255, 255, 255, 0.98)',
      surface: '#f3f6fa',
      surfaceAlpha: 'rgba(243, 246, 250, 0.96)',
      inputBg: '#f8fafc',
      inputBgAlpha: 'rgba(248, 250, 252, 0.98)',
      border: 'rgba(15, 23, 42, 0.18)',
      borderStrong: '#768096',
      text: '#0f172a',
      textDim: '#526074',
      primaryFill: '#2563eb',
      primaryHover: '#1d4ed8',
      primaryOnFill: '#ffffff',
      primaryFg: '#1d4ed8',
      tabGradient: 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)',
      tabShadow: '0 2px 10px rgba(37, 99, 235, 0.32)',
      barGradient: 'linear-gradient(90deg, #2563eb, #1d4ed8)',
      spinnerTrack: 'rgba(37, 99, 235, 0.22)',
      tagBg: '#e0ecfe',
      tagFg: '#1d4ed8',
      tagBorder: 'rgba(29, 78, 216, 0.36)',
      dockBg: 'rgba(37, 99, 235, 0.12)',
      dockBgSolid: '#e6effd',
      dockHoverBg: 'rgba(37, 99, 235, 0.22)',
      dockFg: '#1d4ed8',
      dockBorder: 'rgba(29, 78, 216, 0.48)',
      successBg: '#def5ec',
      successFg: '#047857',
      successBorder: 'rgba(4, 120, 87, 0.44)',
      errorFg: '#b91c1c',
      errorBorder: 'rgba(185, 28, 28, 0.48)',
      warnBg: '#fef3c7',
      warnBgAlpha: 'rgba(245, 158, 11, 0.16)',
      warnBorder: 'rgba(180, 83, 9, 0.48)',
      warnText: '#92400e',
      focusRingInner: '#ffffff',
      focusRingOuter: '#1d4ed8',
      shadow: '0 14px 36px rgba(15, 23, 42, 0.18), 0 2px 10px rgba(15, 23, 42, 0.08)',
      scrollThumb: 'rgba(15, 23, 42, 0.26)'
    }
  },
  chatgpt: {
    dark: {
      bg: '#181b22',
      bgAlpha: 'rgba(24, 27, 34, 0.96)',
      surface: '#262b36',
      surfaceAlpha: 'rgba(38, 43, 54, 0.92)',
      inputBg: '#0e1016',
      inputBgAlpha: 'rgba(14, 16, 22, 0.88)',
      border: 'rgba(255, 255, 255, 0.16)',
      borderStrong: '#6b7694',
      text: '#e6edf3',
      textDim: '#9aa5b4',
      primaryFill: '#0b7a5e',
      primaryHover: '#08634c',
      primaryOnFill: '#ffffff',
      primaryFg: '#34d399',
      tabGradient: 'linear-gradient(180deg, #0b7a5e 0%, #08634c 100%)',
      tabShadow: '0 2px 10px rgba(11, 122, 94, 0.36)',
      barGradient: 'linear-gradient(90deg, #0b7a5e, #34d399)',
      spinnerTrack: 'rgba(52, 211, 153, 0.25)',
      tagBg: '#16352e',
      tagFg: '#34d399',
      tagBorder: 'rgba(52, 211, 153, 0.42)',
      dockBg: 'rgba(11, 122, 94, 0.28)',
      dockBgSolid: '#15362e',
      dockHoverBg: 'rgba(11, 122, 94, 0.4)',
      dockFg: '#d1fae5',
      dockBorder: 'rgba(52, 211, 153, 0.56)',
      successBg: '#173832',
      successFg: '#34d399',
      successBorder: 'rgba(52, 211, 153, 0.5)',
      errorFg: '#f87171',
      errorBorder: 'rgba(248, 113, 113, 0.55)',
      warnBg: '#362d1b',
      warnBgAlpha: 'rgba(245, 158, 11, 0.16)',
      warnBorder: 'rgba(251, 191, 36, 0.48)',
      warnText: '#fbbf24',
      focusRingInner: '#181b22',
      focusRingOuter: '#34d399',
      shadow: '0 14px 38px rgba(0, 0, 0, 0.52), 0 2px 10px rgba(0, 0, 0, 0.28)',
      scrollThumb: 'rgba(255, 255, 255, 0.24)'
    },
    light: {
      bg: '#ffffff',
      bgAlpha: 'rgba(255, 255, 255, 0.98)',
      surface: '#f3f6fa',
      surfaceAlpha: 'rgba(243, 246, 250, 0.96)',
      inputBg: '#f8fafc',
      inputBgAlpha: 'rgba(248, 250, 252, 0.98)',
      border: 'rgba(15, 23, 42, 0.18)',
      borderStrong: '#768096',
      text: '#0f172a',
      textDim: '#526074',
      primaryFill: '#0b7a5e',
      primaryHover: '#08634c',
      primaryOnFill: '#ffffff',
      primaryFg: '#086b52',
      tabGradient: 'linear-gradient(180deg, #0b7a5e 0%, #08634c 100%)',
      tabShadow: '0 2px 10px rgba(11, 122, 94, 0.32)',
      barGradient: 'linear-gradient(90deg, #0b7a5e, #08634c)',
      spinnerTrack: 'rgba(11, 122, 94, 0.22)',
      tagBg: '#d9f0eb',
      tagFg: '#086b52',
      tagBorder: 'rgba(8, 107, 82, 0.38)',
      dockBg: 'rgba(11, 122, 94, 0.12)',
      dockBgSolid: '#dff2ed',
      dockHoverBg: 'rgba(11, 122, 94, 0.22)',
      dockFg: '#065f46',
      dockBorder: 'rgba(8, 107, 82, 0.48)',
      successBg: '#d9f0eb',
      successFg: '#086b52',
      successBorder: 'rgba(8, 107, 82, 0.44)',
      errorFg: '#b91c1c',
      errorBorder: 'rgba(185, 28, 28, 0.48)',
      warnBg: '#fef3c7',
      warnBgAlpha: 'rgba(245, 158, 11, 0.16)',
      warnBorder: 'rgba(180, 83, 9, 0.48)',
      warnText: '#92400e',
      focusRingInner: '#ffffff',
      focusRingOuter: '#086b52',
      shadow: '0 14px 36px rgba(15, 23, 42, 0.18), 0 2px 10px rgba(15, 23, 42, 0.08)',
      scrollThumb: 'rgba(15, 23, 42, 0.26)'
    }
  }
}

export const PASTE_THEMES = {
  gemini: {
    accentFill: '#157335',
    accentOnFill: '#ffffff',
    dark: {
      bgPanel: '#1e1f22',
      bgSubtle: '#2b2d31',
      bgInput: '#2b2d31',
      textMain: '#f4f4f5',
      textMuted: '#a1a1aa',
      borderCol: '#52525b',
      borderIn: '#8b8b96',
      segBg: '#141517',
      segActive: '#3f3f46',
      accentFg: '#4ade80',
      errorFg: '#f87171',
      toastSuccessBg: '#157335',
      toastErrorBg: '#b91c1c',
      toastWarnBg: '#92400e',
      toastInfoBg: '#27272a',
      toastFg: '#ffffff',
      focusRingInner: '#1e1f22',
      focusRingOuter: '#4ade80'
    },
    light: {
      bgPanel: '#ffffff',
      bgSubtle: '#f4f4f5',
      bgInput: '#fafafa',
      textMain: '#18181b',
      textMuted: '#526074',
      borderCol: '#cbd5e1',
      borderIn: '#768096',
      segBg: '#e4e4e7',
      segActive: '#ffffff',
      accentFg: '#157335',
      errorFg: '#b91c1c',
      toastSuccessBg: '#157335',
      toastErrorBg: '#b91c1c',
      toastWarnBg: '#92400e',
      toastInfoBg: '#27272a',
      toastFg: '#ffffff',
      focusRingInner: '#ffffff',
      focusRingOuter: '#157335'
    }
  },
  chatgpt: {
    accentFill: '#0b7a5e',
    accentOnFill: '#ffffff',
    dark: {
      bgPanel: '#1e1f22',
      bgSubtle: '#2b2d31',
      bgInput: '#2b2d31',
      textMain: '#f4f4f5',
      textMuted: '#a1a1aa',
      borderCol: '#52525b',
      borderIn: '#8b8b96',
      segBg: '#141517',
      segActive: '#3f3f46',
      accentFg: '#34d399',
      errorFg: '#f87171',
      toastSuccessBg: '#0b7a5e',
      toastErrorBg: '#b91c1c',
      toastWarnBg: '#92400e',
      toastInfoBg: '#27272a',
      toastFg: '#ffffff',
      focusRingInner: '#1e1f22',
      focusRingOuter: '#34d399'
    },
    light: {
      bgPanel: '#ffffff',
      bgSubtle: '#f4f4f5',
      bgInput: '#fafafa',
      textMain: '#18181b',
      textMuted: '#526074',
      borderCol: '#cbd5e1',
      borderIn: '#768096',
      segBg: '#e4e4e7',
      segActive: '#ffffff',
      accentFg: '#086b52',
      errorFg: '#b91c1c',
      toastSuccessBg: '#0b7a5e',
      toastErrorBg: '#b91c1c',
      toastWarnBg: '#92400e',
      toastInfoBg: '#27272a',
      toastFg: '#ffffff',
      focusRingInner: '#ffffff',
      focusRingOuter: '#086b52'
    }
  }
}

export function hexToRgb(hex) {
  if (typeof hex !== 'string') throw new TypeError(`Expected hex color string, got ${typeof hex}`)
  const clean = hex.replace(/^#/, '').trim()
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return [parseInt(clean[0] + clean[0], 16), parseInt(clean[1] + clean[1], 16), parseInt(clean[2] + clean[2], 16)]
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)]
  }
  throw new Error(`Invalid hex color: ${hex}`)
}

export function relativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA)
  const l2 = relativeLuminance(hexB)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}
