/**
 * The typed message protocol between the page (`OxiClient`) and the Web Worker
 * that hosts the engine. Every message carries `protocol_version` and the `id`
 * of the request it belongs to. File bytes travel as transferable
 * `ArrayBuffer`s in both directions.
 *
 * Page to worker: `init`, `probe`, `tools`, `explain`, `run`, `cancel`,
 * `install-model`, `remove-model`, `models`.
 * Worker to page: `result` (one per request), `error` (one per request, instead
 * of `result`) and `event` (zero or more per `run`, before its `result`).
 */

/** Bumped on any incompatible change. Must equal `protocolVersion()` of the wasm modules. */
export const PROTOCOL_VERSION = 1;

/** An engine error as it crosses the boundary (`docs/engine-api.md`). */
export interface OxiErrorInfo {
  code: string;
  message: string;
  hint?: string | null;
  exit_code: number;
  kind?: string;
  location?: { file?: string; page?: number; offset?: number } | null;
}

/** A file handed to the worker. `data` is transferred: it is detached on the page after posting. */
export interface FileInput {
  name?: string;
  data: ArrayBuffer;
}

/** Where `run` puts outputs: in memory (transferred back) or in the Origin Private File System. */
export type OutputSink = 'memory' | { opfs: string };

/** The job JSON of `docs/engine-api.md`, section 3, minus file-system inputs and outputs. */
export interface Job {
  pipeline?: string | { version?: number; steps: { tool: string; opts?: Record<string, unknown>; id?: string; inputs?: string[] }[]; output?: string };
  format?: string;
  password?: string;
  strip_metadata?: boolean;
  convert_opts?: Record<string, unknown>;
  via?: string;
  timeout?: number;
  allow_experimental?: boolean;
  dry_run?: boolean;
}

interface Base {
  protocol_version: number;
  id: number;
}

export interface InitRequest extends Base {
  type: 'init';
  /** URL of the directory holding `manifest.json` and the modules. */
  base_url: string;
  /** Engine config JSON (section 2 of the engine API). */
  config?: Record<string, unknown>;
  /** Module to load right away (default: none; modules load on first use). */
  preload?: string;
}

export interface ProbeRequest extends Base {
  type: 'probe';
  file: FileInput;
  /** Module to probe with. Default: the smallest module that reads the file's extension, else `core`. */
  module?: string;
}

export interface ToolsRequest extends Base {
  type: 'tools';
  /** Module whose tools to list. Default `core`; use `all` for every tool. */
  module?: string;
}

export interface ExplainRequest extends Base {
  type: 'explain';
  job: Job;
  files: FileInput[];
}

export interface RunRequest extends Base {
  type: 'run';
  job: Job;
  files: FileInput[];
  outputs?: OutputSink;
  /**
   * `Int32Array` over a `SharedArrayBuffer` (cross-origin isolated pages only).
   * The page sets element 0 to 1 to cancel; the engine reads it on every event.
   */
  cancel_flag?: Int32Array;
  /** Force a module instead of choosing one from the manifest. */
  module?: string;
}

export interface CancelRequest extends Base {
  type: 'cancel';
  /** Id of the run to cancel. Only effective for runs not yet started (see README). */
  target: number;
}

/**
 * Install a model file for the ML tools (`ml.*`, and `pdf.ocr` through `ml.ocr`).
 * `path` is the file's relative name in `MODELS.md` (`matting/u2netp.onnx`,
 * `ocr/text-detection.onnx`, `whisper/tiny/encoder_model.onnx`, ...) or any
 * relative name for a model of your own (then name it in the tool's options,
 * such as `{"model": "my/matte.onnx"}`). The worker keeps the bytes and
 * installs them into every module instance with ML tools, including instances
 * loaded or recreated later. `data` is transferred.
 */
export interface InstallModelRequest extends Base {
  type: 'install-model';
  path: string;
  data: ArrayBuffer;
}

/** Forget an installed model file. */
export interface RemoveModelRequest extends Base {
  type: 'remove-model';
  path: string;
}

/** List the installed model files. */
export interface ModelsRequest extends Base {
  type: 'models';
}

export type Request =
  | InitRequest
  | ProbeRequest
  | ToolsRequest
  | ExplainRequest
  | RunRequest
  | CancelRequest
  | InstallModelRequest
  | RemoveModelRequest
  | ModelsRequest;
export type RequestType = Request['type'];

/** One engine event (`docs/engine-api.md`, section 4). */
export interface EngineEvent {
  schema_version: number;
  event: 'started' | 'progress' | 'warning' | 'output' | 'error' | 'finished';
  [key: string]: unknown;
}

export interface ProbeReport {
  schema_version: number;
  format: string;
  mime: string;
  confidence: number;
  size: number;
  blake3?: string;
  flags: string[];
  [family: string]: unknown;
}

export interface ToolInfo {
  id: string;
  family: string;
  summary: string;
  role: 'decode' | 'encode' | 'convert' | 'transform' | 'inspect';
  stability: 'stable' | 'experimental';
  input: string;
  output: string;
  input_arity: 'one' | 'many';
  output_arity: 'one' | 'many';
  options: Record<string, unknown>;
}

export interface RunSummary {
  inputs: number;
  outputs: { input: string; path: string; format?: string; size: number }[];
  inspect: { input: string; tool: string; result: unknown }[];
  failures: ({ input: string } & OxiErrorInfo)[];
  planned: { input: string; format: string; steps: string[]; outputs: string[] }[];
  elapsed_ms: number;
}

/** One output. Exactly one of `data` (memory) and `opfs_path` (OPFS) is set. */
export interface OutputFile {
  name: string;
  input: string;
  format: string | null;
  size: number;
  data?: ArrayBuffer;
  opfs_path?: string;
}

export interface InitResult {
  modules: string[];
  cross_origin_isolated: boolean;
  opfs: boolean;
}
export interface ProbeResult {
  report: ProbeReport;
  module: string;
  /** The probed bytes, transferred back so the page can reuse them. */
  data: ArrayBuffer;
}
export interface ToolsResult {
  module: string;
  tools: ToolInfo[];
}
export interface ExplainResult {
  module: string;
  lines: string[];
}
export interface RunResult {
  module: string;
  summary: RunSummary;
  exit_code: number;
  outputs: OutputFile[];
}
export interface CancelResult {
  /** True when the target run had not started and was dropped. */
  dropped: boolean;
}

/** What `install-model` installed. */
export interface InstallModelResult {
  /** Normalised relative name (`./a//b.onnx` becomes `a/b.onnx`). */
  path: string;
  bytes: number;
  /** SHA-256 of the bytes, lowercase hex. */
  sha256: string;
  /** The `MODELS.md` model this file belongs to, or null for a name of your own. */
  model: string | null;
  /**
   * For a manifest file: whether its size and SHA-256 match. A mismatching
   * file stays installed, but a tool that needs that manifest model refuses it
   * (`E-ML-MODEL-HASH`, `E-ML-MODEL-SIZE`). Null for a name of your own.
   */
  valid: boolean | null;
  /** The ML module it was checked and installed in. */
  module: string;
}

export interface RemoveModelResult {
  /** True when the model was installed. */
  removed: boolean;
}

export interface ModelInfo {
  path: string;
  bytes: number;
}

export interface ModelsResult {
  models: ModelInfo[];
}

export interface ResultMap {
  init: InitResult;
  probe: ProbeResult;
  tools: ToolsResult;
  explain: ExplainResult;
  run: RunResult;
  cancel: CancelResult;
  'install-model': InstallModelResult;
  'remove-model': RemoveModelResult;
  models: ModelsResult;
}

export type ResultMessage = {
  [K in RequestType]: Base & { type: 'result'; request: K; result: ResultMap[K] };
}[RequestType];

export interface ErrorMessage extends Base {
  type: 'error';
  request: RequestType;
  error: OxiErrorInfo;
}

export interface EventMessage extends Base {
  type: 'event';
  event: EngineEvent;
}

export type Response = ResultMessage | ErrorMessage | EventMessage;

/** One module in `manifest.json`, written by `scripts/build.mjs`. */
export interface ManifestModule {
  name: string;
  js: string;
  wasm: string;
  bytes: number;
  gzip_bytes: number;
  budget_gzip_bytes: number;
  families: string[];
  tools: string[];
  reads: string[];
  writes: string[];
  /**
   * `external`: built without the font pack compiled in. `used`: has code that
   * renders text with the bundled fonts. Both true: the worker installs
   * `Manifest.fonts` into the module before a job that needs fonts.
   */
  fonts?: { external: boolean; used: boolean };
  /**
   * A module that adds one heavy codec or tool set (AVIF, SVG rendering,
   * tracing, PDF page rendering) to a family's base module. Chosen only when
   * no other module but `all` covers the job.
   */
  secondary?: boolean;
  /** Has the ML tools and an in-memory model store (`installModel`). */
  ml?: boolean;
  /**
   * Plain conversions this module's planner finds: for each format it reads,
   * the formats it reaches, cheapest first; `~` marks a lossy route (`"~jpeg"`).
   */
  routes?: Record<string, string[]>;
}

/** The font pack shared by every module built with external fonts. */
export interface ManifestFonts {
  /** Path relative to the manifest, such as `fonts/fonts-0123abcd.pack`. */
  file: string;
  bytes: number;
  sha256: string;
  /** Licence texts that travel with the fonts (SIL OFL 1.1). */
  licenses: string[];
}

export interface Manifest {
  protocol_version: number;
  version: string;
  /** Format id to its extensions (first preferred). */
  formats: Record<string, string[]>;
  modules: ManifestModule[];
  /** Absent when no module needs a separate font pack. */
  fonts?: ManifestFonts;
}

/** Build an error object in the protocol's shape. */
export function oxiError(code: string, message: string, exit_code: number, hint?: string): OxiErrorInfo {
  return { code, message, hint: hint ?? null, exit_code };
}
