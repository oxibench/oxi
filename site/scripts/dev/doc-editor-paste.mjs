// Document editor, paste sanitising: hostile HTML, Word and Google Docs clipboard HTML, plain text, huge input.
// Every paste goes through a real paste event on the page. Nothing pasted may run code, load anything remote,
// or leave a handler, style, frame or form behind.
// Usage: PORT=8163 node site/scripts/dev/doc-editor-paste.mjs
import { openEditor, reporter, H, sleep } from './doc-editor-lib.mjs';
import { PAGE_HELPERS } from './doc-editor-helpers.mjs';

const t = reporter('doc-editor paste');
const b = await openEditor({ width: 1300, height: 900 });
const ev = (x) => b.ev(x);

/** Clears the page, pastes, and returns the editor's model HTML and the raw page DOM. */
async function paste(data, { into, at } = {}) {
  await ev(`(() => { const e = T.ed(); e.innerHTML = ${JSON.stringify(into || '<p><br></p>')}; const c = e.querySelector(${JSON.stringify(at || 'p')}); const r = document.createRange(); r.selectNodeContents(c); r.collapse(false); e.focus(); getSelection().removeAllRanges(); getSelection().addRange(r); return true; })()`);
  await sleep(30);
  const prevented = await ev(`T.paste(${JSON.stringify(data)})`);
  await sleep(120);
  return { prevented, html: await ev('T.html()'), raw: await ev('T.ed().innerHTML') };
}
const clean = (raw) => !/\son[a-z]+=|javascript:|vbscript:|<script|<style|<iframe|<object|<embed|<svg|<math|<form|<input|<link|<meta|<base|<template|<noscript|srcdoc|xlink/i.test(raw)
  && safeStyles(raw.replace(/<div class="ed-doc-pb"[^>]*>/g, ''));
// The only inline styles the editor writes: alignment, run colour/highlight/font/size, line spacing, indent,
// cell fill and column width. Nothing that can load or run anything.
const STYLE_PROPS = new Set(['text-align', 'color', 'background-color', 'font-family', 'font-size', 'line-height', 'margin-left', 'width']);
function safeStyles(raw) {
  for (const [, v] of raw.matchAll(/style="([^"]*)"/g)) {
    if (/url\(|expression|javascript|@import|behavior|position|&lt;/i.test(v)) return false;
    for (const d of v.split(';').map((x) => x.trim()).filter(Boolean)) if (!STYLE_PROPS.has(d.split(':')[0].trim())) return false;
  }
  return true;
}

try {
  await ev(PAGE_HELPERS);
  await ev(`[...document.querySelectorAll('.ed-doc-empty .ed-fr-start button')].find(x=>/blank/i.test(x.textContent)).click()`);
  await b.until(`${H}.state.open`);
  await ev(`(window.__pwn = 0, true)`);
  const origin = new URL(await ev('location.href')).origin;

  /* ---------------------------------------------------------------- scripts and handlers */
  let r = await paste({ 'text/html': '<p>ok</p><script>window.__pwn=1</script><p>after</p>' });
  t.ok('script dropped, text around it kept', r.prevented && r.html === '<p>ok</p><p>after</p>' && clean(r.raw), r.html);
  r = await paste({ 'text/html': '<p>pic <img src="x" onerror="window.__pwn=2"> end</p><svg onload="window.__pwn=3"><circle r=5></circle></svg>' });
  t.ok('img onerror and svg onload never run, both dropped', clean(r.raw) && !/<img/.test(r.raw), r.raw);
  r = await paste({ 'text/html': '<p onclick="window.__pwn=4" onmouseover="x()" style="color:red;background:url(javascript:alert(1))" class="evil" id="T" data-x="1" title="t">Styled</p>' });
  t.ok('handlers, url() styles, classes, ids and data attributes dropped; the text colour stays', r.html === '<p><span class="ed-doc-st" style="color: #ff0000">Styled</span></p>' && clean(r.raw) && !/evil|data-x|title=|id="T"/.test(r.raw), r.raw);
  r = await paste({ 'text/html': '<iframe src="https://evil.example/" srcdoc="<script>window.__pwn=5</script>"></iframe><object data="x.swf"></object><embed src="x"><form action="https://evil.example"><input name="a" value="v"><button>Go</button></form><p>left</p>' });
  t.ok('iframe, object, embed, form and inputs dropped', clean(r.raw) && /left/.test(r.html) && !/Go/.test(r.html), r.raw);
  r = await paste({ 'text/html': '<style>body{display:none}</style><link rel="stylesheet" href="https://evil.example/x.css"><meta http-equiv="refresh" content="0;url=https://evil.example"><base href="https://evil.example/"><p>still here</p>' });
  t.ok('style, link, meta refresh and base dropped', r.html === '<p>still here</p>' && clean(r.raw) && (await ev('location.href')).startsWith(origin), r.raw);
  r = await paste({ 'text/html': '<template><img src=x onerror="window.__pwn=6"></template><noscript><p title="</noscript><img src=x onerror=window.__pwn=7>"></p></noscript><p>m</p>' });
  t.ok('template and noscript tricks leave nothing behind', clean(r.raw) && !/<img/.test(r.raw), r.raw);
  r = await paste({ 'text/html': '<math><mtext><table><mglyph><style><img src=x onerror="window.__pwn=8">' });
  t.ok('mutation-XSS markup is inert', clean(r.raw) && !/<img/.test(r.raw), r.raw);

  /* ---------------------------------------------------------------- links */
  r = await paste({ 'text/html': '<p><a href="javascript:alert(1)">a</a> <a href=" JaVaScRiPt:alert(1)">b</a> <a href="jav&#x09;ascript:alert(1)">c</a> <a href="data:text/html,<script>alert(1)</script>">d</a> <a href="vbscript:x">e</a> <a href="file:///etc/passwd">f</a></p>' });
  t.ok('javascript:, data:, vbscript: and file: links lose the link, keep the words', !/<a /.test(r.html) && /a b c d e f/.test(r.html.replace(/&nbsp;/g, ' ')), r.html);
  r = await paste({ 'text/html': '<p><a href="https://shop.example/item?id=7&utm_source=news&utm_medium=mail&fbclid=XYZ&gclid=abc">shop</a> <a href="https://www.google.com/url?q=https://real.example/page&amp;sa=D&amp;ust=1">g</a> <a href="mailto:a@example.org">m</a> <a href="#part">p</a> <a href="/relative">r</a></p>' });
  t.ok('tracking parameters stripped from links', /href="https:\/\/shop.example\/item\?id=7"/.test(r.html), r.html);
  t.ok('Google redirect links unwrapped', /href="https:\/\/real.example\/page"/.test(r.html), r.html);
  t.ok('mailto and # links kept; relative links lose the link', /href="mailto:a@example.org"/.test(r.html) && /href="#part"/.test(r.html) && !/relative/.test(r.html.match(/href="[^"]*"/g).join(' ')), r.html);
  t.ok('pasted links never carry target or rel tricks', !/target=|rel=/.test(r.raw), r.raw);

  /* ---------------------------------------------------------------- pictures */
  const png1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  r = await paste({ 'text/html': `<p>a<img src="https://tracker.example/pixel.gif" width="1" height="1">b<img srcset="https://evil.example/x.png 2x">c<img src="//evil.example/y.png">d</p>` });
  t.ok('remote pictures are left out', !/<img/.test(r.raw), r.raw);
  t.ok('a note says pictures from the web were left out', await ev(`[...document.querySelectorAll('.sx-toast')].some(x => /from the web/.test(x.textContent))`));
  r = await paste({ 'text/html': `<p>x<img src="data:image/png;base64,${png1}" alt="dot" width="20" height="20">y</p>` });
  t.ok('a picture inside the pasted HTML (data URL) is kept, as the editor\'s own blob', /<img [^>]*src="blob:/.test(r.raw) && /alt="dot"/.test(r.raw), r.raw);
  r = await paste({ 'text/html': `<p><img src="data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="window.__pwn=9"><script>window.__pwn=10</script></svg>').toString('base64')}"><img src="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="><img src="data:image/png;base64,AAAA"></p><p>z</p>` });
  t.ok('SVG, HTML-in-data and broken data pictures are not kept', !/<img/.test(r.raw) && clean(r.raw), r.raw);
  r = await paste({ 'text/html': `<p><img src="blob:${origin}/not-mine"></p><p>q</p>` });
  t.ok('a blob URL the editor did not make is not kept', !/<img/.test(r.raw), r.raw);

  /* ---------------------------------------------------------------- Word */
  const word = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta name=Generator content="Microsoft Word 15"><style><!-- p.MsoNormal {margin:0cm;} --></style><!--[if gte mso 9]><xml><w:WordDocument><w:View>Normal</w:View></w:WordDocument></xml><![endif]--></head>
<body lang=EN-US><!--StartFragment--><p class=MsoTitle>Meeting notes<o:p></o:p></p>
<h2 style='mso-margin-top-alt:12pt'><span style='mso-fareast-font-family:"Times New Roman"'>Agenda<o:p></o:p></span></h2>
<p class=MsoNormal><b style='mso-bidi-font-weight:normal'>Bold</b> and <i>italic</i> and <span style='text-decoration:underline'>under</span><o:p>&nbsp;</o:p></p>
<p class=MsoListParagraphCxSpFirst style='text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span><![endif]>First point<o:p></o:p></p>
<p class=MsoListParagraphCxSpMiddle style='margin-left:72.0pt;text-indent:-18.0pt;mso-list:l0 level2 lfo1'><![if !supportLists]><span style='font-family:"Courier New"'>o<span>&nbsp;&nbsp; </span></span><![endif]>Sub point<o:p></o:p></p>
<p class=MsoListParagraphCxSpLast style='text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span>·<span>&nbsp;&nbsp;&nbsp; </span></span><![endif]>Second point<o:p></o:p></p>
<p class=MsoListParagraphCxSpFirst style='text-indent:-18.0pt;mso-list:l1 level1 lfo2'><![if !supportLists]><span>1.<span>&nbsp;&nbsp; </span></span><![endif]>Numbered one<o:p></o:p></p>
<p class=MsoListParagraphCxSpLast style='text-indent:-18.0pt;mso-list:l1 level1 lfo2'><![if !supportLists]><span>2.<span>&nbsp;&nbsp; </span></span><![endif]>Numbered two<o:p></o:p></p>
<table class=MsoTableGrid border=1 cellspacing=0 cellpadding=0 style='border-collapse:collapse;mso-yfti-tbllook:1184'><tr><td width=200 valign=top style='width:150pt;border:solid windowtext 1.0pt'><p class=MsoNormal>Cell A<o:p></o:p></p></td><td><p class=MsoNormal>Cell B<o:p></o:p></p></td></tr></table>
<v:shape id="x" style='width:10pt'><v:imagedata src="file:///C:/Users/x/clip_image001.png"/></v:shape>
<p class=MsoNormal><span style='mso-spacerun:yes'>&nbsp;</span>End<o:p></o:p></p><!--EndFragment--></body></html>`;
  r = await paste({ 'text/html': word, 'text/plain': 'Meeting notes' });
  t.ok('Word: title becomes Heading 1, heading kept', /^<h1>Meeting notes<\/h1><h2>Agenda<\/h2>/.test(r.html), r.html);
  t.ok('Word: bold, italic, underline from tags and styles', /<strong>Bold<\/strong>/.test(r.html) && /<em>italic<\/em>/.test(r.html) && /<u>under<\/u>/.test(r.html), r.html);
  t.ok('Word: mso-list paragraphs become a nested bulleted list without the bullet characters', /<ul><li>First point<ul><li>Sub point<\/li><\/ul><\/li><li>Second point<\/li><\/ul>/.test(r.html) && !/·|>o&nbsp;/.test(r.html), r.html);
  t.ok('Word: numbered paragraphs become a numbered list', /<ol><li>Numbered one<\/li><li>Numbered two<\/li><\/ol>/.test(r.html), r.html);
  t.ok('Word: table kept, no o:p, mso styles, VML or local file pictures', /<table>.*Cell A.*Cell B.*<\/table>/.test(r.html) && !/o:p|mso|v:shape|file:|MsoNormal|class=/.test(r.raw), r.raw);

  /* ---------------------------------------------------------------- Google Docs */
  const gdocs = `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1234abcd"><h1 dir="ltr" style="line-height:1.38;margin-top:20pt;margin-bottom:6pt;"><span style="font-size:20pt;font-family:Arial;font-weight:400;">Doc title</span></h1><p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;"><span style="font-size:11pt;font-family:Arial;font-weight:700;">Heavy</span><span style="font-size:11pt;font-family:Arial;font-weight:400;"> plain </span><span style="font-size:11pt;font-family:Arial;font-style:italic;">slanted</span><span style="font-size:11pt;text-decoration:line-through;"> gone</span><span style="font-family:'Courier New';"> mono</span><span style="vertical-align:super;">2</span></p><ul style="margin-top:0;margin-bottom:0;"><li dir="ltr" style="list-style-type:disc;font-size:11pt;" aria-level="1"><p dir="ltr" role="presentation"><span>Item one</span></p></li><li dir="ltr" aria-level="1"><p dir="ltr" role="presentation"><span>Item two</span></p></li></ul><br><p dir="ltr" style="text-align:center;"><a href="https://www.google.com/url?q=https://docs.example/x&amp;sa=D&amp;source=editors" style="text-decoration:none;"><span style="color:#1155cc;text-decoration:underline;">centered link</span></a></p></b>`;
  r = await paste({ 'text/html': gdocs, 'text/plain': 'Doc title' });
  t.ok('Google Docs: the font-weight:normal wrapper does not bold everything', !/<strong>Doc title|<strong><h1|<strong>[^<]*plain/.test(r.html) && /<h1>Doc title<\/h1>/.test(r.html), r.html);
  t.ok('Google Docs: weight 700, italic, line-through, monospace, superscript spans become marks', /<strong>Heavy<\/strong>/.test(r.html) && /<em>slanted<\/em>/.test(r.html) && /<s>(&nbsp;| )?gone<\/s>/.test(r.html) && /<code>(&nbsp;| )?mono<\/code>/.test(r.html) && /<sup>2<\/sup>/.test(r.html), r.html);
  t.ok('Google Docs: list items lose their inner paragraphs', /<ul><li>Item one<\/li><li>Item two<\/li><\/ul>/.test(r.html), r.html);
  t.ok('Google Docs: centered paragraph and unwrapped link, underline inside links not doubled', /<p style="text-align: center;"><a href="https:\/\/docs.example\/x">centered link<\/a><\/p>/.test(r.html), r.html);
  t.ok('Google Docs: no dir, role, aria or guid attributes left', !/dir=|role=|aria-|docs-internal/.test(r.raw), r.raw);

  /* ---------------------------------------------------------------- plain text */
  r = await paste({ 'text/plain': '<script>window.__pwn=11</script>\n<b>not bold</b>' });
  t.ok('plain text with markup stays literal text', /&lt;script&gt;window.__pwn=11&lt;\/script&gt;/.test(r.html) && /&lt;b&gt;not bold&lt;\/b&gt;/.test(r.html) && !/<strong>/.test(r.html), r.html);

  /* ---------------------------------------------------------------- where it lands */
  r = await paste({ 'text/html': '<h1>Big</h1><ul><li>x</li></ul><p>para</p>' }, { into: '<table><tbody><tr><td>cell </td><td>b</td></tr></tbody></table><p><br></p>', at: 'td' });
  t.ok('pasting blocks into a table cell keeps them inside the cell as lines', /<td>cell Big(<br>|\s)*(• |- )?x(<br>|\s)*para<\/td>/.test(r.html) && (await ev(`T.ed().querySelectorAll('table').length`)) === 1 && !/<td>((?!<\/td>)[^])*<(h1|ul|p)>/.test(r.html), r.html);
  r = await paste({ 'text/html': '<h1>Head</h1><p><b>bold</b> words</p>' }, { into: '<pre>code </pre>', at: 'pre' });
  t.ok('pasting into a code block pastes plain text', /^<pre>code Head\s*\n?\s*bold words\s*<\/pre>/.test(r.html.replace(/<br>/g, '\n')) && !/<strong>|<h1>/.test(r.html), r.html);

  /* ---------------------------------------------------------------- odd sizes */
  r = await paste({ 'text/html': '<table><tr><td colspan="1000" rowspan="-5">A</td><td colspan="x">B</td></tr></table><ol start="99999999999"><li>n</li></ol>' });
  t.ok('absurd colspan/rowspan and list start numbers are clamped', !/colspan="1000"|rowspan="-5"|start="99999999999"/.test(r.raw), r.raw);
  const deep = '<div>'.repeat(4000) + 'deep text' + '</div>'.repeat(4000);
  const t0 = Date.now();
  r = await paste({ 'text/html': deep });
  t.ok('4000 nested divs paste without hanging and keep the words', Date.now() - t0 < 8000 && /deep text/.test(r.html), Date.now() - t0);
  const huge = '<p>' + 'lorem ipsum dolor '.repeat(60000) + '</p>' + '<p>row</p>'.repeat(20000);
  const t1 = Date.now();
  r = await paste({ 'text/html': huge });
  t.ok('a 1 MB paste finishes and is cut short with a note', Date.now() - t1 < 15000 && r.html.length > 1000 && r.html.length < huge.length, { ms: Date.now() - t1, len: r.html.length });

  /* ---------------------------------------------------------------- drop uses the same cleaner */
  await ev(`(() => { const e = T.ed(); e.innerHTML = '<p>drop here</p>'; T.caretEnd('p'); return true; })()`);
  await ev(`(() => { const dt = new DataTransfer(); dt.setData('text/html', '<p onclick="window.__pwn=12">dropped <a href="javascript:alert(1)">x</a></p><script>window.__pwn=13</script>'); const r = T.ed().querySelector('p').getBoundingClientRect(); const ev = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.right - 2, clientY: r.top + 5 }); T.ed().querySelector('p').dispatchEvent(ev); return true; })()`);
  await sleep(150);
  r = { raw: await ev('T.ed().innerHTML'), html: await ev('T.html()') };
  t.ok('dropped HTML is cleaned the same way', /dropped/.test(r.html) && clean(r.raw) && !/<a /.test(r.html), r.raw);

  t.ok('no pasted code ever ran', (await ev('window.__pwn')) === 0, await ev('window.__pwn'));
  const remote = await ev(`performance.getEntriesByType('resource').map(e => e.name).filter(u => !u.startsWith(location.origin) && !u.startsWith('blob:') && !u.startsWith('data:'))`);
  t.ok('nothing was fetched from another site', remote.length === 0, remote);
  const csp = b.errors.filter((x) => /Content Security Policy|Refused to/.test(x));
  t.ok('no console errors (including CSP refusals)', b.errors.length === 0, b.errors.concat(csp));
} catch (e) {
  t.ok('suite ran to the end', false, e.stack || e.message);
  if (b.errors.length) console.log('page errors:', b.errors);
} finally {
  b.close();
}
t.done();
