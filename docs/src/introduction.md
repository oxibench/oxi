# Oxibench documentation

Oxibench is one memory-safe Rust engine that reads, transforms and writes common file formats. To use the tools without installing anything, open the [website](https://oxibench.foysalplanck.workers.dev). This book covers the command line, the MCP server and the bindings. Shells call that engine and hold no format logic of their own. The shells in this repository are the `oxi` CLI, a C ABI crate, Python, Node, WASM, an MCP server (`oxi mcp` or `oxi-mcp`) and the Dioxus workbench (`oxi-ui`).

A tool is a unit that implements `oxi_core::Tool`. Its id looks like `pdf.compress` or `image.decode.png`. Options are declared once with `#[derive(ToolOptions)]`. The CLI flags, the recipe keys and the tables in the [tool reference](tools/index.md) all come from that schema.

The default `oxi` build registers these families: pdf, image, office, slides, sheet, archive, data, font, crypto and text. Audio, video and ml are the `full` feature. On macOS the CLI, the desktop UI, and the Python and Node packages also link `apple` (`oxi-apple`): Apple Vision OCR, searchable PDFs, OCR to documents, Lift Subject background removal, barcodes and ImageIO HEIC. Outside macOS, `--features heic,rar` adds the software HEIC decoder and RAR extraction.

```sh
oxi notes.json notes.yaml
oxi pdf merge a.pdf b.pdf -o out.pdf
oxi probe notes.json --json
oxi report.pdf report.svg          # vector PDF -> SVG
oxi logo.svg logo.pdf              # lossless vector SVG -> PDF
oxi report.pdf report.docx         # PDF -> editable DOCX
oxi deck.pptx clean.pptx --strip-metadata
oxi apple ocr-pdf scan.pdf -o searchable.pdf   # macOS
oxi mcp --allow-dir .              # compact 5-tool MCP server
```

The contract for bindings is [Engine API](engine-api.md). The design notes are [Architecture](architecture.md). Both of those chapters are the documents at `docs/architecture.md` and `docs/engine-api.md`.
