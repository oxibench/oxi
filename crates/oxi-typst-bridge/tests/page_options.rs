//! The page choices of `office.encode.pdf`.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::ir::{Block, Doc, Inline, ParaStyle, TextStyle};
use oxi_core::{Ctx, Registry, Value};
use serde_json::{Value as Json, json};
use std::sync::Arc;

fn ctx() -> Ctx {
    let mut reg = Registry::new();
    oxi_typst_bridge::register(&mut reg);
    Ctx::new(Arc::new(reg))
}

fn doc() -> Doc {
    let para = |n: usize| Block::Para {
        style: ParaStyle::default(),
        inlines: vec![Inline::Text {
            text: format!("Paragraph number {n} with enough words to take up a line of the page."),
            style: TextStyle::default(),
        }],
    };
    Doc {
        blocks: (0..80).map(para).collect(),
        ..Doc::default()
    }
}

fn pdf(opts: Json) -> oxi_core::Result<lopdf::Document> {
    let ctx = ctx();
    let tool = ctx.registry.get("office.encode.pdf").unwrap();
    let opts = tool.options().resolve(opts.as_object().unwrap())?;
    let out = tool.run(&ctx, vec![Value::from(doc())], &opts)?;
    let blob = out.into_iter().next().unwrap().into_blob()?;
    Ok(lopdf::Document::load_mem(&blob.data).unwrap())
}

fn size(d: &lopdf::Document) -> (f32, f32) {
    let id = *d.get_pages().values().next().unwrap();
    let page = d.get_dictionary(id).unwrap();
    let media = page.get(b"MediaBox").unwrap().as_array().unwrap();
    (media[2].as_float().unwrap(), media[3].as_float().unwrap())
}

#[test]
fn paper_and_orientation_are_followed() {
    let a3 = size(&pdf(json!({"paper": "a3"})).unwrap());
    assert!(
        (a3.0 - 841.89).abs() < 1.0 && (a3.1 - 1190.55).abs() < 1.0,
        "{a3:?}"
    );
    let wide = size(&pdf(json!({"paper": "letter", "orientation": "landscape"})).unwrap());
    assert!(
        (wide.0 - 792.0).abs() < 1.0 && (wide.1 - 612.0).abs() < 1.0,
        "{wide:?}"
    );
    assert_eq!(size(&pdf(json!({})).unwrap()), {
        let d = Doc::default();
        (d.page.width, d.page.height)
    });
}

#[test]
fn text_size_and_margins_change_the_page_count() {
    let pages = |opts| pdf(opts).unwrap().get_pages().len();
    let plain = pages(json!({}));
    assert!(pages(json!({"text_size": 24})) > plain);
    assert!(pages(json!({"text_size": 6, "margins": "none"})) < plain);
}

#[test]
fn page_numbers_are_added() {
    let d = pdf(json!({"page_numbers": true})).unwrap();
    let total = d.get_pages().len();
    assert!(total > 1);
    let text = d.extract_text(&[1]).unwrap();
    assert!(
        text.replace(char::is_whitespace, "")
            .contains(&format!("1/{total}")),
        "{text}"
    );
}

#[test]
fn hostile_choices_are_refused() {
    for bad in [
        json!({"paper": "napkin"}),
        json!({"text_size": 4000000000u32}),
        json!({"text_size": -3}),
        json!({"margins": 7}),
    ] {
        assert!(pdf(bad.clone()).is_err(), "{bad}");
    }
}
