/* Oxibench · Models, in the desktop app only (docs/desktop.md): the store of `oxi models`, one row a model.
 * Pure vanilla JS, no innerHTML. */
"use strict";

(function () {
  const N = window.OXI_NATIVE;
  if (!N || !N.wb || N.wb.stations.models) return;
  const B = N.wb, C = N.chain, S = () => window.OXI_SHELL;
  const el = (...a) => S().el(...a);
  const { btn, bytes } = B;
  const say = (m, k) => S().toast(m, k);
  const fail = (e) => say(C.plain(e), "err");

  /** What a model is for, by the start of its id: [group, name, what it does]. Anything else shows the engine's words. */
  const ABOUT = [
    [/^whisper-tiny/, "Speech", "Whisper tiny", "Turns speech into text and subtitles. Fast"],
    [/^whisper-base/, "Speech", "Whisper base", "Turns speech into text and subtitles. More accurate"],
    [/(umx|unmix|separate)/, "Music", "Open-Unmix HQ", "Splits a song into vocals, drums, bass and the rest"],
    [/x4plus/, "Pictures", "Real-ESRGAN x4plus", "Enlarges photos four times. Best detail, slow"],
    [/(realesr|esrgan|x4v3)/, "Pictures", "Real-ESRGAN general", "Enlarges pictures four times. Fast"],
    [/u2net/, "Pictures", "U²-Net small", "Finds the subject and removes the background"],
    [/ocrs/, "Text in pictures", "ocrs", "Reads English text in scans and photos"],
    [/(ppocr|pp-ocr|paddle)/, "Text in pictures", "PP-OCRv4", "Detects and reads English text"],
  ];
  const about = (m) => { const a = ABOUT.find(([re]) => re.test(m.id)); return a ? { group: a[1], name: a[2], text: a[3] } : { group: "Other", name: m.id, text: m.summary }; };
  let list = null, dir = "", error = "", checking = false, ui = null;
  const busy = new Map(); // id -> { loaded, total }
  const on = () => Boolean(ui && ui.isConnected && B.station() === B.stations.models);

  async function load(verify) {
    checking = Boolean(verify); draw();
    try { const r = await N.call("models.list", verify ? { verify: true } : {}); list = r.models || []; dir = r.dir || ""; error = ""; } catch (e) { list = list || []; error = C.plain(e); }
    checking = false; draw();
    if (verify && !error) { const bad = list.filter((m) => m.state === "invalid"); say(bad.length ? `${B.plural(bad.length, "model")} damaged. Download again.` : "Every downloaded model is intact.", bad.length ? "warn" : "ok"); }
  }
  N.on("model", (d) => {
    if (d.state === "downloading") { busy.set(d.id, { loaded: d.loaded || 0, total: d.total || 0 }); paint(d.id); return; }
    busy.delete(d.id);
    const m = list && list.find((x) => x.id === d.id), name = m ? about(m).name : d.id;
    if (d.state === "installed") { B.log("ok", `Models: ${d.id} installed`); say(`${name} is ready`, "ok"); }
    if (d.state === "failed") { B.log("err", `Models: ${d.id} ${(d.error || {}).code || ""} ${(d.error || {}).message || ""}`); say(`${name} was not downloaded. ${d.error ? C.plain(d.error) : ""}`, "err"); }
    load();
  });
  function ask(title, text, yes, run) {
    const dlg = el("dialog", { class: "sx-dialog nb-ask", "aria-label": title }, el("h2", { text: title }), el("p", { text }), el("div", { class: "sx-btns" }, btn("Cancel", () => dlg.close()), btn(yes, () => { dlg.close(); run(); }, "btn btn--primary btn--sm")));
    dlg.addEventListener("close", () => dlg.remove());
    document.body.append(dlg); dlg.showModal();
  }
  async function download(m, accept) {
    if (m.notice && !accept) { ask(`${about(m).name}: licence`, m.notice, "Accept and download", () => download(m, true)); return; }
    busy.set(m.id, { loaded: 0, total: m.bytes }); draw();
    B.log("", `Models: downloading ${m.id}, ${bytes(m.bytes)}`);
    try { await N.call("models.download", { id: m.id, accept: Boolean(accept) }); } catch (e) { busy.delete(m.id); draw(); fail(e); }
  }
  const remove = (m) => ask(`Delete ${about(m).name}?`, `Frees ${bytes(m.bytes)}. You can download it again.`, "Delete", async () => { try { await N.call("models.remove", { id: m.id }); await load(); say(`Deleted ${about(m).name}`, "ok"); } catch (e) { fail(e); } });
  function paint(id) {
    if (!on()) return;
    const row = [...ui.querySelectorAll(".wk-model")].find((r) => r.dataset.id === id), b = busy.get(id);
    if (!row || !b || !row.querySelector(".wk-prog i")) { draw(); return; }
    row.querySelector(".wk-prog i").style.width = `${b.total ? Math.round((100 * b.loaded) / b.total) : 2}%`;
    row.querySelector(".wk-model__p").textContent = `${bytes(b.loaded)} of ${bytes(b.total)}`;
  }
  function row(m) {
    const a = about(m), b = busy.get(m.id) || (m.state === "downloading" ? { loaded: 0, total: m.bytes } : null), have = m.state === "installed";
    return el("article", { class: "wk-model", dataset: { id: m.id } },
      el("div", { class: "wk-model__t" }, el("h3", { text: a.name }), el("p", { text: a.text }), el("small", { text: `${bytes(m.bytes)} · ${m.licence}${m.runnable ? "" : " · for other apps"}`, title: m.summary })),
      b ? el("div", { class: "wk-model__d" }, el("div", { class: "wk-prog", role: "progressbar", "aria-label": `Downloading ${a.name}` }, el("i", { style: { width: `${b.total ? Math.round((100 * b.loaded) / b.total) : 2}%` } })), el("small", { class: "wk-model__p", text: `${bytes(b.loaded)} of ${bytes(b.total)}` })) : null,
      !b && have ? el("span", { class: "wk-state is-ok", text: "Ready" }) : !b && m.state === "invalid" ? el("span", { class: "wk-state is-bad", text: "Damaged" }) : !b && m.state === "partial" ? el("span", { class: "wk-state", text: "Unfinished" }) : null,
      b ? btn("Cancel", () => N.call("models.cancel", { id: m.id }).catch(fail)) : have ? btn("Delete", () => remove(m), "btn btn--ghost btn--sm", { "aria-label": `Delete ${a.name}` }) : btn(m.state === "partial" ? "Resume" : m.state === "invalid" ? "Download again" : "Download", () => download(m), "btn btn--ghost btn--sm", { "aria-label": `Download ${a.name}` }));
  }
  function draw() {
    if (!on()) return;
    const have = (list || []).filter((m) => m.state === "installed"), groups = [...new Set((list || []).map((m) => about(m).group))];
    ui.replaceChildren(el("section", { class: "wk-main", "aria-label": "Models" },
      el("div", { class: "wk-bar" }, el("div", { class: "wk-bar__t" }, el("h1", { tabindex: "-1", text: "Models" }), el("small", { text: have.length ? `${have.length} on this computer, ${bytes(have.reduce((n, m) => n + m.bytes, 0))}` : "AI that runs on this computer" })), el("span", { class: "wk-sp" }),
        have.length ? btn(checking ? "Checking…" : "Check files", () => load(true), "btn btn--ghost btn--sm", { disabled: checking || null, title: "Compares every downloaded file with its published checksum" }) : null),
      el("div", { class: "wk-sheet" }, error ? el("p", { class: "wk-err", role: "alert", text: error }) : null,
        !list ? el("p", { class: "wk-hint", text: "Loading…" }) : !list.length ? el("p", { class: "wk-hint", text: "This build has no AI tools." }) : el("div", { class: "wk-models" },
          ...groups.map((g) => el("section", {}, el("h2", { text: g }), ...list.filter((m) => about(m).group === g).map(row))), dir ? el("p", { class: "wk-note", text: `Kept in ${dir}. The oxi command uses the same folder.` }) : null))));
  }
  B.stations.models = { page(body) { ui = body; draw(); load(); }, take: (l) => { B.stations.studio.take(l); B.goTo("studio"); } };
})();
