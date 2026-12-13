#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use super::{McpConfig, serve};
use serde_json::{Value as Json, json};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// 1×1 red PNG, same bytes the office bridge tests treat as a valid image.
const PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
    0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00,
    0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D, 0xB0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E,
    0x44, 0xAE, 0x42, 0x60, 0x82,
];

const CANARY: &str = "CANARY-oxi-mcp-bytes";
const SECRET: &str = "SECRET-oxi-mcp";

struct Tmp(PathBuf);

impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn tmp(label: &str) -> Tmp {
    static N: AtomicU64 = AtomicU64::new(0);
    let n = N.fetch_add(1, Ordering::Relaxed);
    let path = std::env::temp_dir().join(format!("oxi-mcp-{label}-{}-{n}", std::process::id()));
    std::fs::create_dir_all(&path).unwrap();
    Tmp(path)
}

fn session(allow: &[PathBuf], lines: &[String]) -> Vec<Json> {
    let config = McpConfig {
        allow_dirs: allow.to_vec(),
        engine_config: oxi::Config {
            jobs: 1,
            ..oxi::Config::default()
        },
        allow_experimental: false,
        mode: crate::McpMode::Full,
        families: Vec::new(),
        model_dir: None,
    };
    let mut input = lines.join("\n");
    input.push('\n');
    let mut output = Vec::new();
    serve(config, input.as_bytes(), &mut output).unwrap();
    let text = String::from_utf8(output).unwrap();
    text.lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| serde_json::from_str(line).unwrap_or_else(|err| panic!("{err}: {line}")))
        .collect()
}

fn req(id: i64, method: &str, params: Json) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    })
    .to_string()
}

fn call(id: i64, name: &str, arguments: Json) -> String {
    req(
        id,
        "tools/call",
        json!({"name": name, "arguments": arguments}),
    )
}

fn by_id(responses: &[Json], id: i64) -> &Json {
    responses
        .iter()
        .find(|response| response["id"].as_i64() == Some(id))
        .unwrap_or_else(|| panic!("missing response {id}: {responses:#?}"))
}

fn ok_body(response: &Json) -> Json {
    assert_eq!(
        response["result"]["isError"], false,
        "expected success: {response:#}"
    );
    body(response)
}

fn body(response: &Json) -> Json {
    let text = response["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or_else(|| panic!("no text: {response:#}"));
    serde_json::from_str(text).unwrap_or_else(|err| panic!("{err} in {text}"))
}

fn failure_code(response: &Json) -> String {
    assert_eq!(response["result"]["isError"], true, "{response:#}");
    let body = body(response);
    body["error"]["code"]
        .as_str()
        .or_else(|| body["failures"][0]["code"].as_str())
        .unwrap_or_else(|| panic!("no code: {body:#}"))
        .to_string()
}

fn assert_schema(name: &str, schema: &Json) {
    assert_eq!(schema["type"].as_str(), Some("object"), "{name}");
    assert_eq!(
        schema["additionalProperties"].as_bool(),
        Some(false),
        "{name}"
    );
    let props = schema["properties"]
        .as_object()
        .unwrap_or_else(|| panic!("{name} properties"));
    assert!(!props.is_empty(), "{name}");
    for (key, value) in props {
        assert!(value.is_object(), "{name}.{key}");
        let typed = value.get("type").is_some()
            || value.get("oneOf").is_some()
            || value.get("enum").is_some();
        assert!(typed, "{name}.{key} has no type");
    }
    let required = schema["required"].as_array().unwrap();
    for item in required {
        let key = item.as_str().unwrap();
        assert!(
            props.contains_key(key),
            "{name} required `{key}` is missing"
        );
    }
}

#[test]
fn sandbox_accepts_inside_and_refuses_escapes() {
    let dir = tmp("sand");
    let allow = std::fs::canonicalize(&dir.0).unwrap();
    let outside = tmp("out");
    let outside = std::fs::canonicalize(&outside.0).unwrap();
    let secret = outside.join("secret.txt");
    std::fs::write(&secret, SECRET).unwrap();
    let inside = allow.join("note.txt");
    std::fs::write(&inside, b"hello").unwrap();

    crate::sandbox::ensure_allowed(&inside.display().to_string(), std::slice::from_ref(&allow))
        .unwrap();
    let fresh = allow.join("nested").join("new.yaml");
    crate::sandbox::ensure_allowed(&fresh.display().to_string(), std::slice::from_ref(&allow))
        .unwrap();
    assert!(!fresh.exists(), "the check must not create the output");

    let err =
        crate::sandbox::ensure_allowed("../outside.txt", std::slice::from_ref(&allow)).unwrap_err();
    assert_eq!(err.code, "E-MCP-PATH-DENIED");
    let err =
        crate::sandbox::ensure_allowed(&secret.display().to_string(), std::slice::from_ref(&allow))
            .unwrap_err();
    assert_eq!(err.code, "E-MCP-PATH-DENIED");
    let err = crate::sandbox::ensure_allowed("-", std::slice::from_ref(&allow)).unwrap_err();
    assert_eq!(err.code, "E-MCP-PATH-DENIED");
    let err = crate::sandbox::ensure_allowed(&inside.display().to_string(), &[]).unwrap_err();
    assert_eq!(err.code, "E-MCP-PATH-DENIED");
    assert!(err.hint.as_deref().unwrap().contains("--allow-dir"));

    let escaped = allow
        .join("missing")
        .join("..")
        .join("..")
        .join("mcp-escaped.yaml");
    let err = crate::sandbox::ensure_allowed(
        &escaped.display().to_string(),
        std::slice::from_ref(&allow),
    )
    .unwrap_err();
    assert_eq!(err.code, "E-MCP-PATH-DENIED");
    assert!(!allow.parent().unwrap().join("mcp-escaped.yaml").exists());

    #[cfg(unix)]
    {
        let link = allow.join("link");
        std::os::unix::fs::symlink(&secret, &link).unwrap();
        let err = crate::sandbox::ensure_allowed(
            &link.display().to_string(),
            std::slice::from_ref(&allow),
        )
        .unwrap_err();
        assert_eq!(err.code, "E-MCP-PATH-DENIED");
        let link_dir = allow.join("outdir");
        std::os::unix::fs::symlink(&outside, &link_dir).unwrap();
        let through = link_dir.join("via-link.yaml");
        let err =
            crate::sandbox::ensure_allowed(&through.display().to_string(), &[allow]).unwrap_err();
        assert_eq!(err.code, "E-MCP-PATH-DENIED");
        assert!(!outside.join("via-link.yaml").exists());
    }
}

#[test]
fn missing_allow_dir_fails_before_the_engine() {
    let err = serve(
        McpConfig {
            allow_dirs: vec![PathBuf::from("/no/such/oxi-mcp-allow")],
            engine_config: oxi::Config::default(),
            allow_experimental: false,
            mode: crate::McpMode::Compact,
            families: Vec::new(),
            model_dir: None,
        },
        &b""[..],
        &mut Vec::new(),
    )
    .unwrap_err();
    assert_eq!(err.code, "E-MCP-ALLOW-DIR");
}

#[test]
fn json_rpc_session_covers_tools_and_sandbox() {
    let dir = tmp("sess");
    let allow = std::fs::canonicalize(&dir.0).unwrap();
    let outside = tmp("sess-out");
    let outside = std::fs::canonicalize(&outside.0).unwrap();
    let secret = outside.join("secret.txt");
    std::fs::write(&secret, SECRET).unwrap();
    let json_path = allow.join("note.json");
    std::fs::write(&json_path, format!("{{\"hello\":\"{CANARY}\"}}\n")).unwrap();
    let csv_path = allow.join("rows.csv");
    std::fs::write(&csv_path, b"a,b,c\n1,2,3\n4,5,6\n").unwrap();
    let png_path = allow.join("dot.png");
    std::fs::write(&png_path, PNG).unwrap();
    #[cfg(unix)]
    let link = {
        let link = allow.join("link");
        std::os::unix::fs::symlink(&secret, &link).unwrap();
        link
    };

    let dry = allow.join("dry.yaml");
    let converted = allow.join("out.yaml");
    let pretty = allow.join("pretty.json");
    let bad = allow.join("bad.json");
    let small = allow.join("small.png");
    let explained = allow.join("explain.yaml");
    let ran = allow.join("run.yaml");
    let escaped = allow
        .join("missing")
        .join("..")
        .join("..")
        .join("mcp-escaped.yaml");
    let outside_out = outside.join("stolen.yaml");

    let mut lines = vec![
        req(
            1,
            "initialize",
            json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "test", "version": "0"}
            }),
        ),
        json!({"jsonrpc": "2.0", "method": "notifications/initialized"}).to_string(),
        req(2, "ping", json!({})),
        req(3, "initialize", json!({"protocolVersion": "2025-03-26"})),
        req(4, "tools/list", json!({})),
        "{not-json".to_string(),
        req(5, "ping", json!({})),
        req(6, "nope", json!({})),
        req(7, "tools/call", json!({})),
        call(
            10,
            "oxi_probe",
            json!({"path": json_path.display().to_string()}),
        ),
        call(
            11,
            "oxi_probe",
            json!({"path": csv_path.display().to_string()}),
        ),
        call(
            12,
            "oxi_probe",
            json!({"path": png_path.display().to_string()}),
        ),
        call(
            13,
            "oxi_convert",
            json!({
                "input": json_path.display().to_string(),
                "output": dry.display().to_string(),
                "format": "yaml",
                "dry_run": true
            }),
        ),
        call(
            14,
            "oxi_convert",
            json!({
                "input": json_path.display().to_string(),
                "output": converted.display().to_string(),
                "format": "yaml",
                "dry_run": false
            }),
        ),
        call(
            15,
            "data_format",
            json!({
                "inputs": [json_path.display().to_string()],
                "output": pretty.display().to_string(),
                "indent": 4
            }),
        ),
        call(
            16,
            "data_format",
            json!({
                "inputs": [json_path.display().to_string()],
                "output": bad.display().to_string(),
                "indent": 0
            }),
        ),
        call(
            17,
            "crypto_hash",
            json!({
                "inputs": [json_path.display().to_string()],
                "algorithm": "sha256"
            }),
        ),
        call(
            18,
            "crypto_hash",
            json!({
                "inputs": [json_path.display().to_string()],
                "not_an_option": true
            }),
        ),
        call(
            19,
            "image_resize",
            json!({
                "inputs": [png_path.display().to_string()],
                "output": small.display().to_string(),
                "width": 1
            }),
        ),
        call(
            20,
            "oxi_explain",
            json!({
                "input": json_path.display().to_string(),
                "output": explained.display().to_string(),
                "format": "yaml"
            }),
        ),
        call(
            21,
            "oxi_run",
            json!({
                "inputs": [json_path.display().to_string()],
                "output": ran.display().to_string(),
                "format": "yaml",
                "pipeline": ""
            }),
        ),
        call(30, "oxi_probe", json!({"path": "../outside.txt"})),
        call(
            31,
            "oxi_probe",
            json!({"path": secret.display().to_string()}),
        ),
        call(32, "oxi_probe", json!({"path": "-"})),
        call(
            33,
            "oxi_convert",
            json!({
                "input": json_path.display().to_string(),
                "output": escaped.display().to_string(),
                "format": "yaml"
            }),
        ),
        call(
            34,
            "oxi_convert",
            json!({
                "input": json_path.display().to_string(),
                "output": outside_out.display().to_string(),
                "format": "yaml"
            }),
        ),
    ];
    #[cfg(unix)]
    lines.push(call(
        35,
        "oxi_probe",
        json!({"path": link.display().to_string()}),
    ));

    let responses = session(std::slice::from_ref(&allow), &lines);

    let init = by_id(&responses, 1);
    assert_eq!(
        init["result"]["protocolVersion"].as_str(),
        Some("2024-11-05")
    );
    assert_eq!(
        init["result"]["serverInfo"]["name"].as_str(),
        Some("oxibench")
    );
    assert!(init["result"]["serverInfo"]["version"].is_string());
    assert!(init["result"]["capabilities"]["tools"].is_object());
    assert_eq!(by_id(&responses, 2)["result"], json!({}));
    assert_eq!(
        by_id(&responses, 3)["result"]["protocolVersion"].as_str(),
        Some("2025-03-26")
    );
    assert!(
        responses
            .iter()
            .any(|response| response["error"]["code"].as_i64() == Some(-32700)),
        "malformed JSON must be a parse error"
    );
    assert_eq!(by_id(&responses, 5)["result"], json!({}));
    assert_eq!(by_id(&responses, 6)["error"]["code"].as_i64(), Some(-32601));
    assert_eq!(by_id(&responses, 7)["error"]["code"].as_i64(), Some(-32602));

    let tools = by_id(&responses, 4)["result"]["tools"].as_array().unwrap();
    let names: Vec<&str> = tools
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    for required in [
        "oxi_probe",
        "oxi_convert",
        "oxi_run",
        "oxi_explain",
        "data_format",
        "crypto_hash",
        "image_resize",
        "pdf_merge",
        "text_count",
    ] {
        assert!(names.contains(&required), "missing {required}");
    }
    for hidden in ["data_decode_json", "data_encode_yaml", "image_decode_png"] {
        assert!(
            !names.contains(&hidden),
            "{hidden} is a codec and must stay off the list"
        );
    }
    assert!(names.len() > 20, "tool count {}", names.len());
    for tool in tools {
        let name = tool["name"].as_str().unwrap();
        assert!(tool["description"].as_str().unwrap().len() > 8, "{name}");
        assert_schema(name, &tool["inputSchema"]);
    }
    let data_format = tools
        .iter()
        .find(|tool| tool["name"].as_str() == Some("data_format"))
        .unwrap();
    assert!(data_format["inputSchema"]["properties"]["indent"].is_object());
    assert!(data_format["inputSchema"]["properties"]["dry_run"].is_object());
    let resize = tools
        .iter()
        .find(|tool| tool["name"].as_str() == Some("image_resize"))
        .unwrap();
    assert!(resize["inputSchema"]["properties"]["width"].is_object());
    assert!(resize["inputSchema"]["properties"]["fit"]["enum"].is_array());

    let probe = ok_body(by_id(&responses, 10));
    assert_eq!(probe["probe"]["format"].as_str(), Some("json"));
    assert!(probe["probe"]["size"].as_u64().unwrap() > 0);
    assert!(!probe.to_string().contains(CANARY));
    assert_eq!(
        ok_body(by_id(&responses, 11))["probe"]["format"].as_str(),
        Some("csv")
    );
    assert_eq!(
        ok_body(by_id(&responses, 12))["probe"]["format"].as_str(),
        Some("png")
    );

    let planned = ok_body(by_id(&responses, 13));
    assert!(!dry.exists(), "dry_run wrote a file");
    assert!(!planned["explain"].as_array().unwrap().is_empty());
    assert_eq!(planned["outputs"].as_array().unwrap().len(), 0);

    let converted_body = ok_body(by_id(&responses, 14));
    assert!(converted.is_file(), "convert did not write the output");
    let yaml = std::fs::read_to_string(&converted).unwrap();
    assert!(yaml.contains(CANARY), "{yaml}");
    assert!(!converted_body.to_string().contains(CANARY));
    assert!(converted_body["outputs"][0]["size"].as_u64().unwrap() > 0);
    assert!(
        converted_body["outputs"][0]["path"]
            .as_str()
            .unwrap()
            .contains("out.yaml")
    );

    let formatted = ok_body(by_id(&responses, 15));
    let pretty_text = std::fs::read_to_string(&pretty).unwrap();
    assert!(pretty_text.contains('\n'), "{pretty_text}");
    assert!(pretty_text.contains(CANARY));
    assert!(!formatted.to_string().contains(CANARY));
    assert_eq!(failure_code(by_id(&responses, 16)), "E-OPT-RANGE");
    assert!(!bad.exists(), "a rejected option must not write the output");

    let hashed = ok_body(by_id(&responses, 17));
    let digest = hashed["inspect"][0]["result"]["digests"]["sha256"]
        .as_str()
        .unwrap();
    assert_eq!(digest.len(), 64);
    assert!(digest.chars().all(|ch| ch.is_ascii_hexdigit()));
    assert_eq!(failure_code(by_id(&responses, 18)), "E-OPT-UNKNOWN");

    let resized = ok_body(by_id(&responses, 19));
    assert!(small.is_file());
    assert!(resized["outputs"][0]["size"].as_u64().unwrap() > 8);
    assert!(!resized.to_string().contains("PNG"));

    let explanation = ok_body(by_id(&responses, 20));
    assert!(!explained.exists(), "oxi_explain wrote a file");
    assert!(!explanation["explain"].as_array().unwrap().is_empty());
    let ran_body = ok_body(by_id(&responses, 21));
    assert!(ran.is_file());
    assert!(std::fs::read_to_string(&ran).unwrap().contains(CANARY));
    assert!(!ran_body.to_string().contains(CANARY));

    for id in [30, 31, 32, 33, 34] {
        let response = by_id(&responses, id);
        assert_eq!(failure_code(response), "E-MCP-PATH-DENIED", "{response:#}");
        assert!(
            !response.to_string().contains(SECRET),
            "refused call leaked file bytes: {response:#}"
        );
    }
    assert!(!outside_out.exists());
    assert!(!Path::new(&escaped).exists());
    assert!(!allow.parent().unwrap().join("mcp-escaped.yaml").exists());
    #[cfg(unix)]
    {
        let response = by_id(&responses, 35);
        assert_eq!(failure_code(response), "E-MCP-PATH-DENIED");
        assert!(!response.to_string().contains(SECRET));
    }
}

#[test]
fn empty_allow_dirs_refuse_every_path() {
    let dir = tmp("empty");
    let file = dir.0.join("note.json");
    std::fs::write(&file, b"{}\n").unwrap();
    let responses = session(
        &[],
        &[call(
            1,
            "oxi_probe",
            json!({"path": file.display().to_string()}),
        )],
    );
    let response = by_id(&responses, 1);
    assert_eq!(failure_code(response), "E-MCP-PATH-DENIED");
    let body = body(response);
    let hint = body["error"]["hint"].as_str().unwrap();
    assert!(hint.contains("--allow-dir"), "{hint}");
}

#[test]
fn compact_tools_list_is_five_tools_and_much_smaller_than_full() {
    let dir = tmp("compact");
    let allow = std::fs::canonicalize(&dir.0).unwrap();
    let engine_config = oxi::Config {
        jobs: 1,
        ..oxi::Config::default()
    };
    let list = |mode: crate::McpMode| {
        let config = McpConfig {
            allow_dirs: vec![allow.clone()],
            engine_config: engine_config.clone(),
            allow_experimental: false,
            mode,
            families: Vec::new(),
            model_dir: None,
        };
        let mut input = req(1, "tools/list", json!({}));
        input.push('\n');
        let mut output = Vec::new();
        serve(config, input.as_bytes(), &mut output).unwrap();
        let text = String::from_utf8(output).unwrap();
        let response: Json = serde_json::from_str(text.lines().next().unwrap()).unwrap();
        response["result"].clone()
    };
    let compact = list(crate::McpMode::Compact);
    let names: Vec<&str> = compact["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        vec![
            "oxi_probe",
            "oxi_convert",
            "oxi_search_tools",
            "oxi_run_tool",
            "oxi_explain"
        ]
    );
    let compact_bytes = serde_json::to_vec(&compact).unwrap().len();
    let full_bytes = serde_json::to_vec(&list(crate::McpMode::Full))
        .unwrap()
        .len();
    assert!(
        compact_bytes < 8_000,
        "compact tools/list is {compact_bytes} bytes"
    );
    assert!(
        full_bytes > compact_bytes * 5,
        "full {full_bytes} vs compact {compact_bytes}"
    );
    eprintln!("mcp tools/list compact={compact_bytes} bytes full={full_bytes} bytes");
}

#[cfg(target_os = "macos")]
#[test]
fn macos_apple_tools_are_searchable_and_png_converts_to_heic() {
    let dir = tmp("apple");
    let allow = std::fs::canonicalize(&dir.0).unwrap();
    let png_path = allow.join("dot.png");
    std::fs::write(&png_path, PNG).unwrap();
    let heic_path = allow.join("dot.heic");

    let responses = session(
        std::slice::from_ref(&allow),
        &[
            call(1, "oxi_search_tools", json!({"query": "ocr"})),
            call(
                2,
                "oxi_convert",
                json!({
                    "input": png_path.display().to_string(),
                    "output": heic_path.display().to_string(),
                    "format": "heic"
                }),
            ),
        ],
    );

    let found = ok_body(by_id(&responses, 1));
    let ids: Vec<&str> = found["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|tool| tool["id"].as_str())
        .collect();
    assert!(ids.contains(&"apple.ocr"), "apple.ocr missing: {ids:?}");
    assert!(
        ids.contains(&"apple.ocr-pdf"),
        "apple.ocr-pdf missing: {ids:?}"
    );

    let converted = ok_body(by_id(&responses, 2));
    assert!(converted["outputs"][0]["size"].as_u64().unwrap() > 0);
    let bytes = std::fs::read(&heic_path).unwrap();
    // ISO-BMFF `ftyp` box with a HEIF brand.
    assert_eq!(&bytes[4..8], b"ftyp", "not an ISO-BMFF file");
    let brand = std::str::from_utf8(&bytes[8..12]).unwrap();
    assert!(
        ["heic", "heix", "mif1", "msf1", "hevc"].contains(&brand),
        "unexpected brand {brand}"
    );
}

/// A 2×2 24-bit BMP, white.
#[cfg(feature = "ml")]
fn white_bmp() -> Vec<u8> {
    let mut b = Vec::new();
    b.extend_from_slice(b"BM");
    b.extend_from_slice(&(54u32 + 16).to_le_bytes());
    b.extend_from_slice(&[0, 0, 0, 0]);
    b.extend_from_slice(&54u32.to_le_bytes());
    b.extend_from_slice(&40u32.to_le_bytes());
    b.extend_from_slice(&2i32.to_le_bytes());
    b.extend_from_slice(&2i32.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&24u16.to_le_bytes());
    b.extend_from_slice(&[0u8; 24]);
    // Two rows of 2 pixels (6 bytes) padded to 8.
    for _ in 0..2 {
        b.extend_from_slice(&[255, 255, 255, 255, 255, 255, 0, 0]);
    }
    b
}

/// The server gives `ml.*` tools its own default model directory, as the
/// CLI does, without that directory having to be inside --allow-dir. A
/// `model_dir` the client passes is still sandboxed.
#[cfg(feature = "ml")]
#[test]
fn ml_tools_get_the_server_model_dir() {
    let work = tmp("ml-work");
    let models = tmp("ml-models");
    let allow = std::fs::canonicalize(&work.0).unwrap();
    let image = allow.join("page.bmp");
    std::fs::write(&image, white_bmp()).unwrap();
    let models_dir = std::fs::canonicalize(&models.0).unwrap();
    let run = |model_dir: Option<PathBuf>, args: Json| {
        let config = McpConfig {
            allow_dirs: vec![allow.clone()],
            engine_config: oxi::Config {
                jobs: 1,
                ..oxi::Config::default()
            },
            allow_experimental: true,
            mode: crate::McpMode::Full,
            families: Vec::new(),
            model_dir,
        };
        let mut input = call(1, "oxi_run_tool", args);
        input.push('\n');
        let mut output = Vec::new();
        serve(config, input.as_bytes(), &mut output).unwrap();
        let text = String::from_utf8(output).unwrap();
        let response: Json = serde_json::from_str(text.lines().next().unwrap()).unwrap();
        response
    };
    let args = json!({"tool": "ml.ocr", "inputs": [image.to_string_lossy()]});

    // With the server's directory: the missing weights are looked for there.
    let response = run(Some(models_dir.clone()), args.clone());
    assert_eq!(
        failure_code(&response),
        "E-ML-MODEL-MISSING",
        "{response:#}"
    );
    let shown = response.to_string();
    assert!(
        shown.contains(&models_dir.display().to_string()),
        "{response:#}"
    );

    // Without one: ml.ocr says model_dir is unset, and names no directory.
    let response = run(None, args);
    assert_ne!(failure_code(&response), "E-MCP-PATH-DENIED", "{response:#}");
    assert!(
        !response
            .to_string()
            .contains(&models_dir.display().to_string()),
        "{response:#}"
    );

    // A client-chosen model_dir outside --allow-dir is refused.
    let response = run(
        Some(models_dir.clone()),
        json!({
            "tool": "ml.ocr",
            "inputs": [image.to_string_lossy()],
            "options": {"model_dir": models_dir.to_string_lossy()},
        }),
    );
    assert_eq!(failure_code(&response), "E-MCP-PATH-DENIED", "{response:#}");
}
