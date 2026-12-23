#Requires -Version 5.1
<#
.SYNOPSIS
  Install oxi on Windows. Verifies SHA-256 and does not elevate.
  packaging/setup-oxi/install.ps1 must stay a copy of this file.

.DESCRIPTION
  External names. Change them here.
    Repo: oxibench/oxi
    Site: https://oxibench.foysalplanck.workers.dev

  Release asset contract (must match .github/workflows/release.yml):
    oxi-<version>-<rust-target>.zip    member name "oxi.exe"
    SHA256SUMS                         "<sha256><whitespace><filename>"

  The script never starts itself as Administrator.
#>
[CmdletBinding()]
param(
    [string]$Prefix = $(Join-Path $env:LOCALAPPDATA 'oxi'),
    [string]$Version = '',
    [string]$Target = '',
    [switch]$SelfTest
)

$ErrorActionPreference = 'Stop'

# External names. Change them here.
$Repo = 'oxibench/oxi'
$Site = 'https://oxibench.foysalplanck.workers.dev'

function Write-InstallError {
    param([string]$Message)
    throw $Message
}

function Get-OxiSha256 {
    param([string]$Path)
    return (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant()
}

function Get-ExpectedHash {
    param([string]$SumsPath, [string]$AssetName)
    foreach ($line in Get-Content -LiteralPath $SumsPath) {
        if ($line -match '^\s*([0-9A-Fa-f]{64})\s+(\S+)\s*$') {
            if ($Matches[2] -eq $AssetName) {
                return $Matches[1].ToLowerInvariant()
            }
        }
    }
    Write-InstallError "no SHA-256 published for $AssetName"
}

function Test-OxiHash {
    param([string]$FilePath, [string]$SumsPath, [string]$AssetName)
    $expected = Get-ExpectedHash -SumsPath $SumsPath -AssetName $AssetName
    if ($expected.Length -ne 64) {
        Write-InstallError "published checksum for $AssetName is not 64 hex digits"
    }
    $actual = Get-OxiSha256 -Path $FilePath
    if ($actual -ne $expected) {
        Remove-Item -LiteralPath $FilePath -Force -ErrorAction SilentlyContinue
        Write-InstallError "SHA-256 mismatch for $AssetName`nexpected $expected`nactual   $actual"
    }
}

function Save-Url {
    param([string]$Url, [string]$Dest)
    $headers = @{ 'User-Agent' = 'oxi-install' }
    Invoke-WebRequest -Uri $Url -OutFile $Dest -Headers $headers -UseBasicParsing
}

if ($SelfTest) {
    $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("oxi-install-test-" + [guid]::NewGuid().ToString('n'))
    New-Item -ItemType Directory -Path $tmp | Out-Null
    try {
        $payload = Join-Path $tmp 'payload'
        $sums = Join-Path $tmp 'SHA256SUMS'
        Set-Content -LiteralPath $payload -Value 'ok' -NoNewline
        $hash = Get-OxiSha256 -Path $payload
        Set-Content -LiteralPath $sums -Value "$hash  payload"
        Test-OxiHash -FilePath $payload -SumsPath $sums -AssetName 'payload'
        Set-Content -LiteralPath $payload -Value 'no' -NoNewline
        $failed = $false
        try {
            Test-OxiHash -FilePath $payload -SumsPath $sums -AssetName 'payload'
        } catch {
            $failed = $true
        }
        if (-not $failed) {
            Write-InstallError 'self-test: mismatch was accepted'
        }
        Write-Output 'self-test ok'
    } finally {
        Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
    exit 0
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Warning 'This installer does not need Administrator and will not request it.'
}

if ($Version -eq 'latest') {
    $Version = ''
}
if ($Version -and $Version -notmatch '^(nightly|v?[0-9A-Za-z._-]+)$') {
    Write-InstallError "refusing version $Version"
}

if (-not $Target) {
    switch ($env:PROCESSOR_ARCHITECTURE) {
        'AMD64' { $cpu = 'x86_64' }
        'ARM64' { $cpu = 'aarch64' }
        default { Write-InstallError "unsupported architecture $($env:PROCESSOR_ARCHITECTURE)" }
    }
    $Target = "$cpu-pc-windows-msvc"
}
if ($Target -notmatch '^[A-Za-z0-9_-]+$') {
    Write-InstallError "refusing target $Target"
}

$tag = ''
if (-not $Version) {
    $headers = @{
        'User-Agent' = 'oxi-install'
        'Accept'     = 'application/vnd.github+json'
    }
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers $headers
    $tag = [string]$release.tag_name
    if (-not $tag) {
        Write-InstallError 'could not read tag_name from the GitHub releases API'
    }
    $Version = $tag.TrimStart('v')
} elseif ($Version -eq 'nightly') {
    $tag = 'nightly'
} else {
    $Version = $Version.TrimStart('v')
    $tag = "v$Version"
}

$asset = "oxi-$Version-$Target.zip"
if ($asset -notmatch '^[A-Za-z0-9._-]+$') {
    Write-InstallError "refusing asset name $asset"
}

$work = Join-Path ([System.IO.Path]::GetTempPath()) ("oxi-install-" + [guid]::NewGuid().ToString('n'))
New-Item -ItemType Directory -Path $work | Out-Null
try {
    $sumsPath = Join-Path $work 'SHA256SUMS'
    $archive = Join-Path $work $asset
    $base = "https://github.com/$Repo/releases/download/$tag"
    Save-Url -Url "$base/SHA256SUMS" -Dest $sumsPath
    Save-Url -Url "$base/$asset" -Dest $archive
    Test-OxiHash -FilePath $archive -SumsPath $sumsPath -AssetName $asset

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::OpenRead($archive)
    try {
        $entry = $zip.Entries | Where-Object { $_.FullName -eq 'oxi.exe' } | Select-Object -First 1
        if (-not $entry) {
            Write-InstallError "archive $asset has no oxi.exe at its root"
        }
        $binDir = Join-Path $Prefix 'bin'
        try {
            New-Item -ItemType Directory -Force -Path $binDir | Out-Null
        } catch {
            Write-InstallError "cannot create $binDir. Choose a writable -Prefix. This installer does not request Administrator."
        }
        $dest = Join-Path $binDir 'oxi.exe'
        try {
            [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $true)
        } catch {
            Write-InstallError "cannot write $dest. Choose a writable -Prefix. This installer does not request Administrator."
        }
    } finally {
        $zip.Dispose()
    }
} finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Output "installed $dest"
Write-Output "release $tag from $Site"
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($userPath -notlike "*$binDir*") {
    Write-Output "add $binDir to PATH"
}
& $dest --version
