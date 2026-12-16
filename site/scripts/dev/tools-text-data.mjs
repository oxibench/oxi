// Data tools: JSON, CSV, YAML, TOML. Real input in, real output checked, round trips verified.
import { openTool, feed, out, note, q, val, count, has, seg, opt, status, click, setValue, legacyPanels } from './tools-text-lib.mjs';

const j = (s) => JSON.parse(s);
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const SAMPLE = { project: 'Oxibench', version: '0.1.0', localOnly: true, binaryMiB: 30.1, tools: ['pdf.merge', 'image.compress', 'apple.ocr'], owner: { team: 'core', contact: null } };

async function go(T, p, id, input, key = 'a') {
  await openTool(p, T.base, id);
  if (input !== undefined) await feed(p, input, key);
}

export async function data(T) {
  const p = await T.b.page({ width: 1440, height: 900, theme: 'light' });

  /* json-format */
  await go(T, p, 'json-format', '{"b":2,"a":[1,2,{"c":null}],"s":"é\\n"}');
  T.ok('json-format: pretty prints with 2 spaces', (await out(p)) === JSON.stringify({ b: 2, a: [1, 2, { c: null }], s: 'é\n' }, null, 2));
  T.ok('json-format: note says valid', /Valid JSON/.test(await note(p)));
  await opt(p, 'sort', true); await p.sleep(250);
  T.ok('json-format: sort keys A→Z', Object.keys(j(await out(p)))[0] === 'a');
  await opt(p, 'indent', 'tab'); await p.sleep(250);
  T.ok('json-format: tab indent', /\n\t"a"/.test(await out(p)));
  await feed(p, '{"n":12345678901234567890,"f":1.10,"e":1E3}');
  await opt(p, 'sort', false); await opt(p, 'indent', '2'); await p.sleep(250);
  T.ok('json-format: big numbers and 1.10 stay exactly as written', /12345678901234567890/.test(await out(p)) && /1\.10/.test(await out(p)) && /1E3/.test(await out(p)), await out(p));
  await feed(p, '{"a":}');
  const st = await status(p);
  T.ok('json-format: bad JSON shows one plain error with a code', /E-JSON/.test(st) && st.split('\n').length <= 3, st);
  T.ok('json-format: output cleared on error', (await out(p)) === '');
  await feed(p, '');
  T.ok('json-format: empty input clears the status', (await status(p)) === '');
  T.ok('json-format: no legacy panels', (await legacyPanels(p)) === 0);

  /* json-minify */
  await go(T, p, 'json-minify', '{\n  "a": 1,\n  "b": [ 1, 2 ],\n  "s": "x  y"\n}');
  T.ok('json-minify: removes whitespace, keeps strings', (await out(p)) === '{"a":1,"b":[1,2],"s":"x  y"}', await out(p));
  await feed(p, '[1,');
  T.ok('json-minify: invalid input is an error', /E-JSON/.test(await status(p)));

  /* json-flatten */
  await go(T, p, 'json-flatten', JSON.stringify(SAMPLE));
  const flat = j(await out(p));
  T.ok('json-flatten: dotted and indexed paths', flat['owner.team'] === 'core' && flat['tools[1]'] === 'image.compress' && flat['localOnly'] === true, JSON.stringify(flat));
  const flatText = await out(p);
  await seg(p, 'Direction', 'unflatten');
  await feed(p, flatText);
  T.ok('json-flatten: unflatten restores the original', eq(j(await out(p)), SAMPLE), await out(p));

  /* json-diff */
  await openTool(p, T.base, 'json-diff');
  await feed(p, '{"a":1,"b":[1,2],"c":{"d":1}}', 'a');
  await feed(p, '{"c":{"d":2},"b":[1,3],"e":true}', 'b');
  const d = await out(p).catch(() => '');
  const view = await q(p, '[data-tx="diff"]');
  T.ok('json-diff: finds change, removal and addition', /\$\.c\.d/.test(view) && /\$\.a/.test(view) && /\$\.e/.test(view) && /\$\.b\[1\]/.test(view), view);
  T.ok('json-diff: add and del rows styled', (await count(p, '.sx-diff .add')) >= 2 && (await count(p, '.sx-diff .del')) >= 2);
  T.ok('json-diff: key order is not a change', !/\$\.c\b[^.]/.test(view.replace(/\$\.c\.d/g, '')), view);
  await feed(p, '{"a":1}', 'a'); await feed(p, '{"a":1}', 'b');
  T.ok('json-diff: equal documents say so', /equal/i.test(await q(p, '[data-tx="view"]')));
  await feed(p, '{"a":', 'b');
  T.ok('json-diff: invalid side names which one', /JSON in B/.test(await status(p)) || /E-JSON/.test(await status(p)), await status(p));
  await feed(p, '[1,2,3]', 'a'); await feed(p, '[3,2,1]', 'b');
  await seg(p, 'Arrays are compared', 'set'); await p.sleep(250);
  T.ok('json-diff: arrays as sets ignore order', /equal/i.test(await q(p, '[data-tx="view"]')));

  /* json-path */
  await go(T, p, 'json-path', JSON.stringify({ tools: [{ name: 'a', price: 5 }, { name: 'b', price: 15 }, { name: 'c', price: 7 }], owner: { team: 'core' } }));
  await setValue(p, '[data-opt="expr"]', '$.tools[*].name'); await p.sleep(250);
  T.ok('json-path: wildcard names', eq(j(await out(p)), ['a', 'b', 'c']), await out(p));
  await setValue(p, '[data-opt="expr"]', '$.tools[?(@.price < 10)].name'); await p.sleep(250);
  T.ok('json-path: filter', eq(j(await out(p)), ['a', 'c']), await out(p));
  await setValue(p, '[data-opt="expr"]', '$..team'); await p.sleep(250);
  T.ok('json-path: recursive descent', eq(j(await out(p)), ['core']), await out(p));
  await setValue(p, '[data-opt="expr"]', '$.tools[-1].name'); await p.sleep(250);
  T.ok('json-path: negative index', eq(j(await out(p)), ['c']), await out(p));
  await setValue(p, '[data-opt="expr"]', '$.tools[0:2].price'); await p.sleep(250);
  T.ok('json-path: slice', eq(j(await out(p)), [5, 15]), await out(p));
  await setValue(p, '[data-opt="expr"]', '$.[['); await p.sleep(250);
  T.ok('json-path: bad path is an error with a code', /E-JSONPATH/.test(await status(p)), await status(p));

  /* csv-to-json */
  await go(T, p, 'csv-to-json', 'name;qty;note\nAda;3;"hello; world"\nGrace;007;"line1\nline2"\n');
  const rows = j(await out(p));
  T.ok('csv-to-json: detects ; delimiter, quotes, multi-line cell', rows.length === 2 && rows[0].note === 'hello; world' && rows[1].note === 'line1\nline2', await out(p));
  T.ok('csv-to-json: numbers typed, 007 stays text', rows[0].qty === 3 && rows[1].qty === '007', JSON.stringify(rows));
  await opt(p, 'types', false); await p.sleep(250);
  T.ok('csv-to-json: types off keeps text', j(await out(p))[0].qty === '3');
  await opt(p, 'header', false); await p.sleep(250);
  T.ok('csv-to-json: no header gives arrays', Array.isArray(j(await out(p))[0]));
  await feed(p, 'a,b\n"unterminated,1\n');
  T.ok('csv-to-json: unterminated quote is flagged', /E-CSV|unterminated|quote/i.test(await status(p)) || /quote/i.test(await out(p)), await status(p));

  /* json-to-csv + round trip */
  const records = [{ id: 1, name: 'Ada, L.', tags: ['a', 'b'], owner: { team: 'core' } }, { id: 2, name: 'He said "hi"', tags: [], owner: { team: 'ops' } }];
  await go(T, p, 'json-to-csv', JSON.stringify(records));
  const csv = await out(p);
  T.ok('json-to-csv: header and nested columns', /^id,name,tags\[0\],tags\[1\],owner\.team,tags\n/.test(csv), csv);
  T.ok('json-to-csv: commas and quotes are escaped', /"Ada, L\."/.test(csv) && /"He said ""hi"""/.test(csv), csv);
  await go(T, p, 'csv-to-json', csv);
  const back = j(await out(p));
  T.ok('csv ↔ json round trip keeps values', back[0].name === 'Ada, L.' && back[1].name === 'He said "hi"' && back[1]['owner.team'] === 'ops' && back[0].id === 1, JSON.stringify(back));
  await go(T, p, 'json-to-csv', '{"a":1}');
  T.ok('json-to-csv: a single object works', /^a\n1/.test(await out(p)));
  await feed(p, '"text"');
  T.ok('json-to-csv: a bare value becomes one column', (await out(p)) === 'value\ntext', await out(p));
  await feed(p, '[]');
  T.ok('json-to-csv: an empty array is explained, not faked', /empty/i.test(await status(p)) && (await out(p)) === '', await status(p));
  await feed(p, '{"a":');
  T.ok('json-to-csv: invalid JSON is an error with a code', /E-JSON/.test(await status(p)), await status(p));

  /* json-yaml */
  await go(T, p, 'json-yaml', JSON.stringify(SAMPLE));
  const yaml = await out(p);
  T.ok('json-yaml: YAML text', /^project: Oxibench$/m.test(yaml) && /^tools:\n\s*- pdf\.merge/m.test(yaml) && /contact: null/.test(yaml), yaml);
  await feed(p, yaml);
  T.ok('json-yaml: YAML → JSON round trip', eq(j(await out(p)), SAMPLE), await out(p));
  await feed(p, '# comment\nname: "quoted: yes"\nlist:\n  - 1\n  - two\n  - {x: 1}\nmulti: |\n  a\n  b\nempty:\nflag: yes\n');
  const y = j(await out(p));
  T.ok('json-yaml: comments, quotes, flow maps, block scalars', y.name === 'quoted: yes' && y.list[2].x === 1 && y.multi === 'a\nb\n' && y.empty === null, await out(p));
  await feed(p, 'a: [1, 2\nb: : :');
  T.ok('json-yaml: bad YAML is an error with a code', /E-YAML/.test(await status(p)), await status(p));

  /* json-toml */
  await go(T, p, 'json-toml', JSON.stringify({ title: 'Oxibench', n: 3, f: 1.5, ok: true, tags: ['a', 'b'], owner: { team: 'core' }, tools: [{ id: 'x', ms: 1 }, { id: 'y', ms: 2 }] }));
  const toml = await out(p);
  T.ok('json-toml: TOML text with tables', /^title = "Oxibench"$/m.test(toml) && /^\[owner\]$/m.test(toml) && /^\[\[tools\]\]$/m.test(toml), toml);
  await feed(p, toml);
  T.ok('json-toml: TOML → JSON round trip', eq(j(await out(p)), { title: 'Oxibench', n: 3, f: 1.5, ok: true, tags: ['a', 'b'], owner: { team: 'core' }, tools: [{ id: 'x', ms: 1 }, { id: 'y', ms: 2 }] }), await out(p));
  await feed(p, '{"a":null}');
  T.ok('json-toml: null cannot be written and says so', /E-TOML|null/i.test(await status(p)), await status(p));
  await feed(p, 'a = \n');
  T.ok('json-toml: bad TOML is an error with a code', /E-TOML/.test(await status(p)), await status(p));

  /* csv-clean */
  await go(T, p, 'csv-clean', 'a,b,c\n 1 , x ,\n\n1,x,\n2,y,\n');
  T.ok('csv-clean: trims, drops empty rows and duplicates', (await out(p)).trim() === 'a,b,c\n1,x,\n2,y,', JSON.stringify(await out(p)));
  await opt(p, 'dropEmptyCols', true); await p.sleep(250);
  T.ok('csv-clean: drops empty columns', (await out(p)).trim() === 'a,b\n1,x\n2,y', JSON.stringify(await out(p)));
  await opt(p, 'outDelim', ';'); await p.sleep(250);
  T.ok('csv-clean: output delimiter', (await out(p)).trim() === 'a;b\n1;x\n2;y');

  /* csv-stats */
  await go(T, p, 'csv-stats', 'name,qty,price\nA,1,2.5\nB,3,\nC,5,4.5\nA,7,1\n');
  const tbl = await q(p, '.sx-table');
  T.ok('csv-stats: column profile', /qty/.test(tbl) && /price/.test(tbl) && /number/i.test(tbl), tbl);
  const cells = await p.ev(`[...document.querySelectorAll('.sx-table tbody tr')].map(r => [...r.children].map(c => c.textContent))`);
  const qty = cells.find((r) => r[0] === 'qty'), name = cells.find((r) => r[0] === 'name');
  T.ok('csv-stats: qty min 1 max 7 mean 4 median 4', qty && qty[5] === '1' && qty[6] === '7' && qty[7] === '4' && qty[8] === '4', JSON.stringify(qty));
  T.ok('csv-stats: text column unique count', name && name[4] === '3', JSON.stringify(name));
  T.ok('csv-stats: empty cells counted', cells.find((r) => r[0] === 'price')[3] === '1', JSON.stringify(cells));

  p.close && p.close();
}
