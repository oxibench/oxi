#!/usr/bin/env node
// Build @oxibench/wasm: one .wasm per family module, the TypeScript client and
// worker, the manifest and the demo site, all into crates/oxi-wasm/dist/.
//
//   node scripts/build.mjs                    every module
//   node scripts/build.mjs --modules core,pdf only these
//   node scripts/build.mjs --js-only          TypeScript and demo only
//   node scripts/build.mjs --omit all         every module but `all` (whose
//                                             .wasm is over the 25 MiB per-file
//                                             limit of Cloudflare Pages); see
//                                             also scripts/pages.mjs
//   node scripts/build.mjs --embedded-fonts --out dist-embedded --modules office
//                                             fonts compiled in (for comparisons)
//
// Modules are built with `external-fonts`: the font pack is not compiled in
// but written once to dist/fonts/fonts-<hash>.pack (with the font licences),
// listed in manifest.json, and fetched by the worker only for jobs that need it.
//
// Needs: cargo with the wasm32-unknown-unknown target, wasm-bindgen (same
// version as the crate's wasm-bindgen), and optionally wasm-opt (binaryen).
// Each module is `cargo build --profile wasm --no-default-features --features <name>`,
// then wasm-bindgen --target web, then wasm-opt -Oz, then measured gzipped.

import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const crateDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(crateDir, '../..');
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dist = path.resolve(crateDir, opt('--out') ?? 'dist');
const embeddedFonts = args.includes('--embedded-fonts');
const fontsSrc = path.join(root, 'crates', 'oxi-render', 'assets', 'fonts');
const FONT_LICENSES = ['LICENSES.md', 'Liberation-LICENSE.txt', 'Carlito-OFL.txt', 'Caladea-OFL.txt'];
const modulesDir = path.join(dist, 'modules');

const MB = 1_000_000;
const BUDGET = { core: 2 * MB }; // every other module: 3 MB gzipped (architecture.md, "Budgets")
const ALL_MODULES = ['core', 'image', 'image-avif', 'image-svg', 'image-trace', 'pdf', 'pdf-render', 'office', 'office-pdf', 'pdf-office', 'slides', 'sheet', 'archive', 'font', 'audio', 'video', 'ml', 'all'];
// Largest .wasm a static host takes per file: Cloudflare Pages allows 25 MiB,
// with 1 MiB kept as headroom. The summary flags modules over it.
const MAX_FILE_BYTES = 24 * 1024 * 1024;
// Modules that add one heavy codec or tool set to a family's base module. The
// worker picks them only when no base module covers the job (manifest
// `secondary: true`), so PNG to JPEG loads `image`, not the smaller
// `image-trace` that also happens to cover it.
// `ml` too: it carries PDF rendering, audio and image codecs for its own jobs,
// but a PDF to PNG or MP3 to WAV job belongs in the smaller family module.
// `pdf-office` too: plain PDF or office jobs belong in `pdf` or `office`.
// `office-pdf` too (10 MB, Typst): it also renders PDF pages, and as a base module it would beat the
// 2.5 MB `pdf-render` for PDF thumbnails. Among secondary modules the smallest that covers the job wins.
const SECONDARY = new Set(['image-avif', 'image-svg', 'image-trace', 'pdf-render', 'pdf-office', 'office-pdf', 'ml']);
// Modules built with `-C target-feature=+simd128`.
const SIMD = new Set(['ml']);
const WASM_FEATURES = [
  '--enable-simd', // some dependencies use simd128 (UTF-8 validation, Adler-32)
  '--enable-bulk-memory',
  '--enable-nontrapping-float-to-int',
  '--enable-sign-ext',
  '--enable-mutable-globals',
  '--enable-reference-types',
  '--enable-multivalue',
];

const jsOnly = args.includes('--js-only');
const omit = (opt('--omit') ?? '').split(',').filter(Boolean);
const wanted = (opt('--modules') ?? ALL_MODULES.join(',')).split(',').filter((m) => m && !omit.includes(m));
for (const m of [...wanted, ...omit]) {
  if (!ALL_MODULES.includes(m)) {
    console.error(`unknown module ${m}; known: ${ALL_MODULES.join(', ')}`);
    process.exit(2);
  }
}

const env = { ...process.env, PATH: `${process.env.HOME}/.cargo/bin:${process.env.PATH}` };
const has = (cmd) => spawnSync(cmd, ['--version'], { env, stdio: 'ignore' }).status === 0;

function freeBytes() {
  const s = fs.statfsSync(root);
  return s.bavail * s.bsize;
}

function buildJs() {
  const tsc = path.join(crateDir, 'node_modules', '.bin', 'tsc');
  if (!fs.existsSync(tsc)) {
    console.error('TypeScript is missing: run `npm install` in crates/oxi-wasm (local devDependency).');
    process.exit(1);
  }
  execFileSync(tsc, ['-p', path.join(crateDir, 'js', 'tsconfig.json')], { stdio: 'inherit', env });
  for (const f of ["index.html", "theme.js", "app.js", "demo.css", "_headers"]) {
    fs.copyFileSync(path.join(crateDir, 'demo', f), path.join(dist, f));
  }
  console.log('js: dist/js, demo: dist/index.html');
}

function buildModule(name) {
  const cargo = spawnSync(
    'cargo',
    [
      'build', '-p', 'oxi-wasm', '--target', 'wasm32-unknown-unknown', '--profile', 'wasm',
      // Keep the `target_features` section for wasm-bindgen; wasm-opt strips the rest.
      '--config', 'profile.wasm.strip=false',
      '--no-default-features', '--features', embeddedFonts ? name : `${name},external-fonts`,
      // JSON messages on stdout carry oxi-render's OUT_DIR (the font pack).
      '--message-format', 'json-render-diagnostics',
    ],
    // `ml` turns on wasm SIMD: rten's matrix kernels exist only with
    // simd128 (several times faster inference). Every browser since 2023
    // (Safari 16.4) has it; the other modules stay without it.
    { cwd: root, env: SIMD.has(name) ? { ...env, RUSTFLAGS: `${env.RUSTFLAGS ?? ''} -C target-feature=+simd128`.trim() } : env, encoding: 'utf8', maxBuffer: 64 * MB },
  );
  if (cargo.status !== 0) {
    const errors = cargo.stderr.split('\n').filter((l) => /^error|^\s+-->|could not compile/.test(l));
    return { error: errors.slice(0, 12).join('\n') || cargo.stderr.slice(-2000) };
  }
  let fontPack = null;
  for (const line of cargo.stdout.split('\n')) {
    if (!line.includes('build-script-executed') || !line.includes('oxi-render')) continue;
    const msg = JSON.parse(line);
    if (msg.reason === 'build-script-executed' && /[/#]oxi-render[#@]/.test(msg.package_id)) {
      fontPack = path.join(msg.out_dir, 'fonts.pack.br');
    }
  }
  const raw = path.join(root, 'target', 'wasm32-unknown-unknown', 'wasm', 'oxi_wasm.wasm');
  const out = `oxi_${name.replace(/-/g, '_')}`;
  execFileSync('wasm-bindgen', [raw, '--out-dir', modulesDir, '--target', 'web', '--out-name', out], { env, stdio: 'inherit' });
  const wasm = path.join(modulesDir, `${out}_bg.wasm`);
  const before = fs.statSync(wasm).size;
  let optimized = false;
  if (has('wasm-opt')) {
    execFileSync('wasm-opt', ['-Oz', '--strip-debug', '--strip-producers', ...WASM_FEATURES, wasm, '-o', wasm], { env, stdio: 'inherit' });
    optimized = true;
  }
  const bytes = fs.readFileSync(wasm);
  const gzip = zlib.gzipSync(bytes, { level: 9 }).length;
  return { js: `modules/${out}.js`, wasm: `modules/${out}_bg.wasm`, bytes: bytes.length, before, gzip, optimized, fontPack };
}

/**
 * Copy the font pack (identical for every module: build.rs packs the same
 * files) to fonts/fonts-<sha256 prefix>.pack with the font licences beside it.
 * The name carries no `.br`: servers must not treat it as Content-Encoding.
 */
function writeFonts(packPath) {
  const bytes = fs.readFileSync(packPath);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const dir = path.join(dist, 'fonts');
  fs.mkdirSync(dir, { recursive: true });
  const file = `fonts-${sha256.slice(0, 16)}.pack`;
  for (const f of fs.readdirSync(dir)) {
    if (/^fonts-[0-9a-f]+\.pack$/.test(f) && f !== file) fs.rmSync(path.join(dir, f));
  }
  fs.writeFileSync(path.join(dir, file), bytes);
  for (const f of FONT_LICENSES) fs.copyFileSync(path.join(fontsSrc, f), path.join(dir, f));
  return {
    file: `fonts/${file}`,
    bytes: bytes.length,
    sha256,
    licenses: FONT_LICENSES.map((f) => `fonts/${f}`),
  };
}

async function inspect(name, built) {
  const glue = await import(pathToFileURL(path.join(dist, built.js)).href + `?t=${Date.now()}`);
  glue.initSync({ module: fs.readFileSync(path.join(dist, built.wasm)) });
  const engine = new glue.Engine();
  const info = engine.info();
  engine.free();
  if (info.module !== name) throw new Error(`module ${name} reports itself as ${info.module}`);
  return info;
}

const fmt = (n) => (n / MB).toFixed(2).padStart(6) + ' MB';

async function main() {
  fs.mkdirSync(modulesDir, { recursive: true });
  buildJs();
  if (jsOnly) return;
  if (!has('wasm-bindgen')) {
    console.error('wasm-bindgen is missing: cargo install wasm-bindgen-cli --version 0.2.130');
    process.exit(1);
  }
  const manifestPath = path.join(dist, 'manifest.json');
  const previous = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : { modules: [] };
  const modules = new Map(previous.modules.map((m) => [m.name, m]));
  const failed = new Map(Object.entries(previous.failed ?? {}));
  let formats = previous.formats ?? {};
  let version = previous.version ?? '0.0.0';
  let fonts = embeddedFonts ? null : previous.fonts ?? null;

  for (const name of wanted) {
    const free = freeBytes();
    if (free < 2_000_000_000) {
      console.error(`stopping: only ${(free / 1e9).toFixed(1)} GB free (need 2 GB, see CLAUDE.md)`);
      break;
    }
    console.log(`\n== ${name}`);
    const t0 = Date.now();
    const built = buildModule(name);
    if (built.error && /failed to load manifest|failed to select a version|failed to parse manifest/.test(built.error)) {
      // Not this module's fault: the workspace itself does not resolve.
      console.error(`stopping: the workspace does not resolve right now:\n${built.error}`);
      break;
    }
    if (built.error) {
      console.log(`FAILED\n${built.error}`);
      failed.set(name, built.error);
      modules.delete(name);
      continue;
    }
    const info = await inspect(name, built);
    failed.delete(name);
    if (!embeddedFonts && info.fonts?.external && built.fontPack && fs.existsSync(built.fontPack)) {
      fonts = writeFonts(built.fontPack);
    }
    formats = info.formats;
    version = info.version;
    modules.set(name, {
      name,
      js: built.js,
      wasm: built.wasm,
      bytes: built.bytes,
      gzip_bytes: built.gzip,
      budget_gzip_bytes: BUDGET[name] ?? 3 * MB,
      secondary: SECONDARY.has(name),
      // Has the ML tools and an in-memory model store (`installModel`).
      ml: Boolean(info.ml),
      optimized: built.optimized,
      families: info.families,
      // {external, used}: built without the font pack / has code that needs it.
      fonts: info.fonts,
      tools: info.tools,
      reads: info.reads,
      writes: info.writes,
      // Plain conversions the planner finds: {from: [to, "~lossy-to", ...]}.
      routes: info.routes ?? {},
    });
    console.log(`${name}: ${fmt(built.before)} -> ${fmt(built.bytes)} -> ${fmt(built.gzip)} gzipped (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  }

  for (const name of omit) {
    // Left out of this dist: drop it from the manifest and delete its files.
    const m = modules.get(name);
    modules.delete(name);
    failed.delete(name);
    for (const f of m ? [m.js, m.wasm, m.js.replace(/\.js$/, '.d.ts'), m.wasm + '.d.ts'] : []) {
      fs.rmSync(path.join(dist, f), { force: true });
    }
    console.log(`${name}: omitted`);
  }
  const ordered = ALL_MODULES.filter((m) => modules.has(m)).map((m) => modules.get(m));
  const manifest = { protocol_version: 1, version, formats, modules: ordered };
  if (fonts && ordered.some((m) => m.fonts?.external && m.fonts?.used)) manifest.fonts = fonts;
  if (failed.size) manifest.failed = Object.fromEntries(failed);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  console.log('\nmodule    families                                      wasm-opt     gzip   budget  verdict');
  for (const m of ordered) {
    const fam = m.families.filter((f) => f !== 'detect').join(',');
    const ok = m.gzip_bytes <= m.budget_gzip_bytes;
    const fits = m.bytes <= MAX_FILE_BYTES;
    console.log(
      `${m.name.padEnd(9)} ${fam.padEnd(45)} ${fmt(m.bytes)} ${fmt(m.gzip_bytes)} ${fmt(m.budget_gzip_bytes)}  ${ok ? 'within' : 'OVER'}${fits ? '' : `, over the ${MAX_FILE_BYTES / 1048576} MiB per-file limit of static hosts (scripts/pages.mjs leaves it out)`}`,
    );
  }
  if (manifest.fonts) {
    const gz = zlib.gzipSync(fs.readFileSync(path.join(dist, manifest.fonts.file)), { level: 9 }).length;
    console.log(`${'fonts'.padEnd(9)} ${'font pack, fetched on demand'.padEnd(45)} ${fmt(manifest.fonts.bytes)} ${fmt(gz)}`);
  }
  for (const [name, err] of failed) console.log(`${name.padEnd(9)} build failed: ${err.split('\n')[0]}`);
  console.log(`\nmanifest: ${path.relative(process.cwd(), manifestPath)}`);
}

await main();
