//! Tools that work on encoded image files: compress, strip and edit-exif.
//! They declare `Kind::Any` so they receive the file bytes, which lets strip
//! and edit-exif edit PNG, JPEG and WebP containers without touching pixels.

use crate::container::{self, Edit, MetaEdit};
use crate::encode::{self, Effort, Params, WRITABLE};
use oxi_core::format::{AVIF, GIF, JPEG, PNG, TIFF, WEBP};
use oxi_core::{
    Blob, Cost, Ctx, Family, FormatId, Kind, OptionSchema, Options, OxiError, ProbeReport, Result,
    Role, Signature, Tool, ToolOptions, Value,
};

fn file_sig() -> Signature {
    Signature::new(Kind::Any, Kind::Any, Role::Transform)
}

/// The input blob and its image format.
fn image_input(ctx: &Ctx, inputs: Vec<Value>) -> Result<(Blob, FormatId)> {
    let blob = crate::single(inputs)?.into_blob()?;
    let format = ctx.format_of(&blob)?;
    if format.info().map(|i| i.family) != Some(Family::Image) {
        return Err(OxiError::usage(
            "E-IMAGE-NOT-IMAGE",
            format!("`{format}` is not an image format"),
        ));
    }
    ctx.limits.check_input(blob.data.len() as u64)?;
    Ok((blob, format))
}

fn output(input: &Blob, data: Vec<u8>, format: FormatId) -> Value {
    let mut out = Blob::new(data, format);
    out.name = match (&input.name, input.format == Some(format)) {
        (Some(n), true) => Some(n.clone()),
        (Some(_), false) => input.stem().map(|s| format!("{s}.{}", format.extension())),
        (None, _) => None,
    };
    out.into()
}

fn writable(format: FormatId) -> Result<()> {
    if WRITABLE.contains(&format) {
        Ok(())
    } else {
        Err(OxiError::unsupported(
            "E-IMAGE-NO-ENCODER",
            format!("`{format}` images cannot be written by this build"),
        )
        .with_hint("pass format=png, jpeg, webp or avif to write another format"))
    }
}

// ---------------------------------------------------------------- compress

#[derive(ToolOptions)]
struct CompressOpts {
    /// Quality for lossy formats, 1 (smallest) to 100 (best)
    #[opt(range = 1..=100, alias = "q")]
    quality: Option<u8>,
    /// Target file size such as 200k, 1.5M or 50000 (bytes); lossy formats search for the best quality that fits
    target_size: Option<String>,
    /// Output format; default keeps the input format. `jpg` is accepted for JPEG.
    #[opt(choices = ["png", "jpeg", "jpg", "webp", "gif", "tiff", "bmp", "ico", "qoi", "avif"])]
    format: Option<String>,
}

fn parse_size(s: &str) -> Result<u64> {
    let t = s.trim().to_ascii_lowercase();
    let t = t.strip_suffix('b').unwrap_or(&t);
    let (num, mult) = if let Some(n) = t.strip_suffix('k') {
        (n, 1024.0)
    } else if let Some(n) = t.strip_suffix('m') {
        (n, 1024.0 * 1024.0)
    } else if let Some(n) = t.strip_suffix('g') {
        (n, 1024.0 * 1024.0 * 1024.0)
    } else {
        (t, 1.0)
    };
    num.trim()
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite() && *v > 0.0)
        .map(|v| (v * mult) as u64)
        .filter(|v| *v > 0)
        .ok_or_else(|| {
            OxiError::usage("E-IMAGE-SIZE", format!("`{s}` is not a size"))
                .with_hint("use bytes, or a number with k, M or G, such as 200k")
        })
}

/// `image.compress`.
pub(crate) struct Compress;

impl Tool for Compress {
    fn id(&self) -> &'static str {
        "image.compress"
    }
    fn summary(&self) -> &'static str {
        "Re-encode an image file smaller: toward a quality or a target size"
    }
    fn signature(&self) -> Signature {
        file_sig()
    }
    fn options(&self) -> &'static OptionSchema {
        CompressOpts::schema()
    }
    fn estimate(&self, _: Option<&ProbeReport>) -> Cost {
        Cost::LOSSY
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = CompressOpts::from_options(opts)?;
        let (blob, in_fmt) = image_input(ctx, inputs)?;
        let out_fmt = match &o.format {
            Some(f) => FormatId::parse(f).ok_or_else(|| {
                OxiError::usage("E-IMAGE-FORMAT", format!("unknown format `{f}`"))
            })?,
            None => in_fmt,
        };
        writable(out_fmt)?;
        let target = o.target_size.as_deref().map(parse_size).transpose()?;
        let raster = crate::decode::decode(ctx, in_fmt, &blob.data)?;
        let still = raster.frames.len() <= 1;
        let webp_lossy = out_fmt == WEBP && still && (o.quality.is_some() || target.is_some());
        let lossy = (encode::is_lossy(out_fmt) && out_fmt != GIF) || webp_lossy;
        let enc = |q: Option<u8>| -> Result<Vec<u8>> {
            ctx.check_cancelled()?;
            encode::encode(
                ctx,
                &raster,
                out_fmt,
                &Params {
                    quality: q,
                    effort: Effort::Best,
                    speed: if out_fmt == AVIF { Some(4) } else { None },
                },
            )
        };
        let bytes = match (lossy, target) {
            (true, Some(t)) => {
                // Binary search for the highest quality that fits.
                let (mut lo, mut hi) = (1u8, o.quality.unwrap_or(95));
                let mut best: Option<Vec<u8>> = None;
                let mut smallest: Option<Vec<u8>> = None;
                let mut step = 0u64;
                while lo <= hi {
                    let mid = lo + (hi - lo) / 2;
                    let b = enc(Some(mid))?;
                    step += 1;
                    ctx.progress(step, 7, "chunk");
                    if smallest.as_ref().is_none_or(|s| b.len() < s.len()) {
                        smallest = Some(b.clone());
                    }
                    if b.len() as u64 <= t {
                        best = Some(b);
                        lo = mid + 1;
                    } else if mid == 1 {
                        break;
                    } else {
                        hi = mid - 1;
                    }
                }
                match best {
                    Some(b) => b,
                    None => {
                        ctx.warn(
                            "W-IMAGE-TARGET-UNREACHED",
                            format!("even the lowest quality does not fit in {t} bytes"),
                        );
                        smallest.ok_or_else(|| OxiError::internal("no encode attempt"))?
                    }
                }
            }
            (true, None) => enc(Some(o.quality.unwrap_or(75)))?,
            (false, _) => {
                if o.quality.is_some() {
                    ctx.warn(
                        "W-IMAGE-QUALITY-IGNORED",
                        format!(
                            "{} is written losslessly here; `quality` has no effect. Pass format=jpeg, webp or avif to apply it",
                            out_fmt.as_str().to_uppercase()
                        ),
                    );
                }
                let b = enc(None)?;
                if let Some(t) = target
                    && b.len() as u64 > t
                {
                    ctx.warn(
                        "W-IMAGE-TARGET-UNREACHED",
                        format!(
                            "the lossless result is {} bytes, above the {t}-byte target; try format=jpeg, webp or avif",
                            b.len()
                        ),
                    );
                }
                b
            }
        };
        if out_fmt == in_fmt && bytes.len() >= blob.data.len() {
            ctx.warn(
                "W-IMAGE-NOT-SMALLER",
                "re-encoding did not make the file smaller; the original is kept",
            );
            return Ok(vec![blob.into()]);
        }
        Ok(vec![output(&blob, bytes, out_fmt)])
    }
}

// ---------------------------------------------------------------- strip

#[derive(ToolOptions)]
struct StripOpts {
    /// Keep the ICC colour profile
    keep_icc: bool,
    /// Keep a minimal EXIF orientation tag (or, when re-encoding, rotate the pixels) so the image still displays upright
    #[opt(default = true)]
    keep_orientation: bool,
    /// Decode and re-encode even when PNG, JPEG or WebP could be edited losslessly
    reencode: bool,
}

/// `image.strip`.
pub(crate) struct Strip;

impl Tool for Strip {
    fn id(&self) -> &'static str {
        "image.strip"
    }
    fn summary(&self) -> &'static str {
        "Remove EXIF, XMP, ICC, comments, content credentials (C2PA) and data appended \
         to a JPEG (motion-photo video, extra pictures); lossless for PNG, JPEG and WebP"
    }
    fn signature(&self) -> Signature {
        file_sig()
    }
    fn options(&self) -> &'static OptionSchema {
        StripOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = StripOpts::from_options(opts)?;
        let (blob, fmt) = image_input(ctx, inputs)?;
        if container::supports(fmt) && !o.reencode {
            let info = crate::header::scan(fmt, &blob.data)?;
            let orientation = info.orientation();
            let exif = if o.keep_orientation && orientation != 1 {
                Edit::Set(crate::exifutil::orientation_only(orientation))
            } else {
                Edit::Remove
            };
            if !o.keep_icc && info.icc {
                ctx.warn(
                    "W-IMAGE-ICC-REMOVED",
                    "the ICC profile was removed; colours shift unless it was sRGB \
                     (use keep_icc=true, or reencode=true to convert to sRGB first)",
                );
            }
            let edit = MetaEdit {
                exif,
                xmp: Edit::Remove,
                icc: if o.keep_icc { Edit::Keep } else { Edit::Remove },
                text: true,
            };
            let bytes = container::rewrite(ctx, fmt, &blob.data, &edit)?;
            return Ok(vec![output(&blob, bytes, fmt)]);
        }
        writable(fmt)?;
        let mut r = crate::decode::decode(ctx, fmt, &blob.data)?;
        if o.keep_orientation {
            r = crate::raster::auto_orient(ctx, &r)?;
        }
        if !o.keep_icc {
            if !crate::color::is_srgb(&r) {
                r = crate::color::to_srgb(ctx, &r)?;
            }
            r.icc = None;
        }
        r.exif = None;
        r.xmp = None;
        if encode::is_lossy(fmt) {
            ctx.warn(
                "W-IMAGE-REENCODED",
                format!(
                    "the {} pixels were re-encoded, which loses some quality",
                    fmt.as_str().to_uppercase()
                ),
            );
        }
        let q = if fmt == JPEG { Some(92) } else { None };
        let bytes = encode::encode(
            ctx,
            &r,
            fmt,
            &Params {
                quality: q,
                ..Params::default()
            },
        )?;
        Ok(vec![output(&blob, bytes, fmt)])
    }
}

// ---------------------------------------------------------------- edit-exif

#[derive(ToolOptions)]
struct EditExifOpts {
    /// Fields to set, as Tag=Value; separate several with `;` (Artist=Jane;Copyright=CC-BY)
    set: Vec<String>,
    /// Tags to remove by name, or `gps` for all location tags, or `all`
    remove: Vec<String>,
    /// Decode and re-encode even when PNG, JPEG or WebP could be edited losslessly
    reencode: bool,
}

/// `image.edit-exif`.
pub(crate) struct EditExif;

impl Tool for EditExif {
    fn id(&self) -> &'static str {
        "image.edit-exif"
    }
    fn summary(&self) -> &'static str {
        "Set or remove individual EXIF fields; lossless for PNG, JPEG and WebP"
    }
    fn signature(&self) -> Signature {
        file_sig()
    }
    fn options(&self) -> &'static OptionSchema {
        EditExifOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = EditExifOpts::from_options(opts)?;
        if o.set.is_empty() && o.remove.is_empty() {
            return Err(OxiError::usage(
                "E-IMAGE-EXIF-ARGS",
                "nothing to do: give `set` and/or `remove`",
            )
            .with_hint("for example `edit-exif:set=Artist=Jane` or `edit-exif:remove=gps`"));
        }
        let (blob, fmt) = image_input(ctx, inputs)?;
        if container::supports(fmt) && !o.reencode {
            let info = crate::header::scan(fmt, &blob.data)?;
            let new = crate::exifutil::edit(info.exif.as_deref(), &o.set, &o.remove)?;
            let edit = MetaEdit {
                exif: new.map_or(Edit::Remove, Edit::Set),
                ..MetaEdit::default()
            };
            let bytes = container::rewrite(ctx, fmt, &blob.data, &edit)?;
            return Ok(vec![output(&blob, bytes, fmt)]);
        }
        if !(fmt == PNG || fmt == JPEG || fmt == WEBP || fmt == AVIF) {
            return Err(OxiError::unsupported(
                "E-IMAGE-EXIF-UNSUPPORTED",
                format!(
                    "{} files cannot carry EXIF in this build",
                    fmt.as_str().to_uppercase()
                ),
            )
            .with_hint(if fmt == TIFF {
                "convert to PNG, JPEG or WebP first; TIFF EXIF writing is not implemented"
            } else {
                "convert to PNG, JPEG or WebP first"
            }));
        }
        let mut r = crate::decode::decode(ctx, fmt, &blob.data)?;
        r.exif = crate::exifutil::edit(r.exif.as_deref(), &o.set, &o.remove)?.map(Into::into);
        if encode::is_lossy(fmt) {
            ctx.warn(
                "W-IMAGE-REENCODED",
                format!(
                    "the {} pixels were re-encoded, which loses some quality",
                    fmt.as_str().to_uppercase()
                ),
            );
        }
        let bytes = encode::encode(ctx, &r, fmt, &Params::default())?;
        Ok(vec![output(&blob, bytes, fmt)])
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn sizes() {
        assert_eq!(parse_size("200k").unwrap(), 204_800);
        assert_eq!(parse_size("1.5M").unwrap(), 1_572_864);
        assert_eq!(parse_size("5000").unwrap(), 5000);
        assert!(parse_size("-1k").is_err());
        assert!(parse_size("big").is_err());
    }
}
