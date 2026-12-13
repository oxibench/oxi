# Oxibench: rules for everyone working in this repository

Oxibench is one memory-safe Rust engine that reads, transforms and writes every common file format. Shells (CLI, C ABI, Python, Node, WASM, MCP, UI) call the same core and hold no format logic.

## The contract is `oxi-core`. Read it first.

`crates/oxi-core/src/` is frozen. Read `lib.rs`, `tool.rs`, `value.rs`, `ir.rs`, `ctx.rs`, `options.rs`, `error.rs`, `probe.rs` and the tests at the bottom of `pipeline.rs` before writing code. **Do not edit `oxi-core` or `oxi-schema`.** If the contract blocks you, work around it inside your crate and report the gap in your final message.

## Ownership

- You own the crate directories named in your task, and nothing else. Do not edit other crates, the root `Cargo.toml`, `CLAUDE.md` or `crates/oxi/`.
- Add dependencies in your own crate's `Cargo.toml` with explicit versions (use `cargo add -p <crate>`). Do not add to `[workspace.dependencies]`.
- Several agents work in this checkout at once. Do not run `git add`, `git commit`, `git stash`, `git checkout` or `cargo fmt --all`. Format only your crate: `cargo fmt -p <crate>`.
- `Cargo.lock` is shared; let cargo update it.

## How a family crate plugs in

- Export `pub fn register(reg: &mut oxi_core::Registry)`. Add every tool with `reg.add(MyTool)` and one prober with `reg.add_prober(MyProber)`.
- A tool is a unit struct implementing `oxi_core::Tool`. Options are a struct with `#[derive(ToolOptions)]`; read them with `MyOpts::from_options(opts)?`.
- **Family crates never import each other.** To use another family's codec, call `ctx.convert(value, Kind::..)`, `ctx.to_ir(..)` or `ctx.to_format(..)`. Allowed internal dependencies: `oxi-core`, and `oxi-render` where the task says so.
- No file-system, network, clock, thread-pool or async code in family crates. Inputs arrive as `Value`s; time is `ctx.now_epoch`. `rayon` is allowed for CPU work.

### Tool ids

- User tools: `<family>.<verb>`, lowercase kebab-case verb, `Role::Transform` or `Role::Inspect`. Prefer the fixed vocabulary: `convert`, `merge`, `split`, `compress`, `rotate`, `crop`, `resize`, `extract`, `strip`, `redact`, `sign`, `protect`, `unlock`, `ocr`, `render`, `validate`. Qualify when needed (`pdf.extract-text`).
- Codecs: `<family>.decode.<format>` (`Signature::decode`) and `<family>.encode.<format>` (`Signature::encode`). IR-to-IR bridges: `<family>.convert.<from>-<to>` with `Role::Convert`.
- Set `estimate()` to `Cost::LOSSY` on any step that loses information. The planner depends on it.
- Tools that work on a file's bytes without decoding declare `Kind::Format(X)` (one format) or `Kind::Any` (any file).
- A tool with several outputs declares `.many_out()` and gives each output `Blob` a distinct `name` such as `page-001.png`.

## Hostile input by default

- `#![forbid(unsafe_code)]` is set workspace-wide. Do not weaken it.
- No `unwrap`, `expect`, `panic!`, `unreachable!`, unchecked indexing or unchecked arithmetic on values that come from input. Every failure is an `OxiError` with a stable code `E-<FAMILY>-<REASON>` and, where useful, a hint. Use `ErrorKind::Corrupt` for bad input, `Unsupported` for missing features, `Password` for encryption.
- Enforce `ctx.limits` before allocating: `check_pixels`, `check_pages`, `check_entries`, `check_depth`, `check_decompressed`, `check_input`.
- Call `ctx.check_cancelled()?` and `ctx.progress(done, total, unit)` once per page, frame, entry or chunk.
- Never fetch remote resources, resolve XML external entities, run macros or JavaScript, or follow links. Report them as probe flags (`oxi_core::probe::flags`).
- Non-fatal problems are warnings: `ctx.warn("W-<FAMILY>-<REASON>", ...)`.
- With `ctx.deterministic`, output is byte-identical for identical input: no wall-clock timestamps, random ids or hash-map iteration order.
- With `ctx.strip_metadata`, encoders drop EXIF, author and document metadata.

## Dependencies and licences

- Pure Rust only. No crate that builds or links C or C++ (no `-sys` crates, no `cc`/`cmake` build scripts) unless your task says otherwise.
- Allowed licences: MIT, Apache-2.0, BSD-2/3-Clause, ISC, Zlib, Unicode-3.0, CC0, MPL-2.0. **Never GPL, LGPL, AGPL, SSPL or non-commercial.** Check each new crate's licence on crates.io before adding it and list what you added in your final message.
- Prefer a maintained crate; prefer no crate when 200 lines of our own code would do. Disable default features you do not need.

## Tests

- Every tool: at least three tests, one of them a malformed or hostile input that must return an error (never panic).
- Generate fixtures in code where possible. Small binary fixtures go in `crates/<crate>/tests/fixtures/`, each under 100 KB, with a `LICENSES.md` line saying where it came from. Do not download corpora.
- Tests may use `unwrap`: put `#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]` on the test module.
- Round-trip tests where a format promises losslessness.

## Before you finish

Run these for each crate you own, and fix everything they report:

```
cargo fmt -p <crate>
cargo clippy -p <crate> --all-targets -- -D warnings
cargo test -p <crate>
```

## Machine constraints

- Disk is nearly full. Before a build, run `df -h .`; if less than 2 GB is free, stop building and say so in your final message. Never set a separate `CARGO_TARGET_DIR`; everyone shares `target/`.
- Other agents hold the cargo build lock at times. "Blocking waiting for file lock" is normal: wait, do not kill it. Prefer `cargo check -p <crate>` while iterating.
- Rust tools are in `~/.cargo/bin`; start shell commands with `export PATH="$HOME/.cargo/bin:$PATH"`.

## Your final message

Report, in this order: tool ids added; formats and codecs covered; anything in your task you did not finish or that only partly works, stated plainly; crates added with their licences; the result of the three commands above. Do not claim something works unless a test proves it.
