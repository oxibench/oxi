/* Oxibench · runs before first paint (loaded without defer in <head>): applies the saved
 * theme and the Simple / Advanced mode so there is no flash. Kept out of index.html so the
 * Content-Security-Policy needs no 'unsafe-inline' for scripts. */
(function () {
  try {
    var t = localStorage.getItem("oxi-theme");
    if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
  } catch (e) { /* storage blocked: keep dark */ }
  /* Simple (default) or Advanced mode, from ?mode= first, then the saved choice. */
  var m = null;
  try { m = new URLSearchParams(location.search).get("mode"); } catch (e) { m = null; }
  if (m !== "simple" && m !== "advanced") {
    try { m = localStorage.getItem("oxi-mode"); } catch (e) { m = null; }
  }
  if (m !== "advanced") m = "simple";
  document.documentElement.setAttribute("data-mode", m);
  document.documentElement.classList.add("js");
  /* Install as an app and work offline: coi-sw.js caches what the page has used. */
  if ("serviceWorker" in navigator && window.isSecureContext) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("coi-sw.js", { scope: "./" }).catch(function () { /* optional */ });
    });
  }
})();
