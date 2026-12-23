<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/wordmark-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/wordmark-light.svg">
    <img alt="Oxibench" src="docs/assets/wordmark-dark.svg" width="320">
  </picture>

  <h3>One pure-Rust engine for every file format.</h3>
  <p>
    Read, convert, optimize, inspect, OCR, and encrypt PDFs, images, Office documents, spreadsheets, slides, archives, fonts, and data — <strong>100% locally</strong> with zero uploads, zero ads, and zero cloud dependencies.
  </p>

  <p>
    <a href="LICENSE-MIT"><img alt="License: MIT OR Apache-2.0" src="https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-e8622b?style=flat-square"></a>
    <img alt="Pure Rust" src="https://img.shields.io/badge/rust-forbid(unsafe__code)-1c1f24?style=flat-square&logo=rust">
    <img alt="CLI Binary Size" src="https://img.shields.io/badge/CLI%20binary-~30%20MiB-1c1f24?style=flat-square">
    <img alt="Cold Start" src="https://img.shields.io/badge/cold%20start-4.6%20ms-198754?style=flat-square">
    <img alt="Registered Tools" src="https://img.shields.io/badge/tools-220%20total%20(112%20user--facing,%20macOS)-1c1f24?style=flat-square">
    <a href="CHANGELOG.md"><img alt="Version 0.1.0" src="https://img.shields.io/badge/version-0.1.0-1c1f24?style=flat-square"></a>
  </p>

  <p>
    <a href="#quick-start">Quick Start</a> ·
    <a href="#desktop-app">Desktop App</a> ·
    <a href="#web-workbench">Web Workbench</a> ·
    <a href="#benchmarks">Benchmarks</a> ·
    <a href="#native-macos-apple-vision--heic">Apple Vision</a> ·
    <a href="#compact-mcp-server-for-ai-agents">MCP Server</a> ·
    <a href="#language-bindings">Bindings</a>
  </p>
</div>

---

## Why Oxibench?

Most file workflows glue together Ghostscript, ImageMagick, Pandoc, LibreOffice, `jq`, `zip`, and sketchy "free online converter" websites that upload your private files to unknown servers.

**Oxibench replaces the whole stack with one memory-safe Rust engine** compiled into every shell you need:

- **One CLI binary (`oxi`, about 30 MiB stripped)** — cold starts in **4.6 ms** (measured, see [Benchmarks](#benchmarks)), and the default macOS build registers 220 tools in 12 families (15 with `--features full`) covering PDF, Typst layout, images, SVG vector IR, DOCX/ODT/RTF/EPUB/HTML/Markdown, PPTX/ODP, XLSX/ODS/CSV/TSV, ZIP/TAR/GZ/BZ2/XZ/ZSTD/7z, JSON/YAML/TOML/XML/NDJSON, TTF/OTF/WOFF/WOFF2, `age` encryption, BLAKE3/SHA, and native macOS Apple Vision + ImageIO HEIC.
- **Native Desktop App (`oxi-ui` / `Oxibench.app`)** — Graphite & Oxide Copper workbench with Studio, Batch, and Watch modes, Dark & Light themes, GPU micro-animations, subtle Web Audio tactile sounds, and a live `</> CLI` recipe drawer.
- **Zero-Upload Web Workbench (`site/`)** — normie-friendly **Simple mode (default)** with a universal "Drop anything" box, `⌘K` search, and 120+ instant browser + WebAssembly tools, plus a one-click **Advanced mode** toggle for CLI pipelines, `--explain` route planning, SDKs, and MCP.
- **Polyglot Bindings & Compact AI MCP Server** — Python (`oxibench`), Node (`@oxibench/oxi`), C11 (`liboxi` / `oxi.h`), lazy-loaded WebAssembly (`@oxibench/wasm`), and a 5-tool MCP server (`4.7 KB` vs `166 KB` full catalog — **97.2% smaller** context footprint).

---

## Desktop App

Built in Rust with Dioxus (`crates/oxi-ui`) in our signature **Graphite & Oxide Copper** design system — featuring real multi-file pipelines, 144 DPI PDF page previews, live before/after byte savings, `prefers-reduced-motion`-safe animations, procedural Web Audio feedback with a persistent mute toggle, and keyboard shortcuts (`←`/`→` pages, `⌘/Ctrl+Enter` export, `Esc` cancel).

<p align="center">
  <img src="docs/assets/app-studio-dark.png" alt="Oxibench Desktop Studio — Dark Mode PDF to Vector SVG" width="100%">
</p>
<p align="center"><sub><strong>Studio Dark Mode:</strong> Lossless <code>pdf → &lt;vector&gt; → svg</code> conversion with live size savings (<code>-66%</code>), Save As / Reveal in Finder, and the collapsible equivalent CLI drawer.</sub></p>

<p align="center">
  <img src="docs/assets/app-image-light.png" alt="Oxibench Desktop Studio — Light Mode Multi-File HEIC & Apple Vision Lift Subject" width="100%">
</p>
<p align="center"><sub><strong>Studio Light Mode:</strong> Widened 200 px multi-file rail, hardware-accelerated HEIC decode, and on-device macOS Apple Vision <em>Lift Subject</em> background removal.</sub></p>

### Launch or Package as `Oxibench.app`

```sh
# Run the native desktop workbench directly
cargo run -p oxi-ui --features desktop

# Package an ad-hoc-signed macOS .app bundle with Retina .icns icon
./packaging/macos/bundle.sh
open dist/Oxibench.app
```

---

## Web Workbench

The static web app in [`site/`](site/) deploys straight to GitHub Pages (`.github/workflows/pages.yml`) with **zero external requests, zero ads, and zero tracking**:

- **Simple Mode (Default):** Left category sidebar, `⌘K` instant search, Recent & Favorites, a universal **"Drop anything"** dropzone (`Choose file`, `Paste ⌘V`, or `Try sample`), and **144 working local tools** across 12 categories (PDF, Images, Documents, Data & Sheets, Archives, Audio & Video, Privacy & AES-256-GCM Encryption, Text, Developer Encoders, Design & WCAG Color, QR Code Generator, and AI, OCR & Vision).
- **Advanced Mode (One-Click Toggle):** Live CLI & YAML pipeline builder, interactive `--explain` Format Route Explorer, measured benchmarks, Desktop App interactive preview, MCP token comparison, and SDK install tabs.

<p align="center">
  <img src="docs/assets/website-simple.png" alt="Oxibench Web Workbench — Simple Mode with 144 Local Tools and Universal Dropzone" width="100%">
</p>
<p align="center"><sub><strong>Web Workbench (Simple Mode — Default):</strong> Zero-ad, zero-upload local tool library with 144 tools across 12 categories, instant ⌘K search, and universal auto-detecting dropzone.</sub></p>

<p align="center">
  <img src="docs/assets/website-advanced.png" alt="Oxibench Web Workbench — Advanced Developer Mode" width="100%">
</p>
<p align="center"><sub><strong>Web Workbench (Advanced Mode — One-Click Toggle):</strong> Developer view with measured benchmarks, live CLI route explainer, Desktop Studio preview, MCP breakdown, and SDK install tabs.</sub></p>

Run locally with any static file server (for example `python3 -m http.server -d site 8080`).

---

## Benchmarks

Measured on Apple Silicon (`arm64-apple-macosx`) using [`bench/compare.py`](bench/compare.py) with the stripped `--profile cli` binary (`target/cli/oxi`, **30.1 MiB** at the time, 3-run median). These are one machine's numbers from that run; rerun `python3 bench/compare.py` to reproduce them:

| Operation | Oxibench (`oxi`) | Peak RSS | Reference Tool | Result |
| :--- | ---: | ---: | :--- | :--- |
| **Cold start (`--version`)** | **4.6 ms** | — | — | Instant shell startup |
| **PDF merge (2 files)** | **16.9 ms** | **16.1 MiB** | Ghostscript (`157.7 ms`, `32.1 MiB`) | **89% faster · 2.0× less RAM** |
| **Markdown → HTML** | **14.6 ms** | **14.2 MiB** | Pandoc (`30.1 ms`, `43.6 MiB`) | **51% faster · 3.1× less RAM** |
| **BLAKE3 file hash** | **7.8 ms** | **14.5 MiB** | `shasum` SHA-256 (`12.2 ms`) | Hardware-friendly pure Rust |
| **JSON → YAML** | **13.9 ms** | **14.2 MiB** | — | Full structured round-trip |
| **CSV → JSON** | **13.9 ms** | **14.5 MiB** | — | Type-inferred table IR |
| **PDF extract text** | **13.9 ms** | **16.4 MiB** | — | Native `lopdf` / `hayro` |
| **ZIP create / extract** | **13.9 / 13.8 ms** | **15.0 MiB** | — | Zip-slip & ratio jailed |
| **DOCX → PDF (Typst)** | **46.8 ms** | **34.2 MiB** | LibreOffice (`~1,400 ms`) | Built-in Typst + Brotli-11 fonts |

### Binary & WebAssembly Footprint

Solid Brotli-11 packing of all 20 bundled fonts (`7.43 MB → 2.21 MiB`, -68.7%), `brotli` / `miniz_oxide` deduplication, removal of unused Typst asset fonts (`-25 MiB`), and `[profile.cli] opt-level = "z"` cut the standalone CLI in half — from **61.5 MiB → 30.1 MiB (-51%)** — with lazy font inflation so non-rendering commands (`probe`, `--version`, `json`, `csv`, `crypto`, `archive`) never decompress fonts at all.

Split `@oxibench/wasm` browser modules load on demand per family, at roughly `core` **1.6 MB**, `sheet` **1.8 MB**, `archive` **1.9 MB**, `font` **2.1 MB**, `video` **2.5 MB** and `audio` **2.6 MB** gzipped; the per-module table with the measurement date is in [`crates/oxi-wasm/README.md`](crates/oxi-wasm/README.md).

---

## Quick Start

### Install / Build the CLI

```sh
# Build the size-optimised CLI from source (Rust toolchain pinned in rust-toolchain.toml)
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --profile cli -p oxi-cli
# Output: target/cli/oxi

# Or install a GitHub Release archive with SHA-256 verification (no sudo)
./install.sh --prefix "$HOME/.local"
```

### Everyday CLI Examples

```sh
# Universal conversions (shortest lossless route chosen automatically)
oxi notes.json notes.yaml
oxi report.pdf out.svg                        # lossless vector SVG (first page)
oxi pdf to-svg report.pdf -o pages/           # every page: page-001.svg, page-002.svg, ...
oxi logo.svg logo.pdf                         # SVG -> PDF via <vector> IR (never rasterized)
oxi report.pdf report.docx                    # rich PDF -> DOCX (text, tables, colors, images)
oxi contract.docx contract.pdf                # DOCX -> PDF via embedded Typst

# Inspect, plan, and pipeline
oxi probe scan.pdf --json                     # magic bytes, BLAKE3 hash, security flags
oxi logo.svg logo.pdf --explain -n            # preview planner route without writing
oxi notes.json -f "format:indent=2" out.json  # filter pipeline
oxi pdf merge a.pdf b.pdf -o combined.pdf
oxi pdf compress scan.pdf --quality 70 -o small.pdf
oxi pdf ocr scan.pdf -o searchable.pdf        # uses Apple Vision OCR automatically on macOS

# Strip hidden metadata across every family
oxi in.pdf out.pdf --strip-metadata           # works even on same-format rewrites
oxi office strip contract.docx -o clean.docx
oxi slides strip deck.pptx -o clean.pptx
oxi sheet strip book.xlsx -o clean.xlsx
oxi archive strip bundle.zip -o clean.zip

# Discover tools and flags
oxi tools --family pdf
oxi help pdf.compress
```

> **Smart safety guard:** An image is not a document. Running `oxi scan.png scan.docx` refuses to silently drop pixels into a blank document: it exits 3 with `E-NO-ROUTE` and a hint that OCR is needed. On macOS, `oxi apple ocr-doc scan.png -o scan.docx` does that OCR on-device.

Inputs accept file paths, globs (`'*.pdf'`), `-` for stdin, or `@list.txt`. Flags include `-y` (overwrite), `-n` (dry run), `--explain` (print route), `--deterministic` (byte-identical output), `--strip-metadata`, `--timeout`, and `--json` (NDJSON event stream). Exit codes: `0` ok, `1` internal, `2` usage, `3` unsupported, `4` corrupt, `5` limit, `6` password, `7` batch partial failure, `130` cancelled.

---

## Native macOS Apple Vision & HEIC

On macOS, `oxi-cli`, `oxi-ui`, `oxi-mcp`, `oxi-py`, `oxi-node`, and `oxi-capi` automatically enable `oxi-apple` — calling Apple's on-device Vision Neural Engine and ImageIO hardware codecs with **zero model downloads and zero network traffic**:

```sh
oxi apple ocr scan.png                        # text + normalized bounding boxes (JSON)
oxi apple ocr-pdf scan.pdf -o searchable.pdf  # invisible selectable text layer (also via `oxi pdf ocr`)
oxi apple ocr-doc scan.pdf -o scan.docx       # scanned image/PDF -> editable DOCX, Markdown, HTML
oxi apple remove-bg photo.jpg -o cutout.png   # Vision Lift Subject (macOS 14+)
oxi apple deskew photo.jpg -o flat.png        # perspective-corrected document scan
oxi apple barcode label.png                   # QR codes and barcodes
oxi photo.heic photo.jpg                      # hardware ImageIO HEIC decode (EXIF-oriented)
oxi photo.png photo.heic                      # hardware ImageIO HEIC encode
```

On non-macOS targets, `oxi-apple` compiles cleanly as a stub returning `E-APPLE-PLATFORM`. For Linux/Windows HEIC decode and RAR extraction, opt-in codecs are available via `--features heic,rar` (kept opt-in to keep the default build patent-clean and `#![forbid(unsafe_code)]`).

---

## Compact MCP Server for AI Agents

Expose Oxibench's full toolset (`112` user-facing tools plus 6 built-ins, `118` tools in full MCP mode on the default macOS build) to Claude, Cursor, Windsurf, or any MCP client without bloating the model's context window:

```sh
oxi mcp --allow-dir ./workspace               # compact default: 5 tools (4,718 B — 97.2% smaller)
oxi mcp --allow-dir ./workspace --mode full   # full catalog (119 tools, 167,743 B)
oxi mcp --allow-dir ./workspace --mode full --families pdf,image
```

Compact mode registers just **5 tools** (`oxi_probe`, `oxi_convert`, `oxi_search_tools`, `oxi_run_tool`, `oxi_explain`) so agents can search schemas on demand and invoke any format tool safely inside `--allow-dir` (symlinks, `..` traversal, and paths outside the jail are refused before the engine opens them, and file bytes are never echoed into JSON-RPC replies).

---

## Language Bindings

| Target | Crate / Package | Highlights |
| :--- | :--- | :--- |
| **Rust** | `oxi` | Direct `Engine`, `Registry`, `Pipeline`, streaming `Reporter`, `CancelToken` |
| **Python** | `oxibench` (`crates/oxi-py`) | CPython 3.9+, `convert()`, `probe()`, `explain()`, `has_tool()`, `Pipeline`, macOS `apple` |
| **Node.js** | `@oxibench/oxi` (`crates/oxi-node`) | Native N-API async worker thread, `AbortSignal`, ESM + CJS, TypeScript defs, macOS `apple` |
| **C / C++** | `oxi-capi` (`include/oxi.h`) | C11 ABI v1 (`-Wall -Wextra -Werror -pedantic`), tested with zero-leak C consumer |
| **WebAssembly** | `@oxibench/wasm` (`crates/oxi-wasm`) | Split family `.wasm` modules, Web Worker + OPFS + `SharedArrayBuffer` cancel |
| **Desktop / Web UI** | `oxi-ui` (`crates/oxi-ui`) | Dioxus workbench + `packaging/macos/bundle.sh` |
| **AI Agents** | `oxi mcp` / `oxi-mcp` | JSON-RPC 2.0 over stdio, compact 5-tool default, `--allow-dir` sandbox |

<details>
<summary><strong>Python, Node.js, and C11 quick examples</strong></summary>

```python
import oxi

oxi.convert("report.pdf", "report.svg", strip_metadata=True)
plan = oxi.explain("logo.svg", "logo.pdf")
res = oxi.Pipeline(b'{"b": 2, "a": 1}', name="data.json").step("data.format", indent=2).run()
```

```js
import { convert, probe, explain, hasTool } from "@oxibench/oxi";

await convert("report.pdf", "report.svg", { stripMetadata: true, timeoutMs: 10_000 });
const info = await probe("report.pdf");
const route = await explain("logo.svg", "logo.pdf");
if (hasTool("apple.ocr")) console.log("Apple Vision OCR ready");
```

```c
#include "oxi.h"
// Compile & link against liboxi; see crates/oxi-capi/tests/smoke.c for a full 29-check C11 consumer.
```

</details>

---

## Format Families

| Family | Formats & Capabilities |
| :--- | :--- |
| **`pdf`** | Merge, split, compress, rotate, crop, watermark, page numbers, sign stamp, protect/unlock, redact, validate, PDF/A-2b, `pdf.to-svg`, `pdf.ocr`, `pdf.strip`, extract text/images |
| **`image`** | PNG, JPEG, WebP, GIF, BMP, TIFF, ICO, QOI, AVIF, lossless SVG vector IR, raster → SVG tracing, resize, crop, rotate, flip, compress, color convert, auto-orient, strip/edit EXIF |
| **`office`** | DOCX, ODT, RTF, HTML, Markdown, EPUB, Typst layout → PDF, rich `PDF → DOCX`, `office.strip` |
| **`slides`** | PPTX, ODP → PDF/PNG, merge, outline, extract text/notes/images, stats, `slides.strip` |
| **`sheet`** | XLSX, ODS, CSV, TSV, clean, dedupe, filter, sort, select, merge, split, schema, stats, `sheet.strip` |
| **`archive`** | ZIP (AES-256), TAR, GZ, BZ2, XZ, ZSTD, 7z, create, extract (zip-slip jailed), list, test, protect/unlock, `archive.strip` |
| **`data`** | JSON, YAML, TOML, XML, NDJSON, format, minify, validate (JSON Schema), diff, JSONPath query |
| **`font`** | TTF, OTF, WOFF, WOFF2, inspect, subset, coverage, validate, rename, split collections |
| **`crypto`** | `age` X25519 / passphrase encryption & decryption, BLAKE3, SHA-256/384/512, checksum verify, universal `crypto.strip` |
| **`text`** | Encoding detect & convert, line endings, Unicode NFC/NFKC normalize, diff, word/grapheme counts |
| **`apple`** *(macOS)* | Vision OCR (`apple.ocr`, `ocr-pdf`, `ocr-doc`), Lift Subject (`remove-bg`), `deskew`, `barcode`, hardware ImageIO HEIC |
| **`audio` / `video` / `ml`** *(opt-in `--features full`)* | WAV, FLAC, OGG and Opus read/write; MP3, AAC and M4A read only; MP4/MOV and WebM/MKV remux, thumbnails, frames, GIF → MP4/WebM; experimental pure-Rust background removal, OCR, Whisper speech-to-text and Real-ESRGAN upscaling (`oxi models download`) |

---

## Security & Quality Engineering

- **Hard limits enabled by default:** 2 GiB max input, 268M max pixels, 10,000 max pages, 100:1 decompression ratio cap, 4 GiB decompressed cap, nesting depth 64, 100,000 archive entries, 2 GiB in-flight memory budget.
- **No silent execution:** Oxibench never executes PDF JavaScript, Office macros, or remote external references. `oxi probe` flags `macros`, `javascript`, `external-refs`, `path-traversal`, `zip-bomb-ratio`, and `ext-mismatch` before processing.
- **Zero unsafe in core & family crates:** `#![forbid(unsafe_code)]` enforced across pure-Rust family crates; 14 libFuzzer targets (`fuzz/fuzz_targets/`) + stable smoke fuzz corpus (`corpus/smoke/hostile/`).
- **Architectural guardrails in CI:** `xtask check-deps` verifies 0 cross-family imports, 0 async/HTTP/UI leakage into the engine, and 100% permissive licenses across every reachable workspace dependency; `xtask docs --check` guarantees tool docs never drift.

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo test
cargo clippy --workspace --all-targets -- -D warnings
cargo run -p xtask -- check-deps
cargo run -p xtask -- docs --check
```

---

## The Road Ahead: OxiSuite

Oxibench stays small and instant. The creative and engineering tools that grow out of it are **separate native apps on one shared pure-Rust core**, not one 400 MB monolith: a 120 fps GPU compositor, a lock-free audio thread and multi-GB local AI models have nothing in common with a 4.6 ms file converter, so they do not share a binary. They do share the same engine (55+ formats and lossless PDF/SVG export for free), the same Graphite & Oxide Copper design system, one local model cache, and an open `.oxiproj` project container for one-click handoff between apps.

| App | What it is | Status |
| :--- | :--- | :--- |
| **Oxibench** | Universal local file workbench: CLI, desktop, WASM, bindings, MCP | Shipped (v0.1.0) |
| **OxiPixel** | Raster and photo studio: 16/32-bit GPU canvas, ICC, layers, RAW, local AI | Planned |
| **OxiVector** | Vector and typography studio: exact booleans, OpenType, print layout | Planned |
| **OxiCut** | Video editor: multi-track timeline, GPU compositor, hardware codecs | Planned |
| **OxiWave** | DAW: lock-free audio engine, MIDI, DSP suite, CLAP/VST3/AU | Planned |
| **OxiVoice** | Offline speech studio: Whisper-class STT and Kokoro/Piper-class TTS | Planned |
| **OxiCAD** | Parametric 3D CAD and dimensioned vector drawings | Planned |
| **OxiSlice** | 3D-print slicer with tuned G-code and LAN send | Planned |

Only Oxibench exists today. The full architecture, per-app constraints and phased milestones are in the **[OxiSuite roadmap](docs/oxisuite-roadmap.md)**.

---

## License

Dual-licensed under **MIT** ([`LICENSE-MIT`](LICENSE-MIT)) or **Apache-2.0** ([`LICENSE-APACHE`](LICENSE-APACHE)), at your option. See [`CHANGELOG.md`](CHANGELOG.md) for release notes.
