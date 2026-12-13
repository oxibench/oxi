# Benchmarks

Two suites live here.

## Criterion

`benches/codecs.rs` times the library on the smoke-corpus fixtures:

- format detection (`probe_bytes` of PNG, PDF, JSON, CSV, ZIP)
- image resize and PNG ↔ JPEG
- PDF merge, metadata and text extraction
- JSON ↔ YAML ↔ TOML
- CSV → JSON and XLSX read/write
- ZIP create and extract
- BLAKE3
- Markdown → HTML and DOCX → PDF

The benches are Criterion and accept `--save-baseline`, which `.github/scripts/bench-compare.sh` uses. Check that every bench runs:

```sh
export PATH="$HOME/.cargo/bin:$PATH"
export CARGO_TARGET_DIR=/Users/foysalplanck/.t3/projects/oxibench/target
cargo bench --manifest-path bench/Cargo.toml -- --test
```

This package is its own Cargo workspace (`[workspace]` in `bench/Cargo.toml`) so it is not a member of the repository workspace. Point `CARGO_TARGET_DIR` at the repository `target/` so the build reuses crates that are already compiled.

## End-to-end comparison

`compare.py` builds a temp directory of clean inputs (image, multi-page PDF, Markdown, DOCX, CSV, JSON, ZIP) and times `oxi` against whichever of ImageMagick, qpdf, Ghostscript, pandoc, LibreOffice, jq, zip/unzip and b3sum/shasum are installed. It prints median wall time, peak RSS and output size. Tools that are not installed are named in the table. When both sides ran, the oxi row says whether it was faster or slower.

```sh
python3 bench/compare.py --oxi target/release/oxi --runs 5
```

With no `--oxi`, the script looks at `$OXI`, `PATH`, `target/release/oxi`, then `target/debug/oxi`.

## Smoke tests

`tests/corpus_smoke.rs` runs `oxi::Engine` over `corpus/smoke/valid/` (probe and a conversion per file) and `corpus/smoke/hostile/` (error or security flag, no panic, no path escape).

`tests/smoke_fuzz.rs` feeds deterministic garbage and the hostile corpus into every parser on stable Rust. Regenerate the corpus with `python3 corpus/generate_smoke.py` before either test.
