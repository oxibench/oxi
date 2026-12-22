# Engine and conversions: overhaul record

Area: `engine` (every crate except `oxi-core` and `oxi-schema`, the wasm build, `site/engine/`,
`stage-engine.mjs`, `test-engine.mjs`, `test-convert.mjs`, `dev/convert-*.mjs`, `dev/heic-check.mjs`).

## Audit (2026-12-20)

Baseline before any change: `convert-matrix` pairs 465/465, chains 320/320, invalid inputs 168/168,
screen 10/10 (10 known gaps: spreadsheet title/author). Module sizes from `crates/oxi-wasm/dist/manifest.json`.

Prioritised problems found, with evidence:

1. **78 offered conversions download the 15.9 MB `all` module.** The matrix's `module` field shows PNG, JPEG,
   WebP, TIFF, GIF, BMP, ICO, QOI → PDF; DOCX, ODT, RTF, HTML, Markdown, EPUB, TXT → PNG, JPEG, WebP, SVG;
   XLSX, ODS, CSV, TSV → PDF, HTML, Markdown; PPTX, ODP → PNG, JPEG; SVG → PDF, TIFF, BMP, ICO, QOI, GIF;
   AVIF ↔ BMP, GIF, ICO, QOI, TIFF; BMP, GIF, ICO, QOI, TIFF → SVG all ran in `all`. PDF → WebP ran in
   `ml` (5.2 MB). A one-photo PNG → PDF took a 15.9 MB download. Cause: no family module registered the
   few tools those routes need (`pdf.encode.raster` was meant to be in `pdf-render` but was never registered).
2. **Every module carries `core`'s user tools.** `jsonschema` (with `fancy-regex`), `similar` and `age` are
   about 1.3 MB of code (~0.5 MB gzipped) in each of the 17 modules, though only `core` ever runs those tools
   (the worker picks the smallest module that has a tool, and `core` is the smallest).
3. **JPEG → PDF re-encodes the photo losslessly.** The route was decode → `pdf.encode.raster` (Flate), so a
   3 MB phone photo became a PDF many times larger, and the EXIF data and ICC profile were dropped.
4. **ICC profiles are dropped on images → PDF.** `raster_to_xobject` always wrote `DeviceRGB`/`DeviceGray`.
5. **Over-budget modules** (3 MB gzipped budget): office-pdf 9.86, ml 5.15, pdf-render 3.46, video 3.44,
   pdf-office 3.03. office-pdf is Typst: `typst-library` has no feature flags, so its plugin runtime (wasmi,
   ~0.9 MB code), bibliography engine (hayagriva/citationberg, ~0.6 MB) and built-in data (10.5 MB data
   segment) cannot be switched off without patching Typst.
6. **Slides → PNG through `all` rendered at 150 dpi, the slides module's own vector path at 96 dpi.**
   The render edge's default made a 10 in slide 960 px wide.
7. Legacy inputs that common converters take are not read at all: XLS (Excel 97–2003), PSD, TGA, PNM.
8. No AAC/M4A encoder (no maintained pure-Rust AAC encoder exists): WAV → M4A is not offered.
9. PPTX ↔ ODP is not offered (the slides family has decoders only).
10. Spreadsheet title/author lost on every conversion (frozen `Table` IR has no metadata): known, blocked.

## Changes

### Every offered conversion runs in a family module (items 1, 6)
- `crates/oxi-wasm/Cargo.toml`, `src/shell.rs` (`registry`, `register_pdf`, `register_image`):
  - `pdf-render`: every raster decoder, PNG/JPEG/WebP encoders, `pdf.encode.raster`, `pdf.convert.jpeg-pdf`.
  - `office-pdf`: hayro's PDF → raster/SVG edges (Typst links hayro anyway), PNG/JPEG/WebP encoders, the sheet family.
  - `sheet`: the office family's HTML and Markdown encoders only (`oxi_office::codecs::register_web_encoders`).
  - `slides`: PNG/JPEG/WebP encoders (pages → vector → raster).
  - `image-avif`: every raster codec plus AVIF, images → PDF. `image-svg`: every raster encoder, the vector
    decoder and the render family (SVG → PDF). `image-trace`: every raster decoder.
- `oxi-render`: the vector → raster edge defaults to 150 dpi like PDF → raster, so a slide is the same size whichever module converts it.
- New helpers: `oxi_image::register_decoders`, `oxi_data::register_codecs`, `oxi_text::register_prober`,
  `oxi_office::codecs::register_web_encoders`.
- Dev tools: `crates/oxi-wasm/examples/plan_route.rs` (print a module's route for `from>to`),
  `examples/run_job.rs` (run a job natively with a module's registry).

### Core tools only in `core` (item 2)
- New `base` feature (detection, probes, data codecs and table bridges); `core` = `base` + data/text/crypto tools.

### JPEG → PDF without re-encoding, ICC kept (items 3, 4)
- `crates/oxi-pdf/src/jpeg.rs`: `pdf.convert.jpeg-pdf` puts the JPEG's bytes on the page (`DCTDecode`), turns the page
  for EXIF orientation with the image matrix, keeps an ICC profile as `ICCBased`, uses the JFIF resolution, and strips
  EXIF/XMP/IPTC/comments with `strip_metadata`. CMYK, 12-bit, lossless, arithmetic and hierarchical JPEGs are decoded
  and stored losslessly instead. Corrupt input: `E-PDF-JPEG-CORRUPT`.
- `render.rs`: images → PDF write an `ICCBased` colour space when the raster has a matching profile.

### Legacy inputs: Excel, Word 97-2003, Photoshop, TGA, Netpbm (item 7)
- `crates/oxi-detect/src/extra.rs` (new): formats outside the frozen table (`xls`, `doc`, `ppt`, `psd`, `tga`, `pnm`)
  with their extensions; `container::ole2` tells Excel, Word and PowerPoint compound files apart by their stream
  names; `magic.rs` sniffs OLE2 and `8BPS`. `oxi-wasm` lists them in every module's manifest `formats`.
- `crates/oxi-sheet/src/xls.rs` (new): `sheet.decode.xls`, BIFF8 in an OLE2 file with our own compound-file reader
  (strings, shared strings across CONTINUE records, numbers, RK/MULRK, booleans, errors, cached formula results,
  dates from built-in and custom formats, 1904 mode). Excel 95 (`E-SHEET-XLS-OLD`) and encrypted workbooks
  (`E-SHEET-XLS-ENCRYPTED`) are refused plainly. Checked against a workbook LibreOffice writes.
- `crates/oxi-office/src/doc.rs`, `cfb.rs` (new): `office.decode.doc` (lossy) reads the piece table, stylesheet,
  character and paragraph property pages, list tables, fonts, first-section page setup and summary information:
  headings, bold/italic/underline/strike/small caps, sub/superscript, size, colour, highlight, font, alignment,
  indents, spacing, page breaks, tables, numbered and bulleted lists (nested), hyperlinks, field results, title and
  author. Pictures, footnotes, comments, text boxes and headers/footers are left out with a warning.
  Word 6/95 (`E-OFFICE-DOC-OLD`) and encrypted files (`E-OFFICE-DOC-ENCRYPTED`) are refused plainly. The office
  prober reports a DOC's title, author, macros and encryption. Fixture: `tests/fixtures/rich.doc` (LibreOffice).
- `crates/oxi-image/src/legacy.rs` (new): `image.decode.psd` (the flattened composite: 8/16-bit greyscale, RGB,
  CMYK, indexed, duotone; raw or PackBits; transparency only when the layer count says the composite has it; ICC
  profile and resolution kept), `image.decode.tga` and `image.decode.pnm` (the `image` crate's pure-Rust decoders
  behind header checks).

### Tool steps the site adds run in the module it picks
- `office-pdf` now has `pdf.render` and `pdf.to-svg` (document → PNG/JPEG/WebP ran in `all`; document → SVG failed
  with `E-NO-ROUTE` because `render.to-svg` needs Pages, which no document decoder makes).
- The render family's tools are registered only where something makes Pages or vectors (`slides`, `image-svg`),
  so `office-pdf` no longer looks like the right module for `render.to-svg`.
- `image-avif` and `image-svg` have `image.resize` (`oxi_image::register_resize`), which the site adds for → ICO.

### Checks
- `site/scripts/dev/convert-matrix.mjs`: fails any offered pair that runs in `all` (the "weigh" check); the 11 pairs
  that still do only because of `site/convert.js` tool steps are listed as known gaps. Fixtures are kept in memory
  (another agent's temp sweep deleted them mid-run). New fixtures: PSD, TGA, PPM, and XLS when LibreOffice is installed.
- `site/scripts/dev/convert-matrix-extra.mjs` (new): manifest extension maps and routes for XLS/DOC/PSD/TGA/PNM,
  real conversions with content checks, probes, truncated inputs refused with a code, JPEG → PDF size and `DCTDecode`.
- `site/scripts/test-engine.mjs`: output names follow the site's new suffixes (`-trimmed`, `-clean`, `-compressed`,
  `-faded`, `-tagged`).

### Module sizes (gzipped, MB, before → after)
core 1.64 → 1.64 · image 2.56 → 1.45 · image-avif 2.74 → 2.10 · image-svg 2.87 → 2.88 · image-trace 2.42 → 1.40 ·
pdf 2.68 → 1.64 · pdf-render 3.46 → 2.54 · office 2.01 → 1.21 · office-pdf 9.86 → 10.32 · pdf-office 3.03 → 2.31 ·
slides 2.69 → 1.77 · sheet 1.88 → 0.80 · archive 1.95 → 0.85 · font 2.49 → 1.38 · audio 2.77 → 1.67 ·
video 3.44 → 2.32 · ml 5.15 → 4.12 · all 15.9 → 15.96. office-pdf grew by the sheet family and the PDF raster/SVG
tools it now needs, so those conversions no longer fall back to the 15.9 MB `all`.

## Verification
- Before the fixes, on the old engine: the weigh check failed 75 pairs; `convert-matrix-extra` 5/39.
- After the fixes, on the new engine:
  - `convert-matrix --chains all`: pairs 465/465, chains 4083/4083, invalid inputs 180/180, screen 10/10, fixtures 8/8,
    63 known gaps (52 spreadsheet title/author, 11 `site/convert.js` tool steps).
  - `convert-matrix-extra`: 48/48.
  - `test-engine`: headers mode 91/91, plain mode 92/92.
- `cargo fmt`, `clippy --all-targets -D warnings` and `test` clean for oxi-image (148), oxi-detect (21), oxi-sheet (141),
  oxi-office (139), oxi-data (54), oxi-text (22), oxi-pdf (158), oxi-render (74), oxi-wasm (22).

## Left
- `site/convert.js` (not mine) must use `render.rasterize` for slides → PNG/JPEG/WebP and `pdf.to-svg` for documents
  and sheets → SVG; until then those 11 pairs download `all`. It also needs `F` entries (and OLE2/`8BPS` sniffing)
  before XLS, DOC, PSD, TGA and PNM are offered on the site; the engine and manifest are ready.
- PPT is detected and probed but not converted. PPTX ↔ ODP is not offered (no slides encoders).
- DOC: pictures, footnotes, comments, text boxes and headers/footers are left out (with a warning).
- No AAC encoder in pure Rust: WAV → M4A is not offered.
- office-pdf (10.3 MB) and ml (4.1 MB) stay over the 3 MB budget: Typst's built-in data and plugin runtime cannot be
  switched off without patching Typst; ml is model runtime code.
- Spreadsheet title/author: blocked by the frozen `Table` IR.

## 2026-12-22

- `oxi-office`: heading bookmarks in DOCX (`w:bookmarkStart`) and ODT (`text:bookmark`), so contents links jump; ODT number
  formats and bullets come from the document; nested bullet shapes survive DOCX. Tests: `tests/anchors_lists.rs`.
- `site/convert.js` now offers XLS, DOC, PSD, TGA and PNM (told apart by content) and uses `render.rasterize`,
  `render.to-svg` and `pdf.to-svg`. `convert-matrix`: 540/540 pairs, 320/320 chains, 183/183 invalid inputs, 9 known gaps.
