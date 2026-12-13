# DOCX to PDF fidelity (`office.encode.pdf`)

The path is DOCX → `Doc` (oxi-office) → Typst markup → PDF (this crate). This
file lists what survives. "Faithful" means the feature is laid out as Word lays
it out, give or take line-breaking differences; "approximated" means it is
present but looks different; "dropped" means it does not appear.

**Quality gate.** The spec's SSIM ≥ 0.95 gate against Word or LibreOffice
renderings **was not measured**: neither Microsoft Office nor LibreOffice is
installed on this machine, so there are no reference renderings to compare
against. The statements below come from the code and the tests in
`tests/pdf.rs`, not from visual comparison.

## Laid out faithfully

- Page size, margins, number of columns (first section only).
- Headers and footers (one of each, the default ones), including PAGE and
  NUMPAGES fields.
- Headings (levels 1–6) and heading outline.
- Paragraph alignment (left, centre, right, justified), left and right
  indents, first-line indent, space before and after, keep-with-next,
  page-break-before.
- Bold, italic, underline, strikethrough, superscript, subscript, font size,
  text colour, highlight/shading colour.
- Fonts that are bundled (Liberation, Carlito, Caladea) or found in
  `--font-dir`; Calibri, Cambria, Arial, Times New Roman and Courier New are
  replaced by their metric-compatible substitutes, so line breaks and page
  counts stay close. Each substitution emits `W-FONT-SUBSTITUTED` once.
- Ordered and unordered lists, nested, with start numbers.
- Tables: column widths, header rows (repeated on each page), horizontal and
  vertical merges, cell fills, cell alignment.
- Inline PNG, JPEG, GIF, WebP and SVG images at their stored size (scaled down
  to fit the text width).
- Hyperlinks (http, https, mailto, ftp, tel), footnotes, manual page breaks,
  line breaks.
- Document title, author and keywords (unless `strip_metadata`).

## Approximated

- Line spacing: Word's "multiple" spacing is mapped onto Typst leading with a
  linear formula; exact and at-least spacing become a multiple.
- Space between paragraphs: Word adds "after" of one paragraph to "before" of
  the next; Typst uses the larger of the two.
- List numbering formats: every ordered level uses `1.` and every bullet level
  Typst's default bullets; Word's `a.`, `i.`, custom bullets and indents are
  not carried over.
- Hanging (negative first-line) indents become Typst hanging indents.
- Small caps rely on the font's `smcp` feature; the bundled fonts have none,
  so Typst synthesises them.
- Table borders: one thin grey border for every table; Word's border styles,
  widths and colours are not carried over. Vertical cell alignment is top.
- Code blocks use a light grey box and Liberation Mono; quotes use Typst's
  block quote style.
- Horizontal rules are a thin grey line.
- Endnotes become footnotes.
- Images without stored sizes use their pixel size at 96 dpi (or their own dpi).
- Fonts that are neither available nor substitutable fall back to the body
  family (or Liberation Mono for names that look monospaced).

## Dropped

- Section changes after the first section (page size, orientation, margins,
  columns, different first/odd/even headers and footers).
- Floating (anchored) images, text boxes positioned on the page, shapes,
  WordArt; text-box text is kept as ordinary paragraphs.
- SmartArt, charts, OLE objects and equations without a cached picture (with a
  warning). Equations are shown as their plain text.
- EMF, WMF, TIFF and BMP images (warning `W-OFFICE-IMAGE-FORMAT`), and images
  that fail to decode (warning `W-OFFICE-IMAGE-CORRUPT`).
- Paragraph borders and shading (except the bottom border used as a rule),
  tab stops, drop caps, widow/orphan settings, hyphenation settings.
- Character spacing, scaling, kerning settings, text effects, double
  strikethrough style, underline styles and colours.
- Comments, bookmarks, cross-reference fields (their cached text is kept),
  table of contents fields (cached text kept, not regenerated), form fields.
- Page breaks inside lists, tables, quotes and notes (warning
  `W-OFFICE-PAGE-BREAK`); Typst does not allow them there.
- Links with other schemes (`javascript:`, `file:`, internal bookmarks) keep
  their text but are not live links.
- Macros are never run; linked content is never fetched.
