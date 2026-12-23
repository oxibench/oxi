# Desktop app

One window with a workbench (Studio, Batch, Watch, Models, a developer panel) in front of the web app (`site/`), whose tools and editors sit behind the last tab, All tools. One code base: the workbench is `site/desktop/`, drawn with the site's own parts. Crate: `crates/oxi-desktop`. It replaces the Studio window of `crates/oxi-ui` (kept in the tree until the owner agrees to delete it).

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
| `app.info` | → `{version, os, tools:[ids], vision, ml}` | shell (tools from native) |
| `app.ready` | page is up; pending opened files follow as events | shell |
| `app.dirty` | `{dirty:bool}`: the window asks before closing | shell |
| `app.close` | close now (the page answered its own question) | shell |
| `app.theme` | `{theme:"light"\|"dark"}`: the window frame follows; the boot script sends it, the page does nothing | shell |
| `app.drag` / `app.zoom` | the header is the title bar: a press on an empty part moves the window, a double click fills the screen | shell |
| `app.external` | `{url}` https only, opens the browser | shell |
| `file.pick` | `{multiple, extensions, folder}` → `[grant]` | shell |
| `file.read` | `{id}` → bytes | shell |
| `file.save-as` | `{name, near?:id}` + bytes → grant or `null` when cancelled | shell |
| `file.save` | `{id, mtime}` + bytes → grant; atomic; `E-DESKTOP-CHANGED` when the file changed on disk since | shell |
| `file.reveal` | `{id}` | shell |
| `file.list` | `{id}` of a folder → `[grant]` | shell |
| `engine.probe` / `engine.explain` / `engine.tools` | as the wasm client's calls | native |
| `engine.run` | `{run, job, files:[{name, bytes}|{id}]}` + the files' bytes joined → result JSON, then outputs joined | native |
| `engine.cancel` / `batch.cancel` | `{run}` | native |
| `batch.start` | `{run, job, files:[id], folder?:id, out:id}` | native |
| `watch.start` / `watch.stop` / `watch.list` | `{folder:id, out:id, job}` | native |
| `models.list` / `models.download` / `models.cancel` / `models.remove` | the `oxi models` store | native |
| `vision.*` | Apple Vision tools (macOS) | native |

Exact arguments, answers and events of the native commands: [below](#native-commands-in-detail-srcnative).

Events (`oxi:native`): `open` `{files:[grant]}`, `drop` `{files:[grant]}`, `menu` `{id}`, `closing`, `engine` `{run, event}`, `progress` `{run, done, total, unit}`, `batch` `{run, file, state, out?, error?}`, `watch` `{id, file, state, error?}`, `model` `{id, state, loaded, total}`.

A change to this table is agreed in this file first.

### Details the page relies on

- **Start**: the app adds `<script src="/__native/boot.js">` as the first thing in `<head>`. It sets `window.OXI_NATIVE = {os, version}`, a plain object the site may add to, before any page script runs. The site never sets it itself. There is no service worker in the app (WKWebView has none for this scheme): skip it when `OXI_NATIVE` exists.
- **Calls** are the same in the window and under `--serve`: `fetch("/__native/" + cmd, {method: "POST", headers: {"x-oxi-args": encodeURIComponent(JSON.stringify(args))}, body})`. The header is always sent, `%7B%7D` when there are no arguments. The page never handles the `--serve` token: open the printed address once and a cookie carries it.
- **Grants**: `mtime` is whole milliseconds since 1970, `size` is bytes, `dir` is true for a folder, `folder` is the name of the folder it is in (or null). The same file keeps its id, also after a restart when a person chose it.
- **`file.save`**: `mtime` is the one from the grant the page holds; `mtime: null` replaces the file without the check (after the person agreed). The answer is a fresh grant with the same id.
- **`drop`** arrives just before the page's own DOM `drop` event, which still happens, so drop zones keep working. Match a dropped `File` to its grant by name and size. Folders come only as grants.
- **`menu` ids**: `new`, `open`, `save`, `save-as`, `export`, `home`, `find`, `theme`, `shortcuts`, `undo`, `redo`, `select-all`. The event can be cancelled: call `preventDefault()` when the page did the job. If nothing takes `undo`, `redo`, `select-all` or `find`, the boot script sends the matching key press to the focused element and then falls back to the browser's own command, so editors need no code for them. A shortcut pressed on the keyboard reaches the page first; the menu acts only when the page did not call `preventDefault()`.
- **`closing`** comes only after `app.dirty {dirty:true}`. The page asks, then calls `app.close` or does nothing.
- **Codes**: `E-DESKTOP-NO-GRANT` (404), `E-DESKTOP-CMD` (404, unknown command), `E-DESKTOP-ARGS` (400), `E-DESKTOP-CHANGED` (409), `E-DESKTOP-GONE` (404, the file was moved or deleted), `E-DESKTOP-READ-ONLY` (400).

### `--serve` for tests

`cargo run -p oxi-desktop -- --serve 8200 --root site [--data <dir>] [--files <dir>] [file ...]` prints the address with its token. There are no dialogs: `file.pick` answers with the files of `--files` that match the asked extensions (the first one unless `multiple`; the folder itself for `folder`), `file.save-as` writes `<files>/saved/<name>`, and without `--files` both answer as cancelled. Files named at the end arrive as an `open` event after `app.ready`. `app.external` and `file.reveal` only print. Events come over `GET /__native/events`, which the boot script listens to. Without `--data` a new temporary folder is used.

## Native commands in detail (`src/native`)

Written for the page's client. `args` is the JSON of `x-oxi-args`; every answer is JSON unless it says otherwise. A **file** is `{"name": "a.pdf", "bytes": 1234}` (the next 1234 bytes of the body) or `{"id": "<grant>"}` (read from disk, body untouched), mixed freely, in job order. The sizes must add up to the body exactly, or `E-DESKTOP-BODY`. `module` in answers is always `"native"`.

A **job** is the job JSON the wasm client takes. It cannot name paths: `inputs`, `output`, `in_place` and the `model_dir` option are refused (`E-DESKTOP-JOB`). A big job may travel in the body: leave `job` out, send `job_bytes: n` and put its n bytes of JSON first.

An error is `{code, message, hint, exit_code}` with the engine's codes and exit codes, so it fits `OxiWasmError`. As on the web, a file that fails does not reject `engine.run`: it is in `summary.failures`.

| cmd | args | answer |
| --- | --- | --- |
| `engine.tools` | none | `{module, tools}`, tools as `client.tools("all")` |
| `engine.probe` | `{file}` | `{module, report}` (the page keeps its own `data`) |
| `engine.explain` | `{job, files}` | `{module, lines}` |
| `engine.run` | `{run, job, files}` | bytes, see below |
| `engine.cancel` | `{run}` | `{cancelled}`: whether it was running. Works for batch runs too |
| `batch.start` | `{run, job, files:[id] or folder:id, out:id}` | at once: `{files:[name, …]}`; the work follows as `batch` events |
| `batch.cancel` | `{run}` | same as `engine.cancel` |
| `watch.start` | `{folder:id, out:id, job}` | the watch: `{id, folder:grant, out:grant, job, kept, error}` |
| `watch.list` | none | `{watches:[watch]}` |
| `watch.stop` | `{id}` | `{stopped}`; also forgets it |
| `models.list` | `{verify?}` | `{dir, models:[{id, version, summary, licence, notice, bytes, runnable, state, files:[{path, bytes, state}]}]}`. `state`: `installed`, `missing`, `partial`, `invalid`, and for a model `downloading`. `verify:true` hashes the files (slow); otherwise only sizes are checked, and the tool checks the hash when it runs. `notice` is null, or the licence text to show before a download |
| `models.download` | `{id, accept?}` | `{}` at once, then `model` events. With a `notice`, `accept:true` is needed, else `E-MODELS-LICENCE` |
| `models.cancel` | `{id}` | `{cancelled}` |
| `models.remove` | `{id}` | `{removed}` (files deleted) |
| `vision.<verb>` | `{run, files, opts?, format?}` | as `engine.run` with the one step `apple.<verb>`: `ocr`, `ocr-pdf`, `ocr-doc`, `remove-bg`, `barcode`, `deskew`. `E-DESKTOP-NO-VISION` off macOS |

**`engine.run` answer.** `x-oxi-meta` is `{"json": n}`: the body starts with n bytes of UTF-8 JSON, then the outputs' bytes joined in order. (OCR text can be megabytes, too long for a header.) The JSON is `{module, summary, exit_code, outputs:[{name, input, format, size}], events:[…]}`: the wasm client's `RunResult`, with each output's `data` being the next `size` bytes. `events` holds every engine event of the run except `progress`, in order (`started`, `warning`, `output`, `error`, `finished`).

**Run ids** are strings the page makes with `crypto.randomUUID()`: one id, one run, also across reloads. A second run with a live id is `E-DESKTOP-RUN-BUSY`. A cancel that overtakes its run still stops it.

**Events** (`oxi:native`), all with `type`:

- `engine` `{run, event}`: each engine event as `onEvent` gets it on the web (`{schema_version, event, …}`), live. `progress` is held to 20 a second. Events and the answer travel separately, so an event can come after the answer: count the non-progress events already delivered, deliver the rest from `events`, then ignore the run.
- `progress` `{run, done, total, unit}`: the same progress in short. Use one of the two.
- `batch` `{run, file, name, state, …}`: `file` is the index into `files`. `running`; `progress` with `done, total, unit`; `done` with `out:[grant]` and `warnings:[{code, message}]`; `failed` with `error:{code, message, hint, exit_code}`; `cancelled`. The last one has no `file`: `{run, state:"finished", done, failed, cancelled}`.
- `watch` `{id, file, state, …}`: `file` is a name; `running`, `done` with `out`, `failed` with `error`. With `file:null`: the folder itself went missing (`failed`) or came back (`done`).
- `model` `{id, state, loaded, total}`: `downloading`, `installed`, `cancelled`, `failed` with `error`.

**Rules.**

- Batch and watch write into `out` and never replace a file: `a.png` becomes `a-2.png`. A folder is read one level deep, without links and hidden files. A tool that joins files (merge) runs once per file here; use `engine.run` to join. Inspect tools (OCR, transcribe) save their report as `<name>-<verb>.json`, and subtitles as `.srt` or `.vtt`.
- A watch leaves the files already there alone, waits until a new file has stopped changing, and runs again when a file is replaced. `out` may be inside the folder but not the folder itself or above it (`E-DESKTOP-WATCH-OUT`). Watches are saved in `watch.json` in the data folder and go on after a restart, with the files that came meanwhile. A watch whose job sets a password is never written to disk: it has `kept: false` and ends when the app closes; the page says so.
- Limits are the engine's defaults, except that there is no time limit: a person can cancel. A job can still set `timeout` (ms).
- AI jobs find the models of `oxi models` by themselves; a missing one is `E-ML-MODEL-MISSING`, as on the web.

**For the shell**: call `native::start(&host)` once when the app starts (watch folders go on) and `native::stop(&host)` before it exits (cancels runs, deletes half downloads).

## What WKWebView gives the page

Measured 2026-12-22 on macOS 27.2 with `crates/oxi-desktop/scripts/window-check.sh`, which runs `tests/window/*.js` in the real window. `oxi-desktop --self-test <script.js>` (debug builds) runs one script as the body of an async function, prints `{"ok": …}` or `{"error": …}` and ends with 0 or 1. The window stays behind the others, takes no focus and answers dialogs from `--files`.

- Works on `oxi://app/`: secure context, `crossOriginIsolated`, IndexedDB and localStorage across runs, OPFS, `navigator.locks`, module workers, streaming wasm, WebCodecs (H.264 encoding included), WebGPU present, range requests (206), aborting a fetch, the site's own CSP.
- **A `Blob` or `File` as a fetch body arrives empty, without an error.** The boot script wraps `fetch` for `/__native/` and sends the bytes as an ArrayBuffer with their size in `x-oxi-length`. The app refuses a body that does not match, and refuses an empty `file.save` or `file.save-as` without that header, with `E-DESKTOP-BODY`. A worker has no boot script: it must send an ArrayBuffer and set `x-oxi-length` itself.
- ArrayBuffer bodies and answers of 120 MB arrive whole, in about 0.3 s each way.
- `SharedArrayBuffer` is missing although the page is isolated, so cancelling a wasm run restarts the worker, as on GitHub Pages.
- `confirm()` answers false at once and shows nothing. `<a download>` clicks, new windows and navigation away are refused; https links open in the browser.
- `navigator.storage.persist()` answers false.
- A window that is fully covered or hidden gets no animation frames. The self-test replaces `requestAnimationFrame` with a timer.
- Quitting from the Dock or by logging out does not ask about unsaved work (tao has no hook for it). The editors' own autosave covers that.

## The page's side (`site/desktop/`)

`site/boot.js` loads these files only when `window.OXI_NATIVE` exists; the website never requests them, and `stage-engine.mjs` keeps them out of its offline worker.

- `native.js`: the bridge client, grants for every opened `File`, the native dialogs behind file inputs and downloads, menu events, unsaved work, the engine and model store behind `OXI_WASM_BRIDGE`, Apple Vision tools, and the words (the app says "Save…" where the site says "Download").
- `chain.js`: the one chain of steps every station shares: a hand-picked set of tools and formats for each kind of file, their controls, and the same chain as a job, a command line and a recipe. A tool that needs a file after one that hands on pixels gets an encoder in between.
- `studio.js`: the title bar tabs, the tool list, the developer panel (⌘J: command, recipe, job, plan, log, file) and Studio (`#/studio`). Files up to 12 MB run as a setting changes; AI, video and encryption wait for the button. Steps are kept per kind of file.
- `batch.js`: Batch and Watch (`#/batch`, `#/watch`). `models.js`: Models (`#/models`). `native.css`: their styles, and what the app hides.
- The app opens on the station used last. Files opened with the app go to Studio. ⌘1 to ⌘5 change station, ⌘↩ runs, ⌘S saves, `\` switches between original and result, the arrow keys turn pages and change files. ⌘+, ⌘− and ⌘0 zoom in Studio, as do a pinch, ⌘ with the wheel and a double-click (`editors/zoom.js` drives them); 100% is one pixel of the file on one pixel of the screen.
- **Saving in the editors** (`site/editors/frame.js`, `doc.file` of each editor): ⌘S writes back only when nothing in the file is lost. Otherwise it saves a new file and says why in one sentence. `lossOf` in `native.js` and `fileLoss` in each editor hold the rules. The video editor saves projects (`.oxivideo`).
- **Test**: `node site/scripts/qa-all.mjs --only desktop-page`, with `target/debug/oxi-desktop` built.
