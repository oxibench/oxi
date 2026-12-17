// Exercises the new ctx API (input/options/action/results/status/prefs/acceptFiles) with a demo
// engine injected at runtime, since no catalog tool uses it yet.
// node site/scripts/dev/shell-ctx.mjs [shotDir]
import { launch } from './shell-cdp.mjs';
const base = process.env.BASE || 'http://localhost:8101/';
const shotDir = process.argv[2];
const b = await launch();
let fails = 0;
const ok = (n, c, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' ' + x : ''}`); if (!c) fails++; };
const DEMO = `(() => {
  window.OXI_ENGINES.__demo = (mount, ctx) => {
    let files = ctx.files.slice();
    const list = ctx.el("div", { class: "demo-list" });
    const show = () => { list.textContent = files.map((f) => f.name).join(", ") || "No files yet"; act.setDisabled(!files.length); };
    ctx.input("Files", ctx.fileDrop({ accept: ".txt,text/plain", multiple: true, label: "Drop text files", onFiles: (fs) => { files = files.concat(fs); show(); } }), list);
    const level = ctx.prefs("level", "3");
    const range = ctx.el("input", { type: "range", min: "1", max: "9", value: level.get(), name: "level" });
    range.addEventListener("input", () => level.set(range.value));
    ctx.options("Options", ctx.el("label", { class: "sx-field" }, ctx.el("span", { class: "label", text: "Level" }), range));
    ctx.output("Output");
    const act = ctx.action({ label: "Shout", run: async () => {
      ctx.status("busy", "Working…");
      for (let i = 1; i <= 4; i++) { act.setProgress(i / 4); await new Promise((r) => setTimeout(r, 40)); }
      if (files.some((f) => f.name.startsWith("bad"))) throw Object.assign(new Error("That file is not text."), { code: "E-DEMO-BAD" });
      const out = await Promise.all(files.map(async (f) => ({ name: f.name.replace(/\\.txt$/, "-loud.txt"), blob: new Blob([(await f.text()).toUpperCase().trim()], { type: "text/plain" }), before: f.size + 10 })));
      ctx.results(out, { zipName: "loud.zip", sizeGoal: true });
      ctx.status("ok", "Done. " + out.length + " files ready.");
    } });
    ctx.acceptFiles((fs) => { files = files.concat(fs); show(); });
    show();
  };
  window.OXI_TOOLS.find((t) => t.id === "word-count").kind = "__demo";
})()`;
for (const [w, mobile] of [[1440, false], [390, true]]) {
  const p = await b.page({ width: w, height: mobile ? 844 : 900, mobile });
  await p.go(base + '?mode=simple#/', 1200);
  await p.ev('localStorage.removeItem("oxi-prefs")');
  await p.ev(DEMO);
  await p.ev('location.hash = "#/t/word-count"'); await p.sleep(600);
  const layout = await p.ev(`({
    rail: !!document.querySelector(".sx-wb.is-rail"),
    optsInRail: !!document.querySelector(".sx-wb__rail .sx-sec--opts"),
    actInRail: !!document.querySelector(".sx-wb__rail .sx-act--rail"),
    barShown: !!document.querySelector(".sx-actionbar:not([hidden]) .sx-act--bar"),
    outHidden: document.querySelector(".sx-sec--out")?.hidden,
    disabled: document.querySelector(".sx-act--rail")?.disabled,
  })`);
  if (!mobile) ok(`${w}: rail with options + action`, layout.rail && layout.optsInRail && layout.actInRail, JSON.stringify(layout));
  else ok(`${w}: stacked, action in bottom bar`, !layout.rail && layout.barShown, JSON.stringify(layout));
  ok(`${w}: empty output hidden, action disabled`, layout.outHidden === true && layout.disabled === true);
  // Drop anywhere → acceptFiles
  await p.ev(`(() => { const dt = new DataTransfer(); dt.items.add(new File(["hello\\n"], "a.txt", { type: "text/plain" })); dt.items.add(new File(["world\\n"], "b.txt", { type: "text/plain" }));
    document.querySelector(".sx-th").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt })); })()`);
  await p.sleep(300);
  ok(`${w}: drop anywhere reaches acceptFiles`, (await p.ev('document.querySelector(".demo-list").textContent')) === 'a.txt, b.txt');
  // prefs
  await p.ev(`(() => { const r = document.querySelector("input[name=level]"); r.value = "7"; r.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  ok(`${w}: prefs stored`, (await p.ev('localStorage.getItem("oxi-prefs") || ""')).includes('"7"'));
  // ⌘↵ runs the action
  await p.key('Enter', { meta: true, code: 13 }); await p.sleep(20);
  ok(`${w}: ⌘↵ starts action (busy)`, await p.ev('document.querySelector(".sx-act.is-busy") !== null'));
  await p.sleep(700);
  const res = await p.ev(`({
    rows: document.querySelectorAll(".sx-res__row, .sx-res li, .sx-res > *").length,
    text: (document.querySelector(".sx-wb__res")?.innerText || "") + [...document.querySelectorAll(".sx-wb__res [aria-label]")].map((b) => " " + b.getAttribute("aria-label")).join(""),
    status: document.querySelector(".sx-status:not([hidden])")?.innerText || "",
    done: document.querySelector(".sx-res__done:not([hidden])")?.innerText || "",
    outShown: document.querySelector(".sx-sec--out") ? !document.querySelector(".sx-sec--out").hidden : null,
  })`);
  ok(`${w}: results rendered`, /a-loud\.txt/.test(res.text) && /b-loud\.txt/.test(res.text), JSON.stringify(res.text.slice(0, 200)));
  ok(`${w}: zip + copy + use-in + delta`, /zip/i.test(res.text) && /Copy/.test(res.text) && /Use in/.test(res.text) && /%/.test(res.text));
  // One success state: the "Done" line sits in the result header, not in a second banner above it.
  ok(`${w}: ok status in the result header`, /^Done\. 2 files ready\.$/.test(res.done.trim()) && !res.status.trim(), JSON.stringify(res));
  if (shotDir) await p.shot(`${shotDir}/ctx-demo-${w}.png`, true);
  // Use in… menu lists tools
  await p.ev('[...document.querySelectorAll(".sx-wb__res button")].find(b=>/Use in/.test(b.textContent)).click()'); await p.sleep(300);
  const menu = await p.ev('document.querySelector(".sx-menu")?.innerText || ""');
  ok(`${w}: Use in… menu`, menu.length > 10, JSON.stringify(menu.slice(0, 120)));
  await p.key('Escape', { code: 27 }); await p.sleep(200);
  // Error path
  await p.ev(`(() => { const dt = new DataTransfer(); dt.items.add(new File(["x"], "bad.txt", { type: "text/plain" }));
    document.querySelector(".sx-th").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt })); })()`);
  await p.sleep(200);
  await p.ev('document.querySelector(mobile = ' + mobile + ' ? ".sx-act--bar" : ".sx-act--rail").click()'); await p.sleep(600);
  const err = await p.ev('document.querySelector(".sx-status")?.innerText || ""');
  ok(`${w}: rejected run → error status with code`, /not text/.test(err) && /E-DEMO-BAD/.test(err), JSON.stringify(err));
  if (shotDir) await p.shot(`${shotDir}/ctx-demo-err-${w}.png`, false);
  // prefs restored on reopen
  await p.ev('location.hash = "#/"'); await p.sleep(400);
  await p.ev('location.hash = "#/t/word-count"'); await p.sleep(500);
  ok(`${w}: prefs restored on reopen`, (await p.ev('document.querySelector("input[name=level]").value')) === '7');
  ok(`${w}: no console errors`, p.errors.length === 0, JSON.stringify(p.errors));
}
b.close();
process.exit(fails ? 1 : 0);
