# Security and limits

Limits are on unless a run overrides them. The numbers below are `oxi_core::Limits::default` and `oxi::Config::default` in this tree. The [tool reference](tools/index.md) prints the same values from the live types, so a regenerated book tracks the code.

| Limit | Library default | CLI default |
| --- | --- | --- |
| Input size | 2 GiB | 2 GiB (`--limit-input`) |
| Decoded pixels | 268000000 | same (`--limit-pixels`) |
| Pages, sheets or slides | 10000 | same (`--limit-pages`) |
| Decompression ratio | 100:1 | same (`--limit-ratio`) |
| Decompressed bytes | 4 GiB | same (`--limit-decompressed`) |
| Nesting depth | 64 | same (`--limit-depth`) |
| Archive entries | 100000 | same (`--limit-entries`) |
| Wall time per file | 60 s | none (`--timeout`, `--limit-time`) |
| In-flight memory budget | 2 GiB | 2 GiB (`--mem-limit`) |

Hitting a limit fails that input with an `E-LIMIT-*` error and exit code 5. The rest of a batch continues. Exit 7 means the batch was mixed.

Other defaults that change what a tool is allowed to do:

- `--password` or `OXI_PASSWORD` supplies `Ctx::password`. A missing or wrong password is exit 6.
- `--strip-metadata` drops EXIF, author and document metadata.
- `--deterministic` asks tools for byte-identical output. Time comes from `SOURCE_DATE_EPOCH`, or 0.
- `--in-place` is required before an output may replace an input. `-y` is required before an output may replace some other existing file.
- Probe flags (`macros`, `javascript`, `external-refs`, `zip-bomb-ratio`, `path-traversal`, `gps-location`, `ext-mismatch`, `encrypted`, `embedded-files`) are reported. The engine does not run JavaScript or macros, and probe does not fetch external references.

The workspace lint forbids `unsafe` in family crates. `oxi-io` is the exception that is allowed to contain audited `unsafe` for memory maps. `cargo deny check` enforces the license list in `deny.toml`. `cargo run -p xtask -- check-deps` enforces three further rules on the resolved graph:

1. A format family crate does not depend on another format family. Its workspace dependencies are `oxi-core`, `oxi-io` and `oxi-render`, plus `oxi-typst-bridge` for `oxi-office`.
2. Engine and family crates do not depend on async runtimes (`tokio`, `async-std`, `smol`, `futures-executor`), HTTP or network crates (`reqwest`, `hyper`, `ureq`, `curl`, `surf`, `axum`, `actix-web`, `warp`, `tungstenite`), or UI crates (`dioxus`, `winit`, `tao`, `egui`, `iced`, `tauri`). The check is transitive. Shells may use those crates.
3. Every package in the default build graph carries a permissive license: MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, Zlib, Unicode-3.0, Unicode-DFS-2016, CC0-1.0, BSL-1.0, MPL-2.0, OFL-1.1, CDLA-Permissive-2.0, bzip2-1.0.6, plus `MIT-0` and `Apache-2.0 WITH LLVM-exception` from `deny.toml`. An `OR` expression passes when one side is entirely on that list. GPL, LGPL, AGPL, SSPL and non-commercial licenses fail when the expression cannot be satisfied without them.

The project license is MIT OR Apache-2.0.
