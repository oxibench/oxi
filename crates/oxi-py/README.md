# oxibench

Python bindings for the Oxibench engine. The distribution name is `oxibench`; the import name is `oxi`.

```python
import oxi

oxi.convert("report.docx", "report.pdf")
info = oxi.probe("scan.pdf")
oxi.Pipeline("scan.pdf").ocr(lang="eng").compress(quality=70).save("out.pdf")
```

`convert`, `Pipeline` and the other helpers are a thin layer over two engine calls: run a job, and probe a file. A tool added to the engine shows up in Python with no binding change.

## Install

The package is an abi3 wheel (CPython 3.9 and newer) for Linux glibc, Linux musl, macOS and Windows, each on x86_64 and aarch64. The wheel tags are produced by the CI build matrix; this crate has no platform-specific code.

From a checkout, in a virtual environment:

```sh
python3 -m venv .venv
.venv/bin/pip install maturin pytest
.venv/bin/maturin develop
```

## Convert, probe, pipeline

```python
import oxi

# Path, directory (trailing slash) or template.
oxi.convert("notes.json", "notes.yaml")
oxi.convert("notes.json", "out/", format="yaml")
oxi.convert("notes.json", "out/{stem}.yaml")

# Bytes in, bytes out. `name` is a file-name hint for detection.
yaml_bytes = oxi.convert(b'{"hello": "world"}\n', format="yaml", name="notes.json")

info = oxi.probe("notes.json")
# info["format"], info["mime"], info["blake3"], info["flags"], ...

out = (
    oxi.Pipeline(b'{"z": 1, "a": 2}', name="notes.json")
    .step("data.format", indent=4)
    .run()
)
# `data_format(indent=4)` is the same step. `text_line_endings(to="crlf")`
# maps to `text.line-endings`. Codec ids with several dots use step().

oxi.Pipeline.from_recipe(oxi.Pipeline(b"{}", name="a.json").to_recipe())
print(oxi.Pipeline(b'{"a": 1}', name="a.json").step("data.format", indent=2).explain())
```

`Pipeline.save(path, overwrite=False)` writes a file. An existing file raises `UsageError` (`E-IO-EXISTS`) unless `overwrite` is true. `Pipeline.run()` returns `bytes` for one memory output, a list of `bytes` for several, or the JSON result of an inspect tool.

`str`, `os.PathLike`, `bytes`, `bytearray`, `memoryview` and lists of those are accepted. A `(bytes, name)` pair names an in-memory input.

## Engine, tools, events, cancel

```python
eng = oxi.Engine(limits={"max_input_bytes": 32 << 20}, jobs=2, deterministic=True)
eng.probe(b'{"a": 1}', name="a.json")

for tool in oxi.tools():
    print(tool["id"], tool["options"])  # options is a JSON Schema object

events = []
oxi.convert(
    b'{"a": 1}',
    format="yaml",
    name="a.json",
    on_event=events.append,
    progress=lambda done, total, unit: None,
)

handle = oxi.CancelHandle()
handle.cancel()  # from any thread, including before the call
```

Ctrl-C in the calling thread cancels the run and raises `KeyboardInterrupt`. `Engine.run` leaves a per-input failure in the summary and raises only for an invalid job or a cancel. `convert` and `Pipeline` raise that failure.

## Errors

`oxi.OxiError` carries `code`, `message`, `hint`, `exit_code` and `location`. Subclasses follow the exit code: `UsageError` (2), `UnsupportedError` (3), `CorruptError` (4), `LimitError` (5), `PasswordError` (6), `CancelledError` (130). A Rust panic becomes a Python exception.

## What this build includes

The extension links the **data**, **text** and **crypto** families, plus format detection. JSON, YAML, TOML, XML, plain text and age encryption are available. Office, PDF, image and the other families are not in this build; a missing route raises `UnsupportedError` (`E-NO-ROUTE`).

## NumPy

`oxi.read_image` is not provided. The engine API returns encoded file bytes, not a decoded raster, so there is no zero-copy buffer to expose as an `ndarray`. NumPy is not a dependency.

## Develop

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo fmt -p oxi-py
cargo clippy -p oxi-py --all-targets -- -D warnings
.venv/bin/pytest
```
