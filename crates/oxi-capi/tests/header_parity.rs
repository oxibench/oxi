//! `include/oxi.h` and the `#[unsafe(no_mangle)] pub extern "C" fn` exports in
//! `src/lib.rs` must agree: same symbols, parameter names and types, return
//! types, constness, and the same doc text (whitespace-normalized). Any drift
//! fails here with both versions printed.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::BTreeMap;

const HEADER: &str = include_str!("../include/oxi.h");
const SOURCE: &str = include_str!("../src/lib.rs");

#[derive(Debug, PartialEq, Eq)]
struct Export {
    signature: String,
    doc: String,
}

fn collapse(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// `char **out` and `char** out` both become `char * * out`.
fn normalize_c(decl: &str) -> String {
    collapse(&decl.replace('*', " * "))
}

fn header_exports(header: &str) -> BTreeMap<String, Export> {
    let mut out = BTreeMap::new();
    let mut rest = header;
    while let Some(start) = rest.find("/**") {
        let after = &rest[start + 3..];
        let end = after.find("*/").expect("unterminated doc comment");
        let doc = after[..end]
            .lines()
            .map(|line| line.trim().trim_start_matches('*'))
            .collect::<Vec<_>>()
            .join(" ");
        let tail = &after[end + 2..];
        let stmt_end = tail.find(';').unwrap_or(tail.len());
        let stmt = collapse(&tail[..stmt_end]);
        rest = tail;
        if stmt.starts_with('#') || stmt.starts_with("typedef") || !stmt.contains('(') {
            continue;
        }
        let open = stmt.find('(').unwrap();
        let head = &stmt[..open];
        let name_at = head.rfind([' ', '*']).unwrap() + 1;
        let name = head[name_at..].to_string();
        let ret = normalize_c(&head[..name_at]);
        let params = stmt[open + 1..stmt.rfind(')').unwrap()].trim();
        let params = if params == "void" {
            String::new()
        } else {
            params
                .split(',')
                .map(normalize_c)
                .collect::<Vec<_>>()
                .join(", ")
        };
        let signature = format!("{ret} {name}({params})");
        assert!(
            out.insert(
                name.clone(),
                Export {
                    signature,
                    doc: collapse(&doc)
                }
            )
            .is_none(),
            "{name} declared twice in oxi.h"
        );
    }
    out
}

fn rust_to_c(ty: &str) -> &'static str {
    match collapse(ty).as_str() {
        "" => "void",
        "*const c_char" => "const char *",
        "*mut c_char" => "char *",
        "*mut *mut c_char" => "char **",
        "*mut c_void" => "void *",
        "*const u8" => "const uint8_t *",
        "*mut oxi_engine" => "oxi_engine *",
        "*mut oxi_cancel" => "oxi_cancel *",
        "oxi_event_cb" => "oxi_event_cb",
        "usize" => "size_t",
        // `c_int` is `i32` on every target this crate builds for.
        "i32" => "int",
        "u32" => "uint32_t",
        other => panic!("no C mapping for Rust type `{other}`; extend rust_to_c"),
    }
}

fn source_exports() -> BTreeMap<String, Export> {
    let marker = "#[unsafe(no_mangle)]\npub extern \"C\" fn ";
    let mut out = BTreeMap::new();
    let mut offset = 0;
    while let Some(found) = SOURCE[offset..].find(marker) {
        let at = offset + found;
        let doc = SOURCE[..at]
            .lines()
            .rev()
            .take_while(|line| line.trim_start().starts_with("///"))
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .map(|line| line.trim_start().trim_start_matches("///"))
            .collect::<Vec<_>>()
            .join(" ");
        let body = &SOURCE[at + marker.len()..];
        let open = body.find('(').unwrap();
        let name = body[..open].trim().to_string();
        let close = body.find(')').unwrap();
        let params = body[open + 1..close]
            .split(',')
            .map(str::trim)
            .filter(|param| !param.is_empty())
            .map(|param| {
                let (pname, ty) = param.split_once(':').unwrap();
                normalize_c(&format!("{} {}", rust_to_c(ty), pname.trim()))
            })
            .collect::<Vec<_>>()
            .join(", ");
        let brace = body.find('{').unwrap();
        let ret = body[close + 1..brace].trim().trim_start_matches("->");
        let signature = format!("{} {name}({params})", normalize_c(rust_to_c(ret)));
        assert!(
            out.insert(
                name.clone(),
                Export {
                    signature,
                    doc: collapse(&doc)
                }
            )
            .is_none(),
            "{name} exported twice"
        );
        offset = at + marker.len();
    }
    out
}

#[test]
fn every_export_matches_the_header() {
    let header = header_exports(HEADER);
    let source = source_exports();
    assert!(source.len() >= 15, "parsed only {:?}", source.keys());

    let header_names: Vec<_> = header.keys().collect();
    let source_names: Vec<_> = source.keys().collect();
    assert_eq!(header_names, source_names, "exported symbol sets differ");

    for (name, rust) in &source {
        let c = &header[name];
        assert_eq!(
            c.signature, rust.signature,
            "{name}: oxi.h vs lib.rs signature"
        );
        assert_eq!(c.doc, rust.doc, "{name}: oxi.h vs lib.rs doc comment");
        assert!(!rust.doc.is_empty(), "{name} has no doc comment");
    }
}

#[test]
fn every_extern_fn_is_no_mangle() {
    let externs = SOURCE.matches("pub extern \"C\" fn ").count();
    let exported = SOURCE
        .matches("#[unsafe(no_mangle)]\npub extern \"C\" fn ")
        .count();
    assert_eq!(
        externs, exported,
        "an extern fn is missing #[unsafe(no_mangle)]"
    );
}

#[test]
fn callback_typedef_and_abi_version_match() {
    assert!(
        HEADER.contains("typedef void (*oxi_event_cb)(const char *event_json, void *user_data);"),
        "oxi_event_cb typedef drifted"
    );
    assert!(
        SOURCE
            .contains("Option<extern \"C\" fn(event_json: *const c_char, user_data: *mut c_void)>")
    );
    assert!(HEADER.contains("#define OXI_ABI_VERSION 1u"));
    assert!(SOURCE.contains("pub const OXI_ABI_VERSION: u32 = 1;"));
    assert_eq!(oxi_capi::OXI_ABI_VERSION, 1);
    for opaque in ["oxi_engine", "oxi_cancel"] {
        assert!(
            HEADER.contains(&format!("typedef struct {opaque} {opaque};")),
            "{opaque} must stay an incomplete struct"
        );
    }
}

#[test]
fn header_parser_catches_drift() {
    let good = header_exports(HEADER);
    let constness = HEADER.replace(
        "int oxi_tools(oxi_engine *engine, char **out_json);",
        "int oxi_tools(const oxi_engine *engine, char **out_json);",
    );
    assert_ne!(constness, HEADER, "fixture line not found in oxi.h");
    assert_ne!(
        header_exports(&constness)["oxi_tools"].signature,
        good["oxi_tools"].signature
    );

    let doc = HEADER.replace("Free a cancel flag.", "Free a cancel flag twice.");
    assert_ne!(
        header_exports(&doc)["oxi_cancel_free"].doc,
        good["oxi_cancel_free"].doc
    );

    let missing = HEADER.replace("void oxi_string_free(char *ptr);", "");
    assert!(!header_exports(&missing).contains_key("oxi_string_free"));
}
