// Oxibench browser demo: probe a dropped file, show the formats the planner can
// reach, explain the route, convert in a Web Worker and offer the result as a
// download. Talks only to its own origin; the file never leaves this tab.
import { OxiClient } from './js/index.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
};

// ------------------------------------------------------------ subtle Web Audio cues

const SOUND_KEY = 'oxibench.sound';
let soundEnabled = (() => {
  try {
    return localStorage.getItem(SOUND_KEY) !== 'off';
  } catch {
    return true;
  }
})();
let audioCtx = null;

function playCue(kind) {
  if (!soundEnabled) return;
  try {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return;
    if (!audioCtx || audioCtx.state === 'closed') audioCtx = new Ctor();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const now = audioCtx.currentTime + 0.004;
    const tone = (f0, f1, dur, gainVal, type = 'sine', offset = 0) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(f0, now + offset);
      if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(f1, now + offset + dur);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(gainVal, now + offset + Math.min(0.006, dur / 3));
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.onended = () => {
        try { osc.disconnect(); gain.disconnect(); } catch {}
      };
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.01);
    };
    if (kind === 'click') tone(880, 620, 0.022, 0.025, 'triangle');
    else if (kind === 'drop') tone(220, 118, 0.055, 0.045, 'sine');
    else if (kind === 'success') {
      tone(523.25, 523.25, 0.09, 0.035, 'sine', 0);
      tone(783.99, 783.99, 0.14, 0.04, 'sine', 0.065);
    } else if (kind === 'save') tone(660, 990, 0.07, 0.035, 'sine');
    else if (kind === 'error') tone(190, 135, 0.095, 0.04, 'triangle');
  } catch {
    /* ignore audio errors in restricted / headless browsers */
  }
}

// ------------------------------------------------------------ formats

/** Format id → brand family class (oxi-core's Family; data and text use docs). */
const FAMILY = {};
const families = {
  pdf: ['pdf'],
  image: ['avif', 'bmp', 'gif', 'heic', 'ico', 'jpeg', 'png', 'qoi', 'svg', 'tiff', 'webp'],
  slides: ['odp', 'pptx'],
  sheets: ['csv', 'ods', 'parquet', 'tsv', 'xlsx'],
  archive: ['7z', 'bz2', 'gz', 'rar', 'tar', 'tbz2', 'tgz', 'txz', 'tzst', 'xz', 'zip', 'zstd'],
  security: ['age'],
  media: ['aac', 'flac', 'm4a', 'mp3', 'ogg', 'opus', 'wav', 'mkv', 'mov', 'mp4', 'webm'],
};
for (const [fam, ids] of Object.entries(families)) for (const id of ids) FAMILY[id] = fam;

/** Short labels where the id is long or unclear; everything else is upper-cased. */
const CODE = { markdown: 'MD', typst: 'TYP', jpeg: 'JPG', ndjson: 'NDJSON', woff2: 'WOFF2', parquet: 'PARQUET' };

const badgeCode = (f) => CODE[f] ?? (f || 'bin').toUpperCase();

function badge(format) {
  return el('span', { className: `ob-badge fmt-${FAMILY[format] ?? 'docs'}`, textContent: badgeCode(format), title: format });
}

/** Security flags from the probe report, in words a person can act on. */
const FLAGS = {
  javascript: ['JavaScript', 'danger', 'Contains scripts. Oxibench never runs them.'],
  macros: ['Macros', 'danger', 'Contains macros. Oxibench never runs them.'],
  'external-refs': ['External references', 'warn', 'Links to remote resources. They are not fetched.'],
  'zip-bomb-ratio': ['Suspicious compression', 'danger', 'Expands far more than normal; extraction is capped.'],
  'path-traversal': ['Path traversal', 'danger', 'Entries try to escape their folder.'],
  'gps-location': ['GPS location', 'warn', 'Carries a location. Strip metadata before sharing.'],
  'ext-mismatch': ['Extension mismatch', 'warn', 'The name does not match the content.'],
  encrypted: ['Encrypted', 'info', 'Needs a password to read.'],
  'embedded-files': ['Embedded files', 'warn', 'Carries attachments.'],
};

const KB = 1024;
function bytes(n) {
  if (!Number.isFinite(n)) return '?';
  if (n < KB) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / KB;
  let i = 0;
  while (v >= KB && i < units.length - 1) {
    v /= KB;
    i += 1;
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

function delta(before, after) {
  if (!before) return null;
  const pct = ((after - before) / before) * 100;
  const sign = pct > 0 ? '+' : pct < 0 ? '−' : '±';
  const text = `${sign}${Math.abs(pct) < 10 ? Math.abs(pct).toFixed(1) : Math.abs(pct).toFixed(0)}%`;
  return el('span', { className: `delta ${pct < 0 ? 'delta--down' : 'delta--up'}`, textContent: text });
}

// ------------------------------------------------------------ page state

let client = null;
let manifest = { modules: [] };
let file = null; // { name, size, format, data: ArrayBuffer } owned by the page
let target = null;
let running = null;
let explainSeq = 0;
let objectUrls = [];

function status(text) {
  $('status').textContent = text;
}

function clearBanners() {
  $('banners').replaceChildren();
}

/** A banner for an error, a warning or a note: code, message and hint. */
function banner(kind, code, message, hint) {
  const b = el(
    'div',
    { className: `banner banner--${kind}`, role: kind === 'danger' ? 'alert' : 'status' },
    el('span', { className: 'code', textContent: code }),
    el('span', { className: 'msg', textContent: message }),
    hint ? el('span', { className: 'hint', textContent: hint }) : null,
  );
  $('banners').append(b);
}

function errorBanner(e) {
  if (e && e.code) {
    const hint = e.code === 'E-NO-ROUTE' && !e.hint ? 'Pick one of the formats listed under Convert to.' : e.hint;
    banner('danger', e.code, e.message, hint);
  } else {
    banner('danger', 'E-INTERNAL', String(e?.message ?? e));
  }
}

// ------------------------------------------------------------ reachability

let edgesPromise = null;

/** Codec edges (input kind → output kind) from every module's tool list. */
function codecEdges() {
  if (!edgesPromise) {
    edgesPromise = Promise.all(
      manifest.modules.map((mod) =>
        client.tools(mod.name).then((r) => r.tools || []).catch(() => []),
      ),
    ).then((lists) => {
      const edges = [];
      for (const tool of lists.flat()) {
        if (tool.role !== 'decode' && tool.role !== 'encode' && tool.role !== 'convert') continue;
        if (tool.input_arity !== 'one' || tool.output_arity !== 'one') continue;
        if (!tool.input || !tool.output || tool.input === '*' || tool.output === '*') continue;
        edges.push([tool.input, tool.output]);
      }
      return edges;
    });
  }
  return edgesPromise;
}

/**
 * Formats reachable from `from` along codec edges. A PDF that was encoded
 * from a raster has no text layer, so it is not a route into a document.
 */
function reachableFormats(from, edges) {
  const seen = new Set([`${from}\0`]);
  const queue = [[from, false]];
  const formats = [];
  while (queue.length) {
    const [node, rasterPdf] = queue.shift();
    for (const [input, output] of edges) {
      if (input !== node) continue;
      if (rasterPdf && output === '<doc>') continue;
      const nextRaster = output === 'pdf' && node === '<raster>';
      const key = `${output}\0${nextRaster ? 1 : 0}`;
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push([output, nextRaster]);
      if (!output.startsWith('<') && output !== from) formats.push(output);
    }
  }
  return [...new Set(formats)].sort();
}

// ------------------------------------------------------------ probe

function renderFile(report, name) {
  $('file-badge').replaceWith(Object.assign(badge(report.format), { id: 'file-badge' }));
  $('file-name').textContent = name;
  $('file-name').title = name;
  const parts = [report.format, bytes(report.size), report.mime];
  if (report.blake3) parts.push(`blake3 ${report.blake3.slice(0, 12)}…`);
  $('file-meta').textContent = parts.join(' · ');

  const flags = report.flags ?? [];
  const chips = flags.length
    ? flags.map((f) => {
        const [label, level, why] = FLAGS[f] ?? [f, 'warn', ''];
        return el('span', { className: `ob-status ob-status--${level}`, textContent: label, title: why || f });
      })
    : [el('span', { className: 'ob-status ob-status--clean', textContent: 'No flags' })];
  $('flags').replaceChildren(...chips);
  for (const f of flags) {
    const [label, level, why] = FLAGS[f] ?? [f, 'warn', ''];
    if (level === 'danger') banner('warn', `flag: ${f}`, `${label}. ${why}`);
  }
  $('probe').textContent = JSON.stringify(report, null, 2);
  $('file-section').hidden = false;
}

function renderTargets(choices, filtered) {
  target = null;
  $('go').disabled = true;
  $('progress').hidden = true;
  $('progress-text').textContent = '';
  const pills = choices.map((t) => {
    const b = el('button', { type: 'button', className: 'ob-pill', textContent: badgeCode(t), title: t });
    b.dataset.format = t;
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => choose(t));
    return b;
  });
  $('targets').replaceChildren(...pills);
  $('no-targets').hidden = choices.length > 0;
  $('reach-note').textContent = filtered
    ? `${choices.length} reachable from ${badgeCode(file.format)}`
    : `${choices.length} formats (route check unavailable)`;
  $('plan').replaceChildren(el('span', { className: 'c', textContent: 'Pick a target format to see the planned steps.' }));
  $('convert-section').hidden = false;
}

async function take(f) {
  if (!client) return;
  clearBanners();
  $('result-section').hidden = true;
  $('convert-section').hidden = true;
  status(`Probing ${f.name}…`);
  try {
    // The buffer is transferred to the worker and comes back with the report.
    const r = await client.probe({ name: f.name, data: await f.arrayBuffer() });
    file = { name: f.name, size: r.report.size, format: r.report.format, data: r.data };
    renderFile(r.report, f.name);
    let choices = writable().filter((t) => t !== file.format);
    let filtered = false;
    try {
      const reachable = reachableFormats(file.format, await codecEdges());
      choices = reachable;
      filtered = true;
    } catch {
      /* keep the unfiltered list if a module's tool catalog cannot be read */
    }
    renderTargets(choices, filtered);
    playCue('drop');
    status(`Probed with the ${r.module} module.`);
  } catch (e) {
    $('file-section').hidden = true;
    playCue('error');
    errorBanner(e);
    status('Probe failed.');
  }
}

/** Formats some module can write: the fallback target list. */
function writable() {
  return [...new Set(manifest.modules.flatMap((m) => m.writes))].sort();
}

// ------------------------------------------------------------ explain

function cliLine(fmt) {
  return [
    el('span', { className: 'p', textContent: '$ ' }),
    'oxi convert ',
    el('span', { className: 'f', textContent: file.name.includes(' ') ? `"${file.name}"` : file.name }),
    ` --to ${fmt} --explain\n`,
  ];
}

async function choose(fmt) {
  if (!file || running) return;
  playCue('click');
  target = fmt;
  for (const b of $('targets').children) b.setAttribute('aria-pressed', String(b.dataset.format === fmt));
  $('go').disabled = false;
  clearBanners();
  const seq = ++explainSeq;
  $('plan').replaceChildren(...cliLine(fmt), el('span', { className: 'c', textContent: 'planning…' }));
  try {
    // Explaining transfers its buffer: hand over a copy.
    const r = await client.explain({ format: fmt }, [{ name: file.name, data: file.data.slice(0) }]);
    if (seq !== explainSeq) return;
    const body = r.lines.map((line, i) =>
      el('span', { className: i === 0 ? 's' : '', textContent: `${line}\n` }),
    );
    $('plan').replaceChildren(...cliLine(fmt), ...body, el('span', { className: 'c', textContent: `# ${r.module} module` }));
  } catch (e) {
    if (seq !== explainSeq) return;
    $('plan').replaceChildren(...cliLine(fmt), el('span', { className: 'e', textContent: `${e.code ?? 'error'}: ${e.message ?? e}` }));
    if (e && e.code === 'E-NO-ROUTE') $('go').disabled = true;
    errorBanner(e);
  }
}

// ------------------------------------------------------------ run

function setProgress(state, value) {
  const bar = $('progress');
  bar.hidden = false;
  bar.className = `ob-progress${state ? ` ob-progress--${state}` : ''}`;
  if (value !== undefined) bar.style.setProperty('--value', `${Math.round(value * 100)}%`);
}

function outputRow(o) {
  const blob = new Blob([o.data], { type: mimeOf(o.format) });
  const url = URL.createObjectURL(blob);
  objectUrls.push(url);
  const link = el('a', { className: 'ob-btn', href: url, download: o.name, textContent: 'Download' });
  link.addEventListener('click', () => playCue('save'));
  return el(
    'li',
    { className: 'out' },
    badge(o.format ?? ''),
    el(
      'div',
      { className: 'out-size' },
      el('span', { className: 'out-name', textContent: o.name, title: o.name }),
      el('span', { className: 'ob-meta ob-num', textContent: `${bytes(file.size)} → ${bytes(o.size)}` }),
      delta(file.size, o.size),
    ),
    link,
  );
}

/** MIME type for a download: the browser only needs a hint. */
function mimeOf(format) {
  const m = { pdf: 'application/pdf', svg: 'image/svg+xml', png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', json: 'application/json', yaml: 'application/yaml', csv: 'text/csv', html: 'text/html', markdown: 'text/markdown', txt: 'text/plain' };
  return m[format] ?? 'application/octet-stream';
}

async function convert() {
  if (!file || !target || running) return;
  clearBanners();
  for (const u of objectUrls) URL.revokeObjectURL(u);
  objectUrls = [];
  const job = { format: target };
  const log = [];
  const warnings = new Map();
  $('log').textContent = '';
  $('outputs').replaceChildren();
  $('result-meta').textContent = '';
  $('result-section').hidden = true;
  $('cancel').disabled = false;
  $('go').disabled = true;
  for (const b of $('targets').children) b.disabled = true;
  setProgress('busy');
  $('progress-text').textContent = `Converting to ${badgeCode(target)}…`;
  status(`Converting ${file.name} to ${target}…`);
  // Runs transfer their input buffers: keep the original for the next conversion.
  running = client.run(job, [{ name: file.name, data: file.data.slice(0) }], {
    onEvent: (ev) => {
      log.push(JSON.stringify(ev));
      $('log').textContent = log.join('\n');
      if (ev.event === 'progress' && ev.total > 0) {
        setProgress('', ev.done / ev.total);
        $('progress-text').textContent = `${ev.done} / ${ev.total} ${ev.unit}${ev.total === 1 ? '' : 's'}`;
      } else if (ev.event === 'warning' && !warnings.has(ev.code)) {
        warnings.set(ev.code, ev.message);
      }
    },
  });
  try {
    const r = await running.result;
    for (const o of r.outputs) $('outputs').append(outputRow(o));
    for (const [code, message] of warnings) banner('warn', code, message);
    for (const f of r.summary.failures) errorBanner(f);
    const ok = r.summary.failures.length === 0;
    setProgress(ok ? 'done' : 'failed');
    const total = r.outputs.reduce((n, o) => n + o.size, 0);
    $('result-meta').textContent = `${r.outputs.length} file${r.outputs.length === 1 ? '' : 's'} · ${bytes(file.size)} → ${bytes(total)} · ${r.summary.elapsed_ms} ms · ${r.module} module`;
    $('result-section').hidden = r.outputs.length === 0;
    $('progress-text').textContent = ok ? 'Done' : `Failed (exit ${r.exit_code})`;
    playCue(ok ? 'success' : 'error');
    status(ok ? `Converted in ${r.summary.elapsed_ms} ms. Nothing was uploaded.` : 'Conversion failed.');
  } catch (err) {
    setProgress('failed');
    playCue('error');
    $('progress-text').textContent = err?.code === 'E-CANCELLED' ? 'Cancelled' : 'Failed';
    if (err?.code === 'E-CANCELLED') banner('info', err.code, 'The run was cancelled.');
    else errorBanner(err);
    status('Conversion stopped.');
  } finally {
    running = null;
    $('cancel').disabled = true;
    $('go').disabled = !target;
    for (const b of $('targets').children) b.disabled = false;
  }
}

// ------------------------------------------------------------ wiring

$('file').addEventListener('change', (e) => {
  const f = e.target.files[0];
  if (f) take(f);
  e.target.value = '';
});
const drop = $('drop');
drop.addEventListener('dragover', (e) => {
  e.preventDefault();
  drop.dataset.over = 'true';
});
drop.addEventListener('dragleave', () => {
  drop.dataset.over = 'false';
});
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.dataset.over = 'false';
  const f = e.dataTransfer.files[0];
  if (f) take(f);
});
$('go').addEventListener('click', convert);
$('cancel').addEventListener('click', () => running?.cancel());
const soundBtn = $('sound-toggle');
if (soundBtn) {
  const syncSound = () => {
    soundBtn.setAttribute('aria-pressed', String(soundEnabled));
    soundBtn.textContent = soundEnabled ? 'Sound' : 'Muted';
  };
  syncSound();
  soundBtn.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    try {
      localStorage.setItem(SOUND_KEY, soundEnabled ? 'on' : 'off');
    } catch {
      /* ignore storage errors */
    }
    syncSound();
    if (soundEnabled) playCue('click');
  });
}

try {
  const res = await fetch('./manifest.json');
  if (!res.ok) throw new Error(`manifest.json: HTTP ${res.status}`);
  manifest = await res.json();
  client = new OxiClient({ baseUrl: new URL('./', import.meta.url) });
  const isolated = client.sharedCancel ? 'cross-origin isolated' : 'not isolated, so cancel restarts the worker';
  status(`Ready · ${manifest.modules.length} modules · ${isolated}`);
} catch (e) {
  banner('danger', 'E-WASM-LOAD', 'The WebAssembly modules could not be loaded.', `Build them with \`node scripts/build.mjs\` and serve dist/. (${e.message ?? e})`);
  status('Not loaded.');
}
