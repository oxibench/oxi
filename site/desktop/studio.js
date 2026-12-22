/* Oxibench · the workbench frame and Studio, in the desktop app only (docs/desktop.md).
 *
 * OXI_NATIVE.wb = { show(name, host), side(opts), take(grants), log(…), … }: the stations (Studio, Batch, Watch, Models)
 * share the tool list on the right (side), the chain of steps (chain.js) and the developer panel below (⌘J).
 * Studio: files and pages left, the file before and after in the middle. Small files run as you change a setting; the
 * rest wait for Run. Nothing is written until Save. Pure vanilla JS, no innerHTML. */
"use strict";

(function () {
  const N = window.OXI_NATIVE;
  if (!N || N.wb) return;
  const C = N.chain, S = () => window.OXI_SHELL;
  const el = (...a) => S().el(...a);
  const say = (m, k) => S().toast(m, k);
  const bytes = (n) => S().fmtBytes(n);
  const btn = (text, onClick, cls = "btn btn--ghost btn--sm", more = {}) => el("button", { type: "button", class: cls, text, onClick, ...more });
  const plural = (n, w) => `${n.toLocaleString("en")} ${w}${n === 1 ? "" : "s"}`;
  const MOD = N.os === "macos" || /Mac/.test(navigator.platform) ? "⌘" : "Ctrl+";
  const svg = (...d) => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 16 16"); s.setAttribute("aria-hidden", "true"); for (const x of d) { const p = document.createElementNS(s.namespaceURI, "path"); p.setAttribute("d", x); s.append(p); } return s; };
  const ICON = { up: ["M8 12.5v-9M4.5 7 8 3.5 11.5 7"], down: ["M8 3.5v9M4.5 9 8 12.5 11.5 9"], x: ["M4 4l8 8M12 4l-8 8"], plus: ["M8 3v10M3 8h10"], minus: ["M3 8h10"], dev: ["M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"], left: ["M10 3.5 5.5 8l4.5 4.5"], right: ["M6 3.5 10.5 8 6 12.5"], book: ["M4 2.5h8v11L8 10.7 4 13.5Z"], go: ["M3 8h9.5M9 4.5 12.5 8 9 11.5"] };
  const icon = (n) => svg(...ICON[n]);
  const ibtn = (name, label, onClick, more = {}) => el("button", { type: "button", class: "wk-ib", title: label, "aria-label": label, onClick, ...more }, icon(name));
  const get = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } };
  const put = (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } };
  const FMT = { pdf: "pdf", image: "image", svg: "image", doc: "docs", slides: "slides", table: "sheets", data: "security", audio: "media", video: "media", archive: "archive", font: "media", other: "docs" };
  const badge = (fmt, kind) => el("span", { class: "wk-badge", style: { "--fg": `var(--fmt-${FMT[kind] || "docs"}-fg)`, "--bg": `var(--fmt-${FMT[kind] || "docs"}-bg)` }, text: (C.extOf(fmt) || "file").toUpperCase().slice(0, 6) });

  /* ------------------------------------------------------------------ stations */
  const STATIONS = [["studio", "Studio"], ["batch", "Batch"], ["watch", "Watch"], ["models", "Models"], ["tools", "All tools"]];
  const stations = {}; // name -> { page(host), open(), save(), take(grants), dev() }
  let here = null, root = null;
  const station = () => (here && root && root.isConnected ? stations[here] : null);
  let tabs = null;
  function paintTabs() {
    if (!tabs) return;
    const h = location.hash, now = (/^#\/(studio|batch|watch|models)\b/.exec(h) || [])[1] || "tools";
    for (const b of tabs.children) { const on = b.dataset.go === now; b.classList.toggle("is-on", on); if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); }
    document.documentElement.classList.toggle("is-station", now !== "tools");
    if (now === "tools" && root) { root.remove(); root = null; here = null; } // drops and keys belong to the page on screen
  }
  const goTo = (name) => { put("oxi.station", name); S().setMode("simple", { silent: true }); S().go(name === "tools" ? "#/tools" : `#/${name}`); };
  function header() {
    const inner = document.querySelector(".nav__inner"), brand = inner && inner.querySelector(".brand");
    if (!brand) return;
    tabs = el("nav", { class: "wk-tabs", "aria-label": "Workbench" }, ...STATIONS.map(([id, text], i) => el("button", { type: "button", dataset: { go: id }, title: `${text} (${MOD}${i + 1})`, text, onClick: () => goTo(id) })));
    brand.after(tabs);
    const dev = el("button", { type: "button", class: "icon-btn wk-devb", id: "wk-dev", title: `Developer panel (${MOD}J)`, "aria-label": "Developer panel", "aria-pressed": "false", onClick: () => toggleDev() }, icon("dev"));
    inner.querySelector(".nav__actions").prepend(dev);
    // The header is the window's title bar: an empty part of it moves the window.
    inner.parentElement.addEventListener("mousedown", (e) => {
      if (e.button || e.target.closest("button, a, input, [role=menu]")) return;
      e.preventDefault();
      N.call(e.detail === 2 ? "app.zoom" : "app.drag").catch(() => {});
    });
    paintTabs();
  }

  /** The station's page. simple.js calls it for #/studio, #/batch, #/watch and #/models. */
  function show(name, host) {
    here = name;
    host.textContent = "";
    root = el("div", { class: "wk", dataset: { station: name } });
    host.append(root);
    paintTabs();
    const wait = el("p", { class: "wk-wait", text: "Starting the engine…" });
    root.append(wait);
    C.ready().then(() => {
      if (!wait.isConnected) return;
      wait.remove();
      const body = el("div", { class: "wk-body" });
      root.append(body, devEl());
      stations[name].page(body);
      drawDev();
    }, (e) => { wait.textContent = C.plain(e); wait.classList.add("is-err"); });
  }

  /* ------------------------------------------------------------------ the developer panel */
  const LOG_MAX = 500;
  const lines = []; // { at, kind, text }
  const DEV = [["command", "Command"], ["recipe", "Recipe"], ["job", "Job"], ["plan", "Plan"], ["log", "Log"], ["file", "File"]];
  let devOpen = get("oxi.dev", "0") === "1", devTab = get("oxi.devtab", "command"), dev = null;
  function log(kind, text) {
    lines.push({ at: new Date(), kind, text });
    if (lines.length > LOG_MAX) lines.shift();
    if (devOpen && devTab === "log") drawDev();
  }
  /** Every engine event as one readable line. */
  function logEvent(name, e) {
    if (e.event === "progress" || e.event === "started") return;
    if (e.event === "output") log("ok", `${name}: wrote ${e.path} · ${bytes(e.size)}`);
    else if (e.event === "finished") log(e.ok ? "ok" : "err", `${name}: ${e.ok ? "finished" : "failed"} in ${e.elapsed_ms} ms`);
    else if (e.event === "error") log("err", `${name}: ${e.code} ${e.message}${e.hint ? ` · ${e.hint}` : ""}`);
    else if (e.event === "warning") log("warn", `${name}: ${e.code} ${e.message}`);
    else log("", `${name}: ${e.event}${e.tool ? ` ${e.tool}` : ""}${e.message ? ` ${e.message}` : ""}`);
  }
  function devEl() {
    const pre = el("pre", { class: "wk-dev__out", tabindex: "0" });
    const bar = el("div", { class: "wk-dev__bar" }, el("div", { class: "wk-dev__tabs", role: "tablist", "aria-label": "Developer panel" },
      ...DEV.map(([id, text]) => el("button", { type: "button", role: "tab", dataset: { id }, text, onClick: () => { devTab = id; put("oxi.devtab", id); drawDev(); } }))));
    const copy = btn("Copy", () => S().copyText(pre.textContent, DEV.find(([id]) => id === devTab)[1].toLowerCase()), "wk-link");
    const file = btn("Save as a file…", () => N.saveAs(new Blob([pre.textContent]), `${C.st.name || "recipe"}.yaml`), "wk-link");
    const clear = btn("Clear", () => { lines.length = 0; drawDev(); }, "wk-link");
    bar.append(clear, file, copy, ibtn("x", `Close (${MOD}J)`, () => toggleDev(false)));
    dev = { root: el("section", { class: "wk-dev", "aria-label": "Developer panel" }, bar, pre), pre, bar, copy, file, clear };
    return dev.root;
  }
  let devSeq = 0;
  async function drawDev() {
    const b = document.getElementById("wk-dev");
    if (b) b.setAttribute("aria-pressed", String(devOpen));
    if (!dev || !dev.root.isConnected) return;
    dev.root.hidden = !devOpen;
    if (!devOpen) return;
    for (const t of dev.bar.querySelectorAll("[role=tab]")) t.setAttribute("aria-selected", String(t.dataset.id === devTab));
    dev.file.hidden = devTab !== "recipe"; dev.clear.hidden = devTab !== "log";
    const seq = ++devSeq, s = station(), info = (s && s.dev && s.dev()) || { files: [] };
    const out = (text) => { if (seq === devSeq) { dev.pre.textContent = text; dev.pre.classList.remove("is-hint"); dev.copy.disabled = false; } };
    const hint = (text) => { if (seq === devSeq) { dev.pre.textContent = text; dev.pre.classList.add("is-hint"); dev.copy.disabled = true; dev.file.hidden = true; } };
    if (devTab === "log") {
      if (!lines.length) { hint("Every run shows here: outputs, warnings, error codes, times."); return; }
      dev.pre.classList.remove("is-hint"); dev.copy.disabled = false;
      dev.pre.replaceChildren(...lines.map((l) => el("span", { class: `wk-l ${l.kind ? `is-${l.kind}` : ""}`, text: `${l.at.toLocaleTimeString("en-GB")}  ${l.text}\n` })));
      dev.pre.scrollTop = dev.pre.scrollHeight;
      return;
    }
    if (devTab === "file") { if (info.probe) out(JSON.stringify(info.probe, null, 2)); else hint("Open a file in Studio to see what the engine finds in it: format, BLAKE3, structure, warnings."); return; }
    let job;
    try { job = C.job(); } catch (e) { hint(e.message || "Pick a format or a tool. The same steps show here for the terminal, scripts and the API."); return; }
    if (devTab === "command") out(C.command(job, info.files));
    else if (devTab === "recipe") out(C.recipe(job));
    else if (devTab === "job") out(JSON.stringify(C.masked(job), null, 2));
    else if (!info.plan) hint("Open a file in Studio to see the route the engine takes and what each step costs.");
    else info.plan(job).then((l) => out(l.join("\n")), (e) => hint(`${e.code || ""} ${e.message}`.trim()));
  }
  function toggleDev(on = !devOpen) {
    devOpen = on; put("oxi.dev", on ? "1" : "0");
    if (on && !station()) goTo("studio"); else drawDev();
  }

  /* ------------------------------------------------------------------ the tool list, right */
  /** o: { kind(), fmt(), count(), pickKind: may choose the kind, foot: node, seed(id): first values }. Returns { root, draw }. */
  function side(o) {
    let tab = "convert", view = "list", sel = Math.max(0, C.st.steps.length - 1), adding = false, find = "";
    const box = el("div", { class: "wk-side__scroll" });
    const aside = el("aside", { class: "wk-side", "aria-label": "Tools" }, box, o.foot);
    const kindNow = () => o.kind() || "pdf";
    const touch = () => C.changed("values");
    function pick(id) {
      const steps = C.st.steps, at = steps.findIndex((s) => s.id === id);
      const step = at >= 0 && !adding ? steps[at] : { id, values: (o.seed && o.seed(id)) || {} };
      if (at >= 0 && !adding) sel = at;
      else if (adding || !steps.length) { steps.push(step); sel = steps.length - 1; } else { sel = Math.min(sel, steps.length - 1); steps[sel] = step; }
      adding = false; find = ""; view = "step";
      if (S().playSound) S().playSound("click");
      C.fields(id, (C.tool(id) || {}).options, step.values, () => {}); // our defaults reach the first run
      C.st.name = "";
      C.changed("steps");
    }
    const card = (id) => {
      const on = C.st.steps.some((s) => s.id === id), about = C.aboutOf(id), need = C.many(id) && o.many !== false && (o.count ? o.count() : 0) < 2;
      return el("button", { type: "button", class: `wk-tool${on ? " is-on" : ""}`, dataset: { id }, "aria-pressed": String(on), onClick: () => pick(id) },
        el("b", { text: C.nameOf(id) }), el("small", { text: need ? `${about}. Needs two or more files` : about }));
    };
    const fits = (id) => o.many !== false || !C.many(id);
    function list(offer, kind) {
      const out = [];
      if (find) {
        const q = find.toLowerCase(), hit = (id) => `${C.nameOf(id)} ${C.aboutOf(id)} ${id}`.toLowerCase().includes(q);
        const ids = [...new Set(["edit", "combine", "protect", "inspect"].flatMap((t) => [...offer[t].top, ...offer[t].rest]))].filter((id) => hit(id) && fits(id));
        const fm = [...offer.convert.top, ...offer.convert.rest].filter((f) => `${C.formatName(f)} ${f}`.toLowerCase().includes(q));
        if (fm.length) out.push(pills(fm));
        out.push(...ids.map(card));
        if (!out.length) out.push(el("p", { class: "wk-note", text: `Nothing for this file matches “${find}”.` }));
        return out;
      }
      if (tab === "convert") {
        const { top, rest } = offer.convert;
        if (!top.length && !rest.length) return [el("p", { class: "wk-note", text: "This file has no other format to go to. See Edit." })];
        out.push(pills(top.length ? top : rest));
        if (top.length && rest.length) out.push(el("details", { class: "wk-more", open: rest.includes(C.st.to) || null }, el("summary", { text: `${rest.length} more formats` }), pills(rest)));
        const enc = C.st.to && C.encoderOf(C.st.to);
        if (enc && [...top, ...rest].includes(C.st.to)) { const f = C.fields(enc.id, enc.options, C.st.toValues, touch); if (f.length) out.push(el("div", { class: "wk-opts" }, el("h3", { text: `${C.formatName(C.st.to)} settings` }), ...f)); }
        return out;
      }
      const { top, rest } = offer[tab], r = rest.filter(fits);
      out.push(...top.filter(fits).map(card));
      if (r.length) out.push(el("details", { class: "wk-more", open: C.st.steps.some((s) => r.includes(s.id)) || null }, el("summary", { text: `${r.length} more` }), ...r.sort((a, b) => C.nameOf(a).localeCompare(C.nameOf(b))).map(card)));
      if (!out.length) out.push(el("p", { class: "wk-note", text: tab === "combine" ? "These tools join several files. Open them together in Studio." : "Nothing here for this kind of file." }));
      return out;
    }
    const pills = (fmts) => el("div", { class: "wk-pills", role: "group", "aria-label": "Convert to" }, ...fmts.map((f) => el("button", { type: "button", title: C.formatName(f), "aria-pressed": String(C.st.to === f), text: C.extOf(f).toUpperCase(),
      onClick: () => { C.st.to = C.st.to === f ? "" : f; C.st.toValues = {}; C.st.name = ""; if (S().playSound) S().playSound("click"); C.changed("steps"); } })));
    function draw() {
      const kind = kindNow(), offer = C.offer(kind, o.fmt());
      if (sel >= C.st.steps.length) sel = Math.max(0, C.st.steps.length - 1);
      const step = view === "step" && C.st.steps[sel];
      const keepAt = box.scrollTop, had = document.activeElement && box.contains(document.activeElement) ? document.activeElement.dataset.id || document.activeElement.textContent : null;
      if (step) {
        const t = C.tool(step.id), f = [C.passwordField(step, touch), ...C.fields(step.id, t.options, step.values, touch)].filter(Boolean);
        box.replaceChildren(el("button", { type: "button", class: "wk-back", onClick: () => { view = "list"; draw(); } }, icon("left"), "Tools"),
          el("div", { class: "wk-opts" }, el("h2", { text: C.nameOf(step.id) }), el("p", { class: "wk-note", text: C.aboutOf(step.id) || t.summary }),
            ...f, f.length ? null : el("p", { class: "wk-note", text: "No settings." }), step.id === "pdf.redact" ? el("p", { class: "wk-warn", text: "Redacted content cannot be brought back from the new file. Keep the original." }) : null));
        const first = box.querySelector(".wk-opts input[type=text], .wk-opts input[type=password]");
        if (first && !had) first.focus({ preventScroll: true });
        return;
      }
      view = "list";
      const search = el("input", { type: "search", class: "wk-find", placeholder: "Find a tool or format", "aria-label": "Find a tool or format", value: find, autocomplete: "off", spellcheck: "false" });
      const listBox = el("div", { class: "wk-list" }, ...list(offer, kind));
      search.addEventListener("input", () => { find = search.value.trim(); tabBar.hidden = Boolean(find); listBox.replaceChildren(...list(offer, kind)); });
      search.addEventListener("keydown", (e) => { if (e.key === "Enter") { const b = listBox.querySelector("button"); if (b) b.click(); } else if (e.key === "Escape" && find) { e.stopPropagation(); find = ""; draw(); } });
      const tabBar = el("div", { class: "wk-stabs", role: "tablist", "aria-label": "Kinds of tools", hidden: Boolean(find) || null },
        ...C.TABS.filter(([t]) => t === "convert" || offer[t].top.some(fits) || offer[t].rest.some(fits)).map(([t]) => el("button", { type: "button", role: "tab", "aria-selected": String(t === tab), text: C.tabName(t, kind), onClick: () => { tab = t; draw(); const b = box.querySelector(".wk-stabs [aria-selected=true]"); if (b) b.focus(); } })));
      if (!tabBar.querySelector("[aria-selected=true]")) { tab = "convert"; tabBar.firstChild.setAttribute("aria-selected", "true"); }
      const kindSel = o.pickKind ? el("select", { "aria-label": "Kind of files" }, ...C.KINDS.map(([k, t]) => el("option", { value: k, text: t }))) : null;
      if (kindSel) { kindSel.value = kind; kindSel.addEventListener("change", () => { o.pickKind(kindSel.value); draw(); }); }
      box.replaceChildren(...[kindSel && el("label", { class: "wk-kind" }, el("span", { text: "Tools for" }), kindSel), adding ? el("p", { class: "wk-adding" }, `Pick step ${C.st.steps.length + 1}`, btn("Cancel", () => { adding = false; draw(); }, "wk-link")) : null, search, tabBar, listBox].filter(Boolean));
      box.scrollTop = keepAt;
      if (had) { const b = [...box.querySelectorAll("button")].find((x) => (x.dataset.id || x.textContent) === had); if (b) b.focus({ preventScroll: true }); }
    }
    return {
      root: aside, draw,
      edit(i) { sel = i; view = "step"; adding = false; draw(); },
      formats() { view = "list"; tab = "convert"; find = ""; draw(); },
      list() { view = "list"; adding = false; draw(); },
      add() { adding = true; view = "list"; if (tab === "convert") tab = "edit"; draw(); const f = box.querySelector(".wk-find"); if (f) f.focus(); },
      get sel() { return view === "step" ? sel : -1; },
    };
  }

  /* ------------------------------------------------------------------ the chain, as a bar */
  function chainBar(getSide, from) {
    const bar = el("div", { class: "wk-chain", role: "group", "aria-label": "Steps" });
    const kill = (label, run) => el("button", { type: "button", class: "wk-chip__x", "aria-label": `Remove ${label}`, title: "Remove", onClick: (e) => { e.stopPropagation(); C.st.name = ""; run(); C.changed("steps"); } }, icon("x"));
    let drag = -1;
    function draw() {
      const s = getSide(), out = [], src = from();
      if (src) out.push(src);
      C.st.steps.forEach((step, i) => {
        const name = C.nameOf(step.id);
        const chip = el("span", { class: `wk-chip${s.sel === i ? " is-on" : ""}`, draggable: "true" }, el("button", { type: "button", text: name, title: `${name}: settings`, onClick: () => { s.edit(i); draw(); } }), kill(name, () => C.st.steps.splice(i, 1)));
        chip.addEventListener("dragstart", (e) => { drag = i; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", name); });
        chip.addEventListener("dragover", (e) => { if (drag >= 0 && drag !== i) e.preventDefault(); });
        chip.addEventListener("drop", (e) => { if (drag < 0) return; e.preventDefault(); e.stopPropagation(); const [x] = C.st.steps.splice(drag, 1); C.st.steps.splice(i, 0, x); drag = -1; C.changed("steps"); });
        chip.addEventListener("dragend", () => { drag = -1; });
        out.push(chip);
      });
      if (C.st.to) out.push(el("span", { class: "wk-chip is-to" }, el("button", { type: "button", text: C.formatName(C.st.to), title: "Format settings", onClick: () => { s.formats(); draw(); } }), kill(C.formatName(C.st.to), () => { C.st.to = ""; C.st.toValues = {}; })));
      const row = [];
      out.forEach((n, i) => { if (i) row.push(el("span", { class: "wk-arrow", "aria-hidden": "true" }, icon("right"))); row.push(n); });
      if (C.st.steps.length) row.push(el("button", { type: "button", class: "wk-add", onClick: () => s.add() }, icon("plus"), "Add step"));
      bar.replaceChildren(...row, el("span", { class: "wk-sp" }), el("button", { type: "button", class: "wk-link wk-rec", "aria-haspopup": "menu", onClick: (e) => recipeMenu(e.currentTarget) }, icon("book"), C.st.name || "Recipes"));
    }
    return { root: bar, draw };
  }

  /* ------------------------------------------------------------------ recipes */
  let menu = null;
  function closeMenu() { if (menu) { menu.remove(); menu = null; } }
  document.addEventListener("pointerdown", (e) => { if (menu && !menu.contains(e.target)) closeMenu(); }, true);
  function recipeMenu(anchor) {
    if (menu) { closeMenu(); return; }
    const item = (r, own) => el("div", { class: "wk-mi" }, el("button", { type: "button", role: "menuitem", onClick: () => { closeMenu(); C.recipes.use(r); } }, el("b", { text: r.name }), el("small", { text: r.about || C.say({ pipeline: { steps: r.steps.map(([tool]) => ({ tool })) }, format: r.to }) })),
      own ? ibtn("x", `Delete ${r.name}`, () => { C.recipes.remove(r.name); closeMenu(); recipeMenu(anchor); }) : null);
    const own = C.recipes.mine();
    menu = el("div", { class: "wk-menu", role: "menu", "aria-label": "Recipes" },
      ...(own.length ? [el("h3", { text: "Yours" }), ...own.map((r) => item(r, true))] : []), el("h3", { text: "To start with" }), ...C.recipes.start.map((r) => item(r)),
      el("div", { class: "wk-menu__foot" }, btn("Save these steps…", () => { closeMenu(); saveRecipe(); }, "btn btn--ghost btn--sm", { disabled: C.empty() || null }), btn("Clear steps", () => { closeMenu(); C.st.steps = []; C.st.to = ""; C.st.toValues = {}; C.st.name = ""; C.changed("steps"); }, "btn btn--ghost btn--sm", { disabled: C.empty() || null })));
    document.body.append(menu);
    const r = anchor.getBoundingClientRect(), m = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(r.right - m.width, innerWidth - m.width - 8))}px`;
    menu.style.top = `${r.top - m.height - 6 > 60 ? r.top - m.height - 6 : Math.min(r.bottom + 6, innerHeight - m.height - 8)}px`;
    menu.addEventListener("keydown", (e) => {
      const all = [...menu.querySelectorAll("button:not(:disabled)")], i = all.indexOf(document.activeElement);
      if (e.key === "Escape") { e.stopPropagation(); closeMenu(); anchor.focus(); } else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); all[(i + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length].focus(); }
    });
    menu.querySelector("button").focus();
  }
  function saveRecipe() {
    const input = el("input", { type: "text", maxlength: "60", value: C.st.name || C.say(), "aria-label": "Name", spellcheck: "false" });
    const ok = el("button", { type: "submit", class: "btn btn--primary btn--sm", text: "Save" });
    const dlg = el("dialog", { class: "sx-dialog nb-ask", "aria-label": "Save recipe" }, el("form", { method: "dialog" }, el("h2", { text: "Save recipe" }), el("p", { text: "Use it again in Studio, Batch and Watch. Passwords are not kept." }), el("label", { class: "wk-f" }, el("span", { text: "Name" }), input),
      el("div", { class: "sx-btns" }, btn("Cancel", () => dlg.close()), ok)));
    dlg.addEventListener("submit", (e) => { e.preventDefault(); const n = input.value.trim(); if (!n) return; C.recipes.save(n, station() && station().kind ? station().kind() : ""); dlg.close(); say(`Saved “${n}”`, "ok"); C.changed("name"); });
    dlg.addEventListener("close", () => dlg.remove());
    document.body.append(dlg); dlg.showModal(); input.select();
  }

  /* ------------------------------------------------------------------ files, and how each kind looks */
  const PREVIEW_MAX = 300e6; // bytes read into the page at most
  const OWN = /^(png|jpeg|webp|gif|svg|avif|bmp|ico)$/;
  const urls = new Set();
  const urlOf = (data, type) => { const u = URL.createObjectURL(new Blob([data], { type })); urls.add(u); return u; };
  const MIME = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon", mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", opus: "audio/ogg", m4a: "audio/mp4", aac: "audio/aac", mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska" };
  /** One file, before or after: { name, size, fmt, kind, grant, data }. */
  function item(o) {
    return { ...o,
      async bytes() { if (!this.data) this.data = new Uint8Array((await N.call("file.read", { id: this.grant.id })).bytes); return this.data; },
      ref() { return this.data || !this.grant ? { name: this.name, data: this.data } : { id: this.grant.id }; } };
  }
  const quiet = async (job, f) => {
    const r = await N.run(job, [f]).result, bad = r.summary.failures[0];
    if (bad) throw Object.assign(new Error(bad.message), bad);
    return r;
  };
  const step = (tool, opts) => ({ pipeline: { steps: [opts ? { tool, opts } : { tool }] } });
  function look(it) {
    if (it.view) return it.view;
    it.view = (async () => {
      if (it.size > PREVIEW_MAX) return { type: "none", text: `Too large to preview (${bytes(it.size)}). Tools still work on it.` };
      const { fmt, kind } = it;
      if (OWN.test(fmt)) return { type: "image", url: urlOf(await it.bytes(), MIME[fmt]) };
      if (kind === "image") return { type: "image", url: urlOf((await quiet({ ...step("image.resize", { width: 6000, height: 6000, no_upscale: true }), format: "png" }, it.ref())).outputs[0].data, "image/png") };
      if (kind === "pdf" || kind === "slides" || (kind === "doc" && !C.isText(fmt))) {
        let ref = it.ref(), n = it.probe && it.probe.pdf && it.probe.pdf.pages;
        if (it.probe && it.probe.pdf && it.probe.pdf.encrypted) return { type: "none", text: "This PDF needs its password before it can be shown." };
        if (kind !== "pdf") ref = { name: "view.pdf", data: new Uint8Array((await quiet({ format: "pdf" }, ref)).outputs[0].data) };
        if (!n) n = (await N.call("engine.probe", { file: ref.id ? { id: ref.id } : { name: "view.pdf", bytes: ref.data.byteLength } }, ref.id ? undefined : ref.data)).report.pdf.pages;
        const got = new Map();
        return { type: "pages", count: n, page(i, dpi) {
          const key = `${i}@${dpi}`;
          if (!got.has(key)) got.set(key, quiet(step("pdf.render", { pages: String(i + 1), dpi }), ref).then((r) => urlOf(r.outputs[0].data, "image/png")));
          return got.get(key);
        } };
      }
      if (kind === "table") {
        const csv = fmt === "csv" ? await it.bytes() : new Uint8Array((await quiet({ format: "csv" }, it.ref())).outputs[0].data);
        return { type: "table", ...rowsOf(new TextDecoder().decode(csv.subarray(0, 400000)), csv.length > 400000) };
      }
      if (kind === "audio" || kind === "video") return { type: kind, url: urlOf(await it.bytes(), MIME[fmt] || "") };
      if (kind === "archive") { const r = await quiet(step("archive.list"), it.ref()); return { type: "data", data: reportOf(r) }; }
      if (kind === "font") { const name = `wk-${crypto.randomUUID()}`, face = new FontFace(name, (await it.bytes()).slice().buffer); await face.load(); document.fonts.add(face); return { type: "font", name }; }
      const b = await it.bytes();
      if (C.isText(fmt) || kind === "data" || !b.subarray(0, 2000).includes(0)) return { type: "text", text: new TextDecoder().decode(b.subarray(0, 200000)), cut: b.length > 200000 };
      return { type: "text", text: hex(b), hex: true };
    })();
    it.view.catch(() => {});
    return it.view;
  }
  const hex = (b) => { const out = []; for (let i = 0; i < Math.min(b.length, 1024); i += 16) { const r = [...b.subarray(i, i + 16)]; out.push(`${i.toString(16).padStart(8, "0")}  ${r.map((x) => x.toString(16).padStart(2, "0")).join(" ").padEnd(48)}  ${r.map((x) => (x > 31 && x < 127 ? String.fromCharCode(x) : ".")).join("")}`); } return out.join("\n"); };
  function rowsOf(text, cut) {
    const rows = [[]]; let cell = "", q = false;
    for (let i = 0; i < text.length && rows.length <= 201; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += c; i++; } else q = false; } else cell += c; } else if (c === '"') q = true;
      else if (c === ",") { rows[rows.length - 1].push(cell); cell = ""; } else if (c === "\n") { rows[rows.length - 1].push(cell.replace(/\r$/, "")); cell = ""; rows.push([]); } else cell += c;
    }
    if (cell || rows[rows.length - 1].length) rows[rows.length - 1].push(cell);
    const total = text.split("\n").length - 1;
    return { rows: rows.filter((r) => r.length).slice(0, 201), more: cut || total > 201 ? `First 200 rows${cut ? "" : ` of ${(total - 1).toLocaleString("en")}`}` : "" };
  }
  const reportOf = (r) => { const x = r.summary.inspect[0]; return x && x.tool && "result" in x ? x.result : x; };

  const NUMBER = /^-?[\d.,]+ ?%?$/;
  /** Draws an item into the stage. at: { page }. */
  async function drawView(host, it, at) {
    const v = await look(it);
    const put = (...n) => { host.replaceChildren(...n); host.dataset.type = v.type; };
    if (v.type === "image") { const img = el("img", { src: v.url, alt: it.name, class: "wk-img", draggable: "false" }); await img.decode().catch(() => {}); put(img); }
    else if (v.type === "pages") { const img = el("img", { alt: `Page ${at.page + 1}`, class: "wk-img is-page", draggable: "false", src: await v.page(Math.min(at.page, v.count - 1), at.dpi || 144) }); await img.decode().catch(() => {}); put(img); }
    else if (v.type === "table") put(el("div", { class: "wk-table" }, el("table", {}, el("thead", {}, el("tr", {}, el("th", { class: "wk-n" }), ...(v.rows[0] || []).map((c, i) => el("th", { text: c, class: v.rows.length > 1 && NUMBER.test((v.rows[1] || [])[i] || "") ? "is-num" : null })))), el("tbody", {}, ...v.rows.slice(1).map((r, i) => el("tr", {}, el("td", { class: "wk-n", text: String(i + 1) }), ...r.map((c) => el("td", { text: c, class: NUMBER.test(c) ? "is-num" : null }))))))), v.more ? el("p", { class: "wk-note", text: v.more }) : "");
    else if (v.type === "text") put(el("pre", { class: "wk-text", text: v.text }), v.cut ? el("p", { class: "wk-note", text: "Start of the file" }) : v.hex ? el("p", { class: "wk-note", text: "First 1 KB" }) : "");
    else if (v.type === "data") put(dataView(v.data));
    else if (v.type === "audio" || v.type === "video") put(el(v.type, { src: v.url, controls: true, preload: "metadata", class: "wk-media" }));
    else if (v.type === "font") put(el("div", { class: "wk-font", style: { fontFamily: v.name } }, el("p", { text: "Aa" }), el("p", { text: "The quick brown fox jumps over the lazy dog" }), el("p", { text: "ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 & ! ? € @" })));
    else put(el("p", { class: "wk-note", text: v.text }));
    return v;
  }
  /** What an inspect tool found: text as text, a list as a table, the rest as rows. */
  function dataView(d) {
    const cell = (v, k = "") => (v == null ? "" : typeof v === "boolean" ? (v ? "Yes" : "No") : typeof v === "object" ? JSON.stringify(v) : typeof v === "number" && /size$|^bytes$/.test(k) ? bytes(v) : typeof v === "number" && /^mtime$/.test(k) ? new Date(v * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : String(v));
    const SKIP = new Set(["schema_version", "file", "mode"]); // the raw report is what Save and Copy give
    if (d && typeof d === "object" && typeof d.text === "string") return el("pre", { class: "wk-text", text: d.text || "No text found." });
    const list = Array.isArray(d) ? d : d && typeof d === "object" ? Object.values(d).find((v) => Array.isArray(v) && v.length && typeof v[0] === "object") : null;
    const flat = d && typeof d === "object" && !Array.isArray(d) ? Object.entries(d).filter(([k, v]) => v !== list && !SKIP.has(k)).flatMap(([k, v]) => (v && typeof v === "object" && !Array.isArray(v) ? Object.entries(v) : [[k, v]])) : [];
    const word = (k) => { const t = k === "mtime" ? "modified" : String(k).replace(/_/g, " "); return t[0].toUpperCase() + t.slice(1); };
    const out = [];
    if (flat.length) out.push(el("dl", { class: "wk-facts" }, ...flat.flatMap(([k, v]) => [el("dt", { text: word(k) }), el("dd", { text: cell(v, k) || "–" })])));
    if (list) { const keys = [...new Set(list.slice(0, 50).flatMap((r) => Object.keys(r)))].filter((k) => !SKIP.has(k)).slice(0, 8); out.push(el("table", {}, el("thead", {}, el("tr", {}, ...keys.map((k) => el("th", { text: word(k) })))), el("tbody", {}, ...list.slice(0, 500).map((r) => el("tr", {}, ...keys.map((k) => el("td", { text: cell(r[k], k), class: typeof r[k] === "number" ? "is-num" : null }))))))); }
    if (!out.length) out.push(el("pre", { class: "wk-text", text: JSON.stringify(d, null, 2) }));
    return el("div", { class: "wk-table wk-report" }, ...out);
  }
  const textOfReport = (d) => (d && typeof d.text === "string" ? d.text : JSON.stringify(d, null, 2));

  /* ------------------------------------------------------------------ zoom */
  const ZOOMS = [0.05, 0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.5, 2, 3, 4, 8, 16, 32];
  const PAD = 24; // around the picture, as .wk-view has it
  /** Sizes the picture in a stage. 100% is one pixel of the file on one pixel of the screen; a page has its paper size.
   *  onChange after every change of size; sharper() when a page needs more pixels than it was drawn with. */
  function zoomer(stage, onChange, sharper) {
    let at = null, box = null, w = 0, h = 0, unit = 1, page = false; // at: null follows the window ("Fit")
    const clamp = (z) => Math.min(ZOOMS[ZOOMS.length - 1], Math.max(ZOOMS[0], z));
    const fit = () => Math.min(page ? 1.5 : 1, Math.max(ZOOMS[0], Math.min((stage.clientWidth - 2 * PAD) / (w * unit), (stage.clientHeight - 2 * PAD) / (h * unit))));
    const now = () => (at == null ? fit() : at);
    const dpi = () => (page && at != null && at * devicePixelRatio > 1.9 ? 288 : 144);
    function size() {
      if (!box || !stage.clientWidth) return;
      box.style.width = `${w * unit * now()}px`; box.style.height = `${h * unit * now()}px`;
      box.classList.toggle("is-pixels", !page && now() >= 4);
      stage.classList.toggle("is-pan", stage.scrollWidth > stage.clientWidth || stage.scrollHeight > stage.clientHeight);
    }
    /** z: a number, or null for Fit. The point under (x, y) stays where it is; without one, the middle of the stage does. */
    function set(z, x, y) {
      if (!box) return;
      const s = stage.getBoundingClientRect(), a = box.getBoundingClientRect(), was = dpi();
      if (x == null) { x = s.left + s.width / 2; y = s.top + s.height / 2; }
      const fx = (x - a.left) / a.width, fy = (y - a.top) / a.height;
      at = z == null ? null : clamp(z);
      size();
      const b = box.getBoundingClientRect();
      stage.scrollLeft += b.left + fx * b.width - x; stage.scrollTop += b.top + fy * b.height - y;
      onChange();
      if (dpi() !== was) sharper();
    }
    const step = (by, x, y) => { const z = now(); set(by > 0 ? ZOOMS.find((n) => n > z * 1.01) || z : [...ZOOMS].reverse().find((n) => n < z * 0.99) || z, x, y); };
    new ResizeObserver(() => { if (at == null) { size(); if (box) onChange(); } }).observe(stage);
    // Two fingers on the trackpad: WebKit tells it as gestures, Chromium as a wheel with Ctrl. ⌘ and the wheel too.
    stage.addEventListener("wheel", (e) => { if (box && (e.ctrlKey || e.metaKey)) { e.preventDefault(); set(now() * Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) / 100), e.clientX, e.clientY); } }, { passive: false });
    let start = 1;
    stage.addEventListener("gesturestart", (e) => { e.preventDefault(); start = now(); });
    stage.addEventListener("gesturechange", (e) => { e.preventDefault(); if (box) set(start * e.scale, e.clientX, e.clientY); });
    stage.addEventListener("gestureend", (e) => e.preventDefault());
    stage.addEventListener("dblclick", (e) => { if (e.target.closest(".wk-img")) set(at == null ? 1 : null, e.clientX, e.clientY); });
    // Drag the picture around when it is larger than the stage.
    stage.addEventListener("pointerdown", (e) => {
      if (e.button || !stage.classList.contains("is-pan") || !e.target.closest(".wk-img")) return;
      const x = e.clientX + stage.scrollLeft, y = e.clientY + stage.scrollTop;
      const drag = (m) => { stage.scrollLeft = x - m.clientX; stage.scrollTop = y - m.clientY; };
      const end = () => { stage.classList.remove("is-drag"); window.removeEventListener("pointermove", drag); window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", end); };
      stage.classList.add("is-drag");
      window.addEventListener("pointermove", drag); window.addEventListener("pointerup", end); window.addEventListener("pointercancel", end);
    });
    return {
      set, step, dpi, size,
      /** A new picture: el is what gets the size, img holds the pixels. Null when there is nothing to zoom. */
      use(el, img, isPage) { box = el; if (!el) { stage.classList.remove("is-pan"); return; } page = isPage; w = img.naturalWidth || 800; h = img.naturalHeight || 600; unit = isPage ? 96 / dpi() : /\.svg$/i.test(img.alt) ? 1 : 1 / devicePixelRatio; size(); },
      reset() { at = null; },
      get on() { return Boolean(box); },
      bar: () => [ibtn("minus", `Zoom out (${MOD}−)`, () => step(-1), { disabled: now() <= ZOOMS[0] || null }),
        btn(`${Math.round(now() * 100)}%`, () => set(1), "wk-link wk-pct", { title: "Actual size", "aria-label": `Zoom ${Math.round(now() * 100)}%, set actual size` }),
        ibtn("plus", `Zoom in (${MOD}+)`, () => step(1), { disabled: now() >= ZOOMS[ZOOMS.length - 1] || null }),
        btn("Fit", () => set(null), "wk-link", { title: `Fit the window (${MOD}0)`, "aria-pressed": String(at == null) })],
    };
  }

  /* ------------------------------------------------------------------ Studio */
  const LIVE_MAX = 12e6;
  const SLOW = /^(ml\.|apple\.ocr|apple\.remove-bg|video\.|pdf\.ocr|crypto\.(en|de)crypt|image\.trace|archive\.create)/;
  const st = { files: [], at: 0, page: 0, mode: "before", res: null, out: 0, err: null, run: null, stale: true, live: get("oxi.live", "1") === "1", ui: null };
  const cur = () => st.files[st.at] || null;
  const on = () => here === "studio" && st.ui && st.ui.root.isConnected;
  const RECENT = "oxi.studio.recent";
  const recents = () => { try { return JSON.parse(get(RECENT, "[]")); } catch { return []; } };

  async function add(list, replace) {
    const fresh = [];
    for (const src of list) {
      try {
        if (src.dir) { const inner = (await N.call("file.list", { id: src.id })).filter((g) => !g.dir).slice(0, 200); fresh.push(...(await Promise.all(inner.map(open)))); } else fresh.push(await open(src));
      } catch (e) { say(`${src.name} could not be opened. ${C.plain(e)}`, "err"); }
    }
    if (!fresh.length) return;
    if (replace) st.files = [];
    const known = new Set(st.files.map((f) => f.grant && f.grant.id));
    const news = fresh.filter((f) => !f.grant || !known.has(f.grant.id));
    st.files.push(...news);
    const first = news[0] || st.files.find((f) => f.grant && f.grant.id === fresh[0].grant.id);
    put(RECENT, JSON.stringify([...news.filter((f) => f.grant && f.grant.folder != null).map((f) => f.grant), ...recents().filter((g) => !news.some((f) => f.grant && f.grant.id === g.id))].slice(0, 8)));
    if (S().playSound) S().playSound("drop");
    if (on()) focus(st.files.indexOf(first)); else { st.at = st.files.indexOf(first); st.page = 0; st.res = null; st.stale = true; swapChain(); }
  }
  /** A grant or a File → an item with what the engine found in it. */
  async function open(src) {
    const file = src instanceof File;
    const grant = file ? N.grantOf(src) : src;
    const data = file && !grant ? new Uint8Array(await src.arrayBuffer()) : null;
    let report = { flags: [] };
    try { ({ report } = await N.call("engine.probe", { file: grant ? { id: grant.id } : { name: src.name, bytes: data.byteLength } }, data || undefined)); } catch (e) { if (e.code !== "E-DETECT-UNKNOWN") throw e; } // still a file to encrypt, hash or pack
    return item({ name: src.name, size: file ? src.size : grant.size, grant, data, probe: report, fmt: report.format || "", kind: C.kindOf(report.format) });
  }
  /** The steps belong to a kind of file: going from a picture to a sheet brings back the steps used on sheets. */
  const chains = new Map();
  let chainKind = "";
  function swapChain() {
    const c = cur(), s = C.st;
    if (!c) return;
    s.from = c.fmt;
    if (chainKind && chainKind !== c.kind && (st.files.length > 1 || !C.empty())) {
      chains.set(chainKind, { steps: s.steps, to: s.to, toValues: s.toValues, name: s.name });
      Object.assign(s, chains.get(c.kind) || { steps: [], to: "", toValues: {}, name: "" });
    }
    chainKind = c.kind;
  }
  function focus(i) {
    st.at = Math.max(0, Math.min(i, st.files.length - 1)); st.page = 0; st.res = null; st.out = 0; st.err = null; st.stale = true; st.mode = "before";
    if (st.run) st.run.cancel();
    swapChain(); draw(); schedule();
  }
  const manyNow = () => C.st.steps.some((s) => C.many(s.id)) || (st.files.length > 1 && C.st.steps.some((s) => /^(archive\.create|pdf\.from-images)$/.test(s.id)));
  /** What a run reads: the file on the bench, or for a tool that joins files every open one of its kind. */
  const inputs = () => {
    const c = cur();
    if (!c || !manyNow()) return c ? [c] : [];
    return C.st.steps.some((s) => /^(archive\.create|video\.replace-audio)$/.test(s.id)) ? st.files : st.files.filter((f) => f.kind === c.kind);
  };
  function liveOk() { return st.live && !C.st.steps.some((s) => SLOW.test(s.id)) && inputs().reduce((n, f) => n + f.size, 0) <= LIVE_MAX; }
  let timer = 0;
  function schedule() {
    clearTimeout(timer);
    st.stale = true;
    if (st.run) st.run.cancel();
    let ok = false;
    try { C.job(); ok = Boolean(cur()); st.err = null; st.ask = false; } catch (e) { st.err = e.message || null; st.ask = true; if (!e.message) { const had = st.res; st.res = null; st.mode = "before"; if (had && on()) drawStage(); } }
    const joins = C.st.steps.find((s) => C.many(s.id));
    if (joins && inputs().length < 2) { ok = false; st.err = `${C.nameOf(joins.id)} needs two or more files of this kind. Add them on the left.`; st.ask = true; }
    if (ok && liveOk()) timer = setTimeout(() => run(), 280);
    drawRun();
  }
  async function run() {
    clearTimeout(timer);
    const c = cur();
    if (!c || st.run) return null;
    let job;
    try { job = C.job(); } catch (e) { st.err = e.message || "Pick a format or a tool first."; drawRun(); return null; }
    const list = inputs(), label = list.length > 1 ? plural(list.length, "file") : c.name;
    const h = N.run(job, list.map((f) => f.ref()), { onEvent: (e) => { logEvent(label, e); if (e.event === "progress" && st.run === h) { h.part = e.total ? e.done / e.total : 0; drawBar(); } } });
    st.run = h; st.err = null; st.ask = false;
    log("", `${label}: ${C.command(C.masked(job), list.map((f) => f.name))}`);
    drawRun();
    let done = null;
    try {
      const r = await h.result, bad = r.summary.failures[0];
      if (bad) throw Object.assign(new Error(bad.message), bad);
      const outs = r.outputs.map((o) => item({ name: o.name, size: o.size, fmt: o.format, kind: C.kindOf(o.format), data: new Uint8Array(o.data) }));
      const report = r.summary.inspect.length ? reportOf(r) : null;
      const warnings = (r.events || []).filter((e) => e.event === "warning").map((e) => C.plain(e));
      done = { outs, report, before: list.reduce((n, f) => n + f.size, 0), after: outs.reduce((n, o) => n + o.size, 0), ms: r.summary.elapsed_ms, warnings, source: c };
    } catch (e) {
      if (st.run !== h) return null;
      if (e.code !== "E-CANCELLED") { st.err = C.plain(e); st.need = /^E-ML-MODEL/.test(e.code || ""); if (S().playSound && !liveOk()) S().playSound("error"); }
    }
    if (st.run === h) st.run = null;
    if (cur() !== c) return null;
    if (done) {
      const first = !st.res;
      st.res = done; st.stale = false; st.out = Math.min(st.out, Math.max(0, done.outs.length - 1)); st.need = false;
      if (first || st.mode === "before") st.mode = "after";
      if (S().playSound && !liveOk()) S().playSound("success");
    }
    if (on()) { drawStage(); drawRun(); drawDev(); }
    return done;
  }
  /** The big button: run when needed, then save. */
  async function act() {
    if (st.run) return;
    if (st.stale || !st.res) { const r = await run(); if (!r || !liveOk()) return; }
    save();
  }
  async function save() {
    if (st.stale || !st.res) { if (!C.empty() && cur()) await run(); if (!st.res || st.stale) { if (!st.err) say("Pick a format or a tool first.", "info"); return; } }
    const { outs, report } = st.res, c = cur(), near = c.grant ? c.grant.id : undefined;
    try {
      if (!outs.length) { const text = typeof (report || {}).text === "string"; await N.saveCopy(new Blob([textOfReport(report)]), `${c.name.replace(/\.[^.]+$/, "")}.${text ? "txt" : "json"}`, near); return; }
      if (outs.length === 1) { const name = outs[0].name === c.name ? c.name.replace(/(\.[^.]*)?$/, (x) => `-${C.nameOf((C.st.steps[C.st.steps.length - 1] || { id: "x.new" }).id).toLowerCase().replace(/[^a-z0-9]+/g, "-")}${x}`) : outs[0].name; await N.saveCopy(new Blob([outs[0].data]), name, near); return; }
      // Several files go into one folder, written by the app; nothing in it is replaced.
      const [dir] = await N.pick({ folder: true });
      if (!dir) return;
      for (const o of outs) await N.call("file.save-in", { id: dir.id, name: o.name }, o.data);
      say(`Saved ${plural(outs.length, "file")} in ${dir.name}`, { kind: "ok", action: { label: N.REVEAL, run: () => N.reveal(dir) }, duration: 9000 });
    } catch (e) { say(`Not saved. ${C.plain(e)}`, "err"); }
  }
  /** The result becomes the file on the bench. */
  function useResult() {
    const o = st.res && st.res.outs;
    if (!o || !o.length) return;
    C.st.steps = []; C.st.to = ""; C.st.toValues = {}; C.st.name = "";
    Promise.all(o.map((x) => N.call("engine.probe", { file: { name: x.name, bytes: x.data.byteLength } }, x.data).then((r) => { x.probe = r.report; }))).catch(() => {}).then(() => {
      const at = st.files.length;
      st.files.push(...o);
      C.changed("steps");
      focus(at);
    });
  }
  function toBatch() { stations.batch.takeItems(st.files.filter((f) => f.grant).map((f) => f.grant)); goTo("batch"); }

  /* ---- drawing */
  const pickFiles = async (replace) => { const l = await N.pick({ multiple: true }); if (l.length) add(l, replace); };
  function facts(f) {
    const p = f.probe || {}, out = [bytes(f.size)], x = p.image || p.video || p.audio || {};
    if (x.width) out.push(`${x.width} × ${x.height}`);
    if (p.pdf) out.push(plural(p.pdf.pages, "page"));
    const ms = x.duration_ms || (x.duration_seconds || x.duration || 0) * 1000;
    if (ms > 0) out.push(`${Math.floor(ms / 60000)}:${String(Math.round(ms / 1000) % 60).padStart(2, "0")}`);
    if (p.image && p.image.gps) out.push("has location");
    if (p.pdf && p.pdf.encrypted) out.push("password");
    return out.join("  ·  ");
  }
  const FLAG = { javascript: "contains JavaScript", macros: "contains macros", "external-links": "links to other files", encrypted: "", "extension-mismatch": "name does not match the content" };
  function flagsOf(f) { return ((f.probe && f.probe.flags) || []).map((x) => (typeof x === "string" ? x : x.name || x.code || "")).filter(Boolean).map((x) => (x in FLAG ? FLAG[x] : x.replace(/[-_]/g, " "))).filter(Boolean); }

  function page(body) {
    const u = (st.ui = {});
    u.root = body;
    if (!st.files.length) { bench(body); return; }
    u.foot = el("div", { class: "wk-act" });
    u.side = side({ kind: () => cur().kind, fmt: () => cur().fmt, count: () => st.files.filter((f) => f.kind === cur().kind).length, foot: u.foot, seed: (id) => { const x = (cur().probe || {}).image; return id === "image.crop" && x ? { width: String(x.width), height: String(x.height) } : null; } });
    u.rail = el("aside", { class: "wk-rail", "aria-label": "Files" });
    u.bar = el("div", { class: "wk-bar" });
    u.view = el("div", { class: "wk-view" });
    u.stage = el("div", { class: "wk-stage" }, u.view);
    u.result = el("div", { class: "wk-result", role: "status" });
    u.chain = chainBar(() => u.side, () => { const c = cur(); return el("span", { class: "wk-chip is-src" }, c.kind === "other" ? "File" : manyNow() ? plural(inputs().length, "file") : C.extOf(c.fmt).toUpperCase()); });
    body.append(u.rail, el("section", { class: "wk-main", "aria-label": "Preview" }, u.bar, u.stage, u.result, u.chain.root), u.side.root);
    u.zoom = zoomer(u.stage, drawZoom, drawStage);
    drawRail(); drawBarTop(); drawStage(); u.chain.draw(); u.side.draw(); drawRun();
    if (st.stale && !C.empty()) schedule();
  }
  /** The empty bench: open, continue, or start from a recipe. */
  function bench(body) {
    const rec = recents();
    body.classList.add("is-empty");
    body.append(el("div", { class: "wk-open" },
      el("div", { class: "wk-drop" }, el("h1", { tabindex: "-1", text: "Drop files here" }), el("p", { text: "PDFs, images, documents, sheets, audio, video, archives, data." }),
        el("div", { class: "sx-btns" }, el("button", { type: "button", class: "btn btn--primary", text: "Open files…", onClick: () => pickFiles(true) }), btn("Try a sample", sample, "btn btn--ghost"))),
      el("div", { class: "wk-start" },
        rec.length ? el("section", {}, el("h2", { text: "Recent" }), ...rec.slice(0, 6).map((g) => el("button", { type: "button", class: "wk-lrow", onClick: () => reopen(g) }, badge(C.formatOfName(g.name) || g.name.split(".").pop(), C.kindOf(C.formatOfName(g.name))), el("b", { text: g.name }), el("small", { text: g.folder || "" })))) : null,
        el("section", {}, el("h2", { text: C.recipes.mine().length ? "Your recipes" : "Start from a recipe" }), ...[...C.recipes.mine(), ...C.recipes.start].slice(0, 6).map((r) => el("button", { type: "button", class: "wk-lrow", onClick: () => { C.recipes.use(r); pickFiles(true); } }, el("b", { text: r.name }), el("small", { text: r.about || "" })))))));
  }
  async function reopen(g) {
    try { await N.call("file.read", { id: g.id }); } catch (e) { put(RECENT, JSON.stringify(recents().filter((x) => x.id !== g.id))); say(`${g.name} was moved or deleted.`, "warn"); draw(); return; }
    add([g], true);
  }
  async function sample() {
    const md = "# Quarterly report\n\nRevenue rose **12 %** on strong demand for the new line.\n\n| Region | Sales | Change |\n|---|---:|---:|\n| North | 42,000 | +4 % |\n| South | 51,500 | +23 % |\n| West | 49,800 | −3 % |\n\n## Next steps\n\n1. Publish the spring guide\n2. Translate the top ten articles\n3. Review the numbers in June\n";
    try { const r = await quiet({ format: "pdf" }, { name: "Quarterly report.md", data: new TextEncoder().encode(md) }); add([new File([r.outputs[0].data], "Quarterly report.pdf", { type: "application/pdf" })], true); } catch (e) { say(C.plain(e), "err"); }
  }
  function draw() {
    if (!on()) return;
    const body = st.ui.root;
    body.textContent = ""; body.classList.remove("is-empty");
    page(body);
    drawDev();
  }
  function drawRail() {
    const u = st.ui, multi = st.files.length > 1, c = cur();
    const rows = st.files.map((f, i) => {
      const pic = el("span", { class: "wk-th" }, badge(f.fmt, f.kind));
      thumb(f, 0).then((url) => { if (url) pic.replaceChildren(el("img", { src: url, alt: "", draggable: "false" })); }).catch(() => {});
      const row = el("div", { class: `wk-file${i === st.at ? " is-on" : ""}`, draggable: multi ? "true" : null }, el("button", { type: "button", class: "wk-file__b", "aria-current": i === st.at ? "true" : null, title: f.name, onClick: () => focus(i) }, pic, el("span", {}, el("b", { text: f.name }), el("small", { text: bytes(f.size) }))),
        el("span", { class: "wk-file__x" }, multi && i ? ibtn("up", `Move ${f.name} up`, () => { move(i, i - 1); }) : null, ibtn("x", `Close ${f.name}`, () => close(i))));
      row.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/x-oxi-row", String(i)); e.dataTransfer.effectAllowed = "move"; });
      row.addEventListener("dragover", (e) => { if ([...e.dataTransfer.types].includes("text/x-oxi-row")) { e.preventDefault(); row.classList.add("is-over"); } });
      row.addEventListener("dragleave", () => row.classList.remove("is-over"));
      row.addEventListener("drop", (e) => { const from = e.dataTransfer.getData("text/x-oxi-row"); if (from === "") return; e.preventDefault(); e.stopPropagation(); move(Number(from), i); });
      return row;
    });
    u.pages = el("div", { class: "wk-pages", hidden: true });
    u.rail.replaceChildren(el("div", { class: "wk-rail__h" }, el("h2", { text: multi ? plural(st.files.length, "file") : "File" }), ibtn("plus", "Add files", () => pickFiles(false))), el("div", { class: "wk-files" }, ...rows), u.pages);
    look(c).then((v) => {
      if (v.type !== "pages" || v.count < 2 || cur() !== c) return;
      u.pages.hidden = false;
      const seen = new IntersectionObserver((list) => { for (const e of list) if (e.isIntersecting) { seen.unobserve(e.target); v.page(Number(e.target.dataset.i), 36).then((url) => e.target.prepend(el("img", { src: url, alt: "", draggable: "false" }))).catch(() => {}); } }, { root: u.pages, rootMargin: "200px" });
      u.pages.replaceChildren(...Array.from({ length: Math.min(v.count, 500) }, (_, i) => { const b = el("button", { type: "button", dataset: { i }, "aria-label": `Page ${i + 1}`, "aria-current": i === st.page ? "true" : null, onClick: () => turn(i) }, el("span", { text: String(i + 1) })); seen.observe(b); return b; }));
    }).catch(() => {});
  }
  const thumb = async (f) => { if (f.size > 40e6 || !["pdf", "image", "svg"].includes(f.kind)) return null; const v = await look(f); return v.type === "image" ? v.url : v.type === "pages" ? v.page(0, 36) : null; };
  function move(a, b) { const active = cur(), [x] = st.files.splice(a, 1); st.files.splice(b, 0, x); st.at = st.files.indexOf(active); drawRail(); if (manyNow()) schedule(); }
  function close(i) { st.files.splice(i, 1); if (!st.files.length) { st.res = null; st.at = 0; chainKind = ""; draw(); return; } focus(i < st.at ? st.at - 1 : Math.min(st.at, st.files.length - 1)); }
  function turn(i) { st.page = Math.max(0, i); const u = st.ui; for (const b of u.pages.children) b.toggleAttribute("aria-current", Number(b.dataset.i) === st.page); const nowB = u.pages.children[st.page]; if (nowB) { nowB.setAttribute("aria-current", "true"); nowB.scrollIntoView({ block: "nearest" }); } drawStage(); }

  const shown = () => (st.mode !== "before" && st.res && st.res.outs.length ? st.res.outs[st.out] : cur());
  function canCompare() { const o = st.res && st.res.outs[st.out], c = cur(), pic = (f) => f && (f.kind === "image" || f.kind === "svg" || f.kind === "pdf"); return Boolean(pic(o) && pic(c) && st.res.outs.length === 1); }
  function drawZoom() { const u = st.ui; if (u && u.zoomBar && u.zoom.on) { u.zoomBar.hidden = false; const l = document.activeElement && u.zoomBar.contains(document.activeElement) ? [...u.zoomBar.children].indexOf(document.activeElement) : -1; u.zoomBar.replaceChildren(...u.zoom.bar()); if (l >= 0) u.zoomBar.children[l].focus(); } }
  function drawBarTop() {
    const u = st.ui, c = cur(), flags = flagsOf(c);
    const modes = st.res ? [["before", "Original"], ["after", "Result"], ...(canCompare() ? [["compare", "Compare"]] : [])] : [];
    const v = u.now;
    const pager = v && v.type === "pages" && v.count > 1 && st.mode !== "compare" ? el("span", { class: "wk-pager" }, ibtn("left", "Previous page (←)", () => turn(st.page - 1), { disabled: st.page < 1 || null }), el("span", { text: `${Math.min(st.page, v.count - 1) + 1} / ${v.count}` }), ibtn("right", "Next page (→)", () => turn(st.page + 1), { disabled: st.page >= v.count - 1 || null })) : null;
    u.zoomBar = el("span", { class: "wk-pager", role: "group", "aria-label": "Zoom", hidden: !u.zoom.on || null }, ...(u.zoom.on ? u.zoom.bar() : []));
    u.bar.replaceChildren(badge(c.fmt, c.kind), el("div", { class: "wk-bar__t" }, el("b", { text: c.name, title: c.name }), el("small", { text: facts(c) })), ...flags.map((f) => el("span", { class: "wk-flag", text: f })), el("span", { class: "wk-sp" }), ...[pager, u.zoomBar].filter(Boolean),
      ...(modes.length ? [el("div", { class: "sx-seg wk-modes", role: "group", "aria-label": "Show" }, ...modes.map(([m, t]) => el("button", { type: "button", "aria-pressed": String(st.mode === m), title: m === "after" ? "Original or result (\\)" : null, text: t, onClick: () => { st.mode = m; drawStage(); } })))] : []));
  }
  let stageSeq = 0;
  async function drawStage() {
    const u = st.ui, seq = ++stageSeq, host = u.view;
    if (st.mode === "compare" && !canCompare()) st.mode = "after";
    host.classList.add("is-loading");
    // The next picture replaces the last one when it is ready, so changing a setting does not flicker.
    const next = el("div", { class: "wk-view" });
    let v = null;
    try {
      if (st.mode === "compare") { await drawCompare(next); v = { type: "image" }; }
      else if (st.mode === "after" && st.res && !st.res.outs.length) { next.append(dataView(st.res.report)); next.dataset.type = "data"; v = { type: "data" }; }
      else v = await drawView(next, shown(), { page: st.page, dpi: u.zoom.dpi() });
    } catch (e) { next.replaceChildren(el("p", { class: "wk-note", text: `No preview. ${C.plain(e)}` })); }
    if (seq !== stageSeq || !on() || st.ui !== u) return;
    u.now = v;
    u.view.replaceWith(next); u.view = next;
    const img = next.querySelector(".wk-img");
    u.zoom.use(next.querySelector(".wk-cmp") || img, img, Boolean(img) && (v.type === "pages" || img.classList.contains("is-page")));
    if (u.page !== st.page) { u.page = st.page; u.stage.scrollTop = 0; }
    drawBarTop();
  }
  async function drawCompare(host) {
    const pic = async (f) => { const v = await look(f); return v.type === "pages" ? v.page(Math.min(st.page, v.count - 1), st.ui.zoom.dpi()) : v.url; };
    const [a, b] = await Promise.all([pic(cur()), pic(st.res.outs[0])]);
    const A = el("img", { src: a, alt: "Original", class: `wk-img wk-cmp__a${cur().kind === "pdf" ? " is-page" : ""}`, draggable: "false" }), B = el("img", { src: b, alt: "Result", class: "wk-img wk-cmp__b", draggable: "false" });
    await Promise.all([A.decode(), B.decode()]).catch(() => {});
    const range = el("input", { type: "range", min: "0", max: "100", step: "0.1", value: "50", "aria-label": "Original on the left, result on the right" });
    // The two pictures sit on each other, so they are clipped at the line instead of covering one another.
    const box = el("div", { class: "wk-cmp", style: { "--at": "50%" } }, A, B, el("i", { class: "wk-cmp__l" }), el("em", { text: "Original" }), el("em", { text: "Result" }), range);
    range.addEventListener("input", () => box.style.setProperty("--at", `${range.value}%`));
    host.append(box); host.dataset.type = "compare";
  }
  function drawBar() { const b = st.ui && st.ui.prog; if (b && st.run) b.style.width = `${Math.max(4, Math.round((st.run.part || 0) * 100))}%`; }
  // A result that lands while a button is held down waits: replacing the button would swallow the click.
  let held = false, late = false;
  window.addEventListener("pointerdown", () => { held = true; }, true);
  for (const t of ["pointerup", "pointercancel", "dragend"]) window.addEventListener(t, () => setTimeout(() => { held = false; if (late) { late = false; drawRun(); } }), true);
  function drawRun() {
    if (!on() || !st.files.length) return;
    if (held) { late = true; return; }
    const u = st.ui, r = st.res, fresh = r && !st.stale, live = liveOk(), none = C.empty(), last = C.st.steps[C.st.steps.length - 1];
    u.chain.draw();
    const target = fresh && r.outs.length === 1 ? C.formatName(r.outs[0].fmt).replace(/ \(.*/, "") : C.st.to ? C.formatName(C.st.to).replace(/ \(.*/, "") : "";
    const text = none ? "Pick a format or tool" : st.run && !live ? "Working…" : fresh ? (r.outs.length > 1 ? `Save ${r.outs.length} files…` : r.outs.length ? `Save ${target}…` : "Save report…") : live ? (target ? `Save ${target}…` : "Save…") : last ? C.nameOf(last.id) : `Convert to ${target}`;
    const main = el("button", { type: "button", class: "btn btn--primary wk-go", disabled: none || (st.run && !live) || (st.err && live) || null, title: `${MOD}↩`, text, onClick: act });
    u.prog = el("i");
    const rest = st.files.filter((f) => f.grant && f.kind === cur().kind).length;
    u.foot.replaceChildren(...[
      st.err ? el("p", { class: st.ask ? "wk-note" : "wk-err", role: st.ask ? "status" : "alert" }, st.err, st.need ? btn("Open Models", () => goTo("models"), "wk-link") : null) : null,
      st.run && !live ? el("div", { class: "wk-prog", role: "progressbar", "aria-label": "Working" }, u.prog) : null,
      main,
      st.run && !live ? btn("Cancel", () => { st.run.cancel(); st.run = null; drawRun(); }) : null,
      !none && !st.run && rest > 1 && !manyNow() ? btn(`Run on all ${rest} in Batch`, toBatch) : null,
      el("label", { class: "wk-row wk-live" }, el("span", { text: "Live preview" }), liveSwitch()),
    ].filter(Boolean));
    drawBar();
    // the result, in one line
    const pct = fresh && r.before && r.outs.length ? Math.round((r.after / r.before - 1) * 100) : 0;
    u.result.classList.toggle("is-stale", !fresh);
    u.result.hidden = !r;
    if (!r) return;
    const o = r.outs[st.out], pager = r.outs.length > 1 ? el("select", { "aria-label": "Result file" }, ...r.outs.map((x, i) => el("option", { value: String(i), text: x.name }))) : null;
    if (pager) { pager.value = String(st.out); pager.addEventListener("change", () => { st.out = Number(pager.value); st.mode = "after"; drawStage(); drawRun(); }); }
    const file = () => new File([o.data], o.name, { type: MIME[o.fmt] || "" });
    const openIn = o && r.outs.length === 1 ? el("button", { type: "button", class: "wk-link", text: "Open in…", "aria-haspopup": "menu", onClick: (e) => S().useIn(e.currentTarget, file()) }) : null;
    u.result.replaceChildren(...[
      pager || (o ? el("b", { text: o.name, title: o.name }) : el("b", { text: "Report" })),
      o ? el("span", { class: "wk-size" }, `${bytes(r.before)} → ${bytes(r.after)}`, pct ? el("em", { class: pct < 0 ? "is-less" : null, text: `${pct > 0 ? "+" : "−"}${Math.abs(pct)}%` }) : null) : null,
      el("small", { text: r.ms < 1000 ? `${r.ms} ms` : `${(r.ms / 1000).toFixed(1)} s` }),
      r.warnings.length ? el("button", { type: "button", class: "wk-flag", title: r.warnings.join("\n"), onClick: () => say(r.warnings.join(" "), "info"), text: r.warnings.length === 1 ? r.warnings[0] : plural(r.warnings.length, "note") }) : null,
      el("span", { class: "wk-sp" }),
      !o || C.isText(o.fmt) ? btn("Copy text", async () => S().copyText(o ? new TextDecoder().decode(o.data) : textOfReport(r.report), "text"), "wk-link") : null,
      openIn, o ? btn("Work on this", useResult, "wk-link", { title: "The result becomes the file you work on" }) : null,
    ].filter(Boolean));
  }
  function liveSwitch() {
    const i = el("input", { type: "checkbox", role: "switch", class: "wk-switch", checked: st.live });
    i.title = "Files up to 12 MB run as you change a setting. AI, video and encryption wait for the button.";
    i.addEventListener("change", () => { st.live = i.checked; put("oxi.live", st.live ? "1" : "0"); schedule(); });
    return i;
  }

  C.listeners.add((what) => {
    if (what !== "values") { for (const s of Object.values(stations)) if (s.onSteps && s === station()) s.onSteps(); }
    const s = station();
    if (s && s.onChange) s.onChange();
    clearTimeout(devTimer); devTimer = setTimeout(drawDev, 120);
  });
  let devTimer = 0;
  stations.studio = {
    page, save, open: () => pickFiles(false), run: act, kind: () => (cur() ? cur().kind : ""),
    take: (l) => add(l, false),
    onSteps: () => { if (st.files.length) { st.ui.side.draw(); st.ui.chain.draw(); } },
    onChange: () => { if (st.files.length) schedule(); },
    dev: () => { const c = cur(); return { files: inputs().map((f) => f.name), probe: c && c.probe, plan: c && ((job) => Promise.all(inputs().slice(0, 1).map((f) => f.ref())).then((l) => N.explain(job, l)).then((r) => r.lines)) }; },
    key(e) {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") { if (st.ui.now && st.ui.now.type === "pages" && st.mode !== "compare") { const n = st.page + (e.key === "ArrowLeft" ? -1 : 1); if (n >= 0 && n < st.ui.now.count) turn(n); return true; } }
      if (e.key === "ArrowUp" || e.key === "ArrowDown") { const n = st.at + (e.key === "ArrowUp" ? -1 : 1); if (st.files.length > 1 && n >= 0 && n < st.files.length) focus(n); return st.files.length > 1; }
      if (st.ui.zoom && st.ui.zoom.on && /^[-+=0]$/.test(e.key)) { if (e.key === "0") st.ui.zoom.set(null); else st.ui.zoom.step(e.key === "-" ? -1 : 1); return true; }
      if (e.key === "\\" && st.res) { st.mode = st.mode === "before" ? "after" : "before"; drawStage(); return true; }
      if (e.key === "Escape" && st.run) { st.run.cancel(); st.run = null; drawRun(); return true; }
      return false;
    },
  };

  /* ------------------------------------------------------------------ keys, start */
  window.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || document.querySelector("dialog[open]")) return;
    const mod = e.metaKey || e.ctrlKey, s = station();
    if (mod && !e.altKey && (!e.shiftKey || e.key === "+")) {
      const n = Number(e.key);
      if (n >= 1 && n <= STATIONS.length) { e.preventDefault(); goTo(STATIONS[n - 1][0]); return; }
      if (/^[-+=0]$/.test(e.key) && s && s.key && s === stations.studio && s.key(e)) { e.preventDefault(); return; } // else the app's own zoom
      if (e.key.toLowerCase() === "j") { e.preventDefault(); toggleDev(); return; }
      if (!s) return;
      if (e.key === "Enter" && s.run) { e.preventDefault(); s.run(); }
      else if (e.key.toLowerCase() === "s" && s.save) { e.preventDefault(); s.save(); }
      else if (e.key.toLowerCase() === "o" && s.open) { e.preventDefault(); s.open(); }
      return;
    }
    if (mod || e.altKey || !s || !s.key) return;
    if (e.target instanceof Element && e.target.closest("input:not([type=checkbox]), textarea, select, [contenteditable], video, audio, [role=menu]")) return;
    if (s.key(e)) e.preventDefault();
  });
  window.addEventListener("hashchange", paintTabs);
  window.addEventListener("popstate", () => setTimeout(paintTabs));

  N.wb = { show, side, chainBar, stations, station, goTo, log, logEvent, toggleDev, drawDev, badge, btn, ibtn, icon, plural, bytes, paintTabs, header, run: () => { const s = station(); if (s && s.run) s.run(); } };
})();
