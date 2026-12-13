#!/bin/sh
# Build a deb and an rpm, including man pages and shell completions.
# Usage: package.sh <path-to-oxi> <rust-target> <version> <output-dir>
#
# crates/oxi-cli/src/main.rs dispatches:
#   oxi completions bash|zsh|fish|powershell|elvish
#   oxi manpages                  prints oxi.1 on stdout
#   oxi manpages --dir DIR        writes one page per command into DIR

set -eu

bin=${1:?path to oxi}
target=${2:?rust target}
version=${3:?version}
out=${4:?output directory}

case $version in
  v*) version=${version#v} ;;
esac

case $target in
  x86_64-*) arch=amd64 ;;
  aarch64-*) arch=arm64 ;;
  *)
    printf 'unsupported target %s\n' "$target" >&2
    exit 1
    ;;
esac

root=$(unset CDPATH; cd "$(dirname "$0")" && pwd)
mkdir -p "$out"
out=$(unset CDPATH; cd "$out" && pwd)
stage=$(mktemp -d "${TMPDIR:-/tmp}/oxi-nfpm.XXXXXX")
trap 'rm -rf "$stage"' EXIT INT TERM

mkdir -p "$stage/staging/completions" "$stage/staging/man"
cp "$bin" "$stage/staging/oxi"
chmod 755 "$stage/staging/oxi"

"$bin" completions bash > "$stage/staging/completions/oxi.bash"
"$bin" completions zsh > "$stage/staging/completions/_oxi"
"$bin" completions fish > "$stage/staging/completions/oxi.fish"
"$bin" manpages --dir "$stage/staging/man"

sed "s/^arch:.*/arch: ${arch}/; s/@@VERSION@@/${version}/g" "$root/nfpm.yaml" > "$stage/nfpm.yaml"

(
  cd "$stage"
  nfpm package --config nfpm.yaml --packager deb --target "$out"
  nfpm package --config nfpm.yaml --packager rpm --target "$out"
)
