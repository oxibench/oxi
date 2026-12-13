# Oxibench desktop (Linux)

Builds the Oxibench workbench (`oxi-ui --features desktop`, a Dioxus/WebView app) into a portable
directory and tarball, and installs a FreeDesktop launcher entry and icon for the current user.

## Prerequisites

The desktop shell uses GTK 3 and WebKit2GTK 4.1. The CLI (`oxi`) has no such requirement.

| Distro | Build packages |
| --- | --- |
| Debian / Ubuntu | `sudo apt install build-essential pkg-config libgtk-3-dev libwebkit2gtk-4.1-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev` |
| Fedora | `sudo dnf install gcc pkgconf-pkg-config gtk3-devel webkit2gtk4.1-devel libxdo-devel libappindicator-gtk3-devel librsvg2-devel` |
| Arch | `sudo pacman -S base-devel pkgconf gtk3 webkit2gtk-4.1 xdotool libappindicator-gtk3 librsvg` |

At run time only the libraries are needed (for example `libwebkit2gtk-4.1-0` and `libgtk-3-0` on Debian/Ubuntu).
Rust is pinned by `rust-toolchain.toml`.

## Build and package

```sh
packaging/linux/bundle.sh            # cargo build --release -p oxi-ui --features desktop
                                     # -> dist/oxibench-linux/ and dist/oxibench-linux.tar.gz
./dist/oxibench-linux/bin/oxi-ui     # launch from the portable directory
```

Options: `--bin <path>` use an existing binary, `--skip-build`, `--out <dir>` (basename must start
with `oxibench`), `--no-tar`.

## Install the launcher

```sh
packaging/linux/bundle.sh --install-desktop          # from a checkout
./dist/oxibench-linux/install-desktop.sh             # from the portable directory or tarball
```

Both install, without root, under `~/.local`:

- `bin/oxi-ui`
- `share/applications/oxibench.desktop` (Categories `Utility;Office;Graphics;`, MIME types for PDF,
  images, Office/OpenDocument files and archives)
- `share/icons/hicolor/scalable/apps/oxibench.svg` (from `assets/brand/svg/icon-windows-linux.svg`)

Make sure `~/.local/bin` is on `PATH`. To remove: delete those three files.

`StartupWMClass` is set to `oxi-ui`. If your desktop shows a second, generic icon in the dock, check the
window class with `xprop WM_CLASS` and adjust `oxibench.desktop`.

## CLI and ML

The CLI installs separately: `./install.sh`, the `.deb`/`.rpm` from `packaging/nfpm`, AUR
(`packaging/aur`), Nix (`packaging/nix`) or Homebrew on Linux. The release CLI is a single
binary (about 30 MiB on macOS arm64; the Linux size was not measured). Optional ML tools (`--features ml`) need model files fetched separately;
see `MODELS.md`. The macOS-only `apple` family is absent on Linux.
