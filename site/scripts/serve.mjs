#!/usr/bin/env node
// Serve site/ locally, the way the hosts serve it.
//
//   node site/scripts/serve.mjs                 # with the headers from site/_headers (Cloudflare Pages)
//   node site/scripts/serve.mjs --no-headers    # no COOP/COEP/CSP (GitHub Pages)
//   PORT=8090 node site/scripts/serve.mjs
//
// Run `node site/scripts/stage-engine.mjs` first so site/engine/ exists. Local testing only.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT ?? 8090);
const withHeaders = !process.argv.includes('--no-headers');
const log = Boolean(process.env.OXI_SERVE_LOG);

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.gz': 'application/gzip',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.sh': 'text/plain; charset=utf-8', '.ps1': 'text/plain; charset=utf-8',
};

// A small reader for the Cloudflare _headers format: "path pattern" lines, then indented "Name: value".
function readHeaders() {
  const rules = [];
  let cur = null;
  for (const line of fs.readFileSync(path.join(root, '_headers'), 'utf8').split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      cur = { re: new RegExp(`^${line.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`), headers: {} };
      rules.push(cur);
    } else if (cur) {
      const i = line.indexOf(':');
      cur.headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
  }
  return rules;
}
const rules = withHeaders ? readHeaders() : [];

http
  .createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (log) console.log(`GET ${url.pathname}`);
    let file = path.normalize(path.join(root, decodeURIComponent(url.pathname)));
    if (file.endsWith(path.sep)) file = path.join(file, 'index.html');
    const headers = {};
    for (const r of rules) if (r.re.test(url.pathname)) Object.assign(headers, r.headers);
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { ...headers, 'Content-Type': 'text/plain' }).end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream', ...headers });
    fs.createReadStream(file).pipe(res);
  })
  .listen(port, () => console.log(`http://localhost:${port}/ (${withHeaders ? 'headers from site/_headers' : 'no headers, like GitHub Pages'})`));
