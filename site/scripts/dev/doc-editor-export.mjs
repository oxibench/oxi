// Document editor, exporting: every format through the Export dialog, the downloaded bytes read back with the
// engine in the page (DOCX also unzipped here and word/document.xml inspected; PDF text pulled out by pdf.extract-text).
// Usage: PORT=8163 node site/scripts/dev/doc-editor-export.mjs
import fs from 'node:fs';
import path from 'node:path';
import { openEditor, reporter, H, MOD, sleep } from './doc-editor-lib.mjs';
import { PAGE_HELPERS } from './doc-editor-helpers.mjs';
import { unzip } from './doc-editor-fixtures.mjs';

const t = reporter('doc-editor export');
const b = await openEditor({ width: 1300, height: 900 });
const ev = (x) => b.ev(x);

/** Exports through the dialog and returns the downloaded file's bytes and the dialog's note. */
async function exportVia(fmt, ext, { page } = {}) {
  await b.key('e', MOD);
  await b.until(`document.querySelector('dialog.ed-doc-dlg--export[open] .ed-doc-fmt')`, 5000, 'export dialog');
  await ev(`document.querySelector('.ed-doc-fmt[data-fmt="${fmt}"]').click()`);
  if (page) await ev(`[...document.querySelectorAll('dialog[open] .ed-doc-segs button')].find(x => x.dataset.v === '${page}').click()`);
  const note = await ev(`document.querySelector('dialog[open] .ed-doc-note').innerText`);
  const loss = await ev(`document.querySelector('dialog[open] .ed-doc-note').classList.contains('is-loss')`);
  const name = await ev(`document.querySelector('dialog[open] .ed-doc-namerow input').value`);
  for (const f of fs.readdirSync(b.downloadDir)) fs.rmSync(path.join(b.downloadDir, f), { force: true });
  await ev(`T.dialogButton('Export and download').click()`);
  await b.until(`document.querySelector('dialog[open] .ed-doc-done') || document.querySelector('dialog[open] .ed-doc-errbox')`, 180000, 'export ' + fmt);
  const err = await ev(`(document.querySelector('dialog[open] .ed-doc-errbox') || {}).textContent || ''`);
  const file = path.join(b.downloadDir, `${name}.${ext}`);
  const t0 = Date.now();
  while (!err && !fs.existsSync(file) && Date.now() - t0 < 15000) await sleep(100);
  await sleep(150);
  const bytes = fs.existsSync(file) ? fs.readFileSync(file) : null;
  await ev(`[...document.querySelectorAll('dialog[open] button')].find(x => x.textContent.trim() === 'Close').click()`);
  await b.until(`!document.querySelector('dialog[open]')`, 3000);
  return { bytes, note, loss, err, name };
}
/** Engine-decoded HTML of exported bytes, parsed in the page into a summary of what came back. */
async function readBack(bytes, ext, fmt) {
  const html = await ev(`T.toHtml(${JSON.stringify(bytes.toString('base64'))}, '${ext}', '${fmt}')`);
  const s = await ev(`(() => { const d = new DOMParser().parseFromString(${JSON.stringify(html)}, 'text/html'); const q = (x) => d.querySelectorAll(x).length; const img = d.querySelector('img');
    return { h1: q('h1'), h2: q('h2'), h3: q('h3'), strong: q('strong,b'), em: q('em,i'), u: q('u'), s: q('s,del,strike'), code: q('code'),
      link: (d.querySelector('a[href]') || {}).getAttribute ? d.querySelector('a[href]').getAttribute('href') : null,
      nested: q('li ul li, li ol li'), li: q('li'), th: q('th'), td: q('td'), img: img ? { src: img.getAttribute('src').slice(0, 22), alt: img.getAttribute('alt') } : null,
      quote: q('blockquote'), hr: q('hr'), pb: q('.page-break, [style*="break-before"], [style*="page-break"]'), pre: q('pre'), center: q('[style*="center"]'),
      olStart: (d.querySelector('ol[start]') || { getAttribute: () => null }).getAttribute('start'), text: d.body.textContent.replace(/\\s+/g, ' ') }; })()`);
  return { html, s };
}

try {
  await ev(PAGE_HELPERS);
  await ev(`(${H}.sample(), true)`);
  await b.until(`${H}.state.name === 'Sample report' && T.ed().querySelector('img') && T.ed().querySelector('img').naturalWidth > 0`, 10000, 'sample');
  // Add what the sample lacks: a centered paragraph, a line, a page break, a numbered list starting at 3, a code block.
  await ev(`(() => { T.caretEnd('p:last-of-type'); return true; })()`);
  await ev(`(() => { const e = T.ed(); e.insertAdjacentHTML('beforeend', '<p style="text-align: center;">Centered words</p><hr><div class="ed-doc-pb" contenteditable="false"></div><p>On page two</p><ol start="3"><li>third</li><li>fourth</li></ol><pre>let total = 3;</pre><p>End.</p>'); return true; })()`);
  await sleep(100);

  /* ---------------------------------------------------------------- DOCX */
  {
    const r = await exportVia('docx', 'docx', { page: 'letter' });
    t.ok('DOCX: the dialog says nothing is lost', !r.loss && /kept/.test(r.note), r.note);
    t.ok('DOCX: a file downloads, named from the document', Boolean(r.bytes) && r.bytes.length > 2000 && r.name === 'Sample report', r.err || r.name);
    const z = unzip(r.bytes);
    const xml = z['word/document.xml'].toString('utf8');
    t.ok('DOCX: word/document.xml has heading styles', /w:pStyle w:val="Heading1"/.test(xml) && /w:pStyle w:val="Heading2"/.test(xml) && /w:pStyle w:val="Heading3"/.test(xml), xml.slice(0, 400));
    t.ok('DOCX: bold, italic, underline, strike runs', /<w:b\/>|<w:b w:val="(1|true)"\/>/.test(xml) && /<w:i\/>|<w:i w:val/.test(xml) && /<w:u w:val="single"/.test(xml) && /<w:strike\/>|<w:strike w:val/.test(xml));
    t.ok('DOCX: hyperlink with its target in the relationships', /<w:hyperlink /.test(xml) && /https:\/\/example.com\/report/.test(z['word/_rels/document.xml.rels'].toString('utf8')));
    t.ok('DOCX: a table, a picture and a page break', /<w:tbl>/.test(xml) && /<w:drawing>/.test(xml) && /w:type="page"|w:pageBreakBefore/.test(xml) && Object.keys(z).some((k) => /^word\/media\/.+\.png$/.test(k)), Object.keys(z));
    t.ok('DOCX: list numbering and centered paragraph', /<w:numPr>/.test(xml) && /<w:jc w:val="center"\/>/.test(xml));
    t.ok('DOCX: Letter page size from the dialog', /<w:pgSz w:w="12240" w:h="15840"/.test(xml), (xml.match(/<w:pgSz[^>]*>/) || [])[0]);
    t.ok('DOCX: picture alt text kept', /descr="Bar chart of monthly readers"/.test(xml));
    const { s } = await readBack(r.bytes, 'docx', 'docx');
    t.ok('DOCX read back: headings, marks, link, nested list, table, picture, quote, line, break, code',
      s.h1 === 1 && s.h2 === 2 && s.h3 === 1 && s.strong >= 2 && s.em >= 1 && s.u >= 1 && s.s >= 1 && s.link === 'https://example.com/report' && s.nested === 2 && s.th === 3 && s.img && s.img.src.startsWith('data:image/png') && /chart/i.test(s.img.alt) && s.quote === 1 && s.hr === 1 && s.pb >= 1 && s.pre === 1 && s.olStart === '3' && s.center >= 1, s);
  }

  /* ---------------------------------------------------------------- ODT */
  {
    const r = await exportVia('odt', 'odt', { page: 'a4' });
    t.ok('ODT: downloads', Boolean(r.bytes) && r.bytes.subarray(30, 38).toString() === 'mimetype', r.err);
    const z = unzip(r.bytes);
    t.ok('ODT: content.xml has headings, a table and a picture', /<text:h /.test(z['content.xml'].toString()) && /<table:table /.test(z['content.xml'].toString()) && /<draw:image /.test(z['content.xml'].toString()));
    const { s } = await readBack(r.bytes, 'odt', 'odt');
    t.ok('ODT read back: headings, marks, link, lists, table, picture with alt, quote, line, break',
      s.h1 === 1 && s.h2 === 2 && s.h3 === 1 && s.strong >= 2 && s.u >= 1 && s.s >= 1 && s.link === 'https://example.com/report' && s.nested === 2 && s.th === 3 && s.img && /chart/i.test(s.img.alt) && s.quote === 1 && s.hr === 1 && s.pb >= 1 && s.olStart === '3', s);
  }

  /* ---------------------------------------------------------------- EPUB */
  {
    const r = await exportVia('epub', 'epub');
    t.ok('EPUB: downloads, starts with a stored mimetype', Boolean(r.bytes) && r.bytes.subarray(30, 58).toString() === 'mimetypeapplication/epub+zip', r.err);
    const { s } = await readBack(r.bytes, 'epub', 'epub');
    t.ok('EPUB read back: headings, marks, link, lists, table, picture with alt, quote',
      s.h1 === 1 && s.h2 === 2 && s.strong >= 2 && s.em >= 1 && s.link === 'https://example.com/report' && s.nested === 2 && s.th === 3 && s.img && /chart/i.test(s.img.alt) && s.quote === 1, s);
    t.ok('EPUB: the note mentions page breaks', /Page breaks/.test(r.note), r.note);
  }

  /* ---------------------------------------------------------------- RTF */
  {
    const r = await exportVia('rtf', 'rtf');
    t.ok('RTF: the note lists what RTF loses (list nesting is no longer one of them)', r.loss && !/List nesting/.test(r.note) && /start number/.test(r.note) && /Horizontal lines/.test(r.note) && /alt text/.test(r.note), r.note);
    t.ok('RTF: downloads an RTF file', Boolean(r.bytes) && r.bytes.subarray(0, 5).toString() === '{\\rtf', r.err);
    const { s } = await readBack(r.bytes, 'rtf', 'rtf');
    t.ok('RTF read back keeps nested lists', s.nested === 2, s);
    t.ok('RTF read back: headings, bold, italic, underline, link, table, picture', s.h1 === 1 && s.h2 === 2 && s.strong >= 2 && s.em >= 1 && s.u >= 1 && s.link === 'https://example.com/report' && s.th + s.td >= 9 && Boolean(s.img), s);
  }

  /* ---------------------------------------------------------------- Markdown */
  {
    const r = await exportVia('markdown', 'md');
    t.ok('Markdown: the note lists underline, alignment, page breaks', r.loss && /Underlining/.test(r.note) && /alignment/i.test(r.note) && /Page breaks/.test(r.note), r.note);
    const md = r.bytes ? r.bytes.toString('utf8') : '';
    t.ok('Markdown: headings, bold, link, table, quote in the text', /^# Quarterly report/m.test(md) && /\*\*bold\*\*/.test(md) && /\[link to the full report\]\(https:\/\/example.com\/report\)/.test(md) && /\| *Month *\|/.test(md) && /^> Write the way you talk/m.test(md), md.slice(0, 600));
    t.ok('Markdown: the picture is inside the file, with its alt text', /!\[Bar chart of monthly readers\]\(data:image\/png;base64,/.test(md));
    t.ok('Markdown: nested list indented, numbered list from 3', /^\s{2,}[-*] Most came from search/m.test(md) && /^3\. third/m.test(md), md.slice(0, 900));
    const { s } = await readBack(r.bytes, 'md', 'markdown');
    t.ok('Markdown read back: headings, marks, link, lists, table, picture, quote, code block', s.h1 === 1 && s.h2 === 2 && s.h3 === 1 && s.strong >= 2 && s.em >= 1 && s.s >= 1 && s.link === 'https://example.com/report' && s.nested === 2 && s.th === 3 && Boolean(s.img) && s.quote === 1 && s.pre === 1, s);
  }

  /* ---------------------------------------------------------------- HTML */
  {
    const r = await exportVia('html', 'html');
    const h = r.bytes ? r.bytes.toString('utf8') : '';
    t.ok('HTML: the note says everything is kept', !r.loss, r.note);
    t.ok('HTML: a complete page with the title and A4 page size', /^<!DOCTYPE html>/.test(h) && /<title>Sample report<\/title>/.test(h) && /@page \{ size: 595.3pt 841.9pt/.test(h));
    t.ok('HTML: picture inside the file, no blob: or editor attributes', /<img [^>]*src="data:image\/png;base64,/.test(h) && !/blob:|data-id|contenteditable|ed-doc/.test(h), h.match(/<img[^>]{0,120}/));
    t.ok('HTML: page break written for print', /<div class="page-break" style="page-break-after: always"><\/div>/.test(h));
    const { s } = await readBack(r.bytes, 'html', 'html');
    t.ok('HTML read back by the engine: structure intact', s.h1 === 1 && s.h2 === 2 && s.h3 === 1 && s.nested === 2 && s.th === 3 && Boolean(s.img) && s.quote === 1 && s.hr === 1 && s.pb >= 1, s);
  }

  /* ---------------------------------------------------------------- TXT */
  {
    const r = await exportVia('txt', 'txt');
    const txt = r.bytes ? r.bytes.toString('utf8') : '';
    t.ok('TXT: the note says formatting is lost', r.loss && /All formatting/.test(r.note), r.note);
    t.ok('TXT: words of every part, no markup', /Quarterly report/.test(txt) && /Most came from search/.test(txt) && /February/.test(txt) && /Write the way you talk/.test(txt) && !/<\/?(p|h[1-6]|strong|em|ul|ol|li|table|tr|td|img|a)\b/i.test(txt), txt.slice(0, 500));
    t.ok('TXT: a link keeps its address in brackets', /link to the full report <https:\/\/example.com\/report>/.test(txt));
    t.ok('TXT: list markers as the note promises', /^\s*[-•*] Readers grew/m.test(txt) && /^\s*1\. Publish the spring guide/m.test(txt), txt.slice(0, 700));
    t.ok('TXT: pictures become their alt text as the note promises', /Bar chart of monthly readers/.test(txt), txt);
  }

  /* ---------------------------------------------------------------- PDF */
  {
    const r = await exportVia('pdf', 'pdf', { page: 'a4' });
    t.ok('PDF: the note warns about the larger engine part', /about 10 MB/.test(r.note), r.note);
    t.ok('PDF: downloads a PDF', Boolean(r.bytes) && r.bytes.subarray(0, 5).toString() === '%PDF-', r.err);
    const text = await ev(`(async () => new TextDecoder().decode(await T.engine({ pipeline: { steps: [{ tool: 'pdf.extract-text' }] } }, 'in.pdf', Uint8Array.from(atob(${JSON.stringify(r.bytes.toString('base64'))}), c => c.charCodeAt(0)), ['pdf.extract-text'])))()`);
    t.ok('PDF: the engine reads the words back, including the table', /Quarterly report/.test(text) && /Highlights/.test(text) && /February/.test(text) && /Most came from search/.test(text), text.slice(0, 400));
    const pages = await ev(`(async () => { const u = Uint8Array.from(atob(${JSON.stringify(r.bytes.toString('base64'))}), c => c.charCodeAt(0)); const out = await T.engine({ pipeline: { steps: [{ tool: 'pdf.extract-pages', opts: { pages: '2-' } }] } }, 'in.pdf', u, ['pdf.extract-pages']); return new TextDecoder().decode(await T.engine({ pipeline: { steps: [{ tool: 'pdf.extract-text' }] } }, 'p.pdf', out, ['pdf.extract-text'])); })()`).catch((e) => 'ERR ' + e.message);
    t.ok('PDF: the page break starts a new page (the text after it is on a later page, the title is not)', /On page two/.test(pages) && !/Quarterly report/.test(pages), pages.slice(0, 300));
  }

  /* ---------------------------------------------------------------- notes follow the document */
  {
    await ev(`(() => { T.ed().querySelector('h2').setAttribute('style', 'text-align: center;'); return true; })()`);
    const notes = await ev(`${H}.lossNotes('docx')`);
    t.ok('a centered heading adds a DOCX note (the engine keeps paragraph alignment only)', notes.some((x) => /headings/i.test(x)), notes);
    await ev(`(() => { T.ed().querySelector('h2').removeAttribute('style'); for (const u of T.ed().querySelectorAll('u')) u.replaceWith(...u.childNodes); return true; })()`);
    const md = await ev(`${H}.lossNotes('markdown')`);
    t.ok('with no underline left, the Markdown note stops mentioning it', !md.some((x) => /Underlin/.test(x)), md);
  }

  t.ok('no console errors', b.errors.length === 0, b.errors);
} catch (e) {
  t.ok('suite ran to the end', false, e.stack || e.message);
  if (b.errors.length) console.log('page errors:', b.errors);
} finally {
  b.close();
}
t.done();
