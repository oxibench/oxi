# Oxibench.app (macOS)

Builds a double-clickable, ad-hoc-signed `Oxibench.app` with a native `.icns`
icon and Finder "Open With" associations (PDF, PNG, JPEG, HEIC, DOCX, PPTX,
XLSX, SVG, ZIP). Needs macOS 14+, Xcode command-line tools (`sips`,
`iconutil`, `codesign`) and the Rust toolchain.

```sh
cargo build -p oxi-cli                # once: provides target/debug/oxi, used to render the icon
packaging/macos/bundle.sh             # builds oxi-ui (release, --features desktop) -> dist/Oxibench.app
open dist/Oxibench.app
```

Options:

- `--bin <path>` use an existing `oxi-ui` binary instead of `target/release/oxi-ui`
- `--skip-build` do not run cargo (use with an existing binary)
- `--out <dir>` output bundle path (default `dist/Oxibench.app`)

The icon is rendered from `assets/brand/svg/icon-bevel-macos.svg` with
`target/cli/oxi` (or `target/debug/oxi`). Ad-hoc signing lets the local user
launch it; for distribution to others, sign with a Developer ID and notarize.
