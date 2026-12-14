/**
 * Module selection: which `.wasm` covers a job. Pure functions over the
 * manifest, so they are tested in Node without loading any module.
 */
import type { Job, Manifest, ManifestModule } from './protocol.js';

/** Format id for an id or extension (`jpg` gives `jpeg`), or null. */
export function formatId(manifest: Manifest, s: string | undefined | null): string | null {
  if (!s) return null;
  const x = s.trim().replace(/^\./, '').toLowerCase();
  if (x in manifest.formats) return x;
  for (const [id, exts] of Object.entries(manifest.formats)) {
    if (exts.includes(x)) return id;
  }
  return null;
}

/** Format id from a file name's extension, or null. */
export function formatOfName(manifest: Manifest, name: string | undefined): string | null {
  if (!name) return null;
  const lower = name.toLowerCase();
  for (const double of ['tar.gz', 'tar.bz2', 'tar.xz', 'tar.zst']) {
    if (lower.endsWith('.' + double)) return formatId(manifest, double) ?? formatId(manifest, 'tgz');
  }
  const dot = lower.lastIndexOf('.');
  return dot > 0 ? formatId(manifest, lower.slice(dot + 1)) : null;
}

/** Tool names in a pipeline: full ids (`pdf.compress`) or bare verbs (`compress`). */
export function pipelineTools(pipeline: Job['pipeline']): string[] {
  if (!pipeline) return [];
  if (typeof pipeline === 'string') {
    return pipeline
      .split('|')
      .map((step) => step.trim().split(/[:\s]/)[0] ?? '')
      .filter((t) => t.length > 0);
  }
  return (pipeline.steps ?? []).map((s) => s.tool);
}

/**
 * Tools that only work when another tool is in the same module: `pdf.ocr`
 * finds its OCR engine (`ml.ocr`) in the registry, so a module with
 * `pdf.ocr` but no `ml.ocr` (such as `pdf-render`) cannot run it. The video
 * frame and GIF tools convert through the image codecs the same way: frames
 * leave as PNG by default, `to-gif` encodes GIF, `from-gif` and the GIF
 * edges decode it.
 */
const REQUIRES: Record<string, string[]> = {
  'pdf.ocr': ['ml.ocr'],
  ocr: ['ml.ocr'],
  'video.to-gif': ['image.encode.gif'],
  'to-gif': ['image.encode.gif'],
  'video.from-gif': ['image.decode.gif'],
  'from-gif': ['image.decode.gif'],
  'video.convert.gif-mp4': ['image.decode.gif'],
  'video.convert.gif-webm': ['image.decode.gif'],
  'video.thumbnail': ['image.encode.png'],
  thumbnail: ['image.encode.png'],
  'video.extract-frames': ['image.encode.png'],
  'extract-frames': ['image.encode.png'],
};

function hasTool(m: ManifestModule, tool: string): boolean {
  if (tool.includes('.')) return m.tools.includes(tool);
  return m.tools.some((id) => id.endsWith('.' + tool));
}

/** What a job needs from a module, as far as the manifest can tell. */
export interface Needs {
  tools: string[];
  /** Formats the inputs appear to be, from their names. */
  reads: string[];
  /** Target format, if the job names one. */
  writes: string[];
}

export function needsOf(manifest: Manifest, job: Job, names: (string | undefined)[]): Needs {
  const target =
    formatId(manifest, job.format) ??
    (typeof job.pipeline === 'object' ? formatId(manifest, job.pipeline.output) : null);
  const via = formatId(manifest, job.via);
  const reads = names.map((n) => formatOfName(manifest, n)).filter((f): f is string => f !== null);
  return {
    tools: pipelineTools(job.pipeline),
    reads: [...new Set(reads)],
    writes: [...new Set([target, via].filter((f): f is string => f !== null))],
  };
}

/**
 * Modules that may cover `needs`: base modules smallest download first, then
 * secondary modules (`ManifestModule.secondary`: a family's base plus one heavy
 * codec, such as `image-avif`) smallest first. A module qualifies when it has
 * every named tool, and decodes every input format and encodes the target
 * format (a format with no codec anywhere, such as one only a tool reads, is
 * not held against any module). The list always ends with the `all` module
 * when the build has one, so the worker can fall back to it when the plan
 * fails on a smaller one. A build without `all` (a static site under a
 * per-file size limit) has no such fallback; when no module qualifies, the
 * smallest module is offered so the engine reports the real error.
 */
export function candidates(manifest: Manifest, needs: Needs): ManifestModule[] {
  const anyReads = new Set(manifest.modules.flatMap((m) => m.reads));
  const anyWrites = new Set(manifest.modules.flatMap((m) => m.writes));
  const ok = manifest.modules.filter(
    (m) =>
      needs.tools.every((t) => hasTool(m, t) && (REQUIRES[t] ?? []).every((r) => hasTool(m, r))) &&
      needs.reads.every((f) => !anyReads.has(f) || m.reads.includes(f)) &&
      needs.writes.every((f) => !anyWrites.has(f) || m.writes.includes(f)),
  );
  const bySize = (a: ManifestModule, b: ManifestModule) => a.gzip_bytes - b.gzip_bytes;
  const fallback = manifest.modules.find((m) => m.name === 'all');
  // `all` is the fallback: last, even after secondary modules.
  const rank = (m: ManifestModule) => (m === fallback ? 2 : m.secondary ? 1 : 0);
  ok.sort((a, b) => rank(a) - rank(b) || bySize(a, b));
  if (fallback && !ok.includes(fallback)) ok.push(fallback);
  if (ok.length === 0) {
    const smallest = [...manifest.modules].sort(bySize)[0];
    if (smallest) ok.push(smallest);
  }
  return ok;
}
