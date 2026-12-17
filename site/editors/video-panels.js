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
  ];
  const TRANSITIONS = [["crossfade", "Crossfade"], ["black", "Fade through black"], ["white", "Fade through white"], ["slide", "Slide"], ["wipe", "Wipe"], ["zoom", "Zoom"]];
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
    function slider(label, { min, max, step, get, set, fmt }) {
      const out = h("output", { class: "ed-video-out" });
      const input = h("input", { type: "range", min: String(min), max: String(max), step: String(step || "any") });
      const sync = () => { const v = get(); if (v === undefined || v === null) return; input.value = String(v); out.textContent = fmt ? fmt(v) : String(v); };
      sync();
      input.addEventListener("input", () => { const v = Number(input.value); out.textContent = fmt ? fmt(v) : String(v); app.live((p) => set(p, v), { fromInspector: true }); });
      input.addEventListener("change", () => app.commit({ fromInspector: true }));
      input.addEventListener("dblclick", () => { if (input.dataset.def !== undefined) { app.edit((p) => set(p, Number(input.dataset.def)), { fromInspector: true }); sync(); } });
      const f = field(label, input, out);
      f.sync = sync;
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
    function check(label, get, set) {
      const input = h("input", { type: "checkbox" });
      input.checked = Boolean(get());
      input.addEventListener("change", () => app.edit((p) => set(p, input.checked), { fromInspector: true }));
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
    function section(title, open, ...kids) {
      const d = h("details", { class: "ed-video-sec", open: open || null }, h("summary", { text: title }), h("div", { class: "ed-video-sec-body" }, ...kids));
      return d;
    }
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
          : [m.kind === "image" ? `${m.width}×${m.height}` : fmtTime(m.duration), m.kind === "video" ? `${m.width}×${m.height}` : null, m.kind === "video" && m.hasAudio === false ? "no audio" : null, fmtBytes(m.size || 0)].filter(Boolean).join(" · ");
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
        const t = { ...V.TEXT_DEFAULTS, ...pr.t };
        grid.append(h("button", { type: "button", class: "ed-video-preset", onClick: () => { app.addText(pr.t); if (isPhone()) openSheet("right"); } },
          h("span", { class: "ed-video-preset-sample", style: { fontFamily: V.FONTS[t.font], fontWeight: String(t.weight), fontStyle: t.italic ? "italic" : "normal", color: t.color, background: t.bg ? t.bgColor : "transparent", WebkitTextStroke: t.outline ? `1px ${t.outlineColor}` : "" }, text: pr.name === "Big bold" ? "BIG" : "Aa" }),
          h("span", { text: pr.name })));
      }
      leftBody.append(grid);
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
        grid.append(h("button", { type: "button", class: "ed-video-transbtn", disabled: !target || null, "aria-pressed": String(cur === type), onClick: () => {
          const tg = cutTarget();
          if (!tg) return;
          app.edit((p) => { const c = p.clips.find((x) => x.id === tg.id); c.trans = type === "none" ? null : { type, dur: transDur }; });
          renderLeft();
        } }, transIcon(type), h("span", { text: name })));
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
    function transIcon(type) {
      const c = h("span", { class: `ed-video-transic ed-video-transic--${type}`, "aria-hidden": "true" }, h("i"), h("i"));
      return c;
    }
    function clipLabel(c) {
      if (c.type === "text") return (c.text.content || "Text").split("\n")[0];
      const m = app.media(c.media);
      return m ? m.name : "clip";
    }

    /* ---------------- audio */
    function renderAudioTab() {
      leftBody.append(
        h("button", { type: "button", class: "btn btn--primary btn--sm ed-video-wide", onClick: async () => {
          app.pickFiles("audio/*,.mp3,.wav,.m4a,.flac,.ogg,.opus");
        } }, icon("audio", 15), h("span", { text: "Add music" })),
        h("p", { class: "ed-video-hint", text: "Imported music lands in the media bin; with an empty timeline it goes straight onto an audio track. Drag it from the bin to place it." }),
        check("Lower the music while clips with sound play (ducking)", () => app.project.duck.on, (p, v) => { p.duck.on = v; }),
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
      );
      const mk = app.project.markers;
      const ml = h("ul", { class: "ed-video-markers" });
      if (!mk.length) ml.append(h("li", { class: "ed-video-hint", text: TOUCH ? "No markers. Tap the bookmark button above the timeline to add one at the playhead." : "No markers. Press M to add one at the playhead." }));
      for (const m of mk) {
        const label = h("input", { type: "text", value: m.label, "aria-label": "Marker name" });
        label.addEventListener("change", () => app.edit((p) => { const x = p.markers.find((y) => y.id === m.id); if (x) x.label = label.value; }));
        ml.append(h("li", {}, h("button", { type: "button", class: "btn btn--ghost btn--sm", text: fmtTime(m.t, s.fps), onClick: () => app.seek(m.t) }), label,
          iconBtn("trash", "Delete marker", () => { app.edit((p) => { p.markers = p.markers.filter((x) => x.id !== m.id); }); renderLeft(); }, { size: 15 })));
      }
      leftBody.append(h("h3", { class: "ed-video-subhead", text: "Markers" }), ml);
      const lp = app.project.loop;
      leftBody.append(h("h3", { class: "ed-video-subhead", text: "Loop range" }),
        h("p", { class: "ed-video-hint", text: lp ? `${fmtTime(lp.a, s.fps)} to ${fmtTime(lp.b, s.fps)}${lp.on ? "" : " (off)"}` : (TOUCH ? "Not set. Move the playhead, then use the buttons below to set its start and end." : "Not set. Press I and O at the playhead to set its start and end.") }),
        h("div", { class: "ed-video-btnrow" },
          h("button", { type: "button", class: "btn btn--ghost btn--sm", text: TOUCH ? "Set start" : "Set start (I)", onClick: () => { app.setLoop("in"); renderLeft(); } }),
          h("button", { type: "button", class: "btn btn--ghost btn--sm", text: TOUCH ? "Set end" : "Set end (O)", onClick: () => { app.setLoop("out"); renderLeft(); } }),
          lp ? h("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Clear", onClick: () => { app.setLoop("clear"); renderLeft(); } }) : null),
        h("h3", { class: "ed-video-subhead", text: "Project" }),
        h("button", { type: "button", class: "btn btn--ghost btn--sm ed-video-wide", onClick: () => app.newProject() }, icon("file", 15), h("span", { text: "New project" })),
        h("p", { class: "ed-video-hint", text: "Your project and its files are saved in this browser as you work." }));
    }

    /* ---------------- inspector */
    const rightHead = h("div", { class: "ed-video-panel-head" });
    const rightBody = h("div", { class: "ed-video-panel-body" });
    L.right.append(rightHead, rightBody);
    let focusTransition = false;
    function renderInspector() {
      const sel = app.selected();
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
        const all = sel.filter((c) => c.type === "video" || c.type === "audio");
        if (all.length) rightBody.append(slider("Volume (all)", { min: 0, max: 2, step: 0.05, get: () => all[0].volume, set: (p, v) => { for (const c of p.clips) if (app.sel.has(c.id) && (c.type === "video" || c.type === "audio")) c.volume = v; }, fmt: pct }));
        return;
      }
      const id = sel[0].id;
      const C = (p) => p.clips.find((x) => x.id === id) || {};
      const c = sel[0];
      const m = c.media ? app.media(c.media) : null;
      const d = V.clipDur(c);
      rightBody.append(h("p", { class: "ed-video-insp-meta", text: `${m ? m.name + " · " : ""}${fmtDur(d)} · starts ${fmtTime(c.start, app.project.settings.fps)}` }));

      // Timing
      const timing = [];
      if (c.type === "image" || c.type === "text") {
        const dIn = h("input", { type: "number", min: "0.1", max: "3600", step: "0.1", value: String(Math.round(d * 100) / 100) });
        dIn.addEventListener("change", () => { const v = Math.max(0.1, Number(dIn.value) || d); app.edit((p) => { const x = C(p); x.in = 0; x.out = v; }); });
        timing.push(field("Duration (seconds)", dIn));
      }
      if (c.track !== "main") {
        const sIn = h("input", { type: "number", min: "0", step: "0.01", value: String(Math.round(c.start * 100) / 100) });
        sIn.addEventListener("change", () => app.edit((p) => { C(p).start = Math.max(0, Number(sIn.value) || 0); }));
        timing.push(field("Start (seconds)", sIn));
      }
      if (c.type === "video" || c.type === "audio") {
        timing.push(slider("Speed", { min: 0.25, max: 4, step: 0.05, get: () => C(app.project).speed, set: (p, v) => { C(p).speed = v; }, fmt: (v) => `${Math.round(v * 100) / 100}×` }),
          h("div", { class: "sx-seg ed-video-seg ed-video-speedpresets", role: "group", "aria-label": "Speed presets" },
            ...[0.5, 1, 1.5, 2].map((v) => h("button", { type: "button", "aria-pressed": String(c.speed === v), text: `${v}×`, onClick: () => app.edit((p) => { C(p).speed = v; }) }))),
          c.type === "audio" || (m && m.hasAudio) ? check("Keep pitch", () => C(app.project).keepPitch !== false, (p, v) => { C(p).keepPitch = v; }) : null,
          c.speed !== 1 && (c.type === "audio" || (m && m.hasAudio)) ? h("p", { class: "ed-video-hint", text: c.keepPitch === false ? "Off: sound plays faster or slower and changes pitch, like tape." : "On: sound keeps its pitch at any speed." }) : null);
      }
      if (timing.length) rightBody.append(section("Timing", true, ...timing));

      if (c.type === "text") rightBody.append(...textControls(C, c));

      // Frame
      if (c.type === "video" || c.type === "image") {
        const custom = c.fit === "custom";
        rightBody.append(section("Position and size", true,
          seg("Fit", [["fit", "Fit"], ["fill", "Fill"], ["custom", "Custom"]], () => c.fit, (p, v) => { const x = C(p); x.fit = v; if (v === "custom" && !x.scale) x.scale = 1; }, { rebuild: true }),
          custom ? slider("Scale", { min: 0.05, max: 4, step: 0.01, get: () => C(app.project).scale, set: (p, v) => { C(p).scale = v; }, fmt: pct }) : null,
          slider("Horizontal position", { min: -1, max: 1, step: 0.005, get: () => C(app.project).x, set: (p, v) => { C(p).x = v; }, fmt: pct }),
          slider("Vertical position", { min: -1, max: 1, step: 0.005, get: () => C(app.project).y, set: (p, v) => { C(p).y = v; }, fmt: pct }),
          slider("Rotation", { min: -180, max: 180, step: 1, get: () => C(app.project).rotate, set: (p, v) => { C(p).rotate = v; }, fmt: (v) => `${v}°` }),
          h("div", { class: "ed-video-btnrow" },
            iconBtn("rotl", "Rotate left 90°", () => app.edit((p) => { const x = C(p); x.rotate = ((((x.rotate || 0) - 90 + 180) % 360) + 360) % 360 - 180; })),
            iconBtn("rotr", "Rotate right 90°", () => app.edit((p) => { const x = C(p); x.rotate = ((((x.rotate || 0) + 90 + 180) % 360) + 360) % 360 - 180; })),
            iconBtn("fliph", "Flip horizontally", () => app.edit((p) => { C(p).flipH = !C(p).flipH; }), { attrs: { "aria-pressed": String(c.flipH) } }),
            iconBtn("flipv", "Flip vertically", () => app.edit((p) => { C(p).flipV = !C(p).flipV; }), { attrs: { "aria-pressed": String(c.flipV) } }),
            h("button", { type: "button", class: "btn btn--ghost btn--sm", text: "Reset", onClick: () => app.edit((p) => { Object.assign(C(p), { x: 0, y: 0, scale: 1, rotate: 0, flipH: false, flipV: false, crop: { l: 0, t: 0, r: 0, b: 0 }, fit: C(p).track === "main" ? "fit" : "custom" }); }) })),
          h("h3", { class: "ed-video-subhead", text: "Crop" }),
          ...["l", "t", "r", "b"].map((k) => slider({ l: "Left", t: "Top", r: "Right", b: "Bottom" }[k], { min: 0, max: 0.45, step: 0.005, get: () => C(app.project).crop[k], set: (p, v) => { C(p).crop[k] = v; }, fmt: pct })),
        ));
        rightBody.append(section("Look", false,
          slider("Brightness", { min: 0, max: 2, step: 0.01, get: () => C(app.project).brightness, set: (p, v) => { C(p).brightness = v; }, fmt: pct }),
          slider("Contrast", { min: 0, max: 2, step: 0.01, get: () => C(app.project).contrast, set: (p, v) => { C(p).contrast = v; }, fmt: pct }),
          slider("Saturation", { min: 0, max: 2, step: 0.01, get: () => C(app.project).saturation, set: (p, v) => { C(p).saturation = v; }, fmt: pct }),
          slider("Opacity", { min: 0, max: 1, step: 0.01, get: () => C(app.project).opacity, set: (p, v) => { C(p).opacity = v; }, fmt: pct }),
          slider("Fade in", { min: 0, max: Math.min(5, d), step: 0.1, get: () => C(app.project).vfadeIn, set: (p, v) => { C(p).vfadeIn = v; }, fmt: secs }),
          slider("Fade out", { min: 0, max: Math.min(5, d), step: 0.1, get: () => C(app.project).vfadeOut, set: (p, v) => { C(p).vfadeOut = v; }, fmt: secs }),
        ));
      }
      if (c.type === "text") {
        rightBody.append(section("Fade", false,
          slider("Opacity", { min: 0, max: 1, step: 0.01, get: () => C(app.project).opacity, set: (p, v) => { C(p).opacity = v; }, fmt: pct }),
          slider("Fade in", { min: 0, max: Math.min(5, d), step: 0.1, get: () => C(app.project).vfadeIn, set: (p, v) => { C(p).vfadeIn = v; }, fmt: secs }),
          slider("Fade out", { min: 0, max: Math.min(5, d), step: 0.1, get: () => C(app.project).vfadeOut, set: (p, v) => { C(p).vfadeOut = v; }, fmt: secs })));
      }
      // Audio
      if (c.type === "audio" || (c.type === "video" && m && m.hasAudio)) {
        rightBody.append(section("Audio", true,
          c.type === "video" && c.detached ? h("p", { class: "ed-video-hint", text: "This clip's audio is on an audio track. Delete that clip and turn off “detached” to bring it back." }) : null,
          check("Mute this clip", () => c.muted, (p, v) => { C(p).muted = v; }),
          slider("Volume", { min: 0, max: 2, step: 0.01, get: () => C(app.project).volume, set: (p, v) => { C(p).volume = v; }, fmt: pct }),
          slider("Fade in", { min: 0, max: Math.min(10, d), step: 0.1, get: () => C(app.project).afadeIn, set: (p, v) => { C(p).afadeIn = v; }, fmt: secs }),
          slider("Fade out", { min: 0, max: Math.min(10, d), step: 0.1, get: () => C(app.project).afadeOut, set: (p, v) => { C(p).afadeOut = v; }, fmt: secs }),
          c.type === "video" ? (c.detached
            ? check("Audio detached", () => true, (p, v) => { if (!v) C(p).detached = false; })
            : h("button", { type: "button", class: "btn btn--ghost btn--sm ed-video-wide", onClick: () => app.detachAudio(c) }, icon("link", 15), h("span", { text: "Detach audio to its own track" }))) : null,
        ));
      } else if (c.type === "video") {
        rightBody.append(section("Audio", false, h("p", { class: "ed-video-hint", text: m && m.hasAudio === false ? "This video has no sound." : "Reading the sound…" })));
      }
      // Transition into this clip
      if (c.track === "main") {
        const main = V.mainClips(app.project);
        const i = main.findIndex((x) => x.id === id);
        if (i > 0) {
          const tsec = section("Transition from the previous clip", focusTransition || Boolean(c.trans),
            select("Type", [["none", "None"], ...TRANSITIONS], () => (c.trans ? c.trans.type : "none"), (p, v) => { const x = C(p); x.trans = v === "none" ? null : { type: v, dur: x.trans ? x.trans.dur : 0.5 }; }),
            c.trans ? slider("Duration", { min: 0.1, max: 2, step: 0.05, get: () => (C(app.project).trans || {}).dur, set: (p, v) => { const x = C(p); if (x.trans) x.trans.dur = v; }, fmt: secs }) : null);
          rightBody.append(tsec);
          if (focusTransition) setTimeout(() => tsec.scrollIntoView({ block: "nearest" }), 0);
        }
      }
      rightBody.append(h("div", { class: "ed-video-btnrow ed-video-insp-actions" },
        h("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => app.splitAt() }, icon("split", 15), h("span", { text: "Split" })),
        h("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => app.duplicateSelected() }, icon("copy", 15), h("span", { text: "Duplicate" })),
        h("button", { type: "button", class: "btn btn--ghost btn--sm", onClick: () => app.deleteSelected() }, icon("trash", 15), h("span", { text: "Delete" }))));
      focusTransition = false;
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
        section("Text", true, field("Text", ta), h("span", { class: "ed-video-label", text: "Style presets" }), presetRow),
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
          slider("Horizontal", { min: -0.6, max: 0.6, step: 0.005, get: () => T(app.project).x, set: (p, v) => { T(p).x = v; }, fmt: pct }),
          slider("Vertical", { min: -0.6, max: 0.6, step: 0.005, get: () => T(app.project).y, set: (p, v) => { T(p).y = v; }, fmt: pct })),
        section("Animation", true,
          select("In", [["none", "None"], ["fade", "Fade"], ["slide", "Slide up"], ["pop", "Pop"]], () => t.animIn, (p, v) => { T(p).animIn = v; }),
          select("Out", [["none", "None"], ["fade", "Fade"], ["slide", "Slide up"], ["pop", "Pop"]], () => t.animOut, (p, v) => { T(p).animOut = v; }),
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
      ["↑ ↓", "Previous / next edit point"], ["Home  End", "Start / end"], ["S", "Split at playhead"], ["Delete", "Delete selected clips"], ["⇧ Delete", "Ripple delete (close the gap)"],
      ["⌘ D", "Duplicate"], ["⌘ A", "Select all"], ["⌘ Z", "Undo"], ["⇧ ⌘ Z  or  Ctrl Y", "Redo"], ["T", "Add text at playhead"], ["M", "Add marker"], ["I  O", "Loop range start / end"],
      ["F", "Full-screen preview"], ["+  −  or  ⌘ scroll", "Zoom the timeline"], ["⌘ E", "Export"], ["Esc", "Deselect / close"], ["?", "This list"],
    ];
    const GESTURES = [
      ["Tap a clip", "Select it and open its settings"],
      ["Drag a clip", "Move it. Drag its edges to trim"],
      ["Drag on empty space", "Scroll the timeline"],
      ["Pinch", "Zoom the timeline"],
      ["Tap the ruler", "Move the playhead"],
      ["Long-press a clip", "Split, duplicate, mark or delete"],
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
    const ex = { format: "mp4", res: null, quality: "standard", range: "all", mp3rate: 192, gifW: 480, gifFps: 12, busy: false, abort: null, caps: {} };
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
      const s = app.project.settings;
      const res = ex.res || s.res;
      const { W, H } = V.dims(s, res);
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
      body.append(segEx("Format", [["mp4", "MP4"], ["webm", "WebM"], ["gif", "GIF"], ["png", "PNG frame"], ...(caps.mp3 ? [["mp3", "MP3 (sound only)"]] : [])], "format"));
      if (!caps.mp3) body.append(h("p", { class: "ed-video-hint ed-video-mp3note", text: "MP3 (sound only) is not offered: the engine has no MP3 encoder yet." }));
      if (ex.format === "mp4" || ex.format === "webm") {
        const resSel = h("select", { class: "ed-video-select" });
        for (const r of V.RESOLUTIONS) {
          const dd = V.dims(s, r);
          const no4k = r === 2160 && pick && !caps[ex.format + "4k"];
          resSel.append(h("option", { value: String(r), text: `${r === 2160 ? "4K" : `${r}p`} · ${dd.W}×${dd.H}${no4k ? " (this browser cannot encode 4K)" : ""}`, disabled: no4k || null }));
        }
        resSel.value = String(res);
        resSel.addEventListener("change", () => { ex.res = Number(resSel.value); renderExport(); });
        body.append(field("Resolution", resSel));
        body.append(segEx("Quality", Object.entries(QUAL).map(([k, v]) => [k, v[2]]), "quality"));
      } else if (ex.format === "mp3") {
        body.append(segEx("MP3 bitrate", [128, 192, 256, 320].map((k) => [k, `${k} kbps`]), "mp3rate"));
      } else if (ex.format === "gif") {
        const wSel = h("select", { class: "ed-video-select" });
        for (const w of [320, 480, 640, 800]) { const hh = Math.round((w * H) / W / 2) * 2; wSel.append(h("option", { value: String(w), text: `${w}×${hh}` })); }
        wSel.value = String(ex.gifW);
        wSel.addEventListener("change", () => { ex.gifW = Number(wSel.value); renderExport(); });
        body.append(field("Size", wSel), segEx("Frames per second", [[8, "8"], [12, "12"], [15, "15"], [20, "20"]], "gifFps"));
      }
      if (ex.format !== "png") {
        const lp = app.project.loop;
        body.append(segEx("Range", [["all", "Whole video"], ["loop", lp ? `Loop range ${fmtTime(lp.a)}–${fmtTime(lp.b)}` : "Loop range (not set)", !lp]], "range"));
      }
      // Summary
      let summary = "", note = "", disabled = false;
      if (ex.format === "png") {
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
        const [bpp, abps] = QUAL[ex.quality];
        const vbps = Math.round(Math.max(3e5, Math.min(8e7, W * H * fps * bpp)));
        const bytes = ((vbps + abps) * dur) / 8;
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
      }
      body.append(h("div", { class: "ed-video-summary" }, h("b", { text: summary }), note ? h("span", { text: note }) : null));
      const status = h("div", { class: "ed-video-exstatus", role: "status", "aria-live": "polite" });
      const meter = h("div", { class: "ed-video-meter", hidden: true, role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-label": "Export progress" }, h("i"));
      const goBtn = h("button", { type: "button", class: "btn btn--primary", disabled: disabled || null, onClick: () => runExport({ W, H, a, b, realtime, mrType, status, meter, goBtn, cancelBtn }) }, icon("download", 16), h("span", { text: "Export" }));
      const cancelBtn = h("button", { type: "button", class: "btn btn--ghost", text: "Cancel", onClick: () => { if (ex.busy && ex.abort) ex.abort.abort(); else dlg.close(); } });
      dlg.append(h("div", { class: "ed-video-dlg-foot" }, meter, status, h("div", { class: "ed-video-btnrow ed-video-dlg-btns" }, cancelBtn, goBtn)));
    }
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
        project: JSON.parse(JSON.stringify(app.project)),
        media: (id) => app.rtOf(id),
        audioOf: (id) => app.rtOf(id)?.audio,
        bufferFor: (c) => app.player.exportBuffer(c),
        prepareAudio: (a, b) => app.player.prepareAudio(a, b),
        signal,
      };
    }
    async function runExport({ W, H, a, b, realtime, mrType, status, meter, goBtn, cancelBtn }) {
      if (ex.busy) return;
      ex.busy = true;
      ex.abort = new AbortController();
      if (app.playing) app.player.pause();
      goBtn.disabled = true;
      cancelBtn.textContent = "Cancel export";
      meter.hidden = false;
      const bar = meter.firstChild;
      const setP = (x) => { bar.style.width = `${Math.round(x * 1000) / 10}%`; meter.setAttribute("aria-valuenow", String(Math.round(x * 100))); };
      setP(0);
      const s = app.project.settings;
      const started = performance.now();
      const dur = b - a;
      try {
        let blob, name, extra = "";
        const fmt = ex.format;
        if (fmt === "png") {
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
          const [bpp, abps] = QUAL[ex.quality];
          const vbps = Math.round(Math.max(3e5, Math.min(8e7, W * H * s.fps * bpp)));
          const r = await V.exportWebCodecs(env(ex.abort.signal), { format: fmt, W, H, fps: s.fps, vbps, abps, a, b, onProgress: (pr) => {
            if (pr.phase === "audio") { status.textContent = "Mixing the sound…"; return; }
            const el = pr.elapsed || (performance.now() - started) / 1000;
            const left = pr.done > 5 ? (el / pr.done) * (pr.total - pr.done) : null;
            setP(pr.done / pr.total);
            status.textContent = `Rendering frame ${pr.done} of ${pr.total}${left !== null ? ` · ${Math.ceil(left)} s left` : ""}`;
          } });
          blob = r.blob;
          extra = `${codecName(r.codecs.video)}${r.codecs.audio ? ` + ${codecName(r.codecs.audio)}` : ""}`;
          name = `${stemName()}.${fmt}`;
        } else {
          const [bpp, abps] = QUAL[ex.quality];
          const vbps = Math.round(Math.max(3e5, Math.min(8e7, W * H * s.fps * bpp)));
          blob = await exportRealtime({ W, H, a, b, fps: s.fps, vbps, abps, mime: mrType, signal: ex.abort.signal, onProgress: (x) => { setP(x); status.textContent = `Recording in real time · ${Math.ceil((1 - x) * dur)} s left`; } });
          name = `${stemName()}.${/mp4/.test(mrType) ? "mp4" : "webm"}`;
          extra = "real-time recording";
        }
        const secsTaken = (performance.now() - started) / 1000;
        setP(1);
        app.lastExport = { blob, name, seconds: secsTaken, duration: dur, format: fmt };
        status.textContent = "";
        status.append(h("b", { text: `${name} · ${fmtBytes(blob.size)}` }), h("span", { text: ` Done in ${secsTaken.toFixed(1)} s${dur > 0 && fmt !== "png" ? ` (${(secsTaken / dur).toFixed(2)} s per second of video)` : ""}${extra ? ` · ${extra}` : ""}.` }));
        app.ctx.download(blob, name, blob.type);
        goBtn.disabled = false;
        goBtn.replaceChildren(icon("download", 16), h("span", { text: "Download again" }));
        goBtn.onclick = (e) => { e.stopImmediatePropagation(); app.ctx.download(blob, name, blob.type); };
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
      } finally {
        ex.busy = false; ex.abort = null;
        cancelBtn.textContent = "Close";
      }
    }
    /** Real-time fallback: record the live player with MediaRecorder. */
    function exportRealtime({ W, H, a, b, fps, vbps, abps, mime, signal, onProgress }) {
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
        const { W: PW, H: PH } = V.dims(app.project.settings);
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
          V.renderFrame(g, app.project, app.t, PW, PH, (c) => app.player.frameSource(c));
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
      ex.res = null;
      if (!app.project.loop && ex.range === "loop") ex.range = "all";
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
    app.on("focus", (what) => { if (what === "transition") { focusTransition = true; renderInspector(); if (isPhone()) openSheet("right"); } });
    renderLeft();
    renderInspector();
    return { showTab, renderInspector, closeSheets };
  };
})();
