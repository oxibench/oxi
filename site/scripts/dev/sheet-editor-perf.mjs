// Spreadsheet editor performance: a generated 100,000 × 30 CSV opens, scrolls smoothly, sorts, fills and exports in time.
// Usage: PORT=8155 node site/scripts/dev/sheet-editor-perf.mjs
import { openSheet, reporter, sleep } from './sheet-editor-lib.mjs';

const R = reporter();
const t = await openSheet({ width: 1440, height: 900 });
const { X, XA, key, MOD } = t;
const ROWS = 100000, COLS = 30;
try {
  // build the CSV in the page: numbers, text, dates and quoted cells
  await X(`(() => {
    const lines = [Array.from({ length: ${COLS} }, (_, c) => 'col' + (c + 1)).join(',')];
    let seed = 1;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let r = 0; r < ${ROWS}; r++) {
      const row = [];
      for (let c = 0; c < ${COLS}; c++) {
        const k = c % 5;
        row.push(k === 0 ? String(r + 1) : k === 1 ? (rnd() * 1000).toFixed(2) : k === 2 ? 'item ' + Math.floor(rnd() * 500) : k === 3 ? '2026-0' + (1 + (r % 9)) + '-1' + (r % 10) : '"a, b ' + (r % 7) + '"');
      }
      lines.push(row.join(','));
    }
    window.__big = new File([lines.join('\\n')], 'big.csv', { type: 'text/csv' });
    return window.__big.size;
  })()`);
  const size = await X(`window.__big.size`);
  const open = await XA(`(async () => { const t0 = performance.now(); await X.openFile(window.__big); return performance.now() - t0; })()`);
  const dims = await X(`X.S.cur.used()`);
  R.check(dims.rows === ROWS + 1 && dims.cols === COLS, `opens ${ROWS.toLocaleString()} × ${COLS} (${(size / 1048576).toFixed(1)} MB CSV)`, JSON.stringify(dims));
  R.check(open < 8000, 'opens in under 8 s', `${(open / 1000).toFixed(2)} s`);
  R.check((await X(`typeof X.value('A50001')`)) === 'number' && (await X(`X.style('D2').fmt`)) === 'date' && (await X(`X.value('E2')`)) === 'a, b 0', 'types are detected (numbers, dates, quoted text)', JSON.stringify(await X(`[X.value('A50001'), X.style('D2'), X.value('E2')]`)));

  // scroll: big jumps per frame, measuring frame intervals and draw time
  const scroll = await XA(`(async () => {
    const sc = X.ui.scroll; const draws = []; const gaps = [];
    let last = performance.now();
    for (let i = 0; i < 90; i++) {
      sc.scrollTop += i < 60 ? 1800 : 37;
      if (i % 9 === 0) sc.scrollLeft += 400;
      await new Promise((r) => requestAnimationFrame(() => r()));
      await new Promise((r) => requestAnimationFrame(() => r()));
      const now = performance.now(); gaps.push(now - last); last = now; draws.push(X.S.lastDraw);
    }
    draws.sort((a, b) => a - b); gaps.sort((a, b) => a - b);
    return { drawAvg: draws.reduce((s, x) => s + x, 0) / draws.length, drawMax: draws[draws.length - 1], gapP95: gaps[Math.floor(gaps.length * 0.95)], top: sc.scrollTop };
  })()`);
  R.check(scroll.drawAvg < 6 && scroll.drawMax < 30, 'each frame draws fast while scrolling', `avg ${scroll.drawAvg.toFixed(2)} ms, max ${scroll.drawMax.toFixed(1)} ms`);
  R.check(scroll.gapP95 < 60, 'no long frames while scrolling (p95 of two-frame steps)', `${scroll.gapP95.toFixed(1)} ms`);
  // keyboard: Cmd+End and Cmd+Home on the big sheet
  await X(`X.select('A2')`);
  const kb = await XA(`(async () => { const t0 = performance.now(); return t0; })()`);
  void kb;
  const t0 = Date.now(); await key('End', MOD); await key('Home', MOD); await key('ArrowDown', MOD);
  const kbMs = Date.now() - t0;
  R.check((await X(`X.S.ar`)) === ROWS && kbMs < 1500, 'Cmd+End / Cmd+Home / Cmd+Down on 100k rows', `${kbMs} ms, row ${await X(`X.S.ar`)}`);
  // sort by a number column
  const sort = await XA(`(async () => { X.select('B1'); const t0 = performance.now(); X.sortBy(1, true, true); const ms = performance.now() - t0; let ok = true; let prev = -Infinity; for (let r = 2; r <= 2000; r++) { const v = X.value('B' + r); if (v < prev) { ok = false; break; } prev = v; } return { ms, ok }; })()`);
  R.check(sort.ok && sort.ms < 4000, 'sort 100k rows', `${sort.ms.toFixed(0)} ms`);
  const undoMs = await XA(`(async () => { const t0 = performance.now(); X.undo(); return performance.now() - t0; })()`);
  R.check((await X(`X.value('A2')`)) === 1 && undoMs < 4000, 'undo the sort', `${undoMs.toFixed(0)} ms`);
  // a formula column filled down 100k rows, then an edit that recalculates all of it
  const fill = await XA(`(async () => {
    X.setCell('AE2', '=B2*2');
    X.select('AE2', 'AE${ROWS + 1}');
    const t0 = performance.now(); X.fill('down'); const fillMs = performance.now() - t0;
    X.setCell('AF1', '=SUM(AE2:AE${ROWS + 1})');
    const t1 = performance.now(); X.setCell('B2', '1000000'); const recalcMs = performance.now() - t1;
    return { fillMs, recalcMs, last: X.formula('AE${ROWS + 1}'), sum: X.value('AF1') };
  })()`);
  R.check(fill.last === `=B${ROWS + 1}*2` && fill.fillMs < 6000, 'fill a formula down 100k rows', `${fill.fillMs.toFixed(0)} ms`);
  R.check(typeof fill.sum === 'number' && fill.recalcMs < 1500, 'one edit recalculates its dependents quickly', `${fill.recalcMs.toFixed(0)} ms`);
  // insert a row at the top: every reference below moves
  const ins = await XA(`(async () => { X.select('A3'); const t0 = performance.now(); X.cmd.insertRows('above'); return { ms: performance.now() - t0, f: X.formula('AE${ROWS + 2}'), s: X.formula('AF1') }; })()`);
  R.check(ins.f === `=B${ROWS + 2}*2` && ins.s === `=SUM(AE2:AE${ROWS + 2})` && ins.ms < 6000, 'insert a row above 100k formulas', `${ins.ms.toFixed(0)} ms`);
  // formatting a whole column: fill, italic and a border on 100k cells (shared style objects), a large font on 3,000 rows (variable row heights)
  const fmt = await XA(`(async () => {
    X.select('B1', 'B${ROWS + 2}');
    const t0 = performance.now(); X.cmd.fillColor('#ffe08a'); X.cmd.toggle('i', 'Italic'); X.cmd.border('left'); const ms = performance.now() - t0;
    X.select('C2', 'C3001'); const t1 = performance.now(); X.cmd.size(18); const ms2 = performance.now() - t1;
    const t2 = performance.now(); X.undo(); X.redo(); const ms3 = performance.now() - t2;
    return { ms, ms2, ms3, distinct: new Set([X.style('B2'), X.style('B500'), X.style('B99999')]).size, sample: X.style('B77777'), tall: X.cellBox('C5').h };
  })()`);
  R.check(fmt.sample.bg === '#ffe08a' && fmt.sample.i === 1 && fmt.distinct <= 2 && fmt.ms < 6000, 'fill, italic and border on a 100k-cell column share style objects', `${fmt.ms.toFixed(0)} ms, ${fmt.distinct} distinct`);
  R.check(fmt.tall > 28 && fmt.ms2 < 4000 && fmt.ms3 < 6000, 'a larger font on 3,000 rows: variable row heights, undo and redo in time', `${fmt.ms2.toFixed(0)} ms, undo+redo ${fmt.ms3.toFixed(0)} ms, row ${fmt.tall}px`);
  const styled = await XA(`(async () => {
    const sc = X.ui.scroll; const draws = []; const gaps = [];
    sc.scrollTop = 0; await new Promise((r) => requestAnimationFrame(() => r()));
    let last = performance.now();
    for (let i = 0; i < 90; i++) {
      sc.scrollTop += i < 60 ? 1800 : 37;
      if (i % 9 === 0) sc.scrollLeft += 400;
      await new Promise((r) => requestAnimationFrame(() => r()));
      await new Promise((r) => requestAnimationFrame(() => r()));
      const now = performance.now(); gaps.push(now - last); last = now; draws.push(X.S.lastDraw);
    }
    // and through the styled rows with variable heights
    sc.scrollLeft = 0; sc.scrollTop = 0; await new Promise((r) => requestAnimationFrame(() => r()));
    for (let i = 0; i < 40; i++) { sc.scrollTop += 61; await new Promise((r) => requestAnimationFrame(() => r())); draws.push(X.S.lastDraw); }
    draws.sort((a, b) => a - b); gaps.sort((a, b) => a - b);
    return { drawAvg: draws.reduce((s, x) => s + x, 0) / draws.length, drawMax: draws[draws.length - 1], gapP95: gaps[Math.floor(gaps.length * 0.95)] };
  })()`);
  R.check(styled.drawAvg < 8 && styled.drawMax < 30, 'with styles on a 100k column, each frame still draws in under 8 ms on average', `avg ${styled.drawAvg.toFixed(2)} ms, max ${styled.drawMax.toFixed(1)} ms`);
  R.check(styled.gapP95 < 60, 'no long frames while scrolling the styled sheet', `${styled.gapP95.toFixed(1)} ms`);
  // export CSV and XLSX of the big sheet
  const exp = await XA(`(async () => { const t0 = performance.now(); const c = await X.exportBlob('csv', { guard: true }); const t1 = performance.now(); const x = await X.exportBlob('xlsx', { verify: false }); const t2 = performance.now(); return { csv: c.size, csvMs: t1 - t0, xlsx: x.size, xlsxMs: t2 - t1 }; })()`);
  R.check(exp.csv > size * 0.9 && exp.csvMs < 6000, 'export 100k rows to CSV', `${(exp.csv / 1048576).toFixed(1)} MB in ${exp.csvMs.toFixed(0)} ms`);
  R.check(exp.xlsx > 1e6 && exp.xlsxMs < 20000, 'export 100k rows to XLSX', `${(exp.xlsx / 1048576).toFixed(1)} MB in ${exp.xlsxMs.toFixed(0)} ms`);
  // the page stays responsive while the session saves
  const save = await XA(`(async () => { const t0 = performance.now(); let worst = 0, last = performance.now(); let on = true; (function loop() { const n = performance.now(); worst = Math.max(worst, n - last); last = n; if (on) requestAnimationFrame(loop); })(); await X.saveNow(true); on = false; return { ms: performance.now() - t0, worst }; })()`);
  R.check(save.ms < 20000 && save.worst < 400, 'the whole big sheet saves to the session without freezing the page', `${(save.ms / 1000).toFixed(1)} s, longest frame ${save.worst.toFixed(0)} ms`);
  const t2 = await openSheet({ b: t.b, fresh: false });
  const tr = Date.now(); console.log('on screen while the big sheet loads:', JSON.stringify(await t2.X(`document.querySelector('.ed-sheet').innerText.replace(/\\s+/g, ' ').slice(0, 200)`)));
  await t2.waitFor(`X.S.cur && X.S.cur.used().rows > 1`, 20000, 'the big sheet to come back');
  R.check(Date.now() - tr < 10000, 'the big sheet comes back in under 10 s', `${((Date.now() - tr) / 1000).toFixed(1)} s`);
  const back = await t2.X(`({ rows: X.S.cur.used().rows, f: X.formula('AE${ROWS + 2}'), v: X.value('A50001') })`);
  R.check(back.rows === ROWS + 2 && back.f === `=B${ROWS + 2}*2`, 'reload restores the 100k-row sheet with its formulas', JSON.stringify(back));
  const sty = await t2.X(`({ b: X.style('B77777'), c: X.style('C50'), h: X.cellBox('C5').h })`);
  R.check(sty.b && sty.b.bg === '#ffe08a' && sty.c && sty.c.sz === 18 && sty.h > 28, 'reload restores the styled column and the taller rows', JSON.stringify(sty));
  const errs = t.errors;
  R.check(errs.length === 0, 'no console errors', errs.slice(0, 5).join(' | '));
} catch (e) {
  R.check(false, 'suite crashed', String((e && e.stack) || e));
} finally {
  t.done();
}
console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
