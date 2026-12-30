/**
 * Shadow DOM stylesheet builder for Paste-as-File companion userscripts with
 * WCAG 2.2 AA contrast tokens and shared two-color focus rings.
 */

import { buildA11yFocusCss } from '../shared/a11y.js'
import { PASTE_THEMES } from '../shared/contrast.js'

export function buildPasteCss(themeKey = 'gemini') {
  const palette = PASTE_THEMES[themeKey] || PASTE_THEMES.gemini
  const a11yCss = buildA11yFocusCss({
    darkInner: palette.dark.focusRingInner,
    darkOuter: palette.dark.focusRingOuter,
    lightInner: palette.light.focusRingInner,
    lightOuter: palette.light.focusRingOuter
  })

  return `
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    button { transition: opacity 0.15s ease, background-color 0.15s ease; }
    button:hover { opacity: 0.92; }
    ${a11yCss}
    .txt-dock-tab {
      position: fixed; margin: 0;
      background: ${palette.accentFill}; color: ${palette.accentOnFill};
      border: 1px solid rgba(255, 255, 255, 0.28);
      font-size: 11px; font-weight: 700; letter-spacing: 1px; line-height: 1;
      cursor: grab; user-select: none; touch-action: none; opacity: 0.78;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.24);
      transition: transform 0.14s ease, opacity 0.14s ease, border-radius 0.14s ease;
    }
    .txt-dock-tab:hover, .txt-dock-tab:focus-visible { opacity: 1; }
    .txt-dock-tab[data-edge="right"] { writing-mode: vertical-rl; padding: 7px 4px; border-right: none; border-radius: 6px 0 0 6px; transform: translate(calc(100% - 7px), -50%); }
    .txt-dock-tab[data-edge="right"]:hover, .txt-dock-tab[data-edge="right"]:focus-visible { transform: translate(0, -50%); }
    .txt-dock-tab[data-edge="left"] { writing-mode: vertical-rl; padding: 7px 4px; border-left: none; border-radius: 0 6px 6px 0; transform: translate(calc(-100% + 7px), -50%); }
    .txt-dock-tab[data-edge="left"]:hover, .txt-dock-tab[data-edge="left"]:focus-visible { transform: translate(0, -50%); }
    .txt-dock-tab[data-edge="top"] { writing-mode: horizontal-tb; padding: 4px 8px; border-top: none; border-radius: 0 0 6px 6px; transform: translate(-50%, calc(-100% + 7px)); }
    .txt-dock-tab[data-edge="top"]:hover, .txt-dock-tab[data-edge="top"]:focus-visible { transform: translate(-50%, 0); }
    .txt-dock-tab[data-edge="bottom"] { writing-mode: horizontal-tb; padding: 4px 8px; border-bottom: none; border-radius: 6px 6px 0 0; transform: translate(-50%, calc(100% - 7px)); }
    .txt-dock-tab[data-edge="bottom"]:hover, .txt-dock-tab[data-edge="bottom"]:focus-visible { transform: translate(-50%, 0); }
    .txt-dock-tab.dragging { cursor: grabbing; opacity: 1; transition: none; border: 1px solid rgba(255, 255, 255, 0.38); border-radius: 6px; transform: translate(-50%, -50%) !important; }
    .txt-composer-dock-btn {
      position: fixed; top: 0; left: 0; margin: 0;
      display: inline-flex; align-items: center; gap: 4px;
      height: 26px; padding: 0 10px; border-radius: 999px;
      background: rgba(38, 38, 42, 0.9); color: #f4f4f5;
      border: 1px solid rgba(255, 255, 255, 0.24);
      backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
      font-size: 12px; font-weight: 500; line-height: 1;
      white-space: nowrap; cursor: pointer; user-select: none;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22);
      z-index: 2147483644; opacity: 0.94;
      transition: opacity 0.14s ease, background-color 0.14s ease, border-color 0.14s ease, visibility 0.14s ease;
    }
    :host([data-theme="light"]) .txt-composer-dock-btn {
      background: rgba(255, 255, 255, 0.94); color: #18181b;
      border-color: rgba(15, 23, 42, 0.28);
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.08);
    }
    .txt-composer-dock-btn:hover { opacity: 1; background: rgba(56, 56, 62, 0.96); border-color: rgba(255, 255, 255, 0.38); }
    :host([data-theme="light"]) .txt-composer-dock-btn:hover { background: rgba(244, 244, 245, 0.98); border-color: rgba(15, 23, 42, 0.42); }
    .txt-composer-dock-btn.busy { opacity: 0.55; cursor: progress; }
    .txt-composer-dock-btn.hidden { opacity: 0; visibility: hidden; pointer-events: none; }
    .txt-seg-btn { border: none; font-size: 11px; padding: 4px 7px; min-height: 24px; border-radius: 4px; cursor: pointer; font-weight: 500; }
    .txt-place-btn { border: 1px solid transparent; }
    .txt-place-btn:disabled { opacity: 0.45; cursor: not-allowed; }
  `
}
