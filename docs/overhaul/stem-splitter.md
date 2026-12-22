# Stem splitter (2026-12-22)

Split a song into vocals, drums, bass and other, on the user's device. The owner chose Open-Unmix `umxhq`. **Steps 1 to 3 are built. Steps 4 and 5 (audio and video editor) are not.**

## Built

- **Engine** `ml.separate` (`crates/oxi-ml/src/separate.rs`): 44.1 kHz, STFT 4096/1024, chunks of 512 frames with 64 of overlap, power-ratio masks that add up to 1. Own FFT, no new crate. `stems=all` or `vocals` (vocals and instrumental, one model).
- **Page** "Split vocals and instruments" (`ai-stems`): two model cards (36 MB and 107 MB), mixer with one transport, mute, solo, volume, waveforms, Karaoke / Vocals only / Original mix, WAV and MP3 per part and for the current mix, ZIP.
- **API** for the editors: `OXI_WASM_BRIDGE.separate`, in [ai-tools.md](ai-tools.md).

## Measured (headless Chrome, 11-core Apple laptop, other work running)

| Clip | Time | Whole browser at peak |
| --- | --- | --- |
| 1 min | 50 s | 2.1 GB |
| 4 min | 3 min 7 s | 2.4 GB |
| 10 min | 7 min 48 s | 2.8 GB |

The page's limit is 10 minutes, the longest clip timed. One worker is enough, so no parallel workers. A phone may run out of memory; none was tried.

Isolation on a test song built in code (speech over synthetic drums, bass and chords; SDR in dB, the untouched song in brackets): vocals 10.2 (-2.7), drums 7.2 (-5.2), bass 7.4 (-5.2), other 6.5 (-6.4). The vocals model alone: vocals 9.8, instrumental 12.5, so it is nearly as good and much smaller. These parts are far easier to tell apart than real music; the published score for the model is about 5.3. Nobody has listened to the output.

## Checked

`node site/scripts/dev/stems.mjs` (own server on `PORT`, default 8340; needs the four models in `OXI_MODEL_DIR/separate`, `say`, `ffmpeg`; `--shots dir`, `--time 60,240`): real mouse and keyboard input, 40 checks with `--shots`, 35 without. `cargo test -p oxi-ml` runs the real models too when `OXI_MODEL_DIR` holds them. A one-off Playwright run of split, play, Karaoke and downloads passed in WebKit and Firefox. The CLI split an 8 s MP3 (`oxi -X ml separate song.mp3 -o out/`). The model download from huggingface.co itself was not run.

## The plan (kept for steps 4 and 5)

## Models checked

Timed with `rten` 0.28 (the engine's own runtime) natively on this 11-core Mac while other work was running, random input. All three run without missing operators. Not timed in the browser. SDR (separation quality, higher is better) is from the Demucs README.

| | Open-Unmix `umxhq` | Spleeter 2-stem | HTDemucs v4 |
| --- | --- | --- | --- |
| Stems | vocals, drums, bass, other | vocals, backing (2-stem export) | vocals, drums, bass, other |
| SDR | 5.3 | 5.9 | 9.0 (fine-tuned version) |
| Download | 4 × 36 MB (fp32) | 2 × 39 MB | 166 MB (fp16 weights) |
| Measured | 0.28 s per 12 s of sound per stem, 1 thread | 0.30 s per 11.9 s per stem, 1 thread | 12 s per 7.8 s of sound, 1 thread; 3.3 s with 6 |
| Peak memory | 0.1 GB | 0.2 GB | 1.6 GB (1 thread), 2.3 GB (6) |
| 4-minute song, native | about 25 s | about 12 s | about 8 min on 1 thread, 2 to 3 min on 6 |
| Weights licence | MIT (sigsep, Zenodo 3370489); trained on MUSDB18-HQ | README licenses "the code" as MIT; weights not mentioned | The author's README: "The license of the weights is not clear"; the MIT tags on Hugging Face copies contradict that |

`umxl` (CC BY-NC-SA) and the 6-stem HTDemucs (author: likely non-commercial) are ruled out by CLAUDE.md. RoFormer exports on Hugging Face have unknown or unverified weight licences.

## Recommendation

Ship Open-Unmix `umxhq` first. HTDemucs is clearly better, but it can only be added if the owner accepts the unclear weight licence. The engine work (resample, STFT, chunking, overlap-add, stem outputs) is shared, so adding it later is mostly its own chunking and memory work.

## Steps

1. **Engine**, `crates/oxi-ml`: `ml.separate` with `.many_out()`. 44.1 kHz stereo, STFT 4096/1024, chunks with overlap, all stems together, Wiener-style ratio masks so the stems add up to the original. Limits, cancel and progress per chunk. Options: `stems` (all, or vocals and backing), `model`. Tests: stems sum to the input within a small error, silence, mono, very short and hostile files, missing model. MODELS.md rows. Works in the CLI and MCP too.
2. **Go or no-go in the browser**: time a 4-minute song in Chrome and WebKit, listen to the result, and set the length limit from the numbers.
3. **Tool page** "Split vocals and instruments": model card (as in the other AI tools), progress, Cancel, then a small mixer: play all stems in sync, mute, solo and volume for each, Download each as WAV or MP3, or a ZIP, and one-press Karaoke (no vocals) and Vocals only.
4. **Audio editor**: "Split into stems" on a clip puts each stem on its own named track, lined up, original muted, one undo step. The current centre-removal karaoke stays as the instant option.
5. **Video editor**: "Keep the voice only" or "Remove the voice" on a clip, and optional voice isolation before automatic captions.
6. Tests as for the other AI tools; look at every state; deploy.

Files: 1 in `crates/oxi-ml`; 3 in `site/simple-engine-wasm.js`; 4 and 5 in the editors, after the current video work is finished.
