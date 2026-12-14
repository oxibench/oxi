//! Stable `E-ML-*` errors.

use oxi_core::OxiError;

/// `model_dir` was not set and the in-memory store does not hold `file`.
/// WebAssembly has no `model_dir`, so there the hint names `installModel`.
pub(crate) fn missing_dir(tool: &str, model: &str, file: &str, bytes: u64, url: &str) -> OxiError {
    if cfg!(target_arch = "wasm32") {
        return OxiError::usage(
            "E-ML-MODEL-MISSING",
            format!("{tool} needs model `{model}`, and `{file}` is not installed"),
        )
        .with_hint(format!(
            "install `{file}` ({bytes} bytes from {url}) with installModel, then run again"
        ));
    }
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

/// A user-supplied model name that is not in the in-memory store (no `model_dir`).
pub(crate) fn not_installed(tool: &str, name: &str) -> OxiError {
    OxiError::usage(
        "E-ML-MODEL-MISSING",
        format!("{tool}: model file `{name}` is not installed"),
    )
    .with_hint(format!(
        "install `{name}` with installModel, or pass model_dir"
    ))
}
