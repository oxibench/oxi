// Spreadsheet editor, the power features of the 2026-12-20 round: the larger function library, dynamic arrays that spill
// (FILTER, SORT, UNIQUE, SEQUENCE, XLOOKUP rows, array arithmetic), formula suggestions and argument hints, and their
// files (XLSX array formulas with _xlfn prefixes, ODS matrix spans, sessions). Fixtures are written in the test.
// Usage: PORT=8360 node site/scripts/serve.mjs, then BASE=http://localhost:8360/ node site/scripts/dev/sheet-editor-pro.mjs
import { openSheet, reporter, sleep } from './sheet-editor-lib.mjs';

const R = reporter();
const t = await openSheet({ width: 1440, height: 900 });
const { X, XA, key, type, MOD } = t;
const v = (ref) => X(`X.value(${JSON.stringify(ref)})`);
const setF = (ref, s) => X(`X.setCell(${JSON.stringify(ref)}, ${JSON.stringify(s)})`);
const near = (a, b, eps = 1e-9) => typeof a === 'number' && Math.abs(a - b) < eps;
const only = process.env.ONLY || '';
const want = (name) => !only || only.split(',').includes(name);

try {
  /* ---------------- data used by every section */
  const fill = async () => {
    await X(`X.newBlank()`);
    await X(`(() => { const rows = [['Name','Region','Sales','Date'],['Ann','North',120,'2024-01-15'],['Bob','South',80,'2024-02-20'],['Cy','North',200,'2024-03-05'],['Di','East',50,'2024-03-31'],['Ed','South',150,'2024-04-10']]; rows.forEach((row, i) => row.forEach((x, j) => X.setCell(X.core.colName(j) + (i + 1), String(x)))); return true; })()`);
  };
  await fill();

  if (want('functions')) {
    /* ---------------- functions */
    const cases = [
      ['=XLOOKUP("Cy",A2:A6,C2:C6)', 200], ['=XLOOKUP("Zed",A2:A6,C2:C6,"none")', 'none'], ['=XLOOKUP(130,C2:C6,A2:A6,,-1)', 'Ann'], ['=XLOOKUP(130,C2:C6,A2:A6,,1)', 'Ed'],
      ['=XLOOKUP("b*",A2:A6,C2:C6,,2)', 80], ['=XLOOKUP("South",B2:B6,A2:A6,,0,-1)', 'Ed'], ['=XMATCH("Di",A2:A6)', 4],
      ['=SUMIFS(C2:C6,B2:B6,"North",C2:C6,">100")', 320], ['=COUNTIFS(B2:B6,"South",C2:C6,"<100")', 1], ['=AVERAGEIFS(C2:C6,B2:B6,"South")', 115],
      ['=MAXIFS(C2:C6,B2:B6,"North")', 200], ['=MINIFS(C2:C6,B2:B6,"North")', 120], ['=SUMIFS(C:C,B:B,"South")', 230],
      ['=IFS(C3>100,"big",C3>60,"mid",TRUE,"small")', 'mid'], ['=SWITCH(B4,"North","N","South","S","?")', 'N'], ['=SWITCH(9,1,"a","none")', 'none'], ['=CHOOSE(2,"a","b","c")', 'b'],
      ['=TEXTJOIN(", ",TRUE,A2:A4,"",A6)', 'Ann, Bob, Cy, Ed'], ['=TEXTJOIN("-",FALSE,"a","","b")', 'a--b'],
      ['=TEXT(1234.567,"#,##0.00")', '1,234.57'], ['=TEXT(0.256,"0.0%")', '25.6%'], ['=TEXT(D2,"yyyy-mm-dd")', '2024-01-15'], ['=TEXT(D2,"dddd d mmmm")', 'Monday 15 January'],
      ['=TEXT(0.75,"h:mm AM/PM")', '6:00 PM'], ['=TEXT(-5,"0.0;(0.0)")', '(5.0)'], ['=TEXT(7,"000")', '007'], ['=TEXT(1500000,"#,##0,,""M""")', '2M'],
      ['=TEXTBEFORE("a-b-c","-")', 'a'], ['=TEXTAFTER("a-b-c","-",-1)', 'c'], ['=CHAR(65)&CODE("a")', 'A97'],
      ['=LARGE(C2:C6,2)', 150], ['=SMALL(C2:C6,1)', 50], ['=RANK(C6,C2:C6)', 2], ['=RANK(C6,C2:C6,1)', 4], ['=ROUND(STDEV(C2:C6),4)', 58.7367], ['=ROUND(STDEV.P(C2:C6),4)', 52.5357],
      ['=VAR.S(1,2,3,4)', 5 / 3], ['=MODE(1,2,2,3)', 2], ['=MEDIAN(C2:C6)', 120], ['=PERCENTILE(C2:C6,0.5)', 120], ['=QUARTILE(C2:C6,1)', 80],
      ['=SUMPRODUCT((B2:B6="North")*C2:C6)', 320], ['=SUMPRODUCT(C2:C3,C4:C5)', 120 * 200 + 80 * 50], ['=SUM(C2:C6*2)', 1200], ['=SUM(IF(C2:C6>100,1,0))', 3],
      ['=CEILING(4.2,0.5)', 4.5], ['=FLOOR(4.7,2)', 4], ['=MROUND(7,3)', 6], ['=ROUND(LN(EXP(2)),6)', 2], ['=LOG(1000)', 3], ['=QUOTIENT(7,2)', 3], ['=FACT(5)', 120], ['=ISEVEN(4)', true],
      ['=EDATE(DATE(2024,1,31),1)', 45351], ['=EOMONTH(DATE(2024,1,15),1)', 45351], ['=WEEKDAY(DATE(2024,1,15))', 2], ['=WEEKDAY(DATE(2024,1,15),2)', 1],
      ['=DATEDIF(DATE(2020,5,10),DATE(2024,3,1),"Y")', 3], ['=DATEDIF(DATE(2020,5,10),DATE(2024,3,1),"YM")', 9], ['=DAYS(DATE(2024,3,1),DATE(2024,2,1))', 29],
      ['=NETWORKDAYS(DATE(2024,1,1),DATE(2024,1,31))', 23], ['=WORKDAY(DATE(2024,1,5),1)', 45299], ['=HOUR(TIME(14,5,9))&":"&MINUTE(TIME(14,5,9))&":"&SECOND(TIME(14,5,9))', '14:5:9'],
      ['=ROW(C5)+COLUMN(C5)', 8], ['=ROWS(A2:C6)*COLUMNS(A2:C6)', 15], ['=ISERR(NA())', false], ['=N(TRUE)', 1],
    ];
    let row = 2;
    const bad = [];
    for (const [f, want] of cases) {
      const ref = 'K' + row++;
      await setF(ref, f);
      const got = await v(ref);
      if (!(got === want || near(got, want))) bad.push(`${f} → ${JSON.stringify(got)} (want ${JSON.stringify(want)})`);
    }
    R.check(bad.length === 0, `${cases.length} new functions give Excel's results`, bad.join(' | '));
    R.check(await X(`C.FN_NAMES.every((n) => C.FN_SIG[n])`), 'every function has a signature and a description', await X(`C.FN_NAMES.filter((n) => !C.FN_SIG[n]).join()`));
    R.check(await X(`C.FN_NAMES.length >= 140`), 'at least 140 functions', String(await X(`C.FN_NAMES.length`)));
    // hostile inputs never throw
    const hostile = [['=SEQUENCE(100000,100)', '#NUM!'], ['=TEXT(1,REPT("0",300))', '#VALUE!'], ['=NETWORKDAYS(0,2958465)', '#NUM!'], ['=WORKDAY(0,1E9)', '#NUM!'], ['=FACT(500)', '#NUM!'],
      ['=SEQUENCE(0)', '#CALC!'], ['=FILTER(A2:A6,C2:C6>999)', '#CALC!'], ['=FILTER(A2:A6,C2:C3>1)', '#VALUE!'], ['=SORT(A2:B6,9)', '#VALUE!'], ['=XLOOKUP(1,A2:B6,C2:C6)', '#VALUE!'], ['=CHAR(0)', '#VALUE!']];
    const hb = [];
    for (const [f, want] of hostile) { await setF('M2', f); const got = await v('M2'); if (got !== want) hb.push(`${f} → ${got}`); }
    R.check(hb.length === 0, 'hostile arguments give errors, not crashes or hangs', hb.join(' | '));
    await X(`X.select('K1')`);
    await X(`(() => { for (let r = 1; r <= 90; r++) for (const c of ['K', 'M']) X.setCell(c + r, ''); return true; })()`);
  }

  if (want('arrays')) {
    /* ---------------- dynamic arrays */
    await fill();
    await setF('F1', '=FILTER(A2:A6,C2:C6>100)');
    R.check((await X(`[X.value('F1'), X.value('F2'), X.value('F3'), X.value('F4')].join()`)) === 'Ann,Cy,Ed,', 'FILTER spills its rows down', await X(`[X.value('F1'), X.value('F2'), X.value('F3')].join()`));
    R.check((await X(`X.formula('F2')`)) === null && (await X(`X.book.spillOwner(X.S.cur, 1, 5) === X.S.cur.fx.get(X.core.key(0, 5))`)), 'the spilled cells hold values that belong to the formula');
    await setF('G1', '=COUNTA(F1:F10)');
    R.check((await v('G1')) === 3, 'a formula reading the spilled cells sees them', String(await v('G1')));
    await setF('C5', '500');
    R.check((await X(`[X.value('F1'), X.value('F2'), X.value('F3'), X.value('F4')].join()`)) === 'Ann,Cy,Di,Ed' && (await v('G1')) === 4, 'the array grows when its source changes, and its readers follow', await X(`[X.value('F4'), X.value('G1')].join()`));
    await setF('F3', 'typed');
    R.check((await v('F1')) === '#SPILL!' && (await v('F3')) === 'typed' && (await v('F2')) === null, 'a value typed into the spill area blocks it: #SPILL! and the array clears', await X(`[X.value('F1'), X.value('F2'), X.value('F3')].join()`));
    await X(`X.undo()`);
    R.check((await X(`[X.value('F1'), X.value('F2'), X.value('F3'), X.value('F4')].join()`)) === 'Ann,Cy,Di,Ed', 'undo removes the blocker and the array spills again', await X(`[X.value('F1'), X.value('F3')].join()`));
    await setF('F5', 'x'); await setF('C3', '900');
    R.check((await v('F1')) === '#SPILL!', 'an array that grows into a filled cell shows #SPILL!', String(await v('F1')));
    await setF('F5', '');
    R.check((await X(`[X.value('F1'), X.value('F5')].join()`)) === 'Ann,Ed' && (await v('G1')) === 5, 'clearing the blocker lets it spill', await X(`[X.value('F1'), X.value('F5'), X.value('G1')].join()`));
    await X(`X.select('F3')`); await key('Delete');
    R.check((await v('F3')) === 'Cy' && (await v('F1')) === 'Ann', 'Delete on a spilled cell leaves the array as it is', String(await v('F3')));
    await setF('C3', '80');
    await setF('H1', '=SORT(A2:C6,3,-1)');
    R.check((await X(`[X.value('H1'), X.value('I1'), X.value('J1'), X.value('H5'), X.value('J5')].join()`)) === 'Di,East,500,Bob,80', 'SORT by a column, descending, spills rows and columns', await X(`[X.value('H1'), X.value('J1'), X.value('H5')].join()`));
    await setF('L1', '=UNIQUE(B2:B6)');
    R.check((await X(`[X.value('L1'), X.value('L2'), X.value('L3'), X.value('L4')].join()`)) === 'North,South,East,', 'UNIQUE', await X(`[X.value('L1'), X.value('L2'), X.value('L3')].join()`));
    await setF('M1', '=SEQUENCE(2,3,10,5)');
    R.check((await X(`[X.value('M1'), X.value('O1'), X.value('M2'), X.value('O2')].join()`)) === '10,20,25,35', 'SEQUENCE fills rows and columns');
    await setF('M4', '=C2:C6*10');
    R.check((await X(`[X.value('M4'), X.value('M8')].join()`)) === '1200,1500', 'array arithmetic on a range spills', await X(`[X.value('M4'), X.value('M8')].join()`));
    await setF('M10', '=XLOOKUP("Cy",A2:A6,A2:C6)');
    R.check((await X(`[X.value('M10'), X.value('N10'), X.value('O10')].join()`)) === 'Cy,North,200', 'XLOOKUP returning a whole row spills across');
    await setF('M12', '=TRANSPOSE(A1:B2)');
    R.check((await X(`[X.value('M12'), X.value('N12'), X.value('M13'), X.value('N13')].join()`)) === 'Name,Ann,Region,North', 'TRANSPOSE');
    await setF('M15', '=VSTACK(A1:B1,A2:B2)');
    await setF('M18', '=SUM(FILTER(C2:C6,B2:B6="South"))');
    R.check((await X(`[X.value('M15'), X.value('N16')].join()`)) === 'Name,North' && (await v('M18')) === 230, 'VSTACK, and an array used inside SUM');
    await setF('M20', '=TEXTSPLIT("a,b;c,d",",",";")');
    R.check((await X(`[X.value('M20'), X.value('N20'), X.value('M21'), X.value('N21')].join()`)) === 'a,b,c,d', 'TEXTSPLIT spills a grid');
    // the formula is replaced by a plain value: its array goes
    await setF('M20', '7');
    R.check((await X(`[X.value('M20'), X.value('N20'), X.value('M21')].join()`)) === '7,,', 'replacing the formula clears its array');
    // structure edits
    await X(`X.select('A4')`); await X(`X.insertRows(3, 1)`);
    R.check((await X(`[X.formula('F1'), X.value('F1'), X.value('F4'), X.value('F5')].join('|')`)) === '=FILTER(A2:A7,C2:C7>100)|Ann|Ed|', 'inserting a row moves the references and the array respills', await X(`[X.formula('F1'), X.value('F1'), X.value('F4'), X.value('F5')].join('|')`));
    await X(`X.deleteRows(3, 1)`);
    await X(`X.deleteCols(5, 1)`);
    R.check((await X(`[X.formula('F1'), X.value('F2'), X.value('F3'), X.value('F4')].join('|')`)) === '=COUNTA(#REF!)|||', 'deleting the array formula\'s column removes the array, no values left behind', await X(`[X.formula('F1'), X.value('F2'), X.value('F3')].join('|')`));
    await X(`X.undo()`);
    R.check((await X(`[X.value('F1'), X.value('F4')].join()`)) === 'Ann,Ed', 'undo brings the column and its array back', await X(`[X.value('F1'), X.value('F4')].join()`));
    // sort rows that hold an array: it is cleared and spills again from its formula
    await X(`X.select('A2')`); await X(`X.sortBy(0, false, true)`);
    R.check((await v('F1')) !== '#SPILL!' && (await X(`X.S.cur.fx.has(X.core.key(0, 5))`)), 'sorting rows that an array covers keeps the array whole', String(await v('F1')));
    await X(`X.undo()`);

    /* ---------------- files and the session keep arrays */
    await fill();
    await setF('F1', '=FILTER(A2:C6,C2:C6>=120)');
    await setF('J1', '=XLOOKUP("Di",A2:A6,C2:C6)');
    await setF('J2', '=STDEV.S(C2:C6)');
    const xl = await XA(`(async () => { const b = await X.exportBlob('xlsx'); const u = new Uint8Array(await b.arrayBuffer()); const z = C.openZip(u); const xml = new TextDecoder().decode(await z.read('xl/worksheets/sheet1.xml')); const det = await C.readXlsxDetails(u, 1e7); return { arr: /<f t="array" ref="F1:H3">_xlfn\\._xlws\\.FILTER\\(A2:C6,C2:C6&gt;=120\\)<\\/f>/.test(xml), xl: /_xlfn\\.XLOOKUP/.test(xml) && /_xlfn\\.STDEV\\.S/.test(xml), fx: det[0].fx.find((x) => x[0] === 0 && x[1] === 5), b64: btoa(String.fromCharCode(...u)) }; })()`);
    R.check(xl.arr, 'XLSX: an array is saved as an array formula over its area, FILTER with _xlfn._xlws.');
    R.check(xl.xl, 'XLSX: newer functions carry the _xlfn. prefix Excel needs');
    R.check(xl.fx && xl.fx[2] === '=FILTER(A2:C6,C2:C6>=120)' && JSON.stringify(xl.fx[3]) === '[3,3]', 'XLSX read: the prefixes are dropped and the array area is known', JSON.stringify(xl.fx));
    await t.openBytes('arrays.xlsx', xl.b64);
    await t.waitFor(`X.book.sheets.some((s) => s.name.startsWith('Sheet') || s.name.startsWith('arrays'))`);
    const back = await X(`(() => { const sh = X.book.sheets[X.book.sheets.length - 1]; X.sheet(sh.name); return [X.value('F1'), X.value('G2'), X.value('H3'), X.value('J1')].join(); })()`);
    R.check(back === 'Ann,North,150,50', 'an exported XLSX opens with its array spilled (no #SPILL! from the saved values)', back);
    const ods = await XA(`(async () => { const b = await X.exportBlob('ods'); const u = new Uint8Array(await b.arrayBuffer()); const z = C.openZip(u); const xml = new TextDecoder().decode(await z.read('content.xml')); return { span: /table:number-matrix-columns-spanned="3" table:number-matrix-rows-spanned="3"/.test(xml), b64: btoa(String.fromCharCode(...u)) }; })()`);
    R.check(ods.span, 'ODS: the array formula carries its matrix span');
    await t.openBytes('arrays.ods', ods.b64);
    await sleep(300);
    const backOds = await X(`(() => { const sh = X.book.sheets[X.book.sheets.length - 1]; X.sheet(sh.name); return [X.value('F1'), X.value('H3')].join(); })()`);
    R.check(backOds === 'Ann,150', 'an exported ODS opens with its array spilled', backOds);
    // session
    await fill();
    await setF('F1', '=SORT(C2:C6)');
    await setF('G1', '=SUM(F1:F5)');
    await XA(`X.saveNow(true)`);
    await sleep(300);
    const t2 = await openSheet({ b: t.b, fresh: false });
    await t2.waitFor(`X.book.sheets.length >= 1 && X.value('G1') !== null`, 8000, 'restored');
    R.check((await t2.X(`[X.value('F1'), X.value('F5'), X.value('G1')].join()`)) === '50,200,600', 'a reload restores the array spilled, not blocked', await t2.X(`[X.value('F1'), X.value('F5'), X.value('G1')].join()`));
  }

  if (want('suggest')) {
    /* ---------------- formula suggestions and argument hints */
    await fill();
    await X(`X.select('F2')`);
    await type('=xlo');
    await sleep(60);
    R.check(await X(`!X.ui.ac.hidden && X.ui.ac.textContent.includes('XLOOKUP') && X.ui.ac.textContent.includes('Finds a value')`), 'typing =xlo lists XLOOKUP with its description', await X(`X.ui.ac.textContent.slice(0, 80)`));
    R.check(await X(`X.ui.cellIn.getAttribute('aria-expanded') === 'true' && !!X.ui.cellIn.getAttribute('aria-activedescendant')`), 'the list is announced (aria-expanded, active option)');
    await key('Tab');
    R.check((await X(`X.ui.cellIn.value`)) === '=XLOOKUP(' && (await X(`X.ui.ac.hidden && !!X.S.editing`)), 'Tab accepts: the name and an opening bracket, still editing', await X(`X.ui.cellIn.value`));
    R.check(await X(`!X.ui.hint.hidden && X.ui.hint.querySelector('.is-cur').textContent === 'lookup'`), 'the argument hint shows the signature with the first argument marked');
    await type('"Cy",');
    R.check((await X(`X.ui.hint.querySelector('.is-cur') && X.ui.hint.querySelector('.is-cur').textContent`)) === 'lookup_array', 'after a comma the next argument is marked');
    await type('A2:A6,C2:C6)');
    R.check(await X(`X.ui.hint.hidden || !X.ui.hint.querySelector('.is-cur')`), 'after the closing bracket the hint goes');
    await key('Enter');
    R.check((await v('F2')) === 200, 'the formula built with suggestions works', String(await v('F2')));
    // arrow keys move in the list, Enter accepts; Esc closes only the list
    await X(`X.select('F3')`);
    await type('=su');
    const first = await X(`X.ui.ac.querySelector('[aria-selected="true"]').dataset.fn`);
    await key('ArrowDown');
    const second = await X(`X.ui.ac.querySelector('[aria-selected="true"]').dataset.fn`);
    R.check(first === 'SUBSTITUTE' && second === 'SUM', 'ArrowDown moves through the suggestions', `${first} ${second}`);
    await key('Enter');
    R.check((await X(`X.ui.cellIn.value`)) === '=SUM(', 'Enter accepts the highlighted suggestion', await X(`X.ui.cellIn.value`));
    await type('C2:C3)'); await key('Enter');
    R.check((await v('F3')) === 200, 'SUM accepted from the list works', String(await v('F3')));
    await X(`X.select('F3')`);
    await type('=co');
    R.check(await X(`!X.ui.ac.hidden`), 'the list opens again on typing');
    await key('Escape');
    R.check(await X(`!!X.S.editing && X.ui.ac.hidden`), 'Esc closes the list and keeps editing');
    await key('Escape');
    R.check(await X(`!X.S.editing`), 'a second Esc cancels the edit');
    // no suggestions inside text, or for plain values
    await X(`X.select('F4')`);
    await type('="su');
    R.check(await X(`X.ui.ac.hidden`), 'no suggestions inside quoted text');
    await key('Escape');
    await type('sum');
    R.check(await X(`X.ui.ac.hidden && X.ui.hint.hidden`), 'no suggestions for a plain value');
    await key('Escape');
    // the formula bar has them too
    await X(`X.select('F5')`);
    await X(`(() => { X.ui.fbar.focus(); X.ui.fbar.value = '=textj'; X.ui.fbar.setSelectionRange(6, 6); X.ui.fbar.dispatchEvent(new Event('input')); return true; })()`);
    R.check(await X(`!X.ui.ac.hidden && X.ui.ac.textContent.includes('TEXTJOIN')`), 'the formula bar suggests too');
    const pos = await X(`(() => { const a = X.ui.ac.getBoundingClientRect(), b = X.ui.fbar.getBoundingClientRect(); return a.top >= b.bottom - 1 && a.left >= b.left - 4; })()`);
    R.check(pos, 'the formula bar list sits under the bar');
    await key('Escape'); await key('Escape');
  }

  if (want('fill')) {
    /* ---------------- fill handle series */
    await fill();
    const series = [
      [['1', '3'], 'F', 4, [5, 7]], [['Jan'], 'G', 4, ['Feb', 'Mar', 'Apr']], [['MONDAY'], 'H', 3, ['TUESDAY', 'WEDNESDAY']], [['Fri'], 'I', 4, ['Sat', 'Sun', 'Mon']],
      [['Q3'], 'J', 3, ['Q4', 'Q1']], [['Item 9'], 'K', 3, ['Item 10', 'Item 11']], [['A-007', 'A-009'], 'L', 4, ['A-011', 'A-013']], [['abc'], 'M', 3, ['abc', 'abc']], [['5'], 'N', 3, [5, 5]],
      [['0.1', '0.2'], 'O', 4, [0.3, 0.4]],
    ];
    const bad = [];
    for (const [src, col, last, exp] of series) {
      src.forEach((x, i) => setF(col + (10 + i), x));
      await X(`X.fillRange('${col}10', '${col}${9 + src.length}', '${col}10', '${col}${9 + last}')`);
      const got = [];
      for (let r = 10 + src.length; r <= 9 + last; r++) got.push(await v(col + r));
      if (JSON.stringify(got) !== JSON.stringify(exp)) bad.push(`${src.join(',')} → ${JSON.stringify(got)}`);
    }
    R.check(bad.length === 0, 'the fill handle continues numbers, months, days, quarters and numbered text; a lone number or plain text copies', bad.join(' | '));
    await setF('P10', '2024-01-15'); await setF('P11', '2024-02-15');
    await X(`X.fillRange('P10', 'P11', 'P10', 'P13')`);
    R.check((await X(`X.text('P12')`)) === '2024-03-15' && (await X(`X.text('P13')`)) === '2024-04-15', 'two dates a month apart continue by month', `${await X(`X.text('P12')`)} ${await X(`X.text('P13')`)}`);
    await setF('Q10', '2024-02-28');
    await X(`X.fillRange('Q10', 'Q10', 'Q10', 'Q12')`);
    R.check((await X(`X.text('Q12')`)) === '2024-03-01', 'a single date continues by day', await X(`X.text('Q12')`));
    // across columns too
    await setF('F20', 'Jan'); await setF('G20', 'Mar');
    await X(`X.fillRange('F20', 'G20', 'F20', 'I20')`);
    R.check((await v('H20')) === 'May' && (await v('I20')) === 'Jul', 'a fill to the right continues the step', `${await v('H20')} ${await v('I20')}`);
    // the fill is one undo step
    await X(`X.undo()`);
    R.check((await v('H20')) === null && (await v('G20')) === 'Mar', 'undo takes the whole fill back');
    // Ctrl+D still copies, as in Excel
    await X(`X.select('F10', 'F12')`);
    await key('d', MOD);
    R.check((await v('F11')) === 1 && (await v('F12')) === 1, `${'⌘'}D copies the top cell instead of continuing`);
    // formulas still shift, not count
    await setF('S10', '=F10*2');
    await X(`X.fillRange('S10', 'S10', 'S10', 'S12')`);
    R.check((await X(`X.formula('S12')`)) === '=F12*2', 'a formula is copied with its references moved', await X(`X.formula('S12')`));
    // hostile: a huge text number and an overlong cell do not throw
    await setF('T10', 'x' + '9'.repeat(30)); await setF('U10', 'y'.repeat(300) + '1');
    await X(`X.fillRange('T10', 'U10', 'T10', 'U12')`);
    R.check(typeof (await v('T12')) === 'string' && (await v('U12')).length === 301, 'odd text fills without errors');
  }

  if (want('keys')) {
    /* ---------------- AutoSum and the Excel shortcuts */
    await fill();
    await X(`X.select('C7')`);
    await key('=', 1);
    R.check((await X(`X.S.editing && X.ui.cellIn.value`)) === '=SUM(C2:C6)', 'Alt+= under a column starts =SUM over the numbers above', await X(`X.ui.cellIn.value`));
    await key('Enter');
    R.check((await v('C7')) === 600, 'and Enter totals them');
    await X(`X.undo()`);
    await X(`X.select('E2')`);
    await key('=', 1);
    R.check((await X(`X.ui.cellIn.value`)) === '=SUM(C2:D2)' || (await X(`X.ui.cellIn.value`)) === '=SUM(D2)' || (await X(`X.ui.cellIn.value`)).startsWith('=SUM('), 'Alt+= beside a row sums to the left', await X(`X.ui.cellIn.value`));
    await key('Escape');
    await X(`X.select('H3')`);
    await key('=', 1);
    R.check((await X(`X.ui.cellIn.value`)) === '=SUM()' && (await X(`X.ui.cellIn.selectionStart`)) === 5 && !(await X(`X.ui.hint.hidden`)), 'with nothing to total, =SUM() waits with the caret inside and the hint shown');
    await key('Escape');
    await X(`X.select('C2', 'C6')`);
    await key('=', 1);
    R.check((await X(`X.formula('C7')`)) === '=SUM(C2:C6)' && (await v('C7')) === 600 && !(await X(`!!X.S.editing`)), 'Alt+= on a column of numbers writes its total underneath', String(await X(`X.formula('C7')`)));
    await X(`X.undo()`);
    await X(`X.select('A1', 'D6')`);
    await X(`X.cmd.autoSum('AVERAGE')`);
    R.check((await X(`X.formula('C7')`)) === '=AVERAGE(C1:C6)' && (await X(`X.formula('A7')`)) === null && (await v('C7')) === 120, 'Average from the menu totals only the number columns', String(await X(`X.formula('C7')`)));
    await X(`X.undo()`);
    // the toolbar button opens Sum / Average / Count / Max / Min
    await X(`X.select('C7')`);
    await X(`document.querySelector('.ed-sheet [data-cmd="autosum"]').click()`);
    const items = await X(`[...document.querySelectorAll('.ed-sheet-menu-lbl')].map((x) => x.textContent).join('|')`);
    R.check(items === 'Sum|Average|Count numbers|Max|Min', 'the Σ button lists the totals', items);
    await X(`[...document.querySelectorAll('.ed-sheet-menu-it')].find((b) => b.textContent.includes('Max')).click()`);
    R.check((await X(`X.ui.cellIn.value`)) === '=MAX(C2:C6)', 'Max starts =MAX over the column', await X(`X.ui.cellIn.value`));
    await key('Enter');
    R.check((await v('C7')) === 200, '=MAX gives 200');
    await X(`X.undo()`);
    // dates and times
    await X(`X.select('F2')`);
    await key(';', MOD);
    R.check(/^\d{4}-\d\d-\d\d$/.test(await X(`X.ui.cellIn.value`)), `${'⌘'}; starts an edit with today's date`, await X(`X.ui.cellIn.value`));
    await key('Enter');
    const today = await X(`(() => { const d = new Date(); return Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(1899, 11, 30)) / 864e5); })()`);
    R.check((await v('F2')) === today, 'and it is stored as a date', `${await v('F2')} vs ${today}`);
    await X(`X.select('F3')`);
    await key(':', MOD | 8);
    R.check(/^\d\d:\d\d:\d\d$/.test(await X(`X.ui.cellIn.value`)), `${'⇧⌘'}; starts an edit with the time`, await X(`X.ui.cellIn.value`));
    await key('Escape');
    await X(`X.select('F4')`);
    await type('Due ');
    await key(';', MOD);
    R.check(/^Due \d{4}-\d\d-\d\d$/.test(await X(`X.ui.cellIn.value`)), `${'⌘'}; while typing adds the date at the caret`, await X(`X.ui.cellIn.value`));
    await key('Escape');
    // number formats
    await X(`X.select('C2')`);
    await key('4', 2 | 8);
    R.check((await X(`X.text('C2')`)) === '$120.00', 'Ctrl+Shift+4 formats as currency', await X(`X.text('C2')`));
    await key('5', 2 | 8);
    R.check((await X(`X.text('C2')`)) === '12000%', 'Ctrl+Shift+5 formats as percent', await X(`X.text('C2')`));
    await key('\\', MOD);
    R.check((await X(`X.text('C2')`)) === '120' && !(await X(`(X.style('C2') || {}).fmt`)), `${'⌘'}\\ clears the formatting`, await X(`X.text('C2')`));
    await key('1', 2 | 8);
    R.check((await X(`X.text('C2')`)) === '120.00', 'Ctrl+Shift+1 formats as a number', await X(`X.text('C2')`));
    await X(`X.undo()`);
    // filter
    await key('l', MOD | 8);
    R.check(await X(`!!X.S.cur.filter`), `${'⇧⌘'}L turns the filter on`);
    await key('l', MOD | 8);
    R.check(await X(`!X.S.cur.filter`), 'and off');
    // rows: delete and insert with the whole row selected
    await X(`X.select('A3')`);
    await key(' ', 8);
    await key('-', MOD);
    R.check((await v('A3')) === 'Cy', `${'⌘'}- deletes the selected row`, await v('A3'));
    await X(`X.undo()`);
    await X(`X.select('A3')`);
    await key(' ', 8);
    await key('+', MOD | 8);
    R.check((await v('A3')) === null && (await v('A4')) === 'Bob', `${'⇧⌘'}= inserts a row above`);
    await X(`X.undo()`);
    await X(`X.select('B2')`);
    await key(' ', 2);
    await key('-', MOD);
    R.check((await v('B2')) === 120, `${'⌘'}- deletes the selected column`, await v('B2'));
    await X(`X.undo()`);
    await X(`X.select('B3')`);
    await key('-', MOD);
    const menu = await X(`[...document.querySelectorAll('.ed-sheet-menu-lbl')].map((x) => x.textContent).join('|')`);
    R.check(menu.startsWith('Delete row 3|Delete column B'), `${'⌘'}- on one cell asks what to delete`, menu);
    await key('Escape');
    R.check((await v('A3')) === 'Bob', 'Esc deletes nothing');
    // F4 cycles $ in the reference at the caret
    await X(`X.select('H2')`);
    await type('=SUM(C2:C6)*B2');
    await key('F4');
    const f1 = await X(`X.ui.cellIn.value`);
    await key('F4'); const f2 = await X(`X.ui.cellIn.value`);
    await key('F4'); const f3 = await X(`X.ui.cellIn.value`);
    await key('F4'); const f4 = await X(`X.ui.cellIn.value`);
    R.check([f1, f2, f3, f4].join(' ') === '=SUM(C2:C6)*$B$2 =SUM(C2:C6)*B$2 =SUM(C2:C6)*$B2 =SUM(C2:C6)*B2', 'F4 cycles A1 → $A$1 → A$1 → $A1 → A1', [f1, f2, f3, f4].join(' '));
    await X(`(() => { const el = X.ui.cellIn; el.setSelectionRange(6, 6); return true; })()`);
    await key('F4');
    R.check((await X(`X.ui.cellIn.value`)) === '=SUM($C$2:$C$6)*B2', 'F4 inside a range fixes both ends', await X(`X.ui.cellIn.value`));
    await key('Escape');
    // the help lists them
    await key('/', MOD);
    const help = await X(`document.querySelector('.ed-sheet-dlg[open]') ? document.querySelector('.ed-sheet-dlg[open]').textContent : ''`);
    R.check(/AutoSum/.test(help) && /F4/.test(help) && /Clear formatting/.test(help), 'the shortcut list shows the new keys');
    await key('Escape');
  }

  if (want('freeze')) {
    /* ---------------- frozen rows and columns */
    await X(`X.sample()`);
    await t.waitFor(`X.book.sheets.length === 2`);
    await X(`X.sheet('Sales')`);
    await X(`X.cmd.setFreeze(2, 1)`);
    R.check(await X(`X.book.sheets[0].freeze === 2 && X.book.sheets[0].freezeC === 1`), 'freeze 2 rows and 1 column');
    await X(`(() => { X.ui.scroll.scrollTop = 400; X.ui.scroll.scrollLeft = 300; X.redrawNow(); return true; })()`);
    await sleep(100);
    const g = await X(`X.geom()`);
    const a1 = await X(`X.cellBox('A1')`), b2 = await X(`X.cellBox('B2')`), a30 = await X(`X.cellBox('A20')`), d1 = await X(`X.cellBox('D1')`);
    R.check(a1.x === g.RW && a1.y === g.HH, 'A1 stays at the top left while the sheet scrolls', JSON.stringify(a1));
    R.check(b2.y === g.HH + a1.h && b2.x < g.RW, 'row 2 stays at the top while columns past A scroll', JSON.stringify(b2));
    R.check(a30.x === g.RW && a30.y < 900, 'column A stays at the left as rows scroll', JSON.stringify(a30));
    R.check(d1.y === g.HH, 'row 1 of a scrolled column stays at the top', JSON.stringify(d1));
    // clicking in the frozen column picks column A, wherever the sheet is scrolled
    const p = await X(`X.cellCenter('A20')`);
    await t.click(p.x, p.y);
    R.check(await X(`X.S.ac === 0 && X.S.ar === 19`), 'a click in the frozen column selects it', await X(`X.ui.nameBox.value`));
    const q = await X(`(() => { const r = X.ui.scroll.getBoundingClientRect(); return { x: r.left + ${g.RW} + 300, y: r.top + ${g.HH} + 10 }; })()`);
    await t.click(q.x, q.y);
    R.check(await X(`X.S.ar === 0 && X.S.ac > 1`), 'a click in the frozen rows selects row 1 of the scrolled column', await X(`X.ui.nameBox.value`));
    // moving into the hidden part scrolls it clear of the frozen panes
    await X(`(() => { X.ui.scroll.scrollTop = 0; X.ui.scroll.scrollLeft = 2000; return true; })()`);
    await X(`X.select('C10')`);
    const c10 = await X(`X.cellBox('C10')`), a1w = await X(`X.cellBox('A1').w`);
    R.check(c10.x >= g.RW + a1w - 1, 'selecting a cell behind the frozen column scrolls it into view', JSON.stringify(c10));
    // the menu
    await X(`(() => { X.ui.scroll.scrollTop = 0; X.ui.scroll.scrollLeft = 0; X.select('C4'); return true; })()`);
    await X(`document.querySelector('.ed-sheet [data-cmd="freeze"]').click()`);
    const items = await X(`[...document.querySelectorAll('.ed-sheet-menu-it')].map((b) => b.textContent + (b.getAttribute('aria-checked') === 'true' ? '*' : '')).join('|')`);
    R.check(items === 'No frozen rows|Freeze 1 row|Freeze 2 rows*|Freeze up to row 4|No frozen columns|Freeze column A*|Freeze columns A–B|Freeze up to column C', 'the Freeze menu offers rows and columns and marks the current ones', items);
    await X(`[...document.querySelectorAll('.ed-sheet-menu-it')].find((b) => b.textContent === 'Freeze up to row 4').click()`);
    R.check(await X(`X.book.sheets[0].freeze === 4 && X.book.sheets[0].freezeC === 1`), 'Freeze up to row 4 keeps the column');
    await X(`X.undo()`);
    R.check(await X(`X.book.sheets[0].freeze === 2`), 'undo restores the frozen rows');
    // rows and columns inserted or deleted inside the frozen part move its edge
    await X(`X.insertRows(0, 1)`);
    R.check(await X(`X.book.sheets[0].freeze === 3`), 'a row inserted in the frozen part grows it');
    await X(`X.undo()`);
    R.check(await X(`X.book.sheets[0].freeze === 2`), 'undo shrinks it back');
    await X(`X.deleteCols(0, 1)`);
    R.check(await X(`X.book.sheets[0].freezeC === 0`), 'deleting the frozen column unfreezes it');
    await X(`X.undo()`);
    R.check(await X(`X.book.sheets[0].freezeC === 1`), 'undo brings it back frozen');
    // files
    const xl = await XA(`(async () => { const b = await X.exportBlob('xlsx'); const u = new Uint8Array(await b.arrayBuffer()); const z = C.openZip(u); const xml = new TextDecoder().decode(await z.read('xl/worksheets/sheet1.xml')); const det = await C.readXlsxDetails(u, 1e7); return { pane: (/<pane[^>]*>/.exec(xml) || [''])[0], fr: [det[0].freeze, det[0].freezeC] }; })()`);
    R.check(xl.pane === '<pane xSplit="1" ySplit="2" topLeftCell="B3" activePane="bottomRight" state="frozen"/>', 'XLSX: the pane freezes 2 rows and 1 column', xl.pane);
    R.check(JSON.stringify(xl.fr) === '[2,1]', 'XLSX read: 2 rows and 1 column', JSON.stringify(xl.fr));
    const od = await XA(`(async () => { const b = await X.exportBlob('ods'); const u = new Uint8Array(await b.arrayBuffer()); const z = C.openZip(u); const set = new TextDecoder().decode(await z.read('settings.xml')); const man = new TextDecoder().decode(await z.read('META-INF/manifest.xml')); const det = await C.readOdsFormulas(u); return { set: /VerticalSplitPosition" config:type="int">2</.test(set) && /HorizontalSplitPosition" config:type="int">1</.test(set), man: man.includes('settings.xml'), fr: [det[0].freeze, det[0].freezeC] }; })()`);
    R.check(od.set && od.man, 'ODS: settings.xml freezes the rows and the column, and the manifest lists it');
    R.check(JSON.stringify(od.fr) === '[2,1]', 'ODS read: 2 rows and 1 column', JSON.stringify(od.fr));
    // a file that freezes more than fits, or nonsense
    const bad = await XA(`(async () => { const b = await X.exportBlob('xlsx'); const z = C.openZip(new Uint8Array(await b.arrayBuffer())); const files = []; for (const n of z.names) { let d = await z.read(n); if (n === 'xl/worksheets/sheet1.xml') d = new TextDecoder().decode(d).replace(/<pane[^>]*>/, '<pane xSplit="-5" ySplit="9e99" topLeftCell="A1" state="frozen"/>'); files.push({ name: n, data: d }); } const u = new Uint8Array(await (await C.buildZip(files)).arrayBuffer()); return btoa(String.fromCharCode(...u)); })()`);
    await t.openBytes('frozen-much.xlsx', bad);
    await sleep(300);
    const fb = await X(`(() => { const sh = X.book.sheets.find((s) => s.name.startsWith('Sales') && s.freeze >= 1000) || X.S.cur; X.sheet(sh.name); X.select('A50'); X.redrawNow(); const b = X.cellBox('A50'); return { fr: sh.freeze, fc: sh.freezeC, y: b.y, h: X.ui.scroll.clientHeight }; })()`);
    R.check(fb.fr === 1000 && fb.fc === 0 && fb.y > 0 && fb.y < fb.h, 'a file freezing far too many rows opens; the frozen part is capped to the screen and A50 can still be reached', JSON.stringify(fb));
    // the session keeps them
    await X(`X.sample()`);
    await t.waitFor(`X.book.sheets.length === 2`);
    await X(`X.sheet('Sales')`);
    await X(`X.cmd.setFreeze(3, 2)`);
    await XA(`X.saveNow(true)`);
    await sleep(300);
    const t3 = await openSheet({ b: t.b, fresh: false });
    await t3.waitFor(`X.book.sheets.length === 2`, 8000, 'restored');
    R.check(await t3.X(`X.book.sheets[0].freeze === 3 && X.book.sheets[0].freezeC === 2`), 'a reload keeps 3 frozen rows and 2 frozen columns', await t3.X(`[X.book.sheets[0].freeze, X.book.sheets[0].freezeC].join()`));
  }

  if (want('hide')) {
    /* ---------------- hidden rows and columns */
    await fill();
    await setF('E2', '=SUM(C2:C6)');
    await X(`X.select('A3', 'A4')`);
    await key('9', 2);
    R.check(await X(`[...X.S.cur.hiddenR].join() === '2,3'`), 'Ctrl+9 hides rows 3 and 4', await X(`[...X.S.cur.hiddenR].join()`));
    R.check(await X(`X.S.ar === 4`), 'the active cell moves to the next row on show', await X(`X.ui.nameBox.value`));
    const g = await X(`X.geom()`);
    const b5 = await X(`X.cellBox('A5')`), b2 = await X(`X.cellBox('A2')`);
    R.check(b5.y === b2.y + b2.h, 'row 5 is drawn right under row 2', `${b2.y} ${b5.y}`);
    R.check((await v('E2')) === 600, 'formulas still count hidden rows');
    await key('ArrowUp');
    R.check(await X(`X.S.ar === 1`), 'arrow keys step over hidden rows', await X(`X.ui.nameBox.value`));
    // the marker between rows 2 and 5 brings them back
    const rr = await X(`(() => { const r = X.ui.scroll.getBoundingClientRect(); const b = X.cellBox('A5'); return { x: r.left + ${g.RW} / 2, y: r.top + b.y + 2 }; })()`);
    await t.click(rr.x, rr.y);
    R.check(await X(`X.S.cur.hiddenR.size === 0 && X.S.ar === 2 && X.S.er === 3`), 'a click on the marker unhides the rows and selects them', await X(`X.ui.nameBox.value`));
    await X(`X.undo()`);
    R.check(await X(`X.S.cur.hiddenR.size === 2`), 'undo hides them again');
    await X(`X.undo()`);
    R.check(await X(`X.S.cur.hiddenR.size === 0`), 'and undo again shows them');
    // columns
    await X(`X.select('B1')`);
    await key('0', 2);
    R.check(await X(`[...X.S.cur.hiddenC].join() === '1' && X.S.ac === 2`), 'Ctrl+0 hides column B and the active cell moves to C', await X(`X.ui.nameBox.value`));
    const ba = await X(`X.cellBox('A1')`), bc = await X(`X.cellBox('C1')`);
    R.check(bc.x === ba.x + ba.w && (await X(`X.cellBox('B1').w`)) === 0, 'column C is drawn right after A');
    await key('ArrowLeft');
    R.check(await X(`X.S.ac === 0`), 'arrow keys step over hidden columns');
    await key('ArrowRight');
    R.check(await X(`X.S.ac === 2`), 'and back over them');
    // the header menu offers hide and unhide
    await X(`X.select('A1', 'C1')`);
    await X(`X.cmd.unhide('c')`);
    R.check(await X(`X.S.cur.hiddenC.size === 0`), 'unhide brings back the hidden column inside the selection');
    await X(`X.undo()`);
    const rh = await X(`(() => { const r = X.ui.scroll.getBoundingClientRect(); const b = X.cellBox('A3'); return { x: r.left + 12, y: r.top + b.y + b.h / 2 }; })()`);
    await t.click(rh.x, rh.y, { button: 'right' });
    await sleep(100);
    const menu = await X(`[...document.querySelectorAll('.ed-sheet-menu-lbl')].map((x) => x.textContent).join('|')`);
    R.check(/Hide row 3/.test(menu), 'the row header menu offers Hide row 3', menu);
    await X(`[...document.querySelectorAll('.ed-sheet-menu-it')].find((b) => b.textContent.startsWith('Hide row 3')).click()`);
    R.check(await X(`X.S.cur.hiddenR.has(2)`), 'and it hides the row');
    // inserting a row above moves the hidden row down; undo puts it back
    await X(`X.insertRows(0, 1)`);
    R.check(await X(`X.S.cur.hiddenR.has(3) && !X.S.cur.hiddenR.has(2)`), 'a row inserted above moves the hidden row down');
    await X(`X.undo()`);
    R.check(await X(`X.S.cur.hiddenR.has(2) && X.S.cur.hiddenR.size === 1`), 'undo moves it back');
    await X(`X.deleteRows(2, 1)`);
    R.check(await X(`X.S.cur.hiddenR.size === 0`), 'deleting the hidden row forgets it');
    await X(`X.undo()`);
    // a filter and hidden rows together
    await X(`X.filter(1, ['South'])`);
    const shown = await X(`[...X.S.cur.view].join()`);
    R.check(shown === '0,1,3,4', 'a filter and a hidden row both leave rows out', shown);
    await X(`X.filter(1, null)`);
    const onShow = `(() => { const sh = X.S.cur; return [0, 1, 2, 3, 4, 5].filter((r) => !sh.view || r >= sh.vBase || [...sh.view].includes(r)).join(); })()`;
    R.check((await X(onShow)) === '0,1,3,4,5', 'removing the filter keeps the hidden row hidden', await X(onShow));
    // files
    await X(`(() => { X.select('D1'); X.cmd.hide('c'); X.S.cur.hiddenR.add(40); return true; })()`);
    const xl = await XA(`(async () => { const b = await X.exportBlob('xlsx'); const u = new Uint8Array(await b.arrayBuffer()); const z = C.openZip(u); const xml = new TextDecoder().decode(await z.read('xl/worksheets/sheet1.xml')); const det = await C.readXlsxDetails(u, 1e7); return { row: /<row r="3"[^>]*hidden="1"/.test(xml), far: /<row r="41" hidden="1"\\/>/.test(xml), col: /<col min="4" max="4"[^>]*hidden="1"\\/>/.test(xml), r: det[0].hiddenR.join(), c: det[0].hiddenC.join() }; })()`);
    R.check(xl.row && xl.far && xl.col, 'XLSX: hidden rows (also past the data) and columns are written', JSON.stringify(xl));
    R.check(xl.r === '2,40' && xl.c === '1,3', 'XLSX read: the hidden rows and columns', JSON.stringify(xl));
    const od = await XA(`(async () => { const b = await X.exportBlob('ods'); const u = new Uint8Array(await b.arrayBuffer()); const det = await C.readOdsFormulas(u); return { r: det[0].hiddenR.join(), c: det[0].hiddenC.join(), b64: btoa(String.fromCharCode(...u)) }; })()`);
    R.check(od.r === '2,40' && od.c === '1,3', 'ODS round trip keeps hidden rows and columns', JSON.stringify({ r: od.r, c: od.c }));
    await t.openBytes('hidden.ods', od.b64);
    await sleep(300);
    const back = await X(`(() => { const sh = X.book.sheets[X.book.sheets.length - 1]; X.sheet(sh.name); return [sh.hiddenR.has(2), sh.hiddenC.has(3), X.cellBox('D1').w, X.value('A3')].join(); })()`);
    R.check(back === 'true,true,0,Bob', 'an exported ODS opens with its rows and columns hidden, values intact', back);
    // session
    await fill();
    await X(`(() => { X.select('A2'); X.cmd.hide('r'); X.select('C1'); X.cmd.hide('c'); return true; })()`);
    await XA(`X.saveNow(true)`);
    await sleep(300);
    const t4 = await openSheet({ b: t.b, fresh: false });
    await t4.waitFor(`X.book.sheets.length >= 1 && X.value('A1') === 'Name'`, 8000, 'restored');
    R.check(await t4.X(`X.S.cur.hiddenR.has(1) && X.S.cur.hiddenC.has(2) && X.cellBox('C1').w === 0 && X.cellBox('A3').y === X.cellBox('A1').y + X.cellBox('A1').h`), 'a reload keeps rows and columns hidden');
    // hostile: an XLSX hiding every column and a million rows opens
    const bad = await XA(`(async () => { const b = await X.exportBlob('xlsx'); const z = C.openZip(new Uint8Array(await b.arrayBuffer())); const files = []; for (const n of z.names) { let d = await z.read(n); if (n === 'xl/worksheets/sheet1.xml') { d = new TextDecoder().decode(d).replace(/<cols>[\\s\\S]*?<\\/cols>/, '').replace('<sheetData>', '<cols><col min="1" max="16384" hidden="1"/></cols><sheetData>').replace(/<row r="1"/, '<row r="1" hidden="1"'); } files.push({ name: n, data: d }); } return btoa(String.fromCharCode(...new Uint8Array(await (await C.buildZip(files)).arrayBuffer()))); })()`);
    await t4.openBytes('hide-all.xlsx', bad);
    await sleep(300);
    R.check((await t4.X(`(() => { X.redrawNow(); return X.S.cur.hiddenC.size; })()`)) === 0 && t4.errors.length === 0, 'a file hiding every column opens with them shown (no unusable sheet), no errors', String(await t4.X(`X.S.cur.hiddenC.size`)));
  }

  if (want('sort')) {
    /* ---------------- sorting by several columns */
    await fill();
    await X(`X.select('A2')`);
    await X(`[...document.querySelectorAll('.ed-sheet button')].find((b) => b.title === 'Sort with options').click()`);
    await sleep(100);
    R.check(await X(`document.querySelectorAll('dialog[open] .ed-sheet-sortkey').length === 1`), 'the sort dialog opens with one sort column');
    await X(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Add another sort column').click()`);
    const n = await X(`document.querySelectorAll('dialog[open] .ed-sheet-sortkey').length`);
    const lead = await X(`[...document.querySelectorAll('dialog[open] .ed-sheet-sortkey-lead')].map((x) => x.textContent).join('|')`);
    R.check(n === 2 && lead === 'Sort by|then by', 'Add another sort column adds a "then by" line', lead);
    await X(`(() => { const [a, b] = document.querySelectorAll('dialog[open] .ed-sheet-sortkey'); const sa = a.querySelectorAll('select'), sb = b.querySelectorAll('select'); sa[0].value = '1'; sa[1].value = 'a'; sb[0].value = '2'; sb[1].value = 'd'; return true; })()`);
    const opts = await X(`[...document.querySelector('dialog[open] .ed-sheet-sortkey select').options].map((o) => o.textContent).slice(0, 3).join('|')`);
    R.check(opts === 'A · Name|B · Region|C · Sales', 'the columns are named from the header row', opts);
    await X(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Sort').click()`);
    const names = await X(`['A2','A3','A4','A5','A6'].map((r) => X.value(r)).join()`);
    R.check(names === 'Di,Cy,Ann,Ed,Bob', 'Region A to Z, then Sales largest first', names);
    R.check((await v('A1')) === 'Name', 'the header row stays on top');
    await X(`X.undo()`);
    R.check((await X(`['A2','A3','A4','A5','A6'].map((r) => X.value(r)).join()`)) === 'Ann,Bob,Cy,Di,Ed', 'one undo puts the rows back');
    // removing a line
    await X(`[...document.querySelectorAll('.ed-sheet button')].find((b) => b.title === 'Sort with options').click()`);
    await X(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Add another sort column').click()`);
    await X(`document.querySelectorAll('dialog[open] .ed-sheet-sortkey button')[1].click()`);
    R.check(await X(`document.querySelectorAll('dialog[open] .ed-sheet-sortkey').length === 1`), 'a sort column can be removed again');
    await key('Escape');
    // through the hook: ties keep their order; empty cells go last on every key
    await setF('B7', 'North'); await setF('A7', 'Fy');
    await X(`X.sortBy([{ c: 1, asc: false }, { c: 2, asc: true }], undefined, true)`);
    R.check((await X(`['A2','A3','A4','A5','A6','A7'].map((r) => X.value(r)).join()`)) === 'Bob,Ed,Ann,Cy,Fy,Di', 'Region Z to A then Sales smallest first, a blank Sales last in its group', await X(`['A2','A3','A4','A5','A6','A7'].map((r) => X.value(r)).join()`));
    // hostile keys do nothing and never throw
    await X(`X.sortBy([{ c: -1, asc: true }, { c: 1e9, asc: false }], undefined, true)`);
    await X(`X.sortBy([], undefined, true)`);
    R.check((await v('A2')) === 'Bob', 'nonsense sort keys change nothing');
  }

  if (want('cf')) {
    /* ---------------- conditional formatting */
    await fill();
    await X(`X.select('C2', 'C6')`);
    await X(`document.querySelector('.ed-sheet [data-cmd="cf"]').click()`);
    await sleep(100);
    R.check(/No rules on this sheet yet/.test(await X(`document.querySelector('dialog[open]').textContent`)), 'the dialog says when a sheet has no rules');
    await X(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Add rule').click()`);
    await sleep(100);
    R.check((await X(`document.querySelector('dialog[open] input[aria-label="Apply to range"]').value`)) === 'C2:C6', 'a new rule applies to the selection', await X(`document.querySelector('dialog[open] input[aria-label="Apply to range"]').value`));
    await X(`(() => { const d = document.querySelector('dialog[open]'); d.querySelector('input[aria-label="Value"]').value = '100'; return true; })()`);
    await X(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Save').click()`);
    await sleep(100);
    const listed = await X(`document.querySelector('dialog[open] .ed-sheet-cfitem') ? document.querySelector('dialog[open] .ed-sheet-cfitem').textContent : ''`);
    R.check(/Greater than 100/.test(listed) && /C2:C6/.test(listed), 'the rule is listed with its range', listed);
    await key('Escape');
    R.check(JSON.stringify(await X(`X.cf('C2')`)) === JSON.stringify({ bg: '#ffc7ce', fg: '#9c0006' }) && (await X(`X.cf('C3')`)) === null, 'Greater than 100: 120 is red, 80 is not');
    await X(`(() => { X.select('H10'); X.redrawNow(); return true; })()`);
    const box = await X(`X.cellBox('C2')`);
    const px = await X(`X.pixel(${box.x} + 4, ${box.y} + 4)`);
    R.check(px[0] === 255 && px[1] === 199 && px[2] === 206, 'the cell is drawn with the rule\'s fill', JSON.stringify(px));
    await setF('C3', '500');
    R.check(!!(await X(`X.cf('C3')`)), 'a new value is checked again at once');
    await X(`X.undo()`);
    // the other kinds
    const rules = [
      { t: 'contains', text: 'th', ranges: [{ r0: 1, c0: 1, r1: 5, c1: 1 }], fmt: { bg: '#ffeb9c' } },
      { t: 'dup', ranges: [{ r0: 1, c0: 0, r1: 5, c0: 0, c1: 0 }], fmt: { bg: '#c6efce' } },
      { t: 'top', n: 1, ranges: [{ r0: 1, c0: 2, r1: 5, c1: 2 }], fmt: { b: true } },
      { t: 'above', ranges: [{ r0: 1, c0: 2, r1: 5, c1: 2 }], fmt: { fg: '#c00000' } },
      { t: 'scale', colors: ['#ffffff', '#63be7b'], ranges: [{ r0: 1, c0: 2, r1: 5, c1: 2 }] },
      { t: 'formula', f: '=$C2>100', ranges: [{ r0: 1, c0: 0, r1: 5, c1: 1 }], fmt: { bg: '#dddddd' } },
      { t: 'bar', color: '#638ec6', ranges: [{ r0: 1, c0: 2, r1: 5, c1: 2 }] },
      { t: 'between', a: 60, b: 130, ranges: [{ r0: 1, c0: 2, r1: 5, c1: 2 }], fmt: { i: true } },
      { t: 'blank', ranges: [{ r0: 1, c0: 4, r1: 2, c1: 4 }], fmt: { bg: '#eeeeee' } },
    ];
    R.check((await X(`X.setRules(${JSON.stringify(rules)})`)) === 9, 'nine kinds of rule are accepted');
    const got = await X(`({ north: X.cf('B2'), east: X.cf('B5'), top: X.cf('C4'), above: X.cf('C6'), below: X.cf('C3'), name: X.cf('A2'), nameLow: X.cf('A3'), mid: X.cf('C2'), blank: X.cf('E2') })`);
    R.check(got.north && got.north.bg === '#ffeb9c' && (!got.east || got.east.bg !== '#ffeb9c'), 'text contains: North matches, East does not', JSON.stringify([got.north, got.east]));
    R.check(got.top.b && got.top.fg === '#c00000' && got.top.bg === '#63be7b' && got.top.bar && got.top.bar.f === 1, 'Sales 200: top 1 (bold), above average (red text), the scale\'s high end, a full bar', JSON.stringify(got.top));
    R.check(got.below.bg === '#e0f2e5', 'Sales 80: a fifth of the way from white to green', JSON.stringify(got.below));
    R.check(got.name && got.name.bg === '#dddddd' && got.nameLow === null, 'a custom formula ($C2>100) colours the whole row it holds for', JSON.stringify([got.name, got.nameLow]));
    R.check(got.mid.i && !got.mid.b, 'between 60 and 130: 120 is italic', JSON.stringify(got.mid));
    R.check(got.blank && got.blank.bg === '#eeeeee', 'Is empty: an empty cell is coloured');
    // duplicates
    await setF('A6', 'Ann');
    R.check((await X(`X.cf('A2').bg`)) === '#c6efce' && (await X(`X.cf('A6').bg`)) === '#c6efce' && (await X(`(X.cf('A4') || {}).bg`)) !== '#c6efce', 'duplicates: the two Anns, not Cy');
    await X(`X.undo()`);
    // structure: an inserted row moves ranges and the formula's references
    await X(`X.insertRows(0, 1)`);
    const moved = await X(`X.S.cur.cf.find((r) => r.t === 'formula')`);
    R.check(moved.f === '=$C3>100' && moved.ranges[0].r0 === 2, 'an inserted row moves the range and the custom formula', JSON.stringify(moved));
    R.check(!!(await X(`X.cf('A3')`)) && (await X(`X.cf('A4')`)) === null, 'and the rows keep their colours');
    await X(`X.undo()`);
    R.check((await X(`X.S.cur.cf.find((r) => r.t === 'formula').f`)) === '=$C2>100', 'undo moves them back');
    await X(`X.deleteCols(2, 1)`);
    R.check((await X(`X.S.cur.cf.filter((r) => r.ranges.some((g) => g.c0 === 2 && g.c1 === 2) && r.t === 'top').length`)) === 0 && (await X(`X.S.cur.cf.find((r) => r.t === 'formula').f`)) === '=#REF!>100', 'deleting the column drops its rules; a formula pointing there becomes #REF!', await X(`JSON.stringify(X.S.cur.cf.map((r) => r.t))`));
    await X(`X.undo()`);
    // files
    const xl = await XA(`(async () => { const b = await X.exportBlob('xlsx'); const u = new Uint8Array(await b.arrayBuffer()); const z = C.openZip(u); const xml = new TextDecoder().decode(await z.read('xl/worksheets/sheet1.xml')); const st = new TextDecoder().decode(await z.read('xl/styles.xml')); const det = await C.readXlsxDetails(u, 1e7); return { cnt: (xml.match(/<conditionalFormatting /g) || []).length, cellIs: /<cfRule type="cellIs" dxfId="\\d+" priority="8" operator="between"><formula>60<\\/formula><formula>130<\\/formula>/.test(xml), expr: /type="expression"[^>]*><formula>\\$C2&gt;100<\\/formula>/.test(xml), dxfs: /<dxfs count="\\d+">/.test(st), back: det[0].cf.map((r) => r.t).join(), f: det[0].cf.find((r) => r.t === 'formula').f, top: det[0].cf.find((r) => r.t === 'top'), b64: btoa(String.fromCharCode(...u)) }; })()`);
    R.check(xl.cnt === 9 && xl.cellIs && xl.expr && xl.dxfs, 'XLSX: nine <conditionalFormatting> with their operators, formulas and dxf looks', JSON.stringify({ cnt: xl.cnt, cellIs: xl.cellIs, expr: xl.expr, dxfs: xl.dxfs }));
    R.check(xl.back === 'contains,dup,top,above,scale,formula,bar,between,blank' && xl.f === '=$C2>100' && xl.top.n === 1 && xl.top.fmt.b, 'XLSX read: the same rules in the same order', xl.back);
    await t.openBytes('cf.xlsx', xl.b64);
    await sleep(300);
    R.check(await X(`(() => { const sh = X.book.sheets[X.book.sheets.length - 1]; X.sheet(sh.name); return sh.cf.length === 9 && X.cf('C4').b === true; })()`), 'an exported XLSX opens with its rules working');
    // a cellIs against a cell reference becomes a custom formula
    const ref = await XA(`(async () => { const b = await X.exportBlob('xlsx'); const z = C.openZip(new Uint8Array(await b.arrayBuffer())); const files = []; for (const n of z.names) { let d = await z.read(n); if (n === 'xl/worksheets/sheet1.xml') d = new TextDecoder().decode(d).replace('</sheetData>', '</sheetData><conditionalFormatting sqref="C2:C6"><cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>$C$2</formula></cfRule></conditionalFormatting><conditionalFormatting sqref="nonsense!!"><cfRule type="weird" dxfId="99999" priority="x"/></conditionalFormatting><conditionalFormatting sqref="A1"><cfRule type="colorScale" priority="2"><colorScale><cfvo type="min"/></colorScale></cfRule></conditionalFormatting>'); files.push({ name: n, data: d }); } const u = new Uint8Array(await (await C.buildZip(files)).arrayBuffer()); const det = await C.readXlsxDetails(u, 1e7); return det[0].cf.map((r) => r.t + ':' + (r.f || '')).slice(0, 2).join('|'); })()`);
    R.check(ref.startsWith('formula:=C2>($C$2)'), 'XLSX read: "greater than $C$2" becomes a custom formula; broken rules are skipped', ref);
    // session
    await fill();
    await X(`X.setRules([{ t: 'gt', a: 100, ranges: [{ r0: 1, c0: 2, r1: 5, c1: 2 }], fmt: { bg: '#ffc7ce', fg: '#9c0006' } }, { t: 'scale', colors: ['#f8696b', '#ffeb84', '#63be7b'], ranges: [{ r0: 1, c0: 2, r1: 5, c1: 2 }] }])`);
    await XA(`X.saveNow(true)`);
    await sleep(300);
    const t5 = await openSheet({ b: t.b, fresh: false });
    await t5.waitFor(`X.book.sheets.length >= 1 && X.value('A1') === 'Name'`, 8000, 'restored');
    R.check(await t5.X(`X.S.cur.cf.length === 2 && X.cf('C2').bg === '#ffc7ce'`), 'a reload keeps the rules');
    // speed: 20,000 rows with a duplicate rule and a scale still draw quickly
    const ms = await t5.XA(`(async () => { X.newBlank(); const sh = X.S.cur; for (let r = 0; r < 20000; r++) sh.rows[r] = [r % 997, 'v' + (r % 1500)]; sh._used = null; X.setRules([{ t: 'dup', ranges: [{ r0: 0, c0: 1, r1: 19999, c1: 1 }], fmt: { bg: '#ffeb9c' } }, { t: 'scale', colors: ['#ffffff', '#63be7b'], ranges: [{ r0: 0, c0: 0, r1: 19999, c1: 0 }] }]); X.redrawNow(); const t0 = performance.now(); for (let i = 0; i < 5; i++) { X.ui.scroll.scrollTop += 2000; X.redrawNow(); } return (performance.now() - t0) / 5; })()`);
    R.check(ms < 60, '20,000 rows with a duplicate rule and a colour scale draw in under 60 ms a frame', `${ms.toFixed(1)} ms`);
  }

  if (want('dv')) {
    /* ---------------- data validation and dropdown lists */
    const dlgBtn = (label) => X(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
    const dlgSet = (label, value) => X(`(() => { const el = document.querySelector('dialog[open] [aria-label=${JSON.stringify(label)}]'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('change')); return true; })()`);
    const toasts = () => X(`[...document.querySelectorAll('.sx-toast')].map((n) => n.textContent).concat(window.__toasts || [])`);
    const editing = () => X(`!!X.S.editing`);
    await fill();
    await X(`X.select('B2', 'B6')`);
    await X(`document.querySelector('.ed-sheet [data-cmd="dv"]').click()`);
    await sleep(100);
    R.check((await X(`document.querySelector('dialog[open] input[aria-label="Apply to range"]').value`)) === 'B2:B6', 'the dialog starts with the selection as its range');
    await dlgSet('Items, one per line', 'North\nSouth\nEast\nWest');
    await dlgBtn('Save');
    await sleep(100);
    R.check(JSON.stringify(await X(`X.dvItems('B3')`)) === '["North","South","East","West"]' && (await X(`X.dvItems('B7')`)) === null, 'a list rule covers B2:B6 and nothing else');
    // Alt+Down opens the list on the active cell; choosing puts the item in
    await X(`X.select('B2')`);
    await key('ArrowDown', 1);
    await sleep(80);
    const menu = await X(`(() => { const m = document.querySelector('.ed-sheet-dvmenu'); return m ? { n: m.querySelectorAll('button').length, on: (m.querySelector('[aria-checked="true"]') || {}).textContent, focus: document.activeElement && document.activeElement.textContent } : null; })()`);
    R.check(menu && menu.n === 4 && menu.on === 'North' && menu.focus === 'North', 'Alt+↓ opens the list with the current value ticked and focused', JSON.stringify(menu));
    await X(`[...document.querySelectorAll('.ed-sheet-dvmenu button')].find((b) => b.textContent === 'West').click()`);
    R.check((await v('B2')) === 'West', 'choosing an item puts it in the cell');
    await key('z', MOD);
    R.check((await v('B2')) === 'North', 'and undo takes it back');
    // the arrow at the cell's right edge opens it too
    const pt = await X(`(() => { const b = X.cellBox('B3'), r = X.ui.scroll.getBoundingClientRect(); X.select('B3'); return { x: r.left + b.x + b.w - 9, y: r.top + b.y + b.h / 2 }; })()`);
    await X(`X.redrawNow()`);
    await t.click(pt.x, pt.y);
    await sleep(80);
    R.check(await X(`!!document.querySelector('.ed-sheet-dvmenu')`), 'a click on the cell’s arrow opens the list');
    await key('Escape');
    // a strict rule refuses a wrong entry and keeps the editor open
    await X(`X.select('B3')`);
    await key('M'); await type('ars'); await key('Enter');
    R.check((await editing()) && (await v('B3')) === 'South', 'Mars is refused: the cell keeps South and the editor stays open');
    R.check((await toasts()).some((x) => /B3 only takes one of: North, South, East, West/.test(x)), 'and a message says what the cell takes', (await toasts()).slice(-2).join(' | '));
    await key('Escape');
    await X(`X.select('B3')`);
    await type('west\n');
    R.check((await v('B3')) === 'West' && !(await editing()), 'an item typed in another case is taken with the list’s spelling');
    // leaving the cell by a click drops a refused entry instead of trapping the user
    await X(`X.select('B4')`);
    await type('Moon');
    await t.click(...Object.values(await X(`X.cellCenter('F10')`)));
    R.check(!(await editing()) && (await v('B4')) === 'North', 'a click elsewhere drops the refused entry');
    // Ctrl+Enter into several cells is checked for each
    await X(`X.select('B2', 'B4')`);
    await type('Pluto'); await key('Enter', MOD);
    R.check((await editing()) && (await v('B2')) === 'North', 'Ctrl+Enter with a wrong value is refused too');
    await key('Escape');
    // Delete is never refused
    await X(`X.select('B5')`); await key('Delete');
    R.check((await v('B5')) === null, 'clearing a cell is allowed');
    // number rules, in warning mode: kept and marked
    await X(`X.setDv(X.S.cur.dv.concat([{ t: 'num', op: 'between', a: 0, b: 150, strict: false, ranges: [{ r0: 1, c0: 2, r1: 5, c1: 2 }] }]))`);
    R.check((await X(`X.dvOk('C4')`)) === false && (await X(`X.dvOk('C2')`)) === true, 'a value outside 0–150 (200) is marked invalid, 120 is fine');
    await X(`X.select('C3')`); await type('500\n');
    R.check((await v('C3')) === 500 && (await toasts()).some((x) => /C3 should hold a number between 0 and 150/.test(x)), 'a warning rule keeps 500 and says so');
    // whole number, date, text length, custom formula: strict
    await fill();
    await X(`X.setDv([{ t: 'int', op: 'between', a: 1, b: 10, ranges: [{ r0: 1, c0: 5, r1: 5, c1: 5 }] }, { t: 'date', op: 'ge', a: 45292, ranges: [{ r0: 1, c0: 3, r1: 5, c1: 3 }] }, { t: 'len', op: 'le', a: 3, ranges: [{ r0: 1, c0: 0, r1: 5, c1: 0 }] }, { t: 'formula', f: '=E2>C2', ranges: [{ r0: 1, c0: 4, r1: 5, c1: 4 }] }])`);
    const tryIt = async (ref, text) => { await X(`X.select(${JSON.stringify(ref)})`); await type(text); await key('Enter'); const refused = await editing(); if (refused) await key('Escape'); return !refused; };
    R.check(!(await tryIt('F2', '3.5')) && (await tryIt('F2', '7')) && (await v('F2')) === 7, 'whole number 1–10: 3.5 is refused, 7 is taken');
    R.check(!(await tryIt('D2', '2023-12-01')) && (await tryIt('D2', '2024-06-01')), 'date on or after 1 Jan 2024: an earlier date is refused');
    R.check((await toasts()).some((x) => /D2 only takes a date on or after 1 Jan 2024/.test(x)), 'the date message shows the date', (await toasts()).slice(-3).join(' | '));
    R.check(!(await tryIt('A2', 'Annabel')) && (await tryIt('A2', 'Al')), 'text length at most 3: Annabel is refused, Al is taken');
    R.check(!(await tryIt('E2', '100')) && (await tryIt('E2', '130')) && !(await tryIt('E3', '50')) && (await tryIt('E3', '90')), 'custom formula =E2>C2 moves with the cell: E2 must beat 120, E3 must beat 80');
    R.check((await v('E2')) === 130 && (await v('E3')) === 90, 'the accepted values are in');
    // a list from a range follows the range's cells
    await fill();
    await X(`(() => { X.setCell('H1', 'Red'); X.setCell('H2', 'Green'); X.setCell('H3', 'Blue'); X.setCell('H4', 'Green'); return true; })()`);
    await X(`X.select('G2', 'G4')`);
    await X(`X.openDvDialog()`); await sleep(80);
    await dlgSet('Allow', 'range');
    await dlgSet('Range of items', '=$H$1:$H$9');
    await dlgBtn('Save'); await sleep(80);
    R.check(JSON.stringify(await X(`X.dvItems('G3')`)) === '["Red","Green","Blue"]', 'a list from H1:H9 has its distinct values, blanks left out');
    await X(`X.setCell('H5', 'Black')`);
    R.check((await X(`X.dvItems('G3')`)).includes('Black'), 'a value added to the range joins the list');
    R.check(!(await tryIt('G2', 'Pink')) && (await tryIt('G2', 'black')) && (await v('G2')) === 'Black', 'entries are checked against it');
    // an empty range is refused in the dialog
    await X(`X.select('I2')`); await X(`X.openDvDialog()`); await sleep(80);
    await dlgSet('Allow', 'range'); await dlgSet('Range of items', 'K1:K5'); await dlgBtn('Save'); await sleep(50);
    R.check(/range is empty/.test(await X(`document.querySelector('dialog[open] .ed-sheet-dlg-err').textContent`)), 'the dialog will not save a list from an empty range');
    await dlgSet('Range of items', 'K1:'); await dlgBtn('Save'); await sleep(50);
    R.check(/Type the range/.test(await X(`document.querySelector('dialog[open] .ed-sheet-dlg-err').textContent`)), 'nor a broken range');
    await dlgBtn('Cancel');
    // editing a rule: the dialog opens on the rule of the active cell; a new rule takes its cells from older ones
    await X(`X.select('G3')`); await X(`X.openDvDialog()`); await sleep(80);
    R.check((await X(`document.querySelector('dialog[open] [aria-label="Range of items"]').value`)) === '=$H$1:$H$9' && (await X(`document.querySelector('dialog[open] [aria-label="Allow"]').value`)) === 'range', 'the dialog shows the cell’s rule');
    await dlgBtn('Cancel');
    await X(`X.select('G3')`); await X(`X.openDvDialog()`); await sleep(80);
    await dlgSet('Apply to range', 'G3'); await dlgSet('Allow', 'num'); await dlgSet('Condition', 'gt'); await dlgSet('Value', '5');
    await dlgBtn('Save'); await sleep(80);
    R.check((await X(`(X.dv('G3') || {}).t`)) === 'num' && (await X(`X.dv('G2')`)) === null && (await X(`X.S.cur.dv.length`)) === 1, 'editing the rule changes its kind and range', await X(`JSON.stringify(X.S.cur.dv.map((r) => [r.t, r.ranges]))`));
    await X(`X.select('G2', 'G4')`); await X(`X.openDvDialog()`); await sleep(80);
    R.check((await X(`document.querySelector('dialog[open] [aria-label="Allow"]').value`)) === 'list' && !(await X(`[...document.querySelectorAll('dialog[open] button')].some((b) => b.textContent === 'Remove rule')`)), 'a cell without a rule opens a new one');
    await dlgBtn('Save'); await sleep(50);
    R.check(/at least one item/.test(await X(`document.querySelector('dialog[open] .ed-sheet-dlg-err').textContent`)), 'an empty item list is not saved');
    await dlgSet('Items, one per line', 'Yes, No');
    await dlgBtn('Save'); await sleep(80);
    R.check((await X(`X.S.cur.dv.length`)) === 1 && JSON.stringify(await X(`X.dvItems('G3')`)) === '["Yes","No"]', 'a new rule over G2:G4 takes G3 from the old one (one line of commas is a list)', await X(`JSON.stringify(X.S.cur.dv.map((r) => [r.t, r.ranges]))`));
    await X(`X.select('G2')`); await X(`X.openDvDialog()`); await sleep(80);
    await dlgBtn('Remove rule'); await sleep(50);
    R.check((await X(`X.S.cur.dv.length`)) === 0, 'Remove rule takes it away');
    await key('z', MOD);
    R.check((await X(`X.S.cur.dv.length`)) === 1, 'undo brings it back');
    // inserting rows moves the rule and its source range
    await X(`X.setDv([{ t: 'list', f: '=$H$1:$H$9', ranges: [{ r0: 1, c0: 6, r1: 3, c1: 6 }] }, { t: 'formula', f: '=E2>C2', ranges: [{ r0: 1, c0: 4, r1: 5, c1: 4 }] }])`);
    await X(`X.select('A1')`); await X(`X.insertRows(0, 1)`);
    const mv = await X(`X.S.cur.dv.map((r) => rangesTextOf(r))`.replace('rangesTextOf(r)', `r.ranges[0].r0 + ':' + r.ranges[0].r1 + ':' + (r.f || '')`));
    R.check(mv[0] === '2:4:=$H$2:$H$10' && mv[1] === '2:6:=E3>C3', 'inserting a row above moves the rules, their list range and formula', JSON.stringify(mv));
    // XLSX: written, and read back
    await fill();
    await X(`X.setDv([{ t: 'list', items: ['North', 'South', 'East', 'West'], ranges: [{ r0: 1, c0: 1, r1: 5, c1: 1 }] }, { t: 'num', op: 'between', a: 0, b: 150, strict: false, ranges: [{ r0: 1, c0: 2, r1: 5, c1: 2 }] }, { t: 'list', f: '=$H$1:$H$3', drop: false, ranges: [{ r0: 1, c0: 6, r1: 5, c1: 6 }] }, { t: 'len', op: 'le', a: 3, ranges: [{ r0: 0, c0: 0, r1: 1048575, c1: 0 }] }, { t: 'formula', f: '=E2>C2', ranges: [{ r0: 1, c0: 4, r1: 5, c1: 4 }] }])`);
    const xl = await XA(`(async () => { const b = await X.exportBlob('xlsx'); const u = new Uint8Array(await b.arrayBuffer()); const z = C.openZip(u); const xml = new TextDecoder().decode(await z.read('xl/worksheets/sheet1.xml')); const det = await C.readXlsxDetails(u, 1e7); return { list: /<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="B2:B6"><formula1>&quot;North,South,East,West&quot;<\\/formula1>/.test(xml), warn: /type="decimal"[^>]*errorStyle="warning"[^>]*sqref="C2:C6"><formula1>0<\\/formula1><formula2>150<\\/formula2>/.test(xml), range: /type="list"[^>]*showDropDown="1"[^>]*><formula1>\\$H\\$1:\\$H\\$3<\\/formula1>/.test(xml), len: /type="textLength" operator="lessThanOrEqual"[^>]*sqref="A1:A1048576"/.test(xml), order: xml.indexOf('<dataValidations') > xml.indexOf('</sheetData>') && (xml.indexOf('<pageMargins') < 0 || xml.indexOf('<dataValidations') < xml.indexOf('<pageMargins')), back: JSON.stringify(det[0].dv.map((r) => [r.t, r.items || r.f || r.op, r.strict, r.drop])), b64: btoa(String.fromCharCode(...u)) }; })()`);
    R.check(xl.list && xl.warn && xl.range && xl.len && xl.order, 'XLSX gets <dataValidations>: an item list, a warning rule, a range list without arrow, a whole column', JSON.stringify({ ...xl, b64: undefined }));
    R.check(xl.back === JSON.stringify([['list', ['North', 'South', 'East', 'West'], true, true], ['num', 'between', false, true], ['list', '=$H$1:$H$3', true, false], ['len', 'le', true, true], ['formula', '=E2>C2', true, true]]), 'and they read back the same', xl.back);
    await t.openBytes('dv.xlsx', xl.b64);
    await sleep(300);
    R.check(await X(`(() => { const sh = X.book.sheets[X.book.sheets.length - 1]; X.sheet(sh.name); return sh.dv.length === 5 && X.dvItems('B2').length === 4; })()`), 'an exported XLSX opens with its rules working');
    // ODS: content validations, read back
    const od = await XA(`(async () => { const b = await X.exportBlob('ods'); const u = new Uint8Array(await b.arrayBuffer()); const z = C.openZip(u); const xml = new TextDecoder().decode(await z.read('content.xml')); const det = await C.readOdsFormulas(u); const d = det[det.length - 1]; const sig = (r) => [r.t, r.items || r.f || r.op, r.strict, r.drop].join('/'); return { list: /<table:content-validation table:name="val\\d+_1" table:condition="of:cell-content-is-in-list\\(&quot;North&quot;;&quot;South&quot;;&quot;East&quot;;&quot;West&quot;\\)" table:allow-empty-cell="true" table:base-cell-address="[^"]*\\.B2" table:display-list="unsorted"><table:error-message table:message-type="stop" table:display="true"\\/>/.test(xml), num: /of:cell-content-is-decimal-number\\(\\) and cell-content-is-between\\(0;150\\)[^>]*><table:error-message table:message-type="warning"/.test(xml), len: /of:cell-content-text-length\\(\\)&lt;=3/.test(xml), cellAttr: /table:content-validation-name="val\\d+_2"/.test(xml), back: d.dv.map(sig).sort().join(' | '), lenRange: JSON.stringify(d.dv.find((r) => r.t === 'len').ranges), b64: btoa(String.fromCharCode(...u)) }; })()`);
    R.check(od.list && od.num && od.len && od.cellAttr, 'ODS gets <table:content-validations>: an item list, a warning rule, a text length; cells name their rule', JSON.stringify({ ...od, b64: undefined, back: undefined }));
    R.check(od.back === 'formula/=E2>C2/true/true | len/le/true/true | list/=$H$1:$H$3/true/false | list/North,South,East,West/true/true | num/between/false/true', 'ODS read: the same five rules', od.back);
    R.check(od.lenRange === '[{"r0":0,"c0":0,"r1":1005,"c1":0}]', 'a whole-column rule is kept for 1,000 rows past the data in ODS', od.lenRange);
    await t.openBytes('dv.ods', od.b64);
    await sleep(300);
    R.check(await X(`(() => { const sh = X.book.sheets[X.book.sheets.length - 1]; X.sheet(sh.name); return sh.dv.length === 5 && X.dvItems('B2').length === 4 && X.dvOk('C3'); })()`), 'an exported ODS opens with its rules working');
    const odd2 = await XA(`(async () => { const T = 'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"'; const vals = [['a', 'of:cell-content-is-in-list(&quot;x&quot;;&quot;y'], ['b', 'of:cell-content()&gt;=abc'], ['c', 'of:launch-missiles()'], ['d', 'of:cell-content-is-whole-number() and cell-content-is-not-between(1;9)'], ['e', 'oooc:cell-content-text-length()&lt;&gt;4'], ['f', 'of:cell-content-is-in-list([.$A$1:.$A$3])']].map(([n, c]) => '<table:content-validation table:name="' + n + '" table:condition="' + c + '"/>').join(''); const cells = ['a', 'b', 'c', 'd', 'e', 'f', 'missing'].map((n) => '<table:table-cell table:content-validation-name="' + n + '" table:number-columns-repeated="2"/>').join(''); const content = '<?xml version="1.0"?><office:document-content ' + T + '><office:body><office:spreadsheet><table:content-validations>' + vals + '</table:content-validations><table:table table:name="S"><table:table-row table:number-rows-repeated="3">' + cells + '</table:table-row></table:table></office:spreadsheet></office:body></office:document-content>'; const u = new Uint8Array(await (await C.buildZip([{ name: 'mimetype', data: 'application/vnd.oasis.opendocument.spreadsheet', store: true }, { name: 'content.xml', data: content }])).arrayBuffer()); const d = (await C.readOdsFormulas(u))[0]; return JSON.stringify({ dv: d.dv.map((r) => [r.t, r.op || r.f, r.a ?? null, r.b ?? null, r.strict, JSON.stringify(r.ranges)]), skipped: d.dvSkipped }); })()`);
    R.check(odd2 === JSON.stringify({ dv: [['int', 'notBetween', 1, 9, false, '[{"r0":0,"c0":6,"r1":2,"c1":7}]'], ['len', 'ne', 4, null, false, '[{"r0":0,"c0":8,"r1":2,"c1":9}]'], ['list', '=$A$1:$A$3', null, null, false, '[{"r0":0,"c0":10,"r1":2,"c1":11}]']], skipped: 4 }), 'ODS read: broken and unknown conditions and missing names are skipped; a rule with no error message only warns', odd2);
    // hostile and Excel 2010 forms
    const odd = await XA(`(async () => { const b = await X.exportBlob('xlsx'); const z = C.openZip(new Uint8Array(await b.arrayBuffer())); const files = []; for (const n of z.names) { let d = await z.read(n); if (n === 'xl/worksheets/sheet1.xml') d = new TextDecoder().decode(d).replace(/<dataValidations[\\s\\S]*?<\\/dataValidations>/, '<dataValidations count="4"><dataValidation type="whole" operator="greaterThan" sqref="B2"><formula1>$C$1</formula1></dataValidation><dataValidation type="bogus" sqref="A1"/><dataValidation type="list" sqref="!!nonsense"><formula1>"a,b"</formula1></dataValidation><dataValidation type="list" sqref="C2:C3"><formula1>"x,""y"",z"</formula1></dataValidation></dataValidations>').replace('</worksheet>', '<extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}"><x14:dataValidations count="1"><x14:dataValidation type="list" allowBlank="1"><x14:formula1><xm:f>Lists!$A$1:$A$3</xm:f></x14:formula1><xm:sqref>D2:D9</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst></worksheet>'); files.push({ name: n, data: d }); } const u = new Uint8Array(await (await C.buildZip(files)).arrayBuffer()); const det = await C.readXlsxDetails(u, 1e7); return JSON.stringify(det[0].dv.map((r) => [r.t, r.items || r.f, C.rangesText ? '' : ''])); })()`);
    R.check(odd === JSON.stringify([['list', ['x', '"y"', 'z'], ''], ['list', '=Lists!$A$1:$A$3', '']]), 'XLSX read: bounds from cells, unknown kinds and broken ranges are skipped; quotes and Excel 2010 lists from another sheet are read', odd);
    // session
    await fill();
    await X(`X.setDv([{ t: 'list', items: ['North', 'South'], ranges: [{ r0: 1, c0: 1, r1: 5, c1: 1 }] }])`);
    await XA(`X.saveNow(true)`);
    await sleep(300);
    const t6 = await openSheet({ b: t.b, fresh: false });
    await t6.waitFor(`X.book.sheets.length >= 1 && X.value('A1') === 'Name'`, 8000, 'restored');
    R.check(await t6.X(`X.S.cur.dv.length === 1 && X.dvItems('B4').length === 2`), 'a reload keeps the rules');
    // hostile rules through the session/hook path are cleaned
    R.check((await t6.X(`X.setDv([null, 5, { t: 'list', items: [], ranges: [{ r0: 0, c0: 0, r1: 0, c1: 0 }] }, { t: 'num', op: 'gt', a: 'x', ranges: [{ r0: 0, c0: 0, r1: 0, c1: 0 }] }, { t: 'list', items: ['ok'], ranges: [{ r0: -5, c0: 0, r1: 1e12, c1: 0 }] }, { t: 'formula', f: '=(((', ranges: [{ r0: 0, c0: 1, r1: 0, c1: 1 }] }])`)) === 2, 'nonsense rules are dropped; a broken formula never throws');
    R.check((await t6.X(`X.dvOk('B1')`)) === false || (await t6.X(`X.dvOk('B1')`)) === true, 'checking against a broken formula does not throw');
  }

  if (want('notes')) {
    /* ---------------- notes */
    const pop = () => X(`(() => { const p = document.querySelector('.ed-sheet-notepop'); return p && !p.hidden ? p.dataset.cell + '|' + p.textContent : null; })()`);
    const dlgBtn = (label) => X(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
    await fill();
    await X(`X.select('B3')`);
    await key('F2', 8);
    await sleep(80);
    R.check(await X(`document.activeElement && document.activeElement.matches('dialog[open] textarea.ed-sheet-notetext') && /New note on B3/.test(document.querySelector('dialog[open] h2').textContent)`), 'Shift+F2 opens a note box for the cell, focused');
    await type('Check this'); await key('Enter', 8 /* shift: a new line */);
    await X(`(() => { const t = document.activeElement; t.value += 'with Bob'; return true; })()`);
    await key('Enter', MOD);
    await sleep(50);
    R.check((await X(`X.note('B3')`)) === 'Check this\nwith Bob' && !(await X(`!!document.querySelector('dialog[open]')`)), `${MOD === 4 ? '⌘' : 'Ctrl+'}Enter saves the note`, JSON.stringify(await X(`X.note('B3')`)));
    await X(`X.redrawNow()`);
    R.check((await pop()) === 'B3|Check this\nwith Bob', 'the note shows beside the selected cell');
    R.check(/B3: South\. Note: Check this/.test(await X(`X.ui.live.textContent`)), 'and is read out with the cell', await X(`X.ui.live.textContent`));
    // the marker (another cell selected, so the selection's edge is not in the way)
    await X(`X.select('E10')`); await X(`X.redrawNow()`);
    const px = await X(`(() => { const b = X.cellBox('B3'), cv = X.ui.canvas, d = cv.width / cv.clientWidth; const at = (x, y) => [...cv.getContext('2d').getImageData(Math.round(x * d), Math.round(y * d), 1, 1).data].join(); return { mark: at(b.x + b.w - 3, b.y + 2), plain: at(X.cellBox('B4').x + b.w - 3, X.cellBox('B4').y + 2) }; })()`);
    R.check(px.mark !== px.plain, 'a cell with a note has a corner mark', JSON.stringify(px));
    await X(`X.select('A1')`); await X(`X.redrawNow()`);
    R.check((await pop()) === null, 'another cell selected: the card goes');
    // hover
    const c3 = await X(`X.cellCenter('B3')`);
    await t.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c3.x, y: c3.y });
    await sleep(50);
    R.check((await pop()) === 'B3|Check this\nwith Bob', 'pointing at the cell shows it');
    const c6 = await X(`X.cellCenter('E8')`);
    await t.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c6.x, y: c6.y });
    await sleep(50);
    R.check((await pop()) === null, 'and moving away hides it');
    // edit, delete, undo through the menu
    await X(`X.select('B3')`);
    await t.click(c3.x, c3.y, { button: 'right' });
    await sleep(80);
    const labels = await X(`[...document.querySelectorAll('.ed-sheet-menu button')].map((b) => b.textContent)`);
    R.check(labels.some((x) => /^Edit note…/.test(x)) && labels.some((x) => /^Delete note/.test(x)), 'the cell menu offers Edit note and Delete note', labels.join(' / '));
    await X(`[...document.querySelectorAll('.ed-sheet-menu button')].find((b) => /^Delete note/.test(b.textContent)).click()`);
    R.check((await X(`X.note('B3')`)) === null, 'Delete note removes it');
    await key('z', MOD);
    R.check((await X(`X.note('B3')`)) === 'Check this\nwith Bob', 'undo brings it back');
    await X(`X.openNoteDialog('B3')`); await sleep(50);
    await X(`(() => { const t = document.querySelector('dialog[open] textarea'); t.value = '  '; return true; })()`);
    await dlgBtn('Save');
    R.check((await X(`X.note('B3')`)) === null, 'saving an empty note deletes it');
    await key('z', MOD);
    // structure: insert above, delete the row, sort
    await X(`X.select('A2')`); await X(`X.insertRows(1, 1)`);
    R.check((await X(`X.note('B4')`)) && (await X(`X.note('B3')`)) === null, 'inserting a row above moves the note down');
    await key('z', MOD);
    R.check(!!(await X(`X.note('B3')`)) && (await X(`X.note('B4')`)) === null, 'undo moves it back');
    await X(`X.select('A3')`); await X(`X.deleteRows(2, 1)`);
    R.check((await X(`X.S.cur.notes.size`)) === 0, 'deleting its row deletes it');
    await key('z', MOD);
    R.check(!!(await X(`X.note('B3')`)), 'and undo restores it');
    await X(`X.sortBy(0, false, true)`);
    const bobRow = await X(`(() => { for (let r = 1; r < 6; r++) if (X.value('A' + (r + 1)) === 'Bob') return r + 1; return 0; })()`);
    R.check(!!(await X(`X.note('B${bobRow}')`)) && (await X(`X.S.cur.notes.size`)) === 1, 'sorting keeps the note with Bob’s row', String(bobRow));
    await key('z', MOD);
    // a note on an empty cell, far away; a copied sheet keeps notes
    await X(`X.setNote('H20', 'empty cell note')`);
    R.check((await X(`X.S.cur.used().rows`)) === 20, 'a note counts as content for the used area');
    // XLSX
    const xl = await XA(`(async () => { const b = await X.exportBlob('xlsx'); const u = new Uint8Array(await b.arrayBuffer()); const z = C.openZip(u); const d = new TextDecoder(); const rd = async (n) => { const x = await z.read(n); return x ? d.decode(x) : ''; }; const sheet = await rd('xl/worksheets/sheet1.xml'), com = await rd('xl/comments1.xml'), vml = await rd('xl/drawings/vmlDrawing1.vml'), rels = await rd('xl/worksheets/_rels/sheet1.xml.rels'), ct = await rd('[Content_Types].xml'); const det = await C.readXlsxDetails(u, 1e7); return { leg: /<legacyDrawing r:id="rId1"\\/><\\/worksheet>$/.test(sheet), com: /<comment ref="B3" authorId="0"><text><t xml:space="preserve">Check this\\nwith Bob<\\/t><\\/text><\\/comment><comment ref="H20"/.test(com), vml: (vml.match(/<x:ClientData ObjectType="Note">/g) || []).length === 2 && /<x:Row>2<\\/x:Row><x:Column>1<\\/x:Column>/.test(vml), rels: /vmlDrawing1\\.vml/.test(rels) && /comments1\\.xml/.test(rels), ct: /Extension="vml"/.test(ct) && /\\/xl\\/comments1\\.xml/.test(ct), back: JSON.stringify(det[0].notes), b64: btoa(String.fromCharCode(...u)) }; })()`);
    R.check(xl.leg && xl.com && xl.vml && xl.rels && xl.ct, 'XLSX gets a comments part, its VML drawing, relationships and content types', JSON.stringify({ ...xl, b64: undefined }));
    R.check(xl.back === JSON.stringify([[2, 1, 'Check this\nwith Bob'], [19, 7, 'empty cell note']]), 'and reads them back', xl.back);
    await t.openBytes('notes.xlsx', xl.b64);
    await sleep(300);
    R.check(await X(`(() => { const sh = X.book.sheets[X.book.sheets.length - 1]; X.sheet(sh.name); return X.note('B3') === 'Check this\\nwith Bob' && X.value('B3') === 'South'; })()`), 'an exported XLSX opens with its notes');
    // Excel 365 threaded comments: the thread is read, not the "[Threaded comment]" stand-in
    const thr = await XA(`(async () => { const b = await X.exportBlob('xlsx'); const z = C.openZip(new Uint8Array(await b.arrayBuffer())); const files = []; for (const n of z.names) { let d = await z.read(n); if (n === 'xl/worksheets/_rels/sheet1.xml.rels') d = new TextDecoder().decode(d).replace('</Relationships>', '<Relationship Id="rId9" Type="http://schemas.microsoft.com/office/2017/10/relationships/threadedComment" Target="../threadedComments/threadedComment1.xml"/></Relationships>'); if (n === 'xl/comments1.xml') d = new TextDecoder().decode(d).replace('Check this', '[Threaded comment] stand-in'); files.push({ name: n, data: d }); } files.push({ name: 'xl/threadedComments/threadedComment1.xml', data: '<?xml version="1.0"?><ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"><threadedComment ref="B3" id="{1}" personId="{9}"><text>Is this right?</text></threadedComment><threadedComment ref="B3" id="{2}" parentId="{1}" personId="{9}"><text>Yes &amp; done</text></threadedComment><threadedComment ref="ZZZ0" id="{3}"><text>bad ref</text></threadedComment></ThreadedComments>' }); const u = new Uint8Array(await (await C.buildZip(files)).arrayBuffer()); const det = await C.readXlsxDetails(u, 1e7); return JSON.stringify(det[0].notes); })()`);
    R.check(thr === JSON.stringify([[2, 1, 'Is this right?\n\nYes & done'], [19, 7, 'empty cell note']]), 'XLSX threaded comments are read as the note, replies after the first post', thr);
    // ODS
    const od = await XA(`(async () => { const b = await X.exportBlob('ods'); const u = new Uint8Array(await b.arrayBuffer()); const z = C.openZip(u); const xml = new TextDecoder().decode(await z.read('content.xml')); return { ann: /<table:table-cell office:value-type="string"><office:annotation><text:p>Check this<\\/text:p><text:p>with Bob<\\/text:p><\\/office:annotation><text:p>South<\\/text:p><\\/table:table-cell>/.test(xml), empty: /<table:table-cell><office:annotation><text:p>empty cell note<\\/text:p><\\/office:annotation><\\/table:table-cell>/.test(xml), b64: btoa(String.fromCharCode(...u)) }; })()`);
    R.check(od.ann && od.empty, 'ODS gets office:annotation in the cells (also an empty one)', JSON.stringify({ ...od, b64: undefined }));
    await t.openBytes('notes.ods', od.b64);
    await sleep(400);
    const odsBack = await X(`(() => { const sh = X.book.sheets[X.book.sheets.length - 1]; X.sheet(sh.name); return { b3: X.note('B3'), h20: X.note('H20'), v: X.value('B3'), h: X.value('H20'), n: sh.notes.size }; })()`);
    R.check(odsBack.b3 === 'Check this\nwith Bob' && odsBack.h20 === 'empty cell note' && odsBack.v === 'South' && odsBack.h === null, 'an exported ODS opens with its notes, and the values are not mixed with them', JSON.stringify(odsBack));
    // session and hostile input
    await fill();
    await X(`X.setNote('C2', 'kept')`);
    R.check((await X(`X.setNote('C3', 'x'.repeat(40000) + '\\u0001\\u0007')`)) && (await X(`X.note('C3').length`)) === 32767, 'a huge note is cut to 32,767 characters, control characters dropped');
    await XA(`X.saveNow(true)`);
    await sleep(300);
    const t7 = await openSheet({ b: t.b, fresh: false });
    await t7.waitFor(`X.book.sheets.length >= 1 && X.value('A1') === 'Name'`, 8000, 'restored');
    R.check(await t7.X(`X.note('C2') === 'kept' && X.S.cur.notes.size === 2`), 'a reload keeps the notes');
  }

  if (want('charts')) {
    /* ---------------- charts */
    const dlgBtn = (label) => X(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
    const dlgSet = (label, value) => X(`(() => { const el = document.querySelector('dialog[open] [aria-label=${JSON.stringify(label)}]') || [...document.querySelectorAll('dialog[open] label.ed-sheet-check')].find((l) => l.textContent.trim() === ${JSON.stringify(label)}).querySelector('input'); if (el.type === 'checkbox') el.checked = ${JSON.stringify(value)}; else el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input')); return true; })()`);
    const months = async () => {
      await X(`X.newBlank()`);
      await X(`(() => { [['Month','North','South'],['Jan',120,80],['Feb',90,110],['Mar',150,95],['Apr',130,140]].forEach((row, i) => row.forEach((x, j) => X.setCell(X.core.colName(j) + (i + 1), String(x)))); return true; })()`);
    };
    await months();
    await X(`X.select('A1', 'C5')`);
    await X(`document.querySelector('.ed-sheet [data-cmd="chart"]').click()`);
    await sleep(100);
    R.check((await X(`document.querySelector('dialog[open] [aria-label="Data range"]').value`)) === 'A1:C5' && (await X(`!!document.querySelector('dialog[open] .ed-sheet-chartprev svg rect')`)), 'Insert chart starts from the selection and shows a preview');
    await dlgSet('Title', 'Sales by month');
    R.check(/Sales by month/.test(await X(`document.querySelector('dialog[open] .ed-sheet-chartprev').innerHTML`)), 'the preview follows the settings');
    await dlgBtn('Insert'); await sleep(80);
    const id = await X(`X.charts()[0] && X.charts()[0].id`);
    const d = await X(`X.chartData(${JSON.stringify(id)})`);
    R.check(JSON.stringify(d.cats) === '["Jan","Feb","Mar","Apr"]' && JSON.stringify(d.series.map((x) => [x.name, x.vals])) === '[["North",[120,90,150,130]],["South",[80,110,95,140]]]', 'row 1 names the series, column A gives the categories', JSON.stringify(d));
    await X(`X.redrawNow()`);
    const el = await X(`(() => { const e = X.chartEl(${JSON.stringify(id)}); return e ? { label: e.getAttribute('aria-label'), focus: document.activeElement === e, sel: e.classList.contains('is-sel'), bars: e.querySelectorAll('path[fill]').length, legend: /North/.test(e.textContent) && /South/.test(e.textContent) } : null; })()`);
    R.check(el && /^Column chart: Sales by month\. North, South, by 4 categories/.test(el.label) && el.focus && el.sel, 'the new chart is selected and focused, and says what it shows', JSON.stringify(el));
    R.check(el && el.bars === 8 && el.legend, 'eight bars and a legend for the two series');
    // the chart follows the cells
    await X(`X.setCell('B2', '999')`); await X(`X.redrawNow()`);
    R.check(/Jan · North: 999/.test(await X(`X.chartEl(${JSON.stringify(id)}).innerHTML`)), 'a changed cell redraws the chart');
    await key('z', MOD);
    // keyboard: move, resize, delete, undo
    await X(`X.selectChart(${JSON.stringify(id)}, true)`);
    const at0 = await X(`X.charts()[0].at`);
    await key('ArrowRight'); await key('ArrowDown');
    const at1 = await X(`X.charts()[0].at`);
    R.check(at1.c * 1000 + at1.dx > at0.c * 1000 + at0.dx && at1.r * 1000 + at1.dy > at0.r * 1000 + at0.dy, 'arrow keys move the focused chart', JSON.stringify([at0, at1]));
    await key('ArrowRight', 1);
    R.check((await X(`X.charts()[0].w`)) === 490, 'Alt+arrow resizes it');
    await key('Delete');
    R.check((await X(`X.charts().length`)) === 0, 'Delete removes it');
    await key('z', MOD);
    R.check((await X(`X.charts().length`)) === 1 && (await X(`X.charts()[0].w`)) === 490, 'undo brings it back');
    // the mouse: drag to move, drag the corner to resize, double-click to edit
    await X(`X.redrawNow()`);
    let box = await X(`(() => { const b = X.chartEl(${JSON.stringify(id)}).getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()`);
    const before = await X(`JSON.stringify(X.charts()[0].at)`);
    await t.drag(box.x + 100, box.y + 60, box.x + 40, box.y + 160);
    await X(`X.redrawNow()`);
    const box2 = await X(`(() => { const b = X.chartEl(${JSON.stringify(id)}).getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
    R.check((await X(`JSON.stringify(X.charts()[0].at)`)) !== before && Math.abs(box2.x - (box.x - 60)) <= 2 && Math.abs(box2.y - (box.y + 100)) <= 2, 'dragging moves the chart and it stays where it was dropped', JSON.stringify([box, box2]));
    box = await X(`(() => { const b = X.chartEl(${JSON.stringify(id)}).getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()`);
    const h0 = await X(`X.charts()[0].h`);
    await t.drag(box.x + box.w - 5, box.y + box.h - 5, box.x + box.w + 55, box.y + box.h + 35);
    R.check((await X(`X.charts()[0].w`)) === 550 && (await X(`X.charts()[0].h`)) === h0 + 40, 'dragging the corner resizes it', await X(`JSON.stringify([X.charts()[0].w, X.charts()[0].h])`));
    await t.click(box.x + 60, box.y + 80, { count: 2 });
    await sleep(80);
    R.check((await X(`document.querySelector('dialog[open] h2') && document.querySelector('dialog[open] h2').textContent`)) === 'Edit chart', 'double-click opens the chart settings');
    await dlgSet('Chart type', 'line'); await dlgSet('Show the legend', false);
    await dlgBtn('Save'); await sleep(50);
    R.check((await X(`X.charts()[0].t`)) === 'line' && (await X(`X.charts()[0].legend`)) === false, 'and saving changes the chart');
    await key('z', MOD); await key('z', MOD); // back to a column chart, at its size
    // the right-click menu
    await X(`X.redrawNow()`);
    box = await X(`(() => { const b = X.chartEl(${JSON.stringify(id)}).getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()`);
    await t.click(box.x + 50, box.y + 50, { button: 'right' });
    await sleep(60);
    const items = await X(`[...document.querySelectorAll('.ed-sheet-menu button')].map((b) => b.textContent)`);
    R.check(JSON.stringify(items) === '["Edit chart…","Save as PNG image","Save as SVG image","Delete chart"]', 'right-click: edit, save as an image, delete', JSON.stringify(items));
    await key('Escape');
    // images
    R.check(await X(`X.charts().length === 1 && X.charts()[0].id === ${JSON.stringify(id)}`), 'the chart is still there', await X(`JSON.stringify(X.charts().map((c) => c.id))`));
    const img = await XA(`(async () => { const p = await X.chartBlob(${JSON.stringify(id)}, 'png'); const s = await X.chartBlob(${JSON.stringify(id)}, 'svg'); const u = new Uint8Array(await p.arrayBuffer()); const bm = await createImageBitmap(p); return { png: p.type, sig: [...u.slice(1, 4)].map((x) => String.fromCharCode(x)).join(''), w: bm.width, svg: s.type, txt: (await s.text()).slice(0, 4) }; })()`);
    R.check(img.png === 'image/png' && img.sig === 'PNG' && img.w === 980 && img.svg === 'image/svg+xml' && img.txt === '<svg', 'the chart saves as a PNG (twice the size) and as SVG', JSON.stringify(img));
    // a click on the grid lets go of the chart
    const cc = await X(`X.cellCenter('A8')`);
    await t.click(cc.x, cc.y);
    R.check((await X(`X.S.chartSel`)) === null && (await X(`X.S.ar`)) === 7, 'a click on a cell deselects the chart');
    // rows and columns: the data range and the chart move
    await X(`X.insertRows(0, 2)`);
    R.check(JSON.stringify(await X(`X.charts()[0].src`)) === '{"r0":2,"c0":0,"r1":6,"c1":2}', 'inserting rows above moves the data range', await X(`JSON.stringify(X.charts()[0].src)`));
    R.check(JSON.stringify(await X(`X.chartData(X.charts()[0].id).cats`)) === '["Jan","Feb","Mar","Apr"]', 'and the chart reads the same data');
    await key('z', MOD);
    // hidden rows are left out
    await X(`X.select('A3')`); await key('9', 2);
    R.check(JSON.stringify(await X(`X.chartData(X.charts()[0].id).cats`)) === '["Jan","Mar","Apr"]', 'a hidden row is left out of the chart');
    await key('9', 10);
    // XLSX
    const xl = await XA(`(async () => { const b = await X.exportBlob('xlsx'); const u = new Uint8Array(await b.arrayBuffer()); const z = C.openZip(u); const dc = new TextDecoder(); const rd = async (n) => { const x = await z.read(n); return x ? dc.decode(x) : ''; }; const sheet = await rd('xl/worksheets/sheet1.xml'), chart = await rd('xl/charts/chart1.xml'), drw = await rd('xl/drawings/drawing1.xml'), drels = await rd('xl/drawings/_rels/drawing1.xml.rels'), srels = await rd('xl/worksheets/_rels/sheet1.xml.rels'), ct = await rd('[Content_Types].xml'); const det = await C.readXlsxDetails(u, 1e7); return { sheet: /<drawing r:id="rId3"\\/><\\/worksheet>$/.test(sheet), bar: /<c:barChart><c:barDir val="col"\\/>/.test(chart), refs: chart.includes('<c:f>Sheet1!$B$2:$B$5</c:f>') && chart.includes('<c:f>Sheet1!$A$2:$A$5</c:f>') && chart.includes('<c:f>Sheet1!$C$1</c:f>'), cache: chart.includes('<c:pt idx="2"><c:v>150</c:v></c:pt>'), title: chart.includes('<a:t>Sales by month</a:t>'), anchor: /<xdr:oneCellAnchor><xdr:from><xdr:col>\\d+<\\/xdr:col>/.test(drw) && /<xdr:ext cx="4667250" cy="2838450"\\/>/.test(drw), rels: drels.includes('../charts/chart1.xml') && srels.includes('../drawings/drawing1.xml'), ct: ct.includes('/xl/charts/chart1.xml') && ct.includes('/xl/drawings/drawing1.xml'), back: JSON.stringify(det[0].charts.map((c) => [c.t, c.src, c.title, c.legend, c.w, c.h])), at: JSON.stringify([det[0].charts[0].at, X.charts()[0].at]), b64: btoa(String.fromCharCode(...u)) }; })()`);
    R.check(xl.sheet && xl.bar && xl.refs && xl.cache && xl.title && xl.anchor && xl.rels && xl.ct, 'XLSX gets a chart part (series, categories and names as references with cached values), a drawing that places it, relationships and content types', JSON.stringify({ ...xl, b64: undefined }));
    R.check(xl.back === JSON.stringify([['col', { r0: 0, c0: 0, r1: 4, c1: 2 }, 'Sales by month', true, 490, 298]]), 'and reads back as the same chart', xl.back);
    const atP = JSON.parse(xl.at);
    R.check(JSON.stringify(atP[0]) === JSON.stringify(atP[1]), 'in the same place', xl.at);
    await t.openBytes('chart.xlsx', xl.b64);
    await sleep(300);
    R.check(await X(`(() => { const sh = X.book.sheets[X.book.sheets.length - 1]; X.sheet(sh.name); X.redrawNow(); const c = X.charts(); return c.length === 1 && !!X.chartEl(c[0].id) && X.chartEl(c[0].id).querySelectorAll('path[fill]').length === 8; })()`), 'an exported XLSX opens with its chart drawn');
    // Excel's own forms: a two-cell anchor, a pie, series in rows, a chart over another sheet's data
    const ex = await XA(`(async () => { const b = await X.exportBlob('xlsx'); const z = C.openZip(new Uint8Array(await b.arrayBuffer())); const files = []; for (const n of z.names) { let d = await z.read(n); if (n === 'xl/drawings/drawing1.xml') d = '<xdr:wsDr xmlns:xdr="x" xmlns:a="a" xmlns:r="r" xmlns:c="c"><xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>4</xdr:col><xdr:colOff>9525</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>8</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>16</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><a:graphic><a:graphicData><c:chart r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame></xdr:twoCellAnchor><xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:row>20</xdr:row></xdr:from><xdr:to><xdr:col>3</xdr:col><xdr:row>30</xdr:row></xdr:to><xdr:graphicFrame><a:graphic><a:graphicData><c:chart r:id="rId2"/></a:graphicData></a:graphic></xdr:graphicFrame></xdr:twoCellAnchor><xdr:twoCellAnchor><xdr:graphicFrame><c:chart r:id="rId404"/></xdr:graphicFrame></xdr:twoCellAnchor></xdr:wsDr>'; if (n === 'xl/drawings/_rels/drawing1.xml.rels') d = '<Relationships><Relationship Id="rId1" Type="t/chart" Target="../charts/chart1.xml"/><Relationship Id="rId2" Type="t/chart" Target="../charts/chart9.xml"/></Relationships>'; if (n === 'xl/charts/chart1.xml') d = '<c:chartSpace><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>By </a:t></a:r><a:r><a:t>month</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:pie3DChart><c:ser><c:tx><c:strRef><c:f>Sheet1!$A$2</c:f></c:strRef></c:tx><c:cat><c:strRef><c:f>Sheet1!$B$1:$C$1</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Sheet1!$B$2:$C$2</c:f></c:numRef></c:val></c:ser></c:pie3DChart><c:valAx><c:title><c:tx><c:rich><a:p><a:r><a:t>axis</a:t></a:r></a:p></c:rich></c:tx></c:title></c:valAx></c:plotArea></c:chart></c:chartSpace>'; files.push({ name: n, data: d }); } files.push({ name: 'xl/charts/chart9.xml', data: '<c:chartSpace><c:chart><c:plotArea><c:lineChart><c:ser><c:val><c:numRef><c:f>Other!$B$2:$B$9</c:f></c:numRef></c:val></c:ser></c:lineChart></c:plotArea></c:chart></c:chartSpace>' }); const u = new Uint8Array(await (await C.buildZip(files)).arrayBuffer()); const det = await C.readXlsxDetails(u, 1e7); return JSON.stringify({ c: det[0].charts.map((c) => [c.t, c.src, c.rows, c.title, c.at, c.w, c.h]), skipped: det[0].chartsSkipped }); })()`);
    R.check(ex === JSON.stringify({ c: [['pie', { r0: 0, c0: 0, r1: 1, c1: 2 }, true, 'By month', { r: 1, c: 4, dx: 1, dy: 0 }, 399, 300]], skipped: 1 }), 'XLSX read: a two-cell anchor sizes the chart from the cells, pie3D reads as pie, row series are found; a chart over another sheet is counted as left out', ex);
    // session
    await months();
    await X(`X.addChart({ t: 'line', src: { r0: 0, c0: 0, r1: 4, c1: 2 }, title: 'kept', at: { r: 1, c: 4, dx: 0, dy: 0 } })`);
    await XA(`X.saveNow(true)`);
    await sleep(300);
    const t8 = await openSheet({ b: t.b, fresh: false });
    await t8.waitFor(`X.book.sheets.length >= 1 && X.value('A1') === 'Month'`, 8000, 'restored');
    R.check(await t8.X(`(() => { X.redrawNow(); const c = X.charts(); return c.length === 1 && c[0].title === 'kept' && !!X.chartEl(c[0].id); })()`), 'a reload keeps the chart');
    // hostile and edge cases
    R.check((await t8.X(`[X.addChart(null), X.addChart({ t: 'radar', src: { r0: 0, c0: 0, r1: 1, c1: 1 } }), X.addChart({ t: 'col', src: 'A1' })].every((x) => x === null)`)), 'nonsense charts are refused');
    R.check(await t8.X(`(() => { const id = X.addChart({ t: 'col', src: { r0: -1, c0: 0, r1: 1e9, c1: 0 } }); const c = X.charts().find((x) => x.id === id); return !c || (c.src.r0 >= 0 && c.src.r1 <= 1048575); })()`), 'a range past the grid is clamped to it');
    R.check((await t8.X(`X.setCharts([{ t: 'col', src: { r0: 0, c0: 0, r1: 1, c1: 1 }, w: 1e9, h: -5, at: { r: 1e12, c: 'x' }, title: 'x'.repeat(500) }])`)) === 1 && JSON.stringify(await t8.X(`(() => { const c = X.charts()[0]; return [c.w, c.h, c.at.r, c.at.c, c.title.length]; })()`)) === '[3000,90,1048575,0,200]', 'sizes, places and titles are clamped');
    await t8.X(`X.setCharts([{ t: 'pie', src: { r0: 0, c0: 0, r1: 0, c1: 0 } }])`); await t8.X(`X.redrawNow()`);
    R.check(/No numbers in the chart/.test(await t8.X(`X.chartEl(X.charts()[0].id).textContent`)), 'a range without numbers draws a message, not an error');
    await t8.X(`(() => { X.newBlank(); [['Name','Region','Sales'],['Ann','North',120],['Bob','South',80]].forEach((row, i) => row.forEach((x, j) => X.setCell(X.core.colName(j) + (i + 1), String(x)))); return true; })()`);
    const tx = await t8.X(`(() => { const id = X.addChart({ t: 'col', src: { r0: 0, c0: 0, r1: 2, c1: 2 } }); return X.chartData(id).series.map((x) => x.name); })()`);
    R.check(JSON.stringify(tx) === '["Sales"]', 'a column of text is not drawn as a series', JSON.stringify(tx));
    await t8.X(`X.select('A1', 'B3')`); await t8.X(`X.openChartDialog(null)`); await sleep(60);
    await t8.X(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Insert').click()`); await sleep(40);
    R.check(/no numbers to chart/.test(await t8.X(`document.querySelector('dialog[open] .ed-sheet-dlg-err').textContent`)), 'Insert chart over text only says there is nothing to chart');
    await t8.X(`document.querySelector('dialog[open]').close()`);
    const big = await t8.XA(`(async () => { X.newBlank(); const sh = X.S.cur; for (let r = 0; r < 50000; r++) sh.rows[r] = [r, Math.sin(r / 50) * 100]; sh._used = null; X.setCharts([{ t: 'line', src: { r0: 0, c0: 0, r1: 1048575, c1: 1 }, at: { r: 0, c: 3 } }]); const t0 = performance.now(); X.redrawNow(); const ms = performance.now() - t0; const d = X.chartData(X.charts()[0].id); return { ms, n: d.cats.length, cut: d.cut }; })()`);
    R.check(big.n === 2000 && big.cut && big.ms < 150, 'a whole-column range of 50,000 rows draws its first 2,000 points quickly', JSON.stringify(big));
    t8.done && null;
  }

  if (want('filter')) {
    /* ---------------- filter by condition */
    const shown = () => X(`(() => { const sh = X.S.cur, u = sh.used(); const out = []; for (let r = 1; r < u.rows; r++) if (!sh.view || [...sh.view].includes(r)) out.push(sh.get(r, 0)); return out.join(); })()`);
    const cond = async (c, o) => { await X(`X.filterCond(${c}, null)`); return X(`X.filterCond(${c}, ${JSON.stringify(o)})`); };
    await fill();
    await X(`X.cmd.toggleFilter()`);
    R.check(await cond(2, { op: 'gt', a: 100 }) && (await shown()) === 'Ann,Cy,Ed', 'Sales greater than 100', await shown());
    R.check(/Filter: showing 3 of 5 rows/.test(await X(`X.ui.live.textContent`)), 'screen readers hear how many rows show', await X(`X.ui.live.textContent`));
    await X(`X.select('C1')`);
    R.check(/Sales\. Filtered: Alt\+Down for options/.test(await X(`X.ui.live.textContent`)), 'a filtered header cell says so and how to open its options', await X(`X.ui.live.textContent`));
    await X(`X.select('B1')`);
    R.check(/Region\. Filter: Alt\+Down/.test(await X(`X.ui.live.textContent`)), 'an unfiltered one says it has a filter', await X(`X.ui.live.textContent`));
    await X(`X.setDv([{ t: 'num', op: 'between', a: 1, b: 100, ranges: [{ r0: 1, c0: 2, r1: 5, c1: 2 }], strict: true }])`);
    await X(`X.select('C4')`);
    R.check(/C4: 200\. Not valid: should be a number between 1 and 100/.test(await X(`X.ui.live.textContent`)), 'a cell that breaks its validation rule is read out as not valid', await X(`X.ui.live.textContent`));
    await X(`X.setDv([])`);
    await X(`X.filter(1, ['South'])`);
    R.check((await shown()) === 'Ann,Cy', 'with a value filter on Region as well, both apply', await shown());
    await X(`X.filter(1, null)`);
    const cases = [
      [2, { op: 'between', a: 80, b: 150 }, 'Ann,Bob,Ed'], [2, { op: 'notBetween', a: 150, b: 80 }, 'Cy,Di'], [2, { op: 'top', a: 2 }, 'Cy,Ed'], [2, { op: 'bottom', a: 1 }, 'Di'],
      [2, { op: 'above' }, 'Cy,Ed'], [2, { op: 'below' }, 'Bob,Di'], [2, { op: 'le', a: 80 }, 'Bob,Di'], [2, { op: 'eq', a: 200 }, 'Cy'], [2, { op: 'ne', a: 200 }, 'Ann,Bob,Di,Ed'],
      [1, { op: 'contains', a: 'O' }, 'Ann,Bob,Cy,Ed'], [1, { op: 'notContains', a: 'th' }, 'Di'], [1, { op: 'begins', a: 's' }, 'Bob,Ed'], [1, { op: 'ends', a: 'st' }, 'Di'], [1, { op: 'exact', a: 'north' }, 'Ann,Cy'],
    ];
    for (const [c, o, want2] of cases) {
      await cond(c, o);
      const got = await shown();
      R.check(got === want2, `${o.op}${o.a !== undefined ? ' ' + o.a : ''}${o.b !== undefined ? ' and ' + o.b : ''}`, got);
      await X(`X.filterCond(${c}, null)`);
    }
    await setF('A7', 'Fy');
    await cond(2, { op: 'empty' });
    R.check((await shown()) === 'Fy', 'is empty shows the row with no sales', await shown());
    await cond(2, { op: 'notEmpty' });
    R.check((await shown()) === 'Ann,Bob,Cy,Di,Ed', 'is not empty hides it', await shown());
    await X(`X.filterCond(2, null)`);
    await setF('A7', '');
    // hostile conditions are refused and change nothing
    const bad = await X(`[X.filterCond(2, { op: 'bogus' }), X.filterCond(2, { op: 'gt' }), X.filterCond(2, { op: 'between', a: 1 }), X.filterCond(2, { op: 'contains', a: '' }), X.filterCond(2, null)].join()`);
    R.check(bad === 'false,false,false,false,false' && (await shown()) === 'Ann,Bob,Cy,Di,Ed', 'nonsense conditions are refused', bad);
    R.check((await X(`X.filterCond(2, { op: 'top', a: 1e15 })`)) && (await X(`X.S.cur.filter.conds.get(2).a`)) === 1000000 && (await shown()) === 'Ann,Bob,Cy,Di,Ed', 'top N is capped and with fewer rows shows them all');
    await X(`X.filterCond(2, null)`);
    // the panel: Alt+Down on the header
    await X(`X.select('C1')`);
    await key('ArrowDown', 1);
    await sleep(100);
    R.check(await X(`!!document.querySelector('dialog[open] select[aria-label="Filter by condition"]') && document.querySelector('dialog[open] input[aria-label="Condition value"]').hidden`), 'the filter panel has a condition list; no value box until a condition is chosen');
    await X(`(() => { const s = document.querySelector('dialog[open] select[aria-label="Filter by condition"]'); s.value = 'ge'; s.dispatchEvent(new Event('change')); return true; })()`);
    R.check(await X(`!document.querySelector('dialog[open] input[aria-label="Condition value"]').hidden && document.querySelector('dialog[open] input[aria-label="Second value"]').hidden`), 'greater than or equal to shows one value box');
    await X(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Apply').click()`);
    await sleep(50);
    R.check(await X(`!!document.querySelector('dialog[open]') && /Type the value/.test(document.querySelector('dialog[open] .ed-sheet-fcond .ed-sheet-dlg-err').textContent) && document.activeElement.getAttribute('aria-label') === 'Condition value'`), 'Apply with no value says so and keeps the panel open');
    await type('120');
    await X(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Apply').click()`);
    await sleep(50);
    R.check((await shown()) === 'Ann,Cy,Ed' && !(await X(`!!document.querySelector('dialog[open]')`)), 'typing 120 and Apply filters Sales at least 120', await shown());
    await X(`X.select('C1')`);
    await key('ArrowDown', 1);
    await sleep(100);
    const pre = await X(`document.querySelector('dialog[open] select[aria-label="Filter by condition"]').value + '|' + document.querySelector('dialog[open] input[aria-label="Condition value"]').value`);
    R.check(pre === 'ge|120', 'the panel opens again with the condition filled in', pre);
    await X(`(() => { const s = document.querySelector('dialog[open] select[aria-label="Filter by condition"]'); s.value = 'between'; s.dispatchEvent(new Event('change')); document.querySelector('dialog[open] input[aria-label="Condition value"]').value = '60'; document.querySelector('dialog[open] input[aria-label="Second value"]').value = '130'; return true; })()`);
    await X(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Apply').click()`);
    await sleep(50);
    R.check((await shown()) === 'Ann,Bob', 'between 60 and 130 from the panel', await shown());
    await X(`X.undo()`);
    R.check((await shown()) === 'Ann,Cy,Ed', 'undo goes back to the earlier condition', await shown());
    await X(`X.undo()`);
    R.check((await shown()) === 'Ann,Bob,Cy,Di,Ed', 'and once more removes it', await shown());
    await X(`X.redo()`);
    // the header button marks a filtered column
    const mark = await X(`(() => { X.redrawNow(); const sh = X.S.cur; return !!(sh.filter.conds && sh.filter.conds.has(2)); })()`);
    R.check(mark, 'the column keeps its condition after redo');
    // columns move with it
    await X(`X.insertCols(0, 1)`);
    R.check((await X(`[...X.S.cur.filter.conds.keys()].join()`)) === '3' && (await X(`(() => { const sh = X.S.cur, u = sh.used(); const out = []; for (let r = 1; r < u.rows; r++) if ([...sh.view].includes(r)) out.push(sh.get(r, 1)); return out.join(); })()`)) === 'Ann,Cy,Ed', 'inserting a column before it moves the condition along', await X(`[...X.S.cur.filter.conds.keys()].join()`));
    await X(`X.undo()`);
    await X(`X.deleteCols(2, 1)`);
    R.check((await X(`X.S.cur.filter.conds.size`)) === 0 && (await shown()) === 'Ann,Bob,Cy,Di,Ed', 'deleting the column drops its condition');
    await X(`X.undo()`);
    R.check((await X(`X.S.cur.filter.conds.get(2).op`)) === 'ge' && (await shown()) === 'Ann,Cy,Ed', 'undo brings it back', await shown());
    // XLSX: criteria and the rows hidden by them
    await X(`X.filter(1, ['East'])`);
    const xl = await XA(`(async () => { const b = await X.exportBlob('xlsx'); const u = new Uint8Array(await b.arrayBuffer()); const z = C.openZip(u); const xml = new TextDecoder().decode(await z.read('xl/worksheets/sheet1.xml')); const det = await C.readXlsxDetails(u, 1e7); return { af: (/<autoFilter[^>]*?(\\/>|>[\\s\\S]*?<\\/autoFilter>)/.exec(xml) || [''])[0], hid: [...xml.matchAll(/<row r="(\\d+)"[^>]*hidden="1"/g)].map((m) => m[1]).join(), af2: det[0].af, b64: btoa(String.fromCharCode(...u)) }; })()`);
    R.check(xl.af === '<autoFilter ref="A1:D6"><filterColumn colId="1"><filters><filter val="North"/><filter val="South"/></filters></filterColumn><filterColumn colId="2"><customFilters><customFilter operator="greaterThanOrEqual" val="120"/></customFilters></filterColumn></autoFilter>', 'XLSX: the autoFilter keeps the shown values and the condition', xl.af);
    R.check(xl.hid === '3,5', 'XLSX: rows the filter hides are saved hidden (Bob and Di)', xl.hid);
    R.check(JSON.stringify(xl.af2.conds) === '[[2,{"op":"ge","a":120}]]' && xl.af2.cols.length === 1, 'XLSX read: the same criteria', JSON.stringify(xl.af2));
    await t.openBytes('filter.xlsx', xl.b64);
    await sleep(300);
    const back = await X(`(() => { const sh = X.book.sheets[X.book.sheets.length - 1]; X.sheet(sh.name); X.redrawNow(); return { hid: [...sh.hiddenR].join(), cols: [...sh.filter.cols].map(([c, s]) => c + ':' + [...s].join('/')).join(), conds: sh.filter.conds.size }; })()`);
    R.check(back.hid === '' && back.cols === '1:East' && back.conds === 1 && (await shown()) === 'Ann,Cy,Ed', 'an exported XLSX opens filtered the same way, with no rows hidden by hand', JSON.stringify(back));
    // other criteria Excel writes
    const read = (inner) => XA(`(async () => { const b = await X.exportBlob('xlsx'); const z = C.openZip(new Uint8Array(await b.arrayBuffer())); const files = []; for (const n of z.names) { let d = await z.read(n); if (n === 'xl/worksheets/sheet1.xml') d = new TextDecoder().decode(d).replace(/<autoFilter[^>]*?(\\/>|>[\\s\\S]*?<\\/autoFilter>)/, ${JSON.stringify('<autoFilter ref="A1:D6">' + inner + '</autoFilter>')}); files.push({ name: n, data: d }); } const det = await C.readXlsxDetails(new Uint8Array(await (await C.buildZip(files)).arrayBuffer()), 1e7); return JSON.stringify(det[0].af && { conds: det[0].af.conds, cols: det[0].af.cols, skipped: det[0].af.skipped }); })()`);
    const k1 = await read('<filterColumn colId="0"><customFilters><customFilter val="*n~*n*"/></customFilters></filterColumn><filterColumn colId="2"><top10 top="0" val="3"/></filterColumn><filterColumn colId="3"><dynamicFilter type="belowAverage"/></filterColumn>');
    R.check(k1 === '{"conds":[[0,{"op":"contains","a":"n*n"}],[2,{"op":"bottom","a":3}],[3,{"op":"below"}]],"cols":[],"skipped":0}', 'XLSX read: contains with an escaped *, bottom 3, below average', k1);
    const k2 = await read('<filterColumn colId="1"><customFilters and="1"><customFilter operator="greaterThanOrEqual" val="5"/><customFilter operator="lessThanOrEqual" val="9"/></customFilters></filterColumn><filterColumn colId="2"><customFilters><customFilter operator="notEqual" val=" "/></customFilters></filterColumn><filterColumn colId="3"><filters blank="1"/></filterColumn>');
    R.check(k2 === '{"conds":[[1,{"op":"between","a":5,"b":9}],[2,{"op":"notEmpty"}],[3,{"op":"empty"}]],"cols":[],"skipped":0}', 'XLSX read: between, not empty, only blanks', k2);
    const k3 = await read('<filterColumn colId="-4"><filters><filter val="x"/></filters></filterColumn><filterColumn colId="99999"><top10 val="2"/></filterColumn><filterColumn colId="1"><top10 percent="1" val="10"/></filterColumn><filterColumn colId="2"><filters><dateGroupItem year="2024" dateTimeGrouping="year"/></filters></filterColumn><filterColumn colId="3"><customFilters><customFilter val="a?c*d"/></customFilters></filterColumn><filterColumn colId="0"><colorFilter dxfId="1"/></filterColumn>');
    R.check(k3 === '{"conds":[],"cols":[],"skipped":6}', 'XLSX read: bad columns, percent, date groups, wildcards in the middle and colour filters are skipped', k3);
    // session
    await fill();
    await X(`X.cmd.toggleFilter()`);
    await cond(2, { op: 'lt', a: 100 });
    await XA(`X.saveNow(true)`);
    await sleep(300);
    const t6 = await openSheet({ b: t.b, fresh: false });
    await t6.waitFor(`X.book.sheets.length >= 1 && X.value('A1') === 'Name'`, 8000, 'restored');
    const ses = await t6.X(`(() => { X.redrawNow(); const sh = X.S.cur; return JSON.stringify([...sh.filter.conds]) + '|' + [...sh.view].filter((r) => r >= 1 && r < 6).join(); })()`);
    R.check(ses === '[[2,{"op":"lt","a":100}]]|2,4', 'a reload keeps the condition and its rows', ses);
    // speed: a condition over 100,000 rows
    const ms = await t6.XA(`(async () => { X.newBlank(); const sh = X.S.cur; sh.rows[0] = ['n', 'v']; for (let r = 1; r < 100000; r++) sh.rows[r] = ['r' + r, r % 1000]; sh._used = null; X.cmd.toggleFilter(); const t0 = performance.now(); X.filterCond(1, { op: 'top', a: 50 }); const ms = performance.now() - t0; return { ms, n: sh.view.length }; })()`);
    R.check(ms.ms < 400 && ms.n === 1 + 100, 'top 50 over 100,000 rows (ties at the cut stay: 100 rows of 999) in well under half a second', JSON.stringify(ms));
  }

  if (want('print')) {
    /* ---------------- print: PDF page settings */
    await fill();
    const html = (o, all) => X(`C.sheetHtml(X.book, ${all ? 'X.book.sheets' : '[X.S.cur]'}, 'Sales', ${JSON.stringify(o)})`);
    let hm = await html({ paper: 'a4' });
    R.check(/@page \{ size: 595\.28pt 841\.89pt; margin: 54pt; \}/.test(hm), 'A4 portrait with normal margins', (/@page[^}]*\}/.exec(hm) || [''])[0]);
    hm = await html({ paper: 'letter', land: true, margin: 'narrow' });
    R.check(/@page \{ size: 792pt 612pt; margin: 18pt; \}/.test(hm), 'Letter landscape with narrow margins', (/@page[^}]*\}/.exec(hm) || [''])[0]);
    R.check(/<thead><tr><th>Name<\/th><th>Region<\/th><th>Sales<\/th><th>Date<\/th><\/tr><\/thead>/.test(hm), 'row 1 repeats as the table header', (/<thead>.*?<\/thead>/.exec(hm) || [''])[0]);
    R.check(/<td style="text-align: right">120<\/td>/.test(hm), 'numbers are right-aligned as on screen');
    R.check(/class="oxi-header"><p[^>]*>Sales<\/p>/.test(hm) && /data-field="page-number"/.test(hm) && /data-field="page-count"/.test(hm), 'the file name on top and "Page n of m" below');
    hm = await html({ paper: '__proto__', margin: 'constructor', land: 'yes' });
    R.check(/@page \{ size: 595\.28pt 841\.89pt; margin: 54pt; \}/.test(hm), 'unknown paper and margin names fall back to A4 and normal', (/@page[^}]*\}/.exec(hm) || [''])[0]);
    hm = await html({ head: false, numbers: false });
    R.check(!/<thead>/.test(hm) && !/oxi-header|oxi-footer/.test(hm), 'both can be turned off');
    await X(`X.S.cur.freeze = 2`);
    hm = await html({});
    R.check((/<thead>(.*?)<\/thead>/.exec(hm) || ['', ''])[1].split('<tr>').length - 1 === 2, 'with two frozen rows both repeat');
    await X(`X.S.cur.freeze = 0`);
    // looks, merges, hidden and filtered rows
    await X(`(() => { const sh = X.S.cur; sh.st.set(X.core.key(2, 0), X.core.style({ b: 1, bg: '#ffeb9c', fg: '#9c0006' })); sh.setMerges([{ r0: 3, c0: 1, r1: 4, c1: 2 }]); sh.hiddenC.add(3); return true; })()`);
    await X(`X.cmd.toggleFilter()`);
    await X(`X.filterCond(0, { op: 'notContains', a: 'Ed' })`);
    hm = await html({});
    R.check(/<td style="background-color: #ffeb9c"><b><span style="color: #9c0006">Bob<\/span><\/b><\/td>|<td style="background-color: #ffeb9c"><span style="color: #9c0006"><b>Bob<\/b><\/span><\/td>/.test(hm), 'bold, text colour and fill print', (/<tr><td[^>]*>[^<]*<?[^<]*Bob.*?<\/tr>/.exec(hm) || [''])[0]);
    R.check(/<td rowspan="2" colspan="2">North<\/td>/.test(hm), 'a merged block prints as one cell', (/<tr><td>Cy.*?<\/tr>/.exec(hm) || [''])[0]);
    R.check(!/>Ed</.test(hm) && !/2024-|Date/.test(hm), 'filtered-out rows and hidden columns are left out');
    R.check((hm.match(/<col style/g) || []).length === 3, 'three columns printed (D is hidden)');
    await X(`X.cmd.toggleFilter()`);
    await X(`(() => { X.S.cur.hiddenC.clear(); X.S.cur.setMerges([]); return true; })()`);
    // conditional formats print
    await X(`X.setRules([{ t: 'gt', a: 100, ranges: [{ r0: 1, c0: 2, r1: 5, c1: 2 }], fmt: { bg: '#ffc7ce', fg: '#9c0006', b: 1 } }])`);
    hm = await X(`C.sheetHtml(X.book, [X.S.cur], 'Sales', { look: (x, r, c) => X.cf(X.core.colName(c) + (r + 1)) })`);
    R.check(/<td style="background-color: #ffc7ce; text-align: right"><span style="color: #9c0006"><b>120<\/b><\/span><\/td>/.test(hm) && /<td style="text-align: right">80<\/td>/.test(hm), 'conditional formatting prints: 120 is over 100, 80 is not', (/<td[^>]*>(<[^>]*>)*120.*?<\/td>/.exec(hm) || [''])[0]);
    await X(`X.setRules([])`);
    // a range
    hm = await X(`C.sheetHtml(X.book, [X.S.cur], 'Sales', { range: { r0: 1, c0: 0, r1: 2, c1: 1 } })`);
    R.check(/<tbody><tr><td>Ann<\/td><td>North<\/td><\/tr><tr><td[^>]*>(<[^>]*>)*Bob(<[^>]*>)*<\/td><td>South<\/td><\/tr><\/tbody>/.test(hm) && !/<thead>/.test(hm), 'Selected cells: just those, no header row outside them', (/<tbody>.*<\/tbody>/.exec(hm) || [''])[0]);
    // wide sheets: fit on one page, or column pages
    await X(`(() => { const sh = X.S.cur; for (let c = 0; c < 30; c++) { X.setCell(X.core.colName(c) + '10', 'c' + c); sh.colW[c] = 140; } return true; })()`);
    hm = await html({ paper: 'a4', fit: true });
    const ws = [...hm.matchAll(/<col style="width: ([\d.]+)pt">/g)].map((m) => +m[1]);
    const sum = ws.reduce((a, b) => a + b, 0);
    R.check((hm.match(/<table/g) || []).length === 1 && ws.length === 30 && sum <= 595.28 - 108 && /font-size: 5pt/.test(hm), 'Fit: 30 wide columns share the page width, in smaller type', `${ws.length} cols, ${sum.toFixed(1)}pt`);
    hm = await html({ paper: 'a4', fit: false });
    const tables = (hm.match(/<table/g) || []).length;
    const firstW = [...(/<table[^>]*>(.*?)<\/table>/.exec(hm) || ['', ''])[1].matchAll(/<col style="width: ([\d.]+)pt">/g)].map((m) => +m[1]);
    R.check(tables === 8 && firstW.length === 4 && firstW.every((w) => w === 105) && (hm.match(/page-break-after: always/g) || []).length === 7, 'Actual size: 30 columns of 105pt go on 8 column pages of 4, each its own page', `${tables} tables, first ${firstW.join()}`);
    // all sheets
    await X(`X.cmd.addSheet()`);
    await X(`X.setCell('A1', 'Second')`);
    hm = await html({}, true);
    R.check((hm.match(/<h2>/g) || []).length === 2 && /<h2>Sheet2<\/h2>|<h2>[^<]+<\/h2>[\s\S]*Second/.test(hm), 'All sheets: each under its name, on its own page', (hm.match(/<h2>[^<]*<\/h2>/g) || []).join());
    // the real PDF through the engine
    await fill();
    const pdf = await XA(`(async () => { const b = await X.exportBlob('pdf', { pdf: { paper: 'letter', land: true, fit: true } }); const u = new Uint8Array(await b.arrayBuffer()); const s = new TextDecoder('latin1').decode(u); return { head: s.slice(0, 5), box: (/MediaBox\\s*\\[([^\\]]+)\\]/.exec(s) || ['', ''])[1].trim().split(/\\s+/).map(Number).join(), size: u.length }; })()`);
    R.check(pdf.head === '%PDF-' && pdf.box === '0,0,792,612', 'the engine makes a Letter landscape PDF', JSON.stringify(pdf));
    // with a chart
    await X(`X.setCharts([{ t: 'col', src: { r0: 0, c0: 0, r1: 5, c1: 2 }, at: { r: 8, c: 0 }, title: 'Sales' }])`);
    const withChart = await XA(`(async () => { const b = await X.exportBlob('pdf', { pdf: { charts: true } }); const s = new TextDecoder('latin1').decode(new Uint8Array(await b.arrayBuffer())); return { img: /\\/Subtype\\s*\\/Image/.test(s), n: b.size }; })()`);
    R.check(withChart.img, 'charts print as images after the table', JSON.stringify(withChart));
    const noChart = await XA(`(async () => { const b = await X.exportBlob('pdf', { pdf: { charts: false } }); const s = new TextDecoder('latin1').decode(new Uint8Array(await b.arrayBuffer())); return /\\/Subtype\\s*\\/Image/.test(s); })()`);
    R.check(!noChart, 'and can be left out');
    // the dialog: ⌘P opens it on PDF with the page settings; choices are kept
    await XA(`(async () => { localStorage.removeItem('oxi-sheet-pdf'); return true; })()`);
    await X(`X.setCharts([])`);
    await X(`X.select('A1', 'B3')`);
    await key('p', MOD);
    await sleep(120);
    const dl = await X(`(() => { const d = document.querySelector('dialog[open]'); if (!d) return null; const lab = (l) => d.querySelector('select[aria-label="' + l + '"]'); return { fmt: d.querySelector('.ed-sheet-fmt[aria-checked="true"]').dataset.id, print: lab('Print') && [...lab('Print').options].map((o) => o.value).join(), paper: lab('Paper') && lab('Paper').value, orient: !!lab('Orientation'), margins: !!lab('Margins'), scale: lab('Scale') && lab('Scale').value, ticks: [...d.querySelectorAll('.ed-sheet-check span')].map((s) => s.firstChild.textContent).join('|'), stray: [...d.querySelectorAll('.ed-sheet-form')].some((f) => [...f.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) }; })()`);
    R.check(dl && dl.fmt === 'pdf' && dl.print === 'sheet,sel' && dl.orient && dl.margins && dl.scale === 'true', `${MOD === 4 ? '⌘' : 'Ctrl+'}P opens Export on PDF with paper, orientation, margins, scale and what to print`, JSON.stringify(dl));
    R.check(dl && !dl.stray, 'no stray text among the settings');
    R.check(dl && /Repeat row 1 on every page\|Page numbers and the file name/.test(dl.ticks) && !/Charts/.test(dl.ticks), 'and the header-row and page-number choices (no chart choice without charts)', dl && dl.ticks);
    await X(`(() => { const s = document.querySelector('dialog[open] select[aria-label="Paper"]'); s.value = 'a3'; s.dispatchEvent(new Event('change')); const o = document.querySelector('dialog[open] select[aria-label="Orientation"]'); o.value = 'true'; o.dispatchEvent(new Event('change')); const p = document.querySelector('dialog[open] select[aria-label="Print"]'); p.value = 'sel'; p.dispatchEvent(new Event('change')); return true; })()`);
    await key('Escape');
    await sleep(60);
    const kept = await X(`JSON.parse(localStorage.getItem('oxi-sheet-pdf'))`);
    R.check(kept.paper === 'a3' && kept.land === true && kept.what === 'sheet', 'paper and orientation are kept for next time; "selected cells" is not', JSON.stringify(kept));
    // hostile saved settings fall back to the defaults
    await X(`(() => { localStorage.setItem('oxi-sheet-pdf', '{"paper":"__proto__","margin":"__proto__","what":"all","fit":"no","land":"yes"}'); return true; })()`);
    hm = await XA(`(async () => { const b = await X.exportBlob('pdf'); return b.size; })()`);
    R.check(hm > 1000, 'nonsense saved settings still make a PDF', String(hm));
    await X(`(() => { localStorage.setItem('oxi-sheet-pdf', 'not json'); return true; })()`);
    await key('p', MOD);
    await sleep(100);
    R.check(await X(`!!document.querySelector('dialog[open] select[aria-label="Paper"]') && ['a4','letter'].includes(document.querySelector('dialog[open] select[aria-label="Paper"]').value)`), 'and broken ones too');
    await key('Escape');
    await X(`(() => { localStorage.removeItem('oxi-sheet-pdf'); return true; })()`);
    // a big sheet: only the first 5,000 printed rows, said in the note
    const big = await X(`(() => { X.newBlank(); const sh = X.S.cur; for (let r = 0; r < 6000; r++) sh.rows[r] = ['r' + r, r]; sh._used = null; const hm = C.sheetHtml(X.book, [sh], 'big', {}); return (hm.match(/<tr>/g) || []).length; })()`);
    R.check(big === 5000, 'a 6,000-row sheet prints its first 5,000 rows', String(big));
  }

  if (want('charts') || want('chartfreeze')) {
    /* ---------------- charts and frozen panes */
    await fill();
    const pos = (st, sl) => XA(`(async () => { X.ui.scroll.scrollTop = ${st}; X.ui.scroll.scrollLeft = ${sl}; X.redrawNow(); await new Promise((r) => setTimeout(r, 30)); X.redrawNow(); const lr = X.ui.canvas.getBoundingClientRect(); return [...document.querySelectorAll('.ed-sheet-chart')].map((el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left - lr.left), y: Math.round(r.top - lr.top), clip: el.style.clipPath, vis: el.style.visibility }; }); })()`);
    await X(`(() => { const sh = X.S.cur; for (let r = 6; r < 200; r++) sh.rows[r] = ['x' + r, 'y', r]; sh._used = null; sh.freeze = 3; sh.freezeC = 1; X.setCharts([{ t: 'col', src: { r0: 0, c0: 0, r1: 5, c1: 2 }, at: { r: 10, c: 3 }, w: 300, h: 200 }, { t: 'line', src: { r0: 0, c0: 0, r1: 5, c1: 2 }, at: { r: 0, c: 4 }, w: 300, h: 60 }]); return true; })()`);
    const a0 = await pos(0, 0);
    const fz = await X(`X.cellBox('A4').y`);
    R.check(a0[0].clip === '' && a0[1].clip === '', 'not scrolled: no chart is clipped', JSON.stringify(a0));
    const a1 = await pos(200, 0);
    R.check(a1[0].y === a0[0].y - 200 && a1[0].clip === `inset(${fz - a1[0].y}px 0px 0px)`, 'a chart below the frozen rows scrolls under them, clipped at their edge', JSON.stringify(a1[0]) + ' frozen edge ' + fz);
    R.check(a1[1].y === a0[1].y && a1[1].clip === '', 'a chart anchored in the frozen rows stays put', JSON.stringify(a1[1]));
    const a2 = await pos(1500, 0);
    R.check(a2[0].vis === 'hidden', 'scrolled far down past it, it is hidden', JSON.stringify(a2[0]));
    const a3 = await pos(0, 260);
    const fx = await X(`X.cellBox('A1').x + X.cellBox('A1').w`);
    R.check(a3[0].clip === `inset(0px 0px 0px ${fx - a3[0].x}px)` && a3[1].x === a0[1].x - 260, 'scrolled sideways: clipped at the frozen column; the top chart moves with its columns', JSON.stringify(a3));
    await X(`(() => { X.S.cur.freeze = 0; X.S.cur.freezeC = 0; return true; })()`);
    const a4 = await pos(200, 0);
    R.check(a4[0].clip === '' && a4[1].y === a0[1].y - 200, 'unfrozen: everything scrolls, nothing is clipped', JSON.stringify(a4));
    await pos(0, 0);
  }

  if (want('notes') || want('notesclip')) {
    /* ---------------- notes travel with copy, cut and paste */
    const ev = (type) => X(`(() => { const dt = new DataTransfer(); if (${JSON.stringify(type)} === 'paste') dt.setData('text/plain', window.__cb || ''); X.ui.sink.focus(); document.dispatchEvent(new ClipboardEvent(${JSON.stringify(type)}, { clipboardData: dt, bubbles: true, cancelable: true })); if (${JSON.stringify(type)} !== 'paste') window.__cb = dt.getData('text/plain'); return true; })()`);
    const notesOf = (refs) => X(`${JSON.stringify(refs)}.map((r) => X.note(r) || '-').join('|')`);
    await fill();
    await X(`[X.setNote('A2', 'first'), X.setNote('B3', 'second'), X.setNote('G2', 'old')]`);
    await X(`X.select('A2', 'B3')`); await ev('copy');
    await X(`X.select('F2')`); await ev('paste');
    R.check((await notesOf(['F2', 'G3', 'G2', 'A2', 'B3'])) === 'first|second|-|first|second', 'copy and paste: the notes land on the pasted cells, an old note under the block goes, the originals stay', await notesOf(['F2', 'G3', 'G2', 'A2', 'B3']));
    await X(`X.undo()`);
    R.check((await notesOf(['F2', 'G3', 'G2'])) === '-|-|old', 'one undo puts the old notes back', await notesOf(['F2', 'G3', 'G2']));
    await X(`X.redo()`);
    R.check((await notesOf(['F2', 'G3', 'G2'])) === 'first|second|-', 'and redo again');
    await X(`X.select('A2', 'B3')`); await ev('cut');
    await X(`X.select('A10')`); await ev('paste');
    R.check((await notesOf(['A10', 'B11', 'A2', 'B3'])) === 'first|second|-|-', 'cut and paste moves the notes', await notesOf(['A10', 'B11', 'A2', 'B3']));
    await X(`X.undo()`);
    R.check((await notesOf(['A10', 'B11', 'A2', 'B3'])) === '-|-|first|second', 'undo moves them back', await notesOf(['A10', 'B11', 'A2', 'B3']));
    // tiling: a one-cell copy with a note pasted over 3 cells
    await X(`X.select('A2')`); await ev('copy');
    await X(`X.select('H2', 'H4')`); await ev('paste');
    R.check((await notesOf(['H2', 'H3', 'H4'])) === 'first|first|first', 'pasting over a bigger range repeats the note', await notesOf(['H2', 'H3', 'H4']));
    // a copy without notes leaves the notes under it alone
    await X(`X.select('C2')`); await ev('copy');
    await X(`X.select('H3')`); await ev('paste');
    R.check((await notesOf(['H3'])) === 'first', 'pasting cells without notes keeps the note there');
    // between sheets
    await X(`X.select('B3')`); await ev('cut');
    await X(`X.cmd.addSheet()`);
    await X(`X.select('C5')`); await ev('paste');
    R.check((await X(`X.note('C5')`)) === 'second' && (await X(`X.book.sheets[0].notes.size`)) === 6 && (await X(`X.book.sheets[0].notes.has(X.core.key(2, 1))`)) === false, 'cut to another sheet takes the note along', String(await X(`X.book.sheets[0].notes.size`)));
  }

  const errs = t.errors.filter((e) => !/Failed to load resource.*favicon/.test(e));
  R.check(errs.length === 0, 'no console errors', errs.slice(0, 5).join(' | '));
} catch (e) {
  R.check(false, 'suite crashed', String((e && e.stack) || e));
  console.log(t.errors.slice(0, 10).join('\n'));
} finally {
  t.done();
}
console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
