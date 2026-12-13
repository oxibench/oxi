//! Malformed and hostile inputs must give an `OxiError`, never a panic or a
//! hang; and outputs must be byte-identical under `ctx.deterministic`.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use lopdf::{Object, dictionary};
use oxi_core::ErrorKind;
use serde_json::json;

/// Every tool that takes one PDF, with options that are otherwise valid.
const PDF_TOOLS: &[(&str, &str)] = &[
    ("pdf.merge", "{}"),
    ("pdf.split", "{}"),
    ("pdf.reorder", r#"{"order":"1"}"#),
    ("pdf.rotate", "{}"),
    ("pdf.crop", r#"{"margin":"1"}"#),
    ("pdf.extract-pages", r#"{"pages":"1"}"#),
    ("pdf.linearize", "{}"),
    ("pdf.compress", "{}"),
    ("pdf.watermark", "{}"),
    ("pdf.page-numbers", "{}"),
    ("pdf.redact", r#"{"text":"a"}"#),
    ("pdf.annotate", r#"{"rect":"0,0,5,5"}"#),
    ("pdf.sign-visual", r#"{"name":"x"}"#),
    ("pdf.fill-form", r#"{"values":"a=1"}"#),
    ("pdf.flatten", "{}"),
    ("pdf.protect", r#"{"user_password":"x"}"#),
    ("pdf.unlock", "{}"),
    ("pdf.metadata", "{}"),
    ("pdf.set-metadata", r#"{"title":"t"}"#),
    ("pdf.strip", "{}"),
    ("pdf.extract-text", "{}"),
    ("pdf.extract-images", "{}"),
    ("pdf.extract-tables", "{}"),
    ("pdf.extract-attachments", "{}"),
    ("pdf.render", r#"{"dpi":10}"#),
    ("pdf.convert.pdf-raster", r#"{"dpi":10}"#),
    ("pdf.convert.pdf-svg", "{}"),
    ("pdf.to-svg", "{}"),
    ("pdf.decode.doc", "{}"),
    ("pdf.decode.table", "{}"),
    ("pdf.to-pdfa", "{}"),
];

fn all_fail(input: &[u8], what: &str) {
    let c = ctx();
    for (id, opts) in PDF_TOOLS {
        let o: serde_json::Value = serde_json::from_str(opts).unwrap();
        let r = run(&c, id, vec![pdf(input.to_vec())], o);
        let e = r.err().unwrap_or_else(|| panic!("{id} accepted {what}"));
        assert_ne!(e.kind, ErrorKind::Internal, "{id} on {what}: {e:?}");
    }
}

#[test]
fn empty_and_non_pdf_inputs_fail_cleanly() {
    all_fail(b"", "empty input");
    all_fail(b"PK\x03\x04 a zip, not a pdf", "a zip header");
    all_fail(b"%PDF-1.7\n", "a bare header");
}

#[test]
fn truncated_files_fail_or_recover_without_panic() {
    let full = three_pages();
    let c = ctx();
    for cut in [10, 50, full.len() / 4, full.len() / 2] {
        let part = &full[..cut];
        for (id, opts) in PDF_TOOLS {
            let o: serde_json::Value = serde_json::from_str(opts).unwrap();
            if let Err(e) = run(&c, id, vec![pdf(part.to_vec())], o) {
                assert_ne!(e.kind, ErrorKind::Internal, "{id} at {cut}: {e:?}");
            }
        }
    }
    // Cutting the file before the page tree loses the catalog.
    let err = run(&c, "pdf.rotate", vec![pdf(full[..60].to_vec())], json!({})).unwrap_err();
    assert_eq!(err.kind, ErrorKind::Corrupt);
}

#[test]
fn garbage_xref_is_recovered_or_rejected() {
    let mut data = three_pages();
    let pos = data.windows(4).rposition(|w| w == b"xref").unwrap();
    for b in data.iter_mut().skip(pos).take(60) {
        if b.is_ascii_digit() {
            *b = b'9';
        }
    }
    let c = ctx();
    match run(&c, "pdf.extract-text", vec![pdf(data.clone())], json!({})) {
        Ok(out) => assert!(
            String::from_utf8(bytes(out.into_iter().next().unwrap()))
                .unwrap()
                .contains("Alpha")
        ),
        Err(e) => assert_eq!(e.kind, ErrorKind::Corrupt),
    }
    for (id, opts) in PDF_TOOLS {
        let o: serde_json::Value = serde_json::from_str(opts).unwrap();
        if let Err(e) = run(&c, id, vec![pdf(data.clone())], o) {
            assert_ne!(e.kind, ErrorKind::Internal, "{id}: {e:?}");
        }
    }
}

fn self_referencing_tree() -> Vec<u8> {
    let mut b = Builder::new();
    b.page(&["loop"]);
    let mut doc = b.finish_doc();
    let pages_id = doc
        .catalog()
        .unwrap()
        .get(b"Pages")
        .unwrap()
        .as_reference()
        .unwrap();
    let d = doc.get_dictionary_mut(pages_id).unwrap();
    let mut kids = d.get(b"Kids").unwrap().as_array().unwrap().clone();
    kids.push(Object::Reference(pages_id));
    d.set("Kids", kids);
    save(&mut doc)
}

#[test]
fn self_referencing_page_tree_is_an_error() {
    let data = self_referencing_tree();
    let c = ctx();
    let err = run(&c, "pdf.extract-text", vec![pdf(data.clone())], json!({})).unwrap_err();
    assert_eq!(err.kind, ErrorKind::Corrupt);
    all_fail(&data, "a page tree that contains itself");
}

#[test]
fn page_count_over_limit_is_a_limit_error() {
    let mut b = Builder::new();
    b.page(&["one"]);
    let mut doc = b.finish_doc();
    let pages_id = doc
        .catalog()
        .unwrap()
        .get(b"Pages")
        .unwrap()
        .as_reference()
        .unwrap();
    doc.get_dictionary_mut(pages_id)
        .unwrap()
        .set("Count", 50_000_000);
    let data = save(&mut doc);
    let c = ctx();
    let err = run(&c, "pdf.extract-text", vec![pdf(data.clone())], json!({})).unwrap_err();
    assert_eq!(err.kind, ErrorKind::Limit);
    let mut small = ctx();
    small.limits.max_pages = 2;
    let err = run(&small, "pdf.split", vec![pdf(three_pages())], json!({})).unwrap_err();
    assert_eq!(err.kind, ErrorKind::Limit);
}

#[test]
fn deep_page_tree_hits_depth_limit() {
    let mut b = Builder::new();
    let page = b.page(&["deep"]);
    let mut doc = b.finish_doc();
    let root = doc
        .catalog()
        .unwrap()
        .get(b"Pages")
        .unwrap()
        .as_reference()
        .unwrap();
    // Chain 300 intermediate nodes between the root and the page.
    let mut child = page;
    for _ in 0..300 {
        let id = doc.add_object(
            dictionary! { "Type" => "Pages", "Kids" => vec![child.into()], "Count" => 1 },
        );
        child = id;
    }
    doc.get_dictionary_mut(root)
        .unwrap()
        .set("Kids", vec![child.into()]);
    let data = save(&mut doc);
    let err = run(&ctx(), "pdf.extract-text", vec![pdf(data)], json!({})).unwrap_err();
    assert!(matches!(err.kind, ErrorKind::Limit | ErrorKind::Corrupt));
}

#[test]
fn self_drawing_form_xobject_does_not_hang() {
    let mut b = Builder::new();
    let page = b.page_raw(b"/X0 Do".to_vec());
    let mut doc = b.finish_doc();
    let form_id = doc.new_object_id();
    let form = lopdf::Stream::new(
        dictionary! {
            "Type" => "XObject", "Subtype" => "Form",
            "BBox" => vec![0.into(), 0.into(), 10.into(), 10.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "X0" => form_id } },
        },
        b"BT /F1 12 Tf (inside) Tj ET /X0 Do".to_vec(),
    );
    doc.objects.insert(form_id, Object::Stream(form));
    let res = doc
        .get_dictionary_mut(page)
        .unwrap()
        .get_mut(b"Resources")
        .unwrap()
        .as_dict_mut()
        .unwrap();
    res.set("XObject", dictionary! { "X0" => form_id });
    let data = save(&mut doc);
    let c = ctx();
    match run(&c, "pdf.extract-text", vec![pdf(data.clone())], json!({})) {
        Ok(out) => assert!(
            String::from_utf8(bytes(out.into_iter().next().unwrap()))
                .unwrap()
                .contains("inside")
        ),
        Err(e) => assert_ne!(e.kind, ErrorKind::Internal),
    }
    if let Err(e) = run(&c, "pdf.redact", vec![pdf(data)], json!({"text": "inside"})) {
        assert_ne!(e.kind, ErrorKind::Internal);
    }
}

#[test]
fn cancelled_runs_stop() {
    let c = ctx();
    c.cancel.cancel();
    let err = run(&c, "pdf.extract-text", vec![pdf(three_pages())], json!({})).unwrap_err();
    assert_eq!(err.kind, ErrorKind::Cancelled);
}

#[test]
fn outputs_are_deterministic() {
    let cases: &[(&str, serde_json::Value)] = &[
        ("pdf.rotate", json!({})),
        ("pdf.split", json!({})),
        ("pdf.watermark", json!({})),
        ("pdf.page-numbers", json!({})),
        ("pdf.redact", json!({"text": "Bravo"})),
        ("pdf.linearize", json!({})),
        ("pdf.compress", json!({})),
        ("pdf.set-metadata", json!({"title": "x"})),
        ("pdf.annotate", json!({"rect": "1,1,5,5"})),
        ("pdf.sign-visual", json!({"name": "x"})),
        ("pdf.to-pdfa", json!({})),
        ("pdf.strip", json!({})),
    ];
    for (id, opts) in cases {
        let a = run(&ctx_det(), id, vec![pdf(three_pages())], opts.clone()).unwrap();
        let b = run(&ctx_det(), id, vec![pdf(three_pages())], opts.clone()).unwrap();
        let a: Vec<Vec<u8>> = a.into_iter().map(bytes).collect();
        let b: Vec<Vec<u8>> = b.into_iter().map(bytes).collect();
        assert_eq!(a, b, "{id} is not deterministic");
    }
    let m1 = run(
        &ctx_det(),
        "pdf.merge",
        vec![pdf(three_pages()), pdf(three_pages())],
        json!({}),
    )
    .unwrap();
    let m2 = run(
        &ctx_det(),
        "pdf.merge",
        vec![pdf(three_pages()), pdf(three_pages())],
        json!({}),
    )
    .unwrap();
    assert_eq!(
        bytes(m1.into_iter().next().unwrap()),
        bytes(m2.into_iter().next().unwrap())
    );
}

#[test]
fn strip_metadata_context_drops_info() {
    let c = ctx();
    let titled = run_pdf(
        &c,
        "pdf.set-metadata",
        three_pages(),
        json!({"title": "Private Title"}),
    );
    let mut s = ctx();
    s.strip_metadata = true;
    let out = run_pdf(&s, "pdf.rotate", titled, json!({}));
    assert!(!has(&out, "Private Title"));
}
