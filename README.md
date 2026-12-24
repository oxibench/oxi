<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/wordmark-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/wordmark-light.svg">
    <img alt="Oxibench" src="docs/assets/wordmark-dark.svg" width="320">
  </picture>

  <h1>Free PDF, image, video and file tools that run on your own computer</h1>
  <p>
    Oxibench converts, edits, compresses, signs and protects PDFs, images, Office files, spreadsheets, audio, video and archives.<br>
    Free and open source, written in Rust. Your files are never uploaded.
  </p>

  <p>
    <strong><a href="https://oxibench.foysalplanck.workers.dev">Open Oxibench in your browser</a></strong> ·
    <a href="https://oxibench.foysalplanck.workers.dev/tools">All tools</a> ·
    <a href="https://github.com/oxibench/oxi/releases">Downloads</a> ·
    <a href="#command-line-file-converter">Command line</a> ·
    <a href="#mcp-server-for-ai-agents">MCP server</a> ·
    <a href="#feedback">Feedback</a>
  </p>

  <p>
    <a href="https://github.com/oxibench/oxi/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/oxibench/oxi/actions/workflows/ci.yml/badge.svg"></a>
    <a href="https://github.com/oxibench/oxi/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/oxibench/oxi?style=flat-square"></a>
    <a href="#license"><img alt="License: MIT or Apache-2.0" src="https://img.shields.io/badge/license-MIT%20or%20Apache--2.0-e8622b?style=flat-square"></a>
  </p>
</div>

<p align="center">
  <img src="docs/assets/web-home.png" alt="The Oxibench website: a box to drop any file on, the six editors and the most used PDF and image tools" width="100%">
</p>

## What it is

Oxibench is one Rust engine for reading, changing and writing files, with several ways to use it:

- **[Website](https://oxibench.foysalplanck.workers.dev).** More than 150 tools and six editors (PDF, image, video, audio, spreadsheet, document). Everything runs in the browser tab, and it works offline after the first visit.
- **Desktop app.** The same tools with your real files on macOS, Windows and Linux: save back to the same file, run steps on a whole folder, watch a folder, and use Apple's text recognition on a Mac.
- **Command line.** `oxi report.pdf report.docx`, and about 100 more tools.
- **For AI agents and developers.** An MCP server, and bindings for Python, Node.js, C and WebAssembly.

<p align="center">
  <img src="docs/assets/web-pdf-editor.png" alt="The Oxibench PDF editor in a browser, editing the text of a page in place" width="100%">
</p>

## Tools on the website

Each tool has its own page and opens ready to use, without an account.

| | |
| :--- | :--- |
| **[PDF](https://oxibench.foysalplanck.workers.dev/pdf-tools)** | [Merge PDF](https://oxibench.foysalplanck.workers.dev/merge-pdf), [Split PDF](https://oxibench.foysalplanck.workers.dev/split-pdf), [Compress PDF](https://oxibench.foysalplanck.workers.dev/compress-pdf), [PDF to Word](https://oxibench.foysalplanck.workers.dev/pdf-to-word), [PDF to JPG](https://oxibench.foysalplanck.workers.dev/pdf-to-jpg), [Protect PDF](https://oxibench.foysalplanck.workers.dev/protect-pdf), [OCR a scan](https://oxibench.foysalplanck.workers.dev/ocr-pdf) |
| **[Images](https://oxibench.foysalplanck.workers.dev/image-tools)** | [Compress image](https://oxibench.foysalplanck.workers.dev/compress-image), [Resize image](https://oxibench.foysalplanck.workers.dev/resize-image), [HEIC to JPG](https://oxibench.foysalplanck.workers.dev/heic-to-jpg), [PNG to WebP](https://oxibench.foysalplanck.workers.dev/png-to-webp), [Remove background](https://oxibench.foysalplanck.workers.dev/remove-background) |
| **[Audio and video](https://oxibench.foysalplanck.workers.dev/video-audio-tools)** | [Trim video](https://oxibench.foysalplanck.workers.dev/trim-video), [Compress video](https://oxibench.foysalplanck.workers.dev/compress-video), [Video to GIF](https://oxibench.foysalplanck.workers.dev/video-to-gif), [Video to MP3](https://oxibench.foysalplanck.workers.dev/video-to-mp3), [Transcribe audio](https://oxibench.foysalplanck.workers.dev/transcribe-audio) |
| **[Documents and data](https://oxibench.foysalplanck.workers.dev/document-tools)** | [Word to PDF](https://oxibench.foysalplanck.workers.dev/word-to-pdf), [Markdown to PDF](https://oxibench.foysalplanck.workers.dev/markdown-to-pdf), [Excel to CSV](https://oxibench.foysalplanck.workers.dev/excel-to-csv), [CSV to JSON](https://oxibench.foysalplanck.workers.dev/csv-to-json), [JSON formatter](https://oxibench.foysalplanck.workers.dev/json-formatter) |
| **[Editors](https://oxibench.foysalplanck.workers.dev/file-editors)** | [PDF editor](https://oxibench.foysalplanck.workers.dev/pdf-editor), [Image editor](https://oxibench.foysalplanck.workers.dev/image-editor), [Video editor](https://oxibench.foysalplanck.workers.dev/video-editor), [Audio editor](https://oxibench.foysalplanck.workers.dev/audio-editor), [Spreadsheet editor](https://oxibench.foysalplanck.workers.dev/spreadsheet-editor), [Document editor](https://oxibench.foysalplanck.workers.dev/document-editor) |

[See all tools](https://oxibench.foysalplanck.workers.dev/tools), or drop a file on the [file converter](https://oxibench.foysalplanck.workers.dev/file-converter) to see what it can become.

## Get Oxibench

| | |
| :--- | :--- |
| **Browser** | [oxibench.foysalplanck.workers.dev](https://oxibench.foysalplanck.workers.dev). Nothing to install. |
| **macOS** | `Oxibench-mac-arm64.zip` / `.dmg` (Apple Silicon) or `Oxibench-mac-x64.zip` / `.dmg` (Intel) from [Releases](https://github.com/oxibench/oxi/releases). Ad-hoc signed: allow it once in System Settings, Privacy & Security. |
| **Windows** | `Oxibench-windows-x64-setup.exe` or portable `.zip` (plus ARM64 builds) from [Releases](https://github.com/oxibench/oxi/releases). No admin rights needed; if SmartScreen warns, click More info, then Run anyway. |
| **Linux** | `Oxibench-linux-x64.AppImage`, `.deb` or `.tar.gz` (plus ARM64 builds) from [Releases](https://github.com/oxibench/oxi/releases). Needs GTK 3 and WebKitGTK 4.1. |
| **Command line** | macOS, Linux and Windows: see [below](#command-line-file-converter). |

## Command line file converter

```sh
# macOS and Linux. Checks the download's SHA-256 and never uses sudo.
curl -fsSLO https://oxibench.foysalplanck.workers.dev/install.sh
less install.sh        # read it first
sh install.sh

# Or build it (Rust is pinned in rust-toolchain.toml)
cargo build --profile cli -p oxi-cli      # target/cli/oxi
```

On Windows, use [`install.ps1`](install.ps1) the same way.

### Examples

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

## Apple Vision and HEIC on a Mac

On macOS, `oxi-cli`, `oxi-desktop`, `oxi-mcp`, `oxi-py`, `oxi-node`, and `oxi-capi` automatically enable `oxi-apple` — calling Apple's on-device Vision Neural Engine and ImageIO hardware codecs with **zero model downloads and zero network traffic**:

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

## MCP server for AI agents

Expose Oxibench's full toolset (`112` user-facing tools plus 6 built-ins, `118` tools in full MCP mode on the default macOS build) to Claude, Cursor, Windsurf, or any MCP client without bloating the model's context window:

```sh
oxi mcp --allow-dir ./workspace               # compact default: 5 tools (4,718 B — 97.2% smaller)
oxi mcp --allow-dir ./workspace --mode full   # full catalog (119 tools, 167,743 B)
oxi mcp --allow-dir ./workspace --mode full --families pdf,image
```

Compact mode registers just **5 tools** (`oxi_probe`, `oxi_convert`, `oxi_search_tools`, `oxi_run_tool`, `oxi_explain`) so agents can search schemas on demand and invoke any format tool safely inside `--allow-dir` (symlinks, `..` traversal, and paths outside the jail are refused before the engine opens them, and file bytes are never echoed into JSON-RPC replies).

---

## Bindings for Rust, Python, Node.js, C and WebAssembly

| Target | Crate / Package | Highlights |
| :--- | :--- | :--- |
| **Rust** | `oxi` | Direct `Engine`, `Registry`, `Pipeline`, streaming `Reporter`, `CancelToken` |
| **Python** | `oxibench` (`crates/oxi-py`) | CPython 3.9+, `convert()`, `probe()`, `explain()`, `has_tool()`, `Pipeline`, macOS `apple` |
| **Node.js** | `@oxibench/oxi` (`crates/oxi-node`) | Native N-API async worker thread, `AbortSignal`, ESM + CJS, TypeScript defs, macOS `apple` |
| **C / C++** | `oxi-capi` (`include/oxi.h`) | C11 ABI v1 (`-Wall -Wextra -Werror -pedantic`), tested with zero-leak C consumer |
| **WebAssembly** | `@oxibench/wasm` (`crates/oxi-wasm`) | Split family `.wasm` modules, Web Worker + OPFS + `SharedArrayBuffer` cancel |
| **Desktop app** | `oxi-desktop` (`crates/oxi-desktop`) | The website's tools in a native window on the native engine, [docs/desktop.md](docs/desktop.md) |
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

## Supported file formats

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

## Feedback

- **Something broke, or you have an idea:** use Send feedback on the [website](https://oxibench.foysalplanck.workers.dev/?feedback=problem) or [open an issue](https://github.com/oxibench/oxi/issues/new/choose).
- **A security problem:** report it privately, see [SECURITY.md](SECURITY.md).
- **You want to help:** see [CONTRIBUTING.md](CONTRIBUTING.md).

## Privacy

The engine, the command line tool and the desktop app count nothing and send nothing. The website counts anonymously which tools are opened and which error codes appear, without cookies, and you can switch that off. It never sends files, file names or text. Details: [Privacy](https://oxibench.foysalplanck.workers.dev/privacy).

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

Solid Brotli-11 packing of all 20 bundled fonts (`7.43 MB → 2.21 MiB`, -68.7%), `brotli` / `miniz_oxide` deduplication, removal of unused Typst asset fonts (`-25 MiB`), and `[profile.cli] opt-level = "z"` cut the standalone CLI in half — from **61.5 MiB → 30.6 MiB (-50%)** on Apple silicon (the static Linux x86-64 build is 44.2 MiB, about 20 MB to download) — with lazy font inflation so non-rendering commands (`probe`, `--version`, `json`, `csv`, `crypto`, `archive`) never decompress fonts at all.

Split `@oxibench/wasm` browser modules load on demand per family, at roughly `core` **1.6 MB**, `sheet` **1.8 MB**, `archive` **1.9 MB**, `font` **2.1 MB**, `video` **2.5 MB** and `audio` **2.6 MB** gzipped; the per-module table with the measurement date is in [`crates/oxi-wasm/README.md`](crates/oxi-wasm/README.md).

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

## What may come next

Separate apps on the same engine, such as a photo studio and a video editor, are planned but not started. See the [OxiSuite roadmap](docs/oxisuite-roadmap.md).

## License

Dual-licensed under **MIT** ([`LICENSE-MIT`](LICENSE-MIT)) or **Apache-2.0** ([`LICENSE-APACHE`](LICENSE-APACHE)), at your option. See [`CHANGELOG.md`](CHANGELOG.md) for release notes.
