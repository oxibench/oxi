# Fuzzing

One `cargo-fuzz` target per parser family. A pull request that touches `crates/oxi-<family>/` or one of these targets is fuzzed for 60 seconds by `.github/scripts/fuzz-touched.sh`.

| Target | What it feeds |
| --- | --- |
| `detect` | Magic bytes, ZIP/ISO-BMFF/RIFF/EBML/gzip containers, text sniffing |
| `pipeline` | Filter strings and YAML/JSON recipes |
| `pdf` | Probe, `pdf.decode.doc`, metadata, extract-text |
| `image` | Probe and decode of PNG, JPEG, GIF, WebP, BMP, TIFF, ICO, QOI, SVG |
| `office` | Probe and decode of DOCX, ODT, RTF, HTML, Markdown, EPUB |
| `slides` | Probe and decode of PPTX and ODP |
| `sheet` | Probe and decode of CSV, XLSX, ODS |
| `archive` | Probe, decode, list and extract of ZIP, TAR, GZ, BZ2, XZ, ZSTD, 7z, tar.gz |
| `data` | Probe and decode of JSON, YAML, TOML, XML, NDJSON |
| `font` | Probe and `font.inspect` of TTF, OTF, WOFF, WOFF2 |
| `crypto` | Age header probe and `crypto.decrypt` |
| `text` | Encoding detect and convert |
| `audio` | Probe and decode of WAV, FLAC, OGG, MP3, AAC |
| `video` | Probe and decode of MP4, WebM, MKV, plus GIF import |

Every target runs with hostile-input limits: 1 MiB input, 4 million pixels, 100 pages, 1000 archive entries, depth 32, 4 MiB decompressed, ratio 32:1, and a 2 second deadline. A sample that exceeds a limit returns an error. A panic is a crash.

## Running a target

`cargo-fuzz` needs nightly. The repository pins stable in `rust-toolchain.toml`, so point rustup at nightly for this directory only:

```sh
rustup toolchain install nightly
cd fuzz
cargo +nightly fuzz run pdf -- -max_total_time=60 -timeout=30
```

The same invocation the CI script uses, from the repository root, with `RUSTUP_TOOLCHAIN=nightly`:

```sh
RUSTUP_TOOLCHAIN=nightly .github/scripts/fuzz-run.sh pdf 60
```

## Stable Rust

`bench/tests/smoke_fuzz.rs` calls this crate's `exercise` module on stable Rust (no libFuzzer). It drives every parser above with pseudo-random bytes, truncated headers, repeated bytes, nested delimiters, and `corpus/smoke/hostile/`, and fails if any of them panic.

```sh
cargo test --manifest-path bench/Cargo.toml --test smoke_fuzz
```
