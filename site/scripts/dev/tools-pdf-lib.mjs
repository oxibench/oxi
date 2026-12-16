// Helpers for the PDF tool tests (tools-pdf*.mjs): fixture PDFs written here (not by the site), an independent
// PDF reader for checking outputs (page count, rotation, sizes, text, images), a zip reader, and page helpers.
import zlib from 'node:zlib';

/* ------------------------------------------------------------------ fixtures */
/** pages: [{ text: string | string[], w?, h?, rotate? }]. Classic xref, uncompressed content, Helvetica. */
export function mkPdf(pages, { encrypt = false, title } = {}) {
  const objs = [];
  const add = (body) => { objs.push(body); return objs.length; };
  const catalog = add('');
  const pagesObj = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const kids = [];
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
    .replace(/[^\x20-\x7e]/g, (c) => `\\${c.charCodeAt(0).toString(8).padStart(3, '0')}`);
  for (const p of pages) {
    const lines = Array.isArray(p.text) ? p.text : [p.text];
    const content = `BT /F1 24 Tf 72 ${(p.h || 792) - 100} Td 28 TL ${lines.map((l, i) => `${i ? 'T* ' : ''}(${esc(l)}) Tj`).join(' ')} ET\n`;
    const c = add(`<< /Length ${content.length} >>\nstream\n${content}endstream`);
    const page = add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${p.w || 612} ${p.h || 792}]${p.rotate ? ` /Rotate ${p.rotate}` : ''} /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`);
    kids.push(page);
  }
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  let info = null;
  if (title) info = add(`<< /Title (${esc(title)}) >>`);
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R${info ? ` /Info ${info} 0 R` : ''}${encrypt ? ' /Encrypt << /Filter /Standard /V 1 /R 2 /O (aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) /U (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb) /P -4 >>' : ''} >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/* ------------------------------------------------------------------ an independent reader */
const unesc = (s) => s.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, g) => {
  if (/^[0-7]+$/.test(g)) return String.fromCharCode(parseInt(g, 8));
  return { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' }[g];
});

export function readPdf(buf) {
  const s = Buffer.from(buf).toString('latin1');
  const objs = new Map();
  const re = /(\d+) (\d+) obj\b([\s\S]*?)endobj/g;
  let m;
  while ((m = re.exec(s))) objs.set(Number(m[1]), m[3]);
  const streamOf = (n) => {
    const body = objs.get(n);
    if (body === undefined) return '';
    const i = body.indexOf('stream');
    if (i < 0) return '';
    let a = i + 6;
    if (body[a] === '\r') a++;
    if (body[a] === '\n') a++;
    let data = Buffer.from(body.slice(a, body.lastIndexOf('endstream')), 'latin1');
    if (/\/FlateDecode/.test(body.slice(0, i))) { try { data = zlib.inflateSync(data); } catch { data = Buffer.alloc(0); } }
    return data.toString('latin1');
  };
  const root = (() => { const t = /\/Root (\d+) 0 R/.exec(s.slice(s.lastIndexOf('trailer'))); return t ? Number(t[1]) : null; })();
  const dictOf = (n) => { const b = objs.get(n) || ''; const i = b.indexOf('stream'); return i < 0 ? b : b.slice(0, i); };
  const inherited = (n, key) => {
    for (let k = n, d = 0; k && d < 20; d++) {
      const dict = dictOf(k);
      const r = new RegExp(`/${key}\\s*(\\[[^\\]]*\\]|-?\\d+(?:\\.\\d+)?)`).exec(dict);
      if (r) return r[1];
      const p = /\/Parent (\d+) 0 R/.exec(dict);
      k = p ? Number(p[1]) : 0;
    }
    return null;
  };
  const pageIds = [];
  const walk = (n, depth = 0) => {
    if (depth > 30) return;
    const d = dictOf(n);
    if (/\/Type\s*\/Pages\b/.test(d)) {
      const kids = /\/Kids\s*\[([^\]]*)\]/.exec(d);
      for (const k of (kids ? kids[1] : '').matchAll(/(\d+) 0 R/g)) walk(Number(k[1]), depth + 1);
    } else pageIds.push(n);
  };
  const cat = root ? dictOf(root) : '';
  const pr = /\/Pages (\d+) 0 R/.exec(cat);
  if (pr) walk(Number(pr[1]));
  const pages = pageIds.map((id) => {
    const d = dictOf(id);
    const mb = (inherited(id, 'MediaBox') || '[0 0 0 0]').replace(/[\[\]]/g, '').trim().split(/\s+/).map(Number);
    const rot = Number(inherited(id, 'Rotate') || 0);
    const cm = /\/Contents\s*(\[[^\]]*\]|\d+ 0 R)/.exec(d);
    const cids = cm ? [...cm[1].matchAll(/(\d+) 0 R/g)].map((x) => Number(x[1])) : [];
    const content = cids.map(streamOf).join('\n');
    const runs = [];
    let x = 0, y = 0;
    for (const t of content.matchAll(/(?:(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) Tm)|(?:(-?[\d.]+) (-?[\d.]+) Td)|\(((?:\\.|[^\\()])*)\) ?Tj/g)) {
      if (t[5] !== undefined) { x = Number(t[5]); y = Number(t[6]); }
      else if (t[7] !== undefined) { x = Number(t[7]); y = Number(t[8]); }
      else runs.push({ text: unesc(t[9]), x, y });
    }
    const w = mb[2] - mb[0], h = mb[3] - mb[1];
    const images = [...(d + [...(/\/XObject\s*<<([^>]*)>>/.exec(d) || [])].join(' ')).matchAll(/\/Subtype\s*\/Image/g)].length;
    return { id, w, h, rotate: ((rot % 360) + 360) % 360, text: runs.map((r) => r.text).join('\n'), runs, content, mediabox: mb };
  });
  const images = [...objs.entries()].filter(([, b]) => /\/Subtype\s*\/Image\b/.test(b.slice(0, 600))).map(([id, b]) => ({
    id, w: Number((/\/Width (\d+)/.exec(b) || [])[1]), h: Number((/\/Height (\d+)/.exec(b) || [])[1]), filter: (/\/Filter\s*\/?(\w+)/.exec(b) || [])[1],
  }));
  return { pages, images, text: pages.map((p) => p.text).join('\n'), header: s.slice(0, 8), tail: s.slice(-12), objCount: objs.size, raw: s };
}

/* ------------------------------------------------------------------ zip (stored or deflated) */
export function unzip(buf) {
  const b = Buffer.from(buf);
  let e = b.length - 22;
  while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip');
  const n = b.readUInt16LE(e + 10);
  let p = b.readUInt32LE(e + 16);
  const out = [];
  for (let i = 0; i < n; i++) {
    const method = b.readUInt16LE(p + 10), csize = b.readUInt32LE(p + 20), nl = b.readUInt16LE(p + 28), el = b.readUInt16LE(p + 30), cl = b.readUInt16LE(p + 32), off = b.readUInt32LE(p + 42);
    const name = b.slice(p + 46, p + 46 + nl).toString('utf8');
    const lnl = b.readUInt16LE(off + 26), lel = b.readUInt16LE(off + 28);
    const raw = b.slice(off + 30 + lnl + lel, off + 30 + lnl + lel + csize);
    out.push({ name, data: method === 0 ? raw : zlib.inflateRawSync(raw) });
    p += 46 + nl + el + cl;
  }
  return out;
}

/* ------------------------------------------------------------------ page helpers */
export const b64 = (buf) => Buffer.from(buf).toString('base64');

/** Install blob capture: every Blob given to URL.createObjectURL is remembered (results, downloads). */
export async function hookBlobs(p) {
  await p.ev(`(() => { if (window.__blobs) return; window.__blobs = []; const o = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (b) => { try { window.__blobs.push(b); } catch (e) {} return o(b); }; })()`);
}
export const clearBlobs = (p) => p.ev('window.__blobs.length = 0');
/** The captured blobs whose type matches, as Buffers. */
export async function blobs(p, typeRe) {
  const list = await p.ev(`(async () => { const out = []; for (const b of window.__blobs) { if (!${typeRe}.test(b.type)) continue;
    const u = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192));
    out.push({ type: b.type, b64: btoa(s) }); } return out; })()`);
  return list.map((x) => ({ type: x.type, buf: Buffer.from(x.b64, 'base64') }));
}
export const pdfBlobs = async (p) => (await blobs(p, '/^application\\/pdf$/')).map((x) => x.buf);

/** Drop files on the page the way a user does (the shell routes them to the tool's drop zone). */
export async function dropFiles(p, files) {
  const data = files.map((f) => ({ name: f.name, type: f.type || 'application/pdf', b64: b64(f.data) }));
  await p.ev(`(() => { const dt = new DataTransfer(); for (const f of ${JSON.stringify(data)}) { const u = Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)); dt.items.add(new File([u], f.name, { type: f.type })); }
    const t = document.querySelector('.sx-th'); t.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
    t.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); })()`);
}

export async function openTool(p, base, id, { width, mobile } = {}) {
  await p.go(`${base}?mode=simple#/`, 500);
  await p.ev('location.hash = "#/t/' + id + '"');
  await p.sleep(700);
  await hookBlobs(p);
}
export const click = (p, sel) => p.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.click(); return true; })()`);
export const text = (p, sel) => p.ev(`document.querySelector(${JSON.stringify(sel)})?.innerText || ''`);
export const setValue = (p, sel, v) => p.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.value = ${JSON.stringify(String(v))}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
export const railBtn = (p) => p.ev(`(() => { const b = document.querySelector('.sx-act--rail'); return b ? { label: b.querySelector('.sx-act__t').textContent, disabled: b.disabled } : null; })()`);
export async function run(p) {
  await p.ev(`document.querySelector('.sx-act--rail').click()`);
  for (let i = 0; i < 120; i++) {
    await p.sleep(150);
    const busy = await p.ev(`document.querySelector('.sx-act--rail')?.classList.contains('is-busy') || false`);
    if (!busy) break;
  }
  await p.sleep(250);
}
export const status = (p) => p.ev(`(() => { const s = document.querySelector('.sx-status'); return s && !s.hidden ? s.innerText : ''; })()`);
export const resultNames = (p) => p.ev(`[...document.querySelectorAll('.sx-wb__res .sx-res__name')].map((e) => e.textContent)`);
export const legacyPanels = (p) => p.ev(`document.querySelectorAll('.sx-panel:not(.sx-sec)').length`);

/** Run the Rust engine in the page on bytes: the engine's own text/pages as a second opinion. */
export async function engineProbe(p, buf, tool = 'pdf.extract-text', opts = {}) {
  return p.ev(`(async () => { const B = window.OXI_WASM_BRIDGE; const { client } = await B.getClient(); const m = await B.loadManifest(); const mod = B.pickModule(m, { tools: [${JSON.stringify(tool)}] });
    const u = Uint8Array.from(atob(${JSON.stringify(b64(buf))}), (c) => c.charCodeAt(0));
    const res = await client.run({ pipeline: { steps: [{ tool: ${JSON.stringify(tool)}, opts: ${JSON.stringify(opts)} }] } }, [{ name: 'in.pdf', data: u.buffer }], { module: mod.name }).result;
    const outs = (res.outputs || []).filter((o) => o.data); const f = res.summary && res.summary.failures && res.summary.failures[0];
    return { ok: outs.length > 0, text: outs.length ? new TextDecoder().decode(outs[0].data) : '', count: outs.length, error: f ? f.code + ': ' + f.message : '' }; })()`);
}
