#!/bin/sh
# Stage the website into target/site and put it and the server online. Needs the browser engine in
# crates/oxi-wasm/dist and a wrangler login. See server/README.md.
#   server/deploy.sh                 deploy
#   server/deploy.sh --stage         only make target/site
#   server/deploy.sh --redirect-old  once, after the move to a domain: the workers.dev address sends everyone to SITE
#   server/deploy.sh --stage-redirect  only make target/redirect, to look at it
set -eu

# The website's address, the one place to change it. Every link preview, canonical link, sitemap entry and install
# script in the staged copy follows it. For a domain of your own: https://example.com, without a slash at the end.
SITE=${SITE:-https://oxibench.foysalplanck.workers.dev}

old=https://oxibench.foysalplanck.workers.dev # the first address: stays as it is, --redirect-old needs it
cd "$(dirname "$0")/.."
wrangler=${WRANGLER:-npx --yes wrangler@4}
printf %s "$SITE" | grep -Eq '^https://[a-z0-9.-]+$' || { echo "SITE must look like https://example.com" >&2; exit 1; }

case "${1:-}" in
--redirect-old|--stage-redirect)
  [ "$SITE" != "$old" ] || { echo "set SITE to the new address first (the line at the top of this file)" >&2; exit 1; }
  rm -rf target/redirect
  mkdir -p target/redirect/public
  sed "s|@SITE@|$SITE|g" server/redirect/_redirects > target/redirect/public/_redirects
  cp server/redirect/off.js target/redirect/public/
  cp server/redirect/_headers target/redirect/public/
  cp server/redirect/wrangler.jsonc target/redirect/
  [ "$1" = --redirect-old ] || exit 0
  # The new address must work before the old one points at it.
  curl -fsS -o /dev/null "$SITE/sitemap.xml" || { echo "$SITE does not answer yet: run server/deploy.sh first" >&2; exit 1; }
  cd target/redirect
  exec $wrangler deploy
  ;;
''|--stage) ;;
*) echo "unknown option $1" >&2; exit 2 ;;
esac

out=${STAGE_DIR:-target/site} # STAGE_DIR: a new folder, for site/scripts/dev/seo-check.mjs
[ -n "${STAGE_DIR:-}" ] || rm -rf target/site
crates/oxi-desktop/scripts/stage-site.sh "$out"
rm -rf "$out/desktop"
cp install.sh install.ps1 "$out/"
node site/scripts/pages.mjs "$out"
written=$(sed -n 's|.*rel="canonical" href="\(https://[^/"]*\).*|\1|p' site/index.html) # the address in the source files
[ -n "$written" ] || { echo "no canonical link in site/index.html" >&2; exit 1; }
if [ "$SITE" != "$written" ]; then
  # Every text file, so a file added later cannot keep the old address.
  grep -rlF --exclude-dir=engine "$written" "$out" | while read -r f; do
    sed "s|$written|$SITE|g" "$f" > "$f.new" && mv "$f.new" "$f"
  done
fi
node site/scripts/stage-engine.mjs --stamp-only --site "$out" --out "$out/engine"
[ -z "$(find "$out" -type f -size +25M)" ] || { echo "a file is over Cloudflare's 25 MiB limit" >&2; exit 1; }
[ "${1:-}" != --stage ] && [ -z "${STAGE_DIR:-}" ] || exit 0
cd server
$wrangler d1 execute oxibench --remote --yes --file schema.sql
if [ "$SITE" = "$old" ]; then
  $wrangler deploy
else
  # A Worker of its own on the domain: the name `oxibench` is the workers.dev address, which --redirect-old needs.
  $wrangler deploy --name oxibench-web --domain "${SITE#https://}"
fi
