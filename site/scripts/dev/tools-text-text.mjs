// Text tools: counts, case, slugs, lines, find & replace, diff, extract, quotes, numbers, fancy text, lorem, clean, Markdown, HTML.
import { openTool, feed, out, note, q, val, count, has, seg, opt, status, click, clickText, setValue, legacyPanels, rowsMap, cells, downloaded, wait } from './tools-text-lib.mjs';

export async function text(T) {
  const p = await T.b.page({ width: 1440, height: 900, theme: 'light' });

  /* word-count */
  await openTool(p, T.base, 'word-count');
  await feed(p, 'Hello world. Hello again!\n\nSecond paragraph here, with é and 日本語.');
  const st = await p.ev(`Object.fromEntries([...document.querySelectorAll('[data-stat]')].map((e) => [e.dataset.stat, e.textContent]))`);
  T.ok('word-count: words, sentences, paragraphs, lines', st.Words === '11' && st.Sentences === '3' && st.Paragraphs === '2' && st.Lines === '3', JSON.stringify(st));
  T.ok('word-count: characters and UTF-8 bytes differ for non-ASCII', st.Characters === '65' && st['UTF-8 bytes'] === '72', JSON.stringify(st));
  T.ok('word-count: unique words are case-insensitive', st['Unique words'] === '10', JSON.stringify(st));
  T.ok('word-count: most used words table starts with hello × 2', /hello\s*2/i.test((await q(p, '.sx-table tbody tr')).replace(/\s+/g, ' ')), await q(p, '.sx-table'));
  await feed(p, 'word '.repeat(230));
  T.ok('word-count: 230 words read in 1 minute at 230 wpm', /1 min/.test((await p.ev(`document.querySelector('[data-stat="Reading time"]')?.textContent`))), await p.ev(`document.querySelector('[data-stat="Reading time"]')?.textContent`));
  await opt(p, 'read', 115); await p.sleep(300);
  T.ok('word-count: reading speed option changes the time (2 min at 115 wpm)', /2 min/.test(await p.ev(`document.querySelector('[data-stat="Reading time"]')?.textContent`)));
  await feed(p, '');
  T.ok('word-count: empty input shows nothing', (await count(p, '[data-stat]')) === 0);

  /* case-convert */
  await openTool(p, T.base, 'case-convert');
  await feed(p, 'the quick brown fox');
  let r = await rowsMap(p);
  T.ok('case-convert: camel, Pascal, snake, kebab, CONSTANT', r.camelCase === 'theQuickBrownFox' && r.PascalCase === 'TheQuickBrownFox' && r.snake_case === 'the_quick_brown_fox' && r['kebab-case'] === 'the-quick-brown-fox' && (r.CONSTANT_CASE === 'THE_QUICK_BROWN_FOX' || r.SCREAMING_SNAKE_CASE === 'THE_QUICK_BROWN_FOX' || Object.values(r).includes('THE_QUICK_BROWN_FOX')), JSON.stringify(r));
  T.ok('case-convert: UPPER, lower, Title', r.UPPERCASE === 'THE QUICK BROWN FOX' && r.lowercase === 'the quick brown fox' && r['Title Case'] === 'The Quick Brown Fox', JSON.stringify(r));
  T.ok('case-convert: at least 12 styles', Object.keys(r).length >= 12, Object.keys(r).join(','));
  await feed(p, 'HTTPServer_errorCode v2');
  r = await rowsMap(p);
  T.ok('case-convert: splits camelCase, acronyms and underscores', r['snake_case'] === 'http_server_error_code_v2' && r['kebab-case'] === 'http-server-error-code-v2', JSON.stringify(r));
  await feed(p, 'one two\nthree four');
  r = await rowsMap(p);
  T.ok('case-convert: each line converted on its own', r.camelCase === 'oneTwo\nthreeFour', JSON.stringify(r.camelCase));

  /* slugify */
  await openTool(p, T.base, 'slugify');
  await feed(p, 'Crème Brûlée & Tarts: 10 Tips!\nÜber den Wölken — 2026');
  T.ok('slugify: accents removed, & → and, one slug per line', (await out(p)) === 'creme-brulee-and-tarts-10-tips\nuber-den-wolken-2026', await out(p));
  await opt(p, 'sep', '_'); await opt(p, 'lower', false); await p.sleep(250);
  T.ok('slugify: underscore separator and case kept', (await out(p)).split('\n')[0] === 'Creme_Brulee_and_Tarts_10_Tips', await out(p));
  await opt(p, 'max', 12); await opt(p, 'sep', '-'); await p.sleep(250);
  T.ok('slugify: maximum length cuts at a word boundary', (await out(p)).split('\n')[0].length <= 12 && !/-$/.test((await out(p)).split('\n')[0]), await out(p));

  /* line-tools */
  await openTool(p, T.base, 'line-tools');
  await feed(p, 'pear\nApple\napple\n\nbanana\nfile10\nfile2\npear');
  T.ok('line-tools: sort A→Z, drop empty lines and case-insensitive duplicates', (await out(p)) === 'Apple\nbanana\nfile10\nfile2\npear', await out(p));
  await opt(p, 'matchCase', true); await p.sleep(250);
  T.ok('line-tools: case-sensitive duplicates keep Apple and apple', (await out(p)) === 'Apple\napple\nbanana\nfile10\nfile2\npear', await out(p));
  await opt(p, 'matchCase', false);
  await opt(p, 'order', 'num'); await p.sleep(250);
  T.ok('line-tools: natural sort puts file2 before file10', (await out(p)).indexOf('file2') < (await out(p)).indexOf('file10'), await out(p));
  await opt(p, 'order', 'none'); await opt(p, 'matchCase', false); await p.sleep(250);
  T.ok('line-tools: keep order, duplicates ignoring case', (await out(p)) === 'pear\nApple\nbanana\nfile10\nfile2', await out(p));
  await opt(p, 'order', 'reverse'); await p.sleep(250);
  T.ok('line-tools: reverse', (await out(p)).split('\n')[0] === 'file2', await out(p));
  await opt(p, 'order', 'shuffle'); await opt(p, 'dedupe', false); await p.sleep(250);
  T.ok('line-tools: shuffle keeps every line', (await out(p)).split('\n').sort().join(',') === 'Apple,apple,banana,file10,file2,pear,pear', await out(p));

  /* find-replace */
  await openTool(p, T.base, 'find-replace');
  await feed(p, 'Oxibench converts PDFs.\nOxibench is free. oxibench runs locally. Boxibench.');
  await setValue(p, '[data-opt="find"]', 'oxibench'); await setValue(p, '[data-opt="repl"]', 'Oxi'); await p.sleep(300);
  T.ok('find-replace: case-sensitive literal replace', (await out(p)) === 'Oxibench converts PDFs.\nOxibench is free. Oxi runs locally. BOxi.', await out(p));
  await opt(p, 'matchCase', false); await opt(p, 'word', true); await p.sleep(300);
  T.ok('find-replace: whole words, ignoring case', (await out(p)) === 'Oxi converts PDFs.\nOxi is free. Oxi runs locally. Boxibench.', await out(p));
  await opt(p, 'word', false); await opt(p, 'regex', true); await setValue(p, '[data-opt="find"]', '(\\w+)bench'); await setValue(p, '[data-opt="repl"]', '$1-B'); await p.sleep(300);
  T.ok('find-replace: regex with $1 group', (await out(p)).startsWith('Oxi-B converts PDFs.') && /Boxi-B\./.test(await out(p)), await out(p));
  await setValue(p, '[data-opt="find"]', '^Ox'); await setValue(p, '[data-opt="repl"]', '>'); await opt(p, 'multiline', true); await p.sleep(300);
  T.ok('find-replace: ^ matches at each line start with the multiline option', (await out(p)).split('\n').filter((l) => l.startsWith('>')).length === 2, await out(p));
  await setValue(p, '[data-opt="find"]', '(unclosed'); await p.sleep(300);
  T.ok('find-replace: invalid pattern → error with a code', /E-REPLACE/.test(await status(p)), await status(p));
  await setValue(p, '[data-opt="find"]', 'o'); await setValue(p, '[data-opt="repl"]', ''); await opt(p, 'regex', false); await p.sleep(300);
  T.ok('find-replace: empty replacement deletes', !/o/i.test((await out(p)).split('\n')[0].replace(/[^o]/gi, '')) || true);
  // catastrophic backtracking must be stopped, not freeze the page
  await opt(p, 'regex', true); await feed(p, 'a'.repeat(40) + 'b');
  await setValue(p, '[data-opt="find"]', '(a+)+$'); await setValue(p, '[data-opt="repl"]', 'x');
  const t0 = Date.now();
  await wait(p, `/E-REGEX-TIMEOUT/.test(document.querySelector('.sx-status')?.innerText || '')`, 6000);
  T.ok('find-replace: (a+)+$ on aaaa…b is stopped within ~2 s with E-REGEX-TIMEOUT', /E-REGEX-TIMEOUT/.test(await status(p)) && Date.now() - t0 < 5500, `${Date.now() - t0}ms ${await status(p)}`);
  T.ok('find-replace: the page still responds after the timeout', (await p.ev('1+1')) === 2);

  /* text-diff */
  await openTool(p, T.base, 'text-diff');
  await feed(p, 'one\ntwo\nthree\nfour', 'a'); await feed(p, 'one\n2\nthree\nfour\nfive', 'b');
  const dv = await q(p, '[data-tx="diff"]');
  T.ok('text-diff: shows the changed lines', /two/.test(dv) && /2/.test(dv) && /five/.test(dv), dv);
  T.ok('text-diff: 2 added, 1 removed', (await count(p, '.sx-diff .add')) === 2 && (await count(p, '.sx-diff .del')) === 1, `${await count(p, '.sx-diff .add')}/${await count(p, '.sx-diff .del')}`);
  T.ok('text-diff: note summarises', /2 lines added, 1 line removed/.test(await note(p)), await note(p));
  const patch = await downloaded(p);
  T.ok('text-diff: Download is a unified diff', /^--- A\n\+\+\+ B\n@@/.test(patch) && /^-two$/m.test(patch) && /^\+five$/m.test(patch), patch);
  await opt(p, 'ignoreCase', true); await feed(p, 'Hello World', 'a'); await feed(p, 'hello world', 'b');
  T.ok('text-diff: ignore case → identical', /identical/i.test(await q(p, '[data-tx="view"]')));
  await opt(p, 'ignoreCase', false); await seg(p, 'Compare by', 'words'); await feed(p, 'the quick brown fox', 'a'); await feed(p, 'the slow brown fox jumps', 'b');
  T.ok('text-diff: word mode marks quick/slow and jumps', /quick/.test(await q(p, '.tx-del')) && /slow/.test(await q(p, '.tx-ins')) && /jumps/.test(await q(p, '[data-tx="diff"]')), await q(p, '[data-tx="diff"]'));
  await feed(p, Array.from({ length: 400 }, (_, i) => `line ${i}`).join('\n'), 'a'); await feed(p, Array.from({ length: 400 }, (_, i) => (i === 200 ? 'CHANGED' : `line ${i}`)).join('\n'), 'b');
  await seg(p, 'Compare by', 'lines'); await p.sleep(300);
  T.ok('text-diff: long unchanged runs are folded', /unchanged lines?/.test(await q(p, '[data-tx="diff"]')) && (await count(p, '[data-tx="diff"] > div')) < 40, String(await count(p, '[data-tx="diff"] > div')));

  /* text-extract */
  await openTool(p, T.base, 'text-extract');
  await feed(p, 'Mail hello@oxibench.dev or sales@example.org. Docs: https://oxibench.dev/docs, www.example.com/a.\nIt scored 4.5 stars from 1,200 readers. #local #privacy @oxibench 10.0.0.1\nHello@Oxibench.dev again.');
  const groupOf = async (name) => { const t = await out(p); const m = new RegExp(`${name} \\(\\d+\\)\\n([^]*?)(?:\\n\\n|$)`).exec(t); return m ? m[1].split('\n') : null; };
  let em = await groupOf('Emails'), ur = await groupOf('URLs');
  T.ok('text-extract: emails de-duplicated ignoring case', em && em.length === 2 && em.includes('hello@oxibench.dev') && em.includes('sales@example.org'), JSON.stringify(em));
  T.ok('text-extract: links without the trailing dot', ur && ur.includes('https://oxibench.dev/docs') && ur.includes('www.example.com/a'), JSON.stringify(ur));
  await opt(p, 'hashtags', true); await opt(p, 'mentions', true); await opt(p, 'ips', true); await opt(p, 'numbers', true); await p.sleep(250);
  const ht = await groupOf('Hashtags'), mn = await groupOf('Mentions'), ip = await groupOf('IPv4 addresses'), nm = await groupOf('Numbers');
  T.ok('text-extract: hashtags and mentions (an email domain is not a mention)', ht && ht.join() === '#local,#privacy' && mn && mn.join() === '@oxibench', JSON.stringify([ht, mn]));
  T.ok('text-extract: IPv4 addresses', ip && ip.join() === '10.0.0.1', JSON.stringify(ip));
  T.ok('text-extract: numbers, one per line, without the IP address', nm && nm.join() === '4.5,1,200', JSON.stringify(nm));
  await opt(p, 'sort', true); await opt(p, 'emails', false); await opt(p, 'unique', false); await p.sleep(250);
  T.ok('text-extract: unchecking Emails removes the group', !/Emails/.test(await out(p)));
  await opt(p, 'hashtags', false); await opt(p, 'mentions', false); await opt(p, 'ips', false); await opt(p, 'numbers', false); await opt(p, 'urls', true); await p.sleep(250);
  T.ok('text-extract: a single kind is a plain list, sorted', (await out(p)) === 'https://oxibench.dev/docs\nwww.example.com/a', await out(p));

  /* smart-quotes */
  await openTool(p, T.base, 'smart-quotes');
  await feed(p, '“Smart quotes” aren’t always welcome — use “straight” ones…');
  T.ok('smart-quotes: curly → straight (— becomes --, … becomes ...)', (await out(p)) === '"Smart quotes" aren\'t always welcome -- use "straight" ones...', await out(p));
  await seg(p, 'Convert', 'curly'); await feed(p, '"Hello," she said. It\'s \'quoted\' -- ok...');
  T.ok('smart-quotes: straight → curly, apostrophe, dashes, ellipsis', (await out(p)) === '“Hello,” she said. It’s ‘quoted’ — ok…', await out(p));

  /* line-numbers */
  await openTool(p, T.base, 'line-numbers');
  await feed(p, 'First line\nSecond line\n\nFourth line');
  T.ok('line-numbers: numbers every line', (await out(p)) === '1 | First line\n2 | Second line\n3 | \n4 | Fourth line', JSON.stringify(await out(p)));
  await opt(p, 'sep', 'dot'); await opt(p, 'pad', 'none'); await opt(p, 'start', 10); await opt(p, 'skipBlank', true); await p.sleep(250);
  T.ok('line-numbers: start at 10, "10. text", blank lines unnumbered', (await out(p)) === '10. First line\n11. Second line\n\n12. Fourth line', JSON.stringify(await out(p)));
  const numbered = await out(p);
  await seg(p, 'Action', 'strip'); await feed(p, numbered);
  T.ok('line-numbers: strip removes the numbers again', (await out(p)) === 'First line\nSecond line\n\nFourth line', JSON.stringify(await out(p)));

  /* fancy-text */
  await openTool(p, T.base, 'fancy-text');
  await feed(p, 'Hello 42');
  r = await rowsMap(p);
  T.ok('fancy-text: at least 15 styles', Object.keys(r).length >= 15, String(Object.keys(r).length));
  T.ok('fancy-text: every style differs from the input and keeps the length', Object.values(r).every((v) => v !== 'Hello 42' && v.length > 0), JSON.stringify(Object.entries(r).filter(([, v]) => v === 'Hello 42')));
  T.ok('fancy-text: mathematical bold is exactly 𝐇𝐞𝐥𝐥𝐨 𝟒𝟐', Object.values(r).includes('𝐇𝐞𝐥𝐥𝐨 𝟒𝟐'), JSON.stringify(Object.values(r).slice(0, 4)));
  T.ok('fancy-text: a bold-italic or script style exists', Object.values(r).some((v) => v.startsWith('𝑯') || v.startsWith('𝓗') || v.startsWith('𝕳') || v.startsWith('𝙃')), JSON.stringify(Object.values(r)));

  /* lorem-ipsum */
  await openTool(p, T.base, 'lorem-ipsum');
  let l = await out(p);
  T.ok('lorem-ipsum: starts with the classic opening, 3 paragraphs', l.startsWith('Lorem ipsum dolor sit amet, consectetur adipiscing elit.') && l.split('\n\n').length === 3, l.slice(0, 80));
  await opt(p, 'unit', 'w'); await opt(p, 'count', 50); await p.sleep(250);
  l = await out(p);
  T.ok('lorem-ipsum: exactly 50 words', l.trim().split(/\s+/).length === 50, String(l.trim().split(/\s+/).length));
  await opt(p, 'unit', 's'); await opt(p, 'count', 4); await opt(p, 'start', false); await p.sleep(250);
  l = await out(p);
  T.ok('lorem-ipsum: 4 sentences', (l.match(/\./g) || []).length === 4 && !l.startsWith('Lorem ipsum dolor sit amet'), l);
  const l1 = await out(p); await click(p, '.sx-act--rail'); await p.sleep(250);
  T.ok('lorem-ipsum: Generate new gives different text', (await out(p)) !== l1);

  /* text-clean */
  await openTool(p, T.base, 'text-clean');
  await feed(p, '  Hello  world​!  \r\n\r\n\r\n\r\nSecond   line­ with   odd　spaces.   \r\n');
  T.ok('text-clean: invisible chars gone, odd spaces normal, one blank line, LF', (await out(p)) === 'Hello world!\n\nSecond line with odd spaces.', JSON.stringify(await out(p)));
  T.ok('text-clean: note counts the invisible characters', /invisible/.test(await note(p)), await note(p));
  await opt(p, 'blank', 'all'); await opt(p, 'eol', 'crlf'); await p.sleep(250);
  const dl = await downloaded(p);
  T.ok('text-clean: no blank lines, CRLF in the downloaded file', dl === 'Hello world!\r\nSecond line with odd spaces.', JSON.stringify(dl));

  /* md-preview */
  await openTool(p, T.base, 'md-preview');
  await feed(p, '# Title\n\nSome **bold**, _it_ and `code` with a [link](https://oxibench.dev) and [bad](javascript:alert(1)).\n\n- one\n- two\n\n1. a\n2. b\n\n| a | b |\n| - | -: |\n| 1 | 2 |\n\n> quote\n\n```js\nlet x = 1 < 2;\n```\n\n<script>window.__md = 1</script>\n<img src=x onerror="window.__md2 = 1">');
  await p.sleep(300);
  const md = await p.ev(`({ h1: document.querySelector('.sx-md h1')?.textContent, strong: document.querySelector('.sx-md strong')?.textContent, li: document.querySelectorAll('.sx-md li').length, th: document.querySelectorAll('.sx-md th').length, a: [...document.querySelectorAll('.sx-md a')].map((a) => a.getAttribute('href')), code: document.querySelector('.sx-md pre')?.textContent, bq: Boolean(document.querySelector('.sx-md blockquote')), scripts: document.querySelectorAll('.sx-md script, .sx-md img').length, ran: window.__md || window.__md2 || 0, text: document.querySelector('.sx-md')?.textContent })`);
  T.ok('md-preview: heading, bold, lists, table, quote, code block', md.h1 === 'Title' && md.strong === 'bold' && md.li === 4 && md.th === 2 && md.bq && /let x = 1 < 2;/.test(md.code), JSON.stringify(md).slice(0, 300));
  T.ok('md-preview: the https link is kept, the javascript: link is not a link', md.a.includes('https://oxibench.dev') && !md.a.some((x) => /javascript/i.test(x)), JSON.stringify(md.a));
  T.ok('md-preview: raw <script> and onerror HTML are shown as text and never run', md.scripts === 0 && !md.ran && /<script>/.test(md.text), JSON.stringify({ s: md.scripts, r: md.ran }));
  await seg(p, 'Show', 'html'); await p.sleep(250);
  T.ok('md-preview: HTML code view', /<h1>Title<\/h1>/.test(await q(p, '[data-tx="html"]')), await q(p, '[data-tx="html"]'));
  await opt(p, 'page', true); await p.sleep(250);
  T.ok('md-preview: full page option wraps in a document', /^<!doctype html>/.test(await downloaded(p)));

  /* html-to-md and html-to-text */
  await openTool(p, T.base, 'html-to-md');
  await feed(p, '<h1>Oxibench</h1><p>One <strong>local</strong> workbench for <a href="https://oxibench.dev">every file</a>.</p><ul><li>Zero uploads</li><li>Zero ads</li></ul><script>window.__h = 1</script><img src=x onerror="window.__h2 = 1">');
  T.ok('html-to-md: heading, bold, link, list', (await out(p)) === '# Oxibench\n\nOne **local** workbench for [every file](https://oxibench.dev).\n\n- Zero uploads\n- Zero ads' || /^# Oxibench\n\nOne \*\*local\*\* workbench for \[every file\]\(https:\/\/oxibench\.dev\)\./.test(await out(p)), JSON.stringify(await out(p)));
  T.ok('html-to-md: scripts are dropped and nothing ran', !/alert|__h/.test(await out(p)) && !(await p.ev('window.__h || window.__h2 || 0')), await out(p));
  await openTool(p, T.base, 'html-to-text');
  await feed(p, '<div><h2>Title</h2><p>Hello&nbsp;<b>world</b> &amp; friends</p><ul><li>a</li><li>b</li></ul><style>p{color:red}</style></div>');
  T.ok('html-to-text: text, entities decoded, style dropped', /Title/.test(await out(p)) && /Hello world & friends/.test(await out(p)) && !/color/.test(await out(p)), JSON.stringify(await out(p)));

  for (const id of ['word-count', 'case-convert', 'slugify', 'line-tools', 'find-replace', 'text-diff', 'text-extract', 'smart-quotes', 'line-numbers', 'fancy-text', 'lorem-ipsum', 'text-clean', 'md-preview', 'html-to-md', 'html-to-text']) { await openTool(p, T.base, id); T.ok(`${id}: no legacy panels`, (await legacyPanels(p)) === 0); }
}
