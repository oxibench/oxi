// Editor mode: the mount fills the viewport under the nav, nothing renders below it,
// ctx.close / Esc returns to the previous page.
// node site/scripts/dev/shell-editor.mjs [shotDir]
import { launch } from './shell-cdp.mjs';
const base = process.env.BASE || 'http://localhost:8101/';
const shotDir = process.argv[2];
const b = await launch();
let fails = 0;
const ok = (n, c, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' ' + x : ''}`); if (!c) fails++; };
for (const [w, h, mobile] of [[1440, 900, false], [1024, 768, false], [390, 844, true]]) {
  const p = await b.page({ width: w, height: h, mobile });
  for (const ed of ['video-editor', 'audio-editor', 'pdf-editor']) {
    await p.go(base + '?mode=simple#/tools', 900);
    await p.ev(`location.hash = "#/t/${ed}"`); await p.sleep(2500);
    const m = await p.ev(`(() => {
      const mt = document.querySelector(".sx-editor-mount"); if (!mt) return null;
      const r = mt.getBoundingClientRect();
      const nav = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--nav-h")) || 0;
      const below = [...document.body.querySelectorAll("*")].filter((e) => {
        if (mt.contains(e) || e.contains(mt)) return false;
        const s = getComputedStyle(e); if (s.display === "none" || s.visibility === "hidden" || s.position === "fixed") return false;
        const b = e.getBoundingClientRect(); return b.height > 0 && b.width > 0 && b.top >= r.bottom - 1 + window.scrollY - window.scrollY && b.top < r.bottom + 2000;
      }).map((e) => e.tagName.toLowerCase() + "." + String(e.className).split(" ")[0] + "@" + Math.round(e.getBoundingClientRect().top)).slice(0, 6);
      return { top: Math.round(r.top), height: Math.round(r.height), want: innerHeight - nav, scrollH: document.documentElement.scrollHeight, vh: innerHeight, below, kids: mt.children.length };
    })()`);
    ok(`${ed} @${w}: mount fills viewport`, m && Math.abs(m.height - m.want) <= 1 && Math.abs(m.top - (m.vh - m.want)) <= 1, JSON.stringify(m));
    ok(`${ed} @${w}: page does not scroll past it`, m && m.scrollH <= m.vh + 1 && m.below.length === 0, JSON.stringify(m && { scrollH: m.scrollH, below: m.below }));
    ok(`${ed} @${w}: editor mounted`, m && m.kids > 0);
    if (shotDir) await p.shot(`${shotDir}/editor-${ed}-${w}.png`, false);
    // A [data-view] inside the editor is the editor's business, not a shell link.
    await p.ev(`(() => { const x = document.createElement("button"); x.dataset.view = "all"; x.id = "edv"; document.querySelector(".sx-editor-mount").append(x); x.click(); x.remove(); })()`); await p.sleep(300);
    ok(`${ed} @${w}: editor [data-view] click stays`, (await p.ev('location.hash')) === `#/t/${ed}`);
    // ctx.close returns to the page we came from
    await p.ev(`window.OXI_SHELL.close()`); await p.sleep(700);
    ok(`${ed} @${w}: ctx.close → previous page`, (await p.ev('location.hash')) === '#/tools', await p.ev('location.hash'));
  }
  // Deep link, no history: close falls back to home
  await p.go('about:blank', 200);
  await p.go(base + '?mode=simple#/t/video-editor', 2500);
  await p.ev(`window.OXI_SHELL.close()`); await p.sleep(700);
  ok(`deep-linked editor @${w}: close → home`, (await p.ev('location.hash')) === '#/');
  const errs = p.errors.filter((e) => !/editors\/image/.test(e));
  ok(`@${w}: no console errors`, errs.length === 0, JSON.stringify(errs));
}
b.close();
process.exit(fails ? 1 : 0);
