//! Font containers (sfnt, WOFF, WOFF2) and the planner edges between them.

use crate::sfnt::{self, Sfnt};
use crate::{woff, woff2};
use oxi_core::format::{OTF, TTF, WOFF, WOFF2};
use oxi_core::{Blob, Cost, Ctx, FormatId, Kind, OptionSchema, Options, OxiError, ProbeReport};
use oxi_core::{Result, Role, Signature, Tool, ToolOptions, Value};

/// How a font file is wrapped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Container {
    Sfnt,
    Woff,
    Woff2,
    Collection,
}

impl Container {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Container::Sfnt => "sfnt",
            Container::Woff => "woff",
            Container::Woff2 => "woff2",
            Container::Collection => "collection",
        }
    }
}

/// Recognise a font container from its first bytes.
pub(crate) fn sniff(data: &[u8]) -> Option<Container> {
    let magic = u32::from_be_bytes(data.get(..4)?.try_into().ok()?);
    match magic {
        sfnt::TRUETYPE | sfnt::APPLE_TRUE | sfnt::OTTO => Some(Container::Sfnt),
        woff::MAGIC => Some(Container::Woff),
        woff2::MAGIC => Some(Container::Woff2),
        sfnt::TTCF => Some(Container::Collection),
        _ => None,
    }
}

fn not_a_font() -> OxiError {
    OxiError::corrupt(
        "E-FONT-NOT-A-FONT",
        "the input is not a TrueType, OpenType, WOFF or WOFF2 font",
    )
}

/// Unwrap any single-font container to sfnt bytes.
pub(crate) fn to_sfnt(ctx: &Ctx, data: &[u8]) -> Result<(Container, Vec<u8>)> {
    ctx.limits.check_input(data.len() as u64)?;
    match sniff(data) {
        Some(Container::Sfnt) => {
            Sfnt::parse(data)?;
            Ok((Container::Sfnt, data.to_vec()))
        }
        Some(Container::Woff) => Ok((Container::Woff, woff::decode(ctx, data)?)),
        Some(Container::Woff2) => Ok((Container::Woff2, woff2::decode(ctx, data)?)),
        Some(Container::Collection) => Err(OxiError::unsupported(
            "E-FONT-COLLECTION",
            "this is a font collection; split it into single fonts first",
        )
        .with_hint("run font.split")),
        None => Err(not_a_font()),
    }
}

/// Wrap sfnt bytes in a container. Returns the bytes and their format.
pub(crate) fn from_sfnt(
    ctx: &Ctx,
    container: Container,
    font: Vec<u8>,
) -> Result<(Vec<u8>, FormatId)> {
    let format = match container {
        Container::Sfnt => sfnt::format_for(&Sfnt::parse(&font)?),
        Container::Woff => WOFF,
        Container::Woff2 => WOFF2,
        Container::Collection => {
            return Err(OxiError::internal("cannot write a collection here"));
        }
    };
    let bytes = match container {
        Container::Woff => woff::encode(ctx, &font)?,
        Container::Woff2 => woff2::encode(ctx, &font, 11)?,
        _ => font,
    };
    Ok((bytes, format))
}

/// Replace the extension of a file name.
pub(crate) fn rename_ext(name: Option<&str>, format: FormatId) -> Option<String> {
    let name = name?;
    let stem = name.rsplit_once('.').map_or(name, |(s, _)| s);
    Some(format!("{stem}.{}", format.extension()))
}

#[derive(ToolOptions, Debug)]
struct Woff2Opts {
    /// Brotli quality for WOFF2 output, 0 (fast) to 11 (smallest)
    #[opt(default = 11, range = 0..=11)]
    brotli_level: u32,
}

/// One container conversion edge.
pub struct Convert {
    id: &'static str,
    from: FormatId,
    to: FormatId,
}

/// Every container conversion edge.
pub(crate) const CONVERSIONS: [Convert; 8] = [
    Convert {
        id: "font.convert.woff-ttf",
        from: WOFF,
        to: TTF,
    },
    Convert {
        id: "font.convert.woff-otf",
        from: WOFF,
        to: OTF,
    },
    Convert {
        id: "font.convert.ttf-woff",
        from: TTF,
        to: WOFF,
    },
    Convert {
        id: "font.convert.otf-woff",
        from: OTF,
        to: WOFF,
    },
    Convert {
        id: "font.convert.woff2-ttf",
        from: WOFF2,
        to: TTF,
    },
    Convert {
        id: "font.convert.woff2-otf",
        from: WOFF2,
        to: OTF,
    },
    Convert {
        id: "font.convert.ttf-woff2",
        from: TTF,
        to: WOFF2,
    },
    Convert {
        id: "font.convert.otf-woff2",
        from: OTF,
        to: WOFF2,
    },
];

impl Tool for Convert {
    fn id(&self) -> &'static str {
        self.id
    }
    fn summary(&self) -> &'static str {
        "Convert a font between the sfnt (TTF/OTF), WOFF and WOFF2 containers, losslessly"
    }
    fn signature(&self) -> Signature {
        Signature::new(
            Kind::Format(self.from),
            Kind::Format(self.to),
            Role::Convert,
        )
    }
    fn options(&self) -> &'static OptionSchema {
        if self.to == WOFF2 {
            Woff2Opts::schema()
        } else {
            <() as ToolOptions>::schema()
        }
    }
    fn estimate(&self, _probe: Option<&ProbeReport>) -> Cost {
        Cost {
            time: if self.to == WOFF2 { 30 } else { 10 },
            ..Cost::LOSSLESS
        }
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            let blob = input.into_blob()?;
            let (_, font) = to_sfnt(ctx, &blob.data)?;
            let parsed = Sfnt::parse(&font)?;
            let actual = sfnt::format_for(&parsed);
            let (bytes, format) = match self.to {
                WOFF => (woff::encode(ctx, &font)?, WOFF),
                WOFF2 => {
                    let level = Woff2Opts::from_options(opts)?.brotli_level;
                    (woff2::encode(ctx, &font, level)?, WOFF2)
                }
                _ => {
                    if actual != self.to {
                        ctx.warn(
                            "W-FONT-OUTLINE-FORMAT",
                            format!(
                                "the font has {} outlines, so it is written as {actual}, not {}",
                                if parsed.is_cff() { "CFF" } else { "TrueType" },
                                self.to
                            ),
                        );
                    }
                    (font, actual)
                }
            };
            let mut b = Blob::new(bytes, format);
            b.name = rename_ext(blob.name.as_deref(), format);
            out.push(b.into());
        }
        Ok(out)
    }
}
