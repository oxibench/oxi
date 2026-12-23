# Python, Node.js, C and WebAssembly bindings

Every shell calls `oxi::Engine`. The JSON for config, jobs, events, probe and exit codes is specified in [Engine API](engine-api.md). A new tool shows up in a shell when that shell's build links the family. The shell does not grow a new function per tool.

## Rust

The facade crate is `oxi`.

```rust
use oxi::{Engine, Config, Job};

let engine = Engine::new(Config::default())?;
let summary = engine.run_json(job_json, reporter, cancel)?;
```

`oxi::registry()` builds the registry for the features you enabled. Default features: pdf, image, office, slides, sheet, archive, data, font, crypto, text. `full` adds audio, video and ml.

The Rust API is pre-1.0. The CLI flags and the JSON `schema_version` are the stable surface.

## C

`crates/oxi-capi` is the C ABI (`cdylib`, `staticlib`, and `rlib`). Cargo's artifact is `liboxi_capi`; the macOS install name is `liboxi.1.dylib` and the Linux SONAME is `liboxi.so.1`. The header is `crates/oxi-capi/include/oxi.h`. ABI version is 1 (`oxi_abi_version`, `OXI_ABI_VERSION`). This shell links the default families.

```c
oxi_engine *oxi_engine_new(const char *config_json);
int oxi_run(oxi_engine *e, const char *recipe_json,
            oxi_event_cb on_event, void *user_data);
int oxi_probe(oxi_engine *e, const char *path, char **out_json);
void oxi_string_free(char *s);
void oxi_engine_free(oxi_engine *e);
```

Also exported: `oxi_version`, `oxi_engine_new_ex`, `oxi_cancel_new`, `oxi_cancel_trigger`, `oxi_cancel_free`, `oxi_run_ex`, `oxi_probe_bytes`, `oxi_tools`, `oxi_explain`. Return codes match the CLI. Strings written through `char **` are freed with `oxi_string_free`. `oxi_version` is a static string and is not freed. Each export catches panics.

## Python

Package `oxibench`, import `oxi`. This checkout links the default engine families, plus `apple` on macOS (Vision OCR, searchable PDF, OCR to documents, Lift Subject, barcodes, ImageIO HEIC).

```python
import oxi

oxi.convert("notes.json", "notes.yaml")
info = oxi.probe("notes.json")
out = oxi.Pipeline(b'{"a": 1}', name="notes.json").step("data.format", indent=2).run()
```

`pdf_compress` maps to `pdf.compress`. `text_line_endings` maps to `text.line-endings`. Codec ids with several dots go through `step("image.decode.png")`. `save(path)` writes a file. `run()` returns `bytes`, a list of `bytes`, or the JSON result of an inspect tool.

On macOS the `apple.*` tools go through `step`, for example `oxi.Pipeline("scan.pdf").step("apple.ocr-pdf").save("searchable.pdf")`, and `oxi.convert("photo.heic", "photo.jpg")` uses the ImageIO HEIC decoder.

`Engine(limits={"max_input_bytes": 32 << 20}, jobs=2, deterministic=True)` builds an engine with different limits. Errors are `oxi.OxiError` with `code`, `message`, `hint`, `exit_code` and `location`.

Install from a checkout with maturin, as in [Installation](installation.md).

## Node

Package `@oxibench/oxi`. This checkout links the default engine families, plus `apple` on macOS. Calls return promises. Work runs on the libuv thread pool.

```js
import { convert, probe, pipeline, tools } from "@oxibench/oxi";

await convert("notes.json", "notes.yaml");
const info = await probe("notes.json");
const png = await pipeline("notes.json").step("data.minify").run();

for (const tool of tools()) {
  console.log(tool.id, tool.summary);
}
```

An input is a path, a `Buffer` or `Uint8Array`, a `Readable`, or `{ data, name }`. Omit the output and the promise resolves to buffers. `{ type: "stream" }` is a `Readable`. Aborting the `signal` rejects with `E-CANCELLED` and `exitCode` 130.

## Desktop workbench

`crates/oxi-ui` is a Dioxus app over the same engine, with the default families plus `apple` on macOS. Its option forms are generated from each tool's schema, so a new tool appears without UI code. The theme is Graphite and Oxide Copper, dark by default with a light variant.

```sh
cargo run -p oxi-ui --features desktop
```

The `web` feature builds the same app for the browser (`wasm32-unknown-unknown`).

## MCP

`oxi mcp --allow-dir .` (or `oxi-mcp --allow-dir .`) serves the engine over stdio. The default compact mode exposes five tools (`oxi_probe`, `oxi_convert`, `oxi_search_tools`, `oxi_run_tool`, `oxi_explain`); `--mode full` exposes every registered tool and `--families pdf,image` narrows it. See [MCP server](mcp.md).

## WASM

Package `@oxibench/wasm`. The engine runs in a Web Worker. File bytes move as transferable `ArrayBuffer`s. There is no filesystem and no network inside the module: inputs and outputs are bytes, or the Origin Private File System for outputs.

```js
import { OxiClient } from "@oxibench/wasm";

const client = new OxiClient({ baseUrl: "/oxibench/" });
const { report } = await client.probe({
  name: file.name,
  data: await file.arrayBuffer(),
});
const run = client.run({ format: "yaml" }, [{ name: "notes.json", data }]);
const { outputs, summary, exit_code } = await run.result;
```

Each family is a separate `.wasm` module, loaded on first use. The `core` module is detection plus data, text and crypto. `job` is the job JSON from the engine API. Path and stdin inputs fail with `E-WASM-INPUT`. Any output other than memory fails with `E-WASM-OUTPUT`.

The architecture budget is 2 MB gzipped for the core module and 3 MB gzipped for each family module. `cargo run -p xtask -- budgets` prints the sizes of whatever modules are already built.
