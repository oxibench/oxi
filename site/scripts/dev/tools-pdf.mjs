// Runs every PDF tool test against a local server.
//   cd /Users/foysalplanck/.t3/projects/oxibench && PORT=8122 node site/scripts/serve.mjs &
//   node site/scripts/dev/tools-pdf.mjs [merge split rotate watermark numbers text extract images fromtext] [--shots=DIR]
import { launch } from './shell-cdp.mjs';
import * as organize from './tools-pdf-organize.mjs';
import * as make from './tools-pdf-make.mjs';

const base = process.env.BASE || 'http://localhost:8122/';
const args = process.argv.slice(2);
const shots = (args.find((a) => a.startsWith('--shots=')) || '').slice(8) || null;
const wanted = args.filter((a) => !a.startsWith('--'));
const all = { merge: organize.merge, split: organize.split, rotate: organize.rotate, watermark: make.watermark, numbers: make.numbers, text: make.extractText, extract: make.extractImages, images: make.images, fromtext: make.fromText };
const b = await launch();
let pass = 0, fail = 0;
const T = {
  b, base, shots,
  ok(name, cond, extra = '') {
    if (cond) pass++; else fail++;
    console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${!cond && extra ? `  [${extra}]` : ''}`);
  },
};
for (const [k, fn] of Object.entries(all)) {
  if (wanted.length && !wanted.includes(k)) continue;
  console.log(`\n# ${k}`);
  try { await fn(T); } catch (e) { fail++; console.log(`FAIL ${k}: exception ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`); }
}
console.log(`\n${pass}/${pass + fail} checks passed`);
b.close();
process.exit(fail ? 1 : 0);
