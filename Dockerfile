# syntax=docker/dockerfile:1
#
# External names. Change them here.
# Repository: oxibench/oxi
# Site: https://oxibench.foysalplanck.workers.dev
# GHCR image: ghcr.io/oxibench/oxi
# Docker Hub image: docker.io/oxibench/oxi
#
# Static musl build of `oxi` (cargo build --profile cli -p oxi-cli), copied
# into distroless static. The release profile strips the binary. The image
# budget in docs/architecture.md is under 30 MB; the CLI budget is under 25 MB.
# mimalloc stays off: the oxi-cli feature links C, and this image is the
# pure-Rust static binary.

# TODO: pin rust:1.99.1-alpine to an image digest.
FROM rust:1.99.1-alpine AS build

RUN apk add --no-cache musl-dev

WORKDIR /src
COPY rust-toolchain.toml Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY xtask ./xtask

ARG TARGETARCH
RUN set -eu; \
    case "${TARGETARCH}" in \
      amd64) rust_target=x86_64-unknown-linux-musl ;; \
      arm64) rust_target=aarch64-unknown-linux-musl ;; \
      *) echo "unsupported TARGETARCH=${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    rustup target add "${rust_target}"; \
    cargo build --locked --profile cli -p oxi-cli --target "${rust_target}"; \
    cp "target/${rust_target}/cli/oxi" /tmp/oxi

# TODO: pin gcr.io/distroless/static-debian12:nonroot to an image digest.
FROM gcr.io/distroless/static-debian12:nonroot

ARG OXI_REPO=oxibench/oxi
ARG OXI_SITE=https://oxibench.foysalplanck.workers.dev
LABEL org.opencontainers.image.source="https://github.com/${OXI_REPO}" \
      org.opencontainers.image.url="${OXI_SITE}" \
      org.opencontainers.image.licenses="MIT OR Apache-2.0" \
      org.opencontainers.image.title="oxi" \
      org.opencontainers.image.description="Read, transform and write every common file format"

COPY --from=build /tmp/oxi /oxi
USER nonroot
ENTRYPOINT ["/oxi"]
