#!/bin/sh
# Build the stripped static CLI and enforce the size budget.
# Also runs `oxi --version` and fails when that cold start exceeds the budget.
#
# Budgets from docs/architecture.md. Change them here.
# Measured 2026-12-23: 44.2 MiB (code 22.6, fonts and typesetting data 13.5). The limit catches growth.
MAX_BYTES=$((48 * 1024 * 1024))
COLD_START_BUDGET_MS=20
TARGET=x86_64-unknown-linux-musl

set -eu

cd "$(unset CDPATH; cd "$(dirname "$0")/../.." && pwd)"

cargo build --locked --profile cli -p oxi-cli --target "$TARGET"
bin="target/${TARGET}/cli/oxi"
if [ ! -f "$bin" ]; then
  printf 'missing %s\n' "$bin" >&2
  exit 1
fi

size=$(wc -c < "$bin" | tr -d ' ')
printf 'stripped CLI %s bytes (limit %s)\n' "$size" "$MAX_BYTES"
if [ "$size" -gt "$MAX_BYTES" ]; then
  echo "stripped CLI exceeds 48 MiB" >&2
  exit 1
fi

"$bin" --version

OXI_BIN=$bin OXI_BUDGET_MS=$COLD_START_BUDGET_MS python3 - << 'PY'
import os
import subprocess
import sys
import time

binary = os.environ["OXI_BIN"]
budget = float(os.environ["OXI_BUDGET_MS"])
started = time.perf_counter()
subprocess.run([binary, "--version"], check=True)
elapsed = (time.perf_counter() - started) * 1000
print(f"cold start {elapsed:.2f} ms (budget {budget:.0f} ms)")
if elapsed > budget:
    sys.exit(1)
PY
