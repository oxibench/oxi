//! Oxibench: Presentation family.
//!
//! Codecs `slides.decode.pptx` and `slides.decode.odp` turn decks into the
//! `Pages` IR (the render crate turns pages into PDF and images). User tools
//! extract text, notes and images, export an outline, merge PPTX decks and
//! report statistics. The prober reports structure and security flags.
//!
//! Every package is read through a hardened ZIP and XML layer that enforces
//! `ctx.limits`, refuses DTDs and entities, and rejects path traversal in
//! entry names and relationship targets. Macros, OLE objects and external
//! links are never run or followed.

#![forbid(unsafe_code)]

mod chart;
mod color;
mod geom;
mod merge;
mod model;
mod odp;
mod opc;
mod pptx;
mod probe;
mod strip;
mod textlayout;
mod xml;
mod zip;

pub use probe::SlidesProber;

use model::{BlockKind, Decoded};
use oxi_core::format::{MARKDOWN, ODP, PPTX, TXT};
use oxi_core::ir::Data;
use oxi_core::{
    Blob, Bytes, Cost, Ctx, FormatId, IrKind, Kind, Options, OxiError, ProbeReport, Registry,
    Result, Role, Signature, Tool, ToolOptions, Value,
};

/// Register this crate's tools, probers and detectors.
pub fn register(reg: &mut Registry) {
    reg.add(DecodePptx);
    reg.add(DecodeOdp);
    reg.add(ExtractText);
    reg.add(ExtractNotes);
    reg.add(ExtractImages);
    reg.add(Outline);
    reg.add(Merge);
    reg.add(Stats);
    reg.add(strip::Strip);
    reg.add_prober(SlidesProber);
}

fn one_blob(ctx: &Ctx, inputs: Vec<Value>) -> Result<Blob> {
    let blob = inputs
        .into_iter()
        .next()
        .ok_or_else(|| OxiError::internal("tool called without input"))?
        .into_blob()?;
    ctx.limits.check_input(blob.data.len() as u64)?;
    Ok(blob)
}

/// PPTX or ODP, or a clear error.
fn deck_format(ctx: &Ctx, blob: &Blob) -> Result<FormatId> {
    match ctx.format_of(blob)? {
        f if f == PPTX || f == ODP => Ok(f),
        other => Err(OxiError::unsupported(
            "E-SLIDES-FORMAT",
            format!("slides tools read PPTX and ODP decks, not {other}"),
        )
        .with_hint("convert the file to PPTX first, or use a tool from its own family")),
    }
}

fn decode_any(ctx: &Ctx, blob: &Blob, render_images: bool) -> Result<Decoded> {
    if deck_format(ctx, blob)? == ODP {
        odp::decode(ctx, blob.data.clone(), render_images)
    } else {
        pptx::decode(ctx, blob.data.clone(), render_images)
    }
}

fn txt(s: String) -> Value {
    Value::Bytes(Blob::new(s.into_bytes(), TXT))
}

// ------------------------------------------------------------------ codecs

/// Options of the deck decoders.
#[derive(ToolOptions, Debug)]
pub(crate) struct DecodeOpts {
    /// Include slides hidden in the slide show (they are left out by default, as PowerPoint prints)
    pub hidden: bool,
}

/// The drawn pages of a decoded deck: hidden slides are left out unless asked for.
fn shown_pages(ctx: &Ctx, decoded: Decoded, opts: &Options) -> Result<Value> {
    let include = DecodeOpts::from_options(opts)?.hidden;
    let Decoded { mut pages, slides } = decoded;
    if include || !slides.iter().any(|s| s.hidden) {
        return Ok(pages.into());
    }
    let hidden: Vec<String> = slides
        .iter()
        .enumerate()
        .filter(|(_, s)| s.hidden)
        .map(|(i, _)| (i + 1).to_string())
        .collect();
    if hidden.len() == pages.pages.len() {
        // Every slide is hidden: print them all rather than nothing.
        ctx.warn(
            "W-SLIDES-HIDDEN",
            "every slide is hidden; all of them were drawn",
        );
        return Ok(pages.into());
    }
    let mut flags = slides.iter().map(|s| s.hidden);
    pages.pages.retain(|_| !flags.next().unwrap_or(false));
    ctx.warn(
        "W-SLIDES-HIDDEN",
        format!(
            "hidden slide(s) {} left out; pass hidden=true to include them",
            hidden.join(", ")
        ),
    );
    Ok(pages.into())
}

/// `slides.decode.pptx`: PPTX to pages.
pub struct DecodePptx;

impl Tool for DecodePptx {
    fn id(&self) -> &'static str {
        "slides.decode.pptx"
    }
    fn summary(&self) -> &'static str {
        "Decode a PowerPoint deck into fixed-layout pages"
    }
    fn signature(&self) -> Signature {
        Signature::decode(PPTX, IrKind::Pages)
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        // Animations, transitions, effects and some geometry are not kept.
        Cost {
            time: 30,
            ..Cost::LOSSY
        }
    }
    fn options(&self) -> &'static oxi_core::OptionSchema {
        <DecodeOpts as oxi_core::options::ToolOptions>::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let blob = one_blob(ctx, inputs)?;
        Ok(vec![shown_pages(
            ctx,
            pptx::decode(ctx, blob.data, true)?,
            opts,
        )?])
    }
}

/// `slides.decode.odp`: ODP to pages.
pub struct DecodeOdp;

impl Tool for DecodeOdp {
    fn id(&self) -> &'static str {
        "slides.decode.odp"
    }
    fn summary(&self) -> &'static str {
        "Decode an OpenDocument presentation into fixed-layout pages"
    }
    fn signature(&self) -> Signature {
        Signature::decode(ODP, IrKind::Pages)
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost {
            time: 30,
            ..Cost::LOSSY
        }
    }
    fn options(&self) -> &'static oxi_core::OptionSchema {
        <DecodeOpts as oxi_core::options::ToolOptions>::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let blob = one_blob(ctx, inputs)?;
        Ok(vec![shown_pages(
            ctx,
            odp::decode(ctx, blob.data, true)?,
            opts,
        )?])
    }
}

// ------------------------------------------------------------------ text tools

/// `slides.extract-text`: all slide text, slide by slide.
pub struct ExtractText;

impl Tool for ExtractText {
    fn id(&self) -> &'static str {
        "slides.extract-text"
    }
    fn summary(&self) -> &'static str {
        "Extract the text of every slide as plain text, slide by slide"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Format(TXT), Role::Transform)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let blob = one_blob(ctx, inputs)?;
        let deck = decode_any(ctx, &blob, false)?;
        let mut out = String::new();
        for (i, s) in deck.slides.iter().enumerate() {
            out.push_str(&format!(
                "--- Slide {}{} ---\n",
                i + 1,
                if s.hidden { " (hidden)" } else { "" }
            ));
            for b in &s.blocks {
                for p in &b.paras {
                    if p.text.trim().is_empty() {
                        continue;
                    }
                    for line in p.text.split('\n') {
                        out.push_str(&" ".repeat(p.level as usize * 2));
                        out.push_str(line.trim_end());
                        out.push('\n');
                    }
                }
            }
            out.push('\n');
        }
        Ok(vec![txt(out)])
    }
}

/// `slides.extract-notes`: speaker notes, slide by slide.
pub struct ExtractNotes;

impl Tool for ExtractNotes {
    fn id(&self) -> &'static str {
        "slides.extract-notes"
    }
    fn summary(&self) -> &'static str {
        "Extract the speaker notes of every slide as plain text"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Format(TXT), Role::Transform)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let blob = one_blob(ctx, inputs)?;
        let deck = decode_any(ctx, &blob, false)?;
        let mut out = String::new();
        for (i, s) in deck.slides.iter().enumerate() {
            if let Some(n) = &s.notes {
                out.push_str(&format!("--- Slide {} ---\n{}\n\n", i + 1, n));
            }
        }
        if out.is_empty() {
            ctx.warn("W-SLIDES-NO-NOTES", "the deck has no speaker notes");
        }
        Ok(vec![txt(out)])
    }
}

/// `slides.extract-images`: the original image files used on slides.
pub struct ExtractImages;

impl Tool for ExtractImages {
    fn id(&self) -> &'static str {
        "slides.extract-images"
    }
    fn summary(&self) -> &'static str {
        "Extract the original image files used on the slides"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform).many_out()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let blob = one_blob(ctx, inputs)?;
        let media = if deck_format(ctx, &blob)? == ODP {
            odp::media(ctx, blob.data)?
        } else {
            pptx::media(ctx, blob.data)?
        };
        if media.is_empty() {
            return Err(OxiError::usage(
                "E-SLIDES-NO-IMAGES",
                "the deck contains no images",
            ));
        }
        let total = media.len() as u64;
        let mut out = Vec::with_capacity(media.len());
        for (i, m) in media.into_iter().enumerate() {
            ctx.progress(i as u64, total, "file");
            let file = m
                .part
                .rsplit('/')
                .next()
                .unwrap_or(&m.part)
                .replace(' ', "_");
            let name = format!("slide-{:03}-{file}", m.slide);
            let blob = match FormatId::from_file_name(&name) {
                Some(f) => Blob::new(m.data, f),
                None => Blob::unknown(m.data),
            };
            out.push(Value::Bytes(blob.named(name)));
        }
        Ok(out)
    }
}

/// `slides.outline`: titles and bullet structure as Markdown.
pub struct Outline;

impl Tool for Outline {
    fn id(&self) -> &'static str {
        "slides.outline"
    }
    fn summary(&self) -> &'static str {
        "Export slide titles and bullet structure as a Markdown outline"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Format(MARKDOWN), Role::Transform)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let blob = one_blob(ctx, inputs)?;
        let deck = decode_any(ctx, &blob, false)?;
        let mut md = String::new();
        if let Some(t) = &deck.pages.meta.title {
            md.push_str(&format!("# {}\n\n", t.trim()));
        }
        for (i, s) in deck.slides.iter().enumerate() {
            let title = s
                .title()
                .map(|t| t.replace('\n', " "))
                .unwrap_or_else(|| format!("Slide {}", i + 1));
            md.push_str(&format!("## {}. {}\n\n", i + 1, title));
            let mut any = false;
            for b in s.blocks.iter().filter(|b| b.kind == BlockKind::Body) {
                for p in b.paras.iter().filter(|p| !p.text.trim().is_empty()) {
                    md.push_str(&"  ".repeat(p.level as usize));
                    md.push_str("- ");
                    md.push_str(p.text.replace('\n', " ").trim());
                    md.push('\n');
                    any = true;
                }
            }
            if any {
                md.push('\n');
            }
        }
        Ok(vec![Value::Bytes(Blob::new(md.into_bytes(), MARKDOWN))])
    }
}

/// `slides.merge`: concatenate PPTX decks into one valid package.
pub struct Merge;

impl Tool for Merge {
    fn id(&self) -> &'static str {
        "slides.merge"
    }
    fn summary(&self) -> &'static str {
        "Merge PPTX decks into one, keeping each deck's layouts and masters"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Format(PPTX)).many_in()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let mut decks: Vec<Bytes> = Vec::with_capacity(inputs.len());
        for v in inputs {
            let b = v.into_blob()?;
            ctx.limits.check_input(b.data.len() as u64)?;
            decks.push(b.data);
        }
        let bytes = merge::merge(ctx, decks)?;
        Ok(vec![Value::Bytes(
            Blob::new(bytes, PPTX).named("merged.pptx"),
        )])
    }
}

/// `slides.stats`: counts of slides, words, images and other objects.
pub struct Stats;

impl Tool for Stats {
    fn id(&self) -> &'static str {
        "slides.stats"
    }
    fn summary(&self) -> &'static str {
        "Report slide, word, image, table and notes counts of a deck"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Data), Role::Inspect)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let blob = one_blob(ctx, inputs)?;
        let deck = decode_any(ctx, &blob, false)?;
        let mut words = 0usize;
        let mut chars = 0usize;
        let mut paras = 0usize;
        let mut notes_words = 0usize;
        let sum = |f: fn(&model::SlideInfo) -> usize| deck.slides.iter().map(f).sum::<usize>();
        let images = sum(|s| s.images);
        let tables = sum(|s| s.tables);
        let charts = sum(|s| s.charts);
        let objects = sum(|s| s.objects);
        let shapes = sum(|s| s.shapes);
        for s in &deck.slides {
            for b in &s.blocks {
                for p in &b.paras {
                    if p.text.trim().is_empty() {
                        continue;
                    }
                    paras += 1;
                    words += p.text.split_whitespace().count();
                    chars += p.text.chars().filter(|c| !c.is_whitespace()).count();
                }
            }
            if let Some(n) = &s.notes {
                notes_words += n.split_whitespace().count();
            }
        }
        let n = |v: usize| Data::Int(i64::try_from(v).unwrap_or(i64::MAX));
        let (w, h) = deck
            .pages
            .pages
            .first()
            .map_or((0.0, 0.0), |p| (p.content.width, p.content.height));
        let mut obj = vec![
            ("slides".to_string(), n(deck.slides.len())),
            (
                "hidden_slides".to_string(),
                n(deck.slides.iter().filter(|s| s.hidden).count()),
            ),
            ("width_pt".to_string(), Data::Float(f64::from(w))),
            ("height_pt".to_string(), Data::Float(f64::from(h))),
            ("paragraphs".to_string(), n(paras)),
            ("words".to_string(), n(words)),
            ("characters".to_string(), n(chars)),
            ("images".to_string(), n(images)),
            ("tables".to_string(), n(tables)),
            ("charts".to_string(), n(charts)),
            ("embedded_objects".to_string(), n(objects)),
            ("shapes".to_string(), n(shapes)),
            (
                "notes_slides".to_string(),
                n(deck.slides.iter().filter(|s| s.notes.is_some()).count()),
            ),
            ("notes_words".to_string(), n(notes_words)),
        ];
        let meta = &deck.pages.meta;
        let text = |v: &Option<String>| v.clone().map_or(Data::Null, Data::String);
        obj.push(("title".to_string(), text(&meta.title)));
        obj.push(("author".to_string(), text(&meta.author)));
        Ok(vec![Data::Object(obj).into()])
    }
}

#[cfg(test)]
mod tests;
