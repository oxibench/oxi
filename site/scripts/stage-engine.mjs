#!/usr/bin/env node
// Copy the built browser engine (crates/oxi-wasm/dist) into a site's engine/ folder.
//
//   node site/scripts/stage-engine.mjs                       # -> site/engine (local testing)
//   node site/scripts/stage-engine.mjs --out _site/engine    # CI (.github/workflows/pages.yml)
//
// Copies dist/{js,modules,fonts,manifest.json} without the .d.ts files. Every file must
// stay under Cloudflare Pages' 25 MiB per-file limit, so a module over it (today only
// `all`, 39 MB) is stored gzipped as `<name>_bg.wasm.gz` and manifest.json points there;
// site/engine-fetch.js inflates it in the worker. `--drop-all` leaves `all` out instead
// (PDF to Word then fails in the browser with E-NO-ROUTE).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const dist = path.resolve(opt('--dist', path.join(repo, 'crates/oxi-wasm/dist')));
const out = path.resolve(opt('--out', path.join(repo, 'site/engine')));
const dropAll = args.includes('--drop-all');
const LIMIT = 25 * 1024 * 1024;

const manifestPath = path.join(dist, 'manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error(`${manifestPath} not found: build the engine first (cd crates/oxi-wasm && npm ci && npm run build)`);
  process.exit(1);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

function copyDir(sub) {
  const src = path.join(dist, sub);
  const dst = path.join(out, sub);
  fs.mkdirSync(dst, { recursive: true });
  for (const f of fs.readdirSync(src)) {
    if (f.endsWith('.d.ts') || f.endsWith('.wasm')) continue;
    fs.copyFileSync(path.join(src, f), path.join(dst, f));
  }
}
copyDir('js');
copyDir('fonts');
fs.mkdirSync(path.join(out, 'modules'), { recursive: true });

const kept = [];
let total = 0;
for (const m of manifest.modules) {
  if (dropAll && m.name === 'all') continue;
  const wasmSrc = path.join(dist, m.wasm);
  const jsSrc = path.join(dist, m.js);
  if (!fs.existsSync(wasmSrc) || !fs.existsSync(jsSrc)) {
    console.error(`skipping module ${m.name}: ${m.wasm} or ${m.js} missing`);
    continue;
  }
  fs.copyFileSync(jsSrc, path.join(out, m.js));
  const size = fs.statSync(wasmSrc).size;
  if (size > LIMIT) {
    const gz = zlib.gzipSync(fs.readFileSync(wasmSrc), { level: 9 });
    if (gz.length > LIMIT) {
      console.error(`module ${m.name} is ${gz.length} bytes even gzipped, over 25 MiB: left out`);
      fs.rmSync(path.join(out, m.js));
      continue;
    }
    const rel = `${m.wasm}.gz`;
    fs.writeFileSync(path.join(out, rel), gz);
    kept.push({ ...m, wasm: rel, gzip_bytes: gz.length, stored: 'gzip' });
    total += gz.length;
    console.log(`${m.name}: ${size} bytes, stored gzipped as ${rel} (${gz.length} bytes)`);
  } else {
    fs.copyFileSync(wasmSrc, path.join(out, m.wasm));
    kept.push(m);
    total += size;
  }
}
fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify({ ...manifest, modules: kept }, null, 2)}\n`);

let biggest = 0;
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else biggest = Math.max(biggest, fs.statSync(p).size);
  }
};
walk(out);
if (biggest > LIMIT) {
  console.error(`a staged file is ${biggest} bytes, over 25 MiB`);
  process.exit(1);
}
console.log(`staged ${kept.length} modules (${(total / 1e6).toFixed(1)} MB of wasm) into ${path.relative(process.cwd(), out) || '.'}; largest file ${(biggest / 1e6).toFixed(1)} MB`);
