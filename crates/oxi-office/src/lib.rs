//! Oxibench: Office document family.
//!
//! Codecs between DOCX, ODT, RTF, HTML, Markdown, EPUB, TXT and the `Doc` IR
//! (`office.decode.<format>` / `office.encode.<format>`), user tools on `Doc`
//! (`office.extract-text`, `office.find-replace`, `office.merge`, ...), and a
//! prober reporting pages, authors, macros, external links and embedded objects.
//!
//! All container readers are hardened: ZIP entry count and decompressed size go
//! through `ctx.limits`, XML depth through `check_depth`, DTDs and entities are
//! refused, and entry names that escape the archive root are rejected. Nothing
//! is fetched, no macro runs, no link is followed.

mod cfb;
pub mod codecs;
pub mod container;
pub mod doc;
pub mod docx;
pub mod epub;
pub mod html;
pub mod markdown;
pub mod odt;
pub mod probe;
pub mod rtf;
pub mod strip;
pub mod tools;
pub mod txt;
pub mod util;
pub mod xml;

use oxi_core::Registry;

/// Register this crate's tools and prober.
pub fn register(reg: &mut Registry) {
    codecs::register(reg);
    tools::register(reg);
    reg.add(strip::Strip);
    reg.add_prober(probe::OfficeProber);
}
