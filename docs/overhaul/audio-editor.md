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
