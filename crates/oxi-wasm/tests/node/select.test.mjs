// Module selection from the manifest (pure functions; no wasm loaded).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { candidates, formatId, formatOfName, needsOf, pipelineTools } from '../../dist/js/select.js';

const mod = (name, gzip, tools, reads, writes) => ({
  name, js: '', wasm: '', bytes: 0, gzip_bytes: gzip, budget_gzip_bytes: 0, families: [], tools, reads, writes,
});
const manifest = {
  protocol_version: 1,
  version: '0.1.0',
  formats: { json: ['json'], yaml: ['yaml', 'yml'], pdf: ['pdf'], png: ['png'], jpeg: ['jpg', 'jpeg'], 'tar-gz': ['tar.gz', 'tgz'] },
  modules: [
    mod('core', 1, ['data.decode.json', 'data.encode.yaml', 'crypto.hash'], ['json'], ['json', 'yaml']),
    mod('image', 2, ['data.decode.json', 'image.resize', 'image.decode.png', 'image.encode.jpeg'], ['json', 'png'], ['json', 'yaml', 'jpeg', 'png']),
    mod('pdf', 3, ['data.decode.json', 'pdf.compress', 'pdf.decode.pdf'], ['json', 'pdf'], ['json', 'yaml', 'pdf']),
    mod('all', 9, ['data.decode.json', 'image.resize', 'pdf.compress', 'crypto.hash'], ['json', 'png', 'pdf'], ['json', 'yaml', 'jpeg', 'png', 'pdf']),
  ],
};
const names = (list) => list.map((m) => m.name);

test('formats resolve from ids, extensions and file names', () => {
  assert.equal(formatId(manifest, 'jpg'), 'jpeg');
  assert.equal(formatId(manifest, '.YML'), 'yaml');
  assert.equal(formatId(manifest, 'nope'), null);
  assert.equal(formatOfName(manifest, 'a.PNG'), 'png');
  assert.equal(formatOfName(manifest, 'backup.tar.gz'), 'tar-gz');
  assert.equal(formatOfName(manifest, 'README'), null);
});

test('pipeline tools from filter strings and recipes', () => {
  assert.deepEqual(pipelineTools('ocr:lang=eng | compress:q=70'), ['ocr', 'compress']);
  assert.deepEqual(pipelineTools({ steps: [{ tool: 'pdf.compress' }] }), ['pdf.compress']);
  assert.deepEqual(pipelineTools(undefined), []);
});

test('the smallest covering module comes first; the largest is always last', () => {
  assert.deepEqual(names(candidates(manifest, needsOf(manifest, { format: 'yaml' }, ['a.json']))), ['core', 'image', 'pdf', 'all']);
  assert.deepEqual(names(candidates(manifest, needsOf(manifest, { format: 'jpg' }, ['a.png']))), ['image', 'all']);
  assert.deepEqual(names(candidates(manifest, needsOf(manifest, { pipeline: 'compress' }, ['a.pdf']))), ['pdf', 'all']);
  assert.deepEqual(names(candidates(manifest, needsOf(manifest, { pipeline: 'crypto.hash' }, ['a.bin']))), ['core', 'all']);
  // A PDF to JPEG job spans families: only `all` covers it.
  assert.deepEqual(names(candidates(manifest, needsOf(manifest, { format: 'jpeg' }, ['a.pdf']))), ['all']);
  // Nothing covers an unknown tool: the largest module is still offered, so the
  // engine reports the real error.
  assert.deepEqual(names(candidates(manifest, needsOf(manifest, { pipeline: 'nope' }, ['a.json']))), ['all']);
});

test('secondary modules come after every base module that covers the job', () => {
  const m = {
    ...manifest,
    formats: { ...manifest.formats, avif: ['avif'], svg: ['svg'] },
    modules: [
      mod('core', 1, [], ['json'], ['json']),
      // Smaller than `image` and covers PNG to JPEG too, but secondary.
      { ...mod('image-trace', 2, ['image.trace'], ['png', 'jpeg'], ['svg']), secondary: true },
      { ...mod('image-avif', 3, [], ['png', 'jpeg', 'avif'], ['png', 'jpeg', 'avif']), secondary: true },
      mod('image', 4, ['image.resize'], ['png', 'jpeg'], ['png', 'jpeg']),
      mod('all', 9, ['image.resize', 'image.trace'], ['png', 'jpeg', 'avif'], ['png', 'jpeg', 'avif', 'svg']),
    ],
  };
  const order = (job, files) => names(candidates(m, needsOf(m, job, files)));
  assert.deepEqual(order({ format: 'jpeg' }, ['a.png']), ['image', 'image-avif', 'all']);
  assert.deepEqual(order({ format: 'avif' }, ['a.png']), ['image-avif', 'all']);
  assert.deepEqual(order({ format: 'svg' }, ['a.png']), ['image-trace', 'all']);
  assert.deepEqual(order({ pipeline: 'image.trace' }, ['a.png']), ['image-trace', 'all']);
});

test('pdf.ocr and bare `ocr` need a module that also has ml.ocr', () => {
  const m = {
    ...manifest,
    modules: [
      mod('core', 1, [], ['json'], ['json']),
      { ...mod('pdf-render', 3, ['pdf.render', 'pdf.ocr'], ['pdf'], ['pdf', 'png']), secondary: true },
      { ...mod('ml', 5, ['pdf.ocr', 'ml.ocr', 'ml.upscale'], ['pdf', 'png'], ['pdf', 'png']), secondary: true, ml: true },
    ],
  };
  const order = (job, files) => names(candidates(m, needsOf(m, job, files)));
  assert.deepEqual(order({ pipeline: 'pdf.ocr' }, ['a.pdf']), ['ml']);
  assert.deepEqual(order({ pipeline: 'ocr' }, ['a.pdf']), ['ml']);
  assert.deepEqual(order({ pipeline: 'ml.upscale' }, ['a.png']), ['ml']);
  assert.deepEqual(order({ format: 'png' }, ['a.pdf']), ['pdf-render', 'ml']);
});

test('without `all`, single-family jobs still find their module and nothing larger is appended', () => {
  const m = {
    ...manifest,
    formats: { ...manifest.formats, docx: ['docx'], md: ['md'], pptx: ['pptx'], xlsx: ['xlsx'], csv: ['csv'], age: ['age'], tar: ['tar'], wav: ['wav'], mp3: ['mp3'] },
    modules: [
      mod('core', 1, ['crypto.protect'], ['json'], ['json', 'age']),
      mod('image', 2, ['image.resize'], ['png', 'jpeg'], ['png', 'jpeg']),
      mod('pdf', 3, ['pdf.merge', 'pdf.compress'], ['pdf'], ['pdf']),
      mod('office', 3, ['office.extract'], ['docx', 'md'], ['docx', 'md']),
      mod('sheet', 3, [], ['xlsx', 'csv'], ['xlsx', 'csv']),
      mod('archive', 3, ['archive.extract'], ['tar'], ['tar']),
      mod('audio', 4, [], ['wav', 'mp3'], ['wav']),
      mod('slides', 4, [], ['pptx'], ['pdf', 'png']),
      { ...mod('pdf-render', 4, ['pdf.render'], ['pdf'], ['pdf', 'png']), secondary: true },
      { ...mod('ml', 8, ['ml.ocr', 'pdf.ocr'], ['pdf', 'png', 'jpeg', 'wav', 'mp3'], ['pdf', 'png', 'jpeg']), secondary: true, ml: true },
      mod('office-pdf', 9, [], ['docx', 'md'], ['docx', 'md', 'pdf']),
    ],
  };
  const order = (job, files) => names(candidates(m, needsOf(m, job, files)));
  assert.deepEqual(order({ pipeline: 'compress' }, ['a.pdf']), ['pdf']);
  assert.deepEqual(order({ format: 'pdf' }, ['a.docx']), ['office-pdf']);
  assert.deepEqual(order({ format: 'md' }, ['a.docx']), ['office', 'office-pdf']);
  assert.deepEqual(order({ format: 'pdf' }, ['a.pptx']), ['slides']);
  assert.deepEqual(order({ format: 'csv' }, ['a.xlsx']), ['sheet']);
  assert.deepEqual(order({ pipeline: 'archive.extract' }, ['a.tar']), ['archive']);
  assert.deepEqual(order({ format: 'age' }, ['a.json']), ['core']);
  assert.deepEqual(order({ pipeline: 'image.resize' }, ['a.png']), ['image']);
  assert.deepEqual(order({ format: 'png' }, ['a.pdf']), ['pdf-render', 'ml']);
  assert.deepEqual(order({ format: 'wav' }, ['a.mp3']), ['audio']);
  // No module has the tool: the smallest is offered, so the engine reports it.
  assert.deepEqual(order({ pipeline: 'nope' }, ['a.json']), ['core']);
});
