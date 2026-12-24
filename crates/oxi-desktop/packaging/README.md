# Packaging

Release builds are packaged automatically by `.github/workflows/release.yml` for macOS, Windows and Linux (x64 and ARM64) and published on GitHub Releases and the website.

## macOS

`crates/oxi-desktop/scripts/package-macos.sh` builds `target/desktop/Oxibench.app`. Release workflows also create `Oxibench-mac-<arch>.zip` and `Oxibench-mac-<arch>.dmg`. The signature is ad hoc. On another Mac the first start is blocked until the person allows it in System Settings, Privacy & Security. A Developer ID certificate and notarization would remove that step.

## Linux

Needs GTK 3 and WebKitGTK 4.1 with their development packages, plus `dpkg-deb` and `file`.

`crates/oxi-desktop/scripts/package-linux.sh <x64|arm64> [out-dir]` builds:
- `Oxibench-linux-<arch>.AppImage`
- `Oxibench-linux-<arch>.deb`
- `Oxibench-linux-<arch>.tar.gz` (portable archive with an `install.sh` for `~/.local`)

## Windows

Needs the WebView2 runtime, which Windows 11 includes, and Inno Setup 6 (`ISCC.exe`) for the installer.

`pwsh -File crates/oxi-desktop/scripts/package-windows.ps1 -Arch <x64|arm64> -OutDir dist-win` builds:
- `Oxibench-windows-<arch>-setup.exe` (per-user installer, no admin rights required)
- `Oxibench-windows-<arch>.zip` (portable folder with `Oxibench.exe` and `site/`)
