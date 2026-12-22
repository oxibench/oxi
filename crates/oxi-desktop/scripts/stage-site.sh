#!/bin/sh
# Make the site folder the app ships: site/ without its scripts, plus the engine with hashed names.
# Usage: crates/oxi-desktop/scripts/stage-site.sh <new-folder>
set -eu
cd "$(dirname "$0")/../../.."
out=${1:?new folder}
[ ! -e "$out" ] || { echo "$out exists already" >&2; exit 1; }
mkdir -p "$out"
tar -c -C site --exclude ./scripts --exclude ./engine --exclude ./.gitignore --exclude '*.md' --exclude .DS_Store . | tar -x -C "$out"
node site/scripts/stage-engine.mjs --out "$out/engine"
