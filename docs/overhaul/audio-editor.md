# Audio editor overhaul (2026-12-20)

Owner: audio-editor agent. Files: `site/editors/audio.js`, `site/editors/audio.css`, `site/scripts/dev/audio-editor-*.mjs`.

## Baseline (before this round)

smoke 3/3, e2e 36/36, features 45/45, fixes 37/37, touch 15/15, dsp all pass.

## Audit: problems and missing features, by user value

Everyday jobs: podcast clean-up, trimming songs, ringtones, voice memos, mixing.

1. **No noise reduction.** Only a hard noise gate, which keeps hiss under speech and chops word tails. Podcast and voice-memo job #1.
2. **Loudness normalisation misses its target.** Export normalisation is capped by the −1 dBFS sample-peak ceiling
   (`runExport`: "limited by the −1 dBFS peak ceiling"), so a dynamic voice track asked for −16 LUFS comes out several LU quieter.
   No limiter, no true-peak control, no loudness readout before export.
3. **No dynamics.** No compressor, no limiter, no gain-reduction meter: uneven voice levels cannot be evened out.
4. **EQ is three fixed bands** (200 Hz, 1 kHz, 4 kHz) with no curve and no high-pass (rumble removal is the most common voice EQ move).
5. **Fades are linear only.** No equal-power, exponential or S-curve shapes.
6. **Effects only apply to whole clips.** Audacity's "select a span, apply an effect" has no equivalent; no split at the selection edges.
7. **No silence truncation** (shorten long pauses), the main voice-memo and podcast time saver.
8. **No spectrogram view.**
9. **No regions or batch export.** Markers exist but cannot split an export; no per-region files.
10. **No ringtone preset, no M4A/AAC export.** iPhone ringtones need M4R (AAC in MP4).
11. **No recording.** The video editor records voice-over; the audio editor cannot record at all.
12. **No de-click, no de-ess.**
13. **No pitch shift** that keeps the length.
14. Touch: range selection needs a tool switch first; new controls must work with fingers (40 px targets).

## Work log

All 14 audit items are done. Each one has an automated check in `audio-editor-pro.mjs` (desktop and phone, headless, muted),
and the DSP cores have node-only checks in `audio-editor-fx.mjs`. Levels are measured with ffmpeg (`astats`, `ebur128`).

| # | Item | What landed | Check |
|---|------|-------------|-------|
| 1 | Noise reduction | STFT spectral gating in a worker (`DSP_LIB.denoise`): learned profile from a selected span ("Learn noise") or an automatic one from the quietest 10 % of frames. Amount and sensitivity sliders. With no real pauses (music, constant tone), the automatic profile is capped below the median and the panel warns instead of wiping the audio. | Automatic: hiss in the pauses −10 dB or more, tone within 1 dB. Learned: hiss −12 dB or more; undo turns it off. A held chord (fx suite) keeps its level and sets the warning |
| 2 | Loudness | Normalisation is gain followed by a true-peak look-ahead limiter at −1 dBTP, re-measured up to 3 passes, so −16 LUFS really comes out at −16. "Analyze loudness" in the project panel gives integrated LUFS, true peak and advice. | Analyze loudness matches ffmpeg `ebur128`; the podcast preset gives −16 LUFS and streaming −14 LUFS with true peak under −1 dBTP |
| 3 | Dynamics | Per-track compressor (threshold, ratio, attack, release, make-up, presets) with a live gain-reduction meter; its look-ahead is compensated so tracks stay in sync. Master limiter with a ceiling. | A 20 dB loud/quiet difference shrinks below 12 dB; a compressed track is not delayed; the meter moves while playing; +10 dB into the limiter stays under −1 dBTP |
| 4 | EQ | Six-band parametric EQ (low cut, bass, low mid, high mid, treble, high cut) on a drawn response curve: drag dots, wheel for width, band buttons and sliders for keyboard users, presets (voice, rumble, mud, bass, bright, phone). Old 3-band sessions upgrade. | Dragging a dot to 1 kHz +12 dB raises an exported 1 kHz tone by the band gain; the Telephone preset cuts 100 Hz by 15 dB or more; the curve has a screen-reader description; phone: a touch drag on dot 4 sets +9 dB |
| 5 | Fade shapes | Linear, equal power, exponential and S-curve for both fades, drawn on the clip and used in playback and export. | Halfway through a fade: exponential −30 dB, equal power −3 dB, linear −6 dB |
| 6 | Range editing | Split a selection into clips, fade the selection in or out, clean up part of a clip. | I splits the range into its own clip and selects it; an effect on it changes only the range; a fade over a selection is half level halfway |
| 7 | Shorten pauses | Renders the mix, finds pauses longer than a set length and shortens them with ripple; markers move with the audio. | Pauses of 2.0, 1.5 and 3.0 s become 0.4 s, a 0.5 s one stays; the words stay intact and in order |
| 8 | Spectrogram | Log-frequency spectrogram per clip (G), computed in the worker, drawn in tiles. | With G, the 440 Hz row is bright and 5 kHz is dark |
| 9 | Regions and batch export | Regions (⇧M or "Add region"), a list in the project panel, export of all regions or all marker spans as separate files in one zip. | ⇧M adds the range as a region; export by regions and by markers gives files whose lengths add up to the project |
| 10 | Ringtone and M4A | M4A (AAC via WebCodecs in MP4, priming measured and trimmed) and an M4R ringtone preset: 30 s, edge fades, −14 LUFS. Presets for podcast, streaming, lossless, voice memo, ringtone. | Ringtone: 30 s, faded in, M4R (AAC), decoded by ffmpeg with its level and start checked |
| 11 | Recording | Record button (⇧R) with a live level meter; raw input (no browser noise suppression or AGC); 24-bit WAV source on a new track at the playhead. | With a fake microphone: a new track at the playhead, the meter shows the level, the take holds the 440 Hz input |
| 12 | De-click, de-ess | AR-model click repair and a split-band de-esser, both in the clean-up section with status readouts. | Clicks gone (peak back to the tone) and the repaired tone within 0.03 of a clean sine; the inspector reports the count; the 7 kHz "s" is 6 dB or more quieter, the 200 Hz voice untouched |
| 13 | Pitch shift | Pitch slider (−12…+12 semitones) that keeps the length, through `timestretch.js`. | +12 semitones: 440 → 880 Hz, length stays 4 s; −5 with 1.25× speed: 329.6 Hz, 3.2 s |
| 14 | Touch | Hold, then drag selects a time range with no tool switch; a long-press without moving keeps its menu. The EQ dots work by touch. New controls are 40 px on coarse pointers. | Phone (390×844), CDP touch: hold-then-drag selects 0.5–1.5 s and closes the menu; a still long-press keeps the menu |

### Fixes found while testing

- A range being dragged snapped to its own previous end, so the end moved in 9–14 px jumps and stopped short of the pointer
  (mouse and touch). It no longer snaps to itself. Check: a slow 160-step drag ends within 1.5 px of the pointer (failed before).
- The automatic noise profile removed music and constant tones that have no pauses (found from a screenshot). Fixed as above.
- Escape now clears a selected track, so the project panel (loudness, regions) is reachable; the track panel also links to it.
- Second audit: the automatic noise profile judged "no pauses" by comparing the quietest frames with the median frame, so speech
  that is silent more than half the time (the common podcast case) got no noise reduction at all. It now compares with the
  90th-percentile frame. Check (fx): speech 30 % of the time, hiss −17 dB in the pauses (the old rule removed 0 dB).
- The touch help said "Range tool, then Learn noise"; it now describes hold-and-drag.
- The long-press haptic no longer logs a blocked `navigator.vibrate` error before the first tap.

### Suites

Run one at a time on port 8350, headless and muted:

| Suite | Result | Notes |
|-------|--------|-------|
| `audio-editor-smoke.mjs` | 3/3 | |
| `audio-editor-dsp.mjs` | all pass | |
| `audio-editor-fx.mjs` | 31/31 | node only, about 10 s; DSP checks for every new effect |
| `audio-editor-e2e.mjs` | 36/36 | |
| `audio-editor-features.mjs` | 45/45 | EQ case updated to the six-band editor |
| `audio-editor-fixes.mjs` | 37/37 | |
| `audio-editor-touch.mjs` | 15/15 | |
| `audio-editor-pro.mjs` | 48/48 | new, about 5 min; desktop and phone checks for all 14 items |

### Left over

- Noise reduction is spectral gating, not a learned model: steady hiss and hum go, but changing noise (traffic, chatter) does not.
- M4A/M4R export needs a WebCodecs AAC encoder. Where there is none (Firefox), the format is hidden and the ringtone preset falls back to MP3.
- Recording uses `ScriptProcessorNode` (deprecated but universal), not an AudioWorklet.

## Round 2 (2026-12-21)

Goal: beat Audacity and the online editors on everyday jobs. Fresh audit in headless Chrome (1440, 768 and 390×844, light and
dark): no overflow and no console errors. Gaps found: no volume automation, no echo or reverb, no karaoke or stereo width, no
crossfades, history only as undo, no tempo or beat grid, no ripple delete, `ScriptProcessor` recording, a fixed 1.5 px/s
minimum zoom (an hour-long file could not be seen whole), shortcut-sheet columns that did not line up between sections, and
no Record button on the empty screen.

### Built

- **Volume line (automation) per clip.** Points are stored in source time, so they stay on the sound when the clip is moved,
  trimmed, split, sped up or reversed. Between points the level is even in dB (exponential ramps, in the preview and the export).
  You can draw it with the volume tool (E or the tool strip): click to add, drag to move (⇧ for fine steps), double-click or ⌥-click
  to remove; on touch, tap, drag, or double-tap to remove. You can also type it ("Level at the playhead"). "Clear the line"
  removes it. The waveform is drawn at the line's level.
- **Auto-duck** (track panel, "Duck other tracks"). It renders the track on its own, finds where it is louder than a
  threshold, joins pauses shorter than about 0.65 s, and writes points on every other track's volume line (−N dB, 150 ms down,
  400 ms back up). The points can be edited like hand-drawn ones.
- **Automatic crossfades.** Where two clips on a track partly overlap, each one fades out as the other fades in, at equal
  power. The fades are drawn on the clips. "Crossfade overlapping clips" in the project panel turns this off.
- **Echo** (delay with feedback through a tone filter; presets Slapback, Echo, Long echo, Dub delay) and **reverb** (a seeded
  stereo impulse response: early reflections plus decorrelated noise that loses 60 dB over the decay and gets darker as it
  fades; presets Small room, Warm voice, Plate, Concert hall, Cathedral). The project grows to let the tails ring out. Auto
  export stays stereo when reverb is on.
- **Stereo width 0–200 %** (a mid/side matrix) and **Remove vocals (karaoke)**: L−R on both sides, with an optional mono
  lowpass at 150 Hz that keeps the bass and kick.
- **Effect chain per clip.** Every effect has an on/off switch and can be moved earlier or later within its group. Clean-up
  (de-click, noise reduction, de-ess, gate) runs offline, first. The live group (stereo, EQ, echo, reverb) runs after it.
  "Bypass all effects" (B, or the clip menu) compares with the original; fades and the volume line stay.
- **Adaptive noise reduction** ("Noise profile: Follow changing noise"). It tracks the noise by minimum statistics
  (8 sub-windows over about 1.5 s, bias 2.2) with a tonal cap, so a held note is not learned as noise. On noise that rises 24
  dB in 10 s, the late gap goes from −29 to −37…−44 dBFS, where the fixed profile leaves −29. A held tone loses 0.35 dB.
- **Tempo.** Onset detection by spectral flux at 200 frames/s, then autocorrelation with a 4-harmonic comb and a prior around
  120 BPM. The phase is refined to the steepest energy rise. Confidence is the mean-removed autocorrelation at the beat:
  noise and held tones give no tempo instead of a made-up one. Clicks and kicks at 75–140 BPM are measured within 0.5 BPM
  and 3 ms. The project panel adds Detect tempo (from the mix), a BPM field, ×2 and ÷2, the first-beat time, Show the beat
  grid (bar numbers on the ruler, beat lines on the lanes) and Snap to beats. In the clip panel, "Detect tempo" and "Change
  to N BPM" set speed = N / detected tempo with the pitch kept.
- **History.** Every step is named, including drags ("Move clip", "Trim clip", "Fade", "Volume line", "Move marker").
  ⇧H or the tool-strip button lists them: Start, the steps, then the undone steps greyed. Clicking any of them goes there.
- **Ripple delete.** ⇧⌫, the clip menu or the inspector: "Delete and close gap" pulls later clips on each track left by the
  deleted span; overlapping deleted clips are merged first. The clip menu also has "Select this and everything after" and
  bypass.
- **Recording through an AudioWorklet.** The page's CSP blocks blob modules, so audio.js is its own worklet module (it
  registers the processor when loaded in the worklet scope). On stop it waits for the last chunk. `ScriptProcessor` is the
  fallback when there is no AudioWorklet.
- **Empty screen:** a Record button; the empty overlay hides while recording; a "Press ? for keyboard shortcuts" hint
  (desktop).
- **Shortcut sheet:** columns line up across sections; it now lists E, B, ⇧⌫ and ⇧H, plus touch gestures for the volume line.
- **Long files:** the minimum zoom is now 0.08 px/s, so F fits a 3½-hour recording. A 60-minute MP3 opens in about 4.5 s.
  While scrolling, redraws take 0.2–0.7 ms (95th percentile) at whole-file and sample-level zoom, and no frame takes over
  50 ms.

### Fixes found while testing

- A second right-click within 0.9 s of a menu did nothing. That guard is now only for long-press, which opens the menu itself.
- Tempo detection named a tempo for steady noise; it now reports no beat when confidence is below 0.08.
- A beat right at 0 s came back as "first beat at one period" (bar numbers shifted by one beat); it is now 0.
- The empty-screen overlay stayed over the timeline while recording from it.
- Tracks made with Add track had no duck settings, so selecting one threw an error.

### Suites (port 8380, headless, muted, one at a time)

| Suite | Result | Time | Notes |
|-------|--------|------|-------|
| `audio-editor-smoke.mjs` | 3/3 | 4 s | |
| `audio-editor-dsp.mjs` | all pass | 1 s | |
| `audio-editor-fx.mjs` | 41/41 | 6 s | +10: tempo (6 tempos, noise, tone, noisy kicks, too short), adaptive NR, reverb IR |
| `audio-editor-e2e.mjs` | 36/36 | 14 s | |
| `audio-editor-features.mjs` | 45/45 | 40 s | the long-file zoom check no longer assumes a 1 px/s floor |
| `audio-editor-fixes.mjs` | 37/37 | 19 s | |
| `audio-editor-touch.mjs` | 15/15 | 12 s | |
| `audio-editor-pro.mjs` | 48/48 | 59 s | its recording check now runs through the worklet |
| `audio-editor-r2.mjs` | 66/66 | 55 s | new: every round-2 feature measured on exports with ffmpeg, desktop and 390×844 touch |
| `audio-editor-long.mjs` | 9/9 | 40 s | new: a 60-minute MP3 made with ffmpeg (29 MB); open time, redraw times, frame gaps, export at 59:00 |

### Left over

- The volume line is per clip, not per track. Auto-duck writes points onto the clips that exist when you press it; clips added
  later are not ducked.
- Effects reorder only within their group. Clean-up always runs before the live effects, so the EQ cannot come before noise
  reduction.
- Adaptive noise reduction follows noise that changes over seconds. Fast, irregular noise (chatter, clatter) still needs a
  learned model.
- Tempo detection reads the first 150 s and can land on half the tempo for fast music (174 BPM reads as 87); ×2 fixes it.
  It assumes a steady tempo.
- Reverb uses its own generated rooms; there is no import of an impulse-response file.
- There is no box (rubber-band) clip selection. Modifier-click and "Select this and everything after" cover multi-select.

## Round 3 (2026-12-21)

Goal: a first-time user can do the everyday jobs without knowing where things are, and round 2's gaps are closed. Fresh audit
as a first-time user (1440 dark, 390×844 light): with nothing selected the inspector opened on expert settings (sample rate,
crossfades) and offered no task; after opening a file a clip is selected, so even those were hidden. Track headers had no
level readout and the phone hid volume and pan altogether. Clips lived only on a canvas, so keyboard and screen-reader users
could not reach them. No overflow and no console errors.

### Built

- **Quick jobs** (header button with the wand, and at the top of the project panel): *Make a ringtone* selects the loudest
  30 s of the mix (from the peak overviews, 0.25 s steps), or keeps your selection, and opens Export with the Ringtone preset
  (30 s, faded, −14 LUFS). *Clean up a voice* turns on the low cut, noise reduction, de-ess, the voice EQ, the podcast
  compressor and the limiter on the selected track (or every track), then opens Export with the Podcast preset (−16 LUFS).
  *Voice over music* (two or more tracks) ducks the music track live, guessing it as the track that sounds most of the time it
  spans (a select lets you pick another), cleans up the others and opens Export with Podcast. The empty screen points to them.
- **Live ducking** ("Duck under the other tracks" on the music track). The duck follows every edit: any other audible track's
  activity (from its peaks, gain, fades and volume line, 20 ms frames, threshold "Counts as playing above") becomes
  trapezoids (150 ms down, 400 ms up, short gaps joined) on a gain node after the track's own effects, in the preview and the
  export. Nothing is written to volume lines. Round 2's one-off "Duck the other tracks" stays for hand edits.
- **Track volume line**: points in timeline time across all the track's clips, so it stays put when clips move. Draw it with
  the volume tool once "Show and edit the track line" is on (click to add and drag, ⌥-click or double-tap to remove), or type
  "Track level at the playhead". Ripple deletes and inserted gaps move its points.
- **Track effects** after the clips, in this order: EQ (6 bands), compressor, echo, reverb. Same editors and presets as the
  clip effects. Tails lengthen the project.
- **Reverb from a recorded room**: "Load a room (impulse response)…" in any reverb section. WAV/MP3/FLAC… up to 25 MB, cut
  to 12 s and 2 channels, NaNs zeroed, silent files refused, resampled to the project rate and normalised to a fixed energy.
  It is a project source, not a track. Decay and damping hide while a recorded room is used; "Use a generated room" goes back.
- **Low cut in the clean-up chain** (4th-order Butterworth high-pass, 40–200 Hz, first by default and movable like the other
  clean-up steps). Run before noise reduction, it lets the automatic noise profile find the pauses under heavy rumble. On a
  memo with 40 Hz rumble, noise reduction alone leaves the hiss (−0.1 dB); low cut first takes it 13 dB down; moved after noise
  reduction, the hiss is back. Old projects get the low cut prepended to their saved order.
- **Mixer** (X, header button): a strip per track with a meter (peak per channel, `role="meter"`), a vertical fader, pan, M
  and S, and its track effects; a master strip with fader and Limit. Phone: 40 px controls, scrolls sideways inside itself.
- **Box selection**: drag on the empty area below the tracks, or ⌘/Ctrl-drag on empty lane space (⇧ adds). Clips the box
  touches are selected live; a click without a drag clears the selection and seeks.
- **Clip gain handle**: a dB pill on a selected clip (90 px wide or more; 150 px on touch). Drag up or down (0.2 dB/px, ⇧
  fine, 0.25 dB/px on touch), ⌥-click or double-tap for 0 dB. It applies to every selected clip.
- **Clips by keyboard and screen reader**: one button per clip over the lanes (pointer events off, so the canvas keeps mouse
  and touch), labelled "name, start to end on track, selected", with one tab stop per track. ← → Home End move between
  clips, ↑ ↓ to the nearest clip on the next track, Enter selects (⇧ adds), ⌥← ⌥→ nudge 0.1 s (⇧ 1 s), ⌥↑ ⌥↓ move clips
  between tracks, Delete deletes. The shortcut sheet lists them, plus X and the box and gain gestures.
- **Stems**: Export → "Each track (N stems)" renders every track that has clips on its own, full project length, with its
  fader, pan and track effects, into a zip ("01 name.wav"…). No loudness matching on stems.
- **Tempo**: detection reads up to 10 minutes (the mix is rendered mono at 22.05 kHz for it; a clip reads its own source).
  Fast music with a hit on every beat no longer reads at half speed: when the hits halfway between the found beats are about
  as strong in plain energy (a kick between snares, not a hi-hat), the tempo doubles (up to 200 BPM). A straight-line fit
  through the refined beats then sets the period and phase, ignoring weak rises, so a long intro does not pull the grid.
  174, 170, 160 and 180 BPM kick/snare now read correctly within 0.1 BPM and 3 ms; 87–120 BPM with hi-hats are not doubled.
- **Metronome**: "Click (metronome) while playing and recording" on the beat grid (120 BPM until a tempo is set), 1.5 kHz on
  each bar's first beat and 1 kHz on the others, with its own volume. It is not in the export.
  "Make a click track" adds the clicks as a real clip on a new track (8 bars when the project is shorter).
- **Count-in** (off, 1 or 2 bars): clicks before the take; the take starts at the playhead and holds nothing of the count-in.
- **Punch-in** (range panel, "Punch in (record over it)"): plays the project from the pre-roll (none, 1, 2 or 4 s) while
  recording, stops by itself at the range end, and replaces just that range on the same track with the take. The recorder's
  worklet stamps each chunk with its audio frame, so the take lands within a few milliseconds of the range start.
- **Markers list**: rename and jump were already there; now checked.
- Test hook `oxiAudio.captureOutput(sec)`: records what the speakers get (master and metronome) through the recorder worklet
  and returns a WAV, so live-only sound (the click, the count-in) is measured with ffmpeg like exports are.

### Fixes found while testing

- A punch-in without the click never stopped by itself: the timer that watches the range end only ran while clicks were
  wanted. It now runs for every punch-in.
- After a clean-up preset, a later plain WAV export was still loudness-matched (export settings persist); the new checks
  measure against the voice in the same file. Not a bug, but noted for anyone writing checks.
- The quick-jobs button left the transport saying "1 clip selected" after clearing the selection.
- On a phone, the clip gain pill (in the middle of a selected clip) took a finger drag meant to move the clip. A drag that
  starts on the pill now decides by its first 6 px: mostly vertical changes the gain, mostly sideways moves the clip.
- Focusing a clip on a track scrolled out of the lanes lost focus (offscreen lanes are not drawn); the track now scrolls in
  first.
- Track-header and mixer sliders gave screen readers raw numbers; they now say "−10 dB" and "100 % left", and their names follow
  a rename.
- Test helpers: `pcm()` cached a file's channel count by path, and exports reuse names, so a mono file read after a stereo one
  of the same name lost half its level. The exporter can now switch loudness matching and edge fades off (`norm: false`,
  `fade: false`), which a preset otherwise leaves on for later exports.
- The touch suite's 40 px check skips elements with `pointer-events: none` (the keyboard clip buttons are not tap targets).
- r2's chain checks expect the low cut: 9 effects, clean-up order starting `lowcut`.

## Used-state fixes (2026-12-22, Firefox)

Found by using the editor (scrolled, zoomed, long names, small window). Checks: `site/scripts/dev/used-states.mjs`.

- The timeline no longer scrolls into blank time past the end of the project.
- Fade dots stay inside their clip; a long track name no longer pushes the mixer faders into the next strip.
- Narrow More menu uses short names; the phone selection readout wraps instead of being cut.
