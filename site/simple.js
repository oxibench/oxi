/* Oxibench Simple mode · UI shell, mode switcher, universal dropzone, sidebar, search & tool router.
 * Pure vanilla JS, zero external requests, zero unsafe innerHTML.
 */
"use strict";

(function () {
  const CATS = window.OXI_CATS || [];
  const TOOLS = window.OXI_TOOLS || [];
  const ENGINES = window.OXI_ENGINES || {};
  const byId = new Map(TOOLS.map((t) => [t.id, t]));
  const catById = new Map(CATS.map((c) => [c.id, c]));

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} },
    json(k, fallback) {
      try {
        const raw = localStorage.getItem(k);
        return raw ? JSON.parse(raw) : fallback;
      } catch { return fallback; }
    },
  };

  /* ------------------------------------------------ safe DOM & SVG helpers */
  const SVG_NS = "http://www.w3.org/2000/svg";

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs && typeof attrs === "object") {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === "class" || k === "className") node.className = v;
        else if (k === "style" && typeof v === "object") Object.assign(node.style, v);
        else if (k === "dataset" && typeof v === "object") {
          for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = String(dv);
        } else if (k.startsWith("on") && typeof v === "function") {
          node.addEventListener(k.slice(2).toLowerCase(), v);
        } else if (k === "text") {
          node.textContent = String(v);
        } else if (k === "value" && ("value" in node)) {
          node.value = v;
        } else if (k === "checked" && ("checked" in node)) {
          node.checked = Boolean(v);
        } else if (v === true) {
          node.setAttribute(k, "");
        } else {
          node.setAttribute(k, String(v));
        }
      }
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      node.append(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
    }
    return node;
  }

  function svgPaths(paths, size = 16) {
    const s = document.createElementNS(SVG_NS, "svg");
    s.setAttribute("viewBox", `0 0 ${size} ${size}`);
    s.setAttribute("fill", "none");
    s.setAttribute("stroke", "currentColor");
    s.setAttribute("stroke-width", "1.5");
    s.setAttribute("stroke-linecap", "round");
    s.setAttribute("stroke-linejoin", "round");
    s.setAttribute("aria-hidden", "true");
    for (const d of paths) {
      const p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", d);
      s.appendChild(p);
    }
    return s;
  }

  function svgUse(id) {
    const s = document.createElementNS(SVG_NS, "svg");
    s.setAttribute("aria-hidden", "true");
    const u = document.createElementNS(SVG_NS, "use");
    u.setAttribute("href", `#${id}`);
    s.appendChild(u);
    return s;
  }

  function iconBox(paths, cls, large) {
    return el("span", { class: `sx-ico ${cls}${large ? " sx-ico--lg" : ""}` }, svgPaths(paths));
  }

  function fmtBytes(n) {
    const v = Number(n) || 0;
    if (v < 1024) return `${v} B`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
    if (v < 1024 * 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(2)} MB`;
    return `${(v / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  /* ------------------------------------------------ subtle Web Audio cues */
  let audioCtx = null;
  function playSound(kind) {
    if (store.get("oxi-sound") !== "on") return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx || audioCtx.state === "closed") audioCtx = new AC();
      if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
      const t0 = audioCtx.currentTime + 0.004;
      const note = (f0, f1, dur, gain, type = "sine", delay = 0) => {
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.type = type;
        o.frequency.setValueAtTime(f0, t0 + delay);
        if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t0 + delay + dur);
        g.gain.setValueAtTime(0.0001, t0 + delay);
        g.gain.exponentialRampToValueAtTime(gain, t0 + delay + Math.min(0.005, dur / 3));
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + delay + dur);
        o.connect(g);
        g.connect(audioCtx.destination);
        o.onended = () => { try { o.disconnect(); g.disconnect(); } catch {} };
        o.start(t0 + delay);
        o.stop(t0 + delay + dur + 0.02);
      };
      if (kind === "click") note(880, 620, 0.02, 0.025, "triangle");
      else if (kind === "drop") note(220, 115, 0.05, 0.045, "sine");
      else if (kind === "save") note(660, 990, 0.07, 0.035, "sine");
      else if (kind === "error") note(190, 140, 0.09, 0.04, "triangle");
      else if (kind === "success") {
        note(523.25, 523.25, 0.085, 0.035, "sine", 0);
        note(783.99, 783.99, 0.13, 0.035, "sine", 0.065);
      }
    } catch {}
  }

  /* ------------------------------------------------ toast, copy, download */
  let toastEl = null;
  let toastTimer = null;
  function toast(msg) {
    if (!toastEl) {
      toastEl = el("div", { class: "sx-toast", role: "status", "aria-live": "polite" });
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.classList.add("is-on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("is-on"), 2200);
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(String(text));
      } else {
        const ta = el("textarea", { value: String(text), style: { position: "fixed", opacity: "0" } });
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      playSound("save");
      toast("Copied to clipboard");
    } catch {
      toast("Select and press ⌘C to copy");
    }
  }

  function downloadFile(data, filename, mime = "application/octet-stream") {
    const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = el("a", { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    playSound("save");
    toast(`Saved ${filename} (${fmtBytes(blob.size)})`);
  }

  /* ------------------------------------------------ mode toggle (Simple | Advanced) */
  const root = document.documentElement;
  function setMode(mode, opts = {}) {
    const next = mode === "advanced" ? "advanced" : "simple";
    root.setAttribute("data-mode", next);
    store.set("oxi-mode", next);
    if (toastEl) {
      clearTimeout(toastTimer);
      toastEl.classList.remove("is-on");
    }
    $$("[data-set-mode]").forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.setMode === next));
    });
    if (!opts.silent) playSound("click");
    if (next === "advanced" && opts.hash) {
      requestAnimationFrame(() => {
        const target = document.getElementById(opts.hash);
        if (target) target.scrollIntoView({ behavior: "smooth" });
      });
    } else if (!opts.silent) {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }

  setMode(root.getAttribute("data-mode") || "simple", { silent: true });

  document.addEventListener("click", (e) => {
    const modeBtn = e.target.closest("[data-set-mode]");
    if (modeBtn) {
      e.preventDefault();
      setMode(modeBtn.dataset.setMode);
      return;
    }
    const gotoBtn = e.target.closest("[data-goto-advanced]");
    if (gotoBtn) {
      e.preventDefault();
      setMode("advanced", { hash: gotoBtn.dataset.gotoAdvanced });
    }
  });

  /* ------------------------------------------------ state: view, favs, recent */
  let favorites = new Set(store.json("oxi-favs", []));
  let recent = store.json("oxi-recent", []).filter((id) => byId.has(id));
  let currentView = "home"; // "home" | "all" | "recent" | "fav" | "cat:<id>" | "search" | "tool:<id>"
  let activeCleanups = [];
  let lastDroppedFile = null;
  let sampleIdx = 0;

  function saveFavs() { store.set("oxi-favs", JSON.stringify([...favorites])); }
  function recordRecent(id) {
    recent = [id, ...recent.filter((x) => x !== id)].slice(0, 12);
    store.set("oxi-recent", JSON.stringify(recent));
  }
  function toggleFav(id, btn) {
    if (favorites.has(id)) {
      favorites.delete(id);
      toast("Removed from favorites");
    } else {
      favorites.add(id);
      toast("Added to favorites");
    }
    saveFavs();
    playSound("click");
    if (btn) {
      btn.setAttribute("aria-pressed", String(favorites.has(id)));
      btn.classList.remove("is-pop");
      void btn.offsetWidth;
      btn.classList.add("is-pop");
    }
    renderSidebar();
    if (currentView === "fav") renderList("fav");
  }

  function runCleanups() {
    for (const fn of activeCleanups) { try { fn(); } catch {} }
    activeCleanups = [];
  }

  /* ------------------------------------------------ sidebar & drawer */
  const sxRoot = $("#sx");
  const navEl = $("#sx-nav");
  const searchInput = $("#sx-q");
  const scrim = $("#sx-scrim");
  const drawerBtn = $("#sx-drawer-btn");
  const drawerClose = $("#sx-side-close");

  function setDrawer(open) {
    if (!sxRoot) return;
    sxRoot.classList.toggle("is-drawer", open);
    if (scrim) scrim.hidden = !open;
    if (drawerBtn) drawerBtn.setAttribute("aria-expanded", String(open));
  }
  if (drawerBtn) drawerBtn.addEventListener("click", () => { setDrawer(!sxRoot.classList.contains("is-drawer")); playSound("click"); });
  if (drawerClose) drawerClose.addEventListener("click", () => setDrawer(false));
  if (scrim) scrim.addEventListener("click", () => setDrawer(false));

  const NAV_ICONS = {
    home: ["M2.5 7.5 8 2.5l5.5 5", "M4 6.5V13.5h8V6.5"],
    all: ["M2.5 2.5h4.5v4.5H2.5ZM9 2.5h4.5v4.5H9ZM2.5 9h4.5v4.5H2.5ZM9 9h4.5v4.5H9Z"],
    recent: ["M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Z", "M8 4.5V8l2.5 1.5"],
    fav: ["M8 1.8l1.85 3.9 4.25.5-3.15 2.9.85 4.2L8 11.2l-3.8 2.1.85-4.2L1.9 6.2l4.25-.5Z"],
  };

  function renderSidebar() {
    if (!navEl) return;
    navEl.textContent = "";
    const makeItem = (viewId, label, paths, cls, count) => {
      const active = currentView === viewId;
      return el("button", {
        type: "button",
        class: "sx-item",
        "aria-current": active ? "page" : null,
        onClick: () => {
          playSound("click");
          setDrawer(false);
          if (searchInput) searchInput.value = "";
          showView(viewId);
        },
      }, iconBox(paths, cls), el("span", { class: "sx-item__t", text: label }), count !== null ? el("span", { class: "sx-count", text: count }) : null);
    };

    navEl.append(
      makeItem("home", "Home", NAV_ICONS.home, "c-home", null),
      makeItem("all", "All tools", NAV_ICONS.all, "c-all", TOOLS.length),
      makeItem("recent", "Recent", NAV_ICONS.recent, "c-recent", recent.length),
      makeItem("fav", "Favorites", NAV_ICONS.fav, "c-fav", favorites.size),
      el("span", { class: "label sx-nav__label", text: "Categories" }),
    );
    for (const c of CATS) {
      const count = TOOLS.filter((t) => t.cat === c.id).length;
      navEl.append(makeItem(`cat:${c.id}`, c.name, c.icon, c.cls, count));
    }
  }

  /* ------------------------------------------------ cards & categories */
  function makeCard(tool, idx) {
    const cat = catById.get(tool.cat) || { cls: "c-all", icon: NAV_ICONS.all };
    const isFav = favorites.has(tool.id);
    const titleChildren = [tool.name];
    if (tool.badge) {
      titleChildren.push(el("span", {
        class: `sx-card__tag${tool.cat === "apple" ? " sx-card__tag--apple" : ""}`,
        text: tool.badge,
      }));
    }
    const starBtn = el("button", {
      type: "button",
      class: "sx-star",
      "aria-pressed": String(isFav),
      "aria-label": isFav ? `Remove ${tool.name} from favorites` : `Favorite ${tool.name}`,
      title: isFav ? "Remove from favorites" : "Add to favorites",
      onClick: (e) => { e.stopPropagation(); toggleFav(tool.id, starBtn); },
    }, svgUse("i-star"));

    return el("article", { class: "sx-card", style: { "--i": String(idx) } },
      el("button", {
        type: "button",
        class: "sx-card__main",
        onClick: () => openTool(tool.id),
      },
        iconBox(cat.icon, cat.cls),
        el("span", { class: "sx-card__t" }, ...titleChildren),
        el("span", { class: "sx-card__d", text: tool.desc }),
      ),
      starBtn,
    );
  }

  function renderHome() {
    const popEl = $("#sx-popular");
    const catsEl = $("#sx-cats");
    if (popEl) {
      popEl.textContent = "";
      TOOLS.filter((t) => t.popular).forEach((t, i) => popEl.append(makeCard(t, i)));
    }
    if (catsEl) {
      catsEl.textContent = "";
      for (const c of CATS) {
        const count = TOOLS.filter((t) => t.cat === c.id).length;
        catsEl.append(el("button", {
          type: "button",
          class: "sx-cat",
          onClick: () => { playSound("click"); showView(`cat:${c.id}`); },
        },
          iconBox(c.icon, c.cls),
          el("span", { class: "sx-cat__t", text: c.name }),
          el("span", { class: "sx-count", text: count }),
          el("span", { class: "sx-cat__d", text: c.desc }),
        ));
      }
    }
  }

  /* ------------------------------------------------ list & search views */
  function renderList(viewId, query) {
    const titleEl = $("#sx-list-title");
    const subEl = $("#sx-list-sub");
    const gridEl = $("#sx-grid");
    const emptyEl = $("#sx-empty");
    if (!gridEl) return;

    let items = [];
    let title = "All tools";
    let sub = `${TOOLS.length} local tools — everything runs on your device.`;

    if (viewId === "search") {
      const q = (query || "").trim().toLowerCase();
      const terms = q.split(/\s+/).filter(Boolean);
      items = TOOLS.filter((t) => {
        const cat = catById.get(t.cat);
        const hay = `${t.name} ${t.desc} ${t.tags || ""} ${t.id} ${t.cli || ""} ${cat ? cat.name : ""}`.toLowerCase();
        return terms.every((term) => hay.includes(term));
      });
      title = `Search: “${query.trim()}”`;
      sub = `${items.length} matching ${items.length === 1 ? "tool" : "tools"}`;
    } else if (viewId === "all") {
      items = TOOLS;
    } else if (viewId === "recent") {
      items = recent.map((id) => byId.get(id)).filter(Boolean);
      title = "Recent tools";
      sub = items.length ? "Tools you opened in this browser." : "Tools you open will appear here.";
    } else if (viewId === "fav") {
      items = [...favorites].map((id) => byId.get(id)).filter(Boolean);
      title = "Favorites";
      sub = items.length ? "Pinned tools saved in this browser." : "Click the star on any tool card to pin it here.";
    } else if (viewId.startsWith("cat:")) {
      const cid = viewId.slice(4);
      const cat = catById.get(cid);
      items = TOOLS.filter((t) => t.cat === cid);
      title = cat ? cat.name : "Tools";
      sub = cat ? `${cat.desc} (${items.length} tools)` : "";
    }

    if (titleEl) titleEl.textContent = title;
    if (subEl) subEl.textContent = sub;
    gridEl.textContent = "";
    if (emptyEl) {
      emptyEl.hidden = items.length > 0;
      if (!items.length) {
        emptyEl.textContent = "";
        emptyEl.append(
          el("b", { text: viewId === "search" ? "No tools match that search" : "Nothing here yet" }),
          el("span", { text: viewId === "search" ? "Try a format like pdf, jpg, qr, json, password or zip." : "Browse All tools to get started." }),
        );
      }
    }
    items.forEach((t, i) => gridEl.append(makeCard(t, i)));
  }

  /* ------------------------------------------------ view router */
  const homeSec = $("#sx-home");
  const listSec = $("#sx-list");
  const toolSec = $("#sx-tool");

  function showView(viewId, query) {
    runCleanups();
    currentView = viewId;
    if (homeSec) homeSec.hidden = viewId !== "home";
    if (listSec) listSec.hidden = !(viewId === "all" || viewId === "recent" || viewId === "fav" || viewId === "search" || viewId.startsWith("cat:"));
    if (toolSec) toolSec.hidden = !viewId.startsWith("tool:");
    if (viewId === "home") renderHome();
    else if (!viewId.startsWith("tool:")) renderList(viewId, query);
    renderSidebar();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  /* ------------------------------------------------ tool workspace */
  function makeCtx(tool, file) {
    return {
      tool,
      file: file || null,
      el,
      fmtBytes,
      toast,
      sound: playSound,
      copy: copyText,
      download: downloadFile,
      onCleanup(fn) { if (typeof fn === "function") activeCleanups.push(fn); },
      gotoAdvanced(hash) { setMode("advanced", { hash }); },
      openTool(id, f) { openTool(id, f); },
      panel(title, ...children) {
        return el("section", { class: "sx-panel" },
          title ? el("span", { class: "label", text: title }) : null,
          ...children,
        );
      },
      fileDrop({ accept, multiple, label, hint, onFiles }) {
        const input = el("input", { type: "file", accept: accept || null, multiple: Boolean(multiple), hidden: true });
        const box = el("div", {
          class: "sx-file",
          role: "button",
          tabindex: "0",
          onClick: () => input.click(),
          onKeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } },
          onDragover: (e) => { e.preventDefault(); box.classList.add("is-over"); },
          onDragleave: () => box.classList.remove("is-over"),
          onDrop: (e) => {
            e.preventDefault();
            box.classList.remove("is-over");
            const files = Array.from(e.dataTransfer?.files || []);
            if (files.length) { playSound("drop"); onFiles(files); }
          },
        },
          svgUse("i-upload"),
          el("b", { text: label || "Drop file here or click to browse" }),
          el("small", { text: hint || "Processed 100% locally in your browser." }),
          input,
        );
        input.addEventListener("change", () => {
          const files = Array.from(input.files || []);
          if (files.length) { playSound("drop"); onFiles(files); }
          input.value = "";
        });
        return box;
      },
    };
  }

  function openTool(toolId, file) {
    const tool = byId.get(toolId);
    if (!tool || !toolSec) return;
    runCleanups();
    recordRecent(tool.id);
    playSound("click");
    const prevView = currentView.startsWith("tool:") ? "home" : currentView;
    currentView = `tool:${tool.id}`;
    if (homeSec) homeSec.hidden = true;
    if (listSec) listSec.hidden = true;
    toolSec.hidden = false;
    renderSidebar();

    const cat = catById.get(tool.cat) || { id: "all", name: "Tools", cls: "c-all", icon: NAV_ICONS.all };
    const isFav = favorites.has(tool.id);
    const starBtn = el("button", {
      type: "button",
      class: "sx-star",
      "aria-pressed": String(isFav),
      "aria-label": isFav ? "Remove from favorites" : "Add to favorites",
      onClick: () => toggleFav(tool.id, starBtn),
    }, svgUse("i-star"));

    const mount = el("div", { class: "sx-ws__body" });
    // "ml:*" tools show their own list of commands (simple-engine-wasm.js).
    const cliDisclosure = tool.cli && !String(tool.kind || "").startsWith("ml:") ? el("details", { class: "sx-cli" },
      el("summary", { text: "CLI equivalent" }),
      el("div", { class: "sx-cli__body" },
        el("pre", { text: tool.cli }),
        el("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Copy CLI", onClick: () => copyText(tool.cli) }),
        el("p", { text: "Runs offline with the single 30.1 MiB `oxi` binary — zero cloud, zero limits." }),
      ),
    ) : null;

    toolSec.textContent = "";
    toolSec.append(el("div", { class: "sx-ws" },
      el("div", { class: "sx-ws__bar" },
        el("button", {
          type: "button",
          class: "sx-back",
          onClick: () => { playSound("click"); showView(prevView || "home"); },
        }, svgUse("i-back"), "Back"),
        el("button", {
          type: "button",
          class: `sx-pill ${cat.cls}`,
          text: cat.name,
          onClick: () => { playSound("click"); showView(`cat:${cat.id}`); },
        }),
        starBtn,
      ),
      el("div", { class: "sx-ws__head" },
        iconBox(cat.icon, cat.cls, true),
        el("div", {},
          el("h1", { text: tool.name }),
          el("p", { text: tool.desc }),
        ),
      ),
      mount,
      cliDisclosure,
    ));

    const [engineKey] = (tool.kind || "").split(":");
    const runner = (window.OXI_ENGINES || ENGINES)[engineKey];
    if (typeof runner === "function") {
      try {
        runner(mount, makeCtx(tool, file));
      } catch (err) {
        mount.append(el("div", { class: "sx-msg sx-msg--err", text: `Could not initialize tool: ${err && err.message ? err.message : err}` }));
      }
    } else {
      mount.append(el("div", { class: "sx-msg sx-msg--warn", text: `Tool engine “${engineKey}” is loading.` }));
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  /* ------------------------------------------------ universal dropzone */
  const dropEl = $("#sx-drop");
  const pickBtn = $("#sx-pick");
  const pasteBtn = $("#sx-paste");
  const sampleBtn = $("#sx-sample");
  const fileInput = $("#sx-file");
  const resultEl = $("#sx-result");

  async function handleUniversalFile(file) {
    if (!file || !resultEl) return;
    lastDroppedFile = file;
    playSound("drop");
    resultEl.hidden = false;
    resultEl.textContent = "";
    resultEl.append(el("p", { class: "muted", text: `Inspecting ${file.name} (${fmtBytes(file.size)})…` }));

    try {
      const inspectFn = window.OXI_INSPECT_FILE;
      const info = typeof inspectFn === "function"
        ? await inspectFn(file)
        : { format: "FILE", badgeClass: "fmt", mime: file.type || "application/octet-stream", size: file.size, sha256: "", details: [], suggestedIds: ["file-inspect", "hex-viewer", "checksum", "file-encrypt"] };

      resultEl.textContent = "";
      const facts = [
        ["Format", info.format || "Unknown"],
        ["Size", fmtBytes(info.size ?? file.size)],
        ["MIME", info.mime || "application/octet-stream"],
        ...(info.details || []),
      ];
      if (info.sha256) facts.push(["SHA-256", `${info.sha256.slice(0, 16)}…`]);

      const actions = el("div", { class: "sx-actions" });
      for (const id of (info.suggestedIds || [])) {
        const t = byId.get(id);
        if (!t) continue;
        const cat = catById.get(t.cat) || { cls: "c-all", icon: NAV_ICONS.all };
        actions.append(el("button", {
          type: "button",
          class: "sx-action",
          onClick: () => openTool(t.id, file),
        }, iconBox(cat.icon, cat.cls), t.name));
      }

      resultEl.append(
        el("div", { class: "sx-result__head" },
          el("span", { class: info.badgeClass || "fmt", text: info.format || "FILE" }),
          el("span", { class: "sx-result__name", text: file.name }),
          el("button", {
            type: "button",
            class: "btn btn--ghost btn--sm",
            text: "Clear",
            onClick: () => { resultEl.hidden = true; lastDroppedFile = null; playSound("click"); },
          }),
        ),
        el("dl", { class: "sx-facts" },
          ...facts.map(([k, v]) => el("div", {}, el("dt", { text: k }), el("dd", { text: v }))),
        ),
        el("p", { class: "label sx-result__label", text: "What would you like to do with it?" }),
        actions,
      );
      playSound("success");
    } catch (err) {
      resultEl.textContent = "";
      resultEl.append(el("div", { class: "sx-msg sx-msg--err", text: `Could not inspect file: ${err.message || err}` }));
      playSound("error");
    }
  }

  function makeSampleFile() {
    const mode = sampleIdx++ % 3;
    if (mode === 0) {
      const c = document.createElement("canvas");
      c.width = 640; c.height = 400;
      const g = c.getContext("2d");
      const bg = g.createLinearGradient(0, 0, 640, 400);
      bg.addColorStop(0, "#15181e");
      bg.addColorStop(1, "#2a1b15");
      g.fillStyle = bg;
      g.fillRect(0, 0, 640, 400);
      g.fillStyle = "#e8622b";
      g.beginPath();
      g.arc(480, 130, 88, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "#f2f3f5";
      g.font = "bold 44px -apple-system, BlinkMacSystemFont, sans-serif";
      g.fillText("Oxibench Sample", 48, 190);
      g.fillStyle = "#b4b7be";
      g.font = "20px ui-monospace, monospace";
      g.fillText("640 × 400 · local canvas PNG", 48, 232);
      return new Promise((resolve) => {
        c.toBlob((blob) => resolve(new File([blob], "oxibench-sample.png", { type: "image/png" })), "image/png");
      });
    }
    if (mode === 1) {
      const json = JSON.stringify({
        project: "Oxibench",
        version: "0.1.0",
        localOnly: true,
        binaryMiB: 30.1,
        coldStartMs: 4.6,
        families: ["pdf", "image", "office", "sheet", "archive", "data", "crypto", "apple"],
      }, null, 2);
      return Promise.resolve(new File([json], "oxibench-config.json", { type: "application/json" }));
    }
    const csv = "tool,family,median_ms,peak_mib\npdf.merge,pdf,16.9,16.1\noffice.md_html,office,14.6,14.2\ncrypto.hash,crypto,7.8,14.5\ndata.convert,data,13.9,14.2\n";
    return Promise.resolve(new File([csv], "benchmarks.csv", { type: "text/csv" }));
  }

  if (dropEl && fileInput) {
    dropEl.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      fileInput.click();
    });
    dropEl.addEventListener("dragover", (e) => { e.preventDefault(); dropEl.classList.add("is-over"); });
    dropEl.addEventListener("dragleave", () => dropEl.classList.remove("is-over"));
    dropEl.addEventListener("drop", (e) => {
      e.preventDefault();
      dropEl.classList.remove("is-over");
      const f = e.dataTransfer?.files?.[0];
      if (f) handleUniversalFile(f);
    });
    fileInput.addEventListener("change", () => {
      const f = fileInput.files?.[0];
      if (f) handleUniversalFile(f);
      fileInput.value = "";
    });
  }
  if (pickBtn && fileInput) pickBtn.addEventListener("click", () => fileInput.click());
  if (sampleBtn) sampleBtn.addEventListener("click", async () => { handleUniversalFile(await makeSampleFile()); });
  if (pasteBtn) {
    pasteBtn.addEventListener("click", async () => {
      try {
        if (navigator.clipboard && navigator.clipboard.read) {
          const items = await navigator.clipboard.read();
          for (const item of items) {
            const imgType = item.types.find((t) => t.startsWith("image/"));
            if (imgType) {
              const blob = await item.getType(imgType);
              handleUniversalFile(new File([blob], `pasted.${imgType.split("/")[1] || "png"}`, { type: imgType }));
              return;
            }
          }
        }
        if (navigator.clipboard && navigator.clipboard.readText) {
          const txt = await navigator.clipboard.readText();
          if (txt) {
            const name = txt.trim().startsWith("{") || txt.trim().startsWith("[") ? "pasted.json" : "pasted.txt";
            handleUniversalFile(new File([txt], name, { type: "text/plain" }));
            return;
          }
        }
        toast("Press ⌘V / Ctrl+V anywhere to paste a file or text");
      } catch {
        toast("Press ⌘V / Ctrl+V anywhere to paste a file or text");
      }
    });
  }

  window.addEventListener("paste", (e) => {
    if (root.getAttribute("data-mode") !== "simple") return;
    if (document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
    const f = e.clipboardData?.files?.[0];
    if (f) { e.preventDefault(); handleUniversalFile(f); return; }
    const txt = e.clipboardData?.getData("text/plain");
    if (txt && currentView === "home") {
      e.preventDefault();
      const name = txt.trim().startsWith("{") || txt.trim().startsWith("[") ? "pasted.json" : "pasted.txt";
      handleUniversalFile(new File([txt], name, { type: "text/plain" }));
    }
  });

  /* ------------------------------------------------ search & shortcuts */
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      const q = searchInput.value;
      if (q.trim()) showView("search", q);
      else showView("home");
    });
  }

  const navSearch = $("#nav-search");
  function focusSearch() {
    if (root.getAttribute("data-mode") !== "simple") setMode("simple");
    if (window.innerWidth <= 900) setDrawer(true);
    if (searchInput) {
      searchInput.focus();
      searchInput.select();
    }
    playSound("click");
  }
  if (navSearch) navSearch.addEventListener("click", focusSearch);

  document.addEventListener("click", (e) => {
    const brandLink = e.target.closest(".brand");
    if (brandLink && root.getAttribute("data-mode") === "simple") {
      e.preventDefault();
      if (searchInput) searchInput.value = "";
      showView("home");
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const viewBtn = e.target.closest("[data-view]");
    if (viewBtn) {
      playSound("click");
      showView(viewBtn.dataset.view);
    }
  });

  window.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      focusSearch();
    } else if (e.key === "Escape") {
      if (sxRoot && sxRoot.classList.contains("is-drawer")) {
        setDrawer(false);
      } else if (currentView.startsWith("tool:")) {
        showView("home");
      } else if (searchInput && searchInput.value) {
        searchInput.value = "";
        showView("home");
      }
    }
  });

  /* ------------------------------------------------ boot */
  showView("home");
})();
