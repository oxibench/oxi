// Theme: a classic script in <head>, so the saved or OS theme is set before the
// first paint (the CSP allows no inline script). Dark is the default.
(function () {
  var KEY = 'oxibench-theme';
  var root = document.documentElement;
  function saved() {
    try {
      var v = localStorage.getItem(KEY);
      return v === 'light' || v === 'dark' ? v : null;
    } catch (e) {
      return null;
    }
  }
  function os() {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  function apply(theme) {
    root.setAttribute('data-theme', theme);
    var buttons = document.querySelectorAll('[data-theme-set]');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute('aria-pressed', String(buttons[i].getAttribute('data-theme-set') === theme));
    }
  }
  apply(saved() || os());
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', function () {
      if (!saved()) apply(os());
    });
  }
  document.addEventListener('DOMContentLoaded', function () {
    apply(root.getAttribute('data-theme') || 'dark');
    document.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-theme-set]');
      if (!b) return;
      var theme = b.getAttribute('data-theme-set');
      try {
        localStorage.setItem(KEY, theme);
      } catch (err) {
        /* private mode: the choice lasts for this page only */
      }
      apply(theme);
    });
  });
})();
