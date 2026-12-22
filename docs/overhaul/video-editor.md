# Video editor overhaul (2026-12-20)

Goal: the editor people choose over CapCut's web editor and Clipchamp for everyday edits.
Owner files: `site/editors/video*.js`, `site/editors/video.css`, `site/editors/timestretch.js`, `site/scripts/dev/video-editor-*.mjs`, `site/scripts/dev/editors-fixtures.mjs`.

## Baseline (before this round)

`video-editor-pro` 91/91, `video-editor-fixes` 59/59, `video-editor-touch` 18/18 (BASE on port 8340).

## Audit: problems and missing features, by user value

Evidence comes from using the editor in headless Chrome (1440×900 and 390×844 touch) and reading the code.

1. **No project files.** Work lives only in this browser's IndexedDB: no backup, no moving to another device, no handing an edit to someone. (Clipchamp and CapCut keep projects in an account.)
2. **Shortcut gaps against Premiere / CapCut.** No ⌘C / ⌘X / ⌘V for clips, no paste attributes, no Q / W (trim to playhead), no ⌘B (CapCut split), no ⌥← → nudge, no `\` fit. The key handler had none of them.
3. **Export presets for social platforms** are missing: a TikTok, Reels or Shorts export means setting aspect, resolution, frame rate and quality by hand, with no warning when the clip is longer than the platform takes.
4. **No blurred background fill** ("Canvas: blur" in CapCut): a landscape clip in a 9:16 project gets black bars.
5. **Fades are only sliders in the inspector**: no fade handles on the timeline clip itself (CapCut and Clipchamp both drag fades on the clip).
6. **No one-click motion for photos** (Ken Burns zoom and pan): the only way is four keyframes by hand.
7. **Text templates show "Aa" only**, no preview of the style or the animation; no word-by-word caption animation (the most-used social caption style).
8. **No loudness tools**: no "normalize" for quiet clips and no level meter while playing.
9. **4K and long phone clips**: the preview decodes the full-size file in a `<video>` element; no proxy.
10. **Keyframes cannot be moved** on the timeline (the diamonds are decoration).
11. **No rubber-band selection** on the timeline; multi-select is Shift-click only.
12. **Music beats**: no way to cut on the beat (CapCut has beat markers).

## Done

### 1. Project files (`video-project.js`, new)
- **Save project file (with media)**: a plain ZIP (`<name>.oxivideo`): `project.json` and the media under `media/`, stored byte for byte (no recompression, CRC-32 streamed). Any unzip tool opens it. Unused media is left out. Over 4 GB (no ZIP64) it says to save without media.
- **Save without media**: `<name>.oxivideo.json`, a few KB. Opening it marks every file missing in the media bin ("Import red.mp4 again to link it"); importing the same files (name and size) links them again under the same ids, with no duplicates. The same relinking now works for files missing from browser storage.
- **Open project file**: from the header's More menu ("Project and more"), the Project panel, the empty state, or by dropping a `.oxivideo` file. Asks before replacing work; opening is not an undo step; media is stored in IndexedDB for the next visit.
- **Hostile files**: the JSON is rebuilt field by field from known keys (finite, clamped numbers; known enums; `#rrggbb` colours; id pattern; at most 20 000 clips, 200 tracks, 2 000 media, 2 000 ZIP entries). Deflated entries are inflated with a cap and refused when they unpack past their stated size. Garbage, cut-short, wrong-ZIP, bad-JSON, other-program, deflate-bomb and 60 000-entry files all get a plain message in about 0.1 s and the open project stays.

### 2. Shortcut parity (`video.js`, `video-panels.js`)
- ⌘B splits (CapCut); S still does. ⌘K is left to the shell's palette.
- Q / W trim the start / end of the clip under the playhead (or the selected one) to the playhead (Premiere, CapCut). On the main track the gap closes and the playhead moves to the new start; on other tracks the clip keeps its place.
- ⌘C / ⌘X / ⌘V copy, cut and paste clips. Pasted overlay, text and audio clips land at the playhead (keeping their spacing) on a free track; main-track clips go in after the clip under the playhead. Media that was removed is skipped with a message. ⌘C in a text field still copies text.
- ⌥⌘V pastes attributes: look, colour, key, framing, opacity, fades, volume, and for text the whole style (not the words or the timing).
- ⌥← → nudge selected clips one frame (⇧ for ten); a selected main-track clip swaps places with its neighbour (keyboard reordering).
- `\` or ⇧Z fits the timeline. The shortcut sheet lists all of it; the long-press / right-click menu gains Copy and Paste.

### 3. Export presets, size limit, platform warnings (`video-panels.js`, `video-export.js`)
- **“Made for”** row at the top of the export dialog: YouTube (16:9 1080p high), Shorts / Reels / TikTok (9:16 1080p high), Instagram feed (4:5), Square, X (720p), Small file (720p, under 25 MB). A preset sets aspect, resolution, quality and the size limit; changing a setting by hand clears it. Closing and opening the dialog keeps it.
- **Frame the video**: when the export aspect differs from the project's, landscape clips get blurred bars (default), black bars, or fill-and-crop.
- **File size limit**: none / 10 MB (Discord) / 25 MB (email) / 100 MB / custom. The bitrate is worked out from the length; the encoder is asked for constant bitrate. If the file still comes out over, it is encoded again at a lower bitrate, and when the browser's encoder will not go lower (its quality floor on busy footage) at the next smaller resolution. The result names the size used. MB here are the same 1024² MB the dialog prints.
- **Warnings** in the summary: over 3 min for Shorts / Reels, over 2:20 for X, and “bitrate very low for this size”. The summary (size estimate) sits in the dialog's footer and stays in view.

### 4. Blurred background (`video-core.js`)
- `bgBlur` on main-track clips that fit (not fill): a cheap blur (1/16-size canvas, upscaled) of the clip itself, darkened, behind it. Shared by preview and export. Inspector checkbox, “Blur bars” for every clip in the Project panel, and the export's “blurred bars”.

### 5. Fade handles on clips (`video-timeline.js`)
- Small handles at a clip's top corners: drag inwards to fade in or out, snapping to 0.1 s, with a tooltip (“Fade in 0.8 s”). Pictures fade the picture, audio clips the sound, video with sound both. One undo step. On touch they appear on the selected clip only (bigger target).

### 6. Motion (Ken Burns) (`video-core.js`, `video-panels.js`)
- Inspector “Motion”: zoom in, zoom out, pan left / right / up / down, eased over the clip; badge on the clip. Pictures get “Zoom every picture (slideshow)”, alternating in and out.

### 7. Text and transition previews, word-by-word captions (`video-core.js`, `video-panels.js`)
- New text animations **Word by word** (words pop in in time) and **Karaoke** (whole line, the current word in a highlight colour, picker in the inspector). New presets Word pop, Karaoke, Neon, Typewriter.
- Every text preset shows a preview drawn by the video's own text renderer; it plays its animation on hover or focus (not with reduced motion).
- Every transition button shows the transition drawn by the compositor between two sample pictures, playing on hover or focus.
- Captions panel: **Caption animation** (plain, fade, pop, word by word, highlight words) for every caption at once.

### 8. Box selection (`video-timeline.js`)
- Dragging on empty track space draws a box and selects every clip it touches; ⇧ / ⌘ add to the selection. A plain click still moves the playhead and clears the selection. Touch keeps one-finger pan.

### 9. Loudness (`video-core.js`, `video.js`, `video-panels.js`)
- `V.loudness`: integrated loudness per ITU-R BS.1770-4 (K-weighting for any sample rate, 400 ms blocks, absolute and relative gates). It reads −20.0 LUFS for the standard 997 Hz sine at −20 dBFS and matches ffmpeg's `ebur128` on the test files to within 0.1 LU. A mono clip counts 3 dB louder, because it plays on both speakers.
- Audio panel **Even out loudness of every clip**: clip sound and voice go to −16 LUFS, music under clips with sound to −24 LUFS. Volume keyframes scale along. One undo step. The message says how many clips changed, which ones were too quiet even at 200 % and which were silent.
- Inspector: “Loudness −24.8 LUFS at this volume” and **Normalize** for one clip; **Even out loudness** for several selected clips.
- **Level meter** under the time while playing: peak with a hold, green / yellow / red, and an outline when the mix gets near clipping (above −1 dBFS).

### 10. Beats (`video-core.js`, `video.js`, `video-panels.js`, `video-timeline.js`)
- `V.beats`: an onset curve (low band weighted for kick drums), tempo from autocorrelation (60–180 BPM), and a beat grid placed where the onsets line up, each beat nudged onto its peak. Synthetic kick and hat tracks at 90 / 100 / 120 / 140 BPM come out within 7 ms. A steady tone or silence gives “No clear beat” rather than an invented grid.
- Inspector for clips with sound: **Mark the beats** (every beat, every 2, every bar). Beat markers are light ticks on the ruler. Snapping already uses markers. The Project panel sums them up (“24 beat markers · Remove”). Project files keep them.
- Audio panel **Cut to the beat**: each main-track clip ends on the first beat marker at least 0.5 s after it starts. Pictures take any length; videos end on the last beat their footage reaches. One undo step.

### 11. Fast preview copies for 4K (`video.js`, `video-panels.js`)
- Measured first, in Chrome on a 12 s 4K H.264 clip: the original seeks in a median 113 ms (p90 171 ms); a 720p copy seeks in 11 ms (p90 19 ms). The copy took 1.4 s to make.
- Clips above 1080p get a 720p copy (`toH264`, loaded on demand), made one at a time in the background, with progress in the media bin. The preview element uses the copy; the export always decodes the original (checked: a 4K export keeps a 2-pixel checkerboard that the copy turns grey). Project panel: **Fast preview copies of 4K clips** (on by default, remembered in this browser). Copies are not stored, so they are made again on the next visit.

### 12. Keyframes on the timeline (`video-timeline.js`)
- The ◆ diamonds can be dragged. This moves every property's keyframe at that time together, snapping to frames and to the playhead; the playhead follows, so the preview shows the frame. A click goes to the keyframe and ⌥-click deletes it. A keyframe dropped on another of the same property replaces it. On touch, the diamonds of the selected clip respond.

### Fixes found along the way
- Reopening the export dialog dropped a preset's resolution while the preset still showed as chosen.
- Size limits are in the 1024² MB the dialog prints, so “2 MB” and the file size agree.
- The touch fade dots covered the middle of narrow selected clips, so a finger drag there set a fade instead of moving the clip. The dots now appear only on clips wide enough to leave the middle free, and they are shorter.

## Verification

All on port 8340, headless Chrome with `--mute-audio`:

- New suite `site/scripts/dev/video-editor-everyday.mjs`: **161/161**, about 110 s. Sections: `keys`, `project`, `sound`, `beats`, `proxy`, `phone`, `export`, `looks`; run some with `--only a,b`. The fixtures are made with ffmpeg in a scratch folder.
- `video-editor-pro` 91/91, `video-editor-fixes` 59/59, `video-editor-touch` 18/18, `video-editor-e2e` 15/15, `video-editor-verify` all passed, `video-editor-ui` 13/13, `editors-shell-check.mjs video-editor` 18/18.
- fixes' “J: reverse at 1×” timing check failed once (−1.43 s/s) while the machine was busy. It passed on the next two runs.

## Left / known limits

- Project files over 4 GB of media need ZIP64; they are refused with a message.
- Preview copies are made again on each visit; they are not stored in IndexedDB.
- The level meter shows the peak of the mix, not short-term loudness.
- Beat detection is tuned for music with a pulse (kick or clicks). Rubato or beatless music gets “No clear beat”. “Cut to the beat” does not move transitions to the beat.
- A size limit on footage too busy for the encoder steps down resolution as far as 480p. Below that it warns that the file is over the limit.

# Round 2 (2026-12-21)

Goal: beat CapCut web and Clipchamp on everyday jobs. Port range 8390-8399. New suite: `site/scripts/dev/video-editor-studio.mjs`.

## Audit (headless Chrome, 1440×900 and 390×844, light and dark)

Round 1 already has keyframe easing presets, speed-ramp presets, freeze frame, reverse, chroma key with a spill slider and PiP corner buttons. The UI renders cleanly in both themes and at phone width. What is missing or weak, by user value:

1. **Timeline slows down with many clips.** 220 clips: every drag frame rebuilds every clip element and repaints every filmstrip; a full render costs 16.5 ms and dragging an overlay produced 38 long tasks of up to 122 ms (CPU profile: `drawArtNow` 1080 ms, forced layout in `laneW`/`clientHeight` 473 ms over one 40-step drag).
2. **No colour grading beyond presets**: no curves and no way to load a LUT (.cube), which is how creators share a look.
3. **No split-screen layouts** (side by side, top and bottom, three or four up). PiP is only corner presets.
4. **Chroma key spill removal greys the edge** (it mixes towards luma), and the key colour cannot be picked from the picture.
5. **"Cut to the beat" ignores transitions**: a crossfade centres a quarter of a second off the beat.
6. **No title templates** for intros and outros (several layers that animate together); only single text presets.
7. **Keyframe easing is five fixed curves**: no overshoot, bounce or custom curve, and no picture of the curve.
8. **The level meter shows peak only**, not short-term loudness (what platforms measure).
9. **Preview copies of 4K clips are made again on every visit.**
10. **One export at a time**: making a 16:9, a 9:16 and a small copy means three trips through the dialog.
11. **No stabilisation** for shaky phone footage.


## Round 2: done

### 1. Timeline with hundreds of clips (`video-timeline.js`, `video.css`)
- Clip elements are kept between renders, keyed by a signature of everything they show except their place; a clip whose look did not change only gets `left` / `width` updated (compared with what was written last, not read back). Track rows are kept too.
- Filmstrips and waveforms are repainted only when their slice or content changed (a key per canvas), and every height is read before anything is written, so painting forces no layout per clip.
- The lane width and the ruler's theme colours are read once per render, before DOM writes; the playhead and snap line take their height from CSS. `contain: strict` on clips.
- Measured (suite `perf`, main-thread task time per drag step, 240 clips): trim 54 → 17–20 ms (11 clips: 9–10 ms), fitted drag 70 ms with 38 long tasks → 15 ms with none; a render with nothing changed 16.5 → 0.4 ms. Selecting a clip keeps 238 of 240 elements.

### 2. Curves and LUTs (`video-grade.js` new, `video-fx.js`, `video-panels.js`, `video.js`, `video-project.js`)
- Inspector “Curves and LUT”: a tone-curve editor (All / Red / Green / Blue; click to add, drag, drag past a neighbour or double-click to remove; ← → ↑ ↓ and Delete on the keyboard), six curve presets, Reset.
- **Load .cube LUT** (button, or drop / import a `.cube` anywhere): goes on the selected clips, or every main-track clip when none is selected; LUT chips to switch; intensity slider; Remove LUT. The same table imported twice is kept once; at most 32 per project.
- The parser takes LUT_3D_SIZE 2–65 (above 33 resampled to 33³), LUT_1D_SIZE (turned into a 3D table), DOMAIN_MIN/MAX, LUT_3D_INPUT_RANGE, TITLE and comments; it refuses wrong row counts, non-finite numbers, binary data, bad sizes and domains with a plain sentence (E-VIDEO-LUT). Files over 16 MB are refused before reading.
- One shader pass: key → temperature/tint/look → curves (256×1 table) → LUT (slices in a 2D texture, trilinear, highp) mixed by intensity. The CPU fallback does the same maths (GPU and CPU agree within 1 level).
- Project files keep LUTs (base64 of the 8-bit table, length checked against the size) and curves; damaged ones are dropped.
- Suite `grade` 38/38: exported greys follow the curve; a red curve moves only red; a swap LUT turns exported red into blue and orange into azure; 50 % mixes half way; a 33³ LUT matches ffmpeg `lut3d` on a test pattern within 1.2 levels on average; 12 hostile .cube files and a 17 MB one are refused.

### 3. Split-screen layouts (`video-core.js`, `video.js`, `video-panels.js`, `video-project.js`)
- Inspector “Position and size” (one clip) or “Split screen” (several clips selected): Side by side, Top and bottom, Three (one large left), One big plus two, Grid of four. Gap None / Thin / Wide, Rounded corners, “Full frame again”.
- A clip gets a cell (`box`, frame fractions). It covers the cell edge to edge (cropped, never letterboxed) and is cut to it, rounded if asked; position keyframes and motion pan inside the cell. Clicking a cell in the preview selects that clip.
- Main clip first, then overlays by track. When the chosen clips sit one after another on the main track, the later ones move onto overlay tracks at the first one's start, so they play together; the main track closes up. One clip alone is told how many cells are empty.
- Project files keep cells, clamped inside the frame. Undo restores the whole layout.
- Suite `layout` 17/17: the export shows red left / blue right, then red above / blue below, then four colours in their quarters; a square clip fills its 16:9 cell; the gap and rounded corners show the background.
- Test fixture note: the colour fixtures are BT.709-tagged. Untagged SD H.264 is read as BT.709 by Chrome and BT.601 by ffmpeg, which turned pure green into 212.

### 4. Chroma key: pick from the picture, real spill suppression (`video.js`, `video-fx.js`, `video-panels.js`, `video.css`)
- **Pick from the picture**: the preview shows a crosshair; a click takes the clip's own colour there (the clip drawn alone, before its key and grading, 5×5 average), so a real-world screen (#2fb74a, not #00ff00) keys cleanly. Esc cancels. A click outside the clip changes nothing and says so. One undo step.
- **Spill suppression** no longer greys the edge. The key's main channel (green for a green screen, blue for a blue one) may not rise above the larger of the other two. What is taken away comes back as brightness on all three channels. Skin and yellow keep their colour; a green cast turns neutral at the same brightness. GPU and CPU paths agree exactly.
- Suite `key` 17/17, on the exported frames: the picked green becomes the background; skin stays within 5 levels; yellow stays; a spilled patch (132,172,101) exports as (158,159,126) at the same luma; with spill 0 it stays green. Blue screen: (100,110,180) becomes (105,115,115).

### 5. Cut to the beat with transitions (`video.js`, `video-core.js` exports `transDur`)
- The beat now marks the middle of a transition, where the two pictures are half and half. The outgoing clip runs on for half the transition. The incoming clip must still hold its own transition, and footage limits count the overhang. Clips without transitions behave as before.
- Suite `beats` 7/7: three clips with 0.6 s crossfades and beats every 1.5 s. In the export the 50 % frames fall at 2.992 s and 5.988 s (beats at 3 and 6), and the file ends at 9.000 s.

### 6. Intro and outro templates (`video-core.js` `TITLE_TEMPLATES`, `video.js` `addTitleTemplate`, `video-panels.js`)
- Text panel, “Intros and outros”: Big intro, Welcome, Chapter (intros, at the playhead), Thanks for watching, Credits (outros, ending where the main track ends). Each has 2 or 3 text layers that come in one after another, with their own animation, colours and pills. Each button shows an animated preview on hover or focus.
- The layers are ordinary text clips on free overlay tracks, all selected after insertion so they move together. One undo removes the template.
- Suite `titles` 10/10. The outro's layers start at 4.0 / 4.6 / 5.1 s and end at 8.0 s, and the video gets no longer. In the export at 4.5 s only the title shows; at 5.8 s the red SUBSCRIBE pill and the handle show too. Nothing shows before 4 s.

### 7. Keyframe easing: overshoot, elastic, bounce, custom curves, with a graph (`video-core.js`, `video-panels.js`, `video-project.js`, `video.css`)
- New easings: Smooth (sine), Overshoot, Elastic, Bounce. **Custom curve** is a CSS-style cubic Bézier kept on the keyframe (`b: [x1, y1, x2, y2]`, values −1..2 for overshoot). It starts from the shape the keyframe had.
- Under the keyframe rows, a graph shows the easing of the row last used (time across, value up, with room for overshoot). A custom curve has two handles to drag and four number fields. One undo step per drag.
- Splitting a clip keeps a custom curve on both halves. Project files clamp the handles; a custom curve without handles, or an unknown easing, turns linear.
- Suite `ease` 15/15: the exported dot's centroid follows Overshoot, Bounce and cubic-bezier(0.7, 0, 0.2, 1.3) within 5 px at 9 times, checked against reference functions written independently in the test. Overshoot passes its end point and comes back.

### 8. Short-term loudness meter (`video.js`, `video-core.js` `kWeights`, `video.css`)
- Next to the level meter: loudness over the last 3 seconds (BS.1770 short-term), e.g. “−14 LUFS”. It turns red above −9 and stays, dimmed, when paused.
- Exact K-weighting in Web Audio (two IIR filters with the libebur128 coefficients for the context's sample rate, shared with the offline meter). Then each channel's energy is summed over exactly the samples played since the last frame, using the audio clock, so no sample counts twice.
- Suite `meter` 7/7, against ffmpeg `ebur128` on the same file: −30.00 vs −30 and −14.98 vs −15. Between the two parts the 3-second window reads a mix.

### 9. Preview copies kept between visits (`video.js`, `video-panels.js`)
- The 720p copies of 4K clips are also written to the browser's private file storage (OPFS), keyed by media id and size. On the next visit they are read back, not encoded again. Total up to 2 GB; past that the least recently used copies are deleted first.
- Project panel: “N saved copies, X MB of 2 GB kept in this browser for next time” and **Clear saved copies**. Copies in use keep working until the editor closes. “New project” deletes them too, since they are copies of the old project's media.
- Suite `cache` 11/11: the copy is in OPFS at its exact size; closing and reopening the editor brings it back in 4 ms with zero encodes; with the cap set to one copy, the second 4K clip's copy replaces the first; Clear deletes and says how many; New project clears.

### 10. Export queue (`video-panels.js`, `video.css`)
- In the export dialog, **Add to queue** keeps the current settings as one file (“MP4 · 480×854 · 9:16”, “GIF · 320×180”) and up to 12 can be lined up. Each can be removed, or the queue cleared. **Export all N** then makes them one after another through the same export code, showing each file's state, name and size.
- Files are named apart: videos by preset or shape and size (`Trip-edit-9x16-480p.mp4`, `Trip-edit-youtube.mp4`), other formats by extension, numbered if repeated. Cancel stops the file being made and skips the rest; the list says “cancelled” and “not exported”.
- Suite `queue` 12/12: three files from one click. ffprobe reads 854×480 and 480×854 MP4s of 8 s and a 320×180 GIF; the vertical file shows the red clip in its middle. Cancelling mid-queue saves nothing more.

### 11. Stabilise (`video-transcode.js` `motionPath`, `video-core.js`, `video.js`, `video-panels.js`, `video-project.js`)
- Inspector “Stabilise” on video clips: **Steady shaky footage** and a Smoothness slider (Light / Medium / Strong), with a status line (“Measuring the shake… 40 %”, then “Steady. It zooms in 10 % to hide the moving edges.”).
- Measuring: every frame is decoded once (WebCodecs, up to 30 fps and 30 minutes) to a 256-px grey copy. The shift from the previous frame is found coarse to fine (half size, then full size ±2, then a sub-pixel parabola) over the middle of the picture. The result is kept per video in this browser, so the same video is never measured twice.
- Steadying: the path is smoothed with a Gaussian (0.2–2 s) that runs on along a fitted line past each end, so a pan stays a pan. The picture shows a slightly smaller window (zoom at most 25 %) that moves against the shake. The window is taken from the source before scaling, so it works the same in the preview, the proxy and the export.
- Limits: shake only (translation), no rotation or rolling-shutter correction. A clip whose frames this browser cannot decode says so.
- Suite `stab` 9/9 on a fixture with known shake and a slow pan: the measured movement matches the shake within 0.19 % of the frame per frame. The exported frame-to-frame jitter drops from 3.95 to 0.12 px. The pan survives (−0.026 to −0.031 per 2 s against −0.029 expected). Switching it off restores the original movement exactly.

### Round 2 audit fixes (1440×900 and 390×844, light and dark)
- Keyframe rows overflowed the inspector: the easing list was squeezed to 13 px on desktop and pushed the row 8 px wide on a phone. The easing now sits on its own line under the row and only appears once the property has a keyframe (without one it did nothing).
- The Chapter template was off-centre and the small label was hard to read. It is now “CHAPTER 01” centred over a serif title.
- Turning on Stabilise for a clip that was not measured yet (e.g. a project file opened in another browser) now starts the measuring from the inspector instead of waiting for the next import.
- No horizontal scroll in the inspector, transport or export dialog at either size; no console errors.

### Round 2 verification
New suite `site/scripts/dev/video-editor-studio.mjs` (default port 8390; `--only perf,grade,key,beats,titles,ease,meter,cache,queue,stab,layout`): 155/155 in 110 s. Every feature is checked on the exported file with ffmpeg/ffprobe (frame colours, positions, durations, loudness), not on the page.

Existing suites after the last change: everyday 161/161, pro 91/91, fixes 59/59, touch 18/18, e2e 15/15, verify ALL CHECKS PASSED, ui 13/13, editors-shell-check video-editor 18/18.

### Round 2: left / known limits
- Stabilise corrects shake (translation) only: no rotation, zoom or rolling-shutter correction.
- The export queue lives in the open dialog; it is not saved with the project.
- The live loudness meter needs Web Audio `IIRFilterNode` (all current browsers have it); without it the LUFS readout stays blank and the level meter still works.
- Auto-captions were not built in this round; they are in round 4 below.

## Round 3 (2026-12-21 and 22)

- The inspector has tabs (Edit, Colour, Audio, Speed, Motion); closed groups show what is set.
- Brightness, contrast and saturation did nothing in browsers without canvas filters (Safari), in the preview and in the
  export. They now go through the effects shader there (`canvasFilters()` in `video-core.js`). `video-editor-pro --only
  nofilter` compares both ways, GPU and CPU; not tried in Safari itself.

## Round 4 (2026-12-22): automatic captions

Text panel, Captions, **Auto captions** opens a dialog (`video-captions.js`, new; added to `HELPERS` in `video.js`).

- **Model**: Whisper tiny or base, spoken language or auto. A missing model shows the site's own card (size, licence,
  host, progress) from `OXI_WASM_BRIDGE.modelsPanel`; nothing downloads without a press. Language and model are remembered.
- **What is heard**: the whole project (default), without music (audio tracks not marked voice; offered only when there
  is also other sound), or the one selected clip. The editor's own mixer renders it (trims, splits, speed, offsets,
  mutes, volume, fades, ducking), a minute at a time, to 16 kHz mono, so sound times are timeline times.
- **Captions** (`V.captions.splitCaptions`, pure): sentences, then clauses, then even parts; at most 2 lines of 42
  characters (fewer on vertical video; full-width characters count 2); Chinese and Japanese are cut at word boundaries;
  time shared by length; 0.8 s or more; no overlaps; never past the end. Each segment is first tightened to where there
  is sound, and silent ones are dropped (Whisper invents words over silence). `[Music]`-style notes are dropped.
- They are ordinary caption clips (style, animations, SRT / VTT, burn-in) added in **one undo step**. With captions
  already there the dialog asks: **Replace captions** or **Add to them** (new ones only where there is room).
- **Cancel** ends the speech worker and leaves the project untouched; Esc does not throw a running job away. A new or
  opened project, or closing the editor, stops the run. Errors say what to do: no sound, no speech, too long (60 min),
  out of memory, timeline changed.
- Also fixed: the Captions section showed the word “null” when a project had no captions.

Verified by `video-editor-autocaptions.mjs` (PORT, default 8330; `--only pure,ui`, `--shots dir`): the splitting in Node
(English, Chinese, Japanese, Bangla), the rendered mix (offset, 2×, trim, split, mute, volume 0), and real Whisper tiny
runs on `say` speech (captions within 0.1 s of the words on this fixture; the check allows 1 s).

Left / known limits:
- Times come from Whisper's segments and a share by length inside them: approximate. There are no word times, so the
  word-by-word and highlight animations pace words by length.
- The engine reports transcription progress only late (for 150 s of sound, nothing until the end, 63 s in), so the bar
  is indeterminate; the dialog shows the length of sound, the time so far and a rough estimate.
- Word-by-word and highlight animations treat a line of Chinese or Japanese (no spaces) as one word.
- The out-of-memory and over-60-minute messages have no automated check. Base was not run; only its card was checked.
- Not tried in Safari, Firefox or on a real phone.

