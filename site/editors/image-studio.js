/* Oxibench · Image editor · the template gallery, export to several sizes, batch edits and a small ZIP writer
 * (loaded lazily by image.js, which passes everything these need in `A`). No innerHTML. */
"use strict";

(function () {
  if (window.OXI_IMAGE_STUDIO) return;

  /* ================================================================ ZIP (stored entries: the pictures are already compressed) */
  const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  function crc32(bytes) { let c = -1; for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
  const ZIP_LIMIT = 0xfff00000; // the classic format's 4 GB, less room for the directory
  /** Entries are added one at a time and only their Blobs are kept, so memory does not grow with what is inside. */
  function zipWriter() {
    const parts = [], central = [], names = new Set(), enc = new TextEncoder();
    const d = new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    let offset = 0;
    const header = (size, fill) => { const b = new DataView(new ArrayBuffer(size)); fill(b); return b.buffer; };
    return {
      /** A name no other entry has: "a.png", then "a-2.png". */
      unique(name) {
        let out = name;
        for (let i = 2; names.has(out.toLowerCase()); i++) out = name.replace(/(\.[^.]*)?$/, `-${i}$1`);
        names.add(out.toLowerCase());
        return out;
      },
      async add(name, blob) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const crc = crc32(bytes), size = bytes.length, n = enc.encode(name);
        if (offset + size > ZIP_LIMIT || central.length >= 65000) throw new Error("The ZIP would be over 4 GB. Make fewer or smaller files.");
        const common = (b, at) => { b.setUint16(at, 20, true); b.setUint16(at + 2, 0x0800, true); b.setUint16(at + 4, 0, true); b.setUint16(at + 6, time, true); b.setUint16(at + 8, date, true); b.setUint32(at + 10, crc, true); b.setUint32(at + 14, size, true); b.setUint32(at + 18, size, true); b.setUint16(at + 22, n.length, true); };
        parts.push(header(30, (b) => { b.setUint32(0, 0x04034b50, true); common(b, 4); }), n, blob);
        central.push(header(46, (b) => { b.setUint32(0, 0x02014b50, true); b.setUint16(4, 20, true); common(b, 6); b.setUint32(42, offset, true); }), n);
        offset += 30 + n.length + size;
      },
      blob() {
        const count = central.length / 2;
        const dirSize = central.reduce((a, p) => a + p.byteLength, 0);
        const end = header(22, (b) => { b.setUint32(0, 0x06054b50, true); b.setUint16(8, count, true); b.setUint16(10, count, true); b.setUint32(12, dirSize, true); b.setUint32(16, offset, true); });
        return new Blob([...parts, ...central, end], { type: "application/zip" });
      },
    };
  }

  const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "size";
  const safeName = (s) => String(s || "").replace(/[\\/:*?"<>|\x00-\x1f]+/g, "-").replace(/^\.+/, "").trim().slice(0, 100) || "picture";
  const OUT_FORMATS = [["jpeg", "JPEG"], ["png", "PNG"], ["webp", "WebP"]];
  const cancelled = (tok) => { if (tok.cancelled) throw new Error("cancelled"); };

  /** canvas → a W × H canvas: "fit" shows all of it with bg (or transparency) around, "fill" covers and crops the middle. */
  function place(A, c, W, H, how, bg) {
    const out = A.newCanvas(W, H), x = out.getContext("2d");
    if (bg) { x.fillStyle = bg; x.fillRect(0, 0, W, H); }
    const k = how === "fill" ? Math.max(W / c.width, H / c.height) : Math.min(W / c.width, H / c.height);
    const w = c.width * k, h = c.height * k;
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = "high";
    x.drawImage(c, (W - w) / 2, (H - h) / 2, w, h);
    return out;
  }
  const drop = (c) => { if (c) { c.width = 0; c.height = 0; } };

  function progress(A) {
    const bar = A.h("span", {}), text = A.h("span", { class: "ed-image-progtext" });
    const el = A.h("div", { class: "ed-image-prog", hidden: true, role: "status" }, A.h("div", { class: "ed-image-progbar" }, bar), text);
    return { el, set(p, t) { el.hidden = false; bar.style.width = `${Math.round(A.clamp(p, 0, 1) * 100)}%`; if (t) text.textContent = t; }, hide() { el.hidden = true; } };
  }

  /* ================================================================ templates */
  const CATS = ["All", "Social", "Video", "Banners", "Print", "Invites"];
  const previews = new Map(); // template id → its preview canvas, rendered once per page
  async function renderPreview(A, T, tpl) {
    const temp = [];
    try {
      const kit = { ...A.kit, addPicture: (canvas) => { const id = A.uid(); temp.push(id); A.sources.set(id, { id, blob: null, name: "placeholder.png", type: "image/png", w: canvas.width, h: canvas.height, prev: canvas }); return id; } };
      const doc = await T.build(tpl, kit);
      const k = Math.min(1, 460 / Math.max(tpl.w, tpl.h));
      return await A.renderDocAt(doc, Math.max(1, Math.round(tpl.w * k)), Math.max(1, Math.round(tpl.h * k)));
    } finally { for (const id of temp) A.sources.delete(id); }
  }
  function openTemplates(A) {
    const { h } = A;
    const T = window.OXI_IMAGE_TEMPLATES;
    let cat = "All", closed = false;
    const grid = h("div", { class: "ed-image-tpls" });
    const cards = new Map();
    const chips = h("div", { class: "ed-image-tplcats", role: "radiogroup", "aria-label": "Kind of template" }, CATS.map((c) => h("button", {
      type: "button", role: "radio", class: "ed-image-tplcat", "aria-checked": String(c === cat),
      onClick: (e) => { cat = c; for (const b of chips.children) b.setAttribute("aria-checked", String(b === e.currentTarget)); for (const [t, el] of cards) el.hidden = cat !== "All" && t.cat !== cat; },
    }, c)));
    for (const tpl of T.list) {
      const thumb = h("span", { class: "ed-image-tplthumb" });
      const card = h("button", { type: "button", class: "ed-image-tpl", dataset: { tpl: tpl.id }, "aria-label": `${tpl.name}, ${tpl.w} × ${tpl.h}`, onClick: () => A.useTemplate(tpl, () => dlg.close()) },
        thumb, h("b", { text: tpl.name }), h("small", { text: `${tpl.w} × ${tpl.h}` }));
      cards.set(tpl, card);
      grid.append(card);
    }
    const dlg = A.dialog("Templates", [chips, grid], null, { cls: "ed-image-dlg--tpl", onClose: () => { closed = true; } });
    // Render the previews one after the other, giving the page a turn between two.
    (async () => {
      for (const tpl of T.list) {
        if (closed) return;
        let c = previews.get(tpl.id);
        if (!c) { try { c = await renderPreview(A, T, tpl); previews.set(tpl.id, c); } catch { continue; } }
        const thumb = cards.get(tpl).querySelector(".ed-image-tplthumb");
        c.setAttribute("aria-hidden", "true");
        thumb.append(c);
        await new Promise((r) => setTimeout(r, 0));
      }
      grid.dataset.ready = "1";
    })();
  }

  /* ================================================================ export to several sizes */
  function openSizes(A) {
    const { h } = A;
    const D = A.doc();
    if (!D) return;
    let how = "fit", pad = D.bg || "#ffffff", padOn = true, fmt = "jpeg", q = 90;
    const chosen = new Map(); // key → { name, w, h, how: null (the default) | "fit" | "fill" }
    const name = h("input", { type: "text", class: "ed-image-in", value: A.stem(D.name), "aria-label": "File name", spellcheck: "false" });
    const count = h("span", { class: "ed-image-lbl" });
    const picked = h("ul", { class: "ed-image-chosen", "aria-label": "Chosen sizes" });
    const err = h("p", { class: "ed-image-err", role: "alert", hidden: true });
    const prog = progress(A);
    let tok = null;
    const goB = A.tbtn("Export ZIP", () => run(), { primary: true, icon: "download" });
    const cancelB = A.tbtn("Cancel", () => { if (tok) tok.cancelled = true; else dlg.close(); });
    const boxes = new Map();
    const paintPicked = () => {
      picked.textContent = "";
      for (const [key, s] of chosen) {
        const eff = s.how || how;
        picked.append(h("li", {},
          h("span", { class: "ed-image-chosen-t" }, h("b", { text: s.name }), h("small", { text: `${s.w} × ${s.h}` })),
          h("button", { type: "button", class: "ed-image-fitb", "aria-label": `${s.name}: ${eff === "fit" ? "fit, whole picture" : "fill, edges cropped"}. Change`, title: "Fit shows the whole picture; Fill covers the size and crops the edges",
            onClick: () => { s.how = eff === "fit" ? "fill" : "fit"; paintPicked(); } }, eff === "fit" ? "Fit" : "Fill"),
          A.ibtn("close", `Remove ${s.name}`, () => { chosen.delete(key); const b = boxes.get(key); if (b) b.checked = false; paintPicked(); })));
      }
      if (!chosen.size) picked.append(h("li", { class: "ed-image-chosen-none", text: "No sizes chosen yet." }));
      count.textContent = `${chosen.size} ${chosen.size === 1 ? "size" : "sizes"} chosen`;
      goB.disabled = !chosen.size || Boolean(tok);
    };
    const toggle = (key, s, on) => { if (on) chosen.set(key, s); else chosen.delete(key); paintPicked(); };
    const groups = A.CROP_SIZES.map(([title, list], gi) => h("details", { class: "ed-image-szgroup", open: gi === 0 ? true : null },
      h("summary", { text: title }),
      h("div", { class: "ed-image-szlist" }, list.map(([n, w, hh]) => {
        const box = h("input", { type: "checkbox" });
        box.addEventListener("change", () => toggle(n, { name: n, w, h: hh, how: null }, box.checked));
        boxes.set(n, box);
        return h("label", { class: "ed-image-sz" }, box, h("span", {}, h("b", { text: n }), h("small", { text: `${w} × ${hh}` })));
      }))));
    let cw = D.w, ch = D.h;
    const wIn = A.numIn("Width", cw, (v) => { cw = Math.round(v); }, { min: 1, max: 16384, unit: "px" });
    const hIn = A.numIn("Height", ch, (v) => { ch = Math.round(v); }, { min: 1, max: 16384, unit: "px" });
    const addB = A.tbtn("Add size", () => {
      cw = Math.round(Number(wIn.input.value)); ch = Math.round(Number(hIn.input.value));
      const bad = A.sizeProblem(cw, ch);
      if (bad) { err.hidden = false; err.textContent = bad; return; }
      err.hidden = true;
      toggle(`custom ${cw}x${ch}`, { name: "Custom", w: cw, h: ch, how: null }, true);
    }, { icon: "plus" });
    const padWrap = h("div", {});
    const paintPad = () => {
      padWrap.textContent = "";
      padWrap.hidden = how !== "fit" && ![...chosen.values()].some((s) => s.how === "fit");
      padWrap.append(A.check("Colour around a fitted picture", padOn, (v) => { padOn = v; paintPad(); }));
      if (padOn) { const col = h("input", { type: "color", class: "ed-image-padcolor", value: /^#[0-9a-f]{6}$/i.test(pad) ? pad : "#ffffff", "aria-label": "Colour around the picture" }); col.addEventListener("input", () => { pad = col.value; }); padWrap.append(col); }
    };
    const qWrap = h("div", {});
    const paintQ = () => { qWrap.textContent = ""; if (fmt !== "png") qWrap.append(A.slider({ label: "Quality", min: 1, max: 100, value: q, def: 90, unit: "%", onInput: (v) => { q = v; } })); };
    paintQ(); paintPad(); paintPicked();
    const body = [
      h("div", { class: "ed-image-two" },
        h("div", { class: "ed-image-field" }, h("span", { class: "ed-image-lbl", text: "Sizes" }), groups,
          h("div", { class: "ed-image-addsize" }, wIn, h("span", { class: "ed-image-x", text: "×" }), hIn, addB)),
        h("div", { class: "ed-image-col" },
          h("div", { class: "ed-image-field" }, count, picked),
          h("div", { class: "ed-image-field" }, h("span", { class: "ed-image-lbl", text: "When the shape differs" }),
            A.seg([["fit", "Fit inside"], ["fill", "Fill and crop"]], how, (v) => { how = v; for (const s of chosen.values()) s.how = null; paintPicked(); paintPad(); }, "When the shape differs", { bare: true }), padWrap),
          h("div", { class: "ed-image-field" }, h("span", { class: "ed-image-lbl", text: "Format" }), A.seg(OUT_FORMATS, fmt, (v) => { fmt = v; paintQ(); }, "Format", { bare: true }), qWrap),
          h("div", { class: "ed-image-field" }, h("span", { class: "ed-image-lbl", text: "File names start with" }), name))),
      prog.el, err,
    ];
    const dlg = A.dialog("Export several sizes", body, [h("span", { class: "ed-image-sp" }), cancelB, goB], { cls: "ed-image-dlg--tpl", modalOnly: true, onClose: () => { if (tok) tok.cancelled = true; } });

    async function run() {
      if (tok || !chosen.size) return;
      err.hidden = true;
      const t = (tok = { cancelled: false, handle: null });
      goB.disabled = true;
      const list = [...chosen.values()].map((s) => ({ ...s, how: s.how || how }));
      const F = A.EXPORTS.find((e) => e.id === fmt);
      const base = safeName(name.value);
      const zip = zipWriter();
      let i = 0;
      try {
        for (const s of list) {
          cancelled(t);
          prog.set(i / list.length, `${i + 1} of ${list.length}: ${s.name} ${s.w} × ${s.h}`);
          const bad = A.sizeProblem(s.w, s.h);
          if (bad) throw new Error(`${s.name} ${s.w} × ${s.h}: ${bad}`);
          // Render the document at just the scale this size needs, so text and shapes stay sharp.
          const k = s.how === "fill" ? Math.max(s.w / D.w, s.h / D.h) : Math.min(s.w / D.w, s.h / D.h);
          const rw = Math.max(1, Math.round(D.w * k)), rh = Math.max(1, Math.round(D.h * k));
          const tooBig = A.sizeProblem(rw, rh);
          if (tooBig) throw new Error(`${s.name}: filling it would need a ${rw} × ${rh} picture. Use Fit for this one.`);
          const full = await A.renderDocAt(D, rw, rh, t);
          const bg = s.how === "fit" && padOn ? pad : fmt === "jpeg" ? D.bg || "#ffffff" : null;
          const out = place(A, full, s.w, s.h, s.how, bg);
          drop(full);
          cancelled(t);
          const blob = await A.encodeCanvas(out, { fmt, strip: true }, q, t, null);
          drop(out);
          await zip.add(zip.unique(`${base}-${slug(s.name)}-${s.w}x${s.h}.${F.ext}`), blob);
          i++;
          await new Promise((r) => setTimeout(r, 0));
        }
        cancelled(t);
        const blob = zip.blob();
        A.download(blob, `${base}-sizes.zip`, "application/zip");
        A.toast(`Exported ${list.length} ${list.length === 1 ? "size" : "sizes"} · ${A.fmtBytes(blob.size)}`);
        tok = null;
        dlg.close();
      } catch (e) {
        tok = null;
        prog.hide();
        err.hidden = false;
        err.textContent = t.cancelled ? "Export cancelled. Nothing was saved." : `Could not export: ${e && e.message ? e.message : e}`;
        goB.disabled = !chosen.size;
      }
    }
  }

  /* ================================================================ batch edits */
  const COPY_KEYS = ["adj", "filter", "curves", "levels", "cb", "post"];
  const EDITABLE = new Set(["text", "shape", "image"]);
  const clone = (v) => (v == null ? v : structuredClone(v));
  /** What the open document can give to other pictures. */
  function recipeOf(A, D) {
    const at = D.layers.findIndex((l) => l.type === "image" && l.visible);
    const photo = at >= 0 ? D.layers[at] : null;
    const above = D.layers.slice(at + 1).filter((l) => l.visible);
    const overlays = above.filter((l) => EDITABLE.has(l.type) && !(l.slot && !l.slot.orig));
    const adjusts = D.layers.filter((l) => l.visible && l.type === "adjust" && !l.lmask);
    const dropped = [];
    const has = (f) => D.layers.some((l) => l.visible && f(l));
    if (has((l) => l.type === "draw")) dropped.push("brush strokes, gradients and drawings");
    if (has((l) => l.type === "redact")) dropped.push("redactions (they cover a place in this picture only)");
    if (photo && ((photo.mask || []).length || (photo.retouch || []).length || photo.lmask)) dropped.push("erasing, retouching, cut-outs and masks on the photo");
    if (photo && (photo.rot || photo.flipX || photo.flipY || photo.skx || photo.sky || photo.persp)) dropped.push("turning, flipping and distortion of the photo");
    if (photo && photo.fx) dropped.push("effects on the photo itself");
    if (D.layers.slice(0, Math.max(0, at)).some((l) => l.visible && EDITABLE.has(l.type))) dropped.push("layers under the photo");
    if (D.layers.some((l) => l.type === "adjust" && l.lmask && l.visible)) dropped.push("adjustment layers limited by a mask");
    const src = photo && A.sources.get(photo.src);
    const reshaped = Boolean(src && Math.abs(D.w / D.h / (src.w / src.h) - 1) > 0.01);
    return { photo, overlays, adjusts, dropped, reshaped };
  }
  /** Layer O of a W0 × H0 picture, on a W × H one: same size for the picture's short side, same place from the nearest edges. */
  function placeOverlay(A, O, W0, H0, W, H) {
    const L = clone(O);
    delete L.group; delete L.slot;
    const k = Math.min(W, H) / Math.min(W0, H0);
    A.resizeLayers({ w: 1000, h: 1000, layers: [L] }, 1000 * k, 1000 * k);
    const at = (v, from, to) => (v / from < 1 / 3 ? v * k : v / from > 2 / 3 ? to - (from - v) * k : to / 2 + (v - from / 2) * k);
    L.x = at(O.x, W0, W); L.y = at(O.y, H0, H);
    return L;
  }
  function openBatch(A) {
    const { h } = A;
    const D = A.doc();
    if (!D) return;
    const R = recipeOf(A, D);
    const files = [];
    let tok = null, result = null;
    const opt = { look: true, crop: R.reshaped ? "doc" : "keep", size: "keep", long: Math.max(D.w, D.h), fmt: "same", q: 90, over: new Map(R.overlays.map((l) => [l.id, true])) };
    const input = h("input", { type: "file", accept: A.accept, multiple: true, hidden: true });
    const list = h("ul", { class: "ed-image-blist", "aria-label": "Pictures" });
    const summary = h("p", { class: "ed-image-bsum", "aria-live": "polite" });
    const prog = progress(A);
    const err = h("p", { class: "ed-image-err", role: "alert", hidden: true });
    const goB = A.tbtn("Edit all", () => run(), { primary: true, icon: "batch" });
    const saveB = A.tbtn("Download ZIP", () => save(), { primary: true, icon: "download" });
    const cancelB = A.tbtn("Close", () => { if (tok) tok.cancelled = true; else dlg.close(); });
    const dropZone = h("div", { class: "ed-image-bdrop" },
      A.tbtn("Choose pictures", () => input.click(), { icon: "open" }),
      h("span", { text: "or drop them here" }), input);
    const save = () => { if (result) A.download(result.blob, result.name, "application/zip"); }; // the shell says "Saved …"
    const paintList = () => {
      list.textContent = "";
      for (const f of files) {
        list.append(h("li", { class: `is-${f.state}` },
          h("span", { class: "ed-image-bname", text: f.file.name, title: f.file.name }),
          h("span", { class: "ed-image-bstate", text: f.text }),
          tok ? null : A.ibtn("close", `Remove ${f.file.name}`, () => { files.splice(files.indexOf(f), 1); result = null; paintList(); })));
      }
      summary.textContent = files.length ? `${files.length} ${files.length === 1 ? "picture" : "pictures"} · ${A.fmtBytes(files.reduce((a, f) => a + f.file.size, 0))}` : "";
      goB.disabled = !files.length || Boolean(tok);
      goB.hidden = Boolean(result);
      saveB.hidden = !result;
      cancelB.querySelector("span").textContent = tok ? "Cancel" : "Close";
    };
    const add = (more) => {
      if (tok) return;
      for (const file of more) files.push({ file, state: "wait", text: A.fmtBytes(file.size) });
      for (const f of files) Object.assign(f, { state: "wait", text: A.fmtBytes(f.file.size) });
      result = null; err.hidden = true; prog.hide();
      paintList();
    };
    input.addEventListener("change", () => { add([...(input.files || [])]); input.value = ""; });

    const changed = () => { if (result) add([]); };
    const lookText = () => {
      const p = R.photo;
      if (!p) return "No photo layer in this picture.";
      const bits = [];
      const n = Object.values(p.adj || {}).filter((v) => v).length;
      if (n) bits.push(`${n} ${n === 1 ? "adjustment" : "adjustments"}`);
      if (p.filter) bits.push("the filter");
      if (p.curves || p.levels) bits.push("curves or levels");
      if (R.adjusts.length) bits.push(`${R.adjusts.length} adjustment ${R.adjusts.length === 1 ? "layer" : "layers"}`);
      return bits.length ? bits.join(", ") : "This picture has no adjustments or filter.";
    };
    const sizeIn = A.numIn("Longest side", opt.long, (v) => { opt.long = Math.max(1, Math.round(v)); changed(); }, { min: 1, max: 16384, unit: "px" });
    sizeIn.hidden = true;
    const qWrap = h("div", {});
    const paintQ = () => { qWrap.textContent = ""; if (opt.fmt !== "png") qWrap.append(A.slider({ label: "Quality", min: 1, max: 100, value: opt.q, def: 90, unit: "%", onInput: (v) => { opt.q = v; changed(); } })); };
    paintQ();
    const shapes = [["keep", "Each picture keeps its shape"], ["doc", `This picture's shape (${D.w} × ${D.h})`], ["1:1", "Square 1:1"], ["4:5", "Portrait 4:5"], ["3:2", "Landscape 3:2"], ["16:9", "Wide 16:9"], ["9:16", "Tall 9:16"]];
    const settings = h("div", { class: "ed-image-col" },
      h("div", { class: "ed-image-field" }, h("span", { class: "ed-image-lbl", text: "Carried over from this picture" }),
        A.check("Adjustments and filter", opt.look, (v) => { opt.look = v; changed(); }),
        h("p", { class: "ed-image-note", text: lookText() }),
        R.overlays.map((l) => A.check(`${l.type === "text" ? "Text" : l.type === "image" ? "Picture" : "Shape"}: ${A.lname(l)}`, true, (v) => { opt.over.set(l.id, v); changed(); })),
        R.overlays.length ? h("p", { class: "ed-image-note", text: "Each keeps its place from the nearest edges and its size against the picture's short side, so a watermark stays in its corner." })
          : h("p", { class: "ed-image-note", text: "Add a text or logo layer to this picture to put a watermark on all of them." })),
      A.selectEl("Crop (from the middle)", shapes, opt.crop, (v) => { opt.crop = v; changed(); }),
      h("div", { class: "ed-image-field" }, h("span", { class: "ed-image-lbl", text: "Size" }),
        A.seg([["keep", "Keep full size"], ["long", "Resize"]], opt.size, (v) => { opt.size = v; sizeIn.hidden = v !== "long"; changed(); }, "Size", { bare: true }), sizeIn),
      h("div", { class: "ed-image-field" }, h("span", { class: "ed-image-lbl", text: "Format" }),
        A.seg([["same", "Same"], ...OUT_FORMATS], opt.fmt, (v) => { opt.fmt = v; paintQ(); changed(); }, "Format", { bare: true }), h("p", { class: "ed-image-note", text: "“Same” keeps PNG and WebP files as they are and writes every other kind as JPEG." }), qWrap),
      h("p", { class: "ed-image-note ed-image-notcarried", text: `Not carried over: ${[...R.dropped, "selections, guides and the file's camera data"].join("; ")}.` }));
    const body = [h("div", { class: "ed-image-two" }, settings, h("div", { class: "ed-image-col" }, dropZone, summary, list)), prog.el, err];
    const dlg = A.dialog("Batch edit pictures", body, [h("span", { class: "ed-image-sp" }), cancelB, goB, saveB], { cls: "ed-image-dlg--tpl", modalOnly: true, onClose: () => { if (tok) tok.cancelled = true; } });
    for (const type of ["dragenter", "dragover", "drop"]) {
      dlg.addEventListener(type, (e) => {
        if (!e.dataTransfer || ![...e.dataTransfer.types].includes("Files")) return;
        e.preventDefault(); e.stopPropagation();
        dropZone.classList.toggle("is-over", type !== "drop");
        if (type === "drop") add([...e.dataTransfer.files]);
      });
    }
    dlg.addEventListener("dragleave", (e) => { if (!dlg.contains(e.relatedTarget)) dropZone.classList.remove("is-over"); });
    paintList();

    /** One picture from file to encoded result. Its pixels are released before the next one starts. */
    async function one(file, t) {
      const id = A.uid();
      let out = null, flat = null;
      try {
        const { blob } = await A.normaliseBlob(file);
        const bmp = await createImageBitmap(blob);
        const iw = bmp.width, ih = bmp.height;
        bmp.close();
        const bad = A.sizeProblem(iw, ih);
        if (bad) throw new Error(bad);
        A.sources.set(id, { id, blob, name: file.name, type: blob.type || "", w: iw, h: ih, prev: A.newCanvas(1, 1) });
        const ratio = opt.crop === "keep" ? iw / ih : opt.crop === "doc" ? D.w / D.h : Number(opt.crop.split(":")[0]) / Number(opt.crop.split(":")[1]);
        const W = Math.max(1, Math.round(Math.min(iw, ih * ratio))), H = Math.max(1, Math.round(Math.min(ih, iw / ratio)));
        const photo = { id: A.uid(), type: "image", name: "Photo", src: id, visible: true, locked: false, opacity: 1, blend: "source-over", x: W / 2, y: H / 2, w: iw, h: ih, rot: 0, flipX: false, flipY: false, mask: [], adj: {}, filter: null, curves: null };
        if (opt.look && R.photo) for (const k of COPY_KEYS) if (R.photo[k] != null) photo[k] = clone(R.photo[k]);
        const layers = [photo];
        if (opt.look) for (const a of R.adjusts) layers.push({ ...clone(a), x: W / 2, y: H / 2, w: W, h: H });
        for (const o of R.overlays) if (opt.over.get(o.id)) layers.push(placeOverlay(A, o, D.w, D.h, W, H));
        const k = opt.size === "long" ? opt.long / Math.max(W, H) : 1;
        const ow = Math.max(1, Math.round(W * k)), oh = Math.max(1, Math.round(H * k));
        const big = A.sizeProblem(ow, oh);
        if (big) throw new Error(big);
        cancelled(t);
        out = await A.renderDocAt({ w: W, h: H, bg: null, layers }, ow, oh, t);
        cancelled(t);
        const own = /png/i.test(blob.type) ? "png" : /webp/i.test(blob.type) ? "webp" : "jpeg";
        const fmt = opt.fmt === "same" ? own : opt.fmt;
        if (fmt === "jpeg") flat = place(A, out, ow, oh, "fill", "#ffffff");
        const res = await A.encodeCanvas(flat || out, { fmt, strip: true }, opt.q, t, null);
        return { blob: res, ext: A.EXPORTS.find((e) => e.id === fmt).ext, w: ow, h: oh };
      } finally {
        drop(out); drop(flat);
        A.sources.delete(id);
      }
    }
    async function run() {
      if (tok || !files.length) return;
      const t = (tok = { cancelled: false, handle: null });
      result = null; err.hidden = true;
      for (const f of files) Object.assign(f, { state: "wait", text: "Waiting" });
      paintList();
      settings.inert = true;
      const zip = zipWriter();
      let ok = 0, failed = 0, i = 0;
      const items = () => list.children;
      const mark = (n, f, state, text) => { Object.assign(f, { state, text }); const li = items()[n]; if (li) { li.className = `is-${state}`; li.querySelector(".ed-image-bstate").textContent = text; } };
      try {
        for (const f of files) {
          cancelled(t);
          prog.set(i / files.length, `${i + 1} of ${files.length}: ${f.file.name}`);
          mark(i, f, "run", "Working…");
          try {
            const r = await one(f.file, t);
            await zip.add(zip.unique(`${safeName(A.stem(f.file.name))}.${r.ext}`), r.blob);
            ok++;
            mark(i, f, "ok", `Done · ${r.w} × ${r.h} · ${A.fmtBytes(r.blob.size)}`);
          } catch (e) {
            cancelled(t);
            failed++;
            const m = e && e.message ? e.message : String(e);
            mark(i, f, "bad", `Failed: ${/decode|source image|InvalidStateError/i.test(m) ? "not a picture this browser or the engine can read" : m}`);
          }
          i++;
          await new Promise((r) => setTimeout(r, 0));
        }
        const word = `${ok} of ${files.length} edited${failed ? `, ${failed} failed` : ""}`;
        if (ok) result = { blob: zip.blob(), name: `${safeName(A.stem(D.name))}-batch.zip` };
        prog.set(1, ok ? `${word}. The ZIP is ready (${A.fmtBytes(result.blob.size)}).` : `${word}. Nothing to download.`);
      } catch {
        for (const [n, f] of files.entries()) if (f.state === "wait" || f.state === "run") mark(n, f, "wait", "Not done");
        prog.hide();
        err.hidden = false;
        err.textContent = `Cancelled after ${ok} of ${files.length}. Nothing was saved.`;
      } finally {
        tok = null;
        settings.inert = false;
        paintList();
        if (result) { save(); }
      }
    }
  }

  window.OXI_IMAGE_STUDIO = { openTemplates, openSizes, openBatch, zipWriter, placeOverlay, recipeOf };
})();
