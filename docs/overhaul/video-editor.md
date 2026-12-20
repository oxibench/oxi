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
