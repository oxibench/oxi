<#
.SYNOPSIS
  Build the Oxibench desktop workbench and package a portable zip. Windows only.
.DESCRIPTION
  Runs `cargo build --release -p oxi-ui --features desktop`, then writes
  dist\Oxibench-windows-<arch>.zip containing Oxibench.exe and README.txt.
.PARAMETER Bin
  Use an existing oxi-ui.exe instead of target\release\oxi-ui.exe.
.PARAMETER SkipBuild
  Do not run cargo.
.PARAMETER Out
  Output zip path (must end in .zip; default dist\Oxibench-windows-<arch>.zip).
#>
[CmdletBinding()]
param(
  [string]$Bin = "",
  [switch]$SkipBuild,
  [string]$Out = ""
)
$ErrorActionPreference = 'Stop'

if (-not ($IsWindows -or $env:OS -eq 'Windows_NT')) { throw 'Windows only' }

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x86_64' }
if (-not $Out) { $Out = Join-Path $Root "dist\Oxibench-windows-$Arch.zip" }
if ($Out -notlike '*.zip') { throw "-Out must end with .zip (got: $Out)" }

$TargetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $Root 'target' }
if (-not $Bin) {
  $Bin = Join-Path $TargetDir 'release\oxi-ui.exe'
  if (-not $SkipBuild) {
    Push-Location $Root
    try {
      cargo build --release -p oxi-ui --features desktop
      if ($LASTEXITCODE -ne 0) { throw 'cargo build failed' }
    } finally { Pop-Location }
  }
}
if (-not (Test-Path -LiteralPath $Bin -PathType Leaf)) { throw "binary not found: $Bin (build it or pass -Bin)" }

$Stage = Join-Path ([IO.Path]::GetTempPath()) ("oxibench-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Stage | Out-Null
try {
  Copy-Item -LiteralPath $Bin -Destination (Join-Path $Stage 'Oxibench.exe')
  @"
Oxibench desktop (Windows, portable)

Run Oxibench.exe. No installer, no admin rights.

Requires the Microsoft Edge WebView2 Runtime. It is preinstalled on Windows 11
and current Windows 10; otherwise install the Evergreen runtime from
https://developer.microsoft.com/microsoft-edge/webview2/

The command-line tool is separate: scoop install oxi, or winget install Oxibench.Oxi.
"@ | Set-Content -Path (Join-Path $Stage 'README.txt') -Encoding ASCII

  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Out) | Out-Null
  if (Test-Path -LiteralPath $Out) { Remove-Item -LiteralPath $Out -Force }
  Compress-Archive -Path (Join-Path $Stage '*') -DestinationPath $Out
  Write-Host "built: $Out"
} finally {
  Remove-Item -LiteralPath $Stage -Recurse -Force -ErrorAction SilentlyContinue
}
