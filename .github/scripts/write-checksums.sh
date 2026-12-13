#!/bin/sh
# Write SHA256SUMS for every file in a directory except checksums and cosign bundles.
# Usage: write-checksums.sh <directory>
# Format: "<sha256><two spaces><filename>" (the format sha256sum prints).

set -eu

dir=${1:?directory}
cd "$dir"
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT

for file in *; do
  [ -f "$file" ] || continue
  case $file in
    SHA256SUMS | *.bundle) continue ;;
  esac
  sha256sum "$file"
done | sort -k 2 > "$tmp"

if [ ! -s "$tmp" ]; then
  echo "no files to checksum" >&2
  exit 1
fi
mv "$tmp" SHA256SUMS
trap - EXIT
echo "wrote $(wc -l < SHA256SUMS | tr -d ' ') checksums"
