# Command-line tool

The binary is `oxi` (`crates/oxi-cli`). Its grammar:

```text
oxi <INPUT>... <OUTPUT>                  convert by extension: oxi a.docx a.pdf
oxi <FAMILY> <ACTION> [INPUTS] [OPTS]    run a tool: oxi pdf merge a.pdf b.pdf -o out.pdf
oxi <INPUT> -f "<FILTER>" <OUTPUT>       pipeline: oxi scan.pdf -f "ocr:lang=eng | compress:q=70" out.pdf
oxi run <RECIPE> [INPUTS]                run a saved pipeline (YAML or JSON)
oxi probe <FILE>... [--json]             say what a file is and what is inside
oxi tools [--family F] [--json]          list tools and their options
oxi help <TOOL>                          options, examples and limits of one tool
oxi mcp                                  start the MCP server
```

`oxi mcp` in this binary returns `E-MCP-UNAVAILABLE`. The server is the `oxi-mcp` binary. See [MCP server](mcp.md).

Anything that is not a command or a family name is an implicit convert. The families the CLI knows by name are `pdf`, `image`, `office`, `slides`, `sheet`, `archive`, `data`, `font`, `crypto`, `text`, `audio`, `video`, `ml` and `render`. A family with no tools in the build still parses, and then reports that it is empty.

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
| `-X, --experimental` | Allow experimental tools |
| `-q, --quiet` | Errors only |
| `-v, --verbose` | More output. `-vv` shows progress |
| `--opt KEY=VALUE` | Option offered to implicit conversion steps, such as `quality=80`. Repeatable |
| `-f, --filter FILTER` | Pipeline such as `compress:q=70` |

Limit flags, all optional, override the library defaults for one run: `--limit-input`, `--limit-pixels`, `--limit-pages`, `--limit-ratio`, `--limit-decompressed`, `--limit-depth`, `--limit-entries`, `--limit-time`. Sizes accept suffixes such as `2G`. The library default wall time is 60 seconds; the CLI default is none.

A tool option whose name clashes with a global flag is renamed `--opt-<name>` on the CLI. The recipe key stays the snake_case field name.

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
