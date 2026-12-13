# oxi-ui

The Oxibench workbench. Desktop and web are one Dioxus 0.7 tree over `oxi::Engine`.

Tool lists, option forms, the CLI line, the recipe YAML, probe banners and runs all come from the registry and from `OptionSchema`. This crate does not decode file formats.

## Headless

```
cargo test -p oxi-ui
cargo run -p oxi-ui
```

The default build has no window. `cargo run` prints how to turn the desktop or web feature on. The tests do not need a display.

## Desktop

```
cargo run -p oxi-ui --features desktop
```

`cargo check -p oxi-ui --features desktop` compiles on this machine. That check does not open a window.

`desktop/Info.plist`, `desktop/oxibench.desktop` and `desktop/oxibench-context.reg` are packaging templates (macOS document types, a Linux `.desktop` file, a Windows "Convert to PDF" context-menu fragment). They are not installed into the OS.

Watch folders live in `src/watch.rs`. `prime` records files already in the directory. `poll` runs the saved pipeline on files added since then, one directory level, skipping symlinks and the output directory. While Start watching is on, the desktop window polls every 2 seconds on a background thread. There is no FSEvents or inotify daemon. The watch tab is omitted on `wasm32`.

## Web and the PWA

```
cargo check -p oxi-ui --features web
```

That check compiles on this macOS host. Launching in a browser needs the Dioxus CLI, from this crate:

```
dx serve --platform web
```

On a non-wasm host, `cargo run -p oxi-ui --features web` prints that the wasm target is the one that launches. A `wasm32-unknown-unknown` bundle was not built here.

`public/` holds:

- `manifest.webmanifest` — installable PWA
- `sw.js` and `register-sw.js` — cache same-origin shell, scripts and `.wasm`
- `_headers` — `Cross-Origin-Opener-Policy`, `Cross-Origin-Embedder-Policy`, and the content security policy from the architecture doc
- `icon.svg`

Those files were not loaded in a browser.

## What the tests verify

`cargo test -p oxi-ui` runs 35 library tests:

- probe of real JSON, including BLAKE3, MIME, size, a path, an extension mismatch, and an empty `.bin` that the engine rejects
- intent groups from the live registry (PDF compress / merge / extract / protect; PNG resize and a JPEG target; JSON hides PDF and image tools)
- forms generated from `image.resize` and `crypto.hash`, including range, choice and unknown-option failures
- the CLI line `oxi input.pdf -f "compress:quality=70" out.pdf`, quoting, chained verbs, and recipe YAML that parses back through `Pipeline::from_recipe`
- real runs: JSON to YAML, `data.minify`, `image.resize`, `pdf.compress`
- previews: PNG data URI, text, CSV, XLSX (via the engine), a PDF page rendered to PNG, and a truncated PNG that errors
- landing routes, including `/compress-pdf`, `/json-to-yaml`, `/probe` and `/batch`
- a watch folder over a temp directory: new files are converted, primed files are left alone, a missing directory errors
- a batch of two JSON files plus a mixed-ending text file: per-file status, a failure code, and `W-TEXT-MIXED-ENDINGS`

## Limits

- Tools whose signature is `Kind::Any` (`crypto.hash`, `data.minify`, `text.line-endings`, …) are offered for every probed format.
- A tool whose input is an IR is offered only when that IR is the cheapest one the planner can reach from the file. `image.resize` shows for PNG and not for JSON.
- PDF preview is the first page at 72 DPI through `pdf.render`, then PNG. Inline images stop at 2 MB.
- Signed auto-update and notarization from the architecture doc are not implemented.
