/**
 * The worker side of the protocol, independent of the host: `worker.ts` wires
 * it to a Web Worker's `self`; the Node tests wire it to `worker_threads`.
 */
import {
  PROTOCOL_VERSION,
  oxiError,
  type EngineEvent,
  type FileInput,
  type Manifest,
  type ManifestModule,
  type OutputFile,
  type OutputSink,
  type OxiErrorInfo,
  type Request,
  type Response,
  type RunSummary,
} from './protocol.js';
import { candidates, formatOfName, needsOf } from './select.js';

/** The `Engine` class exported by every wasm-bindgen module. */
interface WasmEngine {
  info(): unknown;
  tools(): unknown;
  probe(data: Uint8Array, name?: string | null): unknown;
  explain(job: string, inputs?: unknown[] | null): string[];
  run(
    job: string,
    inputs: unknown[] | null,
    onEvent: ((e: EngineEvent) => void) | null,
    cancelFlag: Int32Array | null,
  ): { summary: RunSummary; exit_code: number; outputs: { name: string; input: string; format: string | null; size: number; data: Uint8Array }[] };
  free(): void;
}

/** The ES module wasm-bindgen generates (`--target web`). */
interface WasmGlue {
  default(init: { module_or_path: unknown }): Promise<unknown>;
  Engine: new (config?: string | null) => WasmEngine;
  protocolVersion(): number;
}

export interface Host {
  /** Post a message to the page, transferring the listed buffers. */
  post(msg: Response, transfer: Transferable[]): void;
  /** Read a module's `.wasm` bytes. Default: hand `fetch(url)` to wasm-bindgen (streaming compile). */
  readBytes?(url: URL): Promise<ArrayBuffer | Uint8Array>;
  /** Import a module's JS glue. Default: dynamic `import()`. */
  importModule?(url: string): Promise<unknown>;
}

/** Codes after which a larger module may still succeed. */
const TRY_LARGER = new Set(['E-NO-ROUTE', 'E-TOOL-UNKNOWN']);

function isOxiError(e: unknown): e is OxiErrorInfo {
  return typeof e === 'object' && e !== null && 'code' in e && 'exit_code' in e;
}

function toError(e: unknown): OxiErrorInfo {
  if (isOxiError(e)) return e;
  const message = e instanceof Error ? e.message : String(e);
  return oxiError('E-INTERNAL', message, 1, 'this is a bug in Oxibench or the worker');
}

/** Copy a Uint8Array's bytes into a buffer that can be transferred whole. */
function ownBuffer(a: Uint8Array): ArrayBuffer {
  if (a.byteOffset === 0 && a.byteLength === a.buffer.byteLength && a.buffer instanceof ArrayBuffer) {
    return a.buffer;
  }
  return a.slice().buffer as ArrayBuffer;
}

function safeName(name: string): string {
  const s = name.replace(/[/\\]/g, '_');
  return s === '' || s === '.' || s === '..' ? 'output' : s;
}

/** Write one output into the Origin Private File System. Returns its path there. */
async function writeOpfs(dirPath: string, name: string, data: Uint8Array): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const storage = (globalThis as any).navigator?.storage;
  if (!storage?.getDirectory) {
    throw oxiError('E-WASM-OPFS', 'the Origin Private File System is not available here', 2, "use outputs: 'memory'");
  }
  let dir = await storage.getDirectory();
  const parts = dirPath.split('/').filter((p) => p !== '' && p !== '.' && p !== '..');
  for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
  const file = safeName(name);
  const handle = await dir.getFileHandle(file, { create: true });
  if (typeof handle.createSyncAccessHandle === 'function') {
    // Workers only: synchronous, no extra copy.
    const access = await handle.createSyncAccessHandle();
    try {
      access.truncate(0);
      access.write(data, { at: 0 });
      access.flush();
    } finally {
      access.close();
    }
  } else {
    const w = await handle.createWritable();
    await w.write(data);
    await w.close();
  }
  return [...parts, file].join('/');
}

interface Loaded {
  module: ManifestModule;
  engine: WasmEngine;
}

/** Create the request handler. Requests are processed in order; `cancel` jumps the queue. */
export function createHandler(host: Host): (req: Request) => void {
  let baseUrl: URL | null = null;
  let config: Record<string, unknown> = {};
  let manifest: Manifest | null = null;
  const loaded = new Map<string, Promise<Loaded>>();
  // Bumped when a module traps, so the next import gets a fresh instance.
  const generation = new Map<string, number>();
  const cancelled = new Set<number>();
  const queued = new Set<number>();
  const started = new Set<number>();
  let queue: Promise<void> = Promise.resolve();

  const post = (msg: Response, transfer: Transferable[] = []) => host.post(msg, transfer);

  async function readManifest(url: URL): Promise<Manifest> {
    const bytes = host.readBytes ? await host.readBytes(url) : await (await fetch(url)).arrayBuffer();
    const m = JSON.parse(new TextDecoder().decode(bytes)) as Manifest;
    if (m.protocol_version !== PROTOCOL_VERSION) {
      throw oxiError('E-WASM-PROTOCOL', `manifest speaks protocol ${m.protocol_version}, the worker ${PROTOCOL_VERSION}`, 2);
    }
    return m;
  }

  function moduleOf(name: string): ManifestModule {
    const m = manifest?.modules.find((x) => x.name === name);
    if (!m) throw oxiError('E-WASM-MODULE', `no module named \`${name}\` in this build`, 3, 'see manifest.json');
    return m;
  }

  async function instantiate(module: ManifestModule): Promise<Loaded> {
    if (!baseUrl) throw oxiError('E-WASM-INIT', 'the worker is not initialised', 2, 'send `init` first');
    const gen = generation.get(module.name) ?? 0;
    const jsUrl = new URL(module.js, baseUrl);
    if (gen > 0) jsUrl.searchParams.set('instance', String(gen));
    const glue = (await (host.importModule ? host.importModule(jsUrl.href) : import(/* @vite-ignore */ jsUrl.href))) as WasmGlue;
    const wasmUrl = new URL(module.wasm, baseUrl);
    await glue.default({ module_or_path: host.readBytes ? await host.readBytes(wasmUrl) : fetch(wasmUrl) });
    if (glue.protocolVersion() !== PROTOCOL_VERSION) {
      throw oxiError('E-WASM-PROTOCOL', `module ${module.name} speaks protocol ${glue.protocolVersion()}`, 2);
    }
    return { module, engine: new glue.Engine(JSON.stringify(config)) };
  }

  function load(name: string): Promise<Loaded> {
    let p = loaded.get(name);
    if (!p) {
      p = instantiate(moduleOf(name));
      p.catch(() => loaded.delete(name));
      loaded.set(name, p);
    }
    return p;
  }

  /** Call into a module. A trap (a Rust panic aborts) poisons the instance: drop it. */
  function call<T>(l: Loaded, f: (e: WasmEngine) => T): T {
    try {
      return f(l.engine);
    } catch (e) {
      if (isOxiError(e)) throw e;
      loaded.delete(l.module.name);
      generation.set(l.module.name, (generation.get(l.module.name) ?? 0) + 1);
      const what = e instanceof Error ? e.message : String(e);
      throw oxiError(
        'E-INTERNAL',
        `the ${l.module.name} module crashed (${what}); it is reloaded on next use`,
        1,
        'this is a bug in Oxibench; the browser console has the panic message',
      );
    }
  }

  function wasmInputs(files: FileInput[]) {
    return files.map((f) => ({ name: f.name, data: new Uint8Array(f.data) }));
  }

  /**
   * The smallest module whose plan for the job succeeds. A plan that fails
   * for want of a route or tool moves on to a larger module; any other plan
   * error (an undetectable input, bad options) is the same in every module, so
   * it is returned with the module and `run` reports it per input, as the
   * engine does. When no module plans the job, the largest one is returned.
   */
  async function choose(
    jobJson: string,
    job: Parameters<typeof needsOf>[1],
    inputs: { name?: string; data: Uint8Array }[],
    forced?: string,
  ): Promise<{ loaded: Loaded; lines: string[] | null; error: unknown }> {
    if (!manifest) throw oxiError('E-WASM-INIT', 'the worker is not initialised', 2, 'send `init` first');
    if (forced) return { loaded: await load(forced), lines: null, error: null };
    const list = candidates(manifest, needsOf(manifest, job, inputs.map((i) => i.name)));
    let last: { loaded: Loaded; lines: string[] | null; error: unknown } | null = null;
    for (const m of list) {
      const l = await load(m.name);
      try {
        return { loaded: l, lines: call(l, (e) => e.explain(jobJson, inputs)), error: null };
      } catch (e) {
        last = { loaded: l, lines: null, error: e };
        if (!(isOxiError(e) && TRY_LARGER.has(e.code))) return last;
      }
    }
    if (!last) throw oxiError('E-WASM-MODULE', 'this build has no modules', 3, 'see manifest.json');
    return last;
  }

  async function handle(req: Request): Promise<void> {
    switch (req.type) {
      case 'init': {
        baseUrl = new URL(req.base_url.endsWith('/') ? req.base_url : req.base_url + '/');
        config = req.config ?? {};
        manifest = await readManifest(new URL('manifest.json', baseUrl));
        loaded.clear();
        if (req.preload) await load(req.preload);
        post({
          type: 'result',
          request: 'init',
          id: req.id,
          protocol_version: PROTOCOL_VERSION,
          result: {
            modules: manifest.modules.map((m) => m.name),
            cross_origin_isolated: Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated),
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            opfs: typeof (globalThis as any).navigator?.storage?.getDirectory === 'function',
          },
        });
        return;
      }
      case 'probe': {
        if (!manifest) throw oxiError('E-WASM-INIT', 'the worker is not initialised', 2, 'send `init` first');
        const f = formatOfName(manifest, req.file.name);
        const name = req.module ?? (f ? candidates(manifest, { tools: [], reads: [f], writes: [] })[0]?.name : undefined) ?? 'core';
        const l = await load(name);
        const report = call(l, (e) => e.probe(new Uint8Array(req.file.data), req.file.name ?? null));
        post(
          {
            type: 'result',
            request: 'probe',
            id: req.id,
            protocol_version: PROTOCOL_VERSION,
            result: { report: report as never, module: name, data: req.file.data },
          },
          [req.file.data],
        );
        return;
      }
      case 'tools': {
        const name = req.module ?? 'core';
        const l = await load(name);
        const tools = call(l, (e) => e.tools()) as never;
        post({ type: 'result', request: 'tools', id: req.id, protocol_version: PROTOCOL_VERSION, result: { module: name, tools } });
        return;
      }
      case 'explain': {
        const inputs = wasmInputs(req.files);
        const jobJson = JSON.stringify(req.job);
        const { loaded: l, lines, error } = await choose(jobJson, req.job, inputs);
        if (error) throw error;
        post({
          type: 'result',
          request: 'explain',
          id: req.id,
          protocol_version: PROTOCOL_VERSION,
          result: { module: l.module.name, lines: lines ?? [] },
        });
        return;
      }
      case 'run': {
        const isCancelled = () => cancelled.has(req.id) || (req.cancel_flag !== undefined && Atomics.load(req.cancel_flag, 0) !== 0);
        if (isCancelled()) throw oxiError('E-CANCELLED', 'the run was cancelled', 130);
        started.add(req.id);
        const inputs = wasmInputs(req.files);
        const jobJson = JSON.stringify(req.job);
        const { loaded: l } = await choose(jobJson, req.job, inputs, req.module);
        if (isCancelled()) throw oxiError('E-CANCELLED', 'the run was cancelled', 130);
        const onEvent = (event: EngineEvent) =>
          post({ type: 'event', id: req.id, protocol_version: PROTOCOL_VERSION, event });
        const r = call(l, (e) => e.run(jobJson, inputs, onEvent, req.cancel_flag ?? null));
        const sink: OutputSink = req.outputs ?? 'memory';
        const outputs: OutputFile[] = [];
        const transfer: ArrayBuffer[] = [];
        for (const o of r.outputs) {
          const base = { name: o.name, input: o.input, format: o.format, size: o.size };
          if (sink === 'memory') {
            const data = ownBuffer(o.data);
            transfer.push(data);
            outputs.push({ ...base, data });
          } else {
            outputs.push({ ...base, opfs_path: await writeOpfs(sink.opfs, o.name, o.data) });
          }
        }
        post(
          {
            type: 'result',
            request: 'run',
            id: req.id,
            protocol_version: PROTOCOL_VERSION,
            result: { module: l.module.name, summary: r.summary, exit_code: r.exit_code, outputs },
          },
          transfer,
        );
        return;
      }
      case 'cancel': {
        const dropped = queued.has(req.target) && !started.has(req.target);
        if (dropped) cancelled.add(req.target);
        post({ type: 'result', request: 'cancel', id: req.id, protocol_version: PROTOCOL_VERSION, result: { dropped } });
        return;
      }
    }
  }

  function fail(req: Request, e: unknown) {
    post({ type: 'error', request: req.type, id: req.id, protocol_version: PROTOCOL_VERSION, error: toError(e) });
  }

  return (req: Request) => {
    if (req.protocol_version !== PROTOCOL_VERSION) {
      fail(req, oxiError('E-WASM-PROTOCOL', `request speaks protocol ${req.protocol_version}, the worker ${PROTOCOL_VERSION}`, 2));
      return;
    }
    if (req.type === 'cancel') {
      handle(req).catch((e) => fail(req, e));
      return;
    }
    if (req.type === 'run') queued.add(req.id);
    queue = queue.then(() =>
      handle(req)
        .catch((e) => fail(req, e))
        .finally(() => {
          if (req.type === 'run') {
            queued.delete(req.id);
            started.delete(req.id);
            cancelled.delete(req.id);
          }
        }),
    );
  };
}
