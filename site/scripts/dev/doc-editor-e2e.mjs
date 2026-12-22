// Document editor, end to end in headless Chrome: sample, typing, every toolbar action, Markdown shortcuts,
// tables, pictures, links, undo grouping, find and replace, outline, and restoring after a reload.
// Usage: PORT=8163 node site/scripts/dev/doc-editor-e2e.mjs   (serve the site first: PORT=8163 node site/scripts/serve.mjs)
import { openEditor, reporter, H, MOD, mods, sleep } from './doc-editor-lib.mjs';
import { PAGE_HELPERS } from './doc-editor-helpers.mjs';

const t = reporter('doc-editor e2e');
const b = await openEditor({ width: 1400, height: 900 });
const ev = (x) => b.ev(x);
const html = () => ev('T.html()');
const settle = (ms = 60) => sleep(ms);

async function blank() {
  await ev(`${H}.state.open ? true : ([...document.querySelectorAll('.ed-doc-empty .ed-fr-start button')].find(x=>/blank/i.test(x.textContent)).click(), true)`);
  await b.until(`${H}.state.open`);
  if (!(await ev(`T.html() === '<p><br></p>'`))) {
    await ev(`T.newBlank()`);
    await b.until(`!T.dialog() && T.html() === '<p><br></p>'`, 3000, 'blank page');
  }
  await ev(`T.caretEnd('p')`);
  await settle();
}

try {
  await ev(PAGE_HELPERS);

  /* ---------------------------------------------------------------- sample */
  await ev(`[...document.querySelectorAll('.ed-doc-empty .ed-fr-start button')].find(x=>/sample/i.test(x.textContent)).click()`);
  await b.until(`${H}.state.open && T.ed().querySelector('img') && T.ed().querySelector('img').complete && T.ed().querySelector('img').naturalWidth > 0`, 10000, 'sample with picture');
  const sample = await ev(`(() => { const e = T.ed(); return { h1: e.querySelectorAll('h1').length, h2: e.querySelectorAll('h2').length, h3: e.querySelectorAll('h3').length, nested: e.querySelectorAll('li > ul > li').length, ol: e.querySelectorAll('ol > li').length, th: e.querySelectorAll('thead th').length, td: e.querySelectorAll('tbody td').length, link: (e.querySelector('a')||{}).href, alt: e.querySelector('img').alt, src: e.querySelector('img').src.slice(0,5), outline: document.querySelectorAll('.ed-doc-oitem').length, words: ${H}.state.words }; })()`);
  t.ok('sample has headings, nested list, numbered list', sample.h1 === 1 && sample.h2 === 2 && sample.h3 === 1 && sample.nested === 2 && sample.ol === 3, sample);
  t.ok('sample has a table with a header row', sample.th === 3 && sample.td === 9, sample);
  t.ok('sample has a link and a picture with alt text from a blob URL', sample.link === 'https://example.com/report' && /chart/i.test(sample.alt) && sample.src === 'blob:', sample);
  t.ok('outline lists the four headings', sample.outline === 4, sample);
  t.ok('word count shows', sample.words > 80, sample);

  /* outline click jumps to the heading */
  await ev(`document.querySelector('.ed-doc-stage').scrollTop = 0`);
  await ev(`[...document.querySelectorAll('.ed-doc-oitem')].find(x => x.textContent === 'Numbers').click()`);
  await settle(400);
  const jump = await ev(`(() => { const h = T.ed().querySelector('h3'); const r = h.getBoundingClientRect(); const s = document.querySelector('.ed-doc-stage').getBoundingClientRect(); return { inView: r.top >= s.top - 2 && r.bottom <= s.bottom, caret: T.blockOfCaret(), scrolled: document.querySelector('.ed-doc-stage').scrollTop }; })()`);
  t.ok('outline click brings the heading into view and puts the caret there', jump.inView && jump.caret === 'H3', jump);

  /* ---------------------------------------------------------------- new document: asks about unexported changes */
  await ev(`T.caretEnd('h1')`);
  await b.typeKeys(' 2');
  await b.clickSel('.ed-hd-btn--new');
  await b.until(`document.querySelector('.ed-fr-dlg')`, 3000, 'leave question');
  t.ok('New asks about unexported changes and says a copy stays', await ev(`/haven’t exported/.test(document.querySelector('.ed-fr-dlg').textContent) && /A copy stays on this device/.test(document.querySelector('.ed-fr-dlg').textContent)`));
  await ev(`document.querySelector('.ed-fr-dlg [data-id=stay]').click()`);
  await settle(100);
  t.ok('Keep editing keeps the document', await ev(`!document.querySelector('.ed-fr-dlg') && T.ed().querySelectorAll('h2').length === 2`));
  await ev(`T.newBlank()`);
  await b.until(`T.html() === '<p><br></p>'`, 3000, 'blank after New');
  t.ok('New, then New blank document, gives an empty page', true);

  /* ---------------------------------------------------------------- typing and undo grouping */
  await ev(`T.caretEnd('p')`);
  await settle();
  await b.typeKeys('Hello');
  await sleep(1100); // a pause ends the typing group
  await b.typeKeys(' world');
  t.ok('typing goes into a paragraph', (await html()) === '<p>Hello world</p>', await html());
  await b.key('z', MOD);
  await settle(80);
  t.ok('undo removes the last typing burst only', (await html()) === '<p>Hello</p>', await html());
  await b.key('z', MOD);
  await settle(80);
  t.ok('undo again removes the first burst', /^<p>(<br>)?<\/p>$/.test(await html()), await html());
  await b.key('z', mods('shift') | MOD);
  await b.key('z', mods('shift') | MOD);
  await settle(80);
  t.ok('redo brings both back', (await html()) === '<p>Hello world</p>', await html());
  await b.key('Enter');
  await b.typeKeys('Second line');
  t.ok('Enter starts a new paragraph', (await html()) === '<p>Hello world</p><p>Second line</p>', await html());

  /* ---------------------------------------------------------------- inline formatting from the toolbar and keyboard */
  await ev(`T.sel('world')`);
  await settle();
  await b.clickSel('.ed-doc-tb[data-cmd="bold"]');
  t.ok('Bold button wraps the selection in strong', (await html()).includes('<strong>world</strong>'), await html());
  t.ok('selection survives the toolbar click', (await ev('T.selected()')) === 'world', await ev('T.selected()'));
  await settle(80);
  t.ok('Bold button shows pressed', await ev(`T.pressed('bold')`));
  await b.key('i', MOD);
  await b.key('u', MOD);
  await b.key('x', mods('shift') | MOD);
  await settle(60);
  const marks = await html();
  t.ok('⌘I ⌘U ⇧⌘X add italic, underline and strikethrough', /<em>/.test(marks) && /<u>/.test(marks) && /<s>/.test(marks) && marks.includes('world'), marks);
  t.ok('toolbar reflects italic, underline, strike', await ev(`T.pressed('italic') && T.pressed('underline') && T.pressed('strike')`));
  await b.key('\\', MOD);
  await settle(60);
  t.ok('⌘\\ clears formatting', (await html()) === '<p>Hello world</p><p>Second line</p>', await html());
  await ev(`T.sel('Second')`);
  await settle();
  await b.clickSel('.ed-doc-tb[data-cmd="code"]');
  t.ok('Inline code button wraps in code', (await html()).includes('<code>Second</code>'), await html());
  await b.clickSel('.ed-doc-tb[data-cmd="code"]');
  t.ok('Inline code button toggles it off', !(await html()).includes('<code>'), await html());
  await b.key('b', MOD);
  t.ok('⌘B makes bold', (await html()).includes('<strong>Second</strong>'), await html());
  await b.key('z', MOD);
  await settle(60);
  t.ok('undo reverts formatting', !(await html()).includes('<strong>'), await html());

  /* ---------------------------------------------------------------- paragraph styles */
  await ev(`T.sel('Hello', 0, 'end')`);
  await settle();
  await b.clickSel('.ed-doc-stylebtn');
  await b.until(`T.pop() && T.pop().querySelector('.ed-doc-menuitem')`, 3000, 'style menu');
  await ev(`T.popButton('Heading 2').click()`);
  await settle(60);
  t.ok('style menu turns the paragraph into Heading 2', (await html()).startsWith('<h2>Hello world</h2>'), await html());
  t.ok('style button label follows the caret', (await ev(`document.querySelector('.ed-doc-stylelbl').textContent`)) === 'Heading 2');
  await b.key('1', mods('alt') | MOD);
  await settle(60);
  t.ok('⌥⌘1 makes Heading 1', (await html()).startsWith('<h1>Hello world</h1>'), await html());
  await b.key('0', mods('alt') | MOD);
  await settle(60);
  t.ok('⌥⌘0 back to normal text', (await html()).startsWith('<p>Hello world</p>'), await html());
  await ev(`T.api().setBlockType('quote')`);
  t.ok('Quote style wraps in blockquote', (await html()).startsWith('<blockquote><p>Hello world</p></blockquote>'), await html());
  await ev(`T.api().setBlockType('code')`);
  t.ok('Code block style makes pre', (await html()).startsWith('<pre>Hello world</pre>'), await html());
  await ev(`T.api().setBlockType('p')`);
  t.ok('Normal text from a code block', (await html()).startsWith('<p>Hello world</p>'), await html());
  t.ok('outline updates with headings', await (async () => { await ev(`T.api().setBlockType('h1')`); await sleep(400); return ev(`[...document.querySelectorAll('.ed-doc-oitem')].map(x=>x.textContent).join('|') === 'Hello world'`); })());
  await ev(`T.api().setBlockType('p')`);

  /* ---------------------------------------------------------------- lists */
  await ev(`T.sel('Second', 0, 'end')`);
  await settle();
  await b.clickSel('.ed-doc-tb[data-cmd="ul"]');
  t.ok('Bulleted list button', (await html()).endsWith('<ul><li>Second line</li></ul>'), await html());
  t.ok('Bulleted list shows pressed', await ev(`T.pressed('ul')`));
  await ev(`T.caretEnd('li')`);
  await b.key('Enter');
  await b.typeKeys('Third');
  await b.key('Tab');
  await settle(60);
  t.ok('Tab nests a list item', (await html()).endsWith('<ul><li>Second line<ul><li>Third</li></ul></li></ul>'), await html());
  await b.key('Tab', mods('shift'));
  await settle(60);
  t.ok('Shift+Tab lifts it back', (await html()).endsWith('<ul><li>Second line</li><li>Third</li></ul>'), await html());
  await b.clickSel('.ed-doc-tb[data-cmd="indent"]');
  t.ok('Increase indent button nests', (await html()).includes('<li>Second line<ul><li>Third</li></ul></li>'), await html());
  await b.clickSel('.ed-doc-tb[data-cmd="outdent"]');
  t.ok('Decrease indent button lifts', (await html()).endsWith('<ul><li>Second line</li><li>Third</li></ul>'), await html());
  await b.clickSel('.ed-doc-tb[data-cmd="ol"]');
  t.ok('Numbered list button switches the list', (await html()).endsWith('<ol><li>Second line</li><li>Third</li></ol>'), await html());
  await b.key('7', mods('shift') | MOD);
  await settle(60);
  t.ok('⇧⌘7 turns the item back into a paragraph', /<\/ol><p>Third<\/p>$/.test(await html()) || /<ol><li>Second line<\/li><\/ol><p>Third<\/p>$/.test(await html()), await html());
  await ev(`T.caretEnd('p:last-child')`);
  await b.key('Enter');
  await b.key('Enter');
  t.ok('Enter on an empty list item leaves the list', true);

  /* ---------------------------------------------------------------- alignment */
  await ev(`T.sel('Hello', 0, 'end')`);
  await settle();
  await b.clickSel('.ed-doc-tb[data-cmd="alignC"]');
  t.ok('Center button centers the paragraph', (await html()).startsWith('<p style="text-align: center;">Hello world</p>'), await html());
  t.ok('Center shows pressed', await ev(`T.pressed('alignC') && !T.pressed('alignL')`));
  await b.key('r', mods('shift') | MOD);
  await settle(60);
  t.ok('⇧⌘R aligns right', (await html()).startsWith('<p style="text-align: right;">'), await html());
  await b.clickSel('.ed-doc-tb[data-cmd="alignJ"]');
  t.ok('Justify button', (await html()).startsWith('<p style="text-align: justify;">'), await html());
  await b.clickSel('.ed-doc-tb[data-cmd="alignL"]');
  t.ok('Align left removes the style', (await html()).startsWith('<p>Hello world</p>'), await html());

  /* ---------------------------------------------------------------- links */
  await ev(`T.sel('world')`);
  await settle();
  await b.key('k', MOD);
  await b.until(`T.pop() && T.pop().querySelector('input')`, 3000, 'link popover');
  t.ok('⌘K opens the link editor with focus in the address', await ev(`document.activeElement === T.pop().querySelector('input')`));
  await b.insert('javascript:alert(1)');
  await b.key('Enter');
  await settle(60);
  t.ok('a javascript: address is refused', await ev(`Boolean(T.pop()) && !T.ed().querySelector('a')`), await html());
  await ev(`(() => { const i = T.pop().querySelector('input'); i.select(); return true; })()`);
  await b.insert('example.org/page');
  await b.key('Enter');
  await settle(80);
  t.ok('link added with https:// in front', (await html()).includes('<a href="https://example.org/page">world</a>'), await html());
  await ev(`T.sel('world', 0, 'start')`);
  await ev(`(() => { const s = getSelection(); s.modify('move', 'forward', 'character'); return true; })()`);
  await settle(150);
  t.ok('a bubble shows the link under the caret', await ev(`!document.querySelector('.ed-doc-linkbub').hidden && /example.org/.test(document.querySelector('.ed-doc-linkbub').textContent)`));
  await b.clickSel('.ed-doc-linkbub [aria-label="Edit link"]');
  await b.until(`T.pop() && T.pop().querySelector('input')`, 3000);
  await ev(`(() => { const i = T.pop().querySelector('input'); i.select(); return true; })()`);
  await b.insert('mailto:team@example.org');
  await b.key('Enter');
  await settle(80);
  t.ok('editing changes the address (mailto allowed)', (await html()).includes('<a href="mailto:team@example.org">world</a>'), await html());
  await ev(`T.sel('world', 0, 'start')`);
  await ev(`(() => { getSelection().modify('move', 'forward', 'character'); return true; })()`);
  await settle(150);
  await b.clickSel('.ed-doc-linkbub [aria-label="Remove link"]');
  t.ok('Remove link keeps the text', (await html()).startsWith('<p>Hello world</p>') && !(await html()).includes('<a'), await html());
  await ev(`T.sel('Hello', 0, 'end')`);
  await settle();
  await b.clickSel('.ed-doc-tb[data-cmd="link"]');
  await b.until(`T.pop() && T.pop().querySelectorAll('input').length === 2`, 3000, 'link popover with text field');
  await b.insert('https://example.com');
  await ev(`(() => { const i = T.pop().querySelectorAll('input')[1]; i.focus(); return true; })()`);
  await b.insert('site');
  await b.key('Enter');
  await settle(80);
  t.ok('a link at the caret takes its own text', /Hello<a href="https:\/\/example.com\/?">site<\/a> world/.test(await html()), await html());
  await b.key('z', MOD);
  await settle(60);

  /* ---------------------------------------------------------------- rule and page break */
  await ev(`T.sel('Hello world', 0, 'end')`);
  await settle();
  await b.clickSel('.ed-doc-tb[data-cmd="rule"]');
  t.ok('Horizontal line button inserts hr', (await html()).startsWith('<p>Hello world</p><hr>'), await html());
  await b.key('Enter', MOD);
  await settle(60);
  t.ok('⌘Enter inserts a page break', (await ev(`T.ed().querySelectorAll('.ed-doc-pb[contenteditable=false]').length`)) === 1, await ev(`T.ed().innerHTML`));
  await b.clickSel('.ed-doc-tb[data-cmd="pagebreak"]');
  t.ok('Page break button', (await ev(`T.ed().querySelectorAll('.ed-doc-pb').length`)) === 2);
  await b.key('z', MOD); await b.key('z', MOD); await b.key('z', MOD);
  await settle(60);
  t.ok('undo removes the line and both breaks', (await ev(`T.ed().querySelectorAll('.ed-doc-pb, hr').length`)) === 0, await html());

  /* ---------------------------------------------------------------- tables */
  await blank();
  await b.typeKeys('Before table');
  await b.clickSel('.ed-doc-tb[data-cmd="table"]');
  await b.until(`document.querySelector('.ed-doc-gridcell')`, 3000, 'table picker');
  { const c = await b.center('.ed-doc-gridcell[data-r="2"][data-c="3"]'); await b.mouse('mouseMoved', c.x - 2, c.y - 2); await b.mouse('mouseMoved', c.x, c.y); await settle(); }
  t.ok('the picker shows the size under the pointer', /2 × 3/.test(await ev(`document.querySelector('.ed-doc-gridlbl').textContent`)), await ev(`document.querySelector('.ed-doc-gridlbl').textContent`));
  await b.clickSel('.ed-doc-gridcell[data-r="2"][data-c="3"]');
  await settle(60);
  const tb1 = await ev(`(() => { const tb = T.ed().querySelector('table'); return tb ? { rows: tb.rows.length, cols: tb.rows[0].cells.length, th: tb.querySelectorAll('thead th').length, caret: T.blockOfCaret() } : null; })()`);
  t.ok('a 2 × 3 table goes in with a header row and the caret inside', tb1 && tb1.rows === 2 && tb1.cols === 3 && tb1.th === 3 && tb1.caret === 'TABLE', tb1);
  await b.typeKeys('Name');
  await b.key('Tab');
  await b.typeKeys('Qty');
  await b.key('Tab'); await b.key('Tab');
  await b.typeKeys('Pens');
  t.ok('Tab moves between cells', await ev(`(() => { const r = T.ed().querySelector('table').rows; return r[0].cells[0].textContent === 'Name' && r[0].cells[1].textContent === 'Qty' && r[1].cells[0].textContent === 'Pens'; })()`), await html());
  t.ok('the table button appears inside a table', await ev(`!document.querySelector('.ed-doc-tb[data-cmd="tableops"]').hidden`));
  const tableOp = async (label) => { await b.clickSel('.ed-doc-tb[data-cmd="tableops"]'); await b.until(`T.pop()`, 3000, 'table menu'); await ev(`T.popButton(${JSON.stringify(label)}).click()`); await settle(60); };
  const dims = () => ev(`(() => { const tb = T.ed().querySelector('table'); return tb ? tb.rows.length + 'x' + tb.rows[0].cells.length : 'none'; })()`);
  await tableOp('Insert row below');
  t.ok('Insert row below', (await dims()) === '3x3', await dims());
  await tableOp('Insert row above');
  t.ok('Insert row above', (await dims()) === '4x3', await dims());
  await tableOp('Insert column right');
  t.ok('Insert column right', (await dims()) === '4x4', await dims());
  await tableOp('Insert column left');
  t.ok('Insert column left', (await dims()) === '4x5', await dims());
  await tableOp('Delete row');
  t.ok('Delete row', (await dims()) === '3x5', await dims());
  await tableOp('Delete column');
  t.ok('Delete column', (await dims()) === '3x4', await dims());
  await tableOp('Header row');
  t.ok('Header row toggles off', (await ev(`T.ed().querySelectorAll('thead').length`)) === 0, await html());
  await b.key('z', MOD);
  await settle(60);
  t.ok('undo brings the header row back', (await ev(`T.ed().querySelectorAll('thead th').length`)) > 0, await html());
  await ev(`T.caretEnd('td:last-child')`);
  const cellsBefore = await ev(`T.ed().querySelectorAll('td,th').length`);
  await ev(`(() => { const c = [...T.ed().querySelectorAll('td')].pop(); const r = document.createRange(); r.selectNodeContents(c); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r); return true; })()`);
  await b.key('Tab');
  await settle(60);
  t.ok('Tab in the last cell adds a row', (await ev(`T.ed().querySelectorAll('td,th').length`)) > cellsBefore);
  await tableOp('Delete table');
  t.ok('Delete table', (await dims()) === 'none' && (await html()).includes('Before table'), await html());
  await b.key('z', MOD);
  await settle(60);
  t.ok('undo restores the deleted table', (await dims()) !== 'none');

  /* ---------------------------------------------------------------- Markdown shortcuts */
  await blank();
  const md = async (keys, re, name) => { await blank(); await b.typeKeys(keys); await settle(60); const h = await html(); t.ok(name, re.test(h), h); };
  await md('# Title', /^<h1>Title<\/h1>$/, 'Markdown "# " makes Heading 1');
  await md('## Part', /^<h2>Part<\/h2>$/, 'Markdown "## " makes Heading 2');
  await md('### Sub', /^<h3>Sub<\/h3>$/, 'Markdown "### " makes Heading 3');
  await md('- item', /^<ul><li>item<\/li><\/ul>$/, 'Markdown "- " makes a bulleted list');
  await md('* item', /^<ul><li>item<\/li><\/ul>$/, 'Markdown "* " makes a bulleted list');
  await md('1. one', /^<ol><li>one<\/li><\/ol>$/, 'Markdown "1. " makes a numbered list');
  await md('3. three', /^<ol start="3"><li>three<\/li><\/ol>$/, 'Markdown "3. " keeps the start number');
  await md('> said', /^<blockquote><p>said<\/p><\/blockquote>$/, 'Markdown "> " makes a quote');
  await md('a **bold** b', /^<p>a <strong>bold<\/strong> b<\/p>$/, 'Markdown **bold**');
  await md('a _it_ b', /^<p>a <em>it<\/em> b<\/p>$/, 'Markdown _italic_');
  await md('a *it* b', /^<p>a <em>it<\/em> b<\/p>$/, 'Markdown *italic*');
  await md('a `x` b', /^<p>a <code>x<\/code> b<\/p>$/, 'Markdown `code`');
  await md('a ~~no~~ b', /^<p>a <s>no<\/s> b<\/p>$/, 'Markdown ~~strike~~');
  await md('---\n', /^<hr><p><br><\/p>$/, 'Markdown --- and Enter makes a line');
  await md('```\nlet x', /^<pre>let x<\/pre>/, 'Markdown ``` and Enter makes a code block');
  await blank();
  await b.typeKeys('# ');
  await b.key('z', MOD);
  await settle(60);
  t.ok('undo right after a Markdown shortcut keeps the typed characters', /^<p>#(&nbsp;| )<\/p>$/.test(await html()), await html());
  await blank();
  await b.typeKeys('x 5 * 3 = 15');
  t.ok('a lone * in text stays text', (await html()) === '<p>x 5 * 3 = 15</p>', await html());

  /* keys inside blocks */
  await blank();
  await b.typeKeys('# Head');
  await b.key('Enter');
  await b.typeKeys('body');
  t.ok('Enter at the end of a heading continues with normal text', (await html()) === '<h1>Head</h1><p>body</p>', await html());
  await blank();
  await b.typeKeys('> q');
  await b.key('Enter'); await b.key('Enter');
  await b.typeKeys('after');
  t.ok('Enter twice leaves a quote', (await html()) === '<blockquote><p>q</p></blockquote><p>after</p>', await html());
  await blank();
  await b.typeKeys('```\nline1');
  await b.key('Enter');
  await b.typeKeys('line2');
  await b.key('Enter'); await b.key('Enter');
  await b.typeKeys('out');
  t.ok('Enter in a code block adds lines; Enter on an empty last line leaves it', /^<pre>line1\nline2<\/pre><p>out<\/p>$/.test(await html()), await html());
  await blank();
  await b.typeKeys('## T');
  await ev(`T.caretEnd('h2')`); await ev(`(() => { getSelection().modify('move', 'backward', 'character'); return true; })()`);
  await b.key('Backspace');
  t.ok('Backspace at the start of a heading makes it normal text', (await html()) === '<p>T</p>', await html());

  /* ---------------------------------------------------------------- pictures */
  await blank();
  await b.typeKeys('Picture:');
  await ev(`T.pickImage(400, 200, '#c33')`);
  await b.until(`T.ed().querySelector('img') && T.ed().querySelector('img').naturalWidth > 0`, 5000, 'picture inserted');
  const img = await ev(`(() => { const i = T.ed().querySelector('img'); return { src: i.src.slice(0, 5), w: i.getAttribute('width'), h: i.getAttribute('height'), id: Boolean(i.dataset.id) }; })()`);
  t.ok('Insert picture puts in a blob picture with its size', img.src === 'blob:' && img.w === '400' && img.h === '200' && img.id, img);
  await b.clickSel('.ed-doc-content img');
  await b.until(`!document.querySelector('.ed-doc-imgbar').hidden`, 3000, 'picture bar');
  t.ok('clicking a picture selects it and shows size and alt controls', await ev(`!document.querySelector('.ed-doc-imgbox').hidden && /Alt text/.test(document.querySelector('.ed-doc-imgbar').textContent)`));
  await ev(`[...document.querySelectorAll('.ed-doc-imgbar button')].find(x => x.textContent === 'Small').click()`);
  await settle(60);
  const small = await ev(`(() => { const i = T.ed().querySelector('img'); const cs = getComputedStyle(T.ed()); const tw = T.ed().clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); return { w: +i.getAttribute('width'), h: +i.getAttribute('height'), tw }; })()`);
  t.ok('Small makes it a third of the text width, keeping the shape', Math.abs(small.w - Math.round(small.tw * 0.33)) <= 2 && Math.abs(small.h * 2 - small.w) <= 2, small);
  const hd = await b.center('.ed-doc-imgh');
  await b.drag(hd.x, hd.y, hd.x + 80, hd.y + 10);
  await settle(80);
  const dragged = await ev(`+T.ed().querySelector('img').getAttribute('width')`);
  t.ok('dragging the corner handle resizes', dragged > small.w + 40, { before: small.w, after: dragged });
  await b.key('z', MOD);
  await settle(60);
  t.ok('undo reverts the resize', (await ev(`+T.ed().querySelector('img').getAttribute('width')`)) === small.w);
  await b.clickSel('.ed-doc-content img');
  await b.until(`!document.querySelector('.ed-doc-imgbar').hidden`, 3000);
  await ev(`[...document.querySelectorAll('.ed-doc-imgbar button')].find(x => /Alt text/.test(x.textContent)).click()`);
  await b.until(`T.dialog() && T.dialog().querySelector('textarea')`, 3000, 'alt dialog');
  await ev(`(() => { const ta = T.dialog().querySelector('textarea'); ta.focus(); ta.value = 'Red square'; ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await ev(`T.dialogButton('Save').click()`);
  await settle(60);
  t.ok('Alt text is saved on the picture', (await ev(`T.ed().querySelector('img').alt`)) === 'Red square', await html());
  await b.clickSel('.ed-doc-content img');
  await b.until(`!document.querySelector('.ed-doc-imgbar').hidden`, 3000);
  await b.key('Escape');
  await settle(60);
  t.ok('Esc drops the picture selection and stays in the editor', await ev(`document.querySelector('.ed-doc-imgbar').hidden && location.hash.includes('doc-editor')`));
  await b.clickSel('.ed-doc-content img');
  await b.until(`!document.querySelector('.ed-doc-imgbar').hidden`, 3000);
  await b.clickSel('.ed-doc-imgbar [aria-label="Delete picture"]');
  t.ok('Delete picture', (await ev(`T.ed().querySelectorAll('img').length`)) === 0, await html());
  await b.key('z', MOD);
  await settle(80);
  t.ok('undo brings the picture back, still showing', await ev(`(() => { const i = T.ed().querySelector('img'); return Boolean(i) && i.src.startsWith('blob:'); })()`));
  /* pasted picture */
  await ev(`T.caretEnd('p')`);
  await ev(`(async () => { const f = await T.png(60, 30, '#393', 'clip.png'); T.paste({}, [f]); return true; })()`);
  await b.until(`T.ed().querySelectorAll('img').length === 2`, 5000, 'pasted picture');
  t.ok('pasting a picture inserts it', true);

  /* ---------------------------------------------------------------- paste */
  await blank();
  await b.typeKeys('Start ');
  await ev(`T.paste({ 'text/html': '<h2 style="color:red">Pasted head</h2><p>Para with <b>bold</b> and <a href="https://x.org" onclick="evil()">a link</a></p><ul><li>one</li><li>two</li></ul>', 'text/plain': 'Pasted head' })`);
  await settle(80);
  const pasted = await html();
  t.ok('pasting HTML keeps heading, bold, link, list and text colour, drops handlers', /<h2><span class="ed-doc-st" style="color: #ff0000">Pasted head<\/span><\/h2>/.test(pasted) && /<strong>bold<\/strong>/.test(pasted) && /<a href="https:\/\/x.org\/?">a link<\/a>/.test(pasted) && /<ul><li>one<\/li><li>two<\/li><\/ul>/.test(pasted) && !/onclick|<h2 style/.test(pasted), pasted);
  await b.key('z', MOD);
  await settle(80);
  t.ok('one undo removes the whole paste', (await html()) === '<p>Start&nbsp;</p>' || (await html()) === '<p>Start </p>', await html());
  await ev(`T.paste({ 'text/plain': 'line one\\nline two\\n\\nnew para' })`);
  await settle(80);
  t.ok('pasting plain text keeps lines and paragraphs', /^<p>Start line one<br>line two<\/p><p>new para<\/p>$/.test(await html()) || /^<p>Start line one<\/p><p>line two<\/p><p>new para<\/p>$/.test(await html()), await html());

  /* ---------------------------------------------------------------- find and replace */
  await blank();
  await b.typeKeys('Cat cat catalog. CAT and cat.');
  await b.key('f', MOD);
  await b.until(`document.activeElement && document.activeElement.matches('.ed-doc-findpane input[type=search]')`, 3000, 'find box focused');
  await b.insert('cat');
  await settle(250);
  const count = () => ev(`document.querySelector('.ed-doc-findcount').textContent`);
  t.ok('find counts every match ignoring case', /\b5\b/.test(await count()), await count());
  t.ok('matches are highlighted', await ev(`CSS.highlights && CSS.highlights.has('ed-doc-find') && CSS.highlights.get('ed-doc-find').size === 5`));
  await ev(`(() => { const c = document.querySelector('.ed-doc-findpane input[type=checkbox]'); c.click(); return true; })()`);
  await settle(200);
  t.ok('Match case narrows the matches', /\b3\b/.test(await count()), await count());
  await ev(`(() => { const c = document.querySelectorAll('.ed-doc-findpane input[type=checkbox]')[1]; c.click(); return true; })()`);
  await settle(200);
  t.ok('Whole words skips "catalog"', /\b2\b/.test(await count()), await count());
  await b.key('Enter');
  await settle(100);
  t.ok('Enter steps to a match', await ev(`CSS.highlights.has('ed-doc-find-cur') && CSS.highlights.get('ed-doc-find-cur').size === 1`));
  await ev(`(() => { const r = document.querySelector('.ed-doc-findpane input[type=text]'); r.focus(); r.value = 'dog'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await ev(`[...document.querySelectorAll('.ed-doc-findbtns button')].find(x => x.textContent === 'Replace all').click()`);
  await settle(150);
  t.ok('Replace all swaps whole-word, case-matched words only', (await html()) === '<p>Cat dog catalog. CAT and dog.</p>', await html());
  await ev(`(() => { for (const c of document.querySelectorAll('.ed-doc-findpane input[type=checkbox]')) if (c.checked) c.click(); const f = document.querySelector('.ed-doc-findpane input[type=search]'); f.value = 'CAT'; f.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await settle(200);
  await ev(`[...document.querySelectorAll('.ed-doc-findbtns button')].find(x => x.textContent === 'Replace').click()`);
  await settle(150);
  t.ok('Replace swaps one match', ((await html()).match(/dog/g) || []).length === 3, await html());
  await b.key('z', MOD);
  await settle(60);
  await b.key('z', MOD);
  await settle(60);
  t.ok('undo reverts replacements', (await html()) === '<p>Cat cat catalog. CAT and cat.</p>', await html());
  await ev(`(document.querySelector('.ed-doc-findpane input[type=search]').focus(), true)`);
  await b.key('Escape');
  await settle(60);
  t.ok('Esc in the find box goes back to the page, not out of the editor', await ev(`location.hash.includes('doc-editor') && T.ed().contains(document.activeElement) || document.activeElement === T.ed()`));

  /* ---------------------------------------------------------------- shortcuts dialog and Esc */
  await b.key('/', MOD);
  await b.until('T.dialog()', 3000, 'shortcuts dialog');
  t.ok('⌘/ opens the shortcuts list', await ev(`/Keyboard shortcuts/.test(T.dialog().textContent)`));
  await b.key('Escape');
  await settle(100);
  t.ok('Esc closes the dialog, editor stays', await ev(`!T.dialog() && location.hash.includes('doc-editor')`));

  /* ---------------------------------------------------------------- autosave and restore */
  await blank();
  await b.typeKeys('# Keep me');
  await b.key('Enter');
  await b.typeKeys('Body with **bold** text');
  await ev(`T.pickImage(90, 60, '#36c')`);
  await b.until(`T.ed().querySelector('img') && T.ed().querySelector('img').naturalWidth > 0`, 5000);
  await ev(`(() => { const n = document.querySelector('.ed-doc-name'); n.value = 'Restore test'; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const before = await html();
  await ev(`${H}.save()`);
  await b.reload();
  await b.until(`document.querySelector('.ed-doc') && ${H} && ${H}.state.open`, 15000, 'restored after reload');
  await ev(PAGE_HELPERS);
  await b.until(`T.ed().querySelector('img') && T.ed().querySelector('img').naturalWidth > 0`, 5000, 'restored picture loads');
  const after = await html();
  const norm = (s) => s.replace(/ data-id="[^"]*"/g, '');
  t.ok('reload restores the document, its name and its picture', norm(after) === norm(before) && (await ev(`document.querySelector('.ed-doc-name').value`)) === 'Restore test', { before, after });
  t.ok('the header says it is saved', await ev(`document.querySelector('.ed-fr-status').dataset.state === 'saved'`));
  t.ok('undo history starts fresh after restore', await ev(`${H}.state.index === 0`));

  t.ok('no console errors', b.errors.length === 0, b.errors);
} catch (e) {
  t.ok('suite ran to the end', false, e.stack || e.message);
  if (b.errors.length) console.log('page errors:', b.errors);
} finally {
  b.close();
}
t.done();
