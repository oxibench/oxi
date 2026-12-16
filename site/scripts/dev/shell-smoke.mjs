// Quick look: node site/scripts/dev/shell-smoke.mjs <outDir> <width> <theme> <hash...>
import { launch } from './shell-cdp.mjs';
const [,, out, W = '1440', theme = 'dark', ...hashes] = process.argv;
const base = process.env.BASE || 'http://localhost:8101/';
const b = await launch();
const w = Number(W); const mobile = w < 700;
const p = await b.page({ width: w, height: mobile ? 844 : 900, mobile, theme });
for (const h of hashes.length ? hashes : ['#/']) {
  await p.go(base + '?mode=simple' + h, 1500);
  const ov = await p.overflow();
  const name = (h.replace(/[^a-z0-9]+/gi, '_') || 'home') + `-${w}-${theme}`;
  await p.shot(`${out}/${name}.png`);
  console.log(name, JSON.stringify(ov));
}
console.log('errors', JSON.stringify(p.errors));
b.close(); process.exit(0);
