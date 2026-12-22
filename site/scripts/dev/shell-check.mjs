// Behaviour checks for the Simple shell: routing, history, palette, drop/paste, toasts, shortcuts.
// node site/scripts/dev/shell-check.mjs   (server on BASE, default http://localhost:8101/)
import { launch } from './shell-cdp.mjs';
const base = process.env.BASE || 'http://localhost:8101/';
const b = await launch();
const p = await b.page({ width: 1280, height: 860 });
let fails = 0;
const ok = (name, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' ' + extra : ''}`); if (!cond) fails++; };
const hash = () => p.ev('location.hash');
const title = () => p.ev('document.querySelector("#sx-tool:not([hidden]) h1, #sx-list:not([hidden]) #sx-list-title")?.textContent || (document.querySelector("#sx-home:not([hidden])") ? "HOME" : "")');

// Deep link
await p.go(base + '?mode=simple#/t/pdf-merge', 1500);
for (let i = 0; i < 100 && !(await title()).includes('Merge'); i++) await p.sleep(100); // a busy computer needs longer
ok('deep link renders tool', (await title()).includes('Merge'), await title());
ok('?mode kept', (await p.ev('location.search')) === '?mode=simple');

// In-app navigation + back/forward
await p.ev('document.querySelector(".sx-th__crumbs a[href=\'#/c/pdf\'], a[href=\'#/c/pdf\']").click()'); await p.sleep(600);
ok('crumb → category', (await hash()) === '#/c/pdf', await hash());
await p.ev('location.hash = "#/tools"'); await p.sleep(600);
ok('hash nav → all tools', (await title()).startsWith('All'), await title());
await p.ev('history.back()'); await p.sleep(700);
ok('back → category', (await hash()) === '#/c/pdf' && (await title()) === 'PDF', `${await hash()} ${await title()}`);
await p.ev('history.back()'); await p.sleep(700);
ok('back → tool', (await title()).includes('Merge'), await title());
await p.ev('history.forward()'); await p.sleep(700);
ok('forward → category', (await hash()) === '#/c/pdf');
await p.go(base + '?mode=simple#/t/nope-nope', 1200);
ok('unknown tool with no close match → all tools', (await hash()) === '#/tools');
await p.go(base + '?mode=simple#/t/pdf-compres', 1200);
ok('mistyped tool link → search for its words, closest tool first', (await hash()) === '#/search/pdf%20compres' && (await p.ev('document.querySelector("#sx-grid .sx-card__main")?.dataset.tool')) === 'pdf-compress');
await p.go(base + '?mode=simple#/search/compress', 1200);
ok('search route lists results', (await p.ev('document.querySelectorAll("#sx-grid .sx-card").length')) > 2);

// Palette
await p.go(base + '?mode=simple#/', 1200);
await p.key('k', { meta: true, code: 75 }); await p.sleep(300);
ok('⌘K opens palette', await p.ev('!!document.querySelector(".sx-pal[open]")'));
await p.type('pdf to word'); await p.sleep(300);
const first = await p.ev('document.querySelector("#sx-pal-list [aria-selected=true]")?.textContent || ""');
ok('palette top hit', /PDF to Word/i.test(first), JSON.stringify(first.slice(0, 60)));
ok('palette highlights match', await p.ev('!!document.querySelector("#sx-pal-list mark")'));
await p.key('Enter', { code: 13, text: '\r' }); await p.sleep(800);
ok('Enter opens tool', (await hash()) === '#/t/pdf-to-docx' || /PDF to Word/.test(await title()), await hash());
ok('palette closed', !(await p.ev('!!document.querySelector(".sx-pal[open]")')));
await p.key('Escape', { code: 27 }); await p.sleep(700);
ok('Esc goes back', (await hash()) === '#/', await hash());
await p.key('/', { code: 191, text: '/' }); await p.sleep(300);
ok('/ opens palette', await p.ev('!!document.querySelector(".sx-pal[open]")'));
await p.key('Escape', { code: 27 }); await p.sleep(300);
ok('Esc closes palette', !(await p.ev('!!document.querySelector(".sx-pal[open]")')));

// Shortcuts overlay and g-sequences
await p.key('?', { code: 191, shift: true, text: '?' }); await p.sleep(300);
ok('? opens shortcuts', await p.ev('!!document.querySelector("dialog[open].sx-keys, dialog[open] .sx-keys, dialog[open]")'));
await p.key('Escape', { code: 27 }); await p.sleep(300);
await p.key('g', { code: 71, text: 'g' }); await p.key('a', { code: 65, text: 'a' }); await p.sleep(700);
ok('g a → all tools', (await hash()) === '#/tools', await hash());
await p.key('g', { code: 71, text: 'g' }); await p.key('h', { code: 72, text: 'h' }); await p.sleep(700);
ok('g h → home', (await hash()) === '#/', await hash());

// Drag overlay + drop on home → file card
const dropJs = (target, file = 'new File([JSON.stringify({a:1,b:[1,2]})], "data.json", { type: "application/json" })') => `(() => {
  const dt = new DataTransfer();
  dt.items.add(${file});
  const t = ${target};
  t.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }));
  t.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
  const shown = !document.querySelector(".sx-dropov").hidden;
  t.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  return shown;
})()`;
ok('drag shows overlay', await p.ev(dropJs('document.querySelector(".sx-hero h1") || document.body')));
await p.sleep(1200);
ok('drop on home → file card', await p.ev('!!document.querySelector("#sx-result:not([hidden]) .sx-actions .sx-action")'));
ok('file card format', /JSON/i.test(await p.ev('document.querySelector("#sx-result .sx-result__head .fmt")?.textContent || ""')));

// Drop on a tool page outside its zone → the tool's own file box receives it
await p.go(base + '?mode=simple#/t/pdf-merge', 1500);
await p.ev(dropJs('document.querySelector(".sx-th") || document.body', 'new File(["%PDF-1.4\\n%%EOF"], "a.pdf", { type: "application/pdf" })')); await p.sleep(1000);
const added = await p.ev('[...document.querySelectorAll(".sx-toast")].map(t=>t.textContent).join("|")');
ok('drop anywhere on tool page reaches tool', /a\.pdf added/.test(added), JSON.stringify(added.slice(0, 80)));
// A file the tool cannot take goes to the home flow with an explanation
await p.go(base + '?mode=simple#/t/word-count', 1500);
await p.ev(dropJs('document.querySelector(".sx-th") || document.body')); await p.sleep(1200);
ok('unsuitable drop → home file card', (await hash()) === '#/' || await p.ev('!!document.querySelector("#sx-result:not([hidden]) .sx-result__head")'), await hash());

// Paste text on home → file card
await p.go(base + '?mode=simple#/', 1200);
await p.ev(`(() => { const dt = new DataTransfer(); dt.setData("text/plain", "a,b\\n1,2\\n3,4"); document.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt })); })()`);
await p.sleep(1200);
ok('paste text on home → file card', await p.ev('!!document.querySelector("#sx-result:not([hidden]) .sx-result__head")'));

// Toasts: favourite with undo
await p.go(base + '?mode=simple#/t/word-count', 1500);
await p.ev('localStorage.removeItem("oxi-favs")');
await p.key('f', { code: 70, text: 'f' }); await p.sleep(400);
ok('f favourites + toast', await p.ev('!!document.querySelector(".sx-toast") && JSON.parse(localStorage.getItem("oxi-favs")||"[]").includes("word-count")'));
await p.ev('[...document.querySelectorAll(".sx-toast button")].find(b=>/undo/i.test(b.textContent))?.click()'); await p.sleep(300);
ok('toast Undo works', await p.ev('!JSON.parse(localStorage.getItem("oxi-favs")||"[]").includes("word-count")'));

// Share copies link (clipboard may be denied headless; toast must appear either way)
await p.ev('[...document.querySelectorAll(".sx-th button")].find(b=>/share/i.test(b.textContent))?.click()'); await p.sleep(500);
ok('Share shows toast', await p.ev('[...document.querySelectorAll(".sx-toast")].some(t=>/link|copy|share/i.test(t.textContent))'));

// Mode switch keeps Advanced working
await p.go(base + '?mode=advanced', 1500);
ok('advanced renders', await p.ev('!!document.querySelector(".bench, #advanced, [data-mode-view=advanced]") && document.documentElement.dataset.mode !== "simple"'));

ok('no console errors', p.errors.length === 0, JSON.stringify(p.errors));
b.close();
process.exit(fails ? 1 : 0);
