// Document editor, round 2 writing tools: templates (letter, résumé, report), a table of contents built from the
// headings (insert, update, follow a line), list styles (numbers, letters, Roman, bullets, outline and legal levels,
// start number), find and replace with patterns ($1 groups), a word goal, and picture cropping. Each is driven
// through the toolbar, menus and dialogs, then exported through the export dialog and the file is parsed back
// (DOCX numbering.xml and document.xml, Markdown text, HTML ids, the cropped PNG's own size). Also: undo, session
// restore, hostile pasted HTML, and the same tools on a 390 px phone in the dark.
// Usage: BASE=http://localhost:8400/ node site/scripts/dev/doc-editor-writing.mjs
import fs from 'node:fs';
import path from 'node:path';
import { openEditor, launch, reporter, H, MOD, sleep, EDITOR_URL } from './doc-editor-lib.mjs';
import { PAGE_HELPERS } from './doc-editor-helpers.mjs';
import { unzip } from './doc-editor-fixtures.mjs';

const t = reporter('doc-editor writing');
let b = await openEditor({ width: 1400, height: 900 });
let ev = (x) => b.ev(x);
const html = () => ev('T.html()');
const clearToasts = () => ev(`(document.querySelectorAll('.sx-toast').forEach(x => x.remove()), true)`);

async function exportVia(fmt, ext) {
  await clearToasts();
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
  return { bytes, note, err, name };
}
const readBack = (bytes, ext, fmt) => ev(`T.toHtml(${JSON.stringify(bytes.toString('base64'))}, '${ext}', '${fmt}')`);
const parse = (src, fn) => ev(`(() => { const d = new DOMParser().parseFromString(${JSON.stringify(src)}, 'text/html'); return (${fn})(d); })()`);
async function menu(cmd, label) {
  await ev(`(document.querySelector('.ed-doc-pop') && document.body.click(), true)`);
  await b.clickSel(`.ed-doc-tb[data-cmd="${cmd}"]`);
  await b.until(`T.pop()`, 3000, cmd + ' menu');
  const has = await ev(`Boolean(T.popButton(${JSON.stringify(label)}))`);
  if (!has) { const items = await ev(`[...T.pop().querySelectorAll('button')].map(x => x.textContent.trim()).join(' | ')`); await b.key('Escape'); throw new Error(`no "${label}" in the ${cmd} menu: ${items}`); }
  await ev(`T.popButton(${JSON.stringify(label)}).click()`);
  await sleep(150);
}
const newBlank = async () => {
  await ev(`document.querySelector('.ed-doc-newbtn, [data-fr="new"]') ? 1 : 0`);
  await ev(`${H}.state.open ? 0 : 1`);
};
/** PNG width and height from its IHDR. */
const pngSize = (buf) => (buf.subarray(1, 4).toString() === 'PNG' ? { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) } : null);

try {
  await ev(PAGE_HELPERS);

  /* ------------------------------------------------------------ templates */
  const tpls = await ev(`[...document.querySelectorAll('.ed-doc-empty .ed-doc-tpl')].map(x => x.dataset.tpl + ':' + x.querySelector('b').textContent)`);
  t.ok('empty page offers three templates: letter, résumé, report', JSON.stringify(tpls) === JSON.stringify(['letter:Letter', 'resume:Résumé', 'report:Report']), tpls);
  await b.clickSel('.ed-doc-empty .ed-doc-tpl[data-tpl="letter"]');
  await b.until(`${H}.state.open`);
  const letter = await html();
  t.ok('Letter template: addresses, a dated line, greeting and sign-off', /Dear Recipient Name,/.test(letter) && /Yours sincerely,/.test(letter) && /\d{1,2} [A-Z][a-z]+ \d{4}/.test(letter) && (letter.match(/<br>/g) || []).length >= 6, letter.slice(0, 300));
  t.ok('Letter template: named "Letter"', (await ev(`${H}.state.name`)) === 'Letter');
  // New from the header: the dialog offers blank and the three templates
  await ev(`[...document.querySelectorAll('button')].find(x => /New document/.test(x.getAttribute('aria-label') || x.title || x.textContent)).click()`);
  await b.until(`T.dialog() && T.dialog().querySelector('.ed-doc-tpl')`, 3000, 'new dialog');
  const newOpts = await ev(`[...T.dialog().querySelectorAll('.ed-doc-tpl')].map(x => x.dataset.tpl)`);
  t.ok('New asks first and offers Blank, Letter, Résumé and Report', /Start a new document/.test(await ev('T.dialog().textContent')) && newOpts.join() === 'blank,letter,resume,report' && Boolean(await ev(`T.dialogButton('Clear and start new')`)), newOpts);
  await ev(`T.dialog().querySelector('.ed-doc-tpl[data-tpl="resume"]').click()`);
  await ev(`T.dialogButton('Clear and start new').click()`);
  await sleep(300);
  const resume = await html();
  t.ok('Résumé template: name heading, Experience/Education/Skills, bullet points', /<h1[^>]*>Your Name<\/h1>/.test(resume) && /<h2[^>]*>Experience<\/h2>/.test(resume) && /<h2[^>]*>Skills<\/h2>/.test(resume) && (resume.match(/<li>/g) || []).length >= 5, resume.slice(0, 300));
  {
    const r = await exportVia('docx', 'docx');
    const xml = unzip(r.bytes)['word/document.xml'].toString();
    t.ok('Résumé exports to Word with nothing lost: headings and list items in document.xml', /kept/.test(r.note) && !/will not survive|lost|dropped/i.test(r.note) && (xml.match(/w:pStyle w:val="Heading2"/g) || []).length === 4 && (xml.match(/<w:numPr>/g) || []).length >= 5 && /Your Name/.test(xml), r.note);
  }

  /* ------------------------------------------------------------ table of contents */
  await ev(`[...document.querySelectorAll('button')].find(x => /New document/.test(x.getAttribute('aria-label') || x.title || x.textContent)).click()`);
  await b.until(`T.dialog() && T.dialog().querySelector('.ed-doc-tpl')`, 3000, 'new dialog');
  await ev(`T.dialog().querySelector('.ed-doc-tpl[data-tpl="report"]').click()`);
  await ev(`T.dialogButton('Clear and start new').click()`);
  await sleep(300);
  let rep = await html();
  const tocOk = (src) => parse(src, `(d) => { const links = [...d.querySelectorAll('p > a[href^="#"]')]; return { n: links.length, bad: links.filter(a => { const h = d.getElementById(a.getAttribute('href').slice(1)); return !h || !/^H[1-6]$/.test(h.tagName) || h.textContent.trim() !== a.textContent.trim(); }).map(a => a.getAttribute('href')) }; }`);
  let toc = await tocOk(rep);
  t.ok('Report template: 7 contents lines, each linked to its heading', toc.n === 7 && toc.bad.length === 0, toc);
  // add a heading at the end, then Update
  await ev(`T.caretEnd('p')`);
  await b.key('Enter');
  await b.typeKeys('Appendix: raw data');
  await ev(`${H}.setBlockType('h2')`);
  await b.key('Enter');
  await b.typeKeys('Tables and sources.');
  await sleep(250);
  // a heading renamed: Update must follow it
  await ev(`T.sel('Background')`); // the contents line comes first; the heading is the second "Background"
  await ev(`T.sel('Background', 1)`);
  await b.insert('Context');
  await sleep(250);
  const menuState = async () => { await b.clickSel('.ed-doc-tb[data-cmd="toc"]'); await b.until('T.pop()', 3000); const s = await ev(`[...T.pop().querySelectorAll('button')].map(x => x.textContent.trim() + (x.disabled ? ':off' : ':on')).join('|')`); await b.key('Escape'); await sleep(80); return s; };
  t.ok('Table of contents menu: Insert and Update (on: there is one)', (await menuState()) === 'Insert table of contents:on|Update table of contents:on');
  await menu('toc', 'Update table of contents');
  rep = await html();
  toc = await tocOk(rep);
  const tocTexts = await parse(rep, `(d) => [...d.querySelectorAll('p > a[href^="#"]')].map(a => a.textContent + '>' + a.getAttribute('href') + (a.parentElement.style.marginLeft ? '+' : ''))`);
  t.ok('Update: the new heading is added and the renamed one follows; every line still links to a heading', toc.n === 8 && toc.bad.length === 0 && tocTexts.includes('Appendix: raw data>#appendix-raw-data') && tocTexts.includes('Context>#background') && tocTexts.includes('Finding one>#finding-one+'), tocTexts);
  t.ok('Update is one undo step', await (async () => { await ev(`${H}.undo()`); const a = await tocOk(await html()); await ev(`${H}.redo()`); const z = await tocOk(await html()); return a.n === 7 && z.n === 8; })());
  // follow a line: Go to in the link bubble, then Cmd-click
  await ev(`T.sel('Finding two', 0, 'start')`);
  await sleep(250);
  t.ok('Link bubble on a contents line has Go to', await ev(`Boolean(document.querySelector('.ed-doc-linkbub:not([hidden]) .ed-doc-golink'))`));
  await b.clickSel('.ed-doc-linkbub .ed-doc-golink');
  await sleep(300);
  t.ok('Go to puts the caret in the heading', (await ev(`(() => { let n = getSelection().anchorNode; while (n && !(n.nodeType === 1 && /^H[1-6]$/.test(n.tagName))) n = n.parentNode; return n ? n.tagName + ':' + n.textContent : null; })()`)) === 'H3:Finding two');
  {
    const c = await ev(`(() => { const a = [...T.ed().querySelectorAll('p > a')].find(x => x.textContent === 'Appendix: raw data'); a.scrollIntoView({ block: 'center' }); const r = a.getBoundingClientRect(); return { x: r.left + 8, y: r.top + r.height / 2 }; })()`);
    await b.click(c.x, c.y, { modifiers: MOD });
    await sleep(300);
    t.ok(`${MOD === 4 ? '⌘' : 'Ctrl'}-click on a contents line jumps to its heading`, (await ev(`(() => { let n = getSelection().anchorNode; while (n && !(n.nodeType === 1 && /^H[1-6]$/.test(n.tagName))) n = n.parentNode; return n ? n.textContent : null; })()`)) === 'Appendix: raw data');
  }
  // Insert a second contents block in a fresh place: from headings only
  await ev(`T.caretEnd('p')`);
  await b.key('Enter');
  await menu('toc', 'Insert table of contents');
  toc = await tocOk(await html());
  t.ok('Insert adds a full contents block at the caret (now 16 lines, all linked)', toc.n === 16 && toc.bad.length === 0, toc);
  await ev(`${H}.undo()`);
  {
    const r = await exportVia('html', 'html');
    const src = r.bytes.toString('utf8');
    const res = await tocOk(src);
    t.ok('HTML export: headings carry ids and all 8 contents links resolve', res.n === 8 && res.bad.length === 0 && /<h2 id="appendix-raw-data">/.test(src), res);
  }
  {
    const r = await exportVia('markdown', 'md');
    const md = r.bytes.toString('utf8');
    // GitHub's slug of "## Appendix: raw data" is appendix-raw-data
    t.ok('Markdown export: contents links use the slugs GitHub and pandoc give the headings', /\[Appendix: raw data\]\(#appendix-raw-data\)/.test(md) && /^## Appendix: raw data$/m.test(md) && /\[Finding one\]\(#finding-one\)/.test(md) && /^### Finding one$/m.test(md), md.slice(0, 400));
  }
  {
    const r = await exportVia('docx', 'docx');
    const xml = unzip(r.bytes)['word/document.xml'].toString();
    const targets = new Set((xml.match(/<w:bookmarkStart [^>]*w:name="[^"]*"/g) || []).map((m) => m.match(/w:name="([^"]*)"/)[1]));
    const anchors = (xml.match(/<w:hyperlink w:anchor="[^"]+"/g) || []).map((m) => m.match(/w:anchor="([^"]+)"/)[1]);
    t.ok('DOCX export: all 8 contents lines link to a bookmark that exists', anchors.length === 8 && new Set(anchors).size === 8 && anchors.every((a) => targets.has(a)), { anchors, targets: [...targets] });
    t.ok('DOCX export: the dialog has no loss to report about the contents', !/table of contents/i.test(r.note), r.note);
  }
  {
    const r = await exportVia('odt', 'odt');
    const xml = unzip(r.bytes)['content.xml'].toString();
    const targets = new Set((xml.match(/<text:bookmark(?:-start)? [^>]*text:name="[^"]*"/g) || []).map((m) => m.match(/text:name="([^"]*)"/)[1]));
    const hrefs = (xml.match(/xlink:href="#[^"]+"/g) || []).map((m) => m.slice(13, -1));
    t.ok('ODT export: all 8 contents lines link to a bookmark that exists', hrefs.length === 8 && hrefs.every((a) => targets.has(a)), { hrefs, targets: [...targets] });
    t.ok('ODT export: the dialog has no loss to report about the contents', !/table of contents/i.test(r.note), r.note);
  }
  {
    const r = await exportVia('pdf', 'pdf');
    const raw = r.bytes.toString('latin1');
    t.ok('PDF export: contents lines are clickable (link annotations)', (raw.match(/\/Subtype\s*\/Link/g) || []).length >= 8, { links: (raw.match(/\/Subtype\s*\/Link/g) || []).length, objstm: /ObjStm/.test(raw), note: r.note });
  }
  t.ok('no TOC: Insert says to add headings first', await (async () => {
    await ev(`[...document.querySelectorAll('button')].find(x => /New document/.test(x.getAttribute('aria-label') || x.title || x.textContent)).click()`);
    await b.until(`T.dialog()`, 3000);
    await ev(`T.dialogButton('Clear and start new').click()`);
    await sleep(200);
    await b.typeKeys('No headings here.');
    await clearToasts();
    await menu('toc', 'Insert table of contents');
    await sleep(200);
    return /Add some headings first/.test(await ev(`[...document.querySelectorAll('.sx-toast')].map(x => x.textContent).join('|')`)) && !(await html()).includes('href="#');
  })());

  /* ------------------------------------------------------------ list styles */
  await ev(`T.caretEnd('p')`);
  await b.key('Enter');
  await b.typeKeys('Plan\nBudget\nRisks');
  await ev(`(() => { T.sel('Plan', 0, 'start'); const s = getSelection(); const w = document.createTreeWalker(T.ed(), NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) if (n.data === 'Risks') break; s.extend(n, 5); return true; })()`);
  await menu('liststyle', 'i. ii. iii.');
  let src = await html();
  t.ok('List style on plain paragraphs makes a list with that numbering (i. ii. iii.)', /<ol style="list-style-type: lower-roman;"><li>Plan<\/li><li>Budget<\/li><li>Risks<\/li><\/ol>/.test(src), src);
  t.ok('the page draws it: the first marker is "i."', await ev(`getComputedStyle(T.ed().querySelector('ol')).listStyleType === 'lower-roman'`));
  // indent Budget: a nested list with the next level's default look (a.)
  await ev(`T.sel('Budget', 0, 'start')`);
  await b.key(']', MOD);
  src = await html();
  t.ok('Indent makes a nested list', /<li>Plan<ol><li>Budget<\/li><\/ol><\/li>/.test(src), src);
  // the menu shows the current one checked
  await b.clickSel('.ed-doc-tb[data-cmd="liststyle"]');
  await b.until('T.pop()');
  const checked = await ev(`[...T.pop().querySelectorAll('.ed-doc-menuitem')].filter(x => x.querySelector('svg')).map(x => x.textContent.trim())`);
  await b.key('Escape');
  t.ok('List style menu marks the nested list\'s look (a. b. c.)', checked.length === 1 && checked[0] === 'a. b. c.', checked);
  // legal preset on the whole tree
  await menu('liststyle', 'I. › A. › 1. › a.');
  src = await html();
  t.ok('Legal levels: I. at the top, A. below', /<ol style="list-style-type: upper-roman;"><li>Plan<ol style="list-style-type: upper-alpha;"><li>Budget/.test(src), src);
  // start at 4
  await ev(`T.sel('Risks', 0, 'start')`);
  await menu('liststyle', 'Start at');
  await b.until(`T.dialog() && T.dialog().querySelector('input[type=number]')`, 3000, 'start dialog');
  await ev(`(() => { const i = T.dialog().querySelector('input[type=number]'); i.value = '0'; return true; })()`);
  await ev(`T.dialogButton('Save').click()`);
  t.ok('Start at refuses 0 and keeps the dialog open', await ev(`Boolean(T.dialog()) && !T.dialog().querySelector('input').validity.valid`));
  await ev(`(() => { const i = T.dialog().querySelector('input[type=number]'); i.value = '4'; i.dispatchEvent(new Event('input')); return true; })()`);
  await ev(`T.dialogButton('Save').click()`);
  await sleep(150);
  src = await html();
  t.ok('Start at 4 sets the list\'s first number', /<ol start="4" style="list-style-type: upper-roman;">/.test(src), src);
  t.ok('the page counts from IV', await ev(`(() => { const li = T.ed().querySelector('ol[start] > li'); return li.parentElement.start === 4; })()`));
  // bullets: squares
  await ev(`T.sel('Risks', 0, 'end')`);
  await b.key('Enter'); await b.key('Enter'); // leave the list
  await b.typeKeys('Apples\nPears');
  await ev(`(() => { T.sel('Apples', 0, 'start'); const s = getSelection(); const w = document.createTreeWalker(T.ed(), NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) if (n.data === 'Pears') break; s.extend(n, 5); return true; })()`);
  await menu('liststyle', '■ Squares');
  src = await html();
  t.ok('Bullets: squares', /<ul style="list-style-type: square;"><li>Apples<\/li><li>Pears<\/li><\/ul>/.test(src), src);
  // switching a square list to numbers drops the bullet look
  await b.clickSel('.ed-doc-tb[data-cmd="ol"]');
  src = await html();
  t.ok('Numbered list button on it gives a plain 1. 2. list', /<ol><li>Apples<\/li><li>Pears<\/li><\/ol>/.test(src), src);
  await ev(`${H}.undo()`);
  // outline preset makes plain nested lists explicit 1. a. i.
  {
    const r = await exportVia('docx', 'docx');
    const z = unzip(r.bytes);
    const num = z['word/numbering.xml'].toString();
    const lvls = (num.match(/<w:lvl w:ilvl="\d+"[^]*?<\/w:lvl>/g) || []).map((l) => `${(l.match(/w:ilvl="(\d+)"/) || [])[1]}:${(l.match(/numFmt w:val="(\w+)"/) || [])[1]}/${(l.match(/w:start w:val="(\d+)"/) || [])[1]}`);
    t.ok('DOCX numbering.xml: upperRoman starting at 4, upperLetter at the next level, and a bullet list', lvls.includes('0:upperRoman/4') && lvls.some((x) => /^[1-8]:upperLetter\//.test(x)) && lvls.some((x) => /^0:bullet/.test(x)), lvls);
    t.ok('DOCX: the square bullet character', /<w:lvlText w:val="▪"\/>/.test(num));
    const back = await readBack(r.bytes, 'docx', 'docx');
    const s = await parse(back, `(d) => [...d.querySelectorAll('ol,ul')].map(L => L.tagName + (L.getAttribute('start') || '') + ':' + (L.getAttribute('type') || L.style.listStyleType || '-'))`);
    t.ok('DOCX read back: OL start 4 type I, nested type A, UL square', s.includes('OL4:I') && s.includes('OL:A') && s.includes('UL:square'), s);
    t.ok('DOCX dialog: nothing lost', !/table of contents|Numbering/.test(r.note), r.note);
  }
  {
    const r = await exportVia('odt', 'odt');
    const back = await readBack(r.bytes, 'odt', 'odt');
    const s = await parse(back, `(d) => [...d.querySelectorAll('ol,ul')].map(L => L.tagName + (L.getAttribute('start') || '') + ':' + (L.getAttribute('type') || L.style.listStyleType || '-'))`);
    t.ok('ODT read back: OL start 4 type I, nested type A, UL square', s.includes('OL4:I') && s.includes('OL:A') && s.includes('UL:square'), s);
    t.ok('ODT dialog: nothing lost', !/Numbering|Bullet/.test(r.note), r.note);
    t.ok('ODT keeps the start number', /text:start-value="4"/.test(unzip(r.bytes)['content.xml'].toString()));
  }
  {
    const notes = await ev(`${H}.lossNotes('markdown').join('|')`);
    t.ok('Markdown loss notes mention numbering styles', /Numbering and bullet styles/.test(notes), notes);
  }
  // a nested list left at its default look exports as the page shows it (was 1. again in Word)
  {
    await ev(`[...document.querySelectorAll('button')].find(x => /New document/.test(x.getAttribute('aria-label') || x.title || x.textContent)).click()`);
    await b.until(`T.dialog()`, 3000);
    await ev(`T.dialogButton('Clear and start new').click()`);
    await sleep(200);
    await b.typeKeys('Top\nInner');
    await ev(`(() => { T.sel('Top', 0, 'start'); const s = getSelection(); const w = document.createTreeWalker(T.ed(), NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) if (n.data === 'Inner') break; s.extend(n, 5); return true; })()`);
    await b.clickSel('.ed-doc-tb[data-cmd="ol"]');
    await ev(`T.sel('Inner', 0, 'start')`);
    await b.key(']', MOD);
    const shown = await ev(`getComputedStyle(T.ed().querySelector('ol ol')).listStyleType`);
    const bytes = Buffer.from(await ev(`(async () => T.b64(new Uint8Array(await ${H}.exportBytes('docx'))))()`), 'base64');
    const back = await readBack(bytes, 'docx', 'docx');
    const inner = await parse(back, `(d) => { const L = d.querySelector('ol ol'); return L ? (L.getAttribute('type') || L.style.listStyleType || 'decimal') : null; }`);
    t.ok('A nested numbered list the page shows as a. b. is a. b. in Word too', shown === 'lower-alpha' && inner === 'a', { shown, inner });
  }

  /* ------------------------------------------------------------ find and replace with patterns */
  await ev(`T.caretEnd('ol')`);
  await b.key('Enter'); await b.key('Enter');
  await b.typeKeys('Call 555-1234 or 555-9876 today. Ask Ann or ann.');
  await b.key('f', MOD);
  await b.until(`document.activeElement && document.activeElement.getAttribute('aria-label') === 'Find'`, 3000, 'find box');
  const findBox = `document.querySelector('.ed-doc-findpane')`;
  t.ok('Find has a Pattern (regex) option next to Match case and Whole words', await ev(`(() => { const t = ${findBox}.textContent; return /Match case/.test(t) && /Whole words/.test(t) && /Pattern \\(regex\\)/.test(t); })()`));
  await ev(`(() => { const c = ${findBox}.querySelector('input[aria-label="Regular expression"]'); c.click(); return c.checked; })()`);
  await b.insert('(\\d{3})-(\\d{4})');
  await sleep(400);
  const count = () => ev(`document.querySelector('.ed-doc-findcount').textContent`);
  t.ok('Pattern finds both phone numbers', /of 2$/.test(await count()), await count());
  t.ok('both are highlighted on the page', await ev(`CSS.highlights && CSS.highlights.get('ed-doc-find') && CSS.highlights.get('ed-doc-find').size === 2`));
  await ev(`(() => { const r = document.querySelector('input[aria-label="Replace with"]'); r.focus(); r.value = '($1) $2'; return true; })()`);
  await ev(`T.dialogButton ? [...${findBox}.querySelectorAll('button')].find(x => x.textContent.trim() === 'Replace all').click() : 0`);
  await sleep(300);
  src = await html();
  t.ok('Replace all with $1 and $2 rewrites each match from its groups', /Call \(555\) 1234 or \(555\) 9876 today\./.test(src), src.slice(-200));
  await ev(`${H}.undo()`);
  t.ok('Undo brings both numbers back in one step', /Call 555-1234 or 555-9876 today\./.test(await html()));
  // match case + pattern
  await ev(`(() => { const f = document.querySelector('input[aria-label="Find"]'); f.value = '\\\\b[A-Z]\\\\w+'; f.dispatchEvent(new Event('input')); return true; })()`);
  await sleep(400);
  const nCaseOff = await count();
  await ev(`document.querySelector('input[aria-label="Match case"]').click()`);
  await sleep(250);
  const nCaseOn = await count();
  const want = await ev(`[...T.ed().querySelectorAll('p,li,h1,h2,h3')].reduce((n, x) => n + ([...x.childNodes].filter(c => c.nodeType === 3 || !/^(OL|UL)$/.test(c.nodeName)).map(c => c.textContent).join('').match(/\\b[A-Z]\\w+/gu) || []).length, 0)`);
  t.ok('Match case narrows a pattern (capitalised words only)', nCaseOn.endsWith(`of ${want}`) && Number(nCaseOff.split(' of ')[1]) > want, { nCaseOff, nCaseOn, want });
  // an invalid pattern says why and never throws
  await ev(`(() => { const f = document.querySelector('input[aria-label="Find"]'); f.value = '(unclosed'; f.dispatchEvent(new Event('input')); return true; })()`);
  await sleep(400);
  t.ok('An invalid pattern says so and disables Replace', /^Not a valid pattern/.test(await count()) && (await ev(`[...${findBox}.querySelectorAll('button')].find(x => x.textContent.trim() === 'Replace all').disabled`)), await count());
  // without Pattern, the same text is literal
  await ev(`document.querySelector('input[aria-label="Regular expression"]').click()`);
  await sleep(300);
  t.ok('Pattern off: "(unclosed" is plain text (no matches, no error)', (await count()) === 'No matches');
  await ev(`(() => { const f = document.querySelector('input[aria-label="Find"]'); f.value = ''; f.dispatchEvent(new Event('input')); return true; })()`);
  await b.key('Escape');

  /* ------------------------------------------------------------ word goal */
  await ev(`document.querySelector('.ed-doc-panelbtn').getAttribute('aria-pressed') === 'true' || document.querySelector('.ed-doc-panelbtn').click()`);
  await sleep(200);
  await b.until(`document.querySelector('.ed-doc-goalset')`, 3000, 'goal button');
  await b.clickSel('.ed-doc-goalset');
  await b.until(`T.dialog() && T.dialog().querySelector('input[type=number]')`, 3000, 'goal dialog');
  const goal = (await ev(`${H}.state.words`)) + 12;
  await ev(`(() => { const i = T.dialog().querySelector('input'); i.value = '${goal}'; return true; })()`);
  await ev(`T.dialogButton('Set goal').click()`);
  await sleep(300);
  const words = await ev(`${H}.state.words`);
  t.ok('Word goal: the header reads "N of <goal> words"', (await ev(`document.querySelector('.ed-doc-meta').textContent`)) === `${words} of ${goal} words`, await ev(`document.querySelector('.ed-doc-meta').textContent`));
  t.ok('Word goal: a progress bar with the count', await ev(`(() => { const p = document.querySelector('.ed-doc-goalbar'); return p && p.getAttribute('aria-valuenow') === String(${words}) && p.getAttribute('aria-valuemax') === '${goal}'; })()`));
  await clearToasts();
  await ev(`T.caretEnd('p, li')`); // the find sentence ended up as a list item
  const pre = await ev(`({ active: document.activeElement.className, dialog: Boolean(T.dialog()), pop: Boolean(T.pop()), at: String(getSelection().anchorNode && getSelection().anchorNode.textContent).slice(-30) })`);
  await b.insert(' one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty');
  await b.until(`${H}.state.words >= ${goal}`, 10000, 'word count catches up').catch(() => {}); // the count refreshes after a pause in typing
  await sleep(300);
  const reached = await ev(`({ pre: ${JSON.stringify(JSON.stringify(pre))}, tail: T.html().slice(-160), active: document.activeElement.className, panel: document.querySelector('.ed-doc-goal').textContent, toasts: [...document.querySelectorAll('.sx-toast')].map(x => x.textContent), words: ${H}.state.words, goal: ${H}.state.goal })`);
  t.ok('Reaching the goal: "Goal reached" in the panel and a note', /Goal reached/.test(reached.panel) && reached.toasts.some((x) => /Word goal reached/.test(x)), reached);
  await ev(`${H}.save()`);
  await sleep(300);
  await b.reload();
  await b.until(`${H}.state.open`, 20000, 'restore');
  await ev(PAGE_HELPERS);
  t.ok('Goal survives a reload (session)', (await ev(`${H}.state.goal`)) === goal && new RegExp(`of ${goal} words$`).test(await ev(`document.querySelector('.ed-doc-meta').textContent`)));
  t.ok('No "goal reached" note again on reload', !(await ev(`[...document.querySelectorAll('.sx-toast')].some(x => /Word goal reached/.test(x.textContent))`)));
  await ev(`document.querySelector('.ed-doc-panelbtn').getAttribute('aria-pressed') === 'true' || document.querySelector('.ed-doc-panelbtn').click()`);
  await b.until(`document.querySelector('.ed-doc-goaledit')`, 3000);
  await b.clickSel('.ed-doc-goaledit');
  await b.until(`T.dialogButton('Remove goal')`, 3000);
  await ev(`T.dialogButton('Remove goal').click()`);
  await sleep(200);
  t.ok('Remove goal: back to "N words"', /^\d+ words$/.test(await ev(`document.querySelector('.ed-doc-meta').textContent`)) && (await ev(`${H}.state.goal`)) === 0);

  /* ------------------------------------------------------------ crop */
  await ev(`T.caretEnd('p')`);
  await b.key('Enter');
  await ev(`T.pickImage(400, 200, '#c0392b')`);
  await b.until(`T.ed().querySelector('img')`, 5000, 'picture');
  await sleep(300);
  const before = await ev(`(() => { const i = T.ed().querySelector('img'); return { id: i.getAttribute('data-id'), w: Number(i.getAttribute('width')) || i.getBoundingClientRect().width }; })()`);
  await b.clickSel('.ed-doc-content img');
  await b.until(`document.querySelector('.ed-doc-imgbar:not([hidden]) .ed-doc-cropbtn')`, 3000, 'crop button');
  await b.clickSel('.ed-doc-cropbtn');
  await b.until(`T.dialog() && T.dialog().querySelector('.ed-doc-crop-box')`, 3000, 'crop dialog');
  t.ok('Crop dialog: Crop is off until the box changes; size reads 400 × 200', await ev(`T.dialogButton('Crop').disabled && /400 × 200 pixels/.test(T.dialog().textContent)`));
  // drag the bottom-right corner to the middle
  {
    const st = await ev(`(() => { const r = T.dialog().querySelector('.ed-doc-crop-stage').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    await b.drag(st.x + st.w - 1, st.y + st.h - 1, st.x + st.w / 2, st.y + st.h / 2, 12);
    // and the top-left corner a quarter in
    await b.drag(st.x + 1, st.y + 1, st.x + st.w / 4, st.y + st.h / 4, 12);
  }
  const txt = await ev(`T.dialog().querySelector('.ed-doc-crop-size').textContent`);
  t.ok('Dragging corners: 100 × 50 pixels (a quarter to a half each way)', /^(9[89]|10[0-2]) × (4[89]|5[0-2]) pixels$/.test(txt), txt);
  await ev(`T.dialogButton('Crop').click()`);
  await b.until(`!T.dialog()`, 5000, 'crop done');
  await sleep(300);
  const after = await ev(`(() => { const i = T.ed().querySelector('img'); return { id: i.getAttribute('data-id'), w: Number(i.getAttribute('width')), nw: i.naturalWidth, nh: i.naturalHeight }; })()`);
  t.ok('Cropped: a new picture of about 100 × 50 pixels; shown a quarter as wide', after.id !== before.id && Math.abs(after.nw - 100) <= 2 && Math.abs(after.nh - 50) <= 2 && Math.abs(after.w - before.w / 4) <= 3, { before, after });
  t.ok('Cropped picture shows the white centre (it was the middle of the red picture)', await ev(`(() => { const i = T.ed().querySelector('img'); const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; const g = c.getContext('2d'); g.drawImage(i, 0, 0); const d = g.getImageData(c.width - 3, c.height - 3, 1, 1).data; return d[0] > 240 && d[1] > 240 && d[2] > 240; })()`));
  {
    const r = await exportVia('docx', 'docx');
    const z = unzip(r.bytes);
    const media = Object.keys(z).filter((k) => /^word\/media\/.+\.png$/.test(k));
    const sz = media.length ? pngSize(z[media[0]]) : null;
    t.ok('DOCX export: the picture in word/media is the cropped one (about 100 × 50)', media.length === 1 && sz && Math.abs(sz.w - 100) <= 2 && Math.abs(sz.h - 50) <= 2, { media, sz });
  }
  await ev(`${H}.undo()`);
  t.ok('Undo brings the whole picture back', (await ev(`T.ed().querySelector('img').getAttribute('data-id')`)) === before.id && (await ev(`T.ed().querySelector('img').naturalWidth`)) === 400);
  // shapes: Square keeps 1:1
  await b.clickSel('.ed-doc-content img');
  await b.clickSel('.ed-doc-cropbtn');
  await b.until(`T.dialog() && T.dialog().querySelector('.ed-doc-crop-box')`, 3000);
  await ev(`T.dialog().querySelector('[data-shape="1"]').click()`);
  t.ok('Square shape: 200 × 200 box', /^200 × 200 pixels$/.test(await ev(`T.dialog().querySelector('.ed-doc-crop-size').textContent`)));
  await ev(`(() => { const f = T.dialog().querySelector('.ed-doc-crop-box'); f.focus(); return true; })()`);
  for (let i = 0; i < 5; i++) await b.key('ArrowRight', 8); // Shift: 10 px steps
  t.ok('Arrow keys move the box (keyboard crop)', await ev(`(() => { const f = T.dialog().querySelector('.ed-doc-crop-box'); const s = T.dialog().querySelector('.ed-doc-crop-stage'); return f.getBoundingClientRect().left - s.getBoundingClientRect().left > 20; })()`));
  await ev(`T.dialogButton('Cancel').click()`);
  await sleep(150);
  t.ok('Cancel leaves the picture alone', (await ev(`T.ed().querySelector('img').getAttribute('data-id')`)) === before.id);

  /* ------------------------------------------------------------ hostile input */
  {
    const r = await ev(`${H}.sanitizeToHtml('<h2 id="x&quot; onmouseover=alert(1)">A</h2><h2 id="javascript:alert(1)">B</h2><h2 id="ok-id">C</h2><ol style="list-style-type: url(javascript:alert(1)); color: red" type="Z"><li>a</li></ol><ul style="list-style-type: lower-roman"><li>b</li></ul><ol style="list-style: upper-roman inside"><li>c</li></ol><p><a href="#">empty</a> <a href="javascript:alert(1)">js</a></p>')`);
    const h2 = r.html;
    t.ok('Hostile: bad heading ids and list styles are dropped; a valid id and style stay; no script urls', !/onmouseover|javascript|url\(|color: red|type="Z"/.test(h2) && /<h2 id="ok-id">C<\/h2>/.test(h2) && /<ol><li>a<\/li><\/ol>/.test(h2) && /<ul><li>b<\/li><\/ul>/.test(h2) && /<ol style="list-style-type: upper-roman;"><li>c<\/li><\/ol>/.test(h2), h2);
    // a pasted heading never brings its id (ids stay unique)
    await ev(`T.caretEnd('p')`);
    await ev(`T.paste({ 'text/html': '<h2 id="ok-id">Pasted</h2>' })`);
    await sleep(200);
    t.ok('Pasted headings come in without ids', !/id="ok-id"/.test(await html()));
    // a pathological pattern on a big document finishes (lookbehind, unicode) and the page stays alive
    const ok = await ev(`(async () => { const f = document.querySelector('input[aria-label="Find"]'); return Boolean(f); })()`);
    t.ok('page alive after hostile input', ok && b.errors.length === 0, b.errors);
  }
  t.ok('desktop: no console errors', b.errors.length === 0, b.errors);
} catch (e) {
  t.ok('desktop run finished', false, e && e.stack ? e.stack : String(e));
} finally {
  b.close();
}

/* ------------------------------------------------------------ phone, dark */
await sleep(600);
b = await launch({ width: 390, height: 844, mobile: true, scheme: 'dark' });
ev = (x) => b.ev(x);
try {
  await b.goto(EDITOR_URL);
  await b.until(`document.querySelector('.ed-doc') && document.querySelector('.ed-doc').oxiDoc`, 20000, 'phone mount');
  await ev(`indexedDB.deleteDatabase('oxibench-doc-editor'), true`);
  await b.reload();
  await b.until(`document.querySelector('.ed-doc') && document.querySelector('.ed-doc').oxiDoc`, 20000);
  await ev(PAGE_HELPERS);
  const fit = await ev(`(() => { const bs = [...document.querySelectorAll('.ed-doc-empty .ed-doc-tpl')]; const W = innerWidth; return { n: bs.length, inside: bs.every(x => { const r = x.getBoundingClientRect(); return r.left >= 0 && r.right <= W && r.height >= 40; }), sw: document.documentElement.scrollWidth <= W }; })()`);
  t.ok('phone: three template buttons fit, each at least 40 px tall, no sideways scroll', fit.n === 3 && fit.inside && fit.sw, fit);
  await b.tapSel('.ed-doc-empty .ed-doc-tpl[data-tpl="report"]');
  await b.until(`${H}.state.open`, 5000);
  await clearToasts();
  await ev(`T.sel('Finding one', 1, 'start')`);
  // the list-style and contents buttons may sit in the toolbar's More menu on a phone
  const reach = async (cmd) => {
    const vis = await ev(`(() => { const b = document.querySelector('.ed-doc-tb[data-cmd="${cmd}"]'); if (!b) return false; const r = b.getBoundingClientRect(); return r.width > 0 && r.right <= innerWidth && !b.closest('[hidden]'); })()`);
    if (vis) { await b.tapSel(`.ed-doc-tb[data-cmd="${cmd}"]`); return 'bar'; }
    return 'more';
  };
  const where = await reach('liststyle');
  if (where === 'more') {
    await b.tapSel('.ed-doc-bar [aria-label="More formatting"]');
    await b.until(`[...document.querySelectorAll('[role=menuitem], button')].some(x => /List style/.test(x.textContent) && x.getBoundingClientRect().width)`, 3000, 'more menu');
    await ev(`[...document.querySelectorAll('[role=menuitem], button')].find(x => /List style/.test(x.textContent) && x.getBoundingClientRect().width).click()`);
  }
  await b.until(`T.pop()`, 3000, 'list menu on phone');
  const pm = await ev(`(() => { const r = T.pop().getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, W: innerWidth, H: innerHeight, items: [...T.pop().querySelectorAll('.ed-doc-menuitem')].every(x => x.getBoundingClientRect().height >= 34) }; })()`);
  t.ok(`phone: the list style menu (from the ${where}) is inside the screen`, pm.l >= 0 && pm.r <= pm.W && pm.t >= 0 && pm.b <= pm.H + 1 && pm.items, pm);
  await b.key('Escape');
  // crop on a phone: the dialog fits and the handles are big enough to touch
  await ev(`T.caretEnd('p')`);
  await ev(`T.pickImage(600, 400, '#2c7')`);
  await b.until(`T.ed().querySelector('img')`, 5000);
  await sleep(300);
  await b.tapSel('.ed-doc-content img');
  await b.until(`document.querySelector('.ed-doc-imgbar:not([hidden]) .ed-doc-cropbtn')`, 3000, 'phone crop button');
  const barFit = await ev(`(() => { const r = document.querySelector('.ed-doc-imgbar').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })()`);
  t.ok('phone: the picture bar with Crop fits the screen', barFit);
  await b.tapSel('.ed-doc-cropbtn');
  await b.until(`T.dialog() && T.dialog().querySelector('.ed-doc-crop-box')`, 3000);
  const cd = await ev(`(() => { const d = T.dialog().getBoundingClientRect(); const h = T.dialog().querySelector('.ed-doc-crop-h').getBoundingClientRect(); return { l: d.left, r: d.right, t: d.top, b: d.bottom, W: innerWidth, H: innerHeight, hw: h.width }; })()`);
  t.ok('phone: crop dialog inside the screen, handles at least 28 px', cd.l >= 0 && cd.r <= cd.W && cd.t >= 0 && cd.b <= cd.H && cd.hw >= 28, cd);
  // a touch drag on the corner works
  const st = await ev(`(() => { const r = T.dialog().querySelector('.ed-doc-crop-stage').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  await b.S('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: st.x + st.w - 2, y: st.y + st.h - 2 }] });
  for (let i = 1; i <= 8; i++) { await b.S('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: st.x + st.w - 2 - (st.w / 2) * (i / 8), y: st.y + st.h - 2 - (st.h / 2) * (i / 8) }] }); await sleep(15); }
  await b.S('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(150);
  const ptxt = await ev(`T.dialog().querySelector('.ed-doc-crop-size').textContent`);
  t.ok('phone: dragging a corner with a finger crops (about 300 × 200)', /^(29\d|30\d) × (19\d|20\d) pixels$/.test(ptxt), ptxt);
  await b.shot(path.join(b.downloadDir, '..', 'crop-phone-dark.png'));
  await ev(`T.dialogButton('Cancel').click()`);
  t.ok('phone: no console errors', b.errors.length === 0, b.errors);
} catch (e) {
  t.ok('phone run finished', false, e && e.stack ? e.stack : String(e));
} finally {
  b.close();
}
t.done();
