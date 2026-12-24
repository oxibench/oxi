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
  const DL = {
    mac: { label: "Download for Mac", short: "Oxibench.app", sub: "Oxibench.app · Apple Silicon (.zip)", list: "Mac Apple Silicon (.app zip)", os: "mac", icon: "i-os-apple" },
    "mac-dmg": { label: "Disk image (.dmg)", short: "Mac .dmg", sub: "Apple Silicon (.dmg)", list: "Mac Apple Silicon (.dmg)", os: "mac", icon: "i-os-apple" },
    "mac-intel": { label: "Download for Mac (Intel)", short: "Mac (Intel)", sub: "Oxibench.app · Intel (.zip)", list: "Mac Intel (.app zip)", os: "mac", icon: "i-os-apple" },
    "mac-intel-dmg": { label: "Intel disk image (.dmg)", short: "Intel .dmg", sub: "Intel (.dmg)", list: "Mac Intel (.dmg)", os: "mac", icon: "i-os-apple" },
    windows: { label: "Download for Windows", short: "Windows .exe", sub: "Installer .exe · 64-bit", list: "Windows x64 installer (.exe)", os: "windows", icon: "i-os-win" },
    "windows-zip": { label: "Portable (.zip)", short: "Portable (.zip)", sub: "No install · 64-bit", list: "Windows x64 portable (.zip)", os: "windows", icon: "i-os-win" },
    "windows-arm64": { label: "Download for Windows (ARM64)", short: "Windows ARM64 (.exe)", sub: "Installer .exe · ARM64", list: "Windows ARM64 installer (.exe)", os: "windows", icon: "i-os-win" },
    "windows-arm64-zip": { label: "ARM64 portable (.zip)", short: "ARM64 (.zip)", sub: "No install · ARM64", list: "Windows ARM64 portable (.zip)", os: "windows", icon: "i-os-win" },
    linux: { label: "Download for Linux", short: "Linux .AppImage", sub: "AppImage · x86_64", list: "Linux x64 (.AppImage)", os: "linux", icon: "i-os-linux" },
    "linux-deb": { label: "Debian / Ubuntu (.deb)", short: "Debian / Ubuntu (.deb)", sub: "Package .deb · x86_64", list: "Linux x64 (.deb)", os: "linux", icon: "i-os-linux" },
    "linux-tar": { label: "Portable (.tar.gz)", short: "Portable (.tar.gz)", sub: "Archive .tar.gz · x86_64", list: "Linux x64 (.tar.gz)", os: "linux", icon: "i-os-linux" },
    "linux-arm64": { label: "Download for Linux (ARM64)", short: "Linux ARM64 .AppImage", sub: "AppImage · ARM64", list: "Linux ARM64 (.AppImage)", os: "linux", icon: "i-os-linux" },
    "linux-arm64-deb": { label: "ARM64 .deb", short: "ARM64 (.deb)", sub: "Package .deb · ARM64", list: "Linux ARM64 (.deb)", os: "linux", icon: "i-os-linux" },
    "linux-arm64-tar": { label: "ARM64 .tar.gz", short: "ARM64 (.tar.gz)", sub: "Archive .tar.gz · ARM64", list: "Linux ARM64 (.tar.gz)", os: "linux", icon: "i-os-linux" },
  };
  const OS_META = {
    mac: { title: "macOS", icon: "i-os-apple", side: "Download for Mac", note: "First launch: macOS blocks unsigned apps once. Allow Oxibench in System Settings under Privacy and Security (or Control-click and choose Open).", keys: ["mac", "mac-dmg", "mac-intel", "mac-intel-dmg"] },
    windows: { title: "Windows", icon: "i-os-win", side: "Download for Windows", note: "First launch: if Windows SmartScreen warns because the app is not code-signed yet, click More info and then Run anyway. No admin rights needed.", keys: ["windows", "windows-zip", "windows-arm64", "windows-arm64-zip"] },
    linux: { title: "Linux", icon: "i-os-linux", side: "Download for Linux", note: "AppImage: run chmod +x on the file, then open it. Needs GTK 3 and WebKitGTK 4.1 (preinstalled on most desktops, or installed by the .deb).", keys: ["linux", "linux-deb", "linux-tar", "linux-arm64", "linux-arm64-deb", "linux-arm64-tar"] },
  };
  const svgIcon = (id) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    svg.setAttribute("aria-hidden", "true");
    use.setAttribute("href", `#${id}`);
    svg.append(use);
    return svg;
  };
  function detectPlatform() {
    const ua = navigator.userAgent || "";
    const plat = navigator.platform || "";
    const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
    const base = (p, arch) => {
      if (mobile) return { os: "other", arch: "" };
      if (/mac/i.test(p)) return { os: "mac", arch: arch === "x86" ? "x64" : "arm64" };
      if (/win/i.test(p)) return { os: "windows", arch: /arm|aarch64/i.test(arch || ua) ? "arm64" : "x64" };
      if (/linux|x11/i.test(p)) return { os: "linux", arch: /arm|aarch64/i.test(arch || ua) ? "arm64" : "x64" };
      return { os: "other", arch: "" };
    };
    const uad = navigator.userAgentData;
    if (uad && typeof uad.getHighEntropyValues === "function") {
      return Promise.race([
        uad.getHighEntropyValues(["platform", "architecture"]).then((v) => base(v.platform || plat || ua, v.architecture || "")).catch(() => base(plat || ua, "")),
        new Promise((resolve) => setTimeout(() => resolve(base(plat || ua, "")), 300)),
      ]);
    }
    return Promise.resolve(base(plat || ua, ""));
  }
  function pickButtons(plat, avail) {
    const has = (k) => avail.includes(k);
    if (plat.os === "mac") {
      const order = plat.arch === "x64" ? ["mac-intel", "mac-intel-dmg", "mac"] : ["mac", "mac-dmg", "mac-intel"];
      const list = order.filter(has);
      return { os: "mac", primary: list[0] || null, secondary: list.slice(1) };
    }
    if (plat.os === "windows") {
      const order = plat.arch === "arm64" ? ["windows-arm64", "windows-arm64-zip", "windows"] : ["windows", "windows-zip", "windows-arm64"];
      const list = order.filter(has);
      return { os: "windows", primary: list[0] || null, secondary: list.slice(1) };
    }
    if (plat.os === "linux") {
      const order = plat.arch === "arm64" ? ["linux-arm64", "linux-arm64-deb", "linux-arm64-tar", "linux"] : ["linux", "linux-deb", "linux-tar", "linux-arm64"];
      const list = order.filter(has);
      return { os: "linux", primary: list[0] || null, secondary: list.slice(1) };
    }
    const list = ["mac", "windows", "linux"].filter(has);
    return { os: "other", primary: list[0] || null, secondary: list.slice(1) };
  }
  function renderDownloads(target, release, plat, withLead) {
    const avail = (release.files || []).filter((k) => Object.hasOwn(DL, k));
    if (!avail.length) return false;
    const picked = pickButtons(plat, avail);
    const primary = picked.primary || avail[0];
    const pInfo = DL[primary];
    const row = h("div", { class: "app-dl__row" },
      h("a", { class: "btn btn--primary app-dl__pri", href: `./download/${primary}`, "data-download": primary },
        svgIcon(pInfo.icon),
        h("span", { class: "app-dl__txt" }, h("span", { text: pInfo.label }), h("small", { text: pInfo.sub }))),
      ...picked.secondary.map((k) => {
        const d = DL[k];
        const cls = picked.os === "other" ? "btn btn--ghost app-dl__sec" : "btn btn--ghost btn--sm app-dl__sec";
        return h("a", { class: cls, href: `./download/${k}`, "data-download": k },
          svgIcon(d.icon), h("span", { text: picked.os === "other" ? d.label : d.short }));
      }));
    const note = OS_META[picked.os] ? h("p", { class: "app-dl__note", text: OS_META[picked.os].note }) : null;
    const groups = Object.entries(OS_META).map(([key, meta]) => {
      const items = meta.keys.filter((k) => avail.includes(k));
      if (!items.length) return null;
      return h("div", { class: "app-dl__grp", "data-os": key },
        h("h3", {}, svgIcon(meta.icon), h("span", { text: meta.title })),
        h("ul", {}, ...items.map((k) => h("li", {}, h("a", { href: `./download/${k}`, "data-download": k }, DL[k].list)))));
    }).filter(Boolean);
    const relUrl = release.version ? `https://github.com/oxibench/oxi/releases/tag/v${release.version}` : "https://github.com/oxibench/oxi/releases";
    const all = h("details", { class: "app-dl__all" },
      h("summary", { text: "All platforms and formats" }),
      h("div", { class: "app-dl__groups" }, ...groups),
      h("p", { class: "app-dl__foot" }, "Checksums and signatures on ", h("a", { href: relUrl, target: "_blank", rel: "noopener noreferrer", text: "GitHub Releases" }), "."));
    target.replaceChildren(...(withLead ? [h("p", { class: "sx-appdl__lead", text: "Same tools and editors in a native window, with batch runs, watched folders, and direct file saving." })] : []), row, ...(note ? [note] : []), all);
    return true;
  }
  const hasDownloadSlot = document.getElementById("app-get") || document.getElementById("sx-app-dl") || document.getElementById("sx-side-app");
  if (hasDownloadSlot && (!local || setting() === "test")) {
    Promise.all([
      fetch("api/release").then((r) => (r.ok ? r.json() : { files: [] })),
      detectPlatform(),
    ]).then(([release, plat]) => {
      const avail = (release && Array.isArray(release.files) ? release.files : []).filter((k) => Object.hasOwn(DL, k));
      if (!avail.length) return;
      const box = document.getElementById("app-get");
      if (box && renderDownloads(box, release, plat, false)) {
        box.hidden = false;
        const none = document.getElementById("app-none");
        if (none) none.hidden = true;
      }
      const homeBlock = document.getElementById("sx-app-dl");
      const homeCard = document.getElementById("sx-app-card");
      if (homeBlock && homeCard && renderDownloads(homeCard, release, plat, true)) {
        const ver = document.getElementById("sx-app-ver");
        if (ver && release.version) ver.textContent = `v${release.version} · Native window, full engine`;
        homeBlock.hidden = false;
      }
      const sideApp = document.getElementById("sx-side-app");
      if (sideApp) {
        const picked = pickButtons(plat, avail);
        const key = picked.primary || avail[0];
        const meta = OS_META[picked.os];
        sideApp.href = `./download/${key}`;
        sideApp.replaceChildren(svgIcon(meta ? meta.icon : "i-download"), h("span", { text: meta ? meta.side : "Desktop app" }));
        sideApp.hidden = false;
      }
    }).catch(() => { /* the note about building it stays */ });
  }
})();
