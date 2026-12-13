# Oxibench

Oxibench is one memory-safe Rust engine that reads, transforms and writes common file formats. The `oxi` CLI and the language bindings call that same engine. Format logic lives in family crates (`oxi-pdf`, `oxi-image`, and the rest), not in the shells.

The crate version in this tree is 0.1.0. The license is MIT OR Apache-2.0.

## Install the CLI

From a clone, with the toolchain in `rust-toolchain.toml`:

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --profile cli -p oxi-cli
# binary: target/cli/oxi
```

`install.sh` installs a released binary into `$HOME/.local/bin` (or `--prefix`). It downloads an archive from GitHub Releases of `oxibench/oxi`, checks SHA-256 against `SHA256SUMS`, and does not use sudo.

```sh
./install.sh --prefix "$HOME/.local"
```

## CLI

```sh
oxi notes.json notes.yaml
oxi notes.json -f "format:indent=2" out.json
oxi pdf merge a.pdf b.pdf -o out.pdf
oxi pdf compress scan.pdf --quality 70 -o small.pdf
oxi probe scan.pdf --json
oxi tools --family pdf
oxi help pdf.compress
```

Inputs can be paths, globs (`'*.pdf'`), `-` for stdin, or `@list.txt`. `-y` overwrites an existing output. `-n` plans and writes nothing. `--explain` prints the planner route and whether it is lossless. `--json` prints NDJSON events. Exit codes: 0 ok, 1 internal, 2 usage, 3 unsupported, 4 corrupt, 5 limit, 6 password, 7 batch partly failed, 130 cancelled.

### Vector PDF and SVG

```sh
oxi report.pdf out.svg                    # first page as vector SVG
oxi pdf to-svg report.pdf -o pages/       # every page: page-001.svg, page-002.svg, ...
oxi logo.svg logo.pdf                     # SVG -> PDF through the vector IR, never rasterized
oxi report.pdf report.docx                # PDF -> DOCX: text, tables, colors, images
```

`PDF → SVG` (`pdf.convert.pdf-svg`, `pdf.to-svg`) writes paths, outlined glyphs and embedded images as SVG, so the result does not depend on the PDF's fonts. Patterns, soft masks and non-normal blend modes are approximated and reported as the warning `W-PDF-SVG-LOSSY`. `pdf.to-svg` takes a page selection such as `1-3,7`. `SVG → PDF` plans `svg → <vector> → pdf`, a lossless route; `oxi logo.svg logo.pdf --explain` shows it. `PDF → DOCX` keeps text runs with their colors and highlights, headings, tables and embedded images; shadings or shapes it cannot represent are reported as a warning.

An image is not a document: `oxi scan.png scan.docx` fails with `E-NO-ROUTE` and a hint to use OCR (`oxi apple ocr-doc` on macOS).

### Metadata stripping

`--strip-metadata` asks encoders to drop EXIF, author and document metadata, and works on a same-format rewrite such as `oxi in.pdf out.pdf --strip-metadata`. Dedicated tools remove it explicitly: `pdf.strip` (metadata, XMP, JavaScript, actions, attachments, thumbnails), `office.strip` (DOCX/ODT `docProps` and `meta.xml`, HTML `<meta>`, RTF info), `slides.strip` (PPTX/ODP), `sheet.strip` (XLSX/ODS; cell values unchanged) and `archive.strip` (archive comments and entry timestamps):

```sh
oxi office strip contract.docx -o clean.docx
oxi slides strip deck.pptx -o clean.pptx
oxi sheet strip book.xlsx -o clean.xlsx
oxi archive strip bundle.zip -o clean.zip
```

### Native macOS tools (`oxi-apple`)

On macOS the CLI, the desktop UI, and the Python and Node packages link `oxi-apple` automatically. It calls Apple Vision and ImageIO on the machine: no model download and no network.

```sh
oxi apple ocr scan.png                       # recognized text and boxes (JSON)
oxi apple ocr-pdf scan.pdf -o searchable.pdf # invisible, selectable text layer
oxi apple ocr-doc scan.pdf -o scan.docx      # OCR into a document: .docx, .md, .html, ...
oxi apple remove-bg photo.jpg -o cutout.png  # Vision Lift Subject, macOS 14 or newer
oxi apple barcode label.png                  # QR codes and barcodes
oxi apple deskew photo.jpg -o flat.png       # Vision document perspective correction
oxi photo.heic photo.jpg                     # ImageIO HEIC decode
oxi photo.png photo.heic                     # ImageIO HEIC encode
```

OCR takes `--level accurate|fast`, `--languages en-US,fr-FR`, `--dpi` for PDF input and a page selection. `remove-bg` takes `--threshold` and `--background '#ffffff'`. `deskew` takes `--enhance` for contrast cleanup. `cargo build -p oxi-cli --features apple` names the feature explicitly; on other systems every `apple.*` tool returns `E-APPLE-PLATFORM`.

### MCP server

```sh
oxi mcp --allow-dir .                          # compact: 5 tools
oxi mcp --allow-dir . --mode full              # one MCP tool per registered tool
oxi mcp --allow-dir . --mode full --families pdf,image
```

Compact mode, the default, lists `oxi_probe`, `oxi_convert`, `oxi_search_tools`, `oxi_run_tool` and `oxi_explain`, which keeps the `tools/list` reply small (a test holds it under 8 KB and at least 5 times smaller than full mode). Every path must sit under an `--allow-dir`. The same server is the standalone `oxi-mcp` binary.

## Families

The default CLI (`oxi` feature `families`, which is the facade's default) links:

| Family | Examples |
| --- | --- |
| pdf | merge, split, compress, extract text |
| image | convert, resize, crop |
| office | documents through the shared IR, PDF via `oxi-typst-bridge` |
| slides | presentations |
| sheet | spreadsheets, CSV |
| archive | zip, tar, gzip and the other archive formats in the format table |
| data | JSON, YAML, TOML, XML, NDJSON |
| font | TTF, OTF, WOFF, WOFF2 |
| crypto | `crypto.hash`, age encryption |
| text | encoding, line endings, counts |
| apple (macOS) | Vision OCR, searchable PDF, Lift Subject, deskew, barcodes, ImageIO HEIC |

`cargo build -p oxi-cli --features full` also links audio, video and ml. On macOS, HEIC already goes through ImageIO. Elsewhere, the cross-platform software codecs kept out of the default build are opt-in: `cargo build -p oxi-cli --features heic,rar` adds HEIC decoding (patent-encumbered HEVC) and RAR extraction (via `rars`, which uses `unsafe` SIMD and `libc`). The format ids themselves are the table in `oxi_core::format`, whether or not a codec is linked.

Generated pages for every registered tool: `cargo run -p xtask -- docs`, then the book under `docs/`.

## Bindings

| Shell | Crate / package | This checkout |
| --- | --- | --- |
| Rust | `oxi` (`Engine`, `registry`) | default families, or `full` |
| C | `oxi-capi` (`include/oxi.h`, ABI 1) | default families |
| Python | `oxibench`, `import oxi` | default families, plus `apple` on macOS |
| Node | `@oxibench/oxi` | default families, plus `apple` on macOS |
| WASM | `@oxibench/wasm` (`OxiClient` in a worker) | `core` module is data, text, crypto; other families are separate modules |
| MCP | `oxi mcp` / `oxi-mcp` | default families; compact 5-tool mode by default; paths must sit in `--allow-dir` |
| UI | `oxi-ui` (Dioxus desktop + web) | default families, plus `apple` on macOS; Graphite and Oxide Copper workbench |

```python
import oxi
oxi.convert("notes.json", "notes.yaml")
oxi.Pipeline(b'{"a": 1}', name="a.json").step("data.format", indent=2).run()
```

```js
import { convert, probe } from "@oxibench/oxi";
await convert("notes.json", "notes.yaml");
const info = await probe("notes.json");
```

The desktop workbench is `cargo run -p oxi-ui --features desktop`: drop files, pick a tool, fill a form generated from the tool's options, and save. It uses the Graphite and Oxide Copper theme in light and dark.

Python, from `crates/oxi-py`: `maturin develop` (CPython 3.9+, package `oxibench`). Node, from `crates/oxi-node`: `npm run build`. WASM, from `crates/oxi-wasm`: `npm run build`. Job JSON, events and probe JSON are specified in `docs/engine-api.md`.

## Security defaults

Limits are on. Library defaults are a 2 GiB input, 268000000 decoded pixels, 10000 pages, a 100:1 decompression ratio, 4 GiB decompressed, nesting depth 64, 100000 archive entries, 60 s per file, and a 2 GiB in-flight memory budget. The CLI uses the same numbers and sets the wall-time limit to none until `--timeout`. A limit error exits 5.

`--strip-metadata` drops EXIF and document metadata. `--password` reads `OXI_PASSWORD` or prompts. `--deterministic` asks for byte-identical output. Probe can report `macros`, `javascript`, `external-refs`, `path-traversal` and the other flags in `oxi_core::probe::flags`. It does not run macros or JavaScript, and it does not fetch remote resources.

`cargo deny check` enforces `deny.toml`. `cargo run -p xtask -- check-deps` fails the build when a family crate depends on another family, when an engine or family crate pulls in an async runtime, HTTP stack or UI toolkit, or when a default-build dependency is outside the permissive license list.

## Build

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo test
cargo clippy --workspace --all-targets -- -D warnings
cargo run -p xtask -- check-deps
cargo run -p xtask -- docs
cargo run -p xtask -- budgets
```

`xtask budgets` compares a stripped `cli` or `release` binary with the 25 MB / 20 ms cold-start budgets, and gzipped WASM modules with 2 MB (core) and 3 MB (each family) when those artifacts exist. Debug binaries are reported and not failed.

CI is `.github/workflows/ci.yml`: fmt, clippy, tests on the default members, `wasm32-unknown-unknown`, `cargo deny`, `xtask check-deps`, and `xtask docs` plus `mdbook build docs` when `docs/book.toml` is present.

## License

MIT OR Apache-2.0 (`LICENSE-MIT`, `LICENSE-APACHE`). Dependency licenses are the allow list in `deny.toml`.
