# Oxibench on Windows

## CLI (`oxi`)

```powershell
scoop install oxi                  # once the Scoop bucket is published
winget install Oxibench.Oxi        # once the winget manifest is published
.\install.ps1                      # from a checkout: downloads, verifies SHA256SUMS, installs to %LOCALAPPDATA%\oxi\bin (-Prefix to change)
```

x86_64 and ARM64 builds are published. The release CLI is one binary of about 30 MiB (size measured on macOS arm64; not measured on Windows).
Manifests live in `packaging/scoop` and `packaging/winget`.

## Desktop workbench

```powershell
packaging\windows\bundle.ps1        # cargo build --release -p oxi-ui --features desktop
                                    # -> dist\Oxibench-windows-<arch>.zip (Oxibench.exe + README.txt)
```

Parameters: `-Bin <path>` use an existing `oxi-ui.exe`, `-SkipBuild`, `-Out <file.zip>`.
Unzip anywhere and run `Oxibench.exe`; no admin rights are needed.

The app renders in the **Microsoft Edge WebView2 Runtime**. It is preinstalled on Windows 11 and
current Windows 10. If the window stays blank, install the Evergreen runtime from
<https://developer.microsoft.com/microsoft-edge/webview2/>.

## Building from source

Install Rust through [rustup](https://rustup.rs) with the MSVC toolchain (Visual Studio Build Tools
with "Desktop development with C++"). `rust-toolchain.toml` pins the version.

```powershell
cargo build --profile cli -p oxi-cli     # target\cli\oxi.exe
cargo run -p oxi-ui --features desktop
```

## ML and platform notes

The `apple` family (Vision OCR, Lift Subject) is macOS only. On Windows, `ml.*` tools
(`--features ml`) verify model files from `MODELS.md`. `ml.remove-background` (u2netp), `ml.ocr` (ocrs models), `ml.transcribe` (Whisper tiny/base) and `ml.upscale` (Real-ESRGAN) run in pure Rust through `rten`; fetch models with `oxi models download <name>`
for inference on every platform; see `docs/oxisuite-roadmap.md`. Every other family behaves the same on
Windows, Linux and macOS.
