// Demo: probe a dropped file, then convert it. Talks only to its own origin.
import { OxiClient } from './js/index.js';

const $ = (id) => document.getElementById(id);
const client = new OxiClient({ baseUrl: new URL('./', import.meta.url) });
const manifest = await (await fetch('./manifest.json')).json();

let file = null; // { name, data: ArrayBuffer } owned by the page
let running = null;

function status(text, error = false) {
  $('status').textContent = text;
  $('status').className = error ? 'error' : '';
}

function errorText(e) {
  return e && e.code ? `${e.code}: ${e.message}${e.hint ? ` (${e.hint})` : ''}` : String(e);
}

/** Formats some module can write, for the target list. */
function targets() {
  const writes = new Set(manifest.modules.flatMap((m) => m.writes));
  return [...writes].sort();
}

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

async function take(f) {
  status(`Probing ${f.name}...`);
  $('result-section').hidden = true;
  try {
    // The buffer is transferred to the worker and comes back with the report.
    const r = await client.probe({ name: f.name, data: await f.arrayBuffer() });
    file = { name: f.name, data: r.data };
    $('probe').textContent = JSON.stringify(r.report, null, 2);
    const sel = $('target');
    const from = r.report.format;
    let choices = targets().filter((t) => t !== from);
    try {
      const edges = await codecEdges();
      const reachable = reachableFormats(from, edges);
      if (reachable.length) choices = reachable;
    } catch {
      /* keep the unfiltered list if a module's tool catalog cannot be read */
    }
    sel.replaceChildren(...choices.map((t) => new Option(t, t)));
    $('probe-section').hidden = false;
    status(`${r.report.format}, ${r.report.size} bytes (probed with the ${r.module} module)`);
  } catch (e) {
    status(errorText(e), true);
  }
}

$('file').addEventListener('change', (e) => e.target.files[0] && take(e.target.files[0]));
const drop = $('drop');
drop.addEventListener('dragover', (e) => {
  e.preventDefault();
  drop.classList.add('over');
});
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const f = e.dataTransfer.files[0];
  if (f) take(f);
});

$('convert').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!file) return;
  const job = { format: $('target').value };
  // Runs transfer their input buffers, so keep a copy for the next conversion.
  const data = file.data.slice(0);
  const log = [];
  $('log').textContent = '';
  $('outputs').replaceChildren();
  $('result-section').hidden = false;
  $('cancel').disabled = false;
  $('go').disabled = true;
  status(`Converting to ${job.format}...`);
  running = client.run(job, [{ name: file.name, data }], {
    onEvent: (ev) => {
      log.push(JSON.stringify(ev));
      $('log').textContent = log.join('\n');
    },
  });
  try {
    const r = await running.result;
    for (const o of r.outputs) {
      const url = URL.createObjectURL(new Blob([o.data]));
      const a = Object.assign(document.createElement('a'), { href: url, download: o.name, textContent: `${o.name} (${o.size} bytes)` });
      const li = document.createElement('li');
      li.append(a);
      $('outputs').append(li);
    }
    const failed = r.summary.failures.map((f) => `${f.code}: ${f.message}`).join('; ');
    status(failed ? `Failed: ${failed}` : `Done with the ${r.module} module in ${r.summary.elapsed_ms} ms`, Boolean(failed));
  } catch (err) {
    status(errorText(err), true);
  } finally {
    running = null;
    $('cancel').disabled = true;
    $('go').disabled = false;
  }
});

$('cancel').addEventListener('click', () => running?.cancel());

status(`Ready. ${manifest.modules.length} modules; ${client.sharedCancel ? 'cross-origin isolated' : 'not isolated: cancel restarts the worker'}.`);
