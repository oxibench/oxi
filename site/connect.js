/* Oxibench · everything that talks to the site's own small server (server/worker.js): feedback, anonymous counts, downloads.
 *
 *  - Feedback: a dialog for a problem or an idea. It sends what the person wrote and the lines they can read in it.
 *  - Counts: which tool was opened, that a file was saved, which error code was shown. Never a file, a file name, text,
 *    a search or an address. The visit number lives in this page's memory only: no cookie, nothing stored. Off when the browser
 *    asks not to be tracked, when switched off on the privacy page, on localhost and in the desktop app.
 *  - Downloads: the desktop section shows the buttons only for files that the newest release really has.
 *
 * Loaded before simple.js, which announces "oxi-view" and "oxi-problem". Needs nothing to be up: every request may fail. */
"use strict";

(function () {
  const SITE = "https://oxibench.foysalplanck.workers.dev/";
  const NATIVE = window.OXI_NATIVE || null;
  const CODE = /^E-[A-Z0-9][A-Z0-9-]{0,47}$/;
  const setting = () => { try { return localStorage.getItem("oxi-count"); } catch { return "off"; } };
  let tool = null; // id of the tool on screen

  const post = (path, body, more) => fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), credentials: "omit", ...more });

  /* ------------------------------------------------ counts */
  const local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
  const counting = () => !NATIVE && setting() !== "off" && !(navigator.doNotTrack === "1" || navigator.globalPrivacyControl) && (!local || setting() === "test");
  const visit = String(1e9 + crypto.getRandomValues(new Uint32Array(1))[0] % 9e9);
  let first = true;
  let last = performance.now();
  function count(name, extra) {
    if (!counting() || navigator.onLine === false) return;
    const now = performance.now();
    const body = { name, tool: tool || "home", visit, ms: Math.round(now - last), ...extra };
    last = now;
    if (first) {
      first = false;
      body.first = true;
      // Only the site's name of where the visitor came from, never the page.
      try {
        const from = new URLSearchParams(location.search).get("utm_source") || (document.referrer ? new URL(document.referrer).hostname : "");
        if (from && from !== location.hostname) body.from = from.toLowerCase();
      } catch { /* an odd referrer */ }
    }
    post("api/event", body, { keepalive: true }).catch(() => {});
  }
  let seen = "";
  window.addEventListener("oxi-view", (e) => {
    tool = e.detail.tool;
    const what = tool || ({ home: "home", all: "all-tools", cat: "category", search: "search", recent: "recent", fav: "favorites" })[e.detail.view] || "other";
    if (what !== seen) count("view", { tool: what });
    seen = what;
  });
  window.addEventListener("oxi-problem", (e) => {
    const code = e.detail.code || (/\bE-[A-Z0-9][A-Z0-9-]+\b/.exec(e.detail.text || "") || [])[0];
    if (code && CODE.test(code)) count("problem", { code });
  });
  document.addEventListener("click", (e) => {
    const a = e.target instanceof Element ? e.target.closest("a[download][href^='blob:']") : null;
    if (a) count("save");
  }, true);
  window.addEventListener("appinstalled", () => count("install"));

  /* ------------------------------------------------ feedback */
  const h = (tag, props, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === false || v === null) continue;
      if (k === "text") n.textContent = v; else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? "" : v);
    }
    n.append(...kids.filter((x) => x !== null));
    return n;
  };
  function browser() {
    const ua = navigator.userAgent;
    const name = [["Edge", /Edg\/(\d+)/], ["Firefox", /Firefox\/(\d+)/], ["Chrome", /Chrome\/(\d+)/], ["Safari", /Version\/([\d.]+).*Safari/]].map(([n, re]) => (re.exec(ua) ? `${n} ${re.exec(ua)[1]}` : null)).find(Boolean) || "Unknown browser";
    const os = [["Android", /Android/], ["iOS", /iPhone|iPad/], ["Windows", /Windows/], ["macOS", /Mac OS X/], ["Linux", /Linux/]].find(([, re]) => re.test(ua));
    return `${name}${os ? ` on ${os[0]}` : ""}`;
  }
  let ui = null;
  let about = {};
  function build() {
    const kinds = { problem: "Problem", idea: "Idea" };
    const seg = h("div", { class: "sx-seg", role: "group", "aria-label": "What is it about?" },
      ...Object.entries(kinds).map(([k, t]) => h("button", { type: "button", "data-kind": k, text: t, onclick: () => pick(k) })));
    const label = h("span", {});
    const msg = h("textarea", { class: "sx-in", rows: "6", maxlength: "4000", required: true });
    const mail = h("input", { class: "sx-in", type: "email", maxlength: "200", autocomplete: "email", placeholder: "Only if you want an answer" });
    const lines = h("code", {});
    const add = h("input", { type: "checkbox", checked: true });
    const err = h("p", { class: "sx-msg sx-msg--err", role: "alert", hidden: true });
    const send = h("button", { type: "submit", class: "btn btn--primary", text: "Send" });
    const git = h("a", { class: "sx-link", target: "_blank", rel: "noopener noreferrer", text: "Post on GitHub instead" });
    const form = h("form", { class: "sx-say", novalidate: true, onsubmit: submit }, seg,
      h("label", { class: "sx-field" }, label, msg), h("label", { class: "sx-field" }, h("span", { text: "Email (optional)" }), mail),
      h("label", { class: "sx-check" }, add, h("span", {}, "Add: ", lines)),
      h("p", { class: "sx-say__note", text: "Your files are never attached. Leave out anything private." }), err,
      h("div", { class: "sx-btns" }, send, git));
    const done = h("div", { class: "sx-say", hidden: true }, h("p", { class: "sx-msg sx-msg--ok", role: "status", tabindex: "-1", text: "Sent. Thank you!" }), h("div", { class: "sx-btns" }, h("button", { type: "button", class: "btn btn--ghost", text: "Close", onclick: () => ui.dlg.close() })));
    const dlg = h("dialog", { class: "sx-dialog sx-saydlg", "aria-labelledby": "sx-say-h" },
      h("div", { class: "sx-dialog__head" }, h("h2", { id: "sx-say-h", text: "Send feedback" }),
        h("button", { type: "button", class: "icon-btn", "aria-label": "Close", onclick: () => dlg.close() }, close())), form, done);
    document.body.append(dlg);
    return { dlg, seg, label, msg, mail, lines, add, err, send, git, form, done, kind: "problem" };
  }
  function close() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    svg.setAttribute("aria-hidden", "true");
    use.setAttribute("href", "#i-close");
    svg.append(use);
    return svg;
  }
  function pick(kind) {
    ui.kind = kind;
    ui.err.hidden = true;
    for (const b of ui.seg.children) b.setAttribute("aria-pressed", String(b.dataset.kind === kind));
    ui.label.textContent = kind === "idea" ? "What should Oxibench do?" : "What happened, and what did you expect?";
    ui.git.href = `https://github.com/oxibench/oxi/issues/new?template=${kind === "idea" ? "feature_request" : "bug_report"}.yml`;
  }
  /** Open the dialog. more: { code, tool, app } for a problem that was just shown, or a report from the desktop app. */
  function open(kind, more = {}) {
    about = { tool: more.tool || tool, code: CODE.test(more.code || "") ? more.code : null, app: more.app || null };
    if (NATIVE) {
      // The app's page may not reach the internet: the form opens in the browser.
      NATIVE.info.then((i) => {
        const q = new URLSearchParams({ feedback: kind, app: `${i.version} ${i.os}` });
        for (const k of ["tool", "code"]) if (about[k]) q.set(k, about[k]);
        return NATIVE.call("app.external", { url: `${SITE}?${q}` });
      }).catch((e) => { if (window.OXI_SHELL) window.OXI_SHELL.toast(e.message, "err"); });
      return;
    }
    if (!ui) ui = build();
    ui.form.hidden = false; ui.done.hidden = true; ui.err.hidden = true;
    ui.lines.textContent = [about.tool && `Tool: ${about.tool}`, about.code && `Error: ${about.code}`, about.app ? `Desktop app ${about.app}` : browser(), !about.app && window.OXI_BUILD && `Build ${window.OXI_BUILD}`].filter(Boolean).join(" · ");
    pick(kind === "idea" ? "idea" : "problem");
    if (!ui.dlg.open) ui.dlg.showModal();
    ui.msg.focus();
  }
  async function submit(e) {
    e.preventDefault();
    const say = (text, field) => { ui.err.textContent = text; ui.err.hidden = false; if (field) field.focus(); };
    ui.err.hidden = true;
    if (!ui.msg.value.trim()) { say("Write a few words first.", ui.msg); return; }
    if (!ui.mail.checkValidity()) { say("That email address does not look right.", ui.mail); return; }
    ui.send.disabled = true;
    ui.send.textContent = "Sending…";
    try {
      const r = await post("api/feedback", { kind: ui.kind, message: ui.msg.value, email: ui.mail.value, about: ui.add.checked ? ui.lines.textContent : "" });
      if (r.ok) {
        ui.msg.value = "";
        ui.form.hidden = true; ui.done.hidden = false;
        ui.done.firstChild.focus();
      } else say((r.status === 400 || r.status === 429) && (await r.json().catch(() => ({}))).error || "It was not sent: the server has a problem. Your text is still here. Try again later, or post it on GitHub.");
    } catch { say("It was not sent: there is no connection. Your text is still here."); }
    ui.send.disabled = false;
    ui.send.textContent = "Send";
  }
  document.addEventListener("click", (e) => {
    const b = e.target instanceof Element ? e.target.closest("[data-feedback]") : null;
    if (b) { e.preventDefault(); open(b.dataset.feedback); }
  });
  window.OXI_CONNECT = {
    open,
    /** "Report this" beside an error message. */
    reportButton: (code) => h("button", { type: "button", class: "sx-link sx-report", text: "Report this", onclick: () => open("problem", { code }) }),
  };

  if (NATIVE) return;

  // The desktop app sends people here with ?feedback=…; every value is checked, and shown before it is sent.
  window.addEventListener("load", () => {
    const q = new URLSearchParams(location.search);
    const kind = q.get("feedback");
    if (kind !== "problem" && kind !== "idea") return;
    const safe = (k, re) => (re.test(q.get(k) || "") ? q.get(k) : null);
    history.replaceState(history.state, "", location.pathname + location.hash);
    open(kind, { tool: safe("tool", /^[a-z0-9-]{1,40}$/), code: q.get("code"), app: safe("app", /^[\w. ()-]{1,60}$/) });
  });
  if (navigator.serviceWorker) {
    navigator.serviceWorker.addEventListener("message", (e) => { if (e.data && e.data.type === "BUILD" && !e.data.dev) window.OXI_BUILD = e.data.build; });
    navigator.serviceWorker.ready.then((r) => r.active && r.active.postMessage({ type: "GET_BUILD" })).catch(() => {});
  }

  /* ------------------------------------------------ desktop downloads */
  const box = document.getElementById("app-get");
  const section = document.getElementById("app");
  if (box && section && !local) {
    new IntersectionObserver((seenNow, watch) => {
      if (!seenNow.some((x) => x.isIntersecting)) return;
      watch.disconnect();
      fetch("api/release").then((r) => r.json()).then(({ files }) => {
        const shown = [...box.querySelectorAll("[data-download]")].filter((a) => files.includes(a.dataset.download));
        for (const a of shown) a.hidden = false;
        if (shown.length) { box.hidden = false; document.getElementById("app-none").hidden = true; }
      }).catch(() => { /* the note about building it stays */ });
    }, { rootMargin: "400px" }).observe(section);
  }
})();
