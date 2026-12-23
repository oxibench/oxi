#!/bin/sh
# Stage the website into target/site and put it and the server online. Needs the browser engine in
# crates/oxi-wasm/dist and a wrangler login. See server/README.md.
#   server/deploy.sh            deploy
#   server/deploy.sh --stage    only make target/site
#   SITE=https://example.com server/deploy.sh    use another address in link previews and the sitemap
set -eu
cd "$(dirname "$0")/.."
out=target/site
wrangler=${WRANGLER:-npx --yes wrangler@4}
rm -rf target/site
crates/oxi-desktop/scripts/stage-site.sh "$out"
rm -rf target/site/desktop
cp install.sh install.ps1 "$out/"
default=https://oxibench.foysalplanck.workers.dev
if [ "${SITE:-$default}" != "$default" ]; then
  for f in index.html robots.txt sitemap.xml connect.js; do
    sed "s|$default|$SITE|g" "$out/$f" > "$out/$f.new" && mv "$out/$f.new" "$out/$f"
  done
fi
node site/scripts/stage-engine.mjs --stamp-only --site "$out" --out "$out/engine"
[ -z "$(find "$out" -type f -size +25M)" ] || { echo "a file is over Cloudflare's 25 MiB limit" >&2; exit 1; }
[ "${1:-}" != --stage ] || exit 0
cd server
$wrangler d1 execute oxibench --remote --yes --file schema.sql
$wrangler deploy
