//! Structural tools: merge, split, reorder, rotate, crop, extract pages,
//! linearize and compress.

use crate::image::{self, Stored};
use crate::interp;
use crate::util::{self, PageRef, load, output, pages, parse_pages, pdf_value, usage};
use lopdf::{Dictionary, Document, Object, ObjectId};
use oxi_core::format::{JPEG, PDF};
use oxi_core::{Ctx, Kind, Result, Signature, ToolOptions, Value};
use std::collections::{BTreeMap, BTreeSet};

const PDF_KIND: Kind = Kind::Format(PDF);

fn progress(ctx: &Ctx, done: usize, total: usize) -> Result<()> {
    ctx.check_cancelled()?;
    ctx.progress(done as u64, total as u64, "page");
    Ok(())
}

// ---------------------------------------------------------------- merge

pdf_tool! {
    /// `pdf.merge`: concatenate PDFs.
    Merge {
        id: "pdf.merge",
        summary: "Concatenate PDFs in the order given",
        signature: Signature::transform(PDF_KIND).many_in(),
        options: (),
        run: merge,
    }
}

/// Give every object of `doc` a new number starting at `start`; returns the map.
pub(crate) fn renumber(doc: &mut Document, start: u32) -> BTreeMap<ObjectId, ObjectId> {
    let mut map = BTreeMap::new();
    let mut next = start;
    for id in doc.objects.keys() {
        map.insert(*id, (next, 0));
        next = next.saturating_add(1);
    }
    let objects = std::mem::take(&mut doc.objects);
    let mut f = |o: &mut Object| {
        if let Object::Reference(r) = o {
            *r = map.get(r).copied().unwrap_or((0, 65_535));
        }
    };
    for (id, mut obj) in objects {
        util::visit_mut(&mut obj, 0, &mut f);
        if let Some(new) = map.get(&id) {
            doc.objects.insert(*new, obj);
        }
    }
    let mut trailer = Object::Dictionary(std::mem::take(&mut doc.trailer));
    util::visit_mut(&mut trailer, 0, &mut f);
    if let Object::Dictionary(t) = trailer {
        doc.trailer = t;
    }
    doc.max_id = next.saturating_sub(1);
    map
}

fn merge(ctx: &Ctx, inputs: Vec<Value>, _: ()) -> Result<Vec<Value>> {
    let total = inputs.len();
    let mut out = Document::with_version("1.4");
    let mut kids = Vec::new();
    let mut fields = Vec::new();
    let mut name = None;
    for (k, value) in inputs.into_iter().enumerate() {
        ctx.check_cancelled()?;
        let blob = value.into_blob()?;
        if name.is_none() {
            name = blob.name.clone();
        }
        let mut doc = load(ctx, &blob.data).map_err(|e| {
            e.in_file(
                blob.name
                    .clone()
                    .unwrap_or_else(|| format!("input {}", k + 1)),
            )
        })?;
        let list = pages(ctx, &doc)?;
        ctx.limits
            .check_pages((kids.len() as u64).saturating_add(list.len() as u64))?;
        util::flatten_inherited(&mut doc, &list);
        let map = renumber(&mut doc, out.max_id.saturating_add(1));
        if doc.version > out.version {
            out.version = doc.version.clone();
        }
        if let Some(af) = doc
            .catalog()
            .ok()
            .and_then(|c| util::get_dict(&doc, c, b"AcroForm"))
            .and_then(|af| util::get_array(&doc, af, b"Fields"))
        {
            fields.extend(af.iter().cloned());
        }
        for p in &list {
            if let Some(new) = map.get(&p.id) {
                kids.push(*new);
            }
        }
        out.max_id = doc.max_id;
        out.objects.extend(doc.objects);
        ctx.progress((k + 1) as u64, total as u64, "file");
    }
    let root = out.new_object_id();
    for id in &kids {
        if let Ok(d) = out.get_dictionary_mut(*id) {
            d.set("Parent", Object::Reference(root));
        }
    }
    let mut tree = Dictionary::new();
    tree.set("Type", Object::Name(b"Pages".to_vec()));
    tree.set("Count", kids.len() as i64);
    tree.set(
        "Kids",
        kids.iter()
            .map(|id| Object::Reference(*id))
            .collect::<Vec<_>>(),
    );
    out.objects.insert(root, Object::Dictionary(tree));
    let mut catalog = Dictionary::new();
    catalog.set("Type", Object::Name(b"Catalog".to_vec()));
    catalog.set("Pages", Object::Reference(root));
    if !fields.is_empty() {
        let mut af = Dictionary::new();
        af.set("Fields", fields);
        af.set("NeedAppearances", true);
        catalog.set("AcroForm", af);
    }
    let catalog = out.add_object(catalog);
    out.trailer.set("Root", Object::Reference(catalog));
    out.prune_objects();
    output(ctx, &mut out, None)
}

// ---------------------------------------------------------------- split

/// Options for `pdf.split`.
#[derive(ToolOptions, Debug)]
pub struct SplitOpts {
    /// Page selections, one output each (such as `1-3` and `4-6`); default one file per page
    ranges: Vec<String>,
    /// Split into chunks of this many pages
    #[opt(range = 1..=100000)]
    every: Option<u32>,
}

pdf_tool! {
    /// `pdf.split`: one PDF per page, per range, or per N pages.
    Split {
        id: "pdf.split",
        summary: "Split a PDF into one file per page, per range or every N pages",
        signature: Signature::transform(PDF_KIND).many_out(),
        options: SplitOpts,
        run: split,
    }
}

fn subset(ctx: &Ctx, doc: &Document, all: &[PageRef], picks: &[usize]) -> Result<Vec<u8>> {
    let mut copy = doc.clone();
    let ids: Vec<ObjectId> = picks
        .iter()
        .filter_map(|&i| all.get(i).map(|p| p.id))
        .collect();
    util::set_page_tree(&mut copy, all, &ids)?;
    util::save(ctx, &mut copy)
}

fn split(ctx: &Ctx, inputs: Vec<Value>, o: SplitOpts) -> Result<Vec<Value>> {
    let (doc, _) = util::load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let n = all.len();
    let groups: Vec<Vec<usize>> = if !o.ranges.is_empty() {
        o.ranges
            .iter()
            .map(|r| parse_pages(Some(r), n))
            .collect::<Result<_>>()?
    } else if let Some(every) = o.every {
        let every = every.max(1) as usize;
        (0..n)
            .collect::<Vec<_>>()
            .chunks(every)
            .map(<[usize]>::to_vec)
            .collect()
    } else {
        (0..n).map(|i| vec![i]).collect()
    };
    let width = n.to_string().len().max(3);
    let mut out = Vec::new();
    for (k, group) in groups.iter().enumerate() {
        progress(ctx, k + 1, groups.len())?;
        let unique: BTreeSet<usize> = group.iter().copied().collect();
        if unique.len() != group.len() {
            return Err(usage(
                "PAGE-RANGE",
                "a page appears twice in one split range",
            ));
        }
        let name = match (group.first(), group.last()) {
            (Some(a), Some(b)) if group.len() == 1 || a == b => {
                format!("page-{:0width$}.pdf", a + 1)
            }
            (Some(a), Some(b)) => format!("pages-{:0width$}-{:0width$}.pdf", a + 1, b + 1),
            _ => continue,
        };
        out.push(pdf_value(subset(ctx, &doc, &all, group)?, Some(name)));
    }
    Ok(out)
}

// ---------------------------------------------------------------- extract-pages

/// Options for `pdf.extract-pages`.
#[derive(ToolOptions, Debug)]
pub struct ExtractPagesOpts {
    /// Pages to keep, in order, such as `1-3,7`
    #[opt(positional, required)]
    pages: String,
}

pdf_tool! {
    /// `pdf.extract-pages`: a new PDF with the selected pages.
    ExtractPages {
        id: "pdf.extract-pages",
        summary: "Keep only the selected pages, in the order given",
        signature: Signature::transform(PDF_KIND),
        options: ExtractPagesOpts,
        run: extract_pages,
    }
}

fn extract_pages(ctx: &Ctx, inputs: Vec<Value>, o: ExtractPagesOpts) -> Result<Vec<Value>> {
    let (doc, name) = util::load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let picks = parse_pages(Some(&o.pages), all.len())?;
    if picks.iter().collect::<BTreeSet<_>>().len() != picks.len() {
        return Err(usage("PAGE-RANGE", "a page is selected twice"));
    }
    ctx.progress(all.len() as u64, all.len() as u64, "page");
    Ok(vec![pdf_value(subset(ctx, &doc, &all, &picks)?, name)])
}

// ---------------------------------------------------------------- reorder

/// Options for `pdf.reorder`.
#[derive(ToolOptions, Debug)]
pub struct ReorderOpts {
    /// New order such as `3,1,2`, or `reverse`; unlisted pages follow in their old order
    #[opt(positional, required)]
    order: String,
}

pdf_tool! {
    /// `pdf.reorder`: put pages in a new order.
    Reorder {
        id: "pdf.reorder",
        summary: "Reorder pages (a list such as 3,1,2 or `reverse`)",
        signature: Signature::transform(PDF_KIND),
        options: ReorderOpts,
        run: reorder,
    }
}

fn reorder(ctx: &Ctx, inputs: Vec<Value>, o: ReorderOpts) -> Result<Vec<Value>> {
    let (mut doc, name) = util::load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let n = all.len();
    let mut order = if o.order.trim().eq_ignore_ascii_case("reverse") {
        (0..n).rev().collect()
    } else {
        parse_pages(Some(&o.order), n)?
    };
    let listed: BTreeSet<usize> = order.iter().copied().collect();
    if listed.len() != order.len() {
        return Err(usage(
            "PAGE-RANGE",
            "a page is listed twice in the new order",
        ));
    }
    if listed.len() < n {
        ctx.warn(
            "W-PDF-REORDER-PARTIAL",
            "pages not listed keep their order after the listed ones",
        );
        order.extend((0..n).filter(|i| !listed.contains(i)));
    }
    let ids: Vec<ObjectId> = order
        .iter()
        .filter_map(|&i| all.get(i).map(|p| p.id))
        .collect();
    util::set_page_tree(&mut doc, &all, &ids)?;
    ctx.progress(n as u64, n as u64, "page");
    output(ctx, &mut doc, name)
}

// ---------------------------------------------------------------- rotate

/// Options for `pdf.rotate`.
#[derive(ToolOptions, Debug)]
pub struct RotateOpts {
    /// Clockwise angle: a multiple of 90
    #[opt(positional, default = 90, range = -270..=270)]
    angle: i64,
    /// Pages to rotate, such as `1-3,7` (default all)
    pages: Option<String>,
}

pdf_tool! {
    /// `pdf.rotate`: turn pages by multiples of 90 degrees.
    Rotate {
        id: "pdf.rotate",
        summary: "Rotate pages clockwise by 90, 180 or 270 degrees",
        signature: Signature::transform(PDF_KIND),
        options: RotateOpts,
        run: rotate,
    }
}

fn rotate(ctx: &Ctx, inputs: Vec<Value>, o: RotateOpts) -> Result<Vec<Value>> {
    if o.angle % 90 != 0 {
        return Err(usage(
            "OPTION",
            format!("angle {} is not a multiple of 90", o.angle),
        ));
    }
    let (mut doc, name) = util::load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let picks = parse_pages(o.pages.as_deref(), all.len())?;
    for (k, &i) in picks.iter().enumerate() {
        progress(ctx, k + 1, picks.len())?;
        let Some(p) = all.get(i) else { continue };
        let (_, current) = util::page_geometry(&doc, p);
        let new = (current + o.angle).rem_euclid(360);
        if let Ok(d) = doc.get_dictionary_mut(p.id) {
            d.set("Rotate", new);
        }
    }
    output(ctx, &mut doc, name)
}

// ---------------------------------------------------------------- crop

/// Options for `pdf.crop`.
#[derive(ToolOptions, Debug)]
pub struct CropOpts {
    /// Visible area as x,y,w,h in points from the bottom-left corner
    rect: Option<String>,
    /// Margins to cut in points: one value, or top,right,bottom,left
    #[opt(positional)]
    margin: Option<String>,
    /// Pages to crop, such as `1-3,7` (default all)
    pages: Option<String>,
}

pdf_tool! {
    /// `pdf.crop`: set the visible area of pages.
    Crop {
        id: "pdf.crop",
        summary: "Crop pages to a rectangle or by margins (sets the CropBox)",
        signature: Signature::transform(PDF_KIND),
        options: CropOpts,
        run: crop,
    }
}

fn crop(ctx: &Ctx, inputs: Vec<Value>, o: CropOpts) -> Result<Vec<Value>> {
    let rect = o.rect.as_deref().map(util::parse_rect).transpose()?;
    let margin = match o.margin.as_deref() {
        Some(m) => {
            let v = util::parse_numbers(m, "margin")?;
            Some(match v.as_slice() {
                [a] => [*a, *a, *a, *a],
                [v, h] => [*v, *h, *v, *h],
                [t, r, b, l] => [*t, *r, *b, *l],
                _ => {
                    return Err(usage(
                        "OPTION",
                        "margin takes one value or top,right,bottom,left",
                    ));
                }
            })
        }
        None => None,
    };
    if rect.is_none() && margin.is_none() {
        return Err(usage(
            "OPTION",
            "give a crop rectangle (--rect x,y,w,h) or --margin",
        ));
    }
    let (mut doc, name) = util::load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let picks = parse_pages(o.pages.as_deref(), all.len())?;
    for (k, &i) in picks.iter().enumerate() {
        progress(ctx, k + 1, picks.len())?;
        let Some(p) = all.get(i) else { continue };
        let (visible, _) = util::page_geometry(&doc, p);
        let mut b = match rect {
            Some(r) => util::intersect(r, visible),
            None => visible,
        };
        if let Some([t, r, bt, l]) = margin {
            b = [b[0] + l, b[1] + bt, b[2] - r, b[3] - t];
        }
        if b[2] - b[0] < 1.0 || b[3] - b[1] < 1.0 {
            return Err(usage(
                "OPTION",
                format!("cropping page {} leaves nothing visible", i + 1),
            ));
        }
        if let Ok(d) = doc.get_dictionary_mut(p.id) {
            d.set(
                "CropBox",
                b.iter().map(|v| util::real(*v)).collect::<Vec<_>>(),
            );
        }
    }
    output(ctx, &mut doc, name)
}

// ---------------------------------------------------------------- linearize

pdf_tool! {
    /// `pdf.linearize`: reorder the file for fast web view.
    Linearize {
        id: "pdf.linearize",
        summary: "Linearize for fast web view (first page first; hint tables are approximate)",
        signature: Signature::transform(PDF_KIND),
        options: (),
        run: linearize,
    }
}

fn linearize(ctx: &Ctx, inputs: Vec<Value>, _: ()) -> Result<Vec<Value>> {
    let (mut doc, name) = util::load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    let ids: Vec<ObjectId> = all.iter().map(|p| p.id).collect();
    util::set_page_tree(&mut doc, &all, &ids)?;
    if ctx.strip_metadata {
        doc.trailer.remove(b"Info");
        if let Ok(c) = doc.catalog_mut() {
            c.remove(b"Metadata");
        }
        doc.prune_objects();
    }
    let bytes = crate::linearize::write(ctx, &mut doc)?;
    Ok(vec![pdf_value(bytes, name)])
}

// ---------------------------------------------------------------- compress

/// Options for `pdf.compress`.
#[derive(ToolOptions, Debug)]
pub struct CompressOpts {
    /// JPEG quality for re-encoded images, 1-100
    #[opt(default = 75, range = 1..=100, alias = "q")]
    quality: u8,
    /// Downsample images placed above this resolution (dots per inch)
    #[opt(default = 150, range = 10..=2400)]
    max_dpi: u32,
}

pdf_tool! {
    /// `pdf.compress`: smaller files.
    Compress {
        id: "pdf.compress",
        summary: "Shrink a PDF: recompress streams, downsample large images, drop unused objects",
        signature: Signature::transform(PDF_KIND),
        options: CompressOpts,
        run: compress,
        cost: oxi_core::Cost::LOSSY,
    }
}

fn compress(ctx: &Ctx, inputs: Vec<Value>, o: CompressOpts) -> Result<Vec<Value>> {
    let (mut doc, name) = util::load_input(ctx, inputs)?;
    let all = pages(ctx, &doc)?;
    // Largest placed resolution of each image.
    let mut dpi: BTreeMap<ObjectId, f32> = BTreeMap::new();
    for (k, p) in all.iter().enumerate() {
        progress(ctx, k + 1, all.len())?;
        let scan = interp::scan_page(ctx, &doc, p, true)?;
        for img in scan.images {
            let (Some(id), (w, h)) = (img.id, img.pixels) else {
                continue;
            };
            let pw = (img.bbox[2] - img.bbox[0]).abs().max(0.01) / 72.0;
            let ph = (img.bbox[3] - img.bbox[1]).abs().max(0.01) / 72.0;
            let d = (w as f32 / pw).max(h as f32 / ph);
            let e = dpi.entry(id).or_insert(0.0);
            *e = e.max(d);
        }
    }
    let mut warned = false;
    for (id, placed_dpi) in dpi {
        ctx.check_cancelled()?;
        let Some(Object::Stream(stream)) = doc.objects.get(&id) else {
            continue;
        };
        if !image::is_image(&doc, stream)
            || stream.dict.has(b"ImageMask")
            || stream.dict.has(b"Decode")
        {
            continue;
        }
        let too_big = placed_dpi > o.max_dpi as f32 * 1.05;
        let stored = match image::read_image(ctx, &doc, stream) {
            Ok(s) => s,
            Err(_) => continue,
        };
        let is_jpeg = matches!(stored, Stored::Jpeg(_));
        if !too_big && !is_jpeg {
            continue;
        }
        let old_len = stream.content.len();
        let has_smask = stream.dict.has(b"SMask");
        let raster = match image::to_raster(ctx, stored) {
            Ok(r) => image::to_8bit(&r),
            Err(_) => {
                if !warned {
                    ctx.warn(
                        "W-PDF-NO-IMAGE-CODEC",
                        "no JPEG codec is registered; JPEG images were left as they are",
                    );
                    warned = true;
                }
                continue;
            }
        };
        let raster = if too_big {
            let scale = o.max_dpi as f32 / placed_dpi;
            image::downsample(
                &raster,
                (raster.width as f32 * scale).round() as u32,
                (raster.height as f32 * scale).round() as u32,
            )
        } else {
            raster
        };
        // Alpha stays in the existing SMask; encode colour only.
        let opaque = match raster.format {
            oxi_core::ir::PixelFormat::Rgba8 | oxi_core::ir::PixelFormat::La8 => {
                strip_alpha(&raster)
            }
            _ => raster,
        };
        let mut opts = serde_json::Map::new();
        opts.insert("quality".into(), serde_json::Value::from(o.quality));
        let encoded = ctx
            .convert_with(
                Value::Raster(std::sync::Arc::new(opaque.clone())),
                Kind::Format(JPEG),
                &opts,
            )
            .and_then(Value::into_blob);
        let replacement = match encoded {
            Ok(blob) => {
                let mut d = Dictionary::new();
                d.set("Type", Object::Name(b"XObject".to_vec()));
                d.set("Subtype", Object::Name(b"Image".to_vec()));
                d.set("Width", i64::from(opaque.width));
                d.set("Height", i64::from(opaque.height));
                let cs: &[u8] = if opaque.format.channels() == 3 {
                    b"DeviceRGB"
                } else {
                    b"DeviceGray"
                };
                d.set("ColorSpace", Object::Name(cs.to_vec()));
                d.set("BitsPerComponent", 8);
                d.set("Filter", Object::Name(b"DCTDecode".to_vec()));
                lopdf::Stream::new(d, blob.data.to_vec())
            }
            Err(_) if too_big && !has_smask => {
                if !warned {
                    ctx.warn(
                        "W-PDF-NO-IMAGE-CODEC",
                        "no JPEG encoder is registered; downsampled images were stored losslessly",
                    );
                    warned = true;
                }
                image::raster_to_xobject(ctx, &opaque)?.0
            }
            Err(_) => continue,
        };
        if replacement.content.len() >= old_len {
            continue;
        }
        if let Some(Object::Stream(s)) = doc.objects.get_mut(&id) {
            let smask = s.dict.get(b"SMask").ok().cloned();
            let mut new = replacement;
            if let Some(m) = smask {
                new.dict.set("SMask", m);
            }
            *s = new;
        }
    }
    // Recompress every other stream with Flate where that is smaller.
    let ids: Vec<ObjectId> = doc.objects.keys().copied().collect();
    for id in ids {
        let Some(Object::Stream(s)) = doc.objects.get(&id) else {
            continue;
        };
        let f = image::filters(&doc, &s.dict);
        let simple = f.iter().all(|n| {
            matches!(
                n.as_slice(),
                b"FlateDecode"
                    | b"Fl"
                    | b"LZWDecode"
                    | b"LZW"
                    | b"ASCIIHexDecode"
                    | b"AHx"
                    | b"ASCII85Decode"
                    | b"A85"
                    | b"RunLengthDecode"
                    | b"RL"
            )
        });
        if !simple
            || s.dict.has(b"DecodeParms")
            || s.dict.get(b"Type").and_then(Object::as_name).ok() == Some(b"XRef".as_slice())
        {
            continue;
        }
        let Ok(plain) = util::stream_data(ctx, s) else {
            continue;
        };
        let old = s.content.len();
        let mut fresh = lopdf::Stream::new(s.dict.clone(), plain.clone());
        fresh.dict.remove(b"Filter");
        let mut packed = util::compressed_stream(fresh.dict.clone(), plain);
        if !packed.dict.has(b"Filter") {
            packed = fresh;
        }
        if packed.content.len() < old || !f.is_empty() && f.iter().any(|n| n != b"FlateDecode") {
            doc.objects.insert(id, Object::Stream(packed));
        }
    }
    doc.prune_objects();
    let mut buf = Vec::new();
    let options = lopdf::SaveOptions::builder()
        .use_object_streams(true)
        .use_xref_streams(true)
        .build();
    if ctx.strip_metadata {
        doc.trailer.remove(b"Info");
        if let Ok(c) = doc.catalog_mut() {
            c.remove(b"Metadata");
        }
        doc.prune_objects();
    }
    util::guarded("writing the file", || {
        doc.save_with_options(&mut buf, options)
    })?
    .map_err(util::write_err)?;
    Ok(vec![pdf_value(buf, name)])
}

fn strip_alpha(r: &oxi_core::ir::Raster) -> oxi_core::ir::Raster {
    use oxi_core::ir::PixelFormat;
    let (ch, format) = match r.format {
        PixelFormat::Rgba8 => (4, PixelFormat::Rgb8),
        _ => (2, PixelFormat::L8),
    };
    let data = r
        .frames
        .first()
        .map(|f| f.data.as_slice())
        .unwrap_or_default();
    let out: Vec<u8> = data
        .chunks_exact(ch)
        .flat_map(|px| px.get(..ch - 1).unwrap_or_default().to_vec())
        .collect();
    oxi_core::ir::Raster::still(r.width, r.height, format, out)
}
