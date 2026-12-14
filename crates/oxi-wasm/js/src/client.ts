/**
 * The page side of `@oxibench/wasm`: `OxiClient` owns a Web Worker, sends typed
 * requests and resolves them from the worker's responses.
 */
import {
  PROTOCOL_VERSION,
  type EngineEvent,
  type ExplainResult,
  type FileInput,
  type InitResult,
  type InstallModelResult,
  type Job,
  type ModelsResult,
  type OutputSink,
  type OxiErrorInfo,
  type ProbeResult,
  type RemoveModelResult,
  type Request,
  type Response,
  type RunResult,
  type ToolsResult,
} from './protocol.js';

/** What the client needs from a worker: a Web Worker, or a stand-in in tests. */
export interface WorkerLike {
  postMessage(msg: unknown, transfer: Transferable[]): void;
  addEventListener(type: 'message', cb: (e: { data: Response }) => void): void;
  addEventListener(type: 'error', cb: (e: unknown) => void): void;
  terminate(): void;
}

export interface ClientOptions {
  /** URL of the directory holding `manifest.json` and the modules (`dist/`). */
  baseUrl: string | URL;
  /** Engine config (`docs/engine-api.md`, section 2). */
  config?: Record<string, unknown>;
  /** Module to load at init. Default: none. */
  preload?: string;
  /** Start a worker. Default: the module worker shipped next to this file. */
  createWorker?: () => WorkerLike;
  /**
   * Cancel through a `SharedArrayBuffer` flag. Default: when the page is
   * cross-origin isolated. Otherwise cancel terminates and restarts the worker.
   */
  sharedCancel?: boolean;
  /**
   * Keep a copy of each installed model on the page, so the models are
   * installed again when the worker is restarted (a cancel on a page that is
   * not cross-origin isolated restarts it). Default true. False saves the
   * memory of that copy; after a restart, call `installModel` again.
   */
  keepModels?: boolean;
}

/** A rejected request: the engine's error, with `code`, `hint` and `exit_code`. */
export class OxiWasmError extends Error implements OxiErrorInfo {
  code: string;
  hint: string | null;
  exit_code: number;
  location: OxiErrorInfo['location'];
  constructor(info: OxiErrorInfo) {
    super(info.message);
    this.name = 'OxiWasmError';
    this.code = info.code;
    this.hint = info.hint ?? null;
    this.exit_code = info.exit_code;
    this.location = info.location ?? null;
  }
}

export interface RunOptions {
  onEvent?: (event: EngineEvent) => void;
  outputs?: OutputSink;
  /** Use this module instead of choosing one from the manifest. */
  module?: string;
}

/** A run in progress. */
export interface RunHandle {
  id: number;
  result: Promise<RunResult>;
  /** Cancel the run. The result rejects with `E-CANCELLED` (exit 130). */
  cancel(): void;
}

interface Pending {
  type: Request['type'];
  resolve: (v: never) => void;
  reject: (e: OxiWasmError) => void;
  onEvent?: (event: EngineEvent) => void;
}

type Body<T extends Request['type']> = Omit<Extract<Request, { type: T }>, 'id' | 'protocol_version' | 'type'>;

function defaultWorker(): WorkerLike {
  return new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }) as unknown as WorkerLike;
}

/** Buffers to transfer: each distinct `ArrayBuffer` once. */
function buffers(files: FileInput[]): ArrayBuffer[] {
  return [...new Set(files.map((f) => f.data))];
}

export class OxiClient {
  readonly sharedCancel: boolean;
  private readonly opts: ClientOptions;
  private worker!: WorkerLike;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private ready: Promise<InitResult> | null = null;
  private readyResolved = false;
  /** Copies of installed models by normalised path, for a restarted worker. */
  private models = new Map<string, Uint8Array>();

  constructor(opts: ClientOptions) {
    this.opts = opts;
    const isolated = Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated);
    this.sharedCancel = opts.sharedCancel ?? (isolated && typeof SharedArrayBuffer === 'function');
    this.start();
  }

  private start() {
    const w = (this.opts.createWorker ?? defaultWorker)();
    this.worker = w;
    w.addEventListener('message', (e) => {
      if (this.worker === w) this.receive(e.data);
    });
    w.addEventListener('error', (e) => {
      if (this.worker !== w) return;
      const message = e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e);
      this.restart({ code: 'E-INTERNAL', message: `the worker failed: ${message}`, hint: null, exit_code: 1 });
    });
  }

  private receive(msg: Response) {
    if (msg.protocol_version !== PROTOCOL_VERSION) return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    if (msg.type === 'event') {
      p.onEvent?.(msg.event);
      return;
    }
    this.pending.delete(msg.id);
    if (msg.type === 'result') p.resolve(msg.result as never);
    else p.reject(new OxiWasmError(msg.error));
  }

  private send<T extends Request['type'], R>(
    type: T,
    body: Body<T>,
    transfer: Transferable[] = [],
    onEvent?: (e: EngineEvent) => void,
  ): { id: number; promise: Promise<R> } {
    const id = this.nextId++;
    const promise = new Promise<R>((resolve, reject) => {
      this.pending.set(id, { type, resolve: resolve as (v: never) => void, reject, onEvent });
    });
    this.worker.postMessage({ ...body, type, id, protocol_version: PROTOCOL_VERSION }, transfer);
    return { id, promise };
  }

  /** Load the manifest in the worker. Other calls do this first if needed. */
  init(): Promise<InitResult> {
    if (!this.ready) {
      const base = new URL(String(this.opts.baseUrl), (globalThis as { location?: { href: string } }).location?.href);
      const p = this.send<'init', InitResult>('init', {
        base_url: base.href,
        config: this.opts.config,
        preload: this.opts.preload,
      }).promise;
      this.ready = p;
      this.readyResolved = false;
      p.then(
        () => {
          if (this.ready === p) this.readyResolved = true;
        },
        () => {
          if (this.ready === p) this.ready = null;
        },
      );
    }
    return this.ready;
  }

  /** Probe a file. Its buffer is transferred to the worker and comes back in `result.data`. */
  async probe(file: FileInput, module?: string): Promise<ProbeResult> {
    await this.init();
    return this.send<'probe', ProbeResult>('probe', { file, module }, [file.data]).promise;
  }

  /** Tools of a module (default `core`; `all` lists every tool). */
  async tools(module?: string): Promise<ToolsResult> {
    await this.init();
    return this.send<'tools', ToolsResult>('tools', { module }).promise;
  }

  /** The planned route. The files' buffers are transferred (detached here). */
  async explain(job: Job, files: FileInput[]): Promise<ExplainResult> {
    await this.init();
    return this.send<'explain', ExplainResult>('explain', { job, files }, buffers(files)).promise;
  }

  /**
   * Run a job. The files' buffers are transferred to the worker and are
   * detached on this side as soon as this returns; output buffers are
   * transferred back.
   */
  run(job: Job, files: FileInput[], opts: RunOptions = {}): RunHandle {
    const flag = this.sharedCancel ? new Int32Array(new SharedArrayBuffer(4)) : undefined;
    const transfer = buffers(files);
    let id = 0;
    let cancelled = false;
    let sent: Promise<RunResult> | null = null;
    // Posting happens synchronously when init has finished; otherwise the
    // buffers are transferred once it has.
    const post = () => {
      const s = this.send<'run', RunResult>(
        'run',
        { job, files, outputs: opts.outputs, cancel_flag: flag, module: opts.module },
        transfer,
        opts.onEvent,
      );
      id = s.id;
      return s.promise;
    };
    const result =
      this.ready && this.readyResolved
        ? (sent = post())
        : this.init().then(() => {
            if (cancelled) throw new OxiWasmError({ code: 'E-CANCELLED', message: 'the run was cancelled', exit_code: 130 });
            return (sent = post());
          });
    const handle: RunHandle = {
      get id() {
        return id;
      },
      result,
      cancel: () => {
        cancelled = true;
        if (!sent) return;
        if (flag) {
          Atomics.store(flag, 0, 1);
          this.send('cancel', { target: id }).promise.catch(() => {});
        } else {
          this.restart({ code: 'E-WASM-RESTARTED', message: 'the worker was restarted to cancel another run', hint: 'send the request again', exit_code: 1 }, id);
        }
      },
    };
    return handle;
  }

  /**
   * Install a model file for the ML tools. `path` is its relative name in
   * `MODELS.md` (such as `matting/u2netp.onnx`) or a name of your own model.
   * `data` (an `ArrayBuffer` is transferred and detached here; a `Uint8Array`
   * is copied) stays in the worker and is installed into every module
   * instance with ML tools. Resolves with the file's SHA-256 and, for a
   * manifest file, whether it matches. Rejects with `E-ML-MODEL-PATH` for an
   * absolute name or one with `..`, `E-WASM-NO-ML` when the build has no ML
   * module. With `keepModels` (the default) the client keeps a copy and
   * installs it again if the worker is restarted.
   */
  async installModel(path: string, data: ArrayBuffer | Uint8Array): Promise<InstallModelResult> {
    await this.init();
    const keep = this.opts.keepModels ?? true;
    const copy = keep ? new Uint8Array(data).slice() : null;
    const buf = data instanceof ArrayBuffer ? data : (data.slice().buffer as ArrayBuffer);
    const result = await this.send<'install-model', InstallModelResult>('install-model', { path, data: buf }, [buf]).promise;
    if (copy) this.models.set(result.path, copy);
    return result;
  }

  /** Forget an installed model file. Resolves `{removed}`. */
  async removeModel(path: string): Promise<RemoveModelResult> {
    await this.init();
    this.models.delete(
      path
        .split('/')
        .filter((p) => p !== '' && p !== '.')
        .join('/'),
    );
    return this.send<'remove-model', RemoveModelResult>('remove-model', { path }).promise;
  }

  /** The installed model files: `[{path, bytes}]`, sorted by path. */
  async listModels(): Promise<ModelsResult['models']> {
    await this.init();
    return (await this.send<'models', ModelsResult>('models', {}).promise).models;
  }

  /**
   * Terminate the worker and start a fresh one. The run `cancelledId` rejects
   * with `E-CANCELLED`; every other pending request rejects with `reason`
   * (their transferred buffers went with the old worker).
   */
  private restart(reason: OxiErrorInfo, cancelledId?: number) {
    this.worker.terminate();
    const pending = this.pending;
    this.pending = new Map();
    this.ready = null;
    this.readyResolved = false;
    for (const [id, p] of pending) {
      p.reject(
        new OxiWasmError(
          id === cancelledId ? { code: 'E-CANCELLED', message: 'the run was cancelled', hint: null, exit_code: 130 } : reason,
        ),
      );
    }
    this.start();
    this.init().catch(() => {});
    // Posted right after `init`, so the new worker has them before any later request.
    for (const [path, bytes] of this.models) {
      const buf = bytes.slice().buffer as ArrayBuffer;
      this.send('install-model', { path, data: buf }, [buf]).promise.catch(() => {});
    }
  }

  /** Stop the worker. Pending requests reject with `E-WASM-TERMINATED`. */
  terminate() {
    this.worker.terminate();
    for (const p of this.pending.values()) {
      p.reject(new OxiWasmError({ code: 'E-WASM-TERMINATED', message: 'the client was terminated', hint: null, exit_code: 1 }));
    }
    this.pending.clear();
    this.models.clear();
  }
}
