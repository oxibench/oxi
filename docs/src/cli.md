# The oxi command line

The binary is `oxi` (`crates/oxi-cli`). Its grammar:

```text
oxi <INPUT>... <OUTPUT>                  convert by extension: oxi a.docx a.pdf
oxi <FAMILY> <ACTION> [INPUTS] [OPTS]    run a tool: oxi pdf merge a.pdf b.pdf -o out.pdf
oxi <INPUT> -f "<FILTER>" <OUTPUT>       pipeline: oxi scan.pdf -f "ocr:lang=eng | compress:q=70" out.pdf
oxi run <RECIPE> [INPUTS]                run a saved pipeline (YAML or JSON)
oxi probe <FILE>... [--json]             say what a file is and what is inside
oxi tools [--family F] [--json]          list tools and their options
oxi help <TOOL>                          options, examples and limits of one tool
oxi mcp --allow-dir <DIR>                start the MCP server
oxi models list|download|verify|path     manage local ML model weights
```

`oxi mcp` is built in (the `mcp` feature, on by default) and is the same server as the standalone `oxi-mcp` binary. A build without that feature returns `E-MCP-UNAVAILABLE`. See [MCP server](mcp.md) and [MCP mode](#mcp-server) below.

Anything that is not a command or a family name is an implicit convert. The families the CLI knows by name are `pdf`, `image`, `office`, `slides`, `sheet`, `archive`, `data`, `font`, `crypto`, `text`, `audio`, `video`, `ml`, `render` and, on macOS (or with `--features apple`), `apple`. A family with no tools in the build still parses, and then reports that it is empty.

Inputs are paths, globs expanded by oxi (`'*.pdf'`), `-` for stdin, and `@list.txt` for a file list. An output is a path, a directory ending in `/`, a template such as `out/{stem}-p{page:03}.png`, or `-` for stdout. Writes are atomic. An existing output is `E-IO-EXISTS` unless `-y` / `--yes`. Replacing an input needs `--in-place`.

## Global flags

| Flag | Meaning |
| --- | --- |
| `-o, --output PATH` | Output path, directory, template, or `-` |
| `-y, --yes, --overwrite` | Replace an existing output |
| `-n, --dry-run` | Plan and validate, write nothing |
| `--explain` | Print the planner route and its cost |
| `--via FORMAT` | Force the conversion through this format |
| `--format FORMAT` | Output format when the output path has no extension |
| `--json` | NDJSON events on stdout |
| `-j, --jobs N` | Worker threads. Default: one per CPU |
| `--mem-limit SIZE` | Memory budget for inputs in flight. Default: 2G |
| `--timeout DURATION` | Wall time for one file, such as `60s`. Default: none |
| `--password` | Prompt, or read `OXI_PASSWORD` |
| `--strip-metadata` | Drop EXIF, author and document metadata |
| `--deterministic` | Byte-identical output for identical input |
| `--in-place` | Allow an output to replace its input |
| `--font-dir DIR` | Extra font directory. Repeatable |
| `--no-local-resources` | Do not read images a Markdown or HTML input names by a relative path; show their alt text instead. See [Local images](#local-images) |
| `--no-system-fonts` | Do not fall back to system fonts for scripts the bundled fonts lack. Same as `OXI_NO_SYSTEM_FONTS=1` |
| `-X, --experimental` | Allow experimental tools |
| `-q, --quiet` | Errors only |
| `-v, --verbose` | More output. `-vv` shows progress |
| `--opt KEY=VALUE` | Option offered to implicit conversion steps, such as `quality=80`. Repeatable |
| `-f, --filter FILTER` | Pipeline such as `compress:q=70` |

Limit flags, all optional, override the library defaults for one run: `--limit-input`, `--limit-pixels`, `--limit-pages`, `--limit-ratio`, `--limit-decompressed`, `--limit-depth`, `--limit-entries`, `--limit-time`. Sizes accept suffixes such as `2G`. The library default wall time is 60 seconds; the CLI default is none.

A tool option whose name clashes with a global flag is renamed `--opt-<name>` on the CLI. The recipe key stays the snake_case field name.

## Common conversions

```sh
oxi report.pdf out.svg                 # first page as vector SVG (pdf.convert.pdf-svg)
oxi pdf to-svg report.pdf -o pages/    # every page: page-001.svg, page-002.svg, ...
oxi logo.png logo.svg                  # raster -> vector SVG via pure-Rust VTracer 1.0
oxi image trace logo.png -o logo.svg --preset poster --curve spline
oxi logo.svg logo.pdf                  # svg -> <vector> -> pdf, lossless
oxi report.pdf report.docx             # text, headings, tables, colors and images
oxi logo.svg logo.pdf --explain        # print the route and whether it is lossless
```

`PDF → SVG` outlines text and keeps paths and images as vectors. Patterns, soft masks and non-normal blend modes are approximated and reported as `W-PDF-SVG-LOSSY`. A multi-page PDF converted by extension keeps the first page and warns `W-PDF-FIRST-PAGE-ONLY`; `pdf to-svg` takes a page selection such as `1-3,7`.

Raster-to-SVG (`oxi logo.png logo.svg` or `oxi image trace`) traces PNG, JPEG, WebP, GIF, BMP, TIFF, QOI, AVIF or HEIC images into scalable SVG paths locally with VTracer 1.0 (`--preset poster|bw|photo`, `--mode color|binary|watershed`, `--hierarchical stacked|cutout`, `--curve spline|polygon|pixel`).

An image has no route to an editable document: `oxi scan.png scan.docx` exits 3 with `E-NO-ROUTE` and a hint to use OCR. On macOS, `oxi apple ocr-doc scan.png -o scan.docx` does that; on Windows, Linux or macOS without Apple Vision, build with `--features ml`, run `oxi models download ocrs-en --accept-licence` once, then pass `--engine ml -X` to `oxi pdf ocr` or run `oxi ml ocr -X` (the `ml.*` tools are experimental, so both need `-X`). See [Local models](#local-models).

## Fonts and non-Latin text

Layout uses the bundled fonts (Liberation, Carlito, Caladea and others), which cover Latin, Greek and Cyrillic. Fonts in a `--font-dir` directory win over them, so a document that asks for a family you have gets it.

For any other script (Arabic, Chinese, Japanese, Korean, Devanagari, Thai and so on), `oxi` falls back to the system's fonts, but only for the characters the bundled and `--font-dir` fonts cannot draw. A Latin document therefore renders with exactly the bundled fonts, and stays byte-identical with `--deterministic`, whatever fonts the machine has. The font for each script is chosen by the characters it covers (its `cmap`), preferring the usual system font for that script: PingFang, Hiragino, Apple SD Gothic Neo, Geeza Pro or Kohinoor on macOS; Microsoft YaHei, Yu Gothic, Malgun Gothic or Segoe UI on Windows; Noto on Linux. Font collections (`.ttc`) work.

System font directories:

| Platform | Directories |
| --- | --- |
| macOS | `/System/Library/Fonts`, `/Library/Fonts`, `~/Library/Fonts` |
| Windows | `%WINDIR%\Fonts`, `%LOCALAPPDATA%\Microsoft\Windows\Fonts` |
| Linux | `/usr/share/fonts`, `/usr/local/share/fonts`, `~/.local/share/fonts`, `~/.fonts`, `$XDG_DATA_HOME/fonts` |

They are read only when a document has such characters, and then only the font tables needed to check coverage; other commands never scan them. Font files over 64 MB are not used, which leaves out Apple Color Emoji on macOS: emoji then draw as boxes with a warning.

When a character still has no font, the run warns once per script with `W-FONT-MISSING-GLYPHS`, for example `Arabic text has no font; install one or pass --font-dir`. Font files that cannot be read are skipped with `W-FONT-UNREADABLE`.

For reproducible builds that must not depend on the machine's fonts, pass `--no-system-fonts` or set `OXI_NO_SYSTEM_FONTS=1`. Non-Latin text then needs a `--font-dir`.

## Local images

When a Markdown or HTML input is given as a file path, images it names by a relative path are read from the input's directory and embedded, so `oxi README.md README.pdf` shows `![logo](docs/logo.png)` and `oxi page.html page.pdf` shows `<img src="img/a.jpg">`. Each input in a batch resolves against its own directory.

- Only paths inside the input's directory (or below it) are read. `..`, absolute paths, `file:` URLs, Windows drive and UNC paths, NUL bytes and percent-encoded traversal such as `%2e%2e/` are refused, and so is a symlink whose target lies outside the directory.
- Remote images (`http:`, `https:`, `//host`) are never fetched.
- Only PNG, JPEG, GIF, WebP, BMP and SVG files are embedded. Each is held to `--limit-input`; one document reads at most 1000 files and 512 MB in total.
- Stdin input reads no local files. Neither do the Python, Node and WASM bindings when given bytes. In the MCP server, inputs already sit inside `--allow-dir`, and images resolve only below the input's own directory.
- Anything not embedded keeps its alt text, with a warning: `W-OFFICE-LOCAL-IMAGE-MISSING`, `-REFUSED`, `-TYPE`, or `W-OFFICE-LOCAL-IMAGE` when local resources are off.

Pass `--no-local-resources` (engine config `"local_resources": false`) to read nothing but the input.

## Metadata stripping

`--strip-metadata` asks every encoder to drop EXIF, author and document metadata, including on a same-format rewrite (`oxi in.pdf out.pdf --strip-metadata`). The strip tools work on the file directly:

| Tool | Removes |
| --- | --- |
| `pdf.strip` | metadata, XMP, JavaScript and actions, attachments, thumbnails |
| `office.strip` | DOCX/ODT `docProps` and `meta.xml`, HTML identity `<meta>` and `<title>`, RTF info |
| `slides.strip` | PPTX/ODP document properties; slide XML unchanged |
| `sheet.strip` | XLSX/ODS document properties; cell values unchanged |
| `archive.strip` | archive comments and entry timestamps |

```sh
oxi office strip contract.docx -o clean.docx
oxi slides strip deck.pptx -o clean.pptx
oxi sheet strip book.xlsx -o clean.xlsx
oxi archive strip bundle.zip -o clean.zip
```

## Native macOS tools

The `apple` family (`crates/oxi-apple`) is linked automatically into macOS builds of the CLI. It calls Apple Vision and ImageIO locally, with no model download and no network access.

| Command | Tool | Does |
| --- | --- | --- |
| `oxi apple ocr scan.png` | `apple.ocr` | Text with bounding boxes, as JSON. Images or PDFs |
| `oxi apple ocr-pdf scan.pdf -o out.pdf` | `apple.ocr-pdf` | Searchable PDF with an invisible, selectable text layer |
| `oxi apple ocr-doc scan.pdf -o out.docx` | `apple.ocr-doc` | OCR into a document; the extension picks DOCX, Markdown, HTML, TXT, RTF, ODT, EPUB or PDF |
| `oxi apple remove-bg photo.jpg -o cut.png` | `apple.remove-bg` | Vision Lift Subject foreground mask. macOS 14 or newer |
| `oxi apple barcode label.png` | `apple.barcode` | QR codes and barcodes |
| `oxi apple deskew photo.jpg -o flat.png` | `apple.deskew` | Document perspective correction (`--enhance` for contrast cleanup) |
| `oxi photo.heic photo.jpg` | `apple.decode.heic` | ImageIO HEIC decode |
| `oxi photo.png photo.heic` | `apple.encode.heic` | ImageIO HEIC encode (`--opt quality=85`) |

OCR options: `--level accurate|fast`, `--languages en-US,fr-FR`, `--dpi 72..300` for PDF input, and a page selection. `remove-bg` options: `--threshold 0.0..1.0` and `--background '#ffffff'`. `deskew` options: `--enhance` for contrast cleanup. On other systems these tools return `E-APPLE-PLATFORM`; there, `cargo build -p oxi-cli --features heic,rar` adds the software HEIC decoder and RAR extraction.

## Local models

The `ml` family (`--features ml` or `full`) runs local weights that are not shipped with oxi. Its tools are experimental: run them with `-X`, for example `oxi ml ocr scan.png -X`. `oxi models` fetches them:

```sh
oxi models list                                 # name, size, licence, status
oxi models download u2netp                      # one or more names
oxi models download ocrs-en --accept-licence    # CC-BY-SA-4.0 weights
oxi models download --all --accept-licence
oxi models verify                               # re-hash installed files
oxi models path                                 # print the directory
```

Models live in `OXI_MODEL_DIR` if it is set, otherwise in the per-user data directory: `~/Library/Application Support/oxibench/models` (macOS), `%LOCALAPPDATA%\oxibench\models` (Windows), `$XDG_DATA_HOME/oxibench/models` or `~/.local/share/oxibench/models` (Linux and others). Every tool with a `model_dir` option (`ml.*`, `pdf.ocr`) gets that directory when `--model-dir` is not given, including steps of `-f` filters and `oxi run` recipes named by full id. A bare verb such as `ocr` gets it only if every tool with that verb takes `model_dir`.

`download` runs the system `curl` (shipped with macOS, Windows 10 and later, and most Linux distributions) without a shell, with `--fail --location --proto =https --proto-redir =https` and `--max-filesize` set to the expected size. It writes to a hidden temporary file next to the target, checks the size and SHA-256 from `MODELS.md` at the repository root, then renames it into place. A wrong download is deleted and exits 4 (`E-ML-MODEL-SIZE` or `E-ML-MODEL-HASH`); a failed transfer exits 3 (`E-MODELS-DOWNLOAD`); a missing curl exits 3 (`E-MODELS-CURL`); Ctrl-C stops curl, deletes the temporary file and exits 130. Files that are already present and valid are not downloaded again.

A model whose weight licence is not permissive (MIT, Apache-2.0, BSD, ISC, Zlib, Unicode-3.0, CC0-1.0, MPL-2.0) downloads only with `--accept-licence`, or after a yes at the prompt when stdin is a terminal. Otherwise it exits 2 with `E-MODELS-LICENCE`, naming the licence and the source, before anything is fetched. An unknown name (including anything with a path in it) exits 2 with `E-MODELS-UNKNOWN`.

`verify` exits 0 when every checked model is intact, 4 when a file has the wrong size or hash, 2 when a named model is missing or partial, and 7 when the failures differ. With `--json`, `list`, `download` and `verify` print one `{"event": "model", ...}` line per model (name, version, licence, `licence_allowed`, size, status, files) and `path` prints one `{"event": "models-path", "path", "source", "exists"}` line. A build without the `ml` feature has no models: `oxi models` exits 3 with `E-MODELS-UNAVAILABLE`.

## MCP server

```sh
oxi mcp --allow-dir .                                 # compact (default)
oxi mcp --allow-dir . --mode full                     # every registered tool
oxi mcp --allow-dir . --mode full --families pdf,image
```

Compact mode lists five tools: `oxi_probe`, `oxi_convert`, `oxi_search_tools`, `oxi_run_tool` and `oxi_explain`. An agent finds a tool with `oxi_search_tools` and runs it with `oxi_run_tool`, so the `tools/list` reply stays small (the test suite holds it under 8 KB and at least five times smaller than full mode). `--mode full` lists one MCP tool per registered tool; `--families` narrows that list. Every path must be inside an `--allow-dir`.

## Tools and help

```sh
oxi tools
oxi tools --family pdf --json
oxi tools --all
oxi tools --stable
oxi help pdf.compress
oxi help pdf compress
```

`--all` includes codecs. `--stable` hides experimental tools. `oxi help` accepts a tool id (`pdf.compress`), a family and a verb (`pdf compress`), or a verb that belongs to only one tool.

Codecs (`image.decode.png`) are planner edges. They do not appear as `oxi image decode.png`. Converting `photo.png` to `photo.jpg` runs them.

## Exit codes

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

## Stability

Stable tools are frozen within a major version. Experimental tools are marked in help and need `-X`. Shell completions and man pages are generated from the same registry:

```sh
oxi completions bash
oxi manpages --dir man
cargo run -p xtask -- completions
```

`xtask completions` writes bash, zsh, fish and PowerShell scripts plus man pages under `docs/generated/`.
