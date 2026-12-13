# Models

The engine does not download models. The shell fetches each file from its source URL, places it at the relative path below inside one directory, and passes that directory as `model_dir`. Before use, `oxi-ml` checks that the path stays inside that directory and that the size and SHA-256 match this table. The same rows are compiled into `oxi_ml::manifest`; `cargo test -p oxi-ml` fails when the two differ.

Only permissive weight licences are listed. These were not: the `ocrs` detection and recognition weights (CC-BY-SA-4.0, inherited from HierText) and the MODNet and BRIA RMBG weights (non-commercial). `ocrs` the library is MIT OR Apache-2.0, which would have been acceptable for the code alone.

`ml.ocr`, `ml.remove-background`, `ml.upscale` and `ml.transcribe` verify these files and then return `E-ML-NOT-IMPLEMENTED`. This build has no neural forward pass that has been checked against the weights, so it does not guess text or return an empty matte. `ml.models` reports whether each file is present and whether the hash matches.

The `.pth` files are PyTorch checkpoints. This crate hashes them and does not unpickle them. SHA-256 values below were computed from the URLs on 13 Dec 2026.

| Model | Version | File | Bytes | SHA-256 | Licence | Source |
| --- | --- | --- | --- | --- | --- | --- |
| pp-ocr-en | PP-OCRv4 | ocr/en_PP-OCRv3_det_infer.tar | 4003840 | e740eb522521827cc83da3ba33e1c70ccfd9b3cf7d9a24a420ce4ca5ebb8794f | Apache-2.0 | https://paddleocr.bj.bcebos.com/PP-OCRv3/english/en_PP-OCRv3_det_infer.tar |
| pp-ocr-en | PP-OCRv4 | ocr/en_PP-OCRv4_rec_infer.tar | 10240000 | d5ae153a6fbdacd5776543d3194c4258154ed6f83467d55de1cc345f7dd20322 | Apache-2.0 | https://paddleocr.bj.bcebos.com/PP-OCRv4/english/en_PP-OCRv4_rec_infer.tar |
| pp-ocr-en | PP-OCRv4 | ocr/en_dict.txt | 190 | 5662df9d2d03f0e8ca0d3b0649d6acbab904b6a14b3d3521463c71c37c668ce3 | Apache-2.0 | https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/release/2.10/ppocr/utils/en_dict.txt |
| whisper-tiny | tiny | whisper/tiny.pt | 75572083 | 65147644a518d12f04e32d6f3b26facc3f8dd46e5390956a9424a650c0ce22b9 | MIT | https://openaipublic.azureedge.net/main/whisper/models/65147644a518d12f04e32d6f3b26facc3f8dd46e5390956a9424a650c0ce22b9/tiny.pt |
| u2netp | 1 | matting/u2netp.onnx | 4574861 | 309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8 | Apache-2.0 | https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx |
| realesrgan-x2plus | v0.2.1 | upscale/RealESRGAN_x2plus.pth | 67061725 | 49fafd45f8fd7aa8d31ab2a22d14d91b536c34494a5cfe31eb5d89c2fa266abb | BSD-3-Clause | https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth |
| realesrgan-x4plus | v0.1.0 | upscale/RealESRGAN_x4plus.pth | 67040989 | 4fa0d38905f75ac06eb49a7951b426670021be3018265fd191d2125df9d682f1 | BSD-3-Clause | https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth |
