# Rust audit fixes (2026-12-22)

Findings from `audit-2026-12-22.md`: 1, 6, 7, 8, 12, 20, 24, 25, 26, 27, 28.

Verified by `cargo clippy -p <crate> --all-targets -- -D warnings` and
`cargo test -p <crate>` for oxi-render, pdf, sheet, slides, office, io, image,
video, detect, mcp, oxi, cli, capi, py, node and wasm. The wasm dist was not
rebuilt.

## Behaviour that changed

- `pdf.redact` also removes form values, matching comments, hidden text copies,
  XFA, accessibility tags and page thumbnails, and with `text` cleans titles,
  bookmarks and XMP (`crates/oxi-pdf/src/redact.rs`).
- `pdf.protect` with a `no_*` limit and no owner password uses a random one.
- `sheet.strip`, `slides.strip`, `office.strip` blank author names. DOCX comment
  text is still removed, as before; the empty comments now stay.
- `pdf.strip` removes comment author names and `AF` file links.
- `--in-place` keeps permissions and writes through symlinks.
- `--via` accepts options of the second conversion.

## Follow-up: leftover privacy gaps (2026-12-22)

- `image.strip` cuts everything after the JPEG end marker (motion video, MPF
  images) with a warning, and removes MPF, JFXX thumbnails, APP11/JUMBF, PNG
  `caBX` and WebP `C2PA`. Pixel data is copied unchanged.
- The office, sheet and slides strips remove preview thumbnails and their list
  entries, and remove comment dates as well as names (OOXML and ODF). ODT comment
  text is blanked like DOCX; other comment text is kept.
- `pdf.redact` searches annotation appearance streams and layer names, and
  removes document JavaScript.
- Checked with python `zipfile`/XML parsing, `textutil`, `qlmanage -t` (docx,
  xlsx, PDF), `pdftotext`, `pdfinfo -js` and `sips` (JPEG pixels identical).

## Left

- `pdf.redact` does not search images, vector drawings or attachments.
- `image.strip` has no lossless path for HEIC or AVIF, so motion video and C2PA
  blocks in those containers are not handled separately (AVIF is re-encoded;
  HEIC cannot be written).
- `qlmanage` timed out on the slides sample before and after stripping, so the
  PPTX was checked by parsing only. Nothing was opened in Word, Excel,
  PowerPoint or Acrobat.
