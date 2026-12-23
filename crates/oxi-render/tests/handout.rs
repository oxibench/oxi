//! Choosing slides, several to a sheet and speaker notes in `render.encode.pdf`.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![cfg(not(feature = "external-fonts"))]

use oxi_core::ir::{Page, Pages, Vector};
use oxi_core::{Ctx, Registry, Value};
use serde_json::{Value as Json, json};
use std::sync::Arc;

fn slides(notes: &str) -> Pages {
    Pages {
        pages: (0..7)
            .map(|_| Page {
                content: Vector {
                    width: 960.0,
                    height: 540.0,
                    items: Vec::new(),
                },
                notes: Some(notes.to_string()),
            })
            .collect(),
        ..Pages::default()
    }
}

fn pdf_in(ctx: &Ctx, pages: Pages, opts: Json) -> oxi_core::Result<lopdf::Document> {
    let tool = ctx.registry.get("render.encode.pdf").unwrap();
    let opts = tool.options().resolve(opts.as_object().unwrap())?;
    let out = tool.run(ctx, vec![Value::from(pages)], &opts)?;
    let blob = out.into_iter().next().unwrap().into_blob()?;
    Ok(lopdf::Document::load_mem(&blob.data).unwrap())
}

fn ctx() -> Ctx {
    let mut reg = Registry::new();
    oxi_render::register(&mut reg);
    Ctx::new(Arc::new(reg))
}

fn pdf(opts: Json) -> oxi_core::Result<lopdf::Document> {
    pdf_in(&ctx(), slides("Say hello."), opts)
}

fn count(opts: Json) -> usize {
    pdf(opts).unwrap().get_pages().len()
}

fn size(d: &lopdf::Document) -> (f32, f32) {
    let id = *d.get_pages().values().next().unwrap();
    let page = d.get_dictionary(id).unwrap();
    let media = page.get(b"MediaBox").unwrap().as_array().unwrap();
    (media[2].as_float().unwrap(), media[3].as_float().unwrap())
}

#[test]
fn slides_are_chosen_and_grouped() {
    assert_eq!(count(json!({})), 7);
    assert_eq!(count(json!({"pages": "2-4"})), 3);
    assert_eq!(count(json!({"per_page": "2"})), 4);
    assert_eq!(count(json!({"per_page": "4"})), 2);
    assert_eq!(count(json!({"per_page": "6"})), 2);
    let four = size(&pdf(json!({"per_page": "4"})).unwrap());
    assert!(four.0 > four.1, "four to a page is landscape");
    assert_eq!(size(&pdf(json!({})).unwrap()), (960.0, 540.0));
    let letter = size(&pdf(json!({"paper": "letter"})).unwrap());
    assert!((letter.0 - 792.0).abs() < 1.0 && (letter.1 - 612.0).abs() < 1.0);
}

#[test]
fn notes_print_under_each_slide_and_run_on() {
    let d = pdf(json!({"notes": true, "pages": "1"})).unwrap();
    assert_eq!(d.get_pages().len(), 1);
    assert!(d.extract_text(&[1]).unwrap().contains("hello"));
    let long = "A long line of speaker notes.\n".repeat(120);
    let d = pdf_in(&ctx(), slides(&long), json!({"notes": true, "pages": "1"})).unwrap();
    assert!(d.get_pages().len() > 1);
}

#[test]
fn hostile_choices_are_refused() {
    for bad in [
        json!({"per_page": "3"}),
        json!({"pages": "0"}),
        json!({"pages": "8"}),
        json!({"pages": "1-99999999999999999999"}),
        json!({"paper": "napkin"}),
    ] {
        assert!(pdf(bad.clone()).is_err(), "{bad}");
    }
    let mut limited = ctx();
    limited.limits.max_pages = 3;
    let endless = "note\n".repeat(100_000);
    let e = pdf_in(&limited, slides(&endless), json!({"notes": true})).unwrap_err();
    assert!(e.code.starts_with("E-LIMIT"), "{}", e.code);
}
