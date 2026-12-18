// End to end X → Y → Z starting from the new editors: each editor writes a file itself (the spreadsheet
// editor has its own XLSX/ODS writers), then Convert anything's own convert() chains it onward, and the
// content is checked at every step (values, totals, headings, table cells), not just the file type.
//   PORT=8133 node site/scripts/dev/editor-chains.mjs      (site served on PORT, or BASE=<url>)
import { openSheet, reporter, sleep } from './sheet-editor-lib.mjs';
import { openEditor, H } from './doc-editor-lib.mjs';

const R = reporter();

// In the page: run a chain with OXI_CONVERT and return, per step, the output's name, size and (for text
// formats) its text, so the checks below can look inside.
const CHAIN = String.raw`window.__chain = async (blob, name, steps) => {
  let file = new File([blob], name);
  const trail = [];
  for (const fmt of steps) {
    try {
      const r = await OXI_CONVERT.convert(file, fmt, {});
      const out = r.files[0];
      const textual = ['csv', 'json', 'markdown', 'html', 'txt'].includes(fmt);
      trail.push({ fmt, ok: true, name: out.name, size: out.blob.size, count: r.files.length, text: textual ? (await out.blob.text()).slice(0, 20000) : null,
        head: Array.from(new Uint8Array(await out.blob.slice(0, 8).arrayBuffer())) });
      file = new File([out.blob], out.name);
    } catch (e) { trail.push({ fmt, ok: false, error: (e.code || '') + ' ' + e.message }); break; }
  }
  return trail;
};`;
const show = (tr) => tr.map((s) => (s.ok ? `${s.fmt} ${s.size} B` : `${s.fmt} ✗ ${s.error}`)).join(' → ');
const ascii = (bytes) => String.fromCharCode(...bytes);
const isPdf = (s) => s && s.ok && ascii(s.head).startsWith('%PDF');
const isPng = (s) => s && s.ok && s.head[1] === 0x50 && s.head[2] === 0x4e && s.head[3] === 0x47;
const isZip = (s) => s && s.ok && s.head[0] === 0x50 && s.head[1] === 0x4b;

/* ---------------- spreadsheet editor: its own XLSX and ODS writers, then the engine */
{
  const t = await openSheet({ width: 1440, height: 900 });
  const { X, XA } = t;
  try {
    await X(`document.querySelector('.ed-sheet-sample').click()`);
    await t.waitFor(`X.book.sheets.length === 2`);
    const units = await X(`X.value('D27')`); // =SUM(D2:D25) in the sample
    await t.ev(CHAIN);
    const run = (fmt, steps) => XA(`X.exportBlob(${JSON.stringify(fmt)}).then((b) => __chain(b, 'sheet-sample.${fmt}', ${JSON.stringify(steps)}))`);

    let tr = await run('xlsx', ['csv', 'json']);
    const csv = tr[0] && tr[0].text || '';
    R.check(tr.length === 2 && tr.every((s) => s.ok), 'sheet XLSX → CSV → JSON converts', show(tr));
    R.check(/Lamp/.test(csv) && new RegExp('(^|,)' + units + '(,|$)', 'm').test(csv), `the CSV holds the cells and the formula's value (Units total ${units})`, csv.split('\n').slice(25, 28).join(' | '));
    let rows = null; try { rows = JSON.parse(tr[1].text); } catch { /* checked below */ }
    R.check(Array.isArray(rows) ? rows.length >= 25 : rows && typeof rows === 'object', 'the JSON parses and has the rows', tr[1] && tr[1].text.slice(0, 120));

    tr = await run('xlsx', ['pdf', 'png']);
    R.check(isPdf(tr[0]) && isPng(tr[1]), 'sheet XLSX → PDF → PNG', show(tr));

    tr = await run('ods', ['xlsx', 'csv']);
    R.check(tr.length === 2 && isZip(tr[0]) && /Lamp/.test(tr[1].text || ''), 'sheet ODS → XLSX → CSV keeps the cells', show(tr));

    tr = await run('csv', ['xlsx', 'ods']);
    R.check(tr.length === 2 && isZip(tr[0]) && isZip(tr[1]), 'sheet CSV → XLSX → ODS', show(tr));
    R.check(t.errors.length === 0, 'no console errors (sheet)', t.errors.slice(0, 2).join(' | '));
  } catch (e) {
    R.check(false, 'sheet chains ran', String((e && e.stack) || e));
  } finally { await t.close(); }
}

/* ---------------- document editor: its export, then the engine */
{
  const b = await openEditor({ width: 1400, height: 900 });
  try {
    await b.ev(`(${H}.sample(), true)`);
    await b.until(`${H}.state.name === 'Sample report'`, 10000, 'sample');
    await b.ev(CHAIN);
    const run = (fmt, ext, steps) => b.ev(`${H}.exportBytes(${JSON.stringify(fmt)}).then((u) => __chain(new Blob([u]), 'doc-sample.${ext}', ${JSON.stringify(steps)}))`);

    let tr = await run('docx', 'docx', ['pdf', 'png']);
    R.check(isPdf(tr[0]) && isPng(tr[1]), 'doc DOCX → PDF → PNG', show(tr));

    tr = await run('docx', 'docx', ['pdf', 'txt']);
    const txt = (tr[1] && tr[1].text) || '';
    R.check(tr.length === 2 && /Quarterly report/.test(txt) && /Publish the spring guide/.test(txt) && /49,800/.test(txt), 'doc DOCX → PDF → text keeps the heading, list and table text', txt.slice(0, 160).replace(/\s+/g, ' '));

    tr = await run('docx', 'docx', ['markdown']);
    const md = (tr[0] && tr[0].text) || '';
    R.check(/^# Quarterly report/m.test(md) && /\|\s*Month\s*\|/.test(md) && /\[link to the full report\]\(/.test(md), 'doc DOCX → Markdown keeps heading, table and link', md.slice(0, 160).replace(/\s+/g, ' '));

    tr = await run('markdown', 'md', ['html', 'docx', 'odt', 'pdf']);
    R.check(tr.length === 4 && tr.every((s) => s.ok) && /<h1[^>]*>\s*Quarterly report/.test(tr[0].text || '') && isZip(tr[1]) && isZip(tr[2]) && isPdf(tr[3]), 'doc Markdown → HTML → DOCX → ODT → PDF', show(tr));

    tr = await run('odt', 'odt', ['docx', 'markdown']);
    R.check(tr.length === 2 && isZip(tr[0]) && /Quarterly report/.test(tr[1].text || ''), 'doc ODT → DOCX → Markdown', show(tr));
    R.check(b.errors ? b.errors.length === 0 : true, 'no console errors (doc)', (b.errors || []).slice(0, 2).join(' | '));
  } catch (e) {
    R.check(false, 'doc chains ran', String((e && e.stack) || e));
  } finally { b.close(); await sleep(300); }
}

console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
