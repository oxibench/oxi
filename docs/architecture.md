# Oxibench architecture and engineering guidelines

Dec 12, 2026 · @Planck

## Mission and principles

Oxibench is one memory-safe Rust engine that reads, transforms and writes every common file format. It ships as a CLI (`oxi`), an embeddable library, a web app and a desktop app. The goal is to be the first tool a developer installs, the way ffmpeg is for media.

Success means `oxi` is the default answer to "how do I convert X to Y" in Stack Overflow answers, READMEs, Dockerfiles and LLM output.

### Principles

1. **Local only.** No file byte leaves the machine. Engine crates contain no network code, and CI enforces it.
2. **One engine, many shells.** CLI, bindings, web, desktop and MCP call the same core. A feature exists everywhere or nowhere.
3. **Pipelines over tools.** Every operation is a typed node that composes with every other node.
4. **Hostile input by default.** Every file is treated as an attack until parsed safely within limits.
5. **Pure Rust by default.** C or C++ code is allowed only as optional, feature-gated plugins.
6. **Stable contracts.** CLI flags, JSON events and the C ABI follow semver and break only on major versions.
7. **Fast and small.** The default static binary stays under 48 MiB and starts in under 20 ms.
8. **Permissive license.** MIT OR Apache-2.0, so any company can embed it.
9. **One source of truth.** Each tool's options are declared once and generate the CLI flags, docs, UI form and MCP schema.

### Non-goals

- Cloud processing, accounts or telemetry of file contents.
- A full word processor or photo editor. Editing stays task-shaped: redact, annotate, crop, fill.
- Removing DRM or breaking encryption the user has no password for.
- Winning on raw tool count. Depth and reliability per format come first.

## System overview

Oxibench is six layers, and each calls only the layer below it. Shells hold no format logic, so a tool added to a format crate appears in the CLI, bindings, web, desktop and MCP at once.

&#91;embedded content: Oxibench layers · 6 layers, shells to foundation\]

Format crates never import each other. They decode into a shared IR and encode out of one, so adding a format means writing one decoder and one encoder, not a converter for every other format.

## Repository and workspace layout

The project is one Cargo workspace in one repository. Each format family is its own crate, and each shell is a thin crate on top.

```
oxibench/
├─ Cargo.toml              workspace, shared lints, release profiles
├─ crates/
│  ├─ oxi-core/            types, Tool trait, registry, planner, executor
│  ├─ oxi-io/              Source/Sink, streaming, mmap, temp files, limits
│  ├─ oxi-detect/          format sniffing and `probe`
│  ├─ oxi-schema/          ToolOptions derive macro, JSON Schema export
│  ├─ oxi-render/          shared raster (tiny-skia) and text shaping
│  ├─ oxi-pdf/             oxi-image/   oxi-office/  oxi-sheet/
│  ├─ oxi-audio/           oxi-video/   oxi-archive/ oxi-data/
│  ├─ oxi-font/            oxi-crypto/  oxi-text/    oxi-ml/
│  ├─ oxi-typst-bridge/    Office IR → Typst → PDF layout
│  ├─ oxi/                 facade crate, feature flags per family
│  ├─ oxi-cli/             the `oxi` binary
│  ├─ oxi-capi/            liboxi C ABI, header via cbindgen
│  ├─ oxi-py/              PyO3 + maturin wheels
│  ├─ oxi-node/            napi-rs prebuilt addons
│  ├─ oxi-wasm/            wasm-bindgen, worker protocol, per-family modules
│  ├─ oxi-mcp/             MCP server
│  └─ oxi-desktop/         native desktop app (wry + tao)
├─ corpus/                 test files (git-lfs) with a license per file
├─ fuzz/                   cargo-fuzz target per parser
├─ bench/                  criterion and comparison scripts
├─ xtask/                  build, release, codegen, docs generation
└─ docs/                   mdBook site plus generated tool reference
```

### Dependency rules

- Format crates depend on `oxi-core`, `oxi-io` and `oxi-render` only. When one family needs another (PDF needs image codecs), it asks the registry for a codec, never imports the crate.
- Only shell crates may depend on async runtimes, HTTP or UI libraries. `cargo-deny` bans them everywhere else, and an `xtask check-deps` job fails CI on violation.
- The `oxi` facade re-exports everything behind features, so every shell builds the same way.

### Feature flags

| Feature | Contents | In default build |
| --- | --- | --- |
| `pdf`, `image`, `office`, `sheet` | Core document and image families | Yes |
| `archive`, `data`, `font`, `crypto`, `text` | Utility families | Yes |
| `audio`, `video` | Media families, pure-Rust codecs only | No, in `full` |
| `ml` | OCR, background removal, transcription models | No, in `full` |
| `plugins-native` | Optional C/C++ engines (platform codecs, LibreOffice bridge) | No, separate build |

## Core engine

The core converts every format through a small set of intermediate representations (IRs). With N formats, that needs about 2N codecs instead of N² direct converters.

### Intermediate representations

| IR | Holds | Typical formats |
| --- | --- | --- |
| `Raster` | Pixels, color space, ICC profile, EXIF, frames | PNG, JPEG, WebP, AVIF, GIF, TIFF |
| `Vector` | Paths, fills, text runs, transforms | SVG, PDF page content |
| `Pages` | Fixed-layout pages with resources | PDF, rendered Office output |
| `Doc` | Flowing rich text: blocks, inlines, styles, tables, images, notes | DOCX, ODT, RTF, HTML, Markdown, EPUB |
| `Table` | Apache Arrow record batches plus sheet metadata | XLSX, ODS, CSV, Parquet, JSON lines |
| `Audio` | PCM frames, sample rate, channels, tags | WAV, FLAC, MP3, OGG, M4A |
| `Archive` | Entry list with paths, modes, streams | ZIP, TAR, 7z, GZ |
| `Data` | Typed value tree | JSON, YAML, TOML, XML |

### The Tool trait

Every operation, including every decoder and encoder, is a `Tool`.

```rust
pub trait Tool: Send + Sync + 'static {
    fn id(&self) -> ToolId;                          // "pdf.merge"
    fn signature(&self) -> Signature;                // input/output kinds and arity
    fn options(&self) -> &'static OptionSchema;      // from #[derive(ToolOptions)]
    fn estimate(&self, probe: &Probe) -> Cost;       // memory, time, lossy?
    fn run(&self, ctx: &mut Ctx, input: Inputs, opts: &Options) -> Result<Outputs>;
}
```

`Ctx` carries the progress reporter, cancellation token, resource limits, temp directory, logger and a deterministic mode flag. Tools register themselves at link time with the `inventory` crate, so there is no central list to edit.

### Options as the single source of truth

```rust
#[derive(ToolOptions)]
pub struct CompressOpts {
    /// Target quality, 1-100
    #[opt(default = 75, range = 1..=100)]
    quality: u8,
    /// Downsample images above this DPI
    #[opt(default = 150)]
    max_dpi: u32,
}
```

The derive generates the clap flags, the JSON Schema, the UI form, the MCP tool schema and the docs table. Nothing about options is written twice.

### Planner

The planner treats formats and IRs as graph nodes and tools as weighted edges. `oxi report.docx report.pdf` runs a shortest-path search over cost.

- Lossy steps carry a heavy penalty, so lossless routes win when they exist.
- Speed and peak memory break ties.
- `--explain` prints the chosen route and its cost. `--via <format>` forces an intermediate.
- No route found returns error `E-NO-ROUTE` listing the nearest reachable formats.

### Pipeline executor

- A pipeline is a DAG of tool nodes. It serializes to a YAML or JSON recipe and to the CLI filter string, both ways.
- CPU work runs on a `rayon` pool. Pages, frames and batch files are parallelized; nested parallelism shares one pool.
- A memory-budget semaphore provides backpressure, so a batch of 10,000 files never loads them all at once.
- Formats that allow it stream: CSV, ZIP, TAR, audio, page-at-a-time PDF.
- The core has no async runtime. Shells wrap runs in their own thread pools.
- Cancellation is cooperative and checked per page, frame or chunk.
- Deterministic mode fixes timestamps (`SOURCE_DATE_EPOCH`), IDs and ordering, so identical input gives byte-identical output.

### Events

One event enum feeds every shell: `Started`, `Progress {done, total, unit}`, `Warning`, `Output {path}`, `Finished`. The CLI prints it as NDJSON, bindings deliver it to callbacks, and WASM posts it to the UI.

### Errors

Every error is an `OxiError` with a stable code (`E-PDF-ENCRYPTED`), a message, a hint, a location (page or byte offset) and a source chain. Libraries use `thiserror`; the CLI renders errors with `miette`. Warnings, such as a substituted font, travel on the event channel and never abort a run.

## Format detection and oxi probe

Detection never trusts the file extension. It reads content, returns a format with a confidence score, and uses the extension only to break ties.

### Detection order

1. **Magic bytes** from an in-house signature table covering every supported format.
2. **Container inspection.** ZIP with `[Content_Types].xml` resolves to DOCX, XLSX or PPTX; a `mimetype` entry resolves to ODF or EPUB; an ISO-BMFF `ftyp` box resolves to MP4, HEIC or AVIF.
3. **Text sniffing.** Encoding and BOM, then JSON, YAML, XML, CSV and Markdown heuristics.
4. **Extension** as a tie-breaker. A mismatch between content and extension raises warning `W-EXT-MISMATCH`.

### What probe reports

`oxi probe` is to files what `ffprobe` is to media: one command that says what a file is and what is inside it.

| Family | Fields |
| --- | --- |
| All files | format, MIME, confidence, size, BLAKE3 hash, security flags |
| PDF | version, pages, page sizes, encrypted, forms, signatures, embedded fonts, JavaScript present, attachments, PDF/A conformance claim |
| Images | dimensions, color space, bit depth, ICC profile, EXIF/GPS present, animation frames |
| Office | pages, sheets or slides, author metadata, macros present, external links, embedded objects |
| Archives | entry count, total uncompressed size, compression ratio, encrypted entries, path-traversal entries |
| Audio/video | duration, codecs, sample rate, channels, resolution, frame rate, tags |

Security flags include `macros`, `javascript`, `external-refs`, `zip-bomb-ratio`, `path-traversal`, `gps-location` and `ext-mismatch`. Servers can reject a file on these before doing any work.

```json
{
  "schema_version": 1,
  "format": "pdf",
  "mime": "application/pdf",
  "confidence": 1.0,
  "size": 2481920,
  "blake3": "9f2c…",
  "pdf": { "version": "1.7", "pages": 24, "encrypted": false,
           "forms": true, "signatures": 0, "javascript": false },
  "flags": ["external-refs"]
}
```

## CLI specification

The CLI is the product's public face, so its grammar is designed once and frozen at v1.0. The simplest command converts by file extension, like ffmpeg.

### Grammar

```
oxi <input>... <output>                  # implicit convert: oxi a.docx a.pdf
oxi <family> <action> [inputs] [opts]    # explicit tool:    oxi pdf merge a.pdf b.pdf -o out.pdf
oxi <input> -f "<filter chain>" <output> # pipeline:         oxi scan.pdf -f "ocr:lang=eng | compress:q=70" out.pdf
oxi run <recipe.yaml> [inputs]           # saved pipeline
oxi probe <file> [--json]                # inspect
oxi tools [--family pdf] [--json]        # list tools and options
oxi help <tool>                          # options, examples, limits
oxi mcp                                  # start the MCP server
```

### Inputs and outputs

- Inputs: paths, globs (expanded internally so Windows behaves like Unix), `-` for stdin, `@list.txt` for a file list.
- Outputs: a path, a directory ending in `/`, a template such as `out/{stem}-p{page}.png`, or `-` for stdout.
- Writes are atomic: a temp file is renamed into place on success. A failed run never leaves a half-written file.
- Inputs are never overwritten without `--in-place`. Existing outputs need `-y`.

### Global flags

| Flag | Meaning |
| --- | --- |
| `-o, --output` | Output path or template |
| `-y` | Overwrite existing outputs |
| `-n, --dry-run` | Plan and validate, write nothing |
| `--explain` | Print the planner's route and cost |
| `--json` | NDJSON events on stdout, human text off |
| `-j, --jobs N` | Worker threads, default = CPU count |
| `--mem-limit 2G` | Peak memory budget |
| `--timeout 60s` | Abort a single file after this time |
| `--password` | Prompt for a password, or read `OXI_PASSWORD` |
| `--strip-metadata` | Remove EXIF, author and document metadata |
| `--deterministic` | Byte-identical output for identical input |
| `-q`, `-v`, `-vv` | Quieter or louder logging |

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | Internal error |
| 2 | Usage error |
| 3 | Unsupported format or no conversion route |
| 4 | Corrupt or invalid input |
| 5 | Resource limit exceeded |
| 6 | Password required or wrong |
| 7 | Batch finished with some files failed |
| 130 | Cancelled |

### Machine output

- `--json` emits one event per line with `schema_version`, so scripts and agents never parse human text.
- Every error event carries its stable code, hint and location.

### Stability tiers

- **Stable:** commands and flags listed in `oxi tools --stable`. Frozen within a major version.
- **Experimental:** marked in help output and enabled with `-X`. May change in any minor release.
- Shell completions (bash, zsh, fish, PowerShell) and man pages are generated from the registry at build time.

## Tool catalog by file family

v1.0 ships twelve families. Tool IDs follow `family.verb`, using a fixed verb vocabulary so users can guess commands: `convert`, `merge`, `split`, `compress`, `rotate`, `crop`, `resize`, `extract`, `strip`, `redact`, `sign`, `protect`, `unlock`, `ocr`, `render`, `validate`.

| Family | Formats | v1.0 operations | Main crates |
| --- | --- | --- | --- |
| PDF | PDF, PDF/A | merge, split, reorder, rotate, crop, compress, linearize, watermark, page numbers, redact (true content removal), protect, unlock, metadata, extract text/images/tables/attachments, render to images, images to PDF, fill and flatten forms, annotate, visual signature, OCR layer, PDF/A conversion, validate | `lopdf`, `pdf-writer`, `krilla`, `hayro`, `ocrs` |
| Image | PNG, JPEG, WebP, AVIF, GIF, TIFF, BMP, ICO, QOI, SVG (read) | convert, resize, crop, rotate, flip, compress, strip/edit EXIF, color convert, ICC handling, animated GIF/WebP, SVG to raster, icon and favicon sets, contact sheet, montage | `image`, `zune-image`, `fast_image_resize`, `ravif`, `resvg`, `kamadak-exif` |
| Office documents | DOCX, ODT, RTF, HTML, Markdown, TXT, EPUB | convert between all, render to PDF, extract text/images, find and replace, merge, compare (text diff), template fill with JSON data, word count and stats | `quick-xml`, `zip`, `docx-rs`, `pulldown-cmark`, `typst` |
| Presentations | PPTX, ODP | render to PDF and images, extract text/notes/images, merge decks, export outline | `quick-xml`, `zip`, `oxi-render` |
| Spreadsheets | XLSX, ODS, CSV, TSV, Parquet, JSON | convert between all, merge, split sheets, dedupe, filter, sort, select columns, clean whitespace and encodings, render to PDF, schema inference | `calamine`, `rust_xlsxwriter`, `csv`, `arrow`, `parquet` |
| Audio | WAV, FLAC, OGG/Vorbis, Opus, MP3 (decode), AAC (decode) | convert, trim, concat, normalize loudness (EBU R128), resample, channel mix, fade, tags read and write, waveform image | `symphonia`, `hound`, `rubato`, `lofty`, `ebur128` |
| Video | MP4, WebM, MKV, GIF | trim, concat, extract audio and frames, GIF to video and back, thumbnails; encoding via AV1 natively and platform encoders through plugins | `rav1e`, `mp4`, `matroska`, WebCodecs in browser |
| Archives | ZIP, TAR, GZ, BZ2, XZ, ZSTD, 7z, RAR (extract) | create, extract, list, convert between formats, encrypt (AES ZIP), test integrity | `zip`, `tar`, `flate2`, `ruzstd`, `lzma-rs`, `sevenz-rust` |
| Data | JSON, YAML, TOML, XML, CSV, NDJSON | convert, format, minify, validate against JSON Schema, query (JSONPath), diff, merge | `serde_json`, `serde_yaml`, `toml`, `quick-xml`, `jsonschema`, `similar` |
| Fonts | TTF, OTF, WOFF, WOFF2 | convert, subset, inspect glyph coverage, rename family | `skrifa`, `ttf-parser`, `allsorts` |
| Security | any file | hash (BLAKE3, SHA-2), encrypt and decrypt (age), verify checksums, secure metadata strip | `blake3`, `age`, RustCrypto |
| Text | TXT, encodings | encoding detect and convert, line endings, word count, diff | `encoding_rs`, `chardetng`, `similar` |

Local AI tools (OCR models, background removal, upscaling, speech to text) ship in the `ml` feature. Models download once on first use, show their size before downloading, and run with `candle` on CPU or GPU.

## Office rendering engine

Office-to-PDF fidelity decides whether Oxibench replaces LibreOffice-headless in developers' Docker images. It is the hardest part of the project, so it gets its own crate, corpus and quality gate.

### Pipeline

1. **Parse.** DOCX and ODT are ZIP containers of XML. `quick-xml` streams them into the `Doc` IR: styles resolved, numbering expanded, sections and headers attached.
2. **Lay out.** `oxi-typst-bridge` builds Typst content through the `typst` crate's API, not by generating Typst text. Typst handles line breaking, hyphenation, tables, footnotes and pagination.
3. **Write.** `typst-pdf` produces the PDF with fonts subset and embedded.

PPTX does not flow, so slides map straight to the `Pages` IR with absolute positions and render through `oxi-render`. XLSX to PDF paginates each sheet's print area into Typst tables.

### Fonts decide fidelity

Line breaks and page counts change when font metrics differ. Oxibench bundles metric-compatible open fonts and substitutes by name.

| Requested font | Substitute | License |
| --- | --- | --- |
| Calibri | Carlito | OFL |
| Cambria | Caladea | Apache-2.0 |
| Arial, Helvetica | Liberation Sans | OFL |
| Times New Roman | Liberation Serif | OFL |
| Courier New | Liberation Mono | OFL |
| Other scripts | Noto family | OFL |

Every substitution emits warning `W-FONT-SUBSTITUTED`. Users can add font directories with `--font-dir`.

### Fidelity scope

- **v0.5:** paragraph and character styles, lists, tables with merged cells, inline images, headers and footers, sections and page setup, footnotes, cached field results (TOC, page numbers), hyperlinks.
- **v1.0:** floating images with text wrap, text boxes, columns, charts drawn from their cached images, tracked changes rendered as accepted.
- **Fallback:** SmartArt, OLE objects and equations use the cached image the authoring app stored in the file. Macros are never run.

### PDF to DOCX

The reverse direction groups glyphs into lines, lines into blocks, detects columns and reading order, and finds tables from ruling lines and alignment. The result fills the `Doc` IR and writes out as DOCX. Scanned pages run OCR first.

### Quality gate

A corpus of real DOCX, XLSX and PPTX files is rendered by Oxibench and compared page by page against reference PDFs exported from Microsoft Office and LibreOffice. The comparison uses SSIM plus page-count and text-position checks. Oxibench is called a drop-in replacement only when the median page SSIM reaches 0.95 and page counts match on 95% of files.

Build a two-week spike on this pipeline in month 1, before anything else depends on it.

## Bindings: C ABI, Python, Node, WASM

Every binding exposes the same two calls: run a recipe, and probe a file. Keeping the surface this narrow means new tools appear in every language without binding changes.

### C ABI (liboxi)

```c
oxi_engine *oxi_engine_new(const char *config_json);
int oxi_run(oxi_engine *e, const char *recipe_json,
            oxi_event_cb on_event, void *user_data);
int oxi_probe(oxi_engine *e, const char *path, char **out_json);
void oxi_string_free(char *s);
void oxi_engine_free(oxi_engine *e);
```

- Opaque handles, integer return codes matching CLI exit codes, JSON for everything structured.
- `catch_unwind` at every exported function, so a Rust panic never crosses into C.
- The header is generated by `cbindgen`. The ABI version is in the SONAME and changes only on major releases.

### Python

```python
import oxi
oxi.convert("report.docx", "report.pdf")
info = oxi.probe("scan.pdf")
oxi.Pipeline("scan.pdf").ocr(lang="eng").compress(quality=70).save("out.pdf")
```

- Built with PyO3 and maturin as abi3 wheels for Linux (glibc and musl), macOS and Windows, x64 and arm64.
- Releases the GIL while running. Raster outputs can be returned as NumPy arrays without copying.

### Node

```js
import { convert, probe } from "@oxibench/oxi";
await convert("report.docx", "report.pdf");
```

- Built with napi-rs, shipped as prebuilt platform packages so `npm install` never compiles.
- Work runs on the libuv thread pool and returns Promises. Buffers and streams are accepted as inputs.

### WASM

- `@oxibench/wasm` runs inside a Web Worker and talks to the page with a typed message protocol.
- Each family is a separate `.wasm` module loaded on first use. The core module stays under 2 MB gzipped.
- Files move as transferable ArrayBuffers, never copied. Large files stream through the Origin Private File System.
- Threads use `wasm-bindgen-rayon` when the page is cross-origin isolated, and fall back to one thread when it is not.

### Rust

The `oxi` facade crate is the Rust API. It stays below 1.0 longer than the CLI, so internals can change while the CLI and C ABI stay frozen.

## Web app, desktop app and MCP server

The web and desktop apps are one Dioxus codebase over the same engine. The MCP server is a CLI subcommand. None of them contain format logic.

### The workbench interface

1. **Drop a file.** It is probed instantly and its type, pages and flags appear.
2. **See every action for that type**, grouped by intent: convert, edit, organize, secure, extract. Actions that cannot apply are hidden.
3. **Preview.** PDF pages render through `hayro`; images, sheets and text preview natively.
4. **Chain actions** into a pipeline. The pipeline view shows the matching CLI command and recipe YAML, which teaches users the CLI.
5. **Batch.** Drop a folder and the same pipeline runs across every file, with a progress queue.

Every tool form is generated from its option schema, so the UI never falls behind the engine.

### Web

- Static files on a CDN. No backend.
- Installable PWA that works offline after the first load.
- Headers: `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` for threads, `Content-Security-Policy: connect-src 'self'` so the page cannot send files anywhere.
- No analytics on file activity. Page-level counts only, from a self-hosted, cookie-free counter, or none.
- One landing page per task ("Compress PDF", "DOCX to PDF") that loads the full app with that tool open.

### Desktop

- Dioxus desktop on Windows, macOS and Linux, signed and notarized.
- File associations, "Open with Oxibench", and Explorer/Finder context-menu actions such as "Convert to PDF".
- Watch folders: files dropped into a folder run through a saved pipeline automatically.
- No browser memory ceiling: multi-gigabyte files and large batches run natively.
- Updates are signed and verified offline. The update check is the only network call, and users can turn it off.

### MCP server

- `oxi mcp` speaks MCP over stdio. Each registry tool becomes an MCP tool with its generated schema.
- Access is limited to directories passed with `--allow-dir`. Paths outside them are refused.
- Tools return output paths and probe JSON, not raw bytes, to keep agent context small.
- Every tool supports `dry_run`, so an agent can show the plan before writing files.

## Security model for untrusted input

Oxibench will run on servers processing files uploaded by strangers, so security is a headline feature, not a checklist. The attacker's goals are code execution, denial of service, reaching the network or file system, and leaking data hidden in documents.

### Memory safety

- `#![forbid(unsafe_code)]` in every format crate.
- `unsafe` is allowed only in `oxi-io` and SIMD kernels, each block with a `// SAFETY:` comment and two reviewers.
- `cargo-geiger` counts unsafe usage in dependencies; the count is published per release.

### Resource limits

Limits are on by default in the library and overridable per run.

| Limit | Default |
| --- | --- |
| Input size | 2 GB |
| Decoded pixels per image | 268 million |
| Pages per document | 10,000 |
| Decompression ratio | 100:1 |
| Total decompressed bytes | 4 GB |
| XML and object nesting depth | 64 |
| Archive entries | 100,000 |
| Wall time per file | none in CLI, 60 s in library |

Hitting a limit returns exit code 5 and error `E-LIMIT-<name>`.

### No outside access

- XML external entities and DTD fetching are disabled.
- Remote images in DOCX, HTML and SVG are never fetched. Linked files are reported in probe, not followed.
- PDF JavaScript, launch actions and Office macros are never executed.
- Fonts come from bundled files and `--font-dir` only.

### Archive safety

- Paths containing `..` or absolute roots are rejected (zip-slip).
- Symlinks are not followed by default.
- Extraction refuses to overwrite existing files unless `-y` is set.

### Fuzzing and supply chain

- One `cargo-fuzz` target per parser, run continuously and enrolled in OSS-Fuzz.
- `cargo-deny` for advisories and licenses, `cargo-vet` for audited dependencies, a pinned toolchain.
- Reproducible builds, a CycloneDX SBOM, Sigstore-signed release artifacts and SLSA provenance.

### Sandboxing

- `oxi --sandbox` applies Landlock and seccomp on Linux, limiting the process to its input and output paths.
- WASM is sandboxed by the browser already.

### Disclosure

`SECURITY.md` gives a private reporting address and a 90-day disclosure policy. Fixes ship as GitHub Security Advisories with CVE IDs.

## Performance engineering

Speed is a marketing claim, so it is measured on every pull request against the tools Oxibench replaces. A change that slows a tracked benchmark by more than 5% fails CI.

### Budgets

| Measure | Budget |
| --- | --- |
| CLI cold start (`oxi --version`) | under 20 ms |
| Default static binary | under 48 MiB (44.2 MiB on 2026-12-23) |
| Docker image (distroless) | under 55 MB |
| WASM core module | under 2 MB gzipped |
| Each WASM family module | under 3 MB gzipped, models excluded |
| Peak memory, 500-page PDF compress | under 300 MB |

### Techniques

- **Build profiles.** Release uses `lto = "fat"`, `codegen-units = 1`, `opt-level = 3`. The CLI uses `panic = "abort"`; the library keeps unwinding so the C ABI can catch panics. WASM builds use `opt-level = "z"` plus `wasm-opt`.
- **SIMD.** Use crates with SIMD paths (`fast_image_resize`, `zune-*`) and runtime CPU dispatch through `multiversion`, so one binary is fast on every x64 and arm64 CPU.
- **Streaming and mmap.** Read inputs with `memmap2`; process PDFs page at a time; stream CSV, archives and audio.
- **Parallelism.** One `rayon` pool per process. Batch mode parallelizes across files first, then within files.
- **Allocator.** `mimalloc` in the CLI and Docker image.
- **Lazy startup.** The registry builds lazily, and fonts and models load on first use.

### Benchmarks

- `criterion` micro-benchmarks for every codec.
- An end-to-end suite runs the same jobs through Oxibench, ImageMagick, qpdf, Ghostscript, pandoc and LibreOffice-headless on the same machine.
- It reports wall time, peak memory and output size, and publishes results to the docs site on every release. Losses are published too.

## Testing and quality

A file tool earns trust only by handling the ugly files people actually have. The test corpus is therefore a core asset, built from day one and grown with every bug report.

### Test layers

| Layer | What it checks | Tooling |
| --- | --- | --- |
| Unit | Each tool's logic and option validation | `cargo test`, `nextest` |
| Property | Round trips stay lossless where promised (PNG → Raster → PNG gives identical pixels) | `proptest` |
| Golden | Corpus files produce expected outputs; text compared exactly, visuals compared perceptually | `insta`, SSIM, pixel diff |
| Differential | Output matches reference tools within tolerance | Scripts against qpdf, ImageMagick, LibreOffice |
| CLI | Commands, flags, exit codes and JSON events | `trycmd`, `insta` snapshots |
| Bindings | Same scenarios from Python, Node, C and browser | `pytest`, `vitest`, Playwright |
| Fuzz | Parsers never panic, hang or exceed limits | `cargo-fuzz`, OSS-Fuzz |

### The corpus

- Real-world files from public corpora (such as Govdocs1) and contributed files, each with a recorded license.
- Deliberately broken files: truncated, wrong extension, malformed XML, zip bombs, recursive PDFs.
- Every bug fix adds the file that triggered it.
- Stored with git-lfs. A small "smoke" subset runs on every PR; the full corpus runs nightly.

### CI matrix

Linux x64 and arm64 (glibc and musl), macOS x64 and arm64, Windows x64 and arm64, and `wasm32` in headless Chrome, Firefox and Safari.

### Merge gate

A pull request merges only when all of these pass:

- `rustfmt` and `clippy -D warnings`
- Unit, property, golden and CLI tests
- 60 seconds of fuzzing on any touched parser
- No benchmark regression over 5%
- `cargo-deny` licenses and advisories
- Docs build, with the changed tool's page regenerated

## Release, distribution and versioning

A developer should be able to install `oxi` in one command from whatever package manager they already use. Every channel below is fed by one automated release pipeline.

### Channels

| Audience | Channel | Command |
| --- | --- | --- |
| Any developer | Install script | `curl -fsSL https://oxibench.foysalplanck.workers.dev/install.sh \| sh` |
| Rust | crates.io | `cargo install oxi` |
| macOS and Linux | Homebrew | `brew install oxi` |
| Windows | winget, Scoop | `winget install oxi` |
| Linux distros | apt and rpm repos, AUR, Nix | `apt install oxi` |
| Containers | GHCR, Docker Hub | `docker run ghcr.io/oxibench/oxi` |
| CI | GitHub Action | `uses: oxibench/setup-oxi@v1` |
| Python | PyPI | `pip install oxibench` |
| JavaScript | npm | `npm i @oxibench/oxi` |
| Browser | npm | `npm i @oxibench/wasm` |
| Everyone else | Desktop installers, web app | oxibench.foysalplanck.workers.dev |

GitHub Releases carries static binaries for every target, with checksums, Sigstore signatures, SBOM and provenance.

### Cadence

- Minor release every 6 weeks, patch releases as needed, nightly builds from `main`.
- Each major version gets 12 months of security fixes after the next major ships.
- Changelogs are generated from conventional commits with `git-cliff`, and every release note lists breaking changes first.

### What semver covers

| Surface | Versioning rule |
| --- | --- |
| CLI stable tier | Frozen within a major version |
| JSON events and probe output | `schema_version` field; fields are only added within a major |
| C ABI | SONAME bump on breaking change, majors only |
| Python and Node APIs | Semver, deprecations warn for one minor before removal |
| Rust facade crate | Pre-1.0 may change in minors; documented in the changelog |
| Recipe YAML | `version` key; old versions keep running |

## Dependency and licensing policy

Oxibench is licensed MIT OR Apache-2.0 so any company can embed it. One copyleft dependency in the default build would destroy that promise, so `cargo-deny` enforces this policy on every build.

| Category | Licenses | Default build |
| --- | --- | --- |
| Allowed | MIT, Apache-2.0, BSD-2/3-Clause, ISC, Zlib, Unicode-3.0, CC0 | Yes |
| Allowed, file-level copyleft | MPL-2.0 | Yes, unmodified |
| Fonts | OFL-1.1, Apache-2.0 | Yes |
| Banned from default | GPL, LGPL, AGPL, SSPL, non-commercial licenses | No; only in separately shipped `plugins-native` builds |

### Patent-encumbered codecs

H.264, HEVC and AAC encoding stay out of the default build. They are reached through the platform's own licensed encoders: WebCodecs in browsers, VideoToolbox on macOS, Media Foundation on Windows.

### Adding a dependency

A new crate needs a PR note covering:

- License, checked by `cargo-deny`.
- Maintenance: recent releases, more than one maintainer or a clear owner.
- Unsafe usage, from `cargo-geiger`.
- Binary size added, measured with `cargo-bloat`.
- Whether a smaller crate or 200 lines of our own code would do.

Audited crates are recorded with `cargo-vet`.

### ML models

Only models with permissive weight licenses are distributed. Each model's source, license and size is listed in `MODELS.md`.

### Contributions

Contributors sign off commits under the Developer Certificate of Origin (DCO). No CLA, so contributing stays easy.

## Engineering guidelines and coding standards

These rules keep a large codebase consistent enough that contributors can add a tool without reading the whole engine.

### Rust code

- Rust 2024 edition. Minimum supported Rust version is the current stable minus two releases.
- `rustfmt` defaults. `clippy` with `-D warnings` plus selected pedantic lints, configured once in the workspace.
- No `unwrap`, `expect` or `panic!` in library code (`clippy::unwrap_used` denied outside tests). Every failure is an `OxiError` with a stable code.
- No global state. Configuration travels in `Ctx`.
- Public items have doc comments with a runnable example. `missing_docs` is denied in public crates.
- Prefer plain functions and enums over trait hierarchies. Add a generic only when two real callers need it.

### Naming

- Tool IDs are `family.verb` with verbs from the fixed vocabulary in the tool catalog. New verbs need a design review.
- Option names are lowercase kebab-case on the CLI (`--max-dpi`) and snake\_case in recipes and bindings (`max_dpi`), generated from one definition.
- Error codes are `E-<FAMILY>-<REASON>`; warnings are `W-<FAMILY>-<REASON>`. Codes never change meaning once released.

### Messages

Every error says what happened, why, and what to do next.

```
error[E-PDF-ENCRYPTED]: report.pdf is password-protected
  hint: pass --password, or set OXI_PASSWORD
```

### Definition of done for a new tool

A tool is complete only when it has all of these:

1. `#[derive(ToolOptions)]` options with defaults, ranges and doc comments.
2. At least three golden tests, including one malformed input.
3. A fuzz target if the tool parses bytes.
4. A criterion benchmark if the tool runs on hot paths.
5. Limits respected and progress reported per page, frame or chunk.
6. A generated docs page with CLI, Python and Node examples, lossiness notes and limits.
7. A working run in the WASM build, or a documented reason it is desktop-only.

### Reviews and commits

- One approval for ordinary changes. Two for `unsafe`, the C ABI, security limits or the CLI stable tier.
- Conventional commits (`feat(pdf): add linearize`), squash-merged.
- Design changes to the core, CLI grammar or ABI start as a short RFC in `docs/rfcs/` before code.

## Roadmap, milestones and launch metrics

v1.0 ships about nine months after work starts. Each phase ends at a gate, and the next phase does not start until the gate passes.

&#91;embedded content: Roadmap to v1.0 · 5 phases, 3 gates\]

The Office phase is highlighted because its fidelity gate decides whether Oxibench replaces LibreOffice-headless.

### Launch metrics

These are planning targets for 12 months after v1.0, reviewed every release.

| Metric | Target |
| --- | --- |
| GitHub stars | 20,000 |
| Monthly package downloads (crates.io, PyPI, npm) | 500,000 |
| Monthly Docker pulls | 250,000 |
| Homebrew installs per 30 days | 10,000 |
| Office corpus median page SSIM | at least 0.95 |
| Open critical security issues | 0 |

### Launch sequence

1. **v0.1:** Show HN, r/rust and This Week in Rust, led by the benchmark table and the "one binary replaces six tools" Dockerfile.
2. **v0.2:** Migration guides for ImageMagick, qpdf, Ghostscript and pandoc users; PRs to open-source projects that shell out to them.
3. **v0.5:** A technical write-up on rendering DOCX through Typst, with the public fidelity scores.
4. **v1.0:** Product Hunt for the web and desktop apps; MCP server listed in agent tool directories.

## Risks and mitigations

The biggest risk is Office fidelity. Without it, Oxibench is a nicer ImageMagick rather than the tool that replaces a whole stack.

| Risk | Effect | Mitigation |
| --- | --- | --- |
| Office-to-PDF fidelity falls short | Developers keep LibreOffice; the core pitch weakens | Typst spike in month 1; public fidelity scores; optional LibreOffice bridge in `plugins-native` as a fallback |
| Scope grows faster than quality | Many shallow tools, nothing trusted | Ship family by family; the definition of done applies to every tool; tool count is never a goal |
| Pure-Rust gaps (HEIC decode, H.264 and MP3 encode, RAR create) | Popular conversions missing | Platform codecs through plugins; document gaps openly |
| A parser security bug | Lost trust from server users | Forbidden unsafe, limits on by default, continuous fuzzing, fast advisories |
| A copyleft dependency slips in | The permissive-license promise breaks | `cargo-deny` on every build; banned list in CI |
| One maintainer, burnout | Project stalls | Good-first-issue backlog, documented tool template, GitHub Sponsors, early co-maintainers |
| Browser memory limits | Web app fails on large files | OPFS streaming; route large jobs to desktop and CLI with a clear message |
| Web-only competitors with more tools | Consumers choose them for one-off tasks | Compete on CLI, library, Docker and desktop, which web-only tools do not offer |
