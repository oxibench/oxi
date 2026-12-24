#!/bin/sh
# Build Oxibench Linux packages (.AppImage, .deb, .tar.gz).
# Needs GTK 3 and WebKitGTK 4.1 dev packages, dpkg-deb, node, and the browser engine in crates/oxi-wasm/dist.
# Usage: crates/oxi-desktop/scripts/package-linux.sh <x64|arm64> [out-dir]
set -eu

arch=${1:-x64}
case "$arch" in
  x64) deb_arch=amd64; appimage_arch=x86_64 ;;
  arm64) deb_arch=arm64; appimage_arch=aarch64 ;;
  *) echo "usage: $0 <x64|arm64> [out-dir]" >&2; exit 2 ;;
esac

here=$(cd "$(dirname "$0")/.." && pwd)
root=$(cd "$here/../.." && pwd)
cd "$root"

out=${2:-target/desktop-linux}
case "$out" in
  /*) ;;
  *) out="$root/$out" ;;
esac

version=$(sed -n 's/^version = "\(.*\)"$/\1/p' Cargo.toml | head -n 1)
work="$root/target/desktop-linux-work"

cargo build --locked --release -p oxi-desktop --features ml

rm -rf "$work"
mkdir -p "$work" "$out"
"$here/scripts/stage-site.sh" "$work/site"

bin="$root/target/release/oxi-desktop"
desktop_file="$here/packaging/oxibench.desktop"
icon_file="$root/site/icons/icon-512.png"

# 1. Debian package (.deb)
deb="$work/deb"
mkdir -p "$deb/DEBIAN" "$deb/usr/bin" "$deb/usr/share/oxibench" "$deb/usr/share/applications" "$deb/usr/share/icons/hicolor/512x512/apps"
cp "$bin" "$deb/usr/bin/oxi-desktop"
chmod 0755 "$deb/usr/bin/oxi-desktop"
cp -R "$work/site" "$deb/usr/share/oxibench/site"
cp "$desktop_file" "$deb/usr/share/applications/oxibench.desktop"
cp "$icon_file" "$deb/usr/share/icons/hicolor/512x512/apps/oxibench.png"
cat > "$deb/DEBIAN/control" <<EOF
Package: oxibench
Version: $version
Architecture: $deb_arch
Maintainer: Oxibench <foysalplanck@gmail.com>
Depends: libgtk-3-0t64 | libgtk-3-0, libwebkit2gtk-4.1-0
Section: utils
Priority: optional
Homepage: https://github.com/oxibench/oxi
Description: Local-first PDF, image, video and file workbench
 Convert, edit, compress and protect files on your own computer.
EOF
dpkg-deb --build --root-owner-group "$deb" "$out/Oxibench-linux-${arch}.deb"

# 2. Portable tarball (.tar.gz)
tar_root="$work/tar/oxibench"
mkdir -p "$tar_root/bin" "$tar_root/share/oxibench" "$tar_root/share/applications" "$tar_root/share/icons/hicolor/512x512/apps"
cp "$bin" "$tar_root/bin/oxi-desktop"
chmod 0755 "$tar_root/bin/oxi-desktop"
cp -R "$work/site" "$tar_root/share/oxibench/site"
cp "$desktop_file" "$tar_root/share/applications/oxibench.desktop"
cp "$icon_file" "$tar_root/share/icons/hicolor/512x512/apps/oxibench.png"
cat > "$tar_root/install.sh" <<'EOF'
#!/bin/sh
set -eu
prefix="${1:-$HOME/.local}"
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$prefix/bin" "$prefix/share/oxibench" "$prefix/share/applications" "$prefix/share/icons/hicolor/512x512/apps"
cp "$here/bin/oxi-desktop" "$prefix/bin/oxi-desktop"
chmod 0755 "$prefix/bin/oxi-desktop"
rm -rf "$prefix/share/oxibench/site"
cp -R "$here/share/oxibench/site" "$prefix/share/oxibench/site"
sed "s|^Exec=oxi-desktop|Exec=$prefix/bin/oxi-desktop|" "$here/share/applications/oxibench.desktop" > "$prefix/share/applications/oxibench.desktop"
cp "$here/share/icons/hicolor/512x512/apps/oxibench.png" "$prefix/share/icons/hicolor/512x512/apps/oxibench.png"
echo "Installed Oxibench to $prefix"
EOF
chmod 0755 "$tar_root/install.sh"
tar -czf "$out/Oxibench-linux-${arch}.tar.gz" -C "$work/tar" oxibench

# 3. AppImage
appdir="$work/AppDir"
mkdir -p "$appdir/usr/bin" "$appdir/usr/share/oxibench" "$appdir/usr/share/icons/hicolor/512x512/apps"
cp "$bin" "$appdir/usr/bin/oxi-desktop"
chmod 0755 "$appdir/usr/bin/oxi-desktop"
cp -R "$work/site" "$appdir/usr/share/oxibench/site"
cp "$desktop_file" "$appdir/oxibench.desktop"
cp "$icon_file" "$appdir/oxibench.png"
cp "$icon_file" "$appdir/.DirIcon"
cp "$icon_file" "$appdir/usr/share/icons/hicolor/512x512/apps/oxibench.png"
cat > "$appdir/AppRun" <<'EOF'
#!/bin/sh
HERE="$(dirname "$(readlink -f "$0")")"
exec "$HERE/usr/bin/oxi-desktop" "$@"
EOF
chmod 0755 "$appdir/AppRun"

tool="$work/appimagetool-${appimage_arch}.AppImage"
curl -fsSL -o "$tool" "https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-${appimage_arch}.AppImage"
chmod 0755 "$tool"
ARCH="$appimage_arch" APPIMAGE_EXTRACT_AND_RUN=1 "$tool" --no-appstream "$appdir" "$out/Oxibench-linux-${arch}.AppImage"
chmod 0755 "$out/Oxibench-linux-${arch}.AppImage"

ls -lh "$out"/Oxibench-linux-"${arch}".*
