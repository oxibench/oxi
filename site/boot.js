/* Oxibench · runs before first paint (loaded without defer in <head>): applies the saved
 * theme (or the system's) and the Simple / Advanced mode so there is no flash. Kept out of
 * index.html so the Content-Security-Policy needs no 'unsafe-inline' for scripts. */
(function () {
  var d = document.documentElement;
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
  d.setAttribute("data-mode", m);
  d.classList.add("js");
  /* A deep link (#/t/…, #/tools, …): simple.js renders it; hide the home hero until then. */
  if (m === "simple" && /^#\/./.test(location.hash)) d.setAttribute("data-route", "deep");
  /* Install as an app and work offline: coi-sw.js caches what the page has used. */
  if ("serviceWorker" in navigator && window.isSecureContext) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("coi-sw.js", { scope: "./" }).catch(function () { /* optional */ });
    });
  }
})();
