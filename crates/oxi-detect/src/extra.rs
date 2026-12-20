//! Formats detection recognises that the frozen table in [`oxi_core::format`]
//! does not list. A [`FormatId`] is a plain string, so codecs use the same ids
//! (`FormatId("xls")`); this table gives them a name, MIME type and extensions
//! for detection by file name and for the shells' format lists.

use oxi_core::format::{Family, FormatId, FormatInfo};

/// Excel 97–2003 workbook (BIFF8 in an OLE2 compound file).
pub const XLS: FormatId = FormatId("xls");
/// Word 97–2003 document (OLE2). Recognised so it gets a plain message; not read.
pub const DOC: FormatId = FormatId("doc");
/// PowerPoint 97–2003 presentation (OLE2). Recognised, not read.
pub const PPT: FormatId = FormatId("ppt");
/// Photoshop document (its flattened composite image is read).
pub const PSD: FormatId = FormatId("psd");
/// Truevision TGA image.
pub const TGA: FormatId = FormatId("tga");
/// Netpbm image (PBM, PGM, PPM, PAM).
pub const PNM: FormatId = FormatId("pnm");

/// The extra formats, in the shape of [`oxi_core::format::FORMATS`].
pub static FORMATS: &[FormatInfo] = &[
    FormatInfo {
        id: XLS,
        name: "Excel 97-2003 workbook",
        mime: "application/vnd.ms-excel",
        extensions: &["xls", "xlt"],
        family: Family::Sheet,
    },
    FormatInfo {
        id: DOC,
        name: "Word 97-2003 document",
        mime: "application/msword",
        extensions: &["doc", "dot"],
        family: Family::Office,
    },
    FormatInfo {
        id: PPT,
        name: "PowerPoint 97-2003 presentation",
        mime: "application/vnd.ms-powerpoint",
        extensions: &["ppt", "pps", "pot"],
        family: Family::Slides,
    },
    FormatInfo {
        id: PSD,
        name: "Photoshop document",
        mime: "image/vnd.adobe.photoshop",
        extensions: &["psd"],
        family: Family::Image,
    },
    FormatInfo {
        id: TGA,
        name: "TGA",
        mime: "image/x-tga",
        extensions: &["tga", "icb", "vda", "vst"],
        family: Family::Image,
    },
    FormatInfo {
        id: PNM,
        name: "Netpbm image",
        mime: "image/x-portable-anymap",
        extensions: &["pnm", "ppm", "pgm", "pbm", "pam"],
        family: Family::Image,
    },
];

/// Look an extra format up by id.
pub fn from_id(id: &str) -> Option<FormatId> {
    FORMATS
        .iter()
        .find(|f| f.id.as_str().eq_ignore_ascii_case(id))
        .map(|f| f.id)
}

/// Look an extra format up by file extension, without the dot.
pub fn from_extension(ext: &str) -> Option<FormatId> {
    FORMATS
        .iter()
        .find(|f| f.extensions.iter().any(|e| e.eq_ignore_ascii_case(ext)))
        .map(|f| f.id)
}

/// Look an extra format up from a file name's extension.
pub fn from_file_name(name: &str) -> Option<FormatId> {
    from_extension(name.rsplit_once('.')?.1)
}

/// The table entry of an extra format.
pub fn info(id: FormatId) -> Option<&'static FormatInfo> {
    FORMATS.iter().find(|f| f.id == id)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn extra_ids_and_extensions_do_not_clash_with_the_core_table() {
        for f in FORMATS {
            assert!(FormatId::from_id(f.id.as_str()).is_none(), "{}", f.id);
            for e in f.extensions {
                assert!(FormatId::from_extension(e).is_none(), "{e}");
            }
        }
        assert_eq!(from_file_name("Budget 2003.XLS"), Some(XLS));
        assert_eq!(from_file_name("scan.pgm"), Some(PNM));
        assert_eq!(from_id("psd"), Some(PSD));
        assert_eq!(info(TGA).unwrap().family, Family::Image);
        assert_eq!(from_file_name("noext"), None);
    }
}
