// ==UserScript==
// @name         Paste as File Helper for Gemini & AI Studio (Pro)
// @name:zh-CN   剪贴板/长文本转文件粘贴助手 (Gemini & AI Studio 全浏览器丝滑终极版 Pro)
// @namespace    https://serdarvural.dev/userscripts
// @version      8.3.12
// @description  Pure native DOM (100% TrustedHTML CSP compatible): converts clipboard or long text into file attachments on Gemini & AI Studio with Shadow DOM composer-docked upload, 4-edge floating panel, long-paste interception, dual-script coordination with BlockClip, bilingual EN/ZH UI, and WCAG 2.2 AA accessibility.
// @description:zh-CN  全原生 DOM 构建(100% 兼容 TrustedHTML CSP)：融合【Shadow DOM 对话框外框磁吸秒传】+【四边半隐藏悬浮面板】+【原生超长粘贴自动转附件】+【与 BlockClip 双脚本并排防卡顿协同】+【中英双语与无障碍支持】，支持粘贴模式(零遮罩闪烁)/拖拽模式/自动兜底切换。
// @author       Serdar Vural / 六月的雨
// @license      MIT
// @icon         data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A//www.w3.org/2000/svg%27%20viewBox%3D%270%200%2024%2024%27%3E%3Crect%20width%3D%2724%27%20height%3D%2724%27%20rx%3D%275%27%20fill%3D%27%231e8e3e%27/%3E%3Cpath%20d%3D%27M8%205.5h5.2L17%209.3V18a1.2%201.2%200%200%201-1.2%201.2H8A1.2%201.2%200%200%201%206.8%2018V6.7A1.2%201.2%200%200%201%208%205.5z%27%20fill%3D%27%23fff%27/%3E%3Cpath%20d%3D%27M9.2%2012h5.4M9.2%2014.4h5.4M9.2%2016.8h3.2%27%20stroke%3D%27%231e8e3e%27%20stroke-width%3D%271.2%27%20stroke-linecap%3D%27round%27/%3E%3C/svg%3E
// @match        *://gemini.google.com/*
// @match        *://aistudio.google.com/*
// @match        *://ai.dev/*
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
  function clampPct(val, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Number(Math.min(95, Math.max(5, n)).toFixed(2));
  }
  function migrateLegacyBtnTop(rawTop, fallback) {
    if (typeof rawTop === "number" && Number.isFinite(rawTop)) {
      const vh = window.innerHeight || document.documentElement.clientHeight || 800;
      return clampPct(rawTop / vh * 100, fallback);
    }
    if (typeof rawTop !== "string") return fallback;
    const s = rawTop.trim();
    if (s.endsWith("%")) return clampPct(parseFloat(s), fallback);
    if (s.endsWith("px")) {
      const vh = window.innerHeight || document.documentElement.clientHeight || 800;
      return clampPct(parseFloat(s) / vh * 100, fallback);
    }
    return fallback;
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
    const h2 = panelEl.offsetHeight || rect.height || defaultHeight;
    let left;
    let top;
    if (manuallyDragged && panelEl.style.left && panelEl.style.top) {
      left = parseFloat(panelEl.style.left);
      top = parseFloat(panelEl.style.top);
      if (!Number.isFinite(left)) left = vw - w - marginPx;
      if (!Number.isFinite(top)) top = (vh - h2) / 2;
    } else if (edge === "left") {
      left = marginPx;
      top = pct / 100 * vh - h2 / 2;
    } else if (edge === "right") {
      left = vw - w - marginPx;
      top = pct / 100 * vh - h2 / 2;
    } else if (edge === "top") {
      left = pct / 100 * vw - w / 2;
      top = marginPx;
    } else {
      left = pct / 100 * vw - w / 2;
      top = vh - h2 - marginPx;
    }
    const clampedLeft = Math.min(Math.max(marginPx, left), Math.max(marginPx, vw - w - marginPx));
    const clampedTop = Math.min(Math.max(marginPx, top), Math.max(marginPx, vh - h2 - marginPx));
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
      const h2 = targetEl.offsetHeight || targetEl.getBoundingClientRect().height;
      const nextLeft = Math.min(Math.max(marginPx, startLeft + dx), Math.max(marginPx, vw - w - marginPx));
      const nextTop = Math.min(Math.max(marginPx, startTop + dy), Math.max(marginPx, vh - h2 - marginPx));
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
  function isBlockClipAutoInterceptActive(blockClipHostId) {
    const bcHost = document.getElementById(blockClipHostId);
    if (!bcHost) return false;
    return bcHost.dataset.bcAutoIntercept === "1";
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
  function h(tag, props = {}, children = []) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === void 0 || v === null) continue;
      if (k === "style" && typeof v === "object") {
        Object.assign(el.style, v);
      } else if (k === "text" || k === "textContent") {
        el.textContent = v;
      } else if (k === "className") {
        el.className = v;
      } else if (k === "dataset" && typeof v === "object") {
        for (const [dk, dv] of Object.entries(v)) el.dataset[dk] = dv;
      } else if (k.startsWith("on") && typeof v === "function") {
        el.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k in el && !k.startsWith("aria-") && !k.startsWith("data-")) {
        el[k] = v;
      } else {
        el.setAttribute(k, String(v));
      }
    }
    for (const child of Array.isArray(children) ? children : [children]) {
      if (child === null || child === void 0 || child === false) continue;
      el.appendChild(isNode(child) ? child : document.createTextNode(String(child)));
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

  // userscript/src/adapters/gemini-paste.js
  var GEMINI_PASTE_PREVIEW_SEL = [
    "uploader-file-preview",
    "file-preview",
    '[data-test-id*="file-preview"]',
    '[data-test-id*="attachment"]',
    "ms-prompt-media",
    "ms-file-chip",
    "ms-media-chip",
    "ms-chunk-media"
  ].join(", ");
  var GEMINI_PASTE_PROGRESS_SEL = '[role="progressbar"], mat-progress-bar, mat-progress-spinner, mat-spinner';
  function createGeminiPasteAdapter() {
    return {
      hostId: "gemini-txt-helper-host",
      buttonId: "gemini-paste-as-file-btn",
      blockClipHostId: "blockclip-to-zip-root",
      blockClipBtnId: "blockclip-paste-as-zip-btn",
      storageKey: "gemini_aistudio_txt_helper_config_v8",
      dockSyncEvent: "blockclip-gemini-dock-sync",
      themeKey: "gemini",
      themeExtraSelectors: ["main", "chat-app", "ms-app"],
      versionLabel: "v8.3.12",
      dockLabelKey: "dockLabelGemini",
      panelTitleKey: "panelTitleGemini",
      noEditorKey: "noEditorGemini",
      modes: ["paste", "drop", "auto"],
      baseStrategies: ["paste", "drop"],
      defaultLastStrategy: "paste",
      primaryTimeoutMs: 1300,
      fallbackTimeoutMs: 650,
      watchUploadIdle: false,
      shellSelectors: 'main, chat-app, ms-app, [data-testid="vega-shell"], .chunk-editor-main',
      previewSel: GEMINI_PASTE_PREVIEW_SEL,
      progressSel: GEMINI_PASTE_PROGRESS_SEL,
      modeMeta: [
        { id: "paste", labelKey: "modePaste", tipKey: "modePasteTip" },
        { id: "drop", labelKey: "modeDrop", tipKey: "modeDropTip" },
        { id: "auto", labelKey: "modeAuto", tipKey: "modeAutoTip" }
      ],
      findEditor: findGeminiEditor,
      findComposerBox: findGeminiComposerBox,
      findUploadScope: findGeminiUploadScope,
      findDropTarget: findGeminiDropTarget,
      computeDockCoords: ({ box, rect, vw, vh, btnW, btnH, bcWidth }) => computeGeminiDockCoords({
        box,
        rect,
        vw,
        vh,
        btnW,
        btnH,
        leftOffset: bcWidth > 0 ? bcWidth + 6 : 0
      })
    };
  }

  // userscript/src/shared/files.js
  function countLinesFast(str) {
    if (!str) return 0;
    let lines = 1;
    let pos = -1;
    while (true) {
      pos = str.indexOf("\n", pos + 1);
      if (pos === -1) break;
      lines++;
    }
    return lines;
  }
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
  function clearSingleFileInput(input, getPageWin = () => window) {
    if (!input) return;
    try {
      const pageWin = getPageWin();
      const raw = unwrap(input);
      try {
        const emptyDt = new pageWin.DataTransfer();
        setNativeInputFiles(pageWin, raw, emptyDt.files);
      } catch {
      }
      setNativeInputValue(pageWin, raw, "");
    } catch {
    }
  }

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
      const h2 = panelEl.offsetHeight || rect.height || 360;
      let left = rect.left;
      let top = rect.top;
      if (key === "ArrowLeft") left -= delta;
      else if (key === "ArrowRight") left += delta;
      else if (key === "ArrowUp") top -= delta;
      else if (key === "ArrowDown") top += delta;
      const clampedLeft = Math.round(Math.min(Math.max(marginPx, left), Math.max(marginPx, vw - w - marginPx)));
      const clampedTop = Math.round(Math.min(Math.max(marginPx, top), Math.max(marginPx, vh - h2 - marginPx)));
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

  // userscript/src/shared/contrast.js
  var PASTE_THEMES = {
    gemini: {
      accentFill: "#157335",
      accentOnFill: "#ffffff",
      dark: {
        bgPanel: "#1e1f22",
        bgSubtle: "#2b2d31",
        bgInput: "#2b2d31",
        textMain: "#f4f4f5",
        textMuted: "#a1a1aa",
        borderCol: "#52525b",
        borderIn: "#8b8b96",
        segBg: "#141517",
        segActive: "#3f3f46",
        accentFg: "#4ade80",
        errorFg: "#f87171",
        toastSuccessBg: "#157335",
        toastErrorBg: "#b91c1c",
        toastWarnBg: "#92400e",
        toastInfoBg: "#27272a",
        toastFg: "#ffffff",
        focusRingInner: "#1e1f22",
        focusRingOuter: "#4ade80"
      },
      light: {
        bgPanel: "#ffffff",
        bgSubtle: "#f4f4f5",
        bgInput: "#fafafa",
        textMain: "#18181b",
        textMuted: "#526074",
        borderCol: "#cbd5e1",
        borderIn: "#768096",
        segBg: "#e4e4e7",
        segActive: "#ffffff",
        accentFg: "#157335",
        errorFg: "#b91c1c",
        toastSuccessBg: "#157335",
        toastErrorBg: "#b91c1c",
        toastWarnBg: "#92400e",
        toastInfoBg: "#27272a",
        toastFg: "#ffffff",
        focusRingInner: "#ffffff",
        focusRingOuter: "#157335"
      }
    },
    chatgpt: {
      accentFill: "#0b7a5e",
      accentOnFill: "#ffffff",
      dark: {
        bgPanel: "#1e1f22",
        bgSubtle: "#2b2d31",
        bgInput: "#2b2d31",
        textMain: "#f4f4f5",
        textMuted: "#a1a1aa",
        borderCol: "#52525b",
        borderIn: "#8b8b96",
        segBg: "#141517",
        segActive: "#3f3f46",
        accentFg: "#34d399",
        errorFg: "#f87171",
        toastSuccessBg: "#0b7a5e",
        toastErrorBg: "#b91c1c",
        toastWarnBg: "#92400e",
        toastInfoBg: "#27272a",
        toastFg: "#ffffff",
        focusRingInner: "#1e1f22",
        focusRingOuter: "#34d399"
      },
      light: {
        bgPanel: "#ffffff",
        bgSubtle: "#f4f4f5",
        bgInput: "#fafafa",
        textMain: "#18181b",
        textMuted: "#526074",
        borderCol: "#cbd5e1",
        borderIn: "#768096",
        segBg: "#e4e4e7",
        segActive: "#ffffff",
        accentFg: "#086b52",
        errorFg: "#b91c1c",
        toastSuccessBg: "#0b7a5e",
        toastErrorBg: "#b91c1c",
        toastWarnBg: "#92400e",
        toastInfoBg: "#27272a",
        toastFg: "#ffffff",
        focusRingInner: "#ffffff",
        focusRingOuter: "#086b52"
      }
    }
  };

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

  // userscript/src/paste-as-file/filename.js
  var ILLEGAL_NAME_CHARS = /[\\/:*?"<>|\p{Cc}]/gu;
  var PURE_EXT_RE = /^\s*\.([A-Za-z][A-Za-z0-9]{0,7})\s*$/;
  var SUPPORTED_EXTS = [".txt", ".md", ".json", ".csv", ".py", ".log"];
  function sanitizeBaseName(raw) {
    const cleaned = String(raw || "").replace(ILLEGAL_NAME_CHARS, "_").replace(/\s+/g, " ").replace(/^[.\s_]+|[.\s_]+$/g, "");
    return Array.from(cleaned).slice(0, 80).join("");
  }
  function hasRealExtension(name) {
    return /\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(name);
  }
  function getMimeType(fileName) {
    const lower = String(fileName || "").toLowerCase();
    if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown";
    if (lower.endsWith(".json")) return "application/json";
    if (lower.endsWith(".csv")) return "text/csv";
    if (lower.endsWith(".py")) return "text/x-python";
    if (lower.endsWith(".html")) return "text/html";
    return "text/plain";
  }
  var lastStamp = "";
  var sameSecondSeq = 0;
  function makeFileName(text = "", customName = "", ext = ".txt", options = {}) {
    const { smartName = true, defaultPrefix = "clipboard_text" } = options;
    const d = /* @__PURE__ */ new Date();
    const p = (n) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    const shortStamp = `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    if (stamp === lastStamp) {
      sameSecondSeq += 1;
    } else {
      lastStamp = stamp;
      sameSecondSeq = 1;
    }
    const suffix = sameSecondSeq > 1 ? `_${sameSecondSeq}` : "";
    const timeStem = `${shortStamp}${suffix}`;
    const rawName = String(customName || "");
    const pureExtMatch = rawName.match(PURE_EXT_RE);
    let effectiveExt = ext || ".txt";
    if (pureExtMatch) effectiveExt = `.${pureExtMatch[1].toLowerCase()}`;
    let base = pureExtMatch ? "" : sanitizeBaseName(rawName);
    if (!base && smartName && text) {
      const headChunk = text.slice(0, 1024);
      const firstLineMatch = headChunk.match(/[^\r\n\s][^\r\n]*/);
      const firstLine = firstLineMatch ? firstLineMatch[0].trim() : "";
      const cleanTitle = sanitizeBaseName(firstLine.replace(/\s+/g, "_"));
      const safeTitle = Array.from(cleanTitle).slice(0, 12).join("");
      if (safeTitle) base = `${safeTitle}_${timeStem}`;
    }
    if (!base) base = `${defaultPrefix}_${stamp}${suffix}`;
    if (!hasRealExtension(base)) base += effectiveExt;
    return { fileName: base, timeStem };
  }

  // userscript/src/paste-as-file/i18n.js
  var PASTE_I18N = {
    en: {
      ...SHARED_I18N.en,
      dockLabelGemini: "📄 Paste as File",
      dockLabelChatgpt: "📄 File",
      dockTooltip: "Attach clipboard text as a file (Ctrl+Shift+V / Alt+Shift+V · Panel: Alt+T)",
      panelTitleGemini: "Gemini / AI Studio Paste as File",
      panelTitleChatgpt: "ChatGPT Paste as File",
      panelHeaderTitle: "Drag header or use arrow keys when focused to move panel",
      sideTabText: "TXT",
      sideTabTitle: "Open TXT Helper panel (Alt+T) · Drag or use arrow keys to reposition",
      sideTabAria: "Open Paste as File helper panel",
      closeBtnTitle: "Close (Esc)",
      closeBtnAria: "Close panel",
      fileNameLabel: "Filename",
      fileNamePlaceholder: "Leave blank for smart first-line naming...",
      extSelectLabel: "File extension",
      extSelectTitle: "Choose file extension",
      textareaLabel: "Text content to attach as file",
      textareaPlaceholder: "Paste long text here (Ctrl+Enter to convert & attach immediately)...",
      metaEmpty: "0 chars · 0 lines · 0 B",
      metaStats: "{chars} chars · {lines} lines · {size}",
      clearBtn: "Clear",
      modeLabel: "Upload method",
      modeGroupAria: "Upload delivery method",
      modeAuto: "🔄 Auto",
      modeAutoTip: "Automatically try available upload methods and remember what works (recommended)",
      modePaste: "⚡ Quick Paste",
      modePasteTip: "Attach directly via clipboard paste event with zero flicker",
      modeInput: "📂 File Input",
      modeInputTip: "Attach through the page native file input (recommended)",
      modeDrop: "🧲 Drag & Drop",
      modeDropTip: "Simulate dropping the file onto the composer",
      advancedToggle: "Advanced Settings",
      advancedToggleTitle: "Expand or collapse advanced settings",
      autoInterceptLabel: "Auto-convert long native paste",
      autoInterceptTitle: "Automatically intercept Ctrl+V in chat box when text exceeds threshold",
      thresholdPrefix: "≥",
      thresholdSuffix: "chars",
      thresholdAria: "Minimum character count for auto-convert",
      clipBtn: "Attach Clipboard Directly",
      clipBtnTitle: "Read clipboard directly and attach without rendering (Ctrl+Shift+V)",
      submitBtnPaste: "Convert & Attach File",
      submitBtnDrop: "Convert & Drop File",
      submitBtnTitle: "Shortcut: Ctrl + Enter",
      noEditorGemini: "Input box not found. Make sure you are in a Gemini or AI Studio conversation.",
      noEditorChatgpt: "ChatGPT input box not found. Open a conversation first.",
      emptyClip: "Clipboard is empty or contains no text.",
      clipDenied: "Clipboard access denied. Allow clipboard permission in the address bar icon.",
      clipDeniedFx: "Firefox blocked clipboard read. Paste directly in the panel (Alt+T) or enable auto-convert on Ctrl+V.",
      attached: "Attached as file",
      uploadComplete: "✅ Upload complete: {name}",
      uploadFailed: "Attachment not detected. Try switching upload method in Advanced Settings.",
      manualEmpty: "Please paste some text above first.",
      manualSuccess: "Attached: {name}",
      manualFail: "Attachment not detected (text kept). Retry or switch upload method in Advanced Settings.",
      clipSuccess: "Attached from clipboard: {name}",
      clipFail: "Attachment not detected. Switch upload method in Advanced Settings and retry.",
      busyWait: "Previous upload is still running, please wait…",
      defaultFilePrefix: "clipboard_text"
    },
    "zh-CN": {
      ...SHARED_I18N["zh-CN"],
      dockLabelGemini: "📄 粘贴为文件",
      dockLabelChatgpt: "📄 文件",
      dockTooltip: "将剪贴板文本作为文件秒传 (快捷键: Ctrl+Shift+V / Alt+Shift+V | 打开面板: Alt+T)",
      panelTitleGemini: "Gemini / AI Studio 转文件助手",
      panelTitleChatgpt: "ChatGPT 转文件助手",
      panelHeaderTitle: "按住标题栏可拖动，或聚焦后使用方向键移动面板",
      sideTabText: "TXT",
      sideTabTitle: "点击打开 TXT 助手面板 (Alt+T) · 支持拖动或方向键调整位置",
      sideTabAria: "打开 TXT 转文件助手面板",
      closeBtnTitle: "关闭 (Esc)",
      closeBtnAria: "关闭面板",
      fileNameLabel: "文件名",
      fileNamePlaceholder: "留空则提取首行智能命名...",
      extSelectLabel: "文件扩展名",
      extSelectTitle: "选择文件扩展名",
      textareaLabel: "要转为文件附件的文本内容",
      textareaPlaceholder: "在此粘贴长文本 (Ctrl+Enter 立即转文件放入输入框)...",
      metaEmpty: "0 字 · 0 行 · 0 B",
      metaStats: "{chars} 字 · {lines} 行 · {size}",
      clearBtn: "清空内容",
      modeLabel: "上传方式",
      modeGroupAria: "上传方式选择",
      modeAuto: "🔄 自动",
      modeAutoTip: "自动选择最稳妥的上传方式，失败时自动切换重试（推荐）",
      modePaste: "⚡ 快速粘贴",
      modePasteTip: "以剪贴板粘贴方式直接添加附件，界面无闪烁",
      modeInput: "📂 文件上传",
      modeInputTip: "通过页面的附件上传通道直接添加文件（推荐）",
      modeDrop: "🧲 拖放",
      modeDropTip: "模拟将文件拖放到对话框中上传",
      advancedToggle: "高级设置",
      advancedToggleTitle: "展开或收起高级上传设置",
      autoInterceptLabel: "网页原生粘贴超长自动转附件",
      autoInterceptTitle: "开启后，直接在网页对话输入框 Ctrl+V 粘贴超过指定字数时，将自动拦截并转为文件附件",
      thresholdPrefix: "≥",
      thresholdSuffix: "字",
      thresholdAria: "超长自动转文件字数阈值",
      clipBtn: "读取剪贴板直传",
      clipBtnTitle: "跳过渲染，直接读取剪贴板极速生成文件 (同 Ctrl+Shift+V)",
      submitBtnPaste: "转为文件粘贴入框",
      submitBtnDrop: "转为文件拖入框内",
      submitBtnTitle: "快捷键: Ctrl + Enter",
      noEditorGemini: "未找到输入框，请确认当前处于对话或 Playground 页面。",
      noEditorChatgpt: "未找到 ChatGPT 输入框，请先打开一个对话或新对话页面。",
      emptyClip: "剪贴板为空或不包含文本内容。",
      clipDenied: "剪贴板访问被拒绝，请点击地址栏左侧图标允许本站访问剪贴板。",
      clipDeniedFx: "Firefox 拦截了剪贴板读取：请按 Alt+T 在面板内粘贴，或直接在聊天框 Ctrl+V 自动转附件。",
      attached: "已转为文件附件",
      uploadComplete: "✅ 上传完成：{name}",
      uploadFailed: "未检测到附件挂载，请在高级设置中切换上传方式后重试。",
      manualEmpty: "请先在上方粘贴文本内容",
      manualSuccess: "已成功放入：{name}",
      manualFail: "未检测到附件挂载，内容已保留，请重试或在高级设置中切换上传方式",
      clipSuccess: "已从剪贴板直传：{name}",
      clipFail: "未检测到附件挂载，请在高级设置中切换上传方式后重试",
      busyWait: "上一次上传尚未完成，请稍候…",
      defaultFilePrefix: "剪贴板文本"
    }
  };

  // userscript/src/paste-as-file/styles.js
  function buildPasteCss(themeKey = "gemini") {
    const palette = PASTE_THEMES[themeKey] || PASTE_THEMES.gemini;
    const a11yCss = buildA11yFocusCss({
      darkInner: palette.dark.focusRingInner,
      darkOuter: palette.dark.focusRingOuter,
      lightInner: palette.light.focusRingInner,
      lightOuter: palette.light.focusRingOuter
    });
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
  `;
  }

  // userscript/src/paste-as-file/upload.js
  var noop = () => {
  };
  var DEFAULT_PREVIEW_SEL = [
    '[data-testid="composer-attachment"]',
    '[data-testid*="attachment"]',
    'div[class*="file-attachment"]',
    'div[class*="attachment-item"]',
    "file-preview",
    "uploader-file-preview",
    '[class*="file-preview" i]'
  ].join(",");
  var DEFAULT_PROGRESS_SEL = [
    '[role="progressbar"]',
    '[data-testid*="progress"]',
    '[data-testid*="uploading"]',
    "svg.animate-spin"
  ].join(",");
  function isElement(obj) {
    return isNode(obj) && obj.nodeType === 1;
  }
  function createPasteUploadEngine({
    rawWin,
    getHost,
    buttonId,
    blockClipHostId,
    blockClipBtnId,
    previewSel = DEFAULT_PREVIEW_SEL,
    progressSel = DEFAULT_PROGRESS_SEL
  }) {
    let isDispatchingSynthetic = false;
    const activeDTs = /* @__PURE__ */ new Set();
    const pendingReleases = /* @__PURE__ */ new Set();
    const touchedFileInputs = /* @__PURE__ */ new Set();
    function trackDT(dt) {
      if (dt) activeDTs.add(dt);
      return dt;
    }
    function releaseDT(dt) {
      if (!dt) return;
      activeDTs.delete(dt);
      try {
        dt.items?.clear?.();
      } catch {
      }
      try {
        dt.clearData?.();
      } catch {
      }
    }
    function scheduleRelease(fn, delayMs) {
      if (typeof fn !== "function") return;
      const entry = {
        fn,
        timer: setTimeout(() => {
          pendingReleases.delete(entry);
          try {
            fn();
          } catch {
          }
        }, delayMs)
      };
      pendingReleases.add(entry);
    }
    function flushReleases() {
      for (const entry of pendingReleases) {
        clearTimeout(entry.timer);
        try {
          entry.fn();
        } catch {
        }
      }
      pendingReleases.clear();
    }
    function clearAllResiduals() {
      flushReleases();
      for (const dt of Array.from(activeDTs)) releaseDT(dt);
      for (const inp of Array.from(touchedFileInputs)) {
        clearSingleFileInput(inp, () => rawWin);
      }
      touchedFileInputs.clear();
    }
    function createTransferPayload(win, text, fileName) {
      const parts = new win.Array();
      parts.push(text);
      const fileOpts = new win.Object();
      fileOpts.type = getMimeType(fileName);
      const file = new win.File(parts, fileName, fileOpts);
      const dt = trackDT(new win.DataTransfer());
      dt.items.add(file);
      return { dt, file };
    }
    function dispatchPasteEvent(target, text, fileName) {
      if (!target) return { ok: false, release: noop };
      let dispatched = false;
      let payload = null;
      let extraDT = null;
      const attempt = (win, el) => {
        const { dt, file } = createTransferPayload(win, text, fileName);
        payload = dt;
        const opts = new win.Object();
        opts.bubbles = true;
        opts.cancelable = true;
        opts.composed = true;
        opts.clipboardData = dt;
        const evt = new win.ClipboardEvent("paste", opts);
        if (!evt.clipboardData) {
          try {
            win.Object.defineProperty(evt, "clipboardData", { value: dt, configurable: true });
          } catch {
          }
        } else if (evt.clipboardData.items && evt.clipboardData.files && evt.clipboardData.files.length === 0) {
          try {
            evt.clipboardData.items.add(file);
            trackDT(evt.clipboardData);
            extraDT = evt.clipboardData;
          } catch {
          }
        }
        isDispatchingSynthetic = true;
        try {
          el.dispatchEvent(evt);
        } finally {
          isDispatchingSynthetic = false;
        }
        dispatched = true;
      };
      try {
        attempt(rawWin, unwrap(target));
      } catch {
        if (!dispatched) {
          if (payload) releaseDT(payload);
          payload = null;
          if (extraDT) releaseDT(extraDT);
          extraDT = null;
          try {
            attempt(window, target);
          } catch {
          }
        }
      }
      if (!dispatched) {
        if (payload) releaseDT(payload);
        if (extraDT) releaseDT(extraDT);
        return { ok: false, release: noop };
      }
      return {
        ok: true,
        release: () => {
          releaseDT(payload);
          if (extraDT && extraDT !== payload) releaseDT(extraDT);
        }
      };
    }
    function dispatchDropEvent(target, text, fileName) {
      if (!target) return { ok: false, release: noop };
      let dispatched = false;
      let payload = null;
      const attempt = (win, el) => {
        const { dt } = createTransferPayload(win, text, fileName);
        payload = dt;
        const fire = (type, dataTransfer) => {
          const opts = new win.Object();
          opts.bubbles = true;
          opts.cancelable = type !== "dragleave" && type !== "dragend";
          opts.composed = true;
          opts.dataTransfer = dataTransfer;
          let evt;
          try {
            evt = new win.DragEvent(type, opts);
          } catch {
            return false;
          }
          if (!evt.dataTransfer) {
            try {
              win.Object.defineProperty(evt, "dataTransfer", { value: dataTransfer, configurable: true });
            } catch {
            }
          }
          try {
            el.dispatchEvent(evt);
            return true;
          } catch {
            return false;
          }
        };
        fire("dragenter", dt);
        fire("dragover", dt);
        dispatched = fire("drop", dt);
        let emptyDT = null;
        try {
          emptyDT = new win.DataTransfer();
        } catch {
        }
        fire("dragleave", emptyDT || dt);
        fire("dragend", emptyDT || dt);
      };
      try {
        attempt(rawWin, unwrap(target));
      } catch {
      }
      if (!dispatched) {
        if (payload) releaseDT(payload);
        payload = null;
        try {
          attempt(window, target);
        } catch {
        }
      }
      if (!dispatched) {
        if (payload) releaseDT(payload);
        return { ok: false, release: noop };
      }
      return {
        ok: true,
        release: () => releaseDT(payload)
      };
    }
    function inputAcceptsText(input) {
      const accept = (input.accept || "").toLowerCase().trim();
      if (!accept) return true;
      const parts = accept.split(",").map((s) => s.trim()).filter(Boolean);
      if (parts.length === 0) return true;
      const isWildcardAll = (p) => p === "*" || p === "*/*";
      const textish = parts.some(
        (p) => isWildcardAll(p) || p.includes("text/") || /\.(txt|md|markdown|csv|json|log|py|html?)$/.test(p)
      );
      if (textish) return true;
      const allMedia = parts.every(
        (p) => /^(image|audio|video)\//.test(p) || /\.(png|jpe?g|gif|webp|avif|heic|bmp|mp4|mov|webm|mp3|wav|m4a|ogg)$/.test(p)
      );
      return !allMedia;
    }
    function pickFileInput(scope) {
      const roots = [];
      if (scope) roots.push(scope);
      roots.push(document);
      const candidates = [];
      for (const root of roots) {
        for (const input of root.querySelectorAll('input[type="file"]')) {
          if (!candidates.includes(input)) candidates.push(input);
        }
      }
      const score = (input) => {
        let s = 0;
        const accept = (input.accept || "").toLowerCase();
        if (scope?.contains(input)) s += 6;
        if (input.multiple) s += 2;
        if (!accept) s += 2;
        if (accept.includes("text") || /\.(txt|md|markdown|csv|json|log|py)/.test(accept)) s += 3;
        if (accept === "*" || accept.includes("*/*")) s += 1;
        if (input.closest('[role="dialog"]')) s -= 5;
        return s;
      };
      let best = null;
      let bestScore = -Infinity;
      for (const input of candidates) {
        if (input.disabled) continue;
        if (!inputAcceptsText(input)) continue;
        const sc = score(input);
        if (sc > bestScore) {
          best = input;
          bestScore = sc;
        }
      }
      return bestScore >= 2 ? best : null;
    }
    function dispatchNativeFileInput(text, fileName, scope) {
      const targetInput = pickFileInput(scope);
      if (!targetInput) return { ok: false, release: noop };
      touchedFileInputs.add(targetInput);
      let payload = null;
      let assigned = false;
      let dispatched = false;
      const attempt = (win, el) => {
        const { dt } = createTransferPayload(win, text, fileName);
        payload = dt;
        try {
          el.files = dt.files;
          assigned = Boolean(el.files && el.files.length > 0);
        } catch {
        }
        if (!assigned) {
          const desc = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "files");
          if (desc?.set) {
            desc.set.call(el, dt.files);
            assigned = Boolean(el.files && el.files.length > 0);
          }
        }
        if (!assigned) throw new Error("FILE_ASSIGN_FAILED");
        const opts = new win.Object();
        opts.bubbles = true;
        opts.composed = true;
        el.dispatchEvent(new win.Event("change", opts));
        dispatched = true;
      };
      try {
        attempt(rawWin, unwrap(targetInput));
      } catch {
        if (!dispatched) {
          if (payload) releaseDT(payload);
          payload = null;
          assigned = false;
          try {
            attempt(window, targetInput);
          } catch {
          }
        }
      }
      if (!dispatched) {
        clearSingleFileInput(targetInput, () => rawWin);
        touchedFileInputs.delete(targetInput);
        if (payload) releaseDT(payload);
        return { ok: false, release: noop };
      }
      return {
        ok: true,
        release: () => {
          clearSingleFileInput(targetInput, () => rawWin);
          touchedFileInputs.delete(targetInput);
          releaseDT(payload);
        }
      };
    }
    function buildNameToken(fileName) {
      const token = String(fileName || "").replace(/\.[A-Za-z0-9]{1,8}$/, "").trim();
      return token.length >= 3 ? token : "";
    }
    function buildFileAttrSelector(nameToken, timeStem) {
      const parts = [];
      if (timeStem) {
        const esc = escapeCssAttrValue(timeStem).replace(/[\r\n\f]/g, " ");
        parts.push(`[title*="${esc}"]`, `[aria-label*="${esc}"]`);
      }
      if (nameToken) {
        const esc = escapeCssAttrValue(nameToken).replace(/[\r\n\f]/g, " ");
        parts.push(`[title*="${esc}"]`, `[aria-label*="${esc}"]`);
      }
      return parts.join(",");
    }
    function waitForAttachment(scope, fileName, timeStem, timeoutMs, editor = null) {
      const root = scope || document.body;
      const nameToken = buildNameToken(fileName);
      const stemToken = fileName.includes(timeStem) ? timeStem : "";
      const attrSel = buildFileAttrSelector(nameToken, stemToken);
      const blockClipHost = document.getElementById(blockClipHostId);
      const host = getHost();
      const isIgnoredNode = (node) => {
        if (!isNode(node)) return false;
        const el = node.nodeType === 1 ? node : node.parentElement;
        if (!el) return false;
        if (host && (el === host || host.contains(el))) return true;
        if (blockClipHost && (el === blockClipHost || blockClipHost.contains(el))) return true;
        if (el.id === buttonId || el.id === blockClipBtnId) return true;
        if (el.closest && (el.closest(`#${buttonId}`) || el.closest(`#${blockClipBtnId}`))) return true;
        return false;
      };
      const countAttachments = (targetRoot) => {
        if (!targetRoot || !targetRoot.querySelectorAll) return 0;
        try {
          let count = 0;
          for (const el of targetRoot.querySelectorAll(previewSel)) {
            if (!isIgnoredNode(el)) count++;
          }
          return count;
        } catch {
          return 0;
        }
      };
      const countAttrMatches = () => {
        if (!attrSel) return 0;
        try {
          let count = 0;
          for (const el of document.querySelectorAll(attrSel)) {
            if (!isIgnoredNode(el)) count++;
          }
          return count;
        } catch {
          return 0;
        }
      };
      const baseline = countAttachments(root);
      const baselineAttr = countAttrMatches();
      const baselineChips = /* @__PURE__ */ new WeakSet();
      const snapshotChips = (sel) => {
        if (!sel) return;
        try {
          document.querySelectorAll(sel).forEach((el) => {
            if (!isIgnoredNode(el)) baselineChips.add(el);
          });
        } catch {
        }
      };
      snapshotChips(previewSel);
      snapshotChips(attrSel);
      const hasNewChip = (el) => {
        if (!isElement(el) || !el.querySelectorAll) return false;
        try {
          for (const chip of el.querySelectorAll(previewSel)) {
            if (!isIgnoredNode(chip) && !baselineChips.has(chip)) return true;
          }
          if (attrSel) {
            for (const chip of el.querySelectorAll(attrSel)) {
              if (!isIgnoredNode(chip) && !baselineChips.has(chip)) return true;
            }
          }
        } catch {
        }
        return false;
      };
      let settled = false;
      let resolveFn = null;
      let primaryObs = null;
      let globalObs = null;
      let timer = null;
      const cleanup = () => {
        if (primaryObs) primaryObs.disconnect();
        if (globalObs) globalObs.disconnect();
        if (timer) clearTimeout(timer);
        primaryObs = null;
        globalObs = null;
        timer = null;
      };
      const promise = new Promise((resolve) => {
        resolveFn = resolve;
      });
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (resolveFn) resolveFn(ok);
      };
      const countIncreased = () => countAttachments(root) > baseline;
      const attrIncreased = () => Boolean(attrSel) && countAttrMatches() > baselineAttr;
      const textHit = (value) => {
        if (!value || typeof value !== "string") return false;
        if (nameToken && value.includes(nameToken)) return true;
        if (stemToken && value.includes(stemToken)) return true;
        return false;
      };
      const inEditor = (node) => Boolean(editor) && isNode(node) && (node === editor || editor.contains(node));
      const nameHitCount = () => {
        let n = 0;
        try {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
              if (isIgnoredNode(node) || inEditor(node)) return NodeFilter.FILTER_REJECT;
              const v = node.nodeValue;
              if (!v || v.length > 200) return NodeFilter.FILTER_SKIP;
              return textHit(v) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
            }
          });
          while (walker.nextNode()) n++;
        } catch {
        }
        return n;
      };
      const nameBaseline = nameHitCount();
      const nameExistedBefore = nameBaseline > 0;
      let lastNameCheckAt = 0;
      const nameIncreased = (force) => {
        const now = performance.now();
        if (!force && now - lastNameCheckAt < 120) return false;
        lastNameCheckAt = now;
        return nameHitCount() > nameBaseline;
      };
      const chipCarriesName = (chip) => {
        if (!isElement(chip) || isIgnoredNode(chip) || inEditor(chip) || baselineChips.has(chip)) return false;
        const title = chip.getAttribute("title") || "";
        const label = chip.getAttribute("aria-label") || "";
        if (textHit(title) || textHit(label)) return true;
        const txt = chip.textContent || "";
        return txt.length <= 200 && textHit(txt);
      };
      const elementHit = (el, allowText) => {
        if (!isElement(el)) return false;
        if (isIgnoredNode(el) || inEditor(el)) return false;
        if (baselineChips.has(el)) return false;
        const title = el.getAttribute("title") || "";
        const label = el.getAttribute("aria-label") || "";
        if (textHit(title) || textHit(label)) return true;
        if (attrSel) {
          try {
            if (el.matches(attrSel)) return true;
          } catch {
          }
        }
        if (allowText) {
          const text = el.textContent || "";
          if (!nameExistedBefore && text.length <= 4e3 && textHit(text)) return true;
          if (hasNewChip(el) || countIncreased() || attrIncreased()) {
            if (text.length <= 4e3 && textHit(text)) return true;
            if (attrSel) {
              try {
                if (el.querySelector(attrSel)) return true;
              } catch {
              }
            }
            try {
              if (el.querySelector(previewSel) && countIncreased()) return true;
            } catch {
            }
          }
        }
        return false;
      };
      primaryObs = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (isIgnoredNode(m.target) || inEditor(m.target)) continue;
          if (m.type === "characterData") {
            if (!nameExistedBefore && textHit(m.target.nodeValue)) return finish(true);
            continue;
          }
          if (m.type === "attributes") {
            if (elementHit(m.target, false)) return finish(true);
            continue;
          }
          for (const node of m.addedNodes) {
            if (isIgnoredNode(node) || inEditor(node)) continue;
            if (isNode(node) && node.nodeType === 3) {
              if (!nameExistedBefore && textHit(node.nodeValue)) return finish(true);
            } else if (elementHit(node, true)) {
              return finish(true);
            }
          }
        }
        if (countIncreased() || attrIncreased() || nameIncreased()) finish(true);
      });
      globalObs = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (isIgnoredNode(m.target)) continue;
          for (const node of m.addedNodes) {
            if (!isElement(node) || isIgnoredNode(node) || inEditor(node)) continue;
            if (baselineChips.has(node)) continue;
            try {
              if (attrSel && node.matches(attrSel)) return finish(true);
            } catch {
            }
            try {
              const sel = attrSel ? `${previewSel},${attrSel}` : previewSel;
              if (node.matches(sel) && chipCarriesName(node)) return finish(true);
              for (const chip of node.querySelectorAll(sel)) {
                if (chipCarriesName(chip)) return finish(true);
              }
            } catch {
            }
          }
        }
        if (countIncreased() || attrIncreased() || nameIncreased()) finish(true);
      });
      try {
        primaryObs.observe(root, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ["title", "aria-label"]
        });
        if (root !== document.body) {
          globalObs.observe(document.body, { childList: true, subtree: true });
        }
      } catch {
        finish(false);
        return { promise, cancel: () => finish(false) };
      }
      timer = setTimeout(() => {
        if (countIncreased() || attrIncreased() || nameIncreased(true)) return finish(true);
        finish(false);
      }, timeoutMs);
      return {
        promise,
        cancel: () => finish(false)
      };
    }
    let uploadIdleTimer = null;
    function cancelUploadIdle() {
      if (uploadIdleTimer) {
        clearTimeout(uploadIdleTimer);
        uploadIdleTimer = null;
      }
    }
    function watchUploadIdle(scope, fileName, onDone) {
      cancelUploadIdle();
      if (!scope || !scope.isConnected) return;
      const started = performance.now();
      const hasProgress = () => {
        if (!scope.isConnected) return false;
        try {
          return Boolean(scope.querySelector(progressSel));
        } catch {
          return false;
        }
      };
      let seenProgress = false;
      const tick = () => {
        uploadIdleTimer = null;
        if (!scope.isConnected) return;
        const elapsed = performance.now() - started;
        if (hasProgress()) {
          seenProgress = true;
        } else if (seenProgress) {
          if (typeof onDone === "function") onDone(fileName);
          return;
        }
        if (!seenProgress && elapsed > 1500) return;
        if (elapsed > 3e4) return;
        uploadIdleTimer = setTimeout(tick, 350);
      };
      uploadIdleTimer = setTimeout(tick, 300);
    }
    return {
      isDispatchingSynthetic: () => isDispatchingSynthetic,
      scheduleRelease,
      clearAllResiduals,
      dispatchPasteEvent,
      dispatchDropEvent,
      dispatchNativeFileInput,
      waitForAttachment,
      watchUploadIdle,
      cancelUploadIdle
    };
  }

  // userscript/src/paste-as-file/core.js
  var MIN_AUTO_THRESHOLD = 200;
  var MAX_AUTO_THRESHOLD = 2e5;
  function runPasteAsFile(adapter) {
    if (window.top !== window.self) return;
    if (document.getElementById(adapter.hostId)) return;
    const IS_FIREFOX = /Firefox\//i.test(navigator.userAgent);
    const IS_MAC = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
    const rawWin = typeof unsafeWindow !== "undefined" && unsafeWindow ? unsafeWindow : window;
    const palette = PASTE_THEMES[adapter.themeKey] || PASTE_THEMES.gemini;
    const MODES = adapter.modes || ["paste", "drop", "auto"];
    const baseStrategies = adapter.baseStrategies || ["paste", "drop"];
    const defaultConfig = {
      uploadMode: "auto",
      lastStrategy: adapter.defaultLastStrategy || "paste",
      autoIntercept: true,
      threshold: 3e3,
      smartName: true,
      ext: ".txt",
      btnEdge: "right",
      btnPosPct: 42,
      lang: "auto"
    };
    function normalizeConfig(raw) {
      const cfg = { ...defaultConfig };
      if (!raw || typeof raw !== "object") return cfg;
      if (MODES.includes(raw.uploadMode)) cfg.uploadMode = raw.uploadMode;
      if (baseStrategies.includes(raw.lastStrategy)) cfg.lastStrategy = raw.lastStrategy;
      if (typeof raw.autoIntercept === "boolean") cfg.autoIntercept = raw.autoIntercept;
      const th = Number(raw.threshold);
      if (Number.isFinite(th)) cfg.threshold = Math.min(MAX_AUTO_THRESHOLD, Math.max(MIN_AUTO_THRESHOLD, Math.round(th)));
      if (typeof raw.smartName === "boolean") cfg.smartName = raw.smartName;
      if (SUPPORTED_EXTS.includes(raw.ext)) cfg.ext = raw.ext;
      if (VALID_DOCK_EDGES.has(raw.btnEdge)) cfg.btnEdge = raw.btnEdge;
      if (raw.btnPosPct !== void 0) cfg.btnPosPct = clampPct(raw.btnPosPct, defaultConfig.btnPosPct);
      else if (raw.btnTop !== void 0) cfg.btnPosPct = migrateLegacyBtnTop(raw.btnTop, defaultConfig.btnPosPct);
      cfg.lang = normalizeLang(raw.lang);
      return cfg;
    }
    let config = { ...defaultConfig };
    try {
      const saved = localStorage.getItem(adapter.storageKey);
      if (saved) config = normalizeConfig(JSON.parse(saved));
    } catch {
    }
    function saveConfig() {
      try {
        localStorage.setItem(adapter.storageKey, JSON.stringify(config));
      } catch {
      }
    }
    const getLocale = () => detectLocale(config.lang);
    const t = createTranslator(PASTE_I18N, getLocale);
    let host = null;
    let hostShadow = null;
    let dockBtn = null;
    let toggleBtn = null;
    let panel = null;
    let liveRegion = null;
    let busy = false;
    let preferredStrategy = config.lastStrategy;
    const uploadEngine = createPasteUploadEngine({
      rawWin,
      getHost: () => host,
      buttonId: adapter.buttonId,
      blockClipHostId: adapter.blockClipHostId,
      blockClipBtnId: adapter.blockClipBtnId,
      previewSel: adapter.previewSel,
      progressSel: adapter.progressSel
    });
    let activeToast = null;
    let toastFadeTimer = null;
    let toastRemoveTimer = null;
    function notify(message, type = "info", durationMs = 1800) {
      const mountRoot = hostShadow || document.body || document.documentElement;
      if (!mountRoot) return;
      if (toastFadeTimer) clearTimeout(toastFadeTimer);
      if (toastRemoveTimer) clearTimeout(toastRemoveTimer);
      if (activeToast) {
        activeToast.remove();
        activeToast = null;
      }
      const dark = isPageDark(adapter.themeExtraSelectors || ["main"]);
      const themeTokens = dark ? palette.dark : palette.light;
      const bgColor = type === "error" ? themeTokens.toastErrorBg : type === "warn" ? themeTokens.toastWarnBg : themeTokens.toastSuccessBg;
      const el = h("div", {
        text: message,
        role: type === "error" || type === "warn" ? "alert" : "status",
        "aria-live": type === "error" || type === "warn" ? "assertive" : "polite",
        style: {
          position: "fixed",
          top: "24px",
          left: "50%",
          transform: "translateX(-50%)",
          maxWidth: "86vw",
          backgroundColor: bgColor,
          color: themeTokens.toastFg,
          padding: "8px 16px",
          borderRadius: "8px",
          zIndex: "2147483647",
          boxShadow: "0 4px 14px rgba(0, 0, 0, 0.28)",
          fontSize: "13px",
          fontWeight: "500",
          fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
          pointerEvents: "none",
          transition: "opacity 0.18s ease, transform 0.18s ease",
          opacity: "1"
        }
      });
      activeToast = el;
      mountRoot.appendChild(el);
      if (liveRegion) {
        if (type === "error" || type === "warn") liveRegion.announceAssertive(message);
        else liveRegion.announcePolite(message);
      }
      toastFadeTimer = setTimeout(() => {
        el.style.opacity = "0";
        el.style.transform = "translateX(-50%) translateY(-6px)";
      }, durationMs);
      toastRemoveTimer = setTimeout(() => {
        el.remove();
        if (activeToast === el) activeToast = null;
      }, durationMs + 220);
    }
    function acquireLock() {
      if (busy) {
        notify(t("busyWait"), "warn", 1400);
        return false;
      }
      busy = true;
      setBtnBusy(true);
      return true;
    }
    function setBtnBusy(flag) {
      if (dockBtn) dockBtn.classList.toggle("busy", Boolean(flag));
    }
    function releaseDelayFor(mode) {
      if (mode === "input") return 1800;
      if (mode === "drop") return 1500;
      return 1200;
    }
    async function attachTextAsFile(text, options = {}) {
      if (!text || !text.trim()) {
        notify(t("emptyClip"), "warn");
        return false;
      }
      const editor = adapter.findEditor();
      if (!editor) {
        notify(t(adapter.noEditorKey), "error", 2800);
        return false;
      }
      if (!acquireLock()) return false;
      const { customName = "", onSuccess = null, onFail = null } = options;
      const { fileName, timeStem } = makeFileName(text, customName, config.ext, {
        smartName: config.smartName,
        defaultPrefix: t("defaultFilePrefix")
      });
      const scope = adapter.findUploadScope(editor);
      const dropTarget = adapter.findDropTarget(editor, scope);
      let plan;
      if (config.uploadMode === "auto") {
        const first = baseStrategies.includes(preferredStrategy) ? preferredStrategy : baseStrategies[0];
        plan = [first, ...baseStrategies.filter((m) => m !== first)];
      } else {
        plan = [config.uploadMode];
      }
      let ok = false;
      try {
        uploadEngine.clearAllResiduals();
        if (adapter.watchUploadIdle) uploadEngine.cancelUploadIdle();
        for (let i = 0; i < plan.length; i++) {
          const mode = plan[i];
          const timeoutMs = i === 0 ? adapter.primaryTimeoutMs || 1300 : adapter.fallbackTimeoutMs || 650;
          if (mode === "paste") {
            try {
              editor.focus({ preventScroll: true });
            } catch {
            }
            await nextFrame();
          }
          const watcher = uploadEngine.waitForAttachment(scope, fileName, timeStem, timeoutMs, editor);
          let res;
          if (mode === "paste") res = uploadEngine.dispatchPasteEvent(editor, text, fileName);
          else if (mode === "drop") res = uploadEngine.dispatchDropEvent(dropTarget || editor, text, fileName);
          else res = uploadEngine.dispatchNativeFileInput(text, fileName, scope);
          if (!res.ok) {
            watcher.cancel();
            continue;
          }
          const attached = await watcher.promise;
          if (attached) {
            uploadEngine.scheduleRelease(res.release, releaseDelayFor(mode));
            preferredStrategy = mode;
            if (config.lastStrategy !== mode) {
              config.lastStrategy = mode;
              saveConfig();
            }
            ok = true;
            if (adapter.watchUploadIdle) {
              uploadEngine.watchUploadIdle(scope, fileName, (name) => {
                notify(t("uploadComplete", { name }), "info", 1500);
              });
            }
            break;
          }
          res.release();
        }
        if (ok) {
          notify(`${t("attached")}: ${fileName}`, "info", 2e3);
          if (typeof onSuccess === "function") onSuccess(fileName);
        } else {
          notify(t("uploadFailed"), "error", 3e3);
          if (typeof onFail === "function") onFail();
        }
        return ok;
      } finally {
        busy = false;
        setBtnBusy(false);
      }
    }
    async function triggerActivePasteAsFile(customName = "", onSuccess = null, onFail = null) {
      let text;
      try {
        text = await readClipboardActive();
      } catch {
        notify(IS_FIREFOX ? t("clipDeniedFx") : t("clipDenied"), "error", 3600);
        return false;
      }
      if (!text || !text.trim()) {
        notify(t("emptyClip"), "warn", 2e3);
        return false;
      }
      return await attachTextAsFile(text, { customName, onSuccess, onFail });
    }
    function buildSidePanel() {
      host = h("div", {
        id: adapter.hostId,
        style: {
          position: "fixed",
          zIndex: "2147483646",
          top: "0",
          left: "0",
          width: "0",
          height: "0"
        }
      });
      const shadow = host.attachShadow({ mode: "open" });
      hostShadow = shadow;
      injectShadowStyles(shadow, buildPasteCss(adapter.themeKey));
      liveRegion = createLiveRegionManager(shadow);
      toggleBtn = h("button", {
        type: "button",
        className: "txt-dock-tab",
        text: t("sideTabText"),
        title: t("sideTabTitle"),
        "aria-label": t("sideTabAria"),
        dataset: { edge: config.btnEdge }
      });
      const panelTitleSpan = h("span", { id: "txt-panel-title", text: t(adapter.panelTitleKey) });
      const versionSmall = h("small", {
        text: adapter.versionLabel,
        style: { fontWeight: "normal", fontSize: "11px" }
      });
      const titleText = h(
        "span",
        {
          style: { fontSize: "14px", fontWeight: "600", display: "inline-flex", alignItems: "center", gap: "6px" }
        },
        [panelTitleSpan, versionSmall]
      );
      const closeBtn = h("button", {
        type: "button",
        text: "×",
        title: t("closeBtnTitle"),
        "aria-label": t("closeBtnAria"),
        style: {
          background: "transparent",
          border: "none",
          fontSize: "20px",
          lineHeight: "1",
          cursor: "pointer",
          minWidth: "28px",
          minHeight: "28px",
          padding: "2px 6px",
          borderRadius: "4px",
          color: "inherit"
        }
      });
      const headerRow = h(
        "div",
        {
          title: t("panelHeaderTitle"),
          tabindex: "0",
          style: {
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: "10px",
            cursor: "grab",
            userSelect: "none",
            touchAction: "none",
            borderRadius: "6px"
          }
        },
        [titleText, closeBtn]
      );
      const fileNameInput = h("input", {
        type: "text",
        "aria-label": t("fileNameLabel"),
        placeholder: t("fileNamePlaceholder"),
        style: {
          flex: "1",
          minWidth: "0",
          padding: "6px 10px",
          fontSize: "12px",
          borderRadius: "6px",
          border: "1px solid #768096"
        }
      });
      const extSelect = h(
        "select",
        {
          title: t("extSelectTitle"),
          "aria-label": t("extSelectLabel"),
          style: {
            padding: "6px 8px",
            fontSize: "12px",
            borderRadius: "6px",
            border: "1px solid #768096",
            cursor: "pointer"
          }
        },
        SUPPORTED_EXTS.map((ext) => h("option", { value: ext, text: ext }))
      );
      extSelect.value = config.ext;
      const nameRow = h("div", { style: { display: "flex", gap: "6px", marginBottom: "8px" } }, [
        fileNameInput,
        extSelect
      ]);
      const textArea = h("textarea", {
        "aria-label": t("textareaLabel"),
        placeholder: t("textareaPlaceholder"),
        style: {
          width: "100%",
          height: "155px",
          padding: "10px",
          fontSize: "13px",
          lineHeight: "1.5",
          borderRadius: "8px",
          resize: "vertical",
          border: "1px solid #768096",
          boxSizing: "border-box"
        }
      });
      const metaCount = h("span", { text: t("metaEmpty") });
      const clearBtn = h("button", {
        type: "button",
        text: t("clearBtn"),
        style: {
          background: "transparent",
          border: "none",
          cursor: "pointer",
          fontSize: "12px",
          textDecoration: "underline",
          padding: "2px 4px",
          minHeight: "24px",
          color: "inherit"
        }
      });
      const metaBar = h(
        "div",
        {
          style: {
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            margin: "6px 0 10px",
            fontSize: "12px"
          }
        },
        [metaCount, clearBtn]
      );
      const modeMeta = adapter.modeMeta || [
        { id: "auto", labelKey: "modeAuto", tipKey: "modeAutoTip" },
        { id: "paste", labelKey: "modePaste", tipKey: "modePasteTip" },
        { id: "drop", labelKey: "modeDrop", tipKey: "modeDropTip" }
      ];
      const segContainer = h("div", {
        style: {
          display: "flex",
          padding: "2px",
          borderRadius: "6px",
          gap: "2px"
        }
      });
      const modeBtns = modeMeta.map((m) => {
        const b = h("button", {
          type: "button",
          className: "txt-seg-btn",
          text: t(m.labelKey),
          title: t(m.tipKey),
          dataset: { mode: m.id, labelKey: m.labelKey, tipKey: m.tipKey }
        });
        segContainer.appendChild(b);
        return b;
      });
      const modeSegGroup = setupSegmentedGroup(segContainer, modeBtns, t("modeGroupAria"));
      const modeLabelSpan = h("span", { text: t("modeLabel") });
      const modeRow = h(
        "div",
        {
          style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }
        },
        [modeLabelSpan, segContainer]
      );
      const langSegContainer = h("div", {
        style: {
          display: "flex",
          padding: "2px",
          borderRadius: "6px",
          gap: "2px"
        }
      });
      const langBtns = VALID_LANGS.map((code) => {
        const labelKey = code === "auto" ? "langAuto" : code === "en" ? "langEn" : "langZh";
        const btn = h("button", {
          type: "button",
          className: "txt-seg-btn",
          text: t(labelKey),
          dataset: { lang: code, labelKey },
          onClick: () => {
            if (config.lang === code) return;
            config.lang = code;
            saveConfig();
            applyLocaleUI();
          }
        });
        langSegContainer.appendChild(btn);
        return btn;
      });
      const langSegGroup = setupSegmentedGroup(langSegContainer, langBtns, t("langGroupAria"));
      const langLabelSpan = h("span", { text: t("langLabel") });
      const langRow = h(
        "div",
        {
          style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }
        },
        [langLabelSpan, langSegContainer]
      );
      let panelManuallyDragged = false;
      const placementBar = createPlacementBar({
        prefix: "txt",
        getEdge: () => config.btnEdge,
        getPct: () => config.btnPosPct,
        onSelectEdge: (edge) => {
          config.btnEdge = edge;
          panelManuallyDragged = false;
          applyDockTabPosition(toggleBtn, config.btnEdge, config.btnPosPct);
          if (panel.style.display !== "none") positionPanel();
          saveConfig();
          placementBar.syncState();
          applyTheme();
          liveRegion.announcePolite(
            t("dockMovedAnnouncement", {
              edge: t(`edge${edge.charAt(0).toUpperCase() + edge.slice(1)}`),
              pct: Math.round(config.btnPosPct)
            })
          );
        },
        onStepPct: (delta) => {
          config.btnPosPct = clampPct(config.btnPosPct + delta, config.btnPosPct);
          panelManuallyDragged = false;
          applyDockTabPosition(toggleBtn, config.btnEdge, config.btnPosPct);
          if (panel.style.display !== "none") positionPanel();
          saveConfig();
          placementBar.syncState();
          liveRegion.announcePolite(
            t("dockMovedAnnouncement", {
              edge: t(`edge${config.btnEdge.charAt(0).toUpperCase() + config.btnEdge.slice(1)}`),
              pct: Math.round(config.btnPosPct)
            })
          );
        },
        onResetPanel: () => {
          panelManuallyDragged = false;
          positionPanel();
          liveRegion.announcePolite(t("panelResetAnnouncement"));
        },
        t
      });
      let isAdvancedOpen = false;
      const advancedLabelSpan = h("span", { text: t("advancedToggle") });
      const advancedArrow = h("span", { text: "▸", "aria-hidden": "true", style: { fontSize: "11px" } });
      const advancedToggleBtn = h(
        "button",
        {
          type: "button",
          title: t("advancedToggleTitle"),
          "aria-expanded": "false",
          "aria-controls": "txt-advanced-box",
          style: {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            width: "100%",
            background: "transparent",
            border: "none",
            padding: "6px 0 0",
            minHeight: "26px",
            cursor: "pointer",
            fontSize: "11.5px",
            color: "inherit"
          }
        },
        [advancedLabelSpan, advancedArrow]
      );
      const advancedBox = h(
        "div",
        {
          id: "txt-advanced-box",
          style: {
            display: "none",
            flexDirection: "column",
            gap: "8px",
            paddingTop: "6px"
          }
        },
        [modeRow, langRow, placementBar.containerEl]
      );
      advancedToggleBtn.addEventListener("click", () => {
        isAdvancedOpen = !isAdvancedOpen;
        advancedBox.style.display = isAdvancedOpen ? "flex" : "none";
        advancedArrow.textContent = isAdvancedOpen ? "▾" : "▸";
        advancedToggleBtn.setAttribute("aria-expanded", String(isAdvancedOpen));
        requestAnimationFrame(() => positionPanel());
      });
      const autoCheckbox = h("input", { type: "checkbox", checked: config.autoIntercept });
      const autoLabelSpan = h("span", { text: t("autoInterceptLabel") });
      const autoLabel = h(
        "label",
        {
          style: { display: "flex", alignItems: "center", gap: "6px", cursor: "pointer", userSelect: "none" }
        },
        [autoCheckbox, autoLabelSpan]
      );
      const thresholdInput = h("input", {
        type: "number",
        min: String(MIN_AUTO_THRESHOLD),
        max: String(MAX_AUTO_THRESHOLD),
        step: "500",
        value: String(config.threshold),
        "aria-label": t("thresholdAria"),
        style: {
          width: "62px",
          padding: "2px 6px",
          fontSize: "12px",
          borderRadius: "4px",
          textAlign: "center",
          border: "1px solid #768096"
        }
      });
      const thresholdPrefixSpan = h("span", { text: t("thresholdPrefix") });
      const thresholdSuffixSpan = h("span", { text: t("thresholdSuffix") });
      const thresholdWrap = h(
        "span",
        {
          style: { display: "inline-flex", alignItems: "center", gap: "4px" }
        },
        [thresholdPrefixSpan, thresholdInput, thresholdSuffixSpan]
      );
      const autoRow = h(
        "div",
        {
          title: t("autoInterceptTitle"),
          style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }
        },
        [autoLabel, thresholdWrap]
      );
      const settingBox = h(
        "div",
        {
          style: {
            borderRadius: "8px",
            padding: "8px 10px",
            marginBottom: "12px",
            display: "flex",
            flexDirection: "column",
            gap: "8px",
            fontSize: "12px"
          }
        },
        [autoRow, advancedToggleBtn, advancedBox]
      );
      const clipBtn = h("button", {
        type: "button",
        text: t("clipBtn"),
        title: t("clipBtnTitle"),
        style: {
          flex: "1",
          padding: "8px 10px",
          fontSize: "12px",
          fontWeight: "500",
          borderRadius: "6px",
          cursor: "pointer",
          border: "1px solid #768096"
        }
      });
      const dropBtn = h("button", {
        type: "button",
        text: t("submitBtnPaste"),
        title: t("submitBtnTitle"),
        style: {
          flex: "1.4",
          padding: "8px 12px",
          fontSize: "13px",
          fontWeight: "600",
          color: palette.accentOnFill,
          backgroundColor: palette.accentFill,
          border: "none",
          borderRadius: "6px",
          cursor: "pointer"
        }
      });
      const btnGroup = h("div", { style: { display: "flex", gap: "8px" } }, [clipBtn, dropBtn]);
      const statusDiv = h("div", {
        role: "status",
        "aria-live": "polite",
        style: { marginTop: "8px", fontSize: "12px", minHeight: "16px", textAlign: "center" }
      });
      panel = h(
        "div",
        {
          style: {
            display: "none",
            position: "fixed",
            right: "16px",
            top: "50%",
            transform: "translateY(-50%)",
            width: "390px",
            maxWidth: "calc(100vw - 32px)",
            maxHeight: "92vh",
            overflowY: "auto",
            borderRadius: "12px",
            boxShadow: "0 12px 36px rgba(0, 0, 0, 0.3)",
            padding: "16px",
            boxSizing: "border-box",
            fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
          }
        },
        [headerRow, nameRow, textArea, metaBar, settingBox, btnGroup, statusDiv]
      );
      const dialogCtrl = createDialogController({
        panelEl: panel,
        fallbackTriggerEl: toggleBtn,
        titleId: "txt-panel-title"
      });
      dockBtn = h("button", {
        id: adapter.buttonId,
        type: "button",
        className: "txt-composer-dock-btn hidden",
        text: t(adapter.dockLabelKey),
        title: t("dockTooltip")
      });
      dockBtn.addEventListener("pointerdown", (e) => e.preventDefault());
      dockBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        triggerActivePasteAsFile();
      });
      shadow.appendChild(dockBtn);
      shadow.appendChild(toggleBtn);
      shadow.appendChild(panel);
      let lastAppliedDark = null;
      let lastStatusError = false;
      function applyTheme() {
        const dark = isPageDark(adapter.themeExtraSelectors || ["main"]);
        lastAppliedDark = dark;
        host.dataset.theme = dark ? "dark" : "light";
        const th = dark ? palette.dark : palette.light;
        panel.style.backgroundColor = th.bgPanel;
        panel.style.color = th.textMain;
        panel.style.border = `1px solid ${th.borderCol}`;
        panel.style.colorScheme = dark ? "dark" : "light";
        versionSmall.style.color = th.textMuted;
        closeBtn.style.color = th.textMuted;
        metaBar.style.color = th.textMuted;
        for (const el of [fileNameInput, extSelect, thresholdInput]) {
          el.style.backgroundColor = th.bgInput;
          el.style.color = th.textMain;
          el.style.border = `1px solid ${th.borderIn}`;
          el.style.colorScheme = dark ? "dark" : "light";
        }
        textArea.style.backgroundColor = th.bgPanel;
        textArea.style.color = th.textMain;
        textArea.style.border = `1px solid ${th.borderIn}`;
        textArea.style.colorScheme = dark ? "dark" : "light";
        settingBox.style.backgroundColor = th.bgSubtle;
        settingBox.style.color = th.textMain;
        advancedToggleBtn.style.color = th.textMuted;
        advancedToggleBtn.style.borderTop = `1px solid ${th.borderCol}`;
        for (const container of [segContainer, langSegContainer, placementBar.controlsEl]) {
          container.style.backgroundColor = th.segBg;
          container.style.borderRadius = "6px";
          container.style.padding = "2px";
        }
        clipBtn.style.backgroundColor = th.bgSubtle;
        clipBtn.style.color = th.textMain;
        clipBtn.style.border = `1px solid ${th.borderIn}`;
        for (const btn of modeBtns) {
          const active = btn.dataset.mode === config.uploadMode;
          btn.style.backgroundColor = active ? th.segActive : "transparent";
          btn.style.color = active ? th.textMain : th.textMuted;
          btn.style.boxShadow = active ? "0 1px 3px rgba(0,0,0,0.16)" : "none";
        }
        for (const btn of langBtns) {
          const active = btn.dataset.lang === config.lang;
          btn.style.backgroundColor = active ? th.segActive : "transparent";
          btn.style.color = active ? th.textMain : th.textMuted;
          btn.style.boxShadow = active ? "0 1px 3px rgba(0,0,0,0.16)" : "none";
        }
        for (const btn of placementBar.allButtons) {
          const active = btn.dataset.edge && btn.dataset.edge === config.btnEdge;
          btn.style.backgroundColor = active ? th.segActive : "transparent";
          btn.style.color = active ? th.textMain : th.textMuted;
          btn.style.boxShadow = active ? "0 1px 3px rgba(0,0,0,0.16)" : "none";
        }
        if (statusDiv.textContent) {
          statusDiv.style.color = lastStatusError ? th.errorFg : th.accentFg;
        }
      }
      function updateModeUI() {
        dropBtn.textContent = config.uploadMode === "drop" ? t("submitBtnDrop") : t("submitBtnPaste");
        modeSegGroup.syncPressed(config.uploadMode);
        langSegGroup.syncPressed(config.lang, (btn) => btn.dataset.lang);
        placementBar.syncState();
        applyTheme();
      }
      function setStatus(msg, isError = false) {
        lastStatusError = Boolean(isError);
        const dark = isPageDark(adapter.themeExtraSelectors || ["main"]);
        const th = dark ? palette.dark : palette.light;
        statusDiv.style.color = isError ? th.errorFg : th.accentFg;
        statusDiv.setAttribute("role", isError ? "alert" : "status");
        statusDiv.setAttribute("aria-live", isError ? "assertive" : "polite");
        statusDiv.textContent = msg;
        if (msg) {
          if (isError) liveRegion.announceAssertive(msg);
          else liveRegion.announcePolite(msg);
        }
      }
      let metaDebounceTimer = null;
      function computeMetaNow() {
        const val = textArea.value;
        if (!val) {
          metaCount.textContent = t("metaEmpty");
          return;
        }
        const lines = countLinesFast(val);
        metaCount.textContent = t("metaStats", {
          chars: val.length.toLocaleString(),
          lines,
          size: formatBytes(val)
        });
      }
      function updateMeta() {
        const len = textArea.value.length;
        if (len > 1e4) {
          if (metaDebounceTimer) clearTimeout(metaDebounceTimer);
          metaDebounceTimer = setTimeout(computeMetaNow, 100);
        } else {
          computeMetaNow();
        }
      }
      let autoCloseTimer = null;
      const clearAutoClose = () => {
        if (autoCloseTimer) {
          clearTimeout(autoCloseTimer);
          autoCloseTimer = null;
        }
      };
      function positionPanel(marginPx = 14) {
        positionPanelNearDock(panel, {
          edge: config.btnEdge,
          pct: config.btnPosPct,
          manuallyDragged: panelManuallyDragged,
          marginPx,
          defaultWidth: 390,
          defaultHeight: 360
        });
      }
      function openPanel(triggerEl = null) {
        clearAutoClose();
        dialogCtrl.recordTrigger(triggerEl);
        panelManuallyDragged = false;
        applyTheme();
        setStatus("");
        panel.style.display = "block";
        toggleBtn.style.display = "none";
        positionPanel();
        textArea.focus({ preventScroll: true });
      }
      function closePanel(skipFocusRestore = false) {
        clearAutoClose();
        const wasOpen = panel.style.display !== "none";
        panel.style.display = "none";
        toggleBtn.style.display = "block";
        applyDockTabPosition(toggleBtn, config.btnEdge, config.btnPosPct);
        if (wasOpen) dialogCtrl.restoreFocus(skipFocusRestore);
      }
      function applyLocaleUI() {
        panelTitleSpan.textContent = t(adapter.panelTitleKey);
        headerRow.title = t("panelHeaderTitle");
        toggleBtn.textContent = t("sideTabText");
        toggleBtn.title = t("sideTabTitle");
        toggleBtn.setAttribute("aria-label", t("sideTabAria"));
        closeBtn.title = t("closeBtnTitle");
        closeBtn.setAttribute("aria-label", t("closeBtnAria"));
        fileNameInput.placeholder = t("fileNamePlaceholder");
        fileNameInput.setAttribute("aria-label", t("fileNameLabel"));
        extSelect.title = t("extSelectTitle");
        extSelect.setAttribute("aria-label", t("extSelectLabel"));
        textArea.placeholder = t("textareaPlaceholder");
        textArea.setAttribute("aria-label", t("textareaLabel"));
        clearBtn.textContent = t("clearBtn");
        modeLabelSpan.textContent = t("modeLabel");
        modeSegGroup.setAriaLabel(t("modeGroupAria"));
        for (const btn of modeBtns) {
          btn.textContent = t(btn.dataset.labelKey);
          btn.title = t(btn.dataset.tipKey);
        }
        langLabelSpan.textContent = t("langLabel");
        langSegGroup.setAriaLabel(t("langGroupAria"));
        for (const btn of langBtns) {
          btn.textContent = t(btn.dataset.labelKey);
        }
        advancedLabelSpan.textContent = t("advancedToggle");
        advancedToggleBtn.title = t("advancedToggleTitle");
        autoLabelSpan.textContent = t("autoInterceptLabel");
        autoRow.title = t("autoInterceptTitle");
        thresholdPrefixSpan.textContent = t("thresholdPrefix");
        thresholdSuffixSpan.textContent = t("thresholdSuffix");
        thresholdInput.setAttribute("aria-label", t("thresholdAria"));
        clipBtn.textContent = t("clipBtn");
        clipBtn.title = t("clipBtnTitle");
        dropBtn.title = t("submitBtnTitle");
        dockBtn.textContent = t(adapter.dockLabelKey);
        dockBtn.title = t("dockTooltip");
        placementBar.updateLocale();
        computeMetaNow();
        updateModeUI();
        requestAnimationFrame(() => {
          syncComposerDock();
          dispatchDockSyncEvent(adapter.dockSyncEvent);
        });
      }
      const mountParent = document.body || document.documentElement;
      if (mountParent) mountParent.appendChild(host);
      applyLocaleUI();
      applyDockTabPosition(toggleBtn, config.btnEdge, config.btnPosPct);
      window.addEventListener("resize", () => {
        requestAnimationFrame(() => {
          applyDockTabPosition(toggleBtn, config.btnEdge, config.btnPosPct);
          if (panel.style.display !== "none") positionPanel();
        });
      });
      for (const evtName of ["paste", "keydown", "keyup", "input"]) {
        panel.addEventListener(evtName, (e) => e.stopPropagation(), false);
      }
      for (const btn of modeBtns) {
        btn.addEventListener("click", () => {
          config.uploadMode = btn.dataset.mode;
          if (config.uploadMode !== "auto") {
            preferredStrategy = config.uploadMode;
            config.lastStrategy = config.uploadMode;
          }
          updateModeUI();
          saveConfig();
        });
      }
      attachEdgeDockDrag(toggleBtn, {
        thresholdPx: 4,
        getPct: () => config.btnPosPct,
        onSnap: (nextEdge, nextPct) => {
          config.btnEdge = nextEdge;
          config.btnPosPct = nextPct;
          applyDockTabPosition(toggleBtn, nextEdge, nextPct);
          saveConfig();
          placementBar.syncState();
          applyTheme();
        }
      });
      attachTabKeyboardNudge(toggleBtn, {
        getState: () => ({ edge: config.btnEdge, pct: config.btnPosPct }),
        setState: (nextEdge, nextPct) => {
          config.btnEdge = nextEdge;
          config.btnPosPct = nextPct;
          applyDockTabPosition(toggleBtn, nextEdge, nextPct);
          saveConfig();
          placementBar.syncState();
          applyTheme();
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
      attachPanelDrag(headerRow, panel, {
        ignoreSelector: "button, input, textarea, select, a, label",
        marginPx: 14,
        thresholdPx: 5,
        onDragStart: () => {
          panelManuallyDragged = true;
        }
      });
      attachPanelKeyboardNudge(headerRow, panel, {
        marginPx: 14,
        onMoved: (x, y) => {
          panelManuallyDragged = true;
          liveRegion.announcePolite(t("panelMovedAnnouncement", { x, y }));
        }
      });
      toggleBtn.addEventListener("click", (e) => {
        e.preventDefault();
        const until = Number(toggleBtn.dataset.bcSuppressUntil || 0);
        if (until && performance.now() < until) return;
        openPanel(toggleBtn);
      });
      closeBtn.addEventListener("click", () => closePanel());
      extSelect.addEventListener("change", () => {
        config.ext = extSelect.value;
        saveConfig();
      });
      autoCheckbox.addEventListener("change", () => {
        config.autoIntercept = autoCheckbox.checked;
        saveConfig();
      });
      thresholdInput.addEventListener("change", () => {
        const val = parseInt(thresholdInput.value, 10);
        config.threshold = Number.isFinite(val) ? Math.min(MAX_AUTO_THRESHOLD, Math.max(MIN_AUTO_THRESHOLD, val)) : defaultConfig.threshold;
        thresholdInput.value = String(config.threshold);
        saveConfig();
      });
      textArea.addEventListener("input", updateMeta);
      clearBtn.addEventListener("click", () => {
        textArea.value = "";
        fileNameInput.value = "";
        computeMetaNow();
        setStatus("");
        textArea.focus();
      });
      async function handleManualSubmit() {
        const content = textArea.value;
        if (!content.trim()) {
          setStatus(t("manualEmpty"), true);
          return;
        }
        await attachTextAsFile(content, {
          customName: fileNameInput.value,
          onSuccess: (finalName) => {
            setStatus(t("manualSuccess", { name: finalName }));
            textArea.value = "";
            fileNameInput.value = "";
            computeMetaNow();
            clearAutoClose();
            autoCloseTimer = setTimeout(() => closePanel(true), 550);
          },
          onFail: () => {
            setStatus(t("manualFail"), true);
          }
        });
      }
      dropBtn.addEventListener("click", handleManualSubmit);
      clipBtn.addEventListener("click", () => {
        triggerActivePasteAsFile(
          fileNameInput.value,
          (finalName) => {
            setStatus(t("clipSuccess", { name: finalName }));
            fileNameInput.value = "";
            clearAutoClose();
            autoCloseTimer = setTimeout(() => closePanel(true), 550);
          },
          () => {
            setStatus(t("clipFail"), true);
          }
        );
      });
      panel.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          handleManualSubmit();
        }
      });
      const themeWatcher = createThemeWatcher(() => {
        const nextDark = isPageDark(adapter.themeExtraSelectors || ["main"]);
        if (lastAppliedDark !== null && nextDark === lastAppliedDark) return;
        applyTheme();
      });
      themeWatcher.start();
      return {
        openPanel,
        closePanel,
        isPanelOpen: () => panel.style.display !== "none",
        startThemeWatch: () => themeWatcher.start(),
        stopThemeWatch: () => themeWatcher.stop(),
        refreshTheme: () => applyTheme()
      };
    }
    let dockSyncRafId = 0;
    let lastDockKey = "";
    let missingEditorSince = 0;
    const boxWatcher = createComposerBoxWatcher(adapter.shellSelectors, () => scheduleDockSync());
    function hideDockBtn() {
      if (!dockBtn) return;
      if (!dockBtn.classList.contains("hidden")) dockBtn.classList.add("hidden");
      lastDockKey = "hidden";
    }
    function syncComposerDock() {
      const mountParent = document.body || document.documentElement;
      if (host && mountParent && !host.isConnected) mountParent.appendChild(host);
      if (!dockBtn) return "none";
      const editor = adapter.findEditor();
      const box = editor ? adapter.findComposerBox(editor) : null;
      if (!editor || !box) {
        boxWatcher.watch(null);
        const now = performance.now();
        if (!missingEditorSince) missingEditorSince = now;
        if (now - missingEditorSince >= 1500) hideDockBtn();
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
      const btnW = dockBtn.offsetWidth || Math.round(dockBtn.getBoundingClientRect().width) || 96;
      const btnH = dockBtn.offsetHeight || Math.round(dockBtn.getBoundingClientRect().height) || 26;
      const bcHost = document.getElementById(adapter.blockClipHostId);
      const bcWidth = Number(bcHost?.dataset?.bcDockWidth || 0);
      const { x, y } = adapter.computeDockCoords({ box, rect, vw, vh, btnW, btnH, bcWidth });
      const key = `${x},${y},${btnW}`;
      if (dockBtn.classList.contains("hidden")) dockBtn.classList.remove("hidden");
      if (key !== lastDockKey) {
        dockBtn.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        lastDockKey = key;
      }
      return "docked";
    }
    function scheduleDockSync() {
      if (dockSyncRafId || document.hidden) return;
      dockSyncRafId = requestAnimationFrame(() => {
        dockSyncRafId = 0;
        syncComposerDock();
      });
    }
    function boot() {
      if (document.getElementById(adapter.hostId)) return;
      const ui = buildSidePanel();
      let domObs = null;
      let domObsStopTimer = 0;
      const stopDomWatch = () => {
        if (domObsStopTimer) {
          clearTimeout(domObsStopTimer);
          domObsStopTimer = 0;
        }
        if (domObs) domObs.disconnect();
      };
      const startDomWatch = (windowMs = 6e3) => {
        if (document.hidden) return;
        if (!domObs) domObs = new MutationObserver(() => scheduleDockSync());
        try {
          domObs.observe(document.body || document.documentElement, { childList: true, subtree: true });
        } catch {
        }
        if (domObsStopTimer) clearTimeout(domObsStopTimer);
        domObsStopTimer = setTimeout(stopDomWatch, windowMs);
      };
      window.addEventListener(
        "keydown",
        (e) => {
          if (e.repeat) return;
          const key = (e.key || "").toLowerCase();
          const code = e.code || "";
          if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (code === "KeyT" || key === "t")) {
            e.preventDefault();
            e.stopPropagation();
            if (ui.isPanelOpen()) ui.closePanel();
            else ui.openPanel();
            return;
          }
          if (e.key === "Escape" && ui.isPanelOpen()) {
            if (e.isComposing || e.key === "Process") return;
            e.preventDefault();
            e.stopPropagation();
            ui.closePanel();
            return;
          }
          const primaryMod = IS_MAC ? e.metaKey || e.ctrlKey : e.ctrlKey;
          if ((primaryMod && e.shiftKey && !e.altKey || e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey) && (code === "KeyV" || key === "v")) {
            const active = deepActiveElement();
            if (host && active && host.contains(active)) return;
            e.preventDefault();
            e.stopPropagation();
            triggerActivePasteAsFile();
          }
        },
        true
      );
      window.addEventListener(
        "paste",
        (e) => {
          if (uploadEngine.isDispatchingSynthetic() || !e.isTrusted) return;
          if (!config.autoIntercept) return;
          if (host && isNode(e.target) && (e.target === host || host.contains(e.target))) return;
          const editor = adapter.findEditor();
          if (!editor) return;
          const target = e.target;
          if (!isNode(target) || target !== editor && !editor.contains(target)) return;
          const cd = e.clipboardData;
          if (!cd) return;
          const text = cd.getData("text/plain");
          if (!text || text.length < config.threshold) return;
          if (isBlockClipAutoInterceptActive(adapter.blockClipHostId) && estimateBlockClipForChat(text).match) {
            return;
          }
          e.preventDefault();
          e.stopImmediatePropagation();
          attachTextAsFile(text);
        },
        true
      );
      window.addEventListener("resize", scheduleDockSync);
      window.addEventListener("scroll", scheduleDockSync, true);
      window.addEventListener("focusin", scheduleDockSync, true);
      window.addEventListener("popstate", () => {
        startDomWatch(8e3);
        scheduleDockSync();
      });
      window.addEventListener("hashchange", () => {
        startDomWatch(8e3);
        scheduleDockSync();
      });
      window.addEventListener(adapter.dockSyncEvent, scheduleDockSync);
      document.addEventListener(
        "click",
        (e) => {
          if (host && isNode(e.target) && (e.target === host || host.contains(e.target))) return;
          startDomWatch(3500);
          scheduleDockSync();
        },
        true
      );
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
          stopDomWatch();
          ui.stopThemeWatch();
        } else {
          ui.startThemeWatch();
          ui.refreshTheme();
          startDomWatch(4e3);
          scheduleDockSync();
        }
      });
      startDomWatch(8e3);
      syncComposerDock();
      setTimeout(syncComposerDock, 600);
      setTimeout(syncComposerDock, 1800);
    }
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", boot, { once: true });
    } else {
      boot();
    }
  }

  // userscript/src/entries/paste-as-file-gemini.js
  runPasteAsFile(createGeminiPasteAdapter());
})();
