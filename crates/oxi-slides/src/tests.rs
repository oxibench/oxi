//! Tests with PPTX and ODP packages built in code.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use super::*;
use crate::zip::ZipWriter;
use oxi_core::format::PNG;
use oxi_core::ir::{
    Color, FontSpec, Pages, Paint, PathSeg, PixelFormat, Raster, Transform, VecItem,
};
use oxi_core::{Event, Limits, Reporter};
use std::sync::{Arc, Mutex};

// ------------------------------------------------------------------ harness

#[derive(Default)]
struct Collect(Mutex<Vec<String>>);
impl Reporter for Collect {
    fn emit(&self, e: Event) {
        if let Event::Warning { code, .. } = e {
            self.0.lock().unwrap().push(code);
        }
    }
}

/// A toy PNG decoder so pictures can be decoded without the image family.
struct ToyPng;
impl Tool for ToyPng {
    fn id(&self) -> &'static str {
        "image.decode.png"
    }
    fn summary(&self) -> &'static str {
        "toy"
    }
    fn signature(&self) -> Signature {
        Signature::decode(PNG, IrKind::Raster)
    }
    fn run(&self, _: &Ctx, _: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        Ok(vec![
            Raster::still(4, 4, PixelFormat::Rgba8, vec![255; 64]).into(),
        ])
    }
}

fn ctx_with(limits: Limits) -> (Ctx, Arc<Collect>) {
    let mut reg = Registry::new();
    register(&mut reg);
    reg.add(ToyPng);
    let mut ctx = Ctx::new(Arc::new(reg));
    ctx.limits = limits;
    let rep = Arc::new(Collect::default());
    ctx.reporter = rep.clone();
    (ctx, rep)
}

fn ctx() -> Ctx {
    ctx_with(Limits::default()).0
}

fn run(ctx: &Ctx, id: &str, inputs: Vec<Value>) -> Result<Vec<Value>> {
    let tool = ctx.registry.get(id).expect("tool registered");
    tool.run(ctx, inputs, &Options::empty())
}

fn pptx_value(bytes: Vec<u8>) -> Value {
    Value::Bytes(Blob::new(bytes, PPTX).named("deck.pptx"))
}

fn odp_value(bytes: Vec<u8>) -> Value {
    Value::Bytes(Blob::new(bytes, ODP).named("deck.odp"))
}

fn decode_pptx(bytes: Vec<u8>) -> Pages {
    let out = run(&ctx(), "slides.decode.pptx", vec![pptx_value(bytes)]).unwrap();
    out[0].as_pages().unwrap().clone()
}

fn text_of(v: &Value) -> String {
    String::from_utf8(v.as_blob().unwrap().data.to_vec()).unwrap()
}

/// Every drawing item with its accumulated transform.
fn flatten(items: &[VecItem], parent: Transform, out: &mut Vec<(VecItem, Transform)>) {
    for it in items {
        match it {
            VecItem::Group {
                items, transform, ..
            } => flatten(items, parent.then(*transform), out),
            VecItem::Path { transform, .. }
            | VecItem::Text { transform, .. }
            | VecItem::Image { transform, .. } => out.push((it.clone(), parent.then(*transform))),
        }
    }
}

fn all_items(pages: &Pages, page: usize) -> Vec<(VecItem, Transform)> {
    let mut out = Vec::new();
    flatten(
        &pages.pages[page].content.items,
        Transform::IDENTITY,
        &mut out,
    );
    out
}

/// Texts with their baseline start in page coordinates.
fn texts(pages: &Pages, page: usize) -> Vec<(String, f32, f32, FontSpec)> {
    all_items(pages, page)
        .into_iter()
        .filter_map(|(it, t)| match it {
            VecItem::Text {
                text, x, y, font, ..
            } => {
                let (gx, gy) = geom::apply(&t, x, y);
                Some((text, gx, gy, font))
            }
            _ => None,
        })
        .collect()
}

fn find_text(pages: &Pages, page: usize, needle: &str) -> (String, f32, f32, FontSpec) {
    texts(pages, page)
        .into_iter()
        .find(|t| t.0.contains(needle))
        .unwrap_or_else(|| panic!("text `{needle}` not found in {:?}", texts(pages, page)))
}

fn bbox(segs: &[PathSeg], t: &Transform) -> (f32, f32, f32, f32) {
    let mut b = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
    let mut add = |x: f32, y: f32| {
        let (x, y) = geom::apply(t, x, y);
        b = (b.0.min(x), b.1.min(y), b.2.max(x), b.3.max(y));
    };
    for s in segs {
        match *s {
            PathSeg::MoveTo(x, y) | PathSeg::LineTo(x, y) => add(x, y),
            PathSeg::QuadTo(a, b2, x, y) => {
                add(a, b2);
                add(x, y)
            }
            PathSeg::CubicTo(a, b2, c, d, x, y) => {
                add(a, b2);
                add(c, d);
                add(x, y)
            }
            PathSeg::Close => {}
        }
    }
    b
}

fn solid_fills(pages: &Pages, page: usize) -> Vec<(Color, (f32, f32, f32, f32))> {
    all_items(pages, page)
        .into_iter()
        .filter_map(|(it, t)| match it {
            VecItem::Path {
                segs,
                fill: Some(Paint::Solid(c)),
                ..
            } => Some((c, bbox(&segs, &t))),
            _ => None,
        })
        .collect()
}

fn close(a: f32, b: f32) -> bool {
    (a - b).abs() < 0.05
}

fn rgb8(c: Color) -> (u8, u8, u8) {
    let f = |v: f32| (v * 255.0).round() as u8;
    (f(c.r), f(c.g), f(c.b))
}

// ------------------------------------------------------------------ PPTX fixtures

const NS: &str = r#"xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main""#;
const RT: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const CT_SLIDE: &str = "application/vnd.openxmlformats-officedocument.presentationml.slide+xml";

fn rels(list: &[(&str, &str, &str)]) -> String {
    let mut s = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#,
    );
    for (id, typ, target) in list {
        let (typ, mode) = match typ.strip_prefix("ext:") {
            Some(t) => (t, r#" TargetMode="External""#),
            None => (*typ, ""),
        };
        let full = if typ.starts_with("http") {
            typ.to_string()
        } else {
            format!("{RT}{typ}")
        };
        s.push_str(&format!(
            r#"<Relationship Id="{id}" Type="{full}" Target="{target}"{mode}/>"#
        ));
    }
    s.push_str("</Relationships>");
    s
}

fn tree(inner: &str) -> String {
    format!(
        r#"<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>{inner}</p:spTree></p:cSld>"#
    )
}

/// A text shape.
fn sp(id: u32, ph: &str, xfrm: Option<(i64, i64, i64, i64)>, sppr: &str, paras: &[&str]) -> String {
    let xf = xfrm.map_or(String::new(), |(x, y, w, h)| {
        format!(r#"<a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm>"#)
    });
    let body = if paras.is_empty() {
        String::new()
    } else {
        let ps: String = paras
            .iter()
            .map(|p| {
                if p.starts_with("<a:p") {
                    p.to_string()
                } else {
                    format!("<a:p><a:r><a:rPr lang=\"en-US\"/><a:t>{p}</a:t></a:r></a:p>")
                }
            })
            .collect();
        format!("<p:txBody><a:bodyPr/><a:lstStyle/>{ps}</p:txBody>")
    };
    format!(
        r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="Shape {id}"/><p:cNvSpPr/><p:nvPr>{ph}</p:nvPr></p:nvSpPr><p:spPr>{xf}{sppr}</p:spPr>{body}</p:sp>"#
    )
}

struct Fx {
    size: (u64, u64),
    slides: Vec<String>,
    notes: Vec<Option<String>>,
    layout: String,
    master: String,
    accent1: String,
    slide_rels: Vec<Vec<(String, String, String)>>,
    parts: Vec<(String, Vec<u8>)>,
    title: String,
}

impl Fx {
    fn new(slides: Vec<String>) -> Self {
        let n = slides.len();
        Self {
            size: (9_144_000, 5_143_500),
            slides,
            notes: vec![None; n],
            layout: sp(
                2,
                r#"<p:ph type="title"/>"#,
                Some((457_200, 274_638, 8_229_600, 1_143_000)),
                "",
                &[],
            ) + &sp(
                3,
                r#"<p:ph idx="1"/>"#,
                Some((457_200, 1_600_200, 8_229_600, 3_000_000)),
                "",
                &[],
            ),
            master: sp(
                2,
                r#"<p:ph type="title"/>"#,
                Some((1, 1, 100, 100)),
                "",
                &[],
            ) + &sp(
                3,
                r#"<p:ph type="body" idx="1"/>"#,
                Some((1, 1, 100, 100)),
                "",
                &[],
            ),
            accent1: "4472C4".into(),
            slide_rels: vec![Vec::new(); n],
            parts: Vec::new(),
            title: "Fixture Deck".into(),
        }
    }

    fn theme(&self) -> String {
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?><a:theme {NS} name="T"><a:themeElements><a:clrScheme name="T"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="{}"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="T"><a:majorFont><a:latin typeface="Calibri Light"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme><a:fmtScheme name="T"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst/><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>"#,
            self.accent1
        )
    }

    fn build(&self) -> Vec<u8> {
        let mut w = ZipWriter::new();
        let n = self.slides.len();
        let mut ct = String::from(
            r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>"#,
        );
        for i in 1..=n {
            ct.push_str(&format!(
                r#"<Override PartName="/ppt/slides/slide{i}.xml" ContentType="{CT_SLIDE}"/><Override PartName="/ppt/notesSlides/notesSlide{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>"#
            ));
        }
        ct.push_str("</Types>");
        w.add("[Content_Types].xml", ct.as_bytes(), true).unwrap();
        w.add(
            "_rels/.rels",
            rels(&[
                ("rId1", "officeDocument", "ppt/presentation.xml"),
                (
                    "rId2",
                    "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
                    "docProps/core.xml",
                ),
            ])
            .as_bytes(),
            true,
        )
        .unwrap();
        w.add(
            "docProps/core.xml",
            format!(r#"<?xml version="1.0"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{}</dc:title><dc:creator>Test Author</dc:creator></cp:coreProperties>"#, self.title).as_bytes(),
            true,
        )
        .unwrap();
        let ids: String = (1..=n)
            .map(|i| format!(r#"<p:sldId id="{}" r:id="rId{}"/>"#, 255 + i, 10 + i))
            .collect();
        w.add(
            "ppt/presentation.xml",
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?><p:presentation {NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>{ids}</p:sldIdLst><p:sldSz cx="{}" cy="{}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:defaultTextStyle></p:presentation>"#,
                self.size.0, self.size.1
            )
            .as_bytes(),
            true,
        )
        .unwrap();
        let mut prels: Vec<(String, String, String)> = vec![
            (
                "rId1".into(),
                "slideMaster".into(),
                "slideMasters/slideMaster1.xml".into(),
            ),
            ("rId2".into(), "theme".into(), "theme/theme1.xml".into()),
        ];
        for i in 1..=n {
            prels.push((
                format!("rId{}", 10 + i),
                "slide".into(),
                format!("slides/slide{i}.xml"),
            ));
        }
        let pr: Vec<(&str, &str, &str)> = prels
            .iter()
            .map(|(a, b, c)| (a.as_str(), b.as_str(), c.as_str()))
            .collect();
        w.add(
            "ppt/_rels/presentation.xml.rels",
            rels(&pr).as_bytes(),
            true,
        )
        .unwrap();
        w.add(
            "ppt/slideMasters/slideMaster1.xml",
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?><p:sldMaster {NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>{}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="4400"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr marL="228600" indent="-228600"><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr sz="2800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr><a:lvl2pPr marL="685800" indent="-228600"><a:buFont typeface="Arial"/><a:buChar char="–"/><a:defRPr sz="2400"/></a:lvl2pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>"#,
                self.master
            )
            .as_bytes(),
            true,
        )
        .unwrap();
        w.add(
            "ppt/slideMasters/_rels/slideMaster1.xml.rels",
            rels(&[
                ("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"),
                ("rId2", "theme", "../theme/theme1.xml"),
            ])
            .as_bytes(),
            true,
        )
        .unwrap();
        w.add(
            "ppt/slideLayouts/slideLayout1.xml",
            format!(r#"<?xml version="1.0" encoding="UTF-8"?><p:sldLayout {NS} type="titleAndObj">{}</p:sldLayout>"#, tree(&self.layout)).as_bytes(),
            true,
        )
        .unwrap();
        w.add(
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
            rels(&[("rId1", "slideMaster", "../slideMasters/slideMaster1.xml")]).as_bytes(),
            true,
        )
        .unwrap();
        w.add("ppt/theme/theme1.xml", self.theme().as_bytes(), true)
            .unwrap();
        for (i, s) in self.slides.iter().enumerate() {
            let k = i + 1;
            w.add(
                &format!("ppt/slides/slide{k}.xml"),
                format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?><p:sld {NS}>{}</p:sld>"#,
                    tree(s)
                )
                .as_bytes(),
                true,
            )
            .unwrap();
            let mut r: Vec<(String, String, String)> = vec![(
                "rId1".into(),
                "slideLayout".into(),
                "../slideLayouts/slideLayout1.xml".into(),
            )];
            if let Some(note) = &self.notes[i] {
                r.push((
                    "rId2".into(),
                    "notesSlide".into(),
                    format!("../notesSlides/notesSlide{k}.xml"),
                ));
                let notes = format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?><p:notes {NS}>{}</p:notes>"#,
                    tree(
                        &(sp(2, r#"<p:ph type="sldImg"/>"#, None, "", &[])
                            + &sp(
                                3,
                                r#"<p:ph type="body" idx="1"/>"#,
                                None,
                                "",
                                &[note.as_str()]
                            ))
                    )
                );
                w.add(
                    &format!("ppt/notesSlides/notesSlide{k}.xml"),
                    notes.as_bytes(),
                    true,
                )
                .unwrap();
                w.add(
                    &format!("ppt/notesSlides/_rels/notesSlide{k}.xml.rels"),
                    rels(&[("rId1", "slide", &format!("../slides/slide{k}.xml"))]).as_bytes(),
                    true,
                )
                .unwrap();
            }
            r.extend(self.slide_rels[i].iter().cloned());
            let rr: Vec<(&str, &str, &str)> = r
                .iter()
                .map(|(a, b, c)| (a.as_str(), b.as_str(), c.as_str()))
                .collect();
            w.add(
                &format!("ppt/slides/_rels/slide{k}.xml.rels"),
                rels(&rr).as_bytes(),
                true,
            )
            .unwrap();
        }
        for (name, data) in &self.parts {
            w.add(name, data, true).unwrap();
        }
        w.finish().unwrap()
    }
}

fn simple_deck(n: usize) -> Fx {
    let slides = (1..=n)
        .map(|i| {
            sp(
                2,
                r#"<p:ph type="title"/>"#,
                None,
                "",
                &[&format!("Slide {i} title")],
            )
        })
        .collect();
    Fx::new(slides)
}

// ------------------------------------------------------------------ decode.pptx

#[test]
fn slide_size_and_count() {
    let pages = decode_pptx(simple_deck(3).build());
    assert_eq!(pages.pages.len(), 3);
    for p in &pages.pages {
        assert!(close(p.content.width, 720.0) && close(p.content.height, 405.0));
    }
    assert_eq!(pages.meta.author.as_deref(), Some("Test Author"));
    assert_eq!(pages.meta.title.as_deref(), Some("Fixture Deck"));
}

#[test]
fn placeholder_inherits_geometry_and_styles() {
    let slide = sp(2, r#"<p:ph type="title"/>"#, None, "", &["Hello"])
        + &sp(3, r#"<p:ph idx="1"/>"#, None, "", &["Point one"]);
    let pages = decode_pptx(Fx::new(vec![slide]).build());
    let (_, x, y, font) = find_text(&pages, 0, "Hello");
    // Layout title box: x 36..684 pt, y 21.6..111.6 pt.
    assert!((36.0..684.0).contains(&x), "x = {x}");
    assert!(y > 21.6 && y < 111.6, "y = {y}");
    assert!(
        close(font.size, 44.0),
        "title size from the master: {}",
        font.size
    );
    assert_eq!(font.family, "Calibri Light");
    let (_, bx, by, bfont) = find_text(&pages, 0, "Point one");
    assert!(by > 126.0 && by < 362.0, "body y = {by}");
    assert!(close(bfont.size, 28.0));
    // Hanging bullet from the master's body style sits left of the text.
    let (_, bulx, _, _) = find_text(&pages, 0, "•");
    assert!(bulx < bx);
}

/// Title and body placeholders with no `a:xfrm` on the slide, the layout or the master.
#[test]
fn placeholder_without_xfrm_keeps_title_and_body() {
    let slide = sp(2, r#"<p:ph type="title"/>"#, None, "", &["Bare Title"])
        + &sp(
            3,
            r#"<p:ph type="body" idx="1"/>"#,
            None,
            "",
            &["Bare Body"],
        );
    let bare = sp(2, r#"<p:ph type="title"/>"#, None, "", &[])
        + &sp(3, r#"<p:ph type="body" idx="1"/>"#, None, "", &[]);
    let mut fx = Fx::new(vec![slide]);
    fx.layout = bare.clone();
    fx.master = bare;
    let bytes = fx.build();
    let pages = decode_pptx(bytes.clone());
    find_text(&pages, 0, "Bare Title");
    find_text(&pages, 0, "Bare Body");
    let out = run(&ctx(), "slides.extract-text", vec![pptx_value(bytes)]).unwrap();
    let t = text_of(&out[0]);
    assert!(t.contains("Bare Title"), "{t}");
    assert!(t.contains("Bare Body"), "{t}");
}

#[test]
fn strip_drops_author_and_keeps_slide_text() {
    let slide = sp(2, r#"<p:ph type="title"/>"#, None, "", &["Keep Title"]);
    let bytes = Fx::new(vec![slide]).build();
    let out = run(&ctx(), "slides.strip", vec![pptx_value(bytes)])
        .unwrap()
        .remove(0);
    let data = out.as_blob().unwrap().data.to_vec();
    let pages = decode_pptx(data);
    assert!(pages.meta.author.is_none());
    assert!(pages.meta.title.is_none());
    find_text(&pages, 0, "Keep Title");
}

#[test]
fn strip_rejects_garbage() {
    let err = run(
        &ctx(),
        "slides.strip",
        vec![pptx_value(b"not a pptx".to_vec())],
    )
    .unwrap_err();
    assert!(err.code.starts_with("E-SLIDES-"), "{}", err.code);
}

#[test]
fn theme_color_with_lum_mod() {
    let fill = r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:schemeClr val="accent1"><a:lumMod val="75000"/></a:schemeClr></a:solidFill>"#;
    let slide = sp(4, "", Some((0, 0, 1_270_000, 1_270_000)), fill, &[]);
    let pages = decode_pptx(Fx::new(vec![slide]).build());
    let fills = solid_fills(&pages, 0);
    let (c, b) = fills
        .iter()
        .find(|(_, b)| close(b.2 - b.0, 100.0) && close(b.0, 0.0))
        .expect("shape fill");
    let (r, g, bl) = rgb8(*c);
    assert!(
        r.abs_diff(0x2F) <= 1 && g.abs_diff(0x55) <= 1 && bl.abs_diff(0x97) <= 1,
        "{r:x} {g:x} {bl:x} {b:?}"
    );
    // The background comes from the master's bgRef through bg1 -> lt1 (white).
    assert!(
        fills
            .iter()
            .any(|(c, b)| *c == Color::WHITE && close(b.2, 720.0))
    );
}

#[test]
fn rotated_shape_in_group_lands_right() {
    let child = r#"<p:sp><p:nvSpPr><p:cNvPr id="5" name="R"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm rot="5400000"><a:off x="100000" y="300000"/><a:ext cx="800000" cy="400000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr></p:sp>"#;
    let group = format!(
        r#"<p:grpSp><p:nvGrpSpPr><p:cNvPr id="4" name="G"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="1000000" y="1000000"/><a:ext cx="2000000" cy="2000000"/><a:chOff x="0" y="0"/><a:chExt cx="1000000" cy="1000000"/></a:xfrm></p:grpSpPr>{child}</p:grpSp>"#
    );
    let pages = decode_pptx(Fx::new(vec![group]).build());
    let (_, b) = solid_fills(&pages, 0)
        .into_iter()
        .find(|(c, _)| rgb8(*c) == (255, 0, 0))
        .expect("red rect");
    // Child footprint after a 90 degree turn: x 300000..700000, y 100000..900000 EMU,
    // then scaled by 2 and offset by 1000000 EMU.
    let e = |v: f32| v / 12_700.0;
    assert!(
        close(b.0, e(1_600_000.0)) && close(b.2, e(2_400_000.0)),
        "{b:?}"
    );
    assert!(
        close(b.1, e(1_200_000.0)) && close(b.3, e(2_800_000.0)),
        "{b:?}"
    );
}

#[test]
fn wrapped_text_stays_inside_its_box() {
    let long =
        "The quick brown fox jumps over the lazy dog while seven wizards quietly judge boxing";
    let slide = sp(
        2,
        "",
        Some((914_400, 914_400, 2_540_000, 3_000_000)),
        r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>"#,
        &[&format!(
            r#"<a:p><a:r><a:rPr sz="1800"/><a:t>{long}</a:t></a:r></a:p>"#
        )],
    );
    let pages = decode_pptx(Fx::new(vec![slide]).build());
    let ts = texts(&pages, 0);
    let (left, right) = (72.0 + 7.2, 72.0 + 200.0 - 7.2);
    let mut baselines = std::collections::BTreeSet::new();
    for (t, x, y, font) in &ts {
        assert!(*x >= left - 0.01, "{t} starts at {x}");
        let w = oxi_render::text::measure(t, font);
        assert!(x + w <= right + 0.01, "`{t}` ends at {}", x + w);
        baselines.insert((*y * 10.0) as i64);
    }
    assert!(baselines.len() > 2, "text was wrapped onto several lines");
    let joined: Vec<&str> = ts.iter().map(|t| t.0.as_str()).collect();
    assert_eq!(joined.join(" "), long);
}

#[test]
fn shrink_autofit_uses_stored_font_scale() {
    let slide = r#"<p:sp><p:nvSpPr><p:cNvPr id="2" name="T"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2540000" cy="635000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr><a:normAutofit fontScale="50000"/></a:bodyPr><a:p><a:r><a:rPr sz="4000"/><a:t>Shrunk</a:t></a:r></a:p></p:txBody></p:sp>"#.to_string();
    let pages = decode_pptx(Fx::new(vec![slide]).build());
    let (_, _, _, font) = find_text(&pages, 0, "Shrunk");
    assert!(close(font.size, 20.0), "{}", font.size);
}

const TABLE: &str = r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="7" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="1270000" y="1270000"/><a:ext cx="2540000" cy="762000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid><a:gridCol w="1270000"/><a:gridCol w="1270000"/></a:tblGrid><a:tr h="381000"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>A1</a:t></a:r></a:p></a:txBody><a:tcPr><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></a:tcPr></a:tc><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>B1</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc></a:tr><a:tr h="381000"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>A2</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>B2</a:t></a:r></a:p></a:txBody><a:tcPr><a:lnB w="12700"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:lnB></a:tcPr></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>"#;

#[test]
fn table_cells_are_laid_out_on_the_grid() {
    let pages = decode_pptx(Fx::new(vec![TABLE.to_string()]).build());
    let a1 = find_text(&pages, 0, "A1");
    let b1 = find_text(&pages, 0, "B1");
    let a2 = find_text(&pages, 0, "A2");
    let b2 = find_text(&pages, 0, "B2");
    assert!(a1.1 >= 100.0 && a1.1 < 200.0, "A1 x {}", a1.1);
    assert!(b1.1 >= 200.0 && b1.1 < 300.0, "B1 x {}", b1.1);
    assert!(a2.2 > a1.2 + 25.0 && close(a2.2 - a1.2, b2.2 - b1.2));
    let green = solid_fills(&pages, 0)
        .into_iter()
        .find(|(c, _)| rgb8(*c) == (0, 255, 0))
        .expect("cell fill");
    assert!(close(green.1.0, 100.0) && close(green.1.2, 200.0));
    let out = run(
        &ctx(),
        "slides.extract-text",
        vec![pptx_value(Fx::new(vec![TABLE.into()]).build())],
    )
    .unwrap();
    assert!(text_of(&out[0]).contains("A1\tB1"));
}

#[test]
fn notes_are_attached_to_pages() {
    let mut fx = simple_deck(2);
    fx.notes[1] = Some("Remember the demo".into());
    let bytes = fx.build();
    let pages = decode_pptx(bytes.clone());
    assert_eq!(pages.pages[0].notes, None);
    assert_eq!(pages.pages[1].notes.as_deref(), Some("Remember the demo"));
    let out = run(&ctx(), "slides.extract-notes", vec![pptx_value(bytes)]).unwrap();
    let text = text_of(&out[0]);
    assert!(
        text.contains("--- Slide 2 ---\nRemember the demo"),
        "{text}"
    );
    assert!(!text.contains("Slide 1"));
}

#[test]
fn picture_crop_and_placeholder_fallbacks() {
    let pic = r#"<p:pic><p:nvPicPr><p:cNvPr id="3" name="P"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId5"/><a:srcRect l="25000"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>"#;
    let chart = r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="8" name="C"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="2540000" y="0"/><a:ext cx="1270000" cy="1270000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId9"/></a:graphicData></a:graphic></p:graphicFrame>"#;
    let mut fx = Fx::new(vec![format!("{pic}{chart}")]);
    fx.slide_rels[0].push(("rId5".into(), "image".into(), "../media/image1.png".into()));
    fx.parts
        .push(("ppt/media/image1.png".into(), b"\x89PNG fake".to_vec()));
    let (c, rep) = ctx_with(Limits::default());
    let out = run(&c, "slides.decode.pptx", vec![pptx_value(fx.build())]).unwrap();
    let pages = out[0].as_pages().unwrap();
    let mut items = Vec::new();
    flatten(
        &pages.pages[0].content.items,
        Transform::IDENTITY,
        &mut items,
    );
    let (img, _) = items
        .iter()
        .find(|(i, _)| matches!(i, VecItem::Image { .. }))
        .expect("image");
    let VecItem::Image { x, w, .. } = img else {
        unreachable!()
    };
    // 25% cropped from the left: the full image is 100 / 0.75 wide and starts left of the box.
    assert!(
        close(*w, 100.0 / 0.75) && close(*x, -0.25 * 100.0 / 0.75),
        "{x} {w}"
    );
    let clipped = pages.pages[0].content.items.iter().any(|i| {
        matches!(i, VecItem::Group { clip: Some((_, _, cw, ch)), .. } if close(*cw, 100.0) && close(*ch, 100.0))
    });
    assert!(clipped);
    assert!(texts(pages, 0).iter().any(|t| t.0 == "Chart"));
    assert!(rep.0.lock().unwrap().iter().any(|c| c == "W-SLIDES-CHART"));
}

#[test]
fn unsupported_preset_draws_bounding_box_and_warns_once() {
    let cloud = |id| {
        sp(
            id,
            "",
            Some((0, 0, 1_270_000, 635_000)),
            r#"<a:prstGeom prst="cloud"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill>"#,
            &[],
        )
    };
    let (c, rep) = ctx_with(Limits::default());
    let out = run(
        &c,
        "slides.decode.pptx",
        vec![pptx_value(Fx::new(vec![cloud(2) + &cloud(3)]).build())],
    )
    .unwrap();
    let pages = out[0].as_pages().unwrap();
    let blue: Vec<_> = solid_fills(pages, 0)
        .into_iter()
        .filter(|(c, _)| rgb8(*c) == (0, 0, 255))
        .collect();
    assert_eq!(blue.len(), 2);
    assert!(close(blue[0].1.2, 100.0) && close(blue[0].1.3, 50.0));
    let warns = rep.0.lock().unwrap();
    assert_eq!(
        warns.iter().filter(|c| *c == "W-SLIDES-GEOMETRY").count(),
        1
    );
}

// ------------------------------------------------------------------ hostile PPTX

fn decode_err(c: &Ctx, bytes: Vec<u8>) -> OxiError {
    run(c, "slides.decode.pptx", vec![pptx_value(bytes)]).unwrap_err()
}

#[test]
fn not_a_zip_is_an_error() {
    let e = decode_err(&ctx(), b"this is certainly not a zip file at all".to_vec());
    assert_eq!(e.code, "E-SLIDES-NOT-ZIP");
    let e = decode_err(&ctx(), Vec::new());
    assert_eq!(e.code, "E-SLIDES-NOT-ZIP");
}

#[test]
fn missing_presentation_is_an_error() {
    let mut w = ZipWriter::new();
    w.add("[Content_Types].xml", b"<Types/>", false).unwrap();
    let e = decode_err(&ctx(), w.finish().unwrap());
    assert_eq!(e.code, "E-SLIDES-NO-PRESENTATION");
}

#[test]
fn relationship_traversal_is_rejected() {
    let mut fx = simple_deck(1);
    fx.slide_rels[0].push(("rId7".into(), "image".into(), "../../../etc/passwd".into()));
    let e = decode_err(&ctx(), fx.build());
    assert_eq!(e.code, "E-SLIDES-PATH-TRAVERSAL");
    assert_eq!(e.kind, oxi_core::ErrorKind::Corrupt);
}

#[test]
fn entry_name_traversal_is_rejected() {
    let mut fx = simple_deck(1);
    fx.parts.push(("../../evil.xml".into(), b"x".to_vec()));
    assert_eq!(
        decode_err(&ctx(), fx.build()).code,
        "E-SLIDES-PATH-TRAVERSAL"
    );
}

#[test]
fn deeply_nested_xml_is_rejected() {
    let deep = "<p:grpSp>".repeat(10_000) + &"</p:grpSp>".repeat(10_000);
    let e = decode_err(&ctx(), Fx::new(vec![deep]).build());
    assert_eq!(e.code, "E-LIMIT-DEPTH");
}

#[test]
fn dtd_and_entities_are_refused() {
    let mut fx = simple_deck(1);
    fx.parts
        .push(("ppt/slides/slide1.xml.bak".into(), Vec::new()));
    let bytes = fx.build();
    // Replace the slide with one declaring an external entity.
    let mut w = ZipWriter::new();
    let z = crate::zip::Zip::open(Bytes::from(bytes), &Limits::default()).unwrap();
    for e in z.entries() {
        let data = if e.name == "ppt/slides/slide1.xml" {
            format!(r#"<?xml version="1.0"?><!DOCTYPE p:sld [<!ENTITY x SYSTEM "file:///etc/passwd">]><p:sld {NS}>&x;</p:sld>"#).into_bytes()
        } else {
            z.read(&e.name).unwrap().unwrap()
        };
        w.add(&e.name, &data, true).unwrap();
    }
    let e = decode_err(&ctx(), w.finish().unwrap());
    assert_eq!(e.code, "E-SLIDES-XML-DTD");
}

#[test]
fn zip_bomb_entry_is_rejected() {
    let fx = simple_deck(1);
    let z = crate::zip::Zip::open(Bytes::from(fx.build()), &Limits::default()).unwrap();
    let mut w = ZipWriter::new();
    for e in z.entries() {
        let mut data = z.read(&e.name).unwrap().unwrap();
        if e.name == "ppt/slides/slide1.xml" {
            data.extend(std::iter::repeat_n(b' ', 8 << 20));
        }
        w.add(&e.name, &data, true).unwrap();
    }
    let e = decode_err(&ctx(), w.finish().unwrap());
    assert_eq!(e.code, "E-LIMIT-RATIO");
}

#[test]
fn too_many_slides_hit_the_page_limit() {
    let ids: String = (0..100_000u32)
        .map(|i| format!(r#"<p:sldId id="{}" r:id="rId{}"/>"#, 256 + i, i + 10))
        .collect();
    let mut w = ZipWriter::new();
    w.add(
        "_rels/.rels",
        rels(&[("rId1", "officeDocument", "ppt/presentation.xml")]).as_bytes(),
        true,
    )
    .unwrap();
    w.add(
        "ppt/presentation.xml",
        format!(r#"<p:presentation {NS}><p:sldIdLst>{ids}</p:sldIdLst></p:presentation>"#)
            .as_bytes(),
        true,
    )
    .unwrap();
    let (c, _) = ctx_with(Limits {
        max_pages: 50,
        ..Limits::default()
    });
    let e = decode_err(&c, w.finish().unwrap());
    assert_eq!(e.code, "E-LIMIT-PAGES");
}

#[test]
fn entry_count_limit_applies() {
    let (c, _) = ctx_with(Limits {
        max_entries: 3,
        ..Limits::default()
    });
    assert_eq!(
        decode_err(&c, simple_deck(2).build()).code,
        "E-LIMIT-ENTRIES"
    );
}

#[test]
fn encrypted_and_legacy_files_are_recognised() {
    let mut cfb = vec![0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
    cfb.extend(vec![0u8; 600]);
    assert_eq!(decode_err(&ctx(), cfb.clone()).code, "E-SLIDES-LEGACY");
    cfb.extend("EncryptedPackage".encode_utf16().flat_map(u16::to_le_bytes));
    let e = decode_err(&ctx(), cfb);
    assert_eq!(e.code, "E-SLIDES-ENCRYPTED");
    assert_eq!(e.kind, oxi_core::ErrorKind::Password);
}

#[test]
fn truncated_package_does_not_panic() {
    let bytes = simple_deck(2).build();
    for cut in [10, bytes.len() / 3, bytes.len() / 2, bytes.len() - 30] {
        let _ = run(
            &ctx(),
            "slides.decode.pptx",
            vec![pptx_value(bytes[..cut].to_vec())],
        );
    }
    let mut flipped = bytes.clone();
    for i in (100..flipped.len()).step_by(97) {
        flipped[i] ^= 0x5A;
    }
    let _ = run(&ctx(), "slides.decode.pptx", vec![pptx_value(flipped)]);
}

// ------------------------------------------------------------------ text tools

fn rich_deck() -> Fx {
    let s1 = sp(
        2,
        r#"<p:ph type="title"/>"#,
        None,
        "",
        &["Quarterly review"],
    ) + &sp(
        3,
        r#"<p:ph idx="1"/>"#,
        None,
        "",
        &[
            "<a:p><a:r><a:t>Revenue grew</a:t></a:r></a:p>",
            r#"<a:p><a:pPr lvl="1"/><a:r><a:t>Mostly in Europe</a:t></a:r></a:p>"#,
            "<a:p><a:r><a:t>Costs fell</a:t></a:r></a:p>",
        ],
    );
    let s2 = sp(2, r#"<p:ph type="title"/>"#, None, "", &["Next steps"])
        + &sp(3, r#"<p:ph idx="1"/>"#, None, "", &["Hire two engineers"]);
    let mut fx = Fx::new(vec![s1, s2]);
    fx.notes[0] = Some("Mention the forecast".into());
    fx
}

#[test]
fn extract_text_slide_by_slide() {
    let out = run(
        &ctx(),
        "slides.extract-text",
        vec![pptx_value(rich_deck().build())],
    )
    .unwrap();
    let t = text_of(&out[0]);
    assert!(
        t.starts_with(
            "--- Slide 1 ---\nQuarterly review\nRevenue grew\n  Mostly in Europe\nCosts fell\n"
        ),
        "{t}"
    );
    assert!(t.contains("--- Slide 2 ---\nNext steps\nHire two engineers\n"));
    assert_eq!(out[0].as_blob().unwrap().format, Some(TXT));
}

#[test]
fn extract_text_rejects_other_formats() {
    let v = Value::Bytes(Blob::new(b"%PDF-1.7".to_vec(), oxi_core::format::PDF));
    assert_eq!(
        run(&ctx(), "slides.extract-text", vec![v])
            .unwrap_err()
            .code,
        "E-SLIDES-FORMAT"
    );
    let bad = run(
        &ctx(),
        "slides.extract-text",
        vec![pptx_value(b"garbage".to_vec())],
    )
    .unwrap_err();
    assert_eq!(bad.code, "E-SLIDES-NOT-ZIP");
}

#[test]
fn extract_notes_without_notes_warns() {
    let (c, rep) = ctx_with(Limits::default());
    let out = run(
        &c,
        "slides.extract-notes",
        vec![pptx_value(simple_deck(2).build())],
    )
    .unwrap();
    assert_eq!(text_of(&out[0]), "");
    assert!(
        rep.0
            .lock()
            .unwrap()
            .iter()
            .any(|w| w == "W-SLIDES-NO-NOTES")
    );
    assert!(run(&c, "slides.extract-notes", vec![pptx_value(vec![1, 2, 3])]).is_err());
}

#[test]
fn outline_is_markdown_with_levels() {
    let out = run(
        &ctx(),
        "slides.outline",
        vec![pptx_value(rich_deck().build())],
    )
    .unwrap();
    let md = text_of(&out[0]);
    assert_eq!(out[0].as_blob().unwrap().format, Some(MARKDOWN));
    assert!(md.starts_with("# Fixture Deck\n\n## 1. Quarterly review\n\n- Revenue grew\n  - Mostly in Europe\n- Costs fell\n"), "{md}");
    assert!(md.contains("## 2. Next steps\n\n- Hire two engineers\n"));
}

#[test]
fn outline_falls_back_to_slide_numbers_and_rejects_garbage() {
    let slide = sp(9, "", Some((0, 0, 100, 100)), "", &["loose text"]);
    let out = run(
        &ctx(),
        "slides.outline",
        vec![pptx_value(Fx::new(vec![slide]).build())],
    )
    .unwrap();
    assert!(text_of(&out[0]).contains("## 1. Slide 1\n"));
    assert!(
        run(
            &ctx(),
            "slides.outline",
            vec![pptx_value(b"PK\x03\x04".to_vec())]
        )
        .is_err()
    );
}

#[test]
fn extract_images_names_outputs() {
    let pic = r#"<p:pic><p:nvPicPr><p:cNvPr id="3" name="P"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId5"/></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="12700" cy="12700"/></a:xfrm></p:spPr></p:pic>"#;
    let mut fx = Fx::new(vec![pic.into(), pic.into()]);
    for r in &mut fx.slide_rels {
        r.push(("rId5".into(), "image".into(), "../media/image1.png".into()));
    }
    fx.parts
        .push(("ppt/media/image1.png".into(), b"\x89PNG data".to_vec()));
    let out = run(
        &ctx(),
        "slides.extract-images",
        vec![pptx_value(fx.build())],
    )
    .unwrap();
    assert_eq!(out.len(), 1, "shared image extracted once");
    let b = out[0].as_blob().unwrap();
    assert_eq!(b.name.as_deref(), Some("slide-001-image1.png"));
    assert_eq!(b.format, Some(PNG));
    assert_eq!(&b.data[..], b"\x89PNG data");
}

#[test]
fn extract_images_errors() {
    let e = run(
        &ctx(),
        "slides.extract-images",
        vec![pptx_value(simple_deck(1).build())],
    )
    .unwrap_err();
    assert_eq!(e.code, "E-SLIDES-NO-IMAGES");
    assert!(
        run(
            &ctx(),
            "slides.extract-images",
            vec![pptx_value(b"nope".to_vec())]
        )
        .is_err()
    );
    assert!(
        ctx()
            .registry
            .get("slides.extract-images")
            .unwrap()
            .signature()
            .output_arity
            == oxi_core::Arity::Many
    );
}

#[test]
fn stats_counts() {
    let mut fx = rich_deck();
    fx.slides.push(TABLE.into());
    fx.notes.push(None);
    fx.slide_rels.push(Vec::new());
    let out = run(&ctx(), "slides.stats", vec![pptx_value(fx.build())]).unwrap();
    let Data::Object(o) = out[0].as_data().unwrap() else {
        panic!()
    };
    let get = |k: &str| {
        o.iter()
            .find(|(n, _)| n == k)
            .map(|(_, v)| v.clone())
            .unwrap()
    };
    assert_eq!(get("slides"), Data::Int(3));
    assert_eq!(get("tables"), Data::Int(1));
    assert_eq!(get("notes_slides"), Data::Int(1));
    assert_eq!(get("words"), Data::Int(2 + 2 + 3 + 2 + 2 + 3 + 4));
    assert_eq!(get("author"), Data::String("Test Author".into()));
    assert_eq!(
        ctx().registry.get("slides.stats").unwrap().signature().role,
        Role::Inspect
    );
}

#[test]
fn stats_rejects_hostile_input() {
    let e = run(
        &ctx(),
        "slides.stats",
        vec![pptx_value(b"\x00\x01".to_vec())],
    )
    .unwrap_err();
    assert_eq!(e.code, "E-SLIDES-NOT-ZIP");
    let mut fx = simple_deck(1);
    fx.slide_rels[0].push(("rId9".into(), "image".into(), "/../../x.png".into()));
    assert_eq!(
        run(&ctx(), "slides.stats", vec![pptx_value(fx.build())])
            .unwrap_err()
            .code,
        "E-SLIDES-PATH-TRAVERSAL"
    );
}

// ------------------------------------------------------------------ merge

fn merged(inputs: Vec<Vec<u8>>) -> Vec<u8> {
    let out = run(
        &ctx(),
        "slides.merge",
        inputs.into_iter().map(pptx_value).collect(),
    )
    .unwrap();
    let b = out[0].as_blob().unwrap();
    assert_eq!(b.format, Some(PPTX));
    b.data.to_vec()
}

fn masters_in(bytes: &[u8]) -> usize {
    let z = crate::zip::Zip::open(Bytes::from(bytes.to_vec()), &Limits::default()).unwrap();
    z.entries()
        .iter()
        .filter(|e| e.name.starts_with("ppt/slideMasters/") && e.name.ends_with(".xml"))
        .count()
}

#[test]
fn merge_decks_with_different_masters() {
    let a = rich_deck();
    let mut b = Fx::new(vec![
        sp(2, r#"<p:ph type="title"/>"#, None, "", &["From deck B"]),
        sp(
            4,
            "",
            Some((0, 0, 1_270_000, 1_270_000)),
            r#"<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom><a:solidFill><a:schemeClr val="accent1"/></a:solidFill>"#,
            &[],
        ),
        sp(2, r#"<p:ph type="title"/>"#, None, "", &["Last"]),
    ]);
    b.accent1 = "C00000".into();
    b.notes[2] = Some("B notes".into());
    let bytes = merged(vec![a.build(), b.build()]);
    assert_eq!(
        masters_in(&bytes),
        2,
        "different themes keep separate masters"
    );
    let pages = decode_pptx(bytes.clone());
    assert_eq!(pages.pages.len(), 5);
    find_text(&pages, 0, "Quarterly review");
    find_text(&pages, 2, "From deck B");
    // Deck B's theme still applies to its slides.
    assert!(
        solid_fills(&pages, 3)
            .iter()
            .any(|(c, _)| rgb8(*c) == (0xC0, 0, 0))
    );
    assert_eq!(pages.pages[4].notes.as_deref(), Some("B notes"));
    assert_eq!(
        pages.pages[0].notes.as_deref(),
        Some("Mention the forecast")
    );

    // Ids stay unique in presentation.xml and the masters.
    let z = crate::zip::Zip::open(Bytes::from(bytes), &Limits::default()).unwrap();
    let pres = xml::parse(
        &z.read("ppt/presentation.xml").unwrap().unwrap(),
        "p",
        &Limits::default(),
    )
    .unwrap();
    let mut ids = std::collections::BTreeSet::new();
    for l in ["sldMasterIdLst", "sldIdLst"] {
        for e in pres.child(l).unwrap().elements() {
            assert!(ids.insert(e.attr_q("id").unwrap().to_string()));
        }
    }
    for e in z
        .entries()
        .iter()
        .filter(|e| e.name.starts_with("ppt/slideMasters/") && e.name.ends_with(".xml"))
    {
        let m = xml::parse(&z.read(&e.name).unwrap().unwrap(), "m", &Limits::default()).unwrap();
        for l in m.child("sldLayoutIdLst").unwrap().elements() {
            assert!(
                ids.insert(l.attr_q("id").unwrap().to_string()),
                "duplicate layout id"
            );
        }
    }
    let ct = String::from_utf8(z.read("[Content_Types].xml").unwrap().unwrap()).unwrap();
    assert!(ct.contains("/ppt/slides/slide5.xml"));
}

#[test]
fn merge_identical_template_reuses_master() {
    let bytes = merged(vec![
        simple_deck(2).build(),
        simple_deck(2).build(),
        simple_deck(1).build(),
    ]);
    assert_eq!(masters_in(&bytes), 1);
    let pages = decode_pptx(bytes);
    assert_eq!(pages.pages.len(), 5);
    find_text(&pages, 4, "Slide 1 title");
}

#[test]
fn merge_rejects_bad_inputs() {
    let e = run(
        &ctx(),
        "slides.merge",
        vec![
            pptx_value(simple_deck(1).build()),
            pptx_value(b"junk".to_vec()),
        ],
    )
    .unwrap_err();
    assert_eq!(e.code, "E-SLIDES-NOT-ZIP");
    assert!(e.message.contains("input 2"));
    let mut evil = simple_deck(1);
    evil.slide_rels[0].push(("rId8".into(), "image".into(), "../../../etc/passwd".into()));
    let e = run(
        &ctx(),
        "slides.merge",
        vec![pptx_value(simple_deck(1).build()), pptx_value(evil.build())],
    )
    .unwrap_err();
    assert_eq!(e.code, "E-SLIDES-PATH-TRAVERSAL");
    let (c, _) = ctx_with(Limits {
        max_pages: 3,
        ..Limits::default()
    });
    let e = run(
        &c,
        "slides.merge",
        vec![
            pptx_value(simple_deck(2).build()),
            pptx_value(simple_deck(2).build()),
        ],
    )
    .unwrap_err();
    assert_eq!(e.code, "E-LIMIT-PAGES");
}

#[test]
fn merge_output_is_deterministic() {
    let a = merged(vec![rich_deck().build(), simple_deck(1).build()]);
    let b = merged(vec![rich_deck().build(), simple_deck(1).build()]);
    assert_eq!(a, b);
}

// ------------------------------------------------------------------ probe

fn probe(bytes: Vec<u8>, format: FormatId) -> Result<ProbeReport> {
    let c = ctx();
    let blob = Blob::new(bytes, format);
    let mut report = ProbeReport::new(
        oxi_core::Detection {
            format,
            confidence: 1.0,
            ext_mismatch: false,
        },
        blob.data.len() as u64,
    );
    c.registry
        .prober_for(format)
        .unwrap()
        .probe(&c, &blob, &mut report)?;
    Ok(report)
}

#[test]
fn probe_reports_structure() {
    let r = probe(rich_deck().build(), PPTX).unwrap();
    let d = &r.details["slides"];
    assert_eq!(d["slides"], 2);
    assert_eq!(d["slide_size"]["width"], 720.0);
    assert_eq!(d["author"], "Test Author");
    assert_eq!(d["macros"], false);
    assert!(r.flags.is_empty(), "{:?}", r.flags);
}

#[test]
fn probe_flags_macros_links_and_embeddings() {
    let mut fx = simple_deck(1);
    fx.parts
        .push(("ppt/vbaProject.bin".into(), b"macro".to_vec()));
    fx.parts
        .push(("ppt/embeddings/oleObject1.bin".into(), b"ole".to_vec()));
    fx.slide_rels[0].push((
        "rId6".into(),
        "ext:image".into(),
        "http://evil.example/x.png".into(),
    ));
    fx.slide_rels[0].push((
        "rId7".into(),
        "ext:hyperlink".into(),
        "https://example.com".into(),
    ));
    let r = probe(fx.build(), PPTX).unwrap();
    assert_eq!(r.flags, vec!["embedded-files", "external-refs", "macros"]);
    assert_eq!(r.details["slides"]["external_links"], 1);
    assert_eq!(r.details["slides"]["hyperlinks"], 1);
    // External images are never fetched when decoding.
    let (c, rep) = ctx_with(Limits::default());
    let pic = r#"<p:pic><p:nvPicPr><p:cNvPr id="3" name="P"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:link="rId6"/></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="12700" cy="12700"/></a:xfrm></p:spPr></p:pic>"#;
    let mut fx = Fx::new(vec![pic.into()]);
    fx.slide_rels[0].push((
        "rId6".into(),
        "ext:image".into(),
        "http://evil.example/x.png".into(),
    ));
    run(&c, "slides.decode.pptx", vec![pptx_value(fx.build())]).unwrap();
    assert!(
        rep.0
            .lock()
            .unwrap()
            .iter()
            .any(|w| w == "W-SLIDES-EXTERNAL")
    );
}

#[test]
fn probe_flags_traversal_and_fails_on_garbage() {
    let mut fx = simple_deck(1);
    fx.slide_rels[0].push(("rId7".into(), "image".into(), "../../../etc/passwd".into()));
    let r = probe(fx.build(), PPTX).unwrap();
    assert!(r.flags.contains(&"path-traversal".to_string()));
    assert!(probe(b"garbage".to_vec(), PPTX).is_err());
    assert!(probe(b"garbage".to_vec(), ODP).is_err());
}

// ------------------------------------------------------------------ ODP

const ODP_NS: &str = r#"xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0""#;

fn odp(pages: &str, extra: &[(&str, &[u8])]) -> Vec<u8> {
    let mut w = ZipWriter::new();
    w.add("mimetype", odp::MIME.as_bytes(), false).unwrap();
    w.add(
        "META-INF/manifest.xml",
        br#"<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>"#,
        true,
    )
    .unwrap();
    let styles = format!(
        r##"<office:document-styles {ODP_NS}><office:styles><style:default-style style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#729fcf" draw:stroke="none"/><style:text-properties fo:font-size="18pt"/></style:default-style><style:style style:name="Default-title" style:family="presentation"><style:graphic-properties draw:fill="none"/><style:text-properties fo:font-size="40pt"/></style:style><style:style style:name="Default-outline1" style:family="presentation"><style:graphic-properties draw:fill="none"/><style:text-properties fo:font-size="28pt"/></style:style><style:style style:name="Default-outline2" style:family="presentation" style:parent-style-name="Default-outline1"><style:text-properties fo:font-size="24pt"/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="PM1"><style:page-layout-properties fo:page-width="28cm" fo:page-height="15.75cm"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="PM1"><draw:frame presentation:class="title" svg:x="1cm" svg:y="1cm" svg:width="5cm" svg:height="1cm"><draw:text-box><text:p>Master prompt</text:p></draw:text-box></draw:frame></style:master-page></office:master-styles></office:document-styles>"##
    );
    w.add("styles.xml", styles.as_bytes(), true).unwrap();
    let content = format!(
        r##"<office:document-content {ODP_NS}><office:automatic-styles><style:style style:name="gr1" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ff0000" draw:stroke="none"/></style:style><style:style style:name="dp1" style:family="drawing-page"><style:drawing-page-properties draw:fill="solid" draw:fill-color="#ffffcc"/></style:style><text:list-style style:name="L1"><text:list-level-style-bullet text:level="1" text:bullet-char="●"/><text:list-level-style-bullet text:level="2" text:bullet-char="–"/></text:list-style></office:automatic-styles><office:body><office:presentation>{pages}</office:presentation></office:body></office:document-content>"##
    );
    w.add("content.xml", content.as_bytes(), true).unwrap();
    w.add(
        "meta.xml",
        format!(r#"<office:document-meta {ODP_NS}><office:meta><dc:title>ODP Fixture</dc:title><meta:initial-creator>Odp Author</meta:initial-creator></office:meta></office:document-meta>"#).as_bytes(),
        true,
    )
    .unwrap();
    for (n, d) in extra {
        w.add(n, d, true).unwrap();
    }
    w.finish().unwrap()
}

const ODP_PAGES: &str = r#"<draw:page draw:name="p1" draw:style-name="dp1" draw:master-page-name="Default"><draw:frame presentation:style-name="Default-title" presentation:class="title" svg:x="2cm" svg:y="1cm" svg:width="24cm" svg:height="3cm"><draw:text-box><text:p>ODP   title</text:p></draw:text-box></draw:frame><draw:frame presentation:class="outline" svg:x="2cm" svg:y="5cm" svg:width="24cm" svg:height="9cm"><draw:text-box><text:list text:style-name="L1"><text:list-item><text:p>First point</text:p><text:list><text:list-item><text:p>Sub point</text:p></text:list-item></text:list></text:list-item></text:list></draw:text-box></draw:frame><draw:custom-shape draw:style-name="gr1" svg:x="1cm" svg:y="10cm" svg:width="2cm" svg:height="1cm"><draw:enhanced-geometry draw:type="rectangle"/></draw:custom-shape><draw:rect draw:style-name="gr1" svg:width="2cm" svg:height="1cm" draw:transform="rotate (1.5707963) translate (5cm 12cm)"/><presentation:notes><draw:frame presentation:class="notes"><draw:text-box><text:p>ODP notes here</text:p></draw:text-box></draw:frame></presentation:notes></draw:page><draw:page draw:name="p2" draw:master-page-name="Default"><draw:frame svg:x="1cm" svg:y="1cm" svg:width="10cm" svg:height="4cm"><table:table><table:table-column table:number-columns-repeated="2"/><table:table-row><table:table-cell><text:p>C11</text:p></table:table-cell><table:table-cell><text:p>C12</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>C21</text:p></table:table-cell><table:table-cell><text:p>C22</text:p></table:table-cell></table:table-row></table:table></draw:frame><draw:frame svg:x="12cm" svg:y="1cm" svg:width="2cm" svg:height="2cm"><draw:image xlink:href="Pictures/pic.png"/></draw:frame></draw:page>"#;

fn decode_odp(bytes: Vec<u8>) -> Pages {
    let out = run(&ctx(), "slides.decode.odp", vec![odp_value(bytes)]).unwrap();
    out[0].as_pages().unwrap().clone()
}

#[test]
fn odp_pages_size_text_and_notes() {
    let pages = decode_odp(odp(ODP_PAGES, &[("Pictures/pic.png", b"\x89PNG")]));
    assert_eq!(pages.pages.len(), 2);
    let p = &pages.pages[0].content;
    assert!(close(p.width, 28.0 / 2.54 * 72.0) && close(p.height, 15.75 / 2.54 * 72.0));
    let (t, x, _, font) = find_text(&pages, 0, "ODP");
    assert_eq!(t, "ODP title", "whitespace collapses");
    assert!(x > 2.0 / 2.54 * 72.0);
    assert!(close(font.size, 40.0));
    let (_, _, _, sub) = find_text(&pages, 0, "Sub point");
    assert!(close(sub.size, 24.0), "outline level 2 style: {}", sub.size);
    find_text(&pages, 0, "●");
    assert!(
        texts(&pages, 0).iter().all(|t| t.0 != "Master prompt"),
        "master placeholders are not drawn"
    );
    assert_eq!(pages.pages[0].notes.as_deref(), Some("ODP notes here"));
    assert_eq!(pages.meta.author.as_deref(), Some("Odp Author"));
    // Page background and the red shapes.
    let fills = solid_fills(&pages, 0);
    assert!(fills.iter().any(|(c, _)| rgb8(*c) == (0xFF, 0xFF, 0xCC)));
    let reds: Vec<_> = fills
        .iter()
        .filter(|(c, _)| rgb8(*c) == (255, 0, 0))
        .collect();
    assert_eq!(reds.len(), 2);
    // The rotated rect: 2cm x 1cm turned 90 degrees counter-clockwise, then moved to (5cm, 12cm).
    let cm = 72.0 / 2.54;
    let rot = reds
        .iter()
        .find(|(_, b)| close(b.2 - b.0, cm))
        .expect("rotated rect")
        .1;
    assert!(close(rot.0, 5.0 * cm) && close(rot.2, 6.0 * cm), "{rot:?}");
    assert!(
        close(rot.1, 10.0 * cm) && close(rot.3, 12.0 * cm),
        "{rot:?}"
    );
}

#[test]
fn odp_table_and_image() {
    let pages = decode_odp(odp(ODP_PAGES, &[("Pictures/pic.png", b"\x89PNG")]));
    let c11 = find_text(&pages, 1, "C11");
    let c22 = find_text(&pages, 1, "C22");
    assert!(c22.1 > c11.1 + 100.0 && c22.2 > c11.2 + 20.0);
    assert!(
        all_items(&pages, 1)
            .iter()
            .any(|(i, _)| matches!(i, VecItem::Image { .. }))
    );
    let out = run(
        &ctx(),
        "slides.extract-images",
        vec![odp_value(odp(
            ODP_PAGES,
            &[("Pictures/pic.png", b"\x89PNG")],
        ))],
    )
    .unwrap();
    assert_eq!(
        out[0].as_blob().unwrap().name.as_deref(),
        Some("slide-002-pic.png")
    );
}

#[test]
fn odp_text_tools() {
    let bytes = odp(ODP_PAGES, &[]);
    let t = text_of(
        &run(
            &ctx(),
            "slides.extract-text",
            vec![odp_value(bytes.clone())],
        )
        .unwrap()[0],
    );
    assert!(t.contains("ODP title\nFirst point\n  Sub point\n"), "{t}");
    assert!(t.contains("C11\tC12"));
    let md = text_of(&run(&ctx(), "slides.outline", vec![odp_value(bytes.clone())]).unwrap()[0]);
    assert!(
        md.contains("## 1. ODP title\n\n- First point\n  - Sub point\n"),
        "{md}"
    );
    let n = text_of(
        &run(
            &ctx(),
            "slides.extract-notes",
            vec![odp_value(bytes.clone())],
        )
        .unwrap()[0],
    );
    assert!(n.contains("ODP notes here"));
    let r = probe(bytes, ODP).unwrap();
    assert_eq!(r.details["slides"]["slides"], 2);
    assert_eq!(r.details["slides"]["author"], "Odp Author");
}

#[test]
fn odp_hostile_inputs() {
    let mut w = ZipWriter::new();
    w.add("mimetype", odp::MIME.as_bytes(), false).unwrap();
    let e = run(
        &ctx(),
        "slides.decode.odp",
        vec![odp_value(w.finish().unwrap())],
    )
    .unwrap_err();
    assert_eq!(e.code, "E-SLIDES-NO-CONTENT");
    let mut w = ZipWriter::new();
    w.add(
        "mimetype",
        b"application/vnd.oasis.opendocument.text",
        false,
    )
    .unwrap();
    w.add("content.xml", b"<x/>", false).unwrap();
    assert_eq!(
        run(
            &ctx(),
            "slides.decode.odp",
            vec![odp_value(w.finish().unwrap())]
        )
        .unwrap_err()
        .code,
        "E-SLIDES-NOT-ODP"
    );
    let deep = "<draw:g>".repeat(10_000) + &"</draw:g>".repeat(10_000);
    let page = format!(r#"<draw:page>{deep}</draw:page>"#);
    assert_eq!(
        run(
            &ctx(),
            "slides.decode.odp",
            vec![odp_value(odp(&page, &[]))]
        )
        .unwrap_err()
        .code,
        "E-LIMIT-DEPTH"
    );
    let many = "<draw:page/>".repeat(2_000);
    let (c, _) = ctx_with(Limits {
        max_pages: 100,
        ..Limits::default()
    });
    assert_eq!(
        run(&c, "slides.decode.odp", vec![odp_value(odp(&many, &[]))])
            .unwrap_err()
            .code,
        "E-LIMIT-PAGES"
    );
    // Linked images outside the package are never read.
    let (c, rep) = ctx_with(Limits::default());
    let page = r#"<draw:page><draw:frame svg:width="1cm" svg:height="1cm"><draw:image xlink:href="../../etc/passwd"/></draw:frame><draw:frame svg:width="1cm" svg:height="1cm"><draw:image xlink:href="http://evil.example/a.png"/></draw:frame></draw:page>"#;
    run(&c, "slides.decode.odp", vec![odp_value(odp(page, &[]))]).unwrap();
    assert!(
        rep.0
            .lock()
            .unwrap()
            .iter()
            .filter(|w| *w == "W-SLIDES-EXTERNAL")
            .count()
            >= 1
    );
    let r = probe(odp(page, &[]), ODP).unwrap();
    assert!(r.flags.contains(&"external-refs".to_string()));
}

#[test]
fn odp_length_units() {
    assert!(close(odp::length("2.54cm").unwrap(), 72.0));
    assert!(close(odp::length("1in").unwrap(), 72.0));
    assert!(close(odp::length("10mm").unwrap(), 28.346));
    assert!(odp::length("abc").is_none());
}

#[test]
fn planner_routes_pptx_to_pages() {
    let reg = ctx().registry;
    let route = oxi_core::planner::plan(&reg, Kind::Format(PPTX), Kind::Ir(IrKind::Pages)).unwrap();
    assert_eq!(route.steps, vec!["slides.decode.pptx".to_string()]);
    let route = oxi_core::planner::plan(&reg, Kind::Format(ODP), Kind::Ir(IrKind::Pages)).unwrap();
    assert_eq!(route.steps, vec!["slides.decode.odp".to_string()]);
}

// ------------------------------------------------------------------ shadows and scatter charts

/// A red 100 pt square at (100, 100) pt with `effect` in its spPr.
fn shadowed_square(effect: &str) -> Pages {
    let sp = format!(
        r#"<p:sp><p:nvSpPr><p:cNvPr id="5" name="S"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="1270000" y="1270000"/><a:ext cx="1270000" cy="1270000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>{effect}</p:spPr></p:sp>"#
    );
    decode_pptx(Fx::new(vec![sp]).build())
}

#[test]
fn outer_shadow_is_drawn_under_the_shape_with_its_offset_and_alpha() {
    let pages = shadowed_square(
        r#"<a:effectLst><a:outerShdw blurRad="50800" dist="127000" dir="2700000" algn="tl" rotWithShape="0"><a:srgbClr val="000000"><a:alpha val="40000"/></a:srgbClr></a:outerShdw></a:effectLst>"#,
    );
    let fills = solid_fills(&pages, 0);
    let red = fills
        .iter()
        .position(|(c, _)| rgb8(*c) == (255, 0, 0))
        .expect("red square");
    let shadow = fills
        .iter()
        .position(|(c, _)| rgb8(*c) == (0, 0, 0) && (c.a - 0.4).abs() < 1e-3)
        .expect("shadow");
    assert!(shadow < red, "shadow must be drawn first");
    // 10 pt at 45 degrees.
    let d = 10.0 * std::f32::consts::FRAC_1_SQRT_2;
    let (_, b) = fills[shadow];
    assert!(close(b.0, 100.0 + d) && close(b.1, 100.0 + d), "{b:?}");
    assert!(close(b.2, 200.0 + d) && close(b.3, 200.0 + d), "{b:?}");
}

#[test]
fn shape_without_shadow_draws_no_extra_path() {
    let plain = solid_fills(&shadowed_square(""), 0).len();
    let off = solid_fills(&shadowed_square("<a:effectLst/>"), 0).len();
    let with = solid_fills(
        &shadowed_square(
            r#"<a:effectLst><a:outerShdw dist="38100" dir="5400000"><a:prstClr val="black"/></a:outerShdw></a:effectLst>"#,
        ),
        0,
    );
    assert_eq!(plain, off);
    assert_eq!(with.len(), plain + 1);
    // Straight down: 3 pt below, no sideways shift.
    let (_, b) = with
        .iter()
        .find(|(c, _)| rgb8(*c) == (0, 0, 0))
        .expect("shadow");
    assert!(close(b.0, 100.0) && close(b.1, 103.0), "{b:?}");
}

#[test]
fn malformed_shadow_values_do_not_panic() {
    for attrs in [
        r#"dist="abc" dir="xyz""#,
        r#"dist="NaN" dir="inf""#,
        r#"dist="-5000" dir="-99999999999""#,
        r#"dist="1e300" dir="1e300""#,
        r#"dist="99999999999999999999999""#,
    ] {
        let pages = shadowed_square(&format!(
            r#"<a:effectLst><a:outerShdw {attrs}><a:srgbClr val="ZZZ"/></a:outerShdw></a:effectLst>"#
        ));
        for (_, b) in solid_fills(&pages, 0) {
            assert!(b.0.is_finite() && b.1.is_finite() && b.2.is_finite() && b.3.is_finite());
            // Huge distances are clamped.
            assert!(b.2 < 3000.0, "{attrs}: {b:?}");
        }
    }
}

#[test]
fn picture_shadow_is_drawn_before_the_image() {
    let pic = r#"<p:pic><p:nvPicPr><p:cNvPr id="3" name="P"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId5"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:effectLst><a:outerShdw dist="127000" dir="0"><a:srgbClr val="00FF00"/></a:outerShdw></a:effectLst></p:spPr></p:pic>"#;
    let mut fx = Fx::new(vec![pic.to_string()]);
    fx.slide_rels[0].push(("rId5".into(), "image".into(), "../media/image1.png".into()));
    fx.parts
        .push(("ppt/media/image1.png".into(), b"\x89PNG fake".to_vec()));
    let pages = decode_pptx(fx.build());
    let items = all_items(&pages, 0);
    let shadow = items
        .iter()
        .position(|(i, _)| {
            matches!(i, VecItem::Path { fill: Some(Paint::Solid(c)), .. } if rgb8(*c) == (0, 255, 0))
        })
        .expect("shadow");
    let image = items
        .iter()
        .position(|(i, _)| matches!(i, VecItem::Image { .. }))
        .expect("image");
    assert!(shadow < image);
    let VecItem::Path { segs, .. } = &items[shadow].0 else {
        unreachable!()
    };
    let b = bbox(segs, &items[shadow].1);
    assert!(close(b.0, 10.0) && close(b.1, 0.0), "{b:?}");
}

/// A deck with one chart frame (0, 0, 400 x 300 pt) whose part is `chart`.
fn chart_deck(chart: &str) -> Pages {
    let frame = r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="8" name="C"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="5080000" cy="3810000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId9"/></a:graphicData></a:graphic></p:graphicFrame>"#;
    let mut fx = Fx::new(vec![frame.to_string()]);
    fx.slide_rels[0].push(("rId9".into(), "chart".into(), "../charts/chart1.xml".into()));
    fx.parts
        .push(("ppt/charts/chart1.xml".into(), chart.as_bytes().to_vec()));
    decode_pptx(fx.build())
}

fn scatter_xml(style: &str, ser_extra: &str, xval: &str, yvals: &[&str]) -> String {
    let ys: String = yvals
        .iter()
        .enumerate()
        .map(|(i, v)| format!(r#"<c:pt idx="{i}"><c:v>{v}</c:v></c:pt>"#))
        .collect();
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:plotArea><c:scatterChart><c:scatterStyle val="{style}"/><c:ser><c:idx val="0"/><c:order val="0"/><c:spPr><a:ln><a:solidFill><a:srgbClr val="123456"/></a:solidFill></a:ln></c:spPr>{ser_extra}{xval}<c:yVal><c:numRef><c:numCache><c:ptCount val="{}"/>{ys}</c:numCache></c:numRef></c:yVal></c:ser></c:scatterChart><c:valAx/><c:valAx/></c:plotArea></c:chart></c:chartSpace>"#,
        yvals.len()
    )
}

fn xval(vals: &[&str]) -> String {
    let pts: String = vals
        .iter()
        .enumerate()
        .map(|(i, v)| format!(r#"<c:pt idx="{i}"><c:v>{v}</c:v></c:pt>"#))
        .collect();
    format!(r#"<c:xVal><c:numRef><c:numCache>{pts}</c:numCache></c:numRef></c:xVal>"#)
}

/// Centres of the series' marker squares, in point order.
fn markers(pages: &Pages) -> Vec<(f32, f32)> {
    all_items(pages, 0)
        .into_iter()
        .filter_map(|(it, t)| match it {
            VecItem::Path {
                segs,
                fill: Some(Paint::Solid(c)),
                ..
            } if rgb8(c) == (0x12, 0x34, 0x56) => {
                let b = bbox(&segs, &t);
                Some(((b.0 + b.2) / 2.0, (b.1 + b.3) / 2.0))
            }
            _ => None,
        })
        .collect()
}

fn series_line(pages: &Pages) -> Option<Vec<PathSeg>> {
    all_items(pages, 0)
        .into_iter()
        .find_map(|(it, _)| match it {
            VecItem::Path {
                segs,
                fill: None,
                stroke: Some(s),
                ..
            } if matches!(s.paint, Paint::Solid(c) if rgb8(c) == (0x12, 0x34, 0x56)) => Some(segs),
            _ => None,
        })
}

#[test]
fn scatter_points_are_placed_by_their_x_values() {
    let pages = chart_deck(&scatter_xml(
        "lineMarker",
        "",
        &xval(&["1", "10", "2"]),
        &["5", "6", "7"],
    ));
    let m = markers(&pages);
    assert_eq!(m.len(), 3, "{m:?}");
    // Point order is kept, positions follow X: 1 < 2 < 10.
    let (x1, x10, x2) = (m[0].0, m[1].0, m[2].0);
    assert!(x1 < x2 && x2 < x10, "{m:?}");
    // On a 0..10 axis, x = 2 is 1/9 of the way from x = 1 to x = 10.
    let f = (x2 - x1) / (x10 - x1);
    assert!((f - 1.0 / 9.0).abs() < 0.01, "{f}");
    // The line joins the points in data order.
    let line = series_line(&pages).expect("series line");
    assert_eq!(line.len(), 3);
    // X axis tick labels are numbers on the value scale.
    assert!(texts(&pages, 0).iter().any(|t| t.0 == "10"));
}

#[test]
fn scatter_without_numeric_x_falls_back_to_point_numbers() {
    for xv in [String::new(), xval(&["a", "b", "c"])] {
        let pages = chart_deck(&scatter_xml("lineMarker", "", &xv, &["5", "6", "7"]));
        let m = markers(&pages);
        assert_eq!(m.len(), 3, "{m:?}");
        // 1, 2, 3: evenly spaced in order.
        assert!(m[0].0 < m[1].0 && m[1].0 < m[2].0, "{m:?}");
        assert!(
            ((m[1].0 - m[0].0) - (m[2].0 - m[1].0)).abs() < 0.01,
            "{m:?}"
        );
    }
}

#[test]
fn scatter_style_and_series_markers_and_lines() {
    let ys = ["1", "2", "3"];
    let xs = xval(&["1", "2", "3"]);
    // `line`: no markers by default, but a series symbol turns them on.
    let p = chart_deck(&scatter_xml("line", "", &xs, &ys));
    assert!(markers(&p).is_empty());
    assert!(series_line(&p).is_some());
    let p = chart_deck(&scatter_xml(
        "line",
        r#"<c:marker><c:symbol val="circle"/></c:marker>"#,
        &xs,
        &ys,
    ));
    assert_eq!(markers(&p).len(), 3);
    // `lineMarker` with symbol none: no markers.
    let p = chart_deck(&scatter_xml(
        "lineMarker",
        r#"<c:marker><c:symbol val="none"/></c:marker>"#,
        &xs,
        &ys,
    ));
    assert!(markers(&p).is_empty());
    // A hidden line draws markers only.
    let xml = scatter_xml("marker", "", &xs, &ys).replace(
        r#"<a:ln><a:solidFill><a:srgbClr val="123456"/></a:solidFill></a:ln>"#,
        r#"<a:solidFill><a:srgbClr val="123456"/></a:solidFill><a:ln><a:noFill/></a:ln>"#,
    );
    let p = chart_deck(&xml);
    assert_eq!(markers(&p).len(), 3);
    assert!(series_line(&p).is_none());
}

#[test]
fn scatter_hostile_values_do_not_panic() {
    // Huge counts and indices, NaN, infinities and extreme magnitudes.
    let xs = r#"<c:xVal><c:numLit><c:ptCount val="18446744073709551615"/><c:pt idx="0"><c:v>1e308</c:v></c:pt><c:pt idx="1"><c:v>-1e308</c:v></c:pt><c:pt idx="99999999999"><c:v>3</c:v></c:pt></c:numLit></c:xVal>"#;
    let pages = chart_deck(&scatter_xml(
        "smoothMarker",
        "",
        xs,
        &["NaN", "inf", "-1e308", "1e308"],
    ));
    for (x, y) in markers(&pages) {
        assert!(x.is_finite() && y.is_finite());
    }
    let pages = chart_deck(&scatter_xml(
        "lineMarker",
        "",
        &xval(&["NaN", "inf", "2"]),
        &["1", "2", "3"],
    ));
    // Non-numeric X values fall back to 1..n.
    assert_eq!(markers(&pages).len(), 3);
    // Many points: capped, no panic.
    let many: Vec<String> = (0..5000).map(|i| i.to_string()).collect();
    let refs: Vec<&str> = many.iter().map(String::as_str).collect();
    let pages = chart_deck(&scatter_xml("marker", "", &xval(&refs), &refs));
    assert!(markers(&pages).len() <= chart::MAX_POINTS);
}

#[test]
fn one_chart_part_in_many_frames_is_held_to_a_budget() {
    // 400 frames all showing one 50-point chart: drawing each would add
    // far more than the (test-size) chart budget.
    let frame = r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="8" name="C"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="5080000" cy="3810000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId9"/></a:graphicData></a:graphic></p:graphicFrame>"#;
    let ys: Vec<String> = (0..50).map(|i| i.to_string()).collect();
    let ys: Vec<&str> = ys.iter().map(String::as_str).collect();
    let chart = scatter_xml("lineMarker", "", "", &ys);
    let mut fx = Fx::new(vec![frame.repeat(400)]);
    fx.slide_rels[0].push(("rId9".into(), "chart".into(), "../charts/chart1.xml".into()));
    fx.parts
        .push(("ppt/charts/chart1.xml".into(), chart.as_bytes().to_vec()));
    let pages = decode_pptx(fx.build());
    let drawn = markers(&pages).len();
    assert!(drawn > 0, "some charts are drawn");
    assert!(drawn < 400 * 50, "every chart was drawn: {drawn}");
    assert!(all_items(&pages, 0).len() <= 20_000 + 2_000);
}

// ------------------------------------------------------------------ strip

fn zip_of(parts: &[(&str, &str)]) -> Vec<u8> {
    let mut w = ZipWriter::new();
    for (name, text) in parts {
        w.add(name, text.as_bytes(), true).unwrap();
    }
    w.finish().unwrap()
}

fn stripped_parts(input: Value) -> Result<Vec<(String, String)>> {
    let out = run(&ctx(), "slides.strip", vec![input])?;
    let data = out[0].as_blob().unwrap().data.clone();
    let z = crate::zip::Zip::open(data, &Limits::default()).unwrap();
    Ok(z.entries()
        .iter()
        .map(|e| {
            let bytes = z.read(&e.name).unwrap().unwrap();
            (e.name.clone(), String::from_utf8(bytes).unwrap())
        })
        .collect())
}

#[test]
fn strip_removes_thumbnails_from_decks() {
    let deck = zip_of(&[
        ("docProps/thumbnail.jpeg", "PIXELS"),
        ("Thumbnails/thumbnail.png", "PIXELS"),
        (
            "_rels/.rels",
            r#"<Relationships xmlns="r"><Relationship Id="rId1" Type="officeDocument" Target="word/document.xml"/><Relationship Id="rId9" Type="thumbnail" Target="/docProps/thumbnail.jpeg"/></Relationships>"#,
        ),
        (
            "[Content_Types].xml",
            r#"<Types xmlns="t"><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/docProps/thumbnail.jpeg" ContentType="image/jpeg"/></Types>"#,
        ),
        (
            "META-INF/manifest.xml",
            r#"<manifest:manifest xmlns:manifest="m"><manifest:file-entry manifest:full-path="content.xml"/><manifest:file-entry manifest:full-path="Thumbnails/thumbnail.png" manifest:media-type="image/png"/><manifest:file-entry manifest:full-path="Thumbnails/"><x/></manifest:file-entry></manifest:manifest>"#,
        ),
    ]);
    let parts = stripped_parts(pptx_value(deck)).unwrap();
    assert_eq!(parts.len(), 3);
    for (name, text) in &parts {
        assert!(
            !text.contains("humbnail") && !text.contains("PIXELS"),
            "{name}: {text}"
        );
    }
    assert!(parts[0].1.contains("word/document.xml"));
    // A list that cannot be read is an error, not a dangling entry.
    let broken = zip_of(&[("_rels/.rels", "<Relationships><a></b>")]);
    assert_eq!(
        stripped_parts(pptx_value(broken)).unwrap_err().code,
        "E-SLIDES-STRIP-XML"
    );
}

#[test]
fn strip_blanks_comment_authors_in_pptx_and_odp() {
    let pptx = zip_of(&[
        (
            "ppt/commentAuthors.xml",
            r#"<p:cmAuthorLst xmlns:p="p"><p:cmAuthor id="0" name="Mallory" initials="MAL" lastIdx="1" clrIdx="0"/></p:cmAuthorLst>"#,
        ),
        (
            "ppt/authors.xml",
            r#"<p188:authorLst xmlns:p188="p"><p188:author id="{A1}" name="Mallory" initials="MAL" userId="mallory@example.com" providerId="AD"/></p188:authorLst>"#,
        ),
        (
            "ppt/comments/comment1.xml",
            r#"<p:cmLst xmlns:p="p"><p:cm authorId="0" dt="2031-05-06T07:08:09" idx="1"><p:text>Check this</p:text></p:cm></p:cmLst>"#,
        ),
        (
            "docProps/custom.xml",
            r#"<Properties><property name="Boss">Mallory</property></Properties>"#,
        ),
    ]);
    let odp = zip_of(&[(
        "content.xml",
        r#"<office:document-content xmlns:office="o" xmlns:dc="d" xmlns:meta="m"><office:annotation><dc:creator>Mallory &amp; Co</dc:creator><meta:creator-initials>MAL</meta:creator-initials><text>Check this</text></office:annotation></office:document-content>"#,
    )]);
    for input in [pptx_value(pptx), odp_value(odp)] {
        let parts = stripped_parts(input).unwrap();
        let all: String = parts.iter().map(|(_, t)| t.as_str()).collect();
        for secret in ["Mallory", "mallory@", "MAL\"", ">MAL<", "&amp;", "2031"] {
            assert!(!all.contains(secret), "{secret}: {all}");
        }
        assert!(all.contains("Check this"));
        for (name, text) in &parts {
            if name == "docProps/custom.xml" {
                assert!(text.contains("custom-properties"), "{text}");
            }
            if name == "ppt/commentAuthors.xml" {
                assert!(text.contains(r#"id="0""#), "{text}");
            }
        }
    }
    let broken = zip_of(&[("ppt/authors.xml", "<a name='Mallory'></b>")]);
    let err = stripped_parts(pptx_value(broken)).unwrap_err();
    assert_eq!(err.code, "E-SLIDES-STRIP-XML");
}
