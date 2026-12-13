# Installation

## Prebuilt CLI

`install.sh` (and `install.ps1` on Windows) downloads a release archive from GitHub Releases of `oxibench/oxi`, checks SHA-256 against the published `SHA256SUMS`, and copies `oxi` into a directory you can write to. The default prefix is `$HOME/.local`. The script does not use sudo and is meant to be downloaded and read before it is run.

```sh
./install.sh --prefix "$HOME/.local"
./install.sh --version 0.1.0
```

`version` is `latest`, `nightly`, or a version without a leading `v`. A checksum mismatch is a failed run. The same installer is the composite action in `packaging/setup-oxi`.

## From source

The toolchain is pinned in `rust-toolchain.toml` (Rust 1.99.1, with `rustfmt`, `clippy` and the `wasm32-unknown-unknown` target).

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --profile cli -p oxi-cli
```

The stripped binary is `target/cli/oxi`. `cargo build -p oxi-cli` writes a debug binary at `target/debug/oxi`. The `cli` profile inherits release and uses `panic = "abort"`.

Default features of the `oxi` facade, which the CLI turns on with its `families` feature:

| Feature | Families |
| --- | --- |
| default | pdf, image, office, slides, sheet, archive, data, font, crypto, text |
| full | default plus audio, video, ml |

```sh
cargo build --profile cli -p oxi-cli --features full
```

## Python

The distribution name is `oxibench`. The import name is `oxi`. From a checkout:

```sh
cd crates/oxi-py
python3 -m venv .venv
.venv/bin/pip install maturin pytest
.venv/bin/maturin develop
```

This checkout's extension links the data, text and crypto families, plus format detection. Office, PDF and image are not in that wheel. Requires CPython 3.9 or newer (`abi3`).

## Node

The package name is `@oxibench/oxi`. From `crates/oxi-node`:

```sh
npm run build
npm test
```

The addon in this checkout links data, text and crypto, the same set as the Python extension. Prebuilt platform packages are optional dependencies under `npm/<triple>/`, so a published install does not compile. Node 22 or newer is what the package declares.

## WASM

The package name is `@oxibench/wasm`. From `crates/oxi-wasm`:

```sh
npm run build
```

`scripts/build.mjs` writes one module per family into `dist/modules/`, plus the JS client. The Cargo target used in CI is:

```sh
cargo build --locked --profile wasm --target wasm32-unknown-unknown -p oxi-wasm
```

That default module is the `core` feature: detection, plus data, text and crypto.

## C library and MCP server

```sh
cargo build -p oxi-capi
cargo run -p oxi-mcp -- --allow-dir .
```

`oxi-capi` links the default families. Cargo writes `liboxi_capi` (the macOS install name is `liboxi.1.dylib`, the Linux SONAME is `liboxi.so.1`). The header is `crates/oxi-capi/include/oxi.h`. `oxi mcp` inside the CLI binary returns `E-MCP-UNAVAILABLE`; the server is `oxi-mcp`.

## Docs and the dependency check

```sh
cargo run -p xtask -- check-deps
cargo run -p xtask -- docs
mdbook build docs
```

`docs --check` exits non-zero when `docs/src/SUMMARY.md` or `docs/src/tools/` disagree with the registry.
