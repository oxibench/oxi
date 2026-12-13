//! The planner: formats and IRs are graph nodes, codec tools are weighted edges.
//!
//! `oxi report.docx report.pdf` is a shortest-path search. Lossy steps carry a
//! heavy penalty, so lossless routes win when they exist.

use crate::error::{OxiError, Result};
use crate::format::Family;
use crate::registry::Registry;
use crate::tool::Tool;
use crate::value::IrKind;
use crate::value::Kind;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BinaryHeap};

/// A planner node. `from_raster` becomes sticky once a route passes through a
/// raster image, which has no text or table layer. Routing a raster onward into
/// `Doc` or `Table` (directly via PDF or indirectly via SVG/Pages) yields an
/// empty document without OCR, so those edges are not taken.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Node {
    kind: Kind,
    from_raster: bool,
}

/// A chosen conversion route.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Route {
    /// Kind the route starts at.
    pub from: Kind,
    /// Kind the route ends at.
    pub to: Kind,
    /// Tool ids in execution order. Empty when `from == to`.
    pub steps: Vec<&'static str>,
    /// Total planner weight.
    pub cost: u64,
    /// Whether any step loses information.
    pub lossy: bool,
}

impl Route {
    /// Human-readable route for `--explain`, such as
    /// `docx -> <doc> -> <pages> -> pdf  (cost 30, lossless)`.
    pub fn explain(&self, registry: &Registry) -> String {
        let mut out = self.from.to_string();
        for id in &self.steps {
            if let Some(tool) = registry.get(id) {
                out.push_str(&format!(" -> {}", tool.signature().output));
            }
        }
        out.push_str(&format!(
            "  (cost {}, {})",
            self.cost,
            if self.lossy { "lossy" } else { "lossless" }
        ));
        out
    }
}

fn edges(registry: &Registry) -> impl Iterator<Item = &dyn Tool> {
    registry.tools().filter(|t| t.signature().is_edge())
}

/// Cheapest known cost to a node, and the `(tool, previous node)` that reaches it.
type Reach = (u64, Option<(&'static str, Node)>);
type Best = BTreeMap<Node, Reach>;

/// The family of a format whose family has no tools in this registry, i.e.
/// a family compiled out of this build.
fn missing_family(registry: &Registry, kind: Kind) -> Option<&'static str> {
    let Kind::Format(format) = kind else {
        return None;
    };
    let family = format.info()?.family.as_str();
    let prefix_len = family.len();
    let present = registry.tools().any(|tool| {
        let id = tool.id();
        id.get(..prefix_len) == Some(family) && id.as_bytes().get(prefix_len) == Some(&b'.')
    });
    (!present).then_some(family)
}

fn search(registry: &Registry, from: Kind) -> Best {
    let start = Node {
        kind: from,
        from_raster: from == Kind::Ir(IrKind::Raster),
    };
    let mut best: Best = BTreeMap::new();
    let mut heap = BinaryHeap::new();
    best.insert(start, (0, None));
    heap.push(Reverse((0u64, start)));
    while let Some(Reverse((cost, node))) = heap.pop() {
        if best.get(&node).is_some_and(|(c, _)| *c < cost) {
            continue;
        }
        for tool in edges(registry) {
            let sig = tool.signature();
            if sig.input != node.kind {
                continue;
            }
            // A raster image has no text or table layer, even after wrapping in
            // PDF or SVG/Pages. Scraping a document or table out of it is empty
            // without OCR, so those edges are not taken.
            if node.from_raster && matches!(sig.output, Kind::Ir(IrKind::Doc | IrKind::Table)) {
                continue;
            }
            // Wrapping a raster in PDF and exporting PDF -> SVG only produces
            // a bitmap wrapper instead of vector geometry; let the direct
            // raster -> SVG tracer (`image.encode.svg`) handle raster -> SVG.
            if node.from_raster
                && node.kind == Kind::Format(crate::format::PDF)
                && sig.output == Kind::Format(crate::format::SVG)
            {
                continue;
            }
            let next_node = Node {
                kind: sig.output,
                from_raster: node.from_raster || sig.output == Kind::Ir(IrKind::Raster),
            };
            // +1 per hop so shorter routes win ties.
            let next = cost + tool.estimate(None).weight() + 1;
            if best.get(&next_node).is_none_or(|(c, _)| next < *c) {
                best.insert(next_node, (next, Some((tool.id(), node))));
                heap.push(Reverse((next, next_node)));
            }
        }
    }
    best
}

fn image_source(kind: Kind) -> bool {
    match kind {
        Kind::Ir(IrKind::Raster) => true,
        Kind::Format(format) => format
            .info()
            .is_some_and(|info| info.family == Family::Image),
        _ => false,
    }
}

fn document_target(kind: Kind) -> bool {
    match kind {
        Kind::Ir(IrKind::Doc | IrKind::Table) => true,
        Kind::Format(format) => format
            .info()
            .is_some_and(|info| matches!(info.family, Family::Office | Family::Sheet)),
        _ => false,
    }
}

fn cheapest(best: &Best, kind: Kind) -> Option<(Node, &Reach)> {
    [false, true]
        .into_iter()
        .filter_map(|from_raster| {
            let node = Node { kind, from_raster };
            best.get(&node).map(|found| (node, found))
        })
        .min_by_key(|(_, (cost, _))| *cost)
}

/// Find the cheapest route from `from` to `to`.
///
/// Fails with `E-NO-ROUTE`, listing the formats that are reachable.
pub fn plan(registry: &Registry, from: Kind, to: Kind) -> Result<Route> {
    if from == to {
        return Ok(Route {
            from,
            to,
            steps: Vec::new(),
            cost: 0,
            lossy: false,
        });
    }
    let best = search(registry, from);
    let Some((mut node, (cost, _))) = cheapest(&best, to) else {
        let mut reachable: Vec<String> = best
            .keys()
            .filter(|node| matches!(node.kind, Kind::Format(_)) && node.kind != from)
            .map(|node| node.kind.to_string())
            .collect();
        reachable.sort();
        reachable.dedup();
        let hint = if image_source(from) && document_target(to) {
            "images cannot be converted directly to editable text documents without OCR".to_string()
        } else if let Some(family) = missing_family(registry, from).or_else(|| {
            // A missing target family only explains the failure when
            // nothing else is reachable; otherwise list the alternatives.
            reachable
                .is_empty()
                .then(|| missing_family(registry, to))
                .flatten()
        }) {
            format!(
                "this build of oxi does not include the `{family}` family; install a build \
                 with it (e.g. `cargo install oxi-cli --features full`)"
            )
        } else if reachable.is_empty() {
            format!("no converter for {from} is available in this build")
        } else {
            format!("{from} can be converted to: {}", reachable.join(", "))
        };
        return Err(OxiError::unsupported(
            "E-NO-ROUTE",
            format!("no conversion route from {from} to {to}"),
        )
        .with_hint(hint));
    };
    let mut steps = Vec::new();
    while let Some((id, prev)) = best.get(&node).and_then(|(_, link)| *link) {
        steps.push(id);
        node = prev;
    }
    steps.reverse();
    let lossy = steps
        .iter()
        .any(|id| registry.get(id).is_some_and(|t| t.estimate(None).lossy));
    Ok(Route {
        from,
        to,
        steps,
        cost: *cost,
        lossy,
    })
}

/// Find a route that passes through `via` (the CLI's `--via <format>`).
pub fn plan_via(registry: &Registry, from: Kind, via: Kind, to: Kind) -> Result<Route> {
    let first = plan(registry, from, via)?;
    let second = plan(registry, via, to)?;
    let mut steps = first.steps;
    steps.extend(second.steps);
    Ok(Route {
        from,
        to,
        steps,
        cost: first.cost + second.cost,
        lossy: first.lossy || second.lossy,
    })
}

/// Every kind reachable from `from`, with its cost, cheapest first.
pub fn reachable(registry: &Registry, from: Kind) -> Vec<(Kind, u64)> {
    let mut costs: BTreeMap<Kind, u64> = BTreeMap::new();
    for (node, (cost, _)) in search(registry, from) {
        if node.kind == from {
            continue;
        }
        costs
            .entry(node.kind)
            .and_modify(|have| *have = (*have).min(cost))
            .or_insert(cost);
    }
    let mut out: Vec<(Kind, u64)> = costs.into_iter().collect();
    out.sort_by_key(|(k, c)| (*c, *k));
    out
}

/// Cost of the cheapest route, or `None` when there is none.
pub fn route_cost(registry: &Registry, from: Kind, to: Kind) -> Option<u64> {
    if from == to {
        return Some(0);
    }
    cheapest(&search(registry, from), to).map(|(_, (cost, _))| *cost)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;
    use crate::format::{CSV, DOCX, JPEG, MP3, PDF, PNG, SVG, WAV};
    use crate::tool::{Role, Signature};
    use crate::{Options, Value};

    struct Edge {
        id: &'static str,
        input: Kind,
        output: Kind,
    }

    impl Tool for Edge {
        fn id(&self) -> &'static str {
            self.id
        }
        fn summary(&self) -> &'static str {
            "edge"
        }
        fn signature(&self) -> Signature {
            Signature::new(self.input, self.output, Role::Convert)
        }
        fn run(&self, _: &crate::Ctx, _: Vec<Value>, _: &Options) -> crate::Result<Vec<Value>> {
            Ok(Vec::new())
        }
    }

    fn registry() -> Registry {
        let mut reg = Registry::new();
        let add = |reg: &mut Registry, id, input, output| {
            reg.add(Edge { id, input, output });
        };
        add(
            &mut reg,
            "image.decode.png",
            Kind::Format(PNG),
            Kind::Ir(IrKind::Raster),
        );
        add(
            &mut reg,
            "image.encode.jpeg",
            Kind::Ir(IrKind::Raster),
            Kind::Format(JPEG),
        );
        add(
            &mut reg,
            "render.encode.pdf",
            Kind::Ir(IrKind::Raster),
            Kind::Format(PDF),
        );
        add(
            &mut reg,
            "pdf.decode.pdf",
            Kind::Format(PDF),
            Kind::Ir(IrKind::Doc),
        );
        add(
            &mut reg,
            "office.encode.docx",
            Kind::Ir(IrKind::Doc),
            Kind::Format(DOCX),
        );
        add(
            &mut reg,
            "pdf.convert.pdf-svg",
            Kind::Format(PDF),
            Kind::Format(SVG),
        );
        add(
            &mut reg,
            "image.decode.svg-vector",
            Kind::Format(SVG),
            Kind::Ir(IrKind::Vector),
        );
        add(
            &mut reg,
            "render.convert.vector-pages",
            Kind::Ir(IrKind::Vector),
            Kind::Ir(IrKind::Pages),
        );
        add(
            &mut reg,
            "render.encode.pages-pdf",
            Kind::Ir(IrKind::Pages),
            Kind::Format(PDF),
        );
        add(
            &mut reg,
            "pdf.decode.table",
            Kind::Format(PDF),
            Kind::Ir(IrKind::Table),
        );
        add(
            &mut reg,
            "sheet.encode.csv",
            Kind::Ir(IrKind::Table),
            Kind::Format(CSV),
        );
        reg
    }

    #[test]
    fn raster_pdf_is_not_a_path_to_a_document() {
        let reg = registry();
        let err = plan(&reg, Kind::Format(PNG), Kind::Format(DOCX)).unwrap_err();
        assert_eq!(err.code, "E-NO-ROUTE");
        assert!(
            err.hint
                .as_deref()
                .is_some_and(|h| h.contains("without OCR")),
            "{err:?}"
        );
        assert!(
            !reachable(&reg, Kind::Format(PNG))
                .iter()
                .any(|(kind, _)| *kind == Kind::Format(DOCX) || *kind == Kind::Format(CSV))
        );
        let csv_err = plan(&reg, Kind::Format(PNG), Kind::Format(CSV)).unwrap_err();
        assert_eq!(csv_err.code, "E-NO-ROUTE");
    }

    #[test]
    fn png_to_pdf_svg_to_pdf_and_pdf_to_docx_still_plan() {
        let reg = registry();
        let to_pdf = plan(&reg, Kind::Format(PNG), Kind::Format(PDF)).unwrap();
        assert_eq!(to_pdf.steps, vec!["image.decode.png", "render.encode.pdf"]);
        assert!(!to_pdf.steps.iter().any(|id| id.contains("doc")));
        let svg_to_pdf = plan(&reg, Kind::Format(SVG), Kind::Format(PDF)).unwrap();
        assert_eq!(
            svg_to_pdf.steps,
            vec![
                "image.decode.svg-vector",
                "render.convert.vector-pages",
                "render.encode.pages-pdf"
            ]
        );
        let to_docx = plan(&reg, Kind::Format(PDF), Kind::Format(DOCX)).unwrap();
        assert_eq!(to_docx.steps, vec!["pdf.decode.pdf", "office.encode.docx"]);
        let to_jpeg = plan(&reg, Kind::Format(PNG), Kind::Format(JPEG)).unwrap();
        assert_eq!(to_jpeg.steps, vec!["image.decode.png", "image.encode.jpeg"]);
        let pdf_to_svg = plan(&reg, Kind::Format(PDF), Kind::Format(SVG)).unwrap();
        assert_eq!(pdf_to_svg.steps, vec!["pdf.convert.pdf-svg"]);
        assert!(!pdf_to_svg.lossy);
    }

    #[test]
    fn missing_family_is_named_in_the_no_route_hint() {
        let reg = registry();
        let err = plan(&reg, Kind::Format(WAV), Kind::Format(MP3)).unwrap_err();
        assert_eq!(err.code, "E-NO-ROUTE");
        let hint = err.hint.clone().unwrap_or_default();
        assert!(hint.contains("`audio` family"), "{hint}");
        assert!(hint.contains("--features full"), "{hint}");
        // A family that is present keeps the generic "can be converted to" hint.
        let err = plan(&reg, Kind::Format(PNG), Kind::Format(DOCX)).unwrap_err();
        assert!(!err.hint.clone().unwrap_or_default().contains("family"));
    }

    #[test]
    fn raster_to_svg_uses_direct_tracer_not_pdf_wrapper() {
        struct LossyEdge {
            id: &'static str,
            input: Kind,
            output: Kind,
        }
        impl Tool for LossyEdge {
            fn id(&self) -> &'static str {
                self.id
            }
            fn summary(&self) -> &'static str {
                "lossy edge"
            }
            fn signature(&self) -> Signature {
                Signature::new(self.input, self.output, Role::Encode)
            }
            fn estimate(&self, _: Option<&crate::ProbeReport>) -> crate::Cost {
                crate::Cost {
                    lossy: true,
                    time: 60,
                    memory: 0,
                }
            }
            fn run(&self, _: &crate::Ctx, _: Vec<Value>, _: &Options) -> crate::Result<Vec<Value>> {
                Ok(Vec::new())
            }
        }

        let mut reg = registry();
        reg.add(LossyEdge {
            id: "image.encode.svg",
            input: Kind::Ir(IrKind::Raster),
            output: Kind::Format(SVG),
        });
        let png_to_svg = plan(&reg, Kind::Format(PNG), Kind::Format(SVG)).unwrap();
        assert_eq!(
            png_to_svg.steps,
            vec!["image.decode.png", "image.encode.svg"]
        );
        assert!(png_to_svg.lossy);
        // Direct PDF -> SVG remains lossless.
        let pdf_to_svg = plan(&reg, Kind::Format(PDF), Kind::Format(SVG)).unwrap();
        assert_eq!(pdf_to_svg.steps, vec!["pdf.convert.pdf-svg"]);
        assert!(!pdf_to_svg.lossy);
    }
}
