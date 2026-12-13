#!/bin/sh
# 60-second fuzz of parser targets touched by a pull request.
#
# Layout the fuzz author owns:
#   fuzz/Cargo.toml
#   fuzz/fuzz_targets/<name>.rs    one cargo-fuzz target per parser
# A change under crates/oxi-<family>/ selects <family>, <family>_*, and <family>-*.
# A change to fuzz/Cargo.toml selects every target.
# A missing target warns and does not fail. A target that crashes fails.
# Requires RUSTUP_TOOLCHAIN=nightly (see fuzz-run.sh).

set -eu

BASE_SHA=${BASE_SHA:?}
FUZZ_SECONDS=${FUZZ_SECONDS:-60}
root=$(unset CDPATH; cd "$(dirname "$0")/../.." && pwd)
cd "$root"

if [ ! -f fuzz/Cargo.toml ]; then
  echo "::warning::fuzz/Cargo.toml is not present; no parser targets to run"
  exit 0
fi

changed=$(git diff --name-only "$BASE_SHA" HEAD)
families=$(mktemp)
targets=$(mktemp)
list=$(mktemp)
trap 'rm -f "$families" "$targets" "$list"' EXIT
printf '%s\n' "$changed" > "$list"

run_all=0
while IFS= read -r path; do
  [ -n "$path" ] || continue
  case $path in
    fuzz/Cargo.toml | fuzz/Cargo.lock)
      run_all=1
      ;;
    fuzz/fuzz_targets/*.rs)
      stem=${path##*/}
      stem=${stem%.rs}
      printf '%s\n' "$stem" >> "$targets"
      ;;
    crates/oxi-*/*)
      rest=${path#crates/oxi-}
      family=${rest%%/*}
      printf '%s\n' "$family" >> "$families"
      ;;
  esac
done < "$list"

if [ "$run_all" -eq 1 ]; then
  for path in fuzz/fuzz_targets/*.rs; do
    [ -f "$path" ] || continue
    stem=${path##*/}
    stem=${stem%.rs}
    printf '%s\n' "$stem" >> "$targets"
  done
fi

if [ -d fuzz/fuzz_targets ]; then
  sort -u "$families" -o "$families"
  while IFS= read -r family; do
    [ -n "$family" ] || continue
    found=0
    for path in fuzz/fuzz_targets/*.rs; do
      [ -f "$path" ] || continue
      stem=${path##*/}
      stem=${stem%.rs}
      if [ "$stem" = "$family" ]; then
        found=1
        printf '%s\n' "$stem" >> "$targets"
      else
        case $stem in
          "${family}_"* | "${family}-"*)
            found=1
            printf '%s\n' "$stem" >> "$targets"
            ;;
        esac
      fi
    done
    if [ "$found" -eq 0 ]; then
      echo "::warning::crates/oxi-${family} changed and fuzz/fuzz_targets has no ${family} target"
    fi
  done < "$families"
fi

if [ ! -s "$targets" ]; then
  echo "no fuzz targets touched"
  exit 0
fi

sort -u "$targets" -o "$targets"
while IFS= read -r name; do
  [ -n "$name" ] || continue
  echo "fuzz ${name} for ${FUZZ_SECONDS}s"
  if ! "$root/.github/scripts/fuzz-run.sh" "$name" "$FUZZ_SECONDS"; then
    exit 1
  fi
done < "$targets"
