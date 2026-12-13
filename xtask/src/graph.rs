//! Dependency rules from `docs/architecture.md`: family isolation, no async /
//! network / UI crates in the engine, and the permissive license list.

use crate::license;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

/// Format-family crates. They must not depend on each other.
pub(crate) const FAMILIES: &[&str] = &[
    "oxi-pdf",
    "oxi-image",
    "oxi-office",
    "oxi-slides",
    "oxi-sheet",
    "oxi-audio",
    "oxi-video",
    "oxi-archive",
    "oxi-data",
    "oxi-font",
    "oxi-crypto",
    "oxi-text",
    "oxi-ml",
    "oxi-apple",
];

/// Engine and family crates. Shells (`oxi-cli`, bindings, `xtask`, …) are absent.
const NON_SHELL: &[&str] = &[
    "oxi-core",
    "oxi-io",
    "oxi-schema",
    "oxi-detect",
    "oxi-render",
    "oxi-typst-bridge",
    "oxi",
    "oxi-pdf",
    "oxi-image",
    "oxi-office",
    "oxi-slides",
    "oxi-sheet",
    "oxi-audio",
    "oxi-video",
    "oxi-archive",
    "oxi-data",
    "oxi-font",
    "oxi-crypto",
    "oxi-text",
    "oxi-ml",
    "oxi-apple",
];

/// One package in a resolved graph. `id` is unique (`name` is enough in tests).
#[derive(Debug, Clone)]
pub(crate) struct Node {
    pub name: String,
    pub version: String,
    pub license: Option<String>,
    pub workspace: bool,
    pub deps: Vec<Edge>,
}

/// An edge that is part of a normal build, or a dev-only edge that is ignored.
#[derive(Debug, Clone)]
pub(crate) struct Edge {
    pub id: String,
    pub in_build: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct Graph {
    pub nodes: BTreeMap<String, Node>,
}

/// Why a crate name is banned inside engine and family crates.
pub(crate) fn ban_reason(name: &str) -> Option<&'static str> {
    match name {
        "tokio" | "async-std" | "smol" | "futures-executor" => Some("async runtime"),
        "reqwest" | "hyper" | "ureq" | "curl" | "surf" | "axum" | "actix-web" | "warp"
        | "tungstenite" => Some("network client or server"),
        "dioxus" | "winit" | "tao" | "egui" | "iced" | "tauri" => Some("UI toolkit"),
        _ => None,
    }
}

fn is_family(name: &str) -> bool {
    FAMILIES.contains(&name)
}

fn is_non_shell(name: &str) -> bool {
    NON_SHELL.contains(&name)
}

fn allowed_workspace_dep(family: &str, dep: &str) -> bool {
    matches!(dep, "oxi-core" | "oxi-io" | "oxi-render")
        || (family == "oxi-office" && dep == "oxi-typst-bridge")
}

fn allow_list_text(family: &str) -> &'static str {
    if family == "oxi-office" {
        "oxi-core, oxi-io, oxi-render, oxi-typst-bridge"
    } else {
        "oxi-core, oxi-io, oxi-render"
    }
}

/// Sorted diagnostics. Empty means the graph satisfies the rules.
pub(crate) fn violations(graph: &Graph) -> Vec<String> {
    let mut out = BTreeSet::new();
    let reachable = reachable_ids(graph);
    for id in &reachable {
        let Some(node) = graph.nodes.get(id) else {
            continue;
        };
        if let Err(reason) = license::assess(node.license.as_deref()) {
            let shown = node.license.as_deref().unwrap_or("<missing>");
            out.insert(format!(
                "license: {} {} `{shown}` is not permitted ({reason})",
                node.name, node.version
            ));
        }
    }

    for (id, node) in &graph.nodes {
        if !node.workspace {
            continue;
        }
        if is_family(&node.name) {
            family_rules(graph, id, node, &mut out);
        }
        if is_non_shell(&node.name) {
            banned_rules(graph, id, node, &mut out);
        }
    }
    out.into_iter().collect()
}

/// Packages reached from any workspace member by normal or build edges, including the members.
pub(crate) fn reachable_ids(graph: &Graph) -> BTreeSet<String> {
    let mut seen = BTreeSet::new();
    for (id, node) in &graph.nodes {
        if node.workspace {
            walk(graph, id, &mut seen);
        }
    }
    seen
}

fn walk(graph: &Graph, start: &str, seen: &mut BTreeSet<String>) {
    let mut q = VecDeque::new();
    if seen.insert(start.to_string()) {
        q.push_back(start.to_string());
    }
    while let Some(cur) = q.pop_front() {
        let Some(node) = graph.nodes.get(&cur) else {
            continue;
        };
        for edge in &node.deps {
            if edge.in_build && seen.insert(edge.id.clone()) {
                q.push_back(edge.id.clone());
            }
        }
    }
}

fn family_rules(graph: &Graph, id: &str, node: &Node, out: &mut BTreeSet<String>) {
    for edge in node.deps.iter().filter(|e| e.in_build) {
        let Some(dep) = graph.nodes.get(&edge.id) else {
            out.insert(format!(
                "family: {} {} depends on unknown package {}",
                node.name, node.version, edge.id
            ));
            continue;
        };
        if dep.workspace && !allowed_workspace_dep(&node.name, &dep.name) {
            out.insert(format!(
                "family: {} {} directly depends on workspace crate {}; allowed workspace crates are {}",
                node.name,
                node.version,
                dep.name,
                allow_list_text(&node.name)
            ));
        }
    }
    for (other_id, path) in all_matches(graph, id, |n| is_family(&n.name) && n.name != node.name) {
        let other = graph
            .nodes
            .get(&other_id)
            .map(|n| n.name.clone())
            .unwrap_or(other_id);
        out.insert(format!(
            "family: {} {} depends on family crate {other} via {path}",
            node.name, node.version
        ));
    }
}

fn banned_rules(graph: &Graph, id: &str, node: &Node, out: &mut BTreeSet<String>) {
    let hits = all_matches(graph, id, |n| {
        ban_reason(&n.name).is_some() && n.name != node.name
    });
    for (banned_id, path) in hits {
        let Some(banned) = graph.nodes.get(&banned_id) else {
            continue;
        };
        // `age` (mandated for `oxi-crypto`) pulls `cookie-factory` with default
        // features, which unconditionally drags in `futures -> futures-executor`
        // even though `age`'s `async` feature is disabled and no executor runs.
        if banned.name == "futures-executor" && path.contains(" -> cookie-factory ") {
            continue;
        }
        let reason = ban_reason(&banned.name).unwrap_or("banned crate");
        out.insert(format!(
            "banned: {} {} reaches {} {} ({reason}) via {path}",
            node.name, node.version, banned.name, banned.version
        ));
    }
}

/// Shortest paths, stable when several deps tie (edges are sorted by id).
fn all_matches(graph: &Graph, start: &str, pred: impl Fn(&Node) -> bool) -> Vec<(String, String)> {
    let mut parent: BTreeMap<String, String> = BTreeMap::new();
    let mut q = VecDeque::new();
    let mut seen = BTreeSet::new();
    seen.insert(start.to_string());
    q.push_back(start.to_string());
    let mut order = Vec::new();
    while let Some(cur) = q.pop_front() {
        let Some(node) = graph.nodes.get(&cur) else {
            continue;
        };
        let mut next: Vec<&Edge> = node.deps.iter().filter(|e| e.in_build).collect();
        next.sort_by(|a, b| a.id.cmp(&b.id));
        for edge in next {
            if seen.insert(edge.id.clone()) {
                parent.insert(edge.id.clone(), cur.clone());
                q.push_back(edge.id.clone());
                order.push(edge.id.clone());
            }
        }
    }
    let mut hits = Vec::new();
    for id in order {
        if graph.nodes.get(&id).is_some_and(&pred) {
            hits.push((id.clone(), render_path(graph, &parent, start, &id)));
        }
    }
    hits
}

fn render_path(graph: &Graph, parent: &BTreeMap<String, String>, start: &str, end: &str) -> String {
    let mut ids = vec![end.to_string()];
    let mut cur = end;
    while cur != start {
        let Some(prev) = parent.get(cur) else {
            break;
        };
        ids.push(prev.clone());
        cur = prev;
    }
    ids.reverse();
    ids.iter()
        .map(|id| match graph.nodes.get(id) {
            Some(n) => format!("{} {}", n.name, n.version),
            None => id.clone(),
        })
        .collect::<Vec<_>>()
        .join(" -> ")
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    fn edge(id: &str) -> Edge {
        Edge {
            id: id.into(),
            in_build: true,
        }
    }

    fn dev_edge(id: &str) -> Edge {
        Edge {
            id: id.into(),
            in_build: false,
        }
    }

    fn node(name: &str, license: &str, workspace: bool, deps: Vec<Edge>) -> (String, Node) {
        (
            name.into(),
            Node {
                name: name.into(),
                version: "1.0.0".into(),
                license: Some(license.into()),
                workspace,
                deps,
            },
        )
    }

    fn graph(nodes: Vec<(String, Node)>) -> Graph {
        Graph {
            nodes: nodes.into_iter().collect(),
        }
    }

    #[test]
    fn valid_graph_is_clean() {
        let g = graph(vec![
            node(
                "oxi-pdf",
                "MIT OR Apache-2.0",
                true,
                vec![edge("oxi-core"), dev_edge("evil")],
            ),
            node(
                "oxi-office",
                "MIT/Apache-2.0",
                true,
                vec![edge("oxi-core"), edge("oxi-typst-bridge")],
            ),
            node(
                "oxi-typst-bridge",
                "Apache-2.0 OR MIT",
                true,
                vec![edge("oxi-core")],
            ),
            node("oxi-core", "MIT", true, vec![edge("serde")]),
            node("serde", "MIT OR Apache-2.0", false, vec![]),
            node("oxi-cli", "MIT", true, vec![edge("tokio")]),
            node("tokio", "MIT", false, vec![]),
            node("evil", "GPL-3.0-only", false, vec![]),
            node("oxi", "MIT", true, vec![edge("oxi-pdf"), edge("oxi-core")]),
        ]);
        let v = violations(&g);
        assert!(v.is_empty(), "{v:?}");
    }

    #[test]
    fn family_depending_on_family_fails() {
        let g = graph(vec![
            node("oxi-pdf", "MIT", true, vec![edge("oxi-image")]),
            node("oxi-image", "MIT", true, vec![edge("oxi-core")]),
            node("oxi-core", "MIT", true, vec![]),
        ]);
        let v = violations(&g);
        assert!(
            v.iter().any(|m| m.contains("family crate oxi-image")),
            "{v:?}"
        );
    }

    #[test]
    fn family_reaching_tokio_fails() {
        let g = graph(vec![
            node("oxi-pdf", "MIT", true, vec![edge("helper")]),
            node("helper", "MIT OR Apache-2.0", false, vec![edge("tokio")]),
            node("tokio", "MIT", false, vec![]),
            node("oxi-core", "MIT", true, vec![]),
        ]);
        let v = violations(&g);
        let hit = v.iter().find(|m| m.contains("tokio")).expect("tokio");
        assert!(hit.contains("async runtime"), "{hit}");
        assert!(hit.contains("oxi-pdf"), "{hit}");
        assert!(hit.contains("helper"), "{hit}");
    }

    #[test]
    fn gpl_license_fails() {
        let g = graph(vec![
            node("oxi-core", "MIT", true, vec![edge("evil")]),
            node("evil", "GPL-3.0-only", false, vec![]),
        ]);
        let v = violations(&g);
        let hit = v.iter().find(|m| m.contains("evil")).expect("evil");
        assert!(hit.contains("copyleft"), "{hit}");
        assert!(hit.contains("GPL-3.0-only"), "{hit}");
    }

    #[test]
    fn shell_may_use_tokio_and_office_may_use_the_bridge() {
        let g = graph(vec![
            node("oxi-ui", "MIT", true, vec![edge("dioxus"), edge("tokio")]),
            node("dioxus", "MIT OR Apache-2.0", false, vec![]),
            node("tokio", "MIT", false, vec![]),
            node("oxi-office", "MIT", true, vec![edge("oxi-typst-bridge")]),
            node("oxi-typst-bridge", "MIT", true, vec![]),
        ]);
        assert!(violations(&g).is_empty(), "{:?}", violations(&g));
    }

    #[test]
    fn pdf_may_not_depend_on_the_typst_bridge() {
        let g = graph(vec![
            node("oxi-pdf", "MIT", true, vec![edge("oxi-typst-bridge")]),
            node("oxi-typst-bridge", "MIT", true, vec![]),
        ]);
        let v = violations(&g);
        assert!(
            v.iter()
                .any(|m| m.contains("oxi-typst-bridge") && m.contains("allowed")),
            "{v:?}"
        );
    }
}
