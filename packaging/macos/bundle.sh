#!/usr/bin/env bash
# Build a double-clickable Oxibench.app (ad-hoc signed). macOS only.
# Usage: packaging/macos/bundle.sh [--bin <oxi-ui>] [--skip-build] [--out <Oxibench.app>]
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
export PATH="$HOME/.cargo/bin:$PATH"

BIN=""
OUT="$ROOT/dist/Oxibench.app"
SKIP_BUILD=0
while [ $# -gt 0 ]; do
  case "$1" in
    --bin) BIN="${2:?--bin needs a path}"; shift 2 ;;
    --out) OUT="${2:?--out needs a path}"; shift 2 ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    -h|--help) sed -n '2,3p' "$0"; exit 0 ;;
    *) echo "error: unknown argument: $1" >&2; exit 2 ;;
  esac
done

[ "$(uname -s)" = "Darwin" ] || { echo "error: macOS only" >&2; exit 1; }
for t in sips iconutil codesign plutil; do
  command -v "$t" >/dev/null || { echo "error: missing tool: $t" >&2; exit 1; }
done

# 0. Guard --out so rm -rf can never wipe a non-.app directory
case "$OUT" in
  *.app) ;;
  *) echo "error: --out must end with .app (got: $OUT)" >&2; exit 2 ;;
esac
case "$(basename "$OUT")" in
  .app|""|.|..) echo "error: invalid bundle name: $OUT" >&2; exit 2 ;;
esac

TARGET_DIR="${CARGO_TARGET_DIR:-$ROOT/target}"

# 1. Binary
if [ -z "$BIN" ]; then
  BIN="$TARGET_DIR/release/oxi-ui"
  if [ "$SKIP_BUILD" -eq 0 ]; then
    (cd "$ROOT" && cargo build --release -p oxi-ui --features desktop)
  fi
fi
[ -f "$BIN" ] || { echo "error: binary not found: $BIN (build it or pass --bin)" >&2; exit 1; }

# 2. Renderer for the icon
OXI="$TARGET_DIR/cli/oxi"
[ -x "$OXI" ] || OXI="$TARGET_DIR/debug/oxi"
[ -x "$OXI" ] || { echo "error: no oxi CLI at target/cli/oxi or target/debug/oxi (cargo build -p oxi-cli)" >&2; exit 1; }
SVG="$ROOT/assets/brand/svg/icon-bevel-macos.svg"
[ -f "$SVG" ] || { echo "error: missing $SVG" >&2; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# 3. Icon: 1024 PNG -> iconset -> icns
"$OXI" "$SVG" "$WORK/icon-1024.png" -y >/dev/null
SET="$WORK/Oxibench.iconset"
mkdir -p "$SET"
for s in 16 32 128 256 512; do
  d=$((s * 2))
  sips -z "$s" "$s" "$WORK/icon-1024.png" --out "$SET/icon_${s}x${s}.png" >/dev/null
  sips -z "$d" "$d" "$WORK/icon-1024.png" --out "$SET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$SET" -o "$WORK/Oxibench.icns"

# 4. Assemble bundle
plutil -lint "$HERE/Info.plist" >/dev/null
rm -rf "$OUT"
mkdir -p "$OUT/Contents/MacOS" "$OUT/Contents/Resources"
cp "$BIN" "$OUT/Contents/MacOS/oxi-ui"
chmod 755 "$OUT/Contents/MacOS/oxi-ui"
cp "$HERE/Info.plist" "$OUT/Contents/Info.plist"
cp "$WORK/Oxibench.icns" "$OUT/Contents/Resources/Oxibench.icns"
printf 'APPL????' > "$OUT/Contents/PkgInfo"

# 5. Ad-hoc sign
codesign --force --deep --sign - "$OUT"

echo "Built: $OUT ($(du -sh "$OUT" | cut -f1))"
