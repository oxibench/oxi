/* Runs before the site's own scripts, only in the app. Defines window.OXI_NATIVE, hands native
 * events to the page as "oxi:native", and keeps the window's light/dark in step with the page.
 * INFO is filled in by the app. */
(function (info) {
  "use strict";
  var root = document.documentElement;
  window.OXI_NATIVE = { os: info.os, version: info.version };

  /* WebKit drops Blob and File bodies on their way to the app, so they are sent as plain bytes.
   * The size goes along, and the app refuses a body that does not match it. */
  var plain = window.fetch;
  window.fetch = function (input, init) {
    if (typeof input !== "string" || input.indexOf("/__native/") !== 0) return plain.apply(window, arguments);
    var body = init && init.body;
    return Promise.resolve(body instanceof Blob ? body.arrayBuffer() : body).then(function (data) {
      if (typeof data === "string") data = new TextEncoder().encode(data);
      var headers = new Headers(init && init.headers);
      headers.set("x-oxi-length", String(data ? data.byteLength : 0));
      return plain.call(window, input, Object.assign({}, init, { headers: headers, body: data || undefined }));
    });
  };

  function call(cmd, args) {
    return fetch("/__native/" + cmd, {
      method: "POST",
      headers: { "x-oxi-args": encodeURIComponent(JSON.stringify(args)) },
    }).catch(function () {});
  }

  /* Menu items an editor already answers as a key press. */
  var KEYS = { undo: ["z", false], redo: ["z", true], "select-all": ["a", false], find: ["f", false] };
  var EXEC = { undo: "undo", redo: "redo", "select-all": "selectAll" };
  var lastKey = "";
  var lastAt = 0;
  window.addEventListener("keydown", function (e) {
    if (!e.isTrusted || !(e.metaKey || e.ctrlKey)) return;
    lastKey = e.key.toLowerCase() + e.shiftKey;
    lastAt = Date.now();
  }, true);

  /* Sends a shortcut to the page as if it was typed. True when an editor took it. */
  function press(key) {
    /* The page already saw this very shortcut and left it alone. */
    if (lastKey === key[0] + key[1] && Date.now() - lastAt < 500) return false;
    var mac = info.os === "macos";
    return !(document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", {
      key: key[1] ? key[0].toUpperCase() : key[0], code: "Key" + key[0].toUpperCase(),
      shiftKey: key[1], metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true, composed: true,
    }));
  }

  function menu(id) {
    if (KEYS[id] && !press(KEYS[id]) && EXEC[id]) document.execCommand(EXEC[id]);
  }

  /* Edit > Cut, Copy and Paste are the system's own and reach the page as clipboard events. Editors that copy
   * clips or pixels listen for the key press instead, so they get that first. */
  function typing() {
    var a = document.activeElement;
    return Boolean(a && (a.isContentEditable || /^(INPUT|TEXTAREA)$/.test(a.tagName))) || String(getSelection()) !== "";
  }
  [["cut", "x"], ["copy", "c"], ["paste", "v"]].forEach(function (pair) {
    window.addEventListener("before" + pair[0], function (e) { if (!typing()) e.preventDefault(); }, true); /* keeps the item enabled */
    window.addEventListener(pair[0], function (e) {
      if (!e.isTrusted || typing() || !press([pair[1], false])) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
  });

  function receive(detail) {
    var ev = new CustomEvent("oxi:native", { detail: detail, cancelable: true });
    if (window.dispatchEvent(ev) && detail.type === "menu") menu(detail.id);
  }
  Object.defineProperty(window, "__oxiEvent", { value: receive });
  if (info.serve) {
    new EventSource("/__native/events").onmessage = function (e) { receive(JSON.parse(e.data)); };
  }

  var sent = "";
  function theme() {
    var pref = root.getAttribute("data-theme-pref");
    var saved = null;
    try { saved = localStorage.getItem("oxi-theme"); } catch (e) { /* storage blocked */ }
    var now = pref === "system" || (!pref && !saved) ? "system" : root.getAttribute("data-theme");
    if (now && now !== sent) { sent = now; call("app.theme", { theme: now }); }
  }
  new MutationObserver(theme).observe(root, { attributes: true, attributeFilter: ["data-theme", "data-theme-pref"] });
  document.addEventListener("DOMContentLoaded", theme);
})(INFO);
