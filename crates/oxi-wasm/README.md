# @oxibench/wasm

Oxibench in the browser. The engine runs in a Web Worker; the page talks to it
through a typed message protocol, and file bytes move as transferable
`ArrayBuffer`s. There is no file system and no network access: inputs and
outputs are bytes in memory (or, for outputs, the Origin Private File System).

```js
import { OxiClient } from '@oxibench/wasm';

const client = new OxiClient({ baseUrl: '/oxibench/' }); // directory with manifest.json
const { report, data } = await client.probe({ name: file.name, data: await file.arrayBuffer() });

const run = client.run({ format: 'pdf' }, [{ name: file.name, data }], {
  onEvent: (ev) => console.log(ev.event, ev),
});
const { outputs, summary, exit_code } = await run.result; // outputs[i].data is an ArrayBuffer
// run.cancel() rejects run.result with E-CANCELLED (exit 130)
```

## Layout

| Path | What |
| --- | --- |
| `src/shell.rs` | Target-independent shell: per-module registry, job checks, JSON for tools, errors and module info. Unit-tested natively. |
| `src/bindings.rs` | wasm-bindgen glue (`wasm32` only): the `Engine` class. |
| `js/src/protocol.ts` | Message and result types, `PROTOCOL_VERSION`. |
| `js/src/worker-core.ts`, `js/src/worker.ts` | The worker: loads modules on first use, picks one per job, runs it. |
| `js/src/client.ts` | `OxiClient`, the page side. |
| `js/src/select.ts` | Module selection from the manifest. |
| `scripts/build.mjs` | Builds every module, the JS, the manifest and the demo into `dist/`. |
| `scripts/serve.mjs` | Serves `dist/` locally with the demo's headers. |
| `demo/` | Static demo page (no framework, no CDN) and `_headers` for cross-origin isolation. |
| `tests/node/` | Node tests: the built core module, module selection, and the worker protocol. |
| `tests/browser/` | Headless Chrome test of the client and worker in a real page. |

## The wasm API

Every module exports the same class (types in `dist/modules/oxi_<name>.d.ts`):

```ts
class Engine {
  constructor(config?: string | null);           // engine config JSON (docs/engine-api.md §2)
  info(): ModuleInfo;                            // module, families, tools, reads, writes, formats
  tools(): ToolInfo[];                           // id, summary, role, input/output kinds, arity, option JSON Schema
  probe(data: Uint8Array, name?: string): ProbeReport;            // §6
  explain(job: string, inputs?: {name?, data}[]): string[];
  run(job: string, inputs: {name?, data}[], onEvent?: (e) => void, cancelFlag?: Int32Array):
    { summary: RunSummary, exit_code: number, outputs: { name, input, format, size, data: Uint8Array }[] };
}
function installFonts(pack: Uint8Array): void;  // the font pack, see "Fonts"
function fontsInstalled(): boolean;
```

`job` is the job JSON of `docs/engine-api.md` §3. Inputs are passed as the
second argument; `inputs` in the JSON may only hold base64 `bytes` inputs. Path
and stdin inputs fail with `E-WASM-INPUT`, any output other than memory with
`E-WASM-OUTPUT` (both exit 2). Errors are thrown as plain objects:
`{code, message, hint, exit_code, kind, location}`. A per-input failure is not
thrown: it is an `error` event and an entry in `summary.failures`, as in the
engine.

The panic hook (`console_error_panic_hook`) prints Rust panics to the console.
The `wasm` profile aborts on panic, so a panic traps and poisons that module's
instance: the worker reports `E-INTERNAL` and loads a fresh instance on next use.

## Message protocol

Every message has `protocol_version` (currently 1) and `id`.

| Page to worker | Body | Result |
| --- | --- | --- |
| `init` | `base_url`, `config?`, `preload?` | `{modules, cross_origin_isolated, opfs}` |
| `probe` | `file: {name?, data: ArrayBuffer}` (transferred), `module?` | `{report, module, data}`: the bytes come back, transferred |
| `tools` | `module?` (default `core`) | `{module, tools}` |
| `explain` | `job`, `files` (transferred) | `{module, lines}` |
| `run` | `job`, `files` (transferred), `outputs?: 'memory' \| {opfs: dir}`, `cancel_flag?`, `module?` | `{module, summary, exit_code, outputs}`; output `data` buffers are transferred |
| `cancel` | `target` (a run id) | `{dropped}` |

Worker to page: `{type: 'result', request, id, result}`, `{type: 'error',
request, id, error: {code, message, hint, exit_code}}`, and for runs
`{type: 'event', id, event}` (the engine's event objects, §4), always before
the run's result. Requests are processed in order; `cancel` jumps the queue.

### Cancellation

- **Cross-origin isolated page** (`crossOriginIsolated`, with the COOP/COEP
  headers in `demo/_headers`): each run gets an `Int32Array` over a
  `SharedArrayBuffer`. `cancel()` sets it; the worker checks it before the run
  starts, and the engine reads it on **every event** it emits and then stops at
  its next cancellation check. The worker survives. Limitation: a tool that
  emits no event for a long stretch (a single large JSON or YAML conversion
  emits only `started` and `output`) is not interrupted until its next event.
- **Not isolated**: the worker is blocked inside wasm and cannot read messages,
  so `cancel()` terminates it and starts a fresh one (re-sending `init`). The
  cancelled run rejects with `E-CANCELLED`; every other request pending on that
  worker rejects with `E-WASM-RESTARTED` (their transferred buffers went with
  the old worker; send them again). Modules are fetched again (from the HTTP
  cache) by the new worker.

### Large files and OPFS

- Inputs are still **fully loaded into memory**: the page's `ArrayBuffer` is
  transferred to the worker without a copy, then copied once into wasm linear
  memory, because the engine takes whole inputs. When the worker chooses a
  module itself it first calls `explain`, which copies the inputs in once more
  (freed before the run). wasm32 caps linear memory at 4 GiB.
- Outputs can go to the Origin Private File System: `run(..., { outputs: {
  opfs: 'oxibench/out' } })` writes each output with a sync access handle in
  the worker and returns `opfs_path` instead of bytes, so they never reach the
  page's heap. The output is still built in wasm memory first. Tested in
  headless Chrome only (Node has no OPFS).

## Per-family modules

Rust has no stable dynamic linking for wasm, so each module is this crate built
with a different cargo feature set, and **every module carries its own copy of
the core** (engine, planner, detection for every format, and the data, text and
crypto families). Loading two modules downloads the core twice. The worker loads
the smallest module that covers a job, chosen from `dist/manifest.json` (module
name, tool ids, formats read and written, sizes): tools named in the pipeline,
the input formats (from file names) and the target format. It confirms the
choice with `explain`; when a module has no route or tool for the job it moves
on to the next larger one, ending with `all`.

`oxi::registry()` registers every family it was built with, so this crate
builds its own registry (`shell::registry`) per module and
`Engine::with_registry` takes it; LTO then drops the families a module does not
register. Render (rasterize, pages to PDF and SVG) is in `pdf`, `office-pdf`,
`slides` and `all` only.

Office documents come in two modules. `office` converts between DOCX, ODT,
RTF, EPUB, HTML, Markdown and text and runs the `office.*` tools. `office-pdf`
adds Typst layout and page rendering, for DOCX (or any document) to PDF. Typst
and its built-in data (hyphenation patterns, ICU segmentation, CSL citation
styles, syntax highlighting, the plugin runtime) cost about 7 MB gzipped, and
Typst has no cargo features to leave any of it out. A job whose target is PDF
skips `office`, which writes no PDF, and the worker picks `office-pdf`. That
module plans the same Typst route as the native engine.

### Fonts

The 20 bundled faces (Liberation Sans, Serif and Mono, Carlito, Caladea: 7.1 MiB
of TTF, one solid Brotli-11 stream of 2.32 MB) are **not compiled into the
modules**. Every module is built with the `external-fonts` feature
(`oxi-render/external-fonts`), and the build script writes the pack once to
`dist/fonts/fonts-<sha256 prefix>.pack`, with the font licences beside it
(`LICENSES.md`, the SIL OFL 1.1 texts), and lists it in `manifest.json`
(`fonts: {file, bytes, sha256, licenses}`). Each module's manifest entry says
whether it was built without the pack and has code that uses it
(`fonts: {external, used}`: `image`, `pdf`, `office-pdf`, `slides`, `all`).

- A job that renders no text never downloads the pack (most conversions,
  probe, explain, `pdf.rotate`, Markdown to DOCX, ...). Nothing decides this
  ahead of time: the module notices when code first asks for the bundled
  fonts (`oxi_render::fonts::bundled()`).
- When a run asks for fonts that are not installed, the module cancels the
  run at its next event and throws `E-RENDER-FONTS-MISSING`. The worker then
  fetches the pack (once per worker), starts a fresh instance of the module
  from the already compiled `WebAssembly.Module`, installs the pack with
  `installFonts`, and runs the job again. It uses a fresh instance because
  code that looked for fonts while they were missing may have cached the
  empty answer (`oxi-image` caches its SVG font database, for one). Every
  instance created after that gets the pack before its first job.
- Until a module instance has its fonts, the worker holds that run's events
  and sends them just before the result. A repeated run therefore never shows
  the page a false start, and the page never sees `E-RENDER-FONTS-MISSING`.
- `installFonts` inflates the pack (about 7.4 MB of memory per module
  instance) and checks it: the face count, every length, every face parses
  as a font, no trailing bytes. A truncated or damaged pack throws
  `E-RENDER-FONTS-CORRUPT` (kind `corrupt`) and leaves the module usable. The
  worker also checks the size against the manifest and forgets a bad
  download, so the next job fetches it again. A download that fails is
  `E-WASM-FONTS`.
- The output is byte-identical to a module built with the fonts compiled in
  (`tests/node/fonts.test.mjs` compares DOCX to PDF from both builds).
- The file name has no `.br`, so servers that map `.br` to
  `Content-Encoding: br` do not decompress it on the way.

`node scripts/build.mjs --embedded-fonts --out <dir>` builds modules with the
fonts compiled in, for comparisons. Native builds of `oxi-render` (the CLI, the
C ABI, Python, Node) are unchanged and keep the pack compiled in.

### Sizes

Measured on 2026-12-14 with `node scripts/build.mjs` (wasm profile, `external-fonts`, wasm-bindgen 0.2.130, `wasm-opt -Oz`, gzip -9). MB = 10^6 bytes. Budgets from `docs/architecture.md`: core under 2 MB gzipped, each family module under 3 MB gzipped.

| Module | Families (besides detection) | `.wasm` | gzipped | Budget | | Main weight |
| --- | --- | ---: | ---: | ---: | --- | --- |
| `core` | data, text, crypto | 4.06 MB | 1.63 MB | 2 MB | within | jsonschema, similar, regex, encoding tables |
| `image` | data, text, crypto, image | 10.13 MB | 4.09 MB | 3 MB | **over** | rav1e (AVIF encoder), AVIF decoder, zune-jpeg, resvg and its text stack, fast_image_resize |
| `pdf` | render, data, text, crypto, pdf | 10.81 MB | 4.54 MB | 3 MB | **over** | lopdf, hayro (with its built-in standard-14 fonts and CMaps, about 0.55 MB), krilla, skrifa |
| `office` | data, text, crypto, office | 4.82 MB | 1.97 MB | 3 MB | within |  |
| `office-pdf` | render, data, text, crypto, office, typst | 24.61 MB | 9.79 MB | 3 MB | **over** | Typst: 10.5 MB of static data in the module (core's 1.6 MB, the rest Typst's), plus wasmi, hayagriva, citationberg code |
| `slides` | render, data, text, crypto, slides | 6.58 MB | 2.63 MB | 3 MB | within |  |
| `sheet` | data, text, crypto, sheet | 4.46 MB | 1.82 MB | 3 MB | within |  |
| `archive` | data, text, crypto, archive | 4.81 MB | 1.95 MB | 3 MB | within |  |
| `font` | data, text, crypto, font | 5.18 MB | 2.24 MB | 3 MB | within |  |
| `audio` | data, text, crypto, audio | 6.61 MB | 2.63 MB | 3 MB | within |  |
| `video` | data, text, crypto, video | 6.39 MB | 2.55 MB | 3 MB | within |  |
| `all` | every family above | 39.92 MB | 16.09 MB | 3 MB | **over** | every family |
| font pack | `fonts/fonts-<hash>.pack`, fetched only by jobs that need fonts | 2.32 MB | 2.32 MB | | | 20 faces, Brotli-11 (gzip adds nothing) |

Before the font pack was split out (same day, same build settings, fonts
compiled in): `image` 12.45 MB / 6.41 MB gzipped, `pdf` 13.13 / 6.87, `office`
(then with Typst) 26.94 / 12.11, `slides` 8.90 / 4.95.

Every family module includes the core (about 1.6 MB of the gzipped size). `all`
is the fallback for cross-family jobs and is far over any budget. What keeps
the three remaining modules over budget is linked by their family crates, not
by the shell or the fonts, and the shell cannot leave it out: a family
registers all its tools with one `register` call, so LTO keeps everything
those tools reach.

- `pdf`: hayro is used with its default features, so it embeds the Foxit
  standard-14 fonts and the Adobe CMaps. Turning those off and resolving
  standard fonts from this font pack (Liberation is metric-compatible) would
  save about 0.55 MB. Even then the module would be near 4 MB. To get under
  3 MB, `oxi-pdf` would need separate registration for structure tools
  (lopdf: merge, split, rotate, protect, ...) and rendering tools (hayro:
  render, to-svg, ocr), so they could go in two modules.
- `image`: AVIF encoding (rav1e and its scene detection) and the AVIF decoder
  are about 0.8 MB of code before compression. If `oxi-image` registered AVIF,
  SVG and tracing apart from the common raster codecs, they could move to a
  second module.
- `office-pdf`: Typst has no cargo features. Its standard library reaches
  hyphenation, ICU segmentation data, CSL styles and locales, syntax
  definitions and the wasmi plugin runtime, so all of it is linked. The
  module is downloaded only for document-to-PDF jobs.

## Threads

Single-threaded only. `wasm-bindgen-rayon` needs nightly Rust (`-Z build-std`
with `+atomics,+bulk-memory,+mutable-globals`), and this workspace pins stable.
On `wasm32` without the `atomics` target feature the engine has no thread pool
and runs inputs one after another; rayon's global pool runs parallel iterators
on the calling thread.

The threaded build, behind the `threads` feature, would be:

```sh
rustup toolchain install nightly --component rust-src
RUSTFLAGS='-C target-feature=+atomics,+bulk-memory,+mutable-globals' \
  cargo +nightly build -Z build-std=panic_abort,std \
  -p oxi-wasm --target wasm32-unknown-unknown --profile wasm --features core,threads
```

plus `wasm-bindgen-rayon` as a dependency of the `threads` feature, its
`initThreadPool(navigator.hardwareConcurrency)` called by the worker before the
first run (cross-origin isolated pages only), and one engine change: with
`atomics` the engine builds its own rayon pool with `ThreadPoolBuilder::build`,
which cannot spawn threads on wasm, so it would have to use the global pool
that `wasm-bindgen-rayon` sets up. **This build is unbuilt and untested**; the
`threads` feature is currently an empty placeholder.

## Building

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130   # must match the wasm-bindgen crate
cargo install wasm-opt                             # optional; binaryen's optimizer
cd crates/oxi-wasm
npm install                                        # TypeScript, locally
node scripts/build.mjs                             # or --modules core,pdf, or --js-only
npm test                                           # Node tests (need the core module)
node scripts/serve.mjs                             # demo on http://localhost:8080/
```

The build script stops when less than 3 GB of disk is free. `wasm-opt` runs
with SIMD enabled because some dependencies use `simd128` (all current browsers
support it).

## Tests

- `cargo test -p oxi-wasm`: the shell logic, natively.
- `tests/node/wasm-core.test.mjs`: loads the built core module in Node and runs
  probe, tools, explain, a JSON to YAML conversion, an inspect tool, error paths
  (thrown and per input), event order and a pre-set cancel flag.
- `tests/node/select.test.mjs`: module selection against a synthetic manifest.
- `tests/node/fonts.test.mjs`: the font pack. A worker core in the test
  process with a counting `readBytes` checks that JSON to YAML, Markdown to
  DOCX, `pdf.rotate` and probe never fetch the pack. DOCX to PDF fetches it
  once, shows one `started` event and no error, and later render jobs in the
  same and in another module (`pdf.watermark`) do not fetch it again. Empty,
  truncated, bit-flipped and wrong-content packs throw
  `E-RENDER-FONTS-CORRUPT`, both from `installFonts` and through the worker,
  and the instance stays usable. DOCX to PDF is byte-identical to an
  `office-pdf` module built with `--embedded-fonts --out dist/embedded`
  (skipped when that build is absent).
- `tests/node/protocol.test.mjs`: the worker protocol, with a Node
  `worker_threads` worker standing in for a Web Worker (same worker code and
  transfer semantics, not a browser): init, probe, tools, explain, a run that
  asserts the input `ArrayBuffer` is detached after posting and that events
  arrive before the result, errors, a wrong protocol version, both cancel modes.
- `tests/browser/chrome-cdp.mjs`: serves `dist/` with `scripts/serve.mjs`
  (COOP/COEP and the demo's CSP), opens the demo page in headless Chrome (Chrome
  for Testing, driven over the DevTools protocol with Node's built-in WebSocket)
  and drives `OxiClient` with a real module Web Worker: cross-origin isolation,
  probe, a run with detached input and event order, OPFS outputs, both cancel
  modes, errors, and a PNG (drawn on an `OffscreenCanvas`) to JPEG run that
  loads the `image` module on first use. It also checks the font pack: from
  the server's request log, the pack is not downloaded for Markdown to DOCX
  and is downloaded exactly once for two DOCX to PDF runs in `office-pdf`. Firefox and Safari were not tested.
  The demo's own drop-and-convert UI was loaded but not clicked through.
