#!/bin/sh
# Pack per-target CLI binaries into dist/.
# Usage: package-binaries.sh <version> <bins-dir> <dist-dir>
#
# bins-dir contains bin-<rust-target>/oxi or oxi.exe (uploaded by the build matrix).
# Unix archives contain one member, "oxi". Windows zips contain one member, "oxi.exe".
# Asset names: oxi-<version>-<rust-target>.tar.gz or .zip

set -eu

VERSION=${1:?version}
BINS=${2:?bins directory}
DIST=${3:?dist directory}

case $VERSION in
  v*) VERSION=${VERSION#v} ;;
esac
case $VERSION in
  *[!0-9A-Za-z._-]*)
    printf 'refusing version %s\n' "$VERSION" >&2
    exit 1
    ;;
esac

mkdir -p "$DIST"

found=0
for dir in "$BINS"/bin-*; do
  [ -d "$dir" ] || continue
  target=${dir##*/}
  target=${target#bin-}
  case $target in
    *[!A-Za-z0-9_-]*)
      printf 'refusing target %s\n' "$target" >&2
      exit 1
      ;;
  esac
  found=1
  case $target in
    *-pc-windows-*)
      bin=$dir/oxi.exe
      [ -f "$bin" ] || {
        printf 'missing %s\n' "$bin" >&2
        exit 1
      }
      asset="oxi-${VERSION}-${target}.zip"
      OXI_SRC=$bin OXI_DEST=$DIST/$asset python3 - << 'PY'
import os
import zipfile

src = os.environ["OXI_SRC"]
dest = os.environ["OXI_DEST"]
with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_DEFLATED) as archive:
    archive.write(src, arcname="oxi.exe")
PY
      ;;
    *)
      bin=$dir/oxi
      [ -f "$bin" ] || {
        printf 'missing %s\n' "$bin" >&2
        exit 1
      }
      asset="oxi-${VERSION}-${target}.tar.gz"
      tar -czf "$DIST/$asset" -C "$dir" oxi
      ;;
  esac
  printf 'packed %s\n' "$asset"
done

if [ "$found" -eq 0 ]; then
  echo "no bin-* directories to package" >&2
  exit 1
fi
