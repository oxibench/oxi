/* Oxibench · Batch and Watch, in the desktop app only (docs/desktop.md).
 *
 * OXI_NATIVE.batch = { takeFolder(grant), takeFiles(grants), running(), askStop() }
 *
 * The same chain of steps as Studio, run on many files once (Batch) or on every file that lands in a folder (Watch).
 * The work runs in the app (batch.* and watch.*), so it goes on while other pages are open. Pure vanilla JS, no innerHTML. */
"use strict";

(function () {
  const N = window.OXI_NATIVE;
  if (!N || N.batch || !N.wb) return;
  const B = N.wb, C = N.chain, S = () => window.OXI_SHELL;
  const el = (...a) => S().el(...a);
  const say = (m, k) => S().toast(m, k);
  const { btn, ibtn, plural, bytes } = B;
  const fail = (e) => say(C.plain(e), "err");
  const MAX_ROWS = 500;

  const KEEP = "oxi.batch";
  const kept = (() => { try { return JSON.parse(localStorage.getItem(KEEP)) || {}; } catch { return {}; } })();
  const st = {
    files: [], folder: null, listed: 0, // grants, and the folder they came from
    rows: [], // { name, size, fmt, kind, state, note, out, el }
    kind: "", // picked by hand; else the kind most files have
    out: kept.out || null,
    run: null, // { id, done, failed, cancelled, over, at, ms }
    ui: null,
  };
  const wt = { folder: null, out: kept.watchOut || null, kind: "", list: null, news: new Map(), ui: null };
  const keep = () => { try { localStorage.setItem(KEEP, JSON.stringify({ out: st.out, watchOut: wt.out })); } catch { /* storage blocked */ } };
  const running = () => Boolean(st.run && !st.run.over);
  const shown = (name, ui) => Boolean(ui && ui.root.isConnected && B.station() === B.stations[name]);
  async function pickFolder(set) { try { const [g] = await N.pick({ folder: true }); if (g) { set(g); keep(); } return g; } catch (e) { fail(e); return null; } }
  const manyStep = () => C.st.steps.find((s) => C.many(s.id));
  /** Why the chain cannot run file by file, or "". */
  function whyNot() {
    if (C.empty()) return "Pick a format or a tool";
    const m = manyStep();
    C.st.from = B.station() === B.stations.batch ? fmtNow() : "";
    if (m) return `${C.nameOf(m.id)} joins files. Use it in Studio`;
    try { C.job(); } catch (e) { return e.message.replace(/\.$/, "") || "Pick a format or a tool"; }
    return "";
  }
  const folderRow = (label, grant, choose, note) => el("div", { class: "wk-folder" }, el("span", {}, el("small", { text: label }), el("b", { text: grant ? grant.name : note, class: grant ? null : "is-none", title: grant && grant.folder ? `in ${grant.folder}` : null })),
    btn(grant ? "Change…" : "Choose…", choose, "btn btn--ghost btn--sm", { "aria-label": `${label}: choose a folder` }));

  /* ------------------------------------------------------------------ Batch: files in, running */
  function newRow(g) { const fmt = C.tools.size ? C.formatOfName(g.name) : ""; return { name: g.name, size: g.size, fmt, kind: C.kindOf(fmt), state: "", note: "", out: null }; }
  function setFiles(list, folder) {
    if (running()) { say("Wait for the batch to finish, or cancel it first.", "info"); return; }
    st.run = null; st.kind = "";
    st.folder = folder || null; st.listed = folder ? list.length : 0;
    st.files = list;
    C.ready().then(() => { st.rows = list.map(newRow); draw(); }, fail);
  }
  async function takeFolder(grant) {
    if (B.station() === B.stations.watch) { wt.folder = grant; drawWatch(); return; }
    try {
      const list = (await N.call("file.list", { id: grant.id })).filter((g) => !g.dir);
      if (!list.length) { say(`${grant.name} has no files in it.`, "info"); return; }
      setFiles(list, grant);
    } catch (e) { fail(e); }
  }
  function takeFiles(grants) {
    const dir = grants.find((g) => g.dir);
    if (dir) { takeFolder(dir); return; }
    const have = st.folder || (st.run && st.run.over) ? [] : st.files;
    setFiles([...have, ...grants.filter((g) => !have.some((h) => h.id === g.id))], null);
  }
  const kindNow = () => {
    if (st.kind || !st.rows.length) return st.kind;
    const n = new Map();
    for (const r of st.rows) n.set(r.kind, (n.get(r.kind) || 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1])[0][0];
  };
  const fmtNow = () => { const k = kindNow(), all = new Set(st.rows.filter((r) => r.kind === k).map((r) => r.fmt)); return all.size === 1 ? [...all][0] : ""; };

  /** The one format every file has, else "": the converter's options go by it. */
  const sourceNow = () => (new Set(st.rows.map((r) => r.fmt)).size === 1 ? st.rows[0].fmt : "");

  async function start() {
    if (running() || !st.files.length || whyNot()) return;
    if (!st.out && !(await pickFolder((g) => { st.out = g; }))) return;
    const id = crypto.randomUUID(), job = C.job();
    st.rows = st.files.map(newRow);
    for (const r of st.rows) r.state = "waiting";
    st.run = { id, done: 0, failed: 0, cancelled: 0, over: false, at: Date.now() };
    st.error = "";
    draw(); N.tellDirty();
    B.log("", `Batch: ${plural(st.rows.length, "file")}, ${C.say()}`);
    try {
      // The names as the app reads them now: a folder may have changed since it was listed.
      const src = st.folder && st.files.length === st.listed ? { folder: st.folder.id } : { files: st.files.map((f) => f.id) };
      const r = await N.call("batch.start", { run: id, job, out: st.out.id, ...src });
      if (r.files.length !== st.rows.length || r.files.some((n, i) => n !== st.rows[i].name)) {
        const old = new Map(st.rows.map((x) => [x.name, x]));
        st.rows = r.files.map((n) => old.get(n) || Object.assign(newRow({ name: n, size: null }), { state: "waiting" }));
        draw();
      }
    } catch (e) {
      st.run = null;
      for (const r of st.rows) r.state = "";
      st.error = C.plain(e);
      B.log("err", `Batch: ${e.code} ${e.message}`);
      draw(); N.tellDirty();
    }
  }
  const cancel = () => { if (running()) { st.run.stopping = true; drawRun(); N.call("batch.cancel", { run: st.run.id }).catch(fail); } };
  function again() {
    const bad = new Set(st.rows.filter((r) => ["failed", "cancelled"].includes(r.state)).map((r) => r.name));
    const list = st.files.filter((f) => bad.has(f.name));
    if (!list.length) return;
    st.files = list; st.folder = null; st.rows = list.map(newRow); st.run = null;
    start();
  }
  N.on("batch", (d) => {
    if (!st.run || d.run !== st.run.id) return;
    if (d.state === "finished") {
      Object.assign(st.run, { over: true, done: d.done, failed: d.failed, cancelled: d.cancelled, ms: Date.now() - st.run.at });
      for (const r of st.rows) if (r.state === "waiting" || r.state === "running") r.state = "cancelled";
      B.log(d.failed ? "warn" : "ok", `Batch: ${summary()} in ${(st.run.ms / 1000).toFixed(1)} s`);
      N.tellDirty(); draw();
      if (!shown("batch", st.ui)) say(summary(), { kind: d.failed ? "info" : "ok", action: { label: "Show", run: () => B.goTo("batch") } });
      if (S().playSound) S().playSound(d.failed ? "error" : "success");
      return;
    }
    const r = st.rows[d.file];
    if (!r) return;
    if (d.state === "progress") r.part = d.total ? d.done / d.total : 0;
    else {
      r.state = d.state;
      if (d.state === "done") { st.run.done++; r.out = d.out || []; r.note = (d.warnings || []).map((w) => C.plain(w)).join(" "); B.log("ok", `${r.name}: ${r.out.map((o) => o.name).join(", ")}`); }
      if (d.state === "failed") { st.run.failed++; r.note = C.plain(d.error); B.log("err", `${r.name}: ${d.error.code} ${d.error.message}`); }
    }
    drawRow(r); drawRun();
  });
  function summary() {
    const r = st.run;
    return [`${plural(r.done, "file")} done`, r.failed ? `${r.failed} failed` : "", r.cancelled ? `${r.cancelled} cancelled` : ""].filter(Boolean).join(", ");
  }
  /** Asked before the app closes while files are being worked on. */
  function askStop() {
    return new Promise((resolve) => {
      const done = (yes) => { dlg.close(); dlg.remove(); if (yes) cancel(); resolve(yes); };
      const stay = btn("Keep running", () => done(false));
      const dlg = el("dialog", { class: "sx-dialog nb-ask", "aria-labelledby": "nb-ask-h" }, el("h2", { id: "nb-ask-h", text: "Stop the batch?" }), el("p", { text: "Some files are not done yet. Finished files stay in the output folder." }),
        el("div", { class: "sx-btns" }, stay, btn("Stop and close", () => done(true), "btn btn--primary btn--sm")));
      dlg.addEventListener("cancel", (e) => { e.preventDefault(); done(false); });
      document.body.append(dlg); dlg.showModal(); stay.focus();
    });
  }

  /* ------------------------------------------------------------------ Batch: the page */
  const chooseFiles = async () => { try { const l = await N.pick({ multiple: true }); if (l.length) takeFiles(l); } catch (e) { fail(e); } };
  const chooseFolder = async () => { const g = await pickFolder(() => {}); if (g) takeFolder(g); };
  const STATE = { waiting: "Waiting", running: "Working", done: "Done", failed: "Failed", cancelled: "Cancelled" };
  const pct = (a, b) => { const p = Math.round((b / a - 1) * 100); return a && p ? `${p > 0 ? "+" : "−"}${Math.abs(p)}%` : ""; };
  function drawRow(r) {
    if (!r.el || !r.el.isConnected) return;
    const out = r.out || [], after = out.reduce((n, o) => n + (o.size || 0), 0), first = out[0];
    const change = out.length && r.size ? pct(r.size, after) : "";
    r.el.dataset.state = r.state;
    r.el.replaceChildren(
      el("td", { class: "wk-c-name", title: r.name }, B.badge(r.fmt || (r.name.split(".").pop() || ""), r.kind), el("span", { text: r.name })),
      el("td", { class: "is-num", text: r.size == null ? "" : bytes(r.size) }),
      el("td", { class: "wk-c-out" }, r.note && !first ? el("span", { class: r.state === "failed" ? "is-err" : null, text: r.note, title: r.note }) : first ? el("span", { text: out.length > 1 ? plural(out.length, "file") : first.name, title: out.map((o) => o.name).join("\n") }) : null,
        first ? el("span", { class: "wk-c-act" }, btn("Open", () => { B.stations.studio.take([first]); B.goTo("studio"); }, "wk-link", { "aria-label": `Open ${first.name} in Studio` }), btn("Show", () => N.reveal(first), "wk-link", { "aria-label": `${N.REVEAL}: ${first.name}` })) : null),
      el("td", { class: "is-num" }, out.length ? bytes(after) : ""),
      el("td", { class: `is-num${change.startsWith("−") ? " is-less" : ""}`, text: change }),
      el("td", { class: "wk-c-state" }, r.state ? el("span", { class: "wk-state", text: r.state === "running" && r.part ? `${Math.round(r.part * 100)}%` : STATE[r.state] }) : ibtn("x", `Remove ${r.name}`, () => { const i = st.rows.indexOf(r); setFiles(st.files.filter((_, k) => k !== i), st.folder); })));
  }
  function drawRun() {
    const u = st.ui;
    if (!shown("batch", u)) return;
    const busy = running(), n = st.files.length, why = whyNot(), run = st.run;
    u.chain.draw();
    const over = run && run.over, bad = over && (run.failed || run.cancelled);
    const kind = kindNow(), odd = kind ? st.rows.filter((r) => r.kind !== kind).length : 0;
    const text = busy ? (run.stopping ? "Stopping…" : `${Math.min(run.done + run.failed + 1, st.rows.length)} of ${st.rows.length}`) : !n ? "Add files first" : why || (over ? "Run again" : `Run on ${plural(n, "file")}`);
    const part = st.rows.reduce((a, r) => a + (r.state === "running" ? r.part || 0 : 0), 0);
    u.foot.replaceChildren(...[
      folderRow("Save in", st.out, () => pickFolder((g) => { st.out = g; }).then(drawRun), "Choose a folder"),
      st.error ? el("p", { class: "wk-err", role: "alert", text: st.error }) : null,
      !busy && !over && odd ? el("p", { class: "wk-note", text: `${plural(odd, "file")} of another kind may not fit these steps.` }) : null,
      busy ? el("div", { class: "wk-prog", role: "progressbar", "aria-label": "Batch" }, el("i", { style: { width: `${Math.max(2, Math.round((100 * (run.done + run.failed + part)) / st.rows.length))}%` } })) : null,
      el("button", { type: "button", class: `btn ${over && !bad ? "btn--ghost" : "btn--primary"} wk-go`, disabled: busy || !n || Boolean(why) || null, text, onClick: start }),
      busy ? btn("Cancel", cancel, "btn btn--ghost btn--sm", { disabled: run.stopping || null }) : null,
      bad ? btn(`Retry ${plural(run.failed + run.cancelled, "file")}`, again) : null,
    ].filter(Boolean));
    // totals
    const done = st.rows.filter((r) => r.state === "done"), a = done.reduce((x, r) => x + (r.size || 0), 0), b = done.reduce((x, r) => x + (r.out || []).reduce((y, o) => y + (o.size || 0), 0), 0);
    const total = st.rows.reduce((x, r) => x + (r.size || 0), 0);
    u.total.replaceChildren(...[
      el("span", { text: over ? `${summary()} in ${run.ms < 9950 ? (run.ms / 1000).toFixed(1) : Math.round(run.ms / 1000)} s` : busy ? `${run.done} done${run.failed ? `, ${run.failed} failed` : ""}` : `${plural(n, "file")}, ${bytes(total)}` }),
      b ? el("span", { class: "wk-size" }, `${bytes(a)} → ${bytes(b)}`, el("em", { class: b < a ? "is-less" : null, text: pct(a, b) })) : null, el("span", { class: "wk-sp" }), over && run.done ? btn("Open results", () => N.reveal(st.out), "wk-link") : null].filter(Boolean));
    u.total.hidden = !n;
  }
  function draw() {
    const u = st.ui;
    if (!shown("batch", u)) return;
    const n = st.files.length, busy = running();
    u.bar.replaceChildren(el("div", { class: "wk-bar__t" }, el("h1", { tabindex: "-1", text: "Batch" }), el("small", { text: n ? (st.folder ? st.folder.name : plural(n, "file")) : "The same steps on many files" })), el("span", { class: "wk-sp" }),
      ...(n && !busy ? [btn("Clear", () => setFiles([], null), "wk-link"), btn("Folder…", chooseFolder), btn("Add files…", chooseFiles)] : []));
    if (!n) u.view.replaceChildren(el("div", { class: "wk-drop" }, el("h2", { text: "Drop files or a folder" }), el("p", { text: "Originals stay as they are. Results go to the folder you choose." }), el("div", { class: "sx-btns" }, btn("Choose files…", chooseFiles, "btn btn--primary"), btn("Choose a folder…", chooseFolder, "btn btn--ghost"))));
    else {
      const body = el("tbody");
      const rows = st.rows.slice(0, MAX_ROWS);
      for (const r of rows) { r.el = el("tr"); body.append(r.el); }
      if (st.rows.length > MAX_ROWS) body.append(el("tr", {}, el("td", { colspan: "6", class: "wk-note", text: `and ${(st.rows.length - MAX_ROWS).toLocaleString("en")} more` })));
      u.view.replaceChildren(el("div", { class: "wk-grid" }, el("table", {}, el("thead", {}, el("tr", {}, ...[["File"], ["Size", 1], ["Result"], ["New size", 1], ["Change", 1], ["Status"]].map(([t, num]) => el("th", { text: t, class: num ? "is-num" : null })))), body)));
      for (const r of rows) drawRow(r);
    }
    u.side.root.inert = false;
    u.side.root.firstChild.inert = busy; u.chain.root.inert = busy;
    u.side.draw(); drawRun(); B.drawDev();
  }
  B.stations.batch = {
    page(body) {
      const u = (st.ui = { root: body, bar: el("div", { class: "wk-bar" }), view: el("div", { class: "wk-sheet" }), total: el("div", { class: "wk-result", role: "status" }), foot: el("div", { class: "wk-act" }) });
      u.side = B.side({ kind: kindNow, fmt: fmtNow, source: sourceNow, many: false, pickKind: (k) => { st.kind = k; }, foot: u.foot });
      u.chain = B.chainBar(() => u.side, () => el("span", { class: "wk-chip is-src", text: st.files.length ? plural(st.files.length, "file") : "Files" }));
      body.append(el("section", { class: "wk-main", "aria-label": "Files" }, u.bar, u.view, u.total, u.chain.root), u.side.root);
      if (st.rows.length !== st.files.length) st.rows = st.files.map(newRow);
      draw();
    },
    takeItems: (grants) => { if (!running()) setFiles(grants, null); },
    take: takeFiles, open: chooseFiles, run: start, kind: kindNow,
    onSteps: () => { if (shown("batch", st.ui)) { st.error = ""; st.ui.side.draw(); } }, onChange: drawRun,
    dev: () => ({ files: [st.files[0] ? st.files[0].name : "input.pdf"] }),
    key(e) { if (e.key === "Escape" && running()) { cancel(); return true; } return false; },
  };

  /* ------------------------------------------------------------------ Watch */
  const loadWatches = () => N.call("watch.list").then((r) => { wt.list = r.watches; drawList(); }).catch(fail);
  N.on("watch", (d) => {
    const old = wt.news.get(d.id) || { done: 0 };
    wt.news.set(d.id, { ...d, done: old.done + (d.state === "done" ? 1 : 0), at: new Date() });
    if (d.state === "done" || d.state === "failed") B.log(d.state === "done" ? "ok" : "err", `Watch: ${d.file || ""} ${d.state}${d.error ? ` ${d.error.code || ""} ${d.error.message || d.error}` : ""}`);
    drawList();
  });
  async function startWatch() {
    if (whyNot()) return;
    if (!wt.folder && !(await pickFolder((g) => { wt.folder = g; }))) return;
    drawWatch();
    if (!wt.out && !(await pickFolder((g) => { wt.out = g; }))) return;
    try {
      const w = await N.call("watch.start", { folder: wt.folder.id, out: wt.out.id, job: C.job() });
      say(`Watching ${w.folder.name}`, "ok");
      B.log("ok", `Watch: started on ${w.folder.name}, ${C.say(w.job)}`);
      wt.folder = null; wt.error = "";
      await loadWatches();
    } catch (e) { wt.error = C.plain(e); }
    drawWatch();
  }
  async function stopWatch(w) {
    try { await N.call("watch.stop", { id: w.id }); wt.news.delete(w.id); await loadWatches(); say(`Stopped watching ${w.folder.name}`, "ok"); } catch (e) { fail(e); }
  }
  function drawList() {
    const u = wt.ui;
    if (!shown("watch", u)) return;
    const list = wt.list || [];
    u.list.replaceChildren(...(list.length ? list.map((w) => {
      const d = wt.news.get(w.id), err = (d && d.error) || (!d && w.error) || null;
      const last = err ? (typeof err === "string" ? err : C.plain(err)) : d && d.file ? `${d.file} · ${d.state === "done" ? `done at ${d.at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "working…"}` : "Waiting for new files";
      return el("article", { class: `wk-watch${err ? " is-err" : ""}` }, el("i", { class: "wk-dot", "aria-hidden": "true" }),
        el("div", {}, el("h2", {}, w.folder.name, B.icon("go"), w.out.name), el("p", { text: C.say(w.job) }), el("small", { class: err ? "is-err" : null, text: last }), w.kept === false ? el("small", { text: "Uses a password, so it ends when you quit." }) : null),
        d && d.done ? el("span", { class: "wk-count", text: `${d.done} done` }) : null, btn("Open results", () => N.reveal(w.out)), btn("Stop", () => stopWatch(w), "btn btn--ghost btn--sm", { "aria-label": `Stop watching ${w.folder.name}` }));
    }) : [el("p", { class: "wk-hint", text: wt.list ? "No folders watched yet." : "Loading…" })]));
  }
  function drawWatch() {
    const u = wt.ui;
    if (!shown("watch", u)) return;
    const why = whyNot();
    u.set.replaceChildren(
      folderRow("When a file lands in", wt.folder, () => pickFolder((g) => { wt.folder = g; }).then(drawWatch), "Choose a folder"), el("span", { class: "wk-set__a", "aria-hidden": "true" }, B.icon("go")),
      folderRow("Save the result in", wt.out, () => pickFolder((g) => { wt.out = g; }).then(drawWatch), "Choose a folder"));
    u.chain.draw();
    u.foot.replaceChildren(...[wt.error ? el("p", { class: "wk-err", role: "alert", text: wt.error }) : null,
      el("button", { type: "button", class: "btn btn--primary wk-go", disabled: why ? true : null, text: why || (!wt.folder ? "Choose a folder to watch…" : !wt.out ? "Choose where results go…" : `Watch ${wt.folder.name}`), onClick: startWatch }),
      el("p", { class: "wk-note", text: "Files already there are left alone. Watching goes on when you open the app again." })].filter(Boolean));
    B.drawDev();
  }
  B.stations.watch = {
    page(body) {
      const u = (wt.ui = { root: body, set: el("div", { class: "wk-set" }), list: el("div", { class: "wk-watches" }), foot: el("div", { class: "wk-act" }) });
      u.side = B.side({ kind: () => wt.kind || "image", fmt: () => "", many: false, pickKind: (k) => { wt.kind = k; }, foot: u.foot });
      u.chain = B.chainBar(() => u.side, () => el("span", { class: "wk-chip is-src", text: "New file" }));
      body.append(el("section", { class: "wk-main", "aria-label": "Watched folders" }, el("div", { class: "wk-bar" }, el("div", { class: "wk-bar__t" }, el("h1", { tabindex: "-1", text: "Watch" }), el("small", { text: "Every new file in a folder goes through your steps" }))), el("div", { class: "wk-sheet" }, u.set, u.list), u.chain.root), u.side.root);
      u.side.draw(); drawWatch(); drawList(); loadWatches();
    },
    take: (l) => { const d = l.find((g) => g.dir); if (d) { wt.folder = d; drawWatch(); } else { B.stations.studio.take(l); B.goTo("studio"); } },
    run: startWatch, kind: () => wt.kind,
    onSteps: () => { if (shown("watch", wt.ui)) { wt.error = ""; wt.ui.side.draw(); } }, onChange: drawWatch,
    dev: () => ({ files: ["input.png"] }),
  };

  N.batch = { takeFolder, takeFiles, running, askStop };
})();
