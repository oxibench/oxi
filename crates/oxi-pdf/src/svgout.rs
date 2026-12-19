//! Vector `PDF → SVG`.
//!
//! A [`hayro_interpret::Device`] turns each page's paths, glyph outlines and
//! images into SVG. Text is outlined, so the drawing stays crisp without the
//! PDF's fonts installed on the machine. Patterns, soft masks and non-normal
//! blend modes are approximated and reported as `W-PDF-SVG-LOSSY`.

use crate::pngbytes;
use crate::util::{self, load_input, pages, parse_pages};
use hayro::hayro_interpret::font::Glyph;
use hayro::hayro_interpret::{
    BlendMode, ClipPath, Context, Device, DrawMode, DrawProps, FillRule, Image, ImageData,
    ImageDrawProps, InterpreterCache, LumaData, Paint, StrokeProps, TransformExt, interpret_page,
};
use hayro::hayro_syntax::Pdf;
use hayro::kurbo::{Affine, BezPath, Cap, Join};
use lopdf::Document;
use oxi_core::format::{PDF, SVG};
use oxi_core::{Blob, Cost, Ctx, Kind, OxiError, Result, Role, Signature, ToolOptions, Value};

const PDF_KIND: Kind = Kind::Format(PDF);
const SVG_KIND: Kind = Kind::Format(SVG);

fn fmt_num(v: f64) -> String {
    if !v.is_finite() || v == 0.0 {
        return "0".into();
    }
    let q = (v * 10_000.0).round() / 10_000.0;
    if q == 0.0 {
        return "0".into();
    }
    let s = format!("{q:.4}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s.is_empty() || s == "-" {
        "0".into()
    } else {
        s.to_string()
    }
}

fn xml_text(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn b64(data: &[u8]) -> String {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    let mut i = 0;
    while i + 3 <= data.len() {
        let (Some(&a), Some(&b), Some(&c)) = (data.get(i), data.get(i + 1), data.get(i + 2)) else {
            break;
        };
        let n = (u32::from(a) << 16) | (u32::from(b) << 8) | u32::from(c);
        for shift in [18, 12, 6, 0] {
            let idx = ((n >> shift) & 63) as usize;
            out.push(T.get(idx).copied().unwrap_or(b'A') as char);
        }
        i += 3;
    }
    let rest = data.get(i..).unwrap_or(&[]);
    if let Some(&a) = rest.first()
        && rest.len() == 1
    {
        let n = u32::from(a) << 16;
        out.push(T.get(((n >> 18) & 63) as usize).copied().unwrap_or(b'A') as char);
        out.push(T.get(((n >> 12) & 63) as usize).copied().unwrap_or(b'A') as char);
        out.push('=');
        out.push('=');
    } else if let Some((&a, &b)) = rest.first().zip(rest.get(1)) {
        let n = (u32::from(a) << 16) | (u32::from(b) << 8);
        out.push(T.get(((n >> 18) & 63) as usize).copied().unwrap_or(b'A') as char);
        out.push(T.get(((n >> 12) & 63) as usize).copied().unwrap_or(b'A') as char);
        out.push(T.get(((n >> 6) & 63) as usize).copied().unwrap_or(b'A') as char);
        out.push('=');
    }
    out
}

fn finite_affine(t: Affine) -> bool {
    t.as_coeffs().iter().all(|c| c.is_finite())
}

fn matrix_attr(t: Affine) -> String {
    let [a, b, c, d, e, f] = t.as_coeffs();
    format!(
        "matrix({} {} {} {} {} {})",
        fmt_num(a),
        fmt_num(b),
        fmt_num(c),
        fmt_num(d),
        fmt_num(e),
        fmt_num(f)
    )
}

fn rgba_of(paint: &Paint<'_>) -> ([u8; 4], bool) {
    match paint {
        Paint::Color(c) => {
            let [r, g, b, a] = c.to_rgba().components();
            let ch = |v: f32| {
                if !v.is_finite() {
                    0
                } else {
                    (v.clamp(0.0, 1.0) * 255.0).round() as u8
                }
            };
            ([ch(r), ch(g), ch(b), ch(a)], false)
        }
        Paint::Pattern(_) => ([0x80, 0x80, 0x80, 0xff], true),
    }
}

fn css(rgba: [u8; 4]) -> (String, String) {
    let hex = format!("#{:02x}{:02x}{:02x}", rgba[0], rgba[1], rgba[2]);
    let op = if rgba[3] == 255 {
        String::new()
    } else {
        fmt_num(f64::from(rgba[3]) / 255.0)
    };
    (hex, op)
}

fn cap_name(c: Cap) -> &'static str {
    match c {
        Cap::Butt => "butt",
        Cap::Square => "square",
        Cap::Round => "round",
    }
}

fn join_name(j: Join) -> &'static str {
    match j {
        Join::Bevel => "bevel",
        Join::Miter => "miter",
        Join::Round => "round",
    }
}

enum Frame {
    Group(bool),
    Clip,
}

struct SvgDevice<'a> {
    ctx: &'a Ctx,
    body: String,
    defs: String,
    clips: u32,
    draws: u64,
    stack: Vec<Frame>,
    lossy: bool,
    error: Option<OxiError>,
}

impl<'a> SvgDevice<'a> {
    fn new(ctx: &'a Ctx) -> Self {
        Self {
            ctx,
            body: String::new(),
            defs: String::new(),
            clips: 0,
            draws: 0,
            stack: Vec::new(),
            lossy: false,
            error: None,
        }
    }

    fn fail(&mut self, err: OxiError) {
        if self.error.is_none() {
            self.error = Some(err);
        }
    }

    fn alive(&mut self) -> bool {
        if self.error.is_some() {
            return false;
        }
        if let Err(e) = self.ctx.check_cancelled() {
            self.fail(e);
            return false;
        }
        self.draws += 1;
        if let Err(e) = self.ctx.limits.check_entries(self.draws) {
            self.fail(e);
            return false;
        }
        if let Err(e) = self.ctx.limits.check_depth(self.stack.len() as u32) {
            self.fail(e);
            return false;
        }
        true
    }

    fn emit_path(&mut self, path: &BezPath, transform: Affine, paint: &Paint<'_>, mode: &DrawMode) {
        if !self.alive() {
            return;
        }
        if path.is_empty() || !finite_affine(transform) {
            return;
        }
        let (rgba, pattern) = rgba_of(paint);
        if pattern {
            self.lossy = true;
        }
        let (fill_rule, stroke) = match mode {
            DrawMode::Invisible => return,
            DrawMode::Fill(rule) => (Some(*rule), None),
            DrawMode::Stroke(stroke) => (None, Some(stroke)),
            DrawMode::FillAndStroke(rule, stroke) => (Some(*rule), Some(stroke)),
        };
        let d = xml_text(&path.to_svg());
        if d.is_empty() {
            return;
        }
        let (hex, op) = css(rgba);
        let mut attrs = format!("d=\"{d}\"");
        if let Some(rule) = fill_rule {
            attrs.push_str(&format!(" fill=\"{hex}\""));
            if !op.is_empty() {
                attrs.push_str(&format!(" fill-opacity=\"{op}\""));
            }
            if rule == FillRule::EvenOdd {
                attrs.push_str(" fill-rule=\"evenodd\"");
            }
        } else {
            attrs.push_str(" fill=\"none\"");
        }
        if let Some(stroke) = stroke {
            attrs.push_str(&stroke_attrs(stroke, &hex, &op));
        }
        let tf = matrix_attr(transform);
        self.body
            .push_str(&format!("<g transform=\"{tf}\"><path {attrs}/></g>\n"));
    }

    fn finish(mut self, width: f32, height: f32) -> Result<String> {
        if let Some(err) = self.error.take() {
            return Err(err);
        }
        while self.stack.pop().is_some() {
            self.body.push_str("</g>\n");
            self.lossy = true;
        }
        let defs = if self.defs.is_empty() {
            String::new()
        } else {
            format!("<defs>\n{}</defs>\n", self.defs)
        };
        Ok(format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}pt\" height=\"{}pt\" viewBox=\"0 0 {} {}\">\n{defs}{}</svg>\n",
            fmt_num(f64::from(width)),
            fmt_num(f64::from(height)),
            fmt_num(f64::from(width)),
            fmt_num(f64::from(height)),
            self.body
        ))
    }
}

fn stroke_attrs(stroke: &StrokeProps, hex: &str, op: &str) -> String {
    let width = if stroke.line_width.is_finite() && stroke.line_width > 0.0 {
        f64::from(stroke.line_width)
    } else {
        0.5
    };
    let mut attrs = format!(
        " stroke=\"{hex}\" stroke-width=\"{}\" stroke-linecap=\"{}\" stroke-linejoin=\"{}\"",
        fmt_num(width),
        cap_name(stroke.line_cap),
        join_name(stroke.line_join)
    );
    if !op.is_empty() {
        attrs.push_str(&format!(" stroke-opacity=\"{op}\""));
    }
    if stroke.miter_limit.is_finite() {
        attrs.push_str(&format!(
            " stroke-miterlimit=\"{}\"",
            fmt_num(f64::from(stroke.miter_limit))
        ));
    }
    if !stroke.dash_array.is_empty() {
        let dash = stroke
            .dash_array
            .iter()
            .map(|v| fmt_num(f64::from(*v)))
            .collect::<Vec<_>>()
            .join(" ");
        attrs.push_str(&format!(
            " stroke-dasharray=\"{dash}\" stroke-dashoffset=\"{}\"",
            fmt_num(f64::from(stroke.dash_offset))
        ));
    }
    attrs
}

impl<'a> Device<'a> for SvgDevice<'_> {
    fn draw_path(&mut self, path: &BezPath, props: DrawProps<'a>, mode: &DrawMode) {
        self.emit_path(path, props.transform, &props.paint, mode);
    }

    fn push_clip_path(&mut self, clip: &ClipPath) {
        if !self.alive() {
            return;
        }
        self.clips += 1;
        let id = self.clips;
        let rule = if clip.fill == FillRule::EvenOdd {
            " fill-rule=\"evenodd\""
        } else {
            ""
        };
        let d = xml_text(&clip.path.to_svg());
        self.defs.push_str(&format!(
            "<clipPath id=\"c{id}\"><path d=\"{d}\"{rule}/></clipPath>\n"
        ));
        self.body
            .push_str(&format!("<g clip-path=\"url(#c{id})\">\n"));
        self.stack.push(Frame::Clip);
    }

    fn push_transparency_group(
        &mut self,
        opacity: f32,
        mask: Option<hayro::hayro_interpret::SoftMask<'a>>,
        blend: BlendMode,
        _isolated: bool,
        _knockout: bool,
    ) {
        if !self.alive() {
            return;
        }
        if mask.is_some() || blend != BlendMode::Normal {
            self.lossy = true;
        }
        let open = opacity < 0.999 || mask.is_some() || blend != BlendMode::Normal;
        if open {
            let op = if opacity.is_finite() {
                opacity.clamp(0.0, 1.0)
            } else {
                1.0
            };
            self.body
                .push_str(&format!("<g opacity=\"{}\">\n", fmt_num(f64::from(op))));
        }
        self.stack.push(Frame::Group(open));
    }

    fn draw_glyph_run(
        &mut self,
        glyph_run: &hayro::hayro_interpret::font::GlyphRun<'_, 'a>,
        props: DrawProps<'a>,
        mode: &DrawMode,
    ) {
        if matches!(mode, DrawMode::Invisible) || !self.alive() {
            return;
        }
        for glyph in glyph_run.glyphs() {
            if self.error.is_some() {
                return;
            }
            match &**glyph {
                Glyph::Outline(outline) => {
                    let path = outline.outline();
                    if path.elements().is_empty() {
                        continue;
                    }
                    let transform = props.transform * glyph.transform();
                    self.emit_path(&path, transform, &props.paint, mode);
                }
                Glyph::Type3(type3) => {
                    type3.interpret(self, props.transform, glyph.transform(), &props.paint);
                }
            }
        }
    }

    fn draw_image(&mut self, image: Image<'a, '_>, props: ImageDrawProps<'a>) {
        if !self.alive() {
            return;
        }
        if props.soft_mask.is_some() || props.blend_mode != BlendMode::Normal {
            self.lossy = true;
        }
        if !finite_affine(props.transform) {
            self.lossy = true;
            return;
        }
        match image {
            Image::Stencil(_) => self.lossy = true,
            Image::Raster(raster) => {
                let w = raster.width();
                let h = raster.height();
                if let Err(e) = self.ctx.limits.check_pixels(w.max(1), h.max(1), 1) {
                    self.fail(e);
                    return;
                }
                let mut png: Option<(Vec<u8>, f32, f32, u32, u32)> = None;
                raster.with_rgba(
                    |data, alpha| {
                        let (sx, sy) = data.scale_factors();
                        let (dw, dh) = (data.width(), data.height());
                        if let Ok(bytes) = raster_png(&data, alpha.as_ref()) {
                            png = Some((bytes, sx, sy, dw, dh));
                        }
                    },
                    None,
                );
                let Some((bytes, sx, sy, dw, dh)) = png else {
                    self.lossy = true;
                    return;
                };
                // The interpreter's transform maps the decoded image's pixel grid (dw x dh, scaled
                // by the decoder's factors) onto the page, so the <image> spans dw x dh units.
                let transform =
                    props.transform * Affine::scale_non_uniform(f64::from(sx), f64::from(sy));
                let href = b64(&bytes);
                self.body.push_str(&format!(
                    "<image transform=\"{}\" x=\"0\" y=\"0\" width=\"{dw}\" height=\"{dh}\" href=\"data:image/png;base64,{href}\" preserveAspectRatio=\"none\"/>\n",
                    matrix_attr(transform)
                ));
            }
        }
    }

    fn pop_clip(&mut self) {
        match self.stack.pop() {
            Some(Frame::Clip) => self.body.push_str("</g>\n"),
            Some(other) => {
                self.stack.push(other);
                self.lossy = true;
            }
            None => self.lossy = true,
        }
    }

    fn pop_transparency_group(&mut self) {
        match self.stack.pop() {
            Some(Frame::Group(true)) => self.body.push_str("</g>\n"),
            Some(Frame::Group(false)) => {}
            Some(other) => {
                self.stack.push(other);
                self.lossy = true;
            }
            None => self.lossy = true,
        }
    }
}

fn raster_png(image: &ImageData, alpha: Option<&LumaData>) -> Result<Vec<u8>> {
    let w = image.width();
    let h = image.height();
    let n = (w as usize).saturating_mul(h as usize);
    let mut rgba = Vec::new();
    match image {
        ImageData::Rgb(d) => {
            if d.data.len() < n.saturating_mul(3) {
                return Err(util::corrupt("SVG", "an image was shorter than its size"));
            }
            rgba.reserve(n.saturating_mul(4));
            for (i, px) in d.data.as_chunks::<3>().0.iter().take(n).enumerate() {
                let a = alpha.and_then(|m| m.data.get(i).copied()).unwrap_or(255);
                rgba.extend_from_slice(&[px[0], px[1], px[2], a]);
            }
        }
        ImageData::Luma(d) => {
            if d.data.len() < n {
                return Err(util::corrupt("SVG", "an image was shorter than its size"));
            }
            rgba.reserve(n.saturating_mul(4));
            for (i, g) in d.data.iter().take(n).enumerate() {
                let a = alpha.and_then(|m| m.data.get(i).copied()).unwrap_or(255);
                rgba.extend_from_slice(&[*g, *g, *g, a]);
            }
        }
    }
    pngbytes::encode_rgba(w, h, &rgba)
}

fn page_svg<'a>(
    ctx: &Ctx,
    page: &hayro::hayro_syntax::page::Page<'a>,
    cache: &InterpreterCache<'a>,
) -> Result<(String, bool)> {
    let (w, h) = page.render_dimensions();
    if !(w.is_finite() && h.is_finite() && w >= 1.0 && h >= 1.0) {
        return Err(util::corrupt("SVG", "page has no area"));
    }
    let transform = page.initial_transform(true).to_kurbo();
    let target = hayro::kurbo::Rect::new(0.0, 0.0, f64::from(w), f64::from(h));
    let mut state = Context::new(
        transform,
        target,
        cache,
        page.xref(),
        crate::rasterize::interpreter_settings(),
    );
    let mut device = SvgDevice::new(ctx);
    util::guarded("converting a page to SVG", || {
        interpret_page(page, &mut state, &mut device);
    })?;
    let lossy = device.lossy;
    let svg = device.finish(w, h)?;
    Ok((svg, lossy))
}

fn pages_to_svg(ctx: &Ctx, doc: &mut Document, picks: &[usize]) -> Result<Vec<(usize, Vec<u8>)>> {
    ctx.limits.check_pages(picks.len() as u64)?;
    let mut bytes = Vec::new();
    util::guarded("preparing the file for SVG", || doc.save_to(&mut bytes))?
        .map_err(util::write_err)?;
    let pdf = util::guarded("opening the file for SVG", || Pdf::new(bytes))?
        .map_err(|_| util::corrupt("SVG", "the converter could not open this PDF"))?;
    ctx.limits.check_pages(pdf.pages().len() as u64)?;
    let cache = InterpreterCache::new();
    let mut out = Vec::with_capacity(picks.len());
    let mut lossy = false;
    for (k, &i) in picks.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, picks.len() as u64, "page");
        let Some(page) = pdf.pages().get(i) else {
            return Err(util::corrupt(
                "SVG",
                format!("page {} could not be read", i + 1),
            ));
        };
        let (svg, page_lossy) = page_svg(ctx, page, &cache).map_err(|e| e.at_page(i as u64 + 1))?;
        lossy |= page_lossy;
        out.push((i, svg.into_bytes()));
    }
    if lossy {
        ctx.warn(
            "W-PDF-SVG-LOSSY",
            "a pattern, soft mask, stencil or blend mode was approximated in the SVG",
        );
    }
    Ok(out)
}

fn blob(page: usize, svg: Vec<u8>) -> Value {
    Value::Bytes(Blob::new(svg, SVG).named(format!("page-{page:03}.svg")))
}

/// Options for `pdf.to-svg`.
#[derive(ToolOptions, Debug)]
pub struct ToSvgOpts {
    /// Pages to convert, such as `1-3,7` (default all)
    #[opt(positional)]
    pages: Option<String>,
}

pdf_tool! {
    /// `pdf.convert.pdf-svg`: the first page as crisp vector SVG.
    ConvertPdfSvg {
        id: "pdf.convert.pdf-svg",
        summary: "Convert the first page to a vector SVG",
        signature: Signature::new(PDF_KIND, SVG_KIND, Role::Convert),
        options: (),
        run: convert_svg,
        cost: Cost { lossy: false, time: 25, memory: 0 },
    }
}

fn convert_svg(ctx: &Ctx, inputs: Vec<Value>, (): ()) -> Result<Vec<Value>> {
    let (mut doc, _) = load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    if all.is_empty() {
        return Err(util::corrupt("SVG", "the PDF has no pages"));
    }
    if all.len() > 1 {
        ctx.warn(
            "W-PDF-FIRST-PAGE-ONLY",
            format!(
                "only the first of {} pages was converted; use pdf.to-svg for every page",
                all.len()
            ),
        );
    }
    let mut out = pages_to_svg(ctx, &mut doc, &[0])?;
    let Some((_, svg)) = out.pop() else {
        return Err(util::corrupt("SVG", "nothing was converted"));
    };
    Ok(vec![blob(1, svg)])
}

pdf_tool! {
    /// `pdf.to-svg`: every selected page as its own SVG file.
    ToSvg {
        id: "pdf.to-svg",
        summary: "Convert pages to vector SVG files (page-001.svg, page-002.svg, ...)",
        signature: Signature::new(PDF_KIND, SVG_KIND, Role::Transform).many_out(),
        options: ToSvgOpts,
        run: to_svg,
        cost: Cost { lossy: false, time: 25, memory: 0 },
    }
}

fn to_svg(ctx: &Ctx, inputs: Vec<Value>, o: ToSvgOpts) -> Result<Vec<Value>> {
    let (mut doc, _) = load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let picks = parse_pages(o.pages.as_deref(), all.len())?;
    Ok(pages_to_svg(ctx, &mut doc, &picks)?
        .into_iter()
        .map(|(i, svg)| blob(i + 1, svg))
        .collect())
}
