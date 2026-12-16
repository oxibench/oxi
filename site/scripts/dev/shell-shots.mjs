// Screenshot matrix for the Simple shell.
// node site/scripts/dev/shell-shots.mjs <outDir> [widths=320,390,768,1024,1440] [themes=dark,light]
// Prints one line per shot with horizontal-overflow info; exits 1 on overflow or console errors.
import { mkdirSync } from 'node:fs';
import { launch } from './shell-cdp.mjs';

const [,, out = 'shots', W = '320,390,768,1024,1440', T = 'dark,light'] = process.argv;
const base = process.env.BASE || 'http://localhost:8101/';
const PAGES = [
  ['home', '#/'],
  ['tools', '#/tools'],
  ['cat-pdf', '#/c/pdf'],
  ['t-wasm-pdf-compress', '#/t/pdf-compress'],
  ['t-file-pdf-merge', '#/t/pdf-merge'],
  ['t-text-word-count', '#/t/word-count'],
  ['t-gen-password', '#/t/password-gen'],
  ['t-image-compress', '#/t/image-compress'],
  ['t-editor-video', '#/t/video-editor'],
];
mkdirSync(out, { recursive: true });
const b = await launch();
let bad = 0;
for (const theme of T.split(',')) {
  for (const w of W.split(',').map(Number)) {
    const mobile = w < 700;
    const p = await b.page({ width: w, height: mobile ? 844 : (w < 1100 ? 1024 : 900), mobile, theme });
    for (const [name, h] of PAGES) {
      await p.go(base + '?mode=simple' + h, name.startsWith('t-editor') ? 2500 : 1200);
      const ov = await p.overflow();
      await p.shot(`${out}/${name}-${w}-${theme}.png`, false);
      const flag = ov && (ov.sw > ov.vw || ov.bad.length) ? " OVERFLOW" : "";
      if (flag) bad++;
      console.log(`${name}-${w}-${theme}${flag}`, flag ? JSON.stringify(ov) : '');
    }
    if (p.errors.length) { bad++; console.log(`errors @${w} ${theme}:`, JSON.stringify(p.errors)); }
  }
}
b.close();
process.exit(bad ? 1 : 0);
