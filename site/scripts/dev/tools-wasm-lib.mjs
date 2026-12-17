// In-page helpers for tools-wasm.mjs (window.__t): open a tool, feed it, run it, read its results.
/* ------------------------------------------------------------ in-page helpers */
export const LIB = `
window.__t = (() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms = 60000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout waiting for ' + fn.toString().slice(0, 90)); await sleep(40); } };
  const downloads = [];
  const blobs = new Map();
  const mk = URL.createObjectURL;
  URL.createObjectURL = function (b) { const u = mk.call(URL, b); blobs.set(u, b); return u; };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.download && this.href.startsWith('blob:')) { downloads.push({ name: this.download, blob: blobs.get(this.href) }); return; } return click.call(this); };
  const root = () => document.querySelector('#sx-tool');
  const act = () => root().querySelector('.sx-act--rail');
  async function open(id) {
    if (location.hash === '#/t/' + id) { location.hash = '#/'; await sleep(80); }
    location.hash = '#/t/' + id;
    await waitFor(() => root() && act() && root().querySelector('.sx-th h1') && window.OXI_SHELL.current() && window.OXI_SHELL.current().tool && window.OXI_SHELL.current().tool.id === id, 20000);
    await waitFor(() => !/Checking the in-browser engine/.test(root().querySelector('.xw-note')?.textContent || ''), 20000);
    return root();
  }
  async function sample() {
    const b = root().querySelector('.sx-file__sample');
    if (!b) throw new Error('no Try a sample button');
    const before = root().querySelectorAll('.xw-files li').length;
    b.click();
    await waitFor(() => root().querySelectorAll('.xw-files li').length !== before || root().querySelector('.sx-status--warn'), 30000);
    return [...root().querySelectorAll('.xw-files li span:first-child')].map((s) => s.textContent);
  }
  function setFiles(files) {
    const input = root().querySelector('.sx-file input[type=file]');
    const dt = new DataTransfer(); for (const f of files) dt.items.add(f);
    input.files = dt.files; input.dispatchEvent(new Event('change'));
  }
  function setOpts(o) {
    for (const [k, v] of Object.entries(o || {})) {
      const f = root().querySelector('[name="' + k + '"]');
      if (!f) throw new Error('no option field ' + k);
      if (f.type === 'checkbox') f.checked = Boolean(v); else f.value = v;
      f.dispatchEvent(new Event('input', { bubbles: true })); f.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
  // A plain success message is shown once, in the result header (.sx-res__done), not as a banner.
  const status = () => {
    const s = root().querySelector('.sx-status');
    if (s && !s.hidden) return { kind: (/sx-status--(\\w+)/.exec(s.className) || [])[1], text: s.textContent };
    const d = root().querySelector('.sx-res__done');
    return d && d.textContent ? { kind: 'ok', text: d.textContent } : { kind: null, text: '' };
  };
  async function run(ms = 240000) {
    await waitFor(() => !act().disabled, 20000);
    const seen = new Set();
    const mo = new MutationObserver(() => { const s = status(); if (s.text) seen.add(s.text); });
    mo.observe(root(), { subtree: true, childList: true, characterData: true });
    const t0 = performance.now();
    act().click();
    await sleep(60);
    await waitFor(() => !act().classList.contains('is-busy') && status().kind !== 'busy', ms);
    mo.disconnect();
    return Object.assign(status(), { ms: Math.round(performance.now() - t0), seen: [...seen] });
  }
  function results() { return [...root().querySelectorAll('.sx-res__item')].map((li) => li.querySelector('.sx-res__name').textContent); }
  async function result(i = 0) {
    downloads.length = 0;
    const btn = root().querySelectorAll('.sx-res__item')[i]?.querySelector('.sx-res__acts button');
    if (!btn) throw new Error('no result ' + i);
    btn.click();
    await waitFor(() => downloads.length, 10000);
    return downloads[0];
  }
  async function zipAll() {
    downloads.length = 0;
    const btn = [...root().querySelectorAll('.sx-res__head button')].find((b) => /Download all/.test(b.textContent));
    if (!btn) throw new Error('no Download all');
    btn.click();
    await waitFor(() => downloads.length, 20000);
    return downloads[0];
  }
  const bytes = async (b) => new Uint8Array(await b.arrayBuffer());
  const ascii = (u, a, n) => String.fromCharCode(...u.subarray(a, a + n));
  const text = async (b) => new TextDecoder().decode(await bytes(b));
  /** Names in a ZIP's central directory. */
  function zipNames(u) {
    const out = []; const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
    for (let i = 0; i + 46 < u.length; i++) if (dv.getUint32(i, true) === 0x02014b50) { const n = dv.getUint16(i + 28, true); out.push(new TextDecoder().decode(u.subarray(i + 46, i + 46 + n))); i += 45; }
    return out;
  }
  async function image(b) { const bm = await createImageBitmap(b); const r = { w: bm.width, h: bm.height }; bm.close(); return r; }
  async function audio(b) { const ac = new OfflineAudioContext(1, 1, 44100); const buf = await ac.decodeAudioData(await b.arrayBuffer()); let peak = 0; const d = buf.getChannelData(0); for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i])); return { secs: buf.duration, rate: buf.sampleRate, ch: buf.numberOfChannels, peak }; }
  /** Run a job straight on the engine (to probe an output or to make an input). */
  async function engine(job, files, module) {
    const { client } = await window.OXI_WASM_BRIDGE.getClient();
    const data = await Promise.all(files.map(async (f) => ({ name: f.name, data: await f.arrayBuffer() })));
    const r = await client.run(job, data, module ? { module } : {}).result;
    return { outs: (r.outputs || []).filter((o) => o.data).map((o) => new File([o.data], o.name)), inspect: (r.summary && r.summary.inspect) || [], failures: (r.summary && r.summary.failures) || [] };
  }
  async function videoInfo(f) { const r = await engine({ pipeline: { steps: [{ tool: 'video.metadata' }] } }, [f], 'video'); return r.inspect[0] ? r.inspect[0].result : { failure: r.failures[0] }; }
  async function pdfText(f) { const r = await engine({ format: 'txt' }, [f]); return r.outs[0] ? await r.outs[0].text() : 'FAILED ' + JSON.stringify(r.failures); }
  const legacy = () => document.querySelectorAll('#sx-tool .sx-panel:not(.sx-sec)').length;
  return { sleep, waitFor, open, sample, setFiles, setOpts, run, status, results, result, zipAll, bytes, ascii, text, zipNames, image, audio, engine, videoInfo, pdfText, legacy, root, act, downloads, keep: {} };
})();
true`;

