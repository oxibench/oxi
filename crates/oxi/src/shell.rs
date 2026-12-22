//! What the shells (CLI, C, Python, Node, WASM) would otherwise each write.

use crate::{Arity, Role, Stability, Tool};

/// The role as every shell spells it.
pub fn role_name(role: Role) -> &'static str {
    match role {
        Role::Decode => "decode",
        Role::Encode => "encode",
        Role::Convert => "convert",
        Role::Transform => "transform",
        Role::Inspect => "inspect",
    }
}

fn arity_name(arity: Arity) -> &'static str {
    match arity {
        Arity::One => "one",
        Arity::Many => "many",
    }
}

/// JSON description of a tool, as `oxi tools --json` prints it.
pub fn tool_json(tool: &dyn Tool) -> serde_json::Value {
    let sig = tool.signature();
    serde_json::json!({
        "id": tool.id(),
        "family": crate::tool::family_of(tool.id()),
        "summary": tool.summary(),
        "role": role_name(sig.role),
        "stability": match tool.stability() {
            Stability::Stable => "stable",
            Stability::Experimental => "experimental",
        },
        "input": sig.input.to_string(),
        "output": sig.output.to_string(),
        "input_arity": arity_name(sig.input_arity),
        "output_arity": arity_name(sig.output_arity),
        "options": tool.options().json_schema(),
    })
}

/// The AI models this build can run, as `oxi models` knows them. Empty without `ml`.
#[cfg(not(target_arch = "wasm32"))]
pub fn model_specs() -> Vec<oxi_io::models::ModelSpec> {
    #[cfg(feature = "ml")]
    let specs = oxi_ml::manifest()
        .iter()
        .map(|m| oxi_io::models::ModelSpec {
            name: m.name.to_string(),
            version: m.version.to_string(),
            summary: m.summary.to_string(),
            licence: m.licence.to_string(),
            runnable: m.runnable,
            files: m
                .files
                .iter()
                .map(|f| oxi_io::models::FileSpec {
                    name: f.name.to_string(),
                    bytes: f.bytes,
                    sha256: f.sha256.to_string(),
                    url: f.url.to_string(),
                })
                .collect(),
        })
        .collect();
    #[cfg(not(feature = "ml"))]
    let specs = Vec::new();
    specs
}

/// The text of a caught panic.
pub fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(message) = payload.downcast_ref::<&str>() {
        return (*message).to_string();
    }
    if let Some(message) = payload.downcast_ref::<String>() {
        return message.clone();
    }
    "the native binding panicked".to_string()
}
