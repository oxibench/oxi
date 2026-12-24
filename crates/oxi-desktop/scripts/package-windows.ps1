# Build Oxibench Windows portable zip and Inno Setup installer (.exe).
# Usage: pwsh -File crates/oxi-desktop/scripts/package-windows.ps1 [-Arch x64|arm64] [-OutDir dist-win]
param(
  [ValidateSet('x64', 'arm64')]
  [string]$Arch = 'x64',
  [string]$OutDir = 'dist-win'
)

$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..\..')
Set-Location $root

$cargoToml = Get-Content (Join-Path $root 'Cargo.toml') -Raw
if ($cargoToml -notmatch '(?m)^version\s*=\s*"([^"]+)"') {
  throw 'Could not read workspace version from Cargo.toml'
}
$version = $Matches[1]

cargo build --locked --release -p oxi-desktop --features ml
if ($LASTEXITCODE -ne 0) { throw "cargo build failed ($LASTEXITCODE)" }

$stageRoot = Join-Path $root 'target\desktop-win'
$appDir = Join-Path $stageRoot 'Oxibench'
$outFull = if ([System.IO.Path]::IsPathRooted($OutDir)) { $OutDir } else { Join-Path $root $OutDir }
if (Test-Path $stageRoot) { Remove-Item -Recurse -Force $stageRoot }
New-Item -ItemType Directory -Force -Path $appDir, $outFull | Out-Null

Copy-Item (Join-Path $root 'target\release\oxi-desktop.exe') (Join-Path $appDir 'Oxibench.exe')

$siteDest = Join-Path $appDir 'site'
New-Item -ItemType Directory -Force -Path $siteDest | Out-Null
$siteSrc = (Resolve-Path (Join-Path $root 'site')).Path
Get-ChildItem -Path $siteSrc -Force | Where-Object {
  $_.Name -notin @('scripts', 'engine', '.gitignore', '.DS_Store') -and -not ($_.PSIsContainer -eq $false -and $_.Extension -eq '.md')
} | ForEach-Object {
  Copy-Item -Recurse -Force $_.FullName (Join-Path $siteDest $_.Name)
}
# Remove nested markdown files inside site/
Get-ChildItem -Path $siteDest -Recurse -Filter '*.md' -File | Remove-Item -Force

node (Join-Path $root 'site\scripts\stage-engine.mjs') --out (Join-Path $siteDest 'engine')
if ($LASTEXITCODE -ne 0) { throw "stage-engine.mjs failed ($LASTEXITCODE)" }

$icoPath = Join-Path $appDir 'oxibench.ico'
node (Join-Path $root 'crates\oxi-desktop\scripts\make-ico.mjs') $icoPath
if ($LASTEXITCODE -ne 0) { throw "make-ico.mjs failed ($LASTEXITCODE)" }

$zipPath = Join-Path $outFull "Oxibench-windows-$Arch.zip"
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
Compress-Archive -Path (Join-Path $appDir '*') -DestinationPath $zipPath -CompressionLevel Optimal
if (-not (Test-Path $zipPath) -or (Get-Item $zipPath).Length -eq 0) {
  throw "Portable zip missing or empty: $zipPath"
}

function Find-Iscc {
  $cmd = Get-Command iscc -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($p in @(
    'C:\Program Files (x86)\Inno Setup 6\ISCC.exe',
    'C:\Program Files\Inno Setup 6\ISCC.exe'
  )) {
    if (Test-Path $p) { return $p }
  }
  return $null
}

$iscc = Find-Iscc
if (-not $iscc) {
  if (Get-Command choco -ErrorAction SilentlyContinue) {
    choco install -y innosetup
  } elseif (Get-Command winget -ErrorAction SilentlyContinue) {
    winget install --id JRSoftware.InnoSetup --silent --accept-package-agreements --accept-source-agreements
  }
  $iscc = Find-Iscc
}
if (-not $iscc) { throw 'Inno Setup (ISCC.exe) could not be found or installed' }

$archAllowed = if ($Arch -eq 'arm64') { 'arm64' } else { 'x64compatible' }
$archMode = if ($Arch -eq 'arm64') { 'arm64' } else { 'x64compatible' }
$setupBase = "Oxibench-windows-$Arch-setup"
$issPath = Join-Path $stageRoot 'oxibench.iss'

@"
[Setup]
AppId={{8E3C6D4F-4E91-4B2A-9D1F-3E6F20B4A101}
AppName=Oxibench
AppVersion=$version
AppPublisher=Oxibench
AppPublisherURL=https://github.com/oxibench/oxi
AppSupportURL=https://github.com/oxibench/oxi/issues
DefaultDirName={localappdata}\Oxibench
DefaultGroupName=Oxibench
PrivilegesRequired=lowest
ArchitecturesAllowed=$archAllowed
ArchitecturesInstallIn64BitMode=$archMode
SetupIconFile=$icoPath
UninstallDisplayIcon={app}\oxibench.ico
OutputDir=$outFull
OutputBaseFilename=$setupBase
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern
DisableProgramGroupPage=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "$appDir\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Oxibench"; Filename: "{app}\Oxibench.exe"; IconFilename: "{app}\oxibench.ico"
Name: "{autodesktop}\Oxibench"; Filename: "{app}\Oxibench.exe"; IconFilename: "{app}\oxibench.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\Oxibench.exe"; Description: "{cm:LaunchProgram,Oxibench}"; Flags: nowait postinstall skipifsilent
"@ | Set-Content -Path $issPath -Encoding UTF8

& $iscc $issPath
if ($LASTEXITCODE -ne 0) { throw "ISCC failed ($LASTEXITCODE)" }

$setupPath = Join-Path $outFull "$setupBase.exe"
if (-not (Test-Path $setupPath) -or (Get-Item $setupPath).Length -eq 0) {
  throw "Installer exe missing or empty: $setupPath"
}

Get-Item $setupPath, $zipPath | Select-Object Name, Length
