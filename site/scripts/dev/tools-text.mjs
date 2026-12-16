// Runs the text/data/crypto/dev/design/calc tool tests against a local server.
//   cd /Users/foysalplanck/.t3/projects/oxibench && PORT=8124 node site/scripts/serve.mjs &
//   BASE=http://localhost:8124/ node site/scripts/dev/tools-text.mjs [data crypto text dev design calc all perf] [--shots=DIR]
import { launch } from './shell-cdp.mjs';
import { data } from './tools-text-data.mjs';

const base = process.env.BASE || 'http://localhost:8124/';
const args = process.argv.slice(2);
const shots = (args.find((a) => a.startsWith('--shots=')) || '').slice(8) || null;
const wanted = args.filter((a) => !a.startsWith('--'));
const all = { data };
for (const mod of ['crypto', 'text', 'dev', 'design', 'calc', 'all', 'perf']) {
  try { const m = await import(`./tools-text-${mod}.mjs`); all[mod] = m[mod]; } catch (e) { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; }
}
const b = await launch();
let pass = 0, fail = 0;
const T = {
  b, base, shots,
  ok(name, cond, extra = '') {
    if (cond) pass++; else fail++;
    console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${!cond && extra ? `  [${String(extra).slice(0, 260)}]` : ''}`);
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
