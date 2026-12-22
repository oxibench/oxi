// Native events in the page: files from a second launch, and what Edit > Undo does to text and to an editor.
// The runner starts a second copy with a file while this waits.
// Edit > Copy reaches an editor that only knows the key press. (Needs the user gesture this script starts with.)
let copied = "";
const onCopy = (e) => { copied = e.key; e.preventDefault(); };
addEventListener("keydown", onCopy);
document.execCommand("copy");
removeEventListener("keydown", onCopy);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (cmd, args) => fetch("/__native/" + cmd, { method: "POST", headers: { "x-oxi-args": encodeURIComponent(JSON.stringify(args)) } });
const seen = [];
addEventListener("oxi:native", (e) => seen.push(e.detail));
await post("app.ready", {});
// Tells window-check.sh that this page listens.
await fetch("/__native/file.save-as", { method: "POST", headers: { "x-oxi-args": encodeURIComponent('{"name":"listening"}') }, body: "x" });
for (let i = 0; i < 80 && !seen.some((e) => e.type === "open"); i++) await wait(100);
const open = seen.find((e) => e.type === "open");
const text = open && (await (await post("file.read", { id: open.files[0].id })).text());

// The engine is there, and a slow command does not hold up others.
const t0 = performance.now();
const [info, tools] = await Promise.all([post("app.info", {}).then((r) => r.json()), post("engine.tools", {})]);
const engine = { tools: info.tools.length, ml: info.ml, vision: info.vision, answered: tools.ok, ms: Math.round(performance.now() - t0) };

const box = document.createElement("textarea"); document.body.append(box); box.focus();
document.execCommand("insertText", false, "one ");
__oxiEvent({ type: "menu", id: "undo" });
const undone = box.value;
__oxiEvent({ type: "menu", id: "redo" });
const redone = box.value;
__oxiEvent({ type: "menu", id: "select-all" });
const selected = box.selectionEnd - box.selectionStart;
box.remove();

let key = "";
const on = (e) => { key = e.key + e.metaKey; e.preventDefault(); };
addEventListener("keydown", on);
__oxiEvent({ type: "menu", id: "undo" });
removeEventListener("keydown", on);

let taken = 0;
addEventListener("oxi:native", (e) => { if (e.detail.id === "undo") { taken++; e.preventDefault(); } }, { once: true });
let leaked = false; addEventListener("keydown", () => { leaked = true; }, { once: true });
__oxiEvent({ type: "menu", id: "undo" });

// The window's light or dark follows the page.
const root = document.documentElement;
const dark = () => matchMedia("(prefers-color-scheme: dark)").matches;
const schemes = [];
for (const theme of ["light", "dark"]) {
  localStorage.setItem("oxi-theme", theme);
  root.setAttribute("data-theme-pref", theme); root.setAttribute("data-theme", theme);
  for (let i = 0; i < 20 && dark() !== (theme === "dark"); i++) await wait(100);
  schemes.push(dark());
}

// Leaving the app is refused.
const before = location.href;
location.href = "http://127.0.0.1:9/"; await wait(300);
const popup = window.open("http://127.0.0.1:9/");
const out = { engine, copied, schemes, text, undone, redone, selected, key, taken, leaked, stayed: location.href === before, popup: popup === null };
if (engine.tools < 100 || !engine.answered || copied !== "c" || String(schemes) !== "false,true" || text !== "hi\n" || undone !== "" || redone !== "one " || selected !== 4 || key !== "ztrue" || !taken || leaked || !out.stayed || !out.popup) throw new Error(JSON.stringify(out));
return out;
