/* Oxibench · the editor frame (DESIGN.md §4.1). One header with the same slots in the same order for
 * every editor, one "More" menu, one overflow rule for toolbars (items that do not fit go into "More",
 * never into a sideways scroll), one status line and the ⌘S / ⌘O / ⌘E keys.
 *
 *   const fr = OXI_EDFRAME.create({ editor: "sheet", root, ctx, name: inputEl, meta: spanEl,
 *     undo: { run }, redo: { run }, extra: [nodes], open: { run, label }, newDoc: { run },
 *     help: { run }, exportBtn: { run }, menu: () => items, save: () => promise });
 *   root.append(fr.header);  fr.status("saved");  fr.busy("Exporting…");  fr.fit(toolbarEl);
 *
 * Loaded by editors/loader.js before any editor. Nothing here knows about a particular editor. */
"use strict";

(function () {
  if (window.OXI_EDFRAME) return;
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
  const MOD = MAC ? "⌘" : "Ctrl+";
  const SHIFT = MAC ? "⇧" : "Shift+";
  const coarse = () => matchMedia("(pointer: coarse)").matches;

  const P = {
    back: ["M15 18l-6-6 6-6"],
    undo: ["M9 14L4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11"],
    redo: ["M15 14l5-5-5-5", "M20 9H9.5a5.5 5.5 0 0 0 0 11H13"],
    open: ["M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],
    plus: ["M12 5v14", "M5 12h14"],
    help: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M9.6 9.2a2.5 2.5 0 0 1 4.9.8c0 1.7-2.5 2.2-2.5 3.6", "M12 17h.01"],
    download: ["M12 3v12", "M7 10l5 5 5-5", "M5 21h14"],
    check: ["M5 12.5l4.5 4.5L19 7"],
  };
  const NS = "http://www.w3.org/2000/svg";
  function icon(name, size = 16) {
    const s = document.createElementNS(NS, "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("width", size);
    s.setAttribute("height", size);
    s.setAttribute("aria-hidden", "true");
    s.setAttribute("focusable", "false");
    s.setAttribute("fill", "none");
    s.setAttribute("stroke", "currentColor");
    s.setAttribute("stroke-width", "1.8");
    s.setAttribute("stroke-linecap", "round");
    s.setAttribute("stroke-linejoin", "round");
    if (name === "more") {
      for (const cx of [5, 12, 19]) { const c = document.createElementNS(NS, "circle"); c.setAttribute("cx", cx); c.setAttribute("cy", 12); c.setAttribute("r", 1.6); c.setAttribute("fill", "currentColor"); c.setAttribute("stroke", "none"); s.append(c); }
      return s;
    }
    for (const d of P[name] || []) { const p = document.createElementNS(NS, "path"); p.setAttribute("d", d); s.append(p); }
    return s;
  }
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k === "text") e.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") e.addEventListener(k.slice(2).toLowerCase(), v);
      else e.setAttribute(k, v === true ? "" : String(v));
    }
    for (const c of kids.flat(3)) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
    return e;
  }

  /** A header or toolbar button. title gets the shortcut in brackets; aria-label is the plain label. */
  function button(o) {
    const cls = ["ed-fr-btn", o.text ? "ed-fr-btn--text" : "ed-fr-btn--icon", o.primary ? "ed-fr-btn--primary" : "", o.cls || ""].filter(Boolean).join(" ");
    const b = h("button", { type: "button", class: cls, "aria-label": o.label, title: o.kbd ? `${o.title || o.label} (${o.kbd})` : (o.title || o.label), ...(o.attrs || {}) },
      o.icon ? (typeof o.icon === "string" ? icon(o.icon, o.size || 16) : o.icon) : null,
      o.text ? h("span", { class: "ed-fr-lbl ed-hd-lbl", text: o.text }) : null);
    if (o.run) b.addEventListener("click", (e) => o.run(e));
    return b;
  }

  /* ------------------------------------------------------------------ menu */
  let openMenu = null; // { el, anchor, close, onKey }
  // Capture on window, installed before any editor loads: while a frame menu is open its keys (Esc above all)
  // are the menu's, so Esc closes the menu and never reaches an editor's "Esc leaves" handling.
  window.addEventListener("keydown", (e) => { if (openMenu) openMenu.onKey(e); }, true);
  function closeMenus(refocus) { if (openMenu) openMenu.close(refocus); }
  const labelOf = (el) => {
    const raw = el.getAttribute("data-fr-label") || el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "";
    return raw.replace(/\s*\([^)]*\)\s*$/, "").replace(/\s+/g, " ").trim();
  };
  const kbdOf = (el) => { const m = /\(([^)]+)\)\s*$/.exec(el.getAttribute("title") || ""); return m ? m[1] : ""; };

  /** Click an element that is hidden (it overflowed into "More"): show it, invisible, where the More button
   * is, so a popup it opens (anchored to the clicked button) opens there, then hide it again. */
  function proxyClick(el, at) {
    const r = at.getBoundingClientRect();
    const prev = el.getAttribute("style") || "";
    el.classList.add("is-fr-proxy");
    el.style.cssText = `${prev};position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;visibility:hidden;pointer-events:none;`;
    try { el.click(); } finally {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        el.classList.remove("is-fr-proxy");
        if (prev) el.setAttribute("style", prev); else el.removeAttribute("style");
      }));
    }
  }

  /**
   * A popup menu under (or above) `anchor`. items: [{ label, run, kbd, icon, disabled, checked, sep, node }]
   * `node` is a ready control (a select) shown as its own row. Returns the menu element.
   */
  function menu(anchor, items, o = {}) {
    closeMenus(false);
    const el = h("div", { class: `ed-fr-menu ${o.cls || ""}`, role: "menu", "aria-label": o.label || labelOf(anchor) || "Menu", "data-fr-menu": "" });
    const rows = [];
    let lastSep = true;
    for (const it of items) {
      if (!it) continue;
      if (it.sep) { if (!lastSep) { el.append(h("div", { class: "ed-fr-msep", role: "separator" })); lastSep = true; } continue; }
      lastSep = false;
      if (it.node) { el.append(h("div", { class: "ed-fr-mrow", role: "none" }, it.label ? h("span", { class: "ed-fr-mlbl", text: it.label }) : null, it.node)); continue; }
      const dis = typeof it.disabled === "function" ? it.disabled() : Boolean(it.disabled);
      const role = it.checked == null ? "menuitem" : "menuitemcheckbox";
      const ic = it.icon ? (typeof it.icon === "string" ? icon(it.icon, 16) : it.icon) : null;
      const b = h("button", { type: "button", class: `ed-fr-mi ${it.cls || ""}`, role, tabindex: "-1", "aria-checked": it.checked == null ? null : String(Boolean(it.checked)), disabled: dis || null },
        h("span", { class: "ed-fr-mico", "aria-hidden": "true" }, it.checked ? icon("check", 16) : ic),
        h("span", { class: "ed-fr-mlbl", text: it.label }),
        it.kbd ? h("kbd", { class: "ed-fr-mkbd", text: it.kbd }) : null);
      b.addEventListener("click", (e) => { e.preventDefault(); close(false); (it.run || it.onClick)?.(e); });
      rows.push(b);
      el.append(b);
    }
    while (el.lastChild && el.lastChild.classList.contains("ed-fr-msep")) el.lastChild.remove();
    if (o.keepFocus) el.addEventListener("mousedown", (e) => { if (!e.target.closest("select")) e.preventDefault(); });
    el.tabIndex = -1;
    (o.host || document.body).append(el);
    // place: under the anchor, right edges aligned when there is no room; above when there is no room below
    const r = anchor.getBoundingClientRect(), vw = innerWidth, vh = innerHeight;
    const mw = Math.min(el.offsetWidth, vw - 16), mh = el.offsetHeight;
    let x = o.side ? r.right + 4 : r.left, y = o.side ? r.top : r.bottom + 4;
    if (x + mw > vw - 8) x = Math.max(8, (o.side ? r.left - mw - 4 : r.right - mw));
    if (y + mh > vh - 8) y = Math.max(8, (o.side ? vh - mh - 8 : r.top - mh - 4));
    el.style.left = `${Math.round(x)}px`;
    el.style.top = `${Math.round(y)}px`;
    el.style.maxHeight = `${Math.max(160, vh - 16)}px`;
    anchor.setAttribute("aria-expanded", "true");
    const focusables = () => rows.filter((b) => !b.disabled);
    const onKey = (e) => {
      if (!openMenu || openMenu.el !== el) return;
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(true); return; }
      if (!el.contains(document.activeElement)) { if (e.key === "Tab") close(false); return; }
      const f = focusables(), i = f.indexOf(document.activeElement);
      if (e.key === "Tab") { close(false); return; }
      if (document.activeElement && document.activeElement.tagName === "SELECT") return;
      e.stopImmediatePropagation(); // keys in an open menu never reach the editor's shortcuts
      if (e.key === "ArrowDown") { e.preventDefault(); (f[(i + 1) % f.length] || f[0])?.focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); (f[(i - 1 + f.length) % f.length] || f[f.length - 1])?.focus(); }
      else if (e.key === "Home" || e.key === "End") { e.preventDefault(); (e.key === "Home" ? f[0] : f[f.length - 1])?.focus(); }
      else if (!e.metaKey && !e.ctrlKey && e.key.length === 1 && e.key !== " ") {
        const k = e.key.toLowerCase(), start = i + 1;
        const hit = [...f.slice(start), ...f.slice(0, start)].find((b) => b.textContent.trim().toLowerCase().startsWith(k));
        if (hit) { e.preventDefault(); hit.focus(); }
      }
    };
    const onDown = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) close(false); };
    const onScroll = (e) => { if (!el.contains(e.target)) close(false); };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("resize", onScroll);
    document.addEventListener("scroll", onScroll, true);
    function close(refocus) {
      if (!openMenu || openMenu.el !== el) return;
      openMenu = null;
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("resize", onScroll);
      document.removeEventListener("scroll", onScroll, true);
      anchor.setAttribute("aria-expanded", "false");
      el.remove();
      if (refocus && anchor.isConnected) anchor.focus({ preventScroll: true });
      if (o.onClose) o.onClose();
    }
    openMenu = { el, anchor, close, onKey };
    if (o.focus !== false) (focusables()[0] || el.querySelector("select") || el).focus({ preventScroll: true });
    return el;
  }

  const cls = (el) => (typeof el.className === "string" ? el.className : "");
  const isSep = (el) => el.matches("[data-fr-sep]") || (/(?:^|\s)[\w-]*sep(?:\s|$)/.test(cls(el)) && !el.querySelector("button, select, input"));
  const isSpacer = (el) => /(?:^|\s)[\w-]+-(?:grow|sp|spacer)(?:\s|$)/.test(cls(el)) && !el.children.length;
  const shown = (el) => !el.hidden && getComputedStyle(el).display !== "none";

  /** Menu rows standing in for controls that are hidden (they overflowed). */
  function proxyItems(nodes, at) {
    const out = [];
    for (const n of nodes) {
      if (isSep(n) || isSpacer(n)) { out.push({ sep: true }); continue; }
      const ctrls = n.matches("button, select") ? [n] : [...n.querySelectorAll("button, select")];
      for (const c of ctrls) {
        const hid = c.closest("[hidden]");
        if (hid && (hid === c || n.contains(hid))) continue;
        if (c.matches("select")) {
          const s = h("select", { class: "ed-fr-msel", "aria-label": labelOf(c) });
          for (const op of c.options) s.append(h("option", { value: op.value, text: op.textContent, disabled: op.disabled || null }));
          s.value = c.value;
          s.disabled = c.disabled;
          s.addEventListener("change", () => { c.value = s.value; c.dispatchEvent(new Event("input", { bubbles: true })); c.dispatchEvent(new Event("change", { bubbles: true })); closeMenus(false); });
          out.push({ label: labelOf(c), node: s });
          continue;
        }
        const svg = c.querySelector("svg");
        const pressed = c.getAttribute("aria-pressed");
        out.push({
          label: labelOf(c), kbd: kbdOf(c), icon: svg ? svg.cloneNode(true) : null, disabled: c.disabled,
          checked: pressed == null ? null : pressed === "true",
          run: () => proxyClick(c, at),
        });
      }
    }
    while (out.length && out[0].sep) out.shift();
    return out;
  }

  /* ------------------------------------------------------------------ fit: overflow into "More" */

  /**
   * Keep `bar`'s children on one line (or one column): whatever does not fit is hidden and offered in a
   * "More" menu at the end. o: { label, text, cls, keepFocus, pin: selector never hidden }
   */
  function fit(bar, o = {}) {
    bar.classList.add("ed-fr-fit");
    const more = h("button", { type: "button", class: `ed-fr-tmore ${o.cls || ""}`, "aria-label": o.label || "More tools", title: o.label || "More tools", "aria-haspopup": "menu", "aria-expanded": "false", "data-fr-more": "", "data-fr-pin": "" },
      icon("more", o.iconSize || 16), o.text ? h("span", { class: o.textCls || null, text: "More" }) : null);
    more.hidden = true;
    if (o.keepFocus) more.addEventListener("mousedown", (e) => e.preventDefault());
    more.addEventListener("click", (e) => {
      if (openMenu && openMenu.anchor === more) { closeMenus(true); return; }
      const vertical = getComputedStyle(bar).flexDirection.startsWith("column");
      menu(more, proxyItems(hiddenNow(), more), { label: o.label || "More tools", keepFocus: o.keepFocus, side: vertical, focus: !o.keepFocus || e.detail === 0 });
    });
    bar.append(more);
    let ovf = [];
    const hiddenNow = () => ovf.filter((n) => n.isConnected);
    let last = "", queued = false;
    function layout(force) {
      queued = false;
      if (!bar.isConnected) return;
      const vertical = getComputedStyle(bar).flexDirection.startsWith("column");
      const size = vertical ? bar.clientHeight : bar.clientWidth;
      const key = `${vertical}:${size}:${bar.childElementCount}`;
      if (!force && key === last) return;
      last = key;
      for (const n of ovf) n.classList.remove("is-fr-ovf");
      ovf = [];
      if (more.parentNode !== bar || bar.lastElementChild !== more) bar.append(more);
      more.hidden = true;
      if (!size || getComputedStyle(bar).display === "none") return;
      const over = () => (vertical ? bar.scrollHeight - bar.clientHeight : bar.scrollWidth - bar.clientWidth) > 1;
      if (!over()) return;
      more.hidden = false;
      const pin = o.pin || "[data-fr-pin]";
      const kids = [...bar.children].filter((n) => n !== more && shown(n));
      for (let i = kids.length - 1; i >= 0 && over(); i--) {
        const n = kids[i];
        if (n.matches(pin) || isSpacer(n)) continue;
        n.classList.add("is-fr-ovf");
        ovf.unshift(n);
      }
      // a separator left at the end (before More) or at the start goes too
      const vis = [...bar.children].filter((n) => n !== more && shown(n));
      while (vis.length && (isSep(vis[vis.length - 1]) || isSpacer(vis[vis.length - 1]))) { const n = vis.pop(); if (isSep(n)) { n.classList.add("is-fr-ovf"); ovf.push(n); } }
      if (!ovf.some((n) => !isSep(n))) more.hidden = true;
    }
    // One layout per frame; a forced request is never lost to a plain one already waiting.
    let wantForce = false;
    const kick = (force) => { wantForce = wantForce || force; if (queued) return; queued = true; requestAnimationFrame(() => { const f = wantForce; wantForce = false; layout(f); }); };
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => kick(false)) : null;
    if (ro) ro.observe(bar);
    const mo = new MutationObserver((list) => { if (list.some((m) => m.target !== more && !(m.type === "childList" && [...m.addedNodes, ...m.removedNodes].every((n) => n === more)))) kick(true); });
    mo.observe(bar, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    layout(true);
    return { more, layout: () => layout(true), destroy() { if (ro) ro.disconnect(); mo.disconnect(); more.remove(); for (const n of ovf) n.classList.remove("is-fr-ovf"); } };
  }

  /* ------------------------------------------------------------------ the header */
  const STATUS = { saved: "Saved in this browser", saving: "Saving…", unsaved: "Not saved yet", error: "Not saved: this browser blocks storage", working: "Working…" };
  const ROOTS = new Set();

  function create(o) {
    const ed = o.editor;
    const ctx = o.ctx || {};
    const goBack = o.back && o.back.run ? o.back.run : () => {
      if (typeof ctx.close === "function") return ctx.close();
      if (typeof ctx.back === "function") return ctx.back();
      if (history.length > 1) history.back();
    };
    const B = {};
    B.back = button({ icon: "back", text: "Tools", label: "Back to tools", cls: `ed-fr-back ed-hd-btn ed-hd-btn--back ${(o.back && o.back.cls) || `ed-${ed}-back`}`, attrs: o.back && o.back.attrs, run: () => goBack() });
    B.undo = button({ icon: "undo", label: "Undo", kbd: `${MOD}Z`, cls: `ed-fr-undo ${(o.undo && o.undo.cls) || ""}`, attrs: o.undo && o.undo.attrs, run: (e) => o.undo.run(e) });
    B.redo = button({ icon: "redo", label: "Redo", kbd: (o.redo && o.redo.kbd) || `${SHIFT}${MOD}Z`, cls: `ed-fr-redo ${(o.redo && o.redo.cls) || ""}`, attrs: o.redo && o.redo.attrs, run: (e) => o.redo.run(e) });
    B.open = o.open ? button({ icon: "open", text: o.open.text || "Open", label: o.open.label || "Open a file", kbd: `${MOD}O`, cls: `ed-fr-open ${o.open.cls || ""}`, attrs: o.open.attrs, run: (e) => o.open.run(e) }) : null;
    B.newDoc = o.newDoc ? button({ icon: "plus", text: "New", label: o.newDoc.label || "New", title: o.newDoc.title, cls: `ed-fr-new ed-hd-btn ed-hd-btn--new ${o.newDoc.cls || ""}`, attrs: o.newDoc.attrs, run: (e) => o.newDoc.run(e) }) : null;
    const touch = coarse();
    B.help = o.help ? button({ icon: "help", label: touch ? (o.help.touchLabel || "Touch gestures") : (o.help.label || "Keyboard shortcuts"), kbd: touch ? null : (o.help.kbd || "?"), cls: `ed-fr-help ${o.help.cls || ""}`, attrs: o.help.attrs, run: (e) => o.help.run(e) }) : null;
    B.more = button({ icon: "more", label: o.moreLabel || "More", cls: `ed-fr-more ${o.moreCls || ""}`, attrs: { "aria-haspopup": "menu", "aria-expanded": "false", ...(o.moreAttrs || {}) } });
    B.exportBtn = button({ icon: "download", text: "Export", label: o.exportBtn.label || "Export", title: o.exportBtn.title || "Export: choose a format", kbd: `${MOD}E`, primary: true, cls: `ed-fr-export ed-hd-btn ed-hd-btn--primary ${o.exportBtn.cls || ""}`, attrs: { "aria-haspopup": "dialog", ...(o.exportBtn.attrs || {}) }, run: (e) => o.exportBtn.run(e) });

    const name = o.name;
    name.classList.add("ed-fr-name");
    if (!name.getAttribute("aria-label")) name.setAttribute("aria-label", "File name");
    const stDot = h("i", { class: "ed-fr-dot", "aria-hidden": "true" });
    const stText = h("span", { class: "ed-fr-stxt" });
    const statusEl = h("span", { class: "ed-fr-status", role: "status", "aria-live": "off", "data-state": "" }, stDot, stText);

    const slot = (id, ...kids) => h("div", { class: `ed-fr-slot ed-fr-slot--${id}`, "data-fr-slot": id }, ...kids);
    const extra = (o.extra || []).filter(Boolean);
    const S = {
      back: slot("back", B.back),
      name: slot("name", h("span", { class: "ed-fr-title", text: o.title || "" }), name, o.ext || null, o.meta ? (o.meta.classList.add("ed-fr-meta"), o.meta) : null),
      status: slot("status", statusEl),
      history: slot("history", B.undo, B.redo),
      extra: slot("extra", ...extra),
      file: slot("file", B.open, B.newDoc),
      help: slot("help", B.help),
      more: slot("more", B.more),
      export: slot("export", B.exportBtn),
    };
    S.history.setAttribute("role", "group"); S.history.setAttribute("aria-label", "History");
    S.extra.setAttribute("role", "group"); S.extra.setAttribute("aria-label", o.extraLabel || "View");
    S.file.setAttribute("role", "group"); S.file.setAttribute("aria-label", "File");
    if (!extra.length) S.extra.classList.add("is-empty");
    if (!B.help) S.help.classList.add("is-empty");
    const header = h("header", { class: `ed-fr ed-${ed}-top ${o.cls || ""}`, "data-fr-editor": ed, "aria-label": o.title || "Editor" },
      S.back, S.name, S.status, h("span", { class: "ed-fr-grow", "aria-hidden": "true" }), S.history, S.extra, S.file, S.help, S.more, S.export);

    /* collapsing: what does not fit goes into More, in this order (first goes first) */
    let ovf = [];
    const candidates = () => [
      ...[...S.extra.children].filter((n) => !n.matches("[data-fr-pin]")).reverse(),
      B.help, B.newDoc, B.open,
      ...[...S.extra.children].filter((n) => n.matches("[data-fr-pin]")).reverse(),
      B.redo, B.undo, // only in the narrowest windows (320 px)
    ].filter((n) => n && shown(n));
    const menuItems = () => {
      const extraItems = typeof o.menu === "function" ? o.menu() : (o.menu || []);
      const items = proxyItems(ovf.filter((n) => n.isConnected), B.more);
      if (items.length && extraItems.length) items.push({ sep: true });
      for (const it of extraItems) items.push(it);
      return items;
    };
    let last = "", queued = false;
    function layout(force) {
      queued = false;
      if (!header.isConnected) return;
      const w = header.clientWidth;
      if (!force && String(w) === last) return;
      last = String(w);
      for (const n of ovf) n.classList.remove("is-fr-ovf");
      ovf = [];
      B.more.hidden = false;
      // measure with every slot showing: a slot emptied by the last pass would otherwise hide its buttons, the header
      // would seem to fit, and the next pass would flip back (a layout every frame)
      for (const k of ["extra", "file", "help"]) S[k].classList.remove("is-empty");
      if (!w) return;
      const over = () => header.scrollWidth - header.clientWidth > 1;
      for (const n of candidates()) { if (!over()) break; n.classList.add("is-fr-ovf"); ovf.push(n); }
      S.extra.classList.toggle("is-empty", ![...S.extra.children].some((n) => shown(n)));
      S.file.classList.toggle("is-empty", ![...S.file.children].some((n) => shown(n)));
      S.help.classList.toggle("is-empty", !B.help || !shown(B.help));
      const hasMenu = ovf.length > 0 || (typeof o.menu === "function" ? o.menu().length > 0 : (o.menu || []).length > 0);
      B.more.hidden = !hasMenu;
    }
    // One layout per frame; a forced request (content changed) is never lost to a plain one (a resize) already waiting.
    let wantForce = false;
    const schedule = (force) => { wantForce = wantForce || force; if (queued) return; queued = true; requestAnimationFrame(() => { const f = wantForce; wantForce = false; layout(f); }); };
    const kick = () => schedule(false);
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(kick) : null;
    // What fits can change while the header keeps its width: the name sizes to its text (field-sizing: content), and an
    // editor's CSS can show or hide a button. Every slot is watched; a new layout gives the same answer for the same content,
    // so this settles after one pass.
    const nro = typeof ResizeObserver === "function" ? new ResizeObserver(() => schedule(true)) : null;
    if (ro) ro.observe(header);
    if (nro) { nro.observe(name); for (const k of Object.keys(S)) nro.observe(S[k]); }
    const mo = new MutationObserver(() => schedule(true));
    mo.observe(S.extra, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    mo.observe(S.name, { childList: true, subtree: true, characterData: true });
    mo.observe(S.status, { childList: true, subtree: true, characterData: true });
    B.more.addEventListener("click", (e) => {
      if (openMenu && openMenu.anchor === B.more) { closeMenus(true); return; }
      menu(B.more, menuItems(), { label: o.moreLabel || "More", keepFocus: o.keepFocus, focus: !o.keepFocus || e.detail === 0 });
    });

    /* status line */
    let saveState = "", busyText = "";
    function paint() {
      const state = busyText ? "working" : saveState;
      const text = busyText || (saveState ? (statusText || STATUS[saveState] || "") : "");
      statusEl.dataset.state = state;
      stText.textContent = text;
      statusEl.title = text;
      S.status.classList.toggle("is-empty", !text);
    }
    let statusText = "";
    const fr = {
      header, ...B, slots: S, icon, menu, fit, button,
      layout: () => layout(true),
      /** saved | saving | unsaved | error | "" (nothing open). */
      status(state, text) { saveState = state || ""; statusText = text || ""; paint(); },
      /** A long job is running (text) or finished (null). Shown over the save state. */
      busy(text) { busyText = text || ""; paint(); },
      get state() { return busyText ? "working" : saveState; },
      /** Nothing open: the header shows the editor's name; history, view and status step aside; New and Export are disabled. */
      empty(on) {
        header.dataset.empty = on ? "true" : "false";
        if (B.newDoc) B.newDoc.disabled = Boolean(on);
        B.exportBtn.disabled = Boolean(on);
        layout(true);
      },
      destroy() { if (ro) ro.disconnect(); if (nro) nro.disconnect(); mo.disconnect(); closeMenus(false); window.removeEventListener("keydown", onKey); ROOTS.delete(fr); },
    };
    paint();

    /* ⌘S / ⌘O / ⌘E. Editors that already handle a key call preventDefault, so this runs only for the rest. */
    const root = o.root;
    const live = () => root && root.isConnected && root.offsetParent !== null;
    function onKey(e) {
      if (e.defaultPrevented || !live() || !(e.metaKey || e.ctrlKey) || e.altKey) return;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (k !== "s" && k !== "o" && k !== "e") return;
      if (e.shiftKey) return;
      e.preventDefault(); // never the browser's "Save page" or "Open file" inside an editor
      const modal = document.querySelector("dialog[open]");
      if (modal) return;
      if (k === "s") fr.saveNow();
      else if (k === "o" && o.open) o.open.run(e);
      else if (k === "e" && !B.exportBtn.disabled) o.exportBtn.run(e);
    }
    fr.saveNow = async () => {
      if (typeof o.save !== "function" || !saveState) return;
      let ok = true;
      try { ok = (await o.save()) !== false; } catch { ok = false; }
      fr.status(ok ? "saved" : "error");
      const say = (typeof ctx.toast === "function" && ctx.toast) || (window.OXI_SHELL && window.OXI_SHELL.toast);
      if (typeof say !== "function") return;
      if (ok) say.call(ctx, "Saved in this browser. Export to get a file.", { kind: "ok", action: B.exportBtn.disabled ? undefined : { label: "Export", run: () => o.exportBtn.run() } });
      else say.call(ctx, STATUS.error, "warn");
    };
    window.addEventListener("keydown", onKey);
    if (ctx && typeof ctx.onCleanup === "function") ctx.onCleanup(() => fr.destroy());
    ROOTS.add(fr);
    requestAnimationFrame(() => layout(true));
    return fr;
  }

  window.OXI_EDFRAME = { create, fit, menu, closeMenus, button, icon, MOD, SHIFT, STATUS, get open() { return openMenu ? openMenu.el : null; } };
})();
