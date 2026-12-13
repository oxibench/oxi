# Models

The engine does not download models. The shell fetches each file from its source URL, places it at the relative path below inside one directory, and passes that directory as `model_dir`. Before use, `oxi-ml` checks that the path stays inside that directory and that the size and SHA-256 match this table. The same rows are compiled into `oxi_ml::manifest`; `cargo test -p oxi-ml` fails when the two differ.

## Getting the models

With an `oxi` built with the `ml` (or `full`) feature:

```sh
oxi models list                       # name, size, licence, installed or not
oxi models download u2netp            # one model; several names are fine
oxi models download ocrs-en --accept-licence
oxi models verify                     # re-hash every installed file
oxi models path                       # where they live
```

`oxi models download` runs the system `curl` (macOS, Linux, Windows 10 and later ship it) with `--fail --location --proto =https`, writes to a temporary file next to the target, checks the size and SHA-256 below, then renames it into place. A wrong or partial download is deleted. Ctrl-C stops curl and deletes the temporary file.

Models land in one per-user directory: `OXI_MODEL_DIR` when set, otherwise `~/Library/Application Support/oxibench/models` on macOS, `%LOCALAPPDATA%\oxibench\models` on Windows, and `$XDG_DATA_HOME/oxibench/models` (or `~/.local/share/oxibench/models`) elsewhere. Every `ml.*` tool, and `pdf.ocr`, gets that directory as `model_dir` unless `--model-dir` is given.

Oxibench itself is distributed only with permissive licences, and never bundles weights. A model whose weight licence is not one of MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, Zlib, Unicode-3.0, CC0-1.0 or MPL-2.0 downloads only with `--accept-licence`, or after a yes at the prompt in a terminal. Today that is `ocrs-en`: the official `ocrs` detection and recognition weights are CC-BY-SA-4.0 (inherited from the HierText dataset). The upstream `.rten` copies are no longer served; the `.onnx` copies below are (version = the upload date, 13 Sep 2026), and `ml.ocr` finds them under the names below without options. If upstream replaces them, the hash check fails and this table needs new rows.

Not listed at all: the `OCRia-nano-1` weights (Open RAIL) and the MODNet and BRIA RMBG weights (non-commercial). The `ocrs` and `rten` libraries are MIT OR Apache-2.0 and are compiled in.

## What runs

Inference uses `rten`, a pure-Rust ONNX and `.rten` runtime, so it works the same on Windows, Linux, macOS and WebAssembly with no native library.

- `ml.remove-background` runs `matting/u2netp.onnx` (U²-Net small, Apache-2.0, 4574861 bytes) after the size and SHA-256 check. The image is resized to 320×320, normalised with the ImageNet mean and standard deviation, and the first output is min-max scaled into a soft matte, resized back and multiplied into the alpha channel. `threshold` (0 to 1) makes the matte hard. `model` names your own ONNX or `.rten` matting model inside `model_dir` instead; it takes `[1, 3, H, W]` and returns `[1, 1, H, W]`.
- `ml.ocr` runs `ocrs` text-detection and text-recognition models: the `ocrs-en` weights below (`oxi models download ocrs-en --accept-licence`), or models you supply. No permissively licensed weights for the `ocrs` architecture exist. Place them at `ocr/text-detection.rten` and `ocr/text-recognition.rten` (or the `.onnx` names) inside `model_dir`, or pass `det_model` and `rec_model` as paths relative to `model_dir`. The models follow the `ocrs` layout: detection takes greyscale `[1, 1, H, W]` with a fixed H and W and returns a text probability map of the same shape; recognition takes `[N, 1, 64, W]` line images and returns `[W/4, N, classes]` CTC scores. Pass `alphabet` when the recognition model's classes differ from the `ocrs` default. The result is `{"words": [{"text", "x", "y", "w", "h", "confidence"}], "text"}` in pixel coordinates; `confidence` is `null` because `ocrs` does not report per-word scores. Check the licence of any model you supply: the official `ocrs` weights are CC-BY-SA-4.0 and `OCRia-nano-1` is Open RAIL. PaddleOCR inference archives and ONNX exports of PP-OCR do not fit the `ocrs` layout and are refused with `E-ML-INFER` or `E-ML-MODEL-FORMAT`.
- `ml.ocr` with none of these files returns `E-ML-MODEL-MISSING` naming `ocrs-en`. If the `pp-ocr-en` archives below are present it verifies them, then returns `E-ML-MODEL-FORMAT`: the archives are PaddlePaddle programs, which this build cannot execute.
- `ml.upscale` and `ml.transcribe` verify their files and then return `E-ML-NOT-IMPLEMENTED`. The `.pth` and `.pt` files are PyTorch checkpoints. This crate hashes them and does not unpickle them.

Files you supply have no manifest hash. They get the same path checks as manifest files: a relative name with no `..`, no absolute path, no symlink whose target leaves `model_dir`, and a size within the input limit. A model that fails to parse or run returns `E-ML-INFER`. `ml.models` reports whether each manifest file below is present and whether the hash matches.

SHA-256 values below were computed from the URLs on 13 Dec 2026.

| Model | Version | File | Bytes | SHA-256 | Licence | Source |
| --- | --- | --- | --- | --- | --- | --- |
| pp-ocr-en | PP-OCRv4 | ocr/en_PP-OCRv3_det_infer.tar | 4003840 | e740eb522521827cc83da3ba33e1c70ccfd9b3cf7d9a24a420ce4ca5ebb8794f | Apache-2.0 | https://paddleocr.bj.bcebos.com/PP-OCRv3/english/en_PP-OCRv3_det_infer.tar |
| pp-ocr-en | PP-OCRv4 | ocr/en_PP-OCRv4_rec_infer.tar | 10240000 | d5ae153a6fbdacd5776543d3194c4258154ed6f83467d55de1cc345f7dd20322 | Apache-2.0 | https://paddleocr.bj.bcebos.com/PP-OCRv4/english/en_PP-OCRv4_rec_infer.tar |
| pp-ocr-en | PP-OCRv4 | ocr/en_dict.txt | 190 | 5662df9d2d03f0e8ca0d3b0649d6acbab904b6a14b3d3521463c71c37c668ce3 | Apache-2.0 | https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/release/2.10/ppocr/utils/en_dict.txt |
| ocrs-en | 2026-09-13 | ocr/text-detection.onnx | 2499479 | a917b23dbd9524b465df7e922641b3ff2981623df4ded5a0234004ef2fee7cfe | CC-BY-SA-4.0 | https://ocrs-models.s3-accelerate.amazonaws.com/text-detection.onnx |
| ocrs-en | 2026-09-13 | ocr/text-recognition.onnx | 9713177 | 86c145c2edb96c8caed5b1ebb8f44d706408922211451c309c625157dd6061c5 | CC-BY-SA-4.0 | https://ocrs-models.s3-accelerate.amazonaws.com/text-recognition.onnx |
| whisper-tiny | tiny | whisper/tiny.pt | 75572083 | 65147644a518d12f04e32d6f3b26facc3f8dd46e5390956a9424a650c0ce22b9 | MIT | https://openaipublic.azureedge.net/main/whisper/models/65147644a518d12f04e32d6f3b26facc3f8dd46e5390956a9424a650c0ce22b9/tiny.pt |
| u2netp | 1 | matting/u2netp.onnx | 4574861 | 309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8 | Apache-2.0 | https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx |
| realesrgan-x2plus | v0.2.1 | upscale/RealESRGAN_x2plus.pth | 67061725 | 49fafd45f8fd7aa8d31ab2a22d14d91b536c34494a5cfe31eb5d89c2fa266abb | BSD-3-Clause | https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth |
| realesrgan-x4plus | v0.1.0 | upscale/RealESRGAN_x4plus.pth | 67040989 | 4fa0d38905f75ac06eb49a7951b426670021be3018265fd191d2125df9d682f1 | BSD-3-Clause | https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth |
