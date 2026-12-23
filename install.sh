#!/bin/sh
# Install oxi. POSIX sh. Does not use sudo and does not pipe a download into a shell.
# packaging/setup-oxi/install.sh must stay a copy of this file.
#
# External names. Change them here.
REPO="oxibench/oxi"
SITE="https://oxibench.foysalplanck.workers.dev"
#
# Release asset contract (must match .github/workflows/release.yml):
#   oxi-<version>-<rust-target>.tar.gz   Unix archive, member name "oxi"
#   oxi-<version>-<rust-target>.zip       Windows archive, member name "oxi.exe"
#   SHA256SUMS                            "<sha256><whitespace><filename>"
# Tag v<version> for a stable release, or the tag "nightly".

set -eu

PREFIX="${HOME}/.local"
VERSION=""
TARGET=""

die() {
  printf '%s\n' "$1" >&2
  exit 1
}

usage() {
  cat <<EOF
Usage: install.sh [--prefix DIR] [--version VERSION|nightly] [--target TRIPLE]

Installs the oxi binary from GitHub Releases of ${REPO} into DIR/bin
(default: \$HOME/.local/bin). The archive is saved to a file, its SHA-256 is
checked against the published SHA256SUMS, and a mismatch is refused.

This script never uses sudo. If DIR is not writable, choose another --prefix.

Download the script, read it, then run it. Do not pipe it into a shell.
EOF
}

detect_libc() {
  if [ -f /etc/alpine-release ]; then
    printf '%s\n' musl
    return
  fi
  if command -v ldd >/dev/null 2>&1; then
    if ldd --version 2>&1 | grep -i musl >/dev/null 2>&1; then
      printf '%s\n' musl
      return
    fi
  fi
  printf '%s\n' gnu
}

sha256_of() {
  file=$1
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{ print $1 }'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{ print $1 }'
  else
    die "need sha256sum or shasum to verify the download"
  fi
}

expected_hash() {
  sums=$1
  asset=$2
  awk -v name="$asset" '
    {
      hash = $1
      file = $2
      gsub(/\r/, "", hash)
      gsub(/\r/, "", file)
      if (file == name) { print hash; exit }
    }
  ' "$sums"
}

verify_sha256() {
  file=$1
  sums=$2
  asset=$3
  expected=$(expected_hash "$sums" "$asset")
  expected=$(printf '%s' "$expected" | tr 'A-F' 'a-f' | tr -d '\r\n')
  if [ -z "$expected" ]; then
    printf 'no SHA-256 published for %s\n' "$asset" >&2
    return 1
  fi
  case $expected in
    *[!0-9a-f]*)
      printf 'published checksum for %s is not hexadecimal\n' "$asset" >&2
      return 1
      ;;
  esac
  if [ "${#expected}" -ne 64 ]; then
    printf 'published checksum for %s is not 64 hex digits\n' "$asset" >&2
    return 1
  fi
  actual=$(sha256_of "$file")
  actual=$(printf '%s' "$actual" | tr 'A-F' 'a-f' | tr -d '\r\n')
  if [ "$actual" != "$expected" ]; then
    printf 'SHA-256 mismatch for %s\nexpected %s\nactual   %s\n' \
      "$asset" "$expected" "$actual" >&2
    return 1
  fi
  return 0
}

fetch() {
  url=$1
  dest=$2
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 --retry-delay 2 -A "oxi-install" -o "$dest" "$url"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$dest" --user-agent="oxi-install" "$url"
  else
    die "need curl or wget"
  fi
}

self_test() {
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/oxi-install-test.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT INT TERM
  printf 'ok' > "$tmp/payload"
  hash=$(sha256_of "$tmp/payload")
  printf '%s  payload\n' "$hash" > "$tmp/SHA256SUMS"
  verify_sha256 "$tmp/payload" "$tmp/SHA256SUMS" payload
  printf 'no' > "$tmp/payload"
  if verify_sha256 "$tmp/payload" "$tmp/SHA256SUMS" payload 2>/dev/null; then
    die "self-test: mismatch was accepted"
  fi
  printf 'self-test ok\n'
}

while [ $# -gt 0 ]; do
  case $1 in
    -h|--help)
      usage
      exit 0
      ;;
    --self-test)
      self_test
      exit 0
      ;;
    --prefix)
      [ $# -ge 2 ] || die "missing value for --prefix"
      PREFIX=$2
      shift 2
      ;;
    --prefix=*)
      PREFIX=${1#--prefix=}
      [ -n "$PREFIX" ] || die "empty --prefix"
      shift
      ;;
    --version)
      [ $# -ge 2 ] || die "missing value for --version"
      VERSION=$2
      shift 2
      ;;
    --version=*)
      VERSION=${1#--version=}
      shift
      ;;
    --target)
      [ $# -ge 2 ] || die "missing value for --target"
      TARGET=$2
      shift 2
      ;;
    --target=*)
      TARGET=${1#--target=}
      shift
      ;;
    *)
      die "unknown argument: $1"
      ;;
  esac
done

case ${VERSION:-latest} in
  ""|latest|nightly) ;;
  *[!0-9A-Za-z._-]*) die "refusing version ${VERSION}" ;;
esac
case ${TARGET:-unset} in
  unset) ;;
  *[!A-Za-z0-9_-]*) die "refusing target ${TARGET}" ;;
esac

os_name=$(uname -s)
machine=$(uname -m)
case $os_name in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) die "unsupported OS ${os_name}. On Windows, run install.ps1." ;;
esac
case $machine in
  x86_64|amd64) cpu=x86_64 ;;
  aarch64|arm64) cpu=aarch64 ;;
  *) die "unsupported architecture ${machine}" ;;
esac

if [ -z "$TARGET" ]; then
  case $os in
    darwin) TARGET="${cpu}-apple-darwin" ;;
    linux)
      libc=$(detect_libc)
      case $libc in
        musl) TARGET="${cpu}-unknown-linux-musl" ;;
        *) TARGET="${cpu}-unknown-linux-gnu" ;;
      esac
      ;;
  esac
fi

case ${VERSION:-latest} in
  ""|latest)
    tag=""
    ;;
  nightly)
    tag=nightly
    VERSION=nightly
    ;;
  v*)
    VERSION=${VERSION#v}
    tag="v${VERSION}"
    ;;
  *)
    tag="v${VERSION}"
    ;;
esac

workdir=$(mktemp -d "${TMPDIR:-/tmp}/oxi-install.XXXXXX")
trap 'rm -rf "$workdir"' EXIT INT TERM

if [ -z "$tag" ]; then
  fetch "https://api.github.com/repos/${REPO}/releases/latest" "$workdir/release.json"
  tag=$(awk -F '"' '/"tag_name"/ { print $4; exit }' "$workdir/release.json")
  [ -n "$tag" ] || die "could not read tag_name from the GitHub releases API"
  VERSION=${tag#v}
fi

case $tag in
  nightly) ;;
  v[0-9A-Za-z._-]*) ;;
  *) die "refusing tag ${tag}" ;;
esac

asset="oxi-${VERSION}-${TARGET}.tar.gz"
case $asset in
  *[!A-Za-z0-9._-]*) die "refusing asset name ${asset}" ;;
esac

base="https://github.com/${REPO}/releases/download/${tag}"
fetch "${base}/SHA256SUMS" "$workdir/SHA256SUMS"
fetch "${base}/${asset}" "$workdir/${asset}"

if ! verify_sha256 "$workdir/${asset}" "$workdir/SHA256SUMS" "$asset"; then
  die "refusing to install ${asset}"
fi

tar -xzf "$workdir/${asset}" -C "$workdir" oxi
[ -f "$workdir/oxi" ] || die "archive ${asset} has no oxi member at its root"

bindir="${PREFIX}/bin"
if ! mkdir -p "$bindir" 2>/dev/null || [ ! -w "$bindir" ]; then
  die "cannot write to ${bindir}. Choose a writable --prefix. This installer does not use sudo."
fi
cp "$workdir/oxi" "${bindir}/oxi"
chmod 755 "${bindir}/oxi"

printf 'installed %s\n' "${bindir}/oxi"
printf 'release %s from %s\n' "$tag" "$SITE"
case ":${PATH}:" in
  *":${bindir}:"*) ;;
  *) printf 'add %s to PATH\n' "$bindir" ;;
esac
"${bindir}/oxi" --version
