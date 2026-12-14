#!/usr/bin/env node
// Copy dist/ for a static host with a per-file size limit (Cloudflare Pages:
// 25 MiB per file). Every module whose .wasm is over the limit (today only
// `all`) is left out of the copy and of its manifest.json; dist/ itself is
// not changed. Module selection works without `all`: every job that one
// family module covers picks that module (see js/src/select.ts).
//
//   node scripts/pages.mjs --out ../../site/public/wasm
//   node scripts/pages.mjs --out <dir> --max-mib 24 --from dist
//
// Prints each module kept or dropped with its size.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const crateDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const from = path.resolve(crateDir, opt('--from') ?? 'dist');
const outArg = opt('--out');
if (!outArg) {
  console.error('usage: node scripts/pages.mjs --out <dir> [--max-mib 24] [--from dist]');
  process.exit(2);
}
const out = path.resolve(process.cwd(), outArg);
const maxBytes = Number(opt('--max-mib') ?? 24) * 1024 * 1024;
if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
  console.error('--max-mib must be a positive number');
  process.exit(2);
}
if (out === from || out.startsWith(from + path.sep)) {
  console.error('--out must not be inside the source directory');
  process.exit(2);
}

const manifest = JSON.parse(fs.readFileSync(path.join(from, 'manifest.json'), 'utf8'));
const kept = [];
const skip = new Set();
for (const m of manifest.modules) {
  const size = fs.statSync(path.join(from, m.wasm)).size;
  const mib = (size / 1048576).toFixed(2);
  if (size > maxBytes) {
    console.log(`drop ${m.name.padEnd(12)} ${mib} MiB (over ${maxBytes / 1048576} MiB)`);
    for (const f of [m.js, m.wasm, m.js.replace(/\.js$/, '.d.ts'), `${m.wasm}.d.ts`]) skip.add(path.join(from, f));
  } else {
    console.log(`keep ${m.name.padEnd(12)} ${mib} MiB`);
    kept.push(m);
  }
}

fs.mkdirSync(out, { recursive: true });
fs.cpSync(from, out, {
  recursive: true,
  filter: (src) => !skip.has(src) && path.basename(src) !== 'manifest.json',
});
// Files of dropped modules left over from an earlier copy.
for (const f of skip) fs.rmSync(path.join(out, path.relative(from, f)), { force: true });
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ ...manifest, modules: kept }, null, 2) + '\n');
console.log(`\n${kept.length} modules copied to ${out}`);
