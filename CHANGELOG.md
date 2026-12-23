# Changelog

All notable changes to **Oxibench** are documented in this file.

## [0.1.0] — Unreleased

### Added
- **Website**: six editors (PDF with in-place text editing, image, video, audio, spreadsheet, document), more than 150 tools, offline use, a feedback form, anonymous cookie-free counts that can be switched off, and a privacy page.
- **Mac app** (`crates/oxi-desktop`): the website's tools on the native engine, with real files, batch runs, watched folders and Apple Vision.
- **Core Engine & 15 Format Families** (`oxi-core`, `oxi-detect`, `oxi-render`, `oxi-typst-bridge`, `oxi`):
  - Shortest-path IR conversion planner (`--explain`, `--via`, `--dry-run`, `--deterministic`, `--strip-metadata`) across 220 registered tools in the default macOS build (112 user-facing) covering PDF, Image, Office, Slides, Sheet, Archive, Data, Font, Crypto, Text, Audio, Video, ML, and native macOS Apple Vision/ImageIO.
  - True vector `PDF → SVG` (`pdf.convert.pdf-svg` first page + `pdf.to-svg` multi-page) and lossless vector `SVG → PDF` (`svg -> <vector> -> <pages> -> pdf`).
  - Rich `PDF → DOCX`, `HTML → PDF`, and `DOCX → PDF` preserving banner/container CSS, fill colors, headings, tables, and embedded images, with bundled metric-compatible fonts (`Liberation`, `Carlito`, `Caladea`) compressed inside `oxi-render`.
  - Metadata stripping across families: same-format `--strip-metadata`, `pdf.strip`, `office.strip`, `slides.strip`, `sheet.strip`, and `archive.strip`.
- **Native macOS Apple Silicon Tools (`crates/oxi-apple`)**:
  - `apple.ocr`, `apple.ocr-pdf` (searchable PDF with invisible selectable Vision text layer), `apple.ocr-doc` (OCR → DOCX/Markdown/HTML/TXT/PDF), `apple.remove-bg` (macOS 14+ Vision Lift Subject), `apple.deskew` (Vision document perspective correction), `apple.barcode` (QR/barcodes), and hardware ImageIO HEIC decode/encode with EXIF orientation 1–8 and DPI support.
  - `pdf.ocr` selects `apple.ocr` when compiled in on macOS (otherwise `ml.ocr`), adding an invisible `3 Tr` text layer onto original PDF pages in-place.
  - Apple Vision OCR automatically retries once on CPU (`usesCPUOnly = YES`) on transient Neural Engine/Metal contention errors while preserving language auto-detection.
- **Desktop & Web Workbench (`crates/oxi-ui`)**:
  - Graphite & Oxide Copper dark/light brand identity with smooth micro-animations (`prefers-reduced-motion`-aware) and optional synthesized Web Audio tactile sound cues.
  - Multi-file open/reorder/remove rail, live 144 DPI multi-page previews, atomic native Save As (`rfd`) & Reveal in Finder/Explorer, background execution with progress & cancel, keyboard shortcuts, readable inspect cards (`Copy text` + `Save As`), batch queue, desktop Watch Folder, and macOS `Oxibench.app` packager (`packaging/macos/bundle.sh`).
- **Shells, Bindings & AI Agent MCP**:
  - `oxi-cli` slimmed to **30.1 MiB** (-51% from 61.5 MiB via solid Brotli-11 bundled font packing and `opt-level = "z"`) with **4.6 ms** cold start, clean `BrokenPipe` handling, `--json` NDJSON streaming, filter chains (`-f`), YAML/JSON recipes (`oxi run`), and built-in `oxi mcp` stdio server (compact 5-tool default: `4,718 B` vs `163,007 B` full catalog — 97.1% smaller, `--allow-dir` sandboxing).
  - Native bindings: C11 ABI (`oxi-capi`, `crates/oxi-capi/include/oxi.h`), Python (`oxi-py` / PyO3), Node.js (`oxi-node` / napi-rs), and browser WebAssembly (`oxi-wasm`) with a self-contained browser demo.
- **Web Workbench (`site/`)**:
  - Zero-dependency static web app in Graphite & Oxide Copper with **Simple mode (default)** (universal "Drop anything" dropzone, `⌘K` search, Recent & Favorites, 120+ instant local tools, zero ads) and a one-click **Advanced mode** toggle (interactive CLI/pipeline builder, live `--explain` Format Route Explorer, benchmarks, SDKs, MCP).
- **Security & Hardening**:
  - `#![forbid(unsafe_code)]` across format crates, zip-slip path jail, decompression ratio & pixel/page/depth limits, archive symlink exfiltration refusal (`E-IO-SYMLINK`), raster-to-document planner guard (`E-NO-ROUTE` + OCR hint), pre-scrypt cancellation in `oxi-crypto`, and 14 libFuzzer targets + smoke fuzz suite.
  - Opt-in `--features heic,rar` for cross-platform software HEIC/RAR outside macOS.
- **Document fidelity**:
  - DOCX: heading and table styles, list formats, sections, tab leaders, small caps, first-page and even-page headers, dashed/dotted/double borders; a cover section without headers borrows the next section's.
  - XLSX printed like Excel: number formats, styles, page setup, row heights that grow for wrapped text and large fonts, `####` for numbers that do not fit, first/even headers.
  - PPTX: charts from cached data (scatter charts by X value), arrowheads, picture fills, hidden slides, outer shadows.
  - Markdown prints like GitHub and HTML like a browser; local images embed safely from the input's folder; colour emoji in PDFs; system font fallback for every script.
  - `image.trace` traces large photos at a working size (`--max-pixels`); `font subset` handles CFF-outline OpenType fonts; video remux drops tracks the target cannot carry instead of failing.
- **Hardening from a security review and a 2,330-job real-file sweep**:
  - Local resources are opened once with `O_NOFOLLOW | O_NONBLOCK` and checked through the handle; font scanning likewise.
  - Bounded font fallback (no cubic search, 64 MB cmap cache), XLSX page limit checked before layout, linear page breaks / column widths / merges / number formats, linear heading labels, RF64 ds64 chunk sizes, chart value clamping and a per-deck chart budget, `E-ARCHIVE-EMPTY` instead of an internal error.
