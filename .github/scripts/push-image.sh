#!/bin/sh
# Load the amd64 and arm64 tarballs and publish a multi-arch manifest list.
# Usage: push-image.sh <image> <version> <amd64-tar> <arm64-tar>
# The tarballs must already be tagged oxi:amd64 and oxi:arm64.
# Prints the manifest-list digest. Docker must already be logged in.
#
# External names are the image argument, for example ghcr.io/oxibench/oxi.

set -eu

image=${1:?image}
version=${2:?version}
amd64=${3:?amd64 tar}
arm64=${4:?arm64 tar}

case $version in
  v*) version=${version#v} ;;
esac

# Docker's progress is noisy. Only the manifest digest is written to stdout.
docker load -i "$amd64" >&2
docker load -i "$arm64" >&2

major=${version%%.*}
rest=${version#*.}
minor=${rest%%.*}
mm="${major}.${minor}"

for arch in amd64 arm64; do
  docker tag "oxi:${arch}" "${image}:${version}-${arch}"
  docker push "${image}:${version}-${arch}" >&2
done

docker buildx imagetools create \
  -t "${image}:${version}" \
  -t "${image}:${mm}" \
  -t "${image}:latest" \
  "${image}:${version}-amd64" \
  "${image}:${version}-arm64" >&2

digest=$(docker buildx imagetools inspect "${image}:${version}" | awk '/^Digest:/ { print $2; exit }')
case $digest in
  sha256:*) ;;
  *)
    echo "could not read the manifest digest" >&2
    exit 1
    ;;
esac
printf '%s\n' "$digest"
