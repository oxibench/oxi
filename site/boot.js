/* Oxibench · runs before first paint (loaded without defer in <head>): applies the saved
 * theme (or the system's) and the Simple / Advanced mode so there is no flash, reserves the
 * space of the "Jump back in" row for returning visitors (no layout shift when simple.js fills
 * it), then (after load) registers the service worker and offers updates.
 * Kept out of index.html so the Content-Security-Policy needs no 'unsafe-inline' for scripts. */
(function () {
  var d = document.documentElement;
  /* Only the desktop app defines OXI_NATIVE (docs/desktop.md). Written here so it runs before the deferred scripts. */
  if (window.OXI_NATIVE) document.write(`<script src="desktop/native.js"><\/script><script src="editors/zoom.js" defer><\/script>${["chain", "studio", "batch", "models"].map((f) => `<script src="desktop/${f}.js" defer><\/script>`).join("")}`);
  /* Keep the install offer for the footer's "Install app" (offline.js); preventDefault stops the browser's own bar. */
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    window.OXI_INSTALL_EVENT = e;
    window.dispatchEvent(new Event("oxi-install"));
  });
  var t = null;
  try { t = localStorage.getItem("oxi-theme"); } catch (e) { t = null; }
  if (t !== "light" && t !== "dark") {
    try { t = window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"; } catch (e) { t = "dark"; }
  }
  d.setAttribute("data-theme", t);
  /* Simple (default) or Advanced mode, from ?mode= first, then the saved choice. */
  var m = null;
  try { m = new URLSearchParams(location.search).get("mode"); } catch (e) { m = null; }
  if (m !== "simple" && m !== "advanced") {
    try { m = localStorage.getItem("oxi-mode"); } catch (e) { m = null; }
  }
  if (m !== "advanced") m = "simple";
  /* The website's own pages (scripts/pages.mjs): the developer page is part of the home page only, so a tool's address
     always opens the tool. at = the page's name, "" on the home page. */
  var at = d.hasAttribute("data-pages") ? location.pathname.split("/").pop().replace(/^index\.html$/, "") : "";
  if (at) m = "simple";
  d.setAttribute("data-mode", m);
  d.classList.add("js");
  /* A deep link (#/t/…, #/tools, …): simple.js renders it; hide the home hero until then. */
  if (m === "simple" && (/^#\/./.test(location.hash) || (at && d.getAttribute("data-page") === "home"))) d.setAttribute("data-route", "deep");

  /* simple.js fills the home blocks (Studio, Popular tools, categories, Jump back in) after the first paint. Until it
   * is done they are not painted (invisible boxes cause no layout shift); the hero is, so the first paint is not
   * delayed. Safety: if the app never finishes, they show after four seconds. */
  if (m === "simple" && !d.hasAttribute("data-route")) {
    var hide = document.createElement("style");
    hide.textContent = "html:not(.sx-ready) #sx-home .sx-block{visibility:hidden}";
    (document.head || d).appendChild(hide);
    var unhide = function () { if (hide.parentNode) hide.parentNode.removeChild(hide); if (mo) mo.disconnect(); };
    var mo = null;
    try {
      mo = new MutationObserver(function () { if (d.classList.contains("sx-ready")) unhide(); });
      mo.observe(d, { attributes: true, attributeFilter: ["class"] });
    } catch (e) { mo = null; }
    setTimeout(unhide, 4000);
  }

  /* Returning visitors have a "Jump back in" row (favorites, recent tools) that simple.js fills in after the page
   * has painted, which pushed everything below it down (layout shift). Keep its place free from the first paint:
   * heading 34 px + chips (38 px a row, 8 px gap; one scrolling row of 48 px on phones). The numbers are the
   * measured heights of simple.css's .sx-quick; if the real row differs by a chip row the shift is that small. */
  try {
    var ids = function (k) { var v = JSON.parse(localStorage.getItem(k) || "[]"); return Array.isArray(v) ? v : []; };
    var fav = ids("oxi-favs"), seen = {}, n = 0;
    fav.concat(ids("oxi-recent")).forEach(function (id) { if (!seen[id] && n < 10) { seen[id] = 1; n++; } });
    if (m === "simple" && !d.hasAttribute("data-route") && n > 0) {
      var w = window.innerWidth;
      var rows = w <= 640 ? 1 : Math.ceil(n / (w >= 1000 ? 7 : 4));
      var h = w <= 640 ? 98 : 50 + rows * 38 + (rows - 1) * 8;
      d.setAttribute("data-quick", String(n));
      var st = document.createElement("style");
      st.textContent = 'html[data-quick] #sx-quick-block[hidden]{display:block;visibility:hidden;min-height:' + h + 'px}';
      (document.head || d).appendChild(st);
    }
  } catch (e) { /* storage blocked: the row appears when it is ready */ }

  /* Install as an app, work offline, and update safely: coi-sw.js caches the app per build. */
  if (window.OXI_NATIVE || !("serviceWorker" in navigator) || !window.isSecureContext) return;

  var hadController = !!navigator.serviceWorker.controller; // false on the very first visit
  var touched = false; // has the visitor done anything yet? (an update may then reload the page without asking)
  ["pointerdown", "keydown", "drop", "paste", "wheel"].forEach(function (ev) {
    window.addEventListener(ev, function () { touched = true; }, { capture: true, once: true, passive: true });
  });
  var asked = false;   // this tab asked the waiting worker to take over
  var reloaded = false;

  function reloadOnce() {
    if (reloaded) return;
    reloaded = true;
    try { sessionStorage.setItem("oxi-sw-reload", String(Date.now())); } catch (e) { /* ignore */ }
    location.reload();
  }
  navigator.serviceWorker.addEventListener("controllerchange", function () {
    if (!hadController) { hadController = true; return; } // the first worker claimed this page: nothing changes
    if (asked) { reloadOnce(); return; }
    offer(null, "A new version of Oxibench is active. Reload to use it.");
  });

  var offered = false;
  function offer(worker, text) {
    if (offered) return;
    offered = true;
    var go = function () {
      if (worker) {
        asked = true;
        try { worker.postMessage({ type: "SKIP_WAITING" }); } catch (e) { reloadOnce(); return; }
        // A browser can keep the new worker waiting while another tab still uses the old one.
        setTimeout(function () {
          if (reloaded || !window.OXI_SHELL || typeof window.OXI_SHELL.toast !== "function") return;
          window.OXI_SHELL.toast("The update is ready. Close every Oxibench tab and open it again to finish.", { kind: "info", duration: 3600000 });
        }, 8000);
      } else reloadOnce();
    };
    var tries = 0;
    (function show() {
      var S = window.OXI_SHELL;
      if (S && typeof S.toast === "function") {
        S.toast(text || "New version available.", { kind: "info", duration: 3600000, action: { label: "Reload", run: go } });
      } else if (++tries < 40) {
        setTimeout(show, 250); // the shell is still loading
      } else {
        fallbackBar(text || "New version available.", go);
      }
    })();
  }
  function fallbackBar(text, go) {
    var bar = document.createElement("div");
    bar.setAttribute("role", "status");
    bar.style.cssText = "position:fixed;left:12px;right:12px;bottom:12px;z-index:2147483000;display:flex;gap:12px;align-items:center;justify-content:space-between;max-width:420px;margin:0 auto;padding:10px 14px;border-radius:10px;font:14px/20px system-ui,sans-serif;background:#16181c;color:#f2f3f5;border:1px solid #2b2e35;box-shadow:0 6px 24px rgba(0,0,0,.4)";
    var s = document.createElement("span");
    s.textContent = text;
    var b = document.createElement("button");
    b.type = "button";
    b.textContent = "Reload";
    b.style.cssText = "font:inherit;padding:6px 12px;border-radius:8px;border:0;background:#f27842;color:#0b0c0f;cursor:pointer";
    b.addEventListener("click", go);
    bar.append(s, b);
    document.body.appendChild(bar);
  }

  function track(reg) {
    // An update was downloaded earlier and is waiting: this is the next load. Apply it now if nothing was touched yet
    // (once per ten seconds, so a broken build cannot loop), else ask.
    function waiting(w) {
      if (!navigator.serviceWorker.controller) return; // first install: nothing to replace
      var last = 0;
      try { last = Number(sessionStorage.getItem("oxi-sw-reload") || 0); } catch (e) { last = 0; }
      if (!touched && Date.now() - last > 10000) {
        // A browser may drop the message while it is still starting the waiting worker: send it again a few times,
        // and fall back to the "New version" toast if the worker still does not take over.
        asked = true;
        var n = 0;
        (function push() {
          if (reloaded || reg.waiting !== w && !reg.waiting) return; // it took over
          if (++n > 4) { asked = false; offer(w); return; }
          try { (reg.waiting || w).postMessage({ type: "SKIP_WAITING" }); } catch (e) { asked = false; offer(w); return; }
          setTimeout(push, 1500);
        })();
      } else offer(w);
    }
    if (reg.waiting) waiting(reg.waiting);
    reg.addEventListener("updatefound", function () {
      var w = reg.installing;
      if (!w) return;
      w.addEventListener("statechange", function () {
        if (w.state === "installed" && navigator.serviceWorker.controller) offer(w);
      });
    });
    // Long-lived tabs and installed apps: look for a new build now and then.
    var lastCheck = Date.now();
    var check = function () { lastCheck = Date.now(); reg.update().catch(function () { /* offline */ }); };
    setInterval(check, 60 * 60 * 1000);
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible" && Date.now() - lastCheck > 10 * 60 * 1000) check();
    });
  }

  window.addEventListener("load", function () {
    navigator.serviceWorker.register("coi-sw.js", { scope: "./", updateViaCache: "none" }).then(track, function () { /* optional */ });
  });
})();
