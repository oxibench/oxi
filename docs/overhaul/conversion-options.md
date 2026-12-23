# Conversion options: documents, spreadsheets, slides, PDF and data

What a good converter lets people choose, what Oxibench had, and what it has now. "Good converter" means
LibreOffice's export dialogs, Excel's and PowerPoint's print dialogs and the common web converters.
Media (images, audio, video, archives, fonts) is covered separately.

Before this work the site said "No options for PDF." for every source.

## The table

| Source → target | Good converters offer | Engine before | Site before | Gap | Now |
|---|---|---|---|---|---|
| XLSX → PDF, PNG, JPEG, SVG | scaling, orientation, paper, margins, sheets, gridlines, headings, repeated header, page numbers | only the file's own page setup | pages, DPI for pictures | everything; a wide sheet was cut across 6 Letter pages and text showed its last line only | all of them (`sheet.convert.xlsx-doc`) |
| CSV, TSV, ODS, XLS, Parquet → PDF | the same, plus delimiter and header for CSV | none | none | everything; long numbers overlapped | all of them (`sheet.convert.table-doc`) |
| Sheet → CSV, TSV | which sheet, delimiter, BOM for Excel | `sheet`, `delimiter`, `bom` | delimiter | sheet and BOM not shown | shown |
| CSV, TSV → XLSX, ODS, data | delimiter, header row, keep text | `delimiter`, `header`, `infer` | none | not shown | shown |
| Sheet → HTML, Markdown | which sheets, pictures, fragment | none | none | everything | sheets, pictures, body only |
| DOCX, ODT, RTF, DOC → PDF | paper, orientation, margins, page numbers | the file's page setup | none | no override | paper, orientation, margins, page numbers; "Automatic" keeps the file's |
| Markdown, HTML, text, EPUB → PDF | the same, plus text size | none | none | everything | the same, plus text size |
| JSON, YAML, TOML, XML → PDF | paper, orientation, margins | route existed | not offered | target missing | offered, with paper, orientation, margins, page numbers |
| Document → PNG, JPEG, SVG | pages, resolution, page setup | pages, DPI | pages, DPI | page setup | added |
| Document → HTML, Markdown | pictures, fragment | none | none | everything | pictures, body only |
| PPTX, ODP → PDF | which slides, several per page, notes, hidden slides, paper | `hidden` | none | everything | all of them (`render.encode.pdf`) |
| Slides → PNG, JPEG, SVG | which slides, resolution, hidden slides | pages, DPI | pages, DPI | hidden | added |
| PDF → DOCX, ODT, RTF, HTML, Markdown, text, EPUB | page range, pictures | none | none | page range | page range (`pdf.decode.doc`); pictures and body only for HTML and Markdown |
| PDF → PNG, JPEG, SVG | pages, resolution | pages, DPI | pages, DPI | none | unchanged |
| PDF → XLSX, ODS, CSV, TSV | page range, delimiter | `pdf.decode.table` | not offered | not offered in the site | offered: the PDF module writes the tables as JSON and the sheet module writes the file; a PDF with no table says so |
| Data → JSON | indent, sorted keys | `indent`, `sort_keys` | none | not shown | shown |
| Data → XML | indent, root and item names, sorted keys | `indent`, `root`, `item`, `sort_keys` | none | not shown | shown |
| Data → YAML, TOML, NDJSON | sorted keys | `sort_keys` | none | not shown | shown |

## Defaults

- A spreadsheet with a saved page setup (fit to page, scale, landscape, print area, print titles, manual breaks,
  gridlines or headings) prints as saved. LibreOffice's default `pageSetup` element alone does not count.
- Without one, a sheet is scaled to fit the page width, never below half size (past that the columns go on further
  pages), turns landscape when it is wider than portrait, and repeats a first row that looks like a header.
- CSV and other plain tables: text shrinks to 6.5 pt before cells wrap, and never below 5 pt.
- Documents keep their own page setup unless a choice says otherwise.

- Columns the workbook gives no width are fitted to their contents (long text wraps past a sensible width). A
  number or date is never cut or shown as `####`: it shrinks instead. `column_widths` = `auto`, `file` or `fit`.

## Also in the site

- Conditional formats print from XLSX: cell value, text, blank, error, top and bottom, average, duplicate, colour
  scales and simple formulas. Data bars, icon sets and date rules give `W-SHEET-PRINT-CONDITIONAL`.
- The sheet editor's PDF export has a Gridlines switch, and "Each sheet on one page" keeps the charts.
- A first-page preview follows the options for sheets, documents, slides and data, with a file picker.
- The Word, Markdown and PowerPoint to PDF pages and the desktop app's Batch and Studio show the same controls.

The same options are engine options, so the CLI (`--opt scaling=fit-page`), MCP, Python, Node and the C ABI have
them. `docs/src/tools/` lists them per tool.
