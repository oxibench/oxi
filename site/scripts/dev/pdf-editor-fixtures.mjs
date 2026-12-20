// PDF fixtures for the PDF editor tests, written byte by byte here (never a user's file, never downloaded).

/** Joins numbered objects into a PDF with a correct cross-reference table. objs: { num: 'body' }, root: catalog number. */
export function pdfFromObjects(objs, root) {
  const nums = Object.keys(objs).map(Number).sort((a, b) => a - b);
  const max = nums[nums.length - 1];
  let out = '%PDF-1.7\n%\xe2\xe3\xcf\xd3\n';
  const offs = new Map();
  for (const n of nums) {
    offs.set(n, Buffer.byteLength(out, 'latin1'));
    out += `${n} 0 obj\n${objs[n]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${max + 1}\n0000000000 65535 f \n`;
  for (let n = 1; n <= max; n++) out += offs.has(n) ? `${String(offs.get(n)).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n';
  out += `trailer\n<< /Size ${max + 1} /Root ${root} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
const stream = (dict, data) => `<< ${dict} /Length ${Buffer.byteLength(data, 'latin1')} >>\nstream\n${data}\nendstream`;

/**
 * A two-page form: text "name" (12 pt, max 40), multi-line "notes", checkbox "subscribe", radio group "plan"
 * (basic / pro), combo "country" (with an export value that differs from its label), read-only "ref",
 * "person.email" on page 2 (a field inside a parent field) and a push button (nothing to fill).
 * `hostile`: adds a Kids loop, a broken rectangle and a field without a name; the good fields stay.
 */
export function formPdf({ hostile = false } = {}) {
  const W = '/Type /Annot /Subtype /Widget';
  const label = (x, y, t) => `BT /F1 11 Tf ${x} ${y} Td (${t}) Tj ET`;
  const page1 = [label(60, 706, 'Full name'), label(60, 666, 'Notes'), label(60, 562, 'Subscribe'), label(60, 522, 'Plan'), label(170, 522, 'Basic'), label(230, 522, 'Pro'), label(60, 466, 'Country'), label(60, 426, 'Reference'), 'BT /F1 18 Tf 60 750 Td (Membership form) Tj ET'].join('\n');
  const page2 = [label(60, 706, 'Email'), 'BT /F1 18 Tf 60 750 Td (Page two) Tj ET'].join('\n');
  const objs = {
    1: '<< /Type /Catalog /Pages 2 0 R /AcroForm 3 0 R >>',
    2: '<< /Type /Pages /Kids [4 0 R 5 0 R] /Count 2 >>',
    3: `<< /Fields [10 0 R 11 0 R 12 0 R 13 0 R 14 0 R 15 0 R 16 0 R 20 0 R${hostile ? ' 40 0 R 41 0 R 42 0 R' : ''}] /DA (/Helv 0 Tf 0 g) /DR << /Font << /Helv 6 0 R >> >> >>`,
    4: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 6 0 R >> >> /Contents 7 0 R /Annots [10 0 R 11 0 R 12 0 R 21 0 R 22 0 R 14 0 R 15 0 R 20 0 R${hostile ? ' 41 0 R' : ''}] >>`,
    5: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 6 0 R >> >> /Contents 8 0 R /Annots [23 0 R] >>',
    6: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    7: stream('', page1),
    8: stream('', page2),
    10: `<< ${W} /FT /Tx /T (name) /Rect [150 700 400 722] /P 4 0 R /F 4 /DA (/Helv 12 Tf 0 g) /MaxLen 40 >>`,
    11: `<< ${W} /FT /Tx /T (notes) /Ff 4096 /Rect [150 600 400 680] /P 4 0 R /F 4 /DA (/Helv 10 Tf 0 g) >>`,
    12: `<< ${W} /FT /Btn /T (subscribe) /V /Off /AS /Off /Rect [150 556 166 572] /P 4 0 R /F 4 /AP << /N << /Yes 30 0 R /Off 31 0 R >> >> >>`,
    13: '<< /FT /Btn /T (plan) /Ff 49152 /V /Off /Kids [21 0 R 22 0 R] >>',
    21: `<< ${W} /Parent 13 0 R /AS /Off /Rect [150 516 166 532] /P 4 0 R /F 4 /AP << /N << /basic 30 0 R /Off 31 0 R >> >> >>`,
    22: `<< ${W} /Parent 13 0 R /AS /Off /Rect [210 516 226 532] /P 4 0 R /F 4 /AP << /N << /pro 30 0 R /Off 31 0 R >> >> >>`,
    14: `<< ${W} /FT /Ch /T (country) /Ff 131072 /Opt [(Bangladesh) (Canada) [(de) (Germany)]] /V (Canada) /Rect [150 460 300 480] /P 4 0 R /F 4 /DA (/Helv 11 Tf 0 g) >>`,
    15: `<< ${W} /FT /Tx /T (ref) /Ff 1 /V (R-123) /Rect [150 420 300 440] /P 4 0 R /F 4 /DA (/Helv 11 Tf 0 g) >>`,
    16: '<< /T (person) /Kids [23 0 R] >>',
    23: `<< ${W} /FT /Tx /T (email) /Parent 16 0 R /Rect [150 700 400 722] /P 5 0 R /F 4 /DA (/Helv 12 Tf 0 g) >>`,
    20: `<< ${W} /FT /Btn /T (reset) /Ff 65536 /Rect [450 700 520 722] /P 4 0 R /F 4 >>`,
    30: stream('/Type /XObject /Subtype /Form /BBox [0 0 16 16]', '0 g 3 8 m 7 4 l 13 13 l 12 14 l 7 6 l 4 9 l f'),
    31: stream('/Type /XObject /Subtype /Form /BBox [0 0 16 16]', ''),
  };
  if (hostile) {
    objs[40] = '<< /FT /Tx /T (loop) /Kids [40 0 R 43 0 R] >>'; // a field that is its own kid
    objs[43] = '<< /FT /Tx /T (inner) /Kids [40 0 R] >>';
    objs[41] = `<< ${W} /FT /Tx /T (badrect) /Rect [1 (x) /Foo 3] /P 4 0 R >>`;
    objs[42] = `<< ${W} /FT /Tx /Rect [0 0 10 10] >>`; // no name, no page
  }
  return pdfFromObjects(objs, 1);
}
