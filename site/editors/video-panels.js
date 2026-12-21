/* Oxibench video editor · side panels (media bin, text, transitions, audio, project),
 * the clip inspector, the export dialog and the shortcuts overlay. On phones the panels and
 * the inspector open as bottom sheets from the bottom toolbar. */
"use strict";

(function () {
  const NS = (window.OXI_VIDEO = window.OXI_VIDEO || {});

  const PRESETS = [
    { name: "Title", t: { content: "Your title", size: 120, weight: 800, animIn: "pop", animOut: "fade", y: -0.05 } },
    { name: "Subtitle", t: { content: "A short subtitle", size: 56, weight: 500, bg: true, bgColor: "#000000", bgOpacity: 0.55, shadow: false, y: 0.32, animIn: "fade" } },
    { name: "Lower third", t: { content: "Alex Rivera\nPhotographer", size: 50, weight: 700, align: "left", x: -0.18, y: 0.3, bg: true, bgColor: "#1d4ed8", bgOpacity: 0.9, shadow: false, animIn: "slide", animOut: "fade" } },
    { name: "Caption", t: { content: "wait for it…", size: 70, weight: 800, outline: true, outlineColor: "#000000", outlineWidth: 6, shadow: false, y: 0.22, animIn: "pop" } },
    { name: "Quote", t: { content: "“Make it simple,\nbut significant.”", font: "serif", italic: true, size: 72, weight: 500, animIn: "fade", animOut: "fade" } },
    { name: "Big bold", t: { content: "BIG NEWS", font: "condensed", size: 170, weight: 800, color: "#ffe14d", outline: true, outlineColor: "#111111", outlineWidth: 5, animIn: "pop", animOut: "slide" } },
    { name: "Word pop", t: { content: "one word at a time", size: 92, weight: 800, outline: true, outlineColor: "#000000", outlineWidth: 7, shadow: false, y: 0.22, animIn: "words", animOut: "fade" } },
    { name: "Karaoke", t: { content: "the word you hear lights up", size: 80, weight: 800, outline: true, outlineColor: "#000000", outlineWidth: 6, shadow: false, y: 0.26, animIn: "karaoke", animOut: "none", highlight: "#ffd60a" } },
    { name: "Neon", t: { content: "Night drive", font: "rounded", size: 120, weight: 700, color: "#7df9ff", outline: true, outlineColor: "#ff2bd6", outlineWidth: 3, shadow: true, animIn: "zoom", animOut: "fade" } },
    { name: "Typewriter", t: { content: "Chapter one", font: "mono", size: 84, weight: 600, animIn: "type", animOut: "fade", animDur: 1.2 } },
  ];
  const TRANSITIONS = [["crossfade", "Crossfade"], ["black", "Fade through black"], ["white", "Fade through white"], ["slide", "Slide"], ["wipe", "Wipe"], ["zoom", "Zoom"]];
  const TEXT_ANIMS = [["none", "None"], ["fade", "Fade"], ["slide", "Slide up"], ["pop", "Pop"], ["zoom", "Zoom"], ["type", "Typewriter"]];
  const TEXT_ANIMS_IN = [...TEXT_ANIMS, ["words", "Word by word"], ["karaoke", "Highlight words"]];
  const FONT_NAMES = [["sans", "Sans"], ["serif", "Serif"], ["mono", "Mono"], ["rounded", "Rounded"], ["condensed", "Condensed"], ["hand", "Handwritten"]];

  NS.Panels = function Panels(app) {
    const V = app.V, { h, icon, iconBtn, fmtTime, fmtDur, fmtBytes } = app;
    const L = app.layout;
    const isPhone = () => window.matchMedia("(max-width: 760px)").matches;
    const TOUCH = window.matchMedia("(pointer: coarse)").matches; // hints say "tap" and "long-press", never Press or click

    /* ---------------- small control builders */
    let uid = 0;
    const nid = () => `ed-video-f${++uid}`;
    function field(label, control, out) {
      const id = control.id || nid();
      control.id = id;
      return h("div", { class: "ed-video-field" },
        h("div", { class: "ed-video-field-top" }, h("label", { for: id, text: label }), out || null),
        control);
    }
    /** A slider bound to a clip (or project) value; live while dragging, one undo step per drag. */
    let syncers = []; // sliders of the inspector that show keyframed values: refreshed when the playhead moves
    function slider(label, { min, max, step, get, set, fmt }) {
      const out = h("output", { class: "ed-video-out" });
      const input = h("input", { type: "range", min: String(min), max: String(max), step: String(step || "any") });
      // The clip may be gone (deleted, or a new project) while this panel still listens to the playhead.
      const sync = () => { let v; try { v = get(); } catch { return; } if (v === undefined || v === null) return; input.value = String(v); out.textContent = fmt ? fmt(v) : String(v); };
      sync();
      input.addEventListener("input", () => { const v = Number(input.value); out.textContent = fmt ? fmt(v) : String(v); app.live((p) => set(p, v), { fromInspector: true }); });
      input.addEventListener("change", () => app.commit({ fromInspector: true }));
      input.addEventListener("dblclick", () => { if (input.dataset.def !== undefined) { app.edit((p) => set(p, Number(input.dataset.def)), { fromInspector: true }); sync(); } });
      const f = field(label, input, out);
      f.sync = sync;
      syncers.push(() => { if (document.activeElement !== input) sync(); });
      return f;
    }
    function seg(label, options, get, set, opts = {}) {
      const wrap = h("div", { class: "sx-seg ed-video-seg", role: "group", "aria-label": label });
      const cur = get();
      for (const [v, text, title] of options) {
        const b = h("button", { type: "button", "aria-pressed": String(v === cur), title: title || null, text });
        b.addEventListener("click", () => {
          for (const x of wrap.children) x.setAttribute("aria-pressed", String(x === b));
          app.edit((p) => set(p, v), { fromInspector: !opts.rebuild });
          if (opts.onPick) opts.onPick(v);
        });
        wrap.append(b);
      }
      return h("div", { class: "ed-video-field" }, h("div", { class: "ed-video-field-top" }, h("span", { class: "ed-video-label", text: label })), wrap);
    }
    function check(label, get, set, opts = {}) {
      const input = h("input", { type: "checkbox" });
      input.checked = Boolean(get());
      input.addEventListener("change", () => app.edit((p) => set(p, input.checked), { fromInspector: !opts.rebuild }));
      return h("label", { class: "sx-check ed-video-check" }, input, h("span", { text: label }));
    }
    function select(label, options, get, set) {
      const s = h("select", { class: "ed-video-select" });
      for (const [v, text, dis] of options) s.append(h("option", { value: String(v), text, disabled: dis || null }));
      s.value = String(get());
      s.addEventListener("change", () => app.edit((p) => set(p, s.value)));
      return field(label, s);
    }
    function color(label, get, set) {
      const input = h("input", { type: "color", class: "ed-video-color", value: get() || "#000000" });
      input.addEventListener("input", () => app.live((p) => set(p, input.value), { fromInspector: true }));
      input.addEventListener("change", () => app.commit({ fromInspector: true }));
      return field(label, input);
    }
    /*
     * A collapsible group. The user's choice to open or close a group is remembered (by title, in this browser), so a
     * group stays the way it was left when the inspector is drawn again (after a trim, for another clip, next visit).
     * open: the default when there is no remembered choice; FORCE opens it whatever was remembered.
     */
    const secPrefs = (() => { try { return JSON.parse(localStorage.getItem("oxi-video-insp") || "{}") || {}; } catch { return {}; } })();
    if (!secPrefs.open || typeof secPrefs.open !== "object") secPrefs.open = {};
    const savePrefs = () => { try { localStorage.setItem("oxi-video-insp", JSON.stringify(secPrefs)); } catch { /* private mode */ } };
    const FORCE = 2;
    function section(title, open, ...kids) {
      const pref = secPrefs.open[title];
      const isOpen = open === FORCE ? true : typeof pref === "boolean" ? pref : Boolean(open);
      const d = h("details", { class: "ed-video-sec", open: isOpen || null }, h("summary", { text: title }), h("div", { class: "ed-video-sec-body" }, ...kids));
      // Setting `open` while building queues one toggle event; that one is not the user's choice.
      let initial = isOpen;
      d.addEventListener("toggle", () => {
        if (initial) { initial = false; if (d.open) return; }
        secPrefs.open[title] = d.open;
        savePrefs();
        // Opened from elsewhere (a test, a link to a group) while its tab is hidden: show that tab.
        if (d.open && d.dataset.tab && d.closest("[hidden]")) { showInspTab(d.dataset.tab, "keep"); d.scrollIntoView({ block: "nearest" }); }
      });
      return d;
    }
    /** A short line on a closed group saying what is set in it ("2× · reversed"); read out with the group's name. */
    const stateOf = (d, text) => { if (d && text) d.querySelector("summary").dataset.state = text; return d; };
    const pct = (v) => `${Math.round(v * 100)}%`;
    const secs = (v) => `${(Math.round(v * 10) / 10).toFixed(1)} s`;

    /* ---------------- tool strip and left panel */
    const TABS = [["media", "Media", "media"], ["text", "Text", "text"], ["trans", "Transitions", "trans"], ["audio", "Audio", "audio"], ["project", "Project", "settings"]];
    let tab = "media";
    const tabBtns = new Map();
    for (const [id, label, ic] of TABS) {
      const b = h("button", { type: "button", class: "ed-video-tab", "aria-label": label, title: label, "aria-pressed": String(id === tab), onClick: () => showTab(id) }, icon(ic, 20), h("span", { text: label }));
      tabBtns.set(id, b);
      L.strip.append(b);
    }
    const leftHead = h("div", { class: "ed-video-panel-head" });
    const leftBody = h("div", { class: "ed-video-panel-body" });
    L.left.append(leftHead, leftBody);
    function showTab(id, open = true) {
      tab = id;
      for (const [k, b] of tabBtns) b.setAttribute("aria-pressed", String(k === id));
      for (const [k, b] of phoneBtns) b.setAttribute("aria-pressed", String(open && isPhone() && k === id && L.left.classList.contains("is-open")));
      renderLeft();
      if (isPhone() && open) openSheet("left");
    }
    function renderLeft() {
      const title = TABS.find((x) => x[0] === tab)[1];
      leftHead.replaceChildren(h("h2", { text: title }), iconBtn("close", "Close panel", () => closeSheets(), { class: "ed-video-sheet-close" }));
      leftBody.textContent = "";
      if (tab === "media") renderMedia();
      else if (tab === "text") renderTextTab();
      else if (tab === "trans") renderTransTab();
      else if (tab === "audio") renderAudioTab();
      else renderProject();
    }

    /* ---------------- media bin */
    function renderMedia() {
      leftBody.append(
        h("div", { class: "ed-video-btnrow" },
          h("button", { type: "button", class: "btn btn--primary btn--sm", onClick: () => app.pickFiles() }, icon("upload", 15), h("span", { text: "Import" })),
          h("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => app.loadSample() }, icon("sparkle", 15), h("span", { text: "Sample" }))),
        h("p", { class: "ed-video-hint", text: TOUCH ? "Tap + on an item to add it to the timeline." : "Drag files here or onto the timeline. Drag an item to a track, or press + to add it." }),
      );
      const list = h("ul", { class: "ed-video-bin", "aria-label": "Media" });
      if (!app.project.media.length) list.append(h("li", { class: "ed-video-bin-empty", text: "No media yet." }));
      for (const m of app.project.media) {
        const r = app.rtOf(m.id) || {};
        const th = h("canvas", { class: "ed-video-bin-thumb", width: 96, height: 54, "aria-hidden": "true" });
        const tg = th.getContext("2d");
        if (r.thumbs && r.thumbs[0]) {
          const b = r.thumbs[Math.min(r.thumbs.length - 1, Math.floor(r.thumbs.length / 3))].bmp;
          const s = Math.max(96 / b.width, 54 / b.height);
          tg.drawImage(b, (96 - b.width * s) / 2, (54 - b.height * s) / 2, b.width * s, b.height * s);
        } else if (m.kind === "audio" && r.peaks) {
          tg.fillStyle = getComputedStyle(L.left).color || "#38bdf8";
          for (let x = 0; x < 96; x++) { const i = Math.floor((x / 96) * r.peaks.length); const v = r.peaks[i] || 0; tg.fillRect(x, 27 - v * 24, 1, Math.max(1, v * 48)); }
        }
        const meta = r.status === "error" ? r.error
          : r.status === "converting" ? "Converting the container…"
          : r.status === "loading" ? "Reading…"
          : [m.kind === "image" ? `${m.width}×${m.height}` : fmtTime(m.duration), m.kind === "video" ? `${m.width}×${m.height}` : null, m.kind === "video" && m.hasAudio === false ? "no audio" : null, fmtBytes(m.size || 0),
            r.proxyState === "making" ? `making a preview copy ${Math.round((r.proxyP || 0) * 100)} %` : r.proxyState === "queued" ? "preview copy next" : r.proxyState === "ready" ? "fast preview copy" : null].filter(Boolean).join(" · ");
        const ready = r.status === "ready";
        const li = h("li", { class: `ed-video-bin-item${r.status === "error" ? " is-err" : ""}`, draggable: ready ? "true" : null, title: m.name },
          h("div", { class: "ed-video-bin-thumbwrap" }, th, h("span", { class: "ed-video-bin-kind" }, icon(m.kind === "audio" ? "audio" : m.kind === "image" ? "image" : "video", 12))),
          h("div", { class: "ed-video-bin-text" }, h("b", { text: m.name }), h("span", { class: r.status === "error" ? "ed-video-err" : "", text: meta }),
            r.status === "error" && r.code ? h("code", { class: "ed-video-code", text: r.code }) : null),
          h("div", { class: "ed-video-bin-actions" },
            ready ? iconBtn("plus", `Add ${m.name} to the timeline`, () => { app.addMediaClip(m, null, m.kind === "audio" ? app.t : null); if (isPhone()) closeSheets(); }, { size: 16, class: "ed-video-ib--xs" }) : null,
            iconBtn("trash", `Remove ${m.name}`, () => app.removeMedia(m.id), { size: 15, class: "ed-video-ib--xs" })),
        );
        li.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/x-oxi-media", m.id); e.dataTransfer.effectAllowed = "copy"; });
        li.addEventListener("dblclick", () => { if (ready) app.addMediaClip(m, null, m.kind === "audio" ? app.t : null); });
        list.append(li);
      }
      leftBody.append(list);
    }

    /* ---------------- text */
    function renderTextTab() {
      leftBody.append(
        h("button", { type: "button", class: "btn btn--primary btn--sm ed-video-wide", onClick: () => { app.addText(); if (isPhone()) openSheet("right"); } }, icon("plus", 15), h("span", { text: "Add text at playhead" })),
        h("p", { class: "ed-video-hint", text: TOUCH ? "Presets: tap to add. Drag text on the preview to place it; drag the corner to resize." : "Presets: click to add. Drag text on the preview to place it; drag the corner to resize." }),
      );
      const grid = h("div", { class: "ed-video-presets" });
      for (const pr of PRESETS) {
        const cv = h("canvas", { class: "ed-video-preset-cv", width: 192, height: 108, "aria-hidden": "true" });
        const btn = h("button", { type: "button", class: "ed-video-preset", "aria-label": `Add text: ${pr.name}`, onClick: () => { app.addText(pr.t); if (isPhone()) openSheet("right"); } }, cv, h("span", { text: pr.name }));
        drawPresetPreview(cv, pr, null);
        let raf = 0, t0 = 0;
        const loop = (now) => { if (!cv.isConnected) return; if (!t0) t0 = now; drawPresetPreview(cv, pr, ((now - t0) / 1000) % 3.2); raf = requestAnimationFrame(loop); };
        const startA = () => { if (!raf && !matchMedia("(prefers-reduced-motion: reduce)").matches) { t0 = 0; raf = requestAnimationFrame(loop); } };
        const stopA = () => { cancelAnimationFrame(raf); raf = 0; drawPresetPreview(cv, pr, null); };
        btn.addEventListener("pointerenter", startA); btn.addEventListener("pointerleave", stopA);
        btn.addEventListener("focus", startA); btn.addEventListener("blur", stopA);
        grid.append(btn);
      }
      leftBody.append(grid);
      // Intros and outros: several layers that come in one after another.
      leftBody.append(h("h3", { class: "ed-video-subhead", text: "Intros and outros" }),
        h("p", { class: "ed-video-hint", text: "Intros start at the playhead; outros end with the video." }));
      const tgrid = h("div", { class: "ed-video-presets" });
      for (const [key, T] of Object.entries(V.TITLE_TEMPLATES)) {
        const cv = h("canvas", { class: "ed-video-preset-cv", width: 192, height: 108, "aria-hidden": "true" });
        const btn = h("button", { type: "button", class: "ed-video-preset", dataset: { template: key }, "aria-label": `Add ${T.kind}: ${T.name}`, onClick: () => { app.addTitleTemplate(key); if (isPhone()) closeSheets(); } }, cv, h("span", { text: `${T.name} · ${T.kind === "intro" ? "intro" : "outro"}` }));
        drawTemplatePreview(cv, T, null);
        let raf = 0, t0 = 0;
        const loop = (now) => { if (!cv.isConnected) return; if (!t0) t0 = now; drawTemplatePreview(cv, T, ((now - t0) / 1000) % (T.len + 0.6)); raf = requestAnimationFrame(loop); };
        const startA = () => { if (!raf && !matchMedia("(prefers-reduced-motion: reduce)").matches) { t0 = 0; raf = requestAnimationFrame(loop); } };
        const stopA = () => { cancelAnimationFrame(raf); raf = 0; drawTemplatePreview(cv, T, null); };
        btn.addEventListener("pointerenter", startA); btn.addEventListener("pointerleave", stopA);
        btn.addEventListener("focus", startA); btn.addEventListener("blur", stopA);
        tgrid.append(btn);
      }
      leftBody.append(tgrid);
      // Captions: SRT / WebVTT in and out, burned into the picture or not.
      const cues = V.captionCues(app.project);
      const burn = !(app.project.captions && app.project.captions.burn === false);
      leftBody.append(h("h3", { class: "ed-video-subhead", text: "Captions" }),
        h("p", { class: "ed-video-hint", text: cues.length ? `${cues.length} caption${cues.length === 1 ? "" : "s"} on the Captions track.` : "Import subtitles (SRT or WebVTT), or add captions one by one at the playhead." }),
        h("div", { class: "ed-video-btnrow" },
          h("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => app.pickFiles(".srt,.vtt") }, icon("upload", 15), h("span", { text: "Import SRT or VTT" })),
          h("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => { app.addCaption(); if (isPhone()) openSheet("right"); } }, icon("plus", 15), h("span", { text: "Add caption" }))),
        check("Burn captions into the exported video", () => burn, (p, v) => { p.captions = { ...(p.captions || {}), burn: v }; }),
        cues.length ? select("Caption animation", [["none", "Plain"], ["fade", "Fade"], ["pop", "Pop"], ["words", "Word by word"], ["karaoke", "Highlight words"]],
          () => { const c0 = app.project.clips.find((c) => c.type === "text" && c.caption); return (c0 && c0.text.animIn) || "none"; },
          (p, v) => { for (const c of p.clips) if (c.type === "text" && c.caption) { c.text.animIn = v; c.text.animOut = v === "fade" ? "fade" : "none"; c.text.animDur = 0.2; } }) : null,
        h("div", { class: "ed-video-btnrow" },
          h("button", { type: "button", class: "btn btn--ghost btn--sm", disabled: !cues.length || null, onClick: () => app.exportCaptions("srt") }, icon("download", 15), h("span", { text: "SRT" })),
          h("button", { type: "button", class: "btn btn--ghost btn--sm", disabled: !cues.length || null, onClick: () => app.exportCaptions("vtt") }, icon("download", 15), h("span", { text: "VTT" }))));
    }

    /** A text preset drawn by the same renderer as the video: at rest (local null) or at `local` seconds of a 3 s clip. */
    function drawPresetPreview(cv, pr, local) {
      const g = cv.getContext("2d");
      const W = 1920, H = 1080;
      g.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0);
      const grad = g.createLinearGradient(0, 0, W, H);
      grad.addColorStop(0, "#2a3550"); grad.addColorStop(1, "#11151f");
      g.fillStyle = grad; g.fillRect(0, 0, W, H);
      const text = { ...V.TEXT_DEFAULTS, ...pr.t };
      const atRest = local === null;
      if (atRest) { text.animOut = "none"; if (!["words", "karaoke"].includes(text.animIn)) text.animIn = "none"; }
      const clip = { ...V.CLIP_DEFAULTS, type: "text", in: 0, out: 3, start: 0, text };
      // At rest a word preset shows every word, with the second one lit for karaoke.
      V.drawText(g, clip, W, H, atRest ? (text.animIn === "karaoke" ? 0.9 : 2.8) : Math.min(local, 3), 1);
    }

    /** A template's layers at `local` seconds (null: every layer at rest). */
    function drawTemplatePreview(cv, T, local) {
      const g = cv.getContext("2d");
      const W = 1920, H = 1080;
      g.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0);
      const grad = g.createLinearGradient(0, 0, W, H);
      grad.addColorStop(0, "#2a3550"); grad.addColorStop(1, "#11151f");
      g.fillStyle = grad; g.fillRect(0, 0, W, H);
      for (const L of T.layers) {
        const text = { ...V.TEXT_DEFAULTS, ...L.t };
        if (local === null) { text.animIn = "none"; text.animOut = "none"; }
        const t = local === null ? L.dur / 2 : local - L.at;
        if (t < 0 || t > L.dur) continue;
        V.drawText(g, { ...V.CLIP_DEFAULTS, type: "text", in: 0, out: L.dur, start: 0, text }, W, H, t, 1);
      }
    }

    /* ---------------- transitions */
    let transDur = 0.5;
    function cutTarget() {
      const main = V.mainClips(app.project);
      const sel = app.selected().find((c) => c.track === "main" && main.indexOf(c) > 0);
      if (sel) return sel;
      // The cut nearest to the playhead.
      let best = null, bd = Infinity;
      for (let i = 1; i < main.length; i++) { const d = Math.abs(main[i].start - app.t); if (d < bd) { bd = d; best = main[i]; } }
      return best;
    }
    function renderTransTab() {
      const target = cutTarget();
      leftBody.append(h("p", { class: "ed-video-hint", text: target ? `Applies to the cut before “${clipLabel(target)}”. Select a main-track clip to choose another cut.` : "Put two clips on the main track first: transitions go between them." }));
      const grid = h("div", { class: "ed-video-transgrid" });
      for (const [type, name] of [["none", "None"], ...TRANSITIONS]) {
        const cur = target && (target.trans ? target.trans.type : "none");
        let tb;
        grid.append(tb = h("button", { type: "button", class: "ed-video-transbtn", disabled: !target || null, "aria-pressed": String(cur === type), onClick: () => {
          const tg = cutTarget();
          if (!tg) return;
          app.edit((p) => { const c = p.clips.find((x) => x.id === tg.id); c.trans = type === "none" ? null : { type, dur: transDur }; });
          renderLeft();
        } }, transIcon(type), h("span", { text: name })));
        animateTrans(tb, type);
      }
      leftBody.append(grid);
      const durIn = h("input", { type: "range", min: "0.1", max: "2", step: "0.1", value: String(transDur) });
      const out = h("output", { class: "ed-video-out", text: secs(transDur) });
      durIn.addEventListener("input", () => { transDur = Number(durIn.value); out.textContent = secs(transDur); const tg = cutTarget(); if (tg && tg.trans) app.live((p) => { p.clips.find((x) => x.id === tg.id).trans.dur = transDur; }, { fromInspector: true }); });
      durIn.addEventListener("change", () => app.commit({ fromInspector: true }));
      leftBody.append(field("Duration", durIn, out));
      leftBody.append(h("button", { type: "button", class: "btn btn--ghost btn--sm ed-video-wide", disabled: V.mainClips(app.project).length < 2 || null, onClick: () => {
        const tg = cutTarget();
        const type = tg && tg.trans ? tg.trans.type : "crossfade";
        app.edit((p) => { V.mainClips(p).forEach((c, i) => { if (i > 0) c.trans = { type, dur: transDur }; }); });
        app.toast(`${TRANSITIONS.find((x) => x[0] === type)[1]} on every cut.`);
      } }, h("span", { text: "Apply to every cut" })));
    }
    /** A transition preview drawn by the compositor itself, between two sample pictures; animated while hovered. */
    let transSrc = null;
    function transSources() {
      if (transSrc) return transSrc;
      const mk = (a, b, shape) => {
        const c = document.createElement("canvas"); c.width = 320; c.height = 180;
        const g = c.getContext("2d");
        const gr = g.createLinearGradient(0, 0, 320, 180); gr.addColorStop(0, a); gr.addColorStop(1, b);
        g.fillStyle = gr; g.fillRect(0, 0, 320, 180);
        g.fillStyle = "rgba(255,255,255,0.85)";
        g.beginPath(); if (shape) g.arc(110, 95, 42, 0, Math.PI * 2); else { g.moveTo(200, 50); g.lineTo(260, 140); g.lineTo(140, 140); g.closePath(); } g.fill();
        return { img: c, w: 320, h: 180 };
      };
      transSrc = { a: mk("#2563eb", "#1e3a8a", true), b: mk("#f97316", "#b45309", false) };
      return transSrc;
    }
    function drawTransPreview(cv, type, k) {
      const g = cv.getContext("2d");
      const W = 1920, H = 1080;
      g.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0);
      const src = transSources();
      const A = { ...V.CLIP_DEFAULTS, id: "a", type: "image", track: "main", in: 0, out: 2, start: 0, fit: "fill" };
      const B = { ...V.CLIP_DEFAULTS, id: "b", type: "image", track: "main", in: 0, out: 2, start: 2, fit: "fill", trans: type === "none" ? null : { type, dur: 1 } };
      const p = { settings: { aspect: "16:9", res: 1080, fps: 30, bg: "#000000" }, tracks: [{ id: "main", kind: "main" }], clips: [A, B], markers: [] };
      V.layout(p);
      const t = type === "none" ? (k === null ? 0.5 : 1.5 + k) : B.start + (k === null ? 0.45 : k) * Math.max(1e-3, V.clipEnd(A) - B.start);
      V.renderFrame(g, p, t, W, H, (c) => (c.id === "a" ? src.a : src.b));
    }
    function transIcon(type) {
      const cv = h("canvas", { class: "ed-video-transcv", width: 112, height: 63, "aria-hidden": "true", dataset: { trans: type } });
      drawTransPreview(cv, type, null);
      return cv;
    }
    /** Hovering or focusing a transition button plays its preview. */
    function animateTrans(btn, type) {
      const cv = btn.querySelector("canvas");
      let raf = 0, t0 = 0;
      const loop = (now) => { if (!cv.isConnected) return; if (!t0) t0 = now; const u = ((now - t0) / 1600) % 1.25; drawTransPreview(cv, type, Math.min(1, u)); raf = requestAnimationFrame(loop); };
      const on = () => { if (!raf && !matchMedia("(prefers-reduced-motion: reduce)").matches) { t0 = 0; raf = requestAnimationFrame(loop); } };
      const off = () => { cancelAnimationFrame(raf); raf = 0; drawTransPreview(cv, type, null); };
      btn.addEventListener("pointerenter", on); btn.addEventListener("pointerleave", off);
      btn.addEventListener("focus", on); btn.addEventListener("blur", off);
    }
    function clipLabel(c) {
      if (c.type === "text") return (c.text.content || "Text").split("\n")[0];
      const m = app.media(c.media);
      return m ? m.name : "clip";
    }

    /* ---------------- audio */
    /** Beat markers from this clip's sound: every beat, every second beat or every bar. */
    let beatEvery = 1;
    function beatRow(c) {
      if (c.reverse || c.ramp || V.isFreeze(c)) return null;
      const sel = h("select", { class: "ed-video-select ed-video-select--sm", "aria-label": "Which beats to mark" },
        ...[[1, "Every beat"], [2, "Every 2 beats"], [4, "Every bar (4 beats)"]].map(([v, t]) => h("option", { value: String(v), text: t, selected: v === beatEvery || null })));
      sel.addEventListener("change", () => { beatEvery = Number(sel.value) || 1; });
      return h("div", { class: "ed-video-loud" },
        h("button", { type: "button", class: "btn btn--ghost btn--sm", title: "Find the beat of this clip's sound and put markers on it: cuts and moved clips snap to them", onClick: () => { app.markBeats(c.id, beatEvery); } }, icon("marker", 15), h("span", { text: "Mark the beats" })),
        sel);
    }
    /** Loudness readout and a Normalize button for one clip. */
    function loudInfo(c) {
      const L = app.loudnessOf(c);
      if (L === null) return null;
      const at = Number.isFinite(L) ? L + 20 * Math.log10(Math.max(1e-4, c.volume || 0)) : -Infinity;
      const txt = Number.isFinite(L) ? `Loudness ${at.toFixed(1)} LUFS at this volume${Math.abs(at + 16) > 1.5 ? " (−16 is the usual level)" : ""}.` : "This clip is silent.";
      return h("div", { class: "ed-video-loud" }, h("span", { class: "ed-video-hint", text: txt }), Number.isFinite(L) ? loudBtn([c.id], "Normalize") : null);
    }
    function loudBtn(ids, label) {
      return h("button", { type: "button", class: "btn btn--ghost btn--sm", title: "Set the volume so the sound plays at −16 LUFS, the level phones and YouTube play at", onClick: () => loudMsg(app.evenLoudness(ids)) }, icon("vol", 15), h("span", { text: label }));
    }
    function loudMsg(r) {
      const parts = [];
      if (r.changed) parts.push(`${r.changed} clip${r.changed === 1 ? "" : "s"} set to an even loudness.`);
      if (r.capped.length) parts.push(`${r.capped.length === 1 ? "One clip is" : `${r.capped.length} clips are`} too quiet to reach it even at 200 %.`);
      if (r.silent.length) parts.push(`${r.silent.length} silent clip${r.silent.length === 1 ? " was" : "s were"} left alone.`);
      if (r.notReady) parts.push("Some sound is still being read: try again in a moment.");
      app.toast(parts.join(" ") || "No clips with sound to adjust.");
    }
    function renderAudioTab() {
      leftBody.append(
        h("button", { type: "button", class: "btn btn--primary btn--sm ed-video-wide", onClick: async () => {
          app.pickFiles("audio/*,.mp3,.wav,.m4a,.flac,.ogg,.opus");
        } }, icon("audio", 15), h("span", { text: "Add music" })),
        h("p", { class: "ed-video-hint", text: "Imported music lands in the media bin; with an empty timeline it goes straight onto an audio track. Drag it from the bin to place it." }),
        h("button", { type: "button", class: `btn ${app.recording ? "btn--primary" : "btn--ghost"} btn--sm ed-video-wide ed-video-rec`, "aria-pressed": String(Boolean(app.recording)), disabled: (!app.recording && app.micBlocked()) || null, onClick: async () => { await app.recordVoice(); renderLeft(); } },
          h("i", { class: "ed-video-rec-dot", "aria-hidden": "true" }), h("span", { text: app.recording ? "Stop recording" : "Record voice-over" })),
        h("p", { class: "ed-video-hint ed-video-rec-hint", text: app.recording ? "Recording… the video plays along. Stop to add it at the point you started."
          : app.micBlocked() || "Records from your microphone at the playhead while the video plays. Wear headphones to avoid an echo." }),
        h("h3", { class: "ed-video-subhead", text: "Loudness" }),
        h("p", { class: "ed-video-hint", text: "Sets every clip's volume so voices and clip sound play equally loud (−16 LUFS) and music sits lower under them. One undo step." }),
        h("button", { type: "button", class: "btn btn--ghost btn--sm ed-video-wide", onClick: () => loudMsg(app.evenLoudness()) }, icon("vol", 15), h("span", { text: "Even out loudness of every clip" })),
        h("h3", { class: "ed-video-subhead", text: "Beats" }),
        ...(() => {
          const nb = app.project.markers.filter((m) => m.beat).length;
          if (!nb) return [h("p", { class: "ed-video-hint", text: "Select a music clip and choose “Mark the beats” in the inspector. Then cut on the markers, or let “Cut to the beat” fit the main-track clips to them." })];
          return [h("p", { class: "ed-video-hint", text: `${nb} beat marker${nb === 1 ? "" : "s"} on the timeline.` }),
            h("div", { class: "ed-video-btnrow" },
              h("button", { type: "button", class: "btn btn--ghost btn--sm", title: "Make each main-track clip end on a beat marker", onClick: () => app.cutToBeats() }, icon("split", 15), h("span", { text: "Cut to the beat" })),
              h("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => { app.clearBeats(); renderLeft(); } }, icon("trash", 15), h("span", { text: "Remove beat markers" })))];
        })(),
        h("h3", { class: "ed-video-subhead", text: "Mixing" }),
        check("Lower the music under voice and clip sound (ducking)", () => app.project.duck.on, (p, v) => { p.duck.on = v; }),
        slider("Music level while ducked", { min: 0, max: 1, step: 0.05, get: () => app.project.duck.level, set: (p, v) => { p.duck.level = v; }, fmt: pct }),
      );
      const list = h("div", { class: "ed-video-tracks" });
      for (const tr of app.project.tracks) {
        list.append(h("div", { class: "ed-video-trackrow" },
          slider(tr.name, { min: 0, max: 2, step: 0.05, get: () => (app.project.tracks.find((x) => x.id === tr.id) || tr).volume, set: (p, v) => { p.tracks.find((x) => x.id === tr.id).volume = v; }, fmt: pct }),
          iconBtn(tr.muted ? "mute" : "vol", tr.muted ? `Unmute ${tr.name}` : `Mute ${tr.name}`, () => { app.edit((p) => { const t = p.tracks.find((x) => x.id === tr.id); t.muted = !t.muted; }); renderLeft(); }, { attrs: { "aria-pressed": String(tr.muted) } })));
      }
      leftBody.append(h("h3", { class: "ed-video-subhead", text: "Track volume" }), list);
    }

    /* ---------------- project settings */
    function renderProject() {
      const s = app.project.settings;
      const name = h("input", { type: "text", value: app.project.name, spellcheck: "false" });
      name.addEventListener("change", () => app.edit((p) => { p.name = name.value.trim() || "Untitled project"; }));
      leftBody.append(
        field("Project name", name),
        seg("Aspect ratio", Object.keys(V.ASPECTS).map((k) => [k, k, { "16:9": "Landscape (YouTube)", "9:16": "Vertical (Reels, TikTok, Shorts)", "1:1": "Square", "4:5": "Portrait (Instagram feed)", "4:3": "Classic" }[k]]), () => s.aspect, (p, v) => { p.settings.aspect = v; }, { rebuild: true, onPick: () => setTimeout(() => app.resizePreview(), 0) }),
        select("Resolution", V.RESOLUTIONS.map((r) => [r, `${r === 2160 ? "4K" : r === 1440 ? "1440p" : `${r}p`} (${V.dims({ ...s, res: r }).W}×${V.dims({ ...s, res: r }).H})`]), () => s.res, (p, v) => { p.settings.res = Number(v); }),
        seg("Frame rate", [[24, "24"], [25, "25"], [30, "30"], [60, "60"]], () => s.fps, (p, v) => { p.settings.fps = v; }),
        color("Background", () => s.bg, (p, v) => { p.settings.bg = v; }),
        (() => {
          const input = h("input", { type: "checkbox" });
          input.checked = app.proxiesOn();
          input.addEventListener("change", () => app.setProxies(input.checked));
          return h("label", { class: "sx-check ed-video-check", title: "Clips bigger than 1080p get a 720p copy for the preview, which scrubs about ten times faster. The export always uses the original." }, input, h("span", { text: "Fast preview copies of 4K clips" }));
        })(),
        (() => {
          // Kept copies: how much room they take, and a button to delete them.
          const info = h("span", { class: "ed-video-hint ed-video-proxyinfo", text: "" });
          const btn = h("button", { type: "button", class: "btn btn--ghost btn--sm ed-video-proxyclear", hidden: true, onClick: async () => {
            btn.disabled = true;
            const n = await app.proxyStore.clear();
            app.toast(n ? `Deleted ${n} saved preview cop${n === 1 ? "y" : "ies"}. Copies in use stay until you close the editor.` : "No saved preview copies.");
          } }, icon("trash", 15), h("span", { text: "Clear saved copies" }));
          const fill = async () => {
            const u = await app.proxyStore.usage();
            if (!info.isConnected && !btn.isConnected) return;
            info.textContent = u.count ? `${u.count} saved cop${u.count === 1 ? "y" : "ies"}, ${fmtBytes(u.bytes)} of ${fmtBytes(app.proxyStore.cap)} kept in this browser for next time.` : "Copies are kept in this browser for next time.";
            btn.hidden = !u.count; btn.disabled = false;
          };
          fill();
          return h("div", { class: "ed-video-proxybox" }, info, btn);
        })(),
        h("span", { class: "ed-video-label", text: "Main-track clips in this frame" }),
        h("div", { class: "ed-video-btnrow" },
          h("button", { type: "button", class: "btn btn--ghost btn--sm", title: "Show the whole picture, with bars where the shape differs", onClick: () => { app.edit((p) => { for (const c of p.clips) if (c.track === "main" && (c.type === "video" || c.type === "image")) c.fit = "fit"; }); app.toast("Every main-track clip fits the frame."); } }, h("span", { text: "Fit all" })),
          h("button", { type: "button", class: "btn btn--ghost btn--sm", title: "Fill the frame, cropping the edges", onClick: () => { app.edit((p) => { for (const c of p.clips) if (c.track === "main" && (c.type === "video" || c.type === "image")) c.fit = "fill"; }); app.toast("Every main-track clip fills the frame."); } }, h("span", { text: "Fill all" })),
          h("button", { type: "button", class: "btn btn--ghost btn--sm", title: "Fit every main-track clip and fill the bars with a blurred copy of it", onClick: () => { app.edit((p) => { for (const c of p.clips) if (c.track === "main" && (c.type === "video" || c.type === "image")) { c.fit = "fit"; c.bgBlur = true; } }); app.toast("Every main-track clip fits, with a blurred background in the bars."); } }, h("span", { text: "Blur bars" }))),
      );
      const beatN = app.project.markers.filter((m) => m.beat).length;
      const mk = app.project.markers.filter((m) => !m.beat);
      const ml = h("ul", { class: "ed-video-markers" });
      if (!mk.length && !beatN) ml.append(h("li", { class: "ed-video-hint", text: TOUCH ? "No markers. Tap the bookmark button above the timeline to add one at the playhead." : "No markers. Press M to add one at the playhead." }));
      for (const m of mk) {
        const label = h("input", { type: "text", value: m.label, "aria-label": "Marker name" });
        label.addEventListener("change", () => app.edit((p) => { const x = p.markers.find((y) => y.id === m.id); if (x) x.label = label.value; }));
        ml.append(h("li", {}, h("button", { type: "button", class: "btn btn--ghost btn--sm", text: fmtTime(m.t, s.fps), onClick: () => app.seek(m.t) }), label,
          iconBtn("trash", "Delete marker", () => { app.edit((p) => { p.markers = p.markers.filter((x) => x.id !== m.id); }); renderLeft(); }, { size: 15 })));
      }
      if (beatN) ml.append(h("li", {}, h("span", { class: "ed-video-hint", text: `${beatN} beat marker${beatN === 1 ? "" : "s"}` }), h("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => { app.clearBeats(); renderLeft(); } }, h("span", { text: "Remove" }))));
      leftBody.append(h("h3", { class: "ed-video-subhead", text: "Markers" }), ml);
      const lp = app.project.loop;
      leftBody.append(h("h3", { class: "ed-video-subhead", text: "Loop range" }),
        h("p", { class: "ed-video-hint", text: lp ? `${fmtTime(lp.a, s.fps)} to ${fmtTime(lp.b, s.fps)}${lp.on ? "" : " (off)"}` : (TOUCH ? "Not set. Move the playhead, then use the buttons below to set its start and end." : "Not set. Press I and O at the playhead to set its start and end.") }),
        h("div", { class: "ed-video-btnrow" },
          h("button", { type: "button", class: "btn btn--ghost btn--sm", text: TOUCH ? "Set start" : "Set start (I)", onClick: () => { app.setLoop("in"); renderLeft(); } }),
          h("button", { type: "button", class: "btn btn--ghost btn--sm", text: TOUCH ? "Set end" : "Set end (O)", onClick: () => { app.setLoop("out"); renderLeft(); } }),
          lp ? h("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Clear", onClick: () => { app.setLoop("clear"); renderLeft(); } }) : null),
        h("h3", { class: "ed-video-subhead", text: "Project file" }),
        h("p", { class: "ed-video-hint", text: "Your project and its files are saved in this browser as you work. Save a project file to keep a copy, move to another device or share the edit." }),
        h("div", { class: "ed-video-btnrow" },
          h("button", { type: "button", class: "btn btn--ghost btn--sm", disabled: !app.project.clips.length || null, onClick: () => app.saveProjectFile(true) }, icon("download", 15), h("span", { text: "Save with media" })),
          h("button", { type: "button", class: "btn btn--ghost btn--sm", disabled: !app.project.clips.length || null, title: "A small file; import the same media to link it again", onClick: () => app.saveProjectFile(false) }, h("span", { text: "Without media" }))),
        h("div", { class: "ed-video-btnrow" },
          h("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => app.pickProject() }, icon("upload", 15), h("span", { text: "Open project file" })),
          h("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => app.newProject() }, icon("file", 15), h("span", { text: "New project" }))));
    }

    /* ---------------- inspector */
    const rightHead = h("div", { class: "ed-video-panel-head" });
    const rightBody = h("div", { class: "ed-video-panel-body" });
    L.right.append(rightHead, rightBody);
    let focusTransition = false;
    let kfState = null, kfRaf = 0;
    /** The playhead moved: refresh keyframed values and the keyframe rows (keeping the section open or shut). */
    function onTime() {
      cancelAnimationFrame(kfRaf);
      kfRaf = requestAnimationFrame(() => {
        for (const fn of syncers) fn();
        if (!kfState || !kfState.el.isConnected) return;
        const c = app.clip(kfState.id);
        if (!c) return;
        const next = keyframeSection(kfState.C, c, kfState.props, V.clipDur(c));
        next.open = kfState.el.open;
        next.dataset.tab = kfState.el.dataset.tab || "";
        kfState.el.replaceWith(next);
        kfState.el = next;
      });
    }
    function renderInspector() {
      const sel = app.selected();
      syncers = [];
      kfState = null;
      const prevScroll = rightBody.scrollTop, prevClip = rightBody.dataset.clip;
      rightBody.dataset.clip = "";
      rightBody.textContent = "";
      const title = sel.length === 1 ? ({ video: "Video clip", image: "Image", text: "Text", audio: "Audio clip" })[sel[0].type] : sel.length ? `${sel.length} clips` : "Inspector";
      rightHead.replaceChildren(h("h2", { text: title }), iconBtn("close", "Close inspector", () => closeSheets(), { class: "ed-video-sheet-close" }));
      if (!sel.length) {
        rightBody.append(h("p", { class: "ed-video-hint", text: "Select a clip on the timeline or the preview to edit it." }),
          h("ul", { class: "ed-video-tips" },
            h("li", { text: TOUCH ? "Use the scissors on the timeline toolbar to split at the playhead." : "S splits at the playhead, Delete removes, ⌘D duplicates." }),
            h("li", { text: "Drag clip edges to trim. Main-track clips close gaps on their own." }),
            h("li", { text: TOUCH ? "Long-press a clip for split, duplicate and delete." : "Press ? for every shortcut." })));
        return;
      }
      if (sel.length > 1) {
        rightBody.append(h("div", { class: "ed-video-btnrow" },
          h("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => app.duplicateSelected() }, icon("copy", 15), h("span", { text: "Duplicate" })),
          h("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => app.deleteSelected() }, icon("trash", 15), h("span", { text: "Delete" }))));
        if (sel.filter((c) => c.type === "video" || c.type === "image").length >= 2) rightBody.append(section("Split screen", true, ...splitControls(sel.map((c) => c.id), null)));
        const all = sel.filter((c) => c.type === "video" || c.type === "audio");
        if (all.length) rightBody.append(slider("Volume (all)", { min: 0, max: 2, step: 0.05, get: () => all[0].volume, set: (p, v) => { for (const c of p.clips) if (app.sel.has(c.id) && (c.type === "video" || c.type === "audio")) c.volume = v; }, fmt: pct }),
          loudBtn(all.map((c) => c.id), "Even out loudness"));
        return;
      }
      const id = sel[0].id;
      const C = (p) => p.clips.find((x) => x.id === id) || {};
      const c = sel[0];
      const m = c.media ? app.media(c.media) : null;
      const d = V.clipDur(c);
      const localT = () => app.t - (C(app.project).start || 0);
      /** A slider for a property that can have keyframes: it shows and edits the value at the playhead. */
      const anim = (label, prop, cfg) => slider(label, { ...cfg, get: () => V.animVal(C(app.project), prop, localT()), set: (p, v) => app.setAnim(C(p), prop, v) });
      const keepScroll = prevClip === id ? prevScroll : 0;
      rightBody.dataset.clip = id;
      rightBody.append(h("p", { class: "ed-video-insp-meta", text: `${m ? m.name + " · " : ""}${fmtDur(d)} · starts ${fmtTime(c.start, app.project.settings.fps)}` }));
      // Groups go into tabs (Edit · Colour · Audio · Speed · Motion for a video), so a clip's settings fit on one or two
      // screens; a closed group says what is set in it.
      const panes = new Map();
      const put = (tabId, el, state) => { if (!el) return; if (state) stateOf(el, state); if (el.tagName === "DETAILS") el.dataset.tab = tabId; if (!panes.has(tabId)) panes.set(tabId, []); panes.get(tabId).push(el); };
      const isAV = c.type === "video" || c.type === "audio";
      const fmtX = (v) => `${Math.round(v * 100) / 100}×`;

      // Timing: length and start (Edit tab); speed, ramp, reverse and freeze (Speed tab)
      const timing = [];
      if (c.type === "image" || c.type === "text" || V.isFreeze(c)) {
        const dIn = h("input", { type: "number", min: "0.1", max: "3600", step: "0.1", value: String(Math.round(d * 100) / 100) });
        dIn.addEventListener("change", () => { const v = Math.max(0.1, Number(dIn.value) || d); app.edit((p) => { const x = C(p); x.in = 0; x.out = v; }); });
        timing.push(field("Duration (seconds)", dIn));
      }
      if (c.track !== "main") {
        const sIn = h("input", { type: "number", min: "0", step: "0.01", value: String(Math.round(c.start * 100) / 100) });
        sIn.addEventListener("change", () => app.edit((p) => { C(p).start = Math.max(0, Number(sIn.value) || 0); }));
        timing.push(field("Start (seconds)", sIn));
      }
      if (V.isFreeze(c)) timing.push(h("p", { class: "ed-video-hint", text: `A still of ${m ? m.name : "the clip"} at ${fmtTime(c.freeze, app.project.settings.fps)}.` }));
      if (timing.length) put("edit", section("Timing", true, ...timing), `${fmtDur(d)}${c.track !== "main" ? ` from ${fmtTime(c.start, app.project.settings.fps)}` : ""}`);
      if (isAV && !V.isFreeze(c)) {
        const speed = [];
        speed.push(slider("Speed", { min: 0.25, max: 4, step: 0.05, get: () => C(app.project).speed, set: (p, v) => { C(p).speed = v; }, fmt: fmtX }),
          h("div", { class: "sx-seg ed-video-seg ed-video-speedpresets", role: "group", "aria-label": "Speed presets" },
            ...[0.5, 1, 1.5, 2].map((v) => h("button", { type: "button", "aria-pressed": String(c.speed === v), text: `${v}×`, onClick: () => app.edit((p) => { C(p).speed = v; }) }))),
          c.type === "audio" || (m && m.hasAudio) ? check("Keep pitch", () => C(app.project).keepPitch !== false, (p, v) => { C(p).keepPitch = v; }, { rebuild: true }) : null);
        {
          // Keep pitch covers speed, ramps and reverse alike: on, the sound is time-stretched (WSOLA); off, it plays like tape.
          const sound = c.type === "audio" || (m && m.hasAudio);
          const varies = c.speed !== 1 || Boolean(V.rampOf(c));
          const pitchHint = !sound ? "" : !varies ? (c.reverse ? "Sound plays backwards at its own pitch." : "")
            : c.keepPitch === false ? "Keep pitch off: sound speeds up and slows down like tape, so its pitch changes."
              : `Keep pitch on: sound keeps its pitch at any speed${V.rampOf(c) ? ", along the ramp" : ""}${c.reverse ? ", and in reverse" : ""}.`;
          speed.push(pitchHint ? h("p", { class: "ed-video-hint", text: pitchHint }) : null,
            select("Speed ramp", [["", "None"], ...Object.entries(V.RAMPS).map(([k, r]) => [k, r.name])], () => c.ramp || "", (p, v) => { C(p).ramp = v || null; }),
            check("Reverse", () => c.reverse, (p, v) => { C(p).reverse = v; }, { rebuild: true }),
            c.ramp || c.reverse ? h("p", { class: "ed-video-hint", text: `${c.ramp ? "The speed follows the ramp, times the speed above." : ""}${c.ramp && c.reverse ? " " : ""}${c.reverse ? "The clip plays backwards." : ""}` }) : null);
        }
        if (c.type === "video") speed.push(h("button", { type: "button", class: "btn btn--ghost btn--sm ed-video-wide", onClick: () => app.freezeFrame(2) }, icon("pause", 15), h("span", { text: "Freeze frame at playhead (2 s)" })));
        put("speed", section("Speed", true, ...speed), [fmtX(c.speed || 1), c.ramp && V.RAMPS[c.ramp] ? V.RAMPS[c.ramp].name : "", c.reverse ? "reversed" : ""].filter(Boolean).join(" · "));
      }

      if (c.type === "text") {
        const [txt, font, box, pos, ani] = textControls(C, c);
        put("text", txt, `“${(c.text.content || "").split("\n")[0].slice(0, 24)}”`);
        put("text", font, `${(FONT_NAMES.find(([k]) => k === c.text.font) || ["", "Sans"])[1]} ${c.text.size}`);
        put("text", box, [c.text.bg ? "box" : "", c.text.outline ? "outline" : "", c.text.shadow ? "shadow" : ""].filter(Boolean).join(" · ") || "None");
        put("edit", pos);
        put("motion", ani, [c.text.animIn, c.text.animOut].map((k) => (TEXT_ANIMS_IN.find(([v]) => v === k) || ["", ""])[1]).filter((x) => x && x !== "None").join(" → ") || "None");
      }

      // Frame
      if (c.type === "video" || c.type === "image") {
        const custom = c.fit === "custom";
        put("edit", section("Position and size", true,
          seg("Fit", [["fit", "Fit"], ["fill", "Fill"], ["custom", "Custom"]], () => c.fit, (p, v) => { const x = C(p); x.fit = v; if (v === "custom" && !x.scale) x.scale = 1; }, { rebuild: true }),
          c.track === "main" && c.fit !== "fill" ? check("Blurred background behind it", () => c.bgBlur, (p, v) => { C(p).bgBlur = v; }) : null,
          custom || V.kfList(c, "scale") ? anim("Scale", "scale", { min: 0.05, max: 4, step: 0.01, fmt: pct }) : null,
          anim("Horizontal position", "x", { min: -1, max: 1, step: 0.005, fmt: pct }),
          anim("Vertical position", "y", { min: -1, max: 1, step: 0.005, fmt: pct }),
          slider("Rotation", { min: -180, max: 180, step: 1, get: () => C(app.project).rotate, set: (p, v) => { C(p).rotate = v; }, fmt: (v) => `${v}°` }),
          h("div", { class: "ed-video-btnrow" },
            iconBtn("rotl", "Rotate left 90°", () => app.edit((p) => { const x = C(p); x.rotate = ((((x.rotate || 0) - 90 + 180) % 360) + 360) % 360 - 180; })),
            iconBtn("rotr", "Rotate right 90°", () => app.edit((p) => { const x = C(p); x.rotate = ((((x.rotate || 0) + 90 + 180) % 360) + 360) % 360 - 180; })),
            iconBtn("fliph", "Flip horizontally", () => app.edit((p) => { C(p).flipH = !C(p).flipH; }), { attrs: { "aria-pressed": String(c.flipH) } }),
            iconBtn("flipv", "Flip vertically", () => app.edit((p) => { C(p).flipV = !C(p).flipV; }), { attrs: { "aria-pressed": String(c.flipV) } }),
            h("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Reset", onClick: () => app.edit((p) => { Object.assign(C(p), { x: 0, y: 0, scale: 1, rotate: 0, flipH: false, flipV: false, crop: { l: 0, t: 0, r: 0, b: 0 }, fit: C(p).track === "main" ? "fit" : "custom" }); }) }))),
          [{ fit: "Fit", fill: "Fill", custom: `Custom ${pct(c.scale || 1)}` }[c.fit] || "Fit", c.bgBlur && c.fit !== "fill" && c.track === "main" ? "blurred bars" : "", c.rotate ? `${c.rotate}°` : "", c.flipH || c.flipV ? "flipped" : ""].filter(Boolean).join(" · "));
        const cr = c.crop || {};
        const cropped = ["l", "t", "r", "b"].filter((k) => cr[k] > 0);
        put("edit", section("Crop", cropped.length > 0,
          ...["l", "t", "r", "b"].map((k) => slider({ l: "Left", t: "Top", r: "Right", b: "Bottom" }[k], { min: 0, max: 0.45, step: 0.005, get: () => C(app.project).crop[k], set: (p, v) => { C(p).crop[k] = v; }, fmt: pct }))),
          cropped.length ? cropped.map((k) => `${{ l: "left", t: "top", r: "right", b: "bottom" }[k]} ${pct(cr[k])}`).join(" · ") : "None");
        put("edit", section("Layout", Boolean(c.box),
          h("span", { class: "ed-video-label", text: "Picture in picture" }),
          h("div", { class: "sx-seg ed-video-seg ed-video-pip", role: "group", "aria-label": "Picture in picture" },
            ...[["tl", "Top left", -1, -1], ["tr", "Top right", 1, -1], ["bl", "Bottom left", -1, 1], ["br", "Bottom right", 1, 1], ["c", "Centre", 0, 0]].map(([k, label, sx, sy]) =>
              h("button", { type: "button", title: label, "aria-label": `Picture in picture: ${label}`, text: { tl: "↖", tr: "↗", bl: "↙", br: "↘", c: "•" }[k], onClick: () => app.edit((p) => {
                // A third of the frame, in the corner, with a margin of 4 % of the frame.
                const x = C(p), sc = 0.33;
                x.fit = "custom"; x.scale = sc;
                if (x.kf) { delete x.kf.x; delete x.kf.y; delete x.kf.scale; }
                x.x = sx * (0.5 - sc / 2 - 0.04); x.y = sy * (0.5 - sc / 2 - 0.04);
              }) }))),
          ...splitControls([c.id], c)),
          c.box ? "In a split screen" : c.fit === "custom" && (c.scale || 1) < 0.6 ? "Picture in picture" : "Full frame");
        if (c.type === "video") {
          const sb = c.stab || {};
          const rt = app.rtOf(c.media) || {};
          const P = sb.on && V.stabTracks.has(c.media) ? V.stabPlan(V.stabTracks.get(c.media), sb.strength ?? 0.5) : null;
          // On, but not measured yet (undo, a pasted setting, a project file): measure now.
          if (sb.on && !V.stabTracks.has(c.media) && !rt.stabState && rt.status === "ready") setTimeout(() => app.analyseStab(c.media), 0);
          const state = !sb.on ? "" : rt.stabState === "making" ? `Measuring the shake… ${Math.round((rt.stabP || 0) * 100)} %` : rt.stabState === "queued" ? "Measuring the shake next…"
            : rt.stabState === "failed" ? "This browser cannot read this video's frames, so it cannot be steadied." : P ? `Steady. It zooms in ${Math.round((P.z - 1) * 100)} % to hide the moving edges.` : "";
          put("edit", section("Stabilise", Boolean(sb.on),
            check("Steady shaky footage", () => Boolean(sb.on), (p, v) => { const x = C(p); x.stab = { strength: 0.5, ...(x.stab || {}), on: v }; if (v) setTimeout(() => app.analyseStab(c.media), 0); }, { rebuild: true }),
            sb.on ? slider("Smoothness", { min: 0, max: 1, step: 0.05, get: () => (C(app.project).stab ? C(app.project).stab.strength : 0.5), set: (p, v) => { if (C(p).stab) C(p).stab.strength = v; }, fmt: (v) => (v < 0.34 ? "Light" : v < 0.67 ? "Medium" : "Strong") }) : null,
            state ? h("p", { class: "ed-video-hint ed-video-stabstate", role: "status", text: state }) : null,
            sb.on ? h("p", { class: "ed-video-hint", text: "Removes shake, not rotation. Stronger smoothing zooms in more." }) : null),
          sb.on ? `On · ${(sb.strength ?? 0.5) < 0.34 ? "light" : (sb.strength ?? 0.5) < 0.67 ? "medium" : "strong"}` : "Off");
        }
        const tweaked = Boolean(c.temp || c.tint || (c.brightness ?? 1) !== 1 || (c.contrast ?? 1) !== 1 || (c.saturation ?? 1) !== 1);
        put("colour", section("Colour", true,
          h("span", { class: "ed-video-label", text: "Looks" }),
          h("div", { class: "ed-video-chiprow ed-video-looks", role: "group", "aria-label": "Looks" },
            ...Object.entries(V.LOOKS).map(([k, lk]) => h("button", { type: "button", class: "ed-video-chip", "aria-pressed": String((c.look || "none") === k), text: lk.name, onClick: () => app.edit((p) => { C(p).look = k; }) }))),
          slider("Temperature", { min: -1, max: 1, step: 0.01, get: () => C(app.project).temp || 0, set: (p, v) => { C(p).temp = v; }, fmt: (v) => (v > 0 ? `+${Math.round(v * 100)} warm` : v < 0 ? `${Math.round(v * 100)} cool` : "0") }),
          slider("Tint", { min: -1, max: 1, step: 0.01, get: () => C(app.project).tint || 0, set: (p, v) => { C(p).tint = v; }, fmt: (v) => (v > 0 ? `+${Math.round(v * 100)} magenta` : v < 0 ? `${Math.round(v * 100)} green` : "0") }),
          slider("Brightness", { min: 0, max: 2, step: 0.01, get: () => C(app.project).brightness, set: (p, v) => { C(p).brightness = v; }, fmt: pct }),
          slider("Contrast", { min: 0, max: 2, step: 0.01, get: () => C(app.project).contrast, set: (p, v) => { C(p).contrast = v; }, fmt: pct }),
          slider("Saturation", { min: 0, max: 2, step: 0.01, get: () => C(app.project).saturation, set: (p, v) => { C(p).saturation = v; }, fmt: pct }),
          h("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Reset colour", onClick: () => app.edit((p) => { Object.assign(C(p), { look: "none", temp: 0, tint: 0, brightness: 1, contrast: 1, saturation: 1 }); }) })),
          [c.look && c.look !== "none" && V.LOOKS[c.look] ? V.LOOKS[c.look].name : "", tweaked ? "adjusted" : ""].filter(Boolean).join(" · ") || "None");
        const lutName = c.lut && c.lut.id ? ((app.project.luts || []).find((x) => x.id === c.lut.id) || {}).name : "";
        put("colour", section("Curves and LUT", Boolean(V.hasCurves(c.curves) || (c.lut && c.lut.id)), ...gradeControls(C, c)),
          [V.hasCurves(c.curves) ? "curves" : "", lutName ? `${lutName}${(c.lut.mix ?? 1) < 1 ? ` ${pct(c.lut.mix)}` : ""}` : ""].filter(Boolean).join(" · ") || "None");
        const key = c.key || {};
        put("colour", section("Chroma key (green screen)", Boolean(key.on),
          check("Remove a colour", () => key.on, (p, v) => { const x = C(p); x.key = { color: "#00ff00", sim: 0.4, smooth: 0.08, spill: 0.5, ...(x.key || {}), on: v }; }, { rebuild: true }),
          key.on ? h("div", { class: "sx-seg ed-video-seg", role: "group", "aria-label": "Key colour" },
            ...[["#00ff00", "Green"], ["#0000ff", "Blue"]].map(([col, name]) => h("button", { type: "button", "aria-pressed": String((key.color || "").toLowerCase() === col), text: name, onClick: () => app.edit((p) => { C(p).key.color = col; }) }))) : null,
          key.on ? color("Key colour", () => C(app.project).key.color, (p, v) => { C(p).key.color = v; }) : null,
          key.on ? h("div", { class: "ed-video-btnrow" }, h("button", {
            type: "button", class: "btn btn--ghost btn--sm ed-video-pickbtn", "data-clip": c.id, "aria-pressed": String(app.keyPicking && app.keyPicking() === c.id),
            text: app.keyPicking && app.keyPicking() === c.id ? "Click the preview…" : "Pick from the picture",
            title: "Then click the background colour in the preview", onClick: () => (app.keyPicking() === c.id ? app.stopKeyPick() : app.startKeyPick(c.id)) })) : null,
          key.on ? slider("Strength", { min: 0.02, max: 1.2, step: 0.01, get: () => C(app.project).key.sim, set: (p, v) => { C(p).key.sim = v; }, fmt: pct }) : null,
          key.on ? slider("Edge softness", { min: 0, max: 0.5, step: 0.01, get: () => C(app.project).key.smooth, set: (p, v) => { C(p).key.smooth = v; }, fmt: pct }) : null,
          key.on ? slider("Spill removal", { min: 0, max: 1, step: 0.01, get: () => C(app.project).key.spill, set: (p, v) => { C(p).key.spill = v; }, fmt: pct }) : null,
          key.on && c.track === "main" ? h("p", { class: "ed-video-hint", text: "Put a background under it: move this clip to an overlay track, or set the project background colour." }) : null),
          key.on ? `On · ${key.color}` : "Off");
        put("edit", section("Opacity and fades", false,
          anim("Opacity", "opacity", { min: 0, max: 1, step: 0.01, fmt: pct }),
          slider("Fade in", { min: 0, max: Math.min(5, d), step: 0.1, get: () => C(app.project).vfadeIn, set: (p, v) => { C(p).vfadeIn = v; }, fmt: secs }),
          slider("Fade out", { min: 0, max: Math.min(5, d), step: 0.1, get: () => C(app.project).vfadeOut, set: (p, v) => { C(p).vfadeOut = v; }, fmt: secs })),
          [pct(c.opacity ?? 1), c.vfadeIn ? `in ${secs(c.vfadeIn)}` : "", c.vfadeOut ? `out ${secs(c.vfadeOut)}` : ""].filter(Boolean).join(" · "));
        put("motion", section("Zoom and pan", Boolean(c.motion),
          select("Motion", [["", "None"], ...Object.entries(V.MOTIONS).map(([k, mo]) => [k, mo.name])], () => c.motion || "", (p, v) => { C(p).motion = v || null; }),
          h("p", { class: "ed-video-hint", text: "A slow zoom or pan over the whole clip (Ken Burns)." }),
          c.type === "image" ? h("button", { type: "button", class: "btn btn--ghost btn--sm ed-video-wide", title: "Zoom in and out on every picture in turn, like a slideshow", onClick: () => {
            let i = 0;
            app.edit((p) => { for (const x of V.mainClips(p).concat(p.clips.filter((q) => q.track !== "main"))) if (x.type === "image") x.motion = i++ % 2 ? "zoomout" : "zoomin"; });
            app.toast(`Gentle zooms on ${i} picture${i === 1 ? "" : "s"}.`);
          } }, h("span", { text: "Zoom every picture (slideshow)" })) : null),
          c.motion && V.MOTIONS[c.motion] ? V.MOTIONS[c.motion].name : "None");
      }
      if (c.type === "text") {
        put("edit", section("Fade", false,
          anim("Opacity", "opacity", { min: 0, max: 1, step: 0.01, fmt: pct }),
          slider("Fade in", { min: 0, max: Math.min(5, d), step: 0.1, get: () => C(app.project).vfadeIn, set: (p, v) => { C(p).vfadeIn = v; }, fmt: secs }),
          slider("Fade out", { min: 0, max: Math.min(5, d), step: 0.1, get: () => C(app.project).vfadeOut, set: (p, v) => { C(p).vfadeOut = v; }, fmt: secs })),
          [pct(c.opacity ?? 1), c.vfadeIn ? `in ${secs(c.vfadeIn)}` : "", c.vfadeOut ? `out ${secs(c.vfadeOut)}` : ""].filter(Boolean).join(" · "));
      }
      // Audio
      if (c.type === "audio" || (c.type === "video" && m && m.hasAudio)) {
        put("audio", section("Audio", true,
          c.type === "video" && c.detached ? h("p", { class: "ed-video-hint", text: "This clip's audio is on an audio track. Delete that clip and turn off “detached” to bring it back." }) : null,
          check("Mute this clip", () => c.muted, (p, v) => { C(p).muted = v; }),
          anim("Volume", "volume", { min: 0, max: 2, step: 0.01, fmt: pct }),
          loudInfo(c),
          beatRow(c),
          check("Voice: music ducks under this clip", () => c.role === "voice", (p, v) => { C(p).role = v ? "voice" : null; }),
          slider("Fade in", { min: 0, max: Math.min(10, d), step: 0.1, get: () => C(app.project).afadeIn, set: (p, v) => { C(p).afadeIn = v; }, fmt: secs }),
          slider("Fade out", { min: 0, max: Math.min(10, d), step: 0.1, get: () => C(app.project).afadeOut, set: (p, v) => { C(p).afadeOut = v; }, fmt: secs }),
          c.type === "video" ? (c.detached
            ? check("Audio detached", () => true, (p, v) => { if (!v) C(p).detached = false; })
            : h("button", { type: "button", class: "btn btn--ghost btn--sm ed-video-wide", onClick: () => app.detachAudio(c) }, icon("link", 15), h("span", { text: "Detach audio to its own track" }))) : null),
          c.muted ? "Muted" : [`Volume ${pct(c.volume ?? 1)}`, c.role === "voice" ? "voice" : "", c.detached ? "detached" : ""].filter(Boolean).join(" · "));
      } else if (c.type === "video") {
        put("audio", section("Audio", true, h("p", { class: "ed-video-hint", text: m && m.hasAudio === false ? "This video has no sound." : "Reading the sound…" })), m && m.hasAudio === false ? "No sound" : "");
      }
      // Keyframes
      const props = c.type === "audio" ? ["volume"] : c.type === "text" ? ["x", "y", "scale", "opacity"]
        : ["x", "y", "scale", "opacity", ...((m && m.hasAudio && !c.detached && !V.isFreeze(c)) ? ["volume"] : [])];
      const kfSec = keyframeSection(C, c, props, d);
      kfState = { el: kfSec, C, id, props };
      put(c.type === "audio" ? "audio" : "motion", kfSec);
      // Transition into this clip
      let tsec = null;
      if (c.track === "main") {
        const main = V.mainClips(app.project);
        const i = main.findIndex((x) => x.id === id);
        if (i > 0) {
          tsec = section("Transition from the previous clip", focusTransition ? FORCE : Boolean(c.trans),
            select("Type", [["none", "None"], ...TRANSITIONS], () => (c.trans ? c.trans.type : "none"), (p, v) => { const x = C(p); x.trans = v === "none" ? null : { type: v, dur: x.trans ? x.trans.dur : 0.5 }; }),
            c.trans ? slider("Duration", { min: 0.1, max: 2, step: 0.05, get: () => (C(app.project).trans || {}).dur, set: (p, v) => { const x = C(p); if (x.trans) x.trans.dur = v; }, fmt: secs }) : null);
          put("edit", tsec, c.trans ? `${(TRANSITIONS.find(([k]) => k === c.trans.type) || ["", c.trans.type])[1]} · ${secs(c.trans.dur)}` : "None");
        }
      }
      // The tabs this clip has, in a fixed order; the last tab used stays chosen from clip to clip.
      const TAB_NAMES = [["text", "Text"], ["edit", "Edit"], ["colour", "Colour"], ["audio", "Audio"], ["speed", "Speed"], ["motion", "Motion"]];
      const tabs = TAB_NAMES.filter(([k]) => panes.has(k));
      if (focusTransition) secPrefs.tab = "edit";
      let cur = tabs.some(([k]) => k === secPrefs.tab) ? secPrefs.tab : tabs[0][0];
      const bar = h("div", { class: "ed-video-itabs", role: "tablist", "aria-label": "Clip settings" });
      const paneEls = new Map();
      for (const [k, label] of tabs) {
        const pid = nid();
        const b = h("button", { type: "button", role: "tab", id: pid + "t", class: "ed-video-itab", dataset: { tab: k }, "aria-controls": pid, text: label });
        b.addEventListener("click", () => showInspTab(k, true));
        bar.append(b);
        paneEls.set(k, [b, h("div", { class: "ed-video-ipane", role: "tabpanel", id: pid, "aria-labelledby": pid + "t", dataset: { tab: k } }, ...panes.get(k))]);
      }
      bar.addEventListener("keydown", (e) => {
        const i = tabs.findIndex(([k]) => k === cur);
        const j = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : null;
        if (j === null) return;
        e.preventDefault(); e.stopPropagation();
        const k = tabs[(j + tabs.length) % tabs.length][0];
        showInspTab(k, true);
        paneEls.get(k)[0].focus();
      });
      showInspTab = (k, user) => {
        if (!paneEls.has(k)) return;
        cur = k;
        // The tab stays chosen for the next clip (and the next visit); a click on a tab starts at its top.
        if (user) { secPrefs.tab = k; savePrefs(); if (user !== "keep") rightBody.scrollTop = 0; }
        for (const [kk, [b, pane]] of paneEls) { const on = kk === k; b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; pane.hidden = !on; }
      };
      if (tabs.length > 1) rightBody.append(bar);
      for (const [, [, pane]] of paneEls) rightBody.append(pane);
      showInspTab(cur);
      rightBody.append(h("div", { class: "ed-video-btnrow ed-video-insp-actions" },
        h("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => app.splitAt() }, icon("split", 15), h("span", { text: "Split" })),
        h("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => app.duplicateSelected() }, icon("copy", 15), h("span", { text: "Duplicate" })),
        h("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => app.deleteSelected() }, icon("trash", 15), h("span", { text: "Delete" }))));
      if (keepScroll) rightBody.scrollTop = keepScroll;
      if (focusTransition && tsec) setTimeout(() => tsec.scrollIntoView({ block: "nearest" }), 0);
      focusTransition = false;
    }
    let showInspTab = () => {};

    /* ---------------- split screen */
    let layGap = 0, layRound = false;
    /** Layout buttons (each draws its cells), gap and rounding, and Full frame. ids: the clips it acts on. */
    function splitControls(ids, c) {
      const apply = (key) => app.applyLayout(key, { ids, gap: layGap, r: layRound ? 0.05 : 0 });
      const reapply = () => { const L = app.lastLayout; if (L && L.ids.some((id) => ids.includes(id))) app.applyLayout(L.key, { ids: L.ids, gap: layGap, r: layRound ? 0.05 : 0 }); };
      const inBox = c ? Boolean(c.box) : app.project.clips.some((x) => ids.includes(x.id) && x.box);
      return [
        h("span", { class: "ed-video-label", text: "Split screen" }),
        h("div", { class: "ed-video-layouts", role: "group", "aria-label": "Split-screen layouts" },
          ...Object.entries(V.LAYOUTS).map(([k, L]) => h("button", { type: "button", class: "ed-video-laybtn", dataset: { layout: k }, title: L.name, "aria-label": `Split screen: ${L.name}`, onClick: () => apply(k) },
            h("span", { class: "ed-video-lay", "aria-hidden": "true" }, ...L.cells.map(([x, y, w, hh], i) => h("i", { style: { left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${hh * 100}%` }, text: String(i + 1) })))))),
        h("div", { class: "ed-video-btnrow" },
          h("div", { class: "sx-seg ed-video-seg", role: "group", "aria-label": "Gap between cells" },
            ...[[0, "No gap"], [0.012, "Thin gap"], [0.03, "Wide gap"]].map(([v, t]) => h("button", { type: "button", "aria-pressed": String(layGap === v), text: t, onClick: (e) => { layGap = v; for (const x of e.currentTarget.parentNode.children) x.setAttribute("aria-pressed", String(x === e.currentTarget)); reapply(); } })))),
        h("label", { class: "sx-check ed-video-check" }, (() => { const i = h("input", { type: "checkbox" }); i.checked = layRound; i.addEventListener("change", () => { layRound = i.checked; reapply(); }); return i; })(), h("span", { text: "Rounded corners" })),
        h("p", { class: "ed-video-hint", text: c ? "The clip and the pictures playing with it on other tracks share the screen, main track first." : "The selected clips share the screen, main track first. Clips that play at another time move up to play alongside the first." }),
        inBox ? h("button", { type: "button", class: "btn btn--ghost btn--sm ed-video-wide", onClick: () => app.clearLayout(ids) }, h("span", { text: "Full frame again" })) : null,
      ];
    }

    /* ---------------- curves and LUTs */
    let curveCh = "m";
    const CH_NAMES = [["m", "All"], ["r", "Red"], ["g", "Green"], ["b", "Blue"]];
    const CH_COL = { m: "#e5e7eb", r: "#ef4444", g: "#22c55e", b: "#3b82f6" };
    function gradeControls(C, c) {
      const luts = app.project.luts || [];
      const cur = c.lut && c.lut.id ? c.lut.id : "";
      const lutRow = h("div", { class: "ed-video-chiprow ed-video-luts", role: "group", "aria-label": "LUT" },
        h("button", { type: "button", class: "ed-video-chip", "aria-pressed": String(!cur), text: "No LUT", onClick: () => app.edit((p) => { C(p).lut = null; }) }),
        ...luts.map((L) => h("button", { type: "button", class: "ed-video-chip", "aria-pressed": String(cur === L.id), title: `${L.name} (${L.size}³)`, text: L.name, onClick: () => app.edit((p) => { C(p).lut = { id: L.id, mix: (C(p).lut && C(p).lut.mix) ?? 1 }; }) })));
      const lutInput = h("input", { type: "file", accept: ".cube", hidden: true, class: "ed-video-lutfile" });
      lutInput.addEventListener("change", async () => {
        const f = lutInput.files && lutInput.files[0];
        lutInput.value = "";
        if (!f) return;
        if (!app.sel.has(c.id)) app.select([c.id]);
        await app.importLut(f);
      });
      return [
        h("span", { class: "ed-video-label", text: "Curves" }),
        h("div", { class: "sx-seg ed-video-seg ed-video-curvech", role: "group", "aria-label": "Curve channel" },
          ...CH_NAMES.map(([k, name]) => h("button", { type: "button", "aria-pressed": String(curveCh === k), text: name, onClick: (e) => { curveCh = k; for (const b of e.currentTarget.parentNode.children) b.setAttribute("aria-pressed", String(b === e.currentTarget)); ed.redraw(); } }))),
        (ed = curveEditor(C, c)).el,
        h("div", { class: "ed-video-chiprow", role: "group", "aria-label": "Curve presets" },
          ...Object.entries(V.CURVE_PRESETS).map(([k, pr]) => h("button", { type: "button", class: "ed-video-chip", dataset: { curve: k }, text: pr.name, onClick: () => app.edit((p) => { C(p).curves = JSON.parse(JSON.stringify(pr.cv)); }) })),
          h("button", { type: "button", class: "ed-video-chip", text: "Reset curves", disabled: !V.hasCurves(c.curves) || null, onClick: () => app.edit((p) => { C(p).curves = null; }) })),
        h("span", { class: "ed-video-label", text: "LUT (colour look-up table)" }),
        lutRow,
        h("div", { class: "ed-video-btnrow" },
          h("button", { type: "button", class: "btn btn--ghost btn--sm", title: "Load a .cube file (from Premiere, Resolve, Final Cut or a LUT pack)", onClick: () => lutInput.click() }, icon("upload", 15), h("span", { text: "Load .cube LUT" })),
          cur ? h("button", { type: "button", class: "btn btn--ghost btn--sm", title: "Remove this LUT from the project (every clip that uses it)", onClick: () => app.removeLut(cur) }, icon("trash", 15), h("span", { text: "Remove LUT" })) : null,
          lutInput),
        cur ? slider("LUT intensity", { min: 0, max: 1, step: 0.01, get: () => (C(app.project).lut ? C(app.project).lut.mix ?? 1 : 1), set: (p, v) => { if (C(p).lut) C(p).lut.mix = v; }, fmt: pct }) : null,
      ];
    }
    let ed = null;
    /**
     * A tone curve: click to add a point, drag to move it, drag it past its neighbour or double-click to remove it.
     * The end points move up and down only. Keys: ← → pick a point, ↑ ↓ move it (⇧ for more), Delete removes it.
     */
    function curveEditor(C, c) {
      const cv = h("canvas", { class: "ed-video-curve", tabindex: "0", role: "img", "aria-label": "Tone curve: click to add a point, drag points to shape it. Arrow keys move the chosen point." });
      let active = -1;
      const pts = () => { const x = C(app.project).curves; return V.cleanPoints(x && x[curveCh] ? x[curveCh] : [[0, 0], [1, 1]]); };
      const setPts = (p, list) => {
        const x = C(p);
        const cl = V.cleanPoints(list);
        const cvs = { ...(x.curves || {}) };
        if (cl.every(([a, b]) => Math.abs(a - b) < 1e-4)) delete cvs[curveCh]; else cvs[curveCh] = cl;
        x.curves = Object.keys(cvs).length ? cvs : null;
      };
      function redraw() {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const W = cv.clientWidth || 260, H = cv.clientHeight || 180;
        if (cv.width !== Math.round(W * dpr)) cv.width = Math.round(W * dpr);
        if (cv.height !== Math.round(H * dpr)) cv.height = Math.round(H * dpr);
        const g = cv.getContext("2d");
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, W, H);
        g.strokeStyle = "rgba(127,127,127,0.25)"; g.lineWidth = 1;
        for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo((W * i) / 4, 0); g.lineTo((W * i) / 4, H); g.moveTo(0, (H * i) / 4); g.lineTo(W, (H * i) / 4); g.stroke(); }
        g.beginPath(); g.moveTo(0, H); g.lineTo(W, 0); g.stroke();
        const x = C(app.project).curves || {};
        for (const k of ["r", "g", "b", "m"]) {
          if (k !== curveCh && !x[k]) continue;
          const t = V.curveTable(x[k] || [[0, 0], [1, 1]]);
          g.strokeStyle = CH_COL[k]; g.globalAlpha = k === curveCh ? 1 : 0.35; g.lineWidth = k === curveCh ? 2 : 1;
          g.beginPath();
          for (let i = 0; i < 256; i++) { const px = (i / 255) * W, py = (1 - t[i]) * H; if (i) g.lineTo(px, py); else g.moveTo(px, py); }
          g.stroke();
        }
        g.globalAlpha = 1;
        pts().forEach(([px, py], i) => {
          g.beginPath(); g.arc(px * W, (1 - py) * H, i === active ? 6 : 4.5, 0, Math.PI * 2);
          g.fillStyle = i === active ? CH_COL[curveCh] : "#111"; g.fill();
          g.strokeStyle = CH_COL[curveCh]; g.lineWidth = 2; g.stroke();
        });
      }
      const at = (e) => { const r = cv.getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height))]; };
      cv.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        cv.focus({ preventScroll: true });
        const [x, y] = at(e);
        const r = cv.getBoundingClientRect();
        let list = pts();
        let i = list.findIndex(([px, py]) => Math.hypot((px - x) * r.width, (py - y) * r.height) < 12);
        app.begin();
        if (i < 0) { list.push([x, y]); list.sort((a, b) => a[0] - b[0]); i = list.findIndex((q) => q[0] === x && q[1] === y); app.live((p) => setPts(p, list), { fromInspector: true }); }
        active = i;
        const last = list.length - 1, isEnd = i === 0 || i === last;
        try { cv.setPointerCapture(e.pointerId); } catch { /* fine */ }
        let gone = false;
        const mv = (ev) => {
          const [nx, ny] = at(ev);
          const L2 = list.map((q) => q.slice());
          const lo = i > 0 ? L2[i - 1][0] : 0, hi = i < L2.length - 1 ? L2[i + 1][0] : 1;
          // Dragged well past a neighbour: the point goes (not the ends).
          gone = !isEnd && (nx < lo - 0.04 || nx > hi + 0.04);
          if (gone) L2.splice(i, 1);
          else L2[i] = [isEnd ? L2[i][0] : Math.max(lo + 0.01, Math.min(hi - 0.01, nx)), ny];
          app.live((p) => setPts(p, L2), { fromInspector: true });
          redraw();
        };
        const up = () => { cv.removeEventListener("pointermove", mv); cv.removeEventListener("pointerup", up); cv.removeEventListener("pointercancel", up); if (gone) active = -1; app.commit({ fromInspector: true }); redraw(); };
        cv.addEventListener("pointermove", mv); cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
        redraw();
      });
      cv.addEventListener("dblclick", (e) => {
        const [x, y] = at(e);
        const r = cv.getBoundingClientRect();
        const list = pts();
        const i = list.findIndex(([px, py]) => Math.hypot((px - x) * r.width, (py - y) * r.height) < 12);
        if (i > 0 && i < list.length - 1) { list.splice(i, 1); active = -1; app.edit((p) => setPts(p, list), { fromInspector: true }); redraw(); }
      });
      cv.addEventListener("keydown", (e) => {
        const list = pts();
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); active = Math.max(0, Math.min(list.length - 1, (active < 0 ? 0 : active) + (e.key === "ArrowRight" ? 1 : -1))); redraw(); return; }
        if (active < 0 || active >= list.length) return;
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault(); e.stopPropagation();
          list[active] = [list[active][0], Math.max(0, Math.min(1, list[active][1] + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 0.05 : 0.01)))];
          app.edit((p) => setPts(p, list), { fromInspector: true });
          redraw();
        } else if ((e.key === "Delete" || e.key === "Backspace") && active > 0 && active < list.length - 1) {
          e.preventDefault(); e.stopPropagation();
          list.splice(active, 1); active = -1;
          app.edit((p) => setPts(p, list), { fromInspector: true });
          redraw();
        }
      });
      requestAnimationFrame(redraw);
      return { el: cv, redraw };
    }

    const KF_LABEL = { x: "Horizontal", y: "Vertical", scale: "Scale", opacity: "Opacity", volume: "Volume" };
    const EASE_NAMES = [["linear", "Linear"], ["in", "Ease in"], ["out", "Ease out"], ["inout", "Ease in and out"], ["smooth", "Smooth"], ["back", "Overshoot"], ["elastic", "Elastic"], ["bounce", "Bounce"], ["hold", "Hold"], ["bez", "Custom curve"]];
    let easeProp = null; // the keyframe row whose easing the graph shows (the last one used)
    const kfFmt = (v) => `${Math.round(v * 100)}%`;
    /** Keyframes: one row per property with add/remove at the playhead, previous/next and the easing that leaves the keyframe. */
    function keyframeSection(C, c, props, d) {
      const local = app.t - c.start;
      const inside = local >= -1e-6 && local <= d + 1e-6;
      const fps = app.project.settings.fps || 30;
      const tol = 0.5 / fps;
      const any = props.some((pr) => V.kfList(c, pr));
      const rows = props.map((prop) => {
        const k = V.kfList(c, prop) || [];
        const at = k.find((x) => Math.abs(x.t - local) <= tol);
        const prev = [...k].reverse().find((x) => x.t < local - tol), next = k.find((x) => x.t > local + tol);
        const seg = at || [...k].reverse().find((x) => x.t <= local + tol);
        const val = V.animVal(c, prop, Math.max(0, Math.min(d, local)));
        const easing = h("select", { class: "ed-video-select ed-video-kf-ease", "aria-label": `${KF_LABEL[prop]} easing`, disabled: !seg || null, title: "Easing from this keyframe to the next" });
        for (const [v, t] of EASE_NAMES) easing.append(h("option", { value: v, text: t }));
        easing.value = seg ? seg.e || "linear" : "linear";
        easing.addEventListener("change", () => { easeProp = prop; app.edit((p) => {
          const x = (V.kfList(C(p), prop) || []).find((q) => Math.abs(q.t - seg.t) < 1e-6);
          if (!x) return;
          // A custom curve starts from the shape that was there.
          if (easing.value === "bez") x.b = (x.e === "bez" && x.b) || (V.EASE_BEZ[x.e] || [0.25, 0.1, 0.25, 1]).slice();
          else delete x.b;
          x.e = easing.value;
        }); });
        easing.addEventListener("focus", () => { if (easeProp !== prop && seg) { easeProp = prop; refreshGraph(); } });
        const toggle = h("button", { type: "button", class: `ed-video-kf-btn${at ? " is-on" : ""}`, "aria-pressed": String(Boolean(at)), disabled: !inside || null,
          "aria-label": at ? `Remove ${KF_LABEL[prop]} keyframe` : `Add ${KF_LABEL[prop]} keyframe`, title: at ? "Remove the keyframe at the playhead" : "Add a keyframe at the playhead",
          onClick: () => app.edit((p) => {
            const x = C(p);
            if (at) { V.delKf(x, prop, at.t); return; }
            // The value now (a slider may have changed it since this row was drawn).
            const tt = Math.max(0, Math.min(d, local));
            V.setKf(x, prop, tt, V.animVal(x, prop, tt));
          }) }, h("span", { class: "ed-video-kf-dia", "aria-hidden": "true" }));
        const out = h("output", { class: "ed-video-out", text: kfFmt(val) });
        syncers.push(() => { const x = app.clip(c.id); if (x) out.textContent = kfFmt(V.animVal(x, prop, Math.max(0, Math.min(d, app.t - x.start)))); });
        return h("div", { class: "ed-video-kfrow", dataset: { prop } },
          h("span", { class: "ed-video-kf-name", text: KF_LABEL[prop] }),
          out,
          iconBtn("prev", `Previous ${KF_LABEL[prop]} keyframe`, () => app.seek(c.start + prev.t), { size: 15, class: "ed-video-ib--xs", attrs: { disabled: !prev || null } }),
          toggle,
          iconBtn("next", `Next ${KF_LABEL[prop]} keyframe`, () => app.seek(c.start + next.t), { size: 15, class: "ed-video-ib--xs", attrs: { disabled: !next || null } }),
          k.length ? iconBtn("trash", `Clear ${KF_LABEL[prop]} keyframes`, () => app.edit((p) => { const x = C(p); const v = V.animVal(x, prop, Math.max(0, local)); if (x.kf) delete x.kf[prop]; app.setAnim(x, prop, v); }), { size: 14, class: "ed-video-ib--xs" }) : h("span", { class: "ed-video-kf-pad" }),
          // The easing only matters once there is a keyframe; it gets its own line so the row fits a narrow panel.
          k.length ? easing : null);
      });
      // The easing graph of one row: the last one used, else the first with a keyframe before the playhead.
      const segOf = (prop) => { const k = V.kfList(c, prop) || []; return [...k].reverse().find((x) => x.t <= local + tol) || null; };
      const graphBox = h("div", { class: "ed-video-easebox" });
      function refreshGraph() {
        const gp = [easeProp, ...props].find((pr) => pr && props.includes(pr) && segOf(pr) && (V.kfList(c, pr) || []).length > 1);
        graphBox.replaceChildren(...(gp ? easeGraph(C, c, gp, segOf(gp)) : []));
      }
      refreshGraph();
      const nKf = props.reduce((n, pr) => n + (V.kfList(c, pr) || []).length, 0);
      return stateOf(section("Keyframes", any,
        h("p", { class: "ed-video-hint", text: inside ? "Add a keyframe, move the playhead, then change the value: the clip animates between keyframes." : "Move the playhead over this clip to add keyframes." }),
        ...rows, graphBox), nKf ? `${nKf} keyframe${nKf === 1 ? "" : "s"}` : "None");
    }
    /**
     * The shape of one easing (time across, value up, with room above and below for overshoot). A custom curve
     * has two handles to drag and four number fields.
     */
    function easeGraph(C, c, prop, seg) {
      const name = (EASE_NAMES.find(([v]) => v === (seg.e || "linear")) || EASE_NAMES[0])[1];
      const cv = h("canvas", { class: "ed-video-easegraph", role: "img", dataset: { prop }, "aria-label": `${KF_LABEL[prop]} easing: ${name}` });
      const isBez = seg.e === "bez" && Array.isArray(seg.b);
      let bz = isBez ? seg.b.slice() : null;
      const fnNow = () => (bz ? V.bezier(...bz) : V.easeOf(seg));
      const span = () => { let lo = -0.25, hi = 1.25; const f = fnNow(); for (let i = 0; i <= 64; i++) { const y = f(i / 64); lo = Math.min(lo, y - 0.05); hi = Math.max(hi, y + 0.05); } if (bz) { lo = Math.min(lo, bz[1] - 0.05, bz[3] - 0.05); hi = Math.max(hi, bz[1] + 0.05, bz[3] + 0.05); } return [lo, hi]; };
      let rng = span();
      const pad = 8;
      const geo = () => { const W = cv.clientWidth || 240, H = cv.clientHeight || 110; return { W, H, X: (u) => pad + u * (W - 2 * pad), Y: (v) => pad + (1 - (v - rng[0]) / (rng[1] - rng[0])) * (H - 2 * pad) }; };
      function redraw() {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const { W, H, X, Y } = geo();
        if (cv.width !== Math.round(W * dpr)) cv.width = Math.round(W * dpr);
        if (cv.height !== Math.round(H * dpr)) cv.height = Math.round(H * dpr);
        const g = cv.getContext("2d");
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, W, H);
        g.strokeStyle = "rgba(127,127,127,0.35)"; g.lineWidth = 1; g.setLineDash([3, 3]);
        g.beginPath(); g.moveTo(X(0), Y(0)); g.lineTo(X(1), Y(0)); g.moveTo(X(0), Y(1)); g.lineTo(X(1), Y(1)); g.stroke();
        g.setLineDash([]);
        const f = fnNow();
        const acc = getComputedStyle(cv).color || "#0a84ff";
        if (bz) {
          g.strokeStyle = "rgba(127,127,127,0.8)";
          g.beginPath(); g.moveTo(X(0), Y(0)); g.lineTo(X(bz[0]), Y(bz[1])); g.moveTo(X(1), Y(1)); g.lineTo(X(bz[2]), Y(bz[3])); g.stroke();
        }
        g.strokeStyle = acc; g.lineWidth = 2;
        g.beginPath();
        for (let i = 0; i <= 96; i++) { const u = i / 96, px = X(u), py = Y(f(u)); if (i) g.lineTo(px, py); else g.moveTo(px, py); }
        g.stroke();
        if (bz) for (const [hx, hy] of [[bz[0], bz[1]], [bz[2], bz[3]]]) { g.beginPath(); g.arc(X(hx), Y(hy), 5, 0, Math.PI * 2); g.fillStyle = acc; g.fill(); }
      }
      const out = [h("div", { class: "ed-video-easehead", text: `${KF_LABEL[prop]} easing: ${name}` }), cv];
      const setBz = (p, b) => { const x = (V.kfList(C(p), prop) || []).find((q) => Math.abs(q.t - seg.t) < 1e-6); if (x) { x.e = "bez"; x.b = b.slice(); } };
      if (bz) {
        cv.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          const { X, Y } = geo();
          const r = cv.getBoundingClientRect();
          const mx = e.clientX - r.left, my = e.clientY - r.top;
          const d1 = Math.hypot(mx - X(bz[0]), my - Y(bz[1])), d2 = Math.hypot(mx - X(bz[2]), my - Y(bz[3]));
          if (Math.min(d1, d2) > 16) return;
          e.preventDefault();
          const which = d1 <= d2 ? 0 : 2;
          const r0 = rng.slice(); // the scale stays put while dragging
          try { cv.setPointerCapture(e.pointerId); } catch { /* fine */ }
          app.begin();
          const mv = (ev) => {
            const { W, H } = geo();
            const u = (ev.clientX - r.left - pad) / (W - 2 * pad), v = r0[0] + (1 - (ev.clientY - r.top - pad) / (H - 2 * pad)) * (r0[1] - r0[0]);
            bz[which] = Math.round(Math.max(0, Math.min(1, u)) * 100) / 100;
            bz[which + 1] = Math.round(Math.max(-1, Math.min(2, v)) * 100) / 100;
            app.live((p) => setBz(p, bz), { fromInspector: true });
            for (let i = 0; i < 4; i++) nums[i].value = String(bz[i]);
            redraw();
          };
          const up = () => { cv.removeEventListener("pointermove", mv); cv.removeEventListener("pointerup", up); cv.removeEventListener("pointercancel", up); app.commit({ fromInspector: true }); rng = span(); redraw(); };
          cv.addEventListener("pointermove", mv); cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
        });
        const labels = ["Handle 1 time", "Handle 1 value", "Handle 2 time", "Handle 2 value"];
        const nums = labels.map((lab, i) => {
          const inp = h("input", { type: "number", class: "ed-video-num", step: "0.01", min: i % 2 ? "-1" : "0", max: i % 2 ? "2" : "1", value: String(bz[i]), "aria-label": `${KF_LABEL[prop]} ${lab}` });
          inp.addEventListener("change", () => {
            const v = Number(inp.value);
            if (!isFinite(v)) { inp.value = String(bz[i]); return; }
            bz[i] = Math.max(i % 2 ? -1 : 0, Math.min(i % 2 ? 2 : 1, v));
            inp.value = String(bz[i]);
            app.edit((p) => setBz(p, bz), { fromInspector: true });
            rng = span(); redraw();
          });
          return inp;
        });
        out.push(h("div", { class: "ed-video-bez" }, ...nums), h("p", { class: "ed-video-hint", text: TOUCH ? "Drag the two dots to shape the curve." : "Drag the two dots, or type the handles (like CSS cubic-bezier)." }));
      }
      requestAnimationFrame(redraw);
      return out;
    }

    function textControls(C, c) {
      const T = (p) => C(p).text;
      const t = c.text;
      const ta = h("textarea", { rows: "3", class: "ed-video-textarea", spellcheck: "true" });
      ta.value = t.content;
      ta.addEventListener("input", () => app.live((p) => { T(p).content = ta.value; }, { fromInspector: true }));
      ta.addEventListener("change", () => app.commit({ fromInspector: true }));
      const presetRow = h("div", { class: "ed-video-chiprow" }, ...PRESETS.map((pr) => h("button", { type: "button", class: "ed-video-chip", text: pr.name, onClick: () => app.edit((p) => { const keep = T(p).content; Object.assign(T(p), V.TEXT_DEFAULTS, pr.t, { content: keep }); }) })));
      return [
        section("Text", true, field("Text", ta), h("span", { class: "ed-video-label", text: "Style presets" }), presetRow,
          check("Caption (subtitle cue)", () => c.caption, (p, v) => { C(p).caption = v; if (v) p.captions = p.captions || { burn: true }; })),
        section("Font", true,
          select("Font", FONT_NAMES, () => t.font, (p, v) => { T(p).font = v; }),
          slider("Size", { min: 12, max: 400, step: 1, get: () => T(app.project).size, set: (p, v) => { T(p).size = v; }, fmt: (v) => `${v}` }),
          seg("Weight", [[400, "Regular"], [600, "Semibold"], [800, "Bold"]], () => t.weight, (p, v) => { T(p).weight = v; }),
          check("Italic", () => t.italic, (p, v) => { T(p).italic = v; }),
          color("Colour", () => t.color, (p, v) => { T(p).color = v; }),
          seg("Alignment", [["left", "Left"], ["center", "Centre"], ["right", "Right"]], () => t.align, (p, v) => { T(p).align = v; })),
        section("Box, outline and shadow", false,
          check("Background box", () => t.bg, (p, v) => { T(p).bg = v; }),
          color("Box colour", () => t.bgColor, (p, v) => { T(p).bgColor = v; }),
          slider("Box opacity", { min: 0, max: 1, step: 0.01, get: () => T(app.project).bgOpacity, set: (p, v) => { T(p).bgOpacity = v; }, fmt: pct }),
          check("Outline", () => t.outline, (p, v) => { T(p).outline = v; }),
          color("Outline colour", () => t.outlineColor, (p, v) => { T(p).outlineColor = v; }),
          slider("Outline width", { min: 1, max: 20, step: 0.5, get: () => T(app.project).outlineWidth, set: (p, v) => { T(p).outlineWidth = v; } }),
          check("Shadow", () => t.shadow, (p, v) => { T(p).shadow = v; })),
        section("Position", false,
          slider("Horizontal", { min: -0.6, max: 0.6, step: 0.005, get: () => V.animVal(C(app.project), "x", app.t - C(app.project).start), set: (p, v) => app.setAnim(C(p), "x", v), fmt: pct }),
          slider("Vertical", { min: -0.6, max: 0.6, step: 0.005, get: () => V.animVal(C(app.project), "y", app.t - C(app.project).start), set: (p, v) => app.setAnim(C(p), "y", v), fmt: pct })),
        section("Animation", true,
          select("In", TEXT_ANIMS_IN, () => t.animIn, (p, v) => { T(p).animIn = v; }),
          t.animIn === "words" || t.animIn === "karaoke" ? h("p", { class: "ed-video-hint", text: t.animIn === "words" ? "Words appear one at a time over the length of the clip." : "Each word lights up in turn over the length of the clip." }) : null,
          t.animIn === "karaoke" ? color("Highlight colour", () => t.highlight || "#ffd60a", (p, v) => { T(p).highlight = v; }) : null,
          select("Out", TEXT_ANIMS, () => t.animOut, (p, v) => { T(p).animOut = v; }),
          slider("Animation length", { min: 0.1, max: 1.5, step: 0.05, get: () => T(app.project).animDur, set: (p, v) => { T(p).animDur = v; }, fmt: secs })),
      ];
    }

    /* ---------------- sheets (phone) */
    const phoneBtns = new Map();
    for (const [id, label, ic] of [...TABS, ["edit", "Edit", "edit"]]) {
      const b = h("button", { type: "button", class: "ed-video-pbtn", "aria-label": label, onClick: () => {
        const open = id === "edit" ? L.right.classList.contains("is-open") : (tab === id && L.left.classList.contains("is-open"));
        if (open) { closeSheets(); return; }
        if (id === "edit") openSheet("right"); else showTab(id);
      } }, icon(ic, 20), h("span", { text: label }));
      phoneBtns.set(id, b);
    }
    L.phoneBar.append(...phoneBtns.values());
    const scrim = h("div", { class: "ed-video-scrim", hidden: true, onClick: () => closeSheets() });
    app.root.append(scrim);
    function openSheet(which) {
      L.left.classList.toggle("is-open", which === "left");
      L.right.classList.toggle("is-open", which === "right");
      scrim.hidden = !isPhone();
      for (const [k, b] of phoneBtns) b.setAttribute("aria-pressed", String(which === "right" ? k === "edit" : k === tab));
    }
    function closeSheets() {
      L.left.classList.remove("is-open"); L.right.classList.remove("is-open");
      scrim.hidden = true;
      for (const b of phoneBtns.values()) b.setAttribute("aria-pressed", "false");
    }

    /* ---------------- shortcuts overlay */
    const SHORTCUTS = [
      ["Space", "Play / pause"], ["J  K  L", "Reverse, pause, forward. Press J or L again for 2× and 4×; sound follows the speed like tape (higher when faster)"], ["K + J  or  K + L", "Hold K and tap J or L: one frame back / forward"], ["← →", "Previous / next frame"], ["⇧ ← →", "Back / forward one second"],
      ["↑ ↓", "Previous / next edit point"], ["Home  End", "Start / end"], ["S  or  ⌘ B", "Split at playhead"], ["Q  W", "Trim the clip's start / end to the playhead"], ["Delete", "Delete selected clips"], ["⇧ Delete", "Ripple delete (close the gap)"],
      ["⌘ C  ⌘ X  ⌘ V", "Copy, cut, paste clips (paste goes to the playhead)"], ["⌥ ⌘ V", "Paste attributes: colour, key, framing, fades, volume, text style"],
      ["⌥ ← →", "Nudge selected clips one frame (⇧ for 10). A main-track clip swaps with its neighbour"],
      ["⌘ D", "Duplicate"], ["⌘ A", "Select all"], ["⌘ Z", "Undo"], ["⇧ ⌘ Z  or  Ctrl Y", "Redo"], ["T", "Add text at playhead"], ["M", "Add marker"], ["I  O", "Loop range start / end"],
      ["Drag on empty tracks", "Box-select clips (⇧ adds)"], ["Drag a clip's top corner dot", "Fade in / out"], ["Drag a ◆ keyframe", "Move it (click: go there, ⌥ click: delete)"],
      ["F", "Full-screen preview"], ["+  −  or  ⌘ scroll", "Zoom the timeline"], ["\\  or  ⇧ Z", "Fit the whole timeline"], ["⌘ S", "Save now (in this browser)"], ["⌘ E", "Export"], ["Esc", "Deselect / close"], ["?", "This list"],
    ];
    const GESTURES = [
      ["Tap a clip", "Select it and open its settings"],
      ["Drag a clip", "Move it. Drag its edges to trim"],
      ["Drag on empty space", "Scroll the timeline"],
      ["Pinch", "Zoom the timeline"],
      ["Tap the ruler", "Move the playhead"],
      ["Long-press a clip", "Split, duplicate, mark or delete"],
      ["Drag the dot at a selected clip's top corner", "Fade in / out"],
      ["Drag a ◆ keyframe on a selected clip", "Move it; tap to go there"],
    ];
    const helpTitle = TOUCH ? "Touch gestures" : "Keyboard shortcuts";
    const kbdDlg = h("dialog", { class: "ed-video-dialog ed-video-kbd", "aria-label": helpTitle });
    kbdDlg.append(
      h("div", { class: "ed-video-dlg-head" }, h("h2", { text: helpTitle }), iconBtn("close", "Close", () => kbdDlg.close())),
      TOUCH ? h("dl", { class: "ed-video-kbdlist" }, ...GESTURES.flatMap(([k, v]) => [h("dt", { text: k }), h("dd", { text: v })]))
        : h("dl", { class: "ed-video-kbdlist" }, ...SHORTCUTS.flatMap(([k, v]) => [h("dt", {}, h("kbd", { text: k })), h("dd", { text: v })])),
      TOUCH ? null : h("p", { class: "ed-video-hint", text: "On Windows and Linux use Ctrl where this list shows ⌘. Reverse (J) plays a pre-rendered backwards mix of the next 20 seconds; if a clip is still being prepared it is silent until ready." }));
    app.root.append(kbdDlg);
    app.openShortcuts = () => { if (!kbdDlg.open) kbdDlg.showModal(); };

    /* ---------------- export dialog */
    const dlg = h("dialog", { class: "ed-video-dialog ed-video-export", "aria-label": "Export" });
    app.root.append(dlg);
    app.exporting = () => ex.busy;
    const ex = { format: "mp4", res: null, quality: "standard", range: "all", mp3rate: 192, gifW: 480, gifFps: 12, fps: null, aspect: "project", frame: "fit", busy: false, abort: null, caps: {}, preset: null, limitMB: 0, customMB: 50 };
    app.exportState = ex; // for the dev test scripts
    /** "Made for" presets: one click sets the format, shape, size and quality; max (seconds) warns about platform limits. */
    const EX_PRESETS = [
      { id: "youtube", name: "YouTube", aspect: "16:9", res: 1080, quality: "high" },
      { id: "vertical", name: "Shorts, Reels, TikTok", aspect: "9:16", res: 1080, quality: "high", max: 180, maxNote: "YouTube Shorts and Instagram Reels take up to 3 minutes. Export a shorter range, or use the YouTube preset." },
      { id: "feed", name: "Instagram feed", aspect: "4:5", res: 1080, quality: "high" },
      { id: "square", name: "Square", aspect: "1:1", res: 1080, quality: "standard" },
      { id: "x", name: "X (Twitter)", aspect: "16:9", res: 720, quality: "standard", max: 140, maxNote: "X takes videos up to 2 min 20 s on a free account." },
      { id: "small", name: "Small file", aspect: null, res: 720, quality: "low", limitMB: 25, sub: "under 25 MB, for email" },
    ];
    const LIMITS_MB = [[0, "No limit"], [10, "10 MB (Discord)"], [25, "25 MB (email)"], [100, "100 MB"], [-1, "Custom…"]];
    /** Video bits per second for an export: the quality's bits per pixel, or what fits the size limit. */
    const mbLabel = (bytes) => `${Math.round((bytes / 1048576) * 10) / 10} MB`;
    function bitrateFor(W, H, fps, dur) {
      const [bpp, abps] = QUAL[ex.quality];
      let vbps = Math.round(Math.max(3e5, Math.min(8e7, W * H * fps * bpp)));
      const mb = ex.limitMB === -1 ? ex.customMB : ex.limitMB;
      let capped = false;
      if (mb > 0 && dur > 0) {
        // 94 % of the limit for the picture and sound together leaves room for the container.
        const fit = Math.floor(((mb * 1048576 * 8 * 0.94) / dur) - abps);
        if (fit < vbps) { vbps = Math.max(5e4, fit); capped = true; }
      }
      return { vbps, abps, capped, limitBytes: mb > 0 ? mb * 1048576 : 0, tooLow: capped && vbps < W * H * fps * 0.012 };
    }
    /** Export settings: the project's, with the export dialog's aspect and frame rate. */
    const exSettings = () => {
      const s = app.project.settings;
      return { ...s, aspect: ex.aspect !== "project" && V.ASPECTS[ex.aspect] ? ex.aspect : s.aspect, fps: ex.fps || s.fps };
    };
    /** The project as exported: another aspect re-frames main-track clips that fit or fill the frame. */
    function exportProject() {
      const p = JSON.parse(JSON.stringify(app.project));
      const es = exSettings();
      if (es.aspect !== p.settings.aspect) for (const c of p.clips) if (c.track === "main" && (c.type === "video" || c.type === "image") && c.fit !== "custom") { c.fit = ex.frame === "fill" ? "fill" : "fit"; if (ex.frame === "blur") c.bgBlur = true; }
      p.settings = es;
      return p;
    }
    /** Download the caption track as SRT or WebVTT. */
    app.exportCaptions = (fmt) => {
      const cues = V.captionCues(app.project);
      if (!cues.length) { app.toast("There are no captions to export. Import an SRT or VTT file, or add captions in the Text panel."); return null; }
      const text = fmt === "vtt" ? V.toVtt(cues) : V.toSrt(cues);
      const blob = new Blob([text], { type: fmt === "vtt" ? "text/vtt" : "application/x-subrip" });
      const name = `${stemName()}.${fmt}`;
      app.lastExport = { blob, name, seconds: 0, duration: cues[cues.length - 1].b, format: fmt };
      app.ctx.download(blob, name, blob.type);
      return blob;
    };
    const QUAL = { low: [0.045, 96000, "Low"], standard: [0.08, 128000, "Standard"], high: [0.13, 160000, "High"], max: [0.2, 192000, "Max"] };
    async function probeCaps() {
      const s = app.project.settings;
      const caps = {};
      for (const f of ["mp4", "webm"]) {
        const { W, H } = V.dims(s, 1080);
        caps[f] = await V.pickCodecs(f, W, H, s.fps, 6e6, 128000).catch(() => null);
        const k = V.dims(s, 2160);
        caps[f + "4k"] = caps[f] ? Boolean(await V.pickCodecs(f, k.W, k.H, s.fps, 30e6, 128000).catch(() => null)) : false;
      }
      caps.mr = typeof MediaRecorder !== "undefined" && typeof HTMLCanvasElement.prototype.captureStream === "function";
      caps.mrMp4 = caps.mr && ["video/mp4;codecs=avc1,mp4a.40.2", "video/mp4"].find((t) => MediaRecorder.isTypeSupported(t));
      caps.mrWebm = caps.mr && ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"].find((t) => MediaRecorder.isTypeSupported(t));
      caps.mp3 = await app.engineHasMp3();
      if (!caps.mp3 && ex.format === "mp3") ex.format = "mp4";
      ex.caps = caps;
      return caps;
    }
    function rangeOf() {
      const d = app.duration();
      const lp = app.project.loop;
      if (ex.range === "loop" && lp) return [Math.max(0, lp.a), Math.min(d, lp.b)];
      return [0, d];
    }
    const codecName = (c) => !c ? "" : c.startsWith("avc1") ? "H.264" : c.startsWith("vp09") ? "VP9" : c.startsWith("av01") ? "AV1" : c === "vp8" ? "VP8" : c.startsWith("mp4a") ? "AAC" : c === "opus" ? "Opus" : c;
    function renderExport() {
      loadQueue();
      const s = exSettings();
      const res = ex.res || s.res;
      const { W, H } = V.dims(s, res);
      const cues = V.captionCues(app.project);
      const [a, b] = rangeOf();
      const dur = Math.max(0, b - a);
      const caps = ex.caps;
      const pick = caps[ex.format];
      const realtime = (ex.format === "mp4" || ex.format === "webm") && !pick;
      const mrType = ex.format === "mp4" ? caps.mrMp4 : caps.mrWebm;
      dlg.textContent = "";
      dlg.append(h("div", { class: "ed-video-dlg-head" }, h("h2", { text: "Export" }), iconBtn("close", "Close", () => { if (!ex.busy) dlg.close(); })));
      const body = h("div", { class: "ed-video-dlg-body" });
      dlg.append(body);
      const segEx = (label, opts, key, onPick) => {
        const wrap = h("div", { class: "sx-seg ed-video-seg", role: "group", "aria-label": label });
        for (const [v, text, dis] of opts) wrap.append(h("button", { type: "button", text, disabled: dis || null, "aria-pressed": String(ex[key] === v), onClick: () => { ex[key] = v; if (onPick) onPick(v); renderExport(); } }));
        return h("div", { class: "ed-video-field" }, h("div", { class: "ed-video-field-top" }, h("span", { class: "ed-video-label", text: label })), wrap);
      };
      {
        // Made for: one click sets shape, size and quality.
        const row = h("div", { class: "ed-video-expresets", role: "group", "aria-label": "Made for" });
        for (const pr of EX_PRESETS) {
          const asp = pr.aspect || app.project.settings.aspect;
          const d0 = V.dims({ ...app.project.settings, aspect: asp }, pr.res);
          row.append(h("button", { type: "button", class: "ed-video-expreset", "aria-pressed": String(ex.preset === pr.id), dataset: { preset: pr.id }, onClick: () => {
            ex.preset = pr.id; ex.format = "mp4"; ex.res = pr.res; ex.quality = pr.quality; ex.limitMB = pr.limitMB || 0;
            ex.aspect = pr.aspect && pr.aspect !== app.project.settings.aspect ? pr.aspect : "project";
            if (ex.aspect !== "project" && V.ASPECTS[ex.aspect][0] < V.ASPECTS[ex.aspect][1] !== V.ASPECTS[app.project.settings.aspect][0] < V.ASPECTS[app.project.settings.aspect][1]) ex.frame = "blur";
            renderExport();
          } }, h("b", { text: pr.name }), h("span", { text: pr.sub || `${asp} · ${d0.W}×${d0.H}` })));
        }
        body.append(h("div", { class: "ed-video-field" }, h("div", { class: "ed-video-field-top" }, h("span", { class: "ed-video-label", text: "Made for" })), row));
      }
      body.append(segEx("Format", [["mp4", "MP4"], ["webm", "WebM"], ["gif", "GIF"], ["png", "PNG frame"], ...(caps.mp3 ? [["mp3", "MP3 (sound only)"]] : []), ["srt", "Captions SRT", !cues.length], ["vtt", "Captions VTT", !cues.length]], "format"));
      if (ex.format !== "mp3" && ex.format !== "srt" && ex.format !== "vtt") {
        const asp = h("select", { class: "ed-video-select" });
        asp.append(h("option", { value: "project", text: `As the project (${app.project.settings.aspect})` }));
        for (const [k, label] of [["16:9", "16:9 landscape"], ["9:16", "9:16 vertical"], ["1:1", "1:1 square"], ["4:5", "4:5 portrait"]]) if (k !== app.project.settings.aspect) asp.append(h("option", { value: k, text: label }));
        asp.value = ex.aspect;
        asp.addEventListener("change", () => { ex.aspect = asp.value; ex.preset = null; renderExport(); });
        body.append(field("Aspect ratio", asp));
        if (ex.aspect !== "project") body.append(segEx("Frame the video", [["blur", "Blurred bars"], ["fit", "Fit (bars)"], ["fill", "Fill (crop)"]], "frame"));
      }
      if (!caps.mp3) body.append(h("p", { class: "ed-video-hint ed-video-mp3note", text: "MP3 (sound only) is not offered: the engine has no MP3 encoder yet." }));
      if (ex.format === "mp4" || ex.format === "webm") {
        const resSel = h("select", { class: "ed-video-select" });
        for (const r of V.RESOLUTIONS) {
          const dd = V.dims(s, r);
          const no4k = r === 2160 && pick && !caps[ex.format + "4k"];
          resSel.append(h("option", { value: String(r), text: `${r === 2160 ? "4K" : `${r}p`} · ${dd.W}×${dd.H}${no4k ? " (this browser cannot encode 4K)" : ""}`, disabled: no4k || null }));
        }
        resSel.value = String(res);
        resSel.addEventListener("change", () => { ex.res = Number(resSel.value); ex.preset = null; renderExport(); });
        body.append(field("Resolution", resSel));
        if (!ex.fps) ex.fps = app.project.settings.fps;
        body.append(segEx("Frame rate", [[24, "24"], [25, "25"], [30, "30"], [60, "60"]], "fps"));
        body.append(segEx("Quality", Object.entries(QUAL).map(([k, v]) => [k, v[2]]), "quality", () => { ex.preset = null; }));
        const lim = h("select", { class: "ed-video-select" });
        for (const [v, label] of LIMITS_MB) lim.append(h("option", { value: String(v), text: label }));
        lim.value = String(LIMITS_MB.some(([v]) => v === ex.limitMB) ? ex.limitMB : -1);
        lim.addEventListener("change", () => { ex.limitMB = Number(lim.value); renderExport(); });
        body.append(field("File size limit", lim));
        if (ex.limitMB === -1) {
          const mb = h("input", { type: "number", min: "1", max: "4000", step: "1", value: String(ex.customMB), class: "ed-video-num" });
          mb.addEventListener("change", () => { ex.customMB = Math.max(1, Math.min(4000, Number(mb.value) || 50)); renderExport(); });
          body.append(field("Limit in MB", mb));
        }
      } else if (ex.format === "mp3") {
        body.append(segEx("MP3 bitrate", [128, 192, 256, 320].map((k) => [k, `${k} kbps`]), "mp3rate"));
      } else if (ex.format === "gif") {
        const wSel = h("select", { class: "ed-video-select" });
        for (const w of [320, 480, 640, 800]) { const hh = Math.round((w * H) / W / 2) * 2; wSel.append(h("option", { value: String(w), text: `${w}×${hh}` })); }
        wSel.value = String(ex.gifW);
        wSel.addEventListener("change", () => { ex.gifW = Number(wSel.value); renderExport(); });
        body.append(field("Size", wSel), segEx("Frames per second", [[8, "8"], [12, "12"], [15, "15"], [20, "20"]], "gifFps"));
      }
      if (ex.format !== "png" && ex.format !== "srt" && ex.format !== "vtt") {
        const lp = app.project.loop;
        body.append(segEx("Range", [["all", "Whole video"], ["loop", lp ? `Loop range ${fmtTime(lp.a)}–${fmtTime(lp.b)}` : "Loop range (not set)", !lp]], "range"));
      }
      // Summary
      let summary = "", note = "", warn = "", disabled = false;
      if (ex.format === "srt" || ex.format === "vtt") {
        summary = `${cues.length} caption${cues.length === 1 ? "" : "s"} as ${ex.format === "vtt" ? "WebVTT" : "SubRip (SRT)"} · about ${fmtBytes(new Blob([ex.format === "vtt" ? V.toVtt(cues) : V.toSrt(cues)]).size)}`;
        note = app.project.captions && app.project.captions.burn === false ? "Captions are not burned into video exports (Text panel)." : "Video exports also show these captions in the picture. Turn that off in the Text panel.";
        if (!cues.length) disabled = true;
      } else if (ex.format === "png") {
        summary = `${W}×${H} PNG of the frame at ${fmtTime(app.t, s.fps)}`;
      } else if (ex.format === "mp3") {
        summary = `MP3 · ${ex.mp3rate} kbps · stereo 48 kHz · ${fmtDur(dur)} · about ${fmtBytes(Math.round((dur * ex.mp3rate * 1000) / 8))}`;
        note = "Sound only. The Rust engine encodes it in this tab; the first time loads the audio module (about 6 MB).";
        if (dur <= 0 || !app.project.clips.some((c) => (c.type === "audio" || c.type === "video") && !c.muted)) { disabled = true; note = "There is no sound in this project to export."; }
      } else if (ex.format === "gif") {
        const gh = Math.round((ex.gifW * H) / W / 2) * 2;
        summary = `${ex.gifW}×${gh} · ${ex.gifFps} fps · ${fmtDur(dur)} · ${Math.round(dur * ex.gifFps)} frames, no sound`;
        if (dur > 20) note = "GIFs this long get very large. Set a loop range (I and O) to export a short part.";
      } else {
        const fps = s.fps;
        const br = bitrateFor(W, H, fps, dur);
        const bytes = ((br.vbps + br.abps) * dur) / 8;
        if (pick) {
          summary = `${W}×${H} · ${fps} fps · ${codecName(pick.video.codec)}${pick.audio ? ` + ${codecName(pick.audio.codec)}` : ""} · ${fmtDur(dur)} · about ${fmtBytes(Math.round(bytes))}`;
          note = "Renders faster than real time on this device.";
        } else if (mrType) {
          summary = `${W}×${H} · ${fps} fps · ${fmtDur(dur)} · about ${fmtBytes(Math.round(bytes))}`;
          note = `This browser exports in real time: it plays the video once, about ${fmtTime(dur)}. Keep this tab in front.`;
        } else {
          summary = `This browser cannot make ${ex.format.toUpperCase()} files.`;
          note = ex.format === "mp4" && caps.webm ? "Choose WebM, or use a recent Chrome, Edge or Safari for MP4." : "Use a recent Chrome, Edge, Firefox or Safari.";
          disabled = true;
        }
        if (dur <= 0) disabled = true;
        if (br.limitBytes && !disabled) {
          note = `${br.capped ? `Quality is lowered to stay under ${mbLabel(br.limitBytes)}.` : `Fits ${mbLabel(br.limitBytes)} at this quality.`} ${note}`;
          if (br.tooLow) warn = `That is very little for ${fmtDur(dur)} at ${H}p: the picture will be blocky. Choose a lower resolution or a shorter range.`;
        }
        const pr = EX_PRESETS.find((x) => x.id === ex.preset);
        if (pr && pr.max && dur > pr.max + 0.01) warn = `This video is ${fmtTime(dur)} long. ${pr.maxNote}`;
      }
      const sumEl = h("div", { class: "ed-video-summary", "aria-live": "polite" }, h("b", { text: summary }), note ? h("span", { text: note }) : null, warn ? h("span", { class: "ed-video-warn", role: "note", text: warn }) : null);
      const status = h("div", { class: "ed-video-exstatus", role: "status", "aria-live": "polite" });
      const meter = h("div", { class: "ed-video-meter", hidden: true, role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-label": "Export progress" }, h("i"));
      const go = () => (disabled ? Promise.resolve(null) : runExport({ W, H, a, b, realtime, mrType, status, meter, goBtn, cancelBtn }));
      exportGo = go;
      const goBtn = h("button", { type: "button", class: "btn btn--primary", disabled: disabled || queue.running || null, onClick: () => go() }, icon("download", 16), h("span", { text: "Export" }));
      const cancelBtn = h("button", { type: "button", class: "btn btn--ghost", text: ex.busy ? "Cancel export" : "Cancel", onClick: () => { if (ex.busy && ex.abort) { if (queue.running) queue.stop = true; ex.abort.abort(); } else dlg.close(); } });
      // Queue: these settings as one more file, then every file in one go.
      const pr0 = EX_PRESETS.find((x) => x.id === ex.preset);
      const fmtName = { mp4: "MP4", webm: "WebM", gif: "GIF", png: "PNG frame", mp3: "MP3", srt: "SRT", vtt: "VTT" }[ex.format] || ex.format;
      const dimsText = ex.format === "gif" ? `${ex.gifW}×${Math.round((ex.gifW * H) / W / 2) * 2}` : ["mp3", "srt", "vtt"].includes(ex.format) ? "" : `${W}×${H}`;
      const addBtn = h("button", { type: "button", class: "btn btn--ghost ed-video-queueadd", disabled: disabled || queue.running || queue.jobs.length >= 12 || null, title: "Keep these settings in the queue and choose more; then export them all in one go", onClick: () => {
        const opts = {};
        for (const k of JOB_KEYS) opts[k] = ex[k];
        // Videos are told apart by preset or shape and size; other formats by their extension (numbered if repeated).
        let tag = ex.format === "png" ? "frame" : !["mp4", "webm"].includes(ex.format) ? "" : pr0 ? pr0.id : `${s.aspect.replace(":", "x")}-${Math.min(W, H)}p`;
        const base = tag;
        for (let i = 2; queue.jobs.some((j) => j.tag === tag && j.opts.format === ex.format); i++) tag = base ? `${base}-${i}` : String(i);
        queue.jobs.push({ opts, tag, label: [pr0 ? pr0.name : null, fmtName, dimsText, ex.aspect !== "project" ? s.aspect : null].filter(Boolean).join(" · "), state: "waiting", result: null });
        storeQueue();
        renderExport();
      } }, icon("plus", 16), h("span", { text: "Add to queue" }));
      let qEl = null;
      if (queue.jobs.length) {
        const STATE = { waiting: "", running: "exporting…", done: "", failed: "failed", cancelled: "cancelled", skipped: "not exported" };
        qEl = h("div", { class: "ed-video-queue", role: "group", "aria-label": "Export queue" },
          h("div", { class: "ed-video-queue-head" }, h("b", { text: `Queue · ${queue.jobs.length} file${queue.jobs.length === 1 ? "" : "s"}` }),
            queue.running ? null : h("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Clear", onClick: () => { queue.jobs = []; storeQueue(); renderExport(); } })),
          h("ol", {}, ...queue.jobs.map((j, i) => h("li", { class: `is-${j.state}`, dataset: { state: j.state } },
            h("span", { class: "ed-video-queue-name", text: j.label }),
            h("span", { class: "ed-video-queue-state", text: j.result ? `${j.result.name} · ${fmtBytes(j.result.size)}` : STATE[j.state] }),
            queue.running ? null : iconBtn("close", `Remove ${j.label} from the queue`, () => { queue.jobs.splice(i, 1); storeQueue(); renderExport(); }, { size: 14, class: "ed-video-ib--xs" })))),
        );
      }
      const allBtn = queue.jobs.length ? h("button", { type: "button", class: "btn btn--primary ed-video-queuego", disabled: queue.running || ex.busy || null, onClick: () => app.exportQueue.run() }, icon("download", 16), h("span", { text: `Export all ${queue.jobs.length}` })) : null;
      dlg.append(h("div", { class: "ed-video-dlg-foot" }, sumEl, meter, status, qEl,
        h("div", { class: "ed-video-btnrow ed-video-dlg-btns" }, cancelBtn, addBtn, goBtn, allBtn)));
      if (allBtn) goBtn.className = "btn btn--ghost";
    }
    /* ---------------- export queue */
    const JOB_KEYS = ["format", "res", "quality", "range", "mp3rate", "gifW", "gifFps", "fps", "aspect", "frame", "preset", "limitMB", "customMB"];
    const queue = { jobs: [], running: false, stop: false };
    // The queue is kept in the project (autosave and project files), without the results of a run.
    let qSrc;
    function loadQueue() {
      if (queue.running || app.project.exportQueue === qSrc) return;
      qSrc = app.project.exportQueue;
      queue.jobs = (Array.isArray(qSrc) ? qSrc : []).map((j) => ({ opts: { ...j.opts }, tag: j.tag || "", label: j.label || "", state: "waiting", result: null }));
    }
    function storeQueue() {
      if (queue.jobs.length) app.project.exportQueue = queue.jobs.map((j) => ({ opts: { ...j.opts }, tag: j.tag, label: j.label }));
      else delete app.project.exportQueue;
      qSrc = app.project.exportQueue;
      app.saveSoon();
    }
    app.exportQueue = {
      get jobs() { loadQueue(); return queue.jobs; },
      /** Add the dialog's current settings (or these) as a job. */
      add(job) { if (job) Object.assign(ex, job); renderExport(); const b = dlg.querySelector(".ed-video-queueadd"); if (b && !b.disabled) b.click(); return queue.jobs.length; },
      clear() { if (!queue.running) { queue.jobs = []; storeQueue(); renderExport(); } },
      /** Export every job in turn; resolves to the files (null for one that failed or was cancelled). */
      async run() {
        loadQueue();
        if (queue.running || ex.busy || !queue.jobs.length) return [];
        queue.running = true; queue.stop = false;
        for (const j of queue.jobs) { j.state = "waiting"; j.result = null; }
        const out = [];
        for (const j of queue.jobs) {
          if (queue.stop) { j.state = "skipped"; out.push(null); continue; }
          j.state = "running";
          Object.assign(ex, j.opts, { nameTag: j.tag || null });
          renderExport();
          const blob = exportGo ? await exportGo() : null;
          j.state = blob ? "done" : queue.stop ? "cancelled" : "failed";
          j.result = blob ? { name: app.lastExport.name, size: blob.size, blob } : null;
          out.push(blob);
        }
        queue.running = false; ex.nameTag = null;
        renderExport();
        const ok = out.filter(Boolean).length;
        app.toast(ok === out.length ? `All ${ok} exports are done.` : `${ok} of ${out.length} exports done.`);
        return out;
      },
    };
    /** 16-bit PCM WAV of a rendered AudioBuffer (the engine's MP3 encoder reads WAV). */
    function wavOf(buf) {
      const ch = Math.min(2, buf.numberOfChannels), n = buf.length;
      const out = new ArrayBuffer(44 + n * ch * 2), v = new DataView(out);
      const str = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
      str(0, "RIFF"); v.setUint32(4, 36 + n * ch * 2, true); str(8, "WAVE"); str(12, "fmt ");
      v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true); v.setUint32(24, buf.sampleRate, true);
      v.setUint32(28, buf.sampleRate * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * ch * 2, true);
      const d = []; for (let k = 0; k < ch; k++) d.push(buf.getChannelData(k));
      let o = 44;
      for (let i = 0; i < n; i++) for (let k = 0; k < ch; k++) { const x = Math.max(-1, Math.min(1, d[k][i])); v.setInt16(o, x < 0 ? x * 32768 : x * 32767, true); o += 2; }
      return out;
    }
    function stemName() {
      const n = (app.project.name && app.project.name !== "Untitled project") ? app.project.name : (app.project.media[0] ? app.project.media[0].name.replace(/\.[^.]+$/, "") : "video");
      return (n.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "video") + "-edit";
    }
    function env(signal) {
      return {
        project: exportProject(),
        media: (id) => app.rtOf(id),
        audioOf: (id) => app.rtOf(id)?.audio,
        bufferFor: (c) => app.player.exportBuffer(c),
        prepareAudio: (a, b) => app.player.prepareAudio(a, b),
        signal,
      };
    }
    let exportGo = null;
    /** Export with these dialog settings ({ format, res, quality, aspect, frame, … }); resolves to the file, or null. */
    app.exportWith = async (job = {}) => {
      if (ex.busy) return null;
      if (!dlg.open) await app.openExport();
      Object.assign(ex, job);
      renderExport();
      return exportGo ? exportGo() : null;
    };
    async function runExport({ W, H, a, b, realtime, mrType, status, meter, goBtn, cancelBtn }) {
      if (ex.busy) return null;
      ex.busy = true;
      ex.abort = new AbortController();
      if (app.playing) app.player.pause();
      goBtn.disabled = true;
      cancelBtn.textContent = "Cancel export";
      meter.hidden = false;
      const bar = meter.firstChild;
      const setP = (x) => { bar.style.width = `${Math.round(x * 1000) / 10}%`; meter.setAttribute("aria-valuenow", String(Math.round(x * 100))); };
      setP(0);
      const s = exSettings();
      const started = performance.now();
      const dur = b - a;
      try {
        let blob, name, extra = "";
        const fmt = ex.format;
        if (fmt === "srt" || fmt === "vtt") {
          const cues = V.captionCues(app.project);
          blob = new Blob([fmt === "vtt" ? V.toVtt(cues) : V.toSrt(cues)], { type: fmt === "vtt" ? "text/vtt" : "application/x-subrip" });
          name = `${stemName()}.${fmt}`;
          extra = `${cues.length} captions`;
        } else if (fmt === "png") {
          status.textContent = "Rendering the frame…";
          blob = await V.exportFrame(env(ex.abort.signal), app.t, W, H);
          name = `${stemName()}-${fmtTime(app.t).replace(":", "m")}s.png`;
        } else if (fmt === "mp3") {
          const sig = ex.abort.signal;
          status.textContent = "Mixing the sound…";
          const mix = await V.renderMix(env(sig), a, b, 48000);
          if (sig.aborted) throw Object.assign(new Error("Export cancelled."), { code: "E-CANCELLED" });
          setP(0.4);
          status.textContent = "Loading the engine to encode MP3…";
          const wav = wavOf(mix);
          const out = await app.engineRun({ pipeline: { steps: [{ tool: "audio.encode.mp3", opts: { bitrate: ex.mp3rate } }] } }, "mix.wav", wav, {
            inFmt: "wav", outFmt: "mp3", tools: ["audio.encode.mp3"],
            onHandle: (hnd) => { sig.addEventListener("abort", () => { try { hnd.cancel(); } catch { /* done */ } }, { once: true }); },
            onEvent: (ev) => { if (ev && ev.event === "progress" && Number(ev.total)) { setP(0.5 + 0.48 * (Number(ev.done) / Number(ev.total))); status.textContent = "Encoding MP3…"; } else if (ev && ev.event === "started") status.textContent = "Encoding MP3…"; },
          });
          blob = new Blob([out.data], { type: "audio/mpeg" });
          name = `${stemName()}.mp3`;
          extra = `${ex.mp3rate} kbps`;
        } else if (fmt === "gif") {
          const gw = ex.gifW, gh = Math.round((ex.gifW * H) / W / 2) * 2;
          blob = await V.exportGif(env(ex.abort.signal), { W: gw, H: gh, fps: ex.gifFps, a, b, onProgress: (pr) => {
            if (pr.phase === "gif") { status.textContent = "Building the GIF…"; setP(0.97); return; }
            setP((pr.done / pr.total) * 0.95);
            status.textContent = `Rendering frame ${pr.done} of ${pr.total}`;
          } });
          name = `${stemName()}.gif`;
        } else if (!realtime) {
          const { abps, limitBytes } = bitrateFor(W, H, s.fps, dur);
          let { vbps } = bitrateFor(W, H, s.fps, dur);
          let r = null, again = "", w = W, hh = H, passes = 0;
          // With a size limit, an encoder that overshoots gets another pass at a bitrate scaled down by how much it
          // went over. Encoders have a quality floor, though: when lowering the bitrate stops helping, the next
          // smaller resolution is used, so the file ends up under the limit.
          for (;;) {
            const p0 = passes;
            r = await V.exportWebCodecs(env(ex.abort.signal), { format: fmt, W: w, H: hh, fps: s.fps, vbps, abps, a, b, constant: Boolean(limitBytes), onProgress: (pr) => {
              if (pr.phase === "audio") { status.textContent = "Mixing the sound…"; return; }
              const el = pr.elapsed || (performance.now() - started) / 1000;
              const left = pr.done > 5 ? (el / pr.done) * (pr.total - pr.done) : null;
              setP(pr.done / pr.total);
              status.textContent = `${again}Rendering frame ${pr.done} of ${pr.total}${left !== null && !p0 ? ` · ${Math.ceil(left)} s left` : ""}`;
            } });
            if (!limitBytes || r.blob.size <= limitBytes || passes >= 4) break;
            passes++;
            const audioBytes = (abps * dur) / 8;
            const want = limitBytes * 0.95 - audioBytes, got = Math.max(1, r.blob.size - audioBytes);
            const short = Math.min(w, hh), lower = [...V.RESOLUTIONS].reverse().find((x) => x < short - 1);
            // Far over (the encoder ignored the bitrate), or this is already a second try: go down a resolution.
            if ((got > want * 1.15 || passes >= 2) && lower) {
              w = Math.max(2, Math.round((w * lower) / short / 2) * 2); hh = Math.max(2, Math.round((hh * lower) / short / 2) * 2);
              vbps = Math.max(5e4, Math.floor(((want * 8) / dur) * 0.97));
              again = `${fmtBytes(r.blob.size)} is over the limit: trying ${lower}p. `;
            } else {
              vbps = Math.max(5e4, Math.floor(vbps * Math.max(0.2, want / got)));
              again = `${fmtBytes(r.blob.size)} is over the limit: encoding again at a lower quality. `;
            }
          }
          if (w !== W) extra = `${w}×${hh} to fit the size limit`;
          if (limitBytes && r.blob.size > limitBytes) app.toast(`The file is ${fmtBytes(r.blob.size)}, over the ${fmtBytes(limitBytes)} limit: this browser’s encoder would not go lower. Try a lower resolution.`, "warn");
          blob = r.blob;
          extra = `${codecName(r.codecs.video)}${r.codecs.audio ? ` + ${codecName(r.codecs.audio)}` : ""}${extra ? ` · ${extra}` : ""}`;
          name = `${stemName()}.${fmt}`;
        } else {
          const { vbps, abps } = bitrateFor(W, H, s.fps, dur);
          blob = await exportRealtime({ W, H, a, b, fps: s.fps, vbps, abps, mime: mrType, proj: exportProject(), signal: ex.abort.signal, onProgress: (x) => { setP(x); status.textContent = `Recording in real time · ${Math.ceil((1 - x) * dur)} s left`; } });
          name = `${stemName()}.${/mp4/.test(mrType) ? "mp4" : "webm"}`;
          extra = "real-time recording";
        }
        // A queued job adds its preset or shape to the name, so the files do not overwrite each other.
        if (ex.nameTag) name = name.replace(/(\.[a-z0-9]+)$/i, `-${String(ex.nameTag).replace(/[^\w-]+/g, "")}$1`);
        const secsTaken = (performance.now() - started) / 1000;
        setP(1);
        app.lastExport = { blob, name, seconds: secsTaken, duration: dur, format: fmt };
        status.textContent = "";
        status.append(h("b", { text: `${name} · ${fmtBytes(blob.size)}` }), h("span", { text: ` Done in ${secsTaken.toFixed(1)} s${dur > 0 && !["png", "srt", "vtt"].includes(fmt) ? ` (${(secsTaken / dur).toFixed(2)} s per second of video)` : ""}${extra ? ` · ${extra}` : ""}.` }));
        app.ctx.download(blob, name, blob.type);
        goBtn.disabled = false;
        goBtn.replaceChildren(icon("download", 16), h("span", { text: "Download again" }));
        goBtn.onclick = (e) => { e.stopImmediatePropagation(); app.ctx.download(blob, name, blob.type); };
        return blob;
      } catch (e) {
        meter.hidden = true;
        const cancelled = (e && (e.code === "E-CANCELLED" || e.name === "AbortError")) || Boolean(ex.abort && ex.abort.signal.aborted);
        status.textContent = "";
        if (cancelled) status.append(h("span", { text: "Cancelled. Nothing was saved." }));
        else {
          console.error(e);
          status.append(h("span", { class: "ed-video-err", text: `Export failed: ${(e && e.message) || e}. Try a lower resolution, or WebM.` }), h("code", { class: "ed-video-code", text: (e && e.code) || "E-VIDEO-EXPORT" }));
        }
        goBtn.disabled = false;
        return null;
      } finally {
        ex.busy = false; ex.abort = null;
        cancelBtn.textContent = "Close";
      }
    }
    /** Real-time fallback: record the live player with MediaRecorder. */
    function exportRealtime({ W, H, a, b, fps, vbps, abps, mime, proj, signal, onProgress }) {
      return new Promise((resolve, reject) => {
        const ac = app.audioCtx();
        const dest = ac.createMediaStreamDestination();
        app.master.disconnect();
        app.master.connect(dest);
        const cv = document.createElement("canvas");
        cv.width = W; cv.height = H;
        const g = cv.getContext("2d", { alpha: false });
        const stream = cv.captureStream(fps);
        for (const t of dest.stream.getAudioTracks()) stream.addTrack(t);
        const chunks = [];
        let rec;
        try { rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: vbps, audioBitsPerSecond: abps }); }
        catch (e) { app.master.disconnect(); app.master.connect(ac.destination); reject(e); return; }
        rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
        const { W: PW, H: PH } = V.dims(proj.settings);
        let raf = 0, done = false;
        const loopWas = app.project.loop ? { ...app.project.loop } : null;
        if (app.project.loop) app.project.loop.on = false;
        const finish = (err) => {
          if (done) return;
          done = true;
          cancelAnimationFrame(raf);
          app.player.pause();
          if (loopWas) app.project.loop = loopWas;
          rec.onstop = () => {
            app.master.disconnect(); app.master.connect(ac.destination);
            for (const t of stream.getTracks()) t.stop();
            if (err) { reject(err); return; }
            const blob = new Blob(chunks, { type: mime.split(";")[0] });
            if (/webm/.test(mime)) V.fixWebmDuration(blob, (b - a) * 1000).then(resolve, () => resolve(blob));
            else resolve(blob);
          };
          try { rec.stop(); } catch { rec.onstop(); }
        };
        signal.addEventListener("abort", () => finish(Object.assign(new Error("Export cancelled."), { code: "E-CANCELLED" })));
        const draw = () => {
          if (done) return;
          g.setTransform(W / PW, 0, 0, H / PH, 0, 0);
          V.renderFrame(g, proj, app.t, PW, PH, (c) => app.player.frameSource(c), { export: true });
          onProgress(Math.min(1, (app.t - a) / Math.max(1e-3, b - a)));
          if (app.t >= b - 0.5 / fps || !app.playing) { finish(null); return; }
          raf = requestAnimationFrame(draw);
        };
        app.seek(a);
        // Speed changes are prepared first, then the video elements get a moment to reach the first frame.
        app.player.prepareAudio(a, b).catch(() => {}).then(() => setTimeout(() => { if (done) return; rec.start(250); app.player.play(1); raf = requestAnimationFrame(draw); }, 400));
      });
    }
    app.openExport = async () => {
      if (app.duration() <= 0) { app.toast("Add a clip to the timeline first."); return; }
      if (app.playing) app.player.pause();
      // A chosen preset keeps its resolution; otherwise the project's is the starting point.
      const pr = ex.preset && EX_PRESETS.find((x) => x.id === ex.preset);
      ex.res = pr ? pr.res : null; ex.fps = null;
      if (!app.project.loop && ex.range === "loop") ex.range = "all";
      if ((ex.format === "srt" || ex.format === "vtt") && !V.captionCues(app.project).length) ex.format = "mp4";
      dlg.textContent = "";
      dlg.append(h("p", { class: "ed-video-hint", text: "Checking what this browser can encode…" }));
      if (!dlg.open) dlg.showModal();
      await probeCaps();
      renderExport();
    };
    dlg.addEventListener("cancel", (e) => { if (ex.busy) e.preventDefault(); });

    /* ---------------- wiring */
    app.on("select", () => { renderInspector(); if (tab === "trans") renderLeft(); });
    app.on("change", (o) => {
      if (o && o.fromInspector) return;
      if (o && o.live && !o.media) return;
      renderInspector();
      if (!(o && o.media) || tab === "media") renderLeft();
    });
    let mediaRaf = 0;
    app.on("media", () => { cancelAnimationFrame(mediaRaf); mediaRaf = requestAnimationFrame(() => { if (tab === "media") renderLeft(); if (app.sel.size === 1) renderInspector(); }); });
    app.on("time", () => { if (!app.playing) onTime(); });
    app.on("proxystore", () => { if (tab === "project") renderLeft(); });
    app.on("picking", (id) => {
      for (const b of app.root.querySelectorAll(".ed-video-pickbtn")) { const on = id != null && b.dataset.clip === id; b.setAttribute("aria-pressed", String(on)); b.textContent = on ? "Click the preview…" : "Pick from the picture"; }
    });
    app.on("recording", () => { app.root.classList.toggle("is-recording", Boolean(app.recording)); if (tab === "audio") renderLeft(); });
    app.on("focus", (what) => { if (what === "transition") { focusTransition = true; renderInspector(); if (isPhone()) openSheet("right"); } });
    renderLeft();
    renderInspector();
    return { showTab, renderInspector, closeSheets };
  };
})();
