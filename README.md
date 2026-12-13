# Oxibench

Oxibench is one memory-safe Rust engine that reads, transforms and writes common file formats. The `oxi` CLI and the language bindings call that same engine. Format logic lives in family crates (`oxi-pdf`, `oxi-image`, and the rest), not in the shells.

The crate version in this tree is 0.1.0. The license is MIT OR Apache-2.0.

## Install the CLI

From a clone, with the toolchain in `rust-toolchain.toml`:

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --profile cli -p oxi-cli
# binary: target/cli/oxi
```

`install.sh` installs a released binary into `$HOME/.local/bin` (or `--prefix`). It downloads an archive from GitHub Releases of `oxibench/oxi`, checks SHA-256 against `SHA256SUMS`, and does not use sudo.

```sh
./install.sh --prefix "$HOME/.local"
```

## CLI

```sh
oxi notes.json notes.yaml
oxi notes.json -f "format:indent=2" out.json
oxi pdf merge a.pdf b.pdf -o out.pdf
oxi pdf compress scan.pdf --quality 70 -o small.pdf
oxi probe scan.pdf --json
oxi tools --family pdf
oxi help pdf.compress
```

Inputs can be paths, globs (`'*.pdf'`), `-` for stdin, or `@list.txt`. `-y` overwrites an existing output. `-n` plans and writes nothing. `--json` prints NDJSON events. Exit codes: 0 ok, 1 internal, 2 usage, 3 unsupported, 4 corrupt, 5 limit, 6 password, 7 batch partly failed, 130 cancelled.

`oxi mcp --allow-dir DIR` starts the built-in MCP server over stdio (also available standalone as `oxi-mcp`).

## Families

The default CLI (`oxi` feature `families`, which is the facade's default) links:

| Family | Examples |
| --- | --- |
| pdf | merge, split, compress, extract text |
| image | convert, resize, crop |
| office | documents through the shared IR, PDF via `oxi-typst-bridge` |
| slides | presentations |
| sheet | spreadsheets, CSV |
| archive | zip, tar, gzip and the other archive formats in the format table |
| data | JSON, YAML, TOML, XML, NDJSON |
| font | TTF, OTF, WOFF, WOFF2 |
| crypto | `crypto.hash`, age encryption |
| text | encoding, line endings, counts |

`cargo build -p oxi-cli --features full` also links audio, video and ml. Opt-in codecs kept out of the default build can be enabled with `--features heic` (patent-encumbered HEVC decoding) and `--features rar` (RAR extraction via `rars`, which uses `unsafe` SIMD and `libc`). The format ids themselves are the table in `oxi_core::format`, whether or not a codec is linked.

Generated pages for every registered tool: `cargo run -p xtask -- docs`, then the book under `docs/`.

## Bindings

| Shell | Crate / package | This checkout |
| --- | --- | --- |
| Rust | `oxi` (`Engine`, `registry`) | default families, or `full` |
| C | `oxi-capi` (`include/oxi.h`, ABI 1) | default families |
| Python | `oxibench`, `import oxi` | default families |
| Node | `@oxibench/oxi` | default families |
| WASM | `@oxibench/wasm` (`OxiClient` in a worker) | `core` module is data, text, crypto; other families are separate modules |
| MCP | `oxi mcp` / `oxi-mcp` | default families; paths must sit in `--allow-dir` |
| UI | `oxi-ui` (Dioxus desktop + web) | default families; auto-generated option forms & PWA assets |

```python
import oxi
oxi.convert("notes.json", "notes.yaml")
oxi.Pipeline(b'{"a": 1}', name="a.json").step("data.format", indent=2).run()
```

```js
import { convert, probe } from "@oxibench/oxi";
await convert("notes.json", "notes.yaml");
const info = await probe("notes.json");
```

Python, from `crates/oxi-py`: `maturin develop` (CPython 3.9+, package `oxibench`). Node, from `crates/oxi-node`: `npm run build`. WASM, from `crates/oxi-wasm`: `npm run build`. Job JSON, events and probe JSON are specified in `docs/engine-api.md`.

## Security defaults

Limits are on. Library defaults are a 2 GiB input, 268000000 decoded pixels, 10000 pages, a 100:1 decompression ratio, 4 GiB decompressed, nesting depth 64, 100000 archive entries, 60 s per file, and a 2 GiB in-flight memory budget. The CLI uses the same numbers and sets the wall-time limit to none until `--timeout`. A limit error exits 5.

`--strip-metadata` drops EXIF and document metadata. `--password` reads `OXI_PASSWORD` or prompts. `--deterministic` asks for byte-identical output. Probe can report `macros`, `javascript`, `external-refs`, `path-traversal` and the other flags in `oxi_core::probe::flags`. It does not run macros or JavaScript, and it does not fetch remote resources.

`cargo deny check` enforces `deny.toml`. `cargo run -p xtask -- check-deps` fails the build when a family crate depends on another family, when an engine or family crate pulls in an async runtime, HTTP stack or UI toolkit, or when a default-build dependency is outside the permissive license list.

## Build

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo test
cargo clippy --workspace --all-targets -- -D warnings
cargo run -p xtask -- check-deps
cargo run -p xtask -- docs
cargo run -p xtask -- budgets
```

`xtask budgets` compares a stripped `cli` or `release` binary with the 25 MB / 20 ms cold-start budgets, and gzipped WASM modules with 2 MB (core) and 3 MB (each family) when those artifacts exist. Debug binaries are reported and not failed.

CI is `.github/workflows/ci.yml`: fmt, clippy, tests on the default members, `wasm32-unknown-unknown`, `cargo deny`, `xtask check-deps`, and `xtask docs` plus `mdbook build docs` when `docs/book.toml` is present.

## License

MIT OR Apache-2.0 (`LICENSE-MIT`, `LICENSE-APACHE`). Dependency licenses are the allow list in `deny.toml`.
