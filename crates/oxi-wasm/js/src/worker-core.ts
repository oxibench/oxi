/**
 * The worker side of the protocol, independent of the host: `worker.ts` wires
 * it to a Web Worker's `self`; the Node tests wire it to `worker_threads`.
 */
import {
  PROTOCOL_VERSION,
  oxiError,
  type EngineEvent,
  type FileInput,
  type InstallModelResult,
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
  /** Absent in modules built before fonts were split out. */
  installFonts?(pack: Uint8Array): void;
  fontsInstalled?(): boolean;
  /** Only meaningful in modules with ML tools (`ManifestModule.ml`). */
  installModel?(path: string, bytes: Uint8Array): unknown;
  removeModel?(path: string): boolean;
  modelsInstalled?(): string[];
}

export interface Host {
  /** Post a message to the page, transferring the listed buffers. */
  post(msg: Response, transfer: Transferable[]): void;
  /** Read a module's `.wasm` bytes. Default: hand `fetch(url)` to wasm-bindgen (streaming compile). */
  readBytes?(url: URL): Promise<ArrayBuffer | Uint8Array>;
  /** Import a module's JS glue. Default: dynamic `import()`. */
  importModule?(url: string): Promise<unknown>;
}

/** Thrown by a module asked to render text before its fonts are installed. */
const FONTS_MISSING = 'E-RENDER-FONTS-MISSING';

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

/** The store key Rust uses: `.` and empty segments dropped. Path rules are checked in Rust. */
function modelKey(path: string): string {
  return path
    .split('/')
    .filter((p) => p !== '' && p !== '.')
    .join('/');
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
  glue: WasmGlue;
  engine: WasmEngine;
}

/** Create the request handler. Requests are processed in order; `cancel` jumps the queue. */
export function createHandler(host: Host): (req: Request) => void {
  let baseUrl: URL | null = null;
  let config: Record<string, unknown> = {};
  let manifest: Manifest | null = null;
  const loaded = new Map<string, Promise<Loaded>>();
  // Compiled modules, kept so a fresh instance (after a trap, or to install
  // fonts) costs an instantiation, not a download and compile.
  const compiled = new Map<string, Promise<WebAssembly.Module>>();
  // The font pack: fetched once, on the first job that needs fonts.
  let fontPack: Promise<Uint8Array> | null = null;
  let fontBytes: Uint8Array | null = null;
  // Installed model files by normalised path. The worker keeps them, so every
  // instance of a module with ML tools gets them: modules load lazily and are
  // recreated after a trap or to install fonts.
  const models = new Map<string, Uint8Array>();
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

  async function readUrl(url: URL): Promise<ArrayBuffer | Uint8Array> {
    if (host.readBytes) return host.readBytes(url);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url.pathname}: HTTP ${res.status}`);
    return res.arrayBuffer();
  }

  function compile(module: ManifestModule, base: URL): Promise<WebAssembly.Module> {
    let p = compiled.get(module.name);
    if (!p) {
      const url = new URL(module.wasm, base);
      p = (async () => {
        if (!host.readBytes && typeof WebAssembly.compileStreaming === 'function') {
          try {
            return await WebAssembly.compileStreaming(fetch(url));
          } catch {
            // Served without `application/wasm`: compile from the bytes.
          }
        }
        return WebAssembly.compile((await readUrl(url)) as BufferSource);
      })();
      p.catch(() => compiled.delete(module.name));
      compiled.set(module.name, p);
    }
    return p;
  }

  /** Whether `module` was built without fonts but has code that needs them. */
  const needsFontPack = (module: ManifestModule) => Boolean(module.fonts?.external && module.fonts?.used);

  async function instantiate(module: ManifestModule): Promise<Loaded> {
    if (!baseUrl) throw oxiError('E-WASM-INIT', 'the worker is not initialised', 2, 'send `init` first');
    const gen = generation.get(module.name) ?? 0;
    const jsUrl = new URL(module.js, baseUrl);
    if (gen > 0) jsUrl.searchParams.set('instance', String(gen));
    const glue = (await (host.importModule ? host.importModule(jsUrl.href) : import(/* @vite-ignore */ jsUrl.href))) as WasmGlue;
    await glue.default({ module_or_path: await compile(module, baseUrl) });
    if (glue.protocolVersion() !== PROTOCOL_VERSION) {
      throw oxiError('E-WASM-PROTOCOL', `module ${module.name} speaks protocol ${glue.protocolVersion()}`, 2);
    }
    // Once the worker has the font pack, every new instance that may need it
    // gets it before its first job (modules without font code ignore it).
    if (fontBytes && glue.installFonts && !glue.fontsInstalled?.()) {
      try {
        glue.installFonts?.(fontBytes);
      } catch (e) {
        // Bytes that are not a pack: forget them so the next try downloads again.
        fontPack = null;
        fontBytes = null;
        throw e;
      }
    }
    if (module.ml && glue.installModel) {
      for (const [path, bytes] of models) glue.installModel(path, bytes);
    }
    return { module, glue, engine: new glue.Engine(JSON.stringify(config)) };
  }

  /** Module instances already loaded (or loading) that have ML tools. */
  async function loadedMl(): Promise<Loaded[]> {
    const out: Loaded[] = [];
    for (const p of [...loaded.values()]) {
      try {
        const l = await p;
        if (l.module.ml && l.glue.installModel) out.push(l);
      } catch {
        // A module that failed to load has nothing installed.
      }
    }
    return out;
  }

  /** The module to check a model in: a loaded ML module, else the smallest one. */
  async function mlModule(): Promise<Loaded> {
    const [first] = await loadedMl();
    if (first) return first;
    const m = [...(manifest?.modules ?? [])].filter((x) => x.ml).sort((a, b) => a.gzip_bytes - b.gzip_bytes)[0];
    if (!m) {
      throw oxiError('E-WASM-NO-ML', 'this build has no module with ML tools', 3, 'build the `ml` module: node scripts/build.mjs --modules ml');
    }
    return load(m.name);
  }

  /** The font pack's bytes, fetched on first call (and again only after a failure). */
  function fonts(): Promise<Uint8Array> {
    if (!fontPack) {
      const info = manifest?.fonts;
      const base = baseUrl;
      if (!info || !base) {
        return Promise.reject(
          oxiError(FONTS_MISSING, 'the job needs fonts and this build has no font pack', 1, 'rebuild with scripts/build.mjs'),
        );
      }
      fontPack = (async () => {
        let bytes: Uint8Array;
        try {
          bytes = new Uint8Array(await readUrl(new URL(info.file, base)));
        } catch (e) {
          throw oxiError(
            'E-WASM-FONTS',
            `could not download the font pack (${e instanceof Error ? e.message : String(e)})`,
            1,
            'check the connection and that dist/fonts/ is served next to manifest.json',
          );
        }
        if (bytes.byteLength !== info.bytes) {
          throw oxiError(
            'E-RENDER-FONTS-CORRUPT',
            `the font pack has ${bytes.byteLength} bytes, the manifest says ${info.bytes}`,
            4,
            'the font pack and manifest.json come from different builds; deploy them together',
          );
        }
        return bytes;
      })();
      fontPack.catch(() => {
        fontPack = null;
      });
    }
    return fontPack;
  }

  /** A fresh instance of `name` with the font pack installed. */
  async function reloadWithFonts(name: string): Promise<Loaded> {
    const bytes = await fonts();
    fontBytes = bytes;
    // A new instance, not the old one: code that looked for fonts while they
    // were missing may have cached that answer.
    const old = loaded.get(name);
    loaded.delete(name);
    generation.set(name, (generation.get(name) ?? 0) + 1);
    old?.then((l) => l.engine.free()).catch(() => {});
    return load(name);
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
   * engine does. When no module plans the job, the last one tried is returned.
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
        compiled.clear();
        fontPack = null;
        fontBytes = null;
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
        let { loaded: l } = await choose(jobJson, req.job, inputs, req.module);
        if (isCancelled()) throw oxiError('E-CANCELLED', 'the run was cancelled', 130);
        const onEvent = (event: EngineEvent) =>
          post({ type: 'event', id: req.id, protocol_version: PROTOCOL_VERSION, event });
        // A module without its fonts may find out mid-run that it needs them:
        // hold its events until the run ends, so a run that is repeated with
        // fonts does not show the page a false start.
        const held: EngineEvent[] | null =
          needsFontPack(l.module) && !l.glue.fontsInstalled?.() ? [] : null;
        const release = () => held?.splice(0).forEach(onEvent);
        let r: ReturnType<WasmEngine['run']>;
        try {
          r = call(l, (e) => e.run(jobJson, inputs, held ? (ev) => held.push(ev) : onEvent, req.cancel_flag ?? null));
          release();
        } catch (e) {
          if (!(isOxiError(e) && e.code === FONTS_MISSING)) {
            release();
            throw e;
          }
          held?.splice(0);
          l = await reloadWithFonts(l.module.name);
          if (isCancelled()) throw oxiError('E-CANCELLED', 'the run was cancelled', 130);
          r = call(l, (en) => en.run(jobJson, inputs, onEvent, req.cancel_flag ?? null));
        }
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
      case 'install-model': {
        if (!manifest) throw oxiError('E-WASM-INIT', 'the worker is not initialised', 2, 'send `init` first');
        const bytes = new Uint8Array(req.data);
        const l = await mlModule();
        // Rust checks the path and the manifest hash; an error leaves nothing installed.
        const info = l.glue.installModel?.(req.path, bytes) as Omit<InstallModelResult, 'module'>;
        models.set(info.path, bytes);
        for (const other of await loadedMl()) {
          if (other !== l) other.glue.installModel?.(info.path, bytes);
        }
        post({
          type: 'result',
          request: 'install-model',
          id: req.id,
          protocol_version: PROTOCOL_VERSION,
          result: { ...info, module: l.module.name },
        });
        return;
      }
      case 'remove-model': {
        const key = modelKey(req.path);
        const removed = models.delete(key);
        for (const l of await loadedMl()) l.glue.removeModel?.(key);
        post({ type: 'result', request: 'remove-model', id: req.id, protocol_version: PROTOCOL_VERSION, result: { removed } });
        return;
      }
      case 'models': {
        const list = [...models].map(([path, b]) => ({ path, bytes: b.byteLength })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
        post({ type: 'result', request: 'models', id: req.id, protocol_version: PROTOCOL_VERSION, result: { models: list } });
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
