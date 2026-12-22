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
