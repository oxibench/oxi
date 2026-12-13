//! Shared test helpers.
#![allow(dead_code, clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use oxi_core::event::{Event, Reporter};
use oxi_core::ir::{PixelFormat, Raster};
use oxi_core::{Blob, Ctx, FormatId, Registry, Value};
use std::sync::{Arc, Mutex};

/// Collects events.
#[derive(Default)]
pub struct Events(pub Mutex<Vec<Event>>);

impl Reporter for Events {
    fn emit(&self, event: Event) {
        self.0.lock().unwrap().push(event);
    }
}

impl Events {
    pub fn warnings(&self) -> Vec<String> {
        self.0
            .lock()
            .unwrap()
            .iter()
            .filter_map(|e| match e {
                Event::Warning { code, .. } => Some(code.clone()),
                _ => None,
            })
            .collect()
    }
    pub fn progress_count(&self) -> usize {
        self.0
            .lock()
            .unwrap()
            .iter()
            .filter(|e| matches!(e, Event::Progress { .. }))
            .count()
    }
}

pub fn registry() -> Arc<Registry> {
    let mut reg = Registry::new();
    oxi_image::register(&mut reg);
    Arc::new(reg)
}

pub fn ctx() -> Ctx {
    Ctx::new(registry())
}

pub fn ctx_with_events() -> (Ctx, Arc<Events>) {
    let events = Arc::new(Events::default());
    let mut c = ctx();
    c.reporter = events.clone();
    (c, events)
}

/// Run a registered tool with JSON options.
pub fn run(
    ctx: &Ctx,
    id: &str,
    inputs: Vec<Value>,
    opts: serde_json::Value,
) -> oxi_core::Result<Vec<Value>> {
    let tool = ctx
        .registry
        .get(id)
        .unwrap_or_else(|| panic!("tool {id} missing"));
    let resolved = tool.options().resolve(opts.as_object().unwrap())?;
    tool.run(ctx, inputs, &resolved)
}

/// Run and return the single output.
pub fn run1(ctx: &Ctx, id: &str, input: Value, opts: serde_json::Value) -> oxi_core::Result<Value> {
    let mut out = run(ctx, id, vec![input], opts)?;
    assert_eq!(out.len(), 1, "{id} returned {} values", out.len());
    Ok(out.pop().unwrap())
}

/// A deterministic test pattern.
pub fn pattern(w: u32, h: u32, format: PixelFormat) -> Raster {
    let ch = format.channels();
    let bps = format.bytes_per_sample();
    let mut data = Vec::with_capacity((w * h) as usize * format.bytes_per_pixel());
    for y in 0..h {
        for x in 0..w {
            for c in 0..ch {
                let is_alpha = format.has_alpha() && c == ch - 1;
                let v8 = if is_alpha {
                    ((x * 37 + y * 11) % 200 + 55) as u8
                } else {
                    ((x * 13 + y * 29 + c as u32 * 71) % 256) as u8
                };
                match bps {
                    1 => data.push(v8),
                    2 => {
                        let v = (u16::from(v8) * 257).saturating_sub(x as u16 % 7);
                        data.extend_from_slice(&v.to_ne_bytes());
                    }
                    _ => data.extend_from_slice(&(f32::from(v8) / 255.0).to_ne_bytes()),
                }
            }
        }
    }
    Raster::still(w, h, format, data)
}

/// A pattern with smooth content that lossy codecs keep close.
pub fn smooth(w: u32, h: u32) -> Raster {
    let mut data = Vec::with_capacity((w * h * 3) as usize);
    for y in 0..h {
        for x in 0..w {
            data.extend_from_slice(&[(x * 255 / w.max(1)) as u8, (y * 255 / h.max(1)) as u8, 128]);
        }
    }
    Raster::still(w, h, PixelFormat::Rgb8, data)
}

/// Encodes with `image.encode.<format>`. `speed` is AVIF-only, so it is
/// dropped for other formats to let tests pass one option set to every codec.
pub fn encode(ctx: &Ctx, r: &Raster, format: &str, mut opts: serde_json::Value) -> Blob {
    if format != "avif"
        && let Some(map) = opts.as_object_mut()
    {
        map.remove("speed");
    }
    run1(
        ctx,
        &format!("image.encode.{format}"),
        r.clone().into(),
        opts,
    )
    .unwrap()
    .into_blob()
    .unwrap()
}

pub fn decode(ctx: &Ctx, blob: &Blob, format: &str) -> oxi_core::Result<Raster> {
    run1(
        ctx,
        &format!("image.decode.{format}"),
        blob.clone().into(),
        serde_json::json!({}),
    )?
    .into_raster()
}

pub fn fmt(id: &str) -> FormatId {
    FormatId::from_id(id).unwrap()
}

/// Mean absolute difference of two 8-bit buffers.
pub fn mad(a: &[u8], b: &[u8]) -> f64 {
    assert_eq!(a.len(), b.len());
    let sum: u64 = a
        .iter()
        .zip(b)
        .map(|(x, y)| u64::from(x.abs_diff(*y)))
        .sum();
    sum as f64 / a.len() as f64
}

/// CRC-32 for building PNG chunks in tests.
pub fn crc32(data: &[u8]) -> u32 {
    let mut c = 0xFFFF_FFFFu32;
    for &b in data {
        c ^= u32::from(b);
        for _ in 0..8 {
            c = if c & 1 != 0 {
                0xEDB8_8320 ^ (c >> 1)
            } else {
                c >> 1
            };
        }
    }
    c ^ 0xFFFF_FFFF
}

/// Deterministic pseudo-random bytes.
pub fn noise(len: usize, seed: u64) -> Vec<u8> {
    let mut s = seed
        .wrapping_mul(6364136223846793005)
        .wrapping_add(1442695040888963407);
    (0..len)
        .map(|_| {
            s = s
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (s >> 33) as u8
        })
        .collect()
}

/// EXIF block with an orientation, an artist and optionally GPS coordinates.
pub fn exif_block(orientation: Option<u16>, gps: bool) -> Vec<u8> {
    use exif::{Field, In, Rational, Tag, Value as V};
    let mut fields = vec![Field {
        tag: Tag::Artist,
        ifd_num: In::PRIMARY,
        value: V::Ascii(vec![b"Test Artist".to_vec()]),
    }];
    if let Some(o) = orientation {
        fields.push(Field {
            tag: Tag::Orientation,
            ifd_num: In::PRIMARY,
            value: V::Short(vec![o]),
        });
    }
    if gps {
        let r = |n| Rational { num: n, denom: 1 };
        fields.push(Field {
            tag: Tag::GPSLatitudeRef,
            ifd_num: In::PRIMARY,
            value: V::Ascii(vec![b"N".to_vec()]),
        });
        fields.push(Field {
            tag: Tag::GPSLatitude,
            ifd_num: In::PRIMARY,
            value: V::Rational(vec![r(51), r(30), r(0)]),
        });
        fields.push(Field {
            tag: Tag::GPSLongitude,
            ifd_num: In::PRIMARY,
            value: V::Rational(vec![r(0), r(7), r(0)]),
        });
    }
    let mut w = exif::experimental::Writer::new();
    for f in &fields {
        w.push_field(f);
    }
    let mut buf = std::io::Cursor::new(Vec::new());
    w.write(&mut buf, false).unwrap();
    buf.into_inner()
}

/// Whether `needle` occurs in `hay`.
pub fn contains(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

pub fn probe(ctx: &Ctx, blob: &Blob) -> oxi_core::Result<oxi_core::ProbeReport> {
    let format = blob.format.unwrap();
    let prober = ctx.registry.prober_for(format).unwrap();
    let mut report = oxi_core::ProbeReport::new(
        oxi_core::Detection {
            format,
            confidence: 1.0,
            ext_mismatch: false,
        },
        blob.data.len() as u64,
    );
    prober.probe(ctx, blob, &mut report)?;
    Ok(report)
}
