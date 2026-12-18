/* Oxibench · loads an editor (site/editors/<name>.js + .css) the first time it is opened.
 * "editor:<name>" tools in simple-catalog.js run through E.editor. Each editor file registers
 * window.OXI_EDITORS[name] = (mount, ctx) => cleanup?  editors/frame.js (the shared header and toolbar
 * rules, window.OXI_EDFRAME) loads first. See DESIGN.md section 4. */
"use strict";

(function () {
  const E = (window.OXI_ENGINES = window.OXI_ENGINES || {});
  const EDITORS = (window.OXI_EDITORS = window.OXI_EDITORS || {});
  const loading = new Map();

  // The frame every editor is built on (header, More menu, toolbar overflow): editors/frame.js + .css, loaded once.
  let frame = null;
  function loadFrame() {
    if (window.OXI_EDFRAME) return Promise.resolve();
    if (frame) return frame;
    frame = new Promise((resolve, reject) => {
      const base = new URL("editors/frame", document.baseURI).href;
      if (!document.querySelector('link[data-editor="frame"]')) {
        const css = document.createElement("link");
        css.rel = "stylesheet";
        css.href = `${base}.css`;
        css.dataset.editor = "frame";
        document.head.append(css);
      }
      const s = document.createElement("script");
      s.src = `${base}.js`;
      s.async = true;
      s.onload = () => (window.OXI_EDFRAME ? resolve() : reject(new Error("editors/frame.js did not load")));
      s.onerror = () => reject(new Error(navigator.onLine === false
        ? "This editor has not been opened on this device yet. Connect once to use it offline."
        : "Could not load editors/frame.js. Check your connection and try again."));
      document.head.append(s);
    });
    frame.catch(() => { frame = null; });
    return frame;
  }

  function load(name) {
    if (EDITORS[name] && window.OXI_EDFRAME) return Promise.resolve(EDITORS[name]);
    if (loading.has(name)) return loading.get(name);
    const p = loadFrame().then(() => new Promise((resolve, reject) => {
      if (EDITORS[name]) { resolve(EDITORS[name]); return; }
      const base = new URL(`editors/${name}`, document.baseURI).href;
      if (!document.querySelector(`link[data-editor="${name}"]`)) {
        const css = document.createElement("link");
        css.rel = "stylesheet";
        css.href = `${base}.css`;
        css.dataset.editor = name;
        document.head.append(css);
      }
      const s = document.createElement("script");
      s.src = `${base}.js`;
      s.async = true;
      s.onload = () => (EDITORS[name] ? resolve(EDITORS[name]) : reject(new Error(`editors/${name}.js did not register an editor`)));
      s.onerror = () => reject(new Error(navigator.onLine === false
        ? "This editor has not been opened on this device yet. Connect once to use it offline."
        : `Could not load editors/${name}.js. Check your connection and try again.`));
      document.head.append(s);
    }));
    loading.set(name, p);
    p.catch(() => loading.delete(name));
    return p;
  }

  E.editor = function runEditor(mount, ctx) {
    const name = String(ctx.tool.kind || "").split(":")[1] || "";
    // A skeleton of the editor frame (top bar, tool strip, stage, inspector) while the script loads.
    const wait = document.createElement("div");
    wait.className = "sx-edskel";
    for (let i = 0; i < 4; i++) wait.append(document.createElement("i"));
    const msg = document.createElement("div");
    msg.className = "sx-edskel__msg";
    msg.setAttribute("role", "status");
    const spin = document.createElement("span");
    spin.className = "sx-spin";
    msg.append(spin, `Opening the ${ctx.tool && ctx.tool.name ? ctx.tool.name.toLowerCase() : "editor"}…`);
    wait.append(msg);
    mount.append(wait);
    let alive = true;
    ctx.onCleanup(() => { alive = false; });
    load(name).then((open) => {
      if (!alive) return;
      wait.remove();
      const cleanup = open(mount, ctx);
      if (typeof cleanup === "function") ctx.onCleanup(cleanup);
    }).catch((err) => {
      if (!alive) return;
      wait.className = "sx-msg sx-msg--err";
      wait.style.margin = "24px";
      wait.textContent = err && err.message ? err.message : String(err);
    });
  };

  window.OXI_LOAD_EDITOR = load;
})();
