#!/usr/bin/env node
// The converter's options, checked on what comes out: each control is set on the page with real input
// (clicks and keys), the file is converted and downloaded, and the download is inspected with poppler
// (page count, page size, text, pixels) or read as text. Then the preview, the text to PDF tool and the
// phone layout.
//
//   node site/scripts/dev/convert-options.mjs      # serves site/ on PORT (default 9031) unless BASE is set
//   SHOTS=/tmp/x node site/scripts/dev/convert-options.mjs   # also writes screenshots there
// Needs a staged engine (site/scripts/stage-engine.mjs) and poppler (pdfinfo, pdftotext, pdftoppm).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { launch } from './shell-cdp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 9031);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-cvo-'));
const down = path.join(tmp, 'down');
fs.mkdirSync(down);
process.once('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* busy */ } });
const SHOTS = process.env.SHOTS;

/* ------------------------------------------------------------ fixtures */
function zip(entries) {
  const parts = [], dir = [];
  let at = 0;
  for (const [name, text] of entries) {
    const data = Buffer.from(text), n = Buffer.from(name), crc = zlib.crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(n.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(n.length, 28); cd.writeUInt32LE(at, 42);
    parts.push(head, n, data); dir.push(cd, n);
    at += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(d.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, end]);
}
const colName = (i) => (i >= 26 ? colName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));
const HEADERS = ['Order', 'Customer', 'Region', 'Product', 'Category', 'Quantity', 'Price', 'Discount', 'Tax', 'Total', 'Ordered', 'Shipped', 'Carrier', 'Tracking', 'Status', 'Priority', 'Seller', 'Notes'];
const ROWS = [HEADERS, ...Array.from({ length: 90 }, (_, r) => [1001 + r, `Customer ${r + 1} Holdings`, 'North', 'Widget deluxe', 'Hardware', (r % 7) + 1, 19.95, 0.05, 3.2, 40 + r, '2026-03-02', '2026-04-02', 'DHL Express', `TRK${100000 + r}`, 'Shipped', 'Normal', 'A. Rahman', 'Front desk'])];
const sheetXml = (rows) => `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => (typeof v === 'number' ? `<c r="${colName(c)}${r + 1}"><v>${v}</v></c>` : `<c r="${colName(c)}${r + 1}" t="inlineStr"><is><t>${v}</t></is></c>`)).join('')}</row>`).join('')}</sheetData></worksheet>`;
function xlsx(sheets) {
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006';
  return zip([
    ['[Content_Types].xml', `<?xml version="1.0"?><Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`],
    ['_rels/.rels', `<?xml version="1.0"?><Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${rel}"><sheets>${sheets.map(([n], i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0"?><Relationships xmlns="${pkg}/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`],
    ...sheets.map(([, rows], i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(rows)]),
  ]);
}
const fixture = (name, data) => { const f = path.join(tmp, name); fs.writeFileSync(f, data); return f; };
const PNG1 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxAADDAwMAAAeBAEF1y1d9QAAAABJRU5ErkJggg==';
const FX = {
  wide: fixture('wide.xlsx', xlsx([['Orders', ROWS]])),
  two: fixture('two.xlsx', xlsx([['Fruit', [['Name', 'Qty'], ['Apple', 3], ['Pear', 5]]], ['Orders', ROWS.slice(0, 20)]])),
  csv: fixture('semi.csv', 'code;city;qty\n00123;Dhaka;5\n00456;Sylhet;7\n'),
  md: fixture('report.md', `# Report\n\n![dot](data:image/png;base64,${PNG1})\n\n${Array.from({ length: 12 }, (_, i) => `## Section ${i + 1}\n\n${'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(8)}`).join('\n\n')}\n`),
  json: fixture('data.json', '[{"b":1,"a":"x"},{"b":2,"a":"y"}]'),
};

/* ------------------------------------------------------------ browser */
let server = null;
let base = process.env.BASE;
if (!base) {
  server = spawn(process.execPath, [path.join(here, '..', 'serve.mjs')], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => server.stdout.once('data', r));
  base = `http://localhost:${PORT}/`;
}
const browser = await launch();
const stop = () => { browser.close(); try { if (server) server.kill(); } catch { /* gone */ } };
process.once('SIGINT', () => { stop(); process.exit(130); });
await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: down });

const results = [];
const report = (ok, what) => { results.push(ok); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); };
const J = JSON.stringify;
const p = await browser.page({ width: 1880, height: 975, theme: 'light' });

async function until(expr, ms = 90000) {
  for (let t = 0; t < ms; t += 100) {
    if (await p.ev(expr).catch(() => false)) return true;
    await p.sleep(100);
  }
  throw new Error(`timed out: ${expr}`);
}
const mouse = (type, x, y) => browser.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, p.sessionId);
/** A real click on the element `expr` yields. */
async function click(expr) {
  const at = await p.ev(`(() => { const e = ${expr}; if (!e) return null; e.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = e.getBoundingClientRect(); return [r.x + Math.min(r.width / 2, 40), r.y + r.height / 2]; })()`);
  if (!at) throw new Error(`nothing to click: ${expr}`);
  await mouse('mousePressed', ...at);
  await mouse('mouseReleased', ...at);
}
const field = (label) => `[...document.querySelectorAll('.cv-field label, .cv-field legend')].find((l) => l.textContent === ${J(label)})`;
const control = (label) => `(() => { const l = ${field(label)}; return l && (l.htmlFor ? document.getElementById(l.htmlFor) : l.querySelector('input')); })()`;
/** Open "More options" when the control is inside it. */
async function reveal(label) {
  await until(`!!(${field(label)})`, 10000);
  if (await p.ev(`(() => { const d = ${field(label)}.closest('details'); return !!d && !d.open; })()`)) await click(`${field(label)}.closest('details').querySelector('summary')`);
}
/** Choose an option of a native select by typing its text, as a keyboard user does. */
async function choose(label, text) {
  await reveal(label);
  await p.ev(`${control(label)}.focus()`);
  await p.sleep(1100); // the select forgets earlier typing after a second
  for (const ch of text) await p.key(ch, { text: ch, code: ch.toUpperCase().charCodeAt(0) });
  const got = await p.ev(`(() => { const s = ${control(label)}; return s.options[s.selectedIndex].text; })()`);
  if (!got.toLowerCase().startsWith(text.toLowerCase())) throw new Error(`${label}: typed "${text}", got "${got}"`);
  await p.key('Tab', { code: 9 });
}
async function check(label, on) {
  await reveal(label);
  const box = `[...document.querySelectorAll('.cv-check')].find((l) => l.textContent === ${J(label)}).querySelector('input')`;
  if ((await p.ev(`${box}.checked`)) !== on) await click(box);
}
async function fill(label, text) {
  await reveal(label);
  await p.ev(`(() => { const i = ${control(label)}; i.focus(); i.select(); })()`);
  await p.key('Backspace', { code: 8, codeName: 'Backspace' });
  if (text) await p.type(text);
}

let started = false;
/** A fresh converter with `file` in it and `format` picked. Choices from earlier cases are forgotten. */
async function open(file, format) {
  if (started) await p.ev('localStorage.clear()');
  await p.go('about:blank', 100);
  await p.go(`${base}?mode=simple#/t/convert-any`, 300);
  started = true;
  await until("!!document.querySelector('.cv-input input[type=file], .sx-file input[type=file]') && !!window.OXI_CONVERT");
  const { result } = await browser.send('Runtime.evaluate', { expression: "document.querySelector('.cv-input input[type=file], .sx-file input[type=file]')" }, p.sessionId);
  await browser.send('DOM.setFileInputFiles', { files: [file], objectId: result.objectId }, p.sessionId);
  await until(`!!document.querySelector('.cv-target[data-format="${format}"]')`);
  await click(`document.querySelector('.cv-target[data-format="${format}"]')`);
}
const runButton = `[...document.querySelectorAll('button')].find((b) => /^Convert to /.test(b.textContent.trim()) && !b.disabled)`;
/** Press Convert, then Download; returns the downloaded file's path. */
async function convert() {
  await p.ev("document.querySelectorAll('.cv-results-wrap').forEach((e) => e.remove())");
  for (const f of fs.readdirSync(down)) fs.rmSync(path.join(down, f), { force: true });
  await until(`!!(${runButton})`, 10000);
  await click(runButton);
  await until("!!document.querySelector('.cv-results-wrap .cv-res')", 180000);
  const failed = await p.ev("document.querySelector('.cv-res--err') && document.querySelector('.cv-res--err').textContent");
  if (failed) throw new Error(failed);
  await click("[...document.querySelectorAll('.cv-res .btn--primary')].find((b) => /^Download/.test(b.textContent))");
  for (let i = 0; i < 300; i++) {
    const got = fs.readdirSync(down).filter((f) => !f.endsWith('.crdownload'));
    if (got.length) { await p.sleep(100); return path.join(down, got[0]); }
    await p.sleep(100);
  }
  throw new Error('nothing was downloaded');
}

const tool = (name, args) => {
  const r = spawnSync(name, args, { encoding: 'buffer', maxBuffer: 64e6 });
  if (r.status !== 0) throw new Error(`${name}: ${r.stderr}`);
  return r.stdout;
};
const info = (f) => {
  const out = tool('pdfinfo', [f]).toString();
  const size = out.match(/Page size:\s+([\d.]+) x ([\d.]+)/);
  return { pages: Number(out.match(/Pages:\s+(\d+)/)[1]), w: Number(size[1]), h: Number(size[2]) };
};
const text = (f, page) => tool('pdftotext', ['-layout', ...(page ? ['-f', String(page), '-l', String(page)] : []), f, '-']).toString();
/** Left edge of the first word on page one, in points. */
const leftEdge = (f) => Math.min(...[...tool('pdftotext', ['-bbox', '-f', '1', '-l', '1', f, '-']).toString().matchAll(/xMin="([\d.]+)"/g)].map((m) => Number(m[1])));
/** Dark pixels of page one at 40 dpi. */
function ink(f) {
  const pgm = tool('pdftoppm', ['-r', '40', '-gray', '-f', '1', '-l', '1', f]);
  let n = 0;
  for (let i = pgm.indexOf('255\n') + 4; i < pgm.length; i++) if (pgm[i] < 200) n++;
  return n;
}
const near = (a, b) => Math.abs(a - b) < 2;

async function group(name, run) {
  try { await run(); } catch (e) { report(false, `${name}: ${e.message}`); }
}

try {
  let plain;
  await group('spreadsheet to PDF', async () => {
    await open(FX.wide, 'pdf');
    let f = await convert();
    plain = info(f);
    report(plain.w > plain.h && plain.pages <= 4, `a wide sheet fits the page width by default: ${plain.pages} pages, ${plain.w}x${plain.h}`);
    report(text(f, 1).includes('Customer') && text(f, 2).includes('Customer'), 'the header row is on page two as well');
    const inkPlain = ink(f);
    await choose('Scaling', 'Each');
    f = await convert();
    report(info(f).pages === 1, `each sheet on one page: ${info(f).pages} page`);
    await choose('Scaling', 'Custom');
    await fill('Percent', '150');
    f = await convert();
    report(info(f).pages > plain.pages, `150 percent takes more pages: ${info(f).pages}`);
    await choose('Scaling', 'Automatic');
    await choose('Paper size', 'A4');
    await choose('Orientation', 'Portrait');
    f = await convert();
    report(near(info(f).w, 595) && near(info(f).h, 842), `A4 portrait: ${info(f).w}x${info(f).h}`);
    await choose('Orientation', 'Automatic');
    await choose('Paper size', 'Automatic');
    await choose('Margins', 'None');
    f = await convert();
    report(leftEdge(f) < 12, `no margins: text starts at ${leftEdge(f).toFixed(1)} pt`);
    await choose('Margins', 'Automatic');
    await choose('Gridlines', 'Show');
    f = await convert();
    report(ink(f) > inkPlain * 1.2, `gridlines add ink: ${inkPlain} to ${ink(f)}`);
    await choose('Row and column headings', 'Show');
    f = await convert();
    report(/^\s*A\s+B\s+C\s+D/m.test(text(f, 1)), 'column letters are printed');
    await choose('Repeat header row on each page', 'No');
    f = await convert();
    report(info(f).pages > 1 && !text(f, 2).includes('Customer  '), 'without a repeated header page two starts with data');
    await check('Page numbers', true);
    f = await convert();
    report(new RegExp(`1\\s*/\\s*${info(f).pages}`).test(text(f, 1)), 'page numbers are at the foot');
    if (SHOTS) await p.shot(path.join(SHOTS, 'sheet-options-1880.png'), false);
  });

  await group('columns without stored widths', async () => {
    await open(FX.wide, 'pdf');
    let f = await convert();
    let all = text(f);
    report(['Customer 1 Holdings', 'TRK100000', '2026-03-02', '2026-04-02', 'Front desk'].every((w) => all.includes(w)), 'no value is cut: names, numbers and dates are whole');
    const fitted = info(f).pages;
    await choose('Column widths', 'As in the file');
    f = await convert();
    report(!text(f).includes('Customer 1 Holdings') || info(f).pages !== fitted, 'as in the file keeps the default width');
  });

  await group('PDF to a spreadsheet', async () => {
    const md = fixture('tables.md', '# Sales\n\n| Item | Code | Price |\n|---|---|---|\n| Apple | 007 | 1.50 |\n| Pear | 010 | 12 |\n\nWords between the tables.\n\n| City | People |\n|---|---|\n| Dhaka | 21000 |\n| Oslo | 700 |\n');
    await open(md, 'pdf');
    const pdf = fixture('tables.pdf', fs.readFileSync(await convert()));
    await open(pdf, 'xlsx');
    let f = await convert();
    const book = fs.readFileSync(f).toString('latin1');
    report(f.endsWith('.xlsx') && book.startsWith('PK') && book.includes('xl/worksheets/sheet2.xml'), 'PDF to Excel: one sheet for each table');
    await open(pdf, 'csv');
    f = await convert();
    const packed = fs.readFileSync(f).toString('latin1');
    report(f.endsWith('.zip') && packed.includes('tables-table-1.csv') && packed.includes('tables-table-2.csv'), `PDF to CSV: one file for each table (${path.basename(f)})`);
    const one = fixture('one-table.md', '| Item | Code |\n|---|---|\n| Apple | 007 |\n| Pear | 010 |\n');
    await open(one, 'pdf');
    const small = fixture('one-table.pdf', fs.readFileSync(await convert()));
    await open(small, 'csv');
    await choose('Delimiter', 'Semicolon');
    f = await convert();
    report(fs.readFileSync(f, 'utf8').includes('Apple;007'), 'PDF to CSV with semicolons, leading zeros kept');
    await open(FX.md, 'pdf');
    const prose = fixture('prose.pdf', fs.readFileSync(await convert()));
    await open(prose, 'xlsx');
    const said = await convert().then(() => '', (e) => e.message);
    report(/no table to put in a spreadsheet/.test(said), `a PDF without tables says so: ${said.slice(0, 90)}`);
  });

  await group('choosing sheets', async () => {
    await open(FX.two, 'pdf');
    let f = await convert();
    report(text(f).includes('Apple') && text(f).includes('Customer'), 'both sheets by default');
    await until(`!!(${field('Sheets')})`, 10000);
    await click("[...document.querySelectorAll('.cv-sheets .cv-check')].find((l) => l.textContent === 'Fruit').querySelector('input')");
    f = await convert();
    report(!text(f).includes('Apple') && text(f).includes('Customer'), 'an unticked sheet is left out');
    await open(FX.two, 'csv');
    await choose('Sheet', 'Orders');
    await choose('Delimiter', 'Semicolon');
    await check('Mark as UTF-8 for Excel (BOM)', true);
    f = await convert();
    const csv = fs.readFileSync(f);
    report(csv[0] === 0xef && csv[1] === 0xbb && csv[2] === 0xbf && csv.toString().includes('Order;Customer'), 'CSV of the second sheet, semicolons, with a BOM');
  });

  await group('CSV input', async () => {
    await open(FX.csv, 'json');
    let f = await convert();
    report(fs.readFileSync(f, 'utf8').includes('"code"') && fs.readFileSync(f, 'utf8').includes('"Dhaka"'), 'the delimiter is detected');
    await check('Keep every value as text', true);
    f = await convert();
    report(fs.readFileSync(f, 'utf8').includes('"00123"'), 'leading zeros are kept');
    await check('First row is a header', false);
    f = await convert();
    report(!fs.readFileSync(f, 'utf8').includes('"code":'), 'the first row can be data');
    await choose('Delimiter in the CSV file', 'Pipe');
    f = await convert();
    report(fs.readFileSync(f, 'utf8').includes('00123;Dhaka;5'), 'a chosen delimiter is used');
  });

  await group('data output', async () => {
    await open(FX.json, 'xml');
    await choose('Indentation', 'None');
    await check('Sort keys A to Z', true);
    await fill('Root element name', 'orders');
    await fill('List item element name', 'order');
    const f = await convert();
    const xml = fs.readFileSync(f, 'utf8');
    report(xml.includes('<orders><order><a>x</a><b>1</b></order>'), `XML root, item, sorted keys, one line: ${xml.slice(0, 120)}`);
    await open(FX.json, 'pdf');
    await choose('Paper size', 'A5');
    const pdf = await convert();
    report(near(info(pdf).w, 420) || near(info(pdf).h, 420), `JSON to an A5 PDF: ${info(pdf).w}x${info(pdf).h}`);
  });

  await group('Markdown to PDF', async () => {
    await open(FX.md, 'pdf');
    let f = await convert();
    const a = info(f);
    await choose('Paper size', 'Letter');
    await choose('Orientation', 'Landscape');
    f = await convert();
    report(near(info(f).w, 792) && near(info(f).h, 612), `Letter landscape: ${info(f).w}x${info(f).h}`);
    await choose('Orientation', 'Automatic');
    await choose('Paper size', 'Automatic');
    await choose('Text size', '18');
    f = await convert();
    report(info(f).pages > a.pages, `18 pt text takes more pages: ${a.pages} to ${info(f).pages}`);
    await choose('Text size', 'Automatic');
    await choose('Margins', 'Narrow');
    await check('Page numbers', true);
    f = await convert();
    report(leftEdge(f) < 30 && new RegExp(`1\\s*/\\s*${info(f).pages}`).test(text(f, 1)), `narrow margins (${leftEdge(f).toFixed(0)} pt) and page numbers`);
    await open(FX.md, 'html');
    let html = fs.readFileSync(await convert(), 'utf8');
    report(html.includes('data:image/png') && /<head/.test(html), 'HTML has the picture and a head');
    await check('Include pictures', false);
    await check('Body only, to paste into a page', true);
    html = fs.readFileSync(await convert(), 'utf8');
    report(!html.includes('data:image/png') && !/<head|<body/.test(html), 'no picture, body only');
  });

  await group('PDF pages to a document', async () => {
    await open(FX.md, 'pdf');
    await choose('Text size', '18');
    const pdf = fixture('pages.pdf', fs.readFileSync(await convert()));
    await open(pdf, 'txt');
    const whole = fs.readFileSync(await convert(), 'utf8');
    await fill('Pages (blank = all)', '2');
    const one = fs.readFileSync(await convert(), 'utf8');
    report(one.length < whole.length / 1.5 && !one.includes('Report'), `only page 2 of the PDF: ${whole.length} to ${one.length} characters`);
    await open(pdf, 'png');
    await fill('Pages (blank = all)', '1');
    const png = fs.readFileSync(await convert());
    report(png.readUInt32BE(16) > 1000, `page picture at 150 DPI: ${png.readUInt32BE(16)} px wide`);
  });

  await group('slides to PDF', async () => {
    // A three slide deck with notes, written by the engine's own writer would hide reader bugs: build it by hand.
    const deck = fixture('deck.pptx', pptx(5));
    await open(deck, 'pdf');
    let f = await convert();
    report(info(f).pages === 5, `one page per slide: ${info(f).pages}`);
    await choose('Slides per page', '4');
    f = await convert();
    report(info(f).pages === 2, `four to a page: ${info(f).pages} pages`);
    await choose('Slides per page', '1');
    await fill('Pages (blank = all)', '2-3');
    f = await convert();
    report(info(f).pages === 2 && text(f).includes('Slide 2') && !text(f).includes('Slide 1'), 'chosen slides only');
    await fill('Pages (blank = all)', '');
    await check('Include speaker notes', true);
    await choose('Paper size', 'Letter');
    f = await convert();
    report(info(f).pages === 5 && near(info(f).w, 612) && text(f, 1).includes('Remember 1'), 'notes under each slide on Letter');
  });

  await group('preview', async () => {
    await open(FX.wide, 'pdf');
    await click("[...document.querySelectorAll('.cv-first button')][0]");
    const size = "(() => { const i = document.querySelector('.cv-first__img'); return i && !i.hidden && i.complete ? [i.naturalWidth, i.naturalHeight] : null; })()";
    await until(`!!${size}`);
    const a = await p.ev(size);
    report(a[0] > a[1], `the preview shows a landscape first page: ${a.join('x')}`);
    await choose('Orientation', 'Portrait');
    await until(`(() => { const s = ${size}; return !!s && s[1] > s[0]; })()`);
    report(true, 'the preview follows the orientation');
    if (SHOTS) await p.shot(path.join(SHOTS, 'sheet-preview-1880.png'), false);
    report((await p.overflow()).sw <= 1880, 'no sideways scrolling at 1880');
  });

  await group('preview of slides and of several files', async () => {
    const deck = fixture('talk.pptx', pptx(5));
    await open(deck, 'pdf');
    await click("document.querySelector('.cv-first button')");
    const size = "(() => { const i = document.querySelector('.cv-first__img'); return i && !i.hidden && i.complete ? [i.naturalWidth, i.naturalHeight] : null; })()";
    await until(`!!${size}`);
    const a = await p.ev(size);
    report(a[0] > a[1], `the preview shows the first slide: ${a.join('x')}`);
    await choose('Slides per page', '2');
    await until(`(() => { const s = ${size}; return !!s && s[1] > s[0]; })()`);
    report(true, 'the slide preview follows slides per page');
    const { result } = await browser.send('Runtime.evaluate', { expression: "document.querySelector('.cv-input input[type=file], .sx-file input[type=file]')" }, p.sessionId);
    await browser.send('DOM.setFileInputFiles', { files: [FX.wide], objectId: result.objectId }, p.sessionId);
    await until("!!document.querySelector('.cv-first__pick') && !document.querySelector('.cv-first__pick').hidden", 20000);
    const alt = "document.querySelector('.cv-first__img').alt";
    await p.ev("document.querySelector('.cv-first__pick select').focus()");
    await p.sleep(1100);
    for (const ch of 'wide') await p.key(ch, { text: ch, code: ch.toUpperCase().charCodeAt(0) });
    await p.key('Tab', { code: 9 });
    await until(`${alt}.includes('wide.xlsx') && !!${size}`);
    report(true, 'the file to preview can be chosen');
    if (SHOTS) await p.shot(path.join(SHOTS, 'preview-pick-1880.png'), false);
  });

  await group('text to PDF tool', async () => {
    await p.ev('localStorage.clear()');
    await p.go('about:blank', 100);
    await p.go(`${base}?mode=simple#/t/text-to-pdf`, 600);
    await until("!!document.querySelector('.pt-textarea')");
    await click("[...document.querySelectorAll('button')].find((b) => b.textContent === 'Markdown')");
    await choose('Paper size', 'Letter');
    for (const f of fs.readdirSync(down)) fs.rmSync(path.join(down, f), { force: true });
    await click("[...document.querySelectorAll('button')].find((b) => /^Create PDF/.test(b.textContent.trim()))");
    await until("[...document.querySelectorAll('button')].some((b) => /^Download/.test(b.textContent.trim()))", 120000);
    await click("[...document.querySelectorAll('button')].find((b) => /^Download/.test(b.textContent.trim()))");
    for (let i = 0; i < 100 && !fs.readdirSync(down).some((f) => f.endsWith('.pdf')); i++) await p.sleep(100);
    const f = path.join(down, fs.readdirSync(down).find((n) => n.endsWith('.pdf')));
    report(near(info(f).w, 612), `Markdown mode uses the chosen paper: ${info(f).w}x${info(f).h}`);
  });

  await group('sheet editor export', async () => {
    await p.ev('localStorage.clear()');
    await p.go('about:blank', 100);
    await p.go(`${base}?mode=simple#/t/sheet-editor`, 600);
    await until("!!(document.querySelector('.sx-editor-mount .ed-sheet[data-ready=\"true\"]') && document.querySelector('.sx-editor-mount').oxiSheet)");
    const b64 = fs.readFileSync(FX.wide).toString('base64');
    await p.ev(`(async () => { const u = Uint8Array.from(atob(${J(b64)}), (c) => c.charCodeAt(0)); await document.querySelector('.sx-editor-mount').oxiSheet.openFile(new File([u], 'wide.xlsx')); })()`);
    const pick = async (label, typed) => {
      const sel = `document.querySelector('.ed-sheet-dlg--export select[aria-label="${label}"]')`;
      await p.ev(`${sel}.focus()`);
      await p.sleep(1100);
      for (const ch of typed) await p.key(ch, { text: ch, code: ch.toUpperCase().charCodeAt(0) });
      await p.key('Tab', { code: 9 });
    };
    const save = async (typed) => {
      await p.ev("document.querySelector('.sx-editor-mount').oxiSheet.openExport('pdf')");
      await until("!!document.querySelector('.ed-sheet-dlg--export select[aria-label=\"Scaling\"]')", 15000);
      await p.sleep(600); // the dialog takes the focus once it is up
      await pick('Scaling', typed);
      if (SHOTS && typed === 'Each') await p.shot(path.join(SHOTS, 'sheet-editor-export.png'), false);
      for (const f of fs.readdirSync(down)) fs.rmSync(path.join(down, f), { force: true });
      await click("[...document.querySelectorAll('.ed-sheet-dlg--export button')].find((b) => b.textContent === 'Export')");
      for (let i = 0; i < 600 && !fs.readdirSync(down).some((f) => f.endsWith('.pdf')); i++) await p.sleep(100);
      await p.sleep(200);
      if (SHOTS) fs.copyFileSync(path.join(down, fs.readdirSync(down).find((n) => n.endsWith(".pdf"))), path.join(SHOTS, `editor-${typed}.pdf`));
      return path.join(down, fs.readdirSync(down).find((n) => n.endsWith('.pdf')));
    };
    const actual = info(await save('Actual'));
    const fit = info(await save('All'));
    const one = info(await save('Each'));
    report(actual.pages > fit.pages && fit.pages >= one.pages && one.pages === 1, `the editor's PDF scaling: actual ${actual.pages} pages, all columns ${fit.pages}, one page ${one.pages}`);
    const lines = "[...document.querySelectorAll('.ed-sheet-dlg--export .ed-sheet-check')].find((l) => l.textContent === 'Gridlines').querySelector('input')";
    for (const scaling of ['All', 'Each']) {
      const withLines = ink(await save(scaling));
      await p.ev("document.querySelector('.sx-editor-mount').oxiSheet.openExport('pdf')");
      await until(`!!(${lines})`, 15000);
      await click(lines);
      await p.key('Escape', { code: 27 });
      const without = ink(await save(scaling));
      report(without < withLines * 0.85, `gridlines off takes the lines away (${scaling}): ${withLines} to ${without}`);
      await p.ev("document.querySelector('.sx-editor-mount').oxiSheet.openExport('pdf')");
      await until(`!!(${lines})`, 15000);
      await click(lines);
      await p.key('Escape', { code: 27 });
    }
    report((await p.ev("document.querySelector('.sx-editor-mount').oxiSheet.addChart({ t: 'col', src: { r0: 0, c0: 5, r1: 11, c1: 5 } })")) !== null, 'a chart is inserted');
    const charted = await save('Each');
    report(info(charted).pages === 2 && ink(charted) > 0, `one page a sheet keeps the chart, on a page of its own: ${info(charted).pages} pages`);
  });

  await group('phone', async () => {
    await p.setSize(390, 844, true);
    await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, p.sessionId);
    await open(FX.two, 'pdf');
    await reveal('Gridlines');
    const o = await p.overflow();
    report(o.sw <= 391, `no sideways scrolling at 390: ${o.sw} ${o.bad.join(' ')}`);
    if (SHOTS) await p.shot(path.join(SHOTS, 'sheet-options-390.png'));
  });

  report(!p.errors.length, `no errors in the page: ${p.errors.slice(0, 3).join(' | ')}`);
} finally {
  stop();
}
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

/** A deck of `n` slides, each with a title and speaker notes. */
function pptx(n) {
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006';
  const ns = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${rel}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
  const shape = (words, ph) => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="t"/><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="838200" y="1000000"/><a:ext cx="10000000" cy="1500000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US" sz="4000"/><a:t>${words}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const tree = (body) => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${body}</p:spTree></p:cSld>`;
  const rels = (list) => `<?xml version="1.0"?><Relationships xmlns="${pkg}/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${rel}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
  const ids = Array.from({ length: n }, (_, i) => i + 1);
  return zip([
    ['[Content_Types].xml', `<?xml version="1.0"?><Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`],
    ['_rels/.rels', rels([['rId1', 'officeDocument', 'ppt/presentation.xml']])],
    ['ppt/presentation.xml', `<?xml version="1.0"?><p:presentation ${ns}><p:sldIdLst>${ids.map((i) => `<p:sldId id="${255 + i}" r:id="rId${i}"/>`).join('')}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`],
    ['ppt/_rels/presentation.xml.rels', rels(ids.map((i) => [`rId${i}`, 'slide', `slides/slide${i}.xml`]))],
    ...ids.flatMap((i) => [
      [`ppt/slides/slide${i}.xml`, `<?xml version="1.0"?><p:sld ${ns}>${tree(shape(`Slide ${i}`, ''))}</p:sld>`],
      [`ppt/slides/_rels/slide${i}.xml.rels`, rels([['rId1', 'notesSlide', `../notesSlides/notesSlide${i}.xml`]])],
      [`ppt/notesSlides/notesSlide${i}.xml`, `<?xml version="1.0"?><p:notes ${ns}>${tree(shape(`Remember ${i}`, '<p:ph type="body" idx="1"/>'))}</p:notes>`],
    ]),
  ]);
}
