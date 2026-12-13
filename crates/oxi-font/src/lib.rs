//! Oxibench: Font family.
//!
//! Tools work on font files directly (there is no font IR):
//!
//! - `font.convert.<from>-<to>`: lossless planner edges between TTF/OTF, WOFF and WOFF2.
//! - `font.subset`: keep the glyphs for some text, Unicode ranges or a preset.
//! - `font.inspect`, `font.coverage`, `font.validate`: reports.
//! - `font.rename`: rewrite the family names.
//! - `font.split`: one font per face of a collection.
//!
//! Every parser here reads untrusted bytes: offsets and lengths are checked
//! and decompression is bounded by the declared sizes and `ctx.limits`.

mod blocks;
mod container;
mod facts;
mod glyf;
mod rename;
mod sfnt;
mod subset;
mod tools;
mod woff;
mod woff2;

#[cfg(test)]
mod testfont;
#[cfg(test)]
mod tests;

pub use container::Convert;
pub use rename::Rename;
pub use subset::Subset;
pub use tools::{Coverage, FontProber, Inspect, Split, Validate};

use oxi_core::Registry;

/// Register this crate's tools and prober.
pub fn register(reg: &mut Registry) {
    for edge in container::CONVERSIONS {
        reg.add(edge);
    }
    reg.add(Subset);
    reg.add(Inspect);
    reg.add(Coverage);
    reg.add(Rename);
    reg.add(Validate);
    reg.add(Split);
    reg.add_prober(FontProber);
}
