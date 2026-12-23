# Web app overhaul: plan and record

Started 2026-12-17. Goal: a polished, cohesive, reliable web app with real editors and conversions
that work between any formats the engine can reach. Design rules: `DESIGN.md`.

## Phases

| Phase | Work | Owner (file ownership) | State |
| --- | --- | --- | --- |
| 1 | Shell (Claude Opus): workbench layout, `ctx` API, URL routing, command palette, drop/paste anywhere, results + "Use in…", design polish, mobile | Shell agent: `simple.js`, `simple.css`, `styles.css`, `index.html` (Simple mode), `boot.js`, `coi-sw.js`, `manifest.webmanifest` | in progress |
| 1 | Image editor (Claude Opus; Antigravity run hit its quota and was restarted on Claude) | `editors/image.js`, `editors/image.css` | done (61f90b61, 95562611: touch, levels, sharp zoom, merge/blend fixes) |
| 1 | Video editor (Claude Opus) | `editors/video*.js`, `editors/video.css` | done (ce57c88b, 1eecd00c: keep-pitch speed, MP3, touch, J/K/L) |
| 1 | MP3 encoder in the engine (Claude Opus) | `crates/oxi-audio` | done (6d07c7f9) |
| 1 | PDF editor (Claude Sonnet) | `editors/pdf.js`, `editors/pdf.css` | done (d06be4fe, 4f776000: real redaction, signature fonts, engine progress) |
| 1 | Audio editor (Claude Sonnet) | `editors/audio.js`, `editors/audio.css` | done (71956021, 1eecd00c) |
| 1 | Universal converter + conversion matrix test, engine fixes (Claude Opus) | `convert.js`, `scripts/test-convert.mjs`, Rust crates as needed | done (8237b541) |
| 2 | Move every tool onto the workbench `ctx` API, fix each tool's bugs | wasm runner (Opus), PDF tools (Sonnet), image/QR/zip/inspect (Opus), text/data/dev/design/calc (Sonnet); brief below | done: 8 + 38 + 30 + 68 tools (6e5c2adb, 8640fef4, 7b834a8b, 6a5d13be) |
| 3 | Full QA sweep (every tool, 5 widths, both themes), performance, offline | offline/PWA/perf (Sonnet); design review + shell polish (Opus); full-tool QA sweep + master runner qa-all.mjs (Opus) | done (da045b17, ff900953, QA commit below) |
| 4 | New editors and one layout system: spreadsheet editor (CSV/XLSX/ODS grid, formulas, sort/filter, export through the engine), document editor (DOCX/ODT/MD/HTML word processor, export DOCX/ODT/PDF/MD/HTML/RTF/EPUB), layout archetypes for every tool page enforced by qa-sweep | Spreadsheet editor (Opus): `editors/sheet.*`; Document editor (Opus): `editors/doc.*`; Layout system (Opus): shell, runners, DESIGN.md §3, sweep | done (ccf6e719 layouts, f36e22a5 document editor, spreadsheet editor commit below) |

## Completed

(newest first)

- Remove background on busy backdrops (2026-12-20). The image editor's Remove background only worked on plain colours; it now finds the subject on textured, gradient and patterned backgrounds, with no model download and no network request.
  - **How:** a GrabCut-style graph cut in `image-worker.js`: colour mixtures (5 for the subject, 8 for the background) and a Boykov-Kolmogorov minimum cut on the 8-connected pixel grid, five rounds, on a copy of at most 110 000 pixels. The border seeds the background; the middle (where the background model explains it least) seeds the subject. Small stray islands are dropped and pin holes filled. The cut is brought up to at most 1.2 MP with a colour guided filter, so the edge follows the photo and is soft.
  - **Subjects cut by the frame** (a portrait at the chest): border stretches inside one side whose colour is far more common in the middle than on the rest of the border do not teach the background model, and the cut may reach the edge there.
  - **Plain backdrops** keep the old colour-range fast path (90 % of the border within the tolerance).
  - **Refine:** Keep and Remove strokes and a Box around the subject re-run the cut with them as hard seeds. A bar over the photo on desktop; on phones Refine closes the sheet and the bar takes over, and the sheet has the same controls. Each stroke or box is one history step: the cut is a single layer-mask operation that records its box and strokes and is replaced on each refine, so undo, redo, the session and mask painting all work. Start over drops the seeds.
  - **Progress and Cancel** in the busy pill. Each cut runs in a worker of its own, which Cancel terminates at once.
  - **Tests (`image-editor-pro`, background and phone sections, 154 checks, about 75 s):** IoU of the exported alpha against the drawn shape. Busy gradient + checker + 60 dots 0.99. A red star on a background with red discs 0.99, and 0.99 with a box. An arm coloured like the background is missed (0.77), and a Keep stroke fixes it (0.997). A portrait off the bottom edge 0.998. 2000 × 1500 busy photo 0.96 in about 0.8 s. Undo, redo, Cancel, and finger strokes on a 390 × 844 phone are checked too. Before the change, the busy fixture scored 0.22 and the shared-colour one 0.37.
  - **Known limits:** colour only, no texture or semantics. A background blob that touches the subject and whose colour appears nowhere else in the background stays attached (the 0.96 above); a Remove stroke fixes it. A background band that runs from the middle of the picture to one edge, such as a road, can be taken for a subject cut by the frame.

- Video editor: smooth reverse preview, pitch kept on ramps and in reverse (2026-12-20).
  - **Reverse in the live preview:**
    - Before, a reversed clip seeked its `<video>` every frame: 5.3 distinct frames/s on a 720p, 30 fps clip with 2 s key-frame spacing.
    - Now a `BackFeed` in `video.js` decodes ahead of the playhead in short forward-decoded chunks (WebCodecs via `openSource`; seeking an offscreen `<video>` when the codec does not decode). Frames go into a ring of bitmaps of at most 192 MB, scaled to at most 1280 px on the long side.
    - The feed warms up when the playhead rests on a reversed clip, and J on a forward clip uses it too.
    - Paused, the full-resolution element takes over again. If the feed fails, the old seeking path runs.
    - Result: 30.3 distinct frames/s at 1×, 58.2 at 2×, 30.3 for J. Brightness only falls (frames in order).
  - **Keep pitch on ramps and in reverse** (on by default), in the live preview, J/L and export.
    - `timestretch.js` takes a variable-rate map (output → input sample positions) so WSOLA follows the ramp curve.
    - `V.stretchPlan` builds the map every 10 ms of output. A reversed clip's samples are reversed, then stretched.
    - Keep pitch off still plays like tape. The inspector hint now says which of the two happens.
  - **Tests:** `video-editor-pro` gains two sections. Each check failed on the old code where it should.
    - `reverse-preview`: frames per second and order, read from the preview canvas.
    - `pitch`: zero-crossing Hz of the exported and live audio.
      - Montage ramp with Keep pitch: 440 / 440 / 440 Hz in its 1×, 3× and 0.5× parts (was 440 / 1320 / 220). Without it: 440 / 1320 / 220.
      - Reversed 2× with Keep pitch: 440 Hz (was 880). Without it: 880.
      - A 440 → 660 Hz step tone changes at the expected output time for both.
  - **Results:** `video-editor-pro` 88/88. Video shell, e2e, verify, ui, editor-frame and editor-chains pass; so do audio smoke, e2e, features and `audio-editor-dsp`.
  - **Open:** `video-editor-fixes.mjs` (not in `qa-all`) still checks smooth J by counting the `<video>` element's `currentTime` values. The element now stays paused while the feed draws, so that one check fails; it should read the preview canvas instead.

- Image editor pro features (2026-12-19). The editor gains the main tools of the free web editors. All of them are non-destructive, run locally, and live in the document JSON, so undo, the session and export cover them.
  - **Selections:**
    - rectangle, ellipse, lasso and magic wand (tolerance, connected pixels only);
    - Select background (the colour range that touches the edges);
    - add, subtract and overlap with the panel or Shift / Alt / Shift+Alt; invert, feather, ⌘A, ⌘D, ⇧⌘I;
    - marching ants.
    - Brushes, the eraser, fills, gradients, retouching, Delete and ⌘J only change what is selected.
    - Actions: delete pixels, fill, copy to a new layer, layer mask from the selection, adjustment layer for the selection, crop to the selection.
  - **Paintable layer masks** on every layer type except redactions:
    - Edit, Hide / Show painting with the brush, eraser, gradient and bucket; invert, turn off, delete.
    - A mask thumbnail in the layer row, and a "Done" bar on the canvas.
    - The eraser on text and shapes now erases through a mask instead of refusing.
  - **Adjustment layers** apply every adjustment and filter to all layers below them, optionally limited by their mask.
    - New on photos and on adjustment layers: colour balance (shadows / midtones / highlights), invert, posterize, threshold and pixelate.
  - **Retouching:** spot heal (finds matching texture nearby), heal and clone (Alt-click or a "Set source" button for touch), dodge, burn, sharpen and blur brushes.
  - **Gradient** (linear or radial, to transparent or to a colour) and **paint bucket**.
  - **Skew** and **perspective distort:** ⌘-drag a corner or an edge, or turn on the Distort toggle on touch screens, plus a Skew field.
  - **Remove background:** a colour range joined to the edges, applied as a layer mask with no ML download.
  - **Hostile input:** image sizes are read from the PNG, GIF, BMP, WebP and JPEG headers before decoding, so a header claiming 30000 × 30000 is refused at once with a plain message. SVG rasterising is capped.
  - **Heavy pixel work:**
    - Wand, bucket and background flood fills run in `image-worker.js`.
    - Adjustment layers run on WebGL2, falling back to the worker.
    - Retouching is cached per operation.
  - **Tests:** new `image-editor-pro` suite (128 checks, about 80 s), registered in `qa-all.mjs`. It checks pixels in real exports, undo/redo, session restore of colour-range masks, hostile files, and a 390 × 844 touch pass.
  - **Results:** e2e, features 127/127, touch 34/34 and shell 26/26 still pass, as do editor-frame and editor-chains.

- Audio and video editor scripts run without arguments and are in `qa-all.mjs` (2026-12-18): `audio-editor-smoke|e2e|features` and `video-editor-e2e|verify|ui` used to need a hand-made fixture folder (and the video `e2e` and `ui` scripts only printed a report, with no pass/fail). With no arguments they now make their own ffmpeg fixtures and work folder in the OS temp folder (`oxi-*-fx` / `oxi-*-work`, `editors-fixtures.mjs`: `fixtureDir`, `workDir`, `scratchDir`) and remove them at exit; `video-editor-e2e` and `video-editor-ui` now check their reports (15 and 13 checks) and exit 1 on a failure; `video-editor-verify` with no argument runs the e2e itself first. The editors needed no changes after the move onto the shared frame: audio 3/36/45 checks and video 15 + ffprobe + 13 all passed on both runs. Fixed on the way: the audio test launcher left an `oxi-audio-ed-*` Chrome profile in the temp folder on every run (it now waits for Chrome to exit before removing it). Run times: smoke 3 s, audio e2e 13 s, audio features 37 s, video e2e 14 s, verify 15 s, video ui 38 s (about 2 minutes together).

- Editor design pass (f324ae27): one header language across the four editors (‹ Tools on desktop, icon-only back on phones, download icon for Export, sentence-case panels), audio New reachable on phones, PDF phone toolbar shows it scrolls. Editor suites, touch suites, audio features 45/45, PDF features, and the sweep pass; live sweep 40/40.

- iPhone HEVC frames + Arabic ligatures (c5d96c03, engine rebuilt): Grab frame / Extract frames / Make GIF decode HEVC with the browser (WebCodecs) into upright H.264 for the engine; verified by PSNR against ffmpeg at the right time, a portrait clip upright, and the no-decoder message. Extracted PDF text keeps lam-alef (لا) in order. Full qa-all 16/16 on the rebuilt engine (tools-text after hardening its wait for debounced updates).

- Full QA sweep + master runner (Phase 3): `qa-sweep.mjs` covers all 149 tools × 5 widths × 2 themes (layout, contrast, touch targets, names, console), "Try a sample" on every file tool, every deep link and the main flows; 6267/6267. `qa-all.mjs` runs all 16 suites (shell, 4 editors, 4 tool areas, converter, engine, sweep, offline, perf). Fixes from it: merge sample is now a real pair of PDFs, back button names its category, the mobile bottom bar no longer covers the page end, result `<video>`/`<audio>` are unloaded before their blob URLs are revoked (they kept requesting after the tool closed), clear offline errors for an uncached engine file or editor. test-engine now checks that page load and tool open fetch no engine *module* (the service worker precaches the 60 KB engine shell on purpose).

- Offline, PWA and performance (ff900953): works offline after first use, engine prefetch, update toast, hashed immutable engine files, full icon set; cold LCP 338 ms, warm 60 ms, CLS 0 at 4× CPU / Fast 4G; offline-check 70/70 and perf-check re-run by me.

- Text/data/dev/design/calc tools on the workbench (6a5d13be): 68 tools, workers for big inputs, many correctness fixes; tools-text 1574/1574 re-run by me. Phase 2 complete: all 149 tools on the workbench.

- Design review + shell polish (da045b17): DESIGN-REVIEW.md, 12/15 fixed (per-tool icons, grey not-ready button, untruncated copy, rail scroll, palette order, hidden empty outputs, Undo for clearing). Every suite re-run green by me afterwards.

- Engine fixes (fa1936d1, 5772ca51): MediaRecorder WebM (unknown sizes), RTL order in PDF text extraction, no bold inside Markdown headings, .tar.* output names; crate tests 373 pass, matrix 430/430.

- Engine-backed tools on the workbench (8640fef4): 38 wasm/ML tools, own samples, progress, Cancel; tools-wasm 74, test-engine 151.

- Audio/video editor fixes (1eecd00c): WSOLA keep-pitch speed (440 Hz stays 440 Hz at 1.5×/0.75×), MP3 export, touch gestures, J/K/L shuttle with reverse sound, mono/sample-rate export; re-run by me: audio 37, video 56, shell 18+18.

- Image editor pass (95562611): touch, clipboard, eyedropper, curves + new Levels, redact, anchors, merge/flatten, 16 blend modes vs W3C, 6000×4000 (241 ms open, 33 ms slider), sharp zoomed crops; re-run by me: features 127, shell 25.

- Unicode watermark/page numbers (b512400a): Type0 subset fonts, shaping, missing-glyph warning; oxi-pdf 138 tests, tools-pdf 173/173 re-run by me.

- Image/QR/zip/hex/inspect tools on the workbench (7b834a8b): 30 tools, real samples, lossless EXIF strip, off-main-thread decode; tools-media 384/384 re-run by me.

- PDF tools on the workbench (6e5c2adb): all 8 migrated; merge/split/rotate page grids and thumbnails, live watermark preview, Markdown→PDF via engine; 168/168 re-run by me. Shell: fileDrop `sample`, results `thumb` (77b35905). Non-Latin watermark/page numbers: engine Type0 font work delegated (Opus).

- PDF editor fixes (4f776000): true redaction (rasterized at 220 dpi, text verified gone via engine extraction), bundled OFL signature fonts (preview vs export correlation 0.99), byte-level engine download progress, shell integration. redact 24, sign 15, shell 34 checks re-run by me.

- Shell + design system (9642fc22): workbench layout and ctx API, routing, palette, drop/paste anywhere, editor mount + ctx.close, PWA; shell-check 31/31, shell-ctx 24/24, shell-editor 51/51 re-run by me.

- Universal converter (8237b541): 430/430 advertised pairs, 15/15 chains (e.g. md→html→docx→odt→pdf, mp3→wav→ogg→flac→mp3), 11 option cases; re-run by me. Targets come from planner routes in manifest.json. Engine: lossy WebP quality, TOML wrap_key, single-object NDJSON, nested XML tables.

- MP3 encoder `audio.encode.mp3` (6d07c7f9): rusty_mp3 1.3.0 (Apache-2.0), pure Rust; 82 dB SNR on a 1 kHz sine at 128 kbps; 60 s stereo in 0.2 s; listed in the audio, ml and all wasm modules.

- Image editor (61f90b61): layers, masks, WebGL adjustments, curves/levels, crop/rotate, brush, text, shapes, redact, blend modes, export to any engine image format; 66-check e2e passes.

- PDF editor (d06be4fe): organize, annotate, sign, export with vector marks, flatten, compress, password; 85 checks pass, re-verified by me (5 pages, order, rotation, annotation text extracted by the engine).

- Video editor: timeline, transitions, text, music, WebCodecs MP4/WebM export (~0.3 s per second of 1080p), GIF/PNG, autosave. Verified with ffprobe (exact 15.000 s, H.264/AAC and VP9/Opus) and frame pixel checks. Gaps: needs `ctx.close` from the shell for its back button; reverse play is silent; audio-speed preview pitch briefly wrong.

- Audio editor (71956021): multitrack timeline, effects, WAV/FLAC/Opus export verified by ffprobe and loudness; 36 + 45 checks pass. Gaps: ~~no MP3 encoder~~ (MP3 export exists now: `audio.encode.mp3`), speed changes pitch, touch gestures untested on a real phone.

- Video to GIF on real phone videos (reported from a phone: `E-LIMIT-PIXELS`, 653 M pixels). `video.to-gif` decoded every frame of the stretch at full size, and the keyframe-snapped trim before it turned "3 s" into ~10 s. Now it cuts exactly (`start`, `duration`), samples a GIF clock (`fps`, default 15), decodes one keyframe group at a time, shrinks each frame at once (`width`, default 480, never enlarged), rounds delays on frame boundaries so 10 s stays 10 s, and checks the limit on the small output with a plain `E-VIDEO-GIF-TOO-BIG` hint. The HEVC browser path encodes at GIF size and rate. Simple mode has Frame rate and Width choices; `E-LIMIT-*` errors say what to change on the page instead of naming a CLI flag. Tests: 8 new Rust cases (one hostile), test-engine 10 s of 1080p30 → 480×270, 150 frames, 10 s, and 1080p HEVC → 480 px.
- Same cause, other tools: Extract frames decoded the whole span at full size (any 1080p clip over ~4 s failed), and Grab frame kept every frame from the keyframe (a screen recording with a 10 s keyframe interval failed). The decoders now take a keep filter: frames not asked for are decoded as references but never converted or stored, and the limit counts kept frames. Extract frames decodes per keyframe group and returns frames in the order asked, with `E-VIDEO-FRAMES-TOO-MANY` and a hint when the frames themselves are too many. The browser H.264 copy caps its keyframe interval by frame size (4K: 24 frames).
- iPhone photos (HEIC) in the browser. HEIC to JPEG used to print a Mac command, even on an iPhone. `editors/heic-decode.js` reads the HEIF container (primary item, tile grid, irot, imir, clap, colr nclx) and decodes each HEVC tile with WebCodecs, or lets Safari decode the file itself. HEIC to JPEG is now a real tool (JPEG, PNG or WebP). Every canvas image tool takes HEIC through `decodeImage`, and Compress never hands back the HEIC original. Convert anything decodes HEIC to PNG first and offers all 11 image and PDF targets. Verified against Apple's own decode: the 4032 × 3024 photo in 48 tiles matches at 35 dB, colour bars within 2 levels, and rotation, mirror and crop are right (`dev/heic-check.mjs`, in qa-all). test-convert: HEIC to 11 targets and HEIC → JPEG → PDF. Without a hardware HEVC decoder (for example Chrome on Linux), the error names the browsers that can decode HEIC and the iPhone setting for JPEG.
- Search: broad words ("pdf", "jpg to png", "mp3", "sign") lead with a curated best answer (`BEST` in shell/formats.js); category names match on word starts. qa-sweep checks 30 queries.
- Compress video (new, Popular). The most-asked video job had no tool. The browser re-encodes the picture as H.264 (WebCodecs, the same path as the editor's export) at 1080p, 720p or 480p (short side, so portrait clips work) and one of three bitrates; the engine's new `video.replace-audio` then copies the original sound under it without re-encoding. "Remove the sound" skips the engine. iPhone HEVC and portrait clips come out upright. The result says how much smaller it is, or that it is not smaller and what to choose instead. test-engine: H.264, VP9/Opus WebM, 12 s of 1080p, 1080p HEVC and portrait HEVC. Each is checked with ffprobe for codec, size and length, and ffmpeg decodes the sound with no errors.
- Video to MP3, WAV, FLAC, Ogg or Opus in Convert anything. The sound track is extracted as it is (video module), then converted like any audio file (audio module). The matrix test covers every video source.
- Engine fix: MOV sound was silently broken. QuickTime files (iPhone videos, ffmpeg MOV) keep the AAC config inside a `wave` atom, which the MP4/MOV reader never opened. So MOV → MP4, extracting the sound from a MOV, and MOV → MP3 all produced AAC tracks with no config. Players and the engine's own decoder could not read them, although ffprobe still said "aac". The reader now looks inside `wave` (unit test). test-engine now decodes the sound of every video result with ffmpeg instead of trusting the codec name.
- Phones: the file box shrinks to one line ("Choose another file" / "Add more files") once a file is in, so the preview, options and Run are on screen without scrolling past a large empty box. On touch screens the box says "Tap to choose…", and the "paste with ⌘+V" line is hidden. Tools with a file list beside the box shrink it from CSS while the list has rows, so Remove brings the full box back. Convert anything's separate "Add files" button is gone because the box does the same job. Checked in 390 px screenshots with touch emulation (Video to GIF, HEIC to JPEG, Convert anything).
- Faster, truer Video to GIF. The GIF encoder (the `image` crate's) trained a new palette for every frame and searched it for every pixel: about 90 ms per 480 × 270 frame in WebAssembly. `oxi-image/src/gifenc.rs` trains one palette per clip (NeuQuant on pixels sampled from every frame, then k-means passes so flat colours land exactly), looks colours up through a 64³ table, and writes only the rectangle that changed, with unchanged pixels transparent. 10 s of 1080p to a 480 px, 15 fps GIF: 17.9 s → 7.6 s in the browser. On identical frames it scores 38.0 dB PSNR against ffmpeg `palettegen`'s 37.4. Delays now keep the clip's length (66.7 ms frames are 7, 6, 7 … hundredths; before, every frame was 7 and 10 s became 10.5 s).
- Engine fix: video colours. The engine converted every video with BT.601, but phones, cameras and screen recorders record HD in BT.709, so saturated greens, cyans and magentas shifted by up to 20 levels in GIFs, thumbnails and extracted frames. H.264 now uses the matrix and range in its SPS, VP9 its header's colour space, VP8 BT.601; streams that do not say use BT.709 from 720p up (as browsers do). AV1 the engine writes now says which matrix it used. Test: a BT.709-tagged x264 fixture decodes to ffmpeg's colours.
- Tried and dropped: letting the browser decode for GIFs the engine can read. It took 3 s instead of 7.6 s, but the H.264 hand-over halves colour resolution at GIF size (28.9 dB against the engine's 33.5 on the same reference), which blurs coloured text in screen recordings. The browser still decodes what the engine cannot (HEVC).
- HEVC to GIF (most iPhone videos): the browser now hands the engine lossless frames, an animated PNG compressed with the browser's own `CompressionStream`, instead of a GIF-sized H.264 copy whose 4:2:0 chroma blurred colour edges. The engine's image module turns it into the GIF. Too-long GIFs are refused before any decoding, with the engine's limit and hint. Browsers without `CompressionStream` still get the H.264 route. test-engine checks the first frame against the true picture (about 25 dB; the H.264 route scored 23.8).
- Test harness: `feed()` in tools-text-lib waited at most 2 s for a debounced result, so on a busy machine one late update made every later check read the previous answer (a qa-all run failed 10 byte-size and timestamp checks this way). It now waits up to 6 s and until two reads agree.
- Smaller downloads for PDF to Word and Convert anything (images to PDF). PDF to Word loaded the 15.9 MB everything-module because no single module had both the PDF reader and the Word writer; a new secondary `pdf-office` module (3.0 MB) does. Images to PDF from Convert anything now runs in `pdf-render` (3.5 MB), which gained the PNG/JPEG encoders and the web-image decoders. Both are picked only when no base module covers a job. 18 modules.
- Plain errors for damaged files. Engine failures that mean "this file is broken" (codes ending in -CORRUPT, -TRUNCATED, -PARSE, -NOT-…, and corrupt-kind errors) now say "This file could not be read: it looks damaged, or it is not really a(n) X file" with the engine's detail after it, in tool pages and in Convert anything. A file whose extension lies (a text file named .pdf) says what it really is. Hints no longer tell web users to run an `oxi` command or pass `--flags`. Compress video on a damaged file asks the engine before blaming the browser.
- Image to SVG picks its own mode: Automatic (the new default) traces colour images in colour and line art in black and white, by sampling how many pixels are saturated.
- Trim video's sample fills a 1 – 2.5 s range so the sample run actually cuts something.
- Search (agent): "X to Y" queries understand direction, aliases (jpeg, word, excel, image/video/audio as groups), arrows, `png2jpg`, typos and a few foreign verbs, and rank the X→Y tool, then Convert anything, then the reverse tool. Jobs without their own tool ("pdf to jpg", "excel to pdf") lead with Convert anything. "crop video" opens the video editor. Filler matches (description-only, scattered letters) are dropped when real matches exist. The two macOS-only CLI tools (Auto-deskew, Barcode scanner) are no longer listed on the web (148 tools). qa-sweep checks 103 top-1 queries plus filler and CLI-only checks.
- Chains from the editors (`dev/editor-chains.mjs`, in qa-all): files the new editors write themselves go X → Y → Z through Convert anything with the content checked per step (sheet XLSX → CSV → JSON, XLSX → PDF → PNG, ODS → XLSX → CSV, CSV → XLSX → ODS; doc DOCX → PDF → PNG and → text, DOCX → Markdown, Markdown → HTML → DOCX → ODT → PDF, ODT → DOCX → Markdown). It found an engine bug: CSV wrote `878.0` and `565.5649999999999`; numbers are now written as spreadsheet apps do (15 significant digits, no trailing `.0`), with a unit test.
- Spreadsheet editor (new, Studio): CSV, TSV, XLSX, ODS and JSON in a canvas grid (100,000 × 30 opens in 0.6 s, scroll frames ~3 ms), multiple sheets, an own formula engine (~70 functions, cross-sheet references, dependency tracking, Excel errors, references that follow inserts, deletes, fills, pastes and sorts), Excel/Sheets clipboard, sort, filter, find and replace, number formats, bold and alignment. The engine reads XLSX/ODS values only, so the editor reads and writes formulas, styles, widths and freeze itself; every export is decoded again by the engine before download. CSV export guards against formula injection. Hostile files (zip bombs, huge CSVs, non-zip XLSX, corrupt sessions) give a plain sentence. Five suites, 219 checks. Gaps: no charts or named ranges; a cut pasted onto another sheet does not move references.
- Spreadsheet formatting (703d4f32 and the border fix after it): fill and text colour (20-swatch palette, custom colour, hex), italic, underline, strikethrough, font size, wrap, vertical alignment, borders (outer, inner, all, top, bottom, left, right, none) and merged cells, with undo, sessions, XLSX and ODS read and write (styles.xml / automatic styles, mergeCells / spanned cells), and a phone Format sheet. Merges work with selection, arrow keys, editing, insert, delete and sort. A border on the edge of the data no longer styles the empty cell beyond it, so the export does not grow. Suite sheet-editor-format, 99 checks, in qa-all. Gaps: pasting from Excel or Sheets brings values only; borders are thin lines only; gradient and pattern fills in files are not read; whole-row and whole-column styles in files are not tested.
- Document editor (new, Studio): see f36e22a5. Six suites, 301 checks. Gaps: heading alignment is lost in every export (the engine has no heading alignment); RTF flattens nested lists.
- One layout system: every non-editor tool is one of four layouts (process 68, live 43, generate 25, inspect 8); DESIGN.md §3 has the rules and qa-audit enforces them at five widths and after each sample.
- Phone result flow (agent, audit items 1–13). After a run the phone's bottom bar turns into Download (or Download all) and Run again, and the result scrolls into view. Any edit brings the tool's button back. Instant tools put their output above the options on phones. There is one success state ("Done in …" in the result header, no toast). Binary results show a file-type tile instead of "PK…" text. On desktop the action sticks to the bottom of a tall rail. Command lines and engine notes sit in a closed Details disclosure. The mode toggle became a "For developers" link and `?mode=` left the URL. Loaded files show name, size and Remove with Undo. Popular tools are two-column tiles on phones, with one footer. The size badge shows only for tools whose job is a smaller file, and growth reads "N% larger". Compress PDF has a sample that really compresses (71.7 KB → 1.4 KB). Searching "pdf to jpg" opens Convert anything with JPEG picked. A document-wide click handler drew each tool twice and dropped what a card passed along; fixed.
- Editors (agent): one header in all four (Tools, name, undo/redo, actions, help, New, primary Export; icons on phones). Audio export is one action. The image editor on a phone no longer opens its settings sheet on file open, which had squeezed the canvas to ~200 px. Touch wording, a gestures help list and double-tap for every double-click action. Image export starts on the source format (a JPEG photo exports as JPEG), and the video editor's New asks in its own dialog instead of `window.confirm`.
- Image tools show the single file's name, size and Remove (the list appeared only from two files). Their before → after badge follows the shell's rule (Compress, Convert and Remove metadata only). The AI category lost the Apple logo for a neutral icon.
- The screenshot showed the pre-overhaul UI: a tab opened before the update flow existed. The current worker and boot.js update on the next load.
- One editor frame (`editors/frame.js`, `frame.css`; DESIGN.md §4.1). All six editors now share one header built by `OXI_EDFRAME.create`, loaded by `editors/loader.js` before any editor.
  - Slots, in order: Back, an editable name, the save status, Undo/Redo, the editor's own area, Open/Add and New, Help, More, and Export (the one primary button).
  - Toolbars no longer scroll sideways. `OXI_EDFRAME.fit` moves what does not fit into a More menu, and each entry runs the hidden control itself.
  - Keys: ⌘S now saves the session in every editor and says "Saved in this browser. Export to get a file." Before, the browser's "Save page" fired in four editors, and the sheet opened Export. ⌘O was missing in video; ⌘O and ⌘E now work in all six.
  - On phones, Help, New and Open fold into More, and Back, the name and Export always stay.
  - Image: the name is now editable.
  - Pre-existing bugs fixed on the way:
    - the image editor never marked its starting tool as pressed;
    - the PDF status stayed blank after a restored session;
    - the video panel strip was 2 px too wide.
  - Tests changed for the same behaviour in a new place:
    - `sheet-editor-touch`: Help is reached through More on a phone.
    - `doc-editor-phone`: More replaces the sideways-scrolling toolbar, and Table and Find are tapped from More.
    - `video-editor-fixes`: the name is hidden in the empty state, so a text clip is added first.
  - New suite `editor-frame` (in qa-all) runs all six editors at 1440 and 390 px from empty storage. It checks the slot order, Export listing formats, Undo/Redo, the header settling with no layout loop, no overflow, the session coming back after a reload, ⌘S, no dead buttons in the header or toolbars, Back, and no console errors. Result: 210 checks.
- Spreadsheet: pasting formatted cells from Excel and Google Sheets.
  - What is read: the clipboard's `text/html` is parsed with `DOMParser` into an inert document and never put in the page. From it the sheet takes inline styles, Excel's `<style>` class rules (`.xl65`, `td.xl65`; element rules such as Sheets' gridline `td {border}` are ignored), and `<b>`, `<i>`, `<u>`, `<s>` and `<font>`.
  - What is applied: bold, italic, underline, strikethrough, text and fill colour (hex, `rgb()`, named), font size, horizontal and vertical alignment, wrap, a thin border on each side, and colspan/rowspan as merged cells. A row under a rowspan starts in the next free column.
  - The whole paste is one undo step.
  - Caps: 8 MB of HTML, 200,000 cells (past that the plain text is pasted), 4,000 characters per style, 1,000 per span.
  - Copying out now also writes wrap, and the button fallback writes HTML as well as text.
  - `sheet-editor-e2e` used to check that HTML paste is "text only". It now also checks bold and the merge, then undoes the paste, because a merge would block its later sort.
  - This closes the "values only" gap listed under spreadsheet formatting above. `sheet-editor-format` gained 23 checks (Excel and Sheets samples written in the test, hostile HTML, a copy-out round trip): 122 in all.
- Spreadsheet: number formats on paste, border line styles, and whole-row and whole-column styles in files.
  - Number formats: three new formats, Fixed (1234.50), Time (14:05:00) and Text (kept as typed, so "007" and "=1+2" stay text). Excel's `mso-number-format` (class rules and inline, CSS-escaped, with `\;` sections) and Google Sheets' `data-sheets-numberformat` (pattern, else type) map onto General, Fixed, thousands, percent, $/€/£, date, time, date-time and Text. Excel's `x:num` and Sheets' `data-sheets-value` give the stored number under the rounded text (a pasted "1/31/2024" is the date 45322, "12.35%" keeps 0.12345). Unknown codes (scientific, fractions, plain "0", other currencies) keep the old behaviour. Copying out writes `mso-number-format` in Excel's escaping, plus `x:num`. Format codes are only matched as text: capped at 255 characters, never run, and letters that are not format tokens (`expression(…)`) reject the code. XLSX reads built-in ids 2, 18–21, 45–47 and 49 as Fixed, Time and Text and writes them; ODS reads and writes `time-style`, `text-style` and fixed `number-style`. A session naming an unknown format reads as General.
  - Borders: thin, medium, thick, dashed, dotted and double, per side. The Borders menu and the Format panel have a line choice. Each line is drawn on the canvas, centred on the shared grid line. XLSX `<border>` `style=` and ODS `fo:border-*` widths and styles are read and written; Excel's other dash styles read as dashed, and hair as dotted. Pasted HTML reads Excel's pt widths, Sheets' px widths, dashed, dotted, hairline and double. Copied HTML writes `2px solid`, `3px double` and so on. `bd` keeps its old form, with a digit after a side when it is not thin (`t2rb6`), so older sessions with plain `trbl` load as thin. A border on the edge of the data still leaves the cell beyond it alone.
  - Whole-row and whole-column styles: XLSX `<row s customFormat="1">` and `<col style>` (read only as column widths before), and ODS `table:default-cell-style-name` on rows (columns were applied to filled cells only). Both now reach the cells in use. Row styles take precedence over column styles, and a cell with its own style keeps it. Empty cells in the used area take the style only when it shows (fill or border). Nothing goes past the data: a style on columns D:XFD or on row 1,048,576 adds no cells. Caps: 20,000 ranges, a 2-million-cell area, and 500,000 styled cells.
  - Existing bug fixed on the way: an ODS whose data does not start at row 1 opened with its values moved up, because the engine drops leading empty rows, while styles and formulas stayed put. The editor now lines the engine's values up with the file.
  - `sheet-editor-format` gained 45 checks, for 167 in all. They cover format codes, Excel and Sheets paste with formats, a copy-out round trip, XLSX/ODS round trips of the new formats and of all six lines, canvas pixel checks per line, the menu and panel, an old session with plain sides and garbage, row and column styles in XLSX and ODS, and an ODS starting at C2. Hostile inputs: 300,000-character, escaped-garbage, `expression()` and quote-flood formats, 10,000 border styles with unknown names, and 15,000 row styles plus a style on every column plus a value on row 1,048,576. One existing check changed: an Excel file's medium bottom border now reads as medium (`trb2l`), where it used to read as thin.
  - Still missing (after the follow-up below):
    - Scientific, fraction, integer-only and other-currency formats are not kept.
    - Sheets' numeric format types are mapped from the Sheets API's enum order. They have not been checked against a real Sheets clipboard.
    - Border colour still follows the text colour.
    - Gradient and pattern fills are still not read.
- Spreadsheet: decimal places, date and time styles, more border lines and diagonals, and row and column styles kept as such in files (`sheet.js`, `sheet.css`, `sheet-editor-format`; closes four of the gaps above).
  - Decimals 0 to 10: toolbar More and Fewer decimals (a General number starts from the decimals it shows), a Decimal places list in the Format panel and the phone Format sheet. Kept in XLSX `numFmt` codes (`0.000`, `#,##0.0`, `0.0%`, `"$"#,##0.000`), ODS number, percentage and currency styles, Excel and Sheets clipboard HTML (paste and copy) and sessions. Formats are `base[:decimals]` (`fix:3`); the default of two is still written bare, so old sessions load unchanged. Anything past 10 or not a number reads as the nearest real format.
  - Dates and times: yyyy-mm-dd, dd/mm/yyyy, mm/dd/yyyy, d mmm yyyy, mmm d, yyyy and d-mmm-yy; times with or without seconds in 12-hour and 24-hour form, and date-times combining them (`date:dmy`, `time:hmp`, `datetime:mdy.hmp`). Read and written in XLSX (built-in ids 14 to 22 included), ODS and HTML paste and copy. A d/m/y source keeps showing as d/m/y. Garbage codes fall back to the plain style and never throw.
  - Borders: thirteen OOXML lines, each drawn differently on the canvas (dash-dot, dash-dot-dot, medium dashed, medium dash-dot, slant dash-dot, medium dash-dot-dot and hair now round-trip by name in XLSX). ODS has no dash-dot, so those are written as the nearest line it has (dashed, hair as dotted) and read back as that. Diagonal up and down are read, drawn, written (XLSX `diagonalUp`/`diagonalDown` and `<diagonal>`, ODS `style:diagonal-bl-tr`/`-tl-br`) and in the Borders menu and Format panel. XLSX has one diagonal line for both directions: if up and down differ the up line is written for both.
  - Row and column styles: a whole-row or whole-column selection now sets a row or column style in the model and creates no cells (a style on a million-row column costs one entry). XLSX `<row s customFormat="1">` and `<col style>`, ODS `default-cell-style-name` on rows and columns, sessions, insert/delete and undo all keep them. A cell that clears its look inside a styled column stays plain (`s="0"` in XLSX, the Default style in ODS). Caps are unchanged; an ODS row run of about a million rows is cut at 100,000 row styles.
  - `sheet-editor-format` is now 213 checks (was 167): decimals, every date and time style, 13 lines, diagonals, row and column styles, the phone sheet, and hostile files (decimals 99 and 400-place codes, garbage date codes, 10,000 diagonal borders, every column and 10,001 rows styled).
- Convert: every offered pair checked for content and metadata (`dev/convert-matrix.mjs`, in qa-all on port 8136, about 75 s).
  The weekly run adds every X → Y → Z chain (about 4,000): `node site/scripts/qa-all.mjs --only convert-matrix --full` (about 6 minutes; the default run samples 320 chains).
  - Fixtures are made in code: 52 input formats, each carrying a title, an author, a sentence, a three-row table, a four-colour picture, a 440 Hz tone, tags or files as the format allows. A JPEG has EXIF orientation 6.
  - Each output is decoded again. The check covers its words, rows, title and author, picture (aspect and quadrant colours, not blank), sound (length, pitch, channels, tags), video (size, length, a frame), archive entries, font family and glyphs, page count and size.
  - The run covers:
    - all 465 offered pairs;
    - 320 X → Y → Z chains, sampled with a seed from 3,895 so that every format that has onward targets (51 of 52) is a middle step at least twice;
    - a truncated, a mislabelled and an empty file for each input format, 168 cases;
    - 10 conversions clicked through the screen, Download included.
  - Before → after: pairs 456 → 465 of 465, chains 316 → 320 of 320, damaged inputs 116 → 168 of 168, screen 10 of 10. Removed targets: none. Still failing: none.
  - Fixed:
    - A rotated JPEG (EXIF orientation 6) came out sideways as WebP, AVIF, GIF, TIFF, BMP and QOI. These formats have no orientation tag viewers honour. The image encoder now turns the pixels upright for them and keeps the tag for JPEG and PNG (`oxi-image` `encode.rs`).
    - PDF, PPTX and ODP to SVG gave only page 1. A new `render.to-svg` tool (`oxi-render`) writes one SVG per page, with a Pages option (`1-3, 7`). A PDF uses `pdf.to-svg`, which already did every page. Both get the Pages box.
    - Pictures were missing from `pdf.to-svg` output: each `<image>` was 1×1 inside a transform meant for the image's pixel size (`oxi-pdf` `svgout.rs`). This broke GIF, AVIF and BMP → PDF → SVG.
    - An empty file now gets `E-SITE-EMPTY-FILE`: "report.pdf is empty (0 bytes)…". Before, it went to the engine and came back with a raw message.
    - A file whose contents do not match its extension now says so: "The name of x.png says PNG, but its contents are plain text." Before, it said "no conversion route from txt to …".
    - Engine errors marked Corrupt (exit code 4) always read as a damaged-file message. Messages are full sentences, and "a MKV" now reads "an MKV" (`convert.js`, `simple-engine-wasm.js`).
  - Known gap: a spreadsheet's title and author are lost on every sheet route (10 pairs). The `Table` IR in frozen `oxi-core` has no metadata field. The suite reports these cases as gaps, not failures.
- Video editor, pro features (2026-12-19). The editor stays local and inside the shared frame; `dev/video-editor-pro.mjs` (in qa-all, 76 checks, about 55 s) uses the UI, then checks each exported file with ffprobe, sampled pixels and tones, and checks undo and redo.
  - Keyframes for position, scale, opacity and volume, with linear, ease in, ease out, ease in-out and hold. The inspector rows add a keyframe at the playhead, step to the previous or next one and set the easing. Moving a slider or dragging the clip in the preview while a property has keyframes adds or updates one. Diamonds show on the timeline clip. Splitting a clip shares its keyframes between the two parts.
  - Chroma key (green screen): green, blue or any colour, with strength, edge softness and spill removal. It runs in a WebGL shader (`video-fx.js`, falling back to the CPU) in both the preview and the export.
  - Colour: temperature, tint and 9 looks (warm, cool, vintage, teal and orange, vivid, faded, black and white, noir, sepia) on top of brightness, contrast and saturation. They use the same shader.
  - Captions: import SRT or WebVTT (tags removed, up to 5,000 cues, a plain message for a broken file), add a caption, edit captions as text clips on a Captions track, burn them in or leave them out, and download SRT or VTT from the Text panel or the Export dialog.
  - Time: speed ramps (montage, hero, bullet time, flash in, flash out, slow down), reverse (the export plays backwards using a backward frame cache, and the sound is reversed too) and freeze frame (the clip is cut and a still is held between the parts).
  - Voice-over: records from the microphone at the playhead while the video plays and adds the result as a voice clip. Music ducks under voice clips as well as under clip sound.
  - Export: frame rate (24, 25, 30 or 60), aspect ratio (16:9, 9:16, 1:1, 4:5) with Fit (bars) or Fill (crop), applied at export only; Fit all and Fill all in the Project tab; text animations zoom and typewriter; picture-in-picture corner presets.
  - Hostile input gets a plain message in about 0.1 s and nothing is stored: a 3 GB file of zeros, a truncated MP4, a ProRes MOV (named codec, code `E-VIDEO-CODEC`), a 17,000-pixel picture, a 6 MB caption file and a broken SRT. Nothing lands on the timeline. The limits are in `LIMITS` in `video.js`. A file is stored in IndexedDB only after it imports, so broken files are not kept.
  - Other suites still pass: shell 18, chains 13, frame 210, e2e 15, verify, ui 13, fixes 59, touch 18.
  - Known gaps:
    - `site/_headers` now sends `Permissions-Policy: microphone=(self)`, so recording works on the deployed site (the browser still asks first). Camera and location stay blocked.
    - Headless Chrome on macOS never answers `getUserMedia({audio})`, even with the fake-device flags. The test records a WebAudio oscillator stream instead. The editor's recorder, import and placement code is the same either way.
    - ~~Reversed clips play back in the preview by seeking, so they are choppy.~~ Fixed 2026-12-20 (7146df1e, 57edbfba): decoded ahead with WebCodecs, ~30 frames/s; without WebCodecs the preview holds its last frame between seeks.
    - ~~Sound under speed ramps and reverse plays tape-style.~~ Fixed 2026-12-20 (7146df1e): Keep pitch applies to ramps and reverse too.

- 2026-12-20 (dd052c07, f5a2b19f, 7146df1e, 57edbfba, de061bef; live as build 21215bdc9919):
  - Spreadsheet gradient and pattern fills: read from XLSX (linear at any angle, path, up to 8 stops; hatch and dot patterns as their tone), drawn on the canvas, written back as `<gradientFill>`, copied and pasted as CSS gradients, kept in sessions; a fill colour replaces a gradient and undo restores it. Printed (PDF) fills use the stops' average and the pattern's ink coverage. `sheet-editor-format` 278/278; three new `oxi-sheet` tests.
  - Video: smooth reversed preview, Keep pitch on ramps and reverse (see the video entry), rotated phone clips checked in reverse, and the no-WebCodecs fallback no longer shows black frames. `video-editor-pro` 91/91, `video-editor-fixes` 59/59.
  - Image: background removal on busy backgrounds with refine strokes and a box (see the image entry). `image-editor-pro` 154/154.
  - Full qa-all 40/40 in 51m58s. Verified live: image background section 30/30, video reverse and pitch 18/18, sheet-editor-format 278/278, convert-matrix all pass.
  - Note: `qa-all.mjs` ignores `BASE`; to test the live site run the suite scripts directly with `BASE=<url>`.

- 2026-12-21 (fbc6de81 … d137fa94; live as build 9127b28dc833):
  - Round 1 and 2 for every area, one commit each: audio (fbc6de81, b5752fcb), video (3c7d6c53, 8875de76), doc and PDF (e51418ac, c2a1dfa5), sheet (14a79b0f, 68f12bb0), engine (927bd3f8, cabcaa47), image (d26ae4ae), tools (a4c12b29), shell (035fed56). What each round added and what is left is in `docs/overhaul/<area>.md`.
  - `office-pdf` is now a secondary module, so PDF thumbnails load the 2.5 MB `pdf-render` instead of the 10 MB `office-pdf`.
  - Audio editor: one Esc clears the whole selection, the selected track included, so a second Esc leaves the editor (d137fa94).
  - qa-all now has 56 suites. A full run on a clean checkout of cabcaa47 passed 52 of them. The other four were `audio-editor-shell` (fixed in d137fa94, now 18/18) and three that need a local engine build or the `oxi` CLI, which a bare worktree doesn't have: `test-engine`, `offline-check` and `perf-check`. On d137fa94: `sheet-editor-round2` 169/169, `audio-editor-r2` 66/66, `audio-editor-e2e` 36/36.
  - Verified live: `editors-shell-check audio-editor` 18/18, `sheet-editor-round2` 169/169, `convert-matrix-extra` 48/48, `shell-ux` clean. The first live run of `editors-shell-check` after each fresh deploy crashed Node with no message and passed on the re-run. `pdf-editor-progress` proxies through a local http server, so it cannot run against the live site; locally it passes 19/19.
  - Deploy note: wrangler sees two Cloudflare accounts, so set `CLOUDFLARE_ACCOUNT_ID` to the oxibench account when deploying. Always stage with `stage-engine.mjs --out` as described under Deploy; copying `site/` as-is ships an unstamped service worker and the dev scripts.
  - Not committed: round-3 agents for every area stopped at the usage limit partway through. Their unfinished edits are still in the working tree and are not tested. Review them and test them before any commit.
- 2026-12-22 (8ac98f2b … da671558; live as build a8323b7ccf37):
  - The unfinished round-3 edits are reviewed, finished, tested and committed by area: engine (8ac98f2b), tools (8692fb96), shell (ded87698, 0ef75270), image editor (56bc21e8), video editor (2e22341d), PDF editor (dc715726). What each has and what is left is in `docs/overhaul/<area>.md`.
  - New: replace or remove a PDF's own pictures (removed picture data leaves the file), crop and page size, edit text inside drawings; the Extract images from PDF tool; add or subtract days in the Date calculator; XLS, DOC, PSD, TGA and PNM in the converter; bookmarks and list styles in DOCX and ODT.
  - Fixed: photo filters and the video editor's brightness, contrast and saturation did nothing in browsers without canvas filters (tested by turning the feature off in Chrome, not in Safari itself). "pdf to jpg" leads to the converter.
  - Fixed (da671558): a file dropped or pasted while an editor was still opening was lost without a message. The shell now holds it, says so, and hands it over; the editors wait until the last session is restored before they take it. `editors-early-drop` covers all six editors, with and without a saved session. This was also behind the first-live-run failures of `editors-shell-check`, together with the test looking for the back button too early.
  - Checked: all suites locally except `test-engine` (needs the `oxi` CLI), `image-editor-features`, `-touch`, `-large`, `-e2e` and `pdf-editor-progress`. `qa-sweep` had 5 failures out of 6541, fixed and rechecked in part (297/297), not as a full second sweep. After da671558: 26 editor and shell suites pass. Live: `editors-shell-check` video and audio 18/18 on the first run after the deploy, `editors-early-drop` 40/40, `pdf-editor-crop` 22/22.

- 2026-12-22, copy, code and editor pass:
  - Copy: text shortened or removed on every page (a1dafd04); about 2,000 words fewer, warnings about data loss kept.
  - Audit (`docs/overhaul/audit-2026-12-22.md`; engine results in `rust-audit.md`): each finding checked, valid ones applied. Security and privacy: PDF redaction removes form values and hidden text copies; metadata stripping covers comments, tracked-change authors, content credentials. Site: one ZIP and CRC module, one storage module for all editors, text and PDF tool code loads on first use, Cancel reaches the running step, dead code removed.
  - Editors: `store.js` (storage) and `frame.js` (home, Recent, status, leave question) serve all six. Suites: `editor-save` 54, `editor-frame` 210.
  - New tool: Split vocals and instruments (`docs/overhaul/stem-splitter.md`).
  - UI pass: every screen listed in `docs/overhaul/screens.md`; desktop app compared there, with a recommendation.
  - Kept on purpose: `glyph_outline` and `missing_links` (tests use them), the worker's own CRC (it runs without the page's scripts), separate strip and CFB code per format family (families must not import each other).

- 2026-12-22, desktop app and second UI pass:
  - Desktop app (`crates/oxi-desktop`, `docs/desktop.md`): the web app in a native window on the native engine, with real files (Save writes back), Batch, watched folders, the model store of the `oxi` command line, and Apple Vision. The page's side is `site/desktop/`; the website never loads it. `desktop-page` 51.
  - A save never drops something quietly: a file with parts an editor cannot keep (macros, signatures, tags, exact text layout, lossy formats) is saved as a new file, with the reason.
  - UI pass, second round (`docs/overhaul/screens.md`): screens in their used states, with fixes in every editor; `used-states` joins qa-all.
  - `editor-save` sometimes stalled after its crash step. Cause: in Chrome a crashed tab takes the service worker's process with it, and the next tab can wait on the dead worker before any page code runs. The test opens the address again, as a person would; the work comes back each time.

## Known gaps and next priorities

- HEVC video: the engine has no pure-Rust decoder. Grab frame, Extract frames and Make GIF fall back to the browser's own decoder (Safari; Chrome or Edge on macOS and Windows) and say so; elsewhere they explain which browsers can. Stills (Grab frame, Extract frames at times) come straight from the browser's decoder, within ~2 dB PSNR of ffmpeg's own decode against the true test pattern; GIFs get lossless APNG frames and every-Nth-frame extraction takes the browser's stills of those frames; no frame tool goes through a lossy copy any more.
- Verified: 10-bit HLG HDR HEVC (what iPhones record by default) works through the browser decoder, tone-mapped with correct colours (test-engine). Not verified: real phones. Device access (Settings › Integrations › Devices) was off, so touch is tested only by emulation in headless Chrome.
- Spreadsheet title and author: the `Table` IR in frozen `oxi-core` has no metadata, so XLSX and ODS lose them on every conversion (`convert-matrix` lists them as known gaps). Fixing this needs a contract change.
- zip → tar.gz routes: the engine names outputs from `FormatId` in frozen `oxi-core`; the site renames them (`.tar.gz`, `.tar.zst`, `.tar.xz`, `.tar.bz2`).
- Download size: the pdf-render, pdf-office, office-pdf, video, ml and all modules are each over 3 MB gzipped. They load only when a tool needs them and are cached after, but a first run on a slow line takes a while.
- Home blocks (Studio, Popular, categories) stay invisible until simple.js has filled them (at most 4 s) instead of reserving fixed heights; measured CLS is 0, so this stays.

## Resume after restart (written 2026-12-17)

The working tree holds all in-progress work; a copy is on branch `wip/overhaul-snapshot` (not on main).
`/private/tmp` is wiped by a reboot: agent fixtures and screenshots are regenerated by their scripts;
the Cloudflare staging dir and wrangler install must be recreated before deploying.

Agents running at restart. Resume each by continuing its own T3 child thread (keeps its context), telling it
the machine restarted, to re-check the files it owns, regenerate fixtures, and finish its brief:

| Agent | Model | Child thread id |
| --- | --- | --- |
| Shell + design system | Opus | thread:delegated-task:command%3Amcp%3Aa2b050c8-fe45-4a1e-9c44-47d37e657b1d%3Adelegate-task%3Af11b85c0-8e8a-4034-acda-b34ab15e4e5a |
| Universal converter + matrix | Opus | thread:delegated-task:command%3Amcp%3Aa2b050c8-fe45-4a1e-9c44-47d37e657b1d%3Adelegate-task%3Ab5d20ed1-78e2-4a64-b637-7aafa2b0892b |
| PDF editor | Sonnet | thread:delegated-task:command%3Amcp%3Aa2b050c8-fe45-4a1e-9c44-47d37e657b1d%3Adelegate-task%3A46d56caa-9da2-45dc-8ef5-bf593435ad2d |
| Image editor | Opus | thread:delegated-task:command%3Amcp%3Abd333e0b-01b0-4ed2-a168-af9768727c3f%3Adelegate-task%3A5fa3f062-2678-49ba-a711-d65278b64041 |
| MP3 encoder (crates/oxi-audio) | Opus | thread:delegated-task:command%3Amcp%3Aa1bef709-caa8-42c9-b51f-b30d0fae581a%3Adelegate-task%3A719e9dd2-6538-4845-9c2b-1fdacceb237e |
| Audio/video editor gap fixes | Sonnet | thread:delegated-task:command%3Amcp%3Aa1bef709-caa8-42c9-b51f-b30d0fae581a%3Adelegate-task%3Ae0da3abc-6de7-4c6d-af77-469d6ff8aa2a |

After they finish: add `ctx.close` + full-height `.sx-editor-mount` for editors if the shell did not, commit
each workstream after verifying it, clean `target/*/incremental` and finished scratchpads, then Phase 2
(migrate all tools to the workbench API) and Phase 3 (full QA).

## Phase 2 brief (shared by every Phase 2 agent)

### Context
Oxibench web app, static vanilla-JS site in `site/` (no build step, no framework, no CDN; CSP in `site/_headers`). Read `site/DESIGN.md` first — §3 (tool workspace + `ctx` API + required states), §5 (shell), §7 (quality bar). The new shell (`site/simple.js`) gives every tool page the same frame: main column = input on top, output below; right rail (≥ 860 px workbench) = options → primary action → About; stacked on narrow screens with a fixed bottom action bar. Engines still on the legacy `ctx.panel` path render everything into the main column, so those tools look inconsistent (options in the main column, duplicate sample buttons, run buttons in random places, results not using the standard result list).

### Your job (Phase 2 of the overhaul)
Migrate **every tool in your file** onto the new `ctx` API and make each one genuinely good and correct:
1. Layout: `ctx.input` (with `ctx.fileDrop` for file tools — one drop zone, with accept chips and "Try a sample" wired to a real generated sample), `ctx.options` for settings, `ctx.action` for the one primary action (or none for live tools that update as you type), `ctx.output` + `ctx.results` for file outputs (thumbnails, before→after size, Download, Download all, Use in…), `ctx.status` for feedback, `ctx.prefs` to remember options, `ctx.onCleanup` for listeners/timers/workers/object URLs. Remove every `ctx.panel` use. Use only the field helpers in DESIGN.md §3 (`.sx-field`, `.sx-row`, `.sx-seg`, `.sx-check`, `.btn…`, `.sx-msg--…`, `.sx-meter`, `.sx-kv`); no new one-off styles unless unavoidable (then add them to your own file's injected styles or tell me).
2. States: empty, loading the engine (bytes), working (busy + progress + Cancel for long runs), success, error (one plain sentence + code, never a stack trace). Accept `ctx.file`/`ctx.files` (tool opened with a file from home / "Use in…") and start immediately with them.
3. Correctness: run every tool with real inputs (generated in code — never the user's files) and verify the output for real (decode it, check dimensions/bytes/text/hash against known values). Fix every bug you find. Edge cases: empty input, huge input, wrong file type, unicode, multiple files, cancel mid-run. No dead buttons, no fake features: if something cannot work, remove it or make it work.
4. Quality of life where it fits: sensible defaults, live preview where cheap, keyboard (⌘↵ comes from `ctx.action`), copy buttons for text output, paste support.
5. Responsive and themes: check each tool at 390 px and 1440 px in light and dark — no horizontal overflow, no clipped controls, touch targets ≥ 40 px.

### Tests you leave behind
Write `site/scripts/dev/tools-<area>.mjs` (CDP against headless Chrome for Testing at `~/Library/Caches/ms-playwright/chromium-*/chrome-mac-arm64/`; see `site/scripts/dev/shell-cdp.mjs` and `shell-ctx.mjs` for helpers you can import) that opens **every tool in your file** via `#/t/<id>`, feeds it a real input, runs it, and checks the real output, plus: no `ctx.panel`-style legacy markup left (`.sx-panel` count 0), no console errors, no horizontal overflow at 390 px. It must pass at the end. Serve with `PORT=<your port> node site/scripts/serve.mjs`.

### Rules
- You own only the files named below plus new `site/scripts/dev/tools-<area>*.mjs`. Several agents edit other files right now: do not edit `simple.js`, `simple.css`, `styles.css`, `index.html`, `simple-catalog.js`, other engine files, `editors/*`, `convert.js`. If the shell or catalog needs a change, list it precisely in your report (or, for a blocking shell bug, describe the minimal fix).
- No git commands. Do not build Rust (the wasm engine in `site/engine/` is already staged). Never use the user's real files; generate fixtures. Delete your screenshots and temp files at the end.
- Final report: tools migrated (count/ids), bugs found and fixed (one line each), anything not done and why, test script name and its result (N/N), changes needed in files you don't own.

## Deploy

**Since 2026-12-23: run `server/deploy.sh`** (`--stage` only makes `target/site`). It stages the site, updates the database tables and deploys the Worker in `server/`, which serves the site and answers `/api/*`, `/download/*` and `/stats`. See `server/README.md`. The steps below explain what the staging does.

Written 2026-12-17 with Phase 3 (offline + performance). Verified by running the commands below into a scratch folder (141 MB, 46 files precached, no file over 25 MiB) and by serving that kind of folder in `site/scripts/dev/offline-check.mjs` (70/70) and `perf-check.mjs`.

The site is static. `site/engine/` is never committed (`site/.gitignore`); the deploy folder is `site/` plus an engine staged next to it. Nothing here uploads anything.

1. Build the engine once (needs the Rust toolchain, `wasm-bindgen-cli`, `wasm-opt`): `cd crates/oxi-wasm && npm ci && npm run build`. It writes `crates/oxi-wasm/dist`.
2. From the repo root, make the deploy folder (this is what `.github/workflows/pages.yml` does, so CI already matches):

   ```sh
   rm -rf _site && mkdir -p _site
   cp -r site/. _site/
   rm -rf _site/scripts _site/engine _site/.gitignore _site/*.md
   node site/scripts/stage-engine.mjs --out _site/engine
   find _site -type f -size +25M -print        # must print nothing (Cloudflare's per-file limit)
   ```

   `stage-engine.mjs --out <dir>` does three things when `<dir>` is not `site/engine`:
   - copies `dist/{js,modules,fonts,manifest.json}` into `<dir>`; the 40 MB `all` module is stored gzipped (`--drop-all` leaves it out);
   - gives every module, glue file and font pack a content hash in its name (`modules/oxi_pdf_bg.8ef607a87a.wasm`) and rewrites `engine/manifest.json` to match, so `_headers` can mark them `immutable` for a year;
   - stamps `<site>/coi-sw.js` (`<site>` is the folder above `--out`, or `--site <dir>`): `BUILD` is a hash of every shipped file, `PRECACHE` lists the ~46 shell files (no engine modules, no editors, no fonts). Run it last, after any other file is copied in (for example `install.sh`), so the build id covers them.
3. Upload `_site` as the static assets of the Cloudflare Workers project (or GitHub Pages: `actions/upload-pages-artifact` with `path: _site`). Cloudflare reads `_site/_headers` (CSP, COOP/COEP, cache rules). GitHub Pages ignores `_headers`; `coi-sw.js` then adds the isolation headers itself.
4. After deploying, open the site once online, then switch the network off and reload: the shell and every tool page must open. Run `node site/scripts/dev/offline-check.mjs` and `node site/scripts/dev/perf-check.mjs` before a release; both stage the site the same way and fail on a regression.

What a release does for visitors: `coi-sw.js` changes with every build, so the browser installs the new worker beside the old one. The open tab keeps a consistent set of files and shows "New version available. Reload"; Reload (or closing every tab and opening the app again) switches to the new build and deletes the old shell cache. Engine files keep their names when their content is unchanged, so an update does not download them again. Old engine files are removed when the new `manifest.json` no longer names them.

Local development is unchanged: `PORT=8128 node site/scripts/serve.mjs` serves `site/` with `BUILD = "dev"` (network first, no precache), so edits show at once. `node site/scripts/stage-engine.mjs` without `--out` stages into `site/engine/` with plain names and leaves `coi-sw.js` unstamped.
