## Summary

## Definition of done for a new tool

Delete the checklist when this pull request does not add or change a tool.

- [ ] `#[derive(ToolOptions)]` options with defaults, ranges and doc comments
- [ ] At least three golden tests, including one malformed input
- [ ] A fuzz target if the tool parses bytes (`fuzz/fuzz_targets/<parser>.rs`)
- [ ] A criterion benchmark if the tool runs on hot paths
- [ ] Limits respected, and progress reported per page, frame or chunk
- [ ] A generated docs page with CLI, Python and Node examples, lossiness notes and limits
- [ ] A working run in the WASM build, or a documented reason it is desktop-only

## Adding a dependency

Delete this section when this pull request adds no crate.

- License, checked by `cargo deny`:
- Maintenance (recent releases, more than one maintainer, or a clear owner):
- Unsafe usage, from `cargo geiger`:
- Binary size added, measured with `cargo bloat`:
- Why a smaller crate, or about 200 lines of our own code, would not do:

## Test plan

- [ ] `cargo fmt -p <crate>`
- [ ] `cargo clippy -p <crate> --all-targets -- -D warnings`
- [ ] `cargo test -p <crate>`
- [ ] `cargo run -p xtask -- check-deps`
- [ ] `cargo run -p xtask -- docs --check` (run `cargo run -p xtask -- docs` if it reports drift)
