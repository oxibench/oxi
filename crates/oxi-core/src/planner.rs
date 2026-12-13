//! The planner: formats and IRs are graph nodes, codec tools are weighted edges.
//!
//! `oxi report.docx report.pdf` is a shortest-path search. Lossy steps carry a
//! heavy penalty, so lossless routes win when they exist.

use crate::error::{OxiError, Result};
use crate::registry::Registry;
use crate::tool::Tool;
use crate::value::Kind;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BinaryHeap};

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

/// Cheapest cost from `from` to every reachable kind, with the tool that reaches it.
/// Cheapest known cost to a kind, and the `(tool, previous kind)` that reaches it.
type Best = BTreeMap<Kind, (u64, Option<(&'static str, Kind)>)>;

fn search(registry: &Registry, from: Kind) -> Best {
    let mut best: Best = BTreeMap::new();
    let mut heap = BinaryHeap::new();
    best.insert(from, (0, None));
    heap.push(Reverse((0u64, from)));
    while let Some(Reverse((cost, node))) = heap.pop() {
        if best.get(&node).is_some_and(|(c, _)| *c < cost) {
            continue;
        }
        for tool in edges(registry) {
            let sig = tool.signature();
            if sig.input != node {
                continue;
            }
            // +1 per hop so shorter routes win ties.
            let next = cost + tool.estimate(None).weight() + 1;
            if best.get(&sig.output).is_none_or(|(c, _)| next < *c) {
                best.insert(sig.output, (next, Some((tool.id(), node))));
                heap.push(Reverse((next, sig.output)));
            }
        }
    }
    best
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
    let Some((cost, _)) = best.get(&to) else {
        let mut reachable: Vec<String> = best
            .keys()
            .filter(|k| matches!(k, Kind::Format(_)) && **k != from)
            .map(ToString::to_string)
            .collect();
        reachable.sort();
        let hint = if reachable.is_empty() {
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
    let mut node = to;
    while let Some((_, Some((id, prev)))) = best.get(&node) {
        steps.push(*id);
        node = *prev;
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
    let mut out: Vec<(Kind, u64)> = search(registry, from)
        .into_iter()
        .filter(|(k, _)| *k != from)
        .map(|(k, (c, _))| (k, c))
        .collect();
    out.sort_by_key(|(k, c)| (*c, *k));
    out
}

/// Cost of the cheapest route, or `None` when there is none.
pub fn route_cost(registry: &Registry, from: Kind, to: Kind) -> Option<u64> {
    if from == to {
        return Some(0);
    }
    search(registry, from).get(&to).map(|(c, _)| *c)
}
