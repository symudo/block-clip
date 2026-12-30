/**
 * Shadow DOM stylesheet builder for BlockClip to ZIP userscripts with
 * WCAG 2.2 AA contrast tokens (split fill/fg roles) and shared focus rings.
 */

import { buildA11yFocusCss } from '../shared/a11y.js'
import { ZIP_THEMES } from '../shared/contrast.js'

export function buildZipCss(themeKey = 'gemini', panelWidthPx = 445) {
  const palette = ZIP_THEMES[themeKey] || ZIP_THEMES.gemini
  const d = palette.dark
  const l = palette.light
  const a11yCss = buildA11yFocusCss({
    darkInner: d.focusRingInner,
    darkOuter: d.focusRingOuter,
    lightInner: l.focusRingInner,
    lightOuter: l.focusRingOuter
  })

  return `
    :host {
      all: initial;
      position: fixed;
      top: 0;
      left: 0;
      width: 0;
      height: 0;
      z-index: 2147483647;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      font-size: 13px;
      line-height: 1.5;
      color: var(--bc-text);
      --bc-bg: ${d.bgAlpha};
      --bc-surface: ${d.surfaceAlpha};
      --bc-input-bg: ${d.inputBgAlpha};
      --bc-border: ${d.border};
      --bc-border-strong: ${d.borderStrong};
      --bc-text: ${d.text};
      --bc-text-dim: ${d.textDim};
      --bc-primary-fill: ${d.primaryFill};
      --bc-primary-hover: ${d.primaryHover};
      --bc-primary-on-fill: ${d.primaryOnFill};
      --bc-primary-fg: ${d.primaryFg};
      --bc-tag-bg: ${d.tagBg};
      --bc-tag-fg: ${d.tagFg};
      --bc-tag-border: ${d.tagBorder};
      --bc-dock-bg: ${d.dockBg};
      --bc-dock-hover-bg: ${d.dockHoverBg};
      --bc-dock-fg: ${d.dockFg};
      --bc-dock-border: ${d.dockBorder};
      --bc-success-bg: ${d.successBg};
      --bc-success-fg: ${d.successFg};
      --bc-success-border: ${d.successBorder};
      --bc-error-fg: ${d.errorFg};
      --bc-error-border: ${d.errorBorder};
      --bc-warn-bg: ${d.warnBgAlpha};
      --bc-warn-border: ${d.warnBorder};
      --bc-warn-text: ${d.warnText};
      --bc-shadow: ${d.shadow};
      --bc-scroll-thumb: ${d.scrollThumb};
    }
    :host([data-theme="light"]) {
      --bc-bg: ${l.bgAlpha};
      --bc-surface: ${l.surfaceAlpha};
      --bc-input-bg: ${l.inputBgAlpha};
      --bc-border: ${l.border};
      --bc-border-strong: ${l.borderStrong};
      --bc-text: ${l.text};
      --bc-text-dim: ${l.textDim};
      --bc-primary-fill: ${l.primaryFill};
      --bc-primary-hover: ${l.primaryHover};
      --bc-primary-on-fill: ${l.primaryOnFill};
      --bc-primary-fg: ${l.primaryFg};
      --bc-tag-bg: ${l.tagBg};
      --bc-tag-fg: ${l.tagFg};
      --bc-tag-border: ${l.tagBorder};
      --bc-dock-bg: ${l.dockBg};
      --bc-dock-hover-bg: ${l.dockHoverBg};
      --bc-dock-fg: ${l.dockFg};
      --bc-dock-border: ${l.dockBorder};
      --bc-success-bg: ${l.successBg};
      --bc-success-fg: ${l.successFg};
      --bc-success-border: ${l.successBorder};
      --bc-error-fg: ${l.errorFg};
      --bc-error-border: ${l.errorBorder};
      --bc-warn-bg: ${l.warnBgAlpha};
      --bc-warn-border: ${l.warnBorder};
      --bc-warn-text: ${l.warnText};
      --bc-shadow: ${l.shadow};
      --bc-scroll-thumb: ${l.scrollThumb};
    }
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    ::-webkit-scrollbar { width: 6px; height: 6px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: var(--bc-scroll-thumb); border-radius: 999px; }

    ${a11yCss}

    .bc-hud {
      position: fixed; top: 18px; left: 50%; transform: translate(-50%, -18px);
      width: min(410px, calc(100vw - 28px)); background: var(--bc-bg); color: var(--bc-text);
      border: 1px solid var(--bc-border-strong); border-radius: 12px; padding: 10px 14px;
      box-shadow: var(--bc-shadow);
      backdrop-filter: none; -webkit-backdrop-filter: none;
      opacity: 0; visibility: hidden; pointer-events: none;
      transition: opacity 0.2s ease, transform 0.22s cubic-bezier(0.16, 1, 0.3, 1), visibility 0.2s;
      z-index: 2147483647; display: flex; flex-direction: column; gap: 6px;
    }
    .bc-hud.show {
      opacity: 1; visibility: visible; transform: translate(-50%, 0);
      backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
    }
    .bc-hud[data-state="success"] { border-color: var(--bc-success-border); }
    .bc-hud[data-state="error"] { border-color: var(--bc-error-border); }
    .bc-hud[data-state="warn"] { border-color: var(--bc-warn-border); }
    .bc-hud-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 12.5px; font-weight: 600; }
    .bc-hud-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
    .bc-hud-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bc-hud-pct { font-variant-numeric: tabular-nums; font-size: 11.5px; color: var(--bc-primary-fg); flex-shrink: 0; }
    .bc-hud[data-state="success"] .bc-hud-pct { color: var(--bc-success-fg); }
    .bc-hud[data-state="error"] .bc-hud-pct { color: var(--bc-error-fg); }
    .bc-hud[data-state="warn"] .bc-hud-pct { color: var(--bc-warn-text); }
    .bc-hud-sub { font-size: 11px; color: var(--bc-text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bc-spinner {
      width: 14px; height: 14px; border-radius: 50%;
      border: 2px solid ${d.spinnerTrack}; border-top-color: var(--bc-primary-fg);
      animation: bcSpin 0.75s linear infinite; flex-shrink: 0;
    }
    @keyframes bcSpin { to { transform: rotate(360deg); } }
    .bc-bar-track { width: 100%; height: 5px; border-radius: 999px; background: rgba(128, 128, 128, 0.28); overflow: hidden; }
    .bc-bar-fill { height: 100%; width: 0%; border-radius: 999px; background: ${d.barGradient}; transition: width 0.14s ease, background 0.2s ease; }
    .bc-hud[data-state="success"] .bc-bar-fill { background: var(--bc-success-fg); }
    .bc-hud[data-state="error"] .bc-bar-fill { background: var(--bc-error-fg); }
    .bc-hud[data-state="warn"] .bc-bar-fill { background: var(--bc-warn-text); }

    .bc-paste-pill {
      position: fixed; bottom: 24px; left: 50%; transform: translate(-50%, 16px);
      background: var(--bc-bg); color: var(--bc-text); border: 1px solid var(--bc-border-strong);
      backdrop-filter: none; -webkit-backdrop-filter: none; border-radius: 999px;
      padding: 7px 10px 7px 14px; box-shadow: var(--bc-shadow); display: flex; align-items: center;
      gap: 10px; font-size: 12px; opacity: 0; visibility: hidden; pointer-events: none;
      transition: opacity 0.2s ease, transform 0.22s ease, visibility 0.2s; z-index: 2147483646;
    }
    .bc-paste-pill.show {
      opacity: 1; visibility: visible; pointer-events: auto; transform: translate(-50%, 0);
      backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
    }
    .bc-pill-btn { border: none; border-radius: 999px; padding: 4px 10px; background: var(--bc-primary-fill); color: var(--bc-primary-on-fill); font-size: 11px; font-weight: 600; cursor: pointer; }
    .bc-pill-btn:hover { background: var(--bc-primary-hover); }
    .bc-pill-close { border: none; background: transparent; color: var(--bc-text-dim); cursor: pointer; min-width: 24px; min-height: 24px; padding: 2px 6px; font-size: 13px; border-radius: 50%; }
    .bc-pill-close:hover { color: var(--bc-text); }

    .bc-side-tab {
      position: fixed; margin: 0;
      background: ${d.tabGradient}; color: var(--bc-primary-on-fill);
      border: 1px solid rgba(255, 255, 255, 0.28);
      cursor: grab; font-size: 11px; font-weight: 700; letter-spacing: 1px; line-height: 1;
      box-shadow: ${d.tabShadow}; user-select: none; touch-action: none;
      opacity: 0.78; z-index: 2147483645;
      transition: opacity 0.14s ease, transform 0.14s ease, border-radius 0.14s ease;
    }
    .bc-side-tab:hover, .bc-side-tab:focus-visible { opacity: 1; }
    .bc-side-tab[data-edge="right"] { writing-mode: vertical-rl; padding: 7px 4px; border-right: none; border-radius: 6px 0 0 6px; transform: translate(calc(100% - 7px), -50%); }
    .bc-side-tab[data-edge="right"]:hover, .bc-side-tab[data-edge="right"]:focus-visible { transform: translate(0, -50%); }
    .bc-side-tab[data-edge="left"] { writing-mode: vertical-rl; padding: 7px 4px; border-left: none; border-radius: 0 6px 6px 0; transform: translate(calc(-100% + 7px), -50%); }
    .bc-side-tab[data-edge="left"]:hover, .bc-side-tab[data-edge="left"]:focus-visible { transform: translate(0, -50%); }
    .bc-side-tab[data-edge="top"] { writing-mode: horizontal-tb; padding: 4px 8px; border-top: none; border-radius: 0 0 6px 6px; transform: translate(-50%, calc(-100% + 7px)); }
    .bc-side-tab[data-edge="top"]:hover, .bc-side-tab[data-edge="top"]:focus-visible { transform: translate(-50%, 0); }
    .bc-side-tab[data-edge="bottom"] { writing-mode: horizontal-tb; padding: 4px 8px; border-bottom: none; border-radius: 6px 6px 0 0; transform: translate(-50%, calc(100% - 7px)); }
    .bc-side-tab[data-edge="bottom"]:hover, .bc-side-tab[data-edge="bottom"]:focus-visible { transform: translate(-50%, 0); }
    .bc-side-tab.dragging { cursor: grabbing; opacity: 1; transition: none; border: 1px solid rgba(255, 255, 255, 0.42); border-radius: 6px; transform: translate(-50%, -50%) !important; }
    .bc-side-tab.hidden { display: none; }

    .bc-composer-dock-btn {
      position: fixed; top: 0; left: 0; margin: 0;
      display: inline-flex; align-items: center; gap: 4px;
      height: 26px; padding: 0 10px; border-radius: 999px;
      background: var(--bc-dock-bg); color: var(--bc-dock-fg);
      border: 1px solid var(--bc-dock-border);
      backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
      font-family: inherit; font-size: 12px; font-weight: 500; line-height: 1;
      white-space: nowrap; cursor: pointer; user-select: none;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22);
      z-index: 2147483644; opacity: 0.94;
      transition: opacity 0.14s ease, background-color 0.14s ease, border-color 0.14s ease, visibility 0.14s ease;
    }
    .bc-composer-dock-btn:hover { opacity: 1; background: var(--bc-dock-hover-bg); }
    .bc-composer-dock-btn.busy { opacity: 0.55; cursor: progress; }
    .bc-composer-dock-btn.hidden { opacity: 0; visibility: hidden; pointer-events: none; }

    .bc-panel {
      position: fixed; right: 16px; top: 50%; transform: none;
      width: ${panelWidthPx}px; max-width: calc(100vw - 28px); max-height: calc(100vh - 36px);
      background: var(--bc-bg); color: var(--bc-text);
      backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px);
      border: 1px solid var(--bc-border-strong); border-radius: 14px; box-shadow: var(--bc-shadow);
      display: flex; flex-direction: column; overflow: hidden;
      transition: opacity 0.2s ease, transform 0.2s cubic-bezier(0.16, 1, 0.3, 1), visibility 0.2s;
      z-index: 2147483644;
    }
    .bc-panel.dragging { transition: none; }
    .bc-panel.hidden {
      opacity: 0; visibility: hidden; transform: scale(0.96); pointer-events: none;
      backdrop-filter: none; -webkit-backdrop-filter: none;
    }
    .bc-header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 11px 14px; border-bottom: 1px solid var(--bc-border); background: rgba(128, 128, 128, 0.05); flex-shrink: 0;
      cursor: grab; user-select: none; touch-action: none;
    }
    .bc-panel.dragging .bc-header { cursor: grabbing; }
    .bc-title-wrap { display: flex; align-items: center; gap: 7px; min-width: 0; }
    .bc-drag-hint { font-size: 11px; color: var(--bc-text-dim); line-height: 1; }
    .bc-title { font-weight: 600; font-size: 13.5px; color: var(--bc-text); white-space: nowrap; }
    .bc-tag { font-size: 10px; padding: 1px 6px; background: var(--bc-tag-bg); color: var(--bc-tag-fg); border-radius: 4px; border: 1px solid var(--bc-tag-border); white-space: nowrap; font-weight: 600; }
    .bc-version { font-size: 10.5px; color: var(--bc-text-dim); white-space: nowrap; }
    .bc-actions { display: flex; align-items: center; gap: 4px; }
    .bc-icon-btn { background: transparent; border: none; color: var(--bc-text-dim); min-width: 26px; min-height: 26px; padding: 4px 6px; border-radius: 6px; cursor: pointer; font-size: 13px; transition: background 0.15s, color 0.15s; display: inline-flex; align-items: center; justify-content: center; }
    .bc-icon-btn:hover:not(:disabled) { background: rgba(128, 128, 128, 0.14); color: var(--bc-text); }
    .bc-icon-btn:disabled { opacity: 0.45; cursor: not-allowed; }

    .bc-body { padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; overflow-y: auto; scrollbar-width: thin; scrollbar-color: var(--bc-scroll-thumb) transparent; }
    .bc-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .bc-seg { display: inline-flex; background: var(--bc-surface); border: 1px solid var(--bc-border-strong); border-radius: 8px; padding: 2px; gap: 2px; }
    .bc-seg-btn { border: none; background: transparent; color: var(--bc-text-dim); padding: 3px 8px; min-height: 24px; font-size: 11px; font-weight: 500; border-radius: 6px; cursor: pointer; transition: all 0.15s; white-space: nowrap; }
    .bc-seg-btn:hover:not(:disabled):not(.active) { color: var(--bc-text); }
    .bc-seg-btn.active { background: var(--bc-primary-fill); color: var(--bc-primary-on-fill); }
    .bc-seg-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .bc-quick-btn { border: 1px solid var(--bc-success-border); background: var(--bc-success-bg); color: var(--bc-success-fg); border-radius: 7px; padding: 4px 10px; min-height: 26px; font-size: 11px; font-weight: 600; cursor: pointer; transition: all 0.15s; }
    .bc-quick-btn:hover:not(:disabled) { filter: brightness(1.06); }
    .bc-quick-btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .bc-delivery-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-top: 6px; margin-top: 2px; border-top: 1px solid var(--bc-border); font-size: 11.5px; flex-wrap: wrap; }
    .bc-input-header { display: flex; justify-content: space-between; align-items: center; font-size: 11px; color: var(--bc-text-dim); margin-bottom: 4px; }
    .bc-paste-btn { color: var(--bc-primary-fg); background: transparent; border: none; cursor: pointer; font-size: 11px; font-weight: 600; padding: 2px 6px; min-height: 24px; border-radius: 4px; }
    .bc-paste-btn:hover:not(:disabled) { text-decoration: underline; }
    .bc-paste-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .bc-large-badge { display: none; align-items: center; justify-content: space-between; gap: 8px; font-size: 11px; padding: 5px 9px; margin-bottom: 5px; border-radius: 6px; background: var(--bc-tag-bg); border: 1px solid var(--bc-tag-border); color: var(--bc-tag-fg); }
    .bc-textarea { width: 100%; height: 104px; background: var(--bc-input-bg); border: 1px solid var(--bc-border-strong); border-radius: 8px; padding: 9px; color: var(--bc-text); font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; resize: vertical; transition: border-color 0.18s; scrollbar-width: thin; scrollbar-color: var(--bc-scroll-thumb) transparent; }
    .bc-textarea:focus { border-color: var(--bc-primary-fg); }
    .bc-btn-primary { width: 100%; padding: 8px 14px; background: var(--bc-primary-fill); border: none; border-radius: 8px; color: var(--bc-primary-on-fill); font-weight: 600; font-size: 12.5px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px; transition: background 0.15s; }
    .bc-btn-primary:hover:not(:disabled) { background: var(--bc-primary-hover); }
    .bc-btn-primary:disabled { opacity: 0.65; cursor: not-allowed; }

    .bc-inline-progress { display: none; flex-direction: column; gap: 5px; padding: 8px 10px; border-radius: 8px; background: var(--bc-surface); border: 1px solid var(--bc-border); }
    .bc-inline-progress.show { display: flex; }
    .bc-inline-progress-head { display: flex; justify-content: space-between; align-items: center; font-size: 11.5px; font-weight: 500; gap: 8px; }
    .bc-inline-progress-msg { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bc-inline-progress-pct { font-variant-numeric: tabular-nums; color: var(--bc-primary-fg); flex-shrink: 0; }

    .bc-alert { display: none; padding: 7px 10px; border-radius: 8px; font-size: 11px; background: var(--bc-warn-bg); border: 1px solid var(--bc-warn-border); color: var(--bc-warn-text); align-items: center; justify-content: space-between; gap: 8px; }
    .bc-alert-btn { border: 1px solid currentColor; background: transparent; color: inherit; font-size: 10.5px; padding: 2px 7px; min-height: 24px; border-radius: 5px; cursor: pointer; flex-shrink: 0; }
    .bc-alert-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .bc-result-box { padding: 11px; background: var(--bc-surface); border: 1px solid var(--bc-border); border-radius: 10px; display: none; flex-direction: column; gap: 9px; }
    .bc-summary-row { display: flex; justify-content: space-between; align-items: center; font-size: 12px; font-weight: 600; }
    .bc-stat-badge { color: var(--bc-success-fg); background: var(--bc-success-bg); border: 1px solid var(--bc-success-border); padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; }

    .bc-file-card { padding: 9px 11px; border-radius: 8px; border: 1px solid var(--bc-border-strong); background: var(--bc-input-bg); display: flex; align-items: center; gap: 10px; }
    .bc-file-card.dimmed { opacity: 0.45; pointer-events: none; }
    .bc-file-icon { font-size: 22px; flex-shrink: 0; }
    .bc-file-info { flex: 1; min-width: 0; }
    .bc-name-input { width: 100%; background: transparent; border: 1px solid transparent; border-radius: 4px; color: var(--bc-text); font-size: 12.5px; font-weight: 600; padding: 2px 5px; margin-left: -5px; text-overflow: ellipsis; }
    .bc-name-input:hover { border-color: var(--bc-border-strong); }
    .bc-name-input:focus { background: var(--bc-surface); border-color: var(--bc-primary-fg); }
    .bc-file-desc { font-size: 11px; color: var(--bc-text-dim); margin-top: 1px; }

    .bc-button-group { display: flex; gap: 8px; }
    .bc-btn-sub { flex: 1; padding: 7px 10px; border-radius: 7px; font-size: 12px; font-weight: 500; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 5px; transition: all 0.15s; border: 1px solid var(--bc-border-strong); background: rgba(128, 128, 128, 0.08); color: var(--bc-text); }
    .bc-btn-sub:hover:not(:disabled) { background: rgba(128, 128, 128, 0.16); }
    .bc-btn-sub:disabled { opacity: 0.55; cursor: not-allowed; }
    .bc-btn-inject { background: var(--bc-success-bg); border-color: var(--bc-success-border); color: var(--bc-success-fg); font-weight: 600; }
    .bc-btn-inject:hover:not(:disabled) { filter: brightness(1.06); }

    .bc-tree-toggle { width: 100%; border: none; background: transparent; font-family: inherit; font-size: 11px; color: var(--bc-text-dim); cursor: pointer; display: flex; align-items: center; justify-content: space-between; padding: 4px 2px; min-height: 24px; border-radius: 4px; user-select: none; }
    .bc-tree-toggle:hover { color: var(--bc-text); }
    .bc-tree-list { max-height: 155px; overflow-y: auto; background: var(--bc-input-bg); border: 1px solid var(--bc-border); border-radius: 6px; padding: 5px 6px; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; display: none; flex-direction: column; gap: 2px; scrollbar-width: thin; scrollbar-color: var(--bc-scroll-thumb) transparent; }
    .bc-tree-item { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 2px 4px; border-radius: 4px; color: var(--bc-text); }
    .bc-tree-item:hover { background: rgba(128, 128, 128, 0.1); }
    .bc-tree-item.dimmed { opacity: 0.5; }
    .bc-tree-left { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
    .bc-tree-check { accent-color: var(--bc-primary-fill); cursor: pointer; flex-shrink: 0; }
    .bc-tree-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bc-tree-dir { color: var(--bc-text-dim); }
    .bc-tree-badges { display: flex; align-items: center; gap: 5px; flex-shrink: 0; }
    .bc-tree-badge { font-size: 10px; color: var(--bc-text-dim); }
    .bc-tree-warn { font-size: 9.5px; padding: 0 4px; border-radius: 3px; background: var(--bc-warn-bg); color: var(--bc-warn-text); border: 1px solid var(--bc-warn-border); }

    .bc-settings { display: none; flex-direction: column; gap: 7px; padding: 9px 10px; background: var(--bc-surface); border: 1px solid var(--bc-border); border-radius: 8px; font-size: 11.5px; }
    .bc-settings.open { display: flex; }
    .bc-setting-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; cursor: pointer; user-select: none; color: var(--bc-text); }
    .bc-setting-row input { accent-color: var(--bc-primary-fill); cursor: pointer; }
    .bc-place-bar { padding-top: 6px; margin-top: 2px; border-top: 1px solid var(--bc-border); font-size: 11.5px; color: var(--bc-text); }
    .bc-place-controls { background: var(--bc-input-bg); border: 1px solid var(--bc-border-strong); border-radius: 8px; padding: 2px; }
    .bc-footer-hint { font-size: 10.5px; color: var(--bc-text-dim); text-align: center; padding-top: 2px; }
  `
}
