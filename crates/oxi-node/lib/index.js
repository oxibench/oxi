'use strict';

const native = require('../load');

const HANDLE = Symbol('handle');
const MAX_INPUT = Symbol('maxInput');
const LAUNCH = Symbol('launch');
const FACADE = Symbol('facade');
const TOOL_IDS = Symbol('toolIds');

// Library default from oxi_core::Limits. `2 << 30` is wrong in JS (bitwise ops are signed).
const DEFAULT_MAX_INPUT = 2 * 1024 * 1024 * 1024;

const LIMIT_KEYS = {
  maxInputBytes: 'max_input_bytes',
  maxPixels: 'max_pixels',
  maxPages: 'max_pages',
  maxRatio: 'max_ratio',
  maxDecompressedBytes: 'max_decompressed_bytes',
  maxDepth: 'max_depth',
  maxEntries: 'max_entries',
  timeoutMs: 'timeout_ms',
};

const RUN_OPTS = new Set([
  'format',
  'overwrite',
  'dryRun',
  'dry_run',
  'inPlace',
  'in_place',
  'password',
  'stripMetadata',
  'strip_metadata',
  'convertOpts',
  'convert_opts',
  'via',
  'timeout',
  'timeoutMs',
  'timeout_ms',
  'allowExperimental',
  'allow_experimental',
  'onEvent',
  'signal',
  'name',
]);

class OxiError extends Error {
  constructor(fields = {}) {
    super(fields.message || fields.code || 'oxi error');
    this.name = 'OxiError';
    this.code = fields.code || 'E-INTERNAL';
    this.hint = fields.hint ?? undefined;
    this.exitCode = fields.exitCode ?? fields.exit_code ?? 1;
    this.location = fields.location ?? undefined;
    if (Error.captureStackTrace) Error.captureStackTrace(this, OxiError);
  }
}

function usage(code, message) {
  const exitCode = code === 'E-CANCELLED' ? 130 : code.startsWith('E-LIMIT-') ? 5 : 2;
  return new OxiError({ code, message, exitCode });
}

function asOxiError(err) {
  if (err instanceof OxiError) return err;
  const raw = err && typeof err.message === 'string' ? err.message : String(err);
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1));
      if (parsed && typeof parsed.code === 'string' && parsed.code.startsWith('E-')) {
        return new OxiError(parsed);
      }
    } catch {
      // The native message was not an Oxibench payload.
    }
  }
  return new OxiError({ code: 'E-INTERNAL', message: raw, exitCode: 1 });
}

function failureToError(failure) {
  return new OxiError({
    code: failure.code,
    message: failure.message,
    hint: failure.hint,
    exitCode: failure.exit_code,
    location: failure.location,
  });
}

function isBytes(value) {
  return Buffer.isBuffer(value) || value instanceof Uint8Array;
}

function isStream(value) {
  return Boolean(
    value &&
      typeof value === 'object' &&
      !Buffer.isBuffer(value) &&
      typeof value.read === 'function' &&
      typeof value.pipe === 'function',
  );
}

function isOutput(value) {
  if (typeof value === 'string') return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (isBytes(value) || isStream(value)) return false;
  return (
    typeof value.type === 'string' ||
    typeof value.path === 'string' ||
    typeof value.template === 'string'
  );
}

function checkOpts(opts) {
  if (opts == null) return {};
  if (typeof opts !== 'object' || Array.isArray(opts)) {
    throw usage('E-USAGE', 'options must be an object');
  }
  for (const key of Object.keys(opts)) {
    if (!RUN_OPTS.has(key)) throw usage('E-USAGE', `unknown option \`${key}\``);
  }
  return opts;
}

function mapLimits(limits) {
  if (limits == null || typeof limits !== 'object' || Array.isArray(limits)) return limits;
  const mapped = {};
  for (const [key, value] of Object.entries(limits)) {
    mapped[LIMIT_KEYS[key] || key] = value;
  }
  return mapped;
}

function configToJson(options) {
  const body = {};
  for (const [key, value] of Object.entries(options)) {
    if (key === 'limits') body.limits = mapLimits(value);
    else if (key === 'jobs') body.jobs = value;
    else if (key === 'memLimit' || key === 'mem_limit') body.mem_limit = value;
    else if (key === 'tempDir' || key === 'temp_dir') body.temp_dir = value;
    else if (key === 'fontDirs' || key === 'font_dirs') body.font_dirs = value;
    else if (key === 'deterministic') body.deterministic = value;
    else body[key] = value;
  }
  return JSON.stringify(body);
}

function readMaxInput(options) {
  const limits = options.limits;
  if (!limits || typeof limits !== 'object') return DEFAULT_MAX_INPUT;
  const value = limits.maxInputBytes ?? limits.max_input_bytes;
  return typeof value === 'number' ? value : DEFAULT_MAX_INPUT;
}

function bytesEntry(name) {
  const entry = { type: 'bytes', data: '' };
  if (typeof name === 'string' && name.length > 0) entry.name = name;
  return entry;
}

function memoryInput(buffer, name) {
  return { json: bytesEntry(name), buffer };
}

async function readStream(stream, limit, signal) {
  if (signal && signal.aborted) {
    throw new OxiError({
      code: 'E-CANCELLED',
      message: 'the run was cancelled',
      exitCode: 130,
    });
  }
  const chunks = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      if (signal && signal.aborted) {
        throw new OxiError({
          code: 'E-CANCELLED',
          message: 'the run was cancelled',
          exitCode: 130,
        });
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > limit) {
        if (typeof stream.destroy === 'function') stream.destroy();
        throw new OxiError({
          code: 'E-LIMIT-INPUT',
          message: `input is ${total} bytes; the limit is ${limit}`,
          hint: 'raise the limit with the matching --limit-* flag or Limits field',
          exitCode: 5,
        });
      }
      chunks.push(buf);
    }
  } catch (err) {
    if (err instanceof OxiError) throw err;
    throw new OxiError({
      code: 'E-IO',
      message: err && err.message ? err.message : 'the input stream failed',
      exitCode: 1,
    });
  }
  return Buffer.concat(chunks);
}

function collectOne(item, limit, signal, fallbackName) {
  if (typeof item === 'string') {
    if (item.length === 0) throw usage('E-USAGE', 'an input path is empty');
    return Promise.resolve({ json: item });
  }
  if (isBytes(item)) return Promise.resolve(memoryInput(Buffer.from(item), fallbackName));
  if (isStream(item)) {
    return readStream(item, limit, signal).then((buf) => memoryInput(buf, fallbackName));
  }
  if (item && typeof item === 'object') {
    if (typeof item.path === 'string') {
      return Promise.resolve({ json: { type: 'path', path: item.path } });
    }
    const name = item.name || fallbackName;
    if (item.stream || isStream(item.data)) {
      return readStream(item.stream || item.data, limit, signal).then((buf) =>
        memoryInput(buf, name),
      );
    }
    if (item.data != null || item.bytes != null) {
      const data = item.data != null ? item.data : item.bytes;
      if (!isBytes(data)) {
        throw usage('E-USAGE', 'input data must be a Buffer, Uint8Array, or stream');
      }
      return Promise.resolve(memoryInput(Buffer.from(data), name));
    }
  }
  throw usage(
    'E-USAGE',
    'an input must be a path, Buffer, Uint8Array, stream, or { path | data | stream, name? }',
  );
}

function collectInputs(inputs, limit, signal, fallbackName) {
  const list = Array.isArray(inputs) ? inputs : [inputs];
  if (list.length === 0) return Promise.reject(usage('E-INPUT-NONE', 'the job has no inputs'));
  const soleName = list.length === 1 ? fallbackName : undefined;
  const jsonInputs = [];
  const buffers = [];
  let chain = Promise.resolve();
  for (const item of list) {
    chain = chain.then(() =>
      collectOne(item, limit, signal, soleName).then((collected) => {
        jsonInputs.push(collected.json);
        if (collected.buffer) buffers.push(collected.buffer);
      }),
    );
  }
  return chain.then(() => ({ jsonInputs, buffers }));
}

// `timeout`, `timeoutMs` and `timeout_ms` are one option, in milliseconds.
function pickTimeout(opts) {
  const given = [opts.timeout, opts.timeoutMs, opts.timeout_ms].filter((value) => value != null);
  if (given.length === 0) return undefined;
  if (given.some((value) => value !== given[0])) {
    throw usage('E-USAGE', 'timeout and timeoutMs disagree; pass one of them (both are milliseconds)');
  }
  return given[0];
}

function buildJob(jsonInputs, steps, output, opts) {
  const job = { inputs: jsonInputs };
  job.pipeline = steps.length
    ? { version: 1, steps: steps.map((step) => ({ tool: step.tool, opts: step.opts })) }
    : '';
  if (output !== undefined && output !== null) job.output = output;
  if (opts.format != null) job.format = opts.format;
  if (opts.overwrite) job.overwrite = true;
  if (opts.dryRun || opts.dry_run) job.dry_run = true;
  if (opts.inPlace || opts.in_place) job.in_place = true;
  if (opts.password != null) job.password = opts.password;
  if (opts.stripMetadata || opts.strip_metadata) job.strip_metadata = true;
  const convertOpts = opts.convertOpts || opts.convert_opts;
  if (convertOpts && Object.keys(convertOpts).length > 0) job.convert_opts = convertOpts;
  if (opts.via != null) job.via = opts.via;
  const timeout = pickTimeout(opts);
  if (timeout != null) job.timeout = timeout;
  if (opts.allowExperimental != null || opts.allow_experimental != null) {
    job.allow_experimental =
      opts.allowExperimental != null ? opts.allowExperimental : opts.allow_experimental;
  }
  return job;
}

function bindSignal(signal) {
  const handle = new native.CancelHandle();
  if (signal && typeof signal.addEventListener === 'function') {
    const stop = () => handle.cancel();
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  }
  return handle;
}

function makeCallback(onEvent, push) {
  return (err, value) => {
    if (err || typeof value !== 'string') return;
    let event;
    try {
      event = JSON.parse(value);
    } catch {
      return;
    }
    if (typeof onEvent === 'function') {
      try {
        onEvent(event);
      } catch {
        // A listener must not take down the run.
      }
    }
    push(event);
  };
}

function finalize(raw, asStream) {
  let summary;
  try {
    summary = JSON.parse(raw.summaryJson);
  } catch (err) {
    throw new OxiError({
      code: 'E-INTERNAL',
      message: `the engine returned a summary that is not JSON: ${err.message}`,
      exitCode: 1,
    });
  }
  const byIndex = new Map();
  const indexes = raw.bufferIndex || [];
  const blobs = raw.buffers || [];
  for (let i = 0; i < indexes.length; i += 1) byIndex.set(indexes[i], blobs[i]);
  const outputs = (summary.outputs || []).map((output, index) => {
    const data = byIndex.get(index);
    return data == null ? output : { ...output, data };
  });
  const buffers = [];
  for (const output of outputs) {
    if (output.data != null) buffers.push(output.data);
  }
  const failures = (summary.failures || []).map((failure) => ({
    input: failure.input,
    code: failure.code,
    message: failure.message,
    hint: failure.hint,
    location: failure.location,
    exitCode: failure.exit_code,
  }));
  const result = {
    ok: failures.length === 0,
    exitCode: raw.exitCode,
    elapsedMs: summary.elapsed_ms ?? 0,
    inputs: summary.inputs ?? 0,
    outputs,
    buffers,
    inspect: summary.inspect || [],
    failures,
    planned: summary.planned || [],
  };
  if (failures.length > 0 && failures.length >= (summary.inputs || 1)) {
    const error = failureToError(summary.failures[0]);
    if (failures.length > 1) {
      error.exitCode = raw.exitCode;
      error.failures = summary.failures.map(failureToError);
    }
    throw error;
  }
  if (asStream) {
    // shortcut: the Readable is the finished buffers, not a live encoder. Upgrade when the engine can stream outputs.
    const { Readable } = require('node:stream');
    const stream = Readable.from(buffers);
    stream.summary = result;
    return stream;
  }
  return result;
}

function instrument(start) {
  const queue = [];
  const waiters = [];
  let ended = false;

  function push(event) {
    const waiter = waiters.shift();
    if (waiter) waiter({ value: event, done: false });
    else queue.push(event);
  }

  function finish() {
    if (ended) return;
    ended = true;
    while (waiters.length > 0) waiters.shift()({ value: undefined, done: true });
  }

  // The native callback is queued separately from the promise. Close the
  // iterator on a timer so the last event (usually `finished`) is delivered first.
  function finishSoon() {
    setTimeout(finish, 0);
  }

  const promise = Promise.resolve()
    .then(() => start(push))
    .then(
      (value) => {
        finishSoon();
        return value;
      },
      (err) => {
        finishSoon();
        throw asOxiError(err);
      },
    );

  // Iterator-only callers never await the promise. This handler keeps that from
  // surfacing as an unhandled rejection; `await` still throws.
  promise.catch(() => {});

  promise[Symbol.asyncIterator] = function iterator() {
    return {
      next() {
        if (queue.length > 0) return Promise.resolve({ value: queue.shift(), done: false });
        if (ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => {
          waiters.push(resolve);
        });
      },
    };
  };
  return promise;
}

function recipeInput(item) {
  if (typeof item === 'string') return item;
  if (isBytes(item)) return { type: 'bytes', data: Buffer.from(item).toString('base64') };
  if (isStream(item)) {
    throw usage('E-USAGE', 'toRecipe() cannot read a stream; pass a Buffer or a path');
  }
  if (item && typeof item === 'object') {
    if (typeof item.path === 'string') return { type: 'path', path: item.path };
    if (item.stream || isStream(item.data)) {
      throw usage('E-USAGE', 'toRecipe() cannot read a stream; pass a Buffer or a path');
    }
    if (item.data != null || item.bytes != null) {
      const data = item.data != null ? item.data : item.bytes;
      const entry = { type: 'bytes', data: Buffer.from(data).toString('base64') };
      if (item.name) entry.name = item.name;
      return entry;
    }
  }
  throw usage('E-USAGE', 'an input must be a path, Buffer, Uint8Array, or { path | data, name? }');
}

class Engine {
  constructor(options = {}) {
    if (options == null || typeof options !== 'object' || Array.isArray(options)) {
      throw usage('E-USAGE', 'Engine options must be an object');
    }
    this[MAX_INPUT] = readMaxInput(options);
    try {
      this[HANDLE] = new native.NativeEngine(configToJson(options));
    } catch (err) {
      throw asOxiError(err);
    }
  }

  [LAUNCH](inputs, output, opts, asStream, steps) {
    return instrument((push) => this.#run(inputs, output, opts, asStream, steps, push));
  }

  #run(inputs, output, opts, asStream, steps, push) {
    const options = checkOpts(opts ?? {});
    return collectInputs(inputs, this[MAX_INPUT], options.signal, options.name).then(
      ({ jsonInputs, buffers }) => {
        const job = buildJob(jsonInputs, steps, output, options);
        const handle = bindSignal(options.signal);
        return native
          .runJob(
            this[HANDLE],
            JSON.stringify(job),
            buffers,
            makeCallback(options.onEvent, push),
            handle,
          )
          .then((raw) => finalize(raw, asStream));
      },
    );
  }

  convert(input, output, opts) {
    let asStream = false;
    let target = output;
    let options = opts;
    if (
      options === undefined &&
      output &&
      typeof output === 'object' &&
      !isOutput(output) &&
      !isStream(output) &&
      !isBytes(output)
    ) {
      options = output;
      target = undefined;
    }
    if (target && typeof target === 'object' && target.type === 'stream') {
      asStream = true;
      target = undefined;
    }
    return this[LAUNCH](input, target, options, asStream, []);
  }

  probe(input, opts) {
    return Promise.resolve().then(() => {
      const options = opts ?? {};
      if (options != null && (typeof options !== 'object' || Array.isArray(options))) {
        throw usage('E-USAGE', 'probe options must be an object');
      }
      for (const key of Object.keys(options)) {
        if (key !== 'name') throw usage('E-USAGE', `unknown option \`${key}\``);
      }
      return collectInputs(input, this[MAX_INPUT], undefined, options.name).then(
        ({ jsonInputs, buffers }) => {
          if (jsonInputs.length !== 1) throw usage('E-USAGE', 'probe takes one input');
          const spec = jsonInputs[0];
          const path = typeof spec === 'string' ? spec : spec.type === 'path' ? spec.path : null;
          const bytes = path == null ? buffers[0] : null;
          const name = spec && spec.name ? spec.name : null;
          return native.probeInput(this[HANDLE], path, bytes, name).then(
            (text) => {
              try {
                return JSON.parse(text);
              } catch (err) {
                throw new OxiError({
                  code: 'E-INTERNAL',
                  message: `the engine returned a probe report that is not JSON: ${err.message}`,
                  exitCode: 1,
                });
              }
            },
            (err) => {
              const wrapped = asOxiError(err);
              if (path && !wrapped.location) {
                throw new OxiError({
                  code: wrapped.code,
                  message: wrapped.message,
                  hint: wrapped.hint,
                  exitCode: wrapped.exitCode,
                  location: { file: path },
                });
              }
              throw wrapped;
            },
          );
        },
      );
    }).then(undefined, (err) => {
      throw asOxiError(err);
    });
  }

  tools() {
    try {
      const parsed = JSON.parse(native.listTools(this[HANDLE]));
      return parsed.tools;
    } catch (err) {
      throw asOxiError(err);
    }
  }

  pipeline(input) {
    return new Pipeline(this, input)[FACADE];
  }

  /** Whether this build registers `id` (codecs included). `apple.*` is macOS-only. */
  hasTool(id) {
    if (!this[TOOL_IDS]) this[TOOL_IDS] = new Set(this.tools().map((tool) => tool.id));
    return this[TOOL_IDS].has(id);
  }

  /**
   * What `convert(input, output, opts)` would do, without writing: detected formats and
   * the planner's route (`<vector>` keeps vectors, `<raster>` rasterizes).
   */
  explain(input, output, opts) {
    let target = output;
    let options = opts;
    if (options === undefined && output && typeof output === 'object' && !isOutput(output)) {
      options = output;
      target = undefined;
    }
    return Promise.resolve()
      .then(() => {
        const checked = checkOpts(options ?? {});
        return collectInputs(input, this[MAX_INPUT], checked.signal, checked.name).then(
          ({ jsonInputs, buffers }) => {
            const job = buildJob(jsonInputs, [], target, checked);
            return native.explainJob(this[HANDLE], JSON.stringify(job), buffers);
          },
        );
      })
      .then(undefined, (err) => {
        throw asOxiError(err);
      });
  }

  run(recipe, opts) {
    return Promise.resolve().then(() => {
      const options = opts ?? {};
      if (typeof options !== 'object' || Array.isArray(options)) {
        throw usage('E-USAGE', 'options must be an object');
      }
      for (const key of Object.keys(options)) {
        if (key !== 'onEvent' && key !== 'signal') {
          throw usage('E-USAGE', `unknown option \`${key}\``);
        }
      }
      let job;
      try {
        job = typeof recipe === 'string' ? recipe : JSON.stringify(recipe);
      } catch (err) {
        throw usage('E-JOB-PARSE', `invalid job: ${err.message}`);
      }
      return instrument((push) => {
        const handle = bindSignal(options.signal);
        return native
          .runJob(this[HANDLE], job, [], makeCallback(options.onEvent, push), handle)
          .then((raw) => finalize(raw, false));
      });
    });
  }
}

function createFacade(pipeline) {
  return new Proxy(pipeline, {
    get(target, prop) {
      if (typeof prop === 'symbol') return target[prop];
      if (prop === 'then' || prop === 'catch' || prop === 'finally') return undefined;
      const value = target[prop];
      if (typeof value === 'function') return value.bind(target);
      return (opts) => target.step(String(prop), opts);
    },
  });
}

class Pipeline {
  #engine;
  #inputs;
  #steps;

  constructor(engine, inputs) {
    this.#engine = engine;
    this.#inputs = Array.isArray(inputs) ? inputs.slice() : [inputs];
    this.#steps = [];
    this[FACADE] = createFacade(this);
  }

  step(tool, opts) {
    if (typeof tool !== 'string' || tool.trim() === '') {
      throw usage('E-USAGE', 'a pipeline step needs a tool name');
    }
    if (opts != null && (typeof opts !== 'object' || Array.isArray(opts))) {
      throw usage('E-USAGE', 'step options must be an object');
    }
    this.#steps.push({ tool, opts: opts == null ? {} : { ...opts } });
    return this[FACADE];
  }

  save(path, opts) {
    if (typeof path !== 'string' || path.length === 0) {
      return Promise.reject(usage('E-USAGE', 'save() needs an output path'));
    }
    return this.#engine[LAUNCH](this.#inputs, path, opts ?? {}, false, this.#steps);
  }

  run(opts) {
    const pending = this.#engine[LAUNCH](this.#inputs, undefined, opts ?? {}, false, this.#steps);
    const mapped = pending.then((result) => result.buffers);
    mapped[Symbol.asyncIterator] = () => pending[Symbol.asyncIterator]();
    mapped.catch(() => {});
    return mapped;
  }

  stream(opts) {
    return this.#engine[LAUNCH](this.#inputs, undefined, opts ?? {}, true, this.#steps);
  }

  toRecipe() {
    return {
      inputs: this.#inputs.map(recipeInput),
      pipeline: this.#steps.length
        ? {
            version: 1,
            steps: this.#steps.map((step) => ({ tool: step.tool, opts: step.opts })),
          }
        : '',
    };
  }

  explain(opts) {
    const options = checkOpts(opts ?? {});
    return collectInputs(this.#inputs, this.#engine[MAX_INPUT], options.signal, options.name)
      .then(({ jsonInputs, buffers }) => {
        const job = buildJob(jsonInputs, this.#steps, undefined, options);
        return native.explainJob(this.#engine[HANDLE], JSON.stringify(job), buffers);
      })
      .then(undefined, (err) => {
        throw asOxiError(err);
      });
  }

  events(opts) {
    const pending = this.#engine[LAUNCH](this.#inputs, undefined, opts ?? {}, false, this.#steps);
    return {
      result: pending,
      [Symbol.asyncIterator]() {
        return pending[Symbol.asyncIterator]();
      },
    };
  }
}

let defaultEngine;

function getDefault() {
  if (!defaultEngine) defaultEngine = new Engine();
  return defaultEngine;
}

function convert(input, output, opts) {
  return getDefault().convert(input, output, opts);
}

function probe(input, opts) {
  return getDefault().probe(input, opts);
}

function tools() {
  return getDefault().tools();
}

function pipeline(input) {
  return getDefault().pipeline(input);
}

function explain(input, output, opts) {
  return getDefault().explain(input, output, opts);
}

function hasTool(id) {
  return getDefault().hasTool(id);
}

module.exports = {
  OxiError,
  Engine,
  convert,
  probe,
  tools,
  pipeline,
  explain,
  hasTool,
};
