//! Load `cargo metadata --format-version 1` and run the dependency rules.

use crate::graph::{Edge, Graph, Node};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::path::Path;
use std::process::{Command, Stdio};

#[derive(Debug)]
pub(crate) struct Report {
    pub checked: usize,
    pub omitted: usize,
    pub violations: Vec<String>,
}

impl fmt::Display for Report {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.violations.is_empty() {
            writeln!(f, "check-deps: ok")?;
        } else {
            writeln!(f, "check-deps: {} violation(s)", self.violations.len())?;
        }
        writeln!(
            f,
            "checked {} packages reachable by normal or build edges ({} other resolve packages omitted)",
            self.checked, self.omitted
        )?;
        for v in &self.violations {
            writeln!(f, "{v}")?;
        }
        Ok(())
    }
}

pub(crate) fn run(root: &Path) -> Result<(), String> {
    let report = report(root)?;
    print!("{report}");
    if report.violations.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "{} dependency violation(s)",
            report.violations.len()
        ))
    }
}

fn report(root: &Path) -> Result<Report, String> {
    let graph = load(root)?;
    let reachable = crate::graph::reachable_ids(&graph);
    let violations = crate::graph::violations(&graph);
    let omitted = graph.nodes.len().saturating_sub(reachable.len());
    Ok(Report {
        checked: reachable.len(),
        omitted,
        violations,
    })
}

fn load(root: &Path) -> Result<Graph, String> {
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".to_string());
    let out = Command::new(&cargo)
        .args(["metadata", "--format-version", "1"])
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .output()
        .map_err(|e| format!("cannot run {cargo} metadata: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "cargo metadata exited {}",
            out.status.code().unwrap_or(-1)
        ));
    }
    let meta: Meta = serde_json::from_slice(&out.stdout)
        .map_err(|e| format!("cargo metadata returned JSON this checker cannot read: {e}"))?;
    Ok(to_graph(meta))
}

fn to_graph(meta: Meta) -> Graph {
    let members: BTreeSet<&str> = meta.workspace_members.iter().map(String::as_str).collect();
    let mut nodes: BTreeMap<String, Node> = BTreeMap::new();
    for pkg in &meta.packages {
        nodes.insert(
            pkg.id.clone(),
            Node {
                name: pkg.name.clone(),
                version: pkg.version.clone(),
                license: pkg.license.clone(),
                workspace: members.contains(pkg.id.as_str()),
                deps: Vec::new(),
            },
        );
    }
    for node in &meta.resolve.nodes {
        let Some(entry) = nodes.get_mut(&node.id) else {
            continue;
        };
        let mut seen = BTreeSet::new();
        for dep in &node.deps {
            if !in_build(&dep.dep_kinds) || !seen.insert(dep.pkg.clone()) {
                continue;
            }
            entry.deps.push(Edge {
                id: dep.pkg.clone(),
                in_build: true,
            });
        }
        entry.deps.sort_by(|a, b| a.id.cmp(&b.id));
    }
    Graph { nodes }
}

fn in_build(kinds: &[DepKind]) -> bool {
    if kinds.is_empty() {
        return true;
    }
    kinds.iter().any(|k| {
        matches!(k.kind.as_deref(), None | Some("normal") | Some("build"))
            && k.target.as_deref() != Some("cfg(fuzzing)")
    })
}

#[derive(Deserialize)]
struct Meta {
    packages: Vec<Pkg>,
    workspace_members: Vec<String>,
    resolve: Resolve,
}

#[derive(Deserialize)]
struct Pkg {
    name: String,
    version: String,
    id: String,
    #[serde(default)]
    license: Option<String>,
}

#[derive(Deserialize)]
struct Resolve {
    nodes: Vec<RNode>,
}

#[derive(Deserialize)]
struct RNode {
    id: String,
    #[serde(default)]
    deps: Vec<RDep>,
}

#[derive(Deserialize)]
struct RDep {
    pkg: String,
    #[serde(default)]
    dep_kinds: Vec<DepKind>,
}

#[derive(Deserialize)]
struct DepKind {
    kind: Option<String>,
    #[serde(default)]
    target: Option<String>,
}
