//! Weights compiled into the crate. `MODELS.md` is the same table.

use crate::store::FileSpec;

/// One file the shell places under `model_dir`.
#[derive(Debug, Clone, Copy)]
pub struct ModelFile {
    /// Path relative to `model_dir`, with `/` separators.
    pub name: &'static str,
    /// Size in bytes.
    pub bytes: u64,
    /// Lowercase hex SHA-256 of those bytes.
    pub sha256: &'static str,
    /// URL the shell downloads. This crate does not fetch it.
    pub url: &'static str,
}

/// One model: a name, a version, a licence and its files.
#[derive(Debug, Clone, Copy)]
pub struct Model {
    /// Stable id, such as `whisper-tiny`.
    pub name: &'static str,
    /// Upstream release or the checkpoint name.
    pub version: &'static str,
    /// What the weights are for.
    pub summary: &'static str,
    /// Licence of the weights.
    pub licence: &'static str,
    /// Files, in the order a missing-file hint names them.
    pub files: &'static [ModelFile],
    /// Whether a tool in this build runs these weights. When false, the tool
    /// that uses them only verifies the files, then refuses to run them;
    /// `oxi models download --all` skips them.
    pub runnable: bool,
}

impl Model {
    /// Sum of [`ModelFile::bytes`].
    pub fn bytes(self) -> u64 {
        self.files
            .iter()
            .fold(0u64, |acc, f| acc.saturating_add(f.bytes))
    }

    pub(crate) fn spec(self) -> impl Iterator<Item = FileSpec<'static>> {
        let model = self.name;
        self.files.iter().map(move |f| FileSpec {
            model,
            name: f.name,
            bytes: f.bytes,
            sha256: f.sha256,
            url: f.url,
        })
    }
}

/// Look up a model by [`Model::name`].
pub fn model(name: &str) -> Option<&'static Model> {
    manifest().iter().find(|m| m.name == name)
}

/// Every model this crate knows. The shell is what downloads them.
pub fn manifest() -> &'static [Model] {
    MODELS
}

const MODELS: &[Model] = &[
    Model {
        name: "pp-ocr-en",
        version: "PP-OCRv4",
        summary: "English detection (PP-OCRv3 det, the detector PP-OCRv4 English uses) and PP-OCRv4 recognition",
        licence: "Apache-2.0",
        runnable: false,
        files: &[
            ModelFile {
                name: "ocr/en_PP-OCRv3_det_infer.tar",
                bytes: 4_003_840,
                sha256: "e740eb522521827cc83da3ba33e1c70ccfd9b3cf7d9a24a420ce4ca5ebb8794f",
                url: "https://paddleocr.bj.bcebos.com/PP-OCRv3/english/en_PP-OCRv3_det_infer.tar",
            },
            ModelFile {
                name: "ocr/en_PP-OCRv4_rec_infer.tar",
                bytes: 10_240_000,
                sha256: "d5ae153a6fbdacd5776543d3194c4258154ed6f83467d55de1cc345f7dd20322",
                url: "https://paddleocr.bj.bcebos.com/PP-OCRv4/english/en_PP-OCRv4_rec_infer.tar",
            },
            ModelFile {
                name: "ocr/en_dict.txt",
                bytes: 190,
                sha256: "5662df9d2d03f0e8ca0d3b0649d6acbab904b6a14b3d3521463c71c37c668ce3",
                url: "https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/release/2.10/ppocr/utils/en_dict.txt",
            },
        ],
    },
    Model {
        name: "ocrs-en",
        version: "2026-09-13",
        summary: "ocrs English text detection and recognition (ONNX), the weights `ml.ocr` runs",
        licence: "CC-BY-SA-4.0",
        runnable: true,
        files: &[
            ModelFile {
                name: "ocr/text-detection.onnx",
                bytes: 2_499_479,
                sha256: "a917b23dbd9524b465df7e922641b3ff2981623df4ded5a0234004ef2fee7cfe",
                url: "https://ocrs-models.s3-accelerate.amazonaws.com/text-detection.onnx",
            },
            ModelFile {
                name: "ocr/text-recognition.onnx",
                bytes: 9_713_177,
                sha256: "86c145c2edb96c8caed5b1ebb8f44d706408922211451c309c625157dd6061c5",
                url: "https://ocrs-models.s3-accelerate.amazonaws.com/text-recognition.onnx",
            },
        ],
    },
    Model {
        name: "whisper-tiny",
        version: "onnx-community@ff41770",
        summary: "OpenAI Whisper tiny (39M parameters), multilingual speech recognition: Optimum ONNX encoder, merged decoder and tokenizer",
        licence: "Apache-2.0",
        runnable: true,
        files: &[
            ModelFile {
                name: "whisper/tiny/encoder_model.onnx",
                bytes: 32_904_992,
                sha256: "6642befb640f950d4a8cbbd17834d59e7e75f575b81ccf213e06b050623ab1dd",
                url: "https://huggingface.co/onnx-community/whisper-tiny/resolve/ff4177021cc41f7db950912b73ea4fdf7d01d8e7/onnx/encoder_model.onnx",
            },
            ModelFile {
                name: "whisper/tiny/decoder_model_merged.onnx",
                bytes: 118_553_827,
                sha256: "8d20f4157407006e871d63ca0a3c54dddd7db33dfc4ee076960f1f8b2763ce3e",
                url: "https://huggingface.co/onnx-community/whisper-tiny/resolve/ff4177021cc41f7db950912b73ea4fdf7d01d8e7/onnx/decoder_model_merged.onnx",
            },
            ModelFile {
                name: "whisper/tiny/tokenizer.json",
                bytes: 2_480_466,
                sha256: "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566",
                url: "https://huggingface.co/onnx-community/whisper-tiny/resolve/ff4177021cc41f7db950912b73ea4fdf7d01d8e7/tokenizer.json",
            },
        ],
    },
    Model {
        name: "whisper-base",
        version: "onnx-community@27a07b4",
        summary: "OpenAI Whisper base (74M parameters), multilingual speech recognition: Optimum ONNX encoder, merged decoder and tokenizer",
        licence: "Apache-2.0",
        runnable: true,
        files: &[
            ModelFile {
                name: "whisper/base/encoder_model.onnx",
                bytes: 82_468_078,
                sha256: "a9f3b752833b49e880dec91ee5b6d936112be7c3ea07c221024ba493439f46fe",
                url: "https://huggingface.co/onnx-community/whisper-base/resolve/27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c/onnx/encoder_model.onnx",
            },
            ModelFile {
                name: "whisper/base/decoder_model_merged.onnx",
                bytes: 208_521_528,
                sha256: "514903744bb1b45803ec571af99b31110491c6f77b0a154825866995fb124b73",
                url: "https://huggingface.co/onnx-community/whisper-base/resolve/27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c/onnx/decoder_model_merged.onnx",
            },
            ModelFile {
                name: "whisper/base/tokenizer.json",
                bytes: 2_480_466,
                sha256: "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566",
                url: "https://huggingface.co/onnx-community/whisper-base/resolve/27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c/tokenizer.json",
            },
        ],
    },
    Model {
        name: "u2netp",
        version: "1",
        summary: "U²-Net small (u2netp) salient-object matte, ONNX export of the official checkpoint",
        licence: "Apache-2.0",
        runnable: true,
        files: &[ModelFile {
            name: "matting/u2netp.onnx",
            bytes: 4_574_861,
            sha256: "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8",
            url: "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx",
        }],
    },
    Model {
        name: "realesr-general-x4v3",
        version: "v0.2.5.0 onnx@c6a9717",
        summary: "Real-ESRGAN general x4v3 (SRVGGNetCompact, 1.2M parameters), fast 4× super-resolution for photos and graphics: fp32 ONNX export of the official weights",
        licence: "BSD-3-Clause",
        runnable: true,
        files: &[ModelFile {
            name: "upscale/realesr-general-x4v3.onnx",
            bytes: 4_866_417,
            sha256: "1940a93ee08283a0a7286183186357b1688fe9fa8ede74604b424586aaddf112",
            url: "https://huggingface.co/CoderViking/realesr-general-x4v3-onnx/resolve/c6a971706797c7502945a2b4c4274fce4900d4ab/realesr-general-x4v3.onnx",
        }],
    },
    Model {
        name: "realesrgan-x4plus",
        version: "v0.1.0 onnx-fp16@1ce5efd",
        summary: "Real-ESRGAN x4plus (RRDBNet, 16.7M parameters), slower 4× super-resolution for photographs: ONNX export with float16-stored weights, computed in float32",
        licence: "BSD-3-Clause",
        runnable: true,
        files: &[ModelFile {
            name: "upscale/RealESRGAN_x4plus.onnx",
            bytes: 33_732_421,
            sha256: "249541812cd304f157c230e5019e2710c3ae91204e7f5bb292cd792b4a44cd0d",
            url: "https://huggingface.co/julienkay/Real-ESRGAN-onnx/resolve/1ce5efdac214aba21df96f678ccbb8f823c4ab56/onnx/RealESRGAN_x4plus.onnx",
        }],
    },
    Model {
        name: "umxhq",
        version: "Zenodo 3370489 onnx@MixDirective",
        summary: "Open-Unmix UMX-HQ music source separation (vocals, drums, bass, other): ONNX export of the official weights",
        licence: "MIT",
        runnable: true,
        files: &[
            ModelFile {
                name: "separate/umxhq-vocals.onnx",
                bytes: 35_623_512,
                sha256: "f27742bb52b24cb039614dc76d0764e279df3eb2a9d6daa82c6daee3369ec747",
                url: "https://huggingface.co/MixDirective/open-unmix-umxhq-vocals-onnx/resolve/e06097d3193a4c3168b5ddd2a479a680b1176c16/model.onnx",
            },
            ModelFile {
                name: "separate/umxhq-drums.onnx",
                bytes: 35_623_507,
                sha256: "471628e1e48138a634f962a89f622929980cf5485ed0a4e6e648e9dfcd1145d9",
                url: "https://huggingface.co/MixDirective/open-unmix-umxhq-drums-onnx/resolve/47785d6b58acbda9a4db7f37f63703ac512e45aa/model.onnx",
            },
            ModelFile {
                name: "separate/umxhq-bass.onnx",
                bytes: 35_623_502,
                sha256: "8931033f04666fdcf300d610579351d74275a6c55dd4346009290c844033726f",
                url: "https://huggingface.co/MixDirective/open-unmix-umxhq-bass-onnx/resolve/1e980d2915fe2c822925b2608d6d8e815d8d90e2/model.onnx",
            },
            ModelFile {
                name: "separate/umxhq-other.onnx",
                bytes: 35_623_507,
                sha256: "fe62c1d8fb8326c7e68540a675dfa186a2b131f763fb41050ea5e9a9859eb76e",
                url: "https://huggingface.co/MixDirective/open-unmix-umxhq-other-onnx/resolve/5b743f7c74e1949ab43ba12077b357850bc75754/model.onnx",
            },
        ],
    },
];

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use std::path::Path;

    fn table_rows(markdown: &str) -> Vec<Vec<String>> {
        let mut rows = Vec::new();
        for line in markdown.lines() {
            let line = line.trim();
            if !line.starts_with('|') {
                continue;
            }
            let inner = line.trim_start_matches('|').trim_end_matches('|');
            let cells: Vec<String> = inner.split('|').map(|c| c.trim().to_string()).collect();
            if cells
                .first()
                .is_some_and(|c| c == "Model" || c.chars().all(|ch| ch == '-'))
            {
                continue;
            }
            rows.push(cells);
        }
        rows
    }

    #[test]
    fn models_md_matches_the_compiled_manifest() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../MODELS.md");
        let text = std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
        let rows = table_rows(&text);
        let mut expected = Vec::new();
        for model in manifest() {
            assert!(!model.files.is_empty(), "{}", model.name);
            for file in model.files {
                assert_eq!(file.sha256.len(), 64, "{}", file.name);
                assert!(
                    file.sha256.chars().all(|c| c.is_ascii_hexdigit()),
                    "{}",
                    file.name
                );
                assert!(file.bytes > 0, "{}", file.name);
                assert!(!file.name.contains(".."), "{}", file.name);
                expected.push(vec![
                    model.name.to_string(),
                    model.version.to_string(),
                    file.name.to_string(),
                    file.bytes.to_string(),
                    file.sha256.to_string(),
                    model.licence.to_string(),
                    file.url.to_string(),
                ]);
            }
        }
        assert_eq!(rows, expected, "MODELS.md drifted from oxi_ml::manifest()");
    }

    /// Only the models a tool really runs are runnable; `pp-ocr-en` is
    /// verified by `ml.ocr` but cannot be executed.
    #[test]
    fn runnable_models_are_the_ones_tools_execute() {
        let runnable: Vec<&str> = manifest()
            .iter()
            .filter(|m| m.runnable)
            .map(|m| m.name)
            .collect();
        assert_eq!(
            runnable,
            [
                "ocrs-en",
                "whisper-tiny",
                "whisper-base",
                "u2netp",
                "realesr-general-x4v3",
                "realesrgan-x4plus",
                "umxhq"
            ]
        );
    }
}
