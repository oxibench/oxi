#!/bin/sh
# Build Oxibench.app into target/desktop/. Needs the browser engine in crates/oxi-wasm/dist
# (cd crates/oxi-wasm && npm ci && npm run build), node, and Xcode's command line tools.
# The signature is ad hoc: no paid certificate exists, so another Mac asks before the first start
# (Control-click the app, Open).
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
cd "$here/../.."
version=$(sed -n 's/^version = "\(.*\)"$/\1/p' Cargo.toml | head -n 1)
out=target/desktop
app=$out/Oxibench.app

cargo build --locked --release -p oxi-desktop --features ml

rm -rf "$out"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp target/release/oxi-desktop "$app/Contents/MacOS/"
sed "s/@VERSION@/$version/" "$here/packaging/Info.plist" > "$app/Contents/Info.plist"
plutil -lint -s "$app/Contents/Info.plist"
"$here/scripts/stage-site.sh" "$app/Contents/Resources/site"

set=$out/Oxibench.iconset
mkdir "$set"
for s in 16 32 128 256 512; do
  sips -z $s $s site/icons/icon-512.png --out "$set/icon_${s}x${s}.png" > /dev/null
  d=$((s * 2))
  [ $d -gt 512 ] || sips -z $d $d site/icons/icon-512.png --out "$set/icon_${s}x${s}@2x.png" > /dev/null
done
iconutil -c icns "$set" -o "$app/Contents/Resources/Oxibench.icns"
rm -rf "$set"

codesign --force --sign - "$app"
codesign --verify --strict "$app"
du -sh "$app"
