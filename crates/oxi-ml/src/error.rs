//! Stable `E-ML-*` errors.

use oxi_core::OxiError;

pub(crate) fn not_implemented(tool: &str) -> OxiError {
    OxiError::unsupported(
        "E-ML-NOT-IMPLEMENTED",
        format!(
            "{tool} verified the input and the model files, but this build has no checked neural forward pass"
        ),
    )
    .with_hint(
        "refusing to invent text, a matte or upscaled pixels; see MODELS.md for the weights a future runtime must load",
    )
}

pub(crate) fn missing_dir(tool: &str, model: &str, file: &str, bytes: u64, url: &str) -> OxiError {
    OxiError::usage(
        "E-ML-MODEL-MISSING",
        format!("{tool} needs model `{model}`, and model_dir was not set"),
    )
    .with_hint(format!(
        "run `oxi models download {model}`, or pass model_dir and place `{file}` in it ({bytes} bytes from {url})"
    ))
}

pub(crate) fn missing_file(
    dir: &std::path::Path,
    model: &str,
    name: &str,
    bytes: u64,
    url: &str,
) -> OxiError {
    OxiError::usage(
        "E-ML-MODEL-MISSING",
        format!("model file `{name}` is not in `{}`", dir.display()),
    )
    .with_hint(format!(
        "run `oxi models download {model}`, or place `{name}` in `{}` ({bytes} bytes from {url})",
        dir.display()
    ))
}
