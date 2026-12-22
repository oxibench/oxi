# Desktop app

One window that shows the web app (`site/`) and gives it native powers. No second interface: every screen is the site's. Crate: `crates/oxi-desktop`. It replaces the Studio window of `crates/oxi-ui` (kept in the tree until the owner agrees to delete it).

## Shape

```
 page (site/ + site/desktop/*)  --fetch POST oxi://app/__native/<cmd>-->  crates/oxi-desktop (wry + tao)
        ^                                                                    |- shell/   window, menu, assets, files, dialogs
        `------------- CustomEvent "oxi:native" {type, ...} -----------------'- native/  engine jobs, batch, watch, vision, models
```

- **Assets**: `oxi://app/<path>` serves the staged site (`site/` + hashed engine, as `stage-engine.mjs --out` makes it) with the headers of `site/_headers`. Not a local web server: a fixed origin keeps IndexedDB (saved documents) between runs, and nothing else on the machine can reach the bridge.
- **`oxi-desktop --serve <port> [--root <dir>]`** (debug builds only) serves the same handler over http on 127.0.0.1, so Playwright WebKit can drive the real bridge without a window. A random token printed at start is needed by every bridge call.
- The site must stay a normal website: everything native sits behind `window.OXI_NATIVE`, which only exists in the app.

## Bridge contract (`crates/oxi-desktop/src/bridge.rs`)

`POST /__native/<cmd>`; request header `x-oxi-args` is percent-encoded JSON, the body is raw bytes (or empty). The answer is JSON (`application/json`) or raw bytes with `x-oxi-meta` (percent-encoded JSON). An error is status 4xx/5xx with `{code, message, hint}`.

The page never sends a path it made up. Files are **grants**: `{id, name, size, mtime, dir}` where `id` is random and stands for a path the person chose (dialog, drop, Finder, recent). A command with an unknown id answers `E-DESKTOP-NO-GRANT`. Remembered grants live in the app's data folder.

| cmd | args → answer | owner |
| --- | --- | --- |
| `app.info` | → `{version, os, tools:[ids], vision, ml, token}` | shell (tools from native) |
| `app.ready` | page is up; pending opened files follow as events | shell |
| `app.dirty` | `{dirty:bool}`: the window asks before closing | shell |
| `app.close` | close now (the page answered its own question) | shell |
| `app.external` | `{url}` https only, opens the browser | shell |
| `file.pick` | `{multiple, extensions, folder}` → `[grant]` | shell |
| `file.read` | `{id}` → bytes | shell |
| `file.save-as` | `{name, near?:id}` + bytes → grant or `null` when cancelled | shell |
| `file.save` | `{id, mtime}` + bytes → grant; atomic; `E-DESKTOP-CHANGED` when the file changed on disk since | shell |
| `file.reveal` | `{id}` | shell |
| `file.list` | `{id}` of a folder → `[grant]` | shell |
| `engine.probe` / `engine.explain` / `engine.tools` | as the wasm client's calls | native |
| `engine.run` | `{run, job, files:[{name, bytes}|{id}]}` + the files' bytes joined → outputs joined, sizes in meta | native |
| `engine.cancel` | `{run}` | native |
| `batch.start` | `{run, job, files:[id], folder?:id, out:id}` | native |
| `watch.start` / `watch.stop` / `watch.list` | `{folder:id, out:id, job}` | native |
| `models.list` / `models.download` / `models.cancel` / `models.remove` | the `oxi models` store | native |
| `vision.*` | Apple Vision tools (macOS) | native |

Events (`oxi:native`): `open` `{files:[grant]}`, `drop` `{files:[grant]}`, `menu` `{id}`, `closing`, `progress` `{run, done, total, unit}`, `batch` `{run, file, state, out?, error?}`, `watch` `{id, file, state, error?}`, `model` `{id, state, loaded, total}`.

A change to this table is agreed in this file first.
