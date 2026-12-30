// ==UserScript==
// @name         剪贴板/长文本转文件粘贴助手 (Gemini & AI Studio 全浏览器丝滑终极版 Pro)
// @namespace    https://serdarvural.dev/userscripts
// @version      8.3.11
// @description  全原生 DOM 构建(100% 兼容 TrustedHTML CSP)：融合【Shadow DOM 对话框外框磁吸秒传】+【四边半隐藏悬浮面板】+【原生超长粘贴自动转附件】+【与 BlockClip 双脚本并排防卡顿协同】，支持粘贴模式(零遮罩闪烁)/拖拽模式/自动兜底切换。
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

"use strict";
(() => {
  // userscript/src/shared/env.js
  var hasWindow = typeof window !== "undefined";
  var hasNavigator = typeof navigator !== "undefined";
  var IS_FIREFOX = hasNavigator ? /firefox/i.test(navigator.userAgent || "") : false;
  var IS_MAC = hasNavigator ? /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "") : false;
  var rawWin = hasWindow ? typeof unsafeWindow !== "undefined" && (unsafeWindow.wrappedJSObject || unsafeWindow) || window.wrappedJSObject || window : globalThis;
  var unwrap = (el) => el?.wrappedJSObject ? el.wrappedJSObject : el;
  var noop = () => {
  };
  var isNode = (n) => Boolean(n) && typeof n.nodeType === "number";
  var isElement = (n) => isNode(n) && n.nodeType === 1;
  var SHARED_ENCODER = new TextEncoder();
  function utf8ByteLength(str) {
    if (!str) return 0;
    let bytes = 0;
    for (let i = 0, n = str.length; i < n; i++) {
      const c = str.charCodeAt(i);
      if (c < 128) {
        bytes += 1;
      } else if (c < 2048) {
        bytes += 2;
      } else if (c >= 55296 && c <= 56319 && i + 1 < n) {
        const next = str.charCodeAt(i + 1);
        if (next >= 56320 && next <= 57343) {
          bytes += 4;
          i++;
        } else {
          bytes += 3;
        }
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }
  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    const k = 1024;
    const sizes = ["B", "KB", "MB", "GB", "TB"];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
    return `${parseFloat((bytes / k ** i).toFixed(2))} ${sizes[i]}`;
  }
  function nextFrame() {
    if (typeof requestAnimationFrame !== "function") {
      return new Promise((resolve) => setTimeout(resolve, 0));
    }
    return Promise.race([
      new Promise((resolve) => requestAnimationFrame(() => resolve())),
      new Promise((resolve) => setTimeout(resolve, 60))
    ]);
  }

  // userscript/src/shared/dom.js
  function h(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === void 0 || v === null) continue;
      if (k === "style" && typeof v === "object") Object.assign(node.style, v);
      else if (k === "text") node.textContent = String(v);
      else if (k === "className") node.className = v;
      else if (k === "checked" || k === "disabled" || k === "value") node[k] = v;
      else node.setAttribute(k, String(v));
    }
    for (const c of children) {
      if (c === null || c === void 0 || c === false) continue;
      node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return node;
  }
  function isEditableElement(el) {
    if (!isElement(el)) return false;
    const tag = el.tagName;
    if (tag === "TEXTAREA") return !el.disabled && !el.readOnly;
    if (tag === "INPUT") {
      const type = (el.type || "text").toLowerCase();
      if (["button", "submit", "reset", "checkbox", "radio", "file", "range", "color"].includes(type)) return false;
      return !el.disabled && !el.readOnly;
    }
    return Boolean(el.isContentEditable);
  }
  function clipboardHasFile(cd) {
    if (!cd) return false;
    try {
      if (cd.files && cd.files.length > 0) return true;
      if (cd.items) {
        for (const item of Array.from(cd.items)) {
          if (item && item.kind === "file") return true;
        }
      }
    } catch {
    }
    return false;
  }
  function deepActiveElement() {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) {
      active = active.shadowRoot.activeElement;
    }
    return active;
  }
  function isVisibleOnce(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    try {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
      if (parseFloat(cs.opacity) <= 0.01) return false;
    } catch {
    }
    return true;
  }
  function lastVisible(selectors, excludeSelector = null, root = document) {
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
        if (isVisibleOnce(node)) return node;
      }
    }
    return null;
  }
  function escapeCssAttrValue(str) {
    return String(str).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n\f]/g, " ");
  }
  function buildFileAttrSelector(primaryValue, secondaryValue) {
    const parts = [];
    if (primaryValue) {
      const esc = escapeCssAttrValue(primaryValue);
      parts.push(`[title*="${esc}"]`, `[aria-label*="${esc}"]`);
    }
    if (secondaryValue) {
      const esc = escapeCssAttrValue(secondaryValue);
      parts.push(`[title*="${esc}"]`, `[aria-label*="${esc}"]`);
    }
    return parts.join(", ");
  }
  function isEventFromHost(e, hostEl) {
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
        let cur2 = editor;
        let visualCard = null;
        for (let depth = 0; depth < 8 && cur2 && cur2 !== document.body && cur2.tagName !== "MAIN"; depth++) {
          if (cur2 !== editor && isReasonable(cur2) && hasVisualCardBox(cur2)) {
            visualCard = cur2;
          }
          if (cur2 === outer) break;
          cur2 = cur2.parentElement;
        }
        if (visualCard) return visualCard;
      }
      const outerRect = outer.getBoundingClientRect();
      if (outerRect.width <= vw * 0.88) return outer;
      let cur = editor.parentElement;
      let best = outer;
      while (cur && cur !== outer) {
        if (isReasonable(cur)) {
          const cr = cur.getBoundingClientRect();
          if (cr.width >= 240 && cr.width < outerRect.width - 24 && cr.height >= outerRect.height * 0.7) {
            best = cur;
          }
        }
        cur = cur.parentElement;
      }
      return best;
    }
    if (isReasonable(editor.parentElement)) return editor.parentElement;
    return isReasonable(editor) ? editor : null;
  }

  // userscript/src/adapters/gemini.js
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
  function createGeminiAdapter() {
    const isGemini = typeof location !== "undefined" ? location.hostname.includes("gemini.google.com") : true;
    const isAiStudio = !isGemini;
    const geminiSite = {
      defaultStrategy: "paste",
      strategyOrder: ["paste", "drop", "input"],
      findEditor: () => {
        const active = document.activeElement;
        if (active && isVisibleOnce(active) && GEMINI_EDITOR_SELECTORS.some((s) => active.matches?.(s))) {
          return active;
        }
        return lastVisible(GEMINI_EDITOR_SELECTORS);
      },
      findComposerBox: (editor) => resolveCompactComposerBox(editor, [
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
      ]),
      findDropTarget: (editor) => document.querySelector("[xapfileselectordropzone]") || editor?.closest('[data-testid="vega-composer"]') || editor?.closest(".text-input-field") || editor?.closest("rich-textarea") || editor,
      findUploadScope: (editor) => {
        const explicit = editor.closest('[data-testid="vega-composer"]') || editor.closest('[data-testid="vega-shell"]') || editor.closest("input-container") || editor.closest("fieldset") || editor.closest(".input-area-container") || editor.closest("form");
        if (explicit) return explicit;
        let el = editor;
        for (let i = 0; i < 5 && el.parentElement; i++) {
          if (el.parentElement === document.body || el.parentElement.tagName === "MAIN") break;
          el = el.parentElement;
        }
        return el || document.body;
      }
    };
    const aiStudioSite = {
      defaultStrategy: "paste",
      strategyOrder: ["paste", "drop", "input"],
      findEditor: () => {
        const active = document.activeElement;
        if (active && isVisibleOnce(active) && !active.closest("ms-system-instructions") && AISTUDIO_EDITOR_SELECTORS.some((s) => active.matches?.(s))) {
          return active;
        }
        return lastVisible(AISTUDIO_EDITOR_SELECTORS, "ms-system-instructions");
      },
      findComposerBox: (editor) => resolveCompactComposerBox(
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
      ),
      findDropTarget: (editor) => document.querySelector("[xapfileselectordropzone]") || editor?.closest(".prompt-box-container") || editor?.closest("ms-prompt-box") || editor?.closest("ms-prompt-input-wrapper") || editor?.closest("ms-chunk-editor") || document.querySelector("ms-chunk-editor") || editor,
      findUploadScope: (editor) => editor.closest(".prompt-box-container") || editor.closest("ms-prompt-box") || editor.closest("ms-prompt-input-wrapper") || editor.closest("ms-chunk-input") || editor.closest("footer") || editor.closest("ms-chunk-editor") || document.body
    };
    const site = isGemini ? geminiSite : aiStudioSite;
    return {
      platform: "gemini",
      isGemini,
      isAiStudio,
      tagLabel: isAiStudio ? "AI Studio" : "Gemini",
      ids: {
        zipHostId: "blockclip-to-zip-root",
        zipInlineBtnId: "blockclip-paste-as-zip-btn",
        pasteHostId: "gemini-txt-helper-host",
        pasteInlineBtnId: "gemini-paste-as-file-btn",
        dockSyncEvent: "blockclip-gemini-dock-sync"
      },
      site,
      shellSelectors: 'main, chat-app, ms-app, [data-testid="vega-shell"], .chunk-editor-main',
      parentDepth: 4,
      uploaderHintSelector: 'input-container, .input-area-container, ms-prompt-box, ms-prompt-input-wrapper, ms-chunk-input, ms-chunk-editor, [class*="upload" i], [data-test-id*="upload" i]',
      themeOptions: {
        rootFirst: false,
        fallbackSelector: "chat-app, ms-app, main",
        checkLightToken: false
      },
      themeAttributeFilter: ["class", "data-theme", "data-color-scheme"],
      zipPreviewSelector: [
        "uploader-file-preview",
        '[data-test-id*="file-preview"]',
        "ms-prompt-media",
        "ms-file-chip",
        "ms-media-chip",
        "ms-chunk-media"
      ].join(","),
      pastePreviewSelector: [
        "uploader-file-preview",
        "file-preview",
        '[data-test-id*="file-preview"]',
        '[data-test-id*="attachment"]',
        "ms-prompt-media",
        "ms-file-chip",
        "ms-media-chip",
        "ms-chunk-media"
      ].join(","),
      pasteProgressSelector: '[role="progressbar"], mat-progress-bar, mat-progress-spinner, mat-spinner',
      computeZipDockPosition: ({ box, rect, vw, vh, btnW, btnH }) => {
        const padLeft = isAiStudio && !hasVisualCardBox(box) ? parseFloat(getComputedStyle(box).paddingLeft) || 0 : 0;
        const rawX = rect.left + padLeft;
        const spaceBelow = vh - rect.bottom;
        let rawY = spaceBelow >= btnH + 4 ? Math.min(rect.bottom + 8, vh - btnH - 4) : rect.top - btnH - 8;
        if (rawY < 8) rawY = Math.min(rect.bottom + 6, vh - btnH - 4);
        const x = Math.round(Math.min(Math.max(8, rawX), Math.max(8, vw - btnW - 8)));
        const y = Math.round(Math.min(Math.max(8, rawY), Math.max(8, vh - btnH - 4)));
        return { x, y, key: `${x},${y},${btnW}` };
      },
      computePasteDockPosition: ({ box, rect, vw, vh, btnW, btnH }) => {
        const bcHost = document.getElementById("blockclip-to-zip-root");
        const bcWidth = bcHost ? Number(bcHost.dataset.bcDockWidth) || 0 : 0;
        const leftOffset = bcWidth > 0 ? bcWidth + 6 : 0;
        const padLeft = isAiStudio && !hasVisualCardBox(box) ? parseFloat(getComputedStyle(box).paddingLeft) || 0 : 0;
        const rawX = rect.left + padLeft + leftOffset;
        const spaceBelow = vh - rect.bottom;
        let rawY = spaceBelow >= btnH + 4 ? Math.min(rect.bottom + 8, vh - btnH - 4) : rect.top - btnH - 8;
        if (rawY < 8) rawY = Math.min(rect.bottom + 6, vh - btnH - 4);
        const x = Math.round(Math.min(Math.max(8, rawX), Math.max(8, vw - btnW - 8)));
        const y = Math.round(Math.min(Math.max(8, rawY), Math.max(8, vh - btnH - 4)));
        return { x, y, key: `${x},${y},${btnW},${bcWidth}` };
      }
    };
  }

  // userscript/src/shared/blockclip-detect.js
  var BC_HEADER_RE = /^File:\s*(.+?)(?:\s*\((lines?\s*[\d\s,-]+)\))?\s*$/i;
  var BC_FENCE_START_RE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/;
  var SINGLE_FILE_INTERCEPT_MIN_CHARS = 4096;
  function matchFenceStart(line) {
    if (!line) return null;
    const m = line.match(BC_FENCE_START_RE);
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
  function estimateBlockClipForChat(text) {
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
      const fileMatch = line.match(BC_HEADER_RE);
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
    if (headerCount === 1 && uniquePaths.size === 1 && fencedHeaderCount === 1 && text.length >= SINGLE_FILE_INTERCEPT_MIN_CHARS && firstNonEmptyLine && BC_HEADER_RE.test(firstNonEmptyLine)) {
      return { match: true, estimatedFiles: 1 };
    }
    return { match: false, estimatedFiles: 0 };
  }
  function looksLikeBlockClipText(text) {
    return estimateBlockClipForChat(text).match;
  }

  // userscript/src/shared/clipboard.js
  async function readClipboardActive(options = {}) {
    const { onFirefoxPrompt } = options;
    try {
      if (typeof GM !== "undefined" && GM && typeof GM.getClipboard === "function") {
        const text = await GM.getClipboard("text/plain");
        if (typeof text === "string") return text;
      }
    } catch {
    }
    try {
      if (typeof GM_getClipboard === "function") {
        const text = await GM_getClipboard("text/plain");
        if (typeof text === "string") return text;
      }
    } catch {
    }
    if (navigator.clipboard && typeof navigator.clipboard.readText === "function") {
      const t0 = performance.now();
      const text = await navigator.clipboard.readText();
      if (IS_FIREFOX && typeof onFirefoxPrompt === "function" && performance.now() - t0 > 350) {
        onFirefoxPrompt();
      }
      return text;
    }
    throw new Error("CLIPBOARD_UNAVAILABLE");
  }

  // userscript/src/shared/dock.js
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
  function positionPanelNearDock(panelEl, options = {}) {
    if (!panelEl) return;
    const {
      edge = "right",
      posPct = 50,
      marginPx = 14,
      defaultWidth = 445,
      defaultHeight = 360,
      manuallyDragged = false
    } = options;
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
      top = posPct / 100 * vh - h2 / 2;
    } else if (edge === "right") {
      left = vw - w - marginPx;
      top = posPct / 100 * vh - h2 / 2;
    } else if (edge === "top") {
      left = posPct / 100 * vw - w / 2;
      top = marginPx;
    } else {
      left = posPct / 100 * vw - w / 2;
      top = vh - h2 - marginPx;
    }
    const clampedLeft = Math.min(Math.max(marginPx, left), Math.max(marginPx, vw - w - marginPx));
    const clampedTop = Math.min(Math.max(marginPx, top), Math.max(marginPx, vh - h2 - marginPx));
    panelEl.style.left = `${Math.round(clampedLeft)}px`;
    panelEl.style.top = `${Math.round(clampedTop)}px`;
    panelEl.style.right = "auto";
    panelEl.style.bottom = "auto";
  }
  function createComposerDockController(options) {
    const {
      getHost,
      getDockBtn,
      findEditor,
      findComposerBox,
      computeDockPosition,
      shellSelectors = "main, aside, nav",
      parentDepth = 4,
      missingEditorGraceMs = 350,
      defaultBtnWidth = 104,
      defaultBtnHeight = 26,
      onDockHidden = null,
      onDocked = null
    } = options;
    let boxResizeObserver = null;
    let observedComposerBox = null;
    let missingEditorSince = 0;
    let lastDockKey = "";
    let dockSyncRafId = 0;
    if (typeof ResizeObserver === "function") {
      boxResizeObserver = new ResizeObserver(() => {
        scheduleDockSync();
      });
    }
    function hideDockBtn() {
      const dockBtn = getDockBtn();
      if (!dockBtn) return;
      if (!dockBtn.classList.contains("hidden")) dockBtn.classList.add("hidden");
      lastDockKey = "hidden";
      onDockHidden?.();
    }
    function watchComposerBox(box) {
      if (observedComposerBox === box) return;
      if (boxResizeObserver) {
        boxResizeObserver.disconnect();
        if (box?.isConnected) {
          try {
            boxResizeObserver.observe(box);
            let p = box.parentElement;
            for (let i = 0; i < parentDepth && p && p !== document.body; i++) {
              const pr = p.getBoundingClientRect();
              if (pr.width > 0 && pr.height > 0) {
                boxResizeObserver.observe(p);
                break;
              }
              p = p.parentElement;
            }
            for (const shell of document.querySelectorAll(shellSelectors)) {
              if (shell && shell !== box) boxResizeObserver.observe(shell);
            }
          } catch {
          }
        }
      }
      observedComposerBox = box || null;
    }
    function syncComposerDock(forceNotify = false) {
      const hostEl = getHost();
      const mountParent = document.body || document.documentElement;
      if (hostEl && mountParent && !hostEl.isConnected) mountParent.appendChild(hostEl);
      const dockBtn = getDockBtn();
      if (!dockBtn) return "none";
      const editor = findEditor();
      const box = editor ? findComposerBox(editor) : null;
      if (!editor || !box) {
        watchComposerBox(null);
        const now = performance.now();
        if (!missingEditorSince) missingEditorSince = now;
        if (now - missingEditorSince >= missingEditorGraceMs) hideDockBtn();
        return "none";
      }
      missingEditorSince = 0;
      watchComposerBox(box);
      const rect = box.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        hideDockBtn();
        return "none";
      }
      const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
      const vh = window.innerHeight || document.documentElement.clientHeight || 800;
      const btnW = dockBtn.offsetWidth || Math.round(dockBtn.getBoundingClientRect().width) || defaultBtnWidth;
      const btnH = dockBtn.offsetHeight || Math.round(dockBtn.getBoundingClientRect().height) || defaultBtnHeight;
      const { x, y, key } = computeDockPosition({ box, rect, vw, vh, btnW, btnH });
      if (dockBtn.classList.contains("hidden")) dockBtn.classList.remove("hidden");
      if (key !== lastDockKey) {
        dockBtn.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        lastDockKey = key;
      }
      onDocked?.(btnW, forceNotify);
      return "docked";
    }
    function scheduleDockSync() {
      if (dockSyncRafId) return;
      dockSyncRafId = requestAnimationFrame(() => {
        dockSyncRafId = 0;
        syncComposerDock();
      });
    }
    function cancelDockSyncRaf() {
      if (dockSyncRafId) {
        cancelAnimationFrame(dockSyncRafId);
        dockSyncRafId = 0;
      }
    }
    function isDockHealthy() {
      const hostEl = getHost();
      const dockBtn = getDockBtn();
      return Boolean(
        observedComposerBox?.isConnected && (!hostEl || hostEl.isConnected) && !dockBtn?.classList.contains("hidden")
      );
    }
    function getObservedBox() {
      return observedComposerBox;
    }
    return {
      hideDockBtn,
      watchComposerBox,
      syncComposerDock,
      scheduleDockSync,
      cancelDockSyncRaf,
      isDockHealthy,
      getObservedBox
    };
  }

  // userscript/src/shared/lifecycle.js
  function createRouteLifecycle(options) {
    const {
      dock,
      isEventFromHost: isEventFromHost2,
      observerThrottleMs = 180,
      observerWindowMs = 4e3,
      sweepMs = 800,
      onHrefChange = null,
      onWake = null,
      onSleep = null,
      onPageHide = null,
      onBeforeUnload = null,
      onPopOrHash = null
    } = options;
    let checkQueued = false;
    let domCheckTimer = null;
    let domCheckRafId = 0;
    let lastCheckTime = 0;
    let domObserverActive = false;
    let domObserverSleepTimer = null;
    let routeClickTimers = [];
    let forceWatchUntil = 0;
    let sweepTimer = null;
    let lastHref = location.href;
    function clearRouteClickTimers() {
      for (const id of routeClickTimers) clearTimeout(id);
      routeClickTimers = [];
    }
    function clearPendingDomCheck() {
      if (domCheckTimer) {
        clearTimeout(domCheckTimer);
        domCheckTimer = null;
      }
      if (domCheckRafId) {
        cancelAnimationFrame(domCheckRafId);
        domCheckRafId = 0;
      }
      dock.cancelDockSyncRaf();
      checkQueued = false;
    }
    function stopDomObserver() {
      if (domObserverSleepTimer) {
        clearTimeout(domObserverSleepTimer);
        domObserverSleepTimer = null;
      }
      clearRouteClickTimers();
      forceWatchUntil = 0;
      clearPendingDomCheck();
      if (domObserverActive) {
        domObserver.disconnect();
        domObserverActive = false;
      }
    }
    function runMountCheck() {
      const state = dock.syncComposerDock();
      if (state === "docked" && performance.now() >= forceWatchUntil) stopDomObserver();
      return state;
    }
    function startWatchWindow(durationMs = observerWindowMs, force = false) {
      if (document.visibilityState !== "visible" || !document.body) return;
      if (force) forceWatchUntil = Math.max(forceWatchUntil, performance.now() + durationMs);
      if (!force && performance.now() >= forceWatchUntil && dock.isDockHealthy()) {
        stopDomObserver();
        return;
      }
      if (!domObserverActive) {
        domObserver.observe(document.body, { childList: true, subtree: true });
        domObserverActive = true;
      }
      if (domObserverSleepTimer) clearTimeout(domObserverSleepTimer);
      domObserverSleepTimer = setTimeout(stopDomObserver, durationMs);
    }
    const domObserver = new MutationObserver(() => {
      const hrefChanged = location.href !== lastHref;
      if (hrefChanged) {
        lastHref = location.href;
        forceWatchUntil = Math.max(forceWatchUntil, performance.now() + observerWindowMs);
        onHrefChange?.();
      }
      const inForceWindow = performance.now() < forceWatchUntil;
      if (!hrefChanged && !inForceWindow && dock.isDockHealthy()) {
        stopDomObserver();
        return;
      }
      if (checkQueued) return;
      checkQueued = true;
      const elapsed = performance.now() - lastCheckTime;
      const delay = elapsed >= observerThrottleMs ? 0 : observerThrottleMs - elapsed;
      domCheckTimer = setTimeout(() => {
        domCheckTimer = null;
        domCheckRafId = requestAnimationFrame(() => {
          domCheckRafId = 0;
          checkQueued = false;
          lastCheckTime = performance.now();
          const state = runMountCheck();
          if (performance.now() >= forceWatchUntil && state === "docked") {
            stopDomObserver();
          }
        });
      }, delay);
    });
    function onRouteOrWake(windowMs = observerWindowMs, force = false) {
      const hrefChanged = location.href !== lastHref;
      if (hrefChanged) {
        lastHref = location.href;
        onHrefChange?.();
      }
      const needForce = force || hrefChanged;
      const state = runMountCheck();
      if (needForce || state !== "docked") startWatchWindow(windowMs, needForce);
    }
    function startSweep() {
      if (sweepTimer) return;
      sweepTimer = setInterval(() => {
        if (document.visibilityState !== "visible") return;
        if (location.href !== lastHref) {
          onRouteOrWake(observerWindowMs, true);
          return;
        }
        const state = runMountCheck();
        if (state !== "docked") startWatchWindow(observerWindowMs, false);
      }, sweepMs);
    }
    function stopSweep() {
      if (sweepTimer) {
        clearInterval(sweepTimer);
        sweepTimer = null;
      }
    }
    function bindLifecycleEvents() {
      try {
        const nav = rawWin?.navigation || window.navigation;
        if (nav && typeof nav.addEventListener === "function") {
          nav.addEventListener("navigatesuccess", () => onRouteOrWake(observerWindowMs, true));
        }
      } catch {
      }
      document.addEventListener(
        "click",
        (e) => {
          const target = e.target;
          if (!isElement(target) || isEventFromHost2(e)) return;
          if (!target.closest('a[href], [role="link"], nav button, aside button, header button')) return;
          clearRouteClickTimers();
          for (const ms of [120, 360, 750]) {
            routeClickTimers.push(
              setTimeout(() => {
                onRouteOrWake(observerWindowMs, ms === 120);
              }, ms)
            );
          }
        },
        true
      );
      document.addEventListener(
        "keydown",
        (e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !isEventFromHost2(e)) {
            onRouteOrWake(2500, true);
          }
        },
        true
      );
      window.addEventListener("scroll", dock.scheduleDockSync, { passive: true });
      document.addEventListener(
        "focusin",
        (e) => {
          if (!isEventFromHost2(e)) dock.scheduleDockSync();
        },
        true
      );
      document.addEventListener(
        "transitionend",
        (e) => {
          const target = e.target;
          const box = dock.getObservedBox();
          if (!box || !isElement(target) || isEventFromHost2(e)) return;
          if (target === box || target.contains(box)) dock.scheduleDockSync();
        },
        true
      );
      window.addEventListener(
        "pagehide",
        (e) => {
          stopDomObserver();
          dock.watchComposerBox(null);
          stopSweep();
          onPageHide?.(e);
        },
        true
      );
      window.addEventListener(
        "beforeunload",
        () => {
          stopDomObserver();
          dock.watchComposerBox(null);
          stopSweep();
          onBeforeUnload?.();
        },
        true
      );
      window.addEventListener(
        "pageshow",
        () => {
          startSweep();
          onWake?.();
          onRouteOrWake(observerWindowMs);
        },
        true
      );
      for (const evtName of ["popstate", "hashchange"]) {
        window.addEventListener(
          evtName,
          () => {
            onPopOrHash?.();
            onRouteOrWake(observerWindowMs, true);
          },
          true
        );
      }
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
          startSweep();
          onWake?.();
          onRouteOrWake(observerWindowMs);
        } else {
          stopDomObserver();
          dock.watchComposerBox(null);
          stopSweep();
          onSleep?.();
        }
      });
    }
    return {
      clearRouteClickTimers,
      stopDomObserver,
      startWatchWindow,
      runMountCheck,
      onRouteOrWake,
      startSweep,
      stopSweep,
      bindLifecycleEvents
    };
  }
  function boot(initFn) {
    if (typeof window !== "undefined" && window.top !== window.self) return;
    if (document.body) {
      initFn();
    } else {
      document.addEventListener("DOMContentLoaded", initFn, { once: true });
    }
  }

  // userscript/src/shared/theme.js
  function parseBgLuma(el) {
    if (!el) return null;
    try {
      const bg = getComputedStyle(el).backgroundColor || "";
      const m = bg.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i);
      if (!m) return null;
      const alphaRaw = m[4];
      if (alphaRaw !== void 0) {
        const a = alphaRaw.endsWith("%") ? parseFloat(alphaRaw) / 100 : parseFloat(alphaRaw);
        if (a <= 0.05) return null;
      }
      return 0.299 * parseFloat(m[1]) + 0.587 * parseFloat(m[2]) + 0.114 * parseFloat(m[3]);
    } catch {
      return null;
    }
  }
  function isPageDark(options = {}) {
    const { rootFirst = false, fallbackSelector = "chat-app, ms-app, main", checkLightToken = false } = options;
    const root = document.documentElement;
    const body = document.body;
    const order = rootFirst ? [root, body] : [body, root];
    for (const el of order) {
      if (!el) continue;
      const cls = typeof el.className === "string" ? el.className.toLowerCase().trim() : "";
      if (cls) {
        const tokens = cls.split(/\s+/);
        if (tokens.includes("dark") || tokens.includes("dark-theme") || tokens.includes("theme-dark")) return true;
        if (checkLightToken && tokens.includes("light") || tokens.includes("light-theme") || tokens.includes("theme-light")) {
          return false;
        }
      }
      const dataTheme = (el.getAttribute("data-theme") || el.getAttribute("data-color-scheme") || "").toLowerCase();
      if (dataTheme === "dark") return true;
      if (dataTheme === "light") return false;
    }
    for (const el of order) {
      if (!el) continue;
      try {
        const cs = (getComputedStyle(el).colorScheme || "").trim().toLowerCase();
        if (cs === "dark") return true;
        if (cs === "light") return false;
      } catch {
      }
    }
    for (const el of [body, root, document.querySelector(fallbackSelector)]) {
      const luma = parseBgLuma(el);
      if (luma !== null) return luma < 128;
    }
    return Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  }

  // userscript/src/shared/transfer.js
  function setNativeInputValue(win, el, nextValue) {
    try {
      const proto = win.HTMLInputElement?.prototype || HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, "value");
      if (desc && typeof desc.set === "function") {
        desc.set.call(el, nextValue);
        return;
      }
    } catch {
    }
    el.value = nextValue;
  }
  function setNativeInputFiles(win, el, fileList) {
    try {
      const proto = win.HTMLInputElement?.prototype || HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, "files");
      if (desc && typeof desc.set === "function") {
        desc.set.call(el, fileList);
        return;
      }
    } catch {
    }
    el.files = fileList;
  }
  function clearSingleFileInput(input) {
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
  function createResidualManager(defaultCleanupDelayMs = 800) {
    const activeDataTransfers = /* @__PURE__ */ new Set();
    const touchedFileInputs = /* @__PURE__ */ new Set();
    const pendingReleases = /* @__PURE__ */ new Set();
    let cleanupTimer = null;
    function trackDT(dt) {
      if (dt) activeDataTransfers.add(dt);
      return dt;
    }
    function releaseDT(dt) {
      if (!dt) return;
      try {
        dt.items?.clear?.();
      } catch {
      }
      try {
        dt.clearData?.();
      } catch {
      }
      activeDataTransfers.delete(dt);
    }
    function clearTrackedDataTransfers() {
      for (const dt of Array.from(activeDataTransfers)) releaseDT(dt);
      activeDataTransfers.clear();
    }
    function scheduleRelease(fn, delayMs) {
      const entry = { timer: null, fn };
      entry.timer = setTimeout(() => {
        pendingReleases.delete(entry);
        try {
          fn();
        } catch {
        }
      }, delayMs);
      pendingReleases.add(entry);
    }
    function flushReleases() {
      for (const entry of Array.from(pendingReleases)) {
        clearTimeout(entry.timer);
        try {
          entry.fn();
        } catch {
        }
      }
      pendingReleases.clear();
    }
    function cancelScheduledCleanup() {
      if (cleanupTimer) {
        clearTimeout(cleanupTimer);
        cleanupTimer = null;
      }
    }
    function clearAllResiduals() {
      cancelScheduledCleanup();
      flushReleases();
      clearTrackedDataTransfers();
      if (touchedFileInputs.size > 0) {
        for (const inp of Array.from(touchedFileInputs)) clearSingleFileInput(inp);
        touchedFileInputs.clear();
      }
    }
    function scheduleCleanup(delayMs = defaultCleanupDelayMs) {
      cancelScheduledCleanup();
      cleanupTimer = setTimeout(clearAllResiduals, delayMs);
    }
    function trackFileInput(inputEl) {
      if (inputEl) touchedFileInputs.add(inputEl);
    }
    function untrackFileInput(inputEl) {
      if (inputEl) touchedFileInputs.delete(inputEl);
    }
    function buildDataTransfer(win, fileForWin) {
      const dt = trackDT(new win.DataTransfer());
      dt.items.add(fileForWin);
      return dt;
    }
    return {
      trackDT,
      releaseDT,
      clearTrackedDataTransfers,
      scheduleRelease,
      flushReleases,
      cancelScheduledCleanup,
      clearAllResiduals,
      scheduleCleanup,
      trackFileInput,
      untrackFileInput,
      buildDataTransfer
    };
  }
  function dispatchPasteEvent(target, createPayload, options = {}) {
    if (!target) return { ok: false, release: noop };
    const { preferPageSide = true, residuals = null, onBeforeDispatch = null, onAfterDispatch = null } = options;
    let dispatched = false;
    let payload = null;
    let extraDT = null;
    const attempt = (win, el, isPageWin) => {
      const { dt, file } = createPayload(win, isPageWin);
      payload = dt;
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
      } else if (evt.clipboardData.items && evt.clipboardData.files && evt.clipboardData.files.length === 0) {
        try {
          evt.clipboardData.items.add(file);
          residuals?.trackDT?.(evt.clipboardData);
          extraDT = evt.clipboardData;
        } catch {
        }
      }
      onBeforeDispatch?.();
      try {
        el.dispatchEvent(evt);
      } finally {
        onAfterDispatch?.();
      }
      dispatched = true;
    };
    const primaryWin = preferPageSide ? rawWin : window;
    const primaryEl = preferPageSide ? unwrap(target) : target;
    try {
      attempt(primaryWin, primaryEl, preferPageSide);
    } catch {
      if (!dispatched && preferPageSide) {
        if (payload) residuals?.releaseDT?.(payload);
        payload = null;
        if (extraDT) residuals?.releaseDT?.(extraDT);
        extraDT = null;
        try {
          attempt(window, target, false);
        } catch {
        }
      }
    }
    if (!dispatched) {
      if (payload) residuals?.releaseDT?.(payload);
      if (extraDT) residuals?.releaseDT?.(extraDT);
      return { ok: false, release: noop };
    }
    return {
      ok: true,
      release: () => {
        residuals?.releaseDT?.(payload);
        if (extraDT) residuals?.releaseDT?.(extraDT);
      }
    };
  }
  function dispatchDropEvent(target, createPayload, options = {}) {
    if (!target) return { ok: false, release: noop };
    const { preferPageSide = true, residuals = null, emitDragLeaveOnEnd = false } = options;
    let dispatched = false;
    let payload = null;
    const attempt = (win, el, isPageWin) => {
      const { dt } = createPayload(win, isPageWin);
      payload = dt;
      const fire = (type, dataTransfer) => {
        const opts = new win.Object();
        opts.bubbles = true;
        opts.cancelable = true;
        opts.composed = true;
        if (dataTransfer) opts.dataTransfer = dataTransfer;
        let evt;
        try {
          const DragCtor = typeof win.DragEvent === "function" ? win.DragEvent : win.Event;
          evt = new DragCtor(type, opts);
        } catch {
          evt = new win.Event(type, opts);
        }
        if (dataTransfer && !evt.dataTransfer) {
          try {
            const desc = new win.Object();
            desc.value = dataTransfer;
            desc.configurable = true;
            win.Object.defineProperty(evt, "dataTransfer", desc);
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
      if (emitDragLeaveOnEnd) {
        let emptyDT = null;
        try {
          emptyDT = new win.DataTransfer();
        } catch {
        }
        fire("dragleave", emptyDT);
        fire("dragend", emptyDT);
      }
    };
    const primaryWin = preferPageSide ? rawWin : window;
    const primaryEl = preferPageSide ? unwrap(target) : target;
    try {
      attempt(primaryWin, primaryEl, preferPageSide);
    } catch {
    }
    if (!dispatched && preferPageSide) {
      if (payload) residuals?.releaseDT?.(payload);
      payload = null;
      try {
        attempt(window, target, false);
      } catch {
      }
    }
    if (!dispatched) {
      if (payload) residuals?.releaseDT?.(payload);
      return { ok: false, release: noop };
    }
    return {
      ok: true,
      release: () => residuals?.releaseDT?.(payload)
    };
  }
  function dispatchNativeFileInput(inputEl, createPayload, options = {}) {
    if (!inputEl || !inputEl.isConnected) return { ok: false, release: noop };
    const {
      preferPageSide = true,
      residuals = null,
      resetValueFirst = false,
      events = ["input", "change"],
      clearOnRelease = false
    } = options;
    residuals?.trackFileInput?.(inputEl);
    let payload = null;
    let assigned = false;
    let dispatched = false;
    const attempt = (win, el, isPageWin) => {
      const { dt } = createPayload(win, isPageWin);
      payload = dt;
      if (resetValueFirst) {
        setNativeInputValue(win, el, "");
      }
      try {
        el.files = dt.files;
        assigned = Boolean(el.files && el.files.length > 0);
      } catch {
      }
      if (!assigned) {
        setNativeInputFiles(win, el, dt.files);
        assigned = Boolean(el.files && el.files.length > 0);
      }
      if (!assigned) throw new Error("FILE_ASSIGN_FAILED");
      for (const evType of events) {
        const opts = new win.Object();
        opts.bubbles = true;
        opts.composed = true;
        el.dispatchEvent(new win.Event(evType, opts));
      }
      dispatched = true;
    };
    const primaryWin = preferPageSide ? rawWin : window;
    const primaryEl = preferPageSide ? unwrap(inputEl) : inputEl;
    try {
      attempt(primaryWin, primaryEl, preferPageSide);
    } catch {
      if (!dispatched && preferPageSide) {
        if (payload) residuals?.releaseDT?.(payload);
        payload = null;
        assigned = false;
        try {
          attempt(window, inputEl, false);
        } catch {
        }
      }
    }
    if (!dispatched) {
      if (payload) residuals?.releaseDT?.(payload);
      return { ok: false, release: noop };
    }
    return {
      ok: true,
      release: () => {
        residuals?.releaseDT?.(payload);
        if (clearOnRelease) {
          clearSingleFileInput(inputEl);
          residuals?.untrackFileInput?.(inputEl);
        }
      }
    };
  }

  // userscript/src/paste/config.js
  var STRATEGIES = ["paste", "drop", "input"];
  var EXTS = [".txt", ".md", ".json", ".csv", ".py", ".log"];
  var VALID_EDGES = ["left", "right", "top", "bottom"];
  var MIN_AUTO_THRESHOLD = 200;
  var MAX_AUTO_THRESHOLD = 2e5;
  function clampPct(v, fallback = 42) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(96, Math.max(4, Math.round(n * 10) / 10)) : fallback;
  }
  function migrateLegacyBtnTop(rawTop, fallback = 42, viewportHeight = null) {
    if (typeof rawTop !== "string") return fallback;
    const trimmed = rawTop.trim();
    if (trimmed.endsWith("%")) return clampPct(parseFloat(trimmed), fallback);
    if (trimmed.endsWith("px")) {
      const vh = viewportHeight || typeof window !== "undefined" && (window.innerHeight || document?.documentElement?.clientHeight) || 800;
      return clampPct(parseFloat(trimmed) / vh * 100, fallback);
    }
    return fallback;
  }
  function normalizeConfig(raw, defaultConfig, validModes) {
    const cfg = { ...defaultConfig };
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return cfg;
    if (validModes.includes(raw.uploadMode)) cfg.uploadMode = raw.uploadMode;
    if (STRATEGIES.includes(raw.lastStrategy)) cfg.lastStrategy = raw.lastStrategy;
    if (typeof raw.autoIntercept === "boolean") cfg.autoIntercept = raw.autoIntercept;
    if (typeof raw.smartName === "boolean") cfg.smartName = raw.smartName;
    if (EXTS.includes(raw.ext)) cfg.ext = raw.ext;
    const th = Number(raw.threshold);
    if (Number.isFinite(th)) {
      cfg.threshold = Math.min(MAX_AUTO_THRESHOLD, Math.max(MIN_AUTO_THRESHOLD, Math.round(th)));
    }
    if (VALID_EDGES.includes(raw.btnEdge)) cfg.btnEdge = raw.btnEdge;
    if (raw.btnPosPct !== void 0) {
      cfg.btnPosPct = clampPct(raw.btnPosPct, defaultConfig.btnPosPct);
    } else if (typeof raw.btnTop === "string") {
      cfg.btnPosPct = migrateLegacyBtnTop(raw.btnTop, defaultConfig.btnPosPct);
    }
    return cfg;
  }
  function createPasteConfigStore({ storageKey, defaultConfig, validModes }) {
    function loadConfig() {
      try {
        const saved = localStorage.getItem(storageKey);
        return saved ? normalizeConfig(JSON.parse(saved), defaultConfig, validModes) : { ...defaultConfig };
      } catch {
        return { ...defaultConfig };
      }
    }
    function saveConfig(config) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(config));
      } catch {
      }
    }
    return { loadConfig, saveConfig };
  }

  // userscript/src/paste/filename.js
  var ILLEGAL_NAME_CHARS = /[\\/:*?"<>|\p{Cc}]/gu;
  var PURE_EXT_RE = /^\s*\.([A-Za-z][A-Za-z0-9]{0,7})\s*$/;
  function sanitizeBaseName(raw) {
    const cleaned = String(raw || "").replace(ILLEGAL_NAME_CHARS, "_").replace(/\s+/g, " ").replace(/^[.\s_]+|[.\s_]+$/g, "");
    return Array.from(cleaned).slice(0, 80).join("");
  }
  function hasRealExtension(name) {
    return /\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(name);
  }
  function countLinesFast(str) {
    if (!str) return 0;
    let count = 1;
    for (let i = 0; i < str.length; i++) {
      if (str.charCodeAt(i) === 10) count++;
    }
    return count;
  }
  function getMimeType(fileName) {
    const lower = String(fileName || "").toLowerCase();
    if (lower.endsWith(".md")) return "text/markdown";
    if (lower.endsWith(".json")) return "application/json";
    if (lower.endsWith(".csv")) return "text/csv";
    if (lower.endsWith(".py")) return "text/x-python";
    if (lower.endsWith(".html")) return "text/html";
    return "text/plain";
  }
  function createFileNameGenerator({ stripHashInTitle = false } = {}) {
    let lastStamp = "";
    let sameSecondSeq = 0;
    return function makeFileName(text = "", customName = "", ext = ".txt", options = {}) {
      const { smartName = true, now = /* @__PURE__ */ new Date() } = options;
      const d = now instanceof Date ? now : new Date(now);
      const p = (n) => String(n).padStart(2, "0");
      const shortStamp = `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
      const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${shortStamp}`;
      if (stamp === lastStamp) {
        sameSecondSeq++;
      } else {
        lastStamp = stamp;
        sameSecondSeq = 1;
      }
      const suffix = sameSecondSeq > 1 ? `_${sameSecondSeq}` : "";
      const timeStem = `${shortStamp}${suffix}`;
      const rawName = String(customName || "");
      const pureExtMatch = rawName.match(PURE_EXT_RE);
      let effectiveExt = ext;
      if (pureExtMatch) effectiveExt = `.${pureExtMatch[1].toLowerCase()}`;
      let base = pureExtMatch ? "" : sanitizeBaseName(rawName);
      if (!base && smartName && text) {
        const headChunk = text.slice(0, 1024);
        const firstLineMatch = headChunk.match(/[^\r\n\s][^\r\n]*/);
        const firstLine = firstLineMatch ? firstLineMatch[0].trim() : "";
        const normalizedLine = stripHashInTitle ? firstLine.replace(/[#\s]+/g, "_") : firstLine.replace(/\s+/g, "_");
        const cleanTitle = sanitizeBaseName(normalizedLine);
        const safeTitle = Array.from(cleanTitle).slice(0, 12).join("");
        if (safeTitle) base = `${safeTitle}_${timeStem}`;
      }
      if (!base) base = `剪贴板文本_${stamp}${suffix}`;
      if (!hasRealExtension(base)) base += effectiveExt;
      return { fileName: base, timeStem };
    };
  }

  // userscript/src/paste/uploader.js
  function createTransferPayload(win, text, fileName, residuals) {
    const parts = new win.Array();
    parts.push(text);
    const opts = new win.Object();
    opts.type = getMimeType(fileName);
    opts.lastModified = Date.now();
    const file = new win.File(parts, fileName, opts);
    const dt = residuals.trackDT(new win.DataTransfer());
    dt.items.add(file);
    return { dt, file };
  }
  function inputAcceptsText(input) {
    if (!input || input.disabled || input.webkitdirectory || input.hasAttribute?.("webkitdirectory")) return false;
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
  function pickFileInput(scope, { useScoring = false } = {}) {
    const roots = scope && scope !== document.body ? [scope, document] : [document];
    if (!useScoring) {
      for (const root of roots) {
        for (const inp of root.querySelectorAll('input[type="file"]')) {
          if (inputAcceptsText(inp)) return inp;
        }
      }
      return null;
    }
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
      if (!inputAcceptsText(input)) continue;
      const sc = score(input);
      if (sc > bestScore) {
        best = input;
        bestScore = sc;
      }
    }
    return bestScore >= 2 ? best : null;
  }
  function dispatchPasteText(target, text, fileName, { residuals, onBeforeDispatch, onAfterDispatch }) {
    return dispatchPasteEvent(target, (win) => createTransferPayload(win, text, fileName, residuals), {
      preferPageSide: true,
      residuals,
      onBeforeDispatch,
      onAfterDispatch
    });
  }
  function dispatchDropText(target, text, fileName, { residuals }) {
    return dispatchDropEvent(target, (win) => createTransferPayload(win, text, fileName, residuals), {
      preferPageSide: true,
      residuals,
      emitDragLeaveOnEnd: true
    });
  }
  function dispatchFileInputText(text, fileName, scope, { residuals, useScoring = false, events = ["input", "change"] }) {
    const targetInput = pickFileInput(scope, { useScoring });
    if (!targetInput) return { ok: false, release: noop };
    return dispatchNativeFileInput(targetInput, (win) => createTransferPayload(win, text, fileName, residuals), {
      preferPageSide: true,
      residuals,
      events,
      clearOnRelease: true
    });
  }
  function buildNameToken(fileName) {
    const token = String(fileName || "").replace(/\.[A-Za-z0-9]{1,8}$/, "").trim();
    return token.length >= 3 ? token : "";
  }
  function waitForAttachment({
    scope,
    fileName,
    timeStem,
    timeoutMs,
    editor = null,
    host = null,
    dockBtn = null,
    buttonId,
    blockClipHostId,
    blockClipBtnId,
    previewSelector,
    progressSelector,
    useGlobalObserver = false,
    useNameToken = false
  }) {
    const root = scope?.isConnected ? scope : document.body;
    const nameToken = useNameToken ? buildNameToken(fileName) : fileName;
    const stemToken = timeStem && fileName && fileName.includes(timeStem) ? timeStem : "";
    const attrSel = buildFileAttrSelector(nameToken, stemToken);
    const selfBtn = dockBtn?.isConnected ? dockBtn : document.getElementById(buttonId);
    const blockClipHost = document.getElementById(blockClipHostId);
    const blockClipBtn = document.getElementById(blockClipBtnId);
    const isIgnoredNode = (node) => {
      if (!isNode(node)) return false;
      const el = node.nodeType === 1 ? node : node.parentElement;
      if (!el) return false;
      if (host && (el === host || host.contains(el))) return true;
      if (selfBtn && (el === selfBtn || selfBtn.contains(el))) return true;
      if (blockClipHost && (el === blockClipHost || blockClipHost.contains(el))) return true;
      if (blockClipBtn && (el === blockClipBtn || blockClipBtn.contains(el))) return true;
      if (el.id === buttonId || el.id === blockClipBtnId) return true;
      if (el.closest && (el.closest(`#${buttonId}`) || el.closest(`#${blockClipBtnId}`))) return true;
      return false;
    };
    const inEditor = (node) => Boolean(editor) && isNode(node) && (node === editor || editor.contains(node));
    const textHit = (value) => {
      if (!value || typeof value !== "string") return false;
      if (nameToken && value.includes(nameToken)) return true;
      if (stemToken && value.includes(stemToken)) return true;
      return false;
    };
    const countSelectorNodes = (targetRoot, selector) => {
      if (!targetRoot?.querySelectorAll || !selector) return 0;
      let count = 0;
      try {
        for (const el of targetRoot.querySelectorAll(selector)) {
          if (!isIgnoredNode(el) && !inEditor(el)) count++;
        }
      } catch {
        return 0;
      }
      return count;
    };
    const countNameHits = () => {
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
    const attrCountRoot = useGlobalObserver ? document : root;
    const baselinePreview = countSelectorNodes(root, previewSelector);
    const baselineAttr = countSelectorNodes(attrCountRoot, attrSel);
    const nameBaseline = countNameHits();
    const nameExistedBefore = nameBaseline > 0;
    const baselineChips = /* @__PURE__ */ new WeakSet();
    const snapshotRoot = useGlobalObserver ? document : root;
    const snapshotChips = (sel) => {
      if (!sel || !snapshotRoot?.querySelectorAll) return;
      try {
        for (const el of snapshotRoot.querySelectorAll(sel)) {
          if (!isIgnoredNode(el)) baselineChips.add(el);
        }
      } catch {
      }
    };
    snapshotChips(previewSelector);
    snapshotChips(attrSel);
    if (!useGlobalObserver && progressSelector) snapshotChips(progressSelector);
    const hasNewChip = (el) => {
      if (!isElement(el) || !el.querySelectorAll) return false;
      try {
        if (el.matches(previewSelector) && !baselineChips.has(el)) return true;
        for (const chip of el.querySelectorAll(previewSelector)) {
          if (!isIgnoredNode(chip) && !baselineChips.has(chip)) return true;
        }
      } catch {
      }
      return false;
    };
    const countIncreased = () => countSelectorNodes(root, previewSelector) > baselinePreview;
    const attrIncreased = () => Boolean(attrSel) && countSelectorNodes(attrCountRoot, attrSel) > baselineAttr;
    let lastNameCheckAt = 0;
    const nameIncreased = (force = false) => {
      const now = performance.now();
      if (!force && now - lastNameCheckAt < 120) return false;
      lastNameCheckAt = now;
      return countNameHits() > nameBaseline;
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
      if (textHit(title) || textHit(label)) {
        if (useGlobalObserver || !nameExistedBefore || attrIncreased()) return true;
      }
      if (attrSel) {
        try {
          if (el.matches(attrSel) && (useGlobalObserver || !nameExistedBefore || attrIncreased())) return true;
        } catch {
        }
      }
      if (allowText) {
        if (!useGlobalObserver && progressSelector) {
          try {
            if (el.matches(previewSelector) && countIncreased()) return true;
            if (hasNewChip(el) && (countIncreased() || attrIncreased())) return true;
            if (el.matches(progressSelector)) return true;
            for (const prog of el.querySelectorAll(progressSelector)) {
              if (!isIgnoredNode(prog) && !baselineChips.has(prog)) return true;
            }
          } catch {
          }
          if (!nameExistedBefore && el !== document.body && el.tagName !== "MAIN") {
            const txt = el.textContent || "";
            if (txt.length <= 4e3 && textHit(txt)) return true;
          }
        } else {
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
              if (el.querySelector(previewSelector) && countIncreased()) return true;
            } catch {
            }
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
      if (countIncreased() || attrIncreased() || nameIncreased(false)) finish(true);
    });
    if (useGlobalObserver) {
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
              const sel = attrSel ? `${previewSelector},${attrSel}` : previewSelector;
              if (node.matches(sel) && chipCarriesName(node)) return finish(true);
              for (const chip of node.querySelectorAll(sel)) {
                if (chipCarriesName(chip)) return finish(true);
              }
            } catch {
            }
          }
        }
        if (countIncreased() || attrIncreased() || nameIncreased(false)) finish(true);
      });
    }
    try {
      primaryObs.observe(root, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["title", "aria-label"]
      });
      if (useGlobalObserver && root !== document.body) {
        globalObs.observe(document.body, { childList: true, subtree: true });
      }
    } catch {
      finish(false);
      return { promise, cancel: () => finish(false) };
    }
    timer = setTimeout(() => {
      finish(countIncreased() || attrIncreased() || nameIncreased(true));
    }, timeoutMs);
    return {
      promise,
      cancel: () => finish(false)
    };
  }

  // userscript/src/paste/app.js
  function runPasteAsFileApp(options) {
    const {
      hostId,
      buttonId,
      blockClipHostId,
      blockClipBtnId,
      dockSyncEvent,
      storageKey,
      accent,
      dockZIndex = 2147483643,
      panelTitle,
      panelVersion,
      defaultConfig,
      validModes,
      modeMeta,
      strategyOrder = STRATEGIES,
      primaryTimeoutMs = 1300,
      fallbackTimeoutMs = 650,
      singleModeVerifyMs = 1200,
      inputReleaseDelayMs = 800,
      otherReleaseDelayMs = 250,
      sweepMs = 800,
      missingEditorGraceMs = 350,
      observerThrottleMs = 180,
      observerWindowMs = 4e3,
      site,
      previewSelector,
      progressSelector,
      useGlobalObserver = false,
      useNameToken = false,
      useFileInputScoring = false,
      fileInputEvents = ["input", "change"],
      enableUploadIdleWatch = false,
      stripHashInTitle = false,
      autoRowTooltip,
      darkPalette = { panel: "#1e1f22", subtle: "#2b2d31", input: "#2b2d31", segBg: "#141517" },
      themeOptions = {},
      themeAttributeFilter = ["class", "data-theme", "data-color-scheme"],
      shellSelectors = 'main, chat-app, ms-app, [data-testid="vega-shell"], .chunk-editor-main',
      parentDepth = 4,
      computeDockPosition,
      texts
    } = options;
    if (window.top !== window.self) return;
    if (document.getElementById(hostId)) return;
    const configStore = createPasteConfigStore({ storageKey, defaultConfig, validModes });
    const config = configStore.loadConfig();
    const saveConfig = () => configStore.saveConfig(config);
    const makeFileName = createFileNameGenerator({ stripHashInTitle });
    let preferredStrategy = config.uploadMode === "auto" ? config.lastStrategy : config.uploadMode;
    let ffTipShown = false;
    let busy = false;
    let isDispatchingSynthetic = false;
    const residuals = createResidualManager();
    let uploadIdleTimer = null;
    function cancelUploadIdle() {
      if (uploadIdleTimer) {
        clearTimeout(uploadIdleTimer);
        uploadIdleTimer = null;
      }
    }
    function watchUploadIdle(scope, fileName) {
      if (!enableUploadIdleWatch) return;
      cancelUploadIdle();
      if (!scope || !scope.isConnected) return;
      const started = performance.now();
      const hasProgress = () => {
        if (!scope.isConnected) return false;
        try {
          return Boolean(scope.querySelector(progressSelector));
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
          notify(`✅ 上传完成：${fileName}`, "info", 1500);
          return;
        }
        if (!seenProgress && elapsed > 1500) return;
        if (elapsed > 3e4) return;
        uploadIdleTimer = setTimeout(tick, 350);
      };
      uploadIdleTimer = setTimeout(tick, 300);
    }
    let host = null;
    let hostShadow = null;
    let dockBtn = null;
    let activeToast = null;
    let activeToastTimer = null;
    let panelApi = null;
    function notify(msg, type = "info", duration = 2200) {
      if (activeToastTimer) {
        clearTimeout(activeToastTimer);
        activeToastTimer = null;
      }
      if (activeToast) {
        activeToast.remove();
        activeToast = null;
      }
      const toast = h("div", {
        text: msg,
        style: {
          position: "fixed",
          bottom: "24px",
          left: "50%",
          transform: "translateX(-50%)",
          maxWidth: "86vw",
          backgroundColor: type === "error" ? "#c5221f" : accent,
          color: "#ffffff",
          padding: "8px 16px",
          borderRadius: "8px",
          fontSize: "13px",
          fontWeight: "500",
          zIndex: "2147483647",
          boxShadow: "0 4px 12px rgba(0,0,0,0.28)",
          pointerEvents: "none",
          transition: "opacity 0.2s ease",
          fontFamily: "system-ui, -apple-system, sans-serif"
        }
      });
      const container = hostShadow || document.body || document.documentElement;
      if (!container) return;
      container.appendChild(toast);
      activeToast = toast;
      activeToastTimer = setTimeout(() => {
        toast.style.opacity = "0";
        setTimeout(() => {
          if (activeToast === toast) activeToast = null;
          toast.remove();
        }, 220);
      }, duration);
    }
    function acquireLock() {
      if (busy) {
        notify(texts.busy, "info", 1400);
        return false;
      }
      busy = true;
      return true;
    }
    function setBtnBusy(flag) {
      if (!dockBtn) return;
      dockBtn.classList.toggle("busy", Boolean(flag));
    }
    function releaseDelayFor(mode) {
      return mode === "input" ? inputReleaseDelayMs : otherReleaseDelayMs;
    }
    async function attachTextAsFile(text, attachOpts = {}) {
      const {
        editorOverride = null,
        customName = "",
        ext = config.ext,
        silent = false,
        onSuccess = null,
        onFail = null,
        lockHeld = false
      } = attachOpts;
      if (!lockHeld && !acquireLock()) return false;
      busy = true;
      setBtnBusy(true);
      const failure = () => {
        notify(texts.failed, "error", 2800);
        if (typeof onFail === "function") onFail();
        return false;
      };
      try {
        const editor = editorOverride || site.findEditor();
        if (!editor) {
          notify(texts.noEditor, "error");
          if (typeof onFail === "function") onFail();
          return false;
        }
        if (!text || !text.trim()) {
          notify(texts.empty, "error");
          if (typeof onFail === "function") onFail();
          return false;
        }
        if (document.activeElement !== editor) {
          try {
            editor.focus({ preventScroll: true });
          } catch {
            editor.focus?.();
          }
          await nextFrame();
        }
        const { fileName, timeStem } = makeFileName(text, customName, ext, { smartName: config.smartName });
        const scope = site.findUploadScope(editor);
        const success = (prefix) => {
          if (!silent) {
            const msg = prefix ? `${prefix} ${texts.attached}：${fileName}` : `${texts.attached}：${fileName}`;
            notify(msg);
          }
          if (typeof onSuccess === "function") onSuccess(fileName);
          if (!silent) watchUploadIdle(scope, fileName);
          return true;
        };
        const runStrategy = async (name, timeout) => {
          const waiter = waitForAttachment({
            scope,
            fileName,
            timeStem,
            timeoutMs: timeout,
            editor,
            host,
            dockBtn,
            buttonId,
            blockClipHostId,
            blockClipBtnId,
            previewSelector,
            progressSelector,
            useGlobalObserver,
            useNameToken
          });
          let result = { ok: false, release: noop };
          if (name === "input") {
            result = dispatchFileInputText(text, fileName, scope, {
              residuals,
              useScoring: useFileInputScoring,
              events: fileInputEvents
            });
          } else if (name === "paste") {
            result = dispatchPasteText(editor, text, fileName, {
              residuals,
              onBeforeDispatch: () => {
                isDispatchingSynthetic = true;
              },
              onAfterDispatch: () => {
                isDispatchingSynthetic = false;
              }
            });
          } else {
            result = dispatchDropText(site.findDropTarget(editor), text, fileName, { residuals });
          }
          if (!result.ok) {
            waiter.cancel();
            return false;
          }
          residuals.scheduleRelease(result.release, releaseDelayFor(name));
          return await waiter.promise;
        };
        if (config.uploadMode !== "auto") {
          const mode = config.uploadMode;
          const ok = await runStrategy(mode, singleModeVerifyMs);
          if (!ok) return failure();
          const prefix = mode === "drop" ? "🖱️" : mode === "input" ? "📎" : "⚡";
          return success(prefix);
        }
        const order = [preferredStrategy, ...strategyOrder.filter((k) => k !== preferredStrategy)];
        for (let i = 0; i < order.length; i++) {
          const name = order[i];
          const timeout = i === 0 ? primaryTimeoutMs : fallbackTimeoutMs;
          if (await runStrategy(name, timeout)) {
            preferredStrategy = name;
            if (config.lastStrategy !== name) {
              config.lastStrategy = name;
              saveConfig();
            }
            const prefix = enableUploadIdleWatch ? name === "drop" ? "🖱️" : name === "input" ? "📎" : "⚡" : "";
            return success(prefix);
          }
        }
        return failure();
      } catch (err) {
        console.error("[PasteAsFile] 附件投递异常:", err);
        return failure();
      } finally {
        busy = false;
        setBtnBusy(false);
      }
    }
    async function triggerActivePasteAsFile(customName = "", onSuccess = null, onFail = null) {
      if (!acquireLock()) return;
      const editor = site.findEditor();
      if (!editor) {
        busy = false;
        notify(texts.noEditor, "error");
        return;
      }
      setBtnBusy(true);
      let text;
      try {
        const result = await readClipboardActive({ detectSlowPrompt: IS_FIREFOX && !ffTipShown });
        text = result.text;
        if (result.slowPrompt && IS_FIREFOX && !ffTipShown) {
          ffTipShown = true;
          notify(texts.ffTip, "info", 4200);
        }
      } catch {
        busy = false;
        setBtnBusy(false);
        notify(texts.denied, "error", 3600);
        return;
      }
      await attachTextAsFile(text, { editorOverride: editor, customName, onSuccess, onFail, lockHeld: true });
    }
    function detectDark() {
      return isPageDark(themeOptions);
    }
    function createFloatingPanel() {
      host = h("div", {
        id: hostId,
        style: { position: "fixed", zIndex: "2147483645", top: "0", left: "0" }
      });
      const mountParent = document.body || document.documentElement;
      if (!mountParent) return null;
      mountParent.appendChild(host);
      const shadow = host.attachShadow({ mode: "open" });
      hostShadow = shadow;
      const cssText = [
        '* { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }',
        "button { transition: opacity 0.15s ease, background-color 0.15s ease; }",
        "button:hover { opacity: 0.92; }",
        `.txt-dock-tab { position: fixed; margin: 0; background: ${accent}; color: #ffffff; border: 1px solid rgba(255,255,255,0.24); font-size: 11px; font-weight: 700; letter-spacing: 1px; line-height: 1; cursor: grab; user-select: none; touch-action: none; opacity: 0.72; box-shadow: 0 2px 10px rgba(0,0,0,0.24); transition: transform 0.14s ease, opacity 0.14s ease, border-radius 0.14s ease; }`,
        ".txt-dock-tab:hover, .txt-dock-tab:focus-visible { opacity: 1; outline: none; }",
        '.txt-dock-tab[data-edge="right"] { writing-mode: vertical-rl; padding: 7px 4px; border-right: none; border-radius: 6px 0 0 6px; transform: translate(calc(100% - 7px), -50%); }',
        '.txt-dock-tab[data-edge="right"]:hover, .txt-dock-tab[data-edge="right"]:focus-visible { transform: translate(0, -50%); }',
        '.txt-dock-tab[data-edge="left"] { writing-mode: vertical-rl; padding: 7px 4px; border-left: none; border-radius: 0 6px 6px 0; transform: translate(calc(-100% + 7px), -50%); }',
        '.txt-dock-tab[data-edge="left"]:hover, .txt-dock-tab[data-edge="left"]:focus-visible { transform: translate(0, -50%); }',
        '.txt-dock-tab[data-edge="top"] { writing-mode: horizontal-tb; padding: 4px 8px; border-top: none; border-radius: 0 0 6px 6px; transform: translate(-50%, calc(-100% + 7px)); }',
        '.txt-dock-tab[data-edge="top"]:hover, .txt-dock-tab[data-edge="top"]:focus-visible { transform: translate(-50%, 0); }',
        '.txt-dock-tab[data-edge="bottom"] { writing-mode: horizontal-tb; padding: 4px 8px; border-bottom: none; border-radius: 6px 6px 0 0; transform: translate(-50%, calc(100% - 7px)); }',
        '.txt-dock-tab[data-edge="bottom"]:hover, .txt-dock-tab[data-edge="bottom"]:focus-visible { transform: translate(-50%, 0); }',
        ".txt-dock-tab.dragging { cursor: grabbing; opacity: 1; transition: none; border: 1px solid rgba(255,255,255,0.34); border-radius: 6px; transform: translate(-50%, -50%) !important; }",
        `.txt-composer-dock-btn { position: fixed; top: 0; left: 0; margin: 0; display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 10px; border-radius: 999px; background: rgba(38, 38, 42, 0.86); color: #f4f4f5; border: 1px solid rgba(255, 255, 255, 0.16); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); font-size: 12px; font-weight: 500; line-height: 1; white-space: nowrap; cursor: pointer; user-select: none; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22); z-index: ${dockZIndex}; opacity: 0.92; transition: opacity 0.14s ease, background-color 0.14s ease, border-color 0.14s ease, visibility 0.14s ease; }`,
        ':host([data-theme="light"]) .txt-composer-dock-btn { background: rgba(255, 255, 255, 0.9); color: #18181b; border-color: rgba(15, 23, 42, 0.14); box-shadow: 0 2px 8px rgba(15, 23, 42, 0.08); }',
        ".txt-composer-dock-btn:hover { opacity: 1; background: rgba(56, 56, 62, 0.94); border-color: rgba(255, 255, 255, 0.3); }",
        ':host([data-theme="light"]) .txt-composer-dock-btn:hover { background: rgba(244, 244, 245, 0.98); border-color: rgba(15, 23, 42, 0.28); }',
        ".txt-composer-dock-btn.busy { opacity: 0.5; cursor: progress; }",
        ".txt-composer-dock-btn.hidden { opacity: 0; visibility: hidden; pointer-events: none; }"
      ].join("\n");
      let styleInjected = false;
      try {
        if (typeof CSSStyleSheet === "function" && "adoptedStyleSheets" in shadow) {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(cssText);
          shadow.adoptedStyleSheets = [sheet];
          styleInjected = true;
        }
      } catch {
      }
      if (!styleInjected) {
        const styleEl = document.createElement("style");
        styleEl.textContent = cssText;
        shadow.appendChild(styleEl);
      }
      dockBtn = h("button", {
        id: buttonId,
        type: "button",
        className: "txt-composer-dock-btn hidden",
        text: texts.label,
        title: texts.tooltip,
        "aria-label": texts.tooltip
      });
      dockBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        triggerActivePasteAsFile();
      });
      shadow.appendChild(dockBtn);
      const toggleBtn = h("button", {
        type: "button",
        className: "txt-dock-tab",
        text: "TXT",
        title: "单击打开转文件面板 (Alt+T) | 拖动可吸附四边任意位置",
        "aria-label": "打开转文件助手面板"
      });
      const panel = h("div", {
        style: {
          position: "fixed",
          width: "360px",
          maxWidth: "calc(100vw - 24px)",
          borderRadius: "12px",
          boxShadow: "0 8px 32px rgba(0,0,0,0.32)",
          display: "none",
          flexDirection: "column",
          overflow: "hidden"
        }
      });
      const titleWrap = h(
        "span",
        {
          style: { fontSize: "14px", fontWeight: "600", display: "inline-flex", alignItems: "center", gap: "6px" }
        },
        [
          panelTitle,
          h("small", { text: panelVersion, style: { fontWeight: "normal", fontSize: "11px", opacity: "0.7" } })
        ]
      );
      const closeBtn = h("button", {
        type: "button",
        text: "✕",
        title: "关闭 (Esc)",
        style: {
          background: "none",
          border: "none",
          fontSize: "15px",
          cursor: "pointer",
          padding: "0 4px",
          lineHeight: "1"
        }
      });
      const header = h(
        "div",
        {
          style: {
            padding: "12px 14px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderBottom: "1px solid transparent"
          }
        },
        [titleWrap, closeBtn]
      );
      const nameInput = h("input", {
        type: "text",
        placeholder: "自定义文件名 (留空智能提取首行)",
        style: {
          flex: "1",
          minWidth: "0",
          padding: "7px 10px",
          fontSize: "13px",
          borderRadius: "6px",
          outline: "none"
        }
      });
      const extSelect = h(
        "select",
        {
          title: "文件扩展名",
          style: {
            width: "76px",
            padding: "7px 4px",
            fontSize: "13px",
            borderRadius: "6px",
            outline: "none",
            cursor: "pointer"
          }
        },
        EXTS.map((ext) => h("option", { value: ext, text: ext }))
      );
      extSelect.value = config.ext;
      const nameRow = h("div", { style: { display: "flex", gap: "8px" } }, [nameInput, extSelect]);
      const textarea = h("textarea", {
        placeholder: "在此粘贴长文本、代码、日志… (Ctrl+Enter 快捷提交)",
        style: {
          width: "100%",
          height: "148px",
          resize: "vertical",
          padding: "10px",
          fontSize: "13px",
          lineHeight: "1.45",
          borderRadius: "6px",
          outline: "none",
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
        }
      });
      const statsText = h("span", { text: "0 字符 · 0 行 · 0 B" });
      const smartCheckbox = h("input", {
        type: "checkbox",
        checked: config.smartName,
        style: { cursor: "pointer", margin: "0" }
      });
      const smartLabel = h(
        "label",
        {
          title: "未填自定义文件名时，自动提取正文首行作为文件名",
          style: { display: "inline-flex", alignItems: "center", gap: "4px", cursor: "pointer", userSelect: "none" }
        },
        [smartCheckbox, h("span", { text: "首行智能命名" })]
      );
      const metaRow = h(
        "div",
        {
          style: { display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "11.5px" }
        },
        [statsText, smartLabel]
      );
      const segContainer = h("div", {
        style: { display: "flex", borderRadius: "6px", padding: "2px", gap: "2px" }
      });
      const modeButtons = modeMeta.map((m) => {
        const btn = h("button", {
          type: "button",
          text: m.label,
          title: m.tip,
          "data-mode": m.id,
          style: {
            flex: "1",
            padding: "5px 4px",
            fontSize: "11.5px",
            fontWeight: "500",
            border: "none",
            borderRadius: "4px",
            cursor: "pointer"
          }
        });
        segContainer.appendChild(btn);
        return btn;
      });
      const autoCheckbox = h("input", {
        type: "checkbox",
        checked: config.autoIntercept,
        style: { cursor: "pointer", margin: "0" }
      });
      const autoLabel = h(
        "label",
        {
          style: {
            display: "inline-flex",
            alignItems: "center",
            gap: "5px",
            cursor: "pointer",
            userSelect: "none",
            fontSize: "12px"
          }
        },
        [autoCheckbox, h("span", { text: "网页原生粘贴超长自动转附件" })]
      );
      const thresholdInput = h("input", {
        type: "number",
        min: String(MIN_AUTO_THRESHOLD),
        max: String(MAX_AUTO_THRESHOLD),
        step: "500",
        value: String(config.threshold),
        style: {
          width: "66px",
          padding: "2px 5px",
          fontSize: "11.5px",
          borderRadius: "4px",
          outline: "none",
          textAlign: "center"
        }
      });
      const thresholdWrap = h(
        "span",
        {
          style: { display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "11.5px" }
        },
        [">", thresholdInput, "字"]
      );
      const autoRow = h(
        "div",
        {
          title: autoRowTooltip,
          style: { display: "flex", alignItems: "center", justifyContent: "space-between" }
        },
        [autoLabel, thresholdWrap]
      );
      const settingsBox = h(
        "div",
        {
          style: {
            display: "flex",
            flexDirection: "column",
            gap: "8px",
            padding: "8px 10px",
            borderRadius: "8px"
          }
        },
        [segContainer, autoRow]
      );
      const clipBtn = h("button", {
        type: "button",
        text: "读取剪贴板秒传",
        title: "快捷键: Ctrl+Shift+V / Alt+Shift+V",
        style: {
          flex: "1",
          padding: "8px 10px",
          fontSize: "12.5px",
          fontWeight: "600",
          borderRadius: "6px",
          cursor: "pointer"
        }
      });
      const dropBtn = h("button", {
        type: "button",
        text: enableUploadIdleWatch ? "转为文件放入输入框" : "转为文件粘贴入框",
        title: "快捷键: Ctrl + Enter",
        style: {
          flex: "1.4",
          padding: "8px 10px",
          fontSize: "13px",
          fontWeight: "600",
          color: "#ffffff",
          backgroundColor: accent,
          border: "none",
          borderRadius: "6px",
          cursor: "pointer"
        }
      });
      const clearBtn = h("button", {
        type: "button",
        text: "清空",
        style: {
          padding: "8px 10px",
          fontSize: "12.5px",
          borderRadius: "6px",
          cursor: "pointer"
        }
      });
      const btnRow = h("div", { style: { display: "flex", gap: "8px" } }, [clipBtn, dropBtn, clearBtn]);
      const statusDiv = h("div", {
        style: { fontSize: "12px", minHeight: "16px", lineHeight: "1.3" }
      });
      const body = h(
        "div",
        {
          style: { padding: "12px 14px", display: "flex", flexDirection: "column", gap: "10px" }
        },
        [nameRow, textarea, metaRow, settingsBox, btnRow, statusDiv]
      );
      panel.appendChild(header);
      panel.appendChild(body);
      shadow.appendChild(toggleBtn);
      shadow.appendChild(panel);
      let lastAppliedDark = null;
      function applyTheme() {
        const dark = detectDark();
        lastAppliedDark = dark;
        host.dataset.theme = dark ? "dark" : "light";
        const bgPanel = dark ? darkPalette.panel : "#ffffff";
        const bgSubtle = dark ? darkPalette.subtle : "#f4f4f5";
        const bgInput = dark ? darkPalette.input : "#fafafa";
        const textMain = dark ? "#f4f4f5" : "#18181b";
        const textMuted = dark ? "#a1a1aa" : "#71717a";
        const borderCol = dark ? "#3f3f46" : "#e4e4e7";
        const borderIn = dark ? "#52525b" : "#d4d4d8";
        const segBg = dark ? darkPalette.segBg : "#e4e4e7";
        const segActive = dark ? "#3f3f46" : "#ffffff";
        panel.style.backgroundColor = bgPanel;
        panel.style.color = textMain;
        panel.style.border = `1px solid ${borderCol}`;
        panel.style.colorScheme = dark ? "dark" : "light";
        closeBtn.style.color = textMuted;
        header.style.borderBottomColor = borderCol;
        [nameInput, extSelect, textarea, thresholdInput].forEach((el) => {
          el.style.backgroundColor = bgInput;
          el.style.color = textMain;
          el.style.border = `1px solid ${borderIn}`;
        });
        metaRow.style.color = textMuted;
        settingsBox.style.backgroundColor = bgSubtle;
        settingsBox.style.border = `1px solid ${borderCol}`;
        segContainer.style.backgroundColor = segBg;
        modeButtons.forEach((b) => {
          const active = b.dataset.mode === config.uploadMode;
          b.style.backgroundColor = active ? segActive : "transparent";
          b.style.color = active ? textMain : textMuted;
          b.style.boxShadow = active ? "0 1px 3px rgba(0,0,0,0.18)" : "none";
        });
        [clipBtn, clearBtn].forEach((b) => {
          b.style.backgroundColor = bgSubtle;
          b.style.color = textMain;
          b.style.border = `1px solid ${borderIn}`;
        });
      }
      function updateModeUI() {
        dropBtn.textContent = config.uploadMode === "drop" ? "转为文件拖入框内" : config.uploadMode === "input" ? "写入文件框上传" : enableUploadIdleWatch ? "转为文件放入输入框" : "转为文件粘贴入框";
        applyTheme();
      }
      function setStatus(msg, isError = false) {
        statusDiv.style.color = isError ? "#ef4444" : accent;
        statusDiv.textContent = msg;
      }
      let statsRafId = 0;
      function updateStats() {
        const val = textarea.value;
        const chars = val.length;
        const lines = countLinesFast(val);
        const bytes = utf8ByteLength(val);
        statsText.textContent = `${chars.toLocaleString()} 字符 · ${lines.toLocaleString()} 行 · ${formatBytes(bytes)}`;
      }
      function scheduleStatsUpdate() {
        if (statsRafId) return;
        statsRafId = requestAnimationFrame(() => {
          statsRafId = 0;
          updateStats();
        });
      }
      let autoCloseTimer = null;
      const clearAutoClose = () => {
        if (autoCloseTimer) {
          clearTimeout(autoCloseTimer);
          autoCloseTimer = null;
        }
      };
      function syncDockTab() {
        applyDockTabPosition(toggleBtn, config.btnEdge, config.btnPosPct, 12);
      }
      function syncPanelPos() {
        positionPanelNearDock(panel, {
          edge: config.btnEdge,
          posPct: config.btnPosPct,
          marginPx: 14,
          defaultWidth: 360,
          defaultHeight: 410
        });
      }
      function isPanelOpen() {
        return panel.style.display !== "none";
      }
      function openPanel() {
        clearAutoClose();
        applyTheme();
        panel.style.display = "flex";
        syncPanelPos();
        updateStats();
        textarea.focus();
      }
      function closePanel() {
        clearAutoClose();
        panel.style.display = "none";
      }
      let resizeRafId = 0;
      window.addEventListener("resize", () => {
        if (resizeRafId) return;
        resizeRafId = requestAnimationFrame(() => {
          resizeRafId = 0;
          if (!toggleBtn.classList.contains("dragging")) syncDockTab();
          if (isPanelOpen()) syncPanelPos();
        });
      });
      ["paste", "keydown", "keyup", "input"].forEach((evtName) => {
        panel.addEventListener(evtName, (e) => e.stopPropagation(), false);
      });
      modeButtons.forEach((btn) => {
        btn.addEventListener("click", () => {
          config.uploadMode = btn.dataset.mode;
          if (config.uploadMode !== "auto") {
            preferredStrategy = config.uploadMode;
            config.lastStrategy = config.uploadMode;
          }
          updateModeUI();
          saveConfig();
        });
      });
      let suppressClickUntil = 0;
      toggleBtn.addEventListener("pointerdown", (e) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        const pointerId = e.pointerId;
        const rect = toggleBtn.getBoundingClientRect();
        const startX = e.clientX;
        const startY = e.clientY;
        const startCenterX = rect.left + rect.width / 2;
        const startCenterY = rect.top + rect.height / 2;
        let curCenterX = startCenterX;
        let curCenterY = startCenterY;
        let moved = false;
        let finished = false;
        try {
          toggleBtn.setPointerCapture(pointerId);
        } catch {
        }
        const onMove = (ev) => {
          if (ev.pointerId !== pointerId) return;
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          if (!moved && Math.hypot(dx, dy) > 6) {
            moved = true;
            toggleBtn.classList.add("dragging");
            toggleBtn.style.right = "auto";
            toggleBtn.style.bottom = "auto";
          }
          if (moved) {
            const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
            const vh = window.innerHeight || document.documentElement.clientHeight || 800;
            curCenterX = Math.min(vw - 12, Math.max(12, startCenterX + dx));
            curCenterY = Math.min(vh - 12, Math.max(12, startCenterY + dy));
            toggleBtn.style.left = `${Math.round(curCenterX)}px`;
            toggleBtn.style.top = `${Math.round(curCenterY)}px`;
          }
        };
        const finish = (ev) => {
          if (finished) return;
          if (ev && ev.pointerId !== void 0 && ev.pointerId !== pointerId) return;
          finished = true;
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", finish);
          window.removeEventListener("pointercancel", finish);
          window.removeEventListener("blur", finish);
          try {
            if (toggleBtn.hasPointerCapture?.(pointerId)) toggleBtn.releasePointerCapture(pointerId);
          } catch {
          }
          if (moved) {
            toggleBtn.classList.remove("dragging");
            suppressClickUntil = performance.now() + 260;
            const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
            const vh = window.innerHeight || document.documentElement.clientHeight || 800;
            const dists = [
              { edge: "left", d: curCenterX },
              { edge: "right", d: vw - curCenterX },
              { edge: "top", d: curCenterY },
              { edge: "bottom", d: vh - curCenterY }
            ];
            dists.sort((a, b) => a.d - b.d);
            const nearest = dists[0].edge;
            config.btnEdge = nearest;
            config.btnPosPct = nearest === "left" || nearest === "right" ? clampPct(curCenterY / vh * 100, defaultConfig.btnPosPct) : clampPct(curCenterX / vw * 100, defaultConfig.btnPosPct);
            syncDockTab();
            if (isPanelOpen()) syncPanelPos();
            saveConfig();
          }
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", finish);
        window.addEventListener("pointercancel", finish);
        window.addEventListener("blur", finish);
      });
      toggleBtn.addEventListener("click", (e) => {
        e.preventDefault();
        if (performance.now() < suppressClickUntil) {
          suppressClickUntil = 0;
          return;
        }
        isPanelOpen() ? closePanel() : openPanel();
      });
      closeBtn.addEventListener("click", closePanel);
      textarea.addEventListener("input", scheduleStatsUpdate);
      extSelect.addEventListener("change", () => {
        config.ext = extSelect.value;
        saveConfig();
      });
      smartCheckbox.addEventListener("change", () => {
        config.smartName = smartCheckbox.checked;
        saveConfig();
      });
      autoCheckbox.addEventListener("change", () => {
        config.autoIntercept = autoCheckbox.checked;
        saveConfig();
      });
      thresholdInput.addEventListener("change", () => {
        const val = parseInt(thresholdInput.value, 10);
        config.threshold = Number.isFinite(val) && val >= MIN_AUTO_THRESHOLD ? Math.min(MAX_AUTO_THRESHOLD, val) : defaultConfig.threshold;
        thresholdInput.value = String(config.threshold);
        saveConfig();
      });
      clearBtn.addEventListener("click", () => {
        textarea.value = "";
        nameInput.value = "";
        setStatus("");
        updateStats();
        textarea.focus();
      });
      dropBtn.addEventListener("click", async () => {
        const content = textarea.value;
        if (!content.trim()) {
          setStatus("请先粘贴或输入内容。", true);
          return;
        }
        setStatus("正在转为文件并上传…");
        await attachTextAsFile(content, {
          customName: nameInput.value,
          ext: extSelect.value,
          onSuccess: (fn) => {
            setStatus(`✅ 已作为附件放入：${fn}`);
            clearAutoClose();
            autoCloseTimer = setTimeout(() => {
              autoCloseTimer = null;
              textarea.value = "";
              nameInput.value = "";
              setStatus("");
              updateStats();
              closePanel();
            }, 550);
          },
          onFail: () => setStatus("投递失败，请尝试切换上方的投递模式。", true)
        });
      });
      clipBtn.addEventListener("click", () => {
        setStatus("正在读取剪贴板…");
        triggerActivePasteAsFile(
          nameInput.value,
          (fn) => setStatus(`✅ 剪贴板已秒传：${fn}`),
          () => setStatus("投递失败，请切换投递模式重试。", true)
        );
      });
      panel.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          dropBtn.click();
        }
      });
      let themeObserver = null;
      let themeWatching = false;
      const refreshTheme = () => {
        if (lastAppliedDark !== null && detectDark() === lastAppliedDark) return;
        applyTheme();
      };
      const startThemeWatch = () => {
        if (themeWatching) return;
        if (!themeObserver) themeObserver = new MutationObserver(refreshTheme);
        themeWatching = true;
        try {
          themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: themeAttributeFilter
          });
          if (document.body) {
            themeObserver.observe(document.body, {
              attributes: true,
              attributeFilter: themeAttributeFilter
            });
          }
        } catch {
        }
      };
      const stopThemeWatch = () => {
        if (!themeWatching) return;
        themeWatching = false;
        try {
          themeObserver?.disconnect();
        } catch {
        }
      };
      try {
        const mq = window.matchMedia("(prefers-color-scheme: dark)");
        if (mq.addEventListener) mq.addEventListener("change", refreshTheme);
        else if (mq.addListener) mq.addListener(refreshTheme);
      } catch {
      }
      startThemeWatch();
      updateModeUI();
      syncDockTab();
      return {
        openPanel,
        closePanel,
        isPanelOpen,
        refreshTheme,
        startThemeWatch,
        stopThemeWatch
      };
    }
    const dockController = createComposerDockController({
      getHost: () => host,
      getDockBtn: () => dockBtn,
      findEditor: () => site.findEditor(),
      findComposerBox: (editor) => site.findComposerBox(editor),
      computeDockPosition: (args) => {
        const bcHost = document.getElementById(blockClipHostId);
        const bcWidth = bcHost ? Number(bcHost.dataset.bcDockWidth) || 0 : 0;
        return computeDockPosition({ ...args, bcWidth });
      },
      shellSelectors,
      parentDepth,
      missingEditorGraceMs
    });
    function init() {
      try {
        panelApi = createFloatingPanel();
      } catch (err) {
        console.error("[PasteAsFile] 面板初始化失败:", err);
      }
      const lifecycle = createRouteLifecycle({
        dock: dockController,
        isEventFromHost: (e) => isEventFromHost(e, host),
        sweepMs,
        observerThrottleMs,
        observerWindowMs,
        onHrefChange: () => cancelUploadIdle(),
        onPageHide: () => {
          cancelUploadIdle();
          residuals.clearAllResiduals();
          panelApi?.stopThemeWatch?.();
        },
        onBeforeUnload: () => {
          cancelUploadIdle();
          residuals.clearAllResiduals();
          panelApi?.stopThemeWatch?.();
        },
        onWake: () => {
          if (!busy) residuals.clearAllResiduals();
          panelApi?.startThemeWatch?.();
          panelApi?.refreshTheme?.();
        },
        onSleep: () => {
          panelApi?.stopThemeWatch?.();
        }
      });
      window.addEventListener(dockSyncEvent, () => dockController.scheduleDockSync());
      lifecycle.bindLifecycleEvents();
      lifecycle.startSweep();
      lifecycle.onRouteOrWake(observerWindowMs, true);
      let nativePasteArmedUntil = 0;
      let swallowUntil = 0;
      let nativePasteFallbackTimer = null;
      function disarmNativePaste() {
        nativePasteArmedUntil = 0;
        if (nativePasteFallbackTimer) {
          clearTimeout(nativePasteFallbackTimer);
          nativePasteFallbackTimer = null;
        }
      }
      function isBlockClipAutoInterceptActive() {
        const bcHost = document.getElementById(blockClipHostId);
        return Boolean(bcHost && bcHost.dataset.bcAutoIntercept === "1");
      }
      window.addEventListener(
        "paste",
        (e) => {
          if (isDispatchingSynthetic) return;
          if (isEventFromHost(e, host)) return;
          if (e.isTrusted && performance.now() < swallowUntil) {
            if (clipboardHasFile(e.clipboardData)) {
              swallowUntil = 0;
              return;
            }
            swallowUntil = 0;
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            return;
          }
          if (e.isTrusted && performance.now() < nativePasteArmedUntil) {
            disarmNativePaste();
            const cd2 = e.clipboardData;
            const text2 = cd2 ? cd2.getData("text/plain") : "";
            if (clipboardHasFile(cd2) && !text2.trim()) return;
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            attachTextAsFile(text2);
            return;
          }
          if (!config.autoIntercept || !e.isTrusted) return;
          const cd = e.clipboardData;
          if (!cd) return;
          const text = cd.getData("text/plain");
          if (!text || text.length < config.threshold) return;
          if (isBlockClipAutoInterceptActive() && looksLikeBlockClipText(text)) return;
          const editor = site.findEditor();
          if (!editor) return;
          const target = e.target;
          const active = document.activeElement;
          const inEditor = target === editor || active === editor || isNode(active) && editor.contains(active) || isNode(target) && editor.contains(target);
          if (!inEditor) return;
          if (busy) return;
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          attachTextAsFile(text, { editorOverride: editor });
        },
        true
      );
      window.addEventListener(
        "keydown",
        (e) => {
          if (e.repeat) return;
          if (e.isComposing || e.keyCode === 229) return;
          if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === "KeyT") {
            if (!panelApi) return;
            e.preventDefault();
            e.stopPropagation();
            panelApi.isPanelOpen() ? panelApi.closePanel() : panelApi.openPanel();
            return;
          }
          if (e.key === "Escape" && panelApi && panelApi.isPanelOpen()) {
            const active2 = deepActiveElement();
            if (isElement(active2) && active2.tagName === "SELECT") return;
            e.preventDefault();
            panelApi.closePanel();
            return;
          }
          if (isEventFromHost(e, host)) return;
          const isV = e.key && e.key.toLowerCase() === "v" || e.code === "KeyV";
          if (!isV) return;
          const isTriggerCombo = IS_MAC ? (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey : e.ctrlKey && !e.metaKey && e.shiftKey && !e.altKey;
          const isAltTrigger = e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey;
          if (!isTriggerCombo && !isAltTrigger) return;
          const editor = site.findEditor();
          const active = document.activeElement;
          const target = e.target;
          if (isTriggerCombo) {
            const activeOutsideEditor = active && isEditableElement(active) && editor && active !== editor && !editor.contains(active) && active !== document.body;
            if (activeOutsideEditor) return;
            if (IS_MAC) {
              e.preventDefault();
              e.stopPropagation();
              triggerActivePasteAsFile();
              return;
            }
            if (editor && (target === editor || active === editor || isNode(active) && editor.contains(active))) {
              disarmNativePaste();
              nativePasteArmedUntil = performance.now() + 450;
              nativePasteFallbackTimer = setTimeout(() => {
                if (performance.now() < nativePasteArmedUntil) {
                  disarmNativePaste();
                  swallowUntil = performance.now() + 500;
                  triggerActivePasteAsFile();
                }
              }, 120);
              return;
            }
            e.preventDefault();
            e.stopPropagation();
            triggerActivePasteAsFile();
            return;
          }
          if (isAltTrigger) {
            e.preventDefault();
            e.stopPropagation();
            triggerActivePasteAsFile();
          }
        },
        true
      );
    }
    boot(init);
  }

  // userscript/src/entries/paste-as-file-gemini.js
  var adapter = createGeminiAdapter();
  runPasteAsFileApp({
    hostId: adapter.ids.pasteHostId,
    buttonId: adapter.ids.pasteInlineBtnId,
    blockClipHostId: adapter.ids.zipHostId,
    blockClipBtnId: adapter.ids.zipInlineBtnId,
    dockSyncEvent: adapter.ids.dockSyncEvent,
    storageKey: "gemini_aistudio_txt_helper_config_v8",
    accent: "#1e8e3e",
    dockZIndex: 2147483643,
    panelTitle: "Gemini / AI Studio 转文件助手",
    panelVersion: "v8.3.11",
    defaultConfig: {
      uploadMode: "auto",
      lastStrategy: "paste",
      autoIntercept: true,
      threshold: 4e3,
      smartName: true,
      ext: ".txt",
      btnEdge: "right",
      btnPosPct: 42
    },
    validModes: ["paste", "drop", "auto"],
    modeMeta: [
      { id: "paste", label: "⚡ 粘贴(无闪烁)", tip: "直接向输入框派发粘贴文件事件，无遮罩闪烁" },
      { id: "drop", label: "🖱️ 拖拽", tip: "向 Dropzone 派发拖拽事件" },
      { id: "auto", label: "🔄 自动兜底", tip: "自动检测挂载状态并依次尝试 粘贴->拖拽->Input" }
    ],
    strategyOrder: ["paste", "drop", "input"],
    primaryTimeoutMs: 1300,
    fallbackTimeoutMs: 650,
    singleModeVerifyMs: 1200,
    inputReleaseDelayMs: 800,
    otherReleaseDelayMs: 250,
    site: adapter.site,
    previewSelector: adapter.pastePreviewSelector,
    progressSelector: adapter.pasteProgressSelector,
    useGlobalObserver: false,
    useNameToken: false,
    useFileInputScoring: false,
    fileInputEvents: ["input", "change"],
    enableUploadIdleWatch: false,
    stripHashInTitle: true,
    autoRowTooltip: "开启后，直接在网页对话输入框 Ctrl+V 粘贴超过指定字数时，将自动拦截并转为文件附件",
    darkPalette: { panel: "#1e1f22", subtle: "#2b2d31", input: "#2b2d31", segBg: "#141517" },
    themeOptions: adapter.themeOptions,
    themeAttributeFilter: adapter.themeAttributeFilter,
    shellSelectors: adapter.shellSelectors,
    parentDepth: adapter.parentDepth,
    computeDockPosition: adapter.computePasteDockPosition,
    texts: {
      label: "📄 粘贴为文件",
      tooltip: "将剪贴板文本作为文件秒传 (快捷键: Ctrl+Shift+V / Alt+Shift+V | 打开面板: Alt+T)",
      noEditor: "未找到输入框，请确认当前处于对话或 Playground 页面。",
      denied: IS_FIREFOX ? "剪贴板读取受阻：请按 Ctrl+Shift+V 免弹窗秒传，或在 about:config 开启 dom.events.testing.asyncClipboard" : "剪贴板访问被拒绝，请在地址栏左侧图标中允许本站访问剪贴板。",
      empty: "剪贴板为空，未检测到文本。",
      attached: "已秒传为文件附件",
      failed: "未检测到附件挂载，请在右侧【TXT 助手】面板切换投递模式后重试。",
      busy: "正在处理上一个附件，请稍候…",
      ffTip: "Firefox 提示：直接按 Ctrl+Shift+V 可免弹窗秒传；若想点按钮也免弹窗，请在 about:config 将 dom.events.testing.asyncClipboard 设为 true"
    }
  });
})();
