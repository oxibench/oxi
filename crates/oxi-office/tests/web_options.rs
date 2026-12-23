//! The choices of the HTML and Markdown writers.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::ir::{Block, Doc, Inline, ParaStyle, Resource, TextStyle};
use oxi_core::{Bytes, Ctx, Registry, Value};
use serde_json::{Value as Json, json};
use std::sync::Arc;

fn ctx() -> Ctx {
    let mut reg = Registry::new();
    oxi_office::register(&mut reg);
    Ctx::new(Arc::new(reg))
}

fn doc() -> Doc {
    Doc {
        blocks: vec![Block::Para {
            style: ParaStyle::default(),
            inlines: vec![
                Inline::Text {
                    text: "Hello </body> <body>\n world".into(),
                    style: TextStyle::default(),
                },
                Inline::Image {
                    resource: 0,
                    alt: "a picture".into(),
                    width: None,
                    height: None,
                },
            ],
        }],
        resources: vec![Resource {
            name: "p.png".into(),
            mime: "image/png".into(),
            data: Bytes::from(b"\x89PNG\r\n\x1a\nxxxx".to_vec()),
        }],
        ..Doc::default()
    }
}

fn write(format: &str, opts: Json) -> oxi_core::Result<String> {
    let ctx = ctx();
    let tool = ctx
        .registry
        .get(&format!("office.encode.{format}"))
        .unwrap();
    let opts = tool.options().resolve(opts.as_object().unwrap())?;
    let out = tool.run(&ctx, vec![Value::from(doc())], &opts)?;
    let blob = out.into_iter().next().unwrap().into_blob()?;
    Ok(String::from_utf8(blob.data.to_vec()).unwrap())
}

#[test]
fn pictures_can_be_left_out() {
    for format in ["html", "markdown"] {
        assert!(write(format, json!({})).unwrap().contains("data:image/png"));
        let bare = write(format, json!({"images": false})).unwrap();
        assert!(!bare.contains("data:image/png"), "{format}: {bare}");
        assert!(bare.contains("Hello"));
    }
}

#[test]
fn a_fragment_is_the_body_alone() {
    let whole = write("html", json!({})).unwrap();
    assert!(whole.contains("<!DOCTYPE") || whole.contains("<!doctype"));
    let part = write("html", json!({"fragment": true})).unwrap();
    assert!(!part.contains("<head") && !part.contains("<style"));
    assert!(part.contains("Hello") && part.contains("world"), "{part}");
    assert!(!part.contains("</body>"), "document text stays escaped");
}

#[test]
fn unknown_and_mistyped_choices_are_refused() {
    assert!(write("html", json!({"fragment": "sometimes"})).is_err());
    assert!(write("markdown", json!({"fragment": true})).is_err());
    assert!(write("html", json!({"nonsense": 1})).is_err());
}

#[test]
fn a_table_that_says_it_has_no_border_gets_no_grid() {
    let ctx = ctx();
    let tool = ctx.registry.get("office.decode.html").unwrap();
    let grid = |html: &str| {
        let opts = tool
            .options()
            .resolve(json!({}).as_object().unwrap())
            .unwrap();
        let blob = oxi_core::Blob::new(html.as_bytes().to_vec(), oxi_core::format::HTML);
        let out = tool.run(&ctx, vec![Value::from(blob)], &opts).unwrap();
        let doc = out.into_iter().next().unwrap().into_doc().unwrap();
        doc.blocks.iter().find_map(|b| match b {
            Block::Table(t) => Some(t.borders.is_none()),
            _ => None,
        })
    };
    let table = "<tr><td>a</td></tr></table>";
    assert_eq!(grid(&format!("<table>{table}")), Some(true));
    assert_eq!(grid(&format!("<table border=\"1\">{table}")), Some(true));
    assert_eq!(grid(&format!("<table border=\"0\">{table}")), Some(false));
    assert_eq!(
        grid(&format!("<table style=\"border: none\">{table}")),
        Some(false)
    );
}
