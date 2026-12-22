# Stem splitter: plan (2026-12-22, not built)

Split a song into vocals, drums, bass and other, on the user's device. Status: plan; waits for the owner's choice of model.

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
