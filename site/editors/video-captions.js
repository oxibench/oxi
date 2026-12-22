/* Oxibench video editor · automatic captions.
 *
 * The sound of the timeline is rendered by the same mixer the export uses (trims, splits, speed, offsets, mutes,
 * volume, fades), so second 0 of that sound is second 0 of the captions. It is read on this device by
 * window.OXI_WASM_BRIDGE.transcribe (Whisper), split into readable captions and put on the Captions track in one
 * undo step. This file: the pure text/time functions (splitCaptions, trimToSound, fitAround), the render, and
 * the dialog. */
"use strict";

(function () {
  const NS = (window.OXI_VIDEO = window.OXI_VIDEO || {});
  const RATE = 16000;          // what Whisper reads
  const MAX_SECONDS = 3600;    // the engine's own limit

  /* ------------------------------------------------------------ text (pure) */
  const seg = (granularity) => (typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity }) : null);
  const graphemeSeg = seg("grapheme"), wordSeg = seg("word");
  const graphemes = (s) => (graphemeSeg ? Array.from(graphemeSeg.segment(s), (x) => x.segment) : Array.from(s));
  const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/;
  const UNSPACED = /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f]/;
  /** Width in character cells: a visible character is 1, a full-width one (Chinese, Japanese, Korean) 2. */
  const units = (s) => graphemes(s).reduce((n, g) => n + (WIDE.test(g) ? 2 : 1), 0);
  const SENTENCE_END = /[.!?。！？।॥؟…]["'”’)\]」』）]*$/;
  const CLAUSE_END = /[,;:，、；：—–]["'”’)\]」』）]*$/;

  /** Words of a text, each with whether a space comes before it. Text without spaces is cut at word boundaries. */
  function atomsOf(text, max) {
    const out = [];
    for (const token of String(text).split(/\s+/).filter(Boolean)) {
      let parts = [token];
      if (UNSPACED.test(token)) {
        parts = [];
        let open = "";
        const pieces = wordSeg ? Array.from(wordSeg.segment(token), (x) => x.segment) : graphemes(token);
        for (const piece of pieces) {
          if (/^[「『（(“‘[]+$/.test(piece)) open += piece; // an opening bracket stays with what follows
          else if (parts.length && !open && /^[\p{P}\p{S}ーっゃゅょ]+$/u.test(piece)) parts[parts.length - 1] += piece; // never start a line with 。、
          else { parts.push(open + piece); open = ""; }
        }
        if (open) parts.push(open);
      }
      parts.forEach((p, i) => {
        // A "word" longer than a line (a link, a run of symbols) is cut by characters.
        if (units(p) <= max) { out.push({ s: p, space: i === 0 }); return; }
        let cur = "", first = i === 0;
        for (const g of graphemes(p)) {
          if (cur && units(cur + g) > max) { out.push({ s: cur, space: first }); cur = ""; first = false; }
          cur += g;
        }
        if (cur) out.push({ s: cur, space: first });
      });
    }
    return out;
  }
  const join = (atoms) => atoms.reduce((s, a, i) => s + (i && a.space ? " " : "") + a.s, "");

  /** The atoms as one or two lines (null when they do not fit): balanced, breaking after punctuation when it can. */
  function linesOf(atoms, max, maxLines) {
    const whole = join(atoms);
    if (units(whole) <= max) return [whole];
    if (maxLines < 2) return null;
    let best = null, score = Infinity;
    for (let i = 1; i < atoms.length; i++) {
      const a = join(atoms.slice(0, i)), b = join(atoms.slice(i));
      const ua = units(a), ub = units(b);
      if (ua > max) break;
      if (ub > max) continue;
      const s = Math.max(ua, ub) - (SENTENCE_END.test(a) ? 8 : CLAUSE_END.test(a) ? 5 : 0);
      if (s < score) { score = s; best = [a, b]; }
    }
    return best;
  }

  /** Split after every atom that matches re. */
  function cutAfter(atoms, re) {
    const out = [];
    let cur = [];
    for (const a of atoms) { cur.push(a); if (re.test(a.s)) { out.push(cur); cur = []; } }
    if (cur.length) out.push(cur);
    return out;
  }
  /** One segment's atoms as caption-sized groups: whole sentences, then clauses, then words. */
  function groupsOf(atoms, max, maxLines) {
    const fits = (x) => Boolean(linesOf(x, max, maxLines));
    const out = [];
    for (const sentence of cutAfter(atoms, SENTENCE_END)) {
      if (fits(sentence)) { out.push(sentence); continue; }
      // Clauses, packed together while they fit; a clause too long on its own is cut into even parts.
      let cur = [];
      for (const clause of cutAfter(sentence, CLAUSE_END)) {
        if (fits(cur.concat(clause))) { cur = cur.concat(clause); continue; }
        if (cur.length) out.push(cur);
        cur = [];
        if (fits(clause)) { cur = clause; continue; }
        const total = units(join(clause));
        const target = total / Math.ceil(total / (max * maxLines * 0.9));
        for (const a of clause) {
          if (cur.length && (units(join(cur)) >= target || !fits(cur.concat(a)))) { out.push(cur); cur = []; }
          cur.push(a);
        }
      }
      if (cur.length) out.push(cur);
    }
    return out;
  }

  /** Sound notes such as "[Music]", "(applause)" or "♪" are not speech. */
  function speechText(s) {
    const t = String(s || "").replace(/\[[^\]]*\]|\([^)]*\)|（[^）]*）|【[^】]*】|\*[^*]*\*|[♪♫]/g, " ").replace(/>>/g, " ").replace(/\s+/g, " ").trim();
    return /[\p{L}\p{N}]/u.test(t) ? t : "";
  }

  /**
   * Readable captions from speech segments. Pure.
   * segments: [{ start, end, text }] in seconds. opts: { max: characters per line, maxLines, minDur, from, to }.
   * Returns [{ a, b, text }] in order, at most `maxLines` lines each, inside [from, to], never overlapping.
   * Each segment's time is shared among its captions in proportion to their length, so times are approximate.
   */
  function splitCaptions(segments, { max = 42, maxLines = 2, minDur = 0.8, from = 0, to = Infinity } = {}) {
    let cues = [];
    for (const g of [...segments].sort((x, y) => x.start - y.start)) {
      const atoms = atomsOf(speechText(g.text), max);
      if (!atoms.length || !(g.end > g.start)) continue;
      const groups = groupsOf(atoms, max, maxLines);
      const weights = groups.map((x) => Math.max(1, units(join(x))));
      const total = weights.reduce((n, w) => n + w, 0);
      let done = 0;
      groups.forEach((x, i) => {
        const a = g.start + ((g.end - g.start) * done) / total;
        done += weights[i];
        cues.push({ atoms: x, a, b: g.start + ((g.end - g.start) * done) / total });
      });
    }
    for (const c of cues) { c.a = Math.max(from, Math.min(c.a, to)); c.b = Math.max(c.a, Math.min(c.b, to)); }
    // No overlaps: a caption starts where the one before it ends, at the earliest.
    for (let i = 1; i < cues.length; i++) { cues[i].a = Math.max(cues[i].a, cues[i - 1].b); cues[i].b = Math.max(cues[i].b, cues[i].a); }
    // Too short to read: use the silence around it, then join a neighbour, then borrow from a neighbour.
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      if (c.b - c.a >= minDur - 1e-9) continue;
      const prevB = i ? cues[i - 1].b : from, nextA = i + 1 < cues.length ? cues[i + 1].a : to;
      c.b = Math.max(c.b, Math.min(c.a + minDur, nextA));
      if (c.b - c.a < minDur) c.a = Math.min(c.a, Math.max(prevB, c.b - minDur));
      if (c.b - c.a >= minDur - 1e-9) continue;
      const near = (x, y) => y.a - x.b <= 1 && linesOf(x.atoms.concat(y.atoms), max, maxLines);
      if (i + 1 < cues.length && near(c, cues[i + 1])) { cues.splice(i, 2, { atoms: c.atoms.concat(cues[i + 1].atoms), a: c.a, b: cues[i + 1].b }); i--; continue; }
      if (i && near(cues[i - 1], c)) { cues.splice(i - 1, 2, { atoms: cues[i - 1].atoms.concat(c.atoms), a: cues[i - 1].a, b: c.b }); i -= 2; continue; }
      const n = cues[i + 1], p = cues[i - 1];
      if (n) { const take = Math.max(0, Math.min(minDur - (c.b - c.a), n.a - c.b + (n.b - n.a - minDur))); c.b += take; n.a = Math.max(n.a, c.b); }
      if (p && c.b - c.a < minDur) { const take = Math.max(0, Math.min(minDur - (c.b - c.a), c.a - p.b + (p.b - p.a - minDur))); c.a -= take; p.b = Math.min(p.b, c.a); }
    }
    const ms = (t) => Math.round(t * 1000) / 1000;
    return cues.map((c) => ({ a: ms(c.a), b: ms(c.b), text: (linesOf(c.atoms, max, maxLines) || [join(c.atoms)]).join("\n") })).filter((c) => c.b - c.a >= 0.05);
  }

  /** New cues cut down to the room left between the captions already there (for "add"). */
  function fitAround(cues, taken, min = 0.3) {
    const out = [];
    for (const q of cues) {
      let free = [[q.a, q.b]];
      for (const t of taken) free = free.flatMap(([a, b]) => (t.b <= a || t.a >= b ? [[a, b]] : [[a, t.a], [t.b, b]].filter(([x, y]) => y > x)));
      const best = free.sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]))[0];
      if (best && best[1] - best[0] >= min) out.push({ a: best[0], b: best[1], text: q.text });
    }
    return out;
  }

  /**
   * A segment tightened to where there is sound in pcm (16-bit mono), or null when that stretch is silent.
   * Whisper often starts a segment in the silence before the words; this removes most of that.
   */
  function trimToSound(g, pcm, rate = RATE) {
    const step = Math.round(rate * 0.02);
    const i0 = Math.max(0, Math.floor((g.start * rate) / step)), i1 = Math.min(Math.ceil(pcm.length / step), Math.ceil((g.end * rate) / step));
    const rms = [];
    for (let k = i0; k < i1; k++) {
      let s = 0, n = 0;
      for (let i = k * step; i < Math.min(pcm.length, (k + 1) * step); i++) { s += pcm[i] * pcm[i]; n++; }
      rms.push(n ? Math.sqrt(s / n) / 32768 : 0);
    }
    const peak = rms.reduce((m, v) => Math.max(m, v), 0);
    if (peak < 0.003) return null; // below about −50 dBFS: nothing anyone would hear
    const floor = Math.max(0.0018, peak * 0.03);
    let a = 0, b = rms.length - 1;
    while (a < b && rms[a] < floor) a++;
    while (b > a && rms[b] < floor) b--;
    const start = Math.max(g.start, ((i0 + a) * step) / rate - 0.08);
    const end = Math.min(g.end, ((i0 + b + 1) * step) / rate + 0.15);
    return end > start ? { ...g, start, end } : g;
  }

  /* ------------------------------------------------------------ sound of the timeline */
  /** Low-pass at about 7 kHz and keep every third sample: 48 kHz -> 16 kHz. */
  const TAPS = (() => {
    const half = 31, fc = 7200 / 48000, out = [];
    for (let i = -half; i <= half; i++) {
      const x = i === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * i) / (Math.PI * i);
      out.push(x * (0.54 + 0.46 * Math.cos((Math.PI * i) / half)));
    }
    const sum = out.reduce((n, v) => n + v, 0);
    return Float32Array.from(out, (v) => v / sum);
  })();
  function decimate(src, out, at) {
    const half = (TAPS.length - 1) / 2;
    for (let k = 0; at + k < out.length && k * 3 < src.length; k++) {
      let s = 0;
      for (let t = 0, i = k * 3 - half; t < TAPS.length; t++, i++) if (i >= 0 && i < src.length) s += src[i] * TAPS[t];
      out[at + k] = Math.max(-1, Math.min(1, s)) * 32767;
    }
  }
  /** The mix of project[a, b) as 16 kHz mono samples, a minute at a time. */
  async function renderSpeech(env, a, b, { onProgress = () => {}, check = () => {} } = {}) {
    const out = new Int16Array(Math.max(1, Math.round((b - a) * RATE)));
    const chunk = 60;
    for (let t = a; t < b - 1e-6; t += chunk) {
      check();
      const end = Math.min(b, t + chunk);
      const oac = new OfflineAudioContext(1, Math.max(1, Math.ceil((end - t) * 48000)), 48000);
      NS.scheduleAudio(oac, oac.destination, env.project, t, end, 0, env.audioOf, (c) => env.bufferFor(c, oac));
      const buf = await oac.startRendering();
      decimate(buf.getChannelData(0), out, Math.round((t - a) * RATE));
      onProgress((end - a) / (b - a));
    }
    check();
    return out;
  }
  function wavOf(pcm) {
    const head = new DataView(new ArrayBuffer(44));
    const tag = (at, s) => { for (let i = 0; i < s.length; i++) head.setUint8(at + i, s.charCodeAt(i)); };
    tag(0, "RIFF"); head.setUint32(4, 36 + pcm.length * 2, true); tag(8, "WAVEfmt "); head.setUint32(16, 16, true);
    head.setUint16(20, 1, true); head.setUint16(22, 1, true); head.setUint32(24, RATE, true); head.setUint32(28, RATE * 2, true);
    head.setUint16(32, 2, true); head.setUint16(34, 16, true); tag(36, "data"); head.setUint32(40, pcm.length * 2, true);
    return new Blob([head.buffer, pcm], { type: "audio/wav" });
  }

  /* ------------------------------------------------------------ what can be captioned */
  const sounding = (app) => NS.audioClips(app.project, (id) => app.rt.get(id)?.audio);
  /** Music in this editor's sense: clips on audio tracks that are not marked as voice (they duck). */
  const hasMusic = (app) => { const all = sounding(app); return all.some((x) => x.duckable) && all.some((x) => !x.duckable); };
  /** The one selected clip that can make sound, or null. */
  function selectedClip(app) {
    const s = app.selected().filter((c) => c.type === "audio" || (c.type === "video" && !c.detached));
    return s.length === 1 ? s[0] : null;
  }
  const fail = (code, message, hint) => Object.assign(new Error(message), { code, hint });

  /** The project to listen to and its time range for a source: "all" | "nomusic" | "clip". */
  function sourceOf(app, source, clipId) {
    const p = app.project;
    let clips = p.clips.filter((c) => c.type === "video" || c.type === "audio" || c.type === "image" || (c.type === "text" && !c.caption));
    let a = 0, b;
    if (source === "clip") {
      const c = app.clip(clipId);
      if (!c) throw fail("E-VIDEO-CAPTION-CLIP", "That clip is no longer on the timeline.", "Select a clip and try again.");
      const tr = p.tracks.find((t) => t.id === c.track);
      if (c.muted || (tr && tr.muted)) throw fail("E-VIDEO-NO-SOUND", "The selected clip is muted, so there is nothing to hear.", "Unmute it, or choose the whole project.");
      clips = [c];
      a = c.start; b = NS.clipEnd(c);
    } else {
      if (source === "nomusic") { const music = new Set(sounding(app).filter((x) => x.duckable).map((x) => x.c.id)); clips = clips.filter((c) => !music.has(c.id)); }
      b = NS.duration({ ...p, clips: p.clips.filter((c) => !c.caption) });
    }
    return { project: { ...p, clips }, a, b };
  }

  /* ------------------------------------------------------------ the dialog */
  function openDialog(app) {
    const { h, icon, iconBtn } = app;
    const B = window.OXI_WASM_BRIDGE;
    if (app.root.querySelector(".ed-video-captions")) return;
    if (app.playing) app.togglePlay();
    // Language and model are remembered; the source always starts as the whole project.
    const settings = { language: "auto", model: "tiny", source: "all" };
    try { const kept = JSON.parse(localStorage.getItem("oxi-video-captions") || "{}"); Object.assign(settings, { language: kept.language || "auto", model: kept.model }); } catch { /* private mode */ }
    settings.model = settings.model === "base" ? "base" : "tiny";
    const clip = selectedClip(app);
    const music = hasMusic(app);

    let job = null;                     // AbortController of the run
    let ready = false, closed = false;
    const dlg = h("dialog", { class: "ed-video-dialog ed-video-captions", "aria-label": "Auto captions" });
    const body = h("div", { class: "ed-video-dlg-body" });
    const foot = h("div", { class: "ed-video-dlg-foot" });
    const closeBtn = iconBtn("close", "Close", () => dlg.close());
    dlg.append(h("div", { class: "ed-video-dlg-head" }, h("h2", { text: "Auto captions" }), closeBtn), body, foot);

    const remember = () => { try { localStorage.setItem("oxi-video-captions", JSON.stringify({ language: settings.language, model: settings.model })); } catch { /* private mode */ } };
    const choose = (label, options, key, onChange) => {
      const s = h("select", { class: "ed-video-select", "aria-label": label, dataset: { cap: key } });
      for (const [v, text] of options) s.append(h("option", { value: v, text }));
      s.value = settings[key];
      if (s.selectedIndex < 0) { s.selectedIndex = 0; settings[key] = s.value; }
      s.addEventListener("change", () => { settings[key] = s.value; remember(); if (onChange) onChange(); });
      return h("div", { class: "ed-video-field" }, h("div", { class: "ed-video-field-top" }, h("span", { class: "ed-video-label", text: label })), s);
    };
    const specOpts = (B && B.ML_SPECS && B.ML_SPECS.transcribe.opts) || [];
    const choicesOf = (key, fallback) => (specOpts.find((o) => o.key === key) || {}).choices || fallback;

    const sources = [["all", "Everything you hear (the whole project)"]];
    if (music) sources.push(["nomusic", "Without music (leave out audio tracks)"]);
    if (clip) sources.push(["clip", `Only the selected clip (${(app.media(clip.media) || {}).name || "clip"})`]);
    const form = h("div", { class: "ed-video-capform" },
      choose("Sound to caption", sources, "source"),
      choose("Spoken language", choicesOf("language", [["auto", "Detect automatically"], ["en", "English"]]), "language"),
      choose("Model", choicesOf("model", [["tiny", "Tiny"], ["base", "Base"]]), "model", () => checkModel()));
    const modelBox = h("div", { class: "ed-video-capmodel" });
    const note = h("p", { class: "ed-video-hint", text: "Check names and unclear passages: words and times can be a little off." });
    body.append(form, modelBox, note);

    const stageText = h("span", { class: "ed-video-capstage" });
    const clockText = h("span", { class: "ed-video-captime" });
    const bar = h("i");
    const meter = h("div", { class: "ed-video-meter", role: "progressbar", "aria-label": "Captioning progress", "aria-valuemin": "0", "aria-valuemax": "100" }, bar);
    const progress = h("div", { class: "ed-video-capprog", hidden: true }, h("div", { class: "ed-video-capline", role: "status" }, stageText, clockText), meter);
    const message = h("div", { class: "ed-video-capmsg", role: "alert", hidden: true });
    const buttons = h("div", { class: "ed-video-btnrow ed-video-dlg-btns" });
    foot.append(progress, message, buttons);

    const showError = (e) => {
      message.hidden = false;
      message.replaceChildren(h("b", { text: e.message }), e.hint ? h("span", { text: e.hint }) : "", e.code ? h("code", { class: "ed-video-code", text: e.code }) : "");
    };
    function drawButtons() {
      const n = NS.captionCues(app.project).length;
      const start = (mode, label, cls) => h("button", { type: "button", class: `btn ${cls}`, disabled: !ready || null, dataset: { capgo: mode }, onClick: () => run(mode) }, mode === "add" ? null : icon("sparkle", 15), h("span", { text: label }));
      const cancel = h("button", { type: "button", class: "btn btn--ghost", dataset: { capcancel: "1" }, text: "Cancel", onClick: () => { if (job) job.abort(); else dlg.close(); } });
      if (job) { buttons.replaceChildren(cancel); cancel.focus(); return; }
      if (n) buttons.replaceChildren(h("p", { class: "ed-video-hint", text: `This project has ${n} caption${n === 1 ? "" : "s"}. Replace them, or add new ones in the gaps?` }), cancel, start("add", "Add to them", "btn--ghost"), start("replace", "Replace captions", "btn--primary"));
      else buttons.replaceChildren(cancel, start("replace", "Make captions", "btn--primary"));
    }

    /* the model: the site's own card (size, licence, host, button, progress); nothing downloads without a press */
    let panel = null;
    async function checkModel() {
      const id = `whisper-${settings.model}`;
      if (!B) { modelBox.replaceChildren(h("p", { class: "ed-video-hint ed-video-err", text: "The speech engine is not on this page. Reload and try again." })); return; }
      const has = await B.modelInstalled(id).catch(() => false);
      if (closed || id !== `whisper-${settings.model}`) return;
      ready = has;
      if (has) { modelBox.replaceChildren(h("p", { class: "ed-video-hint", text: `The ${settings.model} model is on this device.` })); }
      else {
        if (!panel) panel = B.modelsPanel(app.ctx, [id], () => checkModel());
        else panel.setIds([id]);
        if (!panel.node.isConnected) modelBox.replaceChildren(h("p", { class: "ed-video-hint", text: "Needed once; then it works offline." }), panel.node);
      }
      if (!job) drawButtons();
    }

    /* the run */
    async function run(mode) {
      if (job || !ready) return;
      const ctl = new AbortController();
      job = ctl;
      const signal = ctl.signal;
      const gen = app.generation;
      const cancelled = () => fail("E-CANCELLED", "Cancelled.");
      const check = () => { if (signal.aborted) throw cancelled(); };
      message.hidden = true;
      progress.hidden = false;
      form.inert = modelBox.inert = true;
      closeBtn.disabled = true;
      drawButtons();
      const t0 = performance.now();
      let label = "", frac = null, eta = "";
      const paint = () => {
        stageText.textContent = label;
        const s = Math.floor((performance.now() - t0) / 1000);
        clockText.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}${eta}`;
        bar.style.width = frac === null ? "0%" : `${Math.round(frac * 100)}%`;
        if (frac === null) meter.removeAttribute("aria-valuenow"); else meter.setAttribute("aria-valuenow", String(Math.round(frac * 100)));
        meter.classList.toggle("is-busy", frac === null);
      };
      const stage = (text, x = null, rest = "") => { label = text; frac = x; eta = rest; paint(); };
      const ticker = setInterval(paint, 500);
      // Rendering cannot be stopped half way through a minute; Cancel answers at once all the same.
      const abortable = (promise) => new Promise((res, rej) => {
        const stop = () => rej(cancelled());
        if (signal.aborted) return stop();
        signal.addEventListener("abort", stop, { once: true });
        promise.then(res, rej).finally(() => signal.removeEventListener("abort", stop));
      });
      try {
        stage("Preparing the sound…");
        // Sound of freshly added videos may still be decoding.
        const pending = () => sounding0().some((r) => r && (r.status === "loading" || r.status === "converting" || (r.info.kind === "video" && r.status === "ready" && !r.audioDone)));
        const sounding0 = () => app.project.clips.filter((c) => c.type === "video" || c.type === "audio").map((c) => app.rt.get(c.media));
        while (pending()) { check(); await new Promise((r) => setTimeout(r, 100)); }
        const src = sourceOf(app, settings.source, clip && clip.id);
        const audioOf = (id) => app.rt.get(id)?.audio;
        if (!(src.b - src.a > 0) || !NS.audioClips(src.project, audioOf).length) {
          throw fail("E-VIDEO-NO-SOUND", "There is no sound to caption.", "Add a clip with sound, or check that clips and tracks are not muted.");
        }
        if (src.b - src.a > MAX_SECONDS) throw fail("E-VIDEO-TOO-LONG", `That is more than ${MAX_SECONDS / 60} minutes of sound, too much for a browser tab.`, "Select one clip and caption only that, or split the project.");
        const signature = sigOf(app);
        await abortable(app.player.prepareAudio(src.a, src.b));
        const pcm = await abortable(renderSpeech({ project: src.project, audioOf, bufferFor: (c) => app.player.exportBuffer(c) }, src.a, src.b, { check, onProgress: (x) => stage("Preparing the sound…", x) }));
        let loud = 0;
        for (let i = 0; i < pcm.length; i++) if (pcm[i] > loud || -pcm[i] > loud) loud = Math.abs(pcm[i]);
        if (loud < 100) throw fail("E-VIDEO-NO-SOUND", "The sound is silent here.", "Check the volume of the clips and tracks, then try again.");
        const res = await B.transcribe(wavOf(pcm), {
          model: settings.model, language: settings.language, signal,
          onProgress: (p) => {
            if (p.stage === "decode") stage("Reading the sound…");
            else if (p.stage === "load") stage("Loading the model…");
            else if (p.total > 0) {
              const left = p.done > 0 ? Math.max(1, Math.round((p.elapsed / p.done) * (p.total - p.done))) : 0;
              stage(`Listening… part ${Math.min(p.total, p.done + 1)} of ${p.total}`, p.done / p.total, left ? ` · about ${left < 90 ? `${left} s` : `${Math.round(left / 60)} min`} left` : "");
            } else {
              // The engine reports its 30 s parts late, often all at the end, so say what to expect instead.
              const secs = Math.ceil(src.b - src.a), mins = Math.max(1, Math.round((secs * (settings.model === "base" ? 1 : 0.5)) / 60));
              stage(`Listening to ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")} of sound…`, null, secs > 90 ? ` · often about ${mins} min on a recent laptop` : "");
            }
          },
        });
        check();
        if (closed || !app.root.isConnected || app.generation !== gen) return;
        if (sigOf(app) !== signature) throw fail("E-VIDEO-CHANGED", "The timeline changed while the captions were being made, so their times would be wrong.", "Run it again.");
        const heard = res.segments.filter((g) => speechText(g.text)).map((g) => trimToSound(g, pcm)).filter(Boolean)
          .map((g) => ({ ...g, start: g.start + src.a, end: g.end + src.a }));
        let cues = splitCaptions(heard, { max: lineLength(app), from: src.a, to: src.b });
        if (!cues.length) throw fail("E-VIDEO-NO-SPEECH", "No speech was found.", "Set the spoken language, try the base model, or check that the voice is loud enough.");
        const old = app.project.clips.filter((c) => c.type === "text" && c.caption);
        const found = cues.length;
        if (mode === "add") cues = fitAround(cues, old.map((c) => ({ a: c.start, b: NS.clipEnd(c) })));
        if (!cues.length) throw fail("E-VIDEO-NO-ROOM", "The captions already there cover all the speech found, so nothing was added.", "Choose Replace captions instead.");
        app.addCaptionCues(cues, { replace: mode === "replace" });
        const left = found - cues.length;
        app.toast(`Added ${cues.length} caption${cues.length === 1 ? "" : "s"}.${left ? ` ${left} left out: other captions are there.` : ""} Check names and unclear words. Undo removes them.`);
        job = null;
        dlg.close();
      } catch (e) {
        if (closed) return;
        if (e && e.code === "E-CANCELLED") { message.hidden = true; return; }
        const raw = String((e && e.message) || e);
        if (/out of memory|memory access|allocation failed|array buffer|invalid array length|rangeerror/i.test(`${e && e.name} ${raw}`)) {
          showError(fail("E-VIDEO-MEMORY", "This device ran out of memory while making captions.", "Close other tabs, use the tiny model, or caption one clip at a time."));
        } else showError({ message: raw, hint: (e && e.hint) || "Try again. If it keeps failing, caption one clip at a time.", code: e && e.code });
      } finally {
        clearInterval(ticker);
        job = null;
        if (!closed) {
          progress.hidden = true;
          form.inert = modelBox.inert = false;
          closeBtn.disabled = false;
          drawButtons();
          if (!message.hidden) message.scrollIntoView({ block: "nearest" });
          checkModel();
        }
      }
    }

    const stop = () => { if (job) job.abort(); if (dlg.open) dlg.close(); };
    const offs = [app.on("dispose", stop), app.on("replaced", stop)];
    app.captioning = () => Boolean(job);
    dlg.addEventListener("cancel", (e) => { if (job) e.preventDefault(); });
    dlg.addEventListener("close", () => {
      closed = true;
      if (job) job.abort();
      for (const off of offs) off();
      app.captioning = null;
      dlg.remove();
    }, { once: true });
    app.root.append(dlg);
    drawButtons();
    dlg.showModal();
    checkModel();
  }

  /** Characters per line that fit the frame at the caption size (vertical video has less room), at most 42. */
  function lineLength(app) {
    const s = app.project.settings;
    const { W, H } = NS.dims(s, s.res);
    const px = NS.CAPTION_STYLE.size * (Math.min(W, H) / 1080);
    return Math.max(16, Math.min(42, Math.floor((W * 0.9) / (px * 0.54))));
  }
  /** Everything that decides what is heard and when. */
  const sigOf = (app) => JSON.stringify([
    app.project.clips.filter((c) => c.type === "video" || c.type === "audio").map((c) => [c.id, c.track, c.start, c.in, c.out, c.speed, c.ramp, c.reverse, c.muted, c.volume, c.detached]),
    app.project.tracks.map((t) => [t.id, t.muted, t.volume]),
  ]);

  NS.captions = { splitCaptions, fitAround, trimToSound, speechText, units, renderSpeech, openDialog };
})();
