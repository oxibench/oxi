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

# Round 2 (2026-12-21, port range 8400-8409)

## Audit (fresh, headless Chrome, 1400 × 900 and 390 × 844, light and dark)

PDF editor:
1. Text already in a PDF could not be changed, only covered with White-out plus a new text box.
2. Find listed results by page with snippets but showed nothing on the page itself.
3. Removing a page from a fillable form flattened the whole form.
4. Compress on export gave no idea how much it saved.
5. A page copied and deleted at the same time (same page count) still kept the catalog, so one widget could be
   placed on two pages (now refused: copies always flatten).

Document editor:
6. Lists had one look: no letters, Roman numerals, bullet shapes or levels, and no way to set the start number.
7. Nested numbered lists showed a. and i. on the page but exported to Word as 1. again (WYSIWYG break).
8. No table of contents.
9. Find and replace had no patterns (regex) and no group references.
10. No word goal.
11. No templates: New gave only a blank page.
12. Pictures could not be cropped.
13. Internal links (`#…`) showed a stray "null" in the link bubble and could not be followed.
14. Pasted or imported list styles (`type="a"`, `list-style-type`) were dropped by the sanitizer.

## Changes

### PDF editor (site/editors/pdf.js, pdf.css)

- **Edit text (E)**: a new tool that changes the PDF's own words. The editor reads the page's content streams
  itself (`OXI_EDITORS.pdfText`, `PT` in pdf.js): fonts (simple, Type0/CID with W/DW, Type3, Differences,
  ToUnicode, FontDescriptor flags), the text state saved by q/Q, colours and form XObjects, with limits on
  content size, operators, runs, glyphs, depth and fonts. Lines are outlined while the tool is on; a click opens
  an inline editor over the line with the font it will use ("Font: X (the original)" or "the closest standard
  font to X", with a count of characters that cannot be written). Export rewrites the page: the old show
  operators become spacing of the same width (so nothing after them moves) and the new text is drawn at the
  same baseline, size and colour, re-using the embedded font when every character was already drawn with it,
  else a standard font. The change is an incremental update of the original file (page redefined in place, or a
  variant page when a copy of the page stays unchanged), verified by reading it back. Damaged files
  (`E-PDFED-REPAIRED`) and moved text (`E-PDFED-MOVED`) are refused with a message. Restore original, undo,
  session and phone taps work.
- **Find on the page**: matches are highlighted on the page (current one stronger and scrolled to), including in
  edited lines; the marks clear when find closes.
- **Forms survive removed pages**: one PDF's own pages, each at most once, in any order, keep the catalog. The
  fields whose widgets were only on removed pages are pruned from `/AcroForm /Fields` and their parents' `/Kids`
  by an incremental update (`PT.pruneFields`). Copies, blank pages, merges and redactions still flatten, and the
  dialog says which.
- **Compress readout**: the done screen says "Compressed: 2.4 MB → 860 KB (64% smaller)", or that the file was
  already as small as it gets.

### Document editor (site/editors/doc.js, doc.css)

- **List styles** (toolbar button next to the list buttons): 1. a. A. i. I. 01. numbering, filled/hollow/square
  bullets, Outline (1. › a. › i.) and Legal (I. › A. › 1. › a.) levels for a whole list tree, and Start at… (a
  dialog, 1–99,999). On plain paragraphs it makes the list. Kept as `list-style-type` and `start`; the sanitizer
  now keeps `list-style-type` and the old `type` attribute (allow-listed values only), so imports and pastes keep
  them. Nested lists export with the look the page shows (fix for item 7).
- **Table of contents** (toolbar): Insert builds one linked line per Heading 1–3, indented by level; a single
  Heading 1 above all others is treated as the title and left out. Update rebuilds every contents block in place
  (one undo step) and follows renamed and new headings. Heading ids use the GitHub/pandoc slug, so the links also
  work in exported Markdown. The link bubble has Go to, and ⌘/Ctrl-click follows a contents line.
- **Find and replace with patterns**: a Pattern (regex) option; Replace understands $1…$99, $<name>, $& and $$.
  An invalid pattern says why and disables Replace.
- **Word goal**: set in the side panel; the header shows "N of G words", a bar shows progress, a note appears once
  when the goal is reached; kept in the session.
- **Templates**: Letter, Résumé and Report on the empty page and in the New dialog (Blank or a template).
- **Crop pictures**: Crop in the picture bar opens a dialog with a draggable box and corners (touch too), shapes
  (Free, Square, 4:3, 3:2, 16:9) and arrow keys (Shift for 10 px, Alt to resize). The picture is cut to a new
  PNG (JPEG stays JPEG); its shown size scales with the cut; Undo brings back the whole picture.
- Fixes: internal links showed "null" in the link bubble; the outline's `jumpTo` and the new anchor jump are
  separate functions.
- Export notes: ODT and RTF warn that chosen numbering styles do not survive; Markdown too; DOCX and ODT warn that
  table-of-contents jumps do not survive (lines and text do).

## Tests (round 2)

- New `site/scripts/dev/doc-editor-writing.mjs` (70 checks, about 6 min): templates, table of contents (insert,
  update, Go to, ⌘-click; HTML, Markdown and DOCX parsed back), list styles (menu, levels, start; DOCX
  numbering.xml and read back, ODT, loss notes; the nested-list fix), regex find and replace, word goal (session),
  crop (drag, shapes, keys, undo; the PNG in the DOCX checked for its size), hostile pasted HTML, phone in dark.
- New `site/scripts/dev/pdf-editor-textedit.mjs` (42 checks, about 2 min).
- `pdf-editor-forms.mjs`: 37 → 40 (removing a page keeps the form and prunes its fields; a copied page flattens).
  The old check that a removed page flattens the form was changed to the new behaviour.
- `pdf-editor-features.mjs`: 18 → 19 (compress readout). Its compress export ticked the first checkbox, which is
  "Add page numbers", so it never compressed; it now ticks the compress box.

## Results (round 2, BASE=http://localhost:8400/)

doc-editor: e2e 121/121, import 39/39, export 42/42, paste 37/37, phone 39/39, shell 26/26, format 54/54,
tables 53/53, writing 70/70 (new).
pdf-editor: lib 11/11, e2e 18/18, features 19/19, flow 9/9, marks 18/18, progress 18/19, redact 24/24,
shell 34/34, sign 15/15, forms 40/40, review 32/32, textedit 42/42 (new).

pdf-editor-progress fails one check, and it is not this round's code. `site/engine/manifest.json` (rebuilt
2026-12-21 00:30 by another agent) now marks `pdf-render` as `secondary`, so `pickModule` picks `office-pdf`
(10 MB gzipped) instead of `pdf-render` (2.5 MB) for page pictures. The check expects the `pdf-render` module.
It is a real slowdown for every PDF opened on a cold cache.

## Not done, or only partly (round 2)

- PDF page crop and resize: no UI. `PT.patch` can set a CropBox, but showing a cropped page needs every geometry
  path in the editor (page pictures, marks, form fields, the text layer) to work from the crop. The builder that
  writes the export is in `simple-engines-pdf.js`. Not started.
- PDF edit text: lines inside form XObjects are shown but cannot be edited. Text on turned pages is
  edited, but its cover box takes white rather than the sampled background. The original's clipping is not
  carried over to the new text.
- Table of contents in DOCX and ODT: the lines and text export, but the jumps do not work because the engine writes
  no heading bookmarks. The export dialog says so.
- List styles: ODT keeps only its default look per level (1., a., i. and •, ◦, ▪), and RTF and Markdown keep
  none. The dialog says so. DOCX does not keep a chosen bullet shape on nested bullet lists.
- Regex find runs on the page's thread. A pathological pattern (catastrophic backtracking) typed by the user can
  freeze the tab. Patterns are capped at 500 characters.
- Not attempted: track changes, print layout with real page flow, image replace in PDFs.

## Requests for files I do not own (round 2)

- `crates/oxi-office` (DOCX writer): write `w:bookmarkStart`/`w:bookmarkEnd` for heading ids (`<h2 id="…">`), so
  `w:hyperlink w:anchor` lines from a table of contents jump in Word. Do the same in the ODT writer with
  `text:bookmark`.
- `crates/oxi-office` (ODT writer): write the list's number format (`style:num-format` = i, I, a, A) and bullet
  character from the IR `ListStyle`, not the per-level defaults.
- `crates/oxi-office` (DOCX writer): keep `ListStyle.bullet` (◦ ▪) on nested bullet lists.
- `site/engine/manifest.json` / the engine build: `pdf-render` should not be `secondary`, or the editor's page
  pictures download `office-pdf` (10 MB) instead of 2.5 MB. This breaks pdf-editor-progress.
- `site/scripts/qa-all.mjs`: add `site/scripts/dev/doc-editor-writing.mjs` ("doc-editor writing", about 6 min)
  and `site/scripts/dev/pdf-editor-textedit.mjs` ("pdf-editor textedit", about 2 min).

## Round 3 (2026-12-22)

PDF editor
- Crop and page size: drag handles or typed margins (mm, in, pt), paper sizes, orientation, one / selected / all pages.
- Text inside drawings (Form XObjects) can be edited.
- Pictures that are part of the PDF: with Edit text, click one to replace, remove or restore it. The new picture is fitted
  inside the old place. A picture drawn twice changes only where you click. When nothing on the page draws the old
  picture any more, its data is left out of the file too. Inline images (`BI … EI`) are not offered.
- Fixed: turning a page after editing its text threw an error (text edits have no `pts`); edits now turn with the page.
- Suites: `pdf-editor-crop.mjs` 22, `pdf-editor-pictures.mjs` 21, `pdf-editor-textedit.mjs` 43.

Document editor
- The engine now writes heading bookmarks and list styles, so the DOCX and ODT export dialogs no longer warn about them.
  `doc-editor-writing.mjs` checks that all 8 contents links have a target in both files, and that PDF contents lines are links.
- The "Requests" above for `oxi-office` are done. Not attempted: track changes, print layout with real page flow.

## Used-state fixes (2026-12-22, Firefox)

Found by using the editor (scrolled, zoomed, long names, small window). Checks: `site/scripts/dev/used-states.mjs`.

- PDF: the match count and the page count are no longer cut off; the split dialog has space between fields and shows only the field of the chosen way.
- Document: the word goal bar, template focus ring and crop box used a colour that does not exist; text-colour and highlight swatches are visible in dark; "Hollow dots" stays on one line; the More menu says "List style".

## PDF: zoom and Edit text (2026-12-23)

- **Zoom** runs through one driver, `site/editors/zoom.js` (`OXI_ZOOM`), for the page, the page grid and the desktop app's Studio.
  While zooming, what is on the screen is only scaled, at most once per frame. Layout, the header and a sharper picture of the open page wait until it rests (140 ms).
  Before, every wheel event laid out the header several times (about 60 ms each on 150 pages) and drew the marks, form and text layers again.
  ⌘/Ctrl with +, − and 0 zoom the page, not the browser. Checks: `pdf-editor-zoom.mjs`.
- **Edit text** has a named button in the header, is first in the tool strip of the page grid, and has the key E in both views. Before, it showed only after a single page was opened.
- A line ends at a column or table cell. Only the words that differ are written again, each in the font, size and colour it had; only a word with a letter its font lacks gets the closest standard font, and the editor says so.
- The page picture comes from the changed file itself, so the preview is what is exported.
- Second copies of old words go too: words drawn twice for a bold look, and `ActualText` in the page and the structure tree.
- Not editable, and the editor says why: scans (hidden search text stays as it is), right-to-left and vertical text, fonts that do not say which letters they draw, text in a drawing used more than once, files that had to be repaired.
  A longer line does not wrap to the next one; the editor warns when it runs into the text beside it. Letters outside Western European that the PDF's font lacks are written as "?".
