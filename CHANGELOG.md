# Changelog

All notable changes to **Oxibench** are documented in this file.

## [0.1.0] — Unreleased

### Added
- **Core Engine & 15 Format Families** (`oxi-core`, `oxi-detect`, `oxi-render`, `oxi-typst-bridge`, `oxi`):
  - Shortest-path IR conversion planner (`--explain`, `--via`, `--dry-run`, `--deterministic`, `--strip-metadata`) across 212 registered tools on macOS (204 cross-platform via `--all`; 111 user-facing) covering PDF, Image, Office, Slides, Sheet, Archive, Data, Font, Crypto, Text, Audio, Video, ML, and native macOS Apple Vision/ImageIO.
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
