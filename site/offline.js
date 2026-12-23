/* Oxibench · offline awareness (deferred; loaded after the shell and the engine bridge).
 *
 * The service worker (coi-sw.js) makes the app and every module the visitor has already run work with no network.
 * This file adds the parts the pages cannot see by themselves:
 *
 *  - html[data-offline] and a short notice when the connection drops or returns.
 *  - Before a tool that needs an engine module runs while offline, a plain explanation when that module has never
 *    been downloaded on this device (instead of a failed fetch): click on the action buttons and Ctrl/Cmd+Enter are
 *    caught while offline and the module is missing.
 *  - Prefetch: when a tool page opens online, its engine module (if it is up to 8 MB over the wire) is fetched at idle
 *    priority into the engine cache, so the first Run does not wait for the download and the tool works offline later.
 *    Not on data saver or 2G, never for the 15 MB `all` module, never twice.
 *
 * window.OXI_OFFLINE = { isOffline(), moduleFor(toolId), prefetch(toolId), cachedModules(), status() }.
 * Pure vanilla JS, no innerHTML.
 */
"use strict";

(function () {
  if (window.OXI_NATIVE) return; // the desktop app has every file on the disk: nothing to cache, prefetch or install
  var ENGINE_CACHE = "oxibench-engine-v1";
  var MAX_PREFETCH = 8 * 1024 * 1024;
  var root = document.documentElement;
  var LABEL = {
    core: "data and text", image: "image", "image-avif": "AVIF", "image-svg": "SVG", "image-trace": "image tracing",
    pdf: "PDF", "pdf-render": "PDF page", office: "document", "office-pdf": "document to PDF", slides: "slides",
    sheet: "spreadsheet", archive: "archive", font: "font", audio: "audio", video: "video", ml: "AI model", all: "full",
  };

  function isOffline() { return navigator.onLine === false; }
  function shell() { return window.OXI_SHELL || null; }
  function say(msg, kind) {
    var S = shell();
    if (S && typeof S.toast === "function") S.toast(msg, { kind: kind || "info", duration: 6500 });
  }
  var mb = function (b) { return (b / 1048576).toFixed(b >= 1048576 * 10 ? 0 : 1); };

  /* ------------------------------------------------ connection state */
  function setState(announce) {
    var off = isOffline();
    if (off) root.setAttribute("data-offline", ""); else root.removeAttribute("data-offline");
    if (!announce) return;
    if (off) say("You're offline. Everything you have already opened still works.", "info");
    else say("Back online.", "ok");
  }
  window.addEventListener("offline", function () { setState(true); });
  window.addEventListener("online", function () { setState(true); });
  setState(false);

  /* ------------------------------------------------ "Install app": one quiet button in the footer, never a pop-up */
  // Shown when the browser offers an install (beforeinstallprompt), or on iPhone / iPad Safari, which has no such
  // event and gets the two taps instead. Never when already installed; a "no" is remembered.
  (function () {
    var box = document.getElementById("sx-install");
    if (!box) return;
    var btn = document.getElementById("sx-install-btn");
    var no = document.getElementById("sx-install-x");
    var help = document.getElementById("sx-install-help");
    var KEY = "oxi-install";
    var ua = navigator.userAgent;
    var ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    var iosSafari = ios && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA/.test(ua);
    function dismissed() { try { return localStorage.getItem(KEY) === "no"; } catch (e) { return false; } }
    function installed() {
      return navigator.standalone === true || ["standalone", "minimal-ui", "window-controls-overlay"].some(function (m) { return window.matchMedia("(display-mode: " + m + ")").matches; });
    }
    function update() {
      box.hidden = dismissed() || installed() || !(window.OXI_INSTALL_EVENT || iosSafari);
      if (iosSafari && !window.OXI_INSTALL_EVENT) btn.setAttribute("aria-expanded", String(!help.hidden));
    }
    function remember() {
      try { localStorage.setItem(KEY, "no"); } catch (e) { /* private mode: hidden for this page only */ }
      box.hidden = true;
    }
    btn.addEventListener("click", function () {
      var ev = window.OXI_INSTALL_EVENT;
      if (!ev) { help.hidden = !help.hidden; update(); return; }
      window.OXI_INSTALL_EVENT = null; // a prompt can be shown once
      Promise.resolve(ev.prompt()).then(function () { return ev.userChoice; }).then(function (r) {
        if (r && r.outcome === "dismissed") remember(); else update();
      }, update);
    });
    no.addEventListener("click", function () { remember(); var next = document.querySelector(".footer__links .sx-link"); if (next) next.focus(); });
    window.addEventListener("oxi-install", update);
    window.addEventListener("appinstalled", function () { window.OXI_INSTALL_EVENT = null; box.hidden = true; });
    update();
  })();

  /* ------------------------------------------------ which module does a tool need? */
  var manifestP = null;
  function manifest() {
    var B = window.OXI_WASM_BRIDGE;
    if (!B || typeof B.loadManifest !== "function") return Promise.resolve(null);
    if (!manifestP) manifestP = B.loadManifest().catch(function () { manifestP = null; return null; });
    return manifestP;
  }
  function engineUrl(rel) { return new URL("engine/" + rel, document.baseURI).href; }

  var cacheP = null;
  function engineCache() {
    if (!("caches" in window)) return Promise.resolve(null);
    if (!cacheP) cacheP = caches.open(ENGINE_CACHE).catch(function () { return null; });
    return cacheP;
  }
  var HASHED = /\.[0-9a-f]{10}\.(?:wasm|wasm\.gz)$/;

  /** { name, url, urls, bytes, wire, cached } for the engine module a tool page uses, or null when it uses none (or it is
   *  unknown). `urls` are the files it needs: glue js, wasm and, for tools that draw text, the font pack. `cached` is true
   *  when all of them are in the engine cache, false when one is missing, null when the cache cannot answer (a checkout
   *  with unhashed names). */
  function moduleFor(toolId) {
    var B = window.OXI_WASM_BRIDGE;
    var spec = B && B.SPECS && B.SPECS[toolId];
    if (!spec || !Array.isArray(spec.tools) || !spec.tools.length) return Promise.resolve(null);
    return manifest().then(function (m) {
      if (!m) return null;
      var mod = B.pickModule(m, { tools: spec.tools });
      if (!mod) return null;
      var wasm = new URL(mod.wasm, engineUrl("")).href;
      var urls = [new URL(mod.js, engineUrl("")).href, wasm];
      var wire = mod.gzip_bytes || mod.bytes || 0;
      if (spec.fonts && m.fonts && m.fonts.file) { urls.push(new URL(m.fonts.file, engineUrl("")).href); wire += m.fonts.bytes || 0; }
      var out = { name: mod.name, url: wasm, urls: urls, bytes: mod.bytes || 0, wire: wire, cached: null };
      if (!HASHED.test(wasm)) return out;
      return engineCache().then(function (c) {
        if (!c) return null;
        return Promise.all(urls.map(function (u) { return c.match(u); }));
      }).then(function (hits) {
        if (hits) out.cached = hits.every(Boolean);
        return out;
      }, function () { return out; });
    }).catch(function () { return null; });
  }

  function cachedModules() {
    return engineCache().then(function (c) { return c ? c.keys() : []; }).then(function (keys) {
      return keys.map(function (r) { return new URL(r.url).pathname.split("/").pop(); });
    }, function () { return []; });
  }

  /* ------------------------------------------------ the current tool page */
  function currentToolId() {
    var h = /^#\/t\/([^/?#]+)/.exec(location.hash);
    if (h) return decodeURIComponent(h[1]);
    // The website's own addresses (/merge-pdf, /png-to-webp).
    if (location.hash.indexOf("#/") === 0 || !document.documentElement.hasAttribute("data-pages")) return null;
    var name = location.pathname.split("/").pop();
    var hit = (window.OXI_TOOLS || []).filter(function (t) { return t.slug === name; })[0];
    var pair = !hit && (window.OXI_PAIRS || []).filter(function (p) { return p.slug === name; })[0];
    return hit ? hit.id : pair ? pair.tool : null;
  }
  var known = { id: null, info: null }; // the module state of the open tool, kept fresh for the synchronous guard

  function toolName(id) {
    var S = shell();
    var t = S && S.byId && (typeof S.byId.get === "function" ? S.byId.get(id) : S.byId[id]);
    return (t && t.name) || "this tool";
  }
  function missingMessage(id, info) {
    return "You're offline, and " + toolName(id) + " needs the " + (LABEL[info.name] || info.name) + " engine (" + mb(info.wire || info.bytes) +
      " MB), which has not been downloaded on this device yet. Connect once, run the tool, and it works offline from then on.";
  }

  var noticed = {};
  function onRoute() {
    var id = currentToolId();
    known = { id: id, info: null };
    if (!id) return;
    moduleFor(id).then(function (info) {
      if (currentToolId() !== id) return;
      known = { id: id, info: info };
      if (!info) return;
      if (isOffline() && info.cached === false) {
        if (!noticed[id]) { noticed[id] = true; say(missingMessage(id, info), "warn"); }
      } else if (!isOffline() && info.cached === false) prefetch(id, info);
    });
  }

  /* ------------------------------------------------ guard: do not start a run that cannot work */
  function blocked() {
    return isOffline() && known.id && known.id === currentToolId() && known.info && known.info.cached === false;
  }
  document.addEventListener("click", function (e) {
    var t = e.target;
    var b = t && t.closest ? t.closest(".sx-act") : null;
    if (!b || !blocked()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    say(missingMessage(known.id, known.info), "warn");
  }, true);
  window.addEventListener("keydown", function (e) {
    if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || !blocked()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    say(missingMessage(known.id, known.info), "warn");
  }, true);

  /* ------------------------------------------------ prefetch the engine module of the open tool */
  var tried = {};
  var busy = false;
  function prefetch(id, info) {
    if (!info || info.cached !== false || tried[info.url] || busy) return;
    var c = navigator.connection;
    if (c && (c.saveData || /(^|-)2g$/.test(c.effectiveType || ""))) return;
    if (!navigator.serviceWorker || !navigator.serviceWorker.controller) return; // nothing would keep it
    if (info.wire > MAX_PREFETCH) return;
    tried[info.url] = true;
    var run = function () {
      if (isOffline() || currentToolId() !== id) { tried[info.url] = false; return; } // left the tool: do not spend the data
      busy = true;
      var fail = false;
      info.urls.reduce(function (p, u) {
        return p.then(function () {
          return fetch(u, { headers: { "X-Oxi-Prefetch": "1" }, priority: "low" }).then(function (r) { if (!r.ok && r.status !== 204) fail = true; });
        });
      }, Promise.resolve()).catch(function () { fail = true; }).then(function () { busy = false; if (fail) tried[info.url] = false; });
    };
    if ("requestIdleCallback" in window) setTimeout(function () { window.requestIdleCallback(run, { timeout: 4000 }); }, 600);
    else setTimeout(run, 1500);
  }

  /* ------------------------------------------------ routing hooks (the shell uses pushState) */
  ["pushState", "replaceState"].forEach(function (k) {
    var orig = history[k];
    history[k] = function () {
      var r = orig.apply(this, arguments);
      setTimeout(onRoute, 0);
      return r;
    };
  });
  window.addEventListener("hashchange", onRoute);
  window.addEventListener("popstate", onRoute);
  window.addEventListener("online", onRoute);
  onRoute();

  window.OXI_OFFLINE = {
    isOffline: isOffline,
    moduleFor: moduleFor,
    prefetch: function (id) { return moduleFor(id).then(function (info) { prefetch(id, info); return info; }); },
    cachedModules: cachedModules,
    status: function () {
      return cachedModules().then(function (names) {
        return { offline: isOffline(), controlled: Boolean(navigator.serviceWorker && navigator.serviceWorker.controller), engineFiles: names, tool: known.id, toolModule: known.info };
      });
    },
  };
})();
