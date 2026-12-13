#!/bin/sh
# Fail when a local Docker image is over the distroless budget.
# Usage: image-size.sh <image-ref>
# Budget from docs/architecture.md. Change it here.
LIMIT=$((30 * 1024 * 1024))

set -eu

image=${1:?image}
bytes=$(docker image inspect "$image" --format '{{.Size}}')
printf '%s %s bytes (limit %s)\n' "$image" "$bytes" "$LIMIT"
if [ "$bytes" -gt "$LIMIT" ]; then
  echo "Docker image exceeds 30 MB" >&2
  exit 1
fi
