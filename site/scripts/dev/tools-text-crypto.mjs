// Crypto & privacy tools: generators (strength and shape), checksums against published vectors, file encrypt/decrypt round trip, redaction.
import crypto from 'node:crypto';
import { openTool, feed, out, note, q, val, count, has, seg, opt, status, click, clickText, setValue, legacyPanels, dropFiles, blobs, clearBlobs, run, railLabel, resultNames, wait, secrets } from './tools-text-lib.mjs';

const lines = (s) => s.split('\n').filter(Boolean);

export async function crypto_(T) {
  const p = await T.b.page({ width: 1440, height: 900, theme: 'light' });
  const bytes = (n, seed = 7) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + seed) & 255));

  /* password-gen */
  await openTool(p, T.base, 'password-gen');
  let pw = (await secrets(p))[0];
  T.ok('password-gen: starts with a 20-character password', pw.length === 20, pw);
  T.ok('password-gen: has upper, lower, digit and symbol', /[A-Z]/.test(pw) && /[a-z]/.test(pw) && /[0-9]/.test(pw) && /[!@#$%^&*\-_=+?]/.test(pw), pw);
  T.ok('password-gen: no look-alike characters by default', !/[O0oIl1|]/.test(pw), pw);
  T.ok('password-gen: strength shown', /Very strong/.test(await q(p, '[data-tx="strength"]')), await q(p, '[data-tx="strength"]'));
  await click(p, '.sx-act--rail'); await p.sleep(200);
  T.ok('password-gen: Generate new gives a different one', (await secrets(p))[0] !== pw);
  await opt(p, 'count', 4); await p.sleep(250);
  T.ok('password-gen: four at once, all different', (await secrets(p)).length === 4 && new Set(await secrets(p)).size === 4);
  await opt(p, 'count', 1); await opt(p, 'up', false); await opt(p, 'lo', false); await opt(p, 'sy', false); await opt(p, 'len', 8); await p.sleep(250);
  pw = (await secrets(p))[0];
  T.ok('password-gen: digits only, 8 long', /^\d{8}$/.test(pw), pw);
  T.ok('password-gen: 8 digits is rated Weak', /Weak/.test(await q(p, '[data-tx="strength"]')), await q(p, '[data-tx="strength"]'));
  await opt(p, 'di', false); await p.sleep(250);
  T.ok('password-gen: no character kind → error with code', /E-PASSWORD/.test(await status(p)), await status(p));
  // distribution check: 400 draws of one digit, no digit may be absent or wildly over-represented
  await opt(p, 'di', true); await opt(p, 'len', 128); await opt(p, 'count', 20); await p.sleep(300);
  const digits = (await secrets(p)).join('');
  const freq = Array.from({ length: 10 }, (_, d) => digits.split(String(d)).length - 1);
  const used = freq.slice(2);
  T.ok('password-gen: 0 and 1 are skipped (look-alikes) and 2–9 are evenly spread (2560 draws)', freq[0] === 0 && freq[1] === 0 && Math.min(...used) > 250 && Math.max(...used) < 400, JSON.stringify(freq));

  /* passphrase-gen */
  await openTool(p, T.base, 'passphrase-gen');
  let ph = (await secrets(p))[0];
  T.ok('passphrase-gen: 6 hyphen-separated words', /^[a-z]+(-[a-z]+){5}$/.test(ph), ph);
  T.ok('passphrase-gen: entropy shown', /about \d+ bits/.test(await q(p, '[data-tx="strength"]')), await q(p, '[data-tx="strength"]'));
  await opt(p, 'sep', ' '); await opt(p, 'cap', true); await opt(p, 'num', true); await opt(p, 'words', 4); await p.sleep(250);
  ph = (await secrets(p))[0];
  T.ok('passphrase-gen: 4 Capitalized words and a number', /^([A-Z][a-z]+ ){4}\d{1,2}$/.test(ph), ph);

  /* uuid-gen */
  await openTool(p, T.base, 'uuid-gen');
  let ids = lines(await out(p));
  T.ok('uuid-gen: five v4 UUIDs', ids.length === 5 && ids.every((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x)), ids.join(','));
  T.ok('uuid-gen: all different', new Set(ids).size === 5);
  await seg(p, 'Version', '7'); await opt(p, 'count', 50); await p.sleep(250);
  ids = lines(await out(p));
  T.ok('uuid-gen: v7 format', ids.length === 50 && ids.every((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x)), ids[0]);
  const ts = parseInt(ids[0].replace(/-/g, '').slice(0, 12), 16);
  T.ok('uuid-gen: v7 starts with the current time in ms', Math.abs(Date.now() - ts) < 15000, `${ts} vs ${Date.now()}`);
  T.ok('uuid-gen: v7 sorts in creation order', ids.every((x, i) => i === 0 || x.slice(0, 13) >= ids[i - 1].slice(0, 13)));
  await opt(p, 'upper', true); await opt(p, 'dashes', false); await p.sleep(250);
  T.ok('uuid-gen: uppercase without hyphens', lines(await out(p)).every((x) => /^[0-9A-F]{32}$/.test(x)));

  /* secret-key */
  await openTool(p, T.base, 'secret-key');
  T.ok('secret-key: 32 bytes as 64 hex', /^[0-9a-f]{64}$/.test(await out(p)), await out(p));
  await opt(p, 'fmt', 'base64'); await p.sleep(250);
  T.ok('secret-key: base64 of 32 bytes is 44 chars', /^[A-Za-z0-9+/]{43}=$/.test(await out(p)), await out(p));
  await opt(p, 'fmt', 'base64url'); await opt(p, 'bytes', '16'); await opt(p, 'prefix', 'sk_live_'); await p.sleep(250);
  T.ok('secret-key: url-safe, 16 bytes, prefix', /^sk_live_[A-Za-z0-9_-]{22}$/.test(await out(p)), await out(p));

  /* checksum: published test vectors */
  await openTool(p, T.base, 'checksum');
  await feed(p, 'abc');
  const sums = await q(p, '[data-tx="view"]');
  const row = (k) => new RegExp(`${k}[\\s\\S]*?([0-9a-f]{8,128})`, 'i').exec(sums)?.[1];
  T.ok('checksum: SHA-256("abc")', sums.includes('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'), sums);
  T.ok('checksum: SHA-1("abc")', sums.includes('a9993e364706816aba3e25717850c26c9cd0d89d'));
  T.ok('checksum: SHA-384("abc")', sums.includes('cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7'));
  T.ok('checksum: SHA-512("abc")', sums.includes('ddaf35a1' + '93617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f'));
  T.ok('checksum: MD5("abc")', sums.includes('900150983cd24fb0d6963f7d28e17f72'));
  await feed(p, '123456789');
  T.ok('checksum: CRC-32("123456789") = cbf43926', (await q(p, '[data-tx="view"]')).includes('cbf43926'));
  await feed(p, 'The quick brown fox jumps over the lazy dog');
  T.ok('checksum: MD5 of the fox sentence', (await q(p, '[data-tx="view"]')).includes('9e107d9d372bb6826bd81d3542a419d6'));
  await feed(p, 'héllo wörld ✓');
  T.ok('checksum: text is hashed as UTF-8', (await q(p, '[data-tx="view"]')).includes(crypto.createHash('sha256').update('héllo wörld ✓').digest('hex')));
  await setValue(p, '[data-opt="expected"]', crypto.createHash('sha256').update('héllo wörld ✓').digest('hex').toUpperCase()); await p.sleep(250);
  T.ok('checksum: a pasted checksum is compared (case-insensitive) and matches', /Match/.test(await q(p, '[data-tx="verdict"]')) && !/No match/.test(await q(p, '[data-tx="verdict"]')), await q(p, '[data-tx="verdict"]'));
  await setValue(p, '[data-opt="expected"]', 'sha256:' + '0'.repeat(64)); await p.sleep(250);
  T.ok('checksum: a wrong checksum says No match', /No match/.test(await q(p, '[data-tx="verdict"]')));
  await setValue(p, '[data-opt="expected"]', ''); await opt(p, 'upper', true); await p.sleep(250);
  T.ok('checksum: uppercase option', /[A-F]{2}/.test(await q(p, '[data-tx="view"]')) && (await q(p, '[data-tx="view"]')).includes(crypto.createHash('md5').update('héllo wörld ✓').digest('hex').toUpperCase()));
  // a dropped file is hashed byte for byte
  const bin = bytes(300000);
  await dropFiles(p, [{ name: 'blob.bin', data: bin }]);
  await wait(p, `document.querySelector('[data-tx="note"]')?.innerText.includes('blob.bin')`, 6000);
  const fileSums = await q(p, '[data-tx="view"]');
  T.ok('checksum: dropped file SHA-256 matches node', fileSums.toLowerCase().includes(crypto.createHash('sha256').update(bin).digest('hex')), fileSums.slice(0, 200));
  T.ok('checksum: dropped file MD5 matches node', fileSums.toLowerCase().includes(crypto.createHash('md5').update(bin).digest('hex')));
  await click(p, '.sx-file__sample'); await p.sleep(500);
  T.ok('checksum: built-in sample is a real file (fox.txt)', /fox\.txt/.test(await note(p)) && (await q(p, '[data-tx="view"]')).toLowerCase().includes('d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592'), await note(p));

  /* file-compare */
  await openTool(p, T.base, 'file-compare');
  const A = bytes(5000), B = Buffer.from(A); B[1234] ^= 0xff;
  await dropFiles(p, [{ name: 'a.bin', data: A }, { name: 'b.bin', data: B }]);
  await wait(p, `Boolean(document.querySelector('[data-tx="verdict"]'))`, 5000);
  T.ok('file-compare: different files are reported with the first differing byte', /different/i.test(await q(p, '[data-tx="verdict"]')) && /byte 1,234/.test(await q(p, '.tx-list')), await q(p, '.tx-list'));
  await dropFiles(p, [{ name: 'a.bin', data: A }, { name: 'a2.bin', data: Buffer.from(A) }]);
  await wait(p, `/identical/i.test(document.querySelector('[data-tx="verdict"]')?.innerText || '')`, 5000);
  T.ok('file-compare: identical files', /identical/i.test(await q(p, '[data-tx="verdict"]')) && (await q(p, '.tx-list')).includes(crypto.createHash('sha256').update(A).digest('hex')));
  await dropFiles(p, [{ name: 'a.bin', data: A }, { name: 'short.bin', data: A.subarray(0, 4000) }]);
  await wait(p, `/1,000 bytes/.test(document.body.innerText)`, 5000);
  T.ok('file-compare: a shorter file is reported as different with the size gap', /1,000 bytes/.test(await q(p, '.tx-list')), await q(p, '.tx-list'));
  await openTool(p, T.base, 'file-compare');
  await click(p, '.sx-file__sample'); await wait(p, `Boolean(document.querySelector('[data-tx="verdict"]'))`, 5000);
  T.ok('file-compare: sample gives two files that differ in one line', /different/i.test(await q(p, '[data-tx="verdict"]')));

  /* file-encrypt → file-decrypt */
  const secret = Buffer.from('Top secret ünïcode ✓ ' + 'x'.repeat(5000));
  await openTool(p, T.base, 'file-encrypt');
  T.ok('file-encrypt: Encrypt is disabled until a file is chosen', await p.ev(`document.querySelector('.sx-act--rail').disabled`));
  await dropFiles(p, [{ name: 'notes.txt', type: 'text/plain', data: secret }]);
  await p.sleep(300);
  T.ok('file-encrypt: file is listed', /notes\.txt/.test(await q(p, '[data-tx="picked"]')));
  await setValue(p, '[data-opt="pass"]', 'correct horse battery'); await setValue(p, '[data-opt="pass2"]', 'correct horse BATTERY'); await run(p);
  T.ok('file-encrypt: mismatched passphrases are refused with a code', /E-CRYPTO-MISMATCH/.test(await status(p)), await status(p));
  await setValue(p, '[data-opt="pass2"]', 'correct horse battery'); await run(p);
  T.ok('file-encrypt: result is notes.txt.oxenc', (await resultNames(p)).includes('notes.txt.oxenc'), JSON.stringify(await resultNames(p)));
  await clearBlobs(p); await clickText(p, 'Download', '.sx-wb__res'); await p.sleep(300);
  const enc = (await blobs(p, '/octet-stream/'))[0]?.buf;
  T.ok('file-encrypt: OXI1 header, salt, iv, ciphertext + 16-byte tag', enc && enc.subarray(0, 4).toString() === 'OXI1' && enc.length === 32 + secret.length + 16, enc && enc.length);
  T.ok('file-encrypt: plaintext does not appear in the output', enc && !enc.includes(Buffer.from('Top secret')));
  // independent decrypt with node (PBKDF2-SHA256 250000, AES-256-GCM)
  const key = crypto.pbkdf2Sync('correct horse battery', enc.subarray(4, 20), 250000, 32, 'sha256');
  const dec = crypto.createDecipheriv('aes-256-gcm', key, enc.subarray(20, 32)); dec.setAuthTag(enc.subarray(enc.length - 16));
  const plain = Buffer.concat([dec.update(enc.subarray(32, enc.length - 16)), dec.final()]);
  T.ok('file-encrypt: node decrypts the file with the same passphrase', plain.equals(secret));
  await openTool(p, T.base, 'file-decrypt');
  await dropFiles(p, [{ name: 'notes.txt.oxenc', data: enc }]);
  await p.sleep(300);
  await setValue(p, '[data-opt="pass"]', 'wrong passphrase'); await run(p);
  T.ok('file-decrypt: wrong passphrase → E-CRYPTO-AUTH and no output', /E-CRYPTO-AUTH/.test(await status(p)) && (await resultNames(p)).length === 0, await status(p));
  await setValue(p, '[data-opt="pass"]', 'correct horse battery'); await run(p);
  T.ok('file-decrypt: result is notes.txt', (await resultNames(p)).includes('notes.txt'), JSON.stringify(await resultNames(p)));
  await clearBlobs(p); await clickText(p, 'Download', '.sx-wb__res'); await p.sleep(300);
  T.ok('file-decrypt: round trip is byte-identical', (await blobs(p))[0]?.buf.equals(secret));
  const tampered = Buffer.from(enc); tampered[60] ^= 1;
  await dropFiles(p, [{ name: 'bad.oxenc', data: tampered }]); await p.sleep(300); await run(p);
  T.ok('file-decrypt: a changed file is rejected (GCM authentication)', /E-CRYPTO-AUTH/.test(await status(p)), await status(p));
  await dropFiles(p, [{ name: 'junk.oxenc', data: Buffer.from('this is not an encrypted file at all, just text that is long enough') }]); await p.sleep(300); await run(p);
  T.ok('file-decrypt: a non-oxenc file is rejected with E-CRYPTO-FORMAT', /E-CRYPTO-FORMAT/.test(await status(p)), await status(p));
  await dropFiles(p, [{ name: 'tiny.oxenc', data: Buffer.from('OXI1') }]); await p.sleep(300); await run(p);
  T.ok('file-decrypt: a truncated file is rejected, not a crash', /E-CRYPTO-FORMAT/.test(await status(p)), await status(p));
  await openTool(p, T.base, 'file-decrypt');
  await click(p, '.sx-file__sample'); await p.sleep(900);
  T.ok('file-decrypt: sample fills the passphrase (oxibench)', (await val(p, '[data-opt="pass"]')) === 'oxibench' && /sample\.txt\.oxenc/.test(await q(p, '[data-tx="picked"]')), await q(p, '[data-tx="picked"]'));
  await run(p);
  T.ok('file-decrypt: sample decrypts', (await resultNames(p)).includes('sample.txt'), await status(p));

  /* redact-text */
  await openTool(p, T.base, 'redact-text');
  await feed(p, 'Mail jane.doe@example.com, call +1 (555) 234-5678 from 192.168.1.42.\nCard 4111 1111 1111 1111 and bad card 4111 1111 1111 1112, SSN 078-05-1120, ticket #4411.');
  const red = await out(p);
  T.ok('redact-text: email, phone, IP, SSN and the valid card are hidden', !/jane\.doe|234-5678|192\.168|078-05|4111 1111 1111 1111/.test(red) && /REDACTED/.test(red), red);
  T.ok('redact-text: a number that fails the Luhn test is left alone', /4111 1111 1111 1112/.test(red) && /#4411/.test(red), red);
  await opt(p, 'anyCard', true); await p.sleep(250);
  T.ok('redact-text: any-card option hides the Luhn-invalid number too', !/4111 1111 1111 1112/.test(await out(p)), await out(p));
  await opt(p, 'style', 'block'); await p.sleep(250);
  T.ok('redact-text: block style', /█{3,}/.test(await out(p)));
  await opt(p, 'emails', false); await p.sleep(250);
  T.ok('redact-text: email option off keeps the email', /jane\.doe@example\.com/.test(await out(p)));
  await setValue(p, '[data-opt="custom"]', 'Falcon, ticket'); await feed(p, 'Project Falcon ticket 5'); await p.sleep(250);
  T.ok('redact-text: custom words are hidden (any case)', !/Falcon|ticket/i.test(await out(p)), await out(p));
  T.ok('redact-text: summary says what was hidden', /hidden/.test(await note(p)) || /Nothing/.test(await note(p)), await note(p));

  for (const id of ['password-gen', 'passphrase-gen', 'uuid-gen', 'secret-key', 'checksum', 'file-compare', 'file-encrypt', 'file-decrypt', 'redact-text']) { await openTool(p, T.base, id); T.ok(`${id}: no legacy panels`, (await legacyPanels(p)) === 0); }
}
export { crypto_ as crypto };
