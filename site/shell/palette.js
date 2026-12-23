/* Oxibench shell · command palette (⌘K / Ctrl+K and "/").
 * Fuzzy search over tool names, descriptions, tags and file formats ("pdf to word", "heic",
 * "compress video"), recent tools first, categories and app actions. Full keyboard control.
 * Talks to simple.js through window.OXI_SHELL; search lives in shell/formats.js. */
"use strict";

(function () {
  const S = window.OXI_SHELL;
  const F = window.OXI_FORMATS;
  if (!S || !F) return;
  const { el, svgUse, iconBox, marked, catOf } = S;

  const NAV = {
    home: ["M2.5 7.5 8 2.5l5.5 5", "M4 6.5V13.5h8V6.5"],
    all: ["M2.5 2.5h4.5v4.5H2.5ZM9 2.5h4.5v4.5H9ZM2.5 9h4.5v4.5H2.5ZM9 9h4.5v4.5H9Z"],
    recent: ["M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Z", "M8 4.5V8l2.5 1.5"],
    fav: ["M8 1.8l1.85 3.9 4.25.5-3.15 2.9.85 4.2L8 11.2l-3.8 2.1.85-4.2L1.9 6.2l4.25-.5Z"],
    theme: ["M13.5 9.6A5.6 5.6 0 0 1 6.4 2.5a5.6 5.6 0 1 0 7.1 7.1Z"],
    keys: ["M1.5 4h13v8h-13Z", "M4 6.5h.01M6.5 6.5h.01M9 6.5h.01M11.5 6.5h.01M5 9.5h6"],
    adv: ["M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"],
    file: ["M4 1.5h5.5L13 5v9.5H4Z", "M9.5 1.5V5H13"],
    search: ["M7 2.4a4.6 4.6 0 1 0 0 9.2 4.6 4.6 0 0 0 0-9.2Z", "M10.5 10.5 14 14"],
  };

  const input = el("input", {
    type: "text", class: "sx-pal__in", placeholder: "Search tools and formats…", autocomplete: "off", spellcheck: "false",
    role: "combobox", "aria-expanded": "true", "aria-controls": "sx-pal-list", "aria-autocomplete": "list", "aria-label": "Search tools, formats and actions",
  });
  const list = el("div", { class: "sx-pal__list", id: "sx-pal-list", role: "listbox", "aria-label": "Results" });
  const dlg = el("dialog", { class: "sx-dialog sx-pal", "aria-label": "Command palette" },
    el("div", { class: "sx-pal__top" }, svgUse("i-search"), input, el("kbd", { class: "sx-pal__esc", text: "Esc" }),
      // Phones show the palette full screen with no backdrop and no Esc key: Cancel is the way out.
      el("button", { type: "button", class: "sx-pal__cancel", text: "Cancel", onClick: () => close() })),
    list,
    el("div", { class: "sx-pal__foot", "aria-hidden": "true" },
      el("span", {}, el("kbd", { text: "↑" }), el("kbd", { text: "↓" }), " move"),
      el("span", {}, el("kbd", { text: "↵" }), " open"),
      el("span", {}, el("kbd", { text: "Esc" }), " close"),
      el("span", { class: "sx-pal__count" })));
  document.body.append(dlg);

  let items = [];
  let active = 0;

  function actions() {
    const cur = S.current();
    const out = [
      { label: "Go home", hint: "G H", icon: NAV.home, run: () => S.go("#/") },
      { label: "All tools", hint: "G A", icon: NAV.all, run: () => S.go("#/tools") },
      { label: "Favorites", hint: "G F", icon: NAV.fav, run: () => S.go("#/favorites") },
      { label: "Recent tools", hint: "G R", icon: NAV.recent, run: () => S.go("#/recent") },
      ...(window.OXI_NATIVE ? [{ label: "Batch and watched folders", icon: ["M2.5 4.5h7M2.5 8h7M2.5 11.5h4", "M10.5 11.2l1.6 1.6 2.6-3.4"], keys: "many files folder watch automatic queue", run: () => S.go("#/batch") }] : []),
      { label: "Open a file…", icon: NAV.file, run: () => { S.go("#/"); setTimeout(() => { const i = document.getElementById("sx-file"); if (i) i.click(); }, 60); } },
      { label: "Switch light / dark theme", icon: NAV.theme, keys: "dark mode night appearance colour color", run: () => S.toggleTheme() },
      { label: "Keyboard shortcuts", hint: "?", icon: NAV.keys, run: () => S.showShortcuts() },
      { label: "Report a problem", icon: NAV.keys, keys: "feedback bug error help contact support", run: () => window.OXI_CONNECT.open("problem") },
      { label: "Suggest an idea", icon: NAV.keys, keys: "feedback feature request wish", run: () => window.OXI_CONNECT.open("idea") },
      { label: "Advanced mode (developers)", icon: NAV.adv, run: () => S.setMode("advanced") },
    ];
    if (cur && cur.tool) {
      const fav = S.favorites().includes(cur.tool.id);
      out.unshift({ label: `${fav ? "Unfavorite" : "Favorite"} ${cur.tool.name}`, hint: "F", icon: NAV.fav, run: () => S.toggleFav(cur.tool.id) });
    }
    return out;
  }

  const toolItem = (t, hits, tag, params) => {
    const c = catOf(t);
    return { kind: "tool", label: t.name, hits, sub: t.desc, tag: tag === "" ? null : tag || c.name, iconNode: () => (S.toolIcon ? S.toolIcon(t, "sm") : iconBox(c.icon, c.cls, "sm")), run: () => S.openTool(t.id, null, params) };
  };

  function compute(q) {
    const groups = [];
    const query = q.trim();
    if (!query) {
      const favIds = S.favorites();
      const favs = favIds.map((id) => S.byId.get(id)).filter(Boolean).slice(0, 6);
      if (favs.length) groups.push(["Favorites", favs.map((t) => toolItem(t, null))]);
      const rec = S.recent().filter((id) => !favIds.includes(id)).map((id) => S.byId.get(id)).filter(Boolean).slice(0, 5);
      if (rec.length) groups.push(["Recent", rec.map((t) => toolItem(t, null))]);
      const studio = ["convert-any", "image-editor", "video-editor", "pdf-editor", "audio-editor", "sheet-editor", "doc-editor"].map((id) => S.byId.get(id)).filter(Boolean);
      groups.push(["Studio", studio.map((t) => toolItem(t, null, ""))]);
      groups.push(["Actions", actions().map((a) => ({ kind: "action", label: a.label, hint: a.hint, iconNode: () => iconBox(a.icon, "c-all", "sm"), run: a.run }))]);
      groups.push(["Categories", S.cats.map((c) => ({ kind: "cat", label: c.name, sub: c.desc, iconNode: () => iconBox(c.icon, c.cls, "sm"), run: () => S.go(S.hashForView(`cat:${c.id}`)) }))]);
      return groups;
    }
    const res = F.search(query, { recent: S.recent() }).slice(0, 24);
    // "pdf to jpg" opens Convert anything with JPG already picked.
    const to = typeof F.targetOf === "function" ? F.targetOf(query) : null;
    const nq = F.norm(query);
    const toks = F.words(query);
    // An action whose words all match ("match system", "dark mode") outranks tools that only match some words.
    const acts = actions().filter((a) => { const hay = F.norm(`${a.label} ${a.keys || ""}`).split(/\W+/); return toks.every((t) => hay.some((w) => w.startsWith(t))); });
    const actGroup = acts.length ? ["Actions", acts.map((a) => ({ kind: "action", label: a.label, hits: F.hitsIn(a.label, toks), hint: a.hint, iconNode: () => iconBox(a.icon, "c-all", "sm"), run: a.run }))] : null;
    const topName = res.length ? F.norm(res[0].tool.name) : "";
    const actsFirst = actGroup && !toks.every((t) => topName.includes(t));
    if (actsFirst) groups.push(actGroup);
    if (res.length) groups.push(["Tools", res.map((r) => toolItem(r.tool, r.hits, undefined, to && r.tool.id === "convert-any" ? { format: to } : undefined))]);
    const cats = S.cats.filter((c) => toks.some((t) => F.norm(c.name).split(/\W+/).some((w) => w.startsWith(t))) || F.norm(c.name).includes(nq));
    if (cats.length) groups.push(["Categories", cats.map((c) => ({ kind: "cat", label: c.name, hits: F.hitsIn(c.name, toks), sub: c.desc, iconNode: () => iconBox(c.icon, c.cls, "sm"), run: () => S.go(S.hashForView(`cat:${c.id}`)) }))]);
    if (actGroup && !actsFirst) groups.push(actGroup);
    if (res.length) groups.push(["", [{ kind: "search", label: `See all results for “${query}”`, iconNode: () => iconBox(NAV.search, "c-all", "sm"), run: () => S.go(`#/search/${encodeURIComponent(query)}`) }]]);
    else if (!cats.length && !actGroup) {
      // Nothing matches: the closest tools, then a way to start over or to see everything.
      const near = F.nearest(query, 4, S.tools);
      groups.push([near.close ? "Did you mean" : "No match. Popular tools", near.tools.map((t) => toolItem(t, null))]);
      groups.push(["", [
        { kind: "action", label: "Clear search", keep: true, iconNode: () => iconBox(NAV.search, "c-all", "sm"), run: () => { input.value = ""; render(); input.focus(); } },
        { kind: "action", label: `Browse all ${S.tools.length} tools`, iconNode: () => iconBox(NAV.all, "c-all", "sm"), run: () => S.go("#/tools") },
      ]]);
    }
    return groups;
  }

  function render() {
    const groups = compute(input.value);
    items = [];
    list.textContent = "";
    let n = 0;
    for (const [title, its] of groups) {
      const g = el("div", { class: "sx-pal__g", role: "group", "aria-label": title || "More" }, title ? el("div", { class: "sx-pal__gh", "aria-hidden": "true", text: title }) : null);
      for (const it of its) {
        const idx = n++;
        items.push(it);
        g.append(el("div", {
          class: `sx-pal__item sx-pal__item--${it.kind}`, role: "option", id: `sx-pal-o${idx}`, "aria-selected": "false", dataset: { i: idx },
          onPointermove: () => { if (active !== idx) setActive(idx, false); },
          onClick: () => choose(idx),
        },
          it.iconNode(),
          el("span", { class: "sx-pal__txt" },
            el("span", { class: "sx-pal__l" }, ...marked(it.label, it.hits)),
            it.sub ? el("span", { class: "sx-pal__s", text: it.sub }) : null),
          it.hint ? el("span", { class: "sx-keys" }, ...it.hint.split(" ").map((k) => el("kbd", { text: k }))) : it.tag ? el("span", { class: "sx-pal__tag", text: it.tag }) : null,
        ));
      }
      list.append(g);
    }
    const toolsCount = (groups.find((g) => g[0] === "Tools") || [null, []])[1].length;
    dlg.querySelector(".sx-pal__count").textContent = input.value.trim() ? `${toolsCount} ${toolsCount === 1 ? "tool" : "tools"}` : "";
    setActive(0, true);
  }

  function setActive(i, scroll) {
    if (!items.length) { input.removeAttribute("aria-activedescendant"); return; }
    active = (i + items.length) % items.length;
    for (const o of list.querySelectorAll('[aria-selected="true"]')) o.setAttribute("aria-selected", "false");
    const node = document.getElementById(`sx-pal-o${active}`);
    if (node) {
      node.setAttribute("aria-selected", "true");
      input.setAttribute("aria-activedescendant", node.id);
      if (scroll) node.scrollIntoView({ block: "nearest" });
    }
  }

  function choose(i) {
    const it = items[i];
    if (!it) return;
    if (it.keep) { it.run(); return; }
    close();
    S.playSound("click");
    it.run();
  }

  input.addEventListener("input", render);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive(active + 1, true); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive(active - 1, true); }
    else if (e.key === "PageDown") { e.preventDefault(); setActive(Math.min(items.length - 1, active + 8), true); }
    else if (e.key === "PageUp") { e.preventDefault(); setActive(Math.max(0, active - 8), true); }
    else if (e.key === "Enter") { e.preventDefault(); choose(active); }
    else if (e.key === "Tab") { e.preventDefault(); setActive(active + (e.shiftKey ? -1 : 1), true); }
  });
  dlg.addEventListener("click", (e) => { if (e.target === dlg) close(); });
  dlg.addEventListener("close", () => document.documentElement.classList.remove("sx-pal-open"));

  function open() {
    if (dlg.open) { input.select(); return; }
    input.value = "";
    render();
    dlg.showModal();
    document.documentElement.classList.add("sx-pal-open");
    input.focus();
  }
  function close() { if (dlg.open) dlg.close(); }
  // Back/forward while the palette is open: the page under it changed, so close it.
  window.addEventListener("popstate", close);

  window.OXI_PALETTE = { open, close, toggle: () => (dlg.open ? close() : open()) };
})();
