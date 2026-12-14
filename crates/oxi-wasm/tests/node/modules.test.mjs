// Module selection with the real modules: the worker core picks the smallest
// module that covers each job (base modules before the secondary ones that add
// a heavy codec), runs it there, and the result names the module.
//
// Needs `node scripts/build.mjs` (at least core, image, image-avif, image-svg,
// image-trace, pdf, pdf-render, video and all).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { createHandler } from '../../dist/js/worker-core.js';
import { candidates, needsOf } from '../../dist/js/select.js';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist');
const manifest = JSON.parse(fs.readFileSync(path.join(dist, 'manifest.json'), 'utf8'));
const NEEDED = ['core', 'image', 'image-avif', 'image-svg', 'image-trace', 'pdf', 'pdf-render', 'video', 'all'];
for (const m of NEEDED) {
  if (!manifest.modules.some((x) => x.name === m)) throw new Error(`module ${m} is missing: run scripts/build.mjs`);
}
const enc = new TextEncoder();
const dec = new TextDecoder();

/** A one-page PDF written by hand (xref offsets computed). */
function pdf(content, resources = '') {
  const stream = content;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << ${resources} >> >>`,
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return enc.encode(out);
}
const blankPdf = () => pdf('0 0 1 rg 20 20 50 50 re f');
/** Black text in Helvetica, a standard font the PDF does not embed. */
const helveticaPdf = () =>
  pdf(
    'BT /F1 40 Tf 10 30 Td (Hello) Tj ET',
    '/Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >>',
  );

/** An 8-bit RGB PNG: left half red, right half blue. */
function png(w = 16, h = 8) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rows = [];
  for (let y = 0; y < h; y++) {
    rows.push(0); // filter: none
    for (let x = 0; x < w; x++) rows.push(...(x < w / 2 ? [255, 0, 0] : [0, 0, 255]));
  }
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', zlib.deflateSync(Buffer.from(rows))),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  );
}

const SVG = enc.encode(
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="#00ff00"/></svg>',
);

let harnesses = 0;

/** A worker core in this process, reading dist/ from disk and counting reads. */
function harness() {
  const tag = `m=${++harnesses}`;
  const reads = new Map();
  const pending = new Map();
  let nextId = 1;
  const handle = createHandler({
    post: (msg) => {
      if (msg.type === 'event') return;
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.type === 'error') p?.reject(msg.error);
      else p?.resolve(msg.result);
    },
    importModule: (url) => import(url + (url.includes('?') ? '&' : '?') + tag),
    readBytes: async (url) => {
      const rel = path.relative(dist, fileURLToPath(url));
      reads.set(rel, (reads.get(rel) ?? 0) + 1);
      return new Uint8Array(fs.readFileSync(url));
    },
  });
  const send = (body) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      handle({ protocol_version: 1, id, ...body });
    });
  };
  const file = (name, bytes) => ({ name, data: bytes.slice().buffer });
  const fontReads = () => (manifest.fonts ? reads.get(manifest.fonts.file) ?? 0 : 0);
  return { send, file, reads, fontReads };
}

async function started() {
  const h = harness();
  await h.send({ type: 'init', base_url: pathToFileURL(dist + '/').href, config: { deterministic: true } });
  return h;
}

/** Run a job and check it ran in `module` and wrote `outputs` files. */
async function runIn(h, module, job, files, outputs = 1) {
  const r = await h.send({ type: 'run', job, files });
  assert.equal(r.exit_code, 0, JSON.stringify(r.summary));
  assert.equal(r.module, module, `${JSON.stringify(job)} ran in ${r.module}`);
  assert.equal(r.outputs.length, outputs);
  return r.outputs.map((o) => new Uint8Array(o.data));
}

const isPng = (b) => b[0] === 0x89 && dec.decode(b.slice(1, 4)) === 'PNG';
const isJpeg = (b) => b[0] === 0xff && b[1] === 0xd8;
const isPdf = (b) => dec.decode(b.slice(0, 5)) === '%PDF-';

test('the manifest ranks base modules before secondary ones', () => {
  const first = (job, names) => candidates(manifest, needsOf(manifest, job, names))[0]?.name;
  assert.equal(first({ pipeline: 'pdf.merge' }, ['a.pdf', 'b.pdf']), 'pdf');
  assert.equal(first({ pipeline: 'pdf.render', format: 'png' }, ['a.pdf']), 'pdf-render');
  assert.equal(first({ format: 'png' }, ['a.pdf']), 'pdf-render');
  assert.equal(first({ format: 'jpeg' }, ['a.png']), 'image');
  assert.equal(first({ format: 'avif' }, ['a.png']), 'image-avif');
  assert.equal(first({ format: 'png' }, ['a.avif']), 'image-avif');
  assert.equal(first({ format: 'png' }, ['a.svg']), 'image-svg');
  assert.equal(first({ format: 'svg' }, ['a.png']), 'image-trace');
  assert.equal(first({ pipeline: 'image.trace' }, ['a.png']), 'image-trace');
  // A resize stays in `image`, which has the tools.
  assert.equal(first({ pipeline: 'image.resize:width=4' }, ['a.png']), 'image');
  for (const m of manifest.modules) {
    const secondary = ['image-avif', 'image-svg', 'image-trace', 'pdf-render', 'ml'].includes(m.name);
    assert.equal(Boolean(m.secondary), secondary, m.name);
  }
});

test('pdf merge runs in pdf', async () => {
  const h = await started();
  const [out] = await runIn(h, 'pdf', { pipeline: 'pdf.merge' }, [h.file('a.pdf', blankPdf()), h.file('b.pdf', blankPdf())]);
  assert.ok(isPdf(out));
  assert.ok(dec.decode(out).includes('/Count 2'), 'two pages');
});

test('pdf render to PNG runs in pdf-render; standard fonts come from the font pack', async () => {
  const h = await started();
  const [blank] = await runIn(h, 'pdf-render', { pipeline: 'pdf.render', format: 'png' }, [h.file('blank.pdf', blankPdf())]);
  assert.ok(isPng(blank));
  assert.equal(h.fontReads(), 0, 'a page without text needs no fonts');

  const [text] = await runIn(h, 'pdf-render', { pipeline: 'pdf.render:dpi=72', format: 'png' }, [h.file('hello.pdf', helveticaPdf())]);
  assert.ok(isPng(text));
  assert.equal(h.fontReads(), 1, 'Helvetica is rendered with the bundled Liberation Sans');
  // The text is drawn: decoding the PNG back finds dark pixels.
  const [bmp] = await runIn(h, 'image', { format: 'bmp' }, [h.file('hello.png', text)]);
  const dark = countDark(bmp);
  assert.ok(dark > 50, `only ${dark} dark pixels: the text was not drawn`);
});

/** Dark pixels in a 24- or 32-bit BMP. */
function countDark(bmp) {
  const view = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength);
  const offset = view.getUint32(10, true);
  const bpp = view.getUint16(28, true) / 8;
  let n = 0;
  for (let i = offset; i + 2 < bmp.length; i += bpp) {
    if (bmp[i] < 80 && bmp[i + 1] < 80 && bmp[i + 2] < 80) n++;
  }
  return n;
}

test('PNG to JPEG runs in image', async () => {
  const h = await started();
  const [out] = await runIn(h, 'image', { format: 'jpeg' }, [h.file('a.png', png())]);
  assert.ok(isJpeg(out));
});

test('PNG to AVIF and back runs in image-avif', async () => {
  const h = await started();
  const [avif] = await runIn(h, 'image-avif', { format: 'avif' }, [h.file('a.png', png())]);
  assert.equal(dec.decode(avif.slice(4, 12)), 'ftypavif');
  const [back] = await runIn(h, 'image-avif', { format: 'png' }, [h.file('a.avif', avif)]);
  assert.ok(isPng(back));
});

test('SVG to PNG runs in image-svg', async () => {
  const h = await started();
  const [out] = await runIn(h, 'image-svg', { format: 'png' }, [h.file('a.svg', SVG)]);
  assert.ok(isPng(out));
});

test('PNG to SVG (tracing) runs in image-trace', async () => {
  const h = await started();
  const [out] = await runIn(h, 'image-trace', { format: 'svg' }, [h.file('a.png', png())]);
  assert.ok(dec.decode(out).includes('<svg'), dec.decode(out).slice(0, 80));
  const [traced] = await runIn(h, 'image-trace', { pipeline: 'image.trace' }, [h.file('a.png', png())]);
  assert.ok(dec.decode(traced).includes('<path'));
});

/** 96x64, 16 frames of H.264 High profile with B-frames (oxi-video's fixture). */
const H264 = new Uint8Array(
  fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../oxi-video/tests/fixtures/h264_bframes.mp4')),
);
const isGif = (b) => dec.decode(b.slice(0, 6)) === 'GIF89a' || dec.decode(b.slice(0, 6)) === 'GIF87a';

test('video frames, GIFs and thumbnails run in video, not all', async () => {
  const first = (job, names) => candidates(manifest, needsOf(manifest, job, names))[0]?.name;
  assert.equal(first({ pipeline: 'video.to-gif' }, ['a.mp4']), 'video');
  assert.equal(first({ pipeline: 'video.thumbnail', format: 'png' }, ['a.mp4']), 'video');
  assert.equal(first({ pipeline: 'video.extract-frames:step=5', format: 'jpeg' }, ['a.webm']), 'video');
  assert.equal(first({ pipeline: 'video.from-gif' }, ['a.gif']), 'video');
  const video = manifest.modules.find((m) => m.name === 'video');
  assert.ok(video.bytes < 24 * 1024 * 1024, `${video.bytes} bytes`);

  const h = await started();
  const [gif] = await runIn(h, 'video', { pipeline: 'video.to-gif' }, [h.file('clip.mp4', H264)]);
  assert.ok(isGif(gif));
  const [thumb] = await runIn(h, 'video', { pipeline: 'video.thumbnail:time=1', format: 'png' }, [h.file('clip.mp4', H264)]);
  assert.ok(isPng(thumb));
  const [jpeg] = await runIn(h, 'video', { pipeline: 'video.thumbnail', format: 'jpeg' }, [h.file('clip.mp4', H264)]);
  assert.ok(isJpeg(jpeg));
  const frames = await runIn(h, 'video', { pipeline: 'video.extract-frames:step=4', format: 'png' }, [h.file('clip.mp4', H264)], 4);
  assert.ok(frames.every(isPng));
  const [mp4] = await runIn(h, 'video', { pipeline: 'video.from-gif' }, [h.file('anim.gif', gif)]);
  assert.equal(dec.decode(mp4.slice(4, 8)), 'ftyp');
  // A module with every image codec must not take plain image jobs from `image`.
  assert.equal(first({ format: 'jpeg' }, ['a.png']), 'image');
});
