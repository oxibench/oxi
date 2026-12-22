# Spreadsheet editor overhaul (agent `sheet-editor`, 2026-12-20)

Files: `site/editors/sheet.js`, `site/editors/sheet.css`, `site/scripts/dev/sheet-editor-*.mjs`.

Baseline before this round (port 8360): e2e 110/110, touch 34/34, hostile 40/40, shell 20/20 (format 278, perf 21 per the last record).

## Audit (hands-on, 1440×900 light and 390×844 dark, sample workbook)

Prioritised by value for quick work on CSV/XLSX/ODS files. Evidence from using the editor and reading `sheet.js`.

1. **Functions missing that everyday sheets use.** No XLOOKUP, IFS, SWITCH, TEXTJOIN, SUMIFS/COUNTIFS/AVERAGEIFS, MAXIFS/MINIFS, TEXT, LARGE/SMALL, RANK, STDEV/VAR, SUMPRODUCT, CHOOSE, EDATE/EOMONTH/WEEKDAY/DATEDIF, HOUR/MINUTE/SECOND/TIME, CEILING/FLOOR, LN/LOG/EXP, RAND/RANDBETWEEN. A file that uses them shows #NAME? (or keeps the stale cached value).
2. **No dynamic arrays.** The evaluator is scalar only: FILTER, SORT, UNIQUE, SEQUENCE cannot exist and a range result is #VALUE!.
3. **No formula autocomplete or argument hints.** Typing `=VLO` gives nothing; users must know every signature.
4. **Fill handle series is numbers-only.** A single date, `Item 1`, `Jan`/`Monday`, or `Q1` repeats instead of continuing.
5. **Freeze is "row 1 only".** No freezing of several rows or of columns; files with frozen panes elsewhere are read as unfrozen.
6. **No hide / unhide rows or columns** (menus, Ctrl+9 / Ctrl+0, files' hidden rows and columns are shown).
7. **Sort has one key.** No "then by" keys.
8. **No data validation / dropdown lists**, and files' `<dataValidations>` are lost on export.
9. **No conditional formatting** (colour scales, "greater than", "text contains", duplicates, data bars); files' rules are lost.
10. **No charts.**
11. **No comments / notes**; files' comments are lost.
12. **Keyboard gaps vs Excel/Sheets:** no ⌘; (date), ⇧⌘; (time), Alt+= (AutoSum), F4 (cycle $ references), ⇧⌘L (filter), ⌘- / ⇧⌘= (delete / insert), ⇧⌘1…5 number formats.
13. **No AutoSum / function button** in the toolbar.
14. **Filter is "pick values" only:** no condition (contains, greater than, top N).
15. **No print with page settings** (orientation, fit to width, gridlines, selection only).

## Done

New suite: `site/scripts/dev/sheet-editor-pro.mjs` (sections via `ONLY=functions,arrays,suggest,fill,keys,freeze,hide,sort,…`).

1. **Functions (item 1).** About 145 functions now (from ~70): XLOOKUP/XMATCH, SUMIFS/COUNTIFS/AVERAGEIFS/MAXIFS/MINIFS, IFS, SWITCH, CHOOSE, TEXTJOIN, TEXT (Excel format codes), TEXTBEFORE/AFTER/SPLIT, CHAR/CODE/UNICODE/CLEAN, LARGE/SMALL/RANK, VAR/STDEV (S and P), MODE, PERCENTILE/QUARTILE, SUMPRODUCT/SUMSQ, CEILING/FLOOR/MROUND, LN/LOG/EXP, QUOTIENT, FACT, RAND/RANDBETWEEN, EDATE/EOMONTH/WEEKDAY/WEEKNUM/DATEDIF/DAYS/NETWORKDAYS/WORKDAY, TIME/HOUR/MINUTE/SECOND, ROW/COLUMN/ROWS/COLUMNS and more. XLSX `_xlfn.` / `_xlfn._xlws.` prefixes read and written. Verified: pro `functions` (67 cases + signatures + hostile arguments).
2. **Dynamic arrays (item 2).** FILTER, SORT, SORTBY, UNIQUE, SEQUENCE, TRANSPOSE, VSTACK/HSTACK, TEXTSPLIT, array arithmetic and comparisons, XLOOKUP returning rows, IF over arrays. Results spill; blocked areas give #SPILL!; spills follow inserted/deleted rows and columns, sort, undo; typing into a spilled cell blocks it; XLSX `t="array" ref`, ODS matrix spans and the session keep them. Verified: pro `arrays`.
3. **Formula suggestions and argument hints (item 3)** in the cell and the formula bar: listbox with descriptions (ARIA listbox/active option), Tab/Enter accept, ↑/↓, Esc closes the list first; the hint marks the current argument. Verified: pro `suggest`.
4. **Fill handle series (item 4):** numbers, single dates (by day), dates a month apart (by month), month and day names (case and short form kept), Q1–Q4, numbered text with zero padding, across rows or columns; a lone number or plain text copies; ⌘D/⌘R still copy. Verified: pro `fill` (8 checks).
5. **Keyboard and AutoSum (items 12, 13):** Σ toolbar menu (Sum, Average, Count numbers, Max, Min) and Alt+= (one cell: =SUM over the numbers above or to the left; a range: totals under each number column); ⌘; date, ⇧⌘; time (also inside an edit); Ctrl+Shift+1…5 number/time/date/currency/percent; ⌘\ clear formatting; ⇧⌘L filter; ⌘- / ⇧⌘= delete/insert rows or columns (a cell block asks which); F4 cycles $ in the reference at the caret (both ends of a range). Shortcut list updated. Verified: pro `keys` (28 checks).
6. **Freeze panes (item 5):** any number of rows and columns (Freeze menu: none, 1, 2, up to the current row/column), four-pane drawing, hit-testing, selection, scrolling clear of the frozen part; the frozen part is capped to the screen so a file freezing 1000 rows stays usable; inserted/deleted rows and columns move the edge; undo. XLSX `<pane xSplit ySplit>`, ODS `settings.xml` (LibreOffice split positions; header rows still read), session. Verified: pro `freeze` (22 checks).
7. **Hide / unhide rows and columns (item 6):** header menus, Ctrl+9 / Ctrl+0 (with Shift to unhide), a marker on the header edge that unhides with a click or tap; arrow keys step over hidden rows and columns; works with a filter; moves with inserted/deleted rows/columns; undo. XLSX `hidden="1"` on rows (also past the data) and columns, ODS `table:visibility="collapse"`, session. Verified: pro `hide` (27 checks).
8. **Sort by several columns (item 7):** "Add another sort column" in the sort dialog (up to 5), named from the header row, each with its own order; ties fall to the next key; blanks last per key; one undo step. Verified: pro `sort` (10 checks).
9. **Conditional formatting (item 9):** dialog (list of rules with Edit/Delete, toolbar button and cell/header menus) with greater/less/between/equal, text contains/begins/ends, blanks, above/below average, top/bottom N (or %), duplicates/unique, custom formula (moves like a copied formula), 2- and 3-colour scales and data bars; looks from presets or custom fill/text/bold. Rules follow inserted/deleted rows and columns (a formula pointing at a deleted column becomes #REF!), undo, copy sheet, session. XLSX `<conditionalFormatting>` + `<dxfs>` read and written (cellIs with a cell operand becomes a custom formula; broken rules skipped). 20,000 rows with a duplicate rule and a scale draw under 60 ms a frame. Verified: pro `cf` (25 checks).
10. **Data validation and dropdown lists (item 8):** "Data validation…" (toolbar, cell and header menus) for a list of items, a list from a range (also on another sheet; blanks and repeats left out, follows the range's cells), number, whole number, date, text length (between, not between, =, ≠, >, <, ≥, ≤) and custom formula; reject the entry (the editor stays open when Enter/Tab/arrows commit it; a click elsewhere drops it) or accept and mark it (red corner). The active cell of a list shows an arrow; a click on it, Alt+↓ or the menu opens the list with the current value ticked; a typed item takes the list's spelling. Ctrl+Enter is checked per cell; clearing is never refused. A new rule takes its cells from older ones; rules and list ranges follow inserted/deleted rows and columns; undo, copy sheet, session. XLSX `<dataValidations>` written (items as a quoted list, ranges, operators, warning style, hidden arrow) and read, also Excel 2010 `x14:dataValidation` lists from another sheet; bounds that point at cells and unknown kinds are skipped. Verified: pro `dv` (41 checks).
11. **Notes (item 11):** Insert/Edit/Delete note in the cell menu, a toolbar button and Shift+F2 (a box with ⌘Enter to save; an empty note deletes); a corner mark on the cell; the note shows in a card beside the selected cell or the cell under the pointer (phone: on selection) and is read out with the cell. Notes move with inserted/deleted rows and columns and with sorting; undo; copy sheet; session; count as content for the used area. XLSX: comments part + VML drawing + relationships (Excel shows them as notes), read back, and Excel 365 threaded comments read as the note (replies after the first post). ODS: `office:annotation` written (also on empty cells) and read; values are not mixed with the note. Hostile: 10,000 notes a sheet, 32,767 characters, control characters dropped. Verified: pro `notes` (27 checks).
12. **Charts (item 10):** Insert chart (toolbar, cell menu) from the selection or the block around the cell, with a live preview: column, bar, line, area, pie, scatter; title, legend, series in rows. Row 1 names the series when it holds text over numbers, column A gives the categories when it holds text or dates; text-only columns are not series; at most 8 series (the validated categorical palette, light and dark steps) and 2,000 points. Charts float over the grid: drag to move, corner to resize, double-click or Enter to edit, Delete, arrows to move (Alt+arrows resize), right-click: edit, save as PNG (2×) or SVG, delete. They redraw when cells change, leave out hidden rows, follow inserted/deleted rows and columns, undo, copy sheet, session. XLSX: DrawingML chart parts (series, categories and names as references with cached values, colours) and a drawing with one-cell anchors; Excel's two-cell anchors, pie3D/doughnut, bar3D/line3D/area3D and series in rows are read; charts over another sheet's data are left out with a warning. Hover: each bar, point and slice has a tooltip. Verified: pro `charts` (35 checks).
13. **Export notes** updated: the Excel note lists what is kept now; the ODS note lists notes and validation and says conditional formatting and charts stay only in the Excel workbook.
14. **Filter by condition (item 14):** the filter panel has "By condition" above the value list: is empty / not empty, text contains / does not contain / starts with / ends with / is exactly, greater than (or equal), less than (or equal), equal, not equal, between, not between, top N, bottom N (ties at the cut stay, as in Excel), above / below average. A condition and ticked values combine; Apply with no value says so. Conditions follow inserted/deleted columns, undo, session. XLSX: `<autoFilter>` now carries `<filterColumn>` criteria (`filters` with the shown values, `customFilters` with wildcards and operators, `top10`, `dynamicFilter`) and rows the filter hides are saved hidden, as Excel expects; reading restores the filter (values shown become values hidden) and lets it decide which rows show; date groups, percent top 10, colour filters and mid-string wildcards are skipped with a warning. Top 50 over 100,000 rows: ~12 ms. Verified: pro `filter` (46 checks, with the screen-reader checks of item 16).
15. **Print / PDF page settings (item 15):** ⌘P (or Export → PDF) shows Print (this sheet, selected cells, all sheets), Paper (A4, Letter, Legal, A3; Letter by default where it is the usual paper), Orientation, Margins (normal, narrow, wide), Scale (fit all columns on one page, in smaller type; or actual size, wide sheets going on column pages left to right), repeat the frozen rows (or row 1) on every page, page numbers ("Page n of m") with the file name, and charts (printed after their table). Paper, orientation, margins and scale are remembered; "selected cells" is not. The PDF now carries the cells' looks (bold, italic, underline, strike, colours, fills, alignment, numbers right-aligned), merged cells, conditional-formatting colours, and leaves out hidden rows and columns and rows a filter hides. Verified: pro `print` (28 checks, HTML and the engine's PDF MediaBox and images), and rendered pages looked at.
16. **Screen readers (accessibility pass):** a header cell with a filter says "Filter" or "Filtered" and Alt+Down; a cell that breaks its validation rule is read as "Not valid: should be …"; applying or clearing a filter says how many rows show. Charts were already `role="img"` with a description; the dropdown list is a labelled menu; the note card is `role="note"`. Verified: pro `filter` (4 checks).
17. **Charts with frozen panes:** a chart below or right of the frozen panes scrolls under them (clipped at their edge, hidden when scrolled past); a chart anchored in the frozen rows or columns stays put on that axis. Verified: pro `chartfreeze` (7 checks).
18. **Notes travel with copy, cut and paste:** pasted cells get the block's notes (a note under the block is replaced when the copy has notes; a copy without notes leaves them), pasting over a bigger range repeats them, cut moves them (also to another sheet), one undo step. Verified: pro `notesclip` (9 checks).
19. **Validation in ODS:** `<table:content-validations>` written (item lists, range lists, number/whole/date/text-length with all operators, custom formulas, warning or stop, dropdown shown or not) with each validated cell naming its rule, also empty cells and up to 1,000 rows and 50 columns past the data (repeated rows written once); read back from LibreOffice-style conditions (`of:`/`oooc:`), with unknown or broken conditions skipped and counted in a warning; a rule without an error message only warns. Verified: pro `dv` (+5 checks).
20. **Bug found on the way:** rows past the end of a filter's view were saved as hidden in XLSX (caught by the hide section); fixed.

## Left / known gaps

- ODS has no conditional formatting or charts (the export note says so); XLSX keeps both.
- Charts whose data is on another sheet are not read from XLSX (left out with a warning). Charts in a selection-only PDF are not printed.
- ODS validation is kept on at most 1,000 rows and 50 columns past the data (a whole-column rule is cut there).
- Data bars are not printed in the PDF (colour scales, fills and text colours are).
- The PDF has no gridlines-off option and no "columns to repeat at left": the engine's HTML reader always draws a light grid.
- In the PDF footer the page-number digits keep the engine's default type size (fields do not take the paragraph's size), so the footer uses the normal size.


## Round 2 (2026-12-21)

All of it is in `site/editors/sheet.js` and `sheet.css`. New suite: `site/scripts/dev/sheet-editor-round2.mjs` (sections `names threed cleanup paste find import pivot odscf pivotui outline perf hostile`). It unzips every XLSX and ODS export in Node (not with the editor's reader) and checks the XML. Then it opens the file again in the editor. When `soffice` is installed, LibreOffice opens the exports too.

1. **Named ranges.** You can name ranges from the cell box (type a name over the selection; typing an existing name goes to its cells) or from Data → Named ranges… (add, edit, delete, go to). The list is sorted. Bad names are refused with a reason: a cell-like name, spaces, a duplicate. Formulas use names on any sheet, and an unknown name shows #NAME?. Names follow inserted and deleted rows and columns and sheet renames. Undo, sessions and copied sheets keep them. When a file is added that has the same name, the workbook keeps its own.
   - XLSX: `<definedNames>`.
   - ODS: `table:named-range`, or `table:named-expression` when a name is not a reference.
   - Both are read back.
2. **3-D references.** `=SUM(Jan:Mar!B2)` and ranges across sheets work, and so do references to other sheets in every function. XLSX writes `Jan:Mar!B2`; ODS writes `[$Jan.B2:$Mar.B2]`. Both are read back.
3. **Data cleanup** (Data menu):
   - Remove duplicates: choose the columns, whether there is a header row, and whether to match case.
   - Trim whitespace: also collapses repeated spaces and removes non-breaking spaces.
   - Split text to columns: comma, semicolon, tab, space or a custom separator, with an option to treat repeated separators as one, and a preview.
   - Each is one undo step.
4. **Paste special** (cell menu; ⇧⌘V for values): values only, formats only, formulas only, transposed. A transposed formula keeps its references pointing the way Excel does (`=A1+B1` across a row becomes `=A1+A2` down a column).
5. **Find and replace across sheets** ("All sheets"). Options: regular expressions (`$1` in the replacement puts a group back), whole cell, match case, and look in formulas. The match counter names the sheet of the current match. Replace all is one undo step.
6. **Text import wizard** (Data → Import text file (CSV, TSV)…):
   - Options: encoding (detect, UTF-8, UTF-16 LE/BE, Windows-1252, ISO-8859-2, Windows-1251, Shift_JIS, GBK, Big5…), separator (auto, comma, semicolon, tab, pipe, space, custom), and decimal comma (`1.234,5` and day-first dates `31.12.2024`).
   - Also: lines to skip, header row, whether to detect types or keep everything as text, and a live preview.
   - Destination is a new sheet or the selected cell, with one undo step.
7. **Pivot tables** (Data → Pivot table…):
   - The editor uses drag and drop (or Add menus on touch) to place fields in Rows, Columns, Values and Filters. Values offer sum, count, average, min and max. A filter has a value picker. There is a live preview, and the pivot can go on a new sheet or at a cell.
   - Pivots refresh when you return to their sheet, follow inserted and deleted rows and columns, and survive undo, copied sheets and sessions. The cell menu has Edit, Refresh and Delete.
   - XLSX: a real `pivotTable` plus `pivotCacheDefinition` and records. LibreOffice opens it as a DataPilot with row and column fields, data functions, the page field and its hidden items (checked with `soffice`). Excel-made pivots are read back into the editor's model. A file whose cells don't match its pivot is read as values with a warning.
   - ODS: `table:data-pilot-tables`, with hidden filter members written and read.
   - 100,000 source rows compute in about 60 ms.
8. **Grouped rows and columns (outline).** Data → Group/Ungroup rows or columns, up to 7 levels. +/− buttons in the gutter and the column header fold groups, and there are Expand all and Collapse all commands. Ungrouping a folded group shows its rows again.
   - XLSX: `outlineLevel`, `collapsed` and `outlineLevelRow/Col`.
   - ODS: nested `table:table-row-group` and `table:table-column-group` (`table:display="false"` when folded).
   - Both are read back. Deeper nesting in a file is clamped to 7 levels; very deep nesting is refused by the engine with a clear message.
9. **Conditional formatting in ODS** (a round-1 gap):
   - Every rule kind is written as LibreOffice's `calcext:conditional-formats`: comparisons, between, text, blank, duplicate/unique, top/bottom N or %, above/below average, custom formula, colour scales and data bars. Looks are named cell styles in `styles.xml`.
   - Reading accepts LibreOffice's encoded style names and its built-in Good/Bad/Neutral/Accent/Note/Warning/Error styles. Unknown conditions are skipped.
   - Checked with LibreOffice in both directions: our ODS converted to XLSX keeps all 12 rules, and an ODS that LibreOffice writes opens with the same 12 rules and the same cell looks.
10. **Fixes found on the way:**
    - Pivot headers and totals no longer use fills that looked wrong in dark mode.
    - The touch toast says "Press and hold".
    - On phones the pivot zones are one column, which fixes an overflowing Values chip.
    - A workbook nested too deep for the engine now says so instead of suggesting a zip bomb.
    - The export notes now list names, pivots, grouping and ODS conditional formatting.

Performance with 100,000 rows (round2 `perf`):

| Task | Time |
| --- | --- |
| Pivot by two fields | 57 ms |
| Create a pivot with a column field | 135 ms |
| XLSX export with the pivot cache | 1.5 s |
| Remove 50,000 duplicates | 65 ms |
| Regex find over 400,000 cells | 25 ms |
| Group and fold 50,000 rows | 19 ms |
| Worst frame | 1.8 ms |

### Round 2: left / known gaps

- ODS charts are not written. Charts are still kept only in XLSX.
- Charts whose data is on another sheet are still not read from XLSX.
- PDF:
  - Data bars are not printed.
  - There is no gridlines-off option and no columns to repeat at the left. The engine's HTML-to-PDF reader always draws a light grid and has no repeat-columns setting, so this is an engine request.
  - Charts are not printed when printing a selection.
- Not started: saved filter views, sparklines and Excel tables (`ListObject`).
- Pivot tables have no date grouping, calculated fields, "show values as" or sorting by value. An Excel pivot that uses these is read as plain values with a warning.
- Conditional formats: inside one LibreOffice conditional format, only the first matching condition applies, while the editor merges the looks of all matching rules, as Excel does. A file whose rules overlap can look slightly different in LibreOffice.

## Used-state fixes (2026-12-22, Firefox)

Found by using the editor (scrolled, zoomed, long names, small window). Checks: `site/scripts/dev/used-states.mjs`.

- The sort order choice, the keys in the shortcuts dialog and two More-menu names are no longer cut off or drawn outside their boxes.
