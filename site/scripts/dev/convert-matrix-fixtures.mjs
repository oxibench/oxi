// Fixtures for the conversion matrix (convert-matrix.mjs), written in code. Every file carries content a check can
// find again after a conversion, and the metadata its format can hold:
//   documents  the title "Harbour Survey", the author "Ada Quill", the sentence "The quokka counted 4417 boats."
//              and a table (name/qty: apple 3, pear 5, plum 7);
//   sheets     the same table; data files the same rows as records;
//   images     160 x 120, four flat quadrants (red, green / blue, yellow); the JPEG says EXIF orientation 6
//              (shown rotated a quarter turn clockwise), the PNG has tEXt Title/Author;
//   audio      3 s of a 440 Hz tone, stereo, tagged title/artist; video 2 s of the quadrant picture + the tone;
//   archives   readme.txt (the sentence) and data/book.csv, dated 2024-01-02; single-file compressors: report.md.
// Formats nothing here writes (WebP, ICO, QOI, 7z, TAR.ZST, Zstandard, WOFF, WOFF2) are made in the page
// by the engine from these (DERIVED), then tested like the rest.
//   import { makeFixtures, TOKENS } from './convert-matrix-fixtures.mjs'; const { dir, skipped } = makeFixtures(dir);
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { zip } from './doc-editor-fixtures.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export const TOKENS = {
  title: 'Harbour Survey',
  author: 'Ada Quill',
  sentence: 'The quokka counted 4417 boats.',
  word: 'quokka',
  number: '4417',
  rows: [['apple', 3], ['pear', 5], ['plum', 7]],
  audioTitle: 'Harbour Tone',
  artist: 'Ada Quill',
  tone: 440,
  seconds: 3,
  videoSeconds: 2,
  w: 160,
  h: 120,
  // Quadrant colours, [r, g, b]: top-left, top-right, bottom-left, bottom-right.
  quads: [[220, 30, 30], [30, 180, 60], [40, 60, 210], [240, 210, 40]],
  mtime: Date.UTC(2024, 0, 2, 3, 4, 5) / 1000,
};
const T = TOKENS;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

/* ------------------------------------------------------------ documents */
const MD = `---
title: ${T.title}
author: ${T.author}
---

# ${T.title}

${T.sentence} Hello **world** from the harbour.

| name | qty |
|---|---|
${T.rows.map(([n, q]) => `| ${n} | ${q} |`).join('\n')}

## Second section

- one
- two
`;
const TXT = `${T.title}\n\n${T.sentence}\n\nname\tqty\n${T.rows.map(([n, q]) => `${n}\t${q}`).join('\n')}\n`;
const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${T.title}</title><meta name="author" content="${T.author}"></head>
<body><h1>${T.title}</h1><p>${T.sentence} Hello <b>world</b>.</p>
<table><tr><th>name</th><th>qty</th></tr>${T.rows.map(([n, q]) => `<tr><td>${n}</td><td>${q}</td></tr>`).join('')}</table>
<ul><li>one</li><li>two</li></ul></body></html>
`;
const RTF = `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Helvetica;}}{\\info{\\title ${T.title}}{\\author ${T.author}}}
\\f0\\fs24 {\\b ${T.title}}\\par
${T.sentence}\\par
\\trowd\\cellx2000\\cellx4000 name\\cell qty\\cell\\row
${T.rows.map(([n, q]) => `\\trowd\\cellx2000\\cellx4000 ${n}\\cell ${q}\\cell\\row`).join('\n')}
\\pard Last line.\\par}`;
const TYPST = `#set document(title: "${T.title}", author: "${T.author}")
= ${T.title}

${T.sentence}

#table(columns: 2, [name], [qty], ${T.rows.map(([n, q]) => `[${n}], [${q}]`).join(', ')})
`;

const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const CORE = `${xml}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${T.title}</dc:title><dc:creator>${T.author}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">2024-01-02T03:04:05Z</dcterms:created></cp:coreProperties>`;
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const rels = (...r) => `${xml}<Relationships xmlns="${PKG}">${r.map(([id, t, tg]) => `<Relationship Id="${id}" Type="${t.startsWith('http') ? t : REL + t}" Target="${tg}"/>`).join('')}</Relationships>`;
const CORE_REL = 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties';
const ctypes = (over) => `${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>${over.map(([p, c]) => `<Override PartName="${p}" ContentType="${c}"/>`).join('')}</Types>`;

function docx() {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const p = (t, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>`;
  const cell = (t) => `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${p(t)}</w:tc>`;
  const row = (a, b) => `<w:tr>${cell(a)}${cell(b)}</w:tr>`;
  const body = [p(T.title, 'Heading1'), p(T.sentence),
    `<w:tbl><w:tblPr><w:tblW w:w="4800" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${row('name', 'qty')}${T.rows.map(([n, q]) => row(n, String(q))).join('')}</w:tbl>`,
    p('Last line.')].join('');
  const styles = `${xml}<w:styles ${W}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style></w:styles>`;
  const wml = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
  return zip([
    ['[Content_Types].xml', ctypes([['/word/document.xml', `${wml}document.main+xml`], ['/word/styles.xml', `${wml}styles+xml`]])],
    ['_rels/.rels', rels(['rId1', 'officeDocument', 'word/document.xml'], ['rId2', CORE_REL, 'docProps/core.xml'])],
    ['docProps/core.xml', CORE],
    ['word/_rels/document.xml.rels', rels(['rIdS', 'styles', 'styles.xml'])],
    ['word/document.xml', `${xml}<w:document ${W}><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`],
    ['word/styles.xml', styles],
  ]);
}

const ODF_NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:office_ooo="http://openoffice.org/2004/office"';
const ODF_META = `<?xml version="1.0" encoding="UTF-8"?><office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="1.3"><office:meta><dc:title>${T.title}</dc:title><dc:creator>${T.author}</dc:creator><meta:initial-creator>${T.author}</meta:initial-creator><meta:creation-date>2024-01-02T03:04:05</meta:creation-date></office:meta></office:document-meta>`;
function odf(mime, bodyTag, inner) {
  return zip([
    ['mimetype', mime, { store: true }],
    ['META-INF/manifest.xml', `<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="${mime}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/></manifest:manifest>`],
    ['meta.xml', ODF_META],
    ['content.xml', `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${ODF_NS} office:version="1.3"><office:body><office:${bodyTag}>${inner}</office:${bodyTag}></office:body></office:document-content>`],
  ]);
}
const odfCell = (v) => (typeof v === 'number' ? `<table:table-cell office:value-type="float" office:value="${v}"><text:p>${v}</text:p></table:table-cell>` : `<table:table-cell office:value-type="string"><text:p>${esc(v)}</text:p></table:table-cell>`);
const odfTable = (name) => `<table:table table:name="${name}"><table:table-column table:number-columns-repeated="2"/><table:table-row>${odfCell('name')}${odfCell('qty')}</table:table-row>${T.rows.map(([n, q]) => `<table:table-row>${odfCell(n)}${odfCell(q)}</table:table-row>`).join('')}</table:table>`;
const odt = () => odf('application/vnd.oasis.opendocument.text', 'text', `<text:h text:outline-level="1">${T.title}</text:h><text:p>${T.sentence}</text:p>${odfTable('T')}<text:p>Last line.</text:p>`);
const ods = () => odf('application/vnd.oasis.opendocument.spreadsheet', 'spreadsheet', odfTable('Fruit'));
const odp = () => odf('application/vnd.oasis.opendocument.presentation', 'presentation',
  [T.title, T.sentence].map((t, i) => `<draw:page draw:name="page${i + 1}"><draw:frame svg:x="2cm" svg:y="2cm" svg:width="20cm" svg:height="3cm"><draw:text-box><text:p>${t}</text:p></draw:text-box></draw:frame></draw:page>`).join(''));

function xlsx() {
  const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const sml = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const col = ['A', 'B'];
  const c = (v, ref) => (typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`);
  const rows = [['name', 'qty'], ...T.rows].map((r, i) => `<row r="${i + 1}">${r.map((v, j) => c(v, `${col[j]}${i + 1}`)).join('')}</row>`).join('');
  return zip([
    ['[Content_Types].xml', ctypes([['/xl/workbook.xml', `${sml}sheet.main+xml`], ['/xl/worksheets/sheet1.xml', `${sml}worksheet+xml`]])],
    ['_rels/.rels', rels(['rId1', 'officeDocument', 'xl/workbook.xml'], ['rId2', CORE_REL, 'docProps/core.xml'])],
    ['docProps/core.xml', CORE],
    ['xl/workbook.xml', `${xml}<workbook xmlns="${S}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Fruit" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', rels(['rId1', 'worksheet', 'worksheets/sheet1.xml'])],
    ['xl/worksheets/sheet1.xml', `${xml}<worksheet xmlns="${S}"><sheetData>${rows}</sheetData></worksheet>`],
  ]);
}

function pptx() {
  const P = 'http://schemas.openxmlformats.org/presentationml/2006/main', A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const ns = `xmlns:a="${A}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="${P}"`;
  const pml = 'application/vnd.openxmlformats-officedocument.presentationml.';
  const tree = (inner = '') => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${inner}</p:spTree></p:cSld>`;
  const slide = (t) => `${xml}<p:sld ${ns}>${tree(`<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="8229600" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="3200"/><a:t>${esc(t)}</a:t></a:r></a:p></p:txBody></p:sp>`)}</p:sld>`;
  return zip([
    ['[Content_Types].xml', ctypes([['/ppt/presentation.xml', `${pml}presentation.main+xml`], ['/ppt/slides/slide1.xml', `${pml}slide+xml`], ['/ppt/slides/slide2.xml', `${pml}slide+xml`], ['/ppt/slideLayouts/slideLayout1.xml', `${pml}slideLayout+xml`], ['/ppt/slideMasters/slideMaster1.xml', `${pml}slideMaster+xml`]])],
    ['_rels/.rels', rels(['rId1', 'officeDocument', 'ppt/presentation.xml'], ['rId2', CORE_REL, 'docProps/core.xml'])],
    ['docProps/core.xml', CORE],
    ['ppt/presentation.xml', `${xml}<p:presentation ${ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`],
    ['ppt/_rels/presentation.xml.rels', rels(['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'slide', 'slides/slide1.xml'], ['rId3', 'slide', 'slides/slide2.xml'])],
    ['ppt/slideMasters/slideMaster1.xml', `${xml}<p:sldMaster ${ns}>${tree()}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', rels(['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'])],
    ['ppt/slideLayouts/slideLayout1.xml', `${xml}<p:sldLayout ${ns}>${tree()}</p:sldLayout>`],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels(['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml'])],
    ['ppt/slides/slide1.xml', slide(T.title)],
    ['ppt/slides/_rels/slide1.xml.rels', rels(['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'])],
    ['ppt/slides/slide2.xml', slide(T.sentence)],
    ['ppt/slides/_rels/slide2.xml.rels', rels(['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'])],
  ]);
}

function epub() {
  const xhtml = `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${T.title}</title></head><body><h1>${T.title}</h1><p>${T.sentence}</p><table><tr><th>name</th><th>qty</th></tr>${T.rows.map(([n, q]) => `<tr><td>${n}</td><td>${q}</td></tr>`).join('')}</table></body></html>`;
  return zip([
    ['mimetype', 'application/epub+zip', { store: true }],
    ['META-INF/container.xml', `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`],
    ['OEBPS/content.opf', `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:00000000-0000-4000-8000-000000004417</dc:identifier><dc:title>${T.title}</dc:title><dc:creator>${T.author}</dc:creator><dc:language>en</dc:language><meta property="dcterms:modified">2024-01-02T03:04:05Z</meta></metadata><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine><itemref idref="c1"/></spine></package>`],
    ['OEBPS/nav.xhtml', `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">${T.title}</a></li></ol></nav></body></html>`],
    ['OEBPS/ch1.xhtml', xhtml],
  ]);
}

/** Two pages, Helvetica, an Info dictionary with Title, Author and CreationDate. */
function pdf() {
  const objs = [];
  const add = (b) => { objs.push(b); return objs.length; };
  const catalog = add(''); const pages = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const page = (lines) => {
    const content = `BT /F1 18 Tf 72 700 Td 26 TL ${lines.map((l, i) => `${i ? 'T* ' : ''}(${l}) Tj`).join(' ')} ET\n`;
    const c = add(`<< /Length ${content.length} >>\nstream\n${content}endstream`);
    return add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`);
  };
  const kids = [page([T.title, T.sentence, 'name qty', ...T.rows.map(([n, q]) => `${n} ${q}`)]), page(['Second page.'])];
  objs[pages - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
  const info = add(`<< /Title (${T.title}) /Author (${T.author}) /CreationDate (D:20240102030405Z) >>`);
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/* ------------------------------------------------------------ images */
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = ~0; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
/** RGB pixels of the quadrant picture. */
function quadPixels(w = T.w, h = T.h) {
  const px = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const q = T.quads[(y < h / 2 ? 0 : 2) + (x < w / 2 ? 0 : 1)];
    px.set(q, (y * w + x) * 3);
  }
  return px;
}
/** The quadrant picture as a Photoshop file: 8-bit RGB, one layer, composite PackBits-compressed (what Photoshop
 *  saves with Maximize Compatibility), a 300 dpi resolution resource. */
export function psd(w = T.w, h = T.h) {
  const px = quadPixels(w, h);
  const be16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v); return b; };
  const be32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; };
  const res = Buffer.concat([Buffer.from('8BIM', 'latin1'), be16(0x03ed), Buffer.alloc(2), be32(16), be32(300 << 16), be16(1), be16(1), be32(300 << 16), be16(1), be16(1)]);
  const counts = []; const rows = [];
  for (let c = 0; c < 3; c++) for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(w);
    for (let x = 0; x < w; x++) row[x] = px[(y * w + x) * 3 + c];
    // Runs of equal bytes as repeats, anything else as literals (at most 128 bytes each).
    const enc = []; let i = 0;
    while (i < w) {
      let n = 1; while (i + n < w && n < 128 && row[i + n] === row[i]) n++;
      if (n >= 3) { enc.push(257 - n, row[i]); i += n; continue; }
      let j = i; while (j < w && j - i < 128 && !(j + 2 < w && row[j] === row[j + 1] && row[j] === row[j + 2])) j++;
      enc.push(j - i - 1, ...row.subarray(i, j)); i = j;
    }
    counts.push(be16(enc.length)); rows.push(Buffer.from(enc));
  }
  return Buffer.concat([Buffer.from('8BPS', 'latin1'), be16(1), Buffer.alloc(6), be16(3), be32(h), be32(w), be16(8), be16(3),
    be32(0), be32(res.length), res, be32(0), be16(1), ...counts, ...rows]);
}
function pngChunk(type, data) {
  const t = Buffer.from(type, 'latin1');
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}
function png() {
  const { w, h } = T;
  const px = quadPixels();
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) px.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const text = (k, v) => pngChunk('tEXt', Buffer.from(`${k}\0${v}`, 'latin1'));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), pngChunk('IHDR', ihdr), text('Title', T.title), text('Author', T.author),
    pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}
/** An EXIF APP1 segment: Orientation, Artist and DateTime in IFD0 (big-endian TIFF). */
function exifApp1(orientation) {
  const entries = [];
  const extra = [];
  const ascii = (s) => Buffer.from(`${s}\0`, 'latin1');
  const artist = ascii(T.author); const date = ascii('2024:01:02 03:04:05');
  const count = 3;
  const ifdSize = 2 + count * 12 + 4;
  let off = 8 + ifdSize;
  const ent = (tag, type, n, valueOrOffset) => { const b = Buffer.alloc(12); b.writeUInt16BE(tag, 0); b.writeUInt16BE(type, 2); b.writeUInt32BE(n, 4); if (type === 3 && n === 1) b.writeUInt16BE(valueOrOffset, 8); else b.writeUInt32BE(valueOrOffset, 8); entries.push(b); };
  ent(0x0112, 3, 1, orientation);
  ent(0x0132, 2, date.length, off); extra.push(date); off += date.length;
  ent(0x013b, 2, artist.length, off); extra.push(artist); off += artist.length;
  const ifd = Buffer.concat([Buffer.from([0, count]), ...entries, Buffer.alloc(4)]);
  const tiff = Buffer.concat([Buffer.from('MM\0*', 'latin1'), Buffer.from([0, 0, 0, 8]), ifd, ...extra]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]); head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}
/** Insert an APP1 right after SOI (dropping a JFIF APP0 keeps EXIF first, as cameras write it). */
function withExif(jpeg, orientation) {
  let rest = jpeg.subarray(2);
  if (rest[0] === 0xff && rest[1] === 0xe0) rest = rest.subarray(2 + rest.readUInt16BE(2));
  return Buffer.concat([jpeg.subarray(0, 2), exifApp1(orientation), rest]);
}
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="${T.w}" height="${T.h}" viewBox="0 0 ${T.w} ${T.h}"><title>${T.title}</title>${T.quads.map((c, i) => `<rect x="${(i % 2) * T.w / 2}" y="${Math.floor(i / 2) * T.h / 2}" width="${T.w / 2}" height="${T.h / 2}" fill="rgb(${c.join(',')})"/>`).join('')}</svg>`;

/* ------------------------------------------------------------ data */
const CSV = `name,qty\n${T.rows.map(([n, q]) => `${n},${q}`).join('\n')}\n`;
const TSV = CSV.replace(/,/g, '\t');
const recs = T.rows.map(([name, qty]) => ({ name, qty }));
const JSON_ = `${JSON.stringify(recs, null, 2)}\n`;
const NDJSON = recs.map((r) => JSON.stringify(r)).join('\n') + '\n';
const YAML = recs.map((r) => `- name: ${r.name}\n  qty: ${r.qty}`).join('\n') + '\n';
const TOML = recs.map((r) => `[[rows]]\nname = "${r.name}"\nqty = ${r.qty}\n`).join('\n');
const XML = `<?xml version="1.0" encoding="UTF-8"?>\n<rows>${recs.map((r) => `<row><name>${r.name}</name><qty>${r.qty}</qty></row>`).join('')}</rows>\n`;

/* ------------------------------------------------------------ make */
/** Engine-made fixtures: [name, from, format]. Made in the page before the matrix. */
export const DERIVED = [
  ['photo.webp', 'photo.png', 'webp'], ['photo.ico', 'photo.png', 'ico'], ['photo.qoi', 'photo.png', 'qoi'],
  ['pack.7z', 'pack.zip', '7z'], ['pack.tar.zst', 'pack.zip', 'tzst'], ['report.md.zst', 'report.md.gz', 'zstd'],
  ['font.woff', 'font.ttf', 'woff'], ['font.woff2', 'font.ttf', 'woff2'],
];

/** Writes every fixture into `dir`. Returns {dir, skipped: [reasons]}. Needs ffmpeg for audio/video/AVIF/GIF/TIFF, python3 for tar.* */
export function makeFixtures(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const w = (n, d) => fs.writeFileSync(path.join(dir, n), d);
  const skipped = [];
  w('report.md', MD); w('notes.txt', TXT); w('page.html', HTML); w('letter.rtf', RTF); w('report.typ', TYPST);
  w('report.docx', docx()); w('report.odt', odt()); w('report.epub', epub()); w('report.pdf', pdf());
  w('deck.pptx', pptx()); w('deck.odp', odp());
  w('book.csv', CSV); w('book.tsv', TSV); w('book.xlsx', xlsx()); w('book.ods', ods());
  w('data.json', JSON_); w('data.ndjson', NDJSON); w('data.yaml', YAML); w('data.toml', TOML); w('data.xml', XML);
  w('logo.svg', SVG); w('photo.png', png());
  // A portable pixmap is the ffmpeg input for the other rasters (exact colours, no PNG text chunks to carry over).
  w('quad.ppm', Buffer.concat([Buffer.from(`P6\n${T.w} ${T.h}\n255\n`, 'latin1'), quadPixels()]));
  const font = path.join(repo, 'crates/oxi-render/assets/fonts/Carlito-Regular.ttf');
  if (fs.existsSync(font)) fs.copyFileSync(font, path.join(dir, 'font.ttf')); else skipped.push('font.ttf: Carlito not found');

  const ffmpeg = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find((p) => fs.existsSync(p));
  // ff(name, args, fallbackArgs?): the fallback runs (and only its failure is reported) when the first encoder is missing.
  const ff = (name, args, fallback) => {
    if (!ffmpeg) { skipped.push(`${name}: no ffmpeg`); return false; }
    for (const a of fallback ? [args, fallback] : [args]) {
      const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...a, name], { cwd: dir, encoding: 'utf8' });
      if (r.status === 0) return true;
      if (a !== args || !fallback) skipped.push(`${name}: ${String(r.stderr).split('\n')[0].slice(0, 160)}`);
    }
    return false;
  };
  const pic = ['-i', 'quad.ppm', '-frames:v', '1'];
  if (ff('plain.jpg', [...pic, '-q:v', '2'])) {
    w('photo.jpg', withExif(fs.readFileSync(path.join(dir, 'plain.jpg')), 6));
    fs.rmSync(path.join(dir, 'plain.jpg'));
  }
  ff('photo.bmp', pic);
  ff('photo.tiff', pic);
  ff('photo.avif', [...pic, '-c:v', 'libsvtav1', '-pix_fmt', 'yuv420p', '-crf', '20']);
  ff('anim.gif', ['-loop', '1', '-t', '1', '-framerate', '10', '-i', 'quad.ppm', '-vf', 'split[a][b];[a]palettegen=max_colors=16[p];[b][p]paletteuse']);
  if (fs.existsSync(path.join(dir, 'photo.png'))) {
    const r = spawnSync('sips', ['-s', 'format', 'heic', 'photo.png', '--out', 'photo.heic'], { cwd: dir, encoding: 'utf8' });
    if (r.status !== 0) skipped.push('photo.heic: needs macOS sips');
  }
  const tags = ['-metadata', `title=${T.audioTitle}`, '-metadata', `artist=${T.artist}`, '-metadata', 'date=2024'];
  const tone = ['-f', 'lavfi', '-i', `sine=frequency=${T.tone}:duration=${T.seconds}:sample_rate=44100`, '-af', 'volume=4', '-ac', '2', ...tags];
  ff('tone.wav', tone);
  ff('tone.flac', tone);
  ff('tone.ogg', [...tone, '-c:a', 'libvorbis'], [...tone, '-c:a', 'vorbis', '-strict', '-2']);
  ff('tone.opus', [...tone, '-c:a', 'libopus']);
  ff('tone.mp3', [...tone, '-c:a', 'libmp3lame', '-id3v2_version', '3']);
  ff('tone.m4a', [...tone, '-c:a', 'aac']);
  ff('tone.aac', [...tone, '-c:a', 'aac', '-f', 'adts']);
  const d = T.videoSeconds;
  const av = ['-loop', '1', '-t', String(d), '-framerate', '10', '-i', 'quad.ppm', '-f', 'lavfi', '-i', `sine=frequency=${T.tone}:duration=${d}:sample_rate=48000`, '-t', String(d), '-metadata', `title=${T.title}`];
  const h264 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '10', '-c:a', 'aac'];
  const vp9 = ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p', '-b:v', '200k', '-c:a', 'libopus'];
  ff('clip.mp4', [...av, ...h264]);
  ff('clip.mov', [...av, ...h264]);
  ff('clip.mkv', [...av, ...h264]);
  ff('clip.webm', [...av, ...vp9]);
  // Inputs common converters take that the site lists only once convert.js knows them: Netpbm, TGA (ffmpeg writes
  // it run-length encoded), Photoshop, and Excel 97-2003 written by LibreOffice (an independent BIFF8 writer).
  fs.renameSync(path.join(dir, 'quad.ppm'), path.join(dir, 'photo.ppm'));
  ff('photo.tga', ['-i', 'photo.ppm', '-frames:v', '1']);
  w('photo.psd', psd());
  const soffice = ['/opt/homebrew/bin/soffice', '/usr/local/bin/soffice', '/usr/bin/soffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice'].find((p) => fs.existsSync(p));
  // Word 97-2003 too, from the same DOCX the other document checks read.
  for (const [src, fmt, out] of [['book.xlsx', 'xls', 'book.xls'], ['report.docx', 'doc:MS Word 97', 'report.doc']]) {
    if (!soffice) { skipped.push(`${out}: no LibreOffice (soffice)`); continue; }
    const profile = fs.mkdtempSync(path.join(dir, 'lo-'));
    const r = spawnSync(soffice, [`-env:UserInstallation=file://${profile}`, '--headless', '--convert-to', fmt, src], { cwd: dir, encoding: 'utf8', timeout: 180000 });
    fs.rmSync(profile, { recursive: true, force: true });
    if (r.status !== 0 || !fs.existsSync(path.join(dir, out))) skipped.push(`${out}: soffice failed ${String(r.stderr).slice(0, 160)}`);
  }

  const py = spawnSync('python3', ['-I', '-c', `
import zipfile, tarfile, gzip, bz2, lzma, io, os, sys, time
os.chdir(sys.argv[1]); mt = int(sys.argv[2]); sentence = sys.argv[3]
files = {'readme.txt': (sentence + '\\n').encode(), 'data/book.csv': open('book.csv','rb').read()}
with zipfile.ZipFile('pack.zip', 'w', zipfile.ZIP_DEFLATED) as z:
    for n, d in files.items():
        i = zipfile.ZipInfo(n, time.gmtime(mt)[:6]); i.compress_type = zipfile.ZIP_DEFLATED; z.writestr(i, d)
for name, mode in [('pack.tar', 'w'), ('pack.tar.gz', 'w:gz'), ('pack.tar.bz2', 'w:bz2'), ('pack.tar.xz', 'w:xz')]:
    with tarfile.open(name, mode) as t:
        for n, d in files.items():
            i = tarfile.TarInfo(n); i.size = len(d); i.mtime = mt; i.mode = 0o644; t.addfile(i, io.BytesIO(d))
data = open('report.md','rb').read()
open('report.md.gz','wb').write(gzip.compress(data, mtime=mt))
open('report.md.bz2','wb').write(bz2.compress(data))
open('report.md.xz','wb').write(lzma.compress(data))
`, dir, String(T.mtime), T.sentence], { encoding: 'utf8' });
  if (py.status !== 0) skipped.push(`archives (python3): ${String(py.stderr).slice(0, 200)}`);
  return { dir, skipped };
}

if (process.argv[1] && process.argv[1].endsWith('convert-matrix-fixtures.mjs')) {
  const out = makeFixtures(process.argv[2] || fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'oxi-cm-fx-')));
  console.log(out.dir, out.skipped);
}
