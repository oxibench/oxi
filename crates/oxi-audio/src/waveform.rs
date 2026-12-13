//! `audio.waveform`: draw the audio's envelope into an RGBA image.

use crate::{audio_input, tick};
use oxi_core::ir::{PixelFormat, Raster};
use oxi_core::{
    Ctx, IrKind, Kind, OptionSchema, Options, OxiError, Result, Role, Signature, Tool, ToolOptions,
    Value,
};

#[derive(ToolOptions)]
struct WaveformOpts {
    /// Image width in pixels
    #[opt(default = 1200, range = 1..=16384)]
    width: u32,
    /// Image height in pixels
    #[opt(default = 300, range = 2..=16384)]
    height: u32,
    /// Waveform color, #rrggbb or #rrggbbaa
    #[opt(default = "#2563eb")]
    color: String,
    /// Background color, #rrggbb or #rrggbbaa; #00000000 is transparent
    #[opt(default = "#ffffff")]
    background: String,
}

/// Parse `#rrggbb` or `#rrggbbaa`.
pub(crate) fn parse_color(text: &str) -> Result<[u8; 4]> {
    let bad = || {
        OxiError::usage("E-AUDIO-COLOR", format!("`{text}` is not a color"))
            .with_hint("write #rrggbb or #rrggbbaa, such as #2563eb")
    };
    let hex = text.trim().strip_prefix('#').unwrap_or(text.trim());
    if !(hex.len() == 6 || hex.len() == 8) || !hex.is_ascii() {
        return Err(bad());
    }
    let byte = |i: usize| {
        hex.get(i..i + 2)
            .and_then(|h| u8::from_str_radix(h, 16).ok())
            .ok_or_else(bad)
    };
    Ok([
        byte(0)?,
        byte(2)?,
        byte(4)?,
        if hex.len() == 8 { byte(6)? } else { 255 },
    ])
}

/// `audio.waveform`.
pub(crate) struct Waveform;

impl Tool for Waveform {
    fn id(&self) -> &'static str {
        "audio.waveform"
    }
    fn summary(&self) -> &'static str {
        "Draw the waveform as an image"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Ir(IrKind::Audio),
            Kind::Ir(IrKind::Raster),
            Role::Transform,
        )
    }
    fn options(&self) -> &'static OptionSchema {
        WaveformOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = WaveformOpts::from_options(opts)?;
        let fg = parse_color(&o.color)?;
        let bg = parse_color(&o.background)?;
        ctx.limits.check_pixels(o.width, o.height, 1)?;
        let audio = audio_input(inputs)?;
        let (w, h) = (o.width as usize, o.height as usize);
        let mut px = Vec::with_capacity(w * h * 4);
        for _ in 0..w * h {
            px.extend_from_slice(&bg);
        }
        let ch = usize::from(audio.channels);
        let frames = audio.frames();
        let mid = (h - 1) as f32 / 2.0;
        for x in 0..w {
            if x % 256 == 0 {
                tick(ctx, x * frames / w.max(1), frames)?;
            }
            let a = x * frames / w;
            let b = ((x + 1) * frames / w).max(a + 1).min(frames);
            let (mut lo, mut hi) = (0.0f32, 0.0f32);
            if let Some(span) = audio.samples.get(a * ch..b * ch) {
                for &s in span {
                    lo = lo.min(s);
                    hi = hi.max(s);
                }
            }
            // Row 0 is the top: +1.0 maps there, -1.0 to the bottom row.
            let top = (mid - hi.clamp(-1.0, 1.0) * mid).round() as usize;
            let bottom = (mid - lo.clamp(-1.0, 1.0) * mid).round() as usize;
            for y in top.min(h - 1)..=bottom.min(h - 1) {
                let i = (y * w + x) * 4;
                if let Some(p) = px.get_mut(i..i + 4) {
                    p.copy_from_slice(&fg);
                }
            }
        }
        Ok(vec![
            Raster::still(o.width, o.height, PixelFormat::Rgba8, px).into(),
        ])
    }
}
