export function buildZipStyles(theme) {
  const {
    primary,
    primaryHover,
    spinnerBorder,
    barGradientEnd,
    tabShadow,
    dockBg,
    dockColor,
    dockBorder,
    dockZIndex,
    dockLightBg,
    dockLightColor,
    dockLightBorder,
    dockHoverBg,
    dockHoverBorder,
    dockLightHoverBg,
    dockLightHoverBorder,
    panelWidth,
    tagBg,
    tagColor,
    tagBorder,
    tagLightColor,
    quickBorder,
    quickBg,
    quickColor,
    quickHoverBg,
    largeBadgeBg,
    largeBadgeBorder,
    largeBadgeColor,
    largeBadgeLightColor,
    injectBg,
    injectBorder,
    injectColor,
    injectHoverBg
  } = theme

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
      --bc-bg: rgba(24, 27, 34, 0.96);
      --bc-surface: rgba(38, 43, 54, 0.88);
      --bc-input-bg: rgba(14, 16, 22, 0.82);
      --bc-border: rgba(255, 255, 255, 0.12);
      --bc-text: #e6edf3;
      --bc-text-dim: #9aa5b4;
      --bc-primary: ${primary};
      --bc-primary-hover: ${primaryHover};
      --bc-warn-bg: rgba(245, 158, 11, 0.14);
      --bc-warn-border: rgba(245, 158, 11, 0.38);
      --bc-warn-text: #fbbf24;
      --bc-shadow: 0 14px 38px rgba(0, 0, 0, 0.52), 0 2px 10px rgba(0, 0, 0, 0.28);
      --bc-scroll-thumb: rgba(255, 255, 255, 0.22);
    }
    :host([data-theme="light"]) {
      --bc-bg: rgba(255, 255, 255, 0.97);
      --bc-surface: rgba(243, 246, 250, 0.95);
      --bc-input-bg: rgba(248, 250, 252, 0.98);
      --bc-border: rgba(15, 23, 42, 0.12);
      --bc-text: #0f172a;
      --bc-text-dim: #64748b;
      --bc-warn-bg: rgba(245, 158, 11, 0.12);
      --bc-warn-border: rgba(217, 119, 6, 0.35);
      --bc-warn-text: #b45309;
      --bc-shadow: 0 14px 36px rgba(15, 23, 42, 0.18), 0 2px 10px rgba(15, 23, 42, 0.08);
      --bc-scroll-thumb: rgba(15, 23, 42, 0.22);
    }
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    ::-webkit-scrollbar { width: 6px; height: 6px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: var(--bc-scroll-thumb); border-radius: 999px; }

    .bc-hud {
      position: fixed; top: 18px; left: 50%; transform: translate(-50%, -18px);
      width: min(410px, calc(100vw - 28px)); background: var(--bc-bg); color: var(--bc-text);
      border: 1px solid var(--bc-border); border-radius: 12px; padding: 10px 14px;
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
    .bc-hud[data-state="success"] { border-color: rgba(16, 185, 129, 0.5); }
    .bc-hud[data-state="error"] { border-color: rgba(239, 68, 68, 0.55); }
    .bc-hud[data-state="warn"] { border-color: rgba(245, 158, 11, 0.55); }
    .bc-hud-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 12.5px; font-weight: 600; }
    .bc-hud-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
    .bc-hud-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bc-hud-pct { font-variant-numeric: tabular-nums; font-size: 11.5px; color: var(--bc-primary); flex-shrink: 0; }
    .bc-hud[data-state="success"] .bc-hud-pct { color: #10b981; }
    .bc-hud[data-state="error"] .bc-hud-pct { color: #ef4444; }
    .bc-hud[data-state="warn"] .bc-hud-pct { color: #f59e0b; }
    .bc-hud-sub { font-size: 11px; color: var(--bc-text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bc-spinner {
      width: 14px; height: 14px; border-radius: 50%;
      border: 2px solid ${spinnerBorder}; border-top-color: ${primary};
      animation: bcSpin 0.75s linear infinite; flex-shrink: 0;
    }
    @keyframes bcSpin { to { transform: rotate(360deg); } }
    .bc-bar-track { width: 100%; height: 5px; border-radius: 999px; background: rgba(128, 128, 128, 0.22); overflow: hidden; }
    .bc-bar-fill { height: 100%; width: 0%; border-radius: 999px; background: linear-gradient(90deg, ${primary}, ${barGradientEnd}); transition: width 0.14s ease, background 0.2s ease; }
    .bc-hud[data-state="success"] .bc-bar-fill { background: #10b981; }
    .bc-hud[data-state="error"] .bc-bar-fill { background: #ef4444; }
    .bc-hud[data-state="warn"] .bc-bar-fill { background: #f59e0b; }

    .bc-paste-pill {
      position: fixed; bottom: 24px; left: 50%; transform: translate(-50%, 16px);
      background: var(--bc-bg); color: var(--bc-text); border: 1px solid var(--bc-border);
      backdrop-filter: none; -webkit-backdrop-filter: none; border-radius: 999px;
      padding: 7px 10px 7px 14px; box-shadow: var(--bc-shadow); display: flex; align-items: center;
      gap: 10px; font-size: 12px; opacity: 0; visibility: hidden; pointer-events: none;
      transition: opacity 0.2s ease, transform 0.22s ease, visibility 0.2s; z-index: 2147483646;
    }
    .bc-paste-pill.show {
      opacity: 1; visibility: visible; pointer-events: auto; transform: translate(-50%, 0);
      backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
    }
    .bc-pill-btn { border: none; border-radius: 999px; padding: 4px 10px; background: var(--bc-primary); color: #fff; font-size: 11px; font-weight: 600; cursor: pointer; }
    .bc-pill-btn:hover { background: var(--bc-primary-hover); }
    .bc-pill-close { border: none; background: transparent; color: var(--bc-text-dim); cursor: pointer; padding: 2px 6px; font-size: 13px; border-radius: 50%; }
    .bc-pill-close:hover { color: var(--bc-text); }

    .bc-side-tab {
      position: fixed; margin: 0;
      background: linear-gradient(180deg, ${primary} 0%, ${primaryHover} 100%); color: #ffffff;
      border: 1px solid rgba(255, 255, 255, 0.24);
      cursor: grab; font-size: 11px; font-weight: 700; letter-spacing: 1px; line-height: 1;
      box-shadow: ${tabShadow}; user-select: none; touch-action: none;
      opacity: 0.72; z-index: 2147483645;
      transition: opacity 0.14s ease, transform 0.14s ease, border-radius 0.14s ease;
    }
    .bc-side-tab:hover, .bc-side-tab:focus-visible { opacity: 1; outline: none; }
    .bc-side-tab[data-edge="right"] { writing-mode: vertical-rl; padding: 7px 4px; border-right: none; border-radius: 6px 0 0 6px; transform: translate(calc(100% - 7px), -50%); }
    .bc-side-tab[data-edge="right"]:hover, .bc-side-tab[data-edge="right"]:focus-visible { transform: translate(0, -50%); }
    .bc-side-tab[data-edge="left"] { writing-mode: vertical-rl; padding: 7px 4px; border-left: none; border-radius: 0 6px 6px 0; transform: translate(calc(-100% + 7px), -50%); }
    .bc-side-tab[data-edge="left"]:hover, .bc-side-tab[data-edge="left"]:focus-visible { transform: translate(0, -50%); }
    .bc-side-tab[data-edge="top"] { writing-mode: horizontal-tb; padding: 4px 8px; border-top: none; border-radius: 0 0 6px 6px; transform: translate(-50%, calc(-100% + 7px)); }
    .bc-side-tab[data-edge="top"]:hover, .bc-side-tab[data-edge="top"]:focus-visible { transform: translate(-50%, 0); }
    .bc-side-tab[data-edge="bottom"] { writing-mode: horizontal-tb; padding: 4px 8px; border-bottom: none; border-radius: 6px 6px 0 0; transform: translate(-50%, calc(100% - 7px)); }
    .bc-side-tab[data-edge="bottom"]:hover, .bc-side-tab[data-edge="bottom"]:focus-visible { transform: translate(-50%, 0); }
    .bc-side-tab.dragging { cursor: grabbing; opacity: 1; transition: none; border: 1px solid rgba(255, 255, 255, 0.36); border-radius: 6px; transform: translate(-50%, -50%) !important; }
    .bc-side-tab.hidden { display: none; }

    .bc-composer-dock-btn {
      position: fixed; top: 0; left: 0; margin: 0;
      display: inline-flex; align-items: center; gap: 4px;
      height: 26px; padding: 0 10px; border-radius: 999px;
      background: ${dockBg}; color: ${dockColor};
      border: 1px solid ${dockBorder};
      backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
      font-family: inherit; font-size: 12px; font-weight: 500; line-height: 1;
      white-space: nowrap; cursor: pointer; user-select: none;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22);
      z-index: ${dockZIndex}; opacity: 0.92;
      transition: opacity 0.14s ease, background-color 0.14s ease, border-color 0.14s ease, visibility 0.14s ease;
    }
    :host([data-theme="light"]) .bc-composer-dock-btn {
      background: ${dockLightBg}; color: ${dockLightColor};
      border-color: ${dockLightBorder};
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.08);
    }
    .bc-composer-dock-btn:hover { opacity: 1; background: ${dockHoverBg}; border-color: ${dockHoverBorder}; }
    :host([data-theme="light"]) .bc-composer-dock-btn:hover { background: ${dockLightHoverBg}; border-color: ${dockLightHoverBorder}; }
    .bc-composer-dock-btn.busy { opacity: 0.5; cursor: progress; }
    .bc-composer-dock-btn.hidden { opacity: 0; visibility: hidden; pointer-events: none; }

    .bc-panel {
      position: fixed; right: 16px; top: 50%; transform: none;
      width: ${panelWidth}px; max-width: calc(100vw - 28px); max-height: calc(100vh - 36px);
      background: var(--bc-bg); backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px);
      border: 1px solid var(--bc-border); border-radius: 14px; box-shadow: var(--bc-shadow);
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
    .bc-drag-hint { font-size: 11px; color: var(--bc-text-dim); opacity: 0.7; line-height: 1; }
    .bc-title { font-weight: 600; font-size: 13.5px; color: var(--bc-text); white-space: nowrap; }
    .bc-tag { font-size: 10px; padding: 1px 6px; background: ${tagBg}; color: ${tagColor}; border-radius: 4px; border: 1px solid ${tagBorder}; white-space: nowrap; }
    :host([data-theme="light"]) .bc-tag { color: ${tagLightColor}; }
    .bc-actions { display: flex; align-items: center; gap: 4px; }
    .bc-icon-btn { background: transparent; border: none; color: var(--bc-text-dim); padding: 4px 7px; border-radius: 6px; cursor: pointer; font-size: 13px; transition: background 0.15s, color 0.15s; }
    .bc-icon-btn:hover:not(:disabled) { background: rgba(128, 128, 128, 0.14); color: var(--bc-text); }
    .bc-icon-btn:disabled { opacity: 0.45; cursor: not-allowed; }

    .bc-body { padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; overflow-y: auto; scrollbar-width: thin; scrollbar-color: var(--bc-scroll-thumb) transparent; }
    .bc-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .bc-seg { display: inline-flex; background: var(--bc-surface); border: 1px solid var(--bc-border); border-radius: 8px; padding: 2px; gap: 2px; }
    .bc-seg-btn { border: none; background: transparent; color: var(--bc-text-dim); padding: 3px 8px; font-size: 11px; font-weight: 500; border-radius: 6px; cursor: pointer; transition: all 0.15s; white-space: nowrap; }
    .bc-seg-btn.active { background: var(--bc-primary); color: #fff; }
    .bc-seg-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .bc-quick-btn { border: 1px solid ${quickBorder}; background: ${quickBg}; color: ${quickColor}; border-radius: 7px; padding: 4px 10px; font-size: 11px; font-weight: 600; cursor: pointer; transition: all 0.15s; }
    .bc-quick-btn:hover:not(:disabled) { background: ${quickHoverBg}; }
    .bc-quick-btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .bc-delivery-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 9px; border-radius: 8px; background: var(--bc-surface); border: 1px solid var(--bc-border); font-size: 11.5px; flex-wrap: wrap; }
    .bc-input-header { display: flex; justify-content: space-between; align-items: center; font-size: 11px; color: var(--bc-text-dim); margin-bottom: 4px; }
    .bc-paste-btn { color: var(--bc-primary); background: transparent; border: none; cursor: pointer; font-size: 11px; font-weight: 500; padding: 2px 4px; border-radius: 4px; }
    .bc-paste-btn:hover:not(:disabled) { text-decoration: underline; }
    .bc-paste-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .bc-large-badge { display: none; align-items: center; justify-content: space-between; gap: 8px; font-size: 11px; padding: 5px 9px; margin-bottom: 5px; border-radius: 6px; background: ${largeBadgeBg}; border: 1px solid ${largeBadgeBorder}; color: ${largeBadgeColor}; }
    :host([data-theme="light"]) .bc-large-badge { color: ${largeBadgeLightColor}; }
    .bc-textarea { width: 100%; height: 104px; background: var(--bc-input-bg); border: 1px solid var(--bc-border); border-radius: 8px; padding: 9px; color: var(--bc-text); font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; resize: vertical; outline: none; transition: border-color 0.18s; scrollbar-width: thin; scrollbar-color: var(--bc-scroll-thumb) transparent; }
    .bc-textarea:focus { border-color: var(--bc-primary); }
    .bc-btn-primary { width: 100%; padding: 8px 14px; background: var(--bc-primary); border: none; border-radius: 8px; color: #fff; font-weight: 600; font-size: 12.5px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px; transition: background 0.15s; }
    .bc-btn-primary:hover:not(:disabled) { background: var(--bc-primary-hover); }
    .bc-btn-primary:disabled { opacity: 0.65; cursor: not-allowed; }

    .bc-inline-progress { display: none; flex-direction: column; gap: 5px; padding: 8px 10px; border-radius: 8px; background: var(--bc-surface); border: 1px solid var(--bc-border); }
    .bc-inline-progress.show { display: flex; }
    .bc-inline-progress-head { display: flex; justify-content: space-between; align-items: center; font-size: 11.5px; font-weight: 500; gap: 8px; }
    .bc-inline-progress-msg { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bc-inline-progress-pct { font-variant-numeric: tabular-nums; color: var(--bc-primary); flex-shrink: 0; }

    .bc-alert { display: none; padding: 7px 10px; border-radius: 8px; font-size: 11px; background: var(--bc-warn-bg); border: 1px solid var(--bc-warn-border); color: var(--bc-warn-text); align-items: center; justify-content: space-between; gap: 8px; }
    .bc-alert-btn { border: 1px solid currentColor; background: transparent; color: inherit; font-size: 10.5px; padding: 2px 7px; border-radius: 5px; cursor: pointer; flex-shrink: 0; }
    .bc-alert-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .bc-result-box { padding: 11px; background: var(--bc-surface); border: 1px solid var(--bc-border); border-radius: 10px; display: none; flex-direction: column; gap: 9px; }
    .bc-summary-row { display: flex; justify-content: space-between; align-items: center; font-size: 12px; font-weight: 600; }
    .bc-stat-badge { color: #10b981; background: rgba(16, 185, 129, 0.14); border: 1px solid rgba(16, 185, 129, 0.32); padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; }

    .bc-file-card { padding: 9px 11px; border-radius: 8px; border: 1px solid var(--bc-border); background: var(--bc-input-bg); display: flex; align-items: center; gap: 10px; }
    .bc-file-card.dimmed { opacity: 0.45; pointer-events: none; }
    .bc-file-icon { font-size: 22px; flex-shrink: 0; }
    .bc-file-info { flex: 1; min-width: 0; }
    .bc-name-input { width: 100%; background: transparent; border: 1px solid transparent; border-radius: 4px; color: var(--bc-text); font-size: 12.5px; font-weight: 600; padding: 2px 5px; margin-left: -5px; outline: none; text-overflow: ellipsis; }
    .bc-name-input:hover { border-color: var(--bc-border); }
    .bc-name-input:focus { background: var(--bc-surface); border-color: var(--bc-primary); }
    .bc-file-desc { font-size: 11px; color: var(--bc-text-dim); margin-top: 1px; }

    .bc-button-group { display: flex; gap: 8px; }
    .bc-btn-sub { flex: 1; padding: 7px 10px; border-radius: 7px; font-size: 12px; font-weight: 500; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 5px; transition: all 0.15s; border: 1px solid var(--bc-border); background: rgba(128, 128, 128, 0.08); color: var(--bc-text); }
    .bc-btn-sub:hover:not(:disabled) { background: rgba(128, 128, 128, 0.16); }
    .bc-btn-sub:disabled { opacity: 0.55; cursor: not-allowed; }
    .bc-btn-inject { background: ${injectBg}; border-color: ${injectBorder}; color: ${injectColor}; font-weight: 600; }
    .bc-btn-inject:hover:not(:disabled) { background: ${injectHoverBg}; }

    .bc-tree-toggle { font-size: 11px; color: var(--bc-text-dim); cursor: pointer; display: flex; align-items: center; justify-content: space-between; padding: 3px 0; user-select: none; }
    .bc-tree-toggle:hover { color: var(--bc-text); }
    .bc-tree-list { max-height: 155px; overflow-y: auto; background: var(--bc-input-bg); border: 1px solid var(--bc-border); border-radius: 6px; padding: 5px 6px; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; display: none; flex-direction: column; gap: 2px; scrollbar-width: thin; scrollbar-color: var(--bc-scroll-thumb) transparent; }
    .bc-tree-item { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 2px 4px; border-radius: 4px; color: var(--bc-text); }
    .bc-tree-item:hover { background: rgba(128, 128, 128, 0.1); }
    .bc-tree-item.dimmed { opacity: 0.5; }
    .bc-tree-left { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
    .bc-tree-check { accent-color: var(--bc-primary); cursor: pointer; flex-shrink: 0; }
    .bc-tree-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bc-tree-dir { color: var(--bc-text-dim); }
    .bc-tree-badges { display: flex; align-items: center; gap: 5px; flex-shrink: 0; }
    .bc-tree-badge { font-size: 10px; color: var(--bc-text-dim); }
    .bc-tree-warn { font-size: 9.5px; padding: 0 4px; border-radius: 3px; background: var(--bc-warn-bg); color: var(--bc-warn-text); border: 1px solid var(--bc-warn-border); }

    .bc-settings { display: none; flex-direction: column; gap: 6px; padding: 9px 10px; background: var(--bc-surface); border: 1px solid var(--bc-border); border-radius: 8px; font-size: 11.5px; }
    .bc-settings.open { display: flex; }
    .bc-setting-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; cursor: pointer; user-select: none; color: var(--bc-text); }
    .bc-setting-row input { accent-color: var(--bc-primary); cursor: pointer; }
    .bc-footer-hint { font-size: 10.5px; color: var(--bc-text-dim); text-align: center; padding-top: 2px; }
  `
}
