# site/scripts

Local tooling for the website. Not deployed (`.github/workflows/pages.yml` removes this folder from `_site`).

| Script | What it does |
| --- | --- |
| `stage-engine.mjs` | Copies the browser engine from `crates/oxi-wasm/dist` into `site/engine/` (ignored by git), or into `--out <dir>` (CI uses `_site/engine`). Skips `.d.ts` files. A module over Cloudflare's 25 MiB per-file limit (today only `all`, 39 MB) is stored as `*_bg.wasm.gz` and the manifest points there; `site/engine-fetch.js` inflates it in the worker. `--drop-all` leaves `all` out instead (then PDF to Word cannot run in the browser). With `--out` (or `--hash`) every module gets a content-hashed name (`oxi_pdf_bg.3fa9c1d2e4.wasm`) that `_headers` serves `immutable`; `--no-hash` keeps plain names. When the target site is not the source `site/` it also stamps that site's `coi-sw.js` with a build id and the shell precache list, so each deploy shows "New version, reload" once (`--site <dir>` picks the site, default the parent of `--out`; `--stamp-only` restamps an already staged engine). `--dist <dir>` reads another engine build. |
| `pages.mjs` | Writes one HTML file per tool, category and common conversion into a staged site, with `404.html` and `sitemap.xml`. Reads `site/simple-catalog.js` and `pages-text.txt`; stops when a tool has no text. `server/deploy.sh` runs it: see `docs/seo.md`. |
| `dev/seo-check.mjs` | Stages the site and checks every page: a page for every tool, titles, descriptions, links, sitemap, 404, structured data, and that each address opens its tool. `--part text,open,work,convert,app,offline,nojs`. |
| `qa-all.mjs` | Runs every browser suite (shell, editors, tools, converter, engine, HEIC decoding, `qa-sweep`, offline and performance checks) one after another and prints a pass/fail table. `--list` names the suites, `--only a,b` / `--skip a,b` pick them, `--verbose` streams their output. Logs go to a temp folder named at the start. |
| `qa-sweep.mjs` | Opens all 151 tools at 1440, 1024, 768, 390 and 320 px in light and dark and checks layout (frame, overflow, clipped text), WCAG AA contrast, touch targets, control names and console errors; runs "Try a sample" on every file tool; follows every deep link; and walks the main flows (home drop → convert → Use in…, favourites, recent, palette, keyboard-only use). `--only`, `--skip <phase>`, `--configs`, `--sheets <dir>` for contact sheets. Uses `qa-audit.js` in the page and `qa-cdp.mjs` to drive Chrome. |
| `serve.mjs` | Serves `site/` on `http://localhost:8090/` with the headers from `site/_headers` (as on Cloudflare Pages), or with `--no-headers` (as on GitHub Pages). |
| `test-engine.mjs` | Headless Chrome test of the engine tools through the Simple-mode UI, in both header modes. Needs `site/engine/`, an `oxi` CLI in `target/cli` or `target/debug` (to make the PDF, DOCX, XLSX and 7z inputs) and Chrome (`CHROME_BIN`, or Chrome for Testing from Playwright's cache). The ML tools run only when the engine has an `ml` module and the model files are in the local model directory (`oxi models download u2netp`, `oxi models download ocrs-en --accept-licence`); otherwise the test only checks their Models panel. `OXI_SHOTS=<dir>` saves a screenshot per tool. |
| `dev/heic-check.mjs` | HEIC photos through `editors/heic-decode.js` in headless Chrome: a 4032 × 3024 photo in 48 tiles and a colour-bar image, both made by macOS `sips` (Apple's encoder) and compared with Apple's own decode; rotation (irot), mirror (imir), crop (clap) and broken files. macOS only (exits 2 without `sips`). |

```sh
cd crates/oxi-wasm && npm ci && npm run build && cd ../..   # build the engine (see crates/oxi-wasm/README.md)
node site/scripts/stage-engine.mjs
node site/scripts/serve.mjs                 # open http://localhost:8090/
node site/scripts/test-engine.mjs           # or --mode headers|plain, --only pdf-compress,age-encrypt
```
