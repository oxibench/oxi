// PDF editor: filling in AcroForm fields. A two-page form made in code opens on its first page with real inputs
// over the fields; text, multi-line, checkbox, radio, combo and a nested field are filled by typing and clicking;
// undo, "next empty field", session restore; export keeps the form fillable (values read back from the file),
// flattens it on request or when pages were copied or combined (values become page text); removing a page keeps the form and drops that page's
// fields from it; a hostile form opens safely.
// Usage: BASE=http://localhost:8104/ node site/scripts/dev/pdf-editor-forms.mjs
import { startEditor, rect, sleep } from './pdf-editor-harness.mjs';
import { formPdf } from './pdf-editor-fixtures.mjs';

let fails = 0, passes = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  ' + (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 400)}`); if (ok) passes++; else fails++; };

const FORM = [...formPdf()];
let b = await startEditor({ width: 1440, height: 900, clearDb: true, file: FORM });
const ev = (x) => b.ev(x);
const F = (name) => `document.querySelector('.ed-pdf-formlayer [data-fname="${name}"]')`;
const val = (name) => ev(`(() => { const e = ${F(name)}; return e ? (e.type === 'checkbox' || e.type === 'radio' ? e.checked : e.value) : null; })()`);
const PAGE_HELPERS = `(() => {
  /** Field values in a PDF: full name -> /V, read with the PDF core. */
  window.__fields = async (bytes) => {
    const I = OXI_PDF_CORE._internal; const doc = await I.openDoc(bytes); const R = (v) => doc.resolve(v);
    const af = R(doc.catalog().get('AcroForm')); if (!(af instanceof I.PdfDict)) return { acroform: false };
    const str = (v) => { if (v instanceof I.PdfName) return v.v; if (!(v instanceof I.PdfString)) return null; const u = v.bytes; if (u[0] === 0xfe && u[1] === 0xff) { let t = ''; for (let i = 2; i + 1 < u.length; i += 2) t += String.fromCharCode((u[i] << 8) | u[i + 1]); return t; } return Array.from(u).map((c) => String.fromCharCode(c)).join(''); };
    const out = {}; const walk = (r, parent) => { const d = R(r); if (!(d instanceof I.PdfDict)) return; const t = str(R(d.get('T'))); const name = t ? (parent ? parent + '.' + t : t) : parent; if (d.has('V')) out[name] = str(R(d.get('V'))); const k = R(d.get('Kids')); if (Array.isArray(k)) for (const x of k) walk(x, name); };
    const fs = R(af.get('Fields')) || []; for (const r of fs) walk(r, '');
    return { acroform: true, fields: fs.length, need: R(af.get('NeedAppearances')) === true, values: out };
  };
  window.__last = async () => { const d = window.__dl[window.__dl.length - 1]; const bytes = new Uint8Array(await d.blob.arrayBuffer());
    const text = (await OXI_PDF_LIB.extractText(bytes)).pages; const pi = await OXI_PDF_LIB.pageInfo(bytes);
    return { name: d.name, pages: pi.length, text, form: await window.__fields(bytes) }; };
  return true;
})()`;

async function exportWith(setup) {
  const n0 = await ev('window.__dl.length');
  await ev(`[...document.querySelectorAll('.ed-pdf button')].find(x => /^Export/.test(x.textContent.trim())).click()`);
  await b.until(`document.querySelector('dialog[open]')`, 5000, 'export dialog');
  const info = await ev(`(() => { const d = document.querySelector('dialog[open]'); const seg = [...d.querySelectorAll('.ed-pdf-fld')].find(f => /Form fields/.test(f.textContent)); return { formShown: Boolean(seg) && !seg.hidden, note: [...d.querySelectorAll('.ed-pdf-hint')].map(x => x.textContent).find(t => /^Form:/.test(t)) || '' }; })()`);
  if (setup) await ev(setup);
  await ev(`[...document.querySelectorAll('dialog[open] button')].find(x => x.textContent.trim() === 'Export and download').click()`);
  await b.until(`window.__dl.length > ${n0} || document.querySelector('dialog[open] .sx-msg--err')`, 60000, 'export');
  const err = await ev(`(document.querySelector('dialog[open] .sx-msg--err') || {}).textContent || ''`);
  const done = await ev(`(document.querySelector('dialog[open] .ed-pdf-done') || {}).textContent || ''`);
  await ev(`(() => { const d = document.querySelector('dialog[open]'); if (d) d.close(); return true; })()`);
  await sleep(150);
  return { ...info, err, done, out: err ? null : await ev('window.__last()') };
}

try {
  await ev(PAGE_HELPERS);
  /* ---------------------------------------------------------------- opening a form */
  await b.until(`document.querySelectorAll('.ed-pdf-formlayer .ed-pdf-ff').length >= 7`, 30000, 'form fields');
  check('a form opens on its first page with fields, not in the page grid', await ev(`document.querySelector('.ed-pdf-sheet').getBoundingClientRect().width > 300 && ![...document.querySelectorAll('.ed-pdf-thumb')].some(t => t.getBoundingClientRect().width > 0 && !t.closest('[class*=strip]'))`), await ev(`[...document.querySelectorAll('.ed-pdf-thumb')].map(t => t.parentElement.className + ':' + Math.round(t.getBoundingClientRect().width))`));
  check('a notice says it is a form with 7 fields', await ev(`window.__toasts.some(t => /form with 7 fields/.test(t))`), await ev('window.__toasts'));
  const kinds = await ev(`[...document.querySelectorAll('.ed-pdf-formlayer .ed-pdf-ff')].map(e => e.dataset.fname + ':' + (e.tagName === 'SELECT' ? 'select' : e.type || e.tagName.toLowerCase())).join(' ')`);
  check('page 1 shows text, multi-line, checkbox, two radios, a list and a read-only field; the push button is left alone', kinds === 'name:text notes:textarea subscribe:checkbox plan:radio plan:radio country:select ref:text', kinds);
  const nr = await rect(b, '.ed-pdf-formlayer [data-fname="name"]');
  const sheet = await rect(b, '.ed-pdf-sheet');
  const k = sheet.w / 612;
  check('the name box sits on the field rectangle (150, 70 from the top-left, 250 × 22 pt)', Math.abs(nr.x - sheet.x - 150 * k) < 2 && Math.abs(nr.y - sheet.y - 70 * k) < 2 && Math.abs(nr.w - 250 * k) < 2 && Math.abs(nr.h - 22 * k) < 2, { nr, sheet, k });
  check('the font follows the field: 12 pt at the current zoom', Math.abs(parseFloat(await ev(`getComputedStyle(${F('name')}).fontSize`)) - 12 * k) < 0.6);
  check('existing values show: Canada chosen, reference R-123 (read-only)', (await val('country')) === 'Canada' && (await val('ref')) === 'R-123' && await ev(`${F('ref')}.readOnly`));
  check('fields have names screen readers can read', await ev(`${F('name')}.getAttribute('aria-label') === 'name' && ${F('notes')}.getAttribute('aria-label') === 'notes'`));
  check('max length is enforced (40)', await ev(`${F('name')}.maxLength === 40`));

  /* ---------------------------------------------------------------- filling in */
  await b.click(nr.cx, nr.cy);
  await b.type('Ada Lovelace');
  await sleep(150);
  check('typing fills the name', (await val('name')) === 'Ada Lovelace');
  const nt = await rect(b, '.ed-pdf-formlayer [data-fname="notes"]');
  await b.click(nt.cx, nt.cy);
  await b.type('First line');
  await b.key('Enter', { code: 'Enter', text: '\r' });
  await b.type('Second line');
  await sleep(120);
  check('multi-line notes keep their line break', (await val('notes')) === 'First line\nSecond line', await val('notes'));
  const cb = await rect(b, '.ed-pdf-formlayer [data-fname="subscribe"]');
  await b.click(cb.cx, cb.cy);
  const rb = await rect(b, '.ed-pdf-formlayer [data-fname="plan"]', 1);
  await b.click(rb.cx, rb.cy);
  await ev(`(() => { const s = ${F('country')}; s.value = 'de'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await sleep(150);
  check('checkbox ticked, radio "pro" chosen, country Germany', (await val('subscribe')) === true && await ev(`[...document.querySelectorAll('.ed-pdf-formlayer [data-fname="plan"]')].map(e => e.checked).join() === 'false,true'`) && (await val('country')) === 'de');
  check('the combo shows labels, stores export values', await ev(`[...${F('country')}.options].map(o => o.value + '=' + o.text).join('|')`) === '=|Bangladesh=Bangladesh|Canada=Canada|de=Germany', await ev(`[...${F('country')}.options].map(o => o.value + '=' + o.text).join('|')`));
  check('the inspector counts filled fields', await ev(`/6 of 7 filled/.test(document.querySelector('.ed-pdf-insp, .ed-pdf-inspector, [class*=inspector]').textContent)`), await ev(`(document.querySelector('[class*=inspector]') || {}).textContent`));

  /* ---------------------------------------------------------------- undo and redo */
  await ev(`document.activeElement.blur(), true`);
  await b.key('z', { code: 'KeyZ', modifiers: 4 });
  await sleep(150);
  check('undo takes back the last change (country)', (await val('country')) === 'Canada');
  await b.key('z', { code: 'KeyZ', modifiers: 4 | 8 });
  await sleep(150);
  check('redo puts it back', (await val('country')) === 'de');

  /* ---------------------------------------------------------------- next empty field: goes to page 2 */
  await ev(`[...document.querySelectorAll('.ed-pdf button')].find(x => /Next empty field/.test(x.textContent)).click()`);
  await b.until(`document.activeElement && document.activeElement.dataset && document.activeElement.dataset.fname === 'person.email'`, 8000, 'next empty field');
  check('"Next empty field" opens page 2 and focuses person.email', true);
  await b.type('ada@example.org');
  await sleep(200);

  /* ---------------------------------------------------------------- drawing tools do not fight the fields */
  await b.key('t', { code: 'KeyT' });
  await sleep(100);
  await ev(`document.activeElement.blur(), true`);
  await b.key('t', { code: 'KeyT' });
  await sleep(120);
  check('with a drawing tool on, fields let clicks through to the page', await ev(`document.querySelector('.ed-pdf-formlayer').classList.contains('is-off') && getComputedStyle(${F('person.email')}).pointerEvents === 'none'`));
  await b.key('v', { code: 'KeyV' });
  await sleep(100);

  /* ---------------------------------------------------------------- export: fillable */
  let r = await exportWith();
  check('export dialog offers keep fillable or flatten, and counts filled fields', r.formShown && /7 of 7 fields filled/.test(r.note) && /stay fillable/.test(r.note), r);
  check('exported: the form is still there, with NeedAppearances', r.out && r.out.form.acroform && r.out.form.need, r.out && r.out.form);
  const v = r.out ? r.out.form.values : {};
  check('exported values: name, notes, subscribe, plan, country, email', v.name === 'Ada Lovelace' && v.notes === 'First line\nSecond line' && v.subscribe === 'Yes' && v.plan === 'pro' && v.country === 'de' && v['person.email'] === 'ada@example.org' && v.ref === 'R-123', v);
  check('the done line says the form stays fillable', /form kept fillable/.test(r.done), r.done);

  /* ---------------------------------------------------------------- export: flattened on request */
  r = await exportWith(`[...document.querySelectorAll('dialog[open] .ed-pdf-fld')].find(f => /Form fields/.test(f.textContent)).querySelector('[data-v="flat"]').click()`);
  check('flattened: no fillable fields are left', r.out && (!r.out.form.acroform || r.out.form.fields === 0), r.out && r.out.form);
  check('flattened: the values are now page text', r.out && /Ada Lovelace/.test(r.out.text[0]) && /ada@example.org/.test(r.out.text[1]), r.out && r.out.text);

  /* ---------------------------------------------------------------- session restore */
  await sleep(1200);
  await b.goto(await b.ev('location.href'));
  await b.until('(window.OXI_TOOL_CODE && OXI_TOOL_CODE("pdf"), window.OXI_PDF_LIB) && window.OXI_LOAD_EDITOR', 20000);
  await b.ev(`(async()=>{window.__dl=[];window.__toasts=[];const m=document.createElement('div');m.id='ed-test-mount';m.style.cssText='position:fixed;inset:0;z-index:9999;background:var(--bg-canvas);--nav-h:0px';document.body.append(m);const open=await OXI_LOAD_EDITOR('pdf');window.__ed=open(m,{file:null,tool:{kind:'editor:pdf'},toast:t=>window.__toasts.push(t),download:(blob,name)=>window.__dl.push({name,blob}),onCleanup(){},back(){}});})()`);
  await b.ev(PAGE_HELPERS);
  await b.until(`document.querySelectorAll('.ed-pdf-thumb, .ed-pdf-sheet').length > 0`, 20000, 'restore');
  await b.until(`[...document.querySelectorAll('.ed-pdf button')].some(e => /Form: .* Fill in/.test(e.textContent)) || document.querySelectorAll('.ed-pdf-formlayer .ed-pdf-ff').length`, 20000, 'form link after restore');
  check('after a reload the file list says how much of the form is filled', await b.ev(`[...document.querySelectorAll('.ed-pdf button')].some(e => /Form: 7 of 7 fields filled/.test(e.textContent))`));
  await b.ev(`(() => { const x = [...document.querySelectorAll('.ed-pdf button')].find(e => /Form: .* Fill in/.test(e.textContent)); if (x) x.click(); return Boolean(x); })()`);
  await b.until(`document.querySelectorAll('.ed-pdf-formlayer .ed-pdf-ff').length >= 7`, 20000, 'form after restore');
  check('after a reload the values are back', (await val('name')) === 'Ada Lovelace' && (await val('subscribe')) === true && (await val('country')) === 'de');

  /* ---------------------------------------------------------------- removing a page keeps the form; copying one flattens it */
  await b.ev(`[...document.querySelectorAll('.ed-pdf button')].find(x => /Delete page/.test(x.textContent)).click()`);
  await sleep(300);
  r = await exportWith();
  check('with a page removed the form stays fillable (dialog offers keep or flatten)', r.formShown && /stay fillable/.test(r.note), r);
  check('the export (page 2 only) keeps the page-2 field fillable with its value', r.out && r.out.pages === 1 && r.out.form.acroform && r.out.form.values['person.email'] === 'ada@example.org', r.out && r.out.form);
  check('fields of the removed page are taken out of the form (only "person" is left)', r.out && r.out.form.fields === 1 && !('name' in r.out.form.values) && !('plan' in r.out.form.values), r.out && r.out.form);
  check('the done line says the form stayed fillable', /form kept fillable/.test(r.done), r.done);
  await b.key('z', { code: 'KeyZ', modifiers: 4 });
  await sleep(200);
  // reorder: both pages, swapped: still one form, all 7 values
  await b.ev(`[...document.querySelectorAll('.ed-pdf button')].find(x => /Duplicate/.test(x.textContent) && !x.disabled).click()`);
  await sleep(300);
  r = await exportWith();
  check('with a page copied the fields are flattened (one field cannot sit on two pages)', !r.formShown && /can no longer/.test(r.note) && r.out && (!r.out.form.acroform || r.out.form.fields === 0), { note: r.note, form: r.out && r.out.form });
  await b.key('z', { code: 'KeyZ', modifiers: 4 });
  await sleep(200);

  /* ---------------------------------------------------------------- clear form */
  await b.ev(`[...document.querySelectorAll('.ed-pdf button')].find(x => /Clear all fields/.test(x.textContent)).click()`);
  await sleep(200);
  check('"Clear all fields" empties every editable field', (await val('person.email')) === '' && await b.ev(`/0 of 7 filled|1 of 7 filled/.test(document.querySelector('[class*=inspector]').textContent)`), await b.ev(`document.querySelector('[class*=inspector]').textContent`));
  await b.key('z', { code: 'KeyZ', modifiers: 4 });
  await sleep(200);
  check('one undo brings all values back', (await val('person.email')) === 'ada@example.org' && await b.ev(`/7 of 7 filled/.test(document.querySelector('[class*=inspector]').textContent)`));
  check('no page errors', b.errors.length === 0, b.errors);
  b.close();

  /* ---------------------------------------------------------------- a hostile form */
  b = await startEditor({ width: 1200, height: 800, clearDb: true, file: [...formPdf({ hostile: true })] });
  await b.until(`document.querySelectorAll('.ed-pdf-formlayer .ed-pdf-ff').length >= 7 || window.__toasts.length`, 30000, 'hostile form');
  await sleep(300);
  check('a form with a Kids loop, a broken rectangle and a nameless field opens; the good fields work', await b.ev(`document.querySelectorAll('.ed-pdf-formlayer .ed-pdf-ff').length`) === 7 && b.errors.length === 0, { n: await b.ev(`document.querySelectorAll('.ed-pdf-formlayer .ed-pdf-ff').length`), errors: b.errors, toasts: await b.ev('window.__toasts') });
  b.close();

  /* ---------------------------------------------------------------- phone: small fields take a tap beside them */
  b = await startEditor({ width: 390, height: 844, mobile: true, clearDb: true, file: FORM });
  await b.until(`document.querySelectorAll('.ed-pdf-formlayer .ed-pdf-ff').length >= 6`, 30000, 'phone form');
  await sleep(400);
  const tapAt = async (x, y) => { await b.S('Input.synthesizeTapGesture', { x, y, duration: 40, tapCount: 1, gestureSourceType: 'touch' }); await sleep(250); };
  const box = (sel) => b.ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  const cbx = await box('.ed-pdf-ff[data-fname="subscribe"]');
  check('phone: the checkbox is smaller than a fingertip on screen', cbx.w < 20, cbx);
  await tapAt(cbx.x + cbx.w + 12, cbx.y + cbx.h / 2);
  check('phone: a tap 12 px to the right of the checkbox ticks it', await b.ev(`document.querySelector('.ed-pdf-ff[data-fname="subscribe"]').checked`));
  const pro = await box('.ed-pdf-ff--radio[value="pro"]');
  await tapAt(pro.x + pro.w / 2, pro.y - 12);
  check('phone: a tap just above the Pro radio picks Pro, not Basic', await b.ev(`document.querySelector('.ed-pdf-ff--radio[value="pro"]').checked && !document.querySelector('.ed-pdf-ff--radio[value="basic"]').checked`));
  const nm = await box('.ed-pdf-ff[data-fname="name"]');
  await tapAt(nm.x + nm.w / 2, nm.y + nm.h + 8);
  check('phone: a tap just under the name box puts the caret in it', await b.ev(`document.activeElement && document.activeElement.dataset.fname === 'name'`), await b.ev(`document.activeElement && (document.activeElement.dataset.fname || document.activeElement.className)`));
  check('phone: the read-only field gets no tap pad', await b.ev(`document.querySelectorAll('.ed-pdf-ffpad').length`) === 5, await b.ev(`document.querySelectorAll('.ed-pdf-ffpad').length`));
  check('phone: no page errors', b.errors.length === 0, b.errors);
} catch (e) {
  check('suite ran to the end', false, String(e && e.stack || e));
} finally {
  try { b.close(); } catch { /* closed */ }
  console.log(`\npdf-editor forms: ${passes} passed, ${fails} failed`);
  process.exitCode = fails ? 1 : 0;
}
