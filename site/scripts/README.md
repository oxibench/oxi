# site/scripts

Local tooling for the website. Not deployed (`.github/workflows/pages.yml` removes this folder from `_site`).

| Script | What it does |
| --- | --- |
| `stage-engine.mjs` | Copies the browser engine from `crates/oxi-wasm/dist` into `site/engine/` (ignored by git), or into `--out <dir>` (CI uses `_site/engine`). Skips `.d.ts` files. A module over Cloudflare's 25 MiB per-file limit (today only `all`, 39 MB) is stored as `*_bg.wasm.gz` and the manifest points there; `site/engine-fetch.js` inflates it in the worker. `--drop-all` leaves `all` out instead (then PDF to Word cannot run in the browser). |
| `serve.mjs` | Serves `site/` on `http://localhost:8090/` with the headers from `site/_headers` (as on Cloudflare Pages), or with `--no-headers` (as on GitHub Pages). |
| `test-engine.mjs` | Headless Chrome test of the engine tools through the Simple-mode UI, in both header modes. Needs `site/engine/`, an `oxi` CLI in `target/cli` or `target/debug` (to make the PDF, DOCX, XLSX and 7z inputs) and Chrome (`CHROME_BIN`, or Chrome for Testing from Playwright's cache). The ML tools run only when the engine has an `ml` module and the model files are in the local model directory (`oxi models download u2netp`, `oxi models download ocrs-en --accept-licence`); otherwise the test only checks their Models panel. `OXI_SHOTS=<dir>` saves a screenshot per tool. |

```sh
cd crates/oxi-wasm && npm ci && npm run build && cd ../..   # build the engine (see crates/oxi-wasm/README.md)
node site/scripts/stage-engine.mjs
node site/scripts/serve.mjs                 # open http://localhost:8090/
node site/scripts/test-engine.mjs           # or --mode headers|plain, --only pdf-compress,age-encrypt
```
