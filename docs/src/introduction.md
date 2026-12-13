# Introduction

Oxibench is one memory-safe Rust engine that reads, transforms and writes common file formats. Shells call that engine and hold no format logic of their own. The shells in this repository are the `oxi` CLI, a C ABI crate, Python, Node, WASM and an MCP crate.

A tool is a unit that implements `oxi_core::Tool`. Its id looks like `pdf.compress` or `image.decode.png`. Options are declared once with `#[derive(ToolOptions)]`. The CLI flags, the recipe keys and the tables in the [tool reference](tools/index.md) all come from that schema.

The default `oxi` build registers these families: pdf, image, office, slides, sheet, archive, data, font, crypto and text. Audio, video and ml are the `full` feature.

```sh
oxi notes.json notes.yaml
oxi pdf merge a.pdf b.pdf -o out.pdf
oxi probe notes.json --json
```

The contract for bindings is [Engine API](engine-api.md). The design notes are [Architecture](architecture.md). Both of those chapters are the documents at `docs/architecture.md` and `docs/engine-api.md`.
