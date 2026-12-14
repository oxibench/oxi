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
// Modules with ML tools only (`ml`); see "ML models". Other modules throw E-WASM-NO-ML.
function installModel(path: string, bytes: Uint8Array):
  { path, bytes, sha256, model: string | null, valid: boolean | null };
function removeModel(path: string): boolean;
function modelsInstalled(): string[];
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
| `install-model` | `path`, `data: ArrayBuffer` (transferred) | `{path, bytes, sha256, model, valid, module}` |
| `remove-model` | `path` | `{removed}` |
| `models` | | `{models: [{path, bytes}]}` |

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
the input formats (from file names) and the target format. Modules marked
`secondary` in the manifest (`image-avif`, `image-svg`, `image-trace`,
`pdf-render`) come after every base module that covers the job, whatever their
size: they carry one heavy codec and only the few common codecs that go with it,
so a PNG to JPEG job takes `image` and a PDF merge takes `pdf`, while PNG to
AVIF has no base module and takes `image-avif`. The worker confirms the choice
with `explain`; when a module has no route or tool for the job it moves on to
the next candidate, ending with `all`.

`oxi::registry()` registers every family it was built with, so this crate
builds its own registry (`shell::registry`) per module and
`Engine::with_registry` takes it; LTO then drops the families a module does not
register. `oxi-image` and `oxi-pdf` also register in parts (`register_codecs`,
`register_web_codecs`, `register_avif`, `register_svg`, `register_trace`,
`register_tools`; `register_structure`, `register_render`), and each image
codec tool holds its own codec function, so a module links only the codecs it
registers. The split was checked by building each module and measuring it, not
assumed.

| Module | What it registers |
| --- | --- |
| `image` | every image tool; PNG, JPEG, GIF, WebP, TIFF, BMP, ICO, QOI codecs (no AVIF, SVG or tracing) |
| `image-avif` | AVIF decoder and encoder; PNG, JPEG, WebP decoders and encoders |
| `image-svg` | SVG to raster; PNG, JPEG, WebP encoders |
| `image-trace` | `image.trace` and raster to SVG; PNG, JPEG, WebP decoders |
| `pdf` | the `pdf.*` tools that need no rasterizer (merge, split, rotate, protect, extract-text, ...) |
| `pdf-render` | `pdf.render`, `pdf.to-svg`, `pdf.ocr` and PDF to PNG/JPEG; hayro without its embedded standard-14 fonts and CMaps (standard fonts come from the font pack). `pdf.ocr` here has no OCR engine: OCR jobs go to `ml` |
| `ml` (secondary) | `ml.ocr`, `ml.remove-background`, `ml.upscale`, `ml.transcribe`, `ml.models` (rten, ocrs); PNG, JPEG, WebP codecs; audio decoding; the `pdf-render` tools, so `pdf.ocr` finds `ml.ocr` in the same module |

The render family (vector pages to raster, PDF and SVG through `oxi-render`)
is in `office-pdf`, `slides` and `all` only. With hayro's embedded fonts off,
`pdf-render` maps the standard 14 fonts (and non-embedded fonts, through the
standard font hayro picks for them) to Liberation Sans, Serif and Mono. The
resolver returns no font for Symbol and ZapfDingbats, and hayro's predefined
CJK CMaps are not compiled in, so text in those fonts, or in non-embedded CJK
fonts, can render differently from the native build. Only Helvetica text is
tested (`tests/node/modules.test.mjs`).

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
(`fonts: {external, used}`: `image-svg`, `pdf`, `pdf-render`, `office-pdf`,
`slides`, `all`).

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

### ML models

The `ml` module runs the local-ML tools (`ml.ocr`, `ml.remove-background`,
`ml.upscale`, `ml.transcribe`) and `pdf.ocr`, which finds `ml.ocr` in the same
registry. Models are **never bundled**: the page supplies each file's bytes
(picked from disk, or downloaded by the page from the URL in `MODELS.md`) and
installs it under its relative name from `MODELS.md`:

```js
const client = new OxiClient({ baseUrl: '/wasm/' });
const info = await client.installModel('matting/u2netp.onnx', await file.arrayBuffer());
// {path, bytes, sha256, model: 'u2netp', valid: true, module: 'ml'}
await client.listModels();               // [{path: 'matting/u2netp.onnx', bytes: 4574861}]
const run = client.run({ pipeline: 'ml.remove-background', format: 'png', allow_experimental: true },
  [{ name: 'photo.jpg', data }]);
await client.removeModel('matting/u2netp.onnx');
```

| Tool | Files to install (names and SHA-256 in `MODELS.md`) |
| --- | --- |
| `ml.ocr`, `pdf.ocr` | `ocr/text-detection.onnx`, `ocr/text-recognition.onnx` (or `.rten`) |
| `ml.remove-background` | `matting/u2netp.onnx` |
| `ml.upscale` | `upscale/realesr-general-x4v3.onnx` (`model=general`) or `upscale/RealESRGAN_x4plus.onnx` (`model=x4plus`) |
| `ml.transcribe` | `whisper/tiny/encoder_model.onnx`, `whisper/tiny/decoder_model_merged.onnx`, `whisper/tiny/tokenizer.json` (`model=tiny`; `whisper/base/...` for `base`) |

How it works: `oxi-ml` has a process-wide in-memory model store (one per wasm
instance). A tool run without `model_dir` (always, in the browser) reads its
files from that store with the same checks as files in a model directory:
relative names without `..`, `ctx.limits` on the size, and for manifest files
the size and SHA-256 of `MODELS.md`. A wrong file is refused at run time
(`E-ML-MODEL-SIZE`, `E-ML-MODEL-HASH`), never used silently; `installModel`
already reports it (`valid: false`). A file of your own can be installed under
any other relative name and named in the options (`ml.remove-background`'s
`model`, `ml.upscale`'s `model`, `ml.ocr`'s `det_model`/`rec_model`/`alphabet`),
without a hash. A missing file is `E-ML-MODEL-MISSING`, with a hint that names
the file, its size and URL.

The worker keeps every installed file and installs it into each instance of a
module with ML tools when that instance is created (modules load lazily, and
are recreated after a trap or to install fonts). The client keeps a copy too
(`keepModels`, default true) and re-sends it after a worker restart (a cancel
on a page that is not cross-origin isolated). Memory: a model lives in the
page (unless `keepModels: false`), in the worker and in wasm memory, and a run
copies it once more while it loads it; the Whisper base decoder alone is
209 MB, so prefer `tiny` in the browser. wasm32 caps a module's memory at 4 GiB.

Inference is single-threaded in the browser (see "Threads"); real models are
slow there: expect seconds per page for OCR and much longer for Whisper.

### Sizes

Measured on 2026-12-14 with `node scripts/build.mjs` (wasm profile, `external-fonts`, wasm-bindgen 0.2.130, `wasm-opt -Oz`, gzip -9). MB = 10^6 bytes. Budgets from `docs/architecture.md`: core under 2 MB gzipped, each family module under 3 MB gzipped.

| Module | Families (besides detection) | `.wasm` | gzipped | Budget | | Before this split | Main weight |
| --- | --- | ---: | ---: | ---: | --- | ---: | --- |
| `core` | data, text, crypto | 4.06 MB | 1.63 MB | 2 MB | within | 1.63 MB | jsonschema, similar, regex, encoding tables |
| `image` | data, text, crypto, image (no AVIF, SVG, tracing) | 6.33 MB | 2.56 MB | 3 MB | within | 4.09 MB | image codecs, zune-jpeg, fast_image_resize |
| `image-avif` | data, text, crypto, image (AVIF + web formats) | 6.74 MB | 2.73 MB | 3 MB | within | | rav1e, the AVIF decoder |
| `image-svg` | data, text, crypto, image (SVG to raster) | 6.95 MB | 2.86 MB | 3 MB | within | | resvg, usvg and its text stack |
| `image-trace` | data, text, crypto, image (raster to SVG) | 5.11 MB | 2.07 MB | 3 MB | within | | vtracer |
| `pdf` | data, text, crypto, pdf (no rasterizer) | 5.58 MB | 2.22 MB | 3 MB | within | 4.54 MB | lopdf, krilla, skrifa |
| `pdf-render` | data, text, crypto, pdf (render tools), PNG/JPEG encoders | 8.25 MB | 3.29 MB | 3 MB | **over** | | hayro (without its embedded fonts), lopdf |
| `office` | data, text, crypto, office | 4.83 MB | 1.97 MB | 3 MB | within | 1.97 MB |  |
| `office-pdf` | render, data, text, crypto, office, typst | 24.62 MB | 9.79 MB | 3 MB | **over** | 9.79 MB | Typst: 10.5 MB of static data in the module (core's 1.6 MB, the rest Typst's), plus wasmi, hayagriva, citationberg code |
| `slides` | render, data, text, crypto, slides | 6.58 MB | 2.63 MB | 3 MB | within | 2.63 MB |  |
| `sheet` | data, text, crypto, sheet | 4.46 MB | 1.82 MB | 3 MB | within | 1.82 MB |  |
| `archive` | data, text, crypto, archive | 4.81 MB | 1.95 MB | 3 MB | within | 1.95 MB |  |
| `font` | data, text, crypto, font | 5.19 MB | 2.24 MB | 3 MB | within | 2.24 MB |  |
| `audio` | data, text, crypto, audio | 6.61 MB | 2.64 MB | 3 MB | within | 2.63 MB |  |
| `video` | data, text, crypto, video, image (every raster codec, no image tools) | 8.52 MB | 3.42 MB | 3 MB | **over** | 2.55 MB | rav1e, the H.264/VP8/VP9/AV1 decoders, the image codecs |
| `ml` (secondary) | data, text, crypto, image (web codecs), pdf (render tools), audio, ml | 13.27 MB | 5.22 MB | 3 MB | **over** | | rten and ocrs, hayro, symphonia; no model weights |
| `all` | every family above except `ml` | 39.89 MB | 15.84 MB | 3 MB | **over** | 16.09 MB | every family |
| font pack | `fonts/fonts-<hash>.pack`, fetched only by jobs that need fonts | 2.32 MB | 2.32 MB | | | 2.32 MB | 20 faces, Brotli-11 (gzip adds nothing) |

Before the font pack was split out (same day, same build settings, fonts
compiled in): `image` 12.45 MB / 6.41 MB gzipped, `pdf` 13.13 / 6.87, `office`
(then with Typst) 26.94 / 12.11, `slides` 8.90 / 4.95.

Every family module includes the core (about 1.6 MB of the gzipped size). `all`
is the fallback for cross-family jobs and is far over any budget, and its
`.wasm` (38.0 MiB) is over the 25 MiB per-file limit of Cloudflare Pages: a
static site leaves it out (`scripts/pages.mjs`). Every other `.wasm` is under
24 MiB (`office-pdf` is the largest, 23.5 MiB). `ml` (12.7 MiB) is over the
gzip budget by design: it is downloaded only for ML jobs, whose models are
far larger. `all` does not include `ml`. Three other modules remain over budget:

- `pdf-render` (3.29 MB): built without hayro's embedded standard-14 fonts
  and CMaps (they were about 0.5 MB gzipped; the standard fonts come from the
  font pack instead) and without the render family. Leaving out the PNG and
  JPEG encoders too still leaves about 3.2 MB, so they stay. What is left is
  the core, hayro and lopdf, which loads the document before hayro renders it
  and is shared with the prober.
- `video` (3.42 MB): `video.to-gif`, `video.thumbnail`, `video.extract-frames`
  and `video.from-gif` (and GIF to MP4/WebM) encode and decode frames through
  the image codecs, so the module carries them (2.55 MB before, when those
  jobs had to load the 15.8 MB `all`). oxi-image offers the GIF decoder only
  with every other codec; the encoders plus the PNG/JPEG/WebP decoders alone
  measured 3.34 MB, so a GIF-only registration in oxi-image would save at most
  about 0.1 MB.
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
node scripts/build.mjs                             # or --modules core,pdf, or --js-only, or --omit all
npm test                                           # Node tests (need the core module)
node scripts/serve.mjs                             # demo on http://localhost:8080/
```

For a static host with a per-file size limit (Cloudflare Pages: 25 MiB), copy
the build without the modules over 24 MiB (today only `all`):

```sh
node scripts/pages.mjs --out <site>/wasm        # dist/ is left as it is
```

Every single-family job finds its module without `all` (`js/src/select.ts`);
only a job that spans families with no module covering it (rare: PDF to JPEG is
in `pdf-render`, DOCX to PDF in `office-pdf`) then fails with `E-NO-ROUTE`.

The build script stops when less than 2 GB of disk is free. `wasm-opt` runs
with SIMD enabled because some dependencies use `simd128` (all current browsers
support it).

## Tests

- `cargo test -p oxi-wasm`: the shell logic, natively.
- `tests/node/wasm-core.test.mjs`: loads the built core module in Node and runs
  probe, tools, explain, a JSON to YAML conversion, an inspect tool, error paths
  (thrown and per input), event order and a pre-set cancel flag.
- `tests/node/select.test.mjs`: module selection against a synthetic manifest,
  including `pdf.ocr` needing `ml.ocr` and a manifest without `all`.
- `tests/node/ml.test.mjs`: the `ml` module with tiny generated ONNX models
  from `tests/fixtures/` (not real weights): `install-model`, `models` and
  `remove-model`; `ml.remove-background` and `ml.ocr` end to end; a module
  instance recreated after a trap gets the models again; a wrong file under a
  manifest name is reported (`valid: false`) and refused; bad paths are
  refused; `pdf.ocr` runs in `ml` and reaches the installed models.
- `tests/node/modules.test.mjs`: module selection against the built manifest,
  and the job run in the chosen module: PDF merge (`pdf`), PDF to PNG with and
  without text (`pdf-render`; the text page fetches the font pack once and
  draws dark pixels), PNG to JPEG (`image`), PNG to AVIF and back
  (`image-avif`), SVG to PNG (`image-svg`), PNG to SVG and `image.trace`
  (`image-trace`).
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
