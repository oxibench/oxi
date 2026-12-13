//! Open Packaging Conventions: parts, relationships and content types.

use crate::xml::{self, XNode};
use crate::zip::Zip;
use oxi_core::{Bytes, Limits, OxiError, Result};

/// One relationship.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Rel {
    pub id: String,
    /// Full type URI.
    pub typ: String,
    /// Resolved part name for internal targets, the raw target for external ones.
    pub target: String,
    /// `TargetMode="External"`: never followed.
    pub external: bool,
}

/// The relationships of one part.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Rels(pub Vec<Rel>);

impl Rels {
    /// Relationship by id.
    pub fn get(&self, id: &str) -> Option<&Rel> {
        self.0.iter().find(|r| r.id == id)
    }
    /// Internal target by id.
    pub fn target(&self, id: &str) -> Option<&str> {
        self.get(id)
            .filter(|r| !r.external)
            .map(|r| r.target.as_str())
    }
    /// Relationships whose type ends with `/<suffix>`.
    pub fn of_type<'a>(&'a self, suffix: &'a str) -> impl Iterator<Item = &'a Rel> + 'a {
        self.0.iter().filter(move |r| type_is(&r.typ, suffix))
    }
    /// First internal target of a type.
    pub fn first(&self, suffix: &str) -> Option<&str> {
        self.0
            .iter()
            .find(|r| !r.external && type_is(&r.typ, suffix))
            .map(|r| r.target.as_str())
    }
}

/// Whether a relationship type URI ends with `/<suffix>`.
pub(crate) fn type_is(typ: &str, suffix: &str) -> bool {
    typ.rsplit('/').next() == Some(suffix)
}

/// The `.rels` part holding the relationships of `part` (`""` for the package).
pub(crate) fn rels_name(part: &str) -> String {
    match part.rsplit_once('/') {
        Some((dir, file)) => format!("{dir}/_rels/{file}.rels"),
        None if part.is_empty() => "_rels/.rels".to_string(),
        None => format!("_rels/{part}.rels"),
    }
}

/// Directory of a part (`ppt/slides` for `ppt/slides/slide1.xml`).
pub(crate) fn dir_of(part: &str) -> &str {
    part.rsplit_once('/').map_or("", |(d, _)| d)
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%'
            && let Some(hex) = s.get(i + 1..i + 3)
            && let Ok(v) = u8::from_str_radix(hex, 16)
        {
            out.push(v);
            i += 3;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn traversal(target: &str, from: &str) -> OxiError {
    OxiError::corrupt(
        "E-SLIDES-PATH-TRAVERSAL",
        format!("relationship target `{target}` in `{from}` escapes the package"),
    )
    .with_hint("the file is malformed or hostile; it was not opened")
}

/// Resolve `target` relative to the directory of `from`. Fails when the target
/// climbs above the package root.
pub(crate) fn resolve(from: &str, target: &str) -> Result<String> {
    let decoded = percent_decode(target).replace('\\', "/");
    let decoded = decoded.split('#').next().unwrap_or_default().to_string();
    if decoded.contains('\0') || decoded.as_bytes().get(1) == Some(&b':') {
        return Err(traversal(target, from));
    }
    let mut parts: Vec<&str> = if decoded.starts_with('/') {
        Vec::new()
    } else {
        dir_of(from).split('/').filter(|s| !s.is_empty()).collect()
    };
    for comp in decoded.split('/') {
        match comp {
            "" | "." => {}
            ".." => {
                if parts.pop().is_none() {
                    return Err(traversal(target, from));
                }
            }
            c => parts.push(c),
        }
    }
    Ok(parts.join("/"))
}

/// A relative reference from part `from` to part `to`, for writing `.rels`.
pub(crate) fn relative(from: &str, to: &str) -> String {
    let from_dir: Vec<&str> = dir_of(from).split('/').filter(|s| !s.is_empty()).collect();
    let to_parts: Vec<&str> = to.split('/').filter(|s| !s.is_empty()).collect();
    let common = from_dir
        .iter()
        .zip(to_parts.iter())
        .take_while(|(a, b)| a == b)
        .count();
    let common = common.min(to_parts.len().saturating_sub(1));
    let mut out: Vec<&str> = std::iter::repeat_n("..", from_dir.len() - common).collect();
    out.extend(to_parts.iter().skip(common));
    out.join("/")
}

/// An opened package.
#[derive(Debug)]
pub(crate) struct Package {
    pub zip: Zip,
    pub limits: Limits,
}

impl Package {
    /// Open the ZIP container.
    pub fn open(data: Bytes, limits: &Limits) -> Result<Self> {
        Ok(Self {
            zip: Zip::open(data, limits)?,
            limits: limits.clone(),
        })
    }

    /// Raw bytes of a part.
    pub fn bytes(&self, part: &str) -> Result<Option<Vec<u8>>> {
        self.zip.read(part)
    }

    /// Parsed XML of a part, or `None` if it does not exist.
    pub fn xml(&self, part: &str) -> Result<Option<XNode>> {
        match self.zip.read(part)? {
            Some(data) => xml::parse(&data, part, &self.limits).map(Some),
            None => Ok(None),
        }
    }

    /// Relationships of a part. Internal targets that escape the package fail.
    pub fn rels(&self, part: &str) -> Result<Rels> {
        let name = rels_name(part);
        let Some(root) = self.xml(&name)? else {
            return Ok(Rels::default());
        };
        parse_rels(&root, part, true).map(|(r, _)| r)
    }
}

/// Parse a `Relationships` element. With `strict`, a traversal target is an
/// error; otherwise such targets are returned separately and skipped.
pub(crate) fn parse_rels(root: &XNode, part: &str, strict: bool) -> Result<(Rels, Vec<String>)> {
    let mut rels = Vec::new();
    let mut bad = Vec::new();
    for r in root.children_named("Relationship") {
        let (Some(id), Some(typ), Some(target)) = (r.attr("Id"), r.attr("Type"), r.attr("Target"))
        else {
            continue;
        };
        let external = r
            .attr("TargetMode")
            .is_some_and(|m| m.eq_ignore_ascii_case("External"));
        let target = if external {
            target.to_string()
        } else {
            match resolve(part, target) {
                Ok(t) => t,
                Err(e) if strict => return Err(e.in_file(rels_name(part))),
                Err(_) => {
                    bad.push(target.to_string());
                    continue;
                }
            }
        };
        rels.push(Rel {
            id: id.to_string(),
            typ: typ.to_string(),
            target,
            external,
        });
    }
    Ok((Rels(rels), bad))
}

/// Content types of a package: `(extension, type)` defaults and `(part, type)` overrides.
#[derive(Debug, Clone, Default)]
pub(crate) struct ContentTypes {
    pub defaults: Vec<(String, String)>,
    pub overrides: Vec<(String, String)>,
}

impl ContentTypes {
    /// Parse `[Content_Types].xml`.
    pub fn parse(root: &XNode) -> Self {
        let mut ct = Self::default();
        for e in root.elements() {
            match e.local() {
                "Default" => {
                    if let (Some(x), Some(t)) = (e.attr("Extension"), e.attr("ContentType")) {
                        ct.defaults.push((x.to_ascii_lowercase(), t.to_string()));
                    }
                }
                "Override" => {
                    if let (Some(p), Some(t)) = (e.attr("PartName"), e.attr("ContentType")) {
                        ct.overrides
                            .push((p.trim_start_matches('/').to_string(), t.to_string()));
                    }
                }
                _ => {}
            }
        }
        ct
    }

    /// Content type of a part.
    pub fn of(&self, part: &str) -> Option<&str> {
        if let Some((_, t)) = self
            .overrides
            .iter()
            .find(|(p, _)| p.eq_ignore_ascii_case(part))
        {
            return Some(t);
        }
        let ext = part.rsplit_once('.')?.1.to_ascii_lowercase();
        self.defaults
            .iter()
            .find(|(x, _)| *x == ext)
            .map(|(_, t)| t.as_str())
    }

    /// Serialize.
    pub fn to_xml(&self) -> String {
        let mut s = String::from(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">",
        );
        for (x, t) in &self.defaults {
            s.push_str(&format!(
                "<Default Extension=\"{}\" ContentType=\"{}\"/>",
                xml::escape(x),
                xml::escape(t)
            ));
        }
        for (p, t) in &self.overrides {
            s.push_str(&format!(
                "<Override PartName=\"/{}\" ContentType=\"{}\"/>",
                xml::escape(p),
                xml::escape(t)
            ));
        }
        s.push_str("</Types>");
        s
    }
}

/// Serialize relationships for writing.
pub(crate) fn rels_xml(part: &str, rels: &[Rel]) -> String {
    let mut s = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">",
    );
    for r in rels {
        let target = if r.external {
            r.target.clone()
        } else {
            relative(part, &r.target)
        };
        s.push_str(&format!(
            "<Relationship Id=\"{}\" Type=\"{}\" Target=\"{}\"{}/>",
            xml::escape(&r.id),
            xml::escape(&r.typ),
            xml::escape(&target),
            if r.external {
                " TargetMode=\"External\""
            } else {
                ""
            }
        ));
    }
    s.push_str("</Relationships>");
    s
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn resolves_relative_targets() {
        assert_eq!(
            resolve("ppt/slides/slide1.xml", "../slideLayouts/slideLayout1.xml").unwrap(),
            "ppt/slideLayouts/slideLayout1.xml"
        );
        assert_eq!(
            resolve("", "ppt/presentation.xml").unwrap(),
            "ppt/presentation.xml"
        );
        assert_eq!(
            resolve("ppt/a.xml", "/docProps/core.xml").unwrap(),
            "docProps/core.xml"
        );
        assert_eq!(
            resolve("ppt/a.xml", "media/x%20y.png").unwrap(),
            "ppt/media/x y.png"
        );
        let e = resolve("ppt/slides/slide1.xml", "../../../etc/passwd").unwrap_err();
        assert_eq!(e.code, "E-SLIDES-PATH-TRAVERSAL");
        assert!(resolve("ppt/a.xml", "%2e%2e/%2e%2e/x").is_err());
    }

    #[test]
    fn relative_paths() {
        assert_eq!(
            relative("ppt/slides/slide1.xml", "ppt/slideLayouts/slideLayout1.xml"),
            "../slideLayouts/slideLayout1.xml"
        );
        assert_eq!(
            relative("ppt/presentation.xml", "ppt/slides/slide2.xml"),
            "slides/slide2.xml"
        );
        assert_eq!(relative("", "ppt/presentation.xml"), "ppt/presentation.xml");
    }

    #[test]
    fn rels_part_names() {
        assert_eq!(
            rels_name("ppt/slides/slide1.xml"),
            "ppt/slides/_rels/slide1.xml.rels"
        );
        assert_eq!(rels_name(""), "_rels/.rels");
    }
}
