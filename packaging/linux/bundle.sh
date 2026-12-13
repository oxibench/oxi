#!/usr/bin/env bash
# Package the Oxibench desktop workbench (oxi-ui --features desktop) for Linux.
# Usage: packaging/linux/bundle.sh [--bin <oxi-ui>] [--skip-build] [--out <dir>] [--no-tar]
#        packaging/linux/bundle.sh --install-desktop [--bin <oxi-ui>] [--prefix <dir>]
# Needs GTK 3 and WebKit2GTK 4.1 dev packages to build (see packaging/linux/README.md).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
export PATH="$HOME/.cargo/bin:$PATH"

BIN=""
OUT="$ROOT/dist/oxibench-linux"
SKIP_BUILD=0
MAKE_TAR=1
INSTALL_DESKTOP=0
PREFIX="${HOME}/.local"
while [ $# -gt 0 ]; do
  case "$1" in
    --bin) BIN="${2:?--bin needs a path}"; shift 2 ;;
    --out) OUT="${2:?--out needs a path}"; shift 2 ;;
    --prefix) PREFIX="${2:?--prefix needs a path}"; shift 2 ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --no-tar) MAKE_TAR=0; shift ;;
    --install-desktop) INSTALL_DESKTOP=1; shift ;;
    -h|--help) sed -n '2,5p' "$0"; exit 0 ;;
    *) echo "error: unknown argument: $1" >&2; exit 2 ;;
  esac
done

[ "$(uname -s)" = "Linux" ] || { echo "error: Linux only" >&2; exit 1; }

TARGET_DIR="${CARGO_TARGET_DIR:-$ROOT/target}"
SVG="$ROOT/assets/brand/svg/icon-windows-linux.svg"
DESKTOP="$HERE/oxibench.desktop"
[ -f "$SVG" ] || { echo "error: missing $SVG" >&2; exit 1; }
[ -f "$DESKTOP" ] || { echo "error: missing $DESKTOP" >&2; exit 1; }

# Install the .desktop entry and icon for the current user. Does not need root.
install_desktop() {
  local bin_path="$1"
  local apps="$PREFIX/share/applications"
  local icons="$PREFIX/share/icons/hicolor/scalable/apps"
  mkdir -p "$apps" "$icons"
  cp "$SVG" "$icons/oxibench.svg"
  # Point Exec/TryExec at an absolute path so the launcher works without PATH.
  sed -e "s|^Exec=oxi-ui|Exec=$bin_path|" -e "s|^TryExec=oxi-ui|TryExec=$bin_path|" \
    "$DESKTOP" > "$apps/oxibench.desktop"
  chmod 0644 "$apps/oxibench.desktop"
  command -v update-desktop-database >/dev/null && update-desktop-database "$apps" 2>/dev/null || true
  command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -q -t "$PREFIX/share/icons/hicolor" 2>/dev/null || true
  echo "installed: $apps/oxibench.desktop"
  echo "installed: $icons/oxibench.svg"
}

# 1. Binary
if [ -z "$BIN" ]; then
  BIN="$TARGET_DIR/release/oxi-ui"
  if [ "$SKIP_BUILD" -eq 0 ]; then
    (cd "$ROOT" && cargo build --release -p oxi-ui --features desktop)
  fi
fi
[ -f "$BIN" ] || { echo "error: binary not found: $BIN (build it or pass --bin)" >&2; exit 1; }

if [ "$INSTALL_DESKTOP" -eq 1 ]; then
  mkdir -p "$PREFIX/bin"
  cp "$BIN" "$PREFIX/bin/oxi-ui"
  chmod 0755 "$PREFIX/bin/oxi-ui"
  echo "installed: $PREFIX/bin/oxi-ui"
  install_desktop "$PREFIX/bin/oxi-ui"
  exit 0
fi

# 2. Guard --out so rm -rf can never wipe an unrelated directory
case "$OUT" in
  ""|/|.|..|"$HOME"|"$ROOT") echo "error: refusing unsafe --out: '$OUT'" >&2; exit 2 ;;
esac
case "$(basename "$OUT")" in
  oxibench*) ;;
  *) echo "error: --out basename must start with 'oxibench' (got: $OUT)" >&2; exit 2 ;;
esac

# 3. Portable directory
rm -rf "$OUT"
mkdir -p "$OUT/bin" "$OUT/share"
cp "$BIN" "$OUT/bin/oxi-ui"
chmod 0755 "$OUT/bin/oxi-ui"
cp "$SVG" "$OUT/share/oxibench.svg"
cp "$DESKTOP" "$OUT/share/oxibench.desktop"
cat > "$OUT/install-desktop.sh" <<'INNER'
#!/usr/bin/env sh
# Install the launcher entry and icon for the current user (no root needed).
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
PREFIX="${1:-$HOME/.local}"
mkdir -p "$PREFIX/bin" "$PREFIX/share/applications" "$PREFIX/share/icons/hicolor/scalable/apps"
cp "$HERE/bin/oxi-ui" "$PREFIX/bin/oxi-ui"
cp "$HERE/share/oxibench.svg" "$PREFIX/share/icons/hicolor/scalable/apps/oxibench.svg"
sed -e "s|^Exec=oxi-ui|Exec=$PREFIX/bin/oxi-ui|" -e "s|^TryExec=oxi-ui|TryExec=$PREFIX/bin/oxi-ui|" \
  "$HERE/share/oxibench.desktop" > "$PREFIX/share/applications/oxibench.desktop"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$PREFIX/share/applications" 2>/dev/null || true
echo "Installed Oxibench under $PREFIX"
INNER
chmod 0755 "$OUT/install-desktop.sh"
cat > "$OUT/README.txt" <<'INNER'
Oxibench desktop (Linux, portable)

Run:      ./bin/oxi-ui
Install:  ./install-desktop.sh            (to ~/.local, no root)

Requires GTK 3 and WebKit2GTK 4.1 runtime libraries
(Debian/Ubuntu: libwebkit2gtk-4.1-0 libgtk-3-0).
INNER
echo "built: $OUT"

# 4. Tarball
if [ "$MAKE_TAR" -eq 1 ]; then
  TAR="$OUT.tar.gz"
  tar -C "$(dirname "$OUT")" -czf "$TAR" "$(basename "$OUT")"
  echo "built: $TAR"
fi
