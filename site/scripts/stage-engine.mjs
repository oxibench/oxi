#!/usr/bin/env node
// Stage the browser engine (crates/oxi-wasm/dist) into a site's engine/ folder, and stamp the
// service worker with a build id and the list of files to precache.
//
//   node site/scripts/stage-engine.mjs                       # -> site/engine (local testing; names unchanged, nothing stamped)
//   node site/scripts/stage-engine.mjs --out _site/engine    # deploy: hashed names + stamped _site/coi-sw.js
//
// What it does:
//  1. Copies dist/{js,modules,fonts,manifest.json} without the .d.ts files. Every file must stay under
//     Cloudflare's 25 MiB per-file limit, so a module over it (today only `all`, 39 MB) is stored gzipped as
//     `<name>_bg.wasm.gz` and manifest.json points there; site/engine-fetch.js inflates it in the worker.
//     `--drop-all` leaves `all` out instead (PDF to Word then fails in the browser with E-NO-ROUTE).
//  2. With `--out` (or `--hash`), renames every module file to carry a content hash:
//     `modules/oxi_pdf_bg.3fa9c1d2e4.wasm`, `modules/oxi_pdf.7b1e0c55aa.js`; manifest.json points at the new names.
//     _headers serves those names `immutable` for a year, and the service worker keeps them in a cache that
//     survives deploys until the manifest stops naming them. `--no-hash` keeps the plain names.
//  3. Stamps the site (the folder holding the engine, `--site <dir>`, default: the parent of --out) when it has a
//     coi-sw.js and is not the source `site/` folder: BUILD (a hash of every shipped file except the engine
//     binaries, which the manifest covers) and PRECACHE (the shell files the worker caches on install).
//     A deploy that changes any file therefore changes coi-sw.js, which makes browsers install the new worker
//     and show "New version, reload". `--stamp-only` does step 3 alone, on an engine that is already staged.
//
// Deploy (see "Deploy" in site/OVERHAUL.md):
//   mkdir -p _site && cp -r site/. _site/ && rm -rf _site/scripts _site/engine _site/.gitignore _site/*.md
//   node site/scripts/stage-engine.mjs --out _site/engine
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const sourceSite = path.join(repo, 'site');
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : def;
};
const dist = path.resolve(opt('--dist', path.join(repo, 'crates/oxi-wasm/dist')));
const explicitOut = args.includes('--out');
const out = path.resolve(opt('--out', path.join(sourceSite, 'engine')));
const dropAll = args.includes('--drop-all');
const stampOnly = args.includes('--stamp-only');
const hashNames = !args.includes('--no-hash') && (explicitOut || args.includes('--hash'));
const siteDir = path.resolve(opt('--site', path.dirname(out)));
const LIMIT = 25 * 1024 * 1024;

const sha = (buf, n = 10) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, n);

/* ------------------------------------------------------------------ 1 + 2: the engine */
if (!stampOnly) {
  const manifestPath = path.join(dist, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    console.error(`${manifestPath} not found: build the engine first (cd crates/oxi-wasm && npm ci && npm run build)`);
    process.exit(1);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const copyDir = (sub) => {
    const src = path.join(dist, sub);
    const dst = path.join(out, sub);
    fs.mkdirSync(dst, { recursive: true });
    for (const f of fs.readdirSync(src)) {
      if (f.endsWith('.d.ts') || f.endsWith('.wasm')) continue;
      fs.copyFileSync(path.join(src, f), path.join(dst, f));
    }
  };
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
    let wasmBytes = fs.readFileSync(wasmSrc);
    let wasmRel = m.wasm;
    const entry = { ...m };
    if (wasmBytes.length > LIMIT) {
      const gz = zlib.gzipSync(wasmBytes, { level: 9 });
      if (gz.length > LIMIT) {
        console.error(`module ${m.name} is ${gz.length} bytes even gzipped, over 25 MiB: left out`);
        continue;
      }
      console.log(`${m.name}: ${wasmBytes.length} bytes, stored gzipped as ${m.wasm}.gz (${gz.length} bytes)`);
      wasmBytes = gz;
      wasmRel = `${m.wasm}.gz`;
      Object.assign(entry, { gzip_bytes: gz.length, stored: 'gzip' });
    }
    const jsBytes = fs.readFileSync(jsSrc);
    let jsRel = m.js;
    if (hashNames) {
      // modules/oxi_pdf_bg.wasm(.gz) -> modules/oxi_pdf_bg.<hash>.wasm(.gz); modules/oxi_pdf.js -> modules/oxi_pdf.<hash>.js
      wasmRel = wasmRel.replace(/\.wasm(\.gz)?$/, (_, gz) => `.${sha(wasmBytes)}.wasm${gz || ''}`);
      jsRel = jsRel.replace(/\.js$/, `.${sha(jsBytes)}.js`);
    }
    fs.mkdirSync(path.dirname(path.join(out, wasmRel)), { recursive: true });
    fs.writeFileSync(path.join(out, wasmRel), wasmBytes);
    fs.writeFileSync(path.join(out, jsRel), jsBytes);
    kept.push({ ...entry, js: jsRel, wasm: wasmRel });
    total += wasmBytes.length;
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
  console.log(`staged ${kept.length} modules (${(total / 1e6).toFixed(1)} MB of wasm${hashNames ? ', content-hashed names' : ''}) into ${path.relative(process.cwd(), out) || '.'}; largest file ${(biggest / 1e6).toFixed(1)} MB`);
}

/* ------------------------------------------------------------------ 3: stamp the service worker */
const swPath = path.join(siteDir, 'coi-sw.js');
if (siteDir === sourceSite || !fs.existsSync(swPath)) {
  if (stampOnly) console.log(`nothing to stamp: ${siteDir === sourceSite ? 'that is the source site/ folder' : 'no coi-sw.js in ' + siteDir}`);
  process.exit(0);
}

// Never shipped to the browser's cache: the engine binaries (hashed names, kept in their own cache), dev tooling, docs.
const SKIP_DIRS = new Set(['scripts', 'node_modules', '.git']);
const SKIP_FILES = /^(\.DS_Store|_headers|coi-sw\.js|.*\.md|og-card\..*|\.gitignore)$/;
const files = [];
(function walk(dir, rel) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(path.join(dir, e.name), r);
    } else if (!SKIP_FILES.test(e.name)) files.push(r);
  }
})(siteDir, '');

// What the worker caches on install: everything the first screen and every tool page need.
// desktop/* is for the desktop app, which has no worker. Editors (editors/*) are cached the first time they are opened; they still count towards BUILD.
const isEngineBinary = (f) => f.startsWith('engine/modules/') || f.startsWith('engine/fonts/');
const precache = files.filter((f) => !isEngineBinary(f) && (!f.startsWith('editors/') || f === 'editors/loader.js') && !f.startsWith('desktop/') && !/^((?!index\.)[^/]+\.html|privacy\.js|robots\.txt|sitemap\.xml|install\.(sh|ps1))$/.test(f));
// Engine binaries with a hash in their name are covered by the name; plain names (--no-hash) are hashed by content.
const named = (f) => /\.[0-9a-f]{10}\.(?:wasm|wasm\.gz|js)$/.test(f) || /-[0-9a-f]{12,}\.pack$/.test(f);
const h = crypto.createHash('sha256');
for (const f of files) h.update(`${f}\0${isEngineBinary(f) && named(f) ? '' : sha(fs.readFileSync(path.join(siteDir, f)), 16)}\0`);
// The engine binaries are named by content hash; the manifest lists those names, so it is already in `files`.
let sw = fs.readFileSync(swPath, 'utf8');
// The worker's own logic counts too (its stamp lines normalised), so a strategy change also changes the build.
h.update(sw.replace(/const BUILD = "[^"]*";( *\/\*@stamp\*\/)?/, '').replace(/const PRECACHE = (?:null|\[[^\]]*\]);( *\/\*@stamp\*\/)?/, ''));
const build = h.digest('hex').slice(0, 12);
const stamped = sw
  .replace(/const BUILD = "[^"]*";( *\/\*@stamp\*\/)?/, `const BUILD = "${build}"; /*@stamp*/`)
  .replace(/const PRECACHE = (?:null|\[[^\]]*\]);( *\/\*@stamp\*\/)?/, `const PRECACHE = ${JSON.stringify(precache)}; /*@stamp*/`);
if (!stamped.includes(`"${build}"`) || !/const PRECACHE = \[/.test(stamped)) {
  console.error('coi-sw.js has no BUILD / PRECACHE lines to stamp');
  process.exit(1);
}
fs.writeFileSync(swPath, stamped);
console.log(`stamped ${path.relative(process.cwd(), swPath) || swPath}: build ${build}, ${precache.length} files precached, ${files.length - precache.length} more cached on first use`);

/* ------------------------------------------------------------------ 4: cache rule for the hashed modules */
// Cloudflare's _headers matcher ignores a pattern with two `*` (such as /engine/modules/*.*.wasm), which is the only
// way one file can tell hashed from unhashed names. In a deploy every module is hashed, so one rule covers them.
const headersPath = path.join(siteDir, '_headers');
const modDir = path.join(siteDir, 'engine', 'modules');
if (fs.existsSync(headersPath) && fs.existsSync(modDir)) {
  const names = fs.readdirSync(modDir).filter((n) => !n.startsWith('.'));
  const allHashed = names.length > 0 && names.every((n) => /\.[0-9a-f]{10}\.(?:wasm|wasm\.gz|js)$/.test(n));
  const hdr = fs.readFileSync(headersPath, 'utf8');
  const block = /# @engine-modules-begin[\s\S]*?# @engine-modules-end\n/;
  if (allHashed && block.test(hdr)) {
    fs.writeFileSync(headersPath, hdr.replace(block, '# Engine modules: every name here carries a content hash (stage-engine.mjs), so a name never changes its bytes.\n/engine/modules/*\n  Cache-Control: public, max-age=31536000, immutable\n'));
    console.log('_headers: one immutable rule for the hashed engine modules');
  } else if (!allHashed) {
    console.log('_headers: some module names are not hashed; the cache rules are left as they are');
  }
}
