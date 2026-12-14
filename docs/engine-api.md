# Engine API

The engine is the one entry point every shell calls: the CLI, the C ABI, the
Python, Node and WASM bindings, and the MCP server. It lives in the `oxi` facade
crate (`crates/oxi/src/engine/`) and is re-exported at the crate root
(`oxi::Engine`, `oxi::Job`, ...).

This file is the contract for binding authors. Everything a binding needs is
here: the Rust API, the engine config JSON, the job JSON ("recipe JSON"), the
event sequence, the run summary, the probe JSON and the exit codes.

All JSON documents carry or follow `SCHEMA_VERSION = 1`. Fields are only ever
added within a major version; readers must ignore fields they do not know.
Writers must not send fields the engine does not know: config and job JSON
reject unknown keys.

---

## 1. Rust API

```rust
use oxi::{Engine, Config, Job, Input, Output, RunSummary};
use oxi::{CancelToken, Event, Reporter, ProbeReport, OxiError, Result, Registry};
use std::sync::Arc;

impl Engine {
    /// Engine over every tool compiled into this build (`oxi::registry()`).
    pub fn new(config: Config) -> Result<Engine>;
    /// Engine over a registry you built yourself.
    pub fn with_registry(config: Config, registry: Arc<Registry>) -> Result<Engine>;

    pub fn registry(&self) -> &Arc<Registry>;
    pub fn config(&self) -> &Config;
    /// Seconds since the Unix epoch as tools see it (`Ctx::now_epoch`):
    /// `SOURCE_DATE_EPOCH` or 0 when `config.deterministic`.
    pub fn now_epoch(&self) -> i64;

    /// Run a job. Blocks until done.
    pub fn run(&self, job: &Job, reporter: Arc<dyn Reporter>, cancel: CancelToken)
        -> Result<RunSummary>;
    /// Parse job JSON (section 3) and run it.
    pub fn run_json(&self, job_json: &str, reporter: Arc<dyn Reporter>, cancel: CancelToken)
        -> Result<RunSummary>;

    /// What `run` would do: resolved tools and conversion routes with costs.
    pub fn explain(&self, job: &Job) -> Result<Vec<String>>;

    /// Probe a file, bytes in memory, or standard input (section 6).
    pub fn probe_path(&self, path: &std::path::Path) -> Result<ProbeReport>;
    pub fn probe_bytes(&self, data: impl Into<bytes::Bytes>, name: Option<&str>)
        -> Result<ProbeReport>;
    pub fn probe_stdin(&self) -> Result<ProbeReport>;
}

impl Config { pub fn from_json(json: &str) -> Result<Config>; pub fn to_json(&self) -> String; }
impl Job    { pub fn from_json(json: &str) -> Result<Job>;    pub fn to_json(&self) -> Result<String>; }
impl RunSummary {
    pub fn ok(&self) -> bool;          // no failures
    pub fn exit_code(&self) -> i32;    // section 5
    pub fn to_json(&self) -> String;   // section 5 (memory bytes omitted)
}
```

- `Engine` is `Send + Sync`. Create one per process (it owns a rayon thread
  pool) and share it, for example in an `Arc`. Concurrent `run` calls are allowed
  and share the pool.
- `Reporter` is `oxi_core::Reporter`: `fn emit(&self, event: Event)`, called from
  worker threads. Any `Fn(Event) + Send + Sync` closure is a reporter;
  `oxi::core::event::CollectReporter` stores events; `oxi::NullReporter` drops them.
  Events may arrive from several threads at once; keep `emit` short and do not
  block in it.
- `CancelToken::cancel()` from any thread stops the run cooperatively: tools
  check it per page, frame or chunk; inputs not yet started are skipped.
- Tools can run on the calling thread or on pool threads. Panics inside tools
  are caught per input and reported as `E-INTERNAL` failures (except in builds
  with `panic = "abort"`, such as the CLI release profile).

### Return value of `run`

`run` returns `Err(OxiError)` only when the job as a whole is invalid or the run
was cancelled:

| Situation | Error code | Exit code |
| --- | --- | --- |
| no inputs | `E-INPUT-NONE` | 2 |
| unknown tool in the pipeline | `E-TOOL-UNKNOWN` | 2 |
| unknown `format` or `via` | `E-FORMAT-UNKNOWN` | 3 |
| `via` without an output format | `E-VIA-TARGET` | 2 |
| empty pipeline and no output format | `E-OUTPUT-FORMAT` | 2 |
| several independent inputs into one `path` or `stdout` | `E-OUTPUT-AMBIGUOUS` | 2 |
| invalid output template | `E-TEMPLATE-PARSE` | 2 |
| `in_place` with a stdin or memory input | `E-INPLACE-INPUT` | 2 |
| temp directory cannot be created | `E-IO-*` | 1 or 2 |
| cancelled (after the `finished` event) | `E-CANCELLED` | 130 |

Everything that goes wrong with one input (unreadable, corrupt, too large, wrong
password, bad options for that input's tool, output exists, ...) is a
**per-input failure**: it emits an `error` event, is recorded in
`RunSummary.failures`, and the other inputs carry on. `run` then returns `Ok`.

---

## 2. Config JSON

Passed to `Engine::new` (`Config::from_json`, `oxi_engine_new(config_json)`).
Every field is optional; `{}` and the empty string give the defaults.

```json
{
  "limits": {
    "max_input_bytes": 2147483648,
    "max_pixels": 268000000,
    "max_pages": 10000,
    "max_ratio": 100,
    "max_decompressed_bytes": 4294967296,
    "max_depth": 64,
    "max_entries": 100000,
    "timeout_ms": 60000
  },
  "jobs": 0,
  "mem_limit": 2147483648,
  "temp_dir": null,
  "font_dirs": [],
  "system_fonts": true,
  "deterministic": false,
  "local_resources": true
}
```

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `limits` | object | as above | Resource limits per input. Any subset of fields; missing ones keep their defaults. `timeout_ms` 0 means no wall-time limit (the library default is 60 s; the CLI uses 0). |
| `jobs` | integer | 0 | Worker threads. 0 = one per CPU. |
| `mem_limit` | integer, bytes | 2 GiB | Budget for inputs in flight in a batch. Each input reserves `max(3 × file size, 1 MiB)` (capped at the budget) before it is read and releases it when done. 0 = no budget. |
| `temp_dir` | string or null | system temp | Parent of the per-run temp directory given to tools (`Ctx::temp_dir`), removed after the run. |
| `font_dirs` | array of strings | `[]` | Extra font directories, searched before bundled fonts. |
| `local_resources` | bool | `true` | Embed images a Markdown or HTML input names by a relative path (`![logo](img/logo.png)`, `<img src="img/a.png">`). Read only for inputs given as file paths, only from the input's directory or below it after resolving symlinks; `..`, absolute paths, `file:` URLs, drive and UNC paths and percent-encoded traversal are refused. Each image is held to `limits.max_input_bytes`; a document reads at most 1000 files and 512 MB (or `max_input_bytes`, if smaller). Only PNG, JPEG, GIF, WebP, BMP and SVG are embedded. Byte inputs and stdin never read local files; remote URLs are never fetched. Anything not embedded shows its alt text with a `W-OFFICE-LOCAL-IMAGE*` warning. The input's folder is the boundary, so an untrusted document placed directly in `/` or your home folder can embed any image below it: convert untrusted files from their own folder, or turn this off. Files are opened once without following a final symlink or blocking on a named pipe, and the open file must be the one found under the folder. |
| `system_fonts` | bool | `true` | Use the platform fonts as a fallback for characters no bundled or `font_dirs` font covers (Arabic, CJK, Indic, Thai). Nothing is read unless layout needs it; `OXI_NO_SYSTEM_FONTS=1` also turns it off. |
| `deterministic` | bool | false | Byte-identical output for identical input. Tools see `now_epoch = SOURCE_DATE_EPOCH` (or 0). |

Unknown keys fail with `E-CONFIG-PARSE` (exit 2).

---

## 3. Job JSON ("recipe JSON")

A job is inputs, a pipeline and an output. This is what `Engine::run_json`,
`oxi_run(engine, recipe_json, ...)`, the bindings and `oxi run job.json` take.

```json
{
  "inputs": ["a.pdf", {"type": "bytes", "data": "JVBERi0xLjc...", "name": "b.pdf"}],
  "pipeline": "compress:quality=70",
  "output": "out/{stem}-small.pdf",
  "format": null,
  "overwrite": false,
  "dry_run": false,
  "in_place": false,
  "password": null,
  "strip_metadata": false,
  "convert_opts": {},
  "via": null,
  "timeout": null,
  "allow_experimental": true
}
```

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `inputs` | array of Input | **required, non-empty** | See 3.1. |
| `pipeline` | recipe object or filter string | empty pipeline | See 3.2. |
| `output` | Output | `{"type": "memory"}` | See 3.3. |
| `format` | string | none | Output format id or extension (`"pdf"`, `"jpg"`). Overrides the output's extension. |
| `overwrite` | bool | false | Replace existing output files. Without it an existing output is a failure `E-IO-EXISTS`. |
| `dry_run` | bool | false | Plan and validate, write nothing (section 4.3). |
| `in_place` | bool | false | Allow outputs to replace inputs. With `output` left as memory, each output is written back over its input file. |
| `password` | string | none | Password for encrypted inputs and outputs (`Ctx::password`). |
| `strip_metadata` | bool | false | Remove EXIF, author and document metadata. |
| `convert_opts` | object | `{}` | Options offered to every implicit conversion step, such as `{"quality": 80}`. Each step takes the options it knows and ignores the rest. |
| `via` | string | none | Force the conversion through this format (`planner::plan_via`). Needs an output format. |
| `timeout` | integer, ms | config value | Per-input wall-time limit for this job. 0 = none. Exceeding it fails the input with `E-LIMIT-TIME` (exit 5). |
| `allow_experimental` | bool | **true** | When false, experimental tools fail with `E-TOOL-EXPERIMENTAL`. The CLI sets it from `-X`. |

Unknown keys fail with `E-JOB-PARSE` (exit 2).

### 3.1 Inputs

Each input is one of:

| JSON | Meaning |
| --- | --- |
| `"path/to/file.pdf"` | A file path (shorthand). Not glob-expanded; expand globs in the shell. |
| `"-"` | Standard input of the process (shorthand). |
| `{"type": "path", "path": "a.pdf"}` | A file path. Read with a memory map when 1 MiB or larger. |
| `{"type": "bytes", "data": "<base64>", "name": "a.pdf"}` | Bytes in memory. `data` is base64 (standard or URL-safe alphabet, padding optional). `name` is optional: a file-name hint that breaks detection ties and names outputs. |
| `{"type": "stdin"}` | Standard input. At most one per job makes sense. |

Every input is checked against `limits.max_input_bytes` before it is read
(`E-LIMIT-INPUT`). The format is always detected from content; the name is only a
tie-breaker.

### 3.2 Pipeline

Either a filter string, as on the CLI:

```json
"pipeline": "ocr:lang=eng | compress:q=70"
```

or a recipe object (`oxi_core::Pipeline`):

```json
"pipeline": {
  "version": 1,
  "steps": [
    {"tool": "pdf.ocr", "opts": {"lang": "eng"}},
    {"tool": "compress", "opts": {"quality": 70}}
  ],
  "output": "pdf"
}
```

- `tool` is a full id (`pdf.compress`) or a bare verb (`compress`), resolved
  against the kind of the data reaching that step.
- `opts` are validated against the tool's option schema: unknown keys are
  `E-OPT-UNKNOWN`, bad values `E-OPT-TYPE`, `E-OPT-RANGE`, `E-OPT-CHOICE`,
  missing required ones `E-OPT-REQUIRED` (all exit 2, per input).
- A step's inputs are converted to the kind its tool declares, along the
  planner's cheapest route.
- `steps` may form a DAG with `id` and `inputs` (see `oxi_core::pipeline`).
- `output` (format id or extension) is used only when the job gives no output
  format (section 3.4).
- An empty pipeline (`""`, `{}` or omitted) is a plain conversion and needs an
  output format.

`oxi tools --json` lists every tool with its JSON Schema of options.

### 3.3 Outputs

| JSON | Meaning |
| --- | --- |
| `{"type": "memory"}` | Default. Output bytes are returned in `RunSummary.outputs[].data` (Rust only; not serialized). |
| `{"type": "path", "path": "out.pdf"}` | One file. If one input produces several outputs, they are written as `out-001.pdf`, `out-002.pdf`, ... |
| `{"type": "dir", "path": "out/"}` | A directory, created if missing. Each output keeps the file name the pipeline gave it (section 3.5). |
| `{"type": "template", "template": "out/{stem}-p{page:03}.png"}` | A path template (below). |
| `{"type": "stdout"}` | Standard output. Exactly one output may go there (`E-OUTPUT-STDOUT`). |
| `"out.pdf"`, `"out/"`, `"out/{stem}.png"`, `"-"` | Shorthand, parsed like the CLI: `-` is stdout, a trailing `/` (or an existing directory) is a directory, `{`/`}` make a template, anything else is a path. |

Template placeholders:

| Placeholder | Value |
| --- | --- |
| `{stem}` | Input file name without extension (`report` for `report.docx`; `stdin` for stdin; for `.tar.gz` style names the double extension is removed). For a many-input tool (merge), the first input's stem. |
| `{name}` | The output's file name as the pipeline chose it, such as `page-003.png`. |
| `{ext}` | The output's extension, without the dot. |
| `{n}` | 1-based number of the input in the job. |
| `{page}` | 1-based number of the output among the outputs of one input. |

Numbers take a width: `{n:03}` gives `007`, `{page:4}` pads with spaces.
`{{` and `}}` are literal braces. Unknown placeholders are `E-TEMPLATE-PARSE`.

Safety rules applied to every written path:

- **Atomic writes.** Each output is written to a temp file in the destination
  directory, flushed with fsync and renamed into place. A failed run never
  leaves a half-written file or a temp file.
- **No clobbering.** An existing output is `E-IO-EXISTS` (exit 2) unless
  `overwrite`. The check is atomic (hard link), so two runs racing for one
  output cannot both win.
- **Inputs are protected.** Writing over one of the job's input files is
  `E-IO-INPUT-OVERWRITE` unless `in_place`, even with `overwrite`.
- **No escapes.** A `dir` or `template` path that resolves outside its directory
  (a tool-chosen name such as `../x` or `/etc/x`) is `E-OUTPUT-ESCAPE`. For a
  template the directory is its literal prefix up to the last `/` before the
  first `{` (the current directory if none).
- **No collisions.** Two outputs of one run resolving to the same path is
  `E-OUTPUT-COLLISION` for the second; add `{n}`, `{page}` or `{name}`.
- Parent directories are created as needed.

### 3.4 Target format

The format outputs are converted to is, in order:

1. `format`, if set;
2. the extension of a `path` output, or of the literal tail of a `template`
   (`out/{stem}-p{page}.png` gives `png`; a template ending in `{ext}` gives none);
3. the pipeline's `output` field;
4. none: outputs keep the format the last step produced. If the last step
   produced an IR rather than a file, it is encoded back to the input's format.

With `via`, the outputs are converted to `via` first, then to the target.

### 3.5 Output names

Every output carries a file name: the one its tool chose (many-output tools
such as split or rasterize choose distinct names like `page-003.png`), else the
input's stem plus the output format's preferred extension (`report.pdf`).
`dir` outputs use this name; `{name}` in a template inserts it.

### 3.6 Batching

- If the first step's tool takes several inputs at once (`input_arity: many`,
  such as `pdf.merge` or `archive.create`), all inputs go into **one** run.
  The step is resolved by name without regard to input kind for this decision.
- Otherwise each input is an **independent** run, executed in parallel on the
  engine's pool, behind the memory budget (`mem_limit`). Several independent
  inputs need a `dir`, `template` or `memory` output (`E-OUTPUT-AMBIGUOUS`).

### 3.7 Inspect tools

When the last step is an inspect tool (`role: inspect`, such as `text.count` or
`crypto.hash`), its results (`Value::Data`) are **not written**: they go into
`RunSummary.inspect` as JSON, one record per result. The output setting is
ignored for them. The CLI prints them.

---

## 4. Events

`Event` (from `oxi_core::event`) is delivered to the reporter. On the wire
(NDJSON, C callbacks, JS callbacks) each event is one JSON object with
`schema_version` and an `event` tag (`Event::to_ndjson()`):

```json
{"schema_version":1,"event":"started","input":"a.pdf","tool":"compress"}
{"schema_version":1,"event":"progress","done":3,"total":24,"unit":"page"}
{"schema_version":1,"event":"warning","code":"W-PDF-FONT-SUBSTITUTED","message":"...","location":{"page":3}}
{"schema_version":1,"event":"output","path":"out/a-small.pdf","format":"pdf","size":482113}
{"schema_version":1,"event":"error","code":"E-PDF-ENCRYPTED","message":"...","hint":"pass --password, or set OXI_PASSWORD","location":{"file":"b.pdf"},"exit_code":6}
{"schema_version":1,"event":"finished","ok":false,"outputs":1,"failed":1,"elapsed_ms":812}
```

| Event | Fields |
| --- | --- |
| `started` | `input`: display name (the path, the bytes' `name` or `<memory>`, `-` for stdin; for a many-input run, all names joined by `, `). `tool`: present only when the pipeline has exactly one step; it is the step's `tool` string as written. |
| `progress` | `done`, `total` (0 if unknown), `unit` (`page`, `frame`, `file`, `byte`, `row`, `entry`). |
| `warning` | `code` (`W-...`), `message`, optional `location`. Never aborts. |
| `output` | `path`: the path written; `-` for stdout; the output's file name for memory outputs. `format`: format id. `size`: bytes. |
| `error` | `code`, `message`, optional `hint`, `location` (`file` is always set to the input's display name when the tool did not set one; `page` and `offset` when known), `exit_code`. |
| `finished` | `ok` (no failures and not cancelled), `outputs` (count), `failed` (inputs that failed), `elapsed_ms`. |

`location` is an object with optional `file` (string), `page` (1-based) and
`offset` (bytes).

### 4.1 Sequence

For each run unit (one input, or all inputs of a many-input tool):

```
started
  (progress | warning)*
  output*            -- one per file written, in output order
| error              -- the unit failed; outputs already written stay
```

then, once per `run` call:

```
finished
```

- Units run in parallel, so events of different inputs interleave. Within one
  unit the order above holds. `finished` is always last.
- A unit that fails after writing some outputs emits those `output` events, then
  `error`.
- Job-level errors (section 1) are returned before any event is emitted.
- On cancellation, units not yet started emit nothing; `finished` is emitted
  with `ok: false`, then `run` returns `E-CANCELLED`.

### 4.2 Inspect results

Inspect results are not events. They are in `RunSummary.inspect`. The CLI, with
`--json`, prints each as an extra line after the events:

```json
{"schema_version":1,"event":"result","input":"a.txt","tool":"text.count","result":{"words":12}}
```

### 4.3 Dry run

With `dry_run: true` each unit reads and detects its inputs, resolves every step
(tool names, options, the experimental gate), plans the conversions, resolves
the output paths and checks the overwrite rules. Nothing is written and no tool
runs. Events: `started`, then `error` if a check fails, and `finished`. The plan
is in `RunSummary.planned`. The CLI, with `--json`, prints each as

```json
{"schema_version":1,"event":"plan","input":"a.docx","format":"docx","steps":["convert  docx -> <doc> -> <pages> -> pdf  (cost 32, lossless)"],"outputs":["a.pdf"]}
```

and `--explain` adds `{"schema_version":1,"event":"explain","lines":[...]}`
before the run. `result`, `plan` and `explain` lines exist only in the CLI's
NDJSON stream; they are not `Event` variants.

---

## 5. Run summary

`RunSummary::to_json()`:

```json
{
  "inputs": 2,
  "outputs": [
    {"input": "a.pdf", "path": "out/a-small.pdf", "format": "pdf", "size": 482113}
  ],
  "inspect": [],
  "failures": [
    {"input": "b.pdf", "code": "E-PDF-ENCRYPTED", "message": "the document is encrypted",
     "hint": "pass --password, or set OXI_PASSWORD", "location": {"file": "b.pdf"}, "exit_code": 6}
  ],
  "planned": [],
  "elapsed_ms": 812
}
```

| Field | Meaning |
| --- | --- |
| `inputs` | Number of inputs in the job. |
| `outputs[]` | `input`, `path` (as in the `output` event), `format`, `size`. In Rust, `data: Option<Bytes>` holds the bytes of memory outputs (not serialized). |
| `inspect[]` | `input`, `tool` (resolved id), `result` (any JSON). |
| `failures[]` | `input`, `code`, `message`, `hint`, `location`, `exit_code`. `Failure::to_error()` rebuilds an `OxiError`. |
| `planned[]` | Dry runs only: `input`, `format` (detected), `steps` (lines), `outputs` (paths; `-` for stdout; `memory:<name>` for memory). |
| `elapsed_ms` | Wall time of the run. |

All arrays are in input order, regardless of completion order.

### Exit codes

`RunSummary::exit_code()`: 0 when nothing failed; when **every** input failed
with the **same** exit code, that code; otherwise **7**. Error classes map to
codes as everywhere in Oxibench:

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | Internal error (a bug) |
| 2 | Usage error: bad flags, options, recipe, paths, existing outputs |
| 3 | Unsupported format or no conversion route |
| 4 | Corrupt or invalid input |
| 5 | Resource limit exceeded (`E-LIMIT-<NAME>`) |
| 6 | Password required or wrong |
| 7 | Batch finished with some inputs failed |
| 130 | Cancelled |

---

## 6. Probe

`probe_path`, `probe_bytes` and `probe_stdin` detect the format (content first,
name as a tie-breaker), build a report with the common fields, fill `blake3`
(BLAKE3 of the whole input, lowercase hex), then call the family's prober for
details and flags. Input size is checked against `max_input_bytes`.

```json
{
  "schema_version": 1,
  "format": "pdf",
  "mime": "application/pdf",
  "confidence": 1.0,
  "size": 2481920,
  "blake3": "9f2c0c6d6a3e...64 hex digits",
  "pdf": {"version": "1.7", "pages": 24, "encrypted": false, "forms": true, "signatures": 0, "javascript": false},
  "flags": ["external-refs"]
}
```

| Field | Meaning |
| --- | --- |
| `schema_version` | 1. |
| `format` | Format id (`pdf`, `png`, `docx`, ...; `oxi_core::format::FORMATS`). |
| `mime` | MIME type of the format. |
| `confidence` | 0.0 to 1.0. |
| `size` | Bytes. |
| `blake3` | Always present when probing through the engine. |
| `<family>` | One object per family that reported details, keyed by family name (`pdf`, `image`, `office`, `archive`, ...). Absent when no prober for the format is compiled in. Its fields are defined by the family crate. |
| `flags` | Sorted security flags: `macros`, `javascript`, `external-refs`, `zip-bomb-ratio`, `path-traversal`, `gps-location`, `ext-mismatch`, `encrypted`, `embedded-files`. |

Errors: `E-DETECT-UNKNOWN` (exit 3) when the format cannot be recognised,
`E-IO-*` for unreadable paths, `E-LIMIT-INPUT`, or the prober's own error for a
corrupt file (exit 4).

---

## 7. Worked examples

### 7.1 Convert one file by extension

```json
{"inputs": ["report.docx"], "output": "report.pdf"}
```

Steps: `report.docx` is read and detected as `docx`; the target is `pdf` (from
the output's extension); the empty pipeline becomes the planner's cheapest route
(`engine.explain` shows it, for example
`convert  docx -> <doc> -> <pages> -> pdf  (cost 32, lossless)`); the result is
written atomically to `report.pdf`, which must not exist yet.

Events:

```json
{"schema_version":1,"event":"started","input":"report.docx"}
{"schema_version":1,"event":"progress","done":1,"total":3,"unit":"page"}
{"schema_version":1,"event":"progress","done":2,"total":3,"unit":"page"}
{"schema_version":1,"event":"progress","done":3,"total":3,"unit":"page"}
{"schema_version":1,"event":"output","path":"report.pdf","format":"pdf","size":48211}
{"schema_version":1,"event":"finished","ok":true,"outputs":1,"failed":0,"elapsed_ms":143}
```

Summary: `{"inputs":1,"outputs":[{"input":"report.docx","path":"report.pdf","format":"pdf","size":48211}],"inspect":[],"failures":[],"planned":[],"elapsed_ms":143}`, exit code 0.

If `report.pdf` already exists, the events are `started`, then
`{"event":"error","code":"E-IO-EXISTS","message":"report.pdf already exists","hint":"pass -y to overwrite it","location":{"file":"report.docx"},"exit_code":2}`,
then `finished` with `ok: false`; the summary's exit code is 2. Pass
`"overwrite": true` to replace it.

### 7.2 A batch through a pipeline, from memory and disk, into a template

```json
{
  "inputs": [
    {"type": "path", "path": "scans/a.pdf"},
    {"type": "bytes", "data": "JVBERi0xLjcK...", "name": "b.pdf"}
  ],
  "pipeline": {
    "version": 1,
    "steps": [
      {"tool": "pdf.ocr", "opts": {"lang": "eng"}},
      {"tool": "pdf.compress", "opts": {"quality": 70}}
    ]
  },
  "output": {"type": "template", "template": "out/{n:02}-{stem}.pdf"},
  "overwrite": true,
  "timeout": 120000
}
```

The first tool takes one input at a time, so `a.pdf` and `b.pdf` run in
parallel. Suppose `b.pdf` is encrypted. A possible event stream (the two inputs
interleave):

```json
{"schema_version":1,"event":"started","input":"scans/a.pdf"}
{"schema_version":1,"event":"started","input":"b.pdf"}
{"schema_version":1,"event":"error","code":"E-PDF-ENCRYPTED","message":"the document is encrypted","hint":"pass --password, or set OXI_PASSWORD","location":{"file":"b.pdf"},"exit_code":6}
{"schema_version":1,"event":"progress","done":1,"total":2,"unit":"page"}
{"schema_version":1,"event":"progress","done":2,"total":2,"unit":"page"}
{"schema_version":1,"event":"output","path":"out/01-a.pdf","format":"pdf","size":90112}
{"schema_version":1,"event":"finished","ok":false,"outputs":1,"failed":1,"elapsed_ms":2310}
```

Summary:

```json
{
  "inputs": 2,
  "outputs": [{"input": "scans/a.pdf", "path": "out/01-a.pdf", "format": "pdf", "size": 90112}],
  "inspect": [],
  "failures": [{"input": "b.pdf", "code": "E-PDF-ENCRYPTED", "message": "the document is encrypted",
                "hint": "pass --password, or set OXI_PASSWORD", "location": {"file": "b.pdf"}, "exit_code": 6}],
  "planned": [],
  "elapsed_ms": 2310
}
```

`exit_code()` is 7: one input succeeded, one failed. `run` itself returned `Ok`.

The same job as a filter string: `"pipeline": "pdf.ocr:lang=eng | pdf.compress:quality=70"`.

### 7.3 Bytes in, bytes out (typical binding call)

```json
{"inputs": [{"type": "bytes", "data": "iVBORw0KGgo...", "name": "photo.png"}], "format": "jpeg",
 "convert_opts": {"quality": 80}}
```

No output is given, so the JPEG bytes come back in `RunSummary.outputs[0].data`
(Rust) with `path: "photo.jpg"`; bindings hand those bytes to the caller. The
`output` event reports `"path":"photo.jpg"`.

---

## 8. Error codes added by the engine, I/O and CLI layers

| Code | Exit | When |
| --- | --- | --- |
| `E-CONFIG-PARSE` | 2 | Invalid engine config JSON. |
| `E-JOB-PARSE` | 2 | Invalid job JSON. |
| `E-INPUT-NONE` | 2 | The job has no inputs. |
| `E-INPUT-STDIN` | 2 | `-` given more than once (CLI expansion). |
| `E-INPUT-LIST` | 2 | An `@list` file names more than 1,000,000 inputs. |
| `E-IO-NOT-FOUND`, `E-IO-PERMISSION`, `E-IO-IS-DIR` | 2 | Unreadable input or output path. |
| `E-IO-EXISTS` | 2 | Output exists and `overwrite` is off. |
| `E-IO-INPUT-OVERWRITE` | 2 | Output is an input and `in_place` is off. |
| `E-IO-NO-MATCH`, `E-IO-GLOB` | 2 | A glob matched nothing or is malformed (CLI expansion). |
| `E-IO`, `E-IO-TRUNCATED` | 1, 4 | Other I/O failures. |
| `E-FORMAT-UNKNOWN` | 3 | Unknown `format`/`via`/pipeline `output`. |
| `E-DETECT-UNKNOWN` | 3 | Input format not recognised. |
| `E-NO-ROUTE` | 3 | No conversion route; the hint lists reachable formats. |
| `E-NO-OUTPUT` | 2 | A transform found nothing to produce for this input (for example a filter that excludes everything). |
| `E-ARCHIVE-EMPTY` | 2 | `archive.extract` found no files: the archive holds only folders or links, or `--include` / `--exclude` / `--skip-unsafe` left nothing. |
| `E-RESOURCE-OUTSIDE` | 2 | A local image named by a document resolves outside the input's folder, or changed while being read. |
| `E-OUTPUT-FORMAT` | 2 | Empty pipeline and no output format. |
| `E-OUTPUT-AMBIGUOUS` | 2 | Several independent inputs into one file or stdout. |
| `E-OUTPUT-STDOUT` | 2 | Several outputs for stdout. |
| `E-OUTPUT-ESCAPE` | 2 | Resolved output path leaves its directory. |
| `E-OUTPUT-COLLISION` | 2 | Two outputs of one run map to one path. |
| `E-OUTPUT-PATH` | 2 | Output path is empty or has no file name. |
| `E-OUTPUT-MISSING` | 2 | CLI: no output given for a tool that writes files. |
| `E-TEMPLATE-PARSE` | 2 | Bad template placeholder. |
| `E-INPLACE-INPUT`, `E-INPLACE-MANY` | 2 | `in_place` with non-file inputs, or with several outputs per input. |
| `E-VIA-TARGET` | 2 | `via` without an output format. |
| `E-TOOL-UNKNOWN`, `E-TOOL-EXPERIMENTAL` | 2 | Unknown tool; experimental tool without permission. |
| `E-LIMIT-INPUT`, `E-LIMIT-TIME`, ... | 5 | Limits (`E-LIMIT-<NAME>`). |
| `E-INTERNAL` | 1 | A tool or prober panicked, or another bug. |
| `E-CANCELLED` | 130 | The run was cancelled. |
| `E-USAGE`, `E-CLI-VALUE`, `E-CLI-JSON-STDOUT` | 2 | CLI flag errors. |
| `E-FAMILY-EMPTY`, `E-MCP-UNAVAILABLE` | 3 | CLI: no tools of that family in this build; MCP server not wired in. |
