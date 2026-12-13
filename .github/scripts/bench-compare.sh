#!/bin/sh
# Compare Criterion benchmarks on HEAD with the pull-request base.
# Fails when any shared benchmark is more than REGRESSION_LIMIT slower (default 5%).
#
# Layout the benchmark author owns:
#   crates/<crate>/benches/*.rs    Criterion benches on default workspace members
#   bench/Cargo.toml               optional end-to-end suite
# Benchmarks must be Criterion and must accept --save-baseline.
# A tree with no benches exits 0.

set -eu

BASE_SHA=${BASE_SHA:?}
LIMIT=${REGRESSION_LIMIT:-0.05}
root=$(unset CDPATH; cd "$(dirname "$0")/../.." && pwd)
cd "$root"

found=0
if [ -f bench/Cargo.toml ]; then
  found=1
fi
if find crates -path '*/benches/*.rs' -type f | grep -q .; then
  found=1
fi
if [ "$found" -eq 0 ]; then
  echo "no Criterion benches found; the regression gate is not applied"
  exit 0
fi

run_benches() {
  label=$1
  cargo bench -- --sample-size 10 --warm-up-time 1 --measurement-time 5 --save-baseline "$label"
  if [ -f bench/Cargo.toml ]; then
    cargo bench --manifest-path bench/Cargo.toml -- \
      --sample-size 10 --warm-up-time 1 --measurement-time 5 --save-baseline "$label"
  fi
}

run_benches pr

parent=$(mktemp -d "${TMPDIR:-/tmp}/oxi-bench.XXXXXX")
tmp="$parent/base"
cleanup() {
  git worktree remove --force "$tmp" 2>/dev/null || true
  rm -rf "$parent"
}
trap cleanup EXIT

git worktree add --detach "$tmp" "$BASE_SHA"
(
  cd "$tmp"
  cargo bench -- --sample-size 10 --warm-up-time 1 --measurement-time 5 --save-baseline base
  if [ -f bench/Cargo.toml ]; then
    cargo bench --manifest-path bench/Cargo.toml -- \
      --sample-size 10 --warm-up-time 1 --measurement-time 5 --save-baseline base
  fi
)

python3 "$root/.github/scripts/compare-criterion.py" \
  --base "$tmp/target" \
  --pr "$root/target" \
  --limit "$LIMIT"
