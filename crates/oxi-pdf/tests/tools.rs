//! Behaviour of every tool on fixtures built in code.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

mod common;

use common::*;
use lopdf::{Dictionary, Object, Stream, dictionary};
use oxi_core::ir::Data;
use oxi_core::{ErrorKind, Value};
use serde_json::json;
use std::sync::Arc;

// ---------------------------------------------------------------- structure

#[test]
fn merge_concatenates_pages_in_order() {
    let c = ctx();
    let a = simple(&[&["First doc"]]);
    let b = three_pages();
    let out = run(&c, "pdf.merge", vec![pdf(a), pdf(b)], json!({})).unwrap();
    let merged = bytes(out.into_iter().next().unwrap());
    assert_eq!(page_count(&merged), 4);
    let t = text(&c, &merged);
    let (i, j) = (t.find("First doc").unwrap(), t.find("Charlie").unwrap());
    assert!(i < j);
}

#[test]
fn merge_of_a_single_file_keeps_it() {
    let c = ctx();
    let out = run(&c, "pdf.merge", vec![pdf(three_pages())], json!({})).unwrap();
    assert_eq!(page_count(&bytes(out.into_iter().next().unwrap())), 3);
}

#[test]
fn merge_rejects_garbage_member() {
    let c = ctx();
    let err = run(
        &c,
        "pdf.merge",
        vec![pdf(three_pages()), pdf(b"not a pdf".to_vec())],
        json!({}),
    )
    .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Corrupt);
}

#[test]
fn split_names_one_file_per_page() {
    let c = ctx();
    let out = run(&c, "pdf.split", vec![pdf(three_pages())], json!({})).unwrap();
    assert_eq!(out.len(), 3);
    let names: Vec<String> = out
        .iter()
        .map(|v| match v {
            Value::Bytes(b) => b.name.clone().unwrap(),
            _ => panic!(),
        })
        .collect();
    assert_eq!(names, ["page-001.pdf", "page-002.pdf", "page-003.pdf"]);
    let second = bytes(out.into_iter().nth(1).unwrap());
    assert_eq!(page_count(&second), 1);
    assert!(text(&c, &second).contains("Bravo"));
}

#[test]
fn split_by_ranges_and_every() {
    let c = ctx();
    let out = run(
        &c,
        "pdf.split",
        vec![pdf(three_pages())],
        json!({"ranges": "1-2;3"}),
    )
    .unwrap();
    assert_eq!(out.len(), 2);
    let out = run(
        &c,
        "pdf.split",
        vec![pdf(three_pages())],
        json!({"every": 2}),
    )
    .unwrap();
    let counts: Vec<usize> = out.into_iter().map(|v| page_count(&bytes(v))).collect();
    assert_eq!(counts, [2, 1]);
}

#[test]
fn split_rejects_out_of_range() {
    let c = ctx();
    let err = run(
        &c,
        "pdf.split",
        vec![pdf(three_pages())],
        json!({"ranges": "7"}),
    )
    .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Usage);
}

#[test]
fn reorder_reverses() {
    let c = ctx();
    let out = run_pdf(&c, "pdf.reorder", three_pages(), json!({"order": "3,2,1"}));
    let t = text(&c, &out);
    assert!(t.find("Charlie").unwrap() < t.find("Alpha").unwrap());
    let out = run_pdf(
        &c,
        "pdf.reorder",
        three_pages(),
        json!({"order": "reverse"}),
    );
    assert!(text(&c, &out).starts_with("Charlie"));
}

#[test]
fn reorder_appends_unlisted_pages_with_warning() {
    let (c, rep) = ctx_collect();
    let out = run_pdf(&c, "pdf.reorder", three_pages(), json!({"order": "2"}));
    assert_eq!(page_count(&out), 3);
    assert!(!warnings(&rep.take()).is_empty());
}

#[test]
fn reorder_rejects_bad_spec() {
    let c = ctx();
    assert!(
        run(
            &c,
            "pdf.reorder",
            vec![pdf(three_pages())],
            json!({"order": "x"})
        )
        .is_err()
    );
}

#[test]
fn rotate_sets_rotate_and_round_trips() {
    let c = ctx();
    let out = run_pdf(
        &c,
        "pdf.rotate",
        three_pages(),
        json!({"angle": 90, "pages": "2"}),
    );
    let doc = parse(&out);
    let pages: Vec<_> = doc.get_pages().into_values().collect();
    let rot = |id| {
        doc.get_dictionary(id)
            .unwrap()
            .get(b"Rotate")
            .ok()
            .and_then(|o| o.as_i64().ok())
            .unwrap_or(0)
    };
    assert_eq!(rot(pages[0]), 0);
    assert_eq!(rot(pages[1]), 90);
    let back = run_pdf(&c, "pdf.rotate", out, json!({"angle": -90, "pages": "2"}));
    let doc = parse(&back);
    let p = *doc.get_pages().get(&2).unwrap();
    assert_eq!(rot_of(&doc, p), 0);
    assert!(text(&c, &back).contains("Bravo"));
}

fn rot_of(doc: &lopdf::Document, id: lopdf::ObjectId) -> i64 {
    doc.get_dictionary(id)
        .unwrap()
        .get(b"Rotate")
        .ok()
        .and_then(|o| o.as_i64().ok())
        .unwrap_or(0)
}

#[test]
fn rotate_rejects_odd_angles() {
    let c = ctx();
    let err = run(
        &c,
        "pdf.rotate",
        vec![pdf(three_pages())],
        json!({"angle": 45}),
    )
    .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Usage);
    let err = run(
        &c,
        "pdf.rotate",
        vec![pdf(three_pages())],
        json!({"angle": 999}),
    )
    .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Usage);
}

#[test]
fn crop_sets_cropbox() {
    let c = ctx();
    let out = run_pdf(
        &c,
        "pdf.crop",
        three_pages(),
        json!({"rect": "10,20,300,400"}),
    );
    let doc = parse(&out);
    let p = *doc.get_pages().get(&1).unwrap();
    let cb = doc
        .get_dictionary(p)
        .unwrap()
        .get(b"CropBox")
        .unwrap()
        .as_array()
        .unwrap()
        .clone();
    let v: Vec<f32> = cb
        .iter()
        .map(|o| o.as_float().unwrap_or_else(|_| o.as_i64().unwrap() as f32))
        .collect();
    assert_eq!(v, [10.0, 20.0, 310.0, 420.0]);
}

#[test]
fn crop_by_margin() {
    let c = ctx();
    let out = run_pdf(&c, "pdf.crop", three_pages(), json!({"margin": "36"}));
    assert_eq!(page_count(&out), 3);
}

#[test]
fn crop_rejects_bad_rect() {
    let c = ctx();
    assert!(
        run(
            &c,
            "pdf.crop",
            vec![pdf(three_pages())],
            json!({"rect": "1,2"})
        )
        .is_err()
    );
}

#[test]
fn extract_pages_keeps_selection() {
    let c = ctx();
    let out = run_pdf(
        &c,
        "pdf.extract-pages",
        three_pages(),
        json!({"pages": "3,1"}),
    );
    assert_eq!(page_count(&out), 2);
    let t = text(&c, &out);
    assert!(t.find("Charlie").unwrap() < t.find("Alpha").unwrap());
    assert!(!t.contains("Bravo"));
}

#[test]
fn extract_pages_last_keyword() {
    let c = ctx();
    let out = run_pdf(
        &c,
        "pdf.extract-pages",
        three_pages(),
        json!({"pages": "last"}),
    );
    assert!(text(&c, &out).contains("Charlie"));
}

#[test]
fn extract_pages_rejects_empty_or_bad() {
    let c = ctx();
    assert!(
        run(
            &c,
            "pdf.extract-pages",
            vec![pdf(three_pages())],
            json!({"pages": "0"})
        )
        .is_err()
    );
    assert!(run(&c, "pdf.extract-pages", vec![pdf(three_pages())], json!({})).is_err());
}

#[test]
fn linearize_writes_linearized_file() {
    let c = ctx();
    let out = run_pdf(&c, "pdf.linearize", three_pages(), json!({}));
    assert!(has(&out[..out.len().min(1024)], "/Linearized"));
    assert_eq!(page_count(&out), 3);
    assert!(text(&c, &out).contains("Bravo"));
}

#[test]
fn linearize_single_page() {
    let c = ctx();
    let out = run_pdf(&c, "pdf.linearize", simple(&[&["only"]]), json!({}));
    assert_eq!(page_count(&out), 1);
}

#[test]
fn linearize_rejects_truncated() {
    let c = ctx();
    let t = three_pages();
    assert!(
        run(
            &c,
            "pdf.linearize",
            vec![pdf(t[..t.len() / 3].to_vec())],
            json!({})
        )
        .is_err()
    );
}

#[test]
fn compress_keeps_pages_and_text() {
    let c = ctx();
    let out = run_pdf(&c, "pdf.compress", three_pages(), json!({"quality": 60}));
    assert_eq!(page_count(&out), 3);
    assert!(text(&c, &out).contains("Charlie"));
}

#[test]
fn compress_accepts_q_alias_and_rejects_out_of_range() {
    let c = ctx();
    let out = run_pdf(
        &c,
        "pdf.compress",
        three_pages(),
        json!({"q": 50, "max_dpi": 100}),
    );
    assert_eq!(page_count(&out), 3);
    let err = run(
        &c,
        "pdf.compress",
        vec![pdf(three_pages())],
        json!({"quality": 0}),
    )
    .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Usage);
}

#[test]
fn compress_shrinks_uncompressed_streams() {
    let c = ctx();
    let lines: Vec<String> = (0..200)
        .map(|i| format!("Repeated line number {i} with padding text"))
        .collect();
    let refs: Vec<&str> = lines.iter().map(String::as_str).collect();
    let input = simple(&[&refs]);
    let out = run_pdf(&c, "pdf.compress", input.clone(), json!({}));
    assert!(out.len() < input.len());
}

// ---------------------------------------------------------------- content

#[test]
fn watermark_text_is_drawn() {
    let c = ctx();
    let out = run_pdf(
        &c,
        "pdf.watermark",
        three_pages(),
        json!({"text": "DRAFT COPY", "angle": 0}),
    );
    let t = text(&c, &out);
    assert!(t.contains("DRAFT COPY"));
    assert!(t.contains("Alpha"));
}

#[test]
fn watermark_with_pdf_stamp_and_selected_pages() {
    let c = ctx();
    let stamp = simple(&[&["STAMPED"]]);
    let out = run(
        &c,
        "pdf.watermark",
        vec![pdf(three_pages()), pdf(stamp)],
        json!({"pages": "1", "behind": true, "angle": 0}),
    )
    .unwrap();
    let out = bytes(out.into_iter().next().unwrap());
    let one = run_pdf(&c, "pdf.extract-pages", out.clone(), json!({"pages": "1"}));
    let two = run_pdf(&c, "pdf.extract-pages", out, json!({"pages": "2"}));
    assert!(text(&c, &one).contains("STAMPED"));
    assert!(!text(&c, &two).contains("STAMPED"));
}

#[test]
fn watermark_rejects_bad_opacity_and_color() {
    let c = ctx();
    assert!(
        run(
            &c,
            "pdf.watermark",
            vec![pdf(three_pages())],
            json!({"opacity": 2.0})
        )
        .is_err()
    );
    assert!(
        run(
            &c,
            "pdf.watermark",
            vec![pdf(three_pages())],
            json!({"color": "notacolour"})
        )
        .is_err()
    );
}

#[test]
fn page_numbers_are_added() {
    let c = ctx();
    let out = run_pdf(
        &c,
        "pdf.page-numbers",
        three_pages(),
        json!({"format": "Page {n} of {total}"}),
    );
    let t = text(&c, &out);
    assert!(t.contains("Page 1 of 3"));
    assert!(t.contains("Page 3 of 3"));
}

#[test]
fn page_numbers_respect_start_and_position() {
    let c = ctx();
    let out = run_pdf(
        &c,
        "pdf.page-numbers",
        three_pages(),
        json!({"start": 10, "position": "top-right"}),
    );
    let t = text(&c, &out);
    assert!(t.contains("10") && t.contains("12"));
}

#[test]
fn page_numbers_reject_bad_position() {
    let c = ctx();
    assert!(
        run(
            &c,
            "pdf.page-numbers",
            vec![pdf(three_pages())],
            json!({"position": "middle"})
        )
        .is_err()
    );
}

#[test]
fn redact_text_removes_it_from_content_and_text() {
    let c = ctx();
    let input = secret_doc();
    assert!(text(&c, &input).contains("HUNTER2"));
    let out = run_pdf(&c, "pdf.redact", input, json!({"text": "HUNTER2"}));
    assert!(
        !has(&out, "HUNTER2"),
        "raw output bytes still hold the secret"
    );
    assert!(
        !has(&all_stream_text(&out), "HUNTER2"),
        "decoded streams still hold the secret"
    );
    let t = text(&c, &out);
    assert!(!t.contains("HUNTER2"));
    assert!(t.contains("Public heading"));
    assert!(t.contains("keep it safe"));
    // A black box was drawn.
    assert!(has(&all_stream_text(&out), " re f"));
}

#[test]
fn redact_area_removes_text_inside_it() {
    let c = ctx();
    // The second line sits at y = 704; cover y 700..712 across the page.
    let out = run_pdf(
        &c,
        "pdf.redact",
        secret_doc(),
        json!({"rect": "0,699,612,13"}),
    );
    let t = text(&c, &out);
    assert!(!t.contains("HUNTER2"));
    assert!(!t.contains("password"));
    assert!(t.contains("Public heading"));
    assert!(!has(&all_stream_text(&out), "HUNTER2"));
}

#[test]
fn redact_case_insensitive_in_tj_arrays() {
    let c = ctx();
    let content = encode(vec![
        op("BT", vec![]),
        op("Tf", vec![Object::Name(b"F1".to_vec()), 12.into()]),
        op("Td", vec![72.into(), 700.into()]),
        op(
            "TJ",
            vec![Object::Array(vec![
                Object::string_literal("Top "),
                Object::Integer(-120),
                Object::string_literal("SeCrEt"),
                Object::string_literal(" value"),
            ])],
        ),
        op("ET", vec![]),
    ]);
    let mut b = Builder::new();
    b.page_raw(content);
    let out = run_pdf(
        &c,
        "pdf.redact",
        b.finish(),
        json!({"text": "secret", "ignore_case": true}),
    );
    assert!(!has(&all_stream_text(&out), "SeCrEt"));
    let t = text(&c, &out);
    assert!(t.contains("Top") && t.contains("value"));
}

#[test]
fn redact_needs_a_target() {
    let c = ctx();
    let err = run(&c, "pdf.redact", vec![pdf(secret_doc())], json!({})).unwrap_err();
    assert_eq!(err.kind, ErrorKind::Usage);
}

#[test]
fn annotate_adds_annotation() {
    let c = ctx();
    for kind in [
        "note",
        "freetext",
        "highlight",
        "underline",
        "strikeout",
        "square",
    ] {
        let out = run_pdf(
            &c,
            "pdf.annotate",
            three_pages(),
            json!({"kind": kind, "rect": "72,700,100,20", "text": "Look"}),
        );
        let doc = parse(&out);
        let p = *doc.get_pages().get(&1).unwrap();
        let annots = doc
            .get_dictionary(p)
            .unwrap()
            .get(b"Annots")
            .unwrap()
            .as_array()
            .unwrap()
            .len();
        assert_eq!(annots, 1, "{kind}");
    }
}

#[test]
fn annotate_rejects_missing_page() {
    let c = ctx();
    let err = run(
        &c,
        "pdf.annotate",
        vec![pdf(three_pages())],
        json!({"page": 9, "rect": "0,0,1,1"}),
    )
    .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Usage);
}

#[test]
fn annotate_requires_rect() {
    let c = ctx();
    assert!(run(&c, "pdf.annotate", vec![pdf(three_pages())], json!({})).is_err());
}

#[test]
fn sign_visual_stamps_and_warns() {
    let (c, rep) = ctx_collect();
    let out = run_pdf(
        &c,
        "pdf.sign-visual",
        three_pages(),
        json!({"name": "Alice Example", "reason": "Approval"}),
    );
    assert!(
        warnings(&rep.take())
            .iter()
            .any(|w| w == "W-PDF-NOT-CRYPTOGRAPHIC")
    );
    let last = run_pdf(&c, "pdf.extract-pages", out, json!({"pages": "last"}));
    let t = text(&c, &last);
    assert!(t.contains("Signed by Alice Example"));
    assert!(t.contains("Reason: Approval"));
}

#[test]
fn sign_visual_on_chosen_page_with_image_stamp() {
    let c = ctx();
    let stamp = simple(&[&["SIG"]]);
    let out = run(
        &c,
        "pdf.sign-visual",
        vec![pdf(three_pages()), pdf(stamp)],
        json!({"name": "Bob", "page": 1}),
    )
    .unwrap();
    let out = bytes(out.into_iter().next().unwrap());
    let first = run_pdf(&c, "pdf.extract-pages", out, json!({"pages": "1"}));
    assert!(text(&c, &first).contains("Signed by Bob"));
}

#[test]
fn sign_visual_requires_name_and_valid_page() {
    let c = ctx();
    assert!(run(&c, "pdf.sign-visual", vec![pdf(three_pages())], json!({})).is_err());
    assert!(
        run(
            &c,
            "pdf.sign-visual",
            vec![pdf(three_pages())],
            json!({"name": "A", "page": 8})
        )
        .is_err()
    );
}

#[test]
fn fill_form_sets_values_from_json() {
    let c = ctx();
    let out = run_pdf(
        &c,
        "pdf.fill-form",
        form_doc(),
        json!({"values": r#"{"name": "Jane Doe", "agree": true}"#}),
    );
    let doc = parse(&out);
    let mut found_name = false;
    let mut checked = false;
    for obj in doc.objects.values() {
        if let Ok(d) = obj.as_dict() {
            if d.get(b"T").ok().and_then(|t| t.as_str().ok()) == Some(b"name".as_slice()) {
                found_name = d.get(b"V").unwrap().as_str().unwrap() == b"Jane Doe";
            }
            if d.get(b"T").ok().and_then(|t| t.as_str().ok()) == Some(b"agree".as_slice()) {
                checked = d.get(b"AS").unwrap().as_name().unwrap() == b"Yes";
            }
        }
    }
    assert!(found_name && checked);
}

#[test]
fn fill_form_key_value_and_flatten() {
    let c = ctx();
    let out = run_pdf(
        &c,
        "pdf.fill-form",
        form_doc(),
        json!({"values": "name=John Smith; agree=no", "flatten": true}),
    );
    let doc = parse(&out);
    assert!(doc.catalog().unwrap().get(b"AcroForm").is_err());
    assert!(text(&c, &out).contains("John Smith"));
}

#[test]
fn fill_form_errors_and_warnings() {
    let (c, rep) = ctx_collect();
    let err = run(
        &c,
        "pdf.fill-form",
        vec![pdf(three_pages())],
        json!({"values": "a=1"}),
    )
    .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Usage);
    assert!(
        run(
            &c,
            "pdf.fill-form",
            vec![pdf(form_doc())],
            json!({"values": "{bad json"})
        )
        .is_err()
    );
    run_pdf(
        &c,
        "pdf.fill-form",
        form_doc(),
        json!({"values": "nosuch=1"}),
    );
    assert!(
        warnings(&rep.take())
            .iter()
            .any(|w| w == "W-PDF-FIELD-UNKNOWN")
    );
}

#[test]
fn flatten_removes_form_and_keeps_appearance() {
    let c = ctx();
    let filled = run_pdf(
        &c,
        "pdf.fill-form",
        form_doc(),
        json!({"values": "name=Flat Value"}),
    );
    let out = run_pdf(&c, "pdf.flatten", filled, json!({}));
    let doc = parse(&out);
    assert!(doc.catalog().unwrap().get(b"AcroForm").is_err());
    let p = *doc.get_pages().get(&1).unwrap();
    assert!(doc.get_dictionary(p).unwrap().get(b"Annots").is_err());
    assert!(text(&c, &out).contains("Flat Value"));
}

#[test]
fn flatten_annotations_option() {
    let c = ctx();
    let annotated = run_pdf(
        &c,
        "pdf.annotate",
        three_pages(),
        json!({"kind": "square", "rect": "10,10,50,50"}),
    );
    let kept = run_pdf(&c, "pdf.flatten", annotated.clone(), json!({}));
    let p = *parse(&kept).get_pages().get(&1).unwrap();
    assert!(
        parse(&kept)
            .get_dictionary(p)
            .unwrap()
            .get(b"Annots")
            .is_ok()
    );
    let flat = run_pdf(&c, "pdf.flatten", annotated, json!({"annotations": true}));
    let d = parse(&flat);
    let p = *d.get_pages().get(&1).unwrap();
    assert!(d.get_dictionary(p).unwrap().get(b"Annots").is_err());
}

#[test]
fn flatten_without_form_warns() {
    let (c, rep) = ctx_collect();
    run_pdf(&c, "pdf.flatten", three_pages(), json!({}));
    assert!(
        warnings(&rep.take())
            .iter()
            .any(|w| w == "W-PDF-NOTHING-TO-FLATTEN")
    );
}

// ---------------------------------------------------------------- security

fn with_password(pw: Option<&str>) -> oxi_core::Ctx {
    let mut c = ctx();
    c.password = pw.map(String::from);
    c
}

#[test]
fn protect_then_unlock_round_trip() {
    let c = ctx();
    let locked = run_pdf(
        &c,
        "pdf.protect",
        three_pages(),
        json!({"user_password": "s3cret"}),
    );
    assert!(has(&locked, "/Encrypt"));
    assert!(!has(&locked, "Charlie"));
    let c2 = with_password(Some("s3cret"));
    let open = run_pdf(&c2, "pdf.unlock", locked.clone(), json!({}));
    assert!(!has(&open, "/Encrypt"));
    assert!(text(&ctx(), &open).contains("Charlie"));
    // Other tools open it with the password too.
    assert!(text(&c2, &locked).contains("Alpha"));
}

#[test]
fn encrypted_input_without_or_with_wrong_password() {
    let c = ctx();
    let locked = run_pdf(
        &c,
        "pdf.protect",
        three_pages(),
        json!({"user_password": "right"}),
    );
    let err = run(&ctx(), "pdf.unlock", vec![pdf(locked.clone())], json!({})).unwrap_err();
    assert_eq!(err.kind, ErrorKind::Password);
    assert_eq!(err.code, "E-PDF-ENCRYPTED");
    let err = run(
        &with_password(Some("wrong")),
        "pdf.unlock",
        vec![pdf(locked.clone())],
        json!({}),
    )
    .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Password);
    assert_eq!(err.code, "E-PDF-PASSWORD-WRONG");
    let err = run(&ctx(), "pdf.rotate", vec![pdf(locked)], json!({})).unwrap_err();
    assert_eq!(err.code, "E-PDF-ENCRYPTED");
}

#[test]
fn protect_needs_a_password() {
    let c = ctx();
    assert!(run(&c, "pdf.protect", vec![pdf(three_pages())], json!({})).is_err());
}

#[test]
fn protect_owner_password_and_permissions() {
    let c = ctx();
    let locked = run_pdf(
        &c,
        "pdf.protect",
        three_pages(),
        json!({"user_password": "u", "owner_password": "o", "no_print": true}),
    );
    assert!(text(&with_password(Some("u")), &locked).contains("Bravo"));
    assert!(text(&with_password(Some("o")), &locked).contains("Bravo"));
}

#[test]
fn unlock_on_plain_file_warns() {
    let (c, rep) = ctx_collect();
    run_pdf(&c, "pdf.unlock", three_pages(), json!({}));
    assert!(!warnings(&rep.take()).is_empty());
}

#[test]
fn unlock_rejects_garbage() {
    assert!(
        run(
            &ctx(),
            "pdf.unlock",
            vec![pdf(b"%PDF-1.4 garbage".to_vec())],
            json!({})
        )
        .is_err()
    );
}

#[test]
fn metadata_round_trip() {
    let c = ctx();
    let out = run_pdf(
        &c,
        "pdf.set-metadata",
        three_pages(),
        json!({"title": "My Title", "author": "Me"}),
    );
    let md = run(&c, "pdf.metadata", vec![pdf(out)], json!({})).unwrap();
    let d = data(&md[0]);
    assert_eq!(field(d, "title"), &Data::String("My Title".into()));
    assert_eq!(field(d, "author"), &Data::String("Me".into()));
    assert_eq!(field(d, "pages"), &Data::Int(3));
}

#[test]
fn set_metadata_clear_and_metadata_of_plain() {
    let c = ctx();
    let out = run_pdf(&c, "pdf.set-metadata", three_pages(), json!({"title": "T"}));
    let cleared = run_pdf(&c, "pdf.set-metadata", out, json!({"clear": true}));
    let md = run(&c, "pdf.metadata", vec![pdf(cleared)], json!({})).unwrap();
    assert_eq!(field(data(&md[0]), "title"), &Data::Null);
}

#[test]
fn metadata_rejects_garbage() {
    assert!(
        run(
            &ctx(),
            "pdf.metadata",
            vec![pdf(b"garbage".to_vec())],
            json!({})
        )
        .is_err()
    );
}

#[test]
fn strip_removes_info_and_active_content() {
    let c = ctx();
    let titled = run_pdf(
        &c,
        "pdf.set-metadata",
        active_doc(),
        json!({"title": "Secret Title"}),
    );
    let out = run_pdf(&c, "pdf.strip", titled, json!({}));
    assert!(!has(&out, "Secret Title"));
    assert!(!has(&out, "app.alert"));
    let doc = parse(&out);
    assert!(doc.trailer.get(b"Info").is_err());
}

#[test]
fn strip_removes_comment_authors_and_associated_files() {
    let mut b = Builder::new();
    let page = b.page(&["Reviewed"]);
    let mut doc = b.finish_doc();
    let note = doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Highlight",
        "Rect" => vec![0.into(), 0.into(), 9.into(), 9.into()],
        "T" => Object::string_literal("Mallory"),
        "Contents" => Object::string_literal("Check this"),
    });
    let file = doc.add_object(Stream::new(Dictionary::new(), b"HIDDENFILE".to_vec()));
    let page = doc.get_dictionary_mut(page).unwrap();
    page.set("Annots", vec![note.into()]);
    page.set("AF", vec![file.into()]);
    let out = run_pdf(&ctx(), "pdf.strip", common::save(&mut doc), json!({}));
    assert!(!has(&out, "Mallory"));
    assert!(!has(&all_stream_text(&out), "HIDDENFILE"));
    assert!(has(&out, "Check this"));
}

#[test]
fn strip_keep_metadata() {
    let c = ctx();
    let titled = run_pdf(
        &c,
        "pdf.set-metadata",
        three_pages(),
        json!({"title": "Kept"}),
    );
    let out = run_pdf(&c, "pdf.strip", titled, json!({"keep_metadata": true}));
    assert!(has(&out, "Kept"));
}

#[test]
fn strip_rejects_garbage() {
    assert!(run(&ctx(), "pdf.strip", vec![pdf(Vec::new())], json!({})).is_err());
}

// ---------------------------------------------------------------- extraction

#[test]
fn extract_text_in_page_order() {
    let c = ctx();
    let t = text(&c, &three_pages());
    let (a, b, ch) = (
        t.find("Alpha").unwrap(),
        t.find("Bravo").unwrap(),
        t.find("Charlie").unwrap(),
    );
    assert!(a < b && b < ch);
}

#[test]
fn extract_text_pages_option_and_hex_strings() {
    let c = ctx();
    let out = run(
        &c,
        "pdf.extract-text",
        vec![pdf(three_pages())],
        json!({"pages": "2"}),
    )
    .unwrap();
    let t = String::from_utf8(bytes(out.into_iter().next().unwrap())).unwrap();
    assert!(t.contains("Bravo") && !t.contains("Alpha"));
    let content = encode(vec![
        op("BT", vec![]),
        op("Tf", vec![Object::Name(b"F1".to_vec()), 12.into()]),
        op("Td", vec![72.into(), 700.into()]),
        op("Tj", vec![hex(b"Hex text")]),
        op("ET", vec![]),
    ]);
    let mut b = Builder::new();
    b.page_raw(content);
    assert!(text(&c, &b.finish()).contains("Hex text"));
}

#[test]
fn extract_text_two_columns_reads_left_then_right() {
    let c = ctx();
    let mut s = String::from("BT /F1 10 Tf\n");
    for i in 0..8 {
        s.push_str(&format!(
            "1 0 0 1 72 {} Tm (Left column line {i} of running prose text) Tj\n",
            700 - i * 14
        ));
        s.push_str(&format!(
            "1 0 0 1 320 {} Tm (Right column line {i} of running prose text) Tj\n",
            700 - i * 14
        ));
    }
    s.push_str("ET\n");
    let mut b = Builder::new();
    b.page_raw(s.into_bytes());
    let t = text(&c, &b.finish());
    assert!(t.find("Left column line 7").unwrap() < t.find("Right column line 0").unwrap());
}

#[test]
fn extract_text_empty_page_warns() {
    let (c, rep) = ctx_collect();
    let mut b = Builder::new();
    b.page_raw(Vec::new());
    run(&c, "pdf.extract-text", vec![pdf(b.finish())], json!({})).unwrap();
    assert!(warnings(&rep.take()).iter().any(|w| w == "W-PDF-NO-TEXT"));
}

fn image_doc(r: &oxi_core::ir::Raster) -> Vec<u8> {
    let c = ctx();
    let out = run(
        &c,
        "pdf.from-images",
        vec![Value::Raster(Arc::new(r.clone()))],
        json!({}),
    )
    .unwrap();
    bytes(out.into_iter().next().unwrap())
}

#[test]
fn from_images_then_extract_images_is_lossless() {
    let c = ctx();
    let r = raster(7, 5);
    let doc = image_doc(&r);
    assert_eq!(page_count(&doc), 1);
    let out = run(&c, "pdf.extract-images", vec![pdf(doc)], json!({})).unwrap();
    assert_eq!(out.len(), 1);
    match &out[0] {
        Value::Raster(got) => {
            assert_eq!((got.width, got.height), (7, 5));
            assert_eq!(got.frames[0].data, r.frames[0].data);
        }
        Value::Bytes(b) => assert!(b.name.as_deref().unwrap_or("").starts_with("page-001-img-")),
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn from_images_many_inputs_and_page_size() {
    let c = ctx();
    let inputs = vec![
        Value::Raster(Arc::new(raster(4, 4))),
        Value::Raster(Arc::new(raster(8, 2))),
    ];
    let out = run(
        &c,
        "pdf.from-images",
        inputs,
        json!({"page_size": "a4", "margin": 36}),
    )
    .unwrap();
    let doc = bytes(out.into_iter().next().unwrap());
    assert_eq!(page_count(&doc), 2);
    assert!(
        run(
            &c,
            "pdf.from-images",
            vec![Value::Raster(Arc::new(raster(2, 2)))],
            json!({"page_size": "tabloid"})
        )
        .is_err()
    );
}

#[test]
fn extract_images_none_and_garbage() {
    let c = ctx();
    let out = run(
        &c,
        "pdf.extract-images",
        vec![pdf(three_pages())],
        json!({}),
    )
    .unwrap();
    assert!(out.is_empty());
    assert!(
        run(
            &c,
            "pdf.extract-images",
            vec![pdf(b"%PDF-1.7\n".to_vec())],
            json!({})
        )
        .is_err()
    );
}

#[test]
fn encode_raster_edge() {
    let c = ctx();
    let out = run(
        &c,
        "pdf.encode.raster",
        vec![Value::Raster(Arc::new(raster(3, 3)))],
        json!({"dpi": 72}),
    )
    .unwrap();
    let doc = bytes(out.into_iter().next().unwrap());
    assert_eq!(page_count(&doc), 1);
    let t = c.registry.get("pdf.encode.raster").unwrap().signature();
    assert!(t.is_edge());
}

#[test]
fn encode_raster_rejects_bad_input() {
    let c = ctx();
    assert!(
        run(
            &c,
            "pdf.encode.raster",
            vec![Value::Raster(Arc::new(raster(2, 2)))],
            json!({"dpi": -1})
        )
        .is_err()
    );
    assert!(run(&c, "pdf.encode.raster", vec![pdf(three_pages())], json!({})).is_err());
}

#[test]
fn encode_raster_respects_dpi() {
    let c = ctx();
    let out = run(
        &c,
        "pdf.encode.raster",
        vec![Value::Raster(Arc::new(raster(144, 72)))],
        json!({"dpi": 144}),
    )
    .unwrap();
    let doc = parse(&bytes(out.into_iter().next().unwrap()));
    let p = *doc.get_pages().get(&1).unwrap();
    let mb = doc
        .get_dictionary(p)
        .unwrap()
        .get(b"MediaBox")
        .unwrap()
        .as_array()
        .unwrap()
        .clone();
    let w = mb[2]
        .as_float()
        .unwrap_or_else(|_| mb[2].as_i64().unwrap() as f32);
    assert!((w - 72.0).abs() < 0.5, "{w}");
}

#[test]
fn convert_pdf_raster_warns_on_multi_page() {
    let (c, rep) = ctx_collect();
    run(
        &c,
        "pdf.convert.pdf-raster",
        vec![pdf(three_pages())],
        json!({"dpi": 10}),
    )
    .unwrap();
    assert!(
        warnings(&rep.take())
            .iter()
            .any(|w| w == "W-PDF-FIRST-PAGE-ONLY")
    );
    assert!(
        c.registry
            .get("pdf.convert.pdf-raster")
            .unwrap()
            .signature()
            .is_edge()
    );
}

#[test]
fn extract_tables_finds_grid() {
    let c = ctx();
    let out = run(&c, "pdf.extract-tables", vec![pdf(table_doc())], json!({})).unwrap();
    assert_eq!(out.len(), 1);
    let Value::Table(t) = &out[0] else {
        panic!("expected a table")
    };
    let sheet = &t.sheets[0];
    assert_eq!(sheet.columns.len(), 3);
    assert_eq!(sheet.columns[0].0, "Name");
}

#[test]
fn extract_tables_none_and_garbage() {
    let c = ctx();
    let out = run(
        &c,
        "pdf.extract-tables",
        vec![pdf(three_pages())],
        json!({}),
    );
    match out {
        Ok(v) => match v.first() {
            Some(Value::Table(t)) => assert!(t.sheets.is_empty()),
            None => {}
            Some(other) => panic!("unexpected {other:?}"),
        },
        Err(e) => assert_ne!(e.kind, ErrorKind::Internal),
    }
    assert!(
        run(
            &c,
            "pdf.extract-tables",
            vec![pdf(b"junk".to_vec())],
            json!({})
        )
        .is_err()
    );
}

#[test]
fn extract_tables_without_header() {
    let c = ctx();
    let out = run(
        &c,
        "pdf.extract-tables",
        vec![pdf(table_doc())],
        json!({"header": false}),
    )
    .unwrap();
    let Value::Table(t) = &out[0] else { panic!() };
    assert_eq!(t.sheets[0].columns.len(), 3);
}

#[test]
fn extract_attachments_returns_files() {
    let c = ctx();
    let out = run(
        &c,
        "pdf.extract-attachments",
        vec![pdf(active_doc())],
        json!({}),
    )
    .unwrap();
    assert_eq!(out.len(), 1);
    let Value::Bytes(b) = &out[0] else { panic!() };
    assert_eq!(b.name.as_deref(), Some("note.txt"));
    assert_eq!(&b.data[..], b"hello attachment");
}

#[test]
fn extract_attachments_none() {
    let out = run(
        &ctx(),
        "pdf.extract-attachments",
        vec![pdf(three_pages())],
        json!({}),
    )
    .unwrap();
    assert!(out.is_empty());
}

#[test]
fn extract_attachments_garbage() {
    assert!(
        run(
            &ctx(),
            "pdf.extract-attachments",
            vec![pdf(b"\x00\x01".to_vec())],
            json!({})
        )
        .is_err()
    );
}

// ---------------------------------------------------------------- render

#[test]
fn render_page_size_follows_dpi() {
    let c = ctx();
    let out = run(
        &c,
        "pdf.render",
        vec![pdf(three_pages())],
        json!({"dpi": 36, "pages": "1-2"}),
    )
    .unwrap();
    assert_eq!(out.len(), 2);
    let Value::Raster(r) = &out[0] else { panic!() };
    assert_eq!((r.width, r.height), (306, 396));
    // Text makes some pixels dark.
    assert!(r.frames[0].data.iter().any(|&v| v < 128));
}

#[test]
fn render_rejects_bad_dpi_and_garbage() {
    let c = ctx();
    assert!(
        run(
            &c,
            "pdf.render",
            vec![pdf(three_pages())],
            json!({"dpi": 0})
        )
        .is_err()
    );
    assert!(
        run(
            &c,
            "pdf.render",
            vec![pdf(b"%PDF-1.4\n%%EOF".to_vec())],
            json!({})
        )
        .is_err()
    );
}

#[test]
fn convert_pdf_raster_first_page() {
    let c = ctx();
    let out = run(
        &c,
        "pdf.convert.pdf-raster",
        vec![pdf(three_pages())],
        json!({"dpi": 18}),
    )
    .unwrap();
    assert_eq!(out.len(), 1);
    let Value::Raster(r) = &out[0] else { panic!() };
    assert_eq!((r.width, r.height), (153, 198));
}

#[test]
fn decode_doc_headings_and_paragraphs() {
    let c = ctx();
    let content = b"BT /F1 24 Tf 72 720 Td (Big Title) Tj ET\nBT /F1 11 Tf 72 680 Td (Body text one.) Tj 0 -14 Td (Body text two.) Tj ET\nBT /F1 11 Tf 72 600 Td (More body text here.) Tj ET\n".to_vec();
    let mut b = Builder::new();
    b.page_raw(content);
    b.page(&["Second page"]);
    let out = run(&c, "pdf.decode.doc", vec![pdf(b.finish())], json!({})).unwrap();
    let Value::Doc(d) = &out[0] else { panic!() };
    assert!(matches!(
        &d.blocks[0],
        oxi_core::ir::Block::Heading { level: 1, .. }
    ));
    assert!(
        d.blocks
            .iter()
            .any(|b| matches!(b, oxi_core::ir::Block::PageBreak))
    );
    assert!(d.plain_text().contains("Body text one. Body text two."));
    assert!((d.page.width - 612.0).abs() < 0.5);
}

#[test]
fn decode_doc_tables_and_garbage() {
    let c = ctx();
    let out = run(&c, "pdf.decode.doc", vec![pdf(table_doc())], json!({})).unwrap();
    let Value::Doc(d) = &out[0] else { panic!() };
    assert!(
        d.blocks
            .iter()
            .any(|b| matches!(b, oxi_core::ir::Block::Table(_)))
    );
    assert!(run(&c, "pdf.decode.doc", vec![pdf(b"nope".to_vec())], json!({})).is_err());
}

fn rich_doc() -> Vec<u8> {
    let mut b = Builder::new();
    let bold = b.doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica-Bold",
        "Encoding" => "WinAnsiEncoding",
    });
    let italic = b.doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica-Oblique",
        "Encoding" => "WinAnsiEncoding",
    });
    let pixels = vec![255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0];
    let img = b.doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject",
            "Subtype" => "Image",
            "Width" => 2,
            "Height" => 2,
            "ColorSpace" => "DeviceRGB",
            "BitsPerComponent" => 8,
        },
        pixels,
    ));
    let content = b"1 1 0 rg\n72 740 180 28 re\nf\nBT\n1 0 0 rg\n/F2 24 Tf\n72 746 Td\n(Big Title) Tj\nET\nBT\n0 0 1 rg\n/F3 12 Tf\n72 700 Td\n(Blue italic body.) Tj\nET\nq\n48 0 0 48 72 620 cm\n/Im1 Do\nQ\n/Sh1 sh\n".to_vec();
    let cid = b.doc.add_object(Stream::new(Dictionary::new(), content));
    let id = b.doc.add_object(dictionary! {
        "Type" => "Page",
        "Parent" => b.pages_id,
        "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
        "Contents" => cid,
        "Resources" => dictionary! {
            "Font" => dictionary! { "F2" => bold, "F3" => italic },
            "XObject" => dictionary! { "Im1" => img },
        },
    });
    b.kids.push(id.into());
    b.finish()
}

#[test]
fn decode_doc_keeps_color_size_italic_and_images() {
    let (c, events) = ctx_collect();
    let out = run(&c, "pdf.decode.doc", vec![pdf(rich_doc())], json!({})).unwrap();
    let Value::Doc(d) = &out[0] else { panic!() };
    let heading = d.blocks.iter().find_map(|b| match b {
        oxi_core::ir::Block::Heading { level, inlines } => Some((*level, inlines)),
        _ => None,
    });
    let (level, inlines) = heading.expect("heading");
    assert_eq!(level, 1);
    let oxi_core::ir::Inline::Text { text, style } = &inlines[0] else {
        panic!("heading text");
    };
    assert!(text.contains("Big Title"));
    assert!(style.bold);
    assert!(style.size.unwrap() > 20.0);
    let color = style.color.unwrap();
    assert!(color.r > 0.8 && color.g < 0.2);
    let hi = style.highlight.unwrap();
    assert!(hi.r > 0.8 && hi.g > 0.8 && hi.b < 0.2);
    assert!(style.font.as_deref().unwrap().contains("Helvetica"));
    let body = d.blocks.iter().find_map(|b| match b {
        oxi_core::ir::Block::Para { inlines, .. } => inlines.iter().find_map(|i| match i {
            oxi_core::ir::Inline::Text { text, style } if text.contains("italic") => Some(style),
            _ => None,
        }),
        _ => None,
    });
    let style = body.expect("body");
    assert!(style.italic);
    assert!((style.size.unwrap() - 12.0).abs() < 0.5);
    let color = style.color.unwrap();
    assert!(color.b > 0.8 && color.r < 0.2);
    assert!(d.blocks.iter().any(|b| match b {
        oxi_core::ir::Block::Para { inlines, .. } => {
            inlines
                .iter()
                .any(|i| matches!(i, oxi_core::ir::Inline::Image { .. }))
        }
        _ => false,
    }));
    assert!(d.resources[0].data.starts_with(b"\x89PNG"));
    assert!(warnings(&events.take()).contains(&"W-PDF-DOC-LOSSY".to_string()));
}

#[test]
fn pdf_to_svg_is_vector_on_one_page_and_many() {
    let (c, events) = ctx_collect();
    let shape = {
        let mut b = Builder::new();
        b.page_raw(
            b"0 0 1 rg\n100 500 80 40 re\nf\nBT /F1 18 Tf 72 700 Td (Hello) Tj ET\n".to_vec(),
        );
        b.finish()
    };
    let out = run(&c, "pdf.convert.pdf-svg", vec![pdf(shape)], json!({})).unwrap();
    assert_eq!(out.len(), 1);
    let svg = String::from_utf8(bytes(out.into_iter().next().unwrap())).unwrap();
    assert!(svg.contains("<svg"));
    assert!(svg.contains("<path"), "{svg}");
    let many = run(&c, "pdf.to-svg", vec![pdf(three_pages())], json!({})).unwrap();
    assert_eq!(many.len(), 3);
    for (i, v) in many.into_iter().enumerate() {
        let Value::Bytes(b) = v else { panic!() };
        assert_eq!(
            b.name.as_deref(),
            Some(format!("page-{:03}.svg", i + 1).as_str())
        );
        let text = String::from_utf8(b.data.to_vec()).unwrap();
        assert!(text.contains("<svg"));
        assert!(text.contains("<path"));
    }
    let picked = run(
        &c,
        "pdf.to-svg",
        vec![pdf(three_pages())],
        json!({"pages": "2"}),
    )
    .unwrap();
    assert_eq!(picked.len(), 1);
    let Value::Bytes(b) = &picked[0] else {
        panic!()
    };
    assert_eq!(b.name.as_deref(), Some("page-002.svg"));
    let first = run(
        &c,
        "pdf.convert.pdf-svg",
        vec![pdf(three_pages())],
        json!({}),
    )
    .unwrap();
    assert_eq!(first.len(), 1);
    assert!(warnings(&events.take()).contains(&"W-PDF-FIRST-PAGE-ONLY".to_string()));
    assert!(
        run(
            &c,
            "pdf.convert.pdf-svg",
            vec![pdf(b"not a pdf".to_vec())],
            json!({})
        )
        .is_err()
    );
}

#[test]
fn pdf_to_svg_images_cover_their_placed_area() {
    // A 7 x 5 image placed on a whole page: the <image> must span the image's pixel grid,
    // which the page transform then maps onto the page, not a 1 x 1 unit square.
    let c = ctx();
    let doc = image_doc(&raster(7, 5));
    let out = run(&c, "pdf.to-svg", vec![pdf(doc)], json!({})).unwrap();
    assert_eq!(out.len(), 1);
    let svg = String::from_utf8(bytes(out.into_iter().next().unwrap())).unwrap();
    let tag = svg
        .split("<image ")
        .nth(1)
        .and_then(|t| t.split('>').next())
        .unwrap_or_default()
        .to_string();
    assert!(
        tag.contains("width=\"7\"") && tag.contains("height=\"5\""),
        "{tag}"
    );
    assert!(tag.contains("data:image/png;base64,"), "{tag}");
}

#[test]
fn pdf_decode_table_extracts_rows_or_errors() {
    let c = ctx();
    let out = run(&c, "pdf.decode.table", vec![pdf(table_doc())], json!({})).unwrap();
    let Value::Table(t) = &out[0] else { panic!() };
    assert!(!t.sheets.is_empty());
    assert!(t.sheets[0].rows() >= 3);
    let apple = t.sheets[0].columns.iter().any(|(_, col)| match col {
        oxi_core::ir::Column::Str(v) => v.iter().any(|s| s.as_deref() == Some("Apple")),
        _ => false,
    });
    assert!(apple);
    let err = run(
        &c,
        "pdf.decode.table",
        vec![pdf(simple(&[&["just a sentence"]]))],
        json!({}),
    )
    .unwrap_err();
    assert_eq!(err.code, "E-PDF-NO-TABLES");
    assert!(
        run(
            &c,
            "pdf.decode.table",
            vec![pdf(b"nope".to_vec())],
            json!({})
        )
        .is_err()
    );
}

// ---------------------------------------------------------------- standards

#[test]
fn validate_good_and_truncated() {
    let c = ctx();
    let out = run(&c, "pdf.validate", vec![pdf(three_pages())], json!({})).unwrap();
    assert_eq!(field(data(&out[0]), "valid"), &Data::Bool(true));
    let t = three_pages();
    let out = run(
        &c,
        "pdf.validate",
        vec![pdf(t[..t.len() - 40].to_vec())],
        json!({}),
    )
    .unwrap();
    assert_eq!(field(data(&out[0]), "valid"), &Data::Bool(false));
}

#[test]
fn validate_reports_wrong_count() {
    let mut b = Builder::new();
    b.page(&["x"]);
    let mut doc = b.finish_doc();
    let pages_id = doc
        .catalog()
        .unwrap()
        .get(b"Pages")
        .unwrap()
        .as_reference()
        .unwrap();
    doc.get_dictionary_mut(pages_id).unwrap().set("Count", 5);
    let out = run(&ctx(), "pdf.validate", vec![pdf(save(&mut doc))], json!({})).unwrap();
    assert_eq!(field(data(&out[0]), "valid"), &Data::Bool(false));
}

#[test]
fn validate_rejects_non_pdf_gracefully() {
    let out = run(
        &ctx(),
        "pdf.validate",
        vec![pdf(b"hello".to_vec())],
        json!({}),
    )
    .unwrap();
    assert_eq!(field(data(&out[0]), "valid"), &Data::Bool(false));
}

#[test]
fn to_pdfa_adds_intent_xmp_and_id() {
    let (c, rep) = ctx_collect();
    let out = run_pdf(&c, "pdf.to-pdfa", active_doc(), json!({}));
    let doc = parse(&out);
    let cat = doc.catalog().unwrap();
    assert!(cat.get(b"OutputIntents").is_ok());
    assert!(cat.get(b"Metadata").is_ok());
    assert!(doc.trailer.get(b"ID").is_ok());
    assert!(has(&out, "pdfaid:part"));
    assert!(!has(&out, "app.alert"));
    assert!(
        warnings(&rep.take())
            .iter()
            .any(|w| w == "W-PDF-PDFA-UNVERIFIED")
    );
    let v = run(&ctx(), "pdf.validate", vec![pdf(out)], json!({})).unwrap();
    assert!(matches!(field(data(&v[0]), "pdfa_claim"), Data::String(s) if s == "PDF/A-2b"));
}

#[test]
fn to_pdfa_strict_fails_when_fonts_cannot_be_embedded() {
    // Bundled fonts may be absent in this build; strict mode must then fail
    // cleanly rather than claim conformance.
    let c = ctx();
    match run(
        &c,
        "pdf.to-pdfa",
        vec![pdf(three_pages())],
        json!({"strict": true}),
    ) {
        Ok(out) => assert!(has(&bytes(out.into_iter().next().unwrap()), "FontFile2")),
        Err(e) => assert_eq!(e.code, "E-PDF-PDFA"),
    }
}

#[test]
fn to_pdfa_rejects_garbage() {
    assert!(run(&ctx(), "pdf.to-pdfa", vec![pdf(b"x".to_vec())], json!({})).is_err());
}

// ---------------------------------------------------------------- probe

#[test]
fn probe_reports_structure_and_flags() {
    let c = ctx();
    let blob = oxi_core::Blob::new(active_doc(), oxi_core::format::PDF);
    let report = probe(&c, &blob);
    let d = &report.details["pdf"];
    assert_eq!(d["pages"], 1);
    assert_eq!(d["javascript"], true);
    assert_eq!(d["attachments"], 1);
    for f in ["javascript", "embedded-files", "external-refs"] {
        assert!(report.flags.iter().any(|x| x == f), "{f}");
    }
}

#[test]
fn probe_encrypted_file() {
    let c = ctx();
    let locked = run_pdf(
        &c,
        "pdf.protect",
        three_pages(),
        json!({"user_password": "p"}),
    );
    let report = probe(
        &c,
        &oxi_core::Blob::new(locked.clone(), oxi_core::format::PDF),
    );
    assert!(report.flags.iter().any(|x| x == "encrypted"));
    assert_eq!(report.details["pdf"]["encrypted"], true);
    assert_eq!(report.details["pdf"]["encryption"], "AES-256");
    // With the password the structure is readable and still reported as encrypted.
    let report = probe(
        &with_password(Some("p")),
        &oxi_core::Blob::new(locked, oxi_core::format::PDF),
    );
    assert!(report.flags.iter().any(|x| x == "encrypted"));
    assert_eq!(report.details["pdf"]["pages"], 3);
}

#[test]
fn probe_rejects_garbage() {
    let c = ctx();
    let p = oxi_pdf::PdfProber;
    let mut report = oxi_core::ProbeReport::new(detection(), 3);
    assert!(
        oxi_core::Prober::probe(
            &p,
            &c,
            &oxi_core::Blob::new(b"abc".to_vec(), oxi_core::format::PDF),
            &mut report
        )
        .is_err()
    );
}

fn detection() -> oxi_core::probe::Detection {
    oxi_core::probe::Detection {
        format: oxi_core::format::PDF,
        confidence: 1.0,
        ext_mismatch: false,
    }
}

fn probe(c: &oxi_core::Ctx, blob: &oxi_core::Blob) -> oxi_core::ProbeReport {
    let p = oxi_pdf::PdfProber;
    let mut report = oxi_core::ProbeReport::new(detection(), blob.data.len() as u64);
    oxi_core::Prober::probe(&p, c, blob, &mut report).unwrap();
    report
}

// ---------------------------------------------------------------- ocr

struct FakeOcr;

impl oxi_core::Tool for FakeOcr {
    fn id(&self) -> &'static str {
        "ml.ocr"
    }
    fn summary(&self) -> &'static str {
        "fake"
    }
    fn signature(&self) -> oxi_core::Signature {
        oxi_core::Signature::new(
            oxi_core::Kind::Ir(oxi_core::IrKind::Raster),
            oxi_core::Kind::Ir(oxi_core::IrKind::Data),
            oxi_core::Role::Inspect,
        )
    }
    fn run(
        &self,
        _: &oxi_core::Ctx,
        inputs: Vec<Value>,
        _: &oxi_core::Options,
    ) -> oxi_core::Result<Vec<Value>> {
        assert!(matches!(inputs.first(), Some(Value::Raster(_))));
        let d = Data::from(json!({"words": [
            {"text": "Scanned", "x": 100, "y": 100, "w": 200, "h": 40},
            {"text": "words", "x": 320, "y": 100, "w": 150, "h": 40}
        ]}));
        Ok(vec![Value::Data(Arc::new(d))])
    }
}

fn ocr_ctx() -> oxi_core::Ctx {
    let mut reg = registry();
    reg.add(FakeOcr);
    oxi_core::Ctx::new(Arc::new(reg))
}

fn blank_page() -> Vec<u8> {
    let mut b = Builder::new();
    b.page_raw(b"0.9 g 0 0 612 792 re f".to_vec());
    b.finish()
}

#[test]
fn ocr_adds_invisible_searchable_text() {
    let c = ocr_ctx();
    let out = run_pdf(&c, "pdf.ocr", blank_page(), json!({"dpi": 72}));
    let t = text(&c, &out);
    assert!(t.contains("Scanned") && t.contains("words"), "{t}");
    assert!(has(&all_stream_text(&out), "3 Tr"));
}

#[test]
fn ocr_without_engine_is_unsupported() {
    let err = run(&ctx(), "pdf.ocr", vec![pdf(blank_page())], json!({})).unwrap_err();
    assert_eq!(err.kind, ErrorKind::Unsupported);
    assert_eq!(err.code, "E-PDF-OCR-UNAVAILABLE");
    assert!(err.hint.as_deref().unwrap_or("").contains("ml"));
}

#[test]
fn ocr_skips_pages_with_text_unless_forced() {
    let (mut c, rep) = ctx_collect();
    c.registry = ocr_ctx().registry;
    run_pdf(
        &c,
        "pdf.ocr",
        three_pages(),
        json!({"dpi": 72, "pages": "1"}),
    );
    assert!(
        warnings(&rep.take())
            .iter()
            .any(|w| w == "W-PDF-OCR-HAS-TEXT")
    );
    let out = run_pdf(
        &c,
        "pdf.ocr",
        three_pages(),
        json!({"dpi": 72, "pages": "1", "force": true}),
    );
    assert!(text(&c, &out).contains("Scanned"));
    assert!(run(&c, "pdf.ocr", vec![pdf(b"bad".to_vec())], json!({})).is_err());
}

// ---------------------------------------------------------------- JPEG to PDF

/// A JPEG marker stream (no entropy data: the edge never decodes an
/// embeddable JPEG): SOI, the given segments, SOF0, SOS, EOI.
fn jpeg_markers(segments: &[(u8, Vec<u8>)], w: u16, h: u16, n: u8) -> Vec<u8> {
    let mut v = vec![0xFF, 0xD8];
    let mut put = |m: u8, body: &[u8]| {
        v.extend_from_slice(&[0xFF, m]);
        v.extend_from_slice(&((body.len() + 2) as u16).to_be_bytes());
        v.extend_from_slice(body);
    };
    for (m, body) in segments {
        put(*m, body);
    }
    let mut sof = vec![8];
    sof.extend_from_slice(&h.to_be_bytes());
    sof.extend_from_slice(&w.to_be_bytes());
    sof.push(n);
    for c in 0..n {
        sof.extend_from_slice(&[c + 1, 0x11, 0]);
    }
    put(0xC0, &sof);
    v.extend_from_slice(&[0xFF, 0xDA, 0, 2, 0xFF, 0xD9]);
    v
}

fn exif_orientation_segment(o: u16) -> Vec<u8> {
    let mut t = b"Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01".to_vec();
    t.extend_from_slice(&o.to_be_bytes());
    t.extend_from_slice(&[0, 0, 0, 0, 0, 0]);
    t
}

fn jpeg_value(bytes: Vec<u8>) -> Value {
    Value::Bytes(oxi_core::Blob::new(bytes, oxi_core::format::JPEG).named("photo.jpg"))
}

fn media_box(doc: &lopdf::Document) -> (f32, f32) {
    let p = *doc.get_pages().get(&1).unwrap();
    let mb = doc
        .get_dictionary(p)
        .unwrap()
        .get(b"MediaBox")
        .unwrap()
        .as_array()
        .unwrap()
        .clone();
    let n = |o: &Object| o.as_float().unwrap_or_else(|_| o.as_i64().unwrap() as f32);
    (n(&mb[2]), n(&mb[3]))
}

fn first_image(doc: &lopdf::Document) -> lopdf::Stream {
    doc.objects
        .values()
        .find_map(|o| match o {
            Object::Stream(s)
                if s.dict.get(b"Subtype").ok() == Some(&Object::Name(b"Image".to_vec())) =>
            {
                Some(s.clone())
            }
            _ => None,
        })
        .unwrap()
}

#[test]
fn jpeg_to_pdf_embeds_the_jpeg_bytes_unchanged() {
    let c = ctx();
    let jpeg = jpeg_markers(&[(0xE1, exif_orientation_segment(1))], 300, 200, 3);
    let out = run(
        &c,
        "pdf.convert.jpeg-pdf",
        vec![jpeg_value(jpeg.clone())],
        json!({}),
    )
    .unwrap();
    let doc = parse(&bytes(out.into_iter().next().unwrap()));
    let img = first_image(&doc);
    assert_eq!(
        img.dict.get(b"Filter").unwrap(),
        &Object::Name(b"DCTDecode".to_vec())
    );
    assert_eq!(img.content, jpeg, "the JPEG is embedded byte for byte");
    assert_eq!(media_box(&doc), (300.0, 200.0));
    let t = c.registry.get("pdf.convert.jpeg-pdf").unwrap();
    assert!(t.signature().is_edge());
    assert!(!t.estimate(None).lossy);
}

#[test]
fn jpeg_to_pdf_turns_the_page_for_exif_orientation_and_keeps_the_profile() {
    let c = ctx();
    let mut icc = vec![0u8; 200];
    icc[16..20].copy_from_slice(b"RGB ");
    icc[36..40].copy_from_slice(b"acsp");
    let mut app2 = b"ICC_PROFILE\0\x01\x01".to_vec();
    app2.extend_from_slice(&icc);
    let jpeg = jpeg_markers(
        &[(0xE1, exif_orientation_segment(6)), (0xE2, app2)],
        300,
        200,
        3,
    );
    let out = run(
        &c,
        "pdf.convert.jpeg-pdf",
        vec![jpeg_value(jpeg)],
        json!({}),
    )
    .unwrap();
    let doc = parse(&bytes(out.into_iter().next().unwrap()));
    // Orientation 6 (turned 90° clockwise) shows the 300 × 200 photo as 200 × 300.
    assert_eq!(media_box(&doc), (200.0, 300.0));
    let img = first_image(&doc);
    let cs = img.dict.get(b"ColorSpace").unwrap().as_array().unwrap();
    assert_eq!(cs[0], Object::Name(b"ICCBased".to_vec()));
    // The image matrix turns the stored 300 × 200 pixels onto the page.
    let pdf_bytes = {
        let jpeg = jpeg_markers(&[(0xE1, exif_orientation_segment(6))], 300, 200, 3);
        bytes(
            run(
                &c,
                "pdf.convert.jpeg-pdf",
                vec![jpeg_value(jpeg)],
                json!({}),
            )
            .unwrap()
            .remove(0),
        )
    };
    let text = String::from_utf8_lossy(&all_stream_text(&pdf_bytes)).into_owned();
    assert!(text.contains("0 -300 200 0 0 300 cm"), "{text}");
}

#[test]
fn jpeg_to_pdf_strips_exif_when_asked_and_uses_the_jfif_resolution() {
    let mut c = ctx();
    c.strip_metadata = true;
    let mut jfif = b"JFIF\0\x01\x02\x01".to_vec();
    jfif.extend_from_slice(&[0, 144, 0, 144, 0, 0]);
    let jpeg = jpeg_markers(
        &[(0xE0, jfif), (0xE1, exif_orientation_segment(1))],
        288,
        144,
        1,
    );
    let out = run(
        &c,
        "pdf.convert.jpeg-pdf",
        vec![jpeg_value(jpeg)],
        json!({}),
    )
    .unwrap();
    let doc = parse(&bytes(out.into_iter().next().unwrap()));
    let img = first_image(&doc);
    assert!(!img.content.windows(4).any(|w| w == b"Exif"));
    assert_eq!(
        img.dict.get(b"ColorSpace").unwrap(),
        &Object::Name(b"DeviceGray".to_vec())
    );
    // 288 px at 144 dpi is two inches, 144 points.
    assert_eq!(media_box(&doc), (144.0, 72.0));
}

#[test]
fn jpeg_to_pdf_refuses_broken_input_with_a_code() {
    let c = ctx();
    for bad in [
        b"not a jpeg".to_vec(),
        vec![0xFF, 0xD8, 0xFF, 0xE0, 0xFF, 0xFF],
        vec![0xFF, 0xD8, 0xFF, 0xD9],
    ] {
        let e = run(&c, "pdf.convert.jpeg-pdf", vec![jpeg_value(bad)], json!({})).unwrap_err();
        assert_eq!(e.code, "E-PDF-JPEG-CORRUPT");
        assert_eq!(e.kind, ErrorKind::Corrupt);
    }
}

#[test]
fn images_to_pdf_keep_an_icc_profile() {
    let c = ctx();
    let mut r = raster(4, 4);
    let mut icc = vec![0u8; 160];
    icc[16..20].copy_from_slice(b"RGB ");
    icc[36..40].copy_from_slice(b"acsp");
    r.icc = Some(icc.into());
    let out = run(
        &c,
        "pdf.encode.raster",
        vec![Value::Raster(Arc::new(r))],
        json!({}),
    )
    .unwrap();
    let doc = parse(&bytes(out.into_iter().next().unwrap()));
    let img = first_image(&doc);
    let cs = img.dict.get(b"ColorSpace").unwrap().as_array().unwrap();
    assert_eq!(cs[0], Object::Name(b"ICCBased".to_vec()));
    // A profile for another colour space is left out rather than misapplied.
    let mut r = raster(4, 4);
    let mut cmyk = vec![0u8; 160];
    cmyk[16..20].copy_from_slice(b"CMYK");
    cmyk[36..40].copy_from_slice(b"acsp");
    r.icc = Some(cmyk.into());
    let out = run(
        &c,
        "pdf.encode.raster",
        vec![Value::Raster(Arc::new(r))],
        json!({}),
    )
    .unwrap();
    let doc = parse(&bytes(out.into_iter().next().unwrap()));
    assert!(matches!(
        first_image(&doc).dict.get(b"ColorSpace").unwrap(),
        Object::Name(_)
    ));
}

// ---------------------------------------------------------------- redact leaks

/// A page whose secret is also held by form fields, their appearances, a
/// comment, hidden text copies, XFA, the structure tree, a bookmark and the
/// document title.
fn leaky_doc() -> Vec<u8> {
    let mut b = Builder::new();
    let page = b.page_raw(
        b"/Span /MC0 BDC BT /F1 12 Tf 72 720 Td (HUNTER2) Tj ET EMC\n\
          BT /F1 12 Tf 72 500 Td (Public heading) Tj ET\n"
            .to_vec(),
    );
    let mut doc = b.finish_doc();
    let text = |s: &str| Object::string_literal(s);
    let rect = |y: i64| -> Vec<Object> { vec![60.into(), y.into(), 300.into(), (y + 30).into()] };
    let props = doc.add_object(dictionary! { "ActualText" => text("HUNTER2"), "MCID" => 0 });
    doc.get_dictionary_mut(page)
        .unwrap()
        .get_mut(b"Resources")
        .unwrap()
        .as_dict_mut()
        .unwrap()
        .set("Properties", dictionary! { "MC0" => props });
    // One value shown by two widgets; only the first is near the secret.
    let ap = doc.add_object(Stream::new(Dictionary::new(), b"(HUNTER2) Tj".to_vec()));
    let parent = doc.new_object_id();
    let widgets: Vec<_> = [700, 300]
        .iter()
        .map(|y| {
            doc.add_object(dictionary! {
                "Type" => "Annot", "Subtype" => "Widget", "Parent" => parent,
                "Rect" => rect(*y), "AP" => dictionary! { "N" => ap },
            })
        })
        .collect();
    let kids: Vec<Object> = widgets.iter().map(|w| (*w).into()).collect();
    doc.objects.insert(
        parent,
        Object::Dictionary(dictionary! {
            "FT" => "Tx", "T" => text("pw"), "V" => text("HUNTER2"),
            "DV" => text("HUNTER2"), "Kids" => kids.clone(),
        }),
    );
    let note = doc.new_object_id();
    let popup = doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Popup", "Parent" => note, "Rect" => rect(100),
    });
    doc.objects.insert(
        note,
        Object::Dictionary(dictionary! {
            "Type" => "Annot", "Subtype" => "Text", "Rect" => rect(710),
            "Contents" => text("the word is HUNTER2"), "Popup" => popup,
        }),
    );
    let mut annots = kids;
    annots.extend([note.into(), popup.into()]);
    doc.get_dictionary_mut(page).unwrap().set("Annots", annots);
    let xfa = doc.add_object(Stream::new(
        Dictionary::new(),
        b"<data><pw>HUNTER2</pw></data>".to_vec(),
    ));
    let form = doc.add_object(dictionary! { "Fields" => vec![parent.into()], "XFA" => xfa });
    let tree = doc.new_object_id();
    let element = doc.add_object(dictionary! {
        "Type" => "StructElem", "S" => "Span", "P" => tree, "Alt" => text("HUNTER2"),
    });
    doc.objects.insert(
        tree,
        Object::Dictionary(dictionary! { "Type" => "StructTreeRoot", "K" => element }),
    );
    let outline = doc.new_object_id();
    let item = doc.add_object(dictionary! {
        "Title" => text("Chapter HUNTER2"), "Parent" => outline, "SE" => element,
    });
    doc.objects.insert(
        outline,
        Object::Dictionary(dictionary! { "First" => item, "Last" => item, "Count" => 1 }),
    );
    let xmp = doc.add_object(Stream::new(
        dictionary! { "Type" => "Metadata", "Subtype" => "XML" },
        b"<x:xmpmeta>HUNTER2</x:xmpmeta>".to_vec(),
    ));
    let info = doc.add_object(dictionary! { "Title" => text("Vault HUNTER2 notes") });
    doc.trailer.set("Info", info);
    let cat = doc.catalog_mut().unwrap();
    cat.set("AcroForm", form);
    cat.set("StructTreeRoot", tree);
    cat.set("MarkInfo", dictionary! { "Marked" => true });
    cat.set("Outlines", outline);
    cat.set("Metadata", xmp);
    common::save(&mut doc)
}

fn assert_clean(out: &[u8]) {
    assert!(!has(out, "HUNTER2"), "raw bytes hold the secret");
    assert!(
        !has(&all_stream_text(out), "HUNTER2"),
        "streams hold the secret"
    );
}

#[test]
fn redact_text_removes_every_copy() {
    let (c, rep) = ctx_collect();
    let out = run_pdf(&c, "pdf.redact", leaky_doc(), json!({"text": "HUNTER2"}));
    assert_clean(&out);
    assert!(has(&out, "Chapter "), "the bookmark stays, minus the word");
    assert!(has(&out, "Vault  notes"));
    assert!(text(&c, &out).contains("Public heading"));
    let seen = warnings(&rep.take());
    for code in ["FIELD", "XFA", "TAGS", "META", "UNSEARCHED"] {
        let code = format!("W-PDF-REDACT-{code}");
        assert!(seen.contains(&code), "{code}: {seen:?}");
    }
    // The widget that matched was covered, the one far from the text too.
    assert!(has(&all_stream_text(&out), "60 300 240 30 re"));
}

#[test]
fn redact_area_removes_a_shared_field_value() {
    // The title and bookmark are not searched by area, so drop them first.
    let c = ctx();
    let mut doc = parse(&leaky_doc());
    doc.trailer.remove(b"Info");
    let cat = doc.catalog_mut().unwrap();
    cat.remove(b"Outlines");
    cat.remove(b"Metadata");
    let out = run_pdf(
        &c,
        "pdf.redact",
        common::save(&mut doc),
        json!({"rect": "50,695,300,50"}),
    );
    assert_clean(&out);
    assert!(!has(&out, "/XFA") && !has(&out, "/StructTreeRoot"));
    // The second widget is outside the box: it stays, without value or picture.
    let back = parse(&out);
    let page = *back.get_pages().get(&1).unwrap();
    let annots = back.get_dictionary(page).unwrap().get(b"Annots").unwrap();
    let left: Vec<_> = annots
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|a| back.get_dictionary(a.as_reference().ok()?).ok())
        .filter(|d| d.get(b"Subtype").and_then(Object::as_name).ok() == Some(b"Widget".as_slice()))
        .collect();
    assert_eq!(left.len(), 1);
    assert!(!left[0].has(b"AP"));
}

#[test]
fn redact_removes_an_image_other_pages_only_list() {
    let mut b = Builder::new();
    let drawn = b.page_raw(b"q 100 0 0 100 72 600 cm /Im1 Do Q".to_vec());
    let other = b.page(&["Second page"]);
    let mut doc = b.finish_doc();
    let image = doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject", "Subtype" => "Image", "Width" => 7, "Height" => 1,
            "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8,
        },
        b"HUNTER2".to_vec(),
    ));
    let shared = doc.add_object(dictionary! { "XObject" => dictionary! { "Im1" => image } });
    for page in [drawn, other] {
        doc.get_dictionary_mut(page)
            .unwrap()
            .set("Resources", shared);
    }
    let out = run_pdf(
        &ctx(),
        "pdf.redact",
        common::save(&mut doc),
        json!({"rect": "70,590,120,120"}),
    );
    assert_clean(&out);
}

#[test]
fn redact_survives_looping_form_trees() {
    let mut b = Builder::new();
    let page = b.page(&["HUNTER2"]);
    let mut doc = b.finish_doc();
    let field = doc.new_object_id();
    doc.objects.insert(
        field,
        Object::Dictionary(dictionary! {
            "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx", "Parent" => field,
            "Kids" => vec![field.into()], "V" => Object::string_literal("HUNTER2"),
            "Rect" => vec![0.into(), 0.into(), 9.into(), 9.into()],
        }),
    );
    doc.get_dictionary_mut(page)
        .unwrap()
        .set("Annots", vec![field.into(), field.into(), Object::Null]);
    let form = doc.add_object(dictionary! { "Fields" => vec![field.into()] });
    doc.catalog_mut().unwrap().set("AcroForm", form);
    let out = run_pdf(
        &ctx(),
        "pdf.redact",
        common::save(&mut doc),
        json!({"text": "HUNTER2"}),
    );
    assert_clean(&out);
}

#[test]
fn redact_searches_stamps_layers_and_scripts() {
    let mut b = Builder::new();
    let font = b.font_id;
    let page = b.page(&["Public heading"]);
    let mut doc = b.finish_doc();
    let text = |s: &str| Object::string_literal(s);
    let form = |doc: &mut lopdf::Document, content: &str| {
        doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject", "Subtype" => "Form",
                "BBox" => vec![0.into(), 0.into(), 200.into(), 30.into()],
                "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
            },
            content.as_bytes().to_vec(),
        ))
    };
    // No string of either stamp holds the word, only what they draw.
    let secret = form(&mut doc, "BT /F1 12 Tf 2 2 Td (HUNTER2) Tj ET");
    let public = form(&mut doc, "BT /F1 12 Tf 2 2 Td (APPROVED) Tj ET");
    let broken = form(&mut doc, ") >> (( BT");
    let stamp = |doc: &mut lopdf::Document, y: i64, ap: Object| {
        let rect: Vec<Object> = vec![60.into(), y.into(), 260.into(), (y + 30).into()];
        Object::from(doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Stamp", "Rect" => rect, "AP" => ap,
        }))
    };
    let annots = vec![
        stamp(&mut doc, 600, dictionary! { "N" => secret }.into()),
        stamp(
            &mut doc,
            500,
            dictionary! { "N" => public, "D" => dictionary! { "On" => secret } }.into(),
        ),
        stamp(&mut doc, 400, dictionary! { "N" => public }.into()),
        stamp(&mut doc, 300, dictionary! { "N" => broken }.into()),
        stamp(&mut doc, 200, dictionary! { "N" => Object::Null }.into()),
    ];
    doc.get_dictionary_mut(page).unwrap().set("Annots", annots);
    let layer = doc.add_object(dictionary! { "Type" => "OCG", "Name" => text("HUNTER2 layer") });
    let script = doc.add_object(dictionary! {
        "S" => "JavaScript", "JS" => text("app.alert('HUNTER' + '2 / s3cr3t-code')"),
    });
    let names = dictionary! {
        "JavaScript" => dictionary! { "Names" => vec![text("init"), script.into()] },
    };
    let cat = doc.catalog_mut().unwrap();
    cat.set(
        "OCProperties",
        dictionary! {
            "OCGs" => vec![layer.into()],
            "D" => dictionary! { "Order" => vec![Object::from(vec![text("HUNTER2 group"), layer.into()])] },
        },
    );
    cat.set("Names", names);
    cat.set("OpenAction", script);
    let (c, rep) = ctx_collect();
    let out = run_pdf(
        &c,
        "pdf.redact",
        common::save(&mut doc),
        json!({"text": "HUNTER2"}),
    );
    assert_clean(&out);
    assert!(!has(&out, "s3cr3t-code") && !has(&all_stream_text(&out), "s3cr3t-code"));
    assert!(has(&all_stream_text(&out), "APPROVED"), "other stamps stay");
    assert!(has(&out, " layer"), "the layer stays, minus the word");
    let doc = parse(&out);
    let page = doc.get_dictionary(doc.get_pages()[&1]).unwrap();
    assert_eq!(page.get(b"Annots").unwrap().as_array().unwrap().len(), 3);
    assert!(has(&all_stream_text(&out), "60 600 200 30 re"));
    assert!(warnings(&rep.take()).contains(&"W-PDF-REDACT-SCRIPTS".to_string()));
}

#[test]
fn protect_limits_get_an_owner_password_nobody_has() {
    let protect = |options| {
        let (c, rep) = ctx_collect();
        let locked = run_pdf(&c, "pdf.protect", three_pages(), options);
        assert!(text(&with_password(Some("u")), &locked).contains("Bravo"));
        let doc = lopdf::Document::load_mem(&locked).unwrap();
        assert!(doc.authenticate_user_password("u").is_ok());
        let random = warnings(&rep.take()).contains(&"W-PDF-OWNER-RANDOM".to_string());
        (random, doc.authenticate_owner_password("u").is_ok())
    };
    // (warned, the open password also lifts the limits)
    for limit in ["no_print", "no_copy", "no_modify"] {
        let got = protect(json!({"user_password": "u", limit: true}));
        assert_eq!(got, (true, false), "{limit}");
    }
    assert_eq!(protect(json!({"user_password": "u"})), (false, true));
    assert_eq!(
        protect(json!({"user_password": "u", "owner_password": "o", "no_print": true})),
        (false, false)
    );
}

#[test]
fn readers_take_a_page_choice() {
    let c = ctx();
    let mut b = Builder::new();
    b.page(&["First page"]);
    b.page(&["Second page"]);
    let two = b.finish();
    let out = run(
        &c,
        "pdf.decode.doc",
        vec![pdf(two.clone())],
        json!({"pages": "2"}),
    )
    .unwrap();
    let Value::Doc(d) = &out[0] else { panic!() };
    assert!(d.plain_text().contains("Second page"));
    assert!(!d.plain_text().contains("First page"));
    for bad in ["3", "0", "x", "1-99999999999999999999"] {
        for id in ["pdf.decode.doc", "pdf.decode.table"] {
            let e = run(&c, id, vec![pdf(two.clone())], json!({"pages": bad})).unwrap_err();
            assert_eq!(e.code, "E-PDF-PAGE-RANGE", "{id} {bad}");
        }
    }
}

#[test]
fn the_planner_edge_renders_the_page_asked_for() {
    let c = ctx();
    let out = run(
        &c,
        "pdf.convert.pdf-raster",
        vec![pdf(three_pages())],
        json!({"dpi": 18, "pages": "3"}),
    )
    .unwrap();
    assert!(matches!(&out[0], Value::Raster(_)));
    for bad in ["4", "0", "one"] {
        let e = run(
            &c,
            "pdf.convert.pdf-raster",
            vec![pdf(three_pages())],
            json!({"pages": bad}),
        )
        .unwrap_err();
        assert_eq!(e.code, "E-PDF-PAGE-RANGE", "{bad}");
    }
}
