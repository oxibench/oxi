//! The target-independent half of the WASM shell: job preparation, JSON
//! renderings of tools, errors and module metadata. Everything here builds and
//! is unit-tested natively; `bindings` only moves values across the JS boundary.

use oxi::{
    Arity, CancelToken, Engine, Input, Job, Kind, OxiError, Registry, Reporter, Result, Role,
    RunSummary, Stability, Tool,
};
use serde_json::{Value as Json, json};
use std::collections::BTreeSet;
use std::sync::Arc;

/// Version of the worker message protocol and of the module manifest. The JS
/// side (`js/protocol.ts`) carries the same number in every message.
pub const PROTOCOL_VERSION: u32 = 1;

/// Name of this module, from the cargo feature set it was built with. The build
/// script builds one `.wasm` per name.
pub fn module_name() -> &'static str {
    if cfg!(feature = "all") {
        "all"
    } else if cfg!(feature = "ml") {
        "ml"
    } else if cfg!(feature = "image-avif") {
        "image-avif"
    } else if cfg!(feature = "image-svg") {
        "image-svg"
    } else if cfg!(feature = "image-trace") {
        "image-trace"
    } else if cfg!(feature = "image") {
        "image"
    } else if cfg!(feature = "pdf-office") {
        "pdf-office"
    } else if cfg!(feature = "pdf-render") {
        "pdf-render"
    } else if cfg!(feature = "pdf") {
        "pdf"
    } else if cfg!(feature = "office-pdf") {
        "office-pdf"
    } else if cfg!(feature = "office") {
        "office"
    } else if cfg!(feature = "slides") {
        "slides"
    } else if cfg!(feature = "sheet") {
        "sheet"
    } else if cfg!(feature = "archive") {
        "archive"
    } else if cfg!(feature = "font") {
        "font"
    } else if cfg!(feature = "audio") {
        "audio"
    } else if cfg!(feature = "video") {
        "video"
    } else if cfg!(feature = "core") {
        "core"
    } else {
        "bare"
    }
}

/// The registry of this module: detection plus the enabled families. Same
/// order as `oxi::registry()`.
///
/// Each module registers only what its jobs need, so LTO drops the rest of a
/// family's code. The aim is that every conversion the site offers runs in a
/// family module, never in the 16 MB `all` module: the comments say which
/// conversions each extra registration keeps out of `all`.
pub fn registry() -> Arc<Registry> {
    let mut reg = Registry::new();
    oxi_detect::register(&mut reg);
    // The render family's tools work on vector pages, which only slides and
    // SVG give. `office-pdf` links the crate for Typst's fonts but has no
    // pages: its `render.to-svg` would make the site pick it for documents to
    // SVG and fail there.
    #[cfg(all(feature = "render", any(feature = "slides", feature = "image-svg")))]
    oxi_render::register(&mut reg);
    register_pdf(&mut reg);
    register_image(&mut reg);
    #[cfg(feature = "office")]
    oxi_office::register(&mut reg);
    // A sheet as a web page or a Markdown table, in the sheet module.
    #[cfg(all(feature = "sheet", not(feature = "office")))]
    oxi_office::codecs::register_web_encoders(&mut reg);
    #[cfg(feature = "office-pdf")]
    oxi_typst_bridge::register(&mut reg);
    #[cfg(feature = "slides")]
    oxi_slides::register(&mut reg);
    // `office-pdf` reads spreadsheets too: XLSX, ODS, CSV and TSV to PDF.
    #[cfg(any(feature = "sheet", feature = "office-pdf"))]
    oxi_sheet::register(&mut reg);
    #[cfg(feature = "archive")]
    oxi_archive::register(&mut reg);
    #[cfg(feature = "core")]
    {
        oxi_data::register(&mut reg);
        oxi_text::register(&mut reg);
        oxi_crypto::register(&mut reg);
    }
    #[cfg(all(feature = "base", not(feature = "core")))]
    {
        oxi_data::register_codecs(&mut reg);
        oxi_text::register_prober(&mut reg);
    }
    #[cfg(feature = "font")]
    oxi_font::register(&mut reg);
    #[cfg(feature = "audio")]
    oxi_audio::register(&mut reg);
    #[cfg(feature = "video")]
    oxi_video::register(&mut reg);
    #[cfg(feature = "ml")]
    oxi_ml::register(&mut reg);
    Arc::new(reg)
}

/// The PDF family's share of this module.
#[allow(unused_variables)]
fn register_pdf(reg: &mut Registry) {
    // `pdf` has the structure tools, `pdf-render` the hayro tools; `all` both.
    #[cfg(feature = "pdf")]
    oxi_pdf::register_structure(reg);
    #[cfg(feature = "pdf-render")]
    oxi_pdf::register_render(reg);
    #[cfg(all(feature = "pdf-render", not(feature = "pdf")))]
    reg.add_prober(oxi_pdf::PdfProber);
    // Images to PDF (`pdf.encode.raster`, lopdf only) where the images are
    // decoded: PNG, TIFF, GIF and the rest in `pdf-render`, AVIF in `image-avif`.
    #[cfg(all(
        any(feature = "pdf-render", feature = "image-avif"),
        not(feature = "pdf")
    ))]
    reg.add(oxi_pdf::EncodeRaster);
    // JPEG to PDF without re-encoding, where the JPEG decoder is linked too
    // (it decodes the JPEGs a PDF reader may not take as they are).
    #[cfg(any(
        feature = "pdf-render",
        feature = "image-avif",
        all(feature = "pdf", feature = "image")
    ))]
    reg.add(oxi_pdf::JpegToPdf);
    // Documents and sheets to PNG, JPEG, WebP or SVG go through PDF: the
    // hayro edges (Typst links hayro anyway).
    // The site renders every page of a document with `pdf.render` and
    // `pdf.to-svg` after the planner's route to PDF.
    #[cfg(all(feature = "office-pdf", not(feature = "pdf-render")))]
    {
        reg.add(oxi_pdf::ConvertPdfRaster);
        reg.add(oxi_pdf::ConvertPdfSvg);
        reg.add(oxi_pdf::Render);
        reg.add(oxi_pdf::ToSvg);
    }
}

/// The image family's share of this module.
#[allow(unused_variables)]
fn register_image(reg: &mut Registry) {
    // `image`: every codec compiled in plus the image tools; `all` has it with
    // every codec feature on. The smaller modules carry no image tools.
    #[cfg(feature = "image")]
    {
        oxi_image::register_codecs(reg);
        oxi_image::register_tools(reg);
    }
    // `image-avif` and `video`: every raster codec (AVIF too in `image-avif`),
    // so BMP, GIF, ICO, QOI and TIFF convert to and from AVIF, and video frames
    // come out (and GIFs go in) in any raster format.
    #[cfg(all(not(feature = "image"), any(feature = "image-avif", feature = "video")))]
    oxi_image::register_codecs(reg);
    // To ICO the site first fits the picture in 256 px with `image.resize`.
    #[cfg(all(
        not(feature = "image"),
        any(feature = "image-avif", feature = "image-svg")
    ))]
    oxi_image::register_resize(reg);
    // `image-svg`: SVG to every raster format, and to vector pages for PDF.
    #[cfg(all(not(feature = "image"), feature = "image-svg"))]
    {
        oxi_image::register_svg(reg);
        oxi_image::register_svg_vector(reg);
        oxi_image::register_encoders(reg);
        oxi_image::register_prober(reg);
    }
    // `image-trace`: every raster format to SVG.
    #[cfg(all(not(feature = "image"), feature = "image-trace"))]
    {
        oxi_image::register_decoders(reg);
        oxi_image::register_trace(reg);
        oxi_image::register_prober(reg);
    }
    // `ml`: the web formats in and out, for the rasters its tools take and give.
    #[cfg(all(
        feature = "ml",
        not(any(
            feature = "image",
            feature = "image-avif",
            feature = "image-svg",
            feature = "image-trace",
            feature = "video"
        ))
    ))]
    oxi_image::register_web_codecs(reg);
    // `pdf-render`: PDF pages to PNG, JPEG or WebP, and any raster format to PDF.
    #[cfg(all(feature = "pdf-render", not(feature = "image-codecs")))]
    {
        oxi_image::register_decoders(reg);
        oxi_image::register_web_encoders(reg);
    }
    // Pages (documents, sheets, slides) to PNG, JPEG or WebP.
    #[cfg(all(
        any(feature = "office-pdf", feature = "slides"),
        not(any(feature = "image-codecs", feature = "pdf-render"))
    ))]
    oxi_image::register_web_encoders(reg);
}

/// An engine over [`registry`].
pub fn engine(config: oxi::Config) -> Result<Engine> {
    Engine::with_registry(config, registry())
}

/// Families whose tools are compiled into this module (`detect` is always present).
pub fn families() -> Vec<&'static str> {
    let mut f = vec!["detect"];
    for (on, name) in [
        (
            cfg!(all(
                feature = "render",
                any(feature = "slides", feature = "image-svg")
            )),
            "render",
        ),
        (cfg!(feature = "base"), "data"),
        (cfg!(feature = "base"), "text"),
        (cfg!(feature = "core"), "crypto"),
        (
            cfg!(any(
                feature = "image-codecs",
                feature = "pdf-render",
                feature = "office-pdf",
                feature = "slides"
            )),
            "image",
        ),
        (
            cfg!(any(
                feature = "pdf",
                feature = "pdf-render",
                feature = "image-avif",
                feature = "office-pdf"
            )),
            "pdf",
        ),
        (cfg!(any(feature = "office", feature = "sheet")), "office"),
        (cfg!(feature = "office-pdf"), "typst"),
        (cfg!(feature = "slides"), "slides"),
        (
            cfg!(any(feature = "sheet", feature = "office-pdf")),
            "sheet",
        ),
        (cfg!(feature = "archive"), "archive"),
        (cfg!(feature = "font"), "font"),
        (cfg!(feature = "audio"), "audio"),
        (cfg!(feature = "video"), "video"),
        (cfg!(feature = "ml"), "ml"),
    ] {
        if on {
            f.push(name);
        }
    }
    f
}

fn role_name(r: Role) -> &'static str {
    match r {
        Role::Decode => "decode",
        Role::Encode => "encode",
        Role::Convert => "convert",
        Role::Transform => "transform",
        Role::Inspect => "inspect",
    }
}

fn arity_name(a: Arity) -> &'static str {
    if a == Arity::Many { "many" } else { "one" }
}

/// One tool as JSON, in the shape `oxi tools --json` prints.
pub fn tool_json(tool: &dyn Tool) -> Json {
    let sig = tool.signature();
    json!({
        "id": tool.id(),
        "family": oxi::tool::family_of(tool.id()),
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

/// Every tool in the registry (codecs included), sorted by id.
pub fn tools_json(reg: &Registry) -> Json {
    let mut tools: Vec<&dyn Tool> = reg.tools().collect();
    tools.sort_by_key(|t| t.id());
    Json::Array(tools.into_iter().map(tool_json).collect())
}

/// What this module can do, for the manifest: its name, families, tool ids and
/// the formats its tools read and write.
pub fn module_info(reg: &Registry) -> Json {
    let mut tools = BTreeSet::new();
    let mut reads = BTreeSet::new();
    let mut writes = BTreeSet::new();
    for t in reg.tools() {
        tools.insert(t.id().to_string());
        let sig = t.signature();
        if let Kind::Format(f) = sig.input {
            reads.insert(f.as_str());
        }
        if let Kind::Format(f) = sig.output {
            writes.insert(f.as_str());
        }
    }
    // The core table, then the inputs `oxi-detect` knows beyond it (XLS, DOC,
    // PPT, PSD, TGA, Netpbm) so the site maps their extensions too.
    let formats: serde_json::Map<String, Json> = oxi::format::FORMATS
        .iter()
        .chain(oxi_detect::extra::FORMATS)
        .map(|f| (f.id.as_str().to_string(), json!(f.extensions)))
        .collect();
    json!({
        "protocol_version": PROTOCOL_VERSION,
        "schema_version": oxi::SCHEMA_VERSION,
        "module": module_name(),
        "version": env!("CARGO_PKG_VERSION"),
        "families": families(),
        "threads": false,
        "fonts": json!({"external": fonts_external(), "used": uses_fonts()}),
        "ml": has_ml(),
        "tools": tools,
        "reads": reads,
        "writes": writes,
        "formats": formats,
        "routes": routes(reg),
    })
}

/// Plain conversions this module's planner finds: for every format a tool
/// reads, the formats a tool writes that it reaches, cheapest first. A target
/// whose route loses information carries a `~` prefix (`"~jpeg"`). The site
/// shows "Convert to" choices from this table without loading a module.
pub fn routes(reg: &Registry) -> Json {
    let mut reads = BTreeSet::new();
    let mut writes = BTreeSet::new();
    for t in reg.tools() {
        let sig = t.signature();
        if !sig.is_edge() {
            continue;
        }
        if let Kind::Format(f) = sig.input {
            reads.insert(f);
        }
        if let Kind::Format(f) = sig.output {
            writes.insert(f);
        }
    }
    let mut out = serde_json::Map::new();
    for from in reads {
        let mut targets = Vec::new();
        for (kind, _) in oxi::planner::reachable(reg, Kind::Format(from)) {
            let Kind::Format(to) = kind else { continue };
            if to == from || !writes.contains(&to) {
                continue;
            }
            let Ok(route) = oxi::planner::plan(reg, Kind::Format(from), kind) else {
                continue;
            };
            let id = to.as_str();
            targets.push(Json::String(if route.lossy {
                format!("~{id}")
            } else {
                id.to_string()
            }));
        }
        if !targets.is_empty() {
            out.insert(from.as_str().to_string(), Json::Array(targets));
        }
    }
    Json::Object(out)
}

/// An error as the object JavaScript receives: `code`, `message`, `hint`,
/// `exit_code`, `kind` and `location`.
pub fn error_json(e: &OxiError) -> Json {
    json!({
        "code": e.code,
        "message": e.message,
        "hint": e.hint,
        "exit_code": e.exit_code(),
        "kind": format!("{:?}", e.kind).to_ascii_lowercase(),
        "location": e.location,
    })
}

/// A file handed over from JavaScript.
#[derive(Debug, Clone)]
pub struct InputFile {
    /// The bytes.
    pub data: Vec<u8>,
    /// File-name hint (detection tie-breaker, output naming).
    pub name: Option<String>,
}

/// Parse a job and attach the files passed alongside it. The JSON may omit
/// `inputs` (the usual case) or carry base64 `bytes` inputs, which come first.
/// There is no file system: path and stdin inputs are `E-WASM-INPUT`, any
/// output other than memory is `E-WASM-OUTPUT` (both exit 2).
pub fn build_job(job_json: &str, files: Vec<InputFile>) -> Result<Job> {
    let mut job = if job_json.trim().is_empty() {
        Job::default()
    } else {
        Job::from_json(job_json)?
    };
    if job.inputs.iter().any(|i| !matches!(i, Input::Bytes { .. })) {
        return Err(OxiError::usage(
            "E-WASM-INPUT",
            "the WebAssembly build has no file system: inputs must be bytes",
        )
        .with_hint("pass the file's bytes to run(); do not name paths or stdin in the job"));
    }
    if !matches!(job.output, oxi::Output::Memory) || job.in_place {
        return Err(OxiError::usage(
            "E-WASM-OUTPUT",
            "the WebAssembly build has no file system: outputs are returned in memory",
        )
        .with_hint("leave `output` out of the job (or set it to {\"type\": \"memory\"})"));
    }
    job.inputs.extend(
        files
            .into_iter()
            .map(|f| Input::bytes(f.data, f.name.as_deref())),
    );
    Ok(job)
}

/// Probe bytes and return the report as JSON (`docs/engine-api.md`, section 6).
pub fn probe_json(engine: &Engine, data: Vec<u8>, name: Option<&str>) -> Result<String> {
    let report = engine.probe_bytes(data, name)?;
    serde_json::to_string(&report)
        .map_err(|e| OxiError::internal(format!("probe report serialization failed: {e}")))
}

/// Explain a job: the lines `Engine::explain` produces.
pub fn explain(engine: &Engine, job_json: &str, files: Vec<InputFile>) -> Result<Vec<String>> {
    let job = build_job(job_json, files)?;
    engine.explain(&job)
}

/// Whether this module was built without the font pack compiled in
/// (`external-fonts`): render jobs then need [`install_fonts`] first.
pub fn fonts_external() -> bool {
    cfg!(feature = "external-fonts")
}

/// Whether this module has code that renders text with the bundled fonts
/// (page rendering, Office layout, SVG text). The manifest records it so the
/// worker knows which modules may need the font pack.
pub fn uses_fonts() -> bool {
    cfg!(feature = "fonts")
}

/// Font handling in a module with font-using code (render, pdf, image-svg).
#[cfg(feature = "fonts")]
mod font_glue {
    use oxi_render::fonts;

    pub fn install(blob: &[u8]) -> oxi::Result<()> {
        fonts::install_font_pack(blob)
    }
    pub fn installed() -> bool {
        fonts::fonts_installed()
    }
    pub fn missing() -> bool {
        fonts::fonts_missing()
    }
    pub fn take_missing() -> bool {
        fonts::take_fonts_missing()
    }
    pub fn missing_error() -> oxi::OxiError {
        fonts::fonts_missing_error()
    }
}

/// A module without font-using code ignores the pack, so it does not carry
/// the Brotli decoder and font parser that checking one takes.
#[cfg(not(feature = "fonts"))]
mod font_glue {
    pub fn install(_blob: &[u8]) -> oxi::Result<()> {
        Ok(())
    }
    pub fn installed() -> bool {
        true
    }
    pub fn missing() -> bool {
        false
    }
    pub fn take_missing() -> bool {
        false
    }
    pub fn missing_error() -> oxi::OxiError {
        oxi::OxiError::internal("fonts reported missing in a module without fonts")
    }
}

/// Install the bundled fonts from the font pack (`fonts.pack.br` of
/// `oxi-render`'s build). `E-RENDER-FONTS-CORRUPT` when the bytes are not a
/// complete pack; the module stays usable and the call can be repeated. A
/// module without font-using code accepts and ignores any bytes.
pub fn install_fonts(blob: &[u8]) -> Result<()> {
    font_glue::install(blob)
}

/// Whether the bundled fonts are available in this module (always true in a
/// module without font-using code: it needs none).
pub fn fonts_installed() -> bool {
    font_glue::installed()
}

/// Whether the run in progress has asked for fonts that are not installed:
/// it can stop early, its result is discarded (see [`run`]).
pub fn fonts_missing() -> bool {
    font_glue::missing()
}

/// Install model file `path` (a relative name from `MODELS.md`, such as
/// `matting/u2netp.onnx`, or any relative name for a model of your own) in
/// this module's in-memory model store. Returns what was installed as JSON:
/// `{path, bytes, sha256, model, valid}` (`model` and `valid` are null for a
/// name outside the manifest). `E-WASM-NO-ML` in a module without ML tools.
pub fn install_model(path: &str, bytes: Vec<u8>) -> Result<Json> {
    model_glue::install(path, bytes)
}

/// Remove `path` from the in-memory model store. True when it was installed.
pub fn remove_model(path: &str) -> bool {
    model_glue::remove(path)
}

/// Names in the in-memory model store, sorted.
pub fn models_installed() -> Vec<String> {
    model_glue::installed()
}

/// Whether this module has the ML tools (and so an in-memory model store).
pub fn has_ml() -> bool {
    cfg!(feature = "ml")
}

#[cfg(feature = "ml")]
mod model_glue {
    use serde_json::{Value as Json, json};

    pub fn install(path: &str, bytes: Vec<u8>) -> oxi::Result<Json> {
        let m = oxi_ml::install_model(path, bytes)?;
        Ok(json!({
            "path": m.path,
            "bytes": m.bytes,
            "sha256": m.sha256,
            "model": m.model,
            "valid": m.valid,
        }))
    }
    pub fn remove(path: &str) -> bool {
        oxi_ml::remove_model(path)
    }
    pub fn installed() -> Vec<String> {
        oxi_ml::installed_models()
    }
}

#[cfg(not(feature = "ml"))]
mod model_glue {
    use serde_json::Value as Json;

    pub fn install(_path: &str, _bytes: Vec<u8>) -> oxi::Result<Json> {
        Err(oxi::OxiError::usage(
            "E-WASM-NO-ML",
            format!("the {} module has no ML tools", super::module_name()),
        )
        .with_hint("install models into the `ml` module"))
    }
    pub fn remove(_path: &str) -> bool {
        false
    }
    pub fn installed() -> Vec<String> {
        Vec::new()
    }
}

/// Run a job. When anything in the run asked for the bundled fonts before they
/// were installed (`external-fonts` builds), its outputs would lack text, so
/// the whole run fails with `E-RENDER-FONTS-MISSING` instead, whatever the
/// engine returned: install the pack with [`install_fonts`] and run again.
pub fn run(
    engine: &Engine,
    job: &Job,
    reporter: Arc<dyn Reporter>,
    token: CancelToken,
) -> Result<RunSummary> {
    let _ = font_glue::take_missing();
    let result = engine.run(job, reporter, token);
    if font_glue::take_missing() {
        return Err(font_glue::missing_error());
    }
    result
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use oxi::{CancelToken, Config, Event};
    use std::sync::{Arc, Mutex};

    fn engine() -> Engine {
        super::engine(Config::default()).unwrap()
    }

    fn file(data: &[u8], name: &str) -> InputFile {
        InputFile {
            data: data.to_vec(),
            name: Some(name.into()),
        }
    }

    /// Only the default build is the `core` module; `--features all` and the
    /// other module features name themselves differently.
    #[test]
    #[cfg(not(any(
        feature = "render",
        feature = "image",
        feature = "pdf",
        feature = "office",
        feature = "slides",
        feature = "sheet",
        feature = "archive",
        feature = "font",
        feature = "audio",
        feature = "video"
    )))]
    fn module_is_core_by_default() {
        assert_eq!(module_name(), "core");
        let f = families();
        for want in ["detect", "data", "text", "crypto"] {
            assert!(f.contains(&want), "{want} missing from {f:?}");
        }
        assert!(!f.contains(&"render"), "core must not carry render's fonts");
        assert!(registry().tools().all(|t| !t.id().starts_with("render.")));
    }

    #[test]
    fn tools_have_ids_signatures_and_schemas() {
        let e = engine();
        let tools = tools_json(e.registry());
        let arr = tools.as_array().unwrap();
        assert!(!arr.is_empty());
        for t in arr {
            assert!(t["id"].as_str().is_some_and(|s| !s.is_empty()));
            assert!(t["input"].is_string() && t["output"].is_string());
            assert!(t["options"].is_object());
        }
        let ids: Vec<&str> = arr.iter().filter_map(|t| t["id"].as_str()).collect();
        let mut sorted = ids.clone();
        sorted.sort_unstable();
        assert_eq!(ids, sorted);
    }

    #[test]
    fn module_info_lists_tools_and_formats() {
        let e = engine();
        let info = module_info(e.registry());
        assert_eq!(info["module"], module_name());
        assert_eq!(info["protocol_version"], PROTOCOL_VERSION);
        assert!(!info["tools"].as_array().unwrap().is_empty());
        assert!(info["reads"].is_array() && info["writes"].is_array());
        assert_eq!(info["formats"]["jpeg"][0], "jpg");
        assert_eq!(info["formats"]["xls"][0], "xls");
        assert_eq!(info["formats"]["psd"][0], "psd");
        assert!(info["routes"].is_object());
    }

    #[test]
    fn routes_list_reachable_targets_and_mark_lossy_ones() {
        let r = routes(&registry());
        let json_targets: Vec<&str> = r["json"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(
            json_targets
                .iter()
                .any(|t| t.trim_start_matches('~') == "yaml")
        );
        assert!(!json_targets.contains(&"json"));
        for list in r.as_object().unwrap().values() {
            for t in list.as_array().unwrap() {
                let id = t.as_str().unwrap().trim_start_matches('~');
                assert!(oxi::FormatId::from_id(id).is_some(), "{id}");
            }
        }
    }

    #[test]
    fn build_job_attaches_files() {
        let job = build_job(r#"{"format":"json"}"#, vec![file(b"a,b\n1,2\n", "t.csv")]).unwrap();
        assert_eq!(job.inputs.len(), 1);
        assert_eq!(job.format.as_deref(), Some("json"));
        let job = build_job("", vec![file(b"x", "a.txt")]).unwrap();
        assert_eq!(job.inputs.len(), 1);
    }

    #[test]
    fn build_job_rejects_paths_and_file_outputs() {
        let e = build_job(r#"{"inputs":["a.pdf"]}"#, vec![]).unwrap_err();
        assert_eq!(e.code, "E-WASM-INPUT");
        assert_eq!(e.exit_code(), 2);
        let e = build_job(r#"{"inputs":["-"]}"#, vec![]).unwrap_err();
        assert_eq!(e.code, "E-WASM-INPUT");
        let e = build_job(r#"{"output":"out.pdf"}"#, vec![file(b"x", "a.txt")]).unwrap_err();
        assert_eq!(e.code, "E-WASM-OUTPUT");
        let e = build_job(r#"{"in_place":true}"#, vec![]).unwrap_err();
        assert_eq!(e.code, "E-WASM-OUTPUT");
        let e = build_job(r#"{"bogus":1}"#, vec![]).unwrap_err();
        assert_eq!(e.code, "E-JOB-PARSE");
    }

    #[test]
    fn error_json_has_the_contract_fields() {
        let e = OxiError::usage("E-X", "bad").with_hint("do y");
        let j = error_json(&e);
        assert_eq!(j["code"], "E-X");
        assert_eq!(j["message"], "bad");
        assert_eq!(j["hint"], "do y");
        assert_eq!(j["exit_code"], 2);
    }

    #[test]
    fn probe_reports_format_and_hash() {
        let e = engine();
        let j: Json = serde_json::from_str(
            &probe_json(&e, b"{\"a\": [1, 2, 3]}".to_vec(), Some("a.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(j["format"], "json");
        assert_eq!(j["blake3"].as_str().unwrap().len(), 64);
    }

    #[test]
    fn probe_rejects_garbage() {
        let e = engine();
        let err = probe_json(&e, vec![0xff, 0x00, 0x13, 0x37, 0x00, 0x01], None).unwrap_err();
        assert_eq!(err.exit_code(), 3);
    }

    #[test]
    fn run_converts_in_memory_and_streams_events() {
        let e = engine();
        let job = build_job(
            r#"{"format":"yaml"}"#,
            vec![file(
                br#"{"people": [{"name": "ada"}, {"name": "bob"}]}"#,
                "people.json",
            )],
        )
        .unwrap();
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let reporter = Arc::new(move |ev: Event| sink.lock().unwrap().push(ev.to_ndjson()));
        let summary = e.run(&job, reporter, CancelToken::new()).unwrap();
        assert!(summary.ok(), "{}", summary.to_json());
        let out = &summary.outputs[0];
        assert_eq!(out.format.as_deref(), Some("yaml"));
        assert_eq!(out.path, "people.yaml");
        let text = String::from_utf8(out.data.as_ref().unwrap().to_vec()).unwrap();
        assert!(text.contains("name: ada"), "{text}");
        let events = events.lock().unwrap();
        assert!(events.first().unwrap().contains("\"started\""));
        assert!(events.last().unwrap().contains("\"finished\""));
    }

    #[test]
    #[cfg(not(feature = "fonts"))]
    fn a_module_without_fonts_needs_no_font_pack() {
        assert!(!uses_fonts());
        assert!(fonts_installed());
        install_fonts(b"anything").unwrap();
        assert!(!fonts_missing());
        let job = build_job(r#"{"format":"yaml"}"#, vec![file(b"{\"a\": 1}", "a.json")]).unwrap();
        let summary = run(&engine(), &job, Arc::new(|_: Event| {}), CancelToken::new()).unwrap();
        assert!(summary.ok(), "{}", summary.to_json());
    }

    #[test]
    #[cfg(not(feature = "ml"))]
    fn a_module_without_ml_refuses_models() {
        assert!(!has_ml());
        let err = install_model("matting/u2netp.onnx", b"x".to_vec()).unwrap_err();
        assert_eq!(err.code, "E-WASM-NO-ML");
        assert!(!remove_model("matting/u2netp.onnx"));
        assert!(models_installed().is_empty());
        assert_eq!(module_info(&registry())["ml"], false);
    }

    #[test]
    #[cfg(feature = "ml")]
    fn the_ml_module_installs_models_and_runs_ml_tools() {
        assert_eq!(
            module_name(),
            if cfg!(feature = "all") { "all" } else { "ml" }
        );
        let reg = registry();
        for id in [
            "ml.ocr",
            "ml.remove-background",
            "ml.upscale",
            "ml.transcribe",
            "pdf.ocr",
        ] {
            assert!(reg.get(id).is_some(), "{id} missing");
        }
        let j = install_model("wasmtest/a.onnx", b"abc".to_vec()).unwrap();
        assert_eq!(j["path"], "wasmtest/a.onnx");
        assert!(j["model"].is_null());
        assert!(models_installed().contains(&"wasmtest/a.onnx".to_string()));
        assert!(remove_model("wasmtest/a.onnx"));
        let err = install_model("../a.onnx", b"abc".to_vec()).unwrap_err();
        assert_eq!(err.code, "E-ML-MODEL-PATH");
    }

    #[test]
    fn explain_shows_a_route() {
        let e = engine();
        let lines = explain(
            &e,
            r#"{"format":"yaml"}"#,
            vec![file(b"{\"a\": 1}", "t.json")],
        )
        .unwrap();
        assert!(lines.iter().any(|l| l.contains("yaml")), "{lines:?}");
    }
}
