//! Shared helpers: fixtures built in code, a registry with the PDF family,
//! and tool runners.
#![allow(dead_code, clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, StringFormat, dictionary};
use oxi_core::event::{CollectReporter, Event};
use oxi_core::format::PDF;
use oxi_core::ir::Data;
use oxi_core::{Blob, Ctx, OxiError, Registry, Value};
use std::sync::Arc;

pub fn registry() -> Registry {
    let mut reg = Registry::new();
    oxi_pdf::register(&mut reg);
    reg
}

pub fn ctx() -> Ctx {
    Ctx::new(Arc::new(registry()))
}

pub fn ctx_det() -> Ctx {
    let mut c = ctx();
    c.deterministic = true;
    c
}

pub fn ctx_collect() -> (Ctx, Arc<CollectReporter>) {
    let reporter = Arc::new(CollectReporter::default());
    let mut c = ctx();
    c.reporter = reporter.clone();
    (c, reporter)
}

pub fn warnings(events: &[Event]) -> Vec<String> {
    events
        .iter()
        .filter_map(|e| match e {
            Event::Warning { code, .. } => Some(code.clone()),
            _ => None,
        })
        .collect()
}

pub fn pdf(bytes: Vec<u8>) -> Value {
    Value::Bytes(Blob::new(bytes, PDF).named("in.pdf"))
}

/// Run a tool by id with JSON options.
pub fn run(
    ctx: &Ctx,
    id: &str,
    inputs: Vec<Value>,
    opts: serde_json::Value,
) -> Result<Vec<Value>, OxiError> {
    let tool = ctx
        .registry
        .get(id)
        .unwrap_or_else(|| panic!("tool {id} is not registered"));
    let map = match opts {
        serde_json::Value::Object(m) => m,
        _ => serde_json::Map::new(),
    };
    let o = tool.options().resolve(&map)?;
    tool.run(ctx, inputs, &o)
}

/// Run a PDF-to-PDF tool and return the bytes.
pub fn run_pdf(ctx: &Ctx, id: &str, input: Vec<u8>, opts: serde_json::Value) -> Vec<u8> {
    let mut out =
        run(ctx, id, vec![pdf(input)], opts).unwrap_or_else(|e| panic!("{id} failed: {e:?}"));
    assert_eq!(out.len(), 1);
    bytes(out.remove(0))
}

pub fn bytes(v: Value) -> Vec<u8> {
    match v {
        Value::Bytes(b) => b.data.to_vec(),
        other => panic!("expected bytes, got {other:?}"),
    }
}

pub fn data(v: &Value) -> &Data {
    match v {
        Value::Data(d) => d,
        other => panic!("expected data, got {other:?}"),
    }
}

pub fn field<'a>(d: &'a Data, name: &str) -> &'a Data {
    match d {
        Data::Object(f) => f
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v)
            .unwrap_or(&Data::Null),
        _ => &Data::Null,
    }
}

/// Extracted text of a PDF.
pub fn text(ctx: &Ctx, input: &[u8]) -> String {
    let out = run(
        ctx,
        "pdf.extract-text",
        vec![pdf(input.to_vec())],
        serde_json::json!({}),
    )
    .unwrap();
    String::from_utf8(bytes(out.into_iter().next().unwrap())).unwrap()
}

pub fn parse(bytes: &[u8]) -> Document {
    Document::load_mem(bytes).expect("output re-parses")
}

pub fn page_count(bytes: &[u8]) -> usize {
    parse(bytes).get_pages().len()
}

/// All decoded stream contents of a file, concatenated.
pub fn all_stream_text(bytes: &[u8]) -> Vec<u8> {
    let doc = parse(bytes);
    let mut out = Vec::new();
    for obj in doc.objects.values() {
        if let Object::Stream(s) = obj {
            out.extend(
                s.decompressed_content()
                    .unwrap_or_else(|_| s.content.clone()),
            );
            out.push(b'\n');
        }
    }
    out
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

pub fn has(hay: &[u8], needle: &str) -> bool {
    contains(hay, needle.as_bytes())
}

// ---------------------------------------------------------------- fixtures

fn esc(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('(', "\\(")
        .replace(')', "\\)")
}

/// Content drawing `lines` at 12 pt from the top-left margin.
pub fn text_content(lines: &[&str]) -> Vec<u8> {
    let mut c = String::from("BT /F1 12 Tf 72 720 Td\n");
    for (i, l) in lines.iter().enumerate() {
        if i > 0 {
            c.push_str("0 -16 Td\n");
        }
        c.push_str(&format!("({}) Tj\n", esc(l)));
    }
    c.push_str("ET\n");
    c.into_bytes()
}

/// A builder for small test PDFs.
pub struct Builder {
    pub doc: Document,
    pub pages_id: ObjectId,
    pub font_id: ObjectId,
    pub kids: Vec<Object>,
}

impl Builder {
    pub fn new() -> Self {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
            "Encoding" => "WinAnsiEncoding",
        });
        Self {
            doc,
            pages_id,
            font_id,
            kids: Vec::new(),
        }
    }

    /// Add a US Letter page with raw content; returns the page id.
    pub fn page_raw(&mut self, content: Vec<u8>) -> ObjectId {
        let cid = self.doc.add_object(Stream::new(Dictionary::new(), content));
        let id = self.doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => self.pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Contents" => cid,
            "Resources" => dictionary! { "Font" => dictionary! { "F1" => self.font_id } },
        });
        self.kids.push(id.into());
        id
    }

    pub fn page(&mut self, lines: &[&str]) -> ObjectId {
        self.page_raw(text_content(lines))
    }

    pub fn finish_doc(mut self) -> Document {
        let count = self.kids.len() as i64;
        self.doc.objects.insert(
            self.pages_id,
            Object::Dictionary(
                dictionary! { "Type" => "Pages", "Kids" => self.kids.clone(), "Count" => count },
            ),
        );
        let cat = self
            .doc
            .add_object(dictionary! { "Type" => "Catalog", "Pages" => self.pages_id });
        self.doc.trailer.set("Root", cat);
        self.doc
    }

    pub fn finish(self) -> Vec<u8> {
        save(&mut self.finish_doc())
    }
}

pub fn save(doc: &mut Document) -> Vec<u8> {
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

/// One page per entry, each with its lines.
pub fn simple(pages: &[&[&str]]) -> Vec<u8> {
    let mut b = Builder::new();
    for p in pages {
        b.page(p);
    }
    b.finish()
}

pub fn three_pages() -> Vec<u8> {
    simple(&[
        &["Alpha page one"],
        &["Bravo page two"],
        &["Charlie page three"],
    ])
}

/// A page with a title line, a body and a secret.
pub fn secret_doc() -> Vec<u8> {
    simple(&[&[
        "Public heading",
        "The password is HUNTER2 keep it safe",
        "Another public line",
    ]])
}

/// A form with a text field `name` and a checkbox `agree`.
pub fn form_doc() -> Vec<u8> {
    let mut b = Builder::new();
    let page = b.page(&["Application form"]);
    let on = b.doc.add_object(Stream::new(
        Dictionary::new(),
        b"0 g 2 2 10 10 re f".to_vec(),
    ));
    let off = b.doc.add_object(Stream::new(Dictionary::new(), Vec::new()));
    let text = b.doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx",
        "T" => Object::string_literal("name"),
        "Rect" => vec![100.into(), 600.into(), 300.into(), 620.into()],
        "DA" => Object::string_literal("/Helv 10 Tf 0 g"),
        "P" => page, "F" => 4,
    });
    let check = b.doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Widget", "FT" => "Btn",
        "T" => Object::string_literal("agree"),
        "Rect" => vec![100.into(), 560.into(), 114.into(), 574.into()],
        "AS" => "Off", "V" => "Off", "P" => page, "F" => 4,
        "AP" => dictionary! { "N" => dictionary! { "Yes" => on, "Off" => off } },
    });
    b.doc
        .get_dictionary_mut(page)
        .unwrap()
        .set("Annots", vec![text.into(), check.into()]);
    let mut doc = b.finish_doc();
    let af = doc.add_object(dictionary! { "Fields" => vec![text.into(), check.into()] });
    doc.catalog_mut().unwrap().set("AcroForm", af);
    save(&mut doc)
}

/// A document with JavaScript, an embedded file and a URI link.
pub fn active_doc() -> Vec<u8> {
    let mut b = Builder::new();
    let page = b.page(&["Active content"]);
    let mut doc = b.finish_doc();
    let js = doc.add_object(
        dictionary! { "S" => "JavaScript", "JS" => Object::string_literal("app.alert(1)") },
    );
    let file = doc.add_object(Stream::new(
        dictionary! { "Type" => "EmbeddedFile" },
        b"hello attachment".to_vec(),
    ));
    let spec = doc.add_object(dictionary! {
        "Type" => "Filespec",
        "F" => Object::string_literal("note.txt"),
        "UF" => Object::string_literal("note.txt"),
        "EF" => dictionary! { "F" => file },
    });
    let names = doc.add_object(dictionary! {
        "EmbeddedFiles" => dictionary! { "Names" => vec![Object::string_literal("note.txt"), spec.into()] },
    });
    let link = doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Link",
        "Rect" => vec![0.into(), 0.into(), 10.into(), 10.into()],
        "A" => dictionary! { "S" => "URI", "URI" => Object::string_literal("https://example.com") },
    });
    doc.get_dictionary_mut(page)
        .unwrap()
        .set("Annots", vec![link.into()]);
    let cat = doc.catalog_mut().unwrap();
    cat.set("OpenAction", js);
    cat.set("Names", names);
    save(&mut doc)
}

/// A page with a 3x4 aligned table.
pub fn table_doc() -> Vec<u8> {
    let rows = [
        ["Name", "Qty", "Price"],
        ["Apple", "3", "1.20"],
        ["Pear", "5", "0.80"],
        ["Plum", "12", "2.50"],
    ];
    let mut c = String::from("BT /F1 11 Tf\n");
    for (r, row) in rows.iter().enumerate() {
        for (k, cell) in row.iter().enumerate() {
            let x = 72 + k * 150;
            let y = 700 - r * 20;
            c.push_str(&format!("1 0 0 1 {x} {y} Tm ({cell}) Tj\n"));
        }
    }
    c.push_str("ET\n");
    let mut b = Builder::new();
    b.page_raw(c.into_bytes());
    b.finish()
}

/// A tiny RGB raster with distinct pixels.
pub fn raster(w: u32, h: u32) -> oxi_core::ir::Raster {
    let mut data = Vec::new();
    for y in 0..h {
        for x in 0..w {
            data.extend_from_slice(&[
                (x * 40 % 256) as u8,
                (y * 60 % 256) as u8,
                ((x + y) * 25 % 256) as u8,
            ]);
        }
    }
    oxi_core::ir::Raster::still(w, h, oxi_core::ir::PixelFormat::Rgb8, data)
}

pub fn op(name: &str, operands: Vec<Object>) -> Operation {
    Operation::new(name, operands)
}

pub fn encode(ops: Vec<Operation>) -> Vec<u8> {
    Content { operations: ops }.encode().unwrap()
}

pub fn hex(s: &[u8]) -> Object {
    Object::String(s.to_vec(), StringFormat::Hexadecimal)
}
