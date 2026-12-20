# Document and PDF editors: overhaul record (doc-pdf-editors)

Owner files: `site/editors/doc.js`, `doc.css`, `pdf.js`, `pdf.css`, `site/scripts/dev/doc-editor-*.mjs`, `site/scripts/dev/pdf-editor-*.mjs`.
Port range 8370-8379. Started 2026-12-20.

## Baseline (before any change)

doc-editor e2e 121/121, import 38/38, export 41/41, paste 37/37, phone 39/39, shell 26/26.
pdf-editor lib 11, e2e 18, features 18, flow 9, marks 18, progress 19, redact 24, shell 34, sign 15 (all pass).

## Audit (2026-12-20)

Engine probe: HTML → DOCX / ODT / RTF → HTML through the wasm engine keeps page size, orientation and
margins (`@page`), `header.oxi-header` / `footer.oxi-footer` with page-number and page-count fields,
text colour, highlight, font size, font family, line height, left indent, footnotes, `<col>` widths,
cell fills and merges, and nested lists (RTF too: the RTF writer now writes `\ls\ilvl`). The
document editor's own sanitizer drops all of these, so opening a DOCX and exporting it again lost
them. Most fixes are in the editor.

### Document editor, prioritised

1. Text colour and highlight: missing; pasted or imported colours are dropped.
2. Font family and size: missing; imported sizes are dropped.
3. Page setup: only A4/Letter in the export dialog; no orientation, margins, Legal/A5; imported page
   size other than A4/Letter and all margins are lost.
4. Headers and footers with page numbers: imported headers/footers are dropped (data loss on
   DOCX → DOCX); no way to add page numbers.
5. Footnotes: imported footnotes become a plain list plus `#fn1` links; no way to insert one.
6. Line spacing and paragraph indent: missing; imported values dropped.
7. Tables: no merge/split, no cell shading, no column widths (imported `<col>` widths dropped).
8. Superscript / subscript: kept on paste but no button or shortcut.
9. Word count: no selection count.
10. Pictures: no alignment control; text wrap needs engine support (no floats in the IR).
11. Export notes: the RTF "nested lists" loss note is stale.
12. Comments: none (the engine IR has no comments, so they could only live in the editor).

### PDF editor, prioritised

1. Form filling: AcroForm fields are not shown or fillable (engine has `pdf.fill-form`).
2. Search: no text search.
3. Notes (comments) and underline / strike-out: missing (engine has `pdf.annotate`).
4. Page numbers on export: missing (engine has `pdf.page-numbers`).
5. Phone pass after the above.

## Changes

### Document editor: run and paragraph formatting (site/editors/doc.js, doc.css)

- Text colour and highlight: toolbar swatches (20 text colours, 10 highlights, Automatic/None, custom picker). Stored
  as `span.ed-doc-st` with a fixed style order, so equal runs merge. Exported as `w:color` / `w:shd` and read back.
- Font family (9 common fonts plus "Default") and size (box with Enter, −/+ buttons, ⇧⌘. / ⇧⌘,). Sizes are
  clamped to 6–96 pt; a heading's own size is never stored as a run size.
- Line spacing menu (Single, 1.15, 1.5, Double) and paragraph indent with ⌘] / ⌘[ (36 pt steps, max 288 pt).
- Superscript and subscript buttons, ⌘. and ⌘,.
- Footnotes: ⌥⌘F or the toolbar inserts a numbered chip and opens its editor. Notes renumber, are listed under
  the page, and export to DOCX `footnotes.xml`, ODT and HTML. Imported footnotes become chips.
- Header and footer: a dialog with two editable areas, alignment, Page number / Page count fields and quick
  presets. Shown in the page margins and exported as DOCX header/footer parts with PAGE / NUMPAGES fields.
- Page setup: A4, Letter, Legal, A5; portrait or landscape; margin presets and four fields in cm or in. Shown live
  on the page, written to `@page` and DOCX `pgSz`/`pgMar`, and restored when a DOCX/ODT is opened.
- Paste keeps text colour and highlight (Google Docs does too). Foreign fonts and sizes, odd line spacing and
  link-blue colours are dropped. Import keeps fonts.
- Undo covers header/footer and page setup. Session restore covers both as well.
- Fixes found while testing: refocusing the page after a toolbar field or popover lost the selection (the size
  box applied to the first word); the outline showed footnote numbers; the footnote list reused the export dialog's
  `ed-doc-note` class and looked like a boxed notice.
- The RTF "list nesting is lost" note was stale (the RTF writer keeps nesting). It is removed, with a read-back test.

Tests: new `site/scripts/dev/doc-editor-format.mjs` (54 checks). Updated, with intended new behaviour:
e2e (paste keeps colour), paste (style invariant allows only the editor's own safe properties), import (heading
font kept; HTML page header becomes the document header, +1 check), export (RTF keeps nesting, +1 check), phone
(More-menu items are scrolled into view, since the menu is now longer than a phone screen).

### Document editor: tables and pictures (site/editors/doc.js, doc.css)

- Choose cells: drag from one cell into another, or Shift+click a second cell. The block grows to hold any merged
  cell that sticks out. Delete/Backspace empties the chosen cells, Esc drops the choice, and moving the caret out of
  them ends it. The highlight is screen state only: it is kept out of undo history, sessions and exports.
- Table menu: Merge N cells (words follow on new lines), Merge with the cell on the right / below (no dragging, so
  it works on phones), Split cell, Cell colour… (10 tints, None, custom) on the chosen cells or the caret's cell,
  Even column widths. A header cell and a body cell are not merged together. Rows left with no cells after a
  merge are removed, and the spans shrink to match.
- Column widths: a handle on every column edge of the table under the pointer or the caret. Dragging moves width
  between the two columns (the last column grows up to the text width); double-click evens the columns out. Widths go
  in `<colgroup>` in points and stay in step when columns are inserted (the new one shares its neighbour's width) or
  deleted. On touch the handles are 22 px wide and visible.
- Exports: DOCX `gridSpan`, `vMerge`, `w:shd` fills and `gridCol` widths (twips = points × 20); the DOCX and ODT
  read back keep the merges; HTML keeps `<colgroup>`. Sessions restore everything.
- Pictures: Left / Centre / Right in the picture bar aligns the picture's paragraph or cell; DOCX writes `w:jc`. The
  bar wraps on phones so every button is 40 px.

Tests: new `site/scripts/dev/doc-editor-tables.mjs` (53 checks, phone included).

### PDF editor (site/editors/pdf.js, pdf.css)

- Form filling: AcroForm fields (text, multi-line, password, check box, radio, combo, list) are read with the PDF
  core and shown as real inputs over the page at the PDF's font size. Read-only, required and max-length are
  honoured. Values go into history (undo/redo) and the session. "Next empty field" and "Clear all fields" are in
  the inspector, and a "Form: X of N filled" link is in the Files list. A PDF that is a form opens on its first page
  with fields. Export: Keep fillable (`pdf.fill-form`, with appearances) or Flatten. The form is flattened by itself
  when pages were reordered, merged or redacted (the builder cannot keep the AcroForm then), and the dialog says so.
  Hostile forms (Kids loops, bad rectangles, nameless fields) are capped and skipped. On touch, fields smaller than
  40 px get a clear pad around them that passes a tap on.
- Find text: ⌘F, or the search button that stays in the top bar on phones. Results are listed by page with
  snippets. The search ignores case and accents, and also covers your own text boxes and notes. Enter/⇧Enter and
  ⌘G/⇧⌘G step through the results, the first step opening the current one. Match counts show as badges on the page
  grid and strip. On phones the list folds away once a result is picked. Scanned documents say there is no text.
- Notes (N): a click places a speech-bubble note with its tail on the click point, and the note's text goes in the
  side panel (one undo step for the typing). Notes export as real `/Text` annotations with `/Contents`. When
  flattening to pictures, the dialog warns that notes will be left out.
- Underline (Y) and strike-out (K): drag over text, exported as lines.
- Page numbers on export: position (bottom centre, bottom right, top right) and format (`n` or "Page n of N"),
  through `pdf.page-numbers`.
- Fixes: Enter in the find box stayed on one page (every refresh marked the results stale); ⌘F/⌘G did nothing
  while a text box had focus; the start-up code took focus from the find box when a sample was opened at once.

Tests: new `site/scripts/dev/pdf-editor-forms.mjs` (37 checks, phone taps included) and
`site/scripts/dev/pdf-editor-review.mjs` (32 checks: find, notes, underline, strike-out, page numbers, phone find).

## Results (2026-12-21, BASE=http://localhost:8370/)

doc-editor: e2e 121/121, import 39/39, export 42/42, paste 37/37, phone 39/39, shell 26/26, format 54/54 (new),
tables 53/53 (new).
pdf-editor: lib 11/11, e2e 18/18, features 18/18, flow 9/9, marks 18/18, progress 19/19, redact 24/24, shell 34/34,
sign 15/15 (run from the repo root), forms 37/37 (new), review 32/32 (new).

## Not done, or only partly

- Comments in the document editor: not done. The IR has no comments and the DOCX/ODT writers have no comment parts,
  so comments could only live in the editor and would be lost on export.
- Picture text wrap (float left/right with text flowing round): not done. It needs float/anchor support in the IR
  and the DOCX writer. Pictures can be aligned left, centre or right on their own line.
- PDF find has no highlight on the page itself: text extraction gives no positions, so results show by page with
  snippets.
- An AcroForm cannot survive page reordering or merging: the builder drops the catalog, so such exports flatten
  the form, and the dialog says so.
- Heading alignment is not kept by DOCX export (the IR has no alignment on headings); the export dialog lists it.

## Requests for files I do not own

- `site/simple-engines-pdf.js`: give `extractPdfText`/`pageText` an option that returns glyph runs with positions
  (x, y, width, font size in user space), so find can highlight matches on the page.
- `site/simple-engines-pdf.js` (`edBuild`): keep the AcroForm when pages are reordered, deleted or merged: copy
  `/AcroForm`, rewrite `/Fields` to the kept widgets and re-point `/P`.
- `crates/oxi-core` (frozen, so for the lead): heading alignment in the IR; floats/anchors for pictures; comments.
- `site/scripts/qa-all.mjs`: add the four new suites listed in the final message.
