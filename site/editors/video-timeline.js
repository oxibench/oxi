/* Oxibench video editor · the timeline: ruler, tracks, clips with filmstrips and waveforms,
 * drag to arrange (magnetic main track), trim handles, snapping, zoom, scrubbing, markers,
 * loop range, drop from the media bin or the desktop. */
"use strict";

(function () {
  const NS = (window.OXI_VIDEO = window.OXI_VIDEO || {});

  NS.Timeline = function Timeline(app) {
    const V = app.V, { h, icon, iconBtn } = app;
    const el = h("div", { class: "ed-video-tl-inner" });
    const grip = h("div", { class: "ed-video-tl-grip", role: "separator", "aria-orientation": "horizontal", "aria-label": "Resize timeline", tabindex: "0" });
    const zoomRange = h("input", { type: "range", min: "0", max: "1000", value: "500", class: "ed-video-zoom", "aria-label": "Timeline zoom" });
    const snapBtn = iconBtn("magnet", "Snapping", () => { app.snap = !app.snap; snapBtn.setAttribute("aria-pressed", String(app.snap)); }, { attrs: { "aria-pressed": "true" } });
    const splitBtn = iconBtn("split", "Split at playhead", () => app.splitAt(), { kbd: "S" });
    const delBtn = iconBtn("trash", "Delete (Shift: ripple delete)", (e) => app.deleteSelected(e.shiftKey), { kbd: "Del" });
    const dupBtn = iconBtn("copy", "Duplicate", () => app.duplicateSelected(), { kbd: "⌘D" });
    const detachBtn = iconBtn("link", "Detach audio", () => { const c = app.selected()[0]; if (c) app.detachAudio(c); });
    const bar = h("div", { class: "ed-video-tl-bar" },
      h("div", { class: "ed-video-tgroup" }, splitBtn, delBtn, dupBtn, detachBtn,
        iconBtn("marker", "Add marker", () => app.addMarker(), { kbd: "M" }), snapBtn),
      h("div", { class: "ed-video-tgroup ed-video-hide-phone" },
        h("button", { type: "button", class: "btn btn--ghost btn--sm ed-video-addtrack", onClick: () => app.addTrack("overlay"), title: "Add an overlay track" }, icon("plus", 14), "Overlay"),
        h("button", { type: "button", class: "btn btn--ghost btn--sm ed-video-addtrack", onClick: () => app.addTrack("audio"), title: "Add an audio track" }, icon("plus", 14), "Audio")),
      h("div", { class: "ed-video-tgroup ed-video-zoomgroup" },
        iconBtn("zout", "Zoom out", () => zoom(0.8), { kbd: "−" }), zoomRange, iconBtn("zin", "Zoom in", () => zoom(1.25), { kbd: "+" }),
        iconBtn("fit", "Fit timeline", () => fit())),
    );
    const scroller = h("div", { class: "ed-video-tl-scroll", tabindex: "0", "aria-label": "Timeline tracks" });
    const content = h("div", { class: "ed-video-tl-content" });
    const ruler = h("canvas", { class: "ed-video-tl-ruler", "aria-label": "Time ruler: click or drag to move the playhead" });
    const corner = h("div", { class: "ed-video-tl-corner" });
    const rulerRow = h("div", { class: "ed-video-tl-rulerrow" }, corner, ruler);
    const rows = h("div", { class: "ed-video-tl-rows" });
    const playhead = h("div", { class: "ed-video-tl-playhead", "aria-hidden": "true" });
    const snapLine = h("div", { class: "ed-video-tl-snap", hidden: true, "aria-hidden": "true" });
    const insLine = h("div", { class: "ed-video-tl-ins", hidden: true, "aria-hidden": "true" });
    content.append(rulerRow, rows, playhead, snapLine, insLine);
    scroller.append(content);
    el.append(grip, bar, scroller);

    let headW = 112;
    const MINPPS = 4, MAXPPS = 600;
    const ppsToRange = (p) => Math.round((Math.log(p / MINPPS) / Math.log(MAXPPS / MINPPS)) * 1000);
    const rangeToPps = (v) => MINPPS * (MAXPPS / MINPPS) ** (v / 1000);
    // The lane width is read once per render (before any DOM writes), so drawing never forces a layout.
    let laneWc = null, rulerH = 0, rulerCss = null;
    /** Theme colours for the ruler, read while the styles are clean (at the start of a render). */
    function readCss() {
      const css = getComputedStyle(app.root);
      rulerCss = { tx: css.getPropertyValue("--text-tertiary").trim() || "#888", acc: css.getPropertyValue("--accent-primary").trim() || "#3b82f6", mono: css.getPropertyValue("--font-mono") || "monospace" };
      headW = parseFloat(css.getPropertyValue("--ed-video-head-w")) || 112;
    }
    const laneW = () => (laneWc !== null ? laneWc : (laneWc = Math.max(0, scroller.clientWidth - headW)));
    const xOf = (t) => t * app.pps;
    const tOf = (clientX) => {
      const r = scroller.getBoundingClientRect();
      return Math.max(0, (clientX - r.left - headW + scroller.scrollLeft) / app.pps);
    };
    let clipEls = new Map();
    let rowEls = new Map(); // track id -> { row, lane, sig }
    let fitted = false;

    /* ---------------- render
     * Elements are kept between renders: a clip whose look has not changed keeps its element (and its filmstrip
     * canvas) and only gets its position updated, so a drag among hundreds of clips rebuilds one or two of them. */
    function contentWidth() {
      const d = app.duration();
      return headW + Math.max(laneW() * 1.2, (d + Math.max(10, d * 0.25)) * app.pps);
    }
    function render() {
      readCss();
      laneWc = null;
      laneW();
      rulerH = ruler.clientHeight || 26;
      const p = app.project;
      const W = contentWidth();
      if (content._w !== W) { content._w = W; content.style.width = `${W}px`; }
      const main = V.mainClips(p);
      const mainIdx = new Map(main.map((c, i) => [c.id, i]));
      const nextRows = new Map(), nextEls = new Map(), order = [];
      for (const tr of p.tracks) {
        const clips = p.clips.filter((c) => c.track === tr.id);
        const removable = tr.kind !== "main" && !clips.length && p.tracks.filter((x) => x.kind === tr.kind).length > 1;
        const rsig = `${tr.name}|${tr.kind}|${tr.hidden}|${tr.muted}|${removable}`;
        let R = rowEls.get(tr.id);
        if (!R || R.sig !== rsig) {
          const lane = R ? R.lane : h("div", { class: "ed-video-tl-lane", dataset: { track: tr.id } });
          const head = h("div", { class: "ed-video-tl-head" },
            h("span", { class: "ed-video-tl-tname", text: tr.name, title: tr.name }),
            h("span", { class: "ed-video-tl-tbtns" },
              tr.kind !== "audio" ? iconBtn(tr.hidden ? "eyeoff" : "eye", tr.hidden ? `Show ${tr.name}` : `Hide ${tr.name}`, () => app.edit((pp) => { const t = pp.tracks.find((x) => x.id === tr.id); t.hidden = !t.hidden; }), { size: 15, class: "ed-video-ib--xs", attrs: { "aria-pressed": String(tr.hidden) } }) : null,
              iconBtn(tr.muted ? "mute" : "vol", tr.muted ? `Unmute ${tr.name}` : `Mute ${tr.name}`, () => app.edit((pp) => { const t = pp.tracks.find((x) => x.id === tr.id); t.muted = !t.muted; }), { size: 15, class: "ed-video-ib--xs", attrs: { "aria-pressed": String(tr.muted) } }),
              removable ? iconBtn("close", `Remove ${tr.name}`, () => app.edit((pp) => { pp.tracks = pp.tracks.filter((x) => x.id !== tr.id); }), { size: 14, class: "ed-video-ib--xs" }) : null),
          );
          const row = h("div", { class: `ed-video-tl-row ed-video-tl-row--${tr.kind}${tr.hidden ? " is-hidden" : ""}${tr.muted ? " is-muted" : ""}`, dataset: { track: tr.id } }, head, lane);
          R = { row, lane, sig: rsig };
        }
        const lw = `${W - headW}px`;
        if (R.lane._w !== lw) { R.lane._w = lw; R.lane.style.width = lw; }
        const want = new Set();
        for (const c of clips) {
          const sig = clipSig(c, mainIdx, main);
          let ce = clipEls.get(c.id);
          if (!ce || ce._sig !== sig) { ce = clipEl(c, tr, mainIdx, main); ce._sig = sig; }
          place(ce, c, mainIdx);
          if (ce.parentNode !== R.lane) R.lane.append(ce);
          want.add(ce);
          nextEls.set(c.id, ce);
        }
        for (const ch of [...R.lane.children]) if (!want.has(ch)) ch.remove();
        nextRows.set(tr.id, R);
        order.push(R.row);
      }
      if (order.length !== rows.children.length || order.some((r, i) => rows.children[i] !== r)) rows.replaceChildren(...order);
      rowEls = nextRows;
      clipEls = nextEls;
      if (!fitted && app.duration() > 0 && laneW() > 0) { fitted = true; fit(); return; }
      zoomRange.value = String(ppsToRange(app.pps));
      updateButtons();
      drawRuler();
      drawArt();
      updatePlayhead(false);
    }
    function clipName(c) {
      if (c.type === "text") return (c.text && c.text.content ? c.text.content : "Text").replace(/\s+/g, " ");
      const m = app.media(c.media);
      return m ? m.name : "Missing media";
    }
    const coarse = matchMedia("(pointer: coarse)");
    function badgesOf(c, m) {
      const badges = [];
      if (c.speed !== 1 && !V.isFreeze(c)) badges.push(`${Math.round(c.speed * 100) / 100}×`);
      if (c.ramp && V.RAMPS[c.ramp]) badges.push(`ramp: ${V.RAMPS[c.ramp].name.toLowerCase()}`);
      if (c.reverse) badges.push("reversed");
      if (V.isFreeze(c)) badges.push("freeze");
      if (c.key && c.key.on) badges.push("key");
      if (c.look && c.look !== "none" && V.LOOKS[c.look]) badges.push(V.LOOKS[c.look].name.toLowerCase());
      if (V.hasCurves && V.hasCurves(c.curves)) badges.push("curves");
      if (c.lut && c.lut.id) { const L = (app.project.luts || []).find((x) => x.id === c.lut.id); badges.push(L && L.name ? `LUT ${String(L.name).slice(0, 18)}` : "LUT"); }
      if (c.box) badges.push("split screen");
      if (c.stab && c.stab.on) badges.push("steady");
      if (c.role === "voice") badges.push("voice");
      if (c.motion && V.MOTIONS && V.MOTIONS[c.motion]) badges.push(V.MOTIONS[c.motion].name.toLowerCase());
      if (c.type === "video" && c.detached) badges.push("audio detached");
      if (c.type === "video" && m && m.hasAudio === false) badges.push("no audio");
      return badges;
    }
    /** Overlap with the previous main-track clip (its transition), in seconds. */
    function overlapOf(c, mainIdx, main) {
      const i = mainIdx.get(c.id) || 0;
      if (c.track !== "main" || i < 1) return 0;
      return Math.max(0, V.clipEnd(main[i - 1]) - c.start);
    }
    /** Everything a clip element shows except its place on the timeline: same signature, same element. */
    function clipSig(c, mainIdx, main) {
      const m = c.media ? app.media(c.media) : null;
      const r = c.media ? app.rtOf(c.media) : null;
      return JSON.stringify([c.type, c.media, m && m.name, m && m.hasAudio, r && r.status, app.sel.has(c.id), c.muted, V.clipDur(c), clipName(c),
        badgesOf(c, m), c.caption, c.trans, overlapOf(c, mainIdx, main), (mainIdx.get(c.id) || 0) > 0, c.afadeIn, c.afadeOut, c.vfadeIn, c.vfadeOut, c.detached,
        c.kf ? [c.start, V.kfTimes(c)] : 0, app.pps, coarse.matches]);
    }
    /** Position, stacking and the spoken label (which says where the clip starts). */
    function place(ce, c, mainIdx) {
      const left = `${xOf(c.start)}px`, width = `${Math.max(2, xOf(V.clipDur(c)))}px`, z = String(10 + (mainIdx.get(c.id) || 0));
      // Compare with what was written last (the style object reads back re-serialised numbers).
      if (ce._l !== left) { ce._l = left; ce.style.left = left; }
      if (ce._w !== width) { ce._w = width; ce.style.width = width; }
      if (ce._z !== z) { ce._z = z; ce.style.zIndex = z; }
      const al = `${c.type} clip ${clipName(c)}, ${app.fmtDur(V.clipDur(c))} at ${app.fmtTime(c.start)}`;
      if (ce._al !== al) { ce._al = al; ce.setAttribute("aria-label", al); }
    }
    function clipEl(c, tr, mainIdx, main) {
      const d = V.clipDur(c);
      const m = c.media ? app.media(c.media) : null;
      const r = c.media ? app.rtOf(c.media) : null;
      const sel = app.sel.has(c.id);
      const ce = h("div", {
        class: `ed-video-clip ed-video-clip--${c.type}${sel ? " is-sel" : ""}${r && r.status === "error" ? " is-err" : ""}${c.muted ? " is-muted" : ""}`,
        dataset: { clip: c.id },
        role: "button", tabindex: "0",
        "aria-pressed": String(sel),
      });
      ce.append(h("canvas", { class: "ed-video-clip-art", "aria-hidden": "true" }));
      const badges = badgesOf(c, m);
      const label = h("span", { class: "ed-video-clip-label" },
        c.type === "text" ? icon("text", 12) : c.type === "audio" ? icon("audio", 12) : c.type === "image" ? icon("image", 12) : icon("video", 12),
        h("span", { class: "ed-video-clip-name", text: clipName(c) }),
        h("span", { class: "ed-video-clip-dur", text: app.fmtDur(d) }),
        ...badges.map((b) => h("span", { class: "ed-video-clip-badge", text: b })));
      // The incoming clip of a transition starts under the previous one: keep its name visible.
      const ov = c.trans ? overlapOf(c, mainIdx, main) : 0;
      if (ov > 0) label.style.left = `${Math.round(xOf(ov)) + 4}px`;
      ce.append(label);
      for (const kt of V.kfTimes(c)) if (kt <= d + 1e-6) ce.append(h("span", { class: "ed-video-clip-kf", dataset: { kt: String(kt) }, style: { left: `${xOf(kt)}px` }, "aria-hidden": "true", title: `Keyframe at ${app.fmtTime(c.start + kt, app.project.settings.fps)}: drag to move, click to go there, ⌥-click to delete` }));
      ce.append(h("span", { class: "ed-video-clip-h ed-video-clip-h--l", dataset: { edge: "l" }, "aria-hidden": "true" }), h("span", { class: "ed-video-clip-h ed-video-clip-h--r", dataset: { edge: "r" }, "aria-hidden": "true" }));
      // Fade handles (top corners): drag inwards to fade in or out. Pictures fade their picture, sound its sound, video both.
      // Only on clips wide enough that the handles leave the middle free for moving the clip.
      if ((c.type !== "text" || !c.caption) && xOf(d) >= (coarse.matches ? 120 : 48)) {
        const [fi, fo] = fadesOf(c);
        const lab = c.type === "audio" ? "sound" : c.type === "video" && !c.detached && m && m.hasAudio ? "picture and sound" : "picture";
        ce.append(
          h("span", { class: `ed-video-clip-fade ed-video-clip-fade--in${fi > 0 ? " has" : ""}`, dataset: { fade: "in" }, style: { left: `${Math.min(xOf(fi), Math.max(0, xOf(d) - 12))}px` }, title: `Fade in (${lab}): ${fi > 0 ? `${fi.toFixed(1)} s` : "drag right"}`, "aria-hidden": "true" }),
          h("span", { class: `ed-video-clip-fade ed-video-clip-fade--out${fo > 0 ? " has" : ""}`, dataset: { fade: "out" }, style: { right: `${Math.min(xOf(fo), Math.max(0, xOf(d) - 12))}px` }, title: `Fade out (${lab}): ${fo > 0 ? `${fo.toFixed(1)} s` : "drag left"}`, "aria-hidden": "true" }));
      }
      if (c.track === "main" && (mainIdx.get(c.id) || 0) > 0) {
        const td = c.trans ? overlapOf(c, mainIdx, main) : 0;
        const tb = h("button", { type: "button", class: `ed-video-trans${c.trans ? " has" : ""}`, dataset: { trans: c.id }, title: c.trans ? `Transition: ${c.trans.type} (${c.trans.dur} s)` : "Add a transition", "aria-label": c.trans ? `Transition ${c.trans.type}` : "Add a transition" }, icon("trans", 12));
        tb.style.left = `${xOf(td / 2)}px`;
        ce.append(tb);
        if (td > 0) ce.append(h("span", { class: "ed-video-clip-overlap", style: { width: `${xOf(td)}px` }, "aria-hidden": "true" }));
      }
      return ce;
    }
    /** The fade lengths a clip's handles show: sound for audio clips, the picture for the rest. */
    function fadesOf(c) {
      if (c.type === "audio") return [c.afadeIn || 0, c.afadeOut || 0];
      return [c.vfadeIn || 0, c.vfadeOut || 0];
    }
    /**
     * Keyframe diamonds: drag moves every keyframe at that time (all properties) along the clip, snapping to frames
     * and to the playhead; a click goes there; ⌥-click deletes them.
     */
    function startKfDrag(e, id, kt) {
      const c = app.clip(id);
      if (!c || !Number.isFinite(kt)) return;
      e.preventDefault();
      if (!app.sel.has(id)) app.select([id]);
      if (app.playing) app.player.pause();
      const same = (x, t) => Math.abs(x.t - t) < 1 / 240;
      if (e.altKey) {
        app.edit((p) => { const q = p.clips.find((x) => x.id === id); if (!q || !q.kf) return; for (const prop of Object.keys(q.kf)) { q.kf[prop] = q.kf[prop].filter((x) => !same(x, kt)); if (!q.kf[prop].length) delete q.kf[prop]; } });
        app.toast("Keyframe deleted.");
        return;
      }
      const x0 = e.clientX, fps = app.project.settings.fps || 30;
      let cur = kt, started = false;
      const tip = h("div", { class: "ed-video-tl-tip", role: "status" });
      const move = (ev) => {
        if (!started && Math.abs(ev.clientX - x0) < 4) return;
        const clip = app.clip(id);
        if (!clip || !clip.kf) return;
        if (!started) { started = true; app.begin(); content.append(tip); }
        const d = V.clipDur(clip);
        let nt = Math.max(0, Math.min(d, kt + (tOf(ev.clientX) - tOf(x0))));
        nt = Math.round(nt * fps) / fps;
        const ph = app.t - clip.start;
        if (Math.abs(xOf(ph) - xOf(nt)) < 6 && ph >= 0 && ph <= d) nt = ph;
        for (const prop of Object.keys(clip.kf)) {
          for (const k of clip.kf[prop]) if (same(k, cur)) k.t = nt;
          clip.kf[prop].sort((a, b) => a.t - b.t);
        }
        cur = nt;
        tip.textContent = `Keyframe ${app.fmtTime(clip.start + nt, fps)}`;
        const lane = clipEls.get(id) && clipEls.get(id).parentElement;
        const top = lane ? lane.getBoundingClientRect().top - content.getBoundingClientRect().top - 24 : 0;
        tip.style.transform = `translate(${headW + xOf(clip.start + nt)}px, ${Math.max(0, top)}px)`;
        app.seek(clip.start + nt);
        app.dirty = true; app.emit("change", { live: true });
      };
      const up = (ev, cancelled) => {
        if (!started) { if (!cancelled) app.seek(c.start + kt); return; }
        tip.remove();
        // A keyframe dropped on another of the same property replaces it.
        const clip = app.clip(id);
        if (clip && clip.kf) for (const prop of Object.keys(clip.kf)) {
          const mine = clip.kf[prop].find((k) => same(k, cur));
          if (mine) clip.kf[prop] = clip.kf[prop].filter((k) => k === mine || Math.abs(k.t - cur) >= 1 / 120);
        }
        app.commit();
      };
      capture(e, move, up);
    }
    function startFade(e, id, which) {
      const c = app.clip(id);
      if (!c) return;
      e.preventDefault();
      if (!app.sel.has(id)) app.select([id]);
      if (app.playing) app.player.pause();
      const m = c.media ? app.media(c.media) : null;
      const sound = c.type === "audio" || (c.type === "video" && !c.detached && m && m.hasAudio);
      const picture = c.type !== "audio";
      const f0 = fadesOf(c)[which === "in" ? 0 : 1];
      const t0 = tOf(e.clientX);
      app.begin();
      let raf = 0;
      const tip = h("div", { class: "ed-video-tl-tip", role: "status" });
      content.append(tip);
      const move = (ev) => {
        const clip = app.clip(id);
        if (!clip) return;
        const d = V.clipDur(clip);
        const dt = tOf(ev.clientX) - t0;
        // Snap to tenths of a second; a fade can take at most the whole clip (and 10 s).
        const v = Math.round(Math.max(0, Math.min(d, 10, f0 + (which === "in" ? dt : -dt))) * 10) / 10;
        const k = which === "in" ? "In" : "Out";
        if (picture) clip[`vfade${k}`] = v;
        if (sound) clip[`afade${k}`] = v;
        const x = which === "in" ? xOf(clip.start + v) : xOf(V.clipEnd(clip) - v);
        tip.textContent = `Fade ${which} ${v.toFixed(1)} s`;
        const lane = clipEls.get(id) && clipEls.get(id).parentElement;
        const top = lane ? lane.getBoundingClientRect().top - content.getBoundingClientRect().top - 24 : 0;
        tip.style.transform = `translate(${headW + x}px, ${Math.max(0, top)}px)`;
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => { app.dirty = true; app.emit("change", { live: true }); });
      };
      const up = () => { cancelAnimationFrame(raf); tip.remove(); app.commit(); };
      capture(e, move, up);
    }
    function updateButtons() {
      const sel = app.selected();
      delBtn.disabled = dupBtn.disabled = !sel.length;
      detachBtn.disabled = !(sel.length === 1 && sel[0].type === "video" && !sel[0].detached && app.media(sel[0].media)?.hasAudio);
      splitBtn.disabled = !app.project.clips.length;
    }

    /* ---------------- clip art: filmstrip and waveform for the visible slice only */
    let artRaf = 0;
    function drawArt() {
      cancelAnimationFrame(artRaf);
      artRaf = requestAnimationFrame(drawArtNow);
    }
    function drawArtNow() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const vis0 = scroller.scrollLeft, vis1 = vis0 + laneW();
      const waveCol = "rgba(255,255,255,0.82)";
      // Read every height first, then draw: reads between writes would force a layout per clip.
      const jobs = [];
      const hByLane = new Map();
      const byId = new Map(app.project.clips.map((c) => [c.id, c]));
      for (const [id, ce] of clipEls) {
        const c = byId.get(id);
        const cv = ce.firstChild;
        if (!c || !cv) continue;
        const lane = ce.parentNode;
        if (!hByLane.has(lane)) hByLane.set(lane, ce.clientHeight || 40);
        jobs.push([c, ce, cv, hByLane.get(lane)]);
      }
      for (const [c, , cv, hh] of jobs) {
        const cl = xOf(c.start), cr = xOf(V.clipEnd(c));
        const a = Math.max(cl, vis0 - 50), b = Math.min(cr, vis1 + 50);
        if (b <= a || c.type === "text") { if (!cv.hidden) cv.hidden = true; cv._k = null; continue; }
        if (cv.hidden) cv.hidden = false;
        const w = Math.ceil(b - a);
        const r = app.rtOf(c.media);
        const m = app.media(c.media);
        // Skip clips whose slice and content have not changed since they were last drawn.
        const key = [Math.round(a - cl), w, hh, dpr, app.pps, c.in, c.out, c.speed, c.ramp, c.reverse, c.freeze, c.volume, c.muted, c.detached,
          c.afadeIn, c.afadeOut, c.vfadeIn, c.vfadeOut, r ? r.thumbs ? r.thumbs.length : 0 : -1, Boolean(r && r.peaks), m && m.hasAudio].join("|");
        if (cv._k === key) continue;
        cv._k = key;
        cv.style.left = `${a - cl}px`; cv.style.width = `${w}px`;
        const bw = Math.max(1, Math.round(w * dpr)), bh = Math.max(1, Math.round(hh * dpr));
        if (cv.width !== bw) cv.width = bw;
        if (cv.height !== bh) cv.height = bh;
        const g = cv.getContext("2d");
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, w, hh);
        if (!r) continue;
        const d0 = V.clipDur(c);
        const showWave = !V.isFreeze(c) && (c.type === "audio" || (c.type === "video" && !c.detached && m && m.hasAudio && r.peaks));
        const filmH = c.type === "audio" ? 0 : showWave ? Math.round(hh * 0.66) : hh;
        if (filmH > 0 && r.thumbs && r.thumbs.length) {
          const th = r.thumbs;
          const tw = Math.max(8, (filmH * th[0].bmp.width) / th[0].bmp.height);
          const off = a - cl;
          for (let x = Math.floor(off / tw) * tw; x < off + w; x += tw) {
            const st = V.srcTime(c, Math.min(d0, x / app.pps));
            let lo = 0, hi = th.length - 1;
            while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (th[mid].t <= st + 1e-3) lo = mid; else hi = mid - 1; }
            g.drawImage(th[lo].bmp, x - off, 0, tw, filmH);
          }
        }
        if (showWave && r.peaks) {
          const top = filmH, wh = hh - filmH;
          g.fillStyle = waveCol;
          g.globalAlpha = c.muted ? 0.35 : 0.9;
          const pk = r.peaks;
          const vol = Math.min(2, c.volume ?? 1);
          for (let x = 0; x < w; x++) {
            const u0 = V.srcTime(c, Math.min(d0, (a - cl + x) / app.pps)), u1 = V.srcTime(c, Math.min(d0, (a - cl + x + 1) / app.pps));
            const t0 = Math.min(u0, u1), t1 = Math.max(u0, u1);
            let mx = 0;
            for (let i = Math.floor(t0 * 100), e = Math.max(i + 1, Math.ceil(t1 * 100)); i < e && i < pk.length; i++) if (pk[i] > mx) mx = pk[i];
            const bar = Math.min(1, Math.sqrt(mx * vol)) * (wh - 2); // sqrt: quiet audio stays visible
            g.fillRect(x, top + (wh - bar) / 2, 1, Math.max(0.5, bar));
          }
          g.globalAlpha = 1;
        }
        // Fades as shaded wedges.
        const fadeIn = Math.max(c.afadeIn || 0, c.vfadeIn || 0), fadeOut = Math.max(c.afadeOut || 0, c.vfadeOut || 0);
        g.fillStyle = "rgba(0,0,0,0.38)";
        if (fadeIn > 0) { const fx = xOf(fadeIn) - (a - cl); g.beginPath(); g.moveTo(-(a - cl), 0); g.lineTo(fx, 0); g.lineTo(-(a - cl), hh); g.closePath(); g.fill(); }
        if (fadeOut > 0) { const ex = cr - a, fx = ex - xOf(fadeOut); g.beginPath(); g.moveTo(ex, 0); g.lineTo(fx, 0); g.lineTo(ex, hh); g.closePath(); g.fill(); }
      }
    }

    /* ---------------- ruler */
    function drawRuler() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = laneW(), hh = rulerH || (rulerH = ruler.clientHeight || 26);
      ruler.style.width = `${w}px`;
      if (ruler.width !== Math.round(w * dpr)) ruler.width = Math.round(w * dpr);
      if (ruler.height !== Math.round(hh * dpr)) ruler.height = Math.round(hh * dpr);
      const g = ruler.getContext("2d");
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, hh);
      if (!rulerCss) readCss();
      const { tx, acc, mono } = rulerCss;
      const s0 = scroller.scrollLeft / app.pps, s1 = (scroller.scrollLeft + w) / app.pps;
      const fps = app.project.settings.fps || 30;
      const steps = [1 / fps, 2 / fps, 5 / fps, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
      const major = steps.find((s) => s * app.pps >= 72) || 600;
      const minor = major / (major >= 1 ? 5 : major * fps >= 5 ? 5 : 2);
      const L = app.project.loop;
      if (L) {
        g.fillStyle = acc; g.globalAlpha = L.on ? 0.22 : 0.08;
        g.fillRect(xOf(L.a) - scroller.scrollLeft, 0, xOf(L.b - L.a), hh);
        g.globalAlpha = 1;
      }
      g.strokeStyle = tx; g.fillStyle = tx; g.lineWidth = 1;
      g.font = `500 10.5px ${mono}`;
      g.textBaseline = "top";
      g.beginPath();
      const per = Math.round(major / minor);
      for (let i = Math.floor(s0 / minor); i * minor <= s1; i++) {
        const t = i * minor;
        const x = Math.round(xOf(t) - scroller.scrollLeft) + 0.5;
        const isMajor = i % per === 0;
        g.moveTo(x, hh); g.lineTo(x, hh - (isMajor ? 9 : 4));
        if (isMajor) {
          const fr = major < 1 ? `.${String(Math.round((t % 1) * fps)).padStart(2, "0")}` : "";
          g.fillText(app.fmtTime(t) + fr, x + 3, 4);
        }
      }
      g.globalAlpha = 0.7; g.stroke(); g.globalAlpha = 1;
      for (const mk of app.project.markers) {
        const x = xOf(mk.t) - scroller.scrollLeft;
        if (x < -10 || x > w + 10) continue;
        g.fillStyle = "#f59e0b";
        if (mk.beat) { g.globalAlpha = 0.85; g.fillRect(Math.round(x) - 1, 0, 2, 9); g.globalAlpha = 1; continue; }
        g.beginPath(); g.moveTo(x - 5, 0); g.lineTo(x + 5, 0); g.lineTo(x + 5, 8); g.lineTo(x, 13); g.lineTo(x - 5, 8); g.closePath(); g.fill();
      }
    }

    /* ---------------- playhead */
    function updatePlayhead(playing) {
      const x = headW + xOf(app.t);
      playhead.style.transform = `translateX(${x}px)`;
      if (playing) {
        const vx = xOf(app.t) - scroller.scrollLeft, w = laneW();
        if (vx > w * 0.88 || vx < 0) scroller.scrollLeft = Math.max(0, xOf(app.t) - w * 0.12);
      }
    }

    /* ---------------- zoom */
    function zoom(k, anchorClientX) {
      const r = scroller.getBoundingClientRect();
      const ax = anchorClientX !== undefined ? anchorClientX - r.left - headW : xOf(app.t) - scroller.scrollLeft;
      const at = (scroller.scrollLeft + ax) / app.pps;
      app.pps = Math.max(MINPPS, Math.min(MAXPPS, app.pps * k));
      render();
      scroller.scrollLeft = Math.max(0, at * app.pps - ax);
      drawRuler(); drawArt();
    }
    function fit() {
      const d = Math.max(1, app.duration());
      app.pps = Math.max(MINPPS, Math.min(MAXPPS, (laneW() - 24) / d));
      render();
      scroller.scrollLeft = 0;
    }
    zoomRange.addEventListener("input", () => {
      const r = scroller.getBoundingClientRect();
      const target = rangeToPps(Number(zoomRange.value));
      zoom(target / app.pps, r.left + headW + (xOf(app.t) - scroller.scrollLeft));
    });
    scroller.addEventListener("wheel", (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoom(Math.exp(-e.deltaY * 0.0025), e.clientX);
      } else if (!e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX) && scroller.scrollHeight <= scroller.clientHeight + 2) {
        // No vertical overflow: wheel scrolls time.
        scroller.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    }, { passive: false });
    scroller.addEventListener("scroll", () => { drawRuler(); drawArt(); }, { passive: true });

    /* ---------------- pointer: scrub, select, move, trim */
    const SNAP_PX = 8;
    function snapTime(t, exceptIds, frozen) {
      if (!app.snap) return { t, hit: null };
      const pts = frozen || app.snapPoints(exceptIds);
      let best = null, bd = SNAP_PX / app.pps;
      for (const p of pts) { const d = Math.abs(p - t); if (d < bd) { bd = d; best = p; } }
      return best === null ? { t, hit: null } : { t: best, hit: best };
    }
    function showSnap(t) {
      if (t === null || t === undefined) { snapLine.hidden = true; return; }
      snapLine.hidden = false;
      snapLine.style.transform = `translateX(${headW + xOf(t)}px)`;
    }
    function rowAt(clientY) {
      for (const row of rows.children) {
        const r = row.getBoundingClientRect();
        if (clientY >= r.top && clientY < r.bottom) return row;
      }
      return null;
    }
    const trackKind = (id) => (app.project.tracks.find((t) => t.id === id) || {}).kind;

    content.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      if (e.pointerType === "touch" && touches.size > 1) return; // a pinch or two-finger pan owns the gesture
      const target = e.target;
      if (target.closest(".ed-video-tl-head")) return;
      if (target.closest(".ed-video-tl-corner")) return;
      const transBtn = target.closest(".ed-video-trans");
      if (transBtn) { app.select([transBtn.dataset.trans]); app.emit("focus", "transition"); e.preventDefault(); return; }
      if (target === ruler) {
        // Markers: click jumps, Alt+click deletes.
        const t = tOf(e.clientX);
        const mk = app.project.markers.find((m) => Math.abs(xOf(m.t) - xOf(t)) < 6) || null;
        if (mk && e.altKey) { app.edit((p) => { p.markers = p.markers.filter((x) => x.id !== mk.id); }); return; }
        startScrub(e, mk ? mk.t : null);
        return;
      }
      const handle = target.closest(".ed-video-clip-h");
      const ce = target.closest(".ed-video-clip");
      const kfH = target.closest(".ed-video-clip-kf");
      if (kfH && ce) { startKfDrag(e, ce.dataset.clip, Number(kfH.dataset.kt)); return; }
      const fadeH = target.closest(".ed-video-clip-fade");
      if (fadeH && ce) { startFade(e, ce.dataset.clip, fadeH.dataset.fade); return; }
      if (handle && ce) { startTrim(e, ce.dataset.clip, handle.dataset.edge); return; }
      if (ce) { armLongPress(e, ce.dataset.clip); startMove(e, ce.dataset.clip); return; }
      if (e.pointerType === "touch") { startTouchPan(e); return; }
      startLaneDrag(e);
    });

    /**
     * Mouse on empty track space: a click moves the playhead there and clears the selection; a drag draws a box
     * that selects every clip it touches (⇧ or ⌘ adds to the selection), as in Premiere and CapCut.
     */
    function startLaneDrag(e) {
      e.preventDefault();
      const add = e.shiftKey || e.metaKey || e.ctrlKey;
      const before = add ? [...app.sel] : [];
      if (!add) app.select([]);
      const was = app.playing;
      if (was) app.player.pause();
      app.seek(Math.min(tOf(e.clientX), app.duration()));
      const x0 = e.clientX, y0 = e.clientY;
      let box = null, raf = 0, last = null;
      const update = () => {
        raf = 0;
        if (!last || !box) return;
        const cr = content.getBoundingClientRect();
        const l = Math.min(x0, last.clientX), r = Math.max(x0, last.clientX), t = Math.min(y0, last.clientY), b = Math.max(y0, last.clientY);
        Object.assign(box.style, { left: `${l - cr.left}px`, top: `${t - cr.top}px`, width: `${r - l}px`, height: `${b - t}px` });
        const hit = [];
        for (const [id, el] of clipEls) {
          if (!el.isConnected) continue;
          const q = el.getBoundingClientRect();
          if (q.right >= l && q.left <= r && q.bottom >= t && q.top <= b) hit.push(id);
        }
        const ids = [...new Set([...before, ...hit])];
        if (ids.length !== app.sel.size || ids.some((id) => !app.sel.has(id))) app.select(ids);
      };
      capture(e, (ev) => {
        if (!box && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
        if (!box) { box = h("div", { class: "ed-video-marquee", "aria-hidden": "true" }); content.append(box); }
        last = ev;
        if (!raf) raf = requestAnimationFrame(update);
      }, () => {
        if (raf) { cancelAnimationFrame(raf); update(); }
        if (box) {
          box.remove();
        }
        if (was && !box) app.player.play(1);
      });
    }

    /* ---------------- touch: pinch zoom, two-finger pan, one-finger pan, long-press menu */
    const touches = new Map(); // pointerId -> {x, y} of the fingers on the timeline
    let pinchEpoch = 0;        // bumps when a second finger lands: running one-finger gestures are cancelled
    let pinch = null;
    const mid = () => { const p = [...touches.values()]; return { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2, d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1 }; };
    scroller.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "touch") return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) { pinchEpoch++; cancelLongPress(); pinch = mid(); app.root.classList.remove("is-dragging"); }
    }, true);
    scroller.addEventListener("pointermove", (e) => {
      if (e.pointerType !== "touch" || !touches.has(e.pointerId)) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size !== 2 || !pinch) return;
      const m = mid();
      if (Math.abs(m.d - pinch.d) > 0.5) zoom(m.d / pinch.d, m.x);
      scroller.scrollLeft -= m.x - pinch.x;
      scroller.scrollTop -= m.y - pinch.y;
      pinch = m;
      drawRuler(); drawArt();
    }, true);
    const endTouch = (e) => { if (e.pointerType !== "touch") return; touches.delete(e.pointerId); if (touches.size < 2) pinch = null; };
    scroller.addEventListener("pointerup", endTouch, true);
    scroller.addEventListener("pointercancel", endTouch, true);
    /** One finger on empty timeline: drag pans (time and tracks); a tap deselects and moves the playhead. */
    function startTouchPan(e) {
      const x0 = e.clientX, y0 = e.clientY;
      let lx = x0, ly = y0, moved = false;
      capture(e, (ev) => {
        if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
        moved = true;
        scroller.scrollLeft -= ev.clientX - lx; scroller.scrollTop -= ev.clientY - ly;
        lx = ev.clientX; ly = ev.clientY;
      }, (ev, cancelled) => {
        if (moved || cancelled) return;
        app.select([]);
        app.seek(Math.min(tOf(ev.clientX), app.duration()));
      });
    }

    /* ---------------- long-press (touch) or right-click: the clip menu */
    let lpTimer = 0, menuEl = null;
    function cancelLongPress() { if (lpTimer) { clearTimeout(lpTimer); lpTimer = 0; } }
    function closeMenu() {
      if (!menuEl) return false;
      menuEl.remove(); menuEl = null;
      return true;
    }
    function openMenu(clientX, clientY, clipId) {
      closeMenu();
      if (!app.sel.has(clipId)) app.select([clipId]);
      const t = Math.min(tOf(clientX), app.duration());
      const act = (fn) => () => { closeMenu(); fn(); };
      const items = [
        ["Split here", () => { app.seek(t); app.splitAt(); }],
        ["Duplicate", () => app.duplicateSelected()],
        ["Copy", () => app.copySelected(false)],
        ...(app.clipboard ? [["Paste here", () => { app.seek(t); app.paste(t); }], ["Paste attributes", () => app.pasteAttributes()]] : []),
        ...(app.clip(clipId) && app.clip(clipId).type === "video" && !V.isFreeze(app.clip(clipId)) ? [["Freeze frame here", () => { app.seek(t); app.freezeFrame(2); }], [app.clip(clipId).reverse ? "Play forwards" : "Reverse", () => app.edit((p) => { const x = p.clips.find((q) => q.id === clipId); if (x) x.reverse = !x.reverse; })]] : []),
        ["Add marker here", () => { app.seek(t); app.addMarker(); }],
        ["Delete", () => app.deleteSelected()],
      ];
      menuEl = h("div", { class: "ed-video-menu", role: "menu", "aria-label": "Clip actions" },
        ...items.map(([label, fn]) => h("button", { type: "button", role: "menuitem", class: label === "Delete" ? "is-danger" : "", text: label, onClick: act(fn) })));
      app.root.append(menuEl);
      const rr = app.root.getBoundingClientRect(), mr = menuEl.getBoundingClientRect();
      menuEl.style.left = `${Math.max(8, Math.min(clientX - rr.left, rr.width - mr.width - 8))}px`;
      menuEl.style.top = `${Math.max(8, Math.min(clientY - rr.top - mr.height - 10, rr.height - mr.height - 8))}px`;
      const away = (ev) => { if (menuEl && !menuEl.contains(ev.target)) { closeMenu(); document.removeEventListener("pointerdown", away, true); } };
      setTimeout(() => document.addEventListener("pointerdown", away, true), 0);
      const first = menuEl.querySelector("button");
      if (first && !navigator.maxTouchPoints) first.focus();
    }
    function armLongPress(e, id) {
      cancelLongPress();
      if (e.pointerType === "mouse") return;
      const x0 = e.clientX, y0 = e.clientY;
      const stop = () => { cancelLongPress(); content.removeEventListener("pointermove", mv, true); content.removeEventListener("pointerup", stop, true); content.removeEventListener("pointercancel", stop, true); };
      const mv = (ev) => { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 8) stop(); };
      content.addEventListener("pointermove", mv, true); content.addEventListener("pointerup", stop, true); content.addEventListener("pointercancel", stop, true);
      lpTimer = setTimeout(() => { lpTimer = 0; stop(); pinchEpoch++; openMenu(x0, y0, id); }, 520);
    }
    content.addEventListener("contextmenu", (e) => {
      const ce = e.target.closest && e.target.closest(".ed-video-clip");
      if (!ce) return;
      e.preventDefault();
      openMenu(e.clientX, e.clientY, ce.dataset.clip);
    });

    function capture(e, move, up) {
      const id = e.pointerId;
      const epoch = pinchEpoch;
      try { content.setPointerCapture(id); } catch { /* not capturable */ }
      const mv = (ev) => { if (ev.pointerId === id && pinchEpoch === epoch) move(ev); };
      const fin = (ev) => {
        if (ev.pointerId !== id) return;
        content.removeEventListener("pointermove", mv);
        content.removeEventListener("pointerup", fin);
        content.removeEventListener("pointercancel", fin);
        up(ev, ev.type === "pointercancel" || pinchEpoch !== epoch);
      };
      content.addEventListener("pointermove", mv);
      content.addEventListener("pointerup", fin);
      content.addEventListener("pointercancel", fin);
    }

    function startScrub(e, fixed) {
      e.preventDefault();
      const was = app.playing;
      if (was) app.player.pause();
      const go = (ev) => {
        let t = fixed !== null ? fixed : tOf(ev.clientX);
        if (app.snap && fixed === null && ev.shiftKey) t = snapTime(t).t;
        app.seek(Math.min(t, app.duration()));
      };
      go(e);
      capture(e, (ev) => { fixed = null; go(ev); }, () => { if (was) app.player.play(1); });
    }

    function startMove(e, id) {
      const c = app.clip(id);
      if (!c) return;
      e.preventDefault();
      const multi = e.shiftKey || e.metaKey || e.ctrlKey;
      if (multi) { app.select([id], "toggle"); return; }
      if (!app.sel.has(id)) app.select([id]);
      const x0 = e.clientX, y0 = e.clientY;
      const t0 = tOf(e.clientX);
      let started = false;
      const moving = app.selected().filter((x) => x.track !== "main" || x.id === id);
      const movingIds = new Set(moving.map((x) => x.id));
      const isMain = c.track === "main";
      const row0 = rowAt(y0);
      let drop = null;
      const move = (ev) => {
        if (!started && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
        if (!started) { started = true; app.root.classList.add("is-dragging"); if (app.playing) app.player.pause(); }
        const row = rowAt(ev.clientY);
        const targetTrack = row ? row.dataset.track : c.track;
        const tk = trackKind(targetTrack);
        let dt = tOf(ev.clientX) - t0;
        // Compatible target? Pictures go to main or overlays; text to overlays; audio to audio.
        const fits = (x, kind) => (x.type === "audio" ? kind === "audio" : x.type === "text" ? kind === "overlay" : kind === "main" || kind === "overlay");
        const toTrack = moving.length === 1 && fits(c, tk) ? targetTrack : c.track;
        const toKind = trackKind(toTrack);
        insLine.hidden = true;
        if (toKind === "main") {
          // Magnetic: insert between main clips.
          const others = V.mainClips(app.project).filter((x) => x.id !== id);
          const center = c.start + dt + V.clipDur(c) / 2;
          let ins = others.filter((x) => (x.start + V.clipEnd(x)) / 2 < center).length;
          const at = ins < others.length ? others[ins].start : others.length ? V.clipEnd(others[others.length - 1]) : 0;
          const lane = row ? row.querySelector(".ed-video-tl-lane") : null;
          if (lane) {
            const lr = lane.getBoundingClientRect(), cr = content.getBoundingClientRect();
            insLine.hidden = false;
            insLine.style.transform = `translate(${headW + xOf(at) - 1}px, ${lr.top - cr.top}px)`;
            insLine.style.height = `${lr.height}px`;
          }
          drop = { track: "main", ins, others };
          showSnap(null);
        } else {
          // Free placement with snapping on either edge.
          let ns = Math.max(0, c.start + dt);
          const sa = snapTime(ns, movingIds), sb = snapTime(ns + V.clipDur(c), movingIds);
          let hit = null;
          if (sa.hit !== null && (sb.hit === null || Math.abs(sa.t - ns) <= Math.abs(sb.t - (ns + V.clipDur(c))))) { ns = sa.t; hit = sa.hit; }
          else if (sb.hit !== null) { ns = sb.t - V.clipDur(c); hit = sb.hit; }
          dt = Math.max(-Math.min(...moving.map((x) => x.start)), ns - c.start);
          drop = { track: toTrack, dt };
          showSnap(hit);
        }
        // Visual: shift the dragged elements.
        const dy = row && row0 && toTrack !== c.track ? row.getBoundingClientRect().top - row0.getBoundingClientRect().top : 0;
        for (const x of moving) {
          const ce = clipEls.get(x.id);
          if (!ce) continue;
          ce.classList.add("is-moving");
          ce.style.transform = toKind === "main" && x.id === id ? `translate(${xOf(tOf(ev.clientX) - t0)}px, ${dy}px)` : `translate(${xOf(drop.dt || 0)}px, ${x.id === id ? dy : 0}px)`;
        }
      };
      const up = (ev, cancelled) => {
        app.root.classList.remove("is-dragging");
        showSnap(null); insLine.hidden = true;
        for (const x of moving) { const ce = clipEls.get(x.id); if (ce) { ce.classList.remove("is-moving"); ce.style.transform = ""; } }
        if (!started || cancelled || !drop) {
          // A click without a drag also moves the playhead when it is outside the clip.
          if (!started && !cancelled) { const t = tOf(ev.clientX); if (t < c.start || t > V.clipEnd(c)) app.seek(t); }
          return;
        }
        app.edit((p) => {
          const clip = p.clips.find((x) => x.id === id);
          if (drop.track === "main") {
            const order = V.mainClips(p).filter((x) => x.id !== id);
            order.splice(drop.ins, 0, clip);
            if (clip.track !== "main") { clip.track = "main"; clip.fit = "fit"; clip.x = 0; clip.y = 0; clip.scale = 1; }
            order.forEach((x, i) => { x.start = i; });
          } else {
            const wasMain = clip.track === "main";
            for (const x of p.clips) if (movingIds.has(x.id)) x.start = Math.max(0, x.start + (drop.dt || 0));
            if (drop.track !== clip.track) {
              clip.track = drop.track;
              if (wasMain) { clip.trans = null; if (clip.fit !== "custom") { clip.fit = "custom"; clip.scale = 0.5; } }
            }
            // Resolve overlaps: move a clip that collides to a free track of the same kind.
            for (const x of p.clips) {
              if (!movingIds.has(x.id) || x.track === "main") continue;
              const kind = trackKind(x.track);
              const others = p.clips.filter((o) => o !== x && o.track === x.track && o.start < V.clipEnd(x) - 1e-6 && V.clipEnd(o) > x.start + 1e-6);
              if (others.length) x.track = app.freeTrack(p, kind, x.start, V.clipEnd(x), null, [x]);
            }
          }
        });
      };
      capture(e, move, up);
    }

    function startTrim(e, id, edge) {
      const c = app.clip(id);
      if (!c) return;
      e.preventDefault();
      if (!app.sel.has(id)) app.select([id]);
      if (app.playing) app.player.pause();
      const m = c.media ? app.media(c.media) : null;
      const still = c.type === "image" || c.type === "text" || V.isFreeze(c);
      const maxOut = !still && (c.type === "video" || c.type === "audio") ? (m ? m.duration : c.out) : Infinity;
      const MIN = 0.1;
      const s0 = c.start, in0 = c.in, out0 = c.out, end0 = V.clipEnd(c);
      const rate = V.rateOf(c); // source seconds per timeline second (speed and ramp)
      const t0 = tOf(e.clientX);
      // Snap targets are taken now: the playhead follows the edge while trimming.
      const pts = app.snapPoints(new Set([id]));
      app.begin();
      let raf = 0;
      const move = (ev) => {
        const clip = app.clip(id);
        if (!clip) return;
        let dt = tOf(ev.clientX) - t0;
        let hit = null;
        if (edge === "l") {
          if (clip.track !== "main") { const s = snapTime(s0 + dt, null, pts); if (s.hit !== null) { dt = s.t - s0; hit = s.hit; } }
          if (still) {
            // Pictures have no source range: the left edge changes the start and the length.
            const ns = Math.max(0, Math.min(end0 - MIN, s0 + dt));
            clip.in = 0; clip.out = end0 - ns; clip.start = clip.track === "main" ? clip.start : ns;
          } else if (clip.reverse) {
            // Backwards: the left edge is the end of the source range.
            const nout = Math.max(in0 + MIN * rate, Math.min(maxOut, out0 - dt * rate));
            clip.out = nout;
            if (clip.track !== "main") clip.start = Math.max(0, s0 + (out0 - nout) / rate);
          } else {
            const nin = Math.max(0, Math.min(out0 - MIN * rate, in0 + dt * rate));
            clip.in = nin;
            if (clip.track !== "main") clip.start = Math.max(0, s0 + (nin - in0) / rate);
          }
        } else {
          const s = snapTime(end0 + dt, null, pts);
          if (s.hit !== null) { dt = s.t - end0; hit = s.hit; }
          if (still) clip.out = Math.max(clip.in + MIN, out0 + dt);
          else if (clip.reverse) clip.in = Math.max(0, Math.min(out0 - MIN * rate, in0 - dt * rate));
          else clip.out = Math.max(clip.in + MIN * rate, Math.min(maxOut, out0 + dt * rate));
        }
        // Keep fades and the transition inside the clip.
        const d = V.clipDur(clip);
        clip.vfadeIn = Math.min(clip.vfadeIn, d); clip.vfadeOut = Math.min(clip.vfadeOut, d);
        clip.afadeIn = Math.min(clip.afadeIn, d); clip.afadeOut = Math.min(clip.afadeOut, d);
        V.layout(app.project);
        showSnap(hit);
        if (edge === "l" && clip.type !== "image" && clip.type !== "text") app.seek(clip.start, { quiet: true });
        else if (edge === "r") app.seek(Math.max(clip.start, V.clipEnd(clip) - 1 / (app.project.settings.fps || 30)), { quiet: true });
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => { app.dirty = true; app.emit("change", { live: true }); });
      };
      const up = () => { cancelAnimationFrame(raf); showSnap(null); app.commit(); };
      capture(e, move, up);
    }

    // Keyboard on a focused clip: Enter selects.
    content.addEventListener("keydown", (e) => {
      const ce = e.target.closest && e.target.closest(".ed-video-clip");
      if (ce && (e.key === "Enter" || e.key === " ") && e.target === ce) { e.preventDefault(); e.stopPropagation(); app.select([ce.dataset.clip], e.shiftKey ? "toggle" : "set"); }
    });

    /* ---------------- drops from the media bin and the desktop */
    const hasMedia = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("text/x-oxi-media");
    const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
    content.addEventListener("dragover", (e) => {
      if (!hasMedia(e) && !hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      const row = rowAt(e.clientY);
      const t = tOf(e.clientX);
      const lane = row && row.querySelector(".ed-video-tl-lane");
      if (lane) {
        const lr = lane.getBoundingClientRect(), cr = content.getBoundingClientRect();
        insLine.hidden = false;
        insLine.style.transform = `translate(${headW + xOf(snapTime(t).t) - 1}px, ${lr.top - cr.top}px)`;
        insLine.style.height = `${lr.height}px`;
      }
    });
    content.addEventListener("dragleave", (e) => { if (!content.contains(e.relatedTarget)) insLine.hidden = true; });
    content.addEventListener("drop", async (e) => {
      insLine.hidden = true;
      const row = rowAt(e.clientY);
      const track = row ? row.dataset.track : null;
      const t = snapTime(tOf(e.clientX)).t;
      if (hasMedia(e)) {
        e.preventDefault();
        const m = app.media(e.dataTransfer.getData("text/x-oxi-media"));
        if (m) app.addMediaClip(m, track, t);
      } else if (hasFiles(e)) {
        e.preventDefault();
        const files = [...e.dataTransfer.files];
        const added = await app.importFiles(files, { addToTimeline: false, quiet: true });
        let at = t;
        for (const m of added) { const c = app.addMediaClip(m, track, at); if (c) at = V.clipEnd(c); }
      }
    });

    /* ---------------- resize grip */
    grip.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      const startY = e.clientY;
      const h0 = app.layout.tl.getBoundingClientRect().height;
      const maxH = app.root.getBoundingClientRect().height - 48 - 160;
      grip.setPointerCapture(e.pointerId);
      const mv = (ev) => {
        const nh = Math.max(140, Math.min(maxH, h0 - (ev.clientY - startY)));
        app.root.style.setProperty("--ed-video-tl-h", `${Math.round(nh)}px`);
      };
      const upf = () => {
        grip.removeEventListener("pointermove", mv); grip.removeEventListener("pointerup", upf);
        try { localStorage.setItem("oxi-video-tl-h", app.root.style.getPropertyValue("--ed-video-tl-h")); } catch { /* blocked */ }
        app.resizePreview(); resize();
      };
      grip.addEventListener("pointermove", mv);
      grip.addEventListener("pointerup", upf);
    });
    grip.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      e.preventDefault();
      const cur = app.layout.tl.getBoundingClientRect().height;
      app.root.style.setProperty("--ed-video-tl-h", `${Math.max(140, cur + (e.key === "ArrowUp" ? 20 : -20))}px`);
      app.resizePreview(); resize();
    });
    try { const saved = localStorage.getItem("oxi-video-tl-h"); if (saved) app.root.style.setProperty("--ed-video-tl-h", saved); } catch { /* blocked */ }

    function resize() { laneWc = null; render(); }
    // The lane can change width without the window changing (panels open and close).
    const lro = new ResizeObserver(() => { const w = laneWc; laneWc = null; if (laneW() !== w) { drawRuler(); drawArt(); } });
    lro.observe(scroller);
    app.on("change", (o) => { if (o && o.preview) return; if (o && o.live) { renderSoon(); return; } render(); });
    let rs = 0;
    function renderSoon() { cancelAnimationFrame(rs); rs = requestAnimationFrame(render); }
    app.on("select", () => render());
    app.on("media", () => drawArt());
    app.on("time", () => { if (!app.playing) updatePlayhead(false); });

    return { el, render, updatePlayhead, zoom, fit, resize, drawArt, closeMenu };
  };
})();
