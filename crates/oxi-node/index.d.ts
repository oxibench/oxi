import type { Readable } from 'node:stream';

/**
 * Where an error happened. `page` is 1-based. `offset` is a byte offset.
 */
export interface Location {
  file?: string;
  page?: number;
  offset?: number;
}

/**
 * A failed Oxibench call. `code` is stable (`E-IO-EXISTS`, `E-CANCELLED`, …).
 * `exitCode` matches the CLI: 2 usage, 3 unsupported, 4 corrupt, 5 limit, 6 password, 130 cancelled.
 */
export declare class OxiError extends Error {
  readonly code: string;
  readonly hint?: string;
  readonly exitCode: number;
  readonly location?: Location;
  /** Set when every input in a batch failed and there was more than one. */
  failures?: OxiError[];
  constructor(fields: {
    code: string;
    message: string;
    hint?: string | null;
    exitCode?: number;
    location?: Location | null;
  });
}

/** One value inside a tool option object. Names are the tool's, not camelCase. */
export type ToolOptionValue =
  | string
  | number
  | boolean
  | null
  | ToolOptionValue[]
  | { [key: string]: ToolOptionValue };

/**
 * Options for one tool step. Keys are the names from {@link tools}
 * (`quality`, `indent`), the same ones the CLI accepts.
 */
export interface ToolOptions {
  [key: string]: ToolOptionValue;
}

export interface CompressOptions {
  /** 1 (smallest) to 100 (best). */
  quality?: number;
  /** Target size such as `"200k"`. */
  target_size?: string;
  format?: string;
}

export interface FormatOptions {
  /** Spaces per indent level, 1 to 16. */
  indent?: number;
  sort_keys?: boolean;
}

/** A file path, bytes, a Node Readable, or a list of those. */
export type Input =
  | string
  | Buffer
  | Uint8Array
  | Readable
  | { path: string }
  | { data: Buffer | Uint8Array | Readable; name?: string }
  | { stream: Readable; name?: string }
  | Input[];

/**
 * Where outputs go. A string is a path, a directory when it ends in `/`,
 * or a template when it contains `{stem}`, `{name}`, `{ext}`, `{n}` or `{page}`.
 * `{ type: 'stream' }` resolves to a Node `Readable` of the output buffers.
 */
export type OutputTarget =
  | string
  | { type: 'memory' }
  | { type: 'path'; path: string }
  | { type: 'dir'; path: string }
  | { type: 'template'; template: string }
  | { type: 'stdout' }
  | { type: 'stream' };

export interface RunOptions {
  /** Output format id or extension (`"yaml"`, `"jpg"`). */
  format?: string;
  /** Replace an existing file. Without it the error code is `E-IO-EXISTS`. */
  overwrite?: boolean;
  dryRun?: boolean;
  inPlace?: boolean;
  password?: string;
  /**
   * Drop EXIF, author and document metadata. With the same format on both sides
   * (`a.pdf` to `pdf`) the file is rewritten without its metadata.
   */
  stripMetadata?: boolean;
  /** Options offered to every implicit conversion step. */
  convertOpts?: ToolOptions;
  /** Force the conversion through this format. Needs an output format. */
  via?: string;
  /** Per-input wall time in milliseconds. `0` means no limit. */
  timeout?: number;
  /** Same as `timeout`: milliseconds, `0` for no limit. Giving both with different values is `E-USAGE`. */
  timeoutMs?: number;
  allowExperimental?: boolean;
  /** File-name hint for a bare `Buffer`, `Uint8Array` or stream. */
  name?: string;
  /** Called from the engine's threads, one event at a time, in order per input. */
  onEvent?: (event: OxiEvent) => void;
  /** Aborting rejects with {@link OxiError} code `E-CANCELLED`. */
  signal?: AbortSignal;
}

/** Engine event, the same JSON object the CLI prints as NDJSON. */
export type OxiEvent =
  | { schema_version: number; event: 'started'; input: string; tool?: string }
  | { schema_version: number; event: 'progress'; done: number; total: number; unit: string }
  | { schema_version: number; event: 'warning'; code: string; message: string; location?: Location }
  | { schema_version: number; event: 'output'; path: string; format?: string; size: number }
  | {
      schema_version: number;
      event: 'error';
      code: string;
      message: string;
      hint?: string;
      location?: Location;
      exit_code: number;
    }
  | {
      schema_version: number;
      event: 'finished';
      ok: boolean;
      outputs: number;
      failed: number;
      elapsed_ms: number;
    };

export interface OutputRecord {
  input: string;
  path: string;
  format?: string;
  size: number;
  /** Present when the output was kept in memory. */
  data?: Buffer;
}

export interface FailureRecord {
  input: string;
  code: string;
  message: string;
  hint?: string;
  location?: Location;
  exitCode: number;
}

export interface InspectRecord {
  input: string;
  tool: string;
  result: unknown;
}

export interface PlannedRecord {
  input: string;
  format: string;
  steps: string[];
  outputs: string[];
}

export interface RunResult {
  ok: boolean;
  exitCode: number;
  elapsedMs: number;
  inputs: number;
  outputs: OutputRecord[];
  /** Memory outputs, in order. Empty when everything was written to disk. */
  buffers: Buffer[];
  inspect: InspectRecord[];
  failures: FailureRecord[];
  planned: PlannedRecord[];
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
  summary: string;
  role: 'decode' | 'encode' | 'convert' | 'transform' | 'inspect';
  stability: 'stable' | 'experimental';
  input: string;
  output: string;
  inputArity: 'one' | 'many';
  outputArity: 'one' | 'many';
  options: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties: boolean;
  };
}

export interface Recipe {
  inputs: unknown[];
  pipeline:
    | ''
    | {
        version: number;
        steps: Array<{ tool: string; opts: ToolOptions }>;
      };
}

export interface Limits {
  maxInputBytes?: number;
  maxPixels?: number;
  maxPages?: number;
  maxRatio?: number;
  maxDecompressedBytes?: number;
  maxDepth?: number;
  maxEntries?: number;
  /** Milliseconds. `0` means no wall-time limit. The library default is 60 seconds. */
  timeoutMs?: number;
}

export interface EngineOptions {
  limits?: Limits;
  /** Worker threads. `0` (the default) is one per CPU. */
  jobs?: number;
  /** Bytes of inputs allowed in flight. `0` disables the budget. */
  memLimit?: number;
  tempDir?: string | null;
  fontDirs?: string[];
  /** Byte-identical output for identical input: no wall-clock timestamps or random ids. */
  deterministic?: boolean;
}

type Verb = (options?: ToolOptions) => Pipeline;

export interface PipelineBase {
  /**
   * Append a step. `tool` is a full id (`"image.compress"`) or a bare verb (`"compress"`).
   *
   * ```js
   * pipeline("photo.png").step("image.compress", { quality: 70 })
   * ```
   */
  step(tool: string, options?: ToolOptions): Pipeline;
  /** Write to a path, a directory (`"out/"`) or a template (`"out/{stem}.pdf"`). */
  save(path: string, options?: RunOptions): Promise<RunResult>;
  /** Run and return one `Buffer` per memory output. */
  run(options?: RunOptions): Promise<Buffer[]>;
  /**
   * Run and return a `Readable` that yields each output buffer.
   * `stream.summary` is the {@link RunResult}.
   */
  stream(options?: RunOptions): Promise<Readable & { summary?: RunResult }>;
  /** The recipe this pipeline would run. Streams are not read; pass a Buffer or a path. */
  toRecipe(): Recipe;
  /** What the engine would do: detected formats and conversion routes. */
  explain(options?: RunOptions): Promise<string[]>;
  /** Run, yielding each engine event. `result` is the same promise as {@link PipelineBase.run}'s summary. */
  events(options?: RunOptions): AsyncIterable<OxiEvent> & { result: Promise<RunResult> };
}

/**
 * A pipeline. Unknown properties are tool verbs:
 * `.compress({ quality: 70 })` is `.step("compress", { quality: 70 })`.
 * The engine picks the family from the input, the same way the CLI does.
 */
export type Pipeline = PipelineBase & {
  [verb: string]: Verb | PipelineBase[keyof PipelineBase];
};

export declare class Engine {
  constructor(options?: EngineOptions);
  /**
   * Convert `input` to `output`. Omit `output` (or pass `{ format }`) to get buffers back.
   * Pass `{ type: 'stream' }` to get a `Readable`.
   * The returned promise is also an async iterator of {@link OxiEvent}.
   */
  convert(input: Input, output: { type: 'stream' }, options?: RunOptions): Promise<Readable & { summary?: RunResult }>;
  convert(input: Input, output?: OutputTarget | RunOptions, options?: RunOptions): Promise<RunResult>;
  probe(input: Input, options?: { name?: string }): Promise<ProbeReport>;
  /** Every tool compiled into this build, sorted by id. */
  tools(): ToolInfo[];
  pipeline(input: Input): Pipeline;
  /** Whether this build registers `id`, codecs included. `apple.*` tools exist on macOS builds only. */
  hasTool(id: string): boolean;
  /**
   * What {@link Engine.convert} would do, without writing: detected formats and the
   * planner's route. A route through `<vector>` keeps vectors; `<raster>` rasterizes.
   * A missing route rejects with code `E-NO-ROUTE`.
   */
  explain(input: Input, output?: OutputTarget | RunOptions, options?: RunOptions): Promise<string[]>;
  /**
   * Run recipe JSON (or the object from {@link PipelineBase.toRecipe}).
   * The promise is an async iterator of events.
   */
  run(recipe: Recipe | string, options?: Pick<RunOptions, 'onEvent' | 'signal'>): Promise<RunResult>;
}

export function convert(
  input: Input,
  output: { type: 'stream' },
  options?: RunOptions,
): Promise<Readable & { summary?: RunResult }>;
export function convert(
  input: Input,
  output?: OutputTarget | RunOptions,
  options?: RunOptions,
): Promise<RunResult>;

export function probe(input: Input, options?: { name?: string }): Promise<ProbeReport>;

export function tools(): ToolInfo[];

export function pipeline(input: Input): Pipeline;

export function explain(
  input: Input,
  output?: OutputTarget | RunOptions,
  options?: RunOptions,
): Promise<string[]>;

export function hasTool(id: string): boolean;

export type { Readable };
