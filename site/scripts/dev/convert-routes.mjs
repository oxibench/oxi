#!/usr/bin/env node
// Compute each engine module's route table natively (no .wasm build) and write
// it into the manifests, so the converter can list targets before the next
// full `npm run build` bakes the same table in.
//
//   node site/scripts/dev/convert-routes.mjs              # every module in site/engine/manifest.json
//   node site/scripts/dev/convert-routes.mjs --modules image,pdf
//   node site/scripts/dev/convert-routes.mjs --dry        # print, write nothing
//
// Runs `cargo run -p oxi-wasm --example module_info --no-default-features
// --features <module>` per module (native build of the same registry the module
// carries) and sets `routes` on that module in crates/oxi-wasm/dist/manifest.json
// and site/engine/manifest.json.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const dry = args.includes('--dry');
const files = [path.join(repo, 'crates/oxi-wasm/dist/manifest.json'), path.join(repo, 'site/engine/manifest.json')].filter((f) => fs.existsSync(f));
const site = JSON.parse(fs.readFileSync(path.join(repo, 'site/engine/manifest.json'), 'utf8'));
const wanted = (opt('--modules') ?? site.modules.map((m) => m.name).join(',')).split(',').filter(Boolean);
const env = { ...process.env, PATH: `${process.env.HOME}/.cargo/bin:${process.env.PATH}` };

const routes = {};
for (const name of wanted) {
  process.stdout.write(`${name}: `);
  const r = spawnSync('cargo', ['run', '-q', '-p', 'oxi-wasm', '--example', 'module_info', '--no-default-features', '--features', name], { cwd: repo, env, encoding: 'utf8', maxBuffer: 64e6 });
  if (r.status !== 0) { console.log(`FAILED\n${r.stderr.slice(-1500)}`); continue; }
  const info = JSON.parse(r.stdout.trim().split('\n').pop());
  routes[name] = info.routes;
  const n = Object.values(info.routes).reduce((a, l) => a + l.length, 0);
  console.log(`${Object.keys(info.routes).length} sources, ${n} routes`);
}
if (dry) { console.log(JSON.stringify(routes, null, 1)); process.exit(0); }
for (const f of files) {
  const m = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const mod of m.modules) if (routes[mod.name]) mod.routes = routes[mod.name];
  fs.writeFileSync(f, JSON.stringify(m, null, 2) + '\n');
  console.log(`wrote ${path.relative(repo, f)}`);
}
