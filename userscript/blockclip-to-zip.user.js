// ==UserScript==
// @name         BlockClip to ZIP for Gemini & AI Studio (Pro)
// @name:zh-CN   BlockClip to ZIP for Gemini & AI Studio (丝滑无闪烁 Pro)
// @namespace    https://github.com/symudo/block-clip
// @version      3.1.12
// @description  Restores BlockClip-copied code into directory trees and packs them as ZIP or single-file Markdown attachments with a zero-CDN native streaming DEFLATE engine, Shadow DOM composer-docked instant upload, progress HUD, auto-fallback delivery, chat paste interception, 4-edge docking, bilingual EN/ZH UI, and WCAG 2.2 AA accessibility.
// @description:zh-CN  将 BlockClip 复制的代码还原为目录层级并打包为 ZIP（或单文件 Markdown 附件），内置原生流式 DEFLATE 压缩引擎(零CDN/彻底修复沙箱卡死)，融合【Shadow DOM 对话框外框磁吸秒传】+【全程可视化进度 HUD】+【粘贴无闪烁/原生Input/自动兜底】+【聊天框自动转附件】+【四边半隐藏自由吸附】+【双脚本并排防卡顿协同】+【中英双语与无障碍支持】，100% 兼容 Chrome/Edge/Firefox 与 Trusted Types
// @author       六月的雨
// @license      MIT
// @match        *://gemini.google.com/*
// @match        *://aistudio.google.com/*
// @match        *://ai.dev/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=gemini.google.com
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_getClipboard
// @grant        GM.getClipboard
// @grant        unsafeWindow
// @run-at       document-idle
// @noframes
// ==/UserScript==

// NOTE: Auto-generated from userscript/src/ via `pnpm run build:userscripts`. Do not edit directly.

"use strict";
(() => {
  // userscript/src/shared/docking.js
  var VALID_DOCK_EDGES = /* @__PURE__ */ new Set(["left", "right", "top", "bottom"]);
  function clampNumber(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }
  function clampPct(val, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Number(Math.min(95, Math.max(5, n)).toFixed(2));
  }
  function applyDockTabPosition(el, edge, posPct, marginPx = 12) {
    if (!el) return;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    el.dataset.edge = edge;
    el.style.left = "auto";
    el.style.right = "auto";
    el.style.top = "auto";
    el.style.bottom = "auto";
    if (edge === "left" || edge === "right") {
      const halfH = (el.offsetHeight || 44) / 2;
      const minY = Math.min(vh / 2, halfH + marginPx);
      const maxY = Math.max(vh / 2, vh - halfH - marginPx);
      const y = Math.min(maxY, Math.max(minY, posPct / 100 * vh));
      el.style.top = `${Math.round(y)}px`;
      el.style[edge] = "0";
    } else {
      const halfW = (el.offsetWidth || 44) / 2;
      const minX = Math.min(vw / 2, halfW + marginPx);
      const maxX = Math.max(vw / 2, vw - halfW - marginPx);
      const x = Math.min(maxX, Math.max(minX, posPct / 100 * vw));
      el.style.left = `${Math.round(x)}px`;
      el.style[edge] = "0";
    }
  }
  function positionPanelNearDock(panelEl, { edge, pct, manuallyDragged = false, marginPx = 14, defaultWidth = 445, defaultHeight = 360 }) {
    if (!panelEl) return;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    const rect = panelEl.getBoundingClientRect();
    const w = panelEl.offsetWidth || rect.width || defaultWidth;
    const h = panelEl.offsetHeight || rect.height || defaultHeight;
    let left;
    let top;
    if (manuallyDragged && panelEl.style.left && panelEl.style.top) {
      left = parseFloat(panelEl.style.left);
      top = parseFloat(panelEl.style.top);
      if (!Number.isFinite(left)) left = vw - w - marginPx;
      if (!Number.isFinite(top)) top = (vh - h) / 2;
    } else if (edge === "left") {
      left = marginPx;
      top = pct / 100 * vh - h / 2;
    } else if (edge === "right") {
      left = vw - w - marginPx;
      top = pct / 100 * vh - h / 2;
    } else if (edge === "top") {
      left = pct / 100 * vw - w / 2;
      top = marginPx;
    } else {
      left = pct / 100 * vw - w / 2;
      top = vh - h - marginPx;
    }
    const clampedLeft = Math.min(Math.max(marginPx, left), Math.max(marginPx, vw - w - marginPx));
    const clampedTop = Math.min(Math.max(marginPx, top), Math.max(marginPx, vh - h - marginPx));
    panelEl.style.left = `${Math.round(clampedLeft)}px`;
    panelEl.style.top = `${Math.round(clampedTop)}px`;
    panelEl.style.right = "auto";
    panelEl.style.bottom = "auto";
    panelEl.style.transform = "none";
  }
  function attachEdgeDockDrag(tabEl, { thresholdPx = 5, getPct, onSnap }) {
    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let startCenterX = 0;
    let startCenterY = 0;
    let curCenterX = 0;
    let curCenterY = 0;
    let dragged = false;
    let suppressClickUntil = 0;
    tabEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      pointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      const rect = tabEl.getBoundingClientRect();
      startCenterX = rect.left + rect.width / 2;
      startCenterY = rect.top + rect.height / 2;
      curCenterX = startCenterX;
      curCenterY = startCenterY;
      dragged = false;
      try {
        tabEl.setPointerCapture(pointerId);
      } catch {
      }
    });
    tabEl.addEventListener("pointermove", (e) => {
      if (pointerId === null || e.pointerId !== pointerId) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!dragged && Math.max(Math.abs(dx), Math.abs(dy)) >= thresholdPx) {
        dragged = true;
        tabEl.classList.add("dragging");
      }
      if (!dragged) return;
      e.preventDefault();
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
      const vh = window.innerHeight || document.documentElement.clientHeight || 800;
      curCenterX = Math.min(vw - 12, Math.max(12, startCenterX + dx));
      curCenterY = Math.min(vh - 12, Math.max(12, startCenterY + dy));
      tabEl.style.left = `${Math.round(curCenterX)}px`;
      tabEl.style.top = `${Math.round(curCenterY)}px`;
      tabEl.style.right = "auto";
      tabEl.style.bottom = "auto";
    });
    const finishDrag = (e) => {
      if (pointerId === null || e?.pointerId !== void 0 && e.pointerId !== pointerId) return;
      try {
        if (tabEl.hasPointerCapture?.(pointerId)) tabEl.releasePointerCapture(pointerId);
      } catch {
      }
      pointerId = null;
      if (dragged) {
        tabEl.classList.remove("dragging");
        suppressClickUntil = performance.now() + 380;
        tabEl.dataset.bcSuppressUntil = String(suppressClickUntil);
        const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
        const vh = window.innerHeight || document.documentElement.clientHeight || 800;
        const dists = [
          ["left", curCenterX],
          ["right", vw - curCenterX],
          ["top", curCenterY],
          ["bottom", vh - curCenterY]
        ];
        dists.sort((a, b) => a[1] - b[1]);
        const nextEdge = dists[0][0];
        const fallbackPct = getPct();
        const nextPct = nextEdge === "left" || nextEdge === "right" ? clampPct(curCenterY / vh * 100, fallbackPct) : clampPct(curCenterX / vw * 100, fallbackPct);
        onSnap(nextEdge, nextPct);
      }
      dragged = false;
    };
    tabEl.addEventListener("pointerup", finishDrag);
    tabEl.addEventListener("pointercancel", finishDrag);
    tabEl.addEventListener("lostpointercapture", finishDrag);
    tabEl.addEventListener(
      "click",
      (e) => {
        if (performance.now() < suppressClickUntil) {
          suppressClickUntil = 0;
          delete tabEl.dataset.bcSuppressUntil;
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
        }
      },
      true
    );
  }
  function attachPanelDrag(handleEl, targetEl, options = {}) {
    const {
      ignoreSelector = "button, input, textarea, select, a, label",
      marginPx = 14,
      thresholdPx = 5,
      onDragStart
    } = options;
    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;
    let dragged = false;
    handleEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      if (ignoreSelector && e.target?.closest?.(ignoreSelector)) return;
      pointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      const rect = targetEl.getBoundingClientRect();
      startLeft = rect.left;
      startTop = rect.top;
      dragged = false;
      try {
        handleEl.setPointerCapture(pointerId);
      } catch {
      }
    });
    handleEl.addEventListener("pointermove", (e) => {
      if (pointerId === null || e.pointerId !== pointerId) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!dragged && Math.max(Math.abs(dx), Math.abs(dy)) >= thresholdPx) {
        dragged = true;
        if (onDragStart) onDragStart();
        targetEl.classList.add("dragging");
      }
      if (!dragged) return;
      e.preventDefault();
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
      const vh = window.innerHeight || document.documentElement.clientHeight || 800;
      const w = targetEl.offsetWidth || targetEl.getBoundingClientRect().width;
      const h = targetEl.offsetHeight || targetEl.getBoundingClientRect().height;
      const nextLeft = Math.min(Math.max(marginPx, startLeft + dx), Math.max(marginPx, vw - w - marginPx));
      const nextTop = Math.min(Math.max(marginPx, startTop + dy), Math.max(marginPx, vh - h - marginPx));
      targetEl.style.left = `${Math.round(nextLeft)}px`;
      targetEl.style.top = `${Math.round(nextTop)}px`;
      targetEl.style.right = "auto";
      targetEl.style.bottom = "auto";
      targetEl.style.transform = "none";
    });
    const finishDrag = (e) => {
      if (pointerId === null || e?.pointerId !== void 0 && e.pointerId !== pointerId) return;
      try {
        if (handleEl.hasPointerCapture?.(pointerId)) handleEl.releasePointerCapture(pointerId);
      } catch {
      }
      pointerId = null;
      if (dragged) targetEl.classList.remove("dragging");
      dragged = false;
    };
    handleEl.addEventListener("pointerup", finishDrag);
    handleEl.addEventListener("pointercancel", finishDrag);
    handleEl.addEventListener("lostpointercapture", finishDrag);
  }
  function hasVisualCardBox(el) {
    if (!el || !el.isConnected) return false;
    try {
      const cs = getComputedStyle(el);
      const radius = parseFloat(cs.borderTopLeftRadius) || 0;
      if (radius < 8) return false;
      const hasBorder = (parseFloat(cs.borderLeftWidth) || 0) > 0 || (parseFloat(cs.borderTopWidth) || 0) > 0;
      const hasShadow = Boolean(cs.boxShadow && cs.boxShadow !== "none");
      const bg = cs.backgroundColor || "";
      const m = bg.match(/rgba?\(\s*[\d.]+[,\s]+[\d.]+[,\s]+[\d.]+(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i);
      const alpha = m ? m[1] === void 0 ? 1 : m[1].endsWith("%") ? parseFloat(m[1]) / 100 : parseFloat(m[1]) : 0;
      return hasBorder || hasShadow || alpha > 0.05;
    } catch {
      return false;
    }
  }
  function resolveCompactComposerBox(editor, candidateSelectors, options = {}) {
    if (!editor || !editor.isConnected) return null;
    const { preferVisualCard = false } = options;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    const isReasonable = (el) => {
      if (!el || !el.isConnected) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 180 && r.height >= 36 && r.height <= vh * 0.72;
    };
    let outer = null;
    for (const sel of candidateSelectors) {
      const hit = editor.closest(sel);
      if (hit && isReasonable(hit)) {
        outer = hit;
        break;
      }
    }
    if (outer) {
      if (preferVisualCard) {
        let cur3 = editor;
        let visualCard = null;
        for (let depth = 0; depth < 8 && cur3 && cur3 !== document.body && cur3.tagName !== "MAIN"; depth++) {
          if (cur3 !== editor && isReasonable(cur3) && hasVisualCardBox(cur3)) {
            visualCard = cur3;
          }
          if (cur3 === outer) break;
          cur3 = cur3.parentElement;
        }
        if (visualCard) return visualCard;
      }
      const outerRect = outer.getBoundingClientRect();
      if (outerRect.width <= vw * 0.88) return outer;
      let cur2 = editor.parentElement;
      let best2 = outer;
      while (cur2 && cur2 !== outer) {
        if (isReasonable(cur2)) {
          const cr = cur2.getBoundingClientRect();
          if (cr.width >= 240 && cr.width < outerRect.width - 24 && cr.height >= outerRect.height * 0.7) {
            best2 = cur2;
          }
        }
        cur2 = cur2.parentElement;
      }
      return best2;
    }
    let cur = editor.parentElement;
    let best = editor;
    for (let depth = 0; depth < 6 && cur && cur !== document.body && cur.tagName !== "MAIN"; depth++) {
      if (isReasonable(cur)) {
        const cr = cur.getBoundingClientRect();
        if (cr.width <= vw * 0.88) best = cur;
      }
      cur = cur.parentElement;
    }
    return best;
  }
  function createComposerBoxWatcher(shellSelectors, onResize) {
    let observedBox = null;
    let observer = null;
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(() => onResize());
    }
    function watch(box) {
      if (observedBox === box) return;
      if (observer) {
        observer.disconnect();
        if (box?.isConnected) {
          try {
            observer.observe(box);
            let p = box.parentElement;
            for (let i = 0; i < 4 && p && p !== document.body; i++) {
              const pr = p.getBoundingClientRect();
              if (pr.width > 0 && pr.height > 0) {
                observer.observe(p);
                break;
              }
              p = p.parentElement;
            }
            if (shellSelectors) {
              for (const shell of document.querySelectorAll(shellSelectors)) {
                if (shell && shell !== box) observer.observe(shell);
              }
            }
          } catch {
          }
        }
      }
      observedBox = box || null;
    }
    function disconnect() {
      if (observer) observer.disconnect();
      observedBox = null;
    }
    return { watch, disconnect };
  }
  function dispatchDockSyncEvent(eventName) {
    try {
      window.dispatchEvent(new Event(eventName));
    } catch {
    }
  }

  // userscript/src/shared/dom.js
  function unwrap(obj) {
    if (!obj) return obj;
    try {
      return obj.wrappedJSObject || obj;
    } catch {
      return obj;
    }
  }
  function isNode(obj) {
    return Boolean(obj && typeof obj === "object" && typeof obj.nodeType === "number");
  }
  function safeEl(tag, attrs = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === void 0 || v === null) continue;
      if (k === "className") el.className = v;
      else if (k === "textContent" || k === "text") el.textContent = v;
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k === "dataset" && typeof v === "object") {
        for (const [dk, dv] of Object.entries(v)) el.dataset[dk] = dv;
      } else if (k.startsWith("on") && typeof v === "function") {
        el.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k in el && k !== "list" && !k.startsWith("aria-") && !k.startsWith("data-")) {
        el[k] = v;
      } else {
        el.setAttribute(k, String(v));
      }
    }
    for (const ch of children.flat()) {
      if (ch === null || ch === void 0 || ch === false) continue;
      el.appendChild(isNode(ch) ? ch : document.createTextNode(String(ch)));
    }
    return el;
  }
  function deepActiveElement(rootDoc = document) {
    let active = rootDoc.activeElement;
    while (active?.shadowRoot?.activeElement) {
      active = active.shadowRoot.activeElement;
    }
    return active;
  }
  function isVisibleOnce(el, checkComputed = true) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    if (!checkComputed) return true;
    try {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
      if (parseFloat(cs.opacity) <= 0.01) return false;
    } catch {
    }
    return true;
  }
  function lastVisible(selectors, excludeSelector = null, root = document, checkComputed = true) {
    for (const sel of selectors) {
      let nodes;
      try {
        nodes = root.querySelectorAll(sel);
      } catch {
        continue;
      }
      for (let i = nodes.length - 1; i >= 0; i--) {
        const node = nodes[i];
        if (excludeSelector && node.closest?.(excludeSelector)) continue;
        if (isVisibleOnce(node, checkComputed)) return node;
      }
    }
    return null;
  }
  function querySelectorAllDeep(selector, root = document, results = [], budget = { remaining: 4e3 }) {
    if (!root || budget.remaining <= 0) return results;
    try {
      for (const el of root.querySelectorAll(selector)) results.push(el);
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      let cur = walker.nextNode();
      while (cur && budget.remaining > 0) {
        budget.remaining--;
        if (cur.shadowRoot) querySelectorAllDeep(selector, cur.shadowRoot, results, budget);
        cur = walker.nextNode();
      }
    } catch {
    }
    return results;
  }
  function injectShadowStyles(shadow, cssText) {
    try {
      if ("adoptedStyleSheets" in shadow && typeof CSSStyleSheet === "function") {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(cssText);
        shadow.adoptedStyleSheets = [sheet];
        return true;
      }
    } catch {
    }
    try {
      const styleEl = document.createElement("style");
      styleEl.textContent = cssText;
      shadow.appendChild(styleEl);
      return true;
    } catch {
      return false;
    }
  }

  // userscript/src/adapters/gemini-site.js
  function isGeminiHost() {
    return location.hostname.includes("gemini.google.com");
  }
  var GEMINI_EDITOR_SELECTORS = [
    'div.ql-editor[role="textbox"]',
    'rich-textarea div[contenteditable="true"]',
    'div[contenteditable="true"][role="textbox"]'
  ];
  var AISTUDIO_EDITOR_SELECTORS = [
    "ms-prompt-box textarea",
    "ms-prompt-input-wrapper textarea",
    ".prompt-box-container textarea",
    "footer ms-autosize-textarea textarea",
    'textarea[aria-label="Enter a prompt"]',
    'textarea[aria-label="Type something"]',
    'textarea[formcontrolname="promptText"]',
    'ms-prompt-box div[contenteditable="true"]',
    "ms-chunk-input textarea",
    "footer textarea"
  ];
  function findGeminiEditor() {
    const isGemini = isGeminiHost();
    if (isGemini) {
      const active2 = document.activeElement;
      if (active2 && isVisibleOnce(active2) && GEMINI_EDITOR_SELECTORS.some((s) => active2.matches?.(s))) return active2;
      return lastVisible(GEMINI_EDITOR_SELECTORS);
    }
    const active = document.activeElement;
    if (active && isVisibleOnce(active) && !active.closest("ms-system-instructions") && AISTUDIO_EDITOR_SELECTORS.some((s) => active.matches?.(s))) {
      return active;
    }
    return lastVisible(AISTUDIO_EDITOR_SELECTORS, "ms-system-instructions");
  }
  function findGeminiComposerBox(editor) {
    if (!editor) return null;
    if (isGeminiHost()) {
      return resolveCompactComposerBox(editor, [
        '[data-testid="vega-composer"]',
        "fieldset.input-area-fieldset",
        ".text-input-field.simplified-input-area",
        ".text-input-field",
        "input-area-v2",
        ".input-area",
        ".input-area-container",
        "fieldset",
        "input-container",
        "form"
      ]);
    }
    return resolveCompactComposerBox(
      editor,
      [
        ".prompt-box-container",
        ".composer-surface",
        ".prompt-input-wrapper-container",
        "ms-prompt-input-wrapper",
        "ms-prompt-box",
        "ms-chunk-input",
        "footer"
      ],
      { preferVisualCard: true }
    );
  }
  function findGeminiUploadScope(editor) {
    if (!editor) return document.body;
    if (isGeminiHost()) {
      const explicit = editor.closest('[data-testid="vega-composer"]') || editor.closest('[data-testid="vega-shell"]') || editor.closest("input-container") || editor.closest(".input-area-container") || editor.closest("form");
      if (explicit) return explicit;
      let el = editor;
      for (let i = 0; i < 5 && el.parentElement; i++) {
        if (el.parentElement === document.body || el.parentElement.tagName === "MAIN") break;
        el = el.parentElement;
      }
      return el || document.body;
    }
    return editor.closest(".prompt-box-container") || editor.closest("ms-prompt-box") || editor.closest("ms-prompt-input-wrapper") || editor.closest("ms-chunk-input") || editor.closest("footer") || editor.closest("ms-chunk-editor") || document.body;
  }
  function findGeminiDropTarget(editor, scope) {
    if (isGeminiHost()) {
      return editor?.closest("xap-attachments-drop-zone") || editor?.closest("[xap-drop-zone]") || scope || editor || document.body;
    }
    return editor?.closest("ms-chunk-editor") || editor?.closest("ms-prompt-box") || scope || editor || document.body;
  }
  function computeGeminiDockCoords({ box, rect, vw, vh, btnW, btnH, leftOffset = 0 }) {
    const isAistudio = !isGeminiHost();
    let padLeft = 0;
    if (isAistudio && box && !hasVisualCardBox(box)) {
      try {
        padLeft = parseFloat(getComputedStyle(box).paddingLeft) || 0;
      } catch {
        padLeft = 0;
      }
    }
    const rawX = rect.left + padLeft + leftOffset;
    const x = Math.round(Math.min(Math.max(8, rawX), Math.max(8, vw - btnW - 8)));
    const spaceBelow = vh - rect.bottom;
    let rawY = spaceBelow >= btnH + 4 ? Math.min(rect.bottom + 8, vh - btnH - 4) : rect.top - btnH - 8;
    if (rawY < 8) rawY = Math.min(rect.bottom + 6, vh - btnH - 4);
    const y = Math.round(Math.min(Math.max(8, rawY), Math.max(8, vh - btnH - 4)));
    return { x, y };
  }

  // userscript/src/adapters/gemini-zip.js
  var GEMINI_PREVIEW_SEL = [
    "uploader-file-preview",
    '[data-test-id*="file-preview"]',
    "ms-prompt-media",
    "ms-file-chip",
    "ms-media-chip",
    "ms-chunk-media"
  ].join(", ");
  function createGeminiZipAdapter() {
    return {
      hostId: "blockclip-to-zip-root",
      inlineBtnId: "blockclip-paste-as-zip-btn",
      txtHelperHostId: "gemini-txt-helper-host",
      txtHelperBtnId: "gemini-paste-as-file-btn",
      storageKey: "blockclip_to_zip_prefs_v3",
      dockSyncEvent: "blockclip-gemini-dock-sync",
      themeKey: "gemini",
      themeExtraSelectors: ["main", "chat-app", "ms-app"],
      platformTag: "Gemini / AI Studio",
      versionLabel: "v3.1.12",
      panelWidthPx: 445,
      validUploadModes: ["auto", "paste", "input"],
      baseStrategies: ["paste", "input"],
      defaultStrategy: "paste",
      fallbackTimeoutMs: 650,
      showGeminiLimitHint: isGeminiHost(),
      shellSelectors: 'main, chat-app, ms-app, [data-testid="vega-shell"], .chunk-editor-main',
      attachmentChipSel: GEMINI_PREVIEW_SEL,
      attachmentRemoveBtnSel: null,
      actionAreaExcludeSel: null,
      nonAttachmentBtnSel: null,
      editableExcludeSel: null,
      deliveryModes: [
        { id: "auto", labelKey: "deliveryAuto", tipKey: "deliveryAutoTip" },
        { id: "paste", labelKey: "deliveryPaste", tipKey: "deliveryPasteTip" },
        { id: "input", labelKey: "deliveryInput", tipKey: "deliveryInputTip" }
      ],
      findEditor: findGeminiEditor,
      findComposerBox: findGeminiComposerBox,
      findUploadScope: findGeminiUploadScope,
      findDropTarget: findGeminiDropTarget,
      computeDockCoords: ({ box, rect, vw, vh, btnW, btnH }) => computeGeminiDockCoords({ box, rect, vw, vh, btnW, btnH, leftOffset: 0 })
    };
  }

  // userscript/src/shared/a11y.js
  function buildA11yFocusCss({
    darkInner = "#181b22",
    darkOuter = "#93c5fd",
    lightInner = "#ffffff",
    lightOuter = "#1d4ed8"
  } = {}) {
    return `
    :host {
      --a11y-focus-inner: ${darkInner};
      --a11y-focus-outer: ${darkOuter};
    }
    :host([data-theme="light"]) {
      --a11y-focus-inner: ${lightInner};
      --a11y-focus-outer: ${lightOuter};
    }
    .bc-sr-only, .txt-sr-only {
      position: fixed;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
      pointer-events: none;
    }
    button:focus-visible,
    input:focus-visible,
    select:focus-visible,
    textarea:focus-visible,
    [tabindex]:focus-visible {
      outline: 2px solid var(--a11y-focus-outer);
      outline-offset: 2px;
      box-shadow: 0 0 0 4px var(--a11y-focus-inner), 0 0 0 6px var(--a11y-focus-outer);
    }
    .bc-place-bar, .txt-place-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-wrap: wrap;
    }
    .bc-place-controls, .txt-place-controls {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      flex-wrap: wrap;
    }
    .bc-place-btn, .txt-place-btn {
      min-width: 24px;
      min-height: 24px;
      padding: 2px 6px;
      border-radius: 5px;
      font-size: 11px;
      font-weight: 500;
      line-height: 1.2;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    @media (prefers-contrast: more) {
      button, input, select, textarea, .bc-panel, .bc-hud, .bc-paste-pill {
        border-width: 2px !important;
      }
    }
    @media (forced-colors: active) {
      button, input, select, textarea, .bc-panel, .bc-hud, .bc-side-tab, .txt-dock-tab {
        border: 1px solid CanvasText !important;
      }
      button:focus-visible,
      input:focus-visible,
      select:focus-visible,
      textarea:focus-visible,
      [tabindex]:focus-visible {
        outline: 2px solid Highlight !important;
        outline-offset: 2px;
        box-shadow: none !important;
      }
    }
  `;
  }
  function createLiveRegionManager(shadowRoot) {
    const politeEl = safeEl("div", {
      className: "bc-sr-only",
      role: "status",
      "aria-live": "polite",
      "aria-atomic": "true"
    });
    const assertiveEl = safeEl("div", {
      className: "bc-sr-only",
      role: "alert",
      "aria-live": "assertive",
      "aria-atomic": "true"
    });
    shadowRoot.appendChild(politeEl);
    shadowRoot.appendChild(assertiveEl);
    let politeTimer = 0;
    let assertiveTimer = 0;
    function announce(message, priority = "polite") {
      const text = String(message || "").trim();
      if (!text) return;
      const target = priority === "assertive" ? assertiveEl : politeEl;
      if (priority === "assertive") {
        clearTimeout(assertiveTimer);
        target.textContent = "";
        assertiveTimer = setTimeout(() => {
          target.textContent = text;
        }, 20);
      } else {
        clearTimeout(politeTimer);
        target.textContent = "";
        politeTimer = setTimeout(() => {
          target.textContent = text;
        }, 20);
      }
    }
    return {
      politeEl,
      assertiveEl,
      announce,
      announcePolite: (msg) => announce(msg, "polite"),
      announceAssertive: (msg) => announce(msg, "assertive")
    };
  }
  function createDialogController({ panelEl, fallbackTriggerEl, titleId, ariaLabel }) {
    panelEl.setAttribute("role", "dialog");
    panelEl.setAttribute("aria-modal", "false");
    if (titleId) panelEl.setAttribute("aria-labelledby", titleId);
    else if (ariaLabel) panelEl.setAttribute("aria-label", ariaLabel);
    let lastTriggerEl = null;
    function recordTrigger(explicitTrigger = null) {
      const candidate = explicitTrigger || deepActiveElement() || fallbackTriggerEl;
      if (candidate && candidate !== document.body && candidate !== document.documentElement) {
        lastTriggerEl = candidate;
      } else {
        lastTriggerEl = fallbackTriggerEl || null;
      }
    }
    function restoreFocus(skipRestore = false) {
      if (skipRestore) return;
      const target = lastTriggerEl?.isConnected && typeof lastTriggerEl.focus === "function" ? lastTriggerEl : fallbackTriggerEl;
      if (target?.isConnected && typeof target.focus === "function") {
        try {
          target.focus({ preventScroll: true });
        } catch {
        }
      }
    }
    function updateAriaLabel(nextLabel) {
      if (!titleId && nextLabel) panelEl.setAttribute("aria-label", nextLabel);
    }
    return { recordTrigger, restoreFocus, updateAriaLabel };
  }
  function createDisclosureButton({ className, labelEl, arrowEl, controlsId, initialExpanded = false, onToggle }) {
    let expanded = Boolean(initialExpanded);
    const btn = safeEl(
      "button",
      {
        type: "button",
        className,
        "aria-expanded": String(expanded),
        "aria-controls": controlsId
      },
      labelEl,
      arrowEl
    );
    function setExpanded(next) {
      expanded = Boolean(next);
      btn.setAttribute("aria-expanded", String(expanded));
      if (onToggle) onToggle(expanded);
    }
    btn.addEventListener("click", () => {
      setExpanded(!expanded);
    });
    return {
      button: btn,
      isExpanded: () => expanded,
      setExpanded
    };
  }
  function setupSegmentedGroup(containerEl, buttons, ariaLabel) {
    containerEl.setAttribute("role", "group");
    if (ariaLabel) containerEl.setAttribute("aria-label", ariaLabel);
    function syncPressed(activeValue, getValue = (btn) => btn.dataset.mode) {
      for (const btn of buttons) {
        const pressed = getValue(btn) === activeValue;
        btn.setAttribute("aria-pressed", String(pressed));
      }
    }
    return {
      syncPressed,
      setAriaLabel: (label) => containerEl.setAttribute("aria-label", label)
    };
  }
  function attachTabKeyboardNudge(tabEl, { getState, setState, stepPct = 5, onAnnounce }) {
    tabEl.addEventListener("keydown", (e) => {
      const key = e.key;
      if (key !== "ArrowUp" && key !== "ArrowDown" && key !== "ArrowLeft" && key !== "ArrowRight") return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const { edge, pct } = getState();
      const delta = e.shiftKey ? stepPct * 2 : stepPct;
      let nextEdge = edge;
      let nextPct = pct;
      if (edge === "left" || edge === "right") {
        if (key === "ArrowUp") nextPct = Math.max(5, Math.min(95, Math.round(pct - delta)));
        else if (key === "ArrowDown") nextPct = Math.max(5, Math.min(95, Math.round(pct + delta)));
        else if (key === "ArrowLeft") nextEdge = "left";
        else if (key === "ArrowRight") nextEdge = "right";
      } else {
        if (key === "ArrowLeft") nextPct = Math.max(5, Math.min(95, Math.round(pct - delta)));
        else if (key === "ArrowRight") nextPct = Math.max(5, Math.min(95, Math.round(pct + delta)));
        else if (key === "ArrowUp") nextEdge = "top";
        else if (key === "ArrowDown") nextEdge = "bottom";
      }
      setState(nextEdge, nextPct);
      if (onAnnounce) onAnnounce(nextEdge, nextPct);
    });
  }
  function attachPanelKeyboardNudge(handleEl, panelEl, { marginPx = 14, stepPx = 24, onMoved } = {}) {
    if (!handleEl.hasAttribute("tabindex")) handleEl.setAttribute("tabindex", "0");
    handleEl.addEventListener("keydown", (e) => {
      if (e.target !== handleEl) return;
      const key = e.key;
      if (key !== "ArrowUp" && key !== "ArrowDown" && key !== "ArrowLeft" && key !== "ArrowRight") return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const delta = e.shiftKey ? stepPx * 2 : stepPx;
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
      const vh = window.innerHeight || document.documentElement.clientHeight || 800;
      const rect = panelEl.getBoundingClientRect();
      const w = panelEl.offsetWidth || rect.width || 400;
      const h = panelEl.offsetHeight || rect.height || 360;
      let left = rect.left;
      let top = rect.top;
      if (key === "ArrowLeft") left -= delta;
      else if (key === "ArrowRight") left += delta;
      else if (key === "ArrowUp") top -= delta;
      else if (key === "ArrowDown") top += delta;
      const clampedLeft = Math.round(Math.min(Math.max(marginPx, left), Math.max(marginPx, vw - w - marginPx)));
      const clampedTop = Math.round(Math.min(Math.max(marginPx, top), Math.max(marginPx, vh - h - marginPx)));
      panelEl.style.left = `${clampedLeft}px`;
      panelEl.style.top = `${clampedTop}px`;
      panelEl.style.right = "auto";
      panelEl.style.bottom = "auto";
      panelEl.style.transform = "none";
      if (onMoved) onMoved(clampedLeft, clampedTop);
    });
  }
  function createPlacementBar({
    prefix = "bc",
    getEdge,
    getPct,
    onSelectEdge,
    onStepPct,
    onResetPanel = null,
    t
  }) {
    const edges = ["left", "right", "top", "bottom"];
    const labelEl = safeEl("span", {}, t("placementLabel"));
    const edgeBtns = edges.map((edge) => {
      const cap = edge.charAt(0).toUpperCase() + edge.slice(1);
      const btn = safeEl(
        "button",
        {
          type: "button",
          className: `${prefix}-place-btn ${prefix}-seg-btn`,
          dataset: { edge },
          "aria-label": t(`edge${cap}Aria`),
          title: t(`edge${cap}Aria`),
          onClick: () => onSelectEdge(edge)
        },
        t(`edge${cap}`)
      );
      return btn;
    });
    const stepPrevBtn = safeEl(
      "button",
      {
        type: "button",
        className: `${prefix}-place-btn ${prefix}-seg-btn`,
        "aria-label": t("stepPrevAria"),
        title: t("stepPrevAria"),
        onClick: () => onStepPct(-10)
      },
      t("stepPrev")
    );
    const stepNextBtn = safeEl(
      "button",
      {
        type: "button",
        className: `${prefix}-place-btn ${prefix}-seg-btn`,
        "aria-label": t("stepNextAria"),
        title: t("stepNextAria"),
        onClick: () => onStepPct(10)
      },
      t("stepNext")
    );
    const controls = [...edgeBtns, stepPrevBtn, stepNextBtn];
    let resetBtn = null;
    if (typeof onResetPanel === "function") {
      resetBtn = safeEl(
        "button",
        {
          type: "button",
          className: `${prefix}-place-btn ${prefix}-seg-btn`,
          "aria-label": t("resetPanelAria"),
          title: t("resetPanelAria"),
          onClick: () => onResetPanel()
        },
        t("resetPanel")
      );
      controls.push(resetBtn);
    }
    const controlsEl = safeEl("div", { className: `${prefix}-place-controls`, role: "group" }, controls);
    const containerEl = safeEl("div", { className: `${prefix}-place-bar` }, labelEl, controlsEl);
    function syncState() {
      const curEdge = getEdge();
      for (const btn of edgeBtns) {
        const active = btn.dataset.edge === curEdge;
        btn.setAttribute("aria-pressed", String(active));
        btn.classList.toggle("active", active);
      }
      const pct = getPct();
      stepPrevBtn.disabled = pct <= 5;
      stepNextBtn.disabled = pct >= 95;
    }
    function updateLocale() {
      labelEl.textContent = t("placementLabel");
      controlsEl.setAttribute("aria-label", t("placementGroupAria"));
      for (const btn of edgeBtns) {
        const edge = btn.dataset.edge;
        const cap = edge.charAt(0).toUpperCase() + edge.slice(1);
        btn.textContent = t(`edge${cap}`);
        btn.setAttribute("aria-label", t(`edge${cap}Aria`));
        btn.title = t(`edge${cap}Aria`);
      }
      stepPrevBtn.textContent = t("stepPrev");
      stepPrevBtn.setAttribute("aria-label", t("stepPrevAria"));
      stepPrevBtn.title = t("stepPrevAria");
      stepNextBtn.textContent = t("stepNext");
      stepNextBtn.setAttribute("aria-label", t("stepNextAria"));
      stepNextBtn.title = t("stepNextAria");
      if (resetBtn) {
        resetBtn.textContent = t("resetPanel");
        resetBtn.setAttribute("aria-label", t("resetPanelAria"));
        resetBtn.title = t("resetPanelAria");
      }
    }
    updateLocale();
    syncState();
    return {
      containerEl,
      controlsEl,
      edgeBtns,
      stepPrevBtn,
      stepNextBtn,
      resetBtn,
      allButtons: controls,
      syncState,
      updateLocale
    };
  }

  // userscript/src/shared/clipboard.js
  async function readClipboardActive() {
    if (typeof GM_getClipboard === "function") {
      try {
        const val = await GM_getClipboard();
        if (typeof val === "string") return val;
      } catch {
      }
    }
    if (typeof GM !== "undefined" && typeof GM?.getClipboard === "function") {
      try {
        const val = await GM.getClipboard();
        if (typeof val === "string") return val;
      } catch {
      }
    }
    if (navigator.clipboard && typeof navigator.clipboard.readText === "function") {
      return await navigator.clipboard.readText();
    }
    throw new Error("Clipboard read API is unavailable");
  }

  // userscript/src/shared/files.js
  function utf8ByteLength(str) {
    if (!str) return 0;
    let bytes = 0;
    const len = str.length;
    for (let i = 0; i < len; i++) {
      const c = str.charCodeAt(i);
      if (c < 128) bytes += 1;
      else if (c < 2048) bytes += 2;
      else if (c >= 55296 && c <= 56319) {
        if (i + 1 < len) {
          const next = str.charCodeAt(i + 1);
          if (next >= 56320 && next <= 57343) {
            bytes += 4;
            i++;
            continue;
          }
        }
        bytes += 3;
      } else bytes += 3;
    }
    return bytes;
  }
  function formatBytes(input) {
    const bytes = typeof input === "string" ? utf8ByteLength(input) : Number(input) || 0;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  function nextFrame() {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      requestAnimationFrame(done);
      setTimeout(done, 48);
    });
  }
  function escapeCssAttrValue(str) {
    return String(str).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  }
  function setNativeInputValue(win, el, nextValue) {
    try {
      const raw = unwrap(el);
      const proto = win?.HTMLInputElement?.prototype || HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(raw, nextValue);
      else raw.value = nextValue;
    } catch {
      try {
        el.value = nextValue;
      } catch {
      }
    }
  }
  function setNativeInputFiles(win, el, fileList) {
    try {
      const raw = unwrap(el);
      const proto = win?.HTMLInputElement?.prototype || HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "files")?.set;
      if (setter) setter.call(raw, fileList);
      else raw.files = fileList;
    } catch {
      try {
        el.files = fileList;
      } catch {
      }
    }
  }
  function dispatchInputEventSafe(el, inputType = "") {
    const raw = unwrap(el);
    if (typeof InputEvent === "function") {
      try {
        raw.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: false, inputType }));
        return;
      } catch {
      }
    }
    try {
      raw.dispatchEvent(new Event("input", { bubbles: true }));
    } catch {
    }
  }
  function setNativeTextValue(el, nextValue) {
    const raw = unwrap(el);
    const win = raw.ownerDocument?.defaultView || window;
    const isTextArea = raw.tagName === "TEXTAREA";
    const proto = isTextArea ? win?.HTMLTextAreaElement?.prototype || HTMLTextAreaElement.prototype : win?.HTMLInputElement?.prototype || HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(raw, nextValue);
    else raw.value = nextValue;
  }

  // userscript/src/shared/i18n.js
  var VALID_LANGS = ["auto", "en", "zh-CN"];
  function normalizeLang(raw) {
    if (raw === "en" || raw === "zh-CN" || raw === "auto") return raw;
    if (typeof raw === "string" && raw.toLowerCase().startsWith("zh")) return "zh-CN";
    return "auto";
  }
  function detectLocale(savedLang = "auto", nav = typeof navigator !== "undefined" ? navigator : null) {
    const pref = normalizeLang(savedLang);
    if (pref === "en" || pref === "zh-CN") return pref;
    const candidates = [];
    if (nav) {
      if (Array.isArray(nav.languages)) {
        for (const l of nav.languages) {
          if (typeof l === "string" && l.trim()) candidates.push(l.trim());
        }
      }
      if (typeof nav.language === "string" && nav.language.trim()) {
        candidates.push(nav.language.trim());
      }
    }
    if (candidates.length > 0) {
      const primary = candidates[0].toLowerCase();
      if (primary.startsWith("zh")) return "zh-CN";
    }
    return "en";
  }
  function formatTemplate(template, params) {
    if (!params || typeof template !== "string") return String(template ?? "");
    return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key) => {
      return Object.hasOwn(params, key) ? String(params[key]) : match;
    });
  }
  function createTranslator(dictionary, getLocale) {
    return function t(key, params) {
      const locale = getLocale();
      const table = dictionary[locale] || dictionary.en || {};
      const fallback = dictionary.en || {};
      const raw = Object.hasOwn(table, key) ? table[key] : Object.hasOwn(fallback, key) ? fallback[key] : key;
      return formatTemplate(raw, params);
    };
  }
  var SHARED_I18N = {
    en: {
      langLabel: "Language",
      langAuto: "Auto",
      langEn: "EN",
      langZh: "中文",
      langGroupAria: "Interface language",
      placementLabel: "Dock position",
      placementGroupAria: "Dock tab and panel position controls",
      edgeLeft: "Left",
      edgeRight: "Right",
      edgeTop: "Top",
      edgeBottom: "Bottom",
      edgeLeftAria: "Dock tab to left edge",
      edgeRightAria: "Dock tab to right edge",
      edgeTopAria: "Dock tab to top edge",
      edgeBottomAria: "Dock tab to bottom edge",
      stepPrev: "−",
      stepNext: "+",
      stepPrevAria: "Move dock tab earlier along edge",
      stepNextAria: "Move dock tab later along edge",
      resetPanel: "Reset",
      resetPanelAria: "Reset panel position next to dock tab",
      dockMovedAnnouncement: "Dock tab moved to {edge} edge at {pct}%",
      panelMovedAnnouncement: "Panel moved to {x}, {y}",
      panelResetAnnouncement: "Panel position reset"
    },
    "zh-CN": {
      langLabel: "界面语言",
      langAuto: "Auto",
      langEn: "EN",
      langZh: "中文",
      langGroupAria: "界面语言切换",
      placementLabel: "停靠位置",
      placementGroupAria: "停靠标签与面板位置控制",
      edgeLeft: "左",
      edgeRight: "右",
      edgeTop: "上",
      edgeBottom: "下",
      edgeLeftAria: "停靠标签到左边缘",
      edgeRightAria: "停靠标签到右边缘",
      edgeTopAria: "停靠标签到上边缘",
      edgeBottomAria: "停靠标签到下边缘",
      stepPrev: "−",
      stepNext: "+",
      stepPrevAria: "沿边缘向前微调标签位置",
      stepNextAria: "沿边缘向后微调标签位置",
      resetPanel: "复位",
      resetPanelAria: "将面板位置复位到标签附近",
      dockMovedAnnouncement: "标签已移动到{edge}边缘 {pct}%",
      panelMovedAnnouncement: "面板已移动到 {x}, {y}",
      panelResetAnnouncement: "面板位置已复位"
    }
  };

  // userscript/src/shared/theme.js
  function parseBgLuma(el) {
    if (!el) return null;
    try {
      const bg = getComputedStyle(el).backgroundColor;
      const m = bg?.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+%?))?\s*\)/);
      if (!m) return null;
      const alpha = m[4] === void 0 ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
      if (alpha < 0.08) return null;
      return 0.299 * +m[1] + 0.587 * +m[2] + 0.114 * +m[3];
    } catch {
      return null;
    }
  }
  function isPageDark(extraSelectors = ["main"]) {
    const html = document.documentElement;
    const body = document.body;
    const themeAttr = (html.getAttribute("data-theme") || body?.getAttribute("data-theme") || "").toLowerCase();
    if (themeAttr.includes("dark")) return true;
    if (themeAttr.includes("light")) return false;
    const cls = `${html.className || ""} ${body?.className || ""}`.toLowerCase();
    if (/\b(dark|dark-theme|theme-dark|dark-mode)\b/.test(cls)) return true;
    if (/\b(light|light-theme|theme-light|light-mode)\b/.test(cls)) return false;
    const candidates = [body, html];
    for (const sel of extraSelectors) {
      try {
        const node = document.querySelector(sel);
        if (node) candidates.push(node);
      } catch {
      }
    }
    for (const el of candidates) {
      const luma = parseBgLuma(el);
      if (luma !== null) return luma < 128;
    }
    return Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  }
  function createThemeWatcher(onChange) {
    let observer = null;
    let active = false;
    let rafId = 0;
    const schedule = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        onChange();
      });
    };
    function start() {
      if (active) return;
      if (!observer) observer = new MutationObserver(schedule);
      active = true;
      try {
        observer.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["class", "data-theme", "data-color-scheme"]
        });
        if (document.body) {
          observer.observe(document.body, {
            attributes: true,
            attributeFilter: ["class", "data-theme", "data-color-scheme"]
          });
        }
      } catch {
      }
    }
    function stop() {
      if (!active) return;
      active = false;
      if (observer) observer.disconnect();
    }
    try {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      if (mq.addEventListener) mq.addEventListener("change", schedule);
      else if (mq.addListener) mq.addListener(schedule);
    } catch {
    }
    return { start, stop, schedule };
  }

  // userscript/src/blockclip-to-zip/i18n.js
  var ZIP_I18N = {
    en: {
      ...SHARED_I18N.en,
      panelTitle: "BlockClip to ZIP",
      panelHeaderTitle: "Drag header or use arrow keys when focused to move panel",
      sideTabText: "ZIP",
      sideTabTitle: "Open BlockClip to ZIP panel (Alt+B) · Drag or use arrow keys to reposition",
      sideTabAria: "Open BlockClip to ZIP panel",
      dockBtnZip: "📦 Paste as ZIP",
      dockBtnMd: "📄 Paste as MD",
      dockBtnTitle: "Package BlockClip clipboard code and attach instantly (Alt+Shift+Z · Panel: Alt+B)",
      settingsBtnTitle: "Preferences",
      settingsBtnAria: "Toggle preferences",
      clearBtnTitle: "Clear content",
      clearBtnAria: "Clear content",
      closeBtnTitle: "Close panel (Esc)",
      closeBtnAria: "Close panel",
      exportGroupAria: "Export format",
      modeZip: "📦 ZIP Archive",
      modeMd: "📄 Single .md",
      deliveryGroupAria: "Upload delivery method",
      deliveryLabel: "Upload method",
      deliveryAuto: "🔄 Auto",
      deliveryAutoTip: "Automatically select the best channel and fall back on failure (recommended)",
      deliveryPaste: "⚡ Quick Paste",
      deliveryPasteTip: "Attach directly via clipboard paste event with zero flicker",
      deliveryInput: "📂 File Input",
      deliveryInputTip: "Attach through the page native file upload input",
      deliveryDrop: "🧲 Drag & Drop",
      deliveryDropTip: "Simulate dropping the archive onto the composer",
      instantClipBtn: "🚀 Instant Attach from Clipboard",
      instantClipBtnTitle: "Read clipboard -> parse & pack -> attach (Alt+Shift+Z)",
      settingAutoPack: "Auto-parse & pack on paste in panel",
      settingSkipBinary: "Skip binary placeholder files by default",
      settingAutoClose: "Auto-close panel after attaching",
      settingAutoIntercept: "Auto-convert BlockClip paste in chat box",
      settingAutoInterceptFx: "Auto-convert BlockClip paste in chat box (recommended for Firefox)",
      inputLabel: "BlockClip Markdown content:",
      textareaAria: "BlockClip Markdown content",
      textareaPlaceholder: "Paste BlockClip exported text here (auto-parses & packs on paste)...\nExample:\nFile: src/index.ts\n```typescript\n// ...\n```",
      pasteBtn: "📋 Read Clipboard",
      largeBadgeText: "Large text direct-memory mode ({chars} chars · {size})",
      largeClearBtn: "Clear",
      processBtnZip: "⚡ Restore Tree & Pack ZIP",
      processBtnMd: "⚡ Merge & Build .md File",
      downloadBtnZip: "💾 Download ZIP",
      downloadBtnMd: "💾 Download .md",
      downloadBtnTitle: "Download generated attachment locally",
      injectBtn: "⚡ Attach to Chat",
      injectBtnTitle: "Inject generated artifact directly into the chat composer",
      nameInputAria: "Attachment filename",
      nameInputTitle: "Click to customize filename (Enter to confirm)",
      fileCardDesc: "Click filename to rename · Attach or download below",
      treeToggleLabel: "Included files ({selected} / {total} selected)",
      treeToggleEmpty: "Included files",
      treeWarnBadge: "⚠️ Sensitive",
      treeWarnTitle: "Possible secret or sensitive configuration file",
      treeBinaryBadge: "Binary",
      treeSnippetsBadge: "{count} slices · {size}",
      sensitiveAlert: "⚠️ Detected {count} potentially sensitive file(s) (e.g. .env / private keys)",
      sensitiveExcludeBtn: "Exclude All",
      geminiLimitAlert: "💡 {count} files selected — if Gemini rejects large ZIPs, switch to single .md",
      geminiSwitchMdBtn: "Switch to .md",
      footerHint: "Shortcuts: Alt+B toggle panel · Alt+Shift+Z instant attach · Arrow keys move focused tab/header",
      hudPreparing: "Preparing...",
      hudParsing: "Parsing BlockClip text...",
      hudMerging: "Merging {count} file slices...",
      hudPackingZip: "Compressing ZIP ({count} files)...",
      hudPackingMd: "Generating single Markdown ({count} files)...",
      hudInjecting: "Attaching {name}...",
      hudInjectSub: "Trying {mode}...",
      noticeCleared: "Content cleared",
      noticeBusy: "Another task is in progress, please wait…",
      noticeClipEmpty: "Clipboard is empty",
      noticeClipEmptySub: "Copy code with BlockClip first",
      noticeClipRead: "Read content from clipboard",
      noticeClipDenied: "Clipboard access denied",
      noticeClipDeniedFx: "Firefox blocked clipboard read",
      noticeClipDeniedSub: "Allow clipboard permission in the address bar or paste with Ctrl+V in panel",
      noticeClipDeniedFxSub: 'Enable "Auto-convert BlockClip paste in chat box" or paste directly with Ctrl+V',
      noticeNoValidFiles: "No valid BlockClip file blocks detected",
      noticeNoValidFilesSub: "Expected format: File: path/to/file followed by a fenced code block",
      noticeNoneSelected: "No files selected for packaging",
      noticePackReady: "{mode} ready ({count} files)",
      noticePackReadySub: "{size} · {engine}",
      noticePackError: "Packaging failed",
      noticeRenamed: "Renamed to {name}",
      noticeDownloading: "Downloading: {name}",
      noticeAttached: "Attached: {name}",
      noticeAttachedSub: "{size} · Verified via {mode}",
      noticeAttachFailed: "Attachment not detected",
      noticeAttachFailedSub: "Try switching upload method in settings or download and upload manually",
      noticeNoEditor: "Chat input box not found on this page",
      noticeNoFileInput: "No compatible file upload input found on this page",
      noticeInstantFail: "Instant attach failed",
      noticeSensitivePaused: "Paused auto-attach: {count} sensitive file(s) found",
      noticeSensitivePausedSub: 'Review or click "Exclude All" in the panel before attaching',
      summaryDone: "Parsed {count} file(s) ({selected} selected)",
      pastePillText: "Detected BlockClip code ({count} files). Convert to attachment?",
      pastePillBtn: "Convert & Attach",
      pastePillCloseAria: "Dismiss suggestion",
      methodPaste: "Quick Paste",
      methodInput: "File Input",
      methodDrop: "Drag & Drop",
      errZipMaxEntries: "File count exceeds standard ZIP limit ({max}). Split into batches or switch to single .md mode.",
      errZipPathTooLong: "File path exceeds ZIP specification limit: {path}...",
      errZipMaxSize: "Archive size exceeds standard ZIP 4 GB limit.",
      errZipCentralDir: "ZIP central directory exceeds specification limit."
    },
    "zh-CN": {
      ...SHARED_I18N["zh-CN"],
      panelTitle: "BlockClip to ZIP",
      panelHeaderTitle: "按住标题栏可拖动，或聚焦后使用方向键移动面板",
      sideTabText: "ZIP",
      sideTabTitle: "打开 BlockClip to ZIP 面板 (Alt+B) · 支持拖动或方向键调整位置",
      sideTabAria: "打开 BlockClip to ZIP 面板",
      dockBtnZip: "📦 粘贴为ZIP",
      dockBtnMd: "📄 粘贴为MD",
      dockBtnTitle: "将剪贴板中的 BlockClip 代码一键打包并秒传为附件 (快捷键: Alt+Shift+Z | 面板: Alt+B)",
      settingsBtnTitle: "偏好设置",
      settingsBtnAria: "展开或收起偏好设置",
      clearBtnTitle: "清空内容",
      clearBtnAria: "清空内容",
      closeBtnTitle: "收起面板 (Esc)",
      closeBtnAria: "收起面板",
      exportGroupAria: "导出格式",
      modeZip: "📦 ZIP 压缩包",
      modeMd: "📄 单文件 .md",
      deliveryGroupAria: "上传方式",
      deliveryLabel: "上传方式",
      deliveryAuto: "🔄 自动",
      deliveryAutoTip: "自动选择最稳妥的上传方式，失败时自动切换重试（推荐）",
      deliveryPaste: "⚡ 快速粘贴",
      deliveryPasteTip: "以剪贴板粘贴方式直接添加附件，界面无闪烁",
      deliveryInput: "📂 文件上传",
      deliveryInputTip: "通过页面的附件上传通道直接添加文件",
      deliveryDrop: "🧲 拖放",
      deliveryDropTip: "模拟将文件拖放到对话框中上传",
      instantClipBtn: "🚀 剪贴板一键秒传",
      instantClipBtnTitle: "读取剪贴板 -> 自动解析打包 -> 秒传为附件 (快捷键 Alt+Shift+Z)",
      settingAutoPack: "面板内粘贴后自动解析打包",
      settingSkipBinary: "默认跳过二进制占位文件",
      settingAutoClose: "注入附件成功后自动收起面板",
      settingAutoIntercept: "聊天框粘贴 BlockClip 自动转附件",
      settingAutoInterceptFx: "聊天框粘贴 BlockClip 自动转附件（Firefox 推荐）",
      inputLabel: "BlockClip Markdown 内容:",
      textareaAria: "BlockClip Markdown 内容",
      textareaPlaceholder: "在此 Ctrl+V 粘贴 BlockClip 导出的文本（粘贴即自动解析打包）...\n例如：\nFile: src/index.ts\n```typescript\n// ...\n```",
      pasteBtn: "📋 读取剪贴板",
      largeBadgeText: "大文本内存直通模式（{chars} 字符 · {size}）",
      largeClearBtn: "清除",
      processBtnZip: "⚡ 还原层级并打包 ZIP",
      processBtnMd: "⚡ 合并并生成 .md 附件",
      downloadBtnZip: "💾 下载 ZIP",
      downloadBtnMd: "💾 下载 .md",
      downloadBtnTitle: "下载生成的附件到本地",
      injectBtn: "⚡ 一键添加到附件",
      injectBtnTitle: "将产物无闪烁注入当前对话框附件区",
      nameInputAria: "附件文件名",
      nameInputTitle: "点击可自定义附件文件名（Enter 确认）",
      fileCardDesc: "点击文件名可重命名 · 点击下方按钮一键注入或下载",
      treeToggleLabel: "包含文件列表（已选 {selected} / {total}）",
      treeToggleEmpty: "包含文件列表",
      treeWarnBadge: "⚠️ 敏感",
      treeWarnTitle: "疑似密钥或敏感配置文件",
      treeBinaryBadge: "Binary",
      treeSnippetsBadge: "{count}段 · {size}",
      sensitiveAlert: "⚠️ 检测到 {count} 个疑似敏感文件（如 .env / 密钥配置）",
      sensitiveExcludeBtn: "一键排除",
      geminiLimitAlert: "💡 当前含 {count} 个文件，若 Gemini 拒收大数量 ZIP 可切为单文件",
      geminiSwitchMdBtn: "切为单文件 .md",
      footerHint: "快捷键：Alt+B 开关面板 · Alt+Shift+Z 秒传 · 支持拖动或方向键微调位置",
      hudPreparing: "准备中...",
      hudParsing: "正在解析 BlockClip 内容...",
      hudMerging: "正在合并 {count} 个文件切片...",
      hudPackingZip: "正在打包 ZIP（{count} 个文件）...",
      hudPackingMd: "正在生成单文件 .md（{count} 个文件）...",
      hudInjecting: "正在上传 {name}...",
      hudInjectSub: "正在尝试 {mode}...",
      noticeCleared: "已清空内容",
      noticeBusy: "正在处理上一个任务，请稍候…",
      noticeClipEmpty: "剪贴板为空",
      noticeClipEmptySub: "请先使用 BlockClip 复制代码",
      noticeClipRead: "已从剪贴板读取内容",
      noticeClipDenied: "剪贴板访问被拒绝",
      noticeClipDeniedFx: "Firefox 剪贴板读取受阻",
      noticeClipDeniedSub: "请在地址栏左侧允许剪贴板权限，或展开面板后 Ctrl+V",
      noticeClipDeniedFxSub: "请开启“聊天框粘贴自动转附件”，或直接 Ctrl+V 粘贴",
      noticeNoValidFiles: "未识别到有效的 BlockClip 代码块",
      noticeNoValidFilesSub: "请确认格式包含 File: 路径 及围栏代码块",
      noticeNoneSelected: "未勾选任何需要打包的文件",
      noticePackReady: "{mode} 打包完成（{count} 个文件）",
      noticePackReadySub: "{size} · {engine}",
      noticePackError: "打包失败",
      noticeRenamed: "已重命名为 {name}",
      noticeDownloading: "开始下载：{name}",
      noticeAttached: "已秒传附件：{name}",
      noticeAttachedSub: "{size} · {mode}校验通过",
      noticeAttachFailed: "未检测到附件挂载",
      noticeAttachFailedSub: "请在设置中切换上传方式或下载后手动上传",
      noticeNoEditor: "未找到当前页面的对话输入框",
      noticeNoFileInput: "未找到可用的文件上传输入框",
      noticeInstantFail: "一键秒传失败",
      noticeSensitivePaused: "检测到 {count} 个疑似敏感文件，已暂停自动秒传",
      noticeSensitivePausedSub: "请在面板中核对或点击“一键排除”后再上传",
      summaryDone: "已解析 {count} 个文件（已选 {selected}）",
      pastePillText: "检测到 BlockClip 代码（约 {count} 个文件），是否转为附件？",
      pastePillBtn: "转为附件",
      pastePillCloseAria: "关闭提示",
      methodPaste: "快速粘贴",
      methodInput: "文件上传",
      methodDrop: "拖放上传",
      errZipMaxEntries: "文件数量超过标准 ZIP 上限 ({max})，请分批或切换为单文件 Markdown 模式。",
      errZipPathTooLong: "文件路径过长，超过 ZIP 规范上限：{path}...",
      errZipMaxSize: "压缩包体积超过标准 ZIP 4GB 上限。",
      errZipCentralDir: "ZIP 中央目录体积超过规范上限。"
    }
  };

  // userscript/src/blockclip-to-zip/parser.js
  var SINGLE_FILE_INTERCEPT_MIN_CHARS = 1500;
  var FILE_HEADER_REGEX = /^File:\s*(.+?)(?:\s*\((lines?\s*[\d\s,-]+)\))?\s*$/i;
  var FENCE_START_REGEX = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/;
  function matchFenceStart(line) {
    if (!line) return null;
    const m = line.match(FENCE_START_REGEX);
    if (!m) return null;
    const fenceStr = m[1];
    const infoStr = (m[2] || "").trim();
    if (fenceStr[0] === "`" && infoStr.includes("`")) return null;
    return { fenceChar: fenceStr[0], fenceLen: fenceStr.length, infoStr };
  }
  function buildFenceEndRegex(fenceChar, fenceLen) {
    return new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`);
  }
  function normalizePath(filePath) {
    if (!filePath) return "";
    let normalized = String(filePath).trim();
    if (normalized.length >= 2 && normalized[0] === normalized[normalized.length - 1] && (normalized[0] === "`" || normalized[0] === '"' || normalized[0] === "'")) {
      normalized = normalized.slice(1, -1).trim();
    }
    normalized = normalized.replace(/\\/g, "/").replace(/^[a-zA-Z]:\/+/, "");
    const segments = [];
    for (const rawSeg of normalized.split("/")) {
      const seg = rawSeg.trim();
      if (!seg || seg === ".") continue;
      if (seg === "..") {
        if (segments.length > 0) segments.pop();
        continue;
      }
      const cleaned = seg.replace(/[\p{Cc}<>:"|?*]/gu, "_");
      if (cleaned && cleaned !== "." && cleaned !== "..") segments.push(cleaned);
    }
    return segments.join("/");
  }
  function estimateBlockClipForChat(text, singleFileMinChars = SINGLE_FILE_INTERCEPT_MIN_CHARS) {
    if (!text || text.length < 24) return { match: false, estimatedFiles: 0 };
    const sample = text.length > 65536 ? text.slice(0, 65536) : text;
    if (!/file:/i.test(sample)) return { match: false, estimatedFiles: 0 };
    const clean = (sample.charCodeAt(0) === 65279 ? sample.slice(1) : sample).replace(/\r\n?/g, "\n");
    if (!/^ {0,3}(`{3,}|~{3,})/m.test(clean)) return { match: false, estimatedFiles: 0 };
    const lines = clean.split("\n");
    const uniquePaths = /* @__PURE__ */ new Set();
    let headerCount = 0;
    let fencedHeaderCount = 0;
    let hasPendingHeader = false;
    let inFence = false;
    let fenceEndRe = null;
    let firstNonEmptyLine = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (firstNonEmptyLine === null && line.trim() !== "") firstNonEmptyLine = line;
      if (inFence) {
        if (fenceEndRe?.test(line)) {
          inFence = false;
          fenceEndRe = null;
        }
        continue;
      }
      const fileMatch = line.match(FILE_HEADER_REGEX);
      if (fileMatch) {
        headerCount++;
        hasPendingHeader = true;
        const p = normalizePath(fileMatch[1]);
        if (p) uniquePaths.add(p);
        continue;
      }
      const fence = matchFenceStart(line);
      if (fence) {
        if (hasPendingHeader) {
          fencedHeaderCount++;
          hasPendingHeader = false;
        }
        inFence = true;
        fenceEndRe = buildFenceEndRegex(fence.fenceChar, fence.fenceLen);
        continue;
      }
      if (hasPendingHeader && line.trim() === "---") {
        let upcoming = null;
        for (let j = i + 1; j < lines.length; j++) {
          if (lines[j].trim() !== "") {
            upcoming = lines[j];
            break;
          }
        }
        if (!matchFenceStart(upcoming)) hasPendingHeader = false;
      }
    }
    if (headerCount >= 2 && uniquePaths.size >= 1 && fencedHeaderCount >= 1) {
      return { match: true, estimatedFiles: uniquePaths.size };
    }
    if (headerCount === 1 && uniquePaths.size === 1 && fencedHeaderCount === 1 && text.length >= singleFileMinChars && firstNonEmptyLine && FILE_HEADER_REGEX.test(firstNonEmptyLine)) {
      return { match: true, estimatedFiles: 1 };
    }
    return { match: false, estimatedFiles: 0 };
  }
  function parseBlockClipText(rawText) {
    if (!rawText || !rawText.trim()) return [];
    const normalizedText = rawText.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const lines = normalizedText.split("\n");
    const results = [];
    let currentFile = null;
    let inCodeBlock = false;
    let fenceEndRegex = null;
    let codeLines = [];
    function finalizeCurrentFile() {
      if (!currentFile || !currentFile.relativePath) {
        currentFile = null;
        inCodeBlock = false;
        fenceEndRegex = null;
        codeLines = [];
        return;
      }
      const cleanPath = normalizePath(currentFile.relativePath);
      if (cleanPath) {
        results.push({
          relativePath: cleanPath,
          lineRange: currentFile.lineRange,
          language: currentFile.language || "plaintext",
          content: codeLines.join("\n"),
          isBinary: Boolean(currentFile.isBinary)
        });
      }
      currentFile = null;
      inCodeBlock = false;
      fenceEndRegex = null;
      codeLines = [];
    }
    function nextNonEmptyLine(startIdx) {
      for (let j = startIdx; j < lines.length; j++) {
        if (lines[j].trim() !== "") return lines[j];
      }
      return null;
    }
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (inCodeBlock) {
        if (fenceEndRegex?.test(line)) finalizeCurrentFile();
        else codeLines.push(line);
        continue;
      }
      const fileMatch = line.match(FILE_HEADER_REGEX);
      if (fileMatch) {
        if (currentFile) {
          if (!currentFile.hasCodeBlock) currentFile.isBinary = true;
          finalizeCurrentFile();
        }
        currentFile = {
          relativePath: fileMatch[1].trim(),
          lineRange: fileMatch[2] ? fileMatch[2].trim() : void 0,
          language: "plaintext",
          isBinary: false,
          hasCodeBlock: false
        };
        continue;
      }
      if (currentFile) {
        const fence = matchFenceStart(line);
        if (fence) {
          fenceEndRegex = buildFenceEndRegex(fence.fenceChar, fence.fenceLen);
          const langToken = fence.infoStr ? fence.infoStr.split(/\s+/)[0] : "plaintext";
          currentFile.language = langToken || "plaintext";
          currentFile.hasCodeBlock = true;
          inCodeBlock = true;
          codeLines = [];
          continue;
        }
        if (line.trim() === "---") {
          const upcoming = nextNonEmptyLine(i + 1);
          if (matchFenceStart(upcoming)) continue;
          currentFile.isBinary = true;
          finalizeCurrentFile();
        }
      } else {
        const strayFence = matchFenceStart(line);
        if (strayFence) {
          const endRe = buildFenceEndRegex(strayFence.fenceChar, strayFence.fenceLen);
          let closedAt = lines.length - 1;
          for (let j = i + 1; j < lines.length; j++) {
            if (endRe.test(lines[j])) {
              closedAt = j;
              break;
            }
          }
          i = closedAt;
        }
      }
    }
    if (currentFile) {
      if (!inCodeBlock && !currentFile.hasCodeBlock) currentFile.isBinary = true;
      finalizeCurrentFile();
    }
    return results;
  }
  var HASH_COMMENT_EXACT = /* @__PURE__ */ new Set([
    "dockerfile",
    "makefile",
    "gnumakefile",
    "jenkinsfile",
    ".gitignore",
    ".dockerignore",
    ".env"
  ]);
  var HASH_COMMENT_LANGS = /* @__PURE__ */ new Set([
    "py",
    "pyi",
    "python",
    "sh",
    "bash",
    "zsh",
    "fish",
    "shell",
    "yaml",
    "yml",
    "rb",
    "ruby",
    "pl",
    "perl",
    "r",
    "toml",
    "ini",
    "conf",
    "cfg",
    "properties",
    "ps1",
    "powershell",
    "tf",
    "hcl",
    "dockerfile",
    "makefile"
  ]);
  var HTML_COMMENT_LANGS = /* @__PURE__ */ new Set(["html", "htm", "xml", "svg", "vue", "svelte", "md", "markdown"]);
  var DASH_COMMENT_LANGS = /* @__PURE__ */ new Set(["sql", "lua", "hs", "haskell", "elm"]);
  var BLOCK_COMMENT_LANGS = /* @__PURE__ */ new Set(["css", "scss", "less"]);
  function getCommentBlock(relativePath, language, commentText) {
    const baseName = (relativePath.split("/").pop() || "").toLowerCase();
    const dotIdx = baseName.lastIndexOf(".");
    const ext = dotIdx > 0 ? baseName.slice(dotIdx + 1) : "";
    const key = ext || (language || "").toLowerCase();
    if (HASH_COMMENT_EXACT.has(baseName) || baseName.startsWith("dockerfile.") || baseName.startsWith(".env.") || HASH_COMMENT_LANGS.has(key)) {
      return `# ==================== ${commentText} ====================`;
    }
    if (HTML_COMMENT_LANGS.has(key)) return `<!-- ==================== ${commentText} ==================== -->`;
    if (DASH_COMMENT_LANGS.has(key)) return `-- ==================== ${commentText} ====================`;
    if (BLOCK_COMMENT_LANGS.has(key)) return `/* ==================== ${commentText} ==================== */`;
    if (key === "bat" || key === "cmd") return `REM ==================== ${commentText} ====================`;
    return `// ==================== ${commentText} ====================`;
  }
  var CODE_SOURCE_EXTS = /* @__PURE__ */ new Set([
    "ts",
    "tsx",
    "js",
    "jsx",
    "mjs",
    "cjs",
    "py",
    "pyi",
    "java",
    "kt",
    "kts",
    "go",
    "rs",
    "c",
    "cc",
    "cpp",
    "cxx",
    "h",
    "hh",
    "hpp",
    "cs",
    "php",
    "rb",
    "swift",
    "scala",
    "dart",
    "vue",
    "svelte",
    "astro",
    "css",
    "scss",
    "sass",
    "less",
    "html",
    "htm",
    "md",
    "markdown",
    "sql"
  ]);
  function isSensitiveFile(relativePath) {
    const lower = relativePath.toLowerCase();
    const base = lower.split("/").pop() || "";
    if (/^\.env(\..+)?$/.test(base)) return !/\.(example|sample|template|dist)$/.test(base);
    if (/\.(pem|key|p12|pfx|jks|keystore|kdbx)$/.test(base)) return true;
    if (/^(id_rsa|id_ed25519|id_ecdsa|id_dsa|\.npmrc|\.pypirc|\.netrc|\.htpasswd)$/.test(base)) return true;
    if (/(secret|credential|private[_-]?key)/.test(base) && !/(\.example|\.sample|\.template|\.mock|\.test\.|\.spec\.)/.test(base)) {
      const dotIdx = base.lastIndexOf(".");
      const ext = dotIdx > 0 ? base.slice(dotIdx + 1) : "";
      if (!ext || !CODE_SOURCE_EXTS.has(ext)) return true;
    }
    return false;
  }
  function mergeParsedFiles(files) {
    const fileMap = /* @__PURE__ */ new Map();
    for (const file of files) {
      if (!file.relativePath) continue;
      const existing = fileMap.get(file.relativePath);
      if (!existing) {
        fileMap.set(file.relativePath, {
          language: file.language || "plaintext",
          snippets: [{ lineRange: file.lineRange, content: file.content }],
          isBinary: file.isBinary
        });
      } else {
        const isIncomingEmptyPlaceholder = file.isBinary && !file.content;
        const isExistingEmptyPlaceholder = existing.isBinary && existing.snippets.every((s) => !s.content);
        if (isIncomingEmptyPlaceholder && !isExistingEmptyPlaceholder) {
          continue;
        }
        if (isExistingEmptyPlaceholder && !isIncomingEmptyPlaceholder) {
          existing.snippets = [{ lineRange: file.lineRange, content: file.content }];
          existing.isBinary = false;
        } else {
          existing.snippets.push({ lineRange: file.lineRange, content: file.content });
          if (!file.isBinary) existing.isBinary = false;
        }
        if (existing.language === "plaintext" && file.language && file.language !== "plaintext") {
          existing.language = file.language;
        }
      }
    }
    const mergedList = [];
    for (const [relativePath, data] of fileMap.entries()) {
      if (data.isBinary && data.snippets.every((s) => !s.content)) {
        mergedList.push({
          relativePath,
          language: data.language,
          content: "",
          byteSize: 0,
          isBinary: true,
          isSensitive: isSensitiveFile(relativePath),
          snippetsCount: data.snippets.length,
          selected: true
        });
        continue;
      }
      let content = "";
      if (data.snippets.length === 1 && !data.snippets[0].lineRange) {
        content = data.snippets[0].content;
      } else {
        const sections = [];
        for (const snippet of data.snippets) {
          if (snippet.lineRange) {
            sections.push(
              `${getCommentBlock(relativePath, data.language, `BlockClip Snippet (${snippet.lineRange})`)}
${snippet.content}`
            );
          } else {
            sections.push(snippet.content);
          }
        }
        content = sections.join("\n\n");
      }
      mergedList.push({
        relativePath,
        language: data.language,
        content,
        byteSize: utf8ByteLength(content),
        isBinary: false,
        isSensitive: isSensitiveFile(relativePath),
        snippetsCount: data.snippets.length,
        selected: true
      });
    }
    const dirPrefixes = /* @__PURE__ */ new Set();
    const usedPaths = /* @__PURE__ */ new Set();
    for (const item of mergedList) {
      usedPaths.add(item.relativePath);
      const parts = item.relativePath.split("/");
      for (let i = 1; i < parts.length; i++) dirPrefixes.add(parts.slice(0, i).join("/"));
    }
    for (const item of mergedList) {
      if (dirPrefixes.has(item.relativePath)) {
        usedPaths.delete(item.relativePath);
        let candidate = `${item.relativePath}_file`;
        let seq = 2;
        while (dirPrefixes.has(candidate) || usedPaths.has(candidate)) {
          candidate = `${item.relativePath}_file_${seq++}`;
        }
        item.relativePath = candidate;
        usedPaths.add(candidate);
      }
    }
    mergedList.sort((a, b) => {
      const aParts = a.relativePath.split("/");
      const bParts = b.relativePath.split("/");
      const minLen = Math.min(aParts.length, bParts.length);
      for (let i = 0; i < minLen; i++) {
        const aIsDir = i < aParts.length - 1;
        const bIsDir = i < bParts.length - 1;
        if (aIsDir !== bIsDir) return aIsDir ? -1 : 1;
        const cmp = aParts[i].localeCompare(bParts[i], void 0, { numeric: true, sensitivity: "base" });
        if (cmp !== 0) return cmp;
      }
      return aParts.length - bParts.length;
    });
    return mergedList;
  }
  var lastStamp = "";
  var sameSecondSeq = 0;
  function inferSmartFilename(files, ext, customName = "") {
    const now = /* @__PURE__ */ new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const datePart = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
    const timePart = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const stamp = `${datePart}_${timePart}`;
    if (stamp === lastStamp) sameSecondSeq += 1;
    else {
      lastStamp = stamp;
      sameSecondSeq = 1;
    }
    const timeStem = `${timePart}${sameSecondSeq > 1 ? `_${sameSecondSeq}` : ""}`;
    const cleanedCustom = String(customName || "").trim().replace(/[\\/:*?"<>|]/g, "_").replace(/\.(zip|md|txt)$/i, "");
    if (cleanedCustom) return { name: `${cleanedCustom}.${ext}`, timeStem: "" };
    if (files.length > 0) {
      const topDirs = /* @__PURE__ */ new Set();
      let allInSubdir = true;
      for (const f of files) {
        const slashIdx = f.relativePath.indexOf("/");
        if (slashIdx === -1) {
          allInSubdir = false;
          break;
        }
        topDirs.add(f.relativePath.slice(0, slashIdx));
      }
      if (allInSubdir && topDirs.size === 1) {
        const rootName = Array.from(topDirs)[0].replace(/[^a-zA-Z0-9._\u4e00-\u9fa5-]/g, "_");
        if (rootName && rootName.length <= 40) return { name: `${rootName}_${timeStem}.${ext}`, timeStem };
      }
    }
    return { name: `blockclip_${datePart}_${timeStem}.${ext}`, timeStem };
  }

  // userscript/src/blockclip-to-zip/packer.js
  var ZIP_MAX_ENTRIES = 65535;
  var ZIP_MAX_UINT32 = 4294967295;
  var utf8Encoder = new TextEncoder();
  function encodeUtf8(str) {
    return utf8Encoder.encode(str || "");
  }
  function nextPaint() {
    if (typeof requestAnimationFrame === "function") {
      return new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        requestAnimationFrame(finish);
        setTimeout(finish, 32);
      });
    }
    return new Promise((resolve) => setTimeout(resolve, 0));
  }
  var CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
      table[i] = c >>> 0;
    }
    return table;
  })();
  function computeCrc32(bytes) {
    let crc = 4294967295;
    for (let i = 0; i < bytes.length; i++) crc = CRC32_TABLE[(crc ^ bytes[i]) & 255] ^ crc >>> 8;
    return (crc ^ 4294967295) >>> 0;
  }
  var deflateRawAvailable = typeof CompressionStream === "function" && typeof Response === "function";
  var deflateEverSucceeded = false;
  var deflateConsecutiveFailures = 0;
  async function tryDeflateRaw(bytes) {
    if (!deflateRawAvailable || bytes.length < 64) return null;
    let cs;
    try {
      cs = new CompressionStream("deflate-raw");
    } catch {
      deflateRawAvailable = false;
      return null;
    }
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(cs);
      const buf = await new Response(stream).arrayBuffer();
      const out = new Uint8Array(buf);
      deflateEverSucceeded = true;
      deflateConsecutiveFailures = 0;
      return out.length > 0 && out.length < bytes.length ? out : null;
    } catch {
      deflateConsecutiveFailures += 1;
      if (!deflateEverSucceeded && deflateConsecutiveFailures >= 3) deflateRawAvailable = false;
      return null;
    }
  }
  async function createNativeZipBlob(items, onProgress, shouldAbort, t = null) {
    const msg = (key, fallback, params) => typeof t === "function" ? t(key, params) : fallback;
    if (items.length > ZIP_MAX_ENTRIES) {
      throw new Error(
        msg(
          "errZipMaxEntries",
          `File count exceeds standard ZIP limit (${ZIP_MAX_ENTRIES}). Split into batches or switch to single .md mode.`,
          { max: ZIP_MAX_ENTRIES }
        )
      );
    }
    const now = /* @__PURE__ */ new Date();
    const dosTime = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1;
    const dosYear = Math.min(127, Math.max(0, now.getFullYear() - 1980));
    const dosDate = dosYear << 9 | now.getMonth() + 1 << 5 | now.getDate();
    const localChunks = [];
    const centralChunks = [];
    let offset = 0;
    let usedDeflate = false;
    const total = items.length || 1;
    let lastReportTs = 0;
    for (let idx = 0; idx < items.length; idx++) {
      if (shouldAbort?.()) return null;
      const item = items[idx];
      const nameBytes = encodeUtf8(item.relativePath);
      if (nameBytes.length > 65535) {
        throw new Error(
          msg("errZipPathTooLong", `File path exceeds ZIP specification limit: ${item.relativePath.slice(0, 60)}...`, {
            path: item.relativePath.slice(0, 60)
          })
        );
      }
      const rawBytes = encodeUtf8(item.isBinary && !item.content ? "" : item.content);
      const crc = computeCrc32(rawBytes);
      const uncompressedSize = rawBytes.length;
      const compressed = await tryDeflateRaw(rawBytes);
      if (shouldAbort?.()) return null;
      const method = compressed ? 8 : 0;
      const payloadBytes = compressed || rawBytes;
      const compressedSize = payloadBytes.length;
      if (compressed) usedDeflate = true;
      const nameLen = nameBytes.length;
      if (uncompressedSize > ZIP_MAX_UINT32 || compressedSize > ZIP_MAX_UINT32 || offset > ZIP_MAX_UINT32 || offset + 30 + nameLen + compressedSize > ZIP_MAX_UINT32) {
        throw new Error(msg("errZipMaxSize", "Archive size exceeds standard ZIP 4 GB limit."));
      }
      const localHdr = new Uint8Array(30);
      const lv = new DataView(localHdr.buffer);
      lv.setUint32(0, 67324752, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 2048, true);
      lv.setUint16(8, method, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, compressedSize, true);
      lv.setUint32(22, uncompressedSize, true);
      lv.setUint16(26, nameLen, true);
      lv.setUint16(28, 0, true);
      localChunks.push(localHdr, nameBytes, payloadBytes);
      const centralHdr = new Uint8Array(46);
      const cv = new DataView(centralHdr.buffer);
      cv.setUint32(0, 33639248, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 2048, true);
      cv.setUint16(10, method, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, compressedSize, true);
      cv.setUint32(24, uncompressedSize, true);
      cv.setUint16(28, nameLen, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      centralChunks.push(centralHdr, nameBytes);
      offset += 30 + nameLen + compressedSize;
      const nowTs = typeof performance !== "undefined" ? performance.now() : Date.now();
      if (idx === items.length - 1 || nowTs - lastReportTs >= 35) {
        lastReportTs = nowTs;
        if (typeof onProgress === "function") onProgress(Math.round((idx + 1) / total * 100), item.relativePath);
        if (idx < items.length - 1) await nextPaint();
      }
    }
    if (shouldAbort?.()) return null;
    let centralSize = 0;
    for (const chunk of centralChunks) centralSize += chunk.length;
    if (centralSize > ZIP_MAX_UINT32) {
      throw new Error(msg("errZipCentralDir", "ZIP central directory exceeds specification limit."));
    }
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 101010256, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, items.length, true);
    ev.setUint16(10, items.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);
    return {
      blob: new Blob([...localChunks, ...centralChunks, eocd], { type: "application/zip" }),
      engine: usedDeflate ? "Native DEFLATE" : "Native STORE"
    };
  }
  function buildDirectoryTreeText(items) {
    const root = /* @__PURE__ */ new Map();
    for (const item of items) {
      const parts = item.relativePath.split("/");
      let node = root;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const isFile = i === parts.length - 1;
        if (!node.has(part)) node.set(part, isFile ? null : /* @__PURE__ */ new Map());
        if (!isFile) {
          const next = node.get(part);
          if (next instanceof Map) node = next;
        }
      }
    }
    const lines = [];
    function walk(map, prefix) {
      const entries = Array.from(map.entries());
      entries.forEach(([name, child], idx) => {
        const isLast = idx === entries.length - 1;
        lines.push(`${prefix}${isLast ? "└── " : "├── "}${name}${child ? "/" : ""}`);
        if (child) walk(child, prefix + (isLast ? "    " : "│   "));
      });
    }
    walk(root, "");
    return lines.join("\n");
  }
  function buildBacktickFence(text) {
    const matches = text ? text.match(/`{3,}/g) : null;
    let fenceLen = 3;
    if (matches) {
      for (const m of matches) if (m.length >= fenceLen) fenceLen = m.length + 1;
    }
    return "`".repeat(fenceLen);
  }
  async function createSingleMarkdownBlob(items, onProgress, shouldAbort) {
    const treeText = buildDirectoryTreeText(items);
    const treeFence = buildBacktickFence(treeText);
    const parts = [
      "# BlockClip Project Bundle",
      "",
      `> Total Files: ${items.length}`,
      "",
      "## Directory Structure",
      `${treeFence}text`,
      treeText,
      treeFence,
      "",
      "## Files",
      ""
    ];
    const total = items.length || 1;
    let lastReportTs = 0;
    for (let idx = 0; idx < items.length; idx++) {
      if (shouldAbort?.()) return null;
      const item = items[idx];
      const pathBackticks = item.relativePath.match(/`+/g);
      let inlineTickLen = 1;
      if (pathBackticks) {
        for (const m of pathBackticks) if (m.length >= inlineTickLen) inlineTickLen = m.length + 1;
      }
      const inlineTicks = "`".repeat(inlineTickLen);
      const needsPad = item.relativePath.startsWith("`") || item.relativePath.endsWith("`");
      const wrappedPath = needsPad ? ` ${item.relativePath} ` : item.relativePath;
      parts.push(`### File: ${inlineTicks}${wrappedPath}${inlineTicks}`);
      if (item.isBinary && !item.content) {
        parts.push("_Binary file placeholder (empty)_", "");
      } else {
        const fence = buildBacktickFence(item.content);
        const lang = item.language && item.language !== "plaintext" ? item.language : "";
        parts.push(`${fence}${lang}`, item.content, fence, "");
      }
      const nowTs = typeof performance !== "undefined" ? performance.now() : Date.now();
      if (idx === items.length - 1 || nowTs - lastReportTs >= 35) {
        lastReportTs = nowTs;
        if (typeof onProgress === "function") onProgress(Math.round((idx + 1) / total * 100), item.relativePath);
        if (idx < items.length - 1) await nextPaint();
      }
    }
    if (shouldAbort?.()) return null;
    return new Blob([parts.join("\n")], { type: "text/markdown;charset=utf-8" });
  }
  async function buildArtifact(items, exportMode, customName, onProgress, shouldAbort, t = null) {
    if (exportMode === "single_md") {
      const { name: name2, timeStem: timeStem2 } = inferSmartFilename(items, "md", customName);
      const blob2 = await createSingleMarkdownBlob(items, onProgress, shouldAbort);
      if (!blob2) return null;
      const file2 = new File([blob2], name2, { type: "text/markdown" });
      return { blob: blob2, file: file2, name: name2, timeStem: timeStem2, mime: "text/markdown", engine: "Markdown" };
    }
    const { name, timeStem } = inferSmartFilename(items, "zip", customName);
    const zipRes = await createNativeZipBlob(items, onProgress, shouldAbort, t);
    if (!zipRes) return null;
    const { blob, engine } = zipRes;
    const file = new File([blob], name, { type: "application/zip" });
    return { blob, file, name, timeStem, mime: "application/zip", engine };
  }

  // userscript/src/shared/contrast.js
  var ZIP_THEMES = {
    gemini: {
      dark: {
        bg: "#181b22",
        bgAlpha: "rgba(24, 27, 34, 0.96)",
        surface: "#262b36",
        surfaceAlpha: "rgba(38, 43, 54, 0.92)",
        inputBg: "#0e1016",
        inputBgAlpha: "rgba(14, 16, 22, 0.88)",
        border: "rgba(255, 255, 255, 0.16)",
        borderStrong: "#6b7694",
        text: "#e6edf3",
        textDim: "#9aa5b4",
        primaryFill: "#2563eb",
        primaryHover: "#1d4ed8",
        primaryOnFill: "#ffffff",
        primaryFg: "#60a5fa",
        tabGradient: "linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)",
        tabShadow: "0 2px 10px rgba(37, 99, 235, 0.36)",
        barGradient: "linear-gradient(90deg, #2563eb, #60a5fa)",
        spinnerTrack: "rgba(96, 165, 250, 0.25)",
        tagBg: "#1c2b46",
        tagFg: "#93c5fd",
        tagBorder: "rgba(96, 165, 250, 0.42)",
        dockBg: "rgba(37, 99, 235, 0.26)",
        dockBgSolid: "#1d3156",
        dockHoverBg: "rgba(37, 99, 235, 0.38)",
        dockFg: "#dbeafe",
        dockBorder: "rgba(96, 165, 250, 0.62)",
        successBg: "#173832",
        successFg: "#34d399",
        successBorder: "rgba(52, 211, 153, 0.5)",
        errorFg: "#f87171",
        errorBorder: "rgba(248, 113, 113, 0.55)",
        warnBg: "#362d1b",
        warnBgAlpha: "rgba(245, 158, 11, 0.16)",
        warnBorder: "rgba(251, 191, 36, 0.48)",
        warnText: "#fbbf24",
        focusRingInner: "#181b22",
        focusRingOuter: "#93c5fd",
        shadow: "0 14px 38px rgba(0, 0, 0, 0.52), 0 2px 10px rgba(0, 0, 0, 0.28)",
        scrollThumb: "rgba(255, 255, 255, 0.24)"
      },
      light: {
        bg: "#ffffff",
        bgAlpha: "rgba(255, 255, 255, 0.98)",
        surface: "#f3f6fa",
        surfaceAlpha: "rgba(243, 246, 250, 0.96)",
        inputBg: "#f8fafc",
        inputBgAlpha: "rgba(248, 250, 252, 0.98)",
        border: "rgba(15, 23, 42, 0.18)",
        borderStrong: "#768096",
        text: "#0f172a",
        textDim: "#526074",
        primaryFill: "#2563eb",
        primaryHover: "#1d4ed8",
        primaryOnFill: "#ffffff",
        primaryFg: "#1d4ed8",
        tabGradient: "linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)",
        tabShadow: "0 2px 10px rgba(37, 99, 235, 0.32)",
        barGradient: "linear-gradient(90deg, #2563eb, #1d4ed8)",
        spinnerTrack: "rgba(37, 99, 235, 0.22)",
        tagBg: "#e0ecfe",
        tagFg: "#1d4ed8",
        tagBorder: "rgba(29, 78, 216, 0.36)",
        dockBg: "rgba(37, 99, 235, 0.12)",
        dockBgSolid: "#e6effd",
        dockHoverBg: "rgba(37, 99, 235, 0.22)",
        dockFg: "#1d4ed8",
        dockBorder: "rgba(29, 78, 216, 0.48)",
        successBg: "#def5ec",
        successFg: "#047857",
        successBorder: "rgba(4, 120, 87, 0.44)",
        errorFg: "#b91c1c",
        errorBorder: "rgba(185, 28, 28, 0.48)",
        warnBg: "#fef3c7",
        warnBgAlpha: "rgba(245, 158, 11, 0.16)",
        warnBorder: "rgba(180, 83, 9, 0.48)",
        warnText: "#92400e",
        focusRingInner: "#ffffff",
        focusRingOuter: "#1d4ed8",
        shadow: "0 14px 36px rgba(15, 23, 42, 0.18), 0 2px 10px rgba(15, 23, 42, 0.08)",
        scrollThumb: "rgba(15, 23, 42, 0.26)"
      }
    },
    chatgpt: {
      dark: {
        bg: "#181b22",
        bgAlpha: "rgba(24, 27, 34, 0.96)",
        surface: "#262b36",
        surfaceAlpha: "rgba(38, 43, 54, 0.92)",
        inputBg: "#0e1016",
        inputBgAlpha: "rgba(14, 16, 22, 0.88)",
        border: "rgba(255, 255, 255, 0.16)",
        borderStrong: "#6b7694",
        text: "#e6edf3",
        textDim: "#9aa5b4",
        primaryFill: "#0b7a5e",
        primaryHover: "#08634c",
        primaryOnFill: "#ffffff",
        primaryFg: "#34d399",
        tabGradient: "linear-gradient(180deg, #0b7a5e 0%, #08634c 100%)",
        tabShadow: "0 2px 10px rgba(11, 122, 94, 0.36)",
        barGradient: "linear-gradient(90deg, #0b7a5e, #34d399)",
        spinnerTrack: "rgba(52, 211, 153, 0.25)",
        tagBg: "#16352e",
        tagFg: "#34d399",
        tagBorder: "rgba(52, 211, 153, 0.42)",
        dockBg: "rgba(11, 122, 94, 0.28)",
        dockBgSolid: "#15362e",
        dockHoverBg: "rgba(11, 122, 94, 0.4)",
        dockFg: "#d1fae5",
        dockBorder: "rgba(52, 211, 153, 0.56)",
        successBg: "#173832",
        successFg: "#34d399",
        successBorder: "rgba(52, 211, 153, 0.5)",
        errorFg: "#f87171",
        errorBorder: "rgba(248, 113, 113, 0.55)",
        warnBg: "#362d1b",
        warnBgAlpha: "rgba(245, 158, 11, 0.16)",
        warnBorder: "rgba(251, 191, 36, 0.48)",
        warnText: "#fbbf24",
        focusRingInner: "#181b22",
        focusRingOuter: "#34d399",
        shadow: "0 14px 38px rgba(0, 0, 0, 0.52), 0 2px 10px rgba(0, 0, 0, 0.28)",
        scrollThumb: "rgba(255, 255, 255, 0.24)"
      },
      light: {
        bg: "#ffffff",
        bgAlpha: "rgba(255, 255, 255, 0.98)",
        surface: "#f3f6fa",
        surfaceAlpha: "rgba(243, 246, 250, 0.96)",
        inputBg: "#f8fafc",
        inputBgAlpha: "rgba(248, 250, 252, 0.98)",
        border: "rgba(15, 23, 42, 0.18)",
        borderStrong: "#768096",
        text: "#0f172a",
        textDim: "#526074",
        primaryFill: "#0b7a5e",
        primaryHover: "#08634c",
        primaryOnFill: "#ffffff",
        primaryFg: "#086b52",
        tabGradient: "linear-gradient(180deg, #0b7a5e 0%, #08634c 100%)",
        tabShadow: "0 2px 10px rgba(11, 122, 94, 0.32)",
        barGradient: "linear-gradient(90deg, #0b7a5e, #08634c)",
        spinnerTrack: "rgba(11, 122, 94, 0.22)",
        tagBg: "#d9f0eb",
        tagFg: "#086b52",
        tagBorder: "rgba(8, 107, 82, 0.38)",
        dockBg: "rgba(11, 122, 94, 0.12)",
        dockBgSolid: "#dff2ed",
        dockHoverBg: "rgba(11, 122, 94, 0.22)",
        dockFg: "#065f46",
        dockBorder: "rgba(8, 107, 82, 0.48)",
        successBg: "#d9f0eb",
        successFg: "#086b52",
        successBorder: "rgba(8, 107, 82, 0.44)",
        errorFg: "#b91c1c",
        errorBorder: "rgba(185, 28, 28, 0.48)",
        warnBg: "#fef3c7",
        warnBgAlpha: "rgba(245, 158, 11, 0.16)",
        warnBorder: "rgba(180, 83, 9, 0.48)",
        warnText: "#92400e",
        focusRingInner: "#ffffff",
        focusRingOuter: "#086b52",
        shadow: "0 14px 36px rgba(15, 23, 42, 0.18), 0 2px 10px rgba(15, 23, 42, 0.08)",
        scrollThumb: "rgba(15, 23, 42, 0.26)"
      }
    }
  };

  // userscript/src/blockclip-to-zip/styles.js
  function buildZipCss(themeKey = "gemini", panelWidthPx = 445) {
    const palette = ZIP_THEMES[themeKey] || ZIP_THEMES.gemini;
    const d = palette.dark;
    const l = palette.light;
    const a11yCss = buildA11yFocusCss({
      darkInner: d.focusRingInner,
      darkOuter: d.focusRingOuter,
      lightInner: l.focusRingInner,
      lightOuter: l.focusRingOuter
    });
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
  `;
  }

  // userscript/src/blockclip-to-zip/upload.js
  var UPLOADER_HINT_SEL = 'form[data-type="unified-composer"], form, main, [class*="upload" i], [data-testid*="upload" i], [data-testid*="composer" i]';
  var DEFAULT_ATTACHMENT_CHIP_SEL = [
    '[data-testid*="attachment" i]',
    '[data-testid*="file-tile" i]',
    '[data-testid*="composer-attachment" i]',
    "file-preview",
    "uploader-file-preview",
    '[class*="file-preview" i]',
    '[class*="attachment" i]'
  ].join(", ");
  var DEFAULT_REMOVE_BTN_SEL = [
    'button[aria-label*="Remove" i]',
    'button[aria-label*="Delete" i]',
    'button[aria-label*="移除"]',
    'button[aria-label*="删除"]',
    'button[data-testid*="remove" i]'
  ].join(", ");
  var DEFAULT_EDITABLE_EXCLUDE_SEL = '#prompt-textarea, textarea, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], rich-textarea';
  function createZipUploadEngine({
    rawWin,
    inlineBtnId,
    txtHelperHostId,
    txtHelperBtnId,
    postInjectCleanupMs = 1500,
    attachmentChipSel = DEFAULT_ATTACHMENT_CHIP_SEL,
    attachmentRemoveBtnSel = DEFAULT_REMOVE_BTN_SEL,
    actionAreaExcludeSel = "",
    nonAttachmentBtnSel = "",
    editableExcludeSel = DEFAULT_EDITABLE_EXCLUDE_SEL
  }) {
    let isDispatchingSynthetic = false;
    const activeDataTransfers = /* @__PURE__ */ new Set();
    const touchedFileInputs = /* @__PURE__ */ new Set();
    let cleanupTimer = null;
    function trackDT(dt) {
      if (dt) activeDataTransfers.add(dt);
      return dt;
    }
    function clearTrackedDataTransfers() {
      for (const dt of activeDataTransfers) {
        try {
          dt.items?.clear?.();
        } catch {
        }
        try {
          dt.clearData?.();
        } catch {
        }
      }
      activeDataTransfers.clear();
    }
    function clearSingleFileInputLocal(input) {
      if (!input || !input.isConnected) return;
      for (const [win, el] of [
        [rawWin, unwrap(input)],
        [window, input]
      ]) {
        try {
          setNativeInputValue(win, el, "");
          if (el.files && el.files.length > 0) setNativeInputFiles(win, el, new win.DataTransfer().files);
        } catch {
        }
      }
    }
    function cancelScheduledCleanup() {
      if (cleanupTimer) {
        clearTimeout(cleanupTimer);
        cleanupTimer = null;
      }
    }
    function clearAllResiduals() {
      cancelScheduledCleanup();
      clearTrackedDataTransfers();
      if (touchedFileInputs.size > 0) {
        for (const inp of touchedFileInputs) clearSingleFileInputLocal(inp);
        touchedFileInputs.clear();
      }
    }
    function scheduleCleanup(delayMs = postInjectCleanupMs) {
      cancelScheduledCleanup();
      cleanupTimer = setTimeout(clearAllResiduals, delayMs);
    }
    async function prepareBinaryPayload(file) {
      const needPageFile = rawWin !== window && Boolean(rawWin.File && rawWin.Uint8Array);
      if (!needPageFile) return { pageFile: file, rawFile: file, isPageSide: false };
      try {
        const srcBytes = new Uint8Array(await file.arrayBuffer());
        let pageBytes = null;
        if (typeof cloneInto === "function") {
          try {
            pageBytes = cloneInto(srcBytes, rawWin);
          } catch {
          }
        }
        if (!pageBytes) {
          pageBytes = new rawWin.Uint8Array(srcBytes.length);
          pageBytes.set(srcBytes);
        }
        const parts = new rawWin.Array();
        parts.push(pageBytes);
        const opts = new rawWin.Object();
        opts.type = file.type || "application/octet-stream";
        opts.lastModified = file.lastModified || Date.now();
        const pageFile = new rawWin.File(parts, file.name, opts);
        return { pageFile, rawFile: file, isPageSide: true };
      } catch {
        return { pageFile: file, rawFile: file, isPageSide: false };
      }
    }
    function buildDataTransfer(win, fileForWin) {
      const dt = trackDT(new win.DataTransfer());
      dt.items.add(fileForWin);
      return dt;
    }
    function dispatchPasteEvent(target, prepared) {
      if (!target) return false;
      const tryDispatch = (win, el, fileObj) => {
        const dt = buildDataTransfer(win, fileObj);
        const opts = new win.Object();
        opts.bubbles = true;
        opts.cancelable = true;
        opts.composed = true;
        opts.clipboardData = dt;
        const evt = new win.ClipboardEvent("paste", opts);
        if (!evt.clipboardData) {
          try {
            const desc = new win.Object();
            desc.value = dt;
            desc.configurable = true;
            win.Object.defineProperty(evt, "clipboardData", desc);
          } catch {
          }
        } else if (evt.clipboardData.files && evt.clipboardData.files.length === 0 && evt.clipboardData.items) {
          try {
            evt.clipboardData.items.add(fileObj);
            trackDT(evt.clipboardData);
          } catch {
          }
        }
        isDispatchingSynthetic = true;
        try {
          el.dispatchEvent(evt);
        } finally {
          isDispatchingSynthetic = false;
        }
        return true;
      };
      try {
        if (prepared.isPageSide) return tryDispatch(rawWin, unwrap(target), prepared.pageFile);
        return tryDispatch(window, target, prepared.rawFile);
      } catch {
        try {
          return tryDispatch(window, target, prepared.rawFile);
        } catch {
          return false;
        }
      }
    }
    function dispatchDropEvent(target, prepared) {
      if (!target) return false;
      const tryDispatch = (win, el, fileObj) => {
        const dt = buildDataTransfer(win, fileObj);
        for (const evType of ["dragenter", "dragover", "drop"]) {
          const opts = new win.Object();
          opts.bubbles = true;
          opts.cancelable = true;
          opts.composed = true;
          opts.dataTransfer = dt;
          const DragCtor = typeof win.DragEvent === "function" ? win.DragEvent : win.Event;
          const evt = new DragCtor(evType, opts);
          if (!evt.dataTransfer) {
            try {
              const desc = new win.Object();
              desc.value = dt;
              desc.configurable = true;
              win.Object.defineProperty(evt, "dataTransfer", desc);
            } catch {
            }
          }
          el.dispatchEvent(evt);
        }
        return true;
      };
      try {
        if (prepared.isPageSide) return tryDispatch(rawWin, unwrap(target), prepared.pageFile);
        return tryDispatch(window, target, prepared.rawFile);
      } catch {
        try {
          return tryDispatch(window, target, prepared.rawFile);
        } catch {
          return false;
        }
      }
    }
    function dispatchDragLeaveEvent(target) {
      if (!target) return;
      const tryLeave = (win, el) => {
        const opts = new win.Object();
        opts.bubbles = true;
        opts.cancelable = true;
        opts.composed = true;
        const DragCtor = typeof win.DragEvent === "function" ? win.DragEvent : win.Event;
        el.dispatchEvent(new DragCtor("dragleave", opts));
      };
      try {
        tryLeave(rawWin, unwrap(target));
        return;
      } catch {
      }
      try {
        tryLeave(window, target);
      } catch {
      }
    }
    function classifyFileInputAccept(input, file) {
      if (!input || !input.isConnected || input.disabled || input.webkitdirectory || input.hasAttribute("webkitdirectory")) {
        return -1;
      }
      const accept = (input.getAttribute("accept") || "").trim().toLowerCase();
      const isWildcard = !accept || accept === "*" || accept === "*/*";
      if (isWildcard) return input.multiple ? 1 : 2;
      const isZip = file.name.toLowerCase().endsWith(".zip") || file.type === "application/zip";
      const tokens = accept.split(",").map((s) => s.trim());
      for (const token of tokens) {
        if (token === "*" || token === "*/*") return input.multiple ? 1 : 2;
        if (isZip) {
          if (token === ".zip" || token === "application/zip" || token === "application/x-zip-compressed") return 0;
          if (token === "application/*") return 3;
        } else {
          if (token === ".md" || token === ".txt" || token === "text/markdown" || token === "text/plain") return 0;
          if (token === "text/*") return 3;
        }
      }
      return -1;
    }
    function findValidFileInputs(file, scope) {
      const seen = /* @__PURE__ */ new Set();
      const scopedEntries = [];
      if (scope?.isConnected) {
        let candidates = Array.from(scope.querySelectorAll('input[type="file"]'));
        if (candidates.length === 0) candidates = querySelectorAllDeep('input[type="file"]', scope);
        for (const el of candidates) {
          if (seen.has(el)) continue;
          const rank = classifyFileInputAccept(el, file);
          if (rank >= 0) {
            seen.add(el);
            scopedEntries.push({ el, rank });
          }
        }
      }
      if (scopedEntries.length > 0) {
        scopedEntries.sort((a, b) => a.rank - b.rank);
        return scopedEntries.map((item) => item.el);
      }
      const collectFallback = (candidates) => {
        const matched = [];
        for (const el of candidates) {
          if (seen.has(el)) continue;
          const rank = classifyFileInputAccept(el, file);
          if (rank < 0) continue;
          const inRelevantContainer = scope === document.body || Boolean(el.closest?.(UPLOADER_HINT_SEL)) || /upload|attach|file/i.test(`${el.name || ""} ${el.id || ""} ${el.getAttribute("aria-label") || ""}`);
          if (!inRelevantContainer) continue;
          seen.add(el);
          matched.push({ el, rank });
        }
        return matched;
      };
      let fallbackEntries = collectFallback(document.querySelectorAll('input[type="file"]'));
      if (fallbackEntries.length === 0) {
        fallbackEntries = collectFallback(querySelectorAllDeep('input[type="file"]', document, [], { remaining: 4e3 }));
      }
      fallbackEntries.sort((a, b) => a.rank - b.rank);
      return fallbackEntries.map((item) => item.el);
    }
    function dispatchNativeFileInput(inputEl, prepared) {
      if (!inputEl || !inputEl.isConnected) return false;
      touchedFileInputs.add(inputEl);
      const tryAssign = (win, el, fileObj) => {
        const dt = buildDataTransfer(win, fileObj);
        setNativeInputValue(win, el, "");
        setNativeInputFiles(win, el, dt.files);
        for (const evType of ["input", "change"]) {
          const opts = new win.Object();
          opts.bubbles = true;
          opts.composed = true;
          el.dispatchEvent(new win.Event(evType, opts));
        }
        return true;
      };
      try {
        if (prepared.isPageSide) return tryAssign(rawWin, unwrap(inputEl), prepared.pageFile);
        return tryAssign(window, inputEl, prepared.rawFile);
      } catch {
        try {
          return tryAssign(window, inputEl, prepared.rawFile);
        } catch {
          return false;
        }
      }
    }
    function buildFileAttrSelector(fileName, timeStem) {
      const parts = [];
      if (fileName) {
        const escName = escapeCssAttrValue(fileName).replace(/[\r\n\f]/g, " ");
        parts.push(`[title*="${escName}"]`, `[aria-label*="${escName}"]`);
      }
      if (timeStem && fileName && fileName.includes(timeStem)) {
        const escTime = escapeCssAttrValue(timeStem).replace(/[\r\n\f]/g, " ");
        parts.push(`[title*="${escTime}"]`, `[aria-label*="${escTime}"]`);
      }
      return parts.join(", ");
    }
    function isExcludedVerifyNode(node, hostEl, editor, txtHelperHost = null) {
      if (!node) return true;
      const el = node.nodeType === 1 ? node : node.parentElement;
      if (!el) return true;
      if (hostEl && (el === hostEl || hostEl.contains(el))) return true;
      const helperEl = txtHelperHost || document.getElementById(txtHelperHostId);
      if (helperEl && (el === helperEl || helperEl.contains(el))) return true;
      if (el.id === inlineBtnId || el.closest?.(`#${inlineBtnId}`)) return true;
      if (el.id === txtHelperBtnId || el.closest?.(`#${txtHelperBtnId}`)) return true;
      if (editor && (el === editor || editor.contains(el))) return true;
      if (editableExcludeSel && (el.matches?.(editableExcludeSel) || el.closest?.(editableExcludeSel))) return true;
      return false;
    }
    function countAttachmentSignals(scope, hostEl, editor, txtHelperHost = null) {
      const root = scope?.isConnected ? scope : document.body;
      if (!root?.querySelectorAll) return { chipCount: 0, removeBtnCount: 0 };
      let chipCount = 0;
      let removeBtnCount = 0;
      try {
        for (const el of root.querySelectorAll(attachmentChipSel)) {
          if (isExcludedVerifyNode(el, hostEl, editor, txtHelperHost)) continue;
          if (actionAreaExcludeSel && el.closest?.(actionAreaExcludeSel)) continue;
          chipCount += 1;
        }
      } catch {
      }
      try {
        for (const btn of root.querySelectorAll(attachmentRemoveBtnSel)) {
          if (isExcludedVerifyNode(btn, hostEl, editor, txtHelperHost)) continue;
          if (actionAreaExcludeSel && btn.closest?.(actionAreaExcludeSel)) continue;
          if (nonAttachmentBtnSel && btn.matches?.(nonAttachmentBtnSel)) continue;
          removeBtnCount += 1;
        }
      } catch {
      }
      return { chipCount, removeBtnCount };
    }
    function countNameHitsInScope(root, fileName, effectiveStem, hostEl, editor, txtHelperHost = null) {
      if (!root) return 0;
      const matchesText = (txt) => Boolean(txt && (fileName && txt.includes(fileName) || effectiveStem && txt.includes(effectiveStem)));
      let count = 0;
      try {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let cur = walker.nextNode();
        while (cur) {
          if (!isExcludedVerifyNode(cur, hostEl, editor, txtHelperHost)) {
            const val = cur.nodeValue || "";
            if (val && val.length <= 200 && matchesText(val)) count += 1;
          }
          cur = walker.nextNode();
        }
      } catch {
      }
      return count;
    }
    function countAttrMatchesInScope(root, attrSel, hostEl, editor, txtHelperHost = null) {
      if (!root?.querySelectorAll || !attrSel) return 0;
      let count = 0;
      try {
        for (const el of root.querySelectorAll(attrSel)) {
          if (!isExcludedVerifyNode(el, hostEl, editor, txtHelperHost)) count += 1;
        }
      } catch {
      }
      return count;
    }
    function createAttachmentWatcher(scope, fileName, timeStem, timeoutMs, hostEl, editor) {
      const effectiveStem = timeStem && fileName && fileName.includes(timeStem) ? timeStem : "";
      const observeRoot = scope?.isConnected ? scope : document.body;
      const txtHelperHost = document.getElementById(txtHelperHostId);
      const attrSel = buildFileAttrSelector(fileName, effectiveStem);
      const beforeCounts = countAttachmentSignals(observeRoot, hostEl, editor, txtHelperHost);
      const beforeAttrCount = countAttrMatchesInScope(observeRoot, attrSel, hostEl, editor, txtHelperHost);
      const beforeNameHits = countNameHitsInScope(observeRoot, fileName, effectiveStem, hostEl, editor, txtHelperHost);
      const nameExistedBefore = beforeNameHits > 0 || beforeAttrCount > 0;
      const baselineChips = /* @__PURE__ */ new WeakSet();
      const snapshotChips = (sel) => {
        if (!sel || !observeRoot?.querySelectorAll) return;
        try {
          for (const el of observeRoot.querySelectorAll(sel)) {
            if (!isExcludedVerifyNode(el, hostEl, editor, txtHelperHost)) baselineChips.add(el);
          }
        } catch {
        }
      };
      snapshotChips(attachmentChipSel);
      snapshotChips(attachmentRemoveBtnSel);
      snapshotChips(attrSel);
      let settled = false;
      let obs = null;
      let timer = null;
      let resolveFn = null;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        if (obs) {
          obs.disconnect();
          obs = null;
        }
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (resolveFn) resolveFn(ok);
      };
      const isInsideScope = (node) => Boolean(!scope || isNode(node) && scope.contains(node));
      const matchesText = (txt) => Boolean(txt && (fileName && txt.includes(fileName) || effectiveStem && txt.includes(effectiveStem)));
      const hasChipIncrease = () => {
        const after = countAttachmentSignals(observeRoot, hostEl, editor, txtHelperHost);
        return after.chipCount > beforeCounts.chipCount || after.removeBtnCount > beforeCounts.removeBtnCount;
      };
      const attrIncreased = () => Boolean(attrSel) && countAttrMatchesInScope(observeRoot, attrSel, hostEl, editor, txtHelperHost) > beforeAttrCount;
      let lastNameCheckAt = 0;
      const nameIncreased = (force = false) => {
        const now = performance.now();
        if (!force && now - lastNameCheckAt < 120) return false;
        lastNameCheckAt = now;
        return countNameHitsInScope(observeRoot, fileName, effectiveStem, hostEl, editor, txtHelperHost) > beforeNameHits;
      };
      const matchesAddedNode = (node) => {
        if (!node || !isInsideScope(node) || isExcludedVerifyNode(node, hostEl, editor, txtHelperHost)) return false;
        if (node.nodeType === 3) return !nameExistedBefore && matchesText(node.nodeValue);
        if (node.nodeType !== 1 || baselineChips.has(node)) return false;
        const title = node.getAttribute?.("title") || "";
        const label = node.getAttribute?.("aria-label") || "";
        if ((matchesText(title) || matchesText(label)) && (!nameExistedBefore || attrIncreased())) return true;
        if (attrSel) {
          try {
            if (node.matches?.(attrSel) && (!nameExistedBefore || attrIncreased())) return true;
            for (const child of node.querySelectorAll(attrSel)) {
              if (!isExcludedVerifyNode(child, hostEl, editor, txtHelperHost) && !baselineChips.has(child) && (!nameExistedBefore || attrIncreased())) {
                return true;
              }
            }
          } catch {
          }
        }
        if (!nameExistedBefore && node !== document.body && node.tagName !== "MAIN" && countNameHitsInScope(node, fileName, effectiveStem, hostEl, editor, txtHelperHost) > 0) {
          return true;
        }
        try {
          const maybeChip = node.matches?.(attachmentChipSel) || node.matches?.(attachmentRemoveBtnSel) || Boolean(node.querySelector?.(attachmentChipSel)) || Boolean(node.querySelector?.(attachmentRemoveBtnSel));
          if (maybeChip && hasChipIncrease()) return true;
        } catch {
        }
        return false;
      };
      const matchesMutatedTarget = (node) => {
        if (!node || !isInsideScope(node) || isExcludedVerifyNode(node, hostEl, editor, txtHelperHost)) return false;
        if (node.nodeType === 3) return !nameExistedBefore && matchesText(node.nodeValue);
        if (node.nodeType !== 1) return false;
        const title = node.getAttribute?.("title") || "";
        const label = node.getAttribute?.("aria-label") || "";
        if ((matchesText(title) || matchesText(label)) && (!nameExistedBefore || attrIncreased())) return true;
        return hasChipIncrease();
      };
      const promise = new Promise((resolve) => {
        resolveFn = resolve;
        obs = new MutationObserver((mutations) => {
          for (const m of mutations) {
            if (isExcludedVerifyNode(m.target, hostEl, editor, txtHelperHost)) continue;
            if (m.type === "characterData" || m.type === "attributes") {
              if (matchesMutatedTarget(m.target)) return finish(true);
            } else {
              for (const node of m.addedNodes) {
                if (matchesAddedNode(node)) return finish(true);
              }
            }
          }
          if (hasChipIncrease() || attrIncreased() || nameIncreased(false)) finish(true);
        });
        if (observeRoot) {
          obs.observe(observeRoot, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ["title", "aria-label", "data-testid"]
          });
        }
        timer = setTimeout(() => {
          finish(hasChipIncrease() || attrIncreased() || nameIncreased(true));
        }, timeoutMs);
      });
      return {
        promise,
        cancel: () => finish(false)
      };
    }
    return {
      isDispatchingSynthetic: () => isDispatchingSynthetic,
      clearAllResiduals,
      scheduleCleanup,
      prepareBinaryPayload,
      dispatchPasteEvent,
      dispatchDropEvent,
      dispatchDragLeaveEvent,
      findValidFileInputs,
      dispatchNativeFileInput,
      createAttachmentWatcher
    };
  }

  // userscript/src/blockclip-to-zip/core.js
  var LARGE_TEXT_THRESHOLD = 250 * 1024;
  var PASTE_VERIFY_TIMEOUT_MS = 1400;
  var POST_INJECT_CLEANUP_MS = 1500;
  var DRAG_THRESHOLD_PX = 5;
  var MISSING_EDITOR_GRACE_MS = 1500;
  function runBlockClipToZip(adapter) {
    if (window.top !== window.self) return;
    if (document.getElementById(adapter.hostId)) return;
    const IS_FIREFOX = /Firefox\//i.test(navigator.userAgent);
    const rawWin = typeof unsafeWindow !== "undefined" && unsafeWindow ? unsafeWindow : window;
    const validUploadModes = new Set(adapter.validUploadModes || ["auto", "paste", "input"]);
    const baseStrategies = adapter.baseStrategies || ["paste", "input"];
    const DEFAULT_PREFS = {
      exportMode: "zip",
      uploadMode: "auto",
      lastUploadStrategy: adapter.defaultStrategy || "paste",
      autoPackOnPaste: true,
      skipBinaryPlaceholders: true,
      autoCloseAfterInject: true,
      autoInterceptChatPaste: true,
      sideTabEdge: "right",
      sideTabPosPct: 54,
      lang: "auto"
    };
    function sanitizePrefs(raw) {
      const src = raw && typeof raw === "object" ? raw : {};
      const out = { ...DEFAULT_PREFS };
      if (src.exportMode === "zip" || src.exportMode === "single_md") out.exportMode = src.exportMode;
      if (validUploadModes.has(src.uploadMode)) out.uploadMode = src.uploadMode;
      if (baseStrategies.includes(src.lastUploadStrategy)) out.lastUploadStrategy = src.lastUploadStrategy;
      if (typeof src.autoPackOnPaste === "boolean") out.autoPackOnPaste = src.autoPackOnPaste;
      if (typeof src.skipBinaryPlaceholders === "boolean") out.skipBinaryPlaceholders = src.skipBinaryPlaceholders;
      if (typeof src.autoCloseAfterInject === "boolean") out.autoCloseAfterInject = src.autoCloseAfterInject;
      if (typeof src.autoInterceptChatPaste === "boolean") out.autoInterceptChatPaste = src.autoInterceptChatPaste;
      if (VALID_DOCK_EDGES.has(src.sideTabEdge)) out.sideTabEdge = src.sideTabEdge;
      out.sideTabPosPct = Number(clampNumber(src.sideTabPosPct, 5, 95, DEFAULT_PREFS.sideTabPosPct).toFixed(2));
      out.lang = normalizeLang(src.lang);
      return out;
    }
    function loadPrefs() {
      try {
        if (typeof GM_getValue === "function") {
          const stored = GM_getValue(adapter.storageKey, null);
          if (stored && typeof stored === "object") return sanitizePrefs(stored);
          if (typeof stored === "string") return sanitizePrefs(JSON.parse(stored));
        }
      } catch {
      }
      try {
        const raw = localStorage.getItem(adapter.storageKey);
        if (raw) return sanitizePrefs(JSON.parse(raw));
      } catch {
      }
      return { ...DEFAULT_PREFS };
    }
    function savePrefs(next) {
      try {
        if (typeof GM_setValue === "function") {
          GM_setValue(adapter.storageKey, next);
          return;
        }
      } catch {
      }
      try {
        localStorage.setItem(adapter.storageKey, JSON.stringify(next));
      } catch {
      }
    }
    const prefs = loadPrefs();
    const getLocale = () => detectLocale(prefs.lang);
    const t = createTranslator(ZIP_I18N, getLocale);
    const uploadEngine = createZipUploadEngine({
      rawWin,
      inlineBtnId: adapter.inlineBtnId,
      txtHelperHostId: adapter.txtHelperHostId,
      txtHelperBtnId: adapter.txtHelperBtnId,
      postInjectCleanupMs: POST_INJECT_CLEANUP_MS,
      attachmentChipSel: adapter.attachmentChipSel,
      attachmentRemoveBtnSel: adapter.attachmentRemoveBtnSel,
      actionAreaExcludeSel: adapter.actionAreaExcludeSel,
      nonAttachmentBtnSel: adapter.nonAttachmentBtnSel,
      editableExcludeSel: adapter.editableExcludeSel
    });
    function boot() {
      if (document.getElementById(adapter.hostId)) return;
      const hostEl = document.createElement("div");
      hostEl.id = adapter.hostId;
      (document.body || document.documentElement).appendChild(hostEl);
      const shadow = hostEl.attachShadow({ mode: "open" });
      injectShadowStyles(shadow, buildZipCss(adapter.themeKey, adapter.panelWidthPx || 445));
      const liveRegion = createLiveRegionManager(shadow);
      function syncTheme() {
        const nextTheme = isPageDark(adapter.themeExtraSelectors || ["main"]) ? "dark" : "light";
        if (hostEl.getAttribute("data-theme") !== nextTheme) hostEl.setAttribute("data-theme", nextTheme);
      }
      const themeWatcher = createThemeWatcher(syncTheme);
      function syncAutoInterceptAttr() {
        hostEl.dataset.bcAutoIntercept = prefs.autoInterceptChatPaste ? "1" : "0";
      }
      syncTheme();
      syncAutoInterceptAttr();
      let isOpen = false;
      let panelManuallyDragged = false;
      let autoCloseTimer = null;
      let rawTextMemory = null;
      let parsedFiles = [];
      let currentArtifact = null;
      let currentArtifactUrl = null;
      let customFileName = "";
      let outerBusy = false;
      let innerBusy = false;
      let busy = false;
      let repackToken = 0;
      let repackTimer = null;
      let hudHideTimer = null;
      let pastePillTimer = null;
      let pendingChatPasteText = "";
      let pendingChatPasteTarget = null;
      let pendingChatPasteCount = 0;
      let dockBtn = null;
      let missingEditorSince = 0;
      let lastDockKey = "";
      function revokeCurrentUrl() {
        if (currentArtifactUrl) {
          URL.revokeObjectURL(currentArtifactUrl);
          currentArtifactUrl = null;
        }
      }
      function positionPanel(marginPx = 14) {
        positionPanelNearDock(panelEl, {
          edge: prefs.sideTabEdge,
          pct: prefs.sideTabPosPct,
          manuallyDragged: panelManuallyDragged,
          marginPx,
          defaultWidth: adapter.panelWidthPx || 445,
          defaultHeight: 360
        });
      }
      const hudSpinner = safeEl("span", { className: "bc-spinner", "aria-hidden": "true" });
      const hudIcon = safeEl("span", { style: { display: "none", flexShrink: "0" }, "aria-hidden": "true" });
      const hudTitle = safeEl("span", { className: "bc-hud-title", textContent: t("hudPreparing") });
      const hudPct = safeEl("span", { className: "bc-hud-pct", textContent: "0%" });
      const hudSub = safeEl("div", { className: "bc-hud-sub", textContent: "" });
      const hudBarFill = safeEl("div", { className: "bc-bar-fill" });
      const hudBarTrack = safeEl("div", { className: "bc-bar-track" }, hudBarFill);
      const hudEl = safeEl(
        "div",
        { className: "bc-hud", role: "status", "aria-live": "polite", dataset: { state: "working" } },
        safeEl(
          "div",
          { className: "bc-hud-top" },
          safeEl("div", { className: "bc-hud-left" }, hudSpinner, hudIcon, hudTitle),
          hudPct
        ),
        hudBarTrack,
        hudSub
      );
      const inlineProgMsg = safeEl("span", { className: "bc-inline-progress-msg" });
      const inlineProgPct = safeEl("span", { className: "bc-inline-progress-pct" });
      const inlineProgFill = safeEl("div", { className: "bc-bar-fill" });
      const inlineProgBox = safeEl(
        "div",
        { className: "bc-inline-progress", role: "status", "aria-live": "polite" },
        safeEl("div", { className: "bc-inline-progress-head" }, inlineProgMsg, inlineProgPct),
        safeEl("div", { className: "bc-bar-track" }, inlineProgFill)
      );
      function showProgress(title, percent, subText = "") {
        clearTimeout(hudHideTimer);
        syncTheme();
        const clamped = Math.max(0, Math.min(100, Math.round(percent)));
        hudEl.dataset.state = "working";
        hudSpinner.style.display = "inline-block";
        hudIcon.style.display = "none";
        hudTitle.textContent = title;
        hudPct.textContent = `${clamped}%`;
        hudBarTrack.style.display = "block";
        hudBarFill.style.width = `${clamped}%`;
        hudSub.textContent = subText;
        hudSub.style.display = subText ? "block" : "none";
        hudEl.classList.add("show");
        inlineProgMsg.textContent = subText ? `${title} · ${subText}` : title;
        inlineProgPct.textContent = `${clamped}%`;
        inlineProgFill.style.width = `${clamped}%`;
        inlineProgBox.classList.add("show");
      }
      function showNotice(title, state = "info", subText = "", durationMs = 2400) {
        clearTimeout(hudHideTimer);
        syncTheme();
        hudEl.dataset.state = state;
        hudSpinner.style.display = "none";
        hudIcon.style.display = "inline";
        hudIcon.textContent = state === "success" ? "✅" : state === "error" ? "❌" : state === "warn" ? "⚠️" : "ℹ️";
        hudTitle.textContent = title;
        hudPct.textContent = "";
        hudBarTrack.style.display = "none";
        hudSub.textContent = subText;
        hudSub.style.display = subText ? "block" : "none";
        hudEl.classList.add("show");
        inlineProgBox.classList.remove("show");
        const combined = subText ? `${title}. ${subText}` : title;
        if (state === "error" || state === "warn") {
          liveRegion.announceAssertive(combined);
        } else {
          liveRegion.announcePolite(combined);
        }
        if (durationMs > 0) {
          hudHideTimer = setTimeout(() => {
            hudEl.classList.remove("show");
          }, durationMs);
        }
      }
      function hideProgressNow() {
        clearTimeout(hudHideTimer);
        hudEl.classList.remove("show");
        inlineProgBox.classList.remove("show");
      }
      const pastePillText = safeEl("span", {});
      const pastePillConvertBtn = safeEl(
        "button",
        {
          type: "button",
          className: "bc-pill-btn",
          onClick: async () => {
            const text = pendingChatPasteText;
            const target = pendingChatPasteTarget;
            hidePastePill();
            if (!text) return;
            if (busy) {
              showNotice(t("noticeBusy"), "warn", "", 1600);
              return;
            }
            setOuterBusy(true);
            try {
              setRawText(text);
              const artifact = await processRawText(text, false, true);
              if (!artifact) return;
              const sensitiveCount = countSelectedSensitiveFiles();
              if (sensitiveCount > 0) {
                pauseInstantInjectForSensitiveReview(sensitiveCount);
                return;
              }
              const ok = await performInjectArtifact(artifact);
              if (ok && target?.isConnected) {
                try {
                  if (target.tagName === "TEXTAREA" || target.tagName === "INPUT") {
                    if (target.value && target.value.length >= Math.min(text.length, 40)) {
                      setNativeTextValue(target, "");
                      dispatchInputEventSafe(target, "deleteContentBackward");
                    }
                  } else if (target.isContentEditable) {
                    const cur = target.textContent || "";
                    if (cur.length >= Math.min(text.length, 40)) {
                      target.textContent = "";
                      dispatchInputEventSafe(target, "deleteContentBackward");
                    }
                  }
                } catch {
                }
              }
            } finally {
              setOuterBusy(false);
            }
          }
        },
        t("pastePillBtn")
      );
      const pastePillCloseBtn = safeEl(
        "button",
        {
          type: "button",
          className: "bc-pill-close",
          "aria-label": t("pastePillCloseAria"),
          onClick: () => hidePastePill()
        },
        "✕"
      );
      const pastePillEl = safeEl(
        "div",
        { className: "bc-paste-pill", role: "status", "aria-live": "polite" },
        pastePillText,
        pastePillConvertBtn,
        pastePillCloseBtn
      );
      function hidePastePill() {
        clearTimeout(pastePillTimer);
        pastePillEl.classList.remove("show");
        pendingChatPasteText = "";
        pendingChatPasteTarget = null;
        pendingChatPasteCount = 0;
      }
      function showPastePill(rawText, estimatedFiles, targetEl) {
        clearTimeout(pastePillTimer);
        syncTheme();
        pendingChatPasteText = rawText;
        pendingChatPasteTarget = targetEl;
        pendingChatPasteCount = estimatedFiles;
        pastePillText.textContent = t("pastePillText", { count: estimatedFiles });
        pastePillEl.classList.add("show");
        liveRegion.announcePolite(pastePillText.textContent);
        pastePillTimer = setTimeout(hidePastePill, 9e3);
      }
      function methodDisplayName(method) {
        if (method === "paste") return t("methodPaste");
        if (method === "drop") return t("methodDrop");
        return t("methodInput");
      }
      async function injectAttachmentToPage(artifact) {
        const editor = adapter.findEditor();
        const scope = editor ? adapter.findUploadScope(editor) : document.body;
        const dropTarget = adapter.findDropTarget ? adapter.findDropTarget(editor, scope) : scope || editor;
        let plan;
        if (prefs.uploadMode === "auto") {
          const preferred = baseStrategies.includes(prefs.lastUploadStrategy) ? prefs.lastUploadStrategy : baseStrategies[0];
          plan = [preferred, ...baseStrategies.filter((m) => m !== preferred)];
        } else {
          plan = [prefs.uploadMode];
        }
        uploadEngine.clearAllResiduals();
        const prepared = await uploadEngine.prepareBinaryPayload(artifact.file);
        let lastReason = "";
        for (let i = 0; i < plan.length; i++) {
          const method = plan[i];
          const timeoutMs = i === 0 ? PASTE_VERIFY_TIMEOUT_MS : adapter.fallbackTimeoutMs || 650;
          showProgress(
            t("hudInjecting", { name: artifact.name }),
            70 + Math.round((i + 1) / (plan.length + 1) * 25),
            t("hudInjectSub", { mode: methodDisplayName(method) })
          );
          if (method === "paste") {
            if (!editor) {
              lastReason = t("noticeNoEditor");
              continue;
            }
            try {
              editor.focus({ preventScroll: true });
            } catch {
            }
            await nextFrame();
            const watcher = uploadEngine.createAttachmentWatcher(
              scope,
              artifact.name,
              artifact.timeStem,
              timeoutMs,
              hostEl,
              editor
            );
            const dispatched = uploadEngine.dispatchPasteEvent(editor, prepared);
            if (!dispatched) {
              watcher.cancel();
              continue;
            }
            const ok = await watcher.promise;
            if (ok) {
              prefs.lastUploadStrategy = "paste";
              savePrefs(prefs);
              uploadEngine.scheduleCleanup();
              return { ok: true, method: "paste" };
            }
          } else if (method === "input") {
            const inputs = uploadEngine.findValidFileInputs(artifact.file, scope);
            if (inputs.length === 0) {
              lastReason = t("noticeNoFileInput");
              continue;
            }
            for (const inp of inputs.slice(0, 3)) {
              const watcher = uploadEngine.createAttachmentWatcher(
                scope,
                artifact.name,
                artifact.timeStem,
                timeoutMs,
                hostEl,
                editor
              );
              const dispatched = uploadEngine.dispatchNativeFileInput(inp, prepared);
              if (!dispatched) {
                watcher.cancel();
                continue;
              }
              const ok = await watcher.promise;
              if (ok) {
                prefs.lastUploadStrategy = "input";
                savePrefs(prefs);
                uploadEngine.scheduleCleanup();
                return { ok: true, method: "input" };
              }
            }
          } else if (method === "drop") {
            const target = dropTarget || editor || document.body;
            const watcher = uploadEngine.createAttachmentWatcher(
              scope,
              artifact.name,
              artifact.timeStem,
              timeoutMs,
              hostEl,
              editor
            );
            const dispatched = uploadEngine.dispatchDropEvent(target, prepared);
            if (!dispatched) {
              watcher.cancel();
              continue;
            }
            const ok = await watcher.promise;
            uploadEngine.dispatchDragLeaveEvent(target);
            if (ok) {
              prefs.lastUploadStrategy = "drop";
              savePrefs(prefs);
              uploadEngine.scheduleCleanup();
              return { ok: true, method: "drop" };
            }
          }
        }
        uploadEngine.clearAllResiduals();
        return { ok: false, reason: lastReason };
      }
      const sideTabBtn = safeEl(
        "button",
        {
          type: "button",
          className: "bc-side-tab",
          title: t("sideTabTitle"),
          "aria-label": t("sideTabAria"),
          dataset: { edge: prefs.sideTabEdge },
          onClick: () => {
            const until = Number(sideTabBtn.dataset.bcSuppressUntil || 0);
            if (until && performance.now() < until) return;
            setPanelOpen(true, sideTabBtn);
          }
        },
        t("sideTabText")
      );
      const modeZipBtn = safeEl(
        "button",
        { type: "button", className: "bc-seg-btn", dataset: { mode: "zip" } },
        t("modeZip")
      );
      const modeMdBtn = safeEl(
        "button",
        { type: "button", className: "bc-seg-btn", dataset: { mode: "single_md" } },
        t("modeMd")
      );
      const exportSegEl = safeEl("div", { className: "bc-seg" }, modeZipBtn, modeMdBtn);
      const exportSegGroup = setupSegmentedGroup(exportSegEl, [modeZipBtn, modeMdBtn], t("exportGroupAria"));
      const deliveryModes = adapter.deliveryModes || [
        { id: "auto", labelKey: "deliveryAuto", tipKey: "deliveryAutoTip" },
        { id: "paste", labelKey: "deliveryPaste", tipKey: "deliveryPasteTip" },
        { id: "input", labelKey: "deliveryInput", tipKey: "deliveryInputTip" }
      ];
      const deliveryBtns = deliveryModes.map(
        (m) => safeEl(
          "button",
          {
            type: "button",
            className: "bc-seg-btn",
            dataset: { mode: m.id, labelKey: m.labelKey, tipKey: m.tipKey },
            title: t(m.tipKey),
            onClick: () => {
              if (outerBusy || prefs.uploadMode === m.id) return;
              prefs.uploadMode = m.id;
              if (m.id !== "auto") prefs.lastUploadStrategy = m.id;
              savePrefs(prefs);
              syncModeUI();
            }
          },
          t(m.labelKey)
        )
      );
      const deliverySegEl = safeEl("div", { className: "bc-seg" }, deliveryBtns);
      const deliverySegGroup = setupSegmentedGroup(deliverySegEl, deliveryBtns, t("deliveryGroupAria"));
      const deliveryLabelEl = safeEl("span", {}, t("deliveryLabel"));
      const langBtns = VALID_LANGS.map((code) => {
        const labelKey = code === "auto" ? "langAuto" : code === "en" ? "langEn" : "langZh";
        return safeEl(
          "button",
          {
            type: "button",
            className: "bc-seg-btn",
            dataset: { lang: code, labelKey },
            onClick: () => {
              if (prefs.lang === code) return;
              prefs.lang = code;
              savePrefs(prefs);
              applyLocaleUI();
            }
          },
          t(labelKey)
        );
      });
      const langSegEl = safeEl("div", { className: "bc-seg" }, langBtns);
      const langSegGroup = setupSegmentedGroup(langSegEl, langBtns, t("langGroupAria"));
      const langLabelEl = safeEl("span", {}, t("langLabel"));
      const placementBar = createPlacementBar({
        prefix: "bc",
        getEdge: () => prefs.sideTabEdge,
        getPct: () => prefs.sideTabPosPct,
        onSelectEdge: (edge) => {
          prefs.sideTabEdge = edge;
          panelManuallyDragged = false;
          applyDockTabPosition(sideTabBtn, prefs.sideTabEdge, prefs.sideTabPosPct);
          if (isOpen) positionPanel(14);
          savePrefs(prefs);
          placementBar.syncState();
          liveRegion.announcePolite(
            t("dockMovedAnnouncement", {
              edge: t(`edge${edge.charAt(0).toUpperCase() + edge.slice(1)}`),
              pct: Math.round(prefs.sideTabPosPct)
            })
          );
        },
        onStepPct: (delta) => {
          prefs.sideTabPosPct = Number(clampNumber(prefs.sideTabPosPct + delta, 5, 95, prefs.sideTabPosPct).toFixed(2));
          panelManuallyDragged = false;
          applyDockTabPosition(sideTabBtn, prefs.sideTabEdge, prefs.sideTabPosPct);
          if (isOpen) positionPanel(14);
          savePrefs(prefs);
          placementBar.syncState();
          liveRegion.announcePolite(
            t("dockMovedAnnouncement", {
              edge: t(`edge${prefs.sideTabEdge.charAt(0).toUpperCase() + prefs.sideTabEdge.slice(1)}`),
              pct: Math.round(prefs.sideTabPosPct)
            })
          );
        },
        onResetPanel: () => {
          panelManuallyDragged = false;
          positionPanel(14);
          liveRegion.announcePolite(t("panelResetAnnouncement"));
        },
        t
      });
      function syncInlineBtnLabel() {
        if (!dockBtn) return;
        dockBtn.textContent = prefs.exportMode === "zip" ? t("dockBtnZip") : t("dockBtnMd");
        dockBtn.title = t("dockBtnTitle");
      }
      function syncModeUI() {
        modeZipBtn.className = `bc-seg-btn${prefs.exportMode === "zip" ? " active" : ""}`;
        modeMdBtn.className = `bc-seg-btn${prefs.exportMode === "single_md" ? " active" : ""}`;
        exportSegGroup.syncPressed(prefs.exportMode);
        for (const btn of deliveryBtns) {
          btn.className = `bc-seg-btn${btn.dataset.mode === prefs.uploadMode ? " active" : ""}`;
        }
        deliverySegGroup.syncPressed(prefs.uploadMode);
        for (const btn of langBtns) {
          btn.className = `bc-seg-btn${btn.dataset.lang === prefs.lang ? " active" : ""}`;
        }
        langSegGroup.syncPressed(prefs.lang, (btn) => btn.dataset.lang);
        processBtn.textContent = prefs.exportMode === "zip" ? t("processBtnZip") : t("processBtnMd");
        downloadBtn.textContent = prefs.exportMode === "zip" ? t("downloadBtnZip") : t("downloadBtnMd");
        syncInlineBtnLabel();
        placementBar.syncState();
      }
      modeZipBtn.addEventListener("click", () => {
        if (outerBusy || prefs.exportMode === "zip") return;
        prefs.exportMode = "zip";
        savePrefs(prefs);
        syncModeUI();
        if (parsedFiles.length > 0) rebuildCurrentSelection(false);
      });
      modeMdBtn.addEventListener("click", () => {
        if (outerBusy || prefs.exportMode === "single_md") return;
        prefs.exportMode = "single_md";
        savePrefs(prefs);
        syncModeUI();
        if (parsedFiles.length > 0) rebuildCurrentSelection(false);
      });
      const instantClipboardBtn = safeEl(
        "button",
        {
          type: "button",
          className: "bc-quick-btn",
          title: t("instantClipBtnTitle"),
          onClick: () => runInstantFromClipboard()
        },
        t("instantClipBtn")
      );
      const settingLabelRefs = [];
      function makeSettingToggle(labelKey, prefKey, onChangeExtra) {
        const labelSpan = safeEl("span", {}, t(labelKey));
        settingLabelRefs.push({ el: labelSpan, key: labelKey });
        const checkbox = safeEl("input", {
          type: "checkbox",
          checked: Boolean(prefs[prefKey]),
          onChange: () => {
            prefs[prefKey] = checkbox.checked;
            savePrefs(prefs);
            if (onChangeExtra) onChangeExtra(checkbox.checked);
          }
        });
        return safeEl("label", { className: "bc-setting-row" }, labelSpan, checkbox);
      }
      const settingsEl = safeEl(
        "div",
        { id: "bc-settings-drawer", className: "bc-settings" },
        makeSettingToggle("settingAutoPack", "autoPackOnPaste"),
        makeSettingToggle("settingSkipBinary", "skipBinaryPlaceholders", (checked) => {
          if (outerBusy) return;
          if (parsedFiles.length > 0) {
            for (const f of parsedFiles) if (f.isBinary) f.selected = !checked;
            renderFileTree();
            scheduleRepack();
          }
        }),
        makeSettingToggle("settingAutoClose", "autoCloseAfterInject"),
        makeSettingToggle(
          IS_FIREFOX ? "settingAutoInterceptFx" : "settingAutoIntercept",
          "autoInterceptChatPaste",
          () => syncAutoInterceptAttr()
        ),
        safeEl("div", { className: "bc-delivery-row" }, deliveryLabelEl, deliverySegEl),
        safeEl("div", { className: "bc-delivery-row" }, langLabelEl, langSegEl),
        placementBar.containerEl
      );
      const settingsBtn = safeEl(
        "button",
        {
          type: "button",
          className: "bc-icon-btn",
          title: t("settingsBtnTitle"),
          "aria-label": t("settingsBtnAria"),
          "aria-expanded": "false",
          "aria-controls": "bc-settings-drawer",
          onClick: () => {
            const opened = settingsEl.classList.toggle("open");
            settingsBtn.setAttribute("aria-expanded", String(opened));
            requestAnimationFrame(() => positionPanel(14));
          }
        },
        "⚙️"
      );
      const clearBtn = safeEl(
        "button",
        {
          type: "button",
          className: "bc-icon-btn",
          title: t("clearBtnTitle"),
          "aria-label": t("clearBtnAria"),
          onClick: () => {
            if (outerBusy) return;
            rawTextMemory = null;
            textareaEl.value = "";
            largeBadgeEl.style.display = "none";
            resetArtifactState();
            showNotice(t("noticeCleared"), "info", "", 1400);
          }
        },
        "🗑️"
      );
      const closeBtn = safeEl(
        "button",
        {
          type: "button",
          className: "bc-icon-btn",
          title: t("closeBtnTitle"),
          "aria-label": t("closeBtnAria"),
          onClick: () => setPanelOpen(false)
        },
        "✕"
      );
      const largeTextLabel = safeEl("span", {});
      const largeClearBtn = safeEl(
        "button",
        {
          type: "button",
          className: "bc-alert-btn",
          onClick: () => {
            if (outerBusy) return;
            rawTextMemory = null;
            textareaEl.value = "";
            largeBadgeEl.style.display = "none";
            resetArtifactState();
          }
        },
        t("largeClearBtn")
      );
      const largeBadgeEl = safeEl("div", { className: "bc-large-badge" }, largeTextLabel, largeClearBtn);
      const inputLabelEl = safeEl("label", { htmlFor: "bc-markdown-input" }, t("inputLabel"));
      const textareaEl = safeEl("textarea", {
        id: "bc-markdown-input",
        className: "bc-textarea",
        "aria-label": t("textareaAria"),
        placeholder: t("textareaPlaceholder")
      });
      function setRawText(text) {
        if (text && text.length >= LARGE_TEXT_THRESHOLD) {
          rawTextMemory = text;
          textareaEl.value = "";
          largeTextLabel.textContent = t("largeBadgeText", {
            chars: text.length.toLocaleString(),
            size: formatBytes(text)
          });
          largeBadgeEl.style.display = "flex";
        } else {
          rawTextMemory = null;
          textareaEl.value = text || "";
          largeBadgeEl.style.display = "none";
        }
      }
      function getActiveRawText() {
        return rawTextMemory !== null ? rawTextMemory : textareaEl.value;
      }
      textareaEl.addEventListener("paste", (e) => {
        const pasted = e.clipboardData ? e.clipboardData.getData("text/plain") : "";
        if (!pasted) return;
        if (busy) {
          e.preventDefault();
          showNotice(t("noticeBusy"), "warn", "", 1600);
          return;
        }
        if (pasted.length >= LARGE_TEXT_THRESHOLD) {
          e.preventDefault();
          setRawText(pasted);
          if (prefs.autoPackOnPaste) processRawText(pasted, true);
          return;
        }
        if (rawTextMemory !== null) {
          e.preventDefault();
          setRawText(pasted);
          if (prefs.autoPackOnPaste && /^File:\s*.+/im.test(pasted)) processRawText(pasted, true);
          return;
        }
        largeBadgeEl.style.display = "none";
        if (prefs.autoPackOnPaste) {
          setTimeout(() => {
            const val = textareaEl.value;
            if (val && /^File:\s*.+/im.test(val)) processRawText(val, true);
          }, 0);
        }
      });
      textareaEl.addEventListener("input", () => {
        if (rawTextMemory !== null) {
          rawTextMemory = null;
          largeBadgeEl.style.display = "none";
        }
      });
      const pasteBtn = safeEl(
        "button",
        {
          type: "button",
          className: "bc-paste-btn",
          onClick: async () => {
            if (busy) {
              showNotice(t("noticeBusy"), "warn", "", 1600);
              return;
            }
            let clipText;
            try {
              clipText = await readClipboardActive();
            } catch {
              showNotice(
                IS_FIREFOX ? t("noticeClipDeniedFx") : t("noticeClipDenied"),
                "error",
                IS_FIREFOX ? t("noticeClipDeniedFxSub") : t("noticeClipDeniedSub"),
                3400
              );
              textareaEl.focus();
              return;
            }
            if (!clipText || !clipText.trim()) {
              showNotice(t("noticeClipEmpty"), "warn", "", 1800);
              return;
            }
            setRawText(clipText);
            if (prefs.autoPackOnPaste) await processRawText(clipText, true);
            else showNotice(t("noticeClipRead"), "info", "", 1600);
          }
        },
        t("pasteBtn")
      );
      const sensitiveAlertText = safeEl("span", {});
      const sensitiveExcludeBtn = safeEl(
        "button",
        {
          type: "button",
          className: "bc-alert-btn",
          onClick: () => {
            if (outerBusy) return;
            for (const f of parsedFiles) if (f.isSensitive) f.selected = false;
            renderFileTree();
            rebuildCurrentSelection(true);
          }
        },
        t("sensitiveExcludeBtn")
      );
      const sensitiveAlertEl = safeEl(
        "div",
        { className: "bc-alert", role: "alert", "aria-live": "assertive" },
        sensitiveAlertText,
        sensitiveExcludeBtn
      );
      const geminiLimitText = safeEl("span", {});
      const geminiSwitchMdBtn = safeEl(
        "button",
        {
          type: "button",
          className: "bc-alert-btn",
          onClick: () => {
            if (outerBusy) return;
            prefs.exportMode = "single_md";
            savePrefs(prefs);
            syncModeUI();
            rebuildCurrentSelection(true);
          }
        },
        t("geminiSwitchMdBtn")
      );
      const geminiLimitAlertEl = safeEl(
        "div",
        { className: "bc-alert", role: "status", "aria-live": "polite" },
        geminiLimitText,
        geminiSwitchMdBtn
      );
      const resultContainer = safeEl("div", { className: "bc-result-box" });
      const summaryTextEl = safeEl("span", { textContent: "" });
      const statBadgeEl = safeEl("span", { className: "bc-stat-badge", textContent: "0 B" });
      const nameInputEl = safeEl("input", {
        type: "text",
        className: "bc-name-input",
        value: "blockclip_files.zip",
        title: t("nameInputTitle"),
        "aria-label": t("nameInputAria")
      });
      function renameCurrentArtifact(rawName) {
        if (!currentArtifact) return;
        const cleaned = rawName.trim().replace(/[\\/:*?"<>|]/g, "_");
        if (!cleaned) {
          nameInputEl.value = currentArtifact.name;
          return;
        }
        const ext = prefs.exportMode === "single_md" ? "md" : "zip";
        const base = cleaned.replace(/\.(zip|md|txt)$/i, "");
        if (!base) {
          nameInputEl.value = currentArtifact.name;
          return;
        }
        const nextName = `${base}.${ext}`;
        customFileName = nextName;
        if (nextName === currentArtifact.name) {
          nameInputEl.value = nextName;
          return;
        }
        const nextFile = new File([currentArtifact.blob], nextName, { type: currentArtifact.mime });
        const nextTimeStem = currentArtifact.timeStem && nextName.includes(currentArtifact.timeStem) ? currentArtifact.timeStem : "";
        currentArtifact = { ...currentArtifact, name: nextName, timeStem: nextTimeStem, file: nextFile };
        nameInputEl.value = nextName;
        showNotice(t("noticeRenamed", { name: nextName }), "info", "", 1600);
      }
      nameInputEl.addEventListener("keydown", (e) => {
        if (e.isComposing || e.key === "Process") return;
        if (e.key === "Enter") {
          e.preventDefault();
          nameInputEl.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          if (currentArtifact) nameInputEl.value = currentArtifact.name;
          nameInputEl.blur();
        }
      });
      nameInputEl.addEventListener("change", () => renameCurrentArtifact(nameInputEl.value));
      const fileCardIcon = safeEl("div", { className: "bc-file-icon", "aria-hidden": "true" }, "📦");
      const fileCardDesc = safeEl("div", {
        className: "bc-file-desc",
        textContent: t("fileCardDesc")
      });
      const fileCard = safeEl(
        "div",
        { className: "bc-file-card" },
        fileCardIcon,
        safeEl("div", { className: "bc-file-info" }, nameInputEl, fileCardDesc)
      );
      function updateBusyUI() {
        busy = outerBusy || innerBusy;
        const artifactStale = repackTimer !== null;
        processBtn.disabled = busy;
        instantClipboardBtn.disabled = busy;
        injectBtn.disabled = busy || !currentArtifact || artifactStale;
        downloadBtn.disabled = busy || !currentArtifact || artifactStale;
        fileCard.classList.toggle("dimmed", !currentArtifact || artifactStale);
        modeZipBtn.disabled = outerBusy;
        modeMdBtn.disabled = outerBusy;
        clearBtn.disabled = outerBusy;
        largeClearBtn.disabled = outerBusy;
        pasteBtn.disabled = busy;
        sensitiveExcludeBtn.disabled = outerBusy;
        geminiSwitchMdBtn.disabled = outerBusy;
        treeListEl.querySelectorAll(".bc-tree-check").forEach((cb) => {
          cb.disabled = outerBusy;
        });
        if (dockBtn) dockBtn.classList.toggle("busy", busy);
      }
      function setOuterBusy(next) {
        outerBusy = Boolean(next);
        updateBusyUI();
      }
      async function performInjectArtifact(artifact) {
        if (!artifact) return false;
        const res = await injectAttachmentToPage(artifact);
        if (res.ok) {
          showNotice(
            t("noticeAttached", { name: artifact.name }),
            "success",
            t("noticeAttachedSub", { size: formatBytes(artifact.blob.size), mode: methodDisplayName(res.method) }),
            2400
          );
          if (prefs.autoCloseAfterInject && isOpen) {
            if (autoCloseTimer) clearTimeout(autoCloseTimer);
            autoCloseTimer = setTimeout(() => {
              autoCloseTimer = null;
              setPanelOpen(false, null, true);
              const editor = adapter.findEditor();
              if (editor) {
                try {
                  editor.focus({ preventScroll: true });
                } catch {
                }
              }
            }, 300);
          }
          return true;
        }
        showNotice(t("noticeAttachFailed"), "error", res.reason || t("noticeAttachFailedSub"), 3800);
        return false;
      }
      const injectBtn = safeEl(
        "button",
        {
          type: "button",
          className: "bc-btn-sub bc-btn-inject",
          title: t("injectBtnTitle"),
          onClick: async () => {
            if (!currentArtifact) return;
            if (busy) {
              showNotice(t("noticeBusy"), "warn", "", 1600);
              return;
            }
            setOuterBusy(true);
            try {
              await performInjectArtifact(currentArtifact);
            } finally {
              setOuterBusy(false);
            }
          }
        },
        t("injectBtn")
      );
      const downloadBtn = safeEl(
        "button",
        {
          type: "button",
          className: "bc-btn-sub",
          title: t("downloadBtnTitle"),
          onClick: () => {
            if (!currentArtifact || !currentArtifactUrl) return;
            const a = document.createElement("a");
            a.href = currentArtifactUrl;
            a.download = currentArtifact.name;
            a.rel = "noopener";
            a.style.display = "none";
            document.body.appendChild(a);
            a.click();
            setTimeout(() => {
              if (a.parentNode) a.parentNode.removeChild(a);
            }, 1500);
            showNotice(
              t("noticeDownloading", { name: currentArtifact.name }),
              "info",
              formatBytes(currentArtifact.blob.size),
              1800
            );
          }
        },
        t("downloadBtnZip")
      );
      const treeListEl = safeEl("div", { id: "bc-tree-list", className: "bc-tree-list" });
      const treeToggleTitle = safeEl("span", {}, t("treeToggleEmpty"));
      const treeToggleArrow = safeEl("span", { "aria-hidden": "true" }, "▼");
      const treeDisclosure = createDisclosureButton({
        className: "bc-tree-toggle",
        labelEl: treeToggleTitle,
        arrowEl: treeToggleArrow,
        controlsId: "bc-tree-list",
        initialExpanded: false,
        onToggle: (expanded) => {
          treeListEl.style.display = expanded ? "flex" : "none";
          treeToggleArrow.textContent = expanded ? "▲" : "▼";
          requestAnimationFrame(() => positionPanel(14));
        }
      });
      const treeToggleEl = treeDisclosure.button;
      function scheduleRepack(delay = 280) {
        clearTimeout(repackTimer);
        repackTimer = setTimeout(() => {
          repackTimer = null;
          if (!outerBusy) rebuildCurrentSelection(true);
          else updateBusyUI();
        }, delay);
        updateBusyUI();
      }
      function renderFileTree() {
        const frag = document.createDocumentFragment();
        let selectedCount = 0;
        let sensitiveSelectedCount = 0;
        for (const item of parsedFiles) {
          if (item.selected) {
            selectedCount++;
            if (item.isSensitive) sensitiveSelectedCount++;
          }
          const slashIdx = item.relativePath.lastIndexOf("/");
          const dirPart = slashIdx >= 0 ? item.relativePath.slice(0, slashIdx + 1) : "";
          const filePart = slashIdx >= 0 ? item.relativePath.slice(slashIdx + 1) : item.relativePath;
          const check = safeEl("input", {
            type: "checkbox",
            className: "bc-tree-check",
            checked: item.selected,
            disabled: outerBusy,
            onChange: () => {
              item.selected = check.checked;
              row.classList.toggle("dimmed", !item.selected);
              updateAlerts();
              scheduleRepack();
            }
          });
          const badges = [];
          if (item.isSensitive) {
            badges.push(safeEl("span", { className: "bc-tree-warn", title: t("treeWarnTitle") }, t("treeWarnBadge")));
          }
          badges.push(
            safeEl(
              "span",
              { className: "bc-tree-badge" },
              item.isBinary ? t("treeBinaryBadge") : item.snippetsCount > 1 ? t("treeSnippetsBadge", { count: item.snippetsCount, size: formatBytes(item.byteSize) }) : formatBytes(item.byteSize)
            )
          );
          const row = safeEl(
            "label",
            { className: `bc-tree-item${item.selected ? "" : " dimmed"}` },
            safeEl(
              "span",
              { className: "bc-tree-left", title: item.relativePath },
              check,
              safeEl(
                "span",
                { className: "bc-tree-path" },
                dirPart ? safeEl("span", { className: "bc-tree-dir" }, dirPart) : null,
                filePart
              )
            ),
            safeEl("span", { className: "bc-tree-badges" }, badges)
          );
          frag.appendChild(row);
        }
        while (treeListEl.firstChild) treeListEl.removeChild(treeListEl.firstChild);
        treeListEl.appendChild(frag);
        treeToggleTitle.textContent = t("treeToggleLabel", { selected: selectedCount, total: parsedFiles.length });
        updateAlerts(sensitiveSelectedCount, selectedCount);
      }
      function updateAlerts(sensitiveCountArg, selectedCountArg) {
        let sensitiveCount = sensitiveCountArg;
        let selectedCount = selectedCountArg;
        if (sensitiveCount === void 0 || selectedCount === void 0) {
          sensitiveCount = 0;
          selectedCount = 0;
          for (const f of parsedFiles) {
            if (f.selected) {
              selectedCount++;
              if (f.isSensitive) sensitiveCount++;
            }
          }
        }
        treeToggleTitle.textContent = parsedFiles.length > 0 ? t("treeToggleLabel", { selected: selectedCount, total: parsedFiles.length }) : t("treeToggleEmpty");
        if (parsedFiles.length > 0) {
          summaryTextEl.textContent = t("summaryDone", { count: parsedFiles.length, selected: selectedCount });
        }
        if (sensitiveCount > 0) {
          const msg = t("sensitiveAlert", { count: sensitiveCount });
          sensitiveAlertText.textContent = msg;
          sensitiveAlertEl.style.display = "flex";
        } else {
          sensitiveAlertEl.style.display = "none";
        }
        if (adapter.showGeminiLimitHint && prefs.exportMode === "zip" && selectedCount > 10) {
          geminiLimitText.textContent = t("geminiLimitAlert", { count: selectedCount });
          geminiLimitAlertEl.style.display = "flex";
        } else {
          geminiLimitAlertEl.style.display = "none";
        }
      }
      resultContainer.appendChild(safeEl("div", { className: "bc-summary-row" }, summaryTextEl, statBadgeEl));
      resultContainer.appendChild(sensitiveAlertEl);
      resultContainer.appendChild(geminiLimitAlertEl);
      resultContainer.appendChild(fileCard);
      resultContainer.appendChild(safeEl("div", { className: "bc-button-group" }, injectBtn, downloadBtn));
      resultContainer.appendChild(treeToggleEl);
      resultContainer.appendChild(treeListEl);
      function resetArtifactState() {
        clearTimeout(repackTimer);
        repackTimer = null;
        repackToken++;
        revokeCurrentUrl();
        parsedFiles = [];
        currentArtifact = null;
        customFileName = "";
        resultContainer.style.display = "none";
        sensitiveAlertEl.style.display = "none";
        geminiLimitAlertEl.style.display = "none";
        treeDisclosure.setExpanded(false);
        updateBusyUI();
      }
      function countSelectedSensitiveFiles() {
        let n = 0;
        for (const f of parsedFiles) if (f.selected && f.isSensitive) n++;
        return n;
      }
      function pauseInstantInjectForSensitiveReview(sensitiveCount) {
        setPanelOpen(true);
        treeDisclosure.setExpanded(true);
        showNotice(t("noticeSensitivePaused", { count: sensitiveCount }), "warn", t("noticeSensitivePausedSub"), 4600);
      }
      async function rebuildCurrentSelection(showSuccessNotice = true, keepBusyOuter = false) {
        if (!keepBusyOuter && outerBusy) return null;
        clearTimeout(repackTimer);
        repackTimer = null;
        const myToken = ++repackToken;
        const selectedItems = parsedFiles.filter((f) => f.selected);
        if (selectedItems.length === 0) {
          revokeCurrentUrl();
          currentArtifact = null;
          statBadgeEl.textContent = "0 B";
          updateBusyUI();
          showNotice(t("noticeNoneSelected"), "warn", "", 2200);
          return null;
        }
        innerBusy = true;
        updateBusyUI();
        try {
          const isMd = prefs.exportMode === "single_md";
          showProgress(
            isMd ? t("hudPackingMd", { count: selectedItems.length }) : t("hudPackingZip", { count: selectedItems.length }),
            20
          );
          const artifact = await buildArtifact(
            selectedItems,
            prefs.exportMode,
            customFileName,
            (pct, filePath) => {
              if (myToken !== repackToken) return;
              showProgress(
                isMd ? t("hudPackingMd", { count: selectedItems.length }) : t("hudPackingZip", { count: selectedItems.length }),
                20 + Math.round(pct * 0.72),
                filePath
              );
            },
            () => myToken !== repackToken,
            t
          );
          if (!artifact || myToken !== repackToken) return null;
          revokeCurrentUrl();
          currentArtifact = artifact;
          currentArtifactUrl = URL.createObjectURL(artifact.blob);
          fileCardIcon.textContent = isMd ? "📄" : "📦";
          nameInputEl.value = artifact.name;
          statBadgeEl.textContent = formatBytes(artifact.blob.size);
          summaryTextEl.textContent = t("summaryDone", { count: parsedFiles.length, selected: selectedItems.length });
          resultContainer.style.display = "flex";
          updateAlerts();
          if (showSuccessNotice) {
            showNotice(
              t("noticePackReady", { mode: isMd ? "Markdown" : "ZIP", count: selectedItems.length }),
              "success",
              t("noticePackReadySub", { size: formatBytes(artifact.blob.size), engine: artifact.engine }),
              2e3
            );
          } else {
            hideProgressNow();
          }
          requestAnimationFrame(() => positionPanel(14));
          return artifact;
        } catch (err) {
          if (myToken === repackToken) {
            showNotice(t("noticePackError"), "error", err?.message || String(err), 3800);
          }
          return null;
        } finally {
          if (myToken === repackToken) {
            innerBusy = false;
            updateBusyUI();
          }
        }
      }
      async function processRawText(rawText, showSuccessNotice = true, keepBusyOuter = false) {
        if (!rawText || !rawText.trim()) {
          showNotice(t("noticeNoValidFiles"), "warn", t("noticeNoValidFilesSub"), 2600);
          return null;
        }
        showProgress(t("hudParsing"), 8);
        await nextFrame();
        const rawParsed = parseBlockClipText(rawText);
        if (rawParsed.length === 0) {
          showNotice(t("noticeNoValidFiles"), "warn", t("noticeNoValidFilesSub"), 2800);
          return null;
        }
        showProgress(t("hudMerging", { count: rawParsed.length }), 16);
        const merged = mergeParsedFiles(rawParsed);
        if (prefs.skipBinaryPlaceholders) {
          for (const f of merged) {
            if (f.isBinary && !f.content) f.selected = false;
          }
        }
        parsedFiles = merged;
        customFileName = "";
        renderFileTree();
        resultContainer.style.display = "flex";
        return await rebuildCurrentSelection(showSuccessNotice, keepBusyOuter);
      }
      async function runInstantFromClipboard() {
        if (busy) {
          showNotice(t("noticeBusy"), "warn", "", 1600);
          return false;
        }
        setOuterBusy(true);
        try {
          let clipText;
          try {
            clipText = await readClipboardActive();
          } catch (err) {
            console.error("[BlockClip] Clipboard read failed:", err);
            showNotice(
              IS_FIREFOX ? t("noticeClipDeniedFx") : t("noticeClipDenied"),
              "error",
              IS_FIREFOX ? t("noticeClipDeniedFxSub") : t("noticeClipDeniedSub"),
              3800
            );
            return false;
          }
          if (!clipText || !clipText.trim()) {
            showNotice(t("noticeClipEmpty"), "warn", t("noticeClipEmptySub"), 2200);
            return false;
          }
          setRawText(clipText);
          const artifact = await processRawText(clipText, false, true);
          if (!artifact) return false;
          const sensitiveCount = countSelectedSensitiveFiles();
          if (sensitiveCount > 0) {
            pauseInstantInjectForSensitiveReview(sensitiveCount);
            return false;
          }
          return await performInjectArtifact(artifact);
        } catch (err) {
          console.error("[BlockClip] Instant clipboard attach failed:", err);
          showNotice(t("noticeInstantFail"), "error", err?.message || String(err), 3200);
          return false;
        } finally {
          setOuterBusy(false);
          syncModeUI();
        }
      }
      const processBtn = safeEl(
        "button",
        {
          type: "button",
          className: "bc-btn-primary",
          onClick: async () => await processRawText(getActiveRawText(), true)
        },
        t("processBtnZip")
      );
      const panelTitleEl = safeEl("span", { id: "bc-panel-title", className: "bc-title" }, `📦 ${t("panelTitle")}`);
      const panelHeaderEl = safeEl(
        "div",
        { className: "bc-header", title: t("panelHeaderTitle"), tabindex: "0" },
        safeEl(
          "div",
          { className: "bc-title-wrap" },
          safeEl("span", { className: "bc-drag-hint", "aria-hidden": "true" }, "⋮⋮"),
          panelTitleEl,
          safeEl("span", { className: "bc-tag" }, adapter.platformTag),
          safeEl("span", { className: "bc-version" }, adapter.versionLabel)
        ),
        safeEl("div", { className: "bc-actions" }, settingsBtn, clearBtn, closeBtn)
      );
      const footerHintEl = safeEl("div", { className: "bc-footer-hint" }, t("footerHint"));
      const panelEl = safeEl(
        "div",
        { className: "bc-panel hidden" },
        panelHeaderEl,
        safeEl(
          "div",
          { className: "bc-body" },
          settingsEl,
          safeEl("div", { className: "bc-toolbar" }, exportSegEl, instantClipboardBtn),
          safeEl(
            "div",
            {},
            safeEl("div", { className: "bc-input-header" }, inputLabelEl, pasteBtn),
            largeBadgeEl,
            textareaEl
          ),
          processBtn,
          inlineProgBox,
          resultContainer,
          footerHintEl
        )
      );
      const dialogCtrl = createDialogController({
        panelEl,
        fallbackTriggerEl: sideTabBtn,
        titleId: "bc-panel-title"
      });
      attachEdgeDockDrag(sideTabBtn, {
        thresholdPx: DRAG_THRESHOLD_PX,
        getPct: () => prefs.sideTabPosPct,
        onSnap: (nextEdge, nextPct) => {
          prefs.sideTabEdge = nextEdge;
          prefs.sideTabPosPct = nextPct;
          applyDockTabPosition(sideTabBtn, nextEdge, nextPct);
          savePrefs(prefs);
          placementBar.syncState();
        }
      });
      attachTabKeyboardNudge(sideTabBtn, {
        getState: () => ({ edge: prefs.sideTabEdge, pct: prefs.sideTabPosPct }),
        setState: (nextEdge, nextPct) => {
          prefs.sideTabEdge = nextEdge;
          prefs.sideTabPosPct = nextPct;
          applyDockTabPosition(sideTabBtn, nextEdge, nextPct);
          savePrefs(prefs);
          placementBar.syncState();
        },
        onAnnounce: (edge, pct) => {
          liveRegion.announcePolite(
            t("dockMovedAnnouncement", {
              edge: t(`edge${edge.charAt(0).toUpperCase() + edge.slice(1)}`),
              pct: Math.round(pct)
            })
          );
        }
      });
      attachPanelDrag(panelHeaderEl, panelEl, {
        ignoreSelector: "button, input, textarea, select, a, label",
        marginPx: 14,
        thresholdPx: DRAG_THRESHOLD_PX,
        onDragStart: () => {
          panelManuallyDragged = true;
        }
      });
      attachPanelKeyboardNudge(panelHeaderEl, panelEl, {
        marginPx: 14,
        onMoved: (x, y) => {
          panelManuallyDragged = true;
          liveRegion.announcePolite(t("panelMovedAnnouncement", { x, y }));
        }
      });
      for (const evType of ["paste", "keydown", "keyup", "keypress", "input"]) {
        panelEl.addEventListener(evType, (e) => {
          if (evType === "keydown") {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
              if (shadow.activeElement === nameInputEl) {
                e.stopPropagation();
                return;
              }
              e.preventDefault();
              e.stopPropagation();
              processRawText(getActiveRawText(), true);
              return;
            }
          }
          e.stopPropagation();
        });
      }
      function setPanelOpen(nextOpen, triggerEl = null, skipFocusRestore = false) {
        if (autoCloseTimer) {
          clearTimeout(autoCloseTimer);
          autoCloseTimer = null;
        }
        const wasOpen = isOpen;
        isOpen = Boolean(nextOpen);
        if (isOpen) {
          if (!wasOpen) dialogCtrl.recordTrigger(triggerEl);
          panelManuallyDragged = false;
          syncTheme();
          panelEl.classList.remove("hidden");
          sideTabBtn.classList.add("hidden");
          requestAnimationFrame(() => {
            positionPanel(14);
            textareaEl.focus({ preventScroll: true });
          });
        } else {
          panelEl.classList.add("hidden");
          sideTabBtn.classList.remove("hidden");
          requestAnimationFrame(() => {
            applyDockTabPosition(sideTabBtn, prefs.sideTabEdge, prefs.sideTabPosPct, 12);
            if (wasOpen) dialogCtrl.restoreFocus(skipFocusRestore);
          });
        }
      }
      function applyLocaleUI() {
        panelTitleEl.textContent = `📦 ${t("panelTitle")}`;
        panelHeaderEl.title = t("panelHeaderTitle");
        sideTabBtn.textContent = t("sideTabText");
        sideTabBtn.title = t("sideTabTitle");
        sideTabBtn.setAttribute("aria-label", t("sideTabAria"));
        settingsBtn.title = t("settingsBtnTitle");
        settingsBtn.setAttribute("aria-label", t("settingsBtnAria"));
        clearBtn.title = t("clearBtnTitle");
        clearBtn.setAttribute("aria-label", t("clearBtnAria"));
        closeBtn.title = t("closeBtnTitle");
        closeBtn.setAttribute("aria-label", t("closeBtnAria"));
        exportSegGroup.setAriaLabel(t("exportGroupAria"));
        modeZipBtn.textContent = t("modeZip");
        modeMdBtn.textContent = t("modeMd");
        deliveryLabelEl.textContent = t("deliveryLabel");
        deliverySegGroup.setAriaLabel(t("deliveryGroupAria"));
        for (const btn of deliveryBtns) {
          btn.textContent = t(btn.dataset.labelKey);
          btn.title = t(btn.dataset.tipKey);
        }
        langLabelEl.textContent = t("langLabel");
        langSegGroup.setAriaLabel(t("langGroupAria"));
        for (const btn of langBtns) {
          btn.textContent = t(btn.dataset.labelKey);
        }
        for (const ref of settingLabelRefs) {
          ref.el.textContent = t(ref.key);
        }
        instantClipboardBtn.textContent = t("instantClipBtn");
        instantClipboardBtn.title = t("instantClipBtnTitle");
        inputLabelEl.textContent = t("inputLabel");
        textareaEl.placeholder = t("textareaPlaceholder");
        textareaEl.setAttribute("aria-label", t("textareaAria"));
        pasteBtn.textContent = t("pasteBtn");
        largeClearBtn.textContent = t("largeClearBtn");
        if (rawTextMemory !== null) {
          largeTextLabel.textContent = t("largeBadgeText", {
            chars: rawTextMemory.length.toLocaleString(),
            size: formatBytes(rawTextMemory)
          });
        }
        injectBtn.textContent = t("injectBtn");
        injectBtn.title = t("injectBtnTitle");
        downloadBtn.title = t("downloadBtnTitle");
        nameInputEl.title = t("nameInputTitle");
        nameInputEl.setAttribute("aria-label", t("nameInputAria"));
        fileCardDesc.textContent = t("fileCardDesc");
        sensitiveExcludeBtn.textContent = t("sensitiveExcludeBtn");
        geminiSwitchMdBtn.textContent = t("geminiSwitchMdBtn");
        footerHintEl.textContent = t("footerHint");
        pastePillConvertBtn.textContent = t("pastePillBtn");
        pastePillCloseBtn.setAttribute("aria-label", t("pastePillCloseAria"));
        if (pendingChatPasteCount > 0) {
          pastePillText.textContent = t("pastePillText", { count: pendingChatPasteCount });
        }
        placementBar.updateLocale();
        syncModeUI();
        if (parsedFiles.length > 0) renderFileTree();
        else updateAlerts();
        requestAnimationFrame(() => syncComposerDock(true));
      }
      dockBtn = safeEl(
        "button",
        {
          id: adapter.inlineBtnId,
          type: "button",
          className: "bc-composer-dock-btn hidden",
          title: t("dockBtnTitle")
        },
        prefs.exportMode === "zip" ? t("dockBtnZip") : t("dockBtnMd")
      );
      dockBtn.addEventListener("pointerdown", (e) => e.preventDefault());
      dockBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        runInstantFromClipboard();
      });
      function setPublishedDockWidth(widthPx) {
        const next = String(Math.max(0, Math.round(widthPx)));
        if (hostEl.dataset.bcDockWidth === next) return;
        hostEl.dataset.bcDockWidth = next;
        dispatchDockSyncEvent(adapter.dockSyncEvent);
      }
      function hideDockBtn() {
        if (!dockBtn) return;
        if (!dockBtn.classList.contains("hidden")) dockBtn.classList.add("hidden");
        lastDockKey = "hidden";
        setPublishedDockWidth(0);
      }
      const boxWatcher = createComposerBoxWatcher(adapter.shellSelectors, () => scheduleDockSync());
      function syncComposerDock(forceNotify = false) {
        const mountParent = document.body || document.documentElement;
        if (hostEl && mountParent && !hostEl.isConnected) mountParent.appendChild(hostEl);
        if (!dockBtn) return "none";
        const editor = adapter.findEditor();
        const box = editor ? adapter.findComposerBox(editor) : null;
        if (!editor || !box) {
          boxWatcher.watch(null);
          const now = performance.now();
          if (!missingEditorSince) missingEditorSince = now;
          if (now - missingEditorSince >= MISSING_EDITOR_GRACE_MS) hideDockBtn();
          return "none";
        }
        missingEditorSince = 0;
        boxWatcher.watch(box);
        const rect = box.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          hideDockBtn();
          return "none";
        }
        const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
        const vh = window.innerHeight || document.documentElement.clientHeight || 800;
        const btnW = dockBtn.offsetWidth || Math.round(dockBtn.getBoundingClientRect().width) || 104;
        const btnH = dockBtn.offsetHeight || Math.round(dockBtn.getBoundingClientRect().height) || 26;
        const { x, y } = adapter.computeDockCoords({ box, rect, vw, vh, btnW, btnH });
        const key = `${x},${y},${btnW}`;
        if (dockBtn.classList.contains("hidden")) dockBtn.classList.remove("hidden");
        if (key !== lastDockKey) {
          dockBtn.style.transform = `translate3d(${x}px, ${y}px, 0)`;
          lastDockKey = key;
        }
        if (forceNotify) {
          hostEl.dataset.bcDockWidth = String(Math.round(btnW));
          dispatchDockSyncEvent(adapter.dockSyncEvent);
        } else {
          setPublishedDockWidth(btnW);
        }
        return "docked";
      }
      function isEventFromHost(e) {
        if (!hostEl) return false;
        if (e.target === hostEl || e.target === unwrap(hostEl)) return true;
        try {
          if (e.composedPath) {
            const path = e.composedPath();
            if (path.includes(hostEl) || path.includes(unwrap(hostEl))) return true;
          }
        } catch {
        }
        return isNode(e.target) && hostEl.contains(e.target);
      }
      window.addEventListener(
        "keydown",
        (e) => {
          if (e.repeat) return;
          if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === "KeyB" || e.key.toLowerCase() === "b")) {
            e.preventDefault();
            e.stopPropagation();
            setPanelOpen(!isOpen);
            return;
          }
          if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && (e.code === "KeyZ" || e.key.toLowerCase() === "z")) {
            e.preventDefault();
            e.stopPropagation();
            runInstantFromClipboard();
            return;
          }
          if (e.key === "Escape" && isOpen) {
            if (e.isComposing || e.key === "Process") return;
            if (shadow.activeElement === nameInputEl) return;
            e.preventDefault();
            e.stopPropagation();
            setPanelOpen(false);
          }
        },
        true
      );
      document.addEventListener(
        "paste",
        (e) => {
          if (uploadEngine.isDispatchingSynthetic() || !e.isTrusted) return;
          if (isEventFromHost(e)) return;
          const editor = adapter.findEditor();
          if (!editor) return;
          const target = e.target;
          if (!isNode(target) || target !== editor && !editor.contains(target)) return;
          const cd = e.clipboardData;
          if (!cd) return;
          if (cd.files && cd.files.length > 0) return;
          const text = cd.getData("text/plain");
          if (!text) return;
          const est = estimateBlockClipForChat(text);
          if (!est.match) return;
          if (prefs.autoInterceptChatPaste) {
            e.preventDefault();
            e.stopImmediatePropagation();
            if (busy) {
              showNotice(t("noticeBusy"), "warn", "", 1600);
              return;
            }
            setOuterBusy(true);
            (async () => {
              try {
                setRawText(text);
                const artifact = await processRawText(text, false, true);
                if (!artifact) return;
                const sensitiveCount = countSelectedSensitiveFiles();
                if (sensitiveCount > 0) {
                  pauseInstantInjectForSensitiveReview(sensitiveCount);
                  return;
                }
                await performInjectArtifact(artifact);
              } finally {
                setOuterBusy(false);
              }
            })();
          } else {
            showPastePill(text, est.estimatedFiles, editor);
          }
        },
        true
      );
      shadow.appendChild(dockBtn);
      shadow.appendChild(sideTabBtn);
      shadow.appendChild(panelEl);
      shadow.appendChild(hudEl);
      shadow.appendChild(pastePillEl);
      applyLocaleUI();
      applyDockTabPosition(sideTabBtn, prefs.sideTabEdge, prefs.sideTabPosPct, 12);
      updateBusyUI();
      let dockSyncRafId = 0;
      function scheduleDockSync() {
        if (dockSyncRafId || document.hidden) return;
        dockSyncRafId = requestAnimationFrame(() => {
          dockSyncRafId = 0;
          syncComposerDock();
        });
      }
      let domObs = null;
      let domObsStopTimer = 0;
      function stopDomWatch() {
        if (domObsStopTimer) {
          clearTimeout(domObsStopTimer);
          domObsStopTimer = 0;
        }
        if (domObs) domObs.disconnect();
      }
      function startDomWatch(windowMs = 6e3) {
        if (document.hidden) return;
        if (!domObs) domObs = new MutationObserver(() => scheduleDockSync());
        try {
          domObs.observe(document.body || document.documentElement, { childList: true, subtree: true });
        } catch {
        }
        if (domObsStopTimer) clearTimeout(domObsStopTimer);
        domObsStopTimer = setTimeout(stopDomWatch, windowMs);
      }
      let lastHref = location.href;
      const checkNavAndDock = () => {
        if (location.href !== lastHref) {
          lastHref = location.href;
          startDomWatch(8e3);
        }
        scheduleDockSync();
      };
      window.addEventListener("resize", () => {
        requestAnimationFrame(() => {
          applyDockTabPosition(sideTabBtn, prefs.sideTabEdge, prefs.sideTabPosPct, 12);
          if (isOpen) positionPanel(14);
          scheduleDockSync();
        });
      });
      window.addEventListener("scroll", scheduleDockSync, true);
      window.addEventListener("focusin", scheduleDockSync, true);
      window.addEventListener("popstate", checkNavAndDock);
      window.addEventListener("hashchange", checkNavAndDock);
      document.addEventListener(
        "click",
        (e) => {
          if (isEventFromHost(e)) return;
          startDomWatch(3500);
          scheduleDockSync();
        },
        true
      );
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
          stopDomWatch();
          themeWatcher.stop();
        } else {
          themeWatcher.start();
          syncTheme();
          startDomWatch(4e3);
          scheduleDockSync();
        }
      });
      window.addEventListener(adapter.dockSyncEvent, () => scheduleDockSync());
      themeWatcher.start();
      startDomWatch(8e3);
      syncComposerDock(true);
      setTimeout(() => syncComposerDock(true), 600);
      setTimeout(() => syncComposerDock(true), 1800);
    }
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", boot, { once: true });
    } else {
      boot();
    }
  }

  // userscript/src/entries/blockclip-to-zip.js
  runBlockClipToZip(createGeminiZipAdapter());
})();
