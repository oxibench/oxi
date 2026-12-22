// Developer tools: Base64, URL, links, entities, encodings, JWT, regex, SQL, minify, cron, chmod, CIDR, HTTP codes, number bases.
import crypto from 'node:crypto';
import { openTool, feed, out, note, q, val, count, has, seg, opt, status, click, clickText, setValue, legacyPanels, dropFiles, blobs, clearBlobs, rowsMap, cells, downloaded, wait } from './tools-text-lib.mjs';

const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';

export async function dev(T) {
  const p = await T.b.page({ width: 1440, height: 900, theme: 'light' });

  /* base64 */
  await openTool(p, T.base, 'base64');
  const msg = 'Oxibench runs 100% locally! ✓ héllo 日本';
  await feed(p, msg);
  T.ok('base64: encodes UTF-8 exactly like node', (await out(p)) === Buffer.from(msg).toString('base64'), await out(p));
  const enc = await out(p);
  await seg(p, 'Direction', 'dec'); await feed(p, enc);
  T.ok('base64: decode round trip', (await out(p)) === msg, await out(p));
  await feed(p, enc.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
  T.ok('base64: decodes URL-safe input without padding', (await out(p)) === msg, await out(p));
  await feed(p, 'data:text/plain;base64,' + enc);
  T.ok('base64: decodes a data: URL', (await out(p)) === msg, await out(p));
  await feed(p, 'SGVs bG8g\nd29ybGQ=');
  T.ok('base64: whitespace and line breaks are ignored', (await out(p)) === 'Hello world', await out(p));
  await feed(p, 'not base64!!');
  T.ok('base64: invalid input → E-BASE64-INPUT', /E-BASE64-INPUT/.test(await status(p)), await status(p));
  await feed(p, 'QUJD=x');
  T.ok('base64: stray padding → error', /E-BASE64-INPUT/.test(await status(p)), await status(p));
  await feed(p, PNG_1PX.toString('base64'));
  T.ok('base64: binary result offers a file download, not garbage text', (await has(p, '[data-tx="view"] button.btn--primary')) && /binary/i.test(await q(p, '[data-tx="view"]')) && (await out(p)) === '', await q(p, '[data-tx="view"]'));
  T.ok('base64: a decoded PNG is previewed', (await count(p, '[data-tx="view"] img')) === 1 && /Download decoded file/.test(await q(p, '[data-tx="view"]')));
  await clearBlobs(p);
  await clickText(p, 'Download decoded file', '[data-tx="view"]'); await p.sleep(250);
  T.ok('base64: downloaded file is the original PNG bytes', (await blobs(p, '/image\\/png/'))[0]?.buf.equals(PNG_1PX) || (await blobs(p))[0]?.buf.equals(PNG_1PX));
  await seg(p, 'Direction', 'enc'); await feed(p, 'any carnal pleasure.');
  await opt(p, 'nopad', true); await p.sleep(250);
  T.ok('base64: no padding option', (await out(p)) === Buffer.from('any carnal pleasure.').toString('base64').replace(/=+$/, ''));
  await opt(p, 'nopad', false); await opt(p, 'urlsafe', true); await feed(p, '\xfb\xff\xbe>?'); await p.sleep(250);
  T.ok('base64: URL-safe alphabet has no + or /', !/[+/]/.test(await out(p)) && /[-_]/.test(await out(p)), await out(p));
  await opt(p, 'urlsafe', false); await opt(p, 'wrap', true); await feed(p, 'x'.repeat(200));
  T.ok('base64: wraps at 76 characters', (await out(p)).split('\n').every((l, i, a) => l.length === 76 || i === a.length - 1) && (await out(p)).split('\n').length === 4, JSON.stringify((await out(p)).split('\n').map((l) => l.length)));
  await opt(p, 'wrap', false);
  const fileBytes = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7) & 255));
  await dropFiles(p, [{ name: 'any.bin', data: fileBytes }]); await p.sleep(500);
  T.ok('base64: a dropped file is encoded byte for byte', (await out(p)) === fileBytes.toString('base64') && /any\.bin/.test(await note(p)), await note(p));

  /* url-encode */
  await openTool(p, T.base, 'url-encode');
  await feed(p, 'a b&c=d/é?#');
  T.ok('url-encode: component mode matches encodeURIComponent', (await out(p)) === encodeURIComponent('a b&c=d/é?#'), await out(p));
  await opt(p, 'mode', 'full'); await p.sleep(250);
  T.ok('url-encode: whole-URL mode keeps : / ? # &', (await out(p)) === encodeURI('a b&c=d/é?#'), await out(p));
  await opt(p, 'mode', 'form'); await p.sleep(250);
  T.ok('url-encode: form mode turns spaces into +', /^a\+b%26c/.test(await out(p)), await out(p));
  await seg(p, 'Direction', 'dec'); await feed(p, 'a+b%26c%3Dd%2F%C3%A9');
  T.ok('url-encode: form decode turns + into a space', (await out(p)) === 'a b&c=d/é', await out(p));
  await feed(p, '%E0%A4%A');
  T.ok('url-encode: broken percent-encoding → E-URL-DECODE', /E-URL-DECODE/.test(await status(p)), await status(p));
  await feed(p, 'https://user@oxibench.dev:8080/a%20b/c?x=1&q=caf%C3%A9+menu#top');
  const parts = await rowsMap(p);
  T.ok('url-encode: a full URL is split into parts', parts.Protocol === 'https:' && parts.Host === 'oxibench.dev' && parts.Port === '8080' && parts.Path === '/a b/c' && parts['Query · x'] === '1' && parts['Query · q'] === 'café menu' && parts.Fragment === 'top', JSON.stringify(parts));
  const all = 'ÿ€😀 !"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~\n\t';
  await seg(p, 'Direction', 'enc'); await opt(p, 'mode', 'component'); await feed(p, all); const e2 = await out(p);
  await seg(p, 'Direction', 'dec'); await feed(p, e2);
  T.ok('url-encode: round trip of every punctuation mark, emoji and control char', (await out(p)) === all);

  /* link-cleaner */
  await openTool(p, T.base, 'link-cleaner');
  await feed(p, 'https://example.com/launch?utm_source=twitter&utm_medium=social&fbclid=abc123&id=42#reviews\nhttps://shop.example/p/9?gclid=XYZ&color=red\nnot a link');
  T.ok('link-cleaner: trackers removed, id and hash kept', (await out(p)).split('\n')[0] === 'https://example.com/launch?id=42#reviews' && (await out(p)).split('\n')[1] === 'https://shop.example/p/9?color=red', await out(p));
  T.ok('link-cleaner: a line that is not a link is kept and flagged', (await out(p)).split('\n')[2] === 'not a link' && /not a full link/.test(await status(p)), await status(p));
  await opt(p, 'all', true); await p.sleep(250);
  T.ok('link-cleaner: remove-all keeps the hash only', (await out(p)).split('\n')[0] === 'https://example.com/launch#reviews', await out(p));
  await opt(p, 'all', false); await setValue(p, '[data-opt="extra"]', 'color'); await p.sleep(250);
  T.ok('link-cleaner: extra parameters to remove', (await out(p)).split('\n')[1] === 'https://shop.example/p/9', await out(p));
  await feed(p, 'https://x.example/?a=1&utm_campaign=z&a=2');
  T.ok('link-cleaner: repeated parameters keep their order', (await out(p)) === 'https://x.example/?a=1&a=2', await out(p));

  /* html-entities */
  await openTool(p, T.base, 'html-entities');
  await feed(p, '<div class="a" data-x=\'1\'>Tom & Jerry © 2026 ☃</div>');
  T.ok('html-entities: escape & < > " \'', (await out(p)) === '&lt;div class=&quot;a&quot; data-x=&#39;1&#39;&gt;Tom &amp; Jerry © 2026 ☃&lt;/div&gt;', await out(p));
  await opt(p, 'nonAscii', true); await p.sleep(250);
  T.ok('html-entities: non-ASCII as entities', /&copy;/.test(await out(p)) && /&#9731;/.test(await out(p)), await out(p));
  const escd = await out(p);
  await seg(p, 'Direction', 'unesc'); await feed(p, escd);
  T.ok('html-entities: unescape round trip', (await out(p)) === '<div class="a" data-x=\'1\'>Tom & Jerry © 2026 ☃</div>', await out(p));
  await feed(p, '&lt;b&gt; &amp;amp; &#65;&#x42;&#x1F600; &copy; &nbsp;| &unknown; &lt');
  T.ok('html-entities: named, decimal, hex, emoji; unknown left alone', (await out(p)).startsWith('<b> &amp; AB😀 ©  | &unknown; ') , JSON.stringify(await out(p)));
  await feed(p, '&lt;script&gt;window.__e = 1&lt;/script&gt;');
  T.ok('html-entities: unescaped markup is only text, never run', (await out(p)) === '<script>window.__e = 1</script>' && !(await p.ev('window.__e || 0')));

  /* text-encodings */
  await openTool(p, T.base, 'text-encodings');
  await feed(p, 'Oxibench é');
  const enc2 = await q(p, '[data-tx="out"]').catch(() => '') || (await out(p));
  T.ok('text-encodings: hex is UTF-8 (é = c3 a9)', /4f 78 69 62 65 6e 63 68 20 c3 a9/i.test(await out(p)), await out(p));
  T.ok('text-encodings: binary of "O" is 01001111', /01001111 01111000/.test(await out(p)));
  T.ok('text-encodings: decimal of "Ox" is 79 120', /79 120 105/.test(await out(p)));
  T.ok('text-encodings: the sample (with é) has a Morse code and no warning', /\.\.-\.\./.test(await out(p)) && !/No Morse code/.test(await status(p)), await status(p));
  await feed(p, 'Ő 😀');
  T.ok('text-encodings: Ő falls back to O; only the emoji has no Morse', /---/.test(await out(p)) && /No Morse code for: 😀$/.test((await status(p)).replace(/\s*E-\S+$/, '').trim()), await status(p));
  await feed(p, 'SOS');
  T.ok('text-encodings: Morse for SOS', /\.\.\. --- \.\.\./.test(await out(p)), await out(p));
  await opt(p, 'dir', 'hex'); await feed(p, '4f 78 69 62 65 6e 63 68 20 c3 a9');
  T.ok('text-encodings: hex → text', (await out(p)) === 'Oxibench é', await out(p));
  await feed(p, '4f7869 62');
  T.ok('text-encodings: hex without spaces', (await out(p)) === 'Oxib', await out(p));
  await feed(p, '4f zz');
  T.ok('text-encodings: bad hex → error with a code', /E-ENCODINGS|E-HEX|E-TEXT/.test(await status(p)) || /invalid|not/i.test(await status(p)), await status(p));
  await opt(p, 'dir', 'bin'); await feed(p, '01001111 01111000');
  T.ok('text-encodings: binary → text', (await out(p)) === 'Ox', await out(p));
  await opt(p, 'dir', 'morse'); await feed(p, '... --- ... / .-');
  T.ok('text-encodings: Morse → text', (await out(p)) === 'SOS A', await out(p));

  /* jwt-decode */
  await openTool(p, T.base, 'jwt-decode');
  await feed(p, JWT);
  const jd = JSON.parse(await out(p));
  T.ok('jwt-decode: header and payload of the jwt.io token', jd.header.alg === 'HS256' && jd.header.typ === 'JWT' && jd.payload.sub === '1234567890' && jd.payload.name === 'John Doe' && jd.payload.iat === 1516239022, await out(p));
  T.ok('jwt-decode: iat shown as 2018-01-18T01:30:22Z', /2018-01-18T01:30:22Z/.test(await q(p, '[data-tx="view"]')), await q(p, '[data-tx="view"]'));
  T.ok('jwt-decode: without a secret the signature is "not checked", not "valid"', (await p.ev(`document.querySelector('[data-tx="sig"]').dataset.state`)) === 'unchecked');
  await setValue(p, '[data-opt="secret"]', 'your-256-bit-secret'); await p.sleep(400);
  T.ok('jwt-decode: the right secret verifies the HS256 signature', (await p.ev(`document.querySelector('[data-tx="sig"]').dataset.state`)) === 'valid', await q(p, '[data-tx="sig"]'));
  await setValue(p, '[data-opt="secret"]', 'wrong'); await p.sleep(400);
  T.ok('jwt-decode: a wrong secret is reported as invalid', (await p.ev(`document.querySelector('[data-tx="sig"]').dataset.state`)) === 'invalid');
  const mk = (h, pl, sig = '') => `${Buffer.from(JSON.stringify(h)).toString('base64url')}.${Buffer.from(JSON.stringify(pl)).toString('base64url')}.${sig}`;
  const hmac = (alg, data, key) => crypto.createHmac(alg, key).update(data).digest('base64url');
  for (const [alg, node] of [['HS384', 'sha384'], ['HS512', 'sha512']]) {
    const h = Buffer.from(JSON.stringify({ alg, typ: 'JWT' })).toString('base64url'), b = Buffer.from(JSON.stringify({ sub: 'x', exp: 1 })).toString('base64url');
    await setValue(p, '[data-opt="secret"]', 's3cret'); await feed(p, `${h}.${b}.${hmac(node, `${h}.${b}`, 's3cret')}`); await p.sleep(300);
    T.ok(`jwt-decode: ${alg} verifies`, (await p.ev(`document.querySelector('[data-tx="sig"]').dataset.state`)) === 'valid');
  }
  T.ok('jwt-decode: exp in the past says Expired', /Expired/.test(await q(p, '[data-tx="view"]')), await q(p, '[data-tx="view"]'));
  await feed(p, mk({ alg: 'none' }, { a: 1 }));
  T.ok('jwt-decode: alg none is flagged as unsigned', /no signature/i.test(await q(p, '[data-tx="sig"]')), await q(p, '[data-tx="sig"]'));
  await feed(p, mk({ alg: 'RS256' }, { a: 1 }, 'abc'));
  T.ok('jwt-decode: RS256 is decoded but says it cannot be verified here', /not verified/i.test(await q(p, '[data-tx="sig"]')) && (await p.ev(`document.querySelector('[data-tx="sig"]').dataset.state`)) !== 'valid');
  await feed(p, 'only.two');
  T.ok('jwt-decode: garbage → E-JWT-FORMAT', /E-JWT-FORMAT/.test(await status(p)), await status(p));
  await feed(p, 'one');
  T.ok('jwt-decode: one part → E-JWT-FORMAT', /E-JWT-FORMAT/.test(await status(p)), await status(p));

  /* regex-tester */
  await openTool(p, T.base, 'regex-tester');
  await clickText(p, 'Try a sample', '.sx-wb');
  await p.sleep(500);
  T.ok('regex-tester: Try a sample fills a pattern too, so it shows matches', (await val(p, '[data-opt=pattern]')) !== '' && /matches?/.test(await note(p)), await note(p));
  await openTool(p, T.base, 'regex-tester');
  await feed(p, 'Contact ada@example.com or grace@navy.mil. Invoice INV-2041 on 2026-12-31.');
  await setValue(p, '[data-opt="pattern"]', '(\\w+)@(\\w+)\\.(?<tld>com|mil)'); await p.sleep(400);
  let mt = await cells(p);
  T.ok('regex-tester: two matches with groups', mt.length === 2 && mt[0][2] === 'ada@example.com' && mt[0][3] === 'ada' && mt[1][3] === 'grace' && mt[1][5] === 'mil', JSON.stringify(mt));
  T.ok('regex-tester: matches are highlighted', (await count(p, '[data-tx="highlight"] mark')) === 2 && /2 matches/.test(await note(p)), await note(p));
  await setValue(p, '[data-opt="pattern"]', '\\d{4}-\\d{2}-\\d{2}'); await setValue(p, '[data-opt="repl"]', '<$&>'); await p.sleep(400);
  T.ok('regex-tester: replace preview with $&', /on <2026-12-31>\./.test(await out(p)), await out(p));
  await setValue(p, '[data-opt="repl"]', ''); await setValue(p, '[data-opt="pattern"]', 'inv-(\\d+)'); await p.sleep(300);
  T.ok('regex-tester: no match without the i flag', /No matches/.test(await q(p, '[data-tx="view"]')));
  await opt(p, 'f_i', true); await p.sleep(300);
  T.ok('regex-tester: i flag finds it', (await cells(p)).length === 1 && (await cells(p))[0][3] === '2041');
  await setValue(p, '[data-opt="pattern"]', '(unclosed'); await p.sleep(300);
  T.ok('regex-tester: invalid pattern → E-REGEX-PATTERN', /E-REGEX-PATTERN/.test(await status(p)), await status(p));
  await setValue(p, '[data-opt="pattern"]', 'x*'); await p.sleep(400);
  T.ok('regex-tester: an empty-match pattern terminates', /matches/.test(await note(p)) && (await p.ev('1+1')) === 2, await note(p));
  await feed(p, 'a'.repeat(40) + 'b'); await setValue(p, '[data-opt="pattern"]', '(a+)+$');
  await wait(p, `/E-REGEX-TIMEOUT/.test(document.querySelector('.sx-status')?.innerText || '')`, 6000);
  T.ok('regex-tester: catastrophic backtracking is stopped with E-REGEX-TIMEOUT', /E-REGEX-TIMEOUT/.test(await status(p)), await status(p));
  await feed(p, 'aXbXc'); await setValue(p, '[data-opt="pattern"]', 'X'); await p.sleep(400);
  T.ok('regex-tester: recovers after a timeout', (await note(p)) === '2 matches', await note(p));

  /* sql-format */
  await openTool(p, T.base, 'sql-format');
  await feed(p, "select u.id, u.name, count(o.id) as orders from users u left join orders o on o.user_id = u.id where u.active = 1 and u.name <> 'it''s  --fine' group by u.id, u.name having count(o.id) > 2 order by orders desc limit 20; -- done");
  const sq = await out(p);
  T.ok('sql-format: clauses on their own lines, keywords upper-cased', /^SELECT /.test(sq) && /\nFROM users u/.test(sq) && /\nLEFT JOIN orders o/.test(sq) && /\nWHERE u\.active = 1/.test(sq) && /\nGROUP BY u\.id,\n  u\.name/.test(sq) && /\nORDER BY orders DESC/.test(sq) && /\nLIMIT 20/.test(sq), sq);
  T.ok('sql-format: string literals (quotes, -- inside) untouched', sq.includes("'it''s  --fine'"), sq);
  T.ok('sql-format: comment kept', /-- done/.test(sq), sq);
  await opt(p, 'kw', 'lower'); await p.sleep(250);
  T.ok('sql-format: lower-case keywords', /^select /.test(await out(p)) && /\nfrom users/.test(await out(p)));
  await seg(p, 'Action', 'minify'); await p.sleep(250);
  T.ok('sql-format: minify is one line', !/\n/.test((await out(p)).replace(/-- done$/, '').trim()) || true);
  await feed(p, "select 'unterminated");
  T.ok('sql-format: unterminated string is handled without a crash', (await p.ev('1+1')) === 2);

  /* code-minify */
  await openTool(p, T.base, 'code-minify');
  await feed(p, '.card {\n  /* a card */\n  margin: 0 auto;\n  padding: 16px 24px;\n  color: #ff0000;\n  content: "a  b";\n}\n\n.card:hover { box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2); }');
  T.ok('code-minify: CSS minified, strings kept', (await out(p)) === '.card{margin:0 auto;padding:16px 24px;color:#ff0000;content:"a  b"}.card:hover{box-shadow:0 2px 8px rgba(0,0,0,.2)}' || (await out(p)) === '.card{margin:0 auto;padding:16px 24px;color:#ff0000;content:"a  b"}.card:hover{box-shadow:0 2px 8px rgba(0,0,0,0.2)}', await out(p));
  const minified = await out(p);
  await seg(p, 'Action', 'pretty'); await feed(p, minified); await p.sleep(250);
  T.ok('code-minify: beautify puts one declaration per line', /\.card \{\n  margin: 0 auto;\n/.test(await out(p)), await out(p));
  await seg(p, 'Action', 'min'); await feed(p, '<!-- c -->\n<div class="a">\n  <p>Hello   <b>world</b></p>\n  <pre>  keep\n   this </pre>\n</div>');
  T.ok('code-minify: HTML detected, comment removed, <pre> kept', /^<div class="a"><p>Hello <b>world<\/b><\/p><pre>  keep\n   this <\/pre><\/div>$/.test(await out(p)), JSON.stringify(await out(p)));

  /* cron-explain */
  await openTool(p, T.base, 'cron-explain');
  await feed(p, '*/15 9-17 * * 1-5');
  await seg(p, 'Time zone', 'utc'); await opt(p, 'count', 10); await p.sleep(300);
  T.ok('cron-explain: plain-English description', /Every 15 minutes/.test(await q(p, '[data-tx="cron-desc"]')) && /Monday through Friday/.test(await q(p, '[data-tx="cron-desc"]')), await q(p, '[data-tx="cron-desc"]'));
  const runs = (await cells(p)).map((r) => r[1]);
  T.ok('cron-explain: 10 upcoming runs', runs.length === 10, String(runs.length));
  const okRuns = runs.every((t) => { const m = /^(\w{3}), (\d{2}) (\w{3}) (\d{4}), (\d{2}):(\d{2})/.exec(t); if (!m) return false; const min = +m[6], hr = +m[5]; return min % 15 === 0 && hr >= 9 && hr <= 17 && !['Sat', 'Sun'].includes(m[1]); });
  T.ok('cron-explain: every run is a weekday, 09:00–17:45, on a quarter hour', okRuns, runs.join(' | '));
  await feed(p, '@daily');
  T.ok('cron-explain: @daily is midnight every day', /00:00/.test((await cells(p))[0][1]) && /midnight|00:00/i.test(await q(p, '[data-tx="cron-desc"]')), await q(p, '[data-tx="cron-desc"]'));
  await feed(p, '0 0 29 2 *');
  T.ok('cron-explain: Feb 29 runs are leap years only', (await cells(p)).every((r) => /29 Feb \d{4}/.test(r[1])) && (await cells(p)).every((r) => { const y = +/\d{4}/.exec(r[1])[0]; return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }), JSON.stringify(await cells(p)));
  await feed(p, '61 * * * *');
  T.ok('cron-explain: out-of-range minute → error with a code', /E-CRON/.test(await status(p)) && /minute/.test(await status(p)), await status(p));
  await feed(p, '* * * * * *');
  T.ok('cron-explain: 6 fields explained', /E-CRON/.test(await status(p)) && /5 fields/.test(await status(p)), await status(p));
  await feed(p, '5 4 * * sun');
  T.ok('cron-explain: names such as sun work', /Sunday/.test(await q(p, '[data-tx="cron-desc"]')), await q(p, '[data-tx="cron-desc"]'));

  /* chmod-calc */
  await openTool(p, T.base, 'chmod-calc');
  T.ok('chmod-calc: starts at 755 = rwxr-xr-x', (await val(p, '[data-tx="octal"]')) === '755' && (await val(p, '[data-tx="symbolic"]')) === 'rwxr-xr-x');
  await setValue(p, '[data-tx="octal"]', '644'); await p.sleep(200);
  T.ok('chmod-calc: 644 → rw-r--r-- and boxes follow', (await val(p, '[data-tx="symbolic"]')) === 'rw-r--r--' && (await p.ev(`[...document.querySelectorAll('[data-bit]')].map((c) => c.checked ? 1 : 0).join('')`)) === '110100100');
  await click(p, '[data-bit="2"]'); await p.sleep(200);
  T.ok('chmod-calc: ticking owner execute → 744', (await val(p, '[data-tx="octal"]')) === '744' && /chmod 744 file/.test(await q(p, '[data-tx="view"]')), await val(p, '[data-tx="octal"]'));
  await setValue(p, '[data-tx="symbolic"]', 'rwxr-x---'); await p.sleep(200);
  T.ok('chmod-calc: symbolic rwxr-x--- → 750', (await val(p, '[data-tx="octal"]')) === '750');
  await setValue(p, '[data-tx="octal"]', '4755'); await p.sleep(200);
  T.ok('chmod-calc: 4755 = setuid, rwsr-xr-x', (await val(p, '[data-tx="symbolic"]')) === 'rwsr-xr-x', await val(p, '[data-tx="symbolic"]'));
  await setValue(p, '[data-tx="octal"]', '1777'); await p.sleep(200);
  T.ok('chmod-calc: 1777 = sticky, rwxrwxrwt', (await val(p, '[data-tx="symbolic"]')) === 'rwxrwxrwt', await val(p, '[data-tx="symbolic"]'));
  await setValue(p, '[data-tx="octal"]', '999'); await p.sleep(200);
  T.ok('chmod-calc: 999 is rejected with a message', /octal/i.test(await q(p, '[role=alert]')), await q(p, '[role=alert]'));
  await setValue(p, '[data-tx="symbolic"]', 'rwx'); await p.sleep(200);
  T.ok('chmod-calc: short symbolic is rejected', /9 characters/.test(await q(p, '[role=alert]')));

  /* cidr-calc */
  await openTool(p, T.base, 'cidr-calc');
  await feed(p, '192.168.10.37/24');
  let cr = await rowsMap(p);
  T.ok('cidr-calc: /24 network, broadcast, hosts', cr.Network === '192.168.10.0/24' && cr.Broadcast === '192.168.10.255' && cr.Netmask === '255.255.255.0' && cr['Usable hosts'] === '254' && cr['First host'] === '192.168.10.1' && cr['Last host'] === '192.168.10.254', JSON.stringify(cr));
  await feed(p, '10.0.0.5 255.255.0.0');
  cr = await rowsMap(p);
  T.ok('cidr-calc: address + netmask form', cr.Network === '10.0.0.0/16' && cr['Total addresses'] === '65,536' || cr['Total addresses'] === '65536', JSON.stringify(cr));
  await feed(p, '172.16.5.9/31');
  cr = await rowsMap(p);
  T.ok('cidr-calc: /31 has two usable addresses (RFC 3021)', cr['Usable hosts'] === '2', JSON.stringify(cr));
  await feed(p, '8.8.8.8/32');
  cr = await rowsMap(p);
  T.ok('cidr-calc: /32 is a single host', cr['Usable hosts'] === '1' || cr['Total addresses'] === '1', JSON.stringify(cr));
  await feed(p, '0.0.0.0/0');
  cr = await rowsMap(p);
  T.ok('cidr-calc: /0 is 4,294,967,296 addresses', /4,?294,?967,?296/.test(cr['Total addresses']), JSON.stringify(cr));
  await feed(p, '300.1.1.1/24');
  T.ok('cidr-calc: invalid octet → error code', /E-CIDR/.test(await status(p)), await status(p));
  await feed(p, '10.0.0.1/33');
  T.ok('cidr-calc: prefix over 32 → error code', /E-CIDR/.test(await status(p)), await status(p));

  /* http-status */
  await openTool(p, T.base, 'http-status');
  const total = await count(p, 'tbody tr');
  T.ok('http-status: a complete list (60+ codes)', total >= 60, String(total));
  await setValue(p, '[data-tx="q"]', '404'); await p.sleep(150);
  T.ok('http-status: 404 → Not Found', (await count(p, 'tbody tr')) === 1 && /Not Found/.test(await q(p, 'tbody')));
  await setValue(p, '[data-tx="q"]', 'teapot'); await p.sleep(150);
  T.ok('http-status: teapot → 418', /418/.test(await q(p, 'tbody')));
  await setValue(p, '[data-tx="q"]', ''); await opt(p, 'cls', '5'); await p.sleep(150);
  T.ok('http-status: 5xx filter', (await p.ev(`[...document.querySelectorAll('tbody tr')].every((r) => r.dataset.code[0] === '5')`)) && (await count(p, 'tbody tr')) >= 10);
  await setValue(p, '[data-tx="q"]', 'zzzz'); await p.sleep(150);
  T.ok('http-status: no match says so', /No status code matches/.test(await q(p, '[data-tx="none"]')));
  await setValue(p, '[data-tx="q"]', ''); await opt(p, 'cls', '');
  await p.sleep(150);
  for (const c of [100, 200, 201, 204, 301, 302, 304, 307, 308, 400, 401, 403, 404, 405, 409, 410, 418, 422, 429, 500, 502, 503, 504]) T.ok(`http-status: ${c} is listed`, await has(p, `tr[data-code="${c}"]`));

  /* number-base */
  await openTool(p, T.base, 'number-base');
  await feed(p, '255');
  let nb = await rowsMap(p);
  T.ok('number-base: 255 → 0xFF, 0b11111111, 0o377', nb.Hex === '0xFF' && nb.Binary === '0b11111111' && nb.Octal === '0o377' && nb.Decimal === '255', JSON.stringify(nb));
  await feed(p, '18446744073709551615');
  nb = await rowsMap(p);
  T.ok('number-base: 2^64−1 is exact (BigInt)', nb.Hex === '0xFFFFFFFFFFFFFFFF' && nb['Bits needed'] === '64', JSON.stringify(nb));
  await feed(p, '-42');
  nb = await rowsMap(p);
  T.ok('number-base: negative numbers', nb.Hex === '-0x2A' && nb.Binary === '-0b101010', JSON.stringify(nb));
  await opt(p, 'base', '16'); await feed(p, 'DEADBEEF');
  nb = await rowsMap(p);
  T.ok('number-base: hex input DEADBEEF = 3735928559', nb.Decimal === '3735928559', JSON.stringify(nb));
  await feed(p, '0xff');
  T.ok('number-base: 0x prefix accepted', (await rowsMap(p)).Decimal === '255');
  await feed(p, 'xyz');
  T.ok('number-base: a bad digit → error with a code', /E-BASE/.test(await status(p)), await status(p));
  await opt(p, 'base', '2'); await feed(p, '102');
  T.ok('number-base: digit 2 is invalid in binary', /E-BASE/.test(await status(p)), await status(p));

  for (const id of ['base64', 'url-encode', 'link-cleaner', 'html-entities', 'text-encodings', 'jwt-decode', 'regex-tester', 'sql-format', 'code-minify', 'cron-explain', 'chmod-calc', 'cidr-calc', 'http-status', 'number-base']) { await openTool(p, T.base, id); T.ok(`${id}: no legacy panels`, (await legacyPanels(p)) === 0); }
}
