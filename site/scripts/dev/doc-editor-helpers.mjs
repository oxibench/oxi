// Page-side helpers for the document editor tests, injected with b.ev(PAGE_HELPERS).
export const PAGE_HELPERS = `(() => {
  const T = window.T = {
    root: () => document.querySelector('.ed-doc'),
    ed: () => document.querySelector('.ed-doc-content'),
    api: () => document.querySelector('.ed-doc').oxiDoc,
    html: () => document.querySelector('.ed-doc').oxiDoc.html(),
    tb: (cmd) => document.querySelector('.ed-doc-tb[data-cmd="' + cmd + '"]'),
    pressed: (cmd) => { const b = T.tb(cmd); return Boolean(b) && b.getAttribute('aria-pressed') === 'true'; },
    /** Select (or put the caret before/after) the k-th occurrence of text inside one text node. */
    sel(t, k = 0, how = 'select') {
      const ed = T.ed();
      const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
      let n, c = 0;
      while ((n = w.nextNode())) {
        let i = n.data.indexOf(t);
        while (i >= 0) {
          if (c++ === k) {
            ed.focus({ preventScroll: true });
            const s = getSelection();
            if (how === 'select') s.setBaseAndExtent(n, i, n, i + t.length);
            else if (how === 'end') s.setBaseAndExtent(n, i + t.length, n, i + t.length);
            else s.setBaseAndExtent(n, i, n, i);
            return true;
          }
          i = n.data.indexOf(t, i + 1);
        }
      }
      return false;
    },
    /** Caret at the end of the last element matching a selector inside the page (or the page itself). */
    caretEnd(selector) {
      const ed = T.ed();
      const list = selector ? ed.querySelectorAll(selector) : [ed];
      const el = list[list.length - 1];
      if (!el) return false;
      ed.focus({ preventScroll: true });
      const r = document.createRange();
      r.selectNodeContents(el);
      r.collapse(false);
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      return true;
    },
    selected: () => String(getSelection()),
    blockOfCaret() { const s = getSelection(); let n = s.anchorNode; while (n && n.parentNode !== T.ed()) n = n.parentNode; return n ? n.nodeName : null; },
    /** A PNG file drawn on a canvas. */
    async png(w = 120, h = 80, color = '#3a7bd5', name = 'pic.png') {
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, w, h); g.fillStyle = '#fff'; g.fillRect(w / 4, h / 4, w / 2, h / 2);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      return new File([blob], name, { type: 'image/png' });
    },
    async pickImage(w, h, color) {
      const input = [...document.querySelectorAll('.ed-doc input[type=file]')].find((i) => i.multiple);
      const dt = new DataTransfer(); dt.items.add(await T.png(w, h, color));
      input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    },
    /** Fires a real paste event on the page with the given clipboard data. */
    paste(data, files) {
      const dt = new DataTransfer();
      for (const [type, value] of Object.entries(data || {})) dt.setData(type, value);
      for (const f of files || []) dt.items.add(f);
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      (document.activeElement && T.ed().contains(document.activeElement) ? document.activeElement : T.ed()).dispatchEvent(ev);
      return ev.defaultPrevented;
    },
    dialog: () => document.querySelector('dialog.ed-doc-dlg[open]'),
    /** Header New, answering the question about unexported changes: ends on the home screen. */
    async goHome() {
      document.querySelector('.ed-fr-new').click();
      for (let i = 0; i < 100; i++) {
        document.querySelector('.ed-fr-dlg [data-id=go]')?.click();
        if (document.querySelector('.ed-doc').oxiDoc.state.open === false) return true;
        await new Promise((r) => setTimeout(r, 30));
      }
      throw new Error('New did not reach the home screen');
    },
    async newBlank() { await T.goHome(); document.querySelector('.ed-doc-newblank').click(); await new Promise((r) => setTimeout(r, 200)); return true; },
    dialogButton(label) { const d = T.dialog(); return d ? [...d.querySelectorAll('button')].find((b) => b.textContent.trim() === label) : null; },
    pop: () => document.querySelector('.ed-doc-pop'),
    popButton(label) { const p = T.pop(); return p ? [...p.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(label)) : null; },
    /** Opens a document through the editor's own file input, as if chosen in the file picker. */
    openBytes(b64, name, type) {
      const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      const input = [...document.querySelectorAll('.ed-doc input[type=file]')].find((i) => !i.multiple);
      const dt = new DataTransfer(); dt.items.add(new File([u], name, { type: type || '' }));
      input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    },
    b64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); },
    /** Runs one engine job in the page (the same worker the site uses) and returns the first output's bytes. */
    async engine(job, name, u8, tools) {
      const B = window.OXI_WASM_BRIDGE;
      const [{ client }, manifest] = await Promise.all([B.getClient(), B.loadManifest()]);
      const mod = B.pickModule(manifest, { tools });
      if (!mod) throw new Error('no module for ' + tools.join(','));
      const res = await client.run(job, [{ name, data: u8.slice().buffer }], { module: mod.name }).result;
      const out = (res.outputs || []).find((x) => x.data && x.data.byteLength);
      if (!out) throw new Error('engine: ' + JSON.stringify(res.summary || res).slice(0, 300));
      return new Uint8Array(out.data);
    },
    /** Decodes base64 document bytes to HTML with the engine. */
    async toHtml(b64, ext, fmt) {
      const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      const out = await T.engine({ format: 'html' }, 'in.' + ext, u, ['office.decode.' + fmt, 'office.encode.html']);
      return new TextDecoder().decode(out);
    },
    async u8(bytes) { return Array.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)); },
  };
  return true;
})()`;
