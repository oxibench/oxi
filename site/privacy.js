/* Oxibench · the privacy page and 404.html: the saved theme, and the switch for the anonymous counts (connect.js). */
"use strict";
(function () {
  const root = document.documentElement;
  let theme = null;
  try { theme = localStorage.getItem("oxi-theme"); } catch { /* storage blocked */ }
  root.dataset.theme = theme === "light" || theme === "dark" ? theme : matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  document.addEventListener("DOMContentLoaded", () => {
    const box = document.getElementById("count");
    const note = document.getElementById("count-note");
    if (!box) return; // 404.html has the theme only
    if (navigator.doNotTrack === "1" || navigator.globalPrivacyControl) {
      box.disabled = true;
      note.textContent = "Your browser asks sites not to track you, so nothing is counted.";
      return;
    }
    try { box.checked = localStorage.getItem("oxi-count") !== "off"; } catch { box.disabled = true; note.textContent = "Your browser blocks storage for this site, so nothing is counted."; return; }
    box.addEventListener("change", () => {
      try {
        if (box.checked) localStorage.removeItem("oxi-count"); else localStorage.setItem("oxi-count", "off");
        note.textContent = box.checked ? "On." : "Off. Nothing is counted in this browser.";
      } catch { box.checked = !box.checked; note.textContent = "Your browser did not save that."; }
    });
  });
})();
