# Packaging

## macOS

`crates/oxi-desktop/scripts/package-macos.sh` builds `target/desktop/Oxibench.app`. The signature is ad hoc. On another Mac the first start is blocked until the person allows it in System Settings, Privacy & Security. A Developer ID certificate and notarization would remove that step.

## Linux (not built or tested yet)

Needs GTK 3 and WebKitGTK 4.1 with their development packages.

1. `cargo build --release -p oxi-desktop --features ml`
2. `crates/oxi-desktop/scripts/stage-site.sh stage/share/oxibench/site`
3. Install `target/release/oxi-desktop` as `<prefix>/bin/oxi-desktop`, the site as `<prefix>/share/oxibench/site`, `packaging/oxibench.desktop` in `<prefix>/share/applications` and `site/icons/icon-512.png` as `<prefix>/share/icons/hicolor/512x512/apps/oxibench.png`.

## Windows (not built or tested yet)

Needs the WebView2 runtime, which Windows 11 has.

1. `cargo build --release -p oxi-desktop --features ml`
2. Run `scripts/stage-site.sh` from Git Bash and put the result next to `oxi-desktop.exe` as `site`.
3. "Open with" works through the usual `oxi-desktop.exe "%1"`; a second start passes its files to the running window. There is no installer yet.
