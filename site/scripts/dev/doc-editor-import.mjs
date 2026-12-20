// Document editor, opening files: DOCX, ODT, RTF, Markdown, HTML, TXT and EPUB, each built in code (EPUB by the
// engine in the page), opened through the editor's own file input; then the structure on the page is checked.
// Also: damaged and unsupported files give a plain message and never break the editor.
// Usage: PORT=8163 node site/scripts/dev/doc-editor-import.mjs
import { openEditor, reporter, H, sleep } from './doc-editor-lib.mjs';
import { PAGE_HELPERS } from './doc-editor-helpers.mjs';
import { docx, odt, RTF, MD, HTML, TXT } from './doc-editor-fixtures.mjs';

const t = reporter('doc-editor import');
const b = await openEditor({ width: 1300, height: 900 });
const ev = (x) => b.ev(x);
const b64 = (u8) => Buffer.from(u8).toString('base64');
const enc = (s) => new TextEncoder().encode(s);

/** Opens bytes through the file input, confirms replacing the current document if asked, waits until it is loaded. */
async function open(bytes, name, { expectError = false } = {}) {
  const stem = name.replace(/\.[^.]+$/, '');
  await ev(`(window.__opened = 0, true)`);
  await ev(`T.openBytes(${JSON.stringify(b64(bytes))}, ${JSON.stringify(name)})`);
  await sleep(100);
  if (await ev(`Boolean(T.dialogButton('Open'))`)) await ev(`T.dialogButton('Open').click()`);
  if (expectError) {
    await b.until(`document.querySelector('.ed-doc-busy').hidden && (document.querySelector('.ed-doc-emptyerr:not([hidden])') || document.querySelector('.sx-toast--err'))`, 60000, 'error for ' + name);
    const msg = await ev(`(() => { const e = document.querySelector('.ed-doc-emptyerr:not([hidden])') || [...document.querySelectorAll('.sx-toast--err')].pop(); const m = e.textContent; document.querySelectorAll('.sx-toast').forEach(x => x.remove()); return m; })()`);
    console.log(`       (${name}: "${msg}")`);
    return msg;
  }
  await b.until(`${H}.state.open && ${H}.state.name === ${JSON.stringify(stem)} && document.querySelector('.ed-doc-busy').hidden`, 90000, 'opened ' + name);
  await sleep(150);
}
const q = (sel) => ev(`T.ed().querySelectorAll(${JSON.stringify(sel)}).length`);
const text = (sel) => ev(`[...T.ed().querySelectorAll(${JSON.stringify(sel)})].map(e => e.textContent.trim())`);
const html = () => ev('T.html()');

try {
  await ev(PAGE_HELPERS);

  /* ---------------------------------------------------------------- DOCX written by hand */
  await open(docx(), 'plan.docx');
  {
    const h = await html();
    t.ok('DOCX: Heading 1 and Heading 2 styles become h1 and h2', (await text('h1'))[0] === 'Annual plan' && (await text('h2'))[0] === 'Goals', h);
    t.ok('DOCX: bold and italic runs', /<strong>important<\/strong>/.test(h) && /<em>short<\/em>/.test(h), h);
    t.ok('DOCX: hyperlink keeps its address', /<a href="https:\/\/example.org\/plan">the site<\/a>/.test(h), h);
    t.ok('DOCX: numbered-list paragraphs become a list', (await q('ul > li, ol > li')) === 2 && /Grow readers/.test(h), h);
    t.ok('DOCX: table with two rows and two columns', (await q('table tr')) === 2 && (await q('table tr:first-child > *')) === 2, h);
    t.ok('DOCX: page break', (await q('.ed-doc-pb')) === 1, h);
    t.ok('DOCX: Letter page size is picked up', (await ev(`${H}.state.page`)) === 'letter');
    t.ok('DOCX: outline shows both headings', (await ev(`document.querySelectorAll('.ed-doc-oitem').length`)) === 2);
  }

  /* ---------------------------------------------------------------- ODT written by hand */
  await open(odt(), 'notes.odt');
  {
    const h = await html();
    t.ok('ODT: headings', (await text('h1'))[0] === 'Field notes' && (await text('h2'))[0] === 'Species', h);
    t.ok('ODT: bold and italic from automatic styles', /<strong>plenty<\/strong>/.test(h) && /<em>loud<\/em>/.test(h), h);
    t.ok('ODT: link', /<a href="https:\/\/example.org\/map">the map<\/a>/.test(h), h);
    t.ok('ODT: list', (await q('li')) === 2, h);
    t.ok('ODT: table', (await q('table tr')) === 2 && /Robin/.test(await ev(`T.ed().querySelector('table').textContent`)), h);
  }

  /* ---------------------------------------------------------------- RTF */
  await open(enc(RTF), 'trip.rtf');
  {
    const h = await html();
    t.ok('RTF: text and paragraphs', /Trip report/.test(h) && /Second paragraph\./.test(h) && (await q('p, h1, h2, h3')) >= 3, h);
    t.ok('RTF: bold and italic', /<strong>far<\/strong>/.test(h) && /<em>much<\/em>/.test(h), h);
  }

  /* ---------------------------------------------------------------- Markdown */
  await open(enc(MD), 'recipes.md');
  {
    const h = await html();
    t.ok('Markdown: headings', (await text('h1'))[0] === 'Recipe book' && (await text('h2'))[0] === 'Soup', h);
    t.ok('Markdown: bold, italic, link', /<strong>cooked well<\/strong>/.test(h) && /<em>care<\/em>/.test(h) && /<a href="https:\/\/example.org\/recipes">source<\/a>/.test(h), h);
    t.ok('Markdown: nested bulleted list and numbered list', (await q('ul > li > ul > li')) === 1 && (await q('ol > li')) === 2, h);
    t.ok('Markdown: table with header', (await q('table th')) === 2 && (await q('table td')) === 2, h);
    t.ok('Markdown: quote and code block', (await q('blockquote')) === 1 && /salt = 1 tsp/.test(await ev(`(T.ed().querySelector('pre')||{}).textContent`)), h);
  }

  /* ---------------------------------------------------------------- HTML (with hostile parts) */
  await open(enc(HTML), 'news.html');
  {
    const h = await html();
    t.ok('HTML: heading and table kept', (await text('h1'))[0] === 'News' && (await q('table th')) === 2, h);
    t.ok('HTML: no script ran, no handler or page style kept; the heading font stays as a run style', !(await ev('window.__pwned')) && !/onload|script|color|<h1 style/.test(h) && /<h1><span class="ed-doc-st" style="font-family: 'Comic Sans', sans-serif">News<\/span><\/h1>/.test(h), h);
    t.ok('HTML: javascript: link loses its address, tracking parameter dropped', !/javascript/i.test(h) && /<a href="https:\/\/example.org\/\?id=7">that<\/a>/.test(h), h);
    t.ok('HTML: remote picture and iframe left out', (await q('img, iframe')) === 0, h);
    t.ok('HTML: page header left out of the body, page break kept', !/Running head/.test(h) && (await q('.ed-doc-pb')) === 1, h);
    t.ok('HTML: the page header becomes the document header', await ev(`(document.querySelector('.ed-doc-hf--head') || {}).textContent === 'Running head' && !document.querySelector('.ed-doc-hf--head').hidden`), await ev(`(document.querySelector('.ed-doc-hf--head') || {}).outerHTML`));
    t.ok('HTML: a note says the remote picture was left out', await ev(`/from the web/.test(document.body.innerText)`));
  }

  /* ---------------------------------------------------------------- TXT */
  await open(enc(TXT), 'plain.txt');
  {
    const h = await html();
    t.ok('TXT: each line becomes a paragraph', (await q('p')) === 3 && /First line/.test(h) && /New paragraph after a blank line/.test(h), h);
  }

  /* ---------------------------------------------------------------- EPUB and DOCX made by the engine from the sample */
  await open(enc('<h1>Book</h1><p>Chapter <em>one</em> text with <strong>weight</strong>.</p><ul><li>a</li><li>b</li></ul><table><tr><th>X</th></tr><tr><td>1</td></tr></table>'), 'book.html');
  const epub = await ev(`(async () => T.b64(await ${H}.exportBytes('epub')))()`);
  const epubBytes = Buffer.from(epub, 'base64');
  t.ok('the engine makes an EPUB from the page', epubBytes.length > 200 && epubBytes.subarray(30, 38).toString() === 'mimetype', epubBytes.length);
  await open(epubBytes, 'book2.epub');
  {
    const h = await html();
    t.ok('EPUB: heading, emphasis, list and table come back', (await text('h1'))[0] === 'Book' && /<em>one<\/em>/.test(h) && /<strong>weight<\/strong>/.test(h) && (await q('li')) === 2 && (await q('table')) === 1, h);
  }
  // sample with its picture, out to DOCX and back in
  await ev(`(${H}.sample(), true)`);
  await b.until(`${H}.state.name === 'Sample report' && T.ed().querySelector('img') && T.ed().querySelector('img').naturalWidth > 0`, 10000, 'sample');
  const docxB = Buffer.from(await ev(`(async () => T.b64(await ${H}.exportBytes('docx')))()`), 'base64');
  await open(docxB, 'roundtrip.docx');
  {
    const h = await html();
    t.ok('DOCX made by the engine: headings, lists, table come back', (await q('h1')) === 1 && (await q('h2')) === 2 && (await q('li li')) === 2 && (await q('table th')) === 3, h);
    t.ok('DOCX made by the engine: the picture comes back with its alt text and shows', await ev(`(() => { const i = T.ed().querySelector('img'); return Boolean(i) && /chart/i.test(i.alt) && i.src.startsWith('blob:'); })()`), h);
    await b.until(`T.ed().querySelector('img').naturalWidth > 0`, 5000, 'picture decodes');
    t.ok('DOCX made by the engine: link, underline, strikethrough', /<a href="https:\/\/example.com\/report">/.test(h) && /<u>underlined<\/u>/.test(h) && /<s>struck<\/s>/.test(h), h);
  }

  /* ---------------------------------------------------------------- bad files */
  const before = await html();
  const m1 = await open(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8, 9]), 'broken.docx', { expectError: true });
  t.ok('a damaged DOCX gives a plain message and keeps the current document', (await html()) === before && /damaged|could not be read|cannot be read/i.test(m1) && !/E-[A-Z]+-[A-Z]/.test(m1.replace(/E-[A-Z-]+$/, '')), m1);
  const m2 = await open(enc('hello'), 'old.doc', { expectError: true });
  t.ok('an old .doc file says to save it as .docx', /Old Word files/.test(m2), m2);
  await open(enc('{\\rtf1 {\\b unclosed'), 'cut.rtf', {});
  t.ok('a cut-off RTF still opens what it can', /unclosed/.test(await html()), await html());
  const m3 = await open(new Uint8Array(4096).map((_, i) => (i * 7919) & 255), 'noise.odt', { expectError: true });
  t.ok('random bytes named .odt give a message, editor still works', m3.length > 10 && await ev(`${H}.state.open && Boolean(T.ed())`), m3);
  const m4 = await open(enc('x'), 'picture.xyz', { expectError: true });
  t.ok('an unknown file type is refused with a message', /not a document this editor can open/.test(m4), m4);

  t.ok('no console errors', b.errors.length === 0, b.errors);
} catch (e) {
  t.ok('suite ran to the end', false, e.stack || e.message);
  if (b.errors.length) console.log('page errors:', b.errors);
} finally {
  b.close();
}
t.done();
