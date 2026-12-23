# Contributing to Oxibench

Found a bug or have an idea? [Open an issue](https://github.com/oxibench/oxi/issues/new/choose); no code is needed. The rest of this page is for changes to the code.

Oxibench is MIT OR Apache-2.0. One copyleft dependency in the default build would break that, so `cargo deny` enforces the license list in `deny.toml`.

External names used by the installers and release workflows live at the top of each of those files. The repository is `oxibench/oxi` and the site is `oxibench.foysalplanck.workers.dev`.

## Developer Certificate of Origin

Contributions are accepted under the [Developer Certificate of Origin](https://developercertificate.org/), version 1.1. There is no CLA.

Add a `Signed-off-by` line to every commit:

```text
git commit -s
```

That line certifies the statement at <https://developercertificate.org/>.

## Commits and merges

Use [Conventional Commits](https://www.conventionalcommits.org/):

```text
feat(pdf): add linearize
fix(archive): reject absolute entry paths
```

A breaking change uses `!` or a `BREAKING CHANGE:` footer. Release notes are generated with `git-cliff` (`cliff.toml`) and list breaking changes first.

Pull requests are squash-merged. The squash commit should itself be a conventional commit and carry the sign-off.

## Review

- One approval for an ordinary change.
- Two approvals for `unsafe`, the C ABI, security limits, or the CLI stable tier.

Design changes to the core, the CLI grammar, or the ABI start as a short RFC in `docs/rfcs/` (create the directory with the first RFC) before code.

Branch protection should require the CI workflow. That setting lives in the GitHub repository, not in the workflow file.

## Build and check

The toolchain is pinned in `rust-toolchain.toml` (Rust 1.99.1 with `rustfmt`, `clippy` and the `wasm32-unknown-unknown` target); `rustup` installs it on first use. Before opening a pull request run, for each crate you changed:

```sh
cargo fmt -p <crate>
cargo clippy -p <crate> --all-targets -- -D warnings
cargo test -p <crate>
```

CI also runs `cargo run -p xtask -- check-deps` (family isolation, async/network/UI bans, licences) and `cargo run -p xtask -- docs --check` (generated docs are current; run `cargo run -p xtask -- docs` to regenerate them).

## Adding a tool

Read `CLAUDE.md` before writing code. It is the contract: `oxi-core` is frozen, a family crate exports `register`, and tools use the ids and error codes described there. `docs/architecture.md` is the product spec, including the definition of done:

1. `#[derive(ToolOptions)]` options with defaults, ranges and doc comments.
2. At least three golden tests, including one malformed input.
3. A fuzz target if the tool parses bytes.
4. A criterion benchmark if the tool runs on hot paths.
5. Limits respected and progress reported per page, frame or chunk.
6. A generated docs page with CLI, Python and Node examples, lossiness notes and limits.
7. A working run in the WASM build, or a documented reason it is desktop-only.

## Adding a dependency

A pull request that adds a crate notes:

- License, checked by `cargo deny`.
- Maintenance: recent releases, more than one maintainer, or a clear owner.
- Unsafe usage, from `cargo geiger`.
- Binary size added, measured with `cargo bloat`.
- Whether a smaller crate, or about 200 lines of our own code, would do.

`cargo vet` is planned in `docs/architecture.md`, but this repository has no audit set yet, so there is nothing to record. `cargo deny check` and `cargo run -p xtask -- check-deps` are the enforced gates.

## Security

Do not open a public issue for a vulnerability. Read `SECURITY.md` and use the repository's private advisory form.

## Install

Download `install.sh`, read it, then run it. The script checks SHA-256 and does not use `sudo`. It does not download another script and execute it.

```sh
curl -fsSL -o install.sh https://oxibench.foysalplanck.workers.dev/install.sh
sh install.sh
```

On Windows, run `install.ps1`. It does not request Administrator.
