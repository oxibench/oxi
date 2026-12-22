#!/bin/sh
# Run tests/window/*.js in the real window (debug build, never in front, no sound, no dialogs) with a
# temporary data folder. Usage: window-check.sh [<oxi-desktop binary> [<site folder>]]
set -u
cd "$(dirname "$0")/../../.."
bin=${1:-target/debug/oxi-desktop}
site=${2:-site}
t=$(mktemp -d)
mkdir "$t/files" "$t/home"
# WebKit keeps its files under the home folder; this moves them into the temporary one.
export CFFIXED_USER_HOME="$t/home"
printf 'hi\n' > "$t/files/a.txt"
# One process per test and data folder, all at once.
check() { # name, script, data folder
  "$bin" --self-test "crates/oxi-desktop/tests/window/$2.js" --root "$site" --data "$t/$3" --files "$t/files" > "$t/$1.out" 2> "$t/$1.err"
  echo $? > "$t/$1.code"
}
check facts facts d1 &
check editors editors d2 &
{ check doc-write doc-write d3; check doc-read doc-read d3; } &
check events events d4 &
# A second launch hands its file to the "events" run and must end at once.
i=0
while [ ! -e "$t/files/saved/listening" ] && [ $i -lt 150 ]; do sleep 0.2; i=$((i + 1)); done
[ $i -ge 150 ] || "$bin" --root "$site" --data "$t/d4" "$t/files/a.txt"
wait
bad=0
for n in facts editors doc-write doc-read events; do
  code=$(cat "$t/$n.code")
  [ "$code" = 0 ] || bad=1
  echo "== $n: exit $code"
  cut -c1-3000 "$t/$n.out"
  grep -v '^page ready' "$t/$n.err"
done
grep -q '"w":1280' "$t/d4/window.json" || { echo "the window's place was not saved"; bad=1; }
[ "$(uname)" != Darwin ] || [ -d "$t/home/Library/WebKit" ] || echo "note: WebKit did not use the temporary home"
rm -rf "$t"
exit $bad
