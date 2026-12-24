# Install Oxibench

## Prebuilt CLI

`install.sh` (and `install.ps1` on Windows) downloads a release archive from GitHub Releases of `oxibench/oxi`, checks SHA-256 against the published `SHA256SUMS`, and copies `oxi` into a directory you can write to. The default prefix is `$HOME/.local` (binary in `$HOME/.local/bin`) for `install.sh` and `%LOCALAPPDATA%\oxi` (binary in `%LOCALAPPDATA%\oxi\bin`) for `install.ps1`, which takes `-Prefix`, `-Version` and `-Target`. The script does not use sudo and is meant to be downloaded and read before it is run.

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

Other CLI features:

| Feature | Adds |
| --- | --- |
| `mcp` (default) | the built-in `oxi mcp` server |
| `ml` | cross-platform pure-Rust local ML (`ml.ocr`, `ml.remove-background`, `ml.models`) on Windows, Linux and macOS |
| `apple` | native macOS Vision and ImageIO tools. Turned on automatically when building on macOS |
| `heic` | software HEIC decoding (patent-encumbered HEVC), for systems without ImageIO |
| `rar` | RAR extraction via `rars`, which uses `unsafe` SIMD and `libc` |
| `mimalloc` | the mimalloc allocator (C code, so off by default) |

```sh
cargo build --profile cli -p oxi-cli --features heic,rar
```

On macOS, `oxi tools --family apple` lists the native tools. `apple.remove-bg` needs macOS 14 or newer.

## Python

The distribution name is `oxibench`. The import name is `oxi`. From a checkout:

```sh
cd crates/oxi-py
python3 -m venv .venv
.venv/bin/pip install maturin pytest
.venv/bin/maturin develop
```

The extension links the default engine families (pdf, image, office, slides, sheet, archive, data, font, crypto, text), plus `apple` when built on macOS. Requires CPython 3.9 or newer (`abi3`).

## Node

The package name is `@oxibench/oxi`. From `crates/oxi-node`:

```sh
npm run build
npm test
```

The addon links the same families as the Python extension: the default set, plus `apple` on macOS. Prebuilt platform packages are optional dependencies under `npm/<triple>/`, so a published install does not compile. The package declares Node 18 or newer (`engines` in `package.json`).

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

## Desktop app

```sh
cargo run -p oxi-desktop
```

`oxi-desktop` embeds the web app (`site/`) in a native `wry` + `tao` window backed by the native engine (default families plus `audio`, `video`, and `apple` on macOS). Add `--features ml` to include local pure-Rust AI models.

To package the desktop app (requires the built browser engine in `crates/oxi-wasm/dist` and `node`):

- **macOS:** `crates/oxi-desktop/scripts/package-macos.sh` writes an ad-hoc signed bundle to `target/desktop/Oxibench.app` (releases also ship `.zip` and `.dmg`).
- **Windows:** `pwsh -File crates/oxi-desktop/scripts/package-windows.ps1 -Arch x64` writes `Oxibench-windows-x64-setup.exe` and portable `.zip` (and ARM64).
- **Linux:** `crates/oxi-desktop/scripts/package-linux.sh x64` writes `.AppImage`, `.deb`, and portable `.tar.gz` (and ARM64).

The `apple` family exists only on macOS; the other families behave the same on all three platforms.

## C library and MCP server

```sh
cargo build -p oxi-capi
oxi mcp --allow-dir .
cargo run -p oxi-mcp -- --allow-dir .
```

`oxi-capi` links the default families. Cargo writes `liboxi_capi` (the macOS install name is `liboxi.1.dylib`, the Linux SONAME is `liboxi.so.1`). The header is `crates/oxi-capi/include/oxi.h`. The MCP server is built into the CLI as `oxi mcp` and also ships as the standalone `oxi-mcp`. Both default to compact mode (five tools); add `--mode full` for every tool, and `--families pdf,image` to narrow it.

## Docs and the dependency check

```sh
cargo run -p xtask -- check-deps
cargo run -p xtask -- docs
mdbook build docs
```

`docs --check` exits non-zero when `docs/src/SUMMARY.md` or `docs/src/tools/` disagree with the registry.
