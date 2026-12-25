#!/bin/sh
# Run one cargo-fuzz target.
# Usage: fuzz-run.sh <target> <seconds>
#
# Layout the fuzz author owns:
#   fuzz/Cargo.toml
#   fuzz/fuzz_targets/<target>.rs
# The workflow must set RUSTUP_TOOLCHAIN=nightly. rust-toolchain.toml pins
# 1.99.1, and that file would otherwise hide the nightly toolchain cargo-fuzz needs.

set -eu

name=${1:?fuzz target}
seconds=${2:?seconds}

case $name in
  *[!A-Za-z0-9_-]*)
    printf 'refusing fuzz target %s\n' "$name" >&2
    exit 1
    ;;
esac
case $seconds in
  ''|*[!0-9]*)
    printf 'refusing fuzz seconds %s\n' "$seconds" >&2
    exit 1
    ;;
esac

root=$(unset CDPATH; cd "$(dirname "$0")/../.." && pwd)
cd "$root"

if [ ! -f "fuzz/fuzz_targets/${name}.rs" ]; then
  printf 'missing fuzz/fuzz_targets/%s.rs\n' "$name" >&2
  exit 1
fi

host=$(rustc -vV | sed -n 's/^host: //p')
if [ -z "$host" ]; then
  echo "could not determine rustc host triple" >&2
  exit 1
fi

cd fuzz
cargo fuzz run --target "$host" "$name" -- -max_total_time="$seconds" -timeout=30
