// Document editor, formatting beyond the basics: text colour, highlight, font, size, line spacing, paragraph indent,
// superscript/subscript, page setup (size, orientation, margins), header and footer with page-number fields and
// footnotes. Each is driven through the toolbar or its keyboard shortcut, then exported to DOCX (document.xml,
// header and footnote parts inspected) and ODT and read back with the engine. Also: undo, session restore and
// hostile style values.
// Usage: PORT=8163 node site/scripts/dev/doc-editor-format.mjs
import fs from 'node:fs';
import path from 'node:path';
import { openEditor, reporter, H, MOD, mods, sleep } from './doc-editor-lib.mjs';
import { PAGE_HELPERS } from './doc-editor-helpers.mjs';
import { unzip } from './doc-editor-fixtures.mjs';

const t = reporter('doc-editor format');
const b = await openEditor({ width: 1400, height: 900 });
const ev = (x) => b.ev(x);
const html = () => ev('T.html()');

async function exportVia(fmt, ext) {
  await b.key('e', MOD);
  await b.until(`document.querySelector('dialog.ed-doc-dlg--export[open] .ed-doc-fmt')`, 5000, 'export dialog');
  await ev(`document.querySelector('.ed-doc-fmt[data-fmt="${fmt}"]').click()`);
  const note = await ev(`document.querySelector('dialog[open] .ed-doc-note').innerText`);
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
  return { bytes, note, err };
}
/** The engine's HTML for exported bytes, parsed in the page. */
const readBack = (bytes, ext, fmt) => ev(`T.toHtml(${JSON.stringify(bytes.toString('base64'))}, '${ext}', '${fmt}')`);
const parse = (src, fn) => ev(`(() => { const d = new DOMParser().parseFromString(${JSON.stringify(src)}, 'text/html'); return (${fn})(d); })()`);

const pick = async (cmd, sel) => { await ev(`T.tb('${cmd}').click()`); await b.until(`document.querySelector('.ed-doc-pop ${sel}')`, 3000, cmd + ' popover'); await ev(`document.querySelector('.ed-doc-pop ${sel}').click()`); await sleep(80); };
const menuPick = async (cmd, label) => { await ev(`T.tb('${cmd}').click()`); await b.until(`document.querySelector('.ed-doc-pop [role^=menuitem]')`, 3000, cmd + ' menu'); await ev(`[...document.querySelectorAll('.ed-doc-pop [role^=menuitem]')].find(x => x.textContent.trim() === ${JSON.stringify(label)}).click()`); await sleep(80); };

try {
  await ev(PAGE_HELPERS);
  await ev(`[...document.querySelectorAll('.ed-doc-empty .ed-fr-start button')].find(x=>/blank/i.test(x.textContent)).click()`);
  await b.until(`${H}.state.open`);
  await b.typeKeys('Colour words here. Marked words here. Serif words here. Large words here.\nSecond paragraph spaced out.\nThird paragraph indented.\nWater H2O and x2 squared.');
  await sleep(200);

  /* ---------------------------------------------------------------- run styles through the toolbar */
  await ev(`T.sel('Colour words')`);
  await pick('color', '.ed-doc-sw[data-color="#e00000"]');
  let h = await html();
  t.ok('text colour: a swatch colours the selection', /<span class="ed-doc-st" style="color: #e00000">Colour words<\/span>/.test(h), h);
  t.ok('text colour: the toolbar swatch shows the colour at the caret', await ev(`(T.sel('Colour words'), new Promise(r => setTimeout(() => r(getComputedStyle(T.tb('color')).getPropertyValue('--swc').trim()), 120)))`) === '#e00000');

  await ev(`T.sel('Marked words')`);
  await pick('highlight', '.ed-doc-sw[data-color="#ffff00"]');
  h = await html();
  t.ok('highlight: a swatch marks the selection', /<span class="ed-doc-st" style="background-color: #ffff00">Marked words<\/span>/.test(h), h);

  await ev(`T.sel('Serif words')`);
  await menuPick('font', 'Georgia');
  h = await html();
  t.ok('font: the menu sets the font family with a fallback', /<span class="ed-doc-st" style="font-family: Georgia, serif">Serif words<\/span>/.test(h), h);
  t.ok('font: the toolbar names the font at the caret', await ev(`(T.sel('Serif words'), new Promise(r => setTimeout(() => r(document.querySelector('.ed-doc-fontlbl').textContent), 120)))`) === 'Georgia');

  await ev(`T.sel('Large words')`);
  await ev(`(() => { const i = document.querySelector('.ed-doc-sizein'); i.focus(); i.value = '18'; return true; })()`);
  await b.key('Enter');
  await sleep(120);
  h = await html();
  t.ok('size: typing 18 in the size box and Enter sets 18 pt', /<span class="ed-doc-st" style="font-size: 18pt">Large words<\/span>/.test(h), h);
  await ev(`T.sel('Large words')`);
  await b.key('.', mods('meta', 'shift'));
  await sleep(120);
  h = await html();
  t.ok('size: ⇧⌘. steps the size up to the next size', /style="font-size: (20|24)pt">Large words/.test(h), h);
  t.ok('size: the size box follows the caret', await ev(`(T.sel('Large words'), new Promise(r => setTimeout(() => r(document.querySelector('.ed-doc-sizein').value), 120)))`) !== '12');

  // Two styles on one run collapse into one span, in a fixed order.
  await ev(`T.sel('Colour words')`);
  await pick('highlight', '.ed-doc-sw[data-color="#b6f5a3"]');
  h = await html();
  t.ok('colour and highlight on the same words share one span', /<span class="ed-doc-st" style="color: #e00000; background-color: #b6f5a3">Colour words<\/span>/.test(h), h);

  // Automatic removes the colour again; undo brings it back.
  await ev(`T.sel('Colour words')`);
  await ev(`T.tb('color').click()`);
  await b.until(`T.popButton('Automatic')`, 3000, 'colour pop');
  await ev(`T.popButton('Automatic').click()`);
  await sleep(80);
  h = await html();
  t.ok('Automatic removes the text colour and keeps the highlight', /<span class="ed-doc-st" style="background-color: #b6f5a3">Colour words<\/span>/.test(h), h);
  await b.key('z', MOD);
  await sleep(120);
  t.ok('undo brings the colour back', /color: #e00000; background-color: #b6f5a3">Colour words/.test(await html()), await html());

  // Clear formatting lifts the styled run.
  await ev(`T.sel('Marked words')`);
  await b.key('\\', MOD);
  await sleep(100);
  t.ok('clear formatting removes highlight spans', /<span[^>]*>Colour words<\/span> here\. Marked words here\./.test(await html()), await html());
  await b.key('z', MOD);
  await sleep(100);

  /* ---------------------------------------------------------------- paragraph spacing and indent */
  await ev(`T.sel('Second paragraph')`);
  await menuPick('spacing', '1.5');
  h = await html();
  t.ok('line spacing: 1.5 from the menu', /<p style="line-height: 1.5;">Second paragraph spaced out.<\/p>/.test(h), h);
  await ev(`T.sel('Third paragraph', 0, 'start')`);
  await b.key(']', MOD);
  await b.key(']', MOD);
  await sleep(100);
  h = await html();
  t.ok('indent: ⌘] twice indents a plain paragraph by 72 pt', /<p style="margin-left: 72pt;">Third paragraph indented.<\/p>/.test(h), h);
  await b.key('[', MOD);
  await sleep(100);
  t.ok('outdent: ⌘[ takes one step back', /<p style="margin-left: 36pt;">Third paragraph/.test(await html()), await html());

  /* ---------------------------------------------------------------- superscript and subscript */
  await ev(`(() => { const ok = T.sel('H2O'); const s = getSelection(); const n = s.anchorNode; s.setBaseAndExtent(n, s.anchorOffset + 1, n, s.anchorOffset + 2); return ok; })()`);
  await b.key(',', MOD);
  await sleep(80);
  await ev(`(() => { const ok = T.sel('x2'); const s = getSelection(); const n = s.anchorNode; s.setBaseAndExtent(n, s.anchorOffset + 1, n, s.anchorOffset + 2); return ok; })()`);
  await ev(`T.tb('sup').click()`);
  await sleep(80);
  h = await html();
  t.ok('subscript with ⌘, and superscript from the toolbar', /H<sub>2<\/sub>O/.test(h) && /x<sup>2<\/sup>/.test(h), h);
  t.ok('the superscript button shows pressed inside a superscript', await ev(`(T.sel('2', 1), new Promise(r => setTimeout(() => r(T.pressed('sup')), 120)))`));

  /* ---------------------------------------------------------------- footnotes */
  await ev(`T.sel('Second paragraph spaced out.', 0, 'end')`);
  await b.key('f', mods('meta', 'alt'));
  await b.until(`document.querySelector('.ed-doc-pop .ed-doc-notein')`, 3000, 'note editor');
  t.ok('⌥⌘F inserts footnote 1 and opens its editor', await ev(`T.ed().querySelectorAll('sup.ed-doc-fn').length === 1 && T.ed().querySelector('sup.ed-doc-fn').textContent === '1' && document.activeElement.matches('.ed-doc-notein')`));
  await ev(`(() => { const ta = document.querySelector('.ed-doc-notein'); ta.value = 'Measured in 2026.'; return true; })()`);
  await b.key('Enter');
  await sleep(120);
  t.ok('the note list under the page is plain text, not boxed like a dialog note', await ev(`(() => { const n = document.querySelector('.ed-doc-notes-list button'); const c = getComputedStyle(n); return c.display === 'flex' && c.borderTopWidth === '0px'; })()`));
  t.ok('the note text is stored and listed under the page', await ev(`T.ed().querySelector('sup.ed-doc-fn').getAttribute('data-note') === 'Measured in 2026.' && /Measured in 2026/.test(document.querySelector('.ed-doc-notes').textContent)`));
  await ev(`T.sel('Colour words', 0, 'start')`);
  await ev(`T.tb('footnote').click()`);
  await b.until(`document.querySelector('.ed-doc-pop .ed-doc-notein')`, 3000, 'second note');
  await ev(`(() => { document.querySelector('.ed-doc-notein').value = 'An earlier note.'; return true; })()`);
  await b.key('Enter');
  await sleep(150);
  t.ok('a note added earlier in the text renumbers the others', await ev(`[...T.ed().querySelectorAll('sup.ed-doc-fn')].map(n => n.textContent + ':' + n.getAttribute('data-note')).join('|')`) === '1:An earlier note.|2:Measured in 2026.');
  await ev(`T.ed().querySelector('sup.ed-doc-fn').click()`);
  await b.until(`document.querySelector('.ed-doc-pop .ed-doc-notein')`, 3000, 'note reopen');
  await ev(`T.popButton('Delete').click()`);
  await sleep(120);
  t.ok('clicking a note opens it; Delete removes it and renumbers', await ev(`[...T.ed().querySelectorAll('sup.ed-doc-fn')].map(n => n.textContent).join(',')`) === '1');
  await b.key('z', MOD);
  await sleep(120);
  t.ok('undo restores the deleted note', await ev(`T.ed().querySelectorAll('sup.ed-doc-fn').length`) === 2);

  /* ---------------------------------------------------------------- header and footer */
  await ev(`T.tb('headfoot').click()`);
  await b.until(`T.dialog() && T.dialog().querySelector('.ed-doc-hfedit')`, 3000, 'header dialog');
  await b.typeKeys('Quarterly report');
  await ev(`[...T.dialog().querySelectorAll('.ed-doc-chip')].find(x => /Page 1 of 3/.test(x.textContent)).click()`);
  await ev(`T.dialogButton('Apply').click()`);
  await sleep(150);
  t.ok('header text shows in the top margin', await ev(`document.querySelector('.ed-doc-hf--head').textContent === 'Quarterly report' && !document.querySelector('.ed-doc-hf--head').hidden`));
  t.ok('footer preset: Page # of # with two fields, right aligned', await ev(`(() => { const f = document.querySelector('.ed-doc-hf--foot'); return !f.hidden && f.querySelectorAll('.oxi-field[data-field=page-number]').length === 1 && f.querySelectorAll('.oxi-field[data-field=page-count]').length === 1 && f.querySelector('p').style.textAlign === 'right'; })()`));
  await b.key('z', MOD);
  await sleep(120);
  t.ok('undo removes the header and footer in one step', await ev(`document.querySelector('.ed-doc-hf--head').hidden && document.querySelector('.ed-doc-hf--foot').hidden`));
  await b.key('z', mods('meta', 'shift'));
  await sleep(120);
  t.ok('redo puts them back', await ev(`document.querySelector('.ed-doc-hf--head').textContent === 'Quarterly report'`));

  /* ---------------------------------------------------------------- page setup */
  await ev(`T.tb('pagesetup').click()`);
  await b.until(`T.dialog() && T.dialog().querySelector('.ed-doc-pspv')`, 3000, 'page setup');
  await ev(`(() => { const d = T.dialog(); const seg = (l, v) => [...d.querySelectorAll('.ed-doc-segs')].find(g => g.getAttribute('aria-label') === l).querySelector('[data-v="' + v + '"]').click(); seg('Paper size', 'letter'); seg('Orientation', 'landscape'); seg('Margins', 'narrow'); return true; })()`);
  t.ok('page setup preview turns landscape', await ev(`(() => { const p = T.dialog().querySelector('.ed-doc-pspv'); return parseFloat(p.style.width) > parseFloat(p.style.height); })()`));
  await ev(`(() => { const i = T.dialog().querySelectorAll('.ed-doc-psm input')[0]; i.value = '30'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  t.ok('margins that leave no room are refused (the dialog opened on A4, so the fields are in cm)', await ev(`T.dialogButton('Apply').disabled && /no room/.test(T.dialog().textContent)`));
  await ev(`(() => { const i = T.dialog().querySelectorAll('.ed-doc-psm input')[0]; i.value = '1.27'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await ev(`T.dialogButton('Apply').click()`);
  await sleep(150);
  const pg = await ev(`(() => { const r = T.root(); const p = document.querySelector('.ed-doc-page').getBoundingClientRect(); return { page: r.dataset.page, orient: r.dataset.orient, w: Math.round(p.width), ml: r.style.getPropertyValue('--ed-ml') }; })()`);
  t.ok('the page turns Letter landscape (11 in wide) with narrow margins', pg.page === 'letter' && pg.orient === 'landscape' && pg.w === 1056 && pg.ml === '48px', pg);

  /* ---------------------------------------------------------------- HTML export */
  const xh = await ev(`${H}.exportHtml(true)`);
  t.ok('HTML export: @page has the size and margins', /@page \{ size: 792pt 612pt; margin: 36pt 36pt 36pt 36pt; \}/.test(xh), xh.match(/@page[^}]*\}/));
  t.ok('HTML export: header, footer and page fields', /<header class="oxi-header"><p>Quarterly report<\/p><\/header>/.test(xh) && /<footer class="oxi-footer"><p style="text-align: right;">Page <span class="oxi-field" data-field="page-number">#<\/span> of <span class="oxi-field" data-field="page-count">#<\/span><\/p><\/footer>/.test(xh), (xh.match(/<header[\s\S]*?<\/header>|<footer[\s\S]*?<\/footer>/g) || []).join(' '));
  t.ok('HTML export: footnotes as references and a list', /<sup><a class="footnote-ref" href="#fn1" id="fnref1">1<\/a><\/sup>/.test(xh) && /<section class="footnotes"[^>]*><ol><li id="fn1"><p>An earlier note\.<\/p><\/li><li id="fn2"><p>Measured in 2026\.<\/p><\/li><\/ol><\/section>/.test(xh), (xh.match(/<section class="footnotes"[\s\S]*?<\/section>/) || [''])[0]);
  t.ok('HTML export: no editor classes or contenteditable left', !/ed-doc-st|ed-doc-fn|contenteditable/.test(xh));

  /* ---------------------------------------------------------------- DOCX */
  {
    const r = await exportVia('docx', 'docx');
    t.ok('DOCX: exports', Boolean(r.bytes) && !r.err, r.err);
    const z = unzip(r.bytes);
    const doc = z['word/document.xml'].toString('utf8');
    t.ok('DOCX: text colour and highlight', /<w:color w:val="E00000"\/>/i.test(doc) && /w:fill="B6F5A3"|w:highlight/i.test(doc), (doc.match(/<w:rPr>[\s\S]{0,200}?Colour/) || [''])[0]);
    t.ok('DOCX: font family and size', /w:ascii="Georgia"/.test(doc) && /<w:sz w:val="(40|48)"\/>/.test(doc), (doc.match(/<w:rFonts[^>]*>/) || [''])[0]);
    t.ok('DOCX: 1.5 line spacing and a 36 pt indent', /<w:spacing[^>]*w:line="360"/.test(doc) && /<w:ind w:left="720"/.test(doc), (doc.match(/<w:spacing[^>]*>|<w:ind[^>]*>/g) || []).join(' '));
    t.ok('DOCX: Letter landscape with 0.5 in margins', /<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"\/>/.test(doc) && /<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/.test(doc), (doc.match(/<w:pgSz[^>]*>|<w:pgMar[^>]*>/g) || []).join(' '));
    const hdr = Object.keys(z).filter((k) => /^word\/header\d*\.xml$/.test(k)).map((k) => z[k].toString('utf8')).join('');
    const ftr = Object.keys(z).filter((k) => /^word\/footer\d*\.xml$/.test(k)).map((k) => z[k].toString('utf8')).join('');
    t.ok('DOCX: header part with the header text', /Quarterly report/.test(hdr), hdr.slice(0, 300));
    t.ok('DOCX: footer part with PAGE and NUMPAGES fields', /PAGE/.test(ftr) && /NUMPAGES/.test(ftr), ftr.slice(0, 400));
    t.ok('DOCX: footnotes part with both notes', /An earlier note\./.test((z['word/footnotes.xml'] || '').toString()) && /Measured in 2026\./.test((z['word/footnotes.xml'] || '').toString()));
    t.ok('DOCX: sub- and superscript', /<w:vertAlign w:val="subscript"\/>/.test(doc) && /<w:vertAlign w:val="superscript"\/>/.test(doc));

    // Open the exported file again in the editor: everything comes back.
    await ev(`T.openBytes(${JSON.stringify(r.bytes.toString('base64'))}, 'again.docx')`);
    await sleep(150);
    if (await ev(`Boolean(T.dialogButton('Open'))`)) await ev(`T.dialogButton('Open').click()`);
    await b.until(`${H}.state.name === 'again'`, 20000, 'reopen docx');
    await sleep(300);
    h = await html();
    const back = await ev(`(() => ({ head: (document.querySelector('.ed-doc-hf--head') || {}).textContent, fields: document.querySelectorAll('.ed-doc-hf--foot .oxi-field').length, notes: [...T.ed().querySelectorAll('sup.ed-doc-fn')].map(n => n.getAttribute('data-note')), page: T.root().dataset.page, orient: T.root().dataset.orient, ml: T.root().style.getPropertyValue('--ed-ml') }))()`);
    t.ok('DOCX reopened: colour, highlight, font and size', /color: #e00000/.test(h) && /background-color: #(b6f5a3|ffff00)/.test(h) && /font-family: Georgia, serif/.test(h) && /font-size: (20|24)pt/.test(h), h);
    t.ok('DOCX reopened: spacing, indent, sub and sup', /line-height: 1.5/.test(h) && /margin-left: 36pt/.test(h) && /<sub>2<\/sub>/.test(h) && /<sup>2<\/sup>/.test(h), h);
    t.ok('DOCX reopened: header, footer fields and footnotes', back.head === 'Quarterly report' && back.fields === 2 && back.notes.join('|') === 'An earlier note.|Measured in 2026.', back);
    t.ok('DOCX reopened: Letter landscape, narrow margins', back.page === 'letter' && back.orient === 'landscape' && back.ml === '48px', back);
  }

  /* ---------------------------------------------------------------- ODT */
  {
    const r = await exportVia('odt', 'odt');
    t.ok('ODT: exports', Boolean(r.bytes) && !r.err, r.err);
    const back = await readBack(r.bytes, 'odt', 'odt');
    const s = await parse(back, `(d) => ({ fg: /color:\\s*#e00000/i.test(d.body.innerHTML), ff: /Georgia/.test(d.body.innerHTML), lh: /line-height/.test(d.body.innerHTML), head: (d.querySelector('header') || {}).textContent || '', field: d.querySelectorAll('footer .oxi-field, footer [data-field]').length, notes: d.querySelectorAll('section.footnotes li, .footnotes li').length, page: (d.head.innerHTML.match(/@page[^}]*}/) || [''])[0] })`);
    t.ok('ODT read back: colour, font, spacing, header, footer fields, notes, landscape page', s.fg && s.ff && s.lh && /Quarterly report/.test(s.head) && s.field === 2 && s.notes === 2 && /792pt 612pt/.test(s.page), s);
  }

  /* ---------------------------------------------------------------- session restore */
  await ev(`${H}.save()`);
  await b.reload();
  await b.until(`document.querySelector('.ed-doc') && document.querySelector('.ed-doc').oxiDoc && document.querySelector('.ed-doc').oxiDoc.state.open`, 20000, 'restore');
  await ev(PAGE_HELPERS);
  await sleep(300);
  const rs = await ev(`(() => ({ head: (document.querySelector('.ed-doc-hf--head') || {}).textContent, notes: T.ed().querySelectorAll('sup.ed-doc-fn').length, page: T.root().dataset.page, orient: T.root().dataset.orient, color: /color: #e00000/.test(T.html()) }))()`);
  t.ok('after a reload: header, notes, page setup and colours are restored', rs.head === 'Quarterly report' && rs.notes === 2 && rs.page === 'letter' && rs.orient === 'landscape' && rs.color, rs);

  /* ---------------------------------------------------------------- hostile and foreign styles */
  const s1 = await ev(`${H}.sanitizeToHtml('<p><span style="color: expression(alert(1)); font-family: url(https://evil.example/f.woff); font-size: 900px; background: url(javascript:alert(2))">x</span><span style="color: #000; background-color: white">plain</span><font color="lime" face="Courier New">code-ish</font></p>').html`);
  t.ok('hostile style values are dropped, black text and white backgrounds are not stored', !/expression|url|evil|900|javascript/.test(s1) && /<p>x(<span class="ed-doc-st"[^>]*>)?plain/.test(s1.replace('</span>', '')) && !/color: #000/.test(s1), s1);
  const s2 = await ev(`(() => { const d = document.createElement('div'); d.innerHTML = '<p style="line-height: 7; margin-left: 9000pt">Wide</p><h2 style="font-size: 40pt">Head</h2>'; return ${H}.sanitizeToHtml(d.innerHTML).html; })()`);
  t.ok('spacing and indent are clamped; heading size is not stored as a run size', !/line-height: 7/.test(s2) && !/9000/.test(s2) && !/40pt/.test(s2), s2);

  // A note in a heading does not leak its number into the outline.
  await ev(`(() => { T.ed().insertAdjacentHTML('afterbegin', '<h2>Results</h2>'); return true; })()`);
  await ev(`T.sel('Results', 0, 'end')`);
  await ev(`T.tb('footnote').click()`);
  await b.until(`document.querySelector('.ed-doc-pop .ed-doc-notein')`, 3000, 'heading note');
  await b.key('Escape');
  await sleep(300);
  t.ok('a footnote in a heading leaves the outline title alone', await ev(`[...document.querySelectorAll('.ed-doc-oitem')].map(x => x.textContent).includes('Results')`), await ev(`[...document.querySelectorAll('.ed-doc-oitem')].map(x => x.textContent)`));

  t.ok('no page errors', b.errors.length === 0, b.errors);
} catch (e) {
  t.ok('suite ran to the end', false, String(e && e.stack || e));
} finally {
  b.close();
  t.done();
}
