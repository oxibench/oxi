# How Oxibench compares

This page compares Oxibench with the tools people use today for the same jobs. It uses only numbers measured in this repository (`bench/compare.py`, `README.md`, `CHANGELOG.md`). Where a competitor is better, it says so. Competitor figures that are not measured here are not quoted.

All timings were measured on Apple Silicon (`arm64-apple-macosx`) with the stripped `--profile cli` binary, 3-run median. They are one machine's numbers, not a universal claim. Run `python3 bench/compare.py` to reproduce them on your own hardware.

## Measured baseline

| Metric | Oxibench | Compared against |
| --- | --- | --- |
| Stripped CLI size | `30.6 MiB` on Apple silicon, `44.2 MiB` static on Linux x86-64 (one `oxi` binary) | n/a |
| Cold start (`--version`) | `4.6 ms` | n/a |
| PDF merge, 2 files | `16.9 ms`, `16.1 MiB` peak RSS | Ghostscript `157.7 ms`, `32.1 MiB` |
| Markdown → HTML | `14.6 ms`, `14.2 MiB` peak RSS | Pandoc `30.1 ms`, `43.6 MiB` |
| DOCX → PDF (built-in Typst) | `46.8 ms`, `34.2 MiB` | LibreOffice `~1,400 ms` |
| BLAKE3 file hash | `7.8 ms` | `shasum` SHA-256 `12.2 ms` |
| MCP `tools/list`, compact | `5` tools, `4,718 B` | n/a |
| MCP `tools/list`, full | `118` tools, `166,052 B` (default macOS build) | compact is `-97.2%` |
| Web workbench, Simple Mode | `124` browser-local tools | n/a |

The DOCX → PDF row measures a simple generated document. It says nothing about how well a complex Word file lays out; see the trade-offs below.

## 1. Browser converters and toolkits

Compared with Jellykit, Smallpdf, iLovePDF and CloudConvert.

| | Oxibench web workbench | Typical hosted converter |
| --- | --- | --- |
| Where files go | Processed in your browser. The static site makes no upload request for tool work. | Uploaded to a server. |
| Ads and sponsors | None. | Varies; many free tiers show ads or limit use. |
| Offline | Static site; usable after it has loaded. | Needs a connection. |
| Modes | Simple (drop a file, search with `⌘K`) and Advanced (CLI pipeline builder, `--explain` route view, MCP token comparison). | One mode. |
| Engine | The same pure-Rust engine as the CLI, compiled to WebAssembly. | Server-side, closed. |
| Tool count | `124` browser-local tools in Simple Mode. | Jellykit lists about `551` micro-tools. |

Be clear about the last row: Jellykit has far more individual tools than Oxibench. A large share of any such catalogue is small single-purpose utilities. Oxibench's design goal (`docs/architecture.md`) is explicitly not to win on tool count, but on depth and reliability per format: real PDF, image, Office, archive and data processing, with no ads and no upload, from an engine you can also run in a terminal, a script or an AI agent.

Where hosted services still win: CloudConvert-style services support very long format lists and cloud-scale batch jobs without using your CPU; Smallpdf and iLovePDF ship polished e-signature and collaboration workflows that Oxibench does not try to replicate. The browser build is also limited by browser memory, and the largest or most exotic inputs are better handled by the native CLI.

## 2. The traditional CLI toolchain

Compared with ImageMagick + Ghostscript + Pandoc + LibreOffice + qpdf + poppler.

| | Oxibench | Classic stack |
| --- | --- | --- |
| Install | One binary of 31 to 44 MiB. | Six or more separate packages. |
| Memory safety | Pure Rust, `#![forbid(unsafe_code)]` set workspace-wide, hostile-input rules enforced by `CLAUDE.md` and fuzz targets. | C and C++ libraries; they have a long history of CVEs, so keeping them patched is on you. |
| Interface | One grammar: `oxi a.docx a.pdf`, `oxi pdf merge a.pdf b.pdf -o out.pdf`, `-f` filter chains, YAML/JSON recipes (`oxi run`). | One syntax per tool. |
| Routing | `--explain` prints the planned route and cost; `--via` forces an intermediate format. | You choose and chain tools by hand. |
| Reproducibility | `--deterministic` gives byte-identical output for identical input. | Usually not offered. |
| Errors | Stable codes (`E-<FAMILY>-<REASON>`), documented exit codes, `--json` NDJSON event stream. | Free-text stderr. |
| Limits | Input size, pixels, pages, decompression ratio and nesting depth are capped by default. | Per-tool, often unset. |
| Speed | See the measured rows above: PDF merge and Markdown → HTML were faster and used less memory than Ghostscript and Pandoc on this machine. | n/a |

Where the classic stack still wins:

- **LibreOffice** handles complex legacy `.doc` layouts and Word macro documents that Oxibench's Office codecs and Typst-based layout do not reproduce. Oxibench never runs macros by design (it reports them as probe flags). Expect layout differences on complicated Word files.
- **ImageMagick** has decades of exotic and scientific image formats and operators that Oxibench does not cover.
- **Ghostscript and poppler** have long-tested PostScript and PDF rendering corner cases. Oxibench's PDF stack is newer.
- The `46.8 ms` DOCX → PDF figure is for a simple document. Do not read it as "faster than LibreOffice on any file".

## 3. Vectorizers

Compared with Vectorizer.AI, Adobe Express and Inkscape's trace feature.

Oxibench includes raster-to-SVG tracing built on `vtracer 1.0`, in pure Rust:

```sh
oxi logo.png logo.svg
oxi image trace logo.png -o logo.svg --preset poster --curve spline
```

- Runs locally with no per-image credits, no watermark and no account. There is also an instant vectorizer in the browser workbench.
- Presets (`poster`, `bw`, `photo`), modes (`color`, `binary`, `watershed`), hierarchy and curve options are documented in `docs/src/cli.md`.
- Honest limit: it is classic algorithmic tracing, not a trained model. Paid AI vectorizers can produce cleaner results on photos and noisy art. Inkscape offers hands-on node editing that Oxibench does not. Tracing is best for logos, icons and flat art.

## 4. AI and MCP file tooling

`oxi mcp --allow-dir ./workspace` starts a stdio MCP server built into the CLI.

- **Small discovery cost.** The compact default exposes 5 tools (`oxi_probe`, `oxi_convert`, `oxi_search_tools`, `oxi_run_tool`, `oxi_explain`) in `4,718 B`. The full catalog is 119 tools in `167,743 B` on the default macOS build. That is `-97.2%` of the prompt tokens spent on tool definitions. Agents find the right tool with `oxi_search_tools` instead of loading every schema.
- **Jailed paths.** Every path is checked against `--allow-dir`. With no allowed directory every path is refused. Symlinks that leave the jail, `..` traversal and `-` (stdin/stdout) are refused before the engine opens anything.
- **Structured results.** Replies are JSON (paths, sizes, probe reports, plans). File bytes are never echoed into the model's context.
- `dry_run` plans a job and writes nothing.

## Honest trade-offs and current limitations

- **Opt-in codecs.** `heic` (software HEIC decode, patent-encumbered HEVC) and `rar` (RAR extraction, which uses `unsafe` SIMD and `libc`) are off by default. Enable them with `--features heic,rar`. On macOS, HEIC goes through the system ImageIO codecs instead.
- **Apple Vision is macOS-only.** `apple.ocr`, `apple.ocr-pdf`, `apple.ocr-doc`, `apple.remove-bg` (macOS 14+), `apple.deskew` and `apple.barcode` return `E-APPLE-PLATFORM` elsewhere. For OCR on other platforms, see the next point.
- **Cross-platform ML is experimental and opt-in.** The `ml` family (`--features ml`, behind `-X`) runs four tools in pure Rust through `rten` on Windows, Linux and macOS: `ml.remove-background` (u2netp), `ml.ocr` (ocrs models, about 0.6% character error rate on clean rendered text), `ml.transcribe` (Whisper tiny/base, 0-8% word error rate on synthetic speech) and `ml.upscale` (Real-ESRGAN). Models are not bundled: `oxi models download <name>` fetches them and checks size and SHA-256 against `MODELS.md`. The OCR weights are CC-BY-SA-4.0 and need `--accept-licence`. PP-OCR exports are refused because `ocrs` needs its own model layout.
- **Format fidelity.** Conversions that lose information are marked lossy in the planner (`--explain` reports whether a route is lossless). Office layout fidelity is below LibreOffice and Microsoft Office for complex documents.
- **Younger project.** The workspace version is `0.1.0`. Expect gaps, and file a format request or bug report if you hit one.
- **Size.** 31 to 44 MiB is small for a multi-family toolchain, but not small compared with any single-purpose utility; most of it is bundled fonts and the Typst layout engine.
- **Benchmarks.** One machine, one architecture, simple inputs, 3-run median. Competitor versions are whatever was installed when `bench/compare.py` ran.
- **Browser build.** The web workbench is bound by browser memory and does not include every native-only tool (for example the Apple Vision tools).

## Choosing

- Occasional one-off file jobs with privacy and no ads: the web workbench.
- Scripts, CI and pipelines where you want one binary, one grammar and reproducible output: the CLI.
- Agents that should touch files without loading hundreds of tool schemas: `oxi mcp`.
- Complex legacy Word layouts, exotic scientific image formats, hosted e-signature or collaboration: keep LibreOffice, ImageMagick or the hosted service for those jobs.
