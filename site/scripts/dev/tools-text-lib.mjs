// Helpers for the text/data/crypto/dev/design/calc tool tests (tools-text*.mjs).
// Every tool is opened at #/t/<id> in a real headless Chrome and fed real input.
export const IDS = {
  data: ['json-format', 'json-minify', 'json-flatten', 'json-diff', 'json-path', 'csv-to-json', 'json-to-csv', 'json-yaml', 'json-toml', 'csv-clean', 'csv-stats'],
  crypto: ['file-compare', 'password-gen', 'passphrase-gen', 'uuid-gen', 'secret-key', 'checksum', 'file-encrypt', 'file-decrypt', 'redact-text'],
  text: ['word-count', 'case-convert', 'slugify', 'line-tools', 'find-replace', 'text-diff', 'text-extract', 'smart-quotes', 'line-numbers', 'fancy-text', 'lorem-ipsum', 'text-clean', 'md-preview', 'html-to-md', 'html-to-text'],
  dev: ['base64', 'url-encode', 'link-cleaner', 'html-entities', 'text-encodings', 'jwt-decode', 'regex-tester', 'sql-format', 'code-minify', 'cron-explain', 'chmod-calc', 'cidr-calc', 'http-status', 'number-base'],
  design: ['color-picker', 'contrast-check', 'color-harmony', 'color-shades', 'css-gradient', 'box-shadow', 'glassmorphism', 'css-clamp', 'px-rem', 'svg-optimize'],
  calc: ['unit-convert', 'byte-size', 'timestamp', 'date-diff', 'aspect-ratio', 'percent-calc', 'loan-calc', 'timer', 'random-picker'],
};
export const ALL_IDS = Object.values(IDS).flat();

export async function openTool(p, base, id) {
  await p.go(`${base}?mode=simple#/`, 450);
  await p.ev(`localStorage.clear(); location.hash = "#/t/${id}"`);
  await p.sleep(650);
  await hookBlobs(p);
}
export const q = (p, sel) => p.ev(`document.querySelector(${JSON.stringify(sel)})?.innerText || ''`);
export const val = (p, sel) => p.ev(`document.querySelector(${JSON.stringify(sel)})?.value ?? ''`);
export const has = (p, sel) => p.ev(`Boolean(document.querySelector(${JSON.stringify(sel)}))`);
export const count = (p, sel) => p.ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
export const setValue = (p, sel, v) => p.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.value = ${JSON.stringify(String(v))}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
export const click = (p, sel) => p.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.click(); return true; })()`);
export const clickText = (p, text, scope = 'main') => p.ev(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(scope)} + ' button, ' + ${JSON.stringify(scope)} + ' [role=button]')].find((x) => x.textContent.trim() === ${JSON.stringify(text)}); if (!b) throw new Error('no button ' + ${JSON.stringify(text)}); b.click(); return true; })()`);
export const check = (p, sel, on) => p.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); if (e.checked !== ${Boolean(on)}) e.click(); return true; })()`);
/** Pick a segmented-control button inside the group whose aria-label is `group`. */
export const seg = (p, group, v) => p.ev(`(() => { const g = [...document.querySelectorAll('.sx-field[role=group]')].find((x) => x.getAttribute('aria-label') === ${JSON.stringify(group)}); const b = g && [...g.querySelectorAll('.sx-seg button')].find((x) => x.dataset.v === ${JSON.stringify(v)}); if (!b) throw new Error('no seg ' + ${JSON.stringify(group)} + '/' + ${JSON.stringify(v)}); b.click(); return true; })()`);
/** Set an option control by its data-opt key (select, number, text, checkbox). */
export const opt = (p, key, v) => p.ev(`(() => { const e = document.querySelector('[data-opt=' + ${JSON.stringify(key)} + ']'); if (!e) throw new Error('no option ' + ${JSON.stringify(key)}); if (e.type === 'checkbox') { if (e.checked !== ${JSON.stringify(Boolean(v))}) e.click(); } else { e.value = ${JSON.stringify(String(v))}; e.dispatchEvent(new Event('input', { bubbles: true })); } return true; })()`);
export const legacyPanels = (p) => p.ev(`document.querySelectorAll('.sx-panel:not(.sx-sec)').length`);
export const status = (p) => p.ev(`(() => { const s = document.querySelector('.sx-status'); return s && !s.hidden ? s.innerText : ''; })()`);
export const wait = async (p, expr, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await p.ev(expr)) return true; await p.sleep(60); } return false; };
/** Type into the main input editor like a user (fires input) and wait for the debounce. */
export async function feed(p, text, key = 'a') {
  // Wait for the page to react, not a fixed time: under load the debounced update can come late,
  // and every later check would then read the previous input's result.
  const snap = `(() => { const o = document.querySelector('[data-tx="out"]'); return (document.querySelector('#sx-tool')?.innerText || '') + '\\u0000' + (o ? o.value ?? o.textContent : ''); })()`;
  const before = await p.ev(snap);
  await setValue(p, `[data-tx="${key}"]`, text);
  await p.sleep(260);
  // Up to 6 s for the first change (a busy machine runs the debounce late), then until two
  // reads 120 ms apart agree, so a half-rendered result is never read.
  const t = Date.now();
  let now = await p.ev(snap);
  while (Date.now() - t < 6000 && now === before) { await p.sleep(60); now = await p.ev(snap); }
  if (now === before) return;
  for (let i = 0; i < 20; i++) { await p.sleep(120); const again = await p.ev(snap); if (again === now) break; now = again; }
}
export const out = (p) => val(p, '[data-tx="out"]');
export const note = (p) => q(p, '[data-tx="note"]');

/* ---- files in, blobs out */
export async function hookBlobs(p) {
  await p.ev(`(() => { if (window.__blobs) return; window.__blobs = []; const o = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (b) => { try { window.__blobs.push(b); } catch (e) {} return o(b); }; })()`);
}
export const clearBlobs = (p) => p.ev('window.__blobs && (window.__blobs.length = 0)');
export async function blobs(p, typeRe = '/./') {
  const list = await p.ev(`(async () => { const out = []; for (const b of window.__blobs || []) { if (!${typeRe}.test(b.type)) continue;
    const u = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192));
    out.push({ type: b.type, b64: btoa(s) }); } return out; })()`);
  return list.map((x) => ({ type: x.type, buf: Buffer.from(x.b64, 'base64') }));
}
/** Drop files on the page the way a user does; `files` = [{ name, type, data: Buffer|string }]. */
export async function dropFiles(p, files) {
  const data = files.map((f) => ({ name: f.name, type: f.type || 'application/octet-stream', b64: Buffer.from(f.data).toString('base64') }));
  await p.ev(`(() => { const dt = new DataTransfer(); for (const f of ${JSON.stringify(data)}) { const u = Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)); dt.items.add(new File([u], f.name, { type: f.type })); }
    const t = document.querySelector('.sx-th'); t.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
    t.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); })()`);
}
/** Click the primary action button in the rail and wait until it is not busy. */
export async function run(p) {
  await p.ev(`document.querySelector('.sx-act--rail').click()`);
  for (let i = 0; i < 160; i++) {
    await p.sleep(120);
    if (!(await p.ev(`document.querySelector('.sx-act--rail')?.classList.contains('is-busy') || false`))) break;
  }
  await p.sleep(250);
}
export const railLabel = (p) => p.ev(`document.querySelector('.sx-act--rail .sx-act__t')?.textContent || ''`);
export const resultNames = (p) => p.ev(`[...document.querySelectorAll('.sx-wb__res .sx-res__name')].map((e) => e.textContent)`);
/** The generated secrets shown by password/passphrase tools: one big box, or a list of rows. */
export const secrets = (p) => p.ev(`(() => { const one = document.querySelector('[data-tx="secret"]'); if (one) return [one.textContent]; return [...document.querySelectorAll('[data-tx="view"] .tx-row__v')].map((e) => e.textContent); })()`);
/** key → value map of a kvView (.tx-row) list inside the output view. */
export const rowsMap = (p) => p.ev(`Object.fromEntries([...document.querySelectorAll('[data-tx="view"] .tx-row')].map((r) => [r.querySelector('.tx-row__k')?.textContent, r.querySelector('.tx-row__v')?.textContent]))`);
export const cells = (p, sel = '.sx-table') => p.ev(`[...document.querySelectorAll(${JSON.stringify(sel)} + ' tbody tr')].map((r) => [...r.children].map((c) => c.textContent))`);
/** Click Download in the output bar and return the captured blob text. */
export async function downloaded(p) {
  await clearBlobs(p);
  await p.ev(`[...document.querySelectorAll('.sx-sec button')].find((b) => b.textContent.trim() === 'Download').click()`);
  await p.sleep(250);
  const b = (await blobs(p))[0];
  return b ? b.buf.toString('utf8') : '';
}
