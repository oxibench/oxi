# AI tools in the browser

State on 2026-12-22. The local AI models now work from any current browser: one button downloads a model, and two new tools use them.

## What changed

- **Model download** (`site/simple-engine-wasm.js`, `modelsPanel`). Each model card shows size, licence and source host before anything is fetched. Progress in MB, Cancel, resume with an HTTP Range request after a drop (files over 4 MB), storage-space check, SHA-256 check before the file is kept, plain errors. Files stream to the Origin Private File System (`<name>.part`, committed every 32 MB); IndexedDB, which holds the parts in memory, is the fallback where OPFS cannot be written. Nothing downloads without a press. The file picker is still there. `ocrs-en` (CC-BY-SA-4.0) needs a licence tick.
- **Sources** are listed in `MODELS.md`, "Browser downloads". `site/_headers` allows `huggingface.co` and `*.hf.co` only.
- **Transcribe audio or video** (`ai-transcribe`): Whisper tiny (154 MB) or base (293 MB), language auto or one of 35, plain text, SRT and VTT, copy and download. Sound is decoded by the browser to 16 kHz mono WAV; the engine reads the file itself when the browser cannot. Up to 1 hour and 2 GB.
- **Upscale image (AI)** (`ai-upscale`): Real-ESRGAN general, 2× or 4×, PNG, JPEG or WebP, before/after slider and actual-pixels view. The image is cut into 192 px tiles with 32 px of context and run in several workers (cores − 2, at most 6; 2 on touch or low-memory devices). Up to 2 megapixels in.
- **Cancel** really stops: ML runs in a private worker (`oxi-ml`) that is terminated on cancel and after every run, which also returns its memory. A busy worker takes about 2 s to disappear.
- ML jobs have no engine time limit (`timeout: 0`; the field is in milliseconds and the default is 60 s).
- OCR tools say which text they read (English and plain Latin letters).

## Measured

Chrome, 11-core Apple laptop, with other work running (load average 13 to 100), so an idle machine is faster.

| Run | Time | Whole browser at peak |
| --- | --- | --- |
| Transcribe 60 s, tiny | 25 s | 1.9 GB |
| Transcribe 60 s, base | 55 s | 2.1 GB |
| Upscale 640×480 ×4 | 55 s | 1.4 GB |
| Upscale 1600×1250 ×4 (load 100) | 340 s | 1.4 GB |

`x4plus` is not offered: a 128×128 image took over 2.5 minutes. Checked by the lead on 2026-12-22 in Safari's engine (WebKit, desktop and phone size): model download from huggingface.co, a 4× upscale (900×300 in 43 s) and a transcription. Not tried: a real phone, Firefox.

- **Failed runs are seen on phones** (`simple.js`, `status`): the error or warning of a run scrolls into view, for every tool. It used to appear far below the button, off screen.
- An installed model shows one line instead of the full card.

## How it is verified

`node site/scripts/dev/ai-tools.mjs` (own server on `PORT`, default 8310, with `_headers` applied; `--only download,speech,upscale,vision,offline`; `--shots dir`). 56 checks. It fetches the four small or tiny models from huggingface.co once (about 180 MB); `--offline-models` skips that. It needs macOS (`say`, `afconvert`), `ffmpeg` and the model files in `OXI_MODEL_DIR`; a group whose model file is missing is reported as skipped. The offline group runs on a staged build on `PORT+1`, because a plain checkout keeps no engine module offline.

`whisper-base` was run for timing only; its download from huggingface.co was not tested.

## Left to do

- Whether the site should host the weights itself is a licence decision for the owner. Today two files come from third-party copies on Hugging Face, held to a fixed hash.
- Progress in transcription moves once per 30 s window; finer progress needs an engine change.

## API for editors (automatic captions)

On `window.OXI_WASM_BRIDGE`:

```js
const B = window.OXI_WASM_BRIDGE;
const id = "whisper-tiny"; // or "whisper-base"

if (!(await B.modelInstalled(id))) {
  // Show the card (size, licence, host, button, progress). Downloads only when the user presses.
  const panel = B.modelsPanel({ el, toast }, [id], async () => { /* installed or removed: re-check */ });
  host.append(panel.node);
}

const { segments, text, language, duration } = await B.transcribe(blob, {
  model: "tiny",       // "tiny" | "base"
  language: "auto",    // or "en", "bn", "de", ...
  signal,              // AbortSignal; rejects with code "E-CANCELLED"
  onProgress: (p) => {}, // p.stage: "decode" | "load" | "transcribe"; then p.done, p.total (30 s windows), p.elapsed
});
// segments: [{ start, end, text }] in seconds from the start of the file, in order, empty ones removed.
const srt = B.toSrt(segments), vtt = B.toVtt(segments);
```

`blob` is any audio or video `Blob` or `File`. `duration` is null when the browser could not decode it. Errors carry `code` and `hint`: `E-ML-MODEL-MISSING`, `E-SITE-SIZE`, `E-SITE-DURATION`, `E-CANCELLED`, or an engine code.

`ensureModel(id, { signal, onProgress })` downloads without any UI. Call it only from a user's press, after showing size, licence and host; it does not ask for licence acceptance, and aborting `signal` stops the download for every listener. `cancelDownload(id)` does the same.

`upscaleImage(blob, { scale, type, quality, onProgress, signal })` returns `{ blob, width, height, inWidth, inHeight, seconds }` and needs `realesr-general`.

## Stems (`ai-stems`, 2026-12-22)

Details and numbers: [stem-splitter.md](stem-splitter.md). Models `umx-vocals` (36 MB) and `umx-backing` (drums, bass, other, 107 MB), both MIT.

Model storage no longer waits for `navigator.storage.persist()`. Firefox answers it only after a permission prompt, so storing a model stalled until the prompt was answered.

```js
const B = window.OXI_WASM_BRIDGE;
// "all" needs umx-vocals and umx-backing; "vocals" needs umx-vocals only.
const { stems, sampleRate, duration, seconds } = await B.separate(blob, {
  stems: "all",          // "all" -> vocals, drums, bass, other; "vocals" -> vocals, instrumental
  signal,                // AbortSignal; rejects with code "E-CANCELLED"
  onProgress: (p) => {}, // p.stage: "decode" | "load" | "separate" (p.done, p.total chunks while separating)
});
// stems: [{ name, blob }], 16-bit WAV at 44.1 kHz; the parts add up to the input.
```

`blob` is any audio or video `Blob` or `File`, up to 10 minutes (`E-SITE-DURATION` beyond that). A missing model is `E-ML-MODEL-MISSING`; show `modelsPanel` as above and never download without a press.
