//! Merge PPTX packages.
//!
//! The first deck is the base and is copied as is. For every further deck, the
//! parts its slides reach through relationships (layouts, masters, themes,
//! media, charts, embeddings, notes) are copied under fresh part names, their
//! relationships are rewritten, and the new slides and masters are registered
//! in `presentation.xml`. A master (with its theme and layouts) that is
//! byte-identical to one already in the output is reused instead of copied.
//! Decks with different masters keep their own masters and layouts.

use crate::opc::{self, ContentTypes, Rel, Rels};
use crate::xml::{self, XChild, XNode};
use crate::zip::{Zip, ZipWriter};
use oxi_core::{Bytes, Ctx, OxiError, Result};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

const SLIDE_MASTER_CT: &str =
    "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml";
const PRES_MAIN_CT: &str =
    "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml";
const REL_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const REL_BASE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const SECTIONS_EXT: &str = "{521415D9-36F7-43E2-AB2F-B90AF26B5E84}";

/// Relationship types never copied from a merged slide.
const DROPPED: &[&str] = &[
    "comments",
    "commentAuthors",
    "authors",
    "handoutMaster",
    "presProps",
    "viewProps",
    "vbaProject",
];

/// One input deck.
struct Src {
    zip: Zip,
    ct: ContentTypes,
    pres: String,
    pres_xml: XNode,
    pres_rels: Rels,
    slides: Vec<String>,
    rels_cache: std::cell::RefCell<BTreeMap<String, Rels>>,
}

fn bad_input(i: usize, e: OxiError) -> OxiError {
    let msg = format!("input {}: {}", i + 1, e.message);
    let mut out = OxiError::new(e.kind, e.code.clone(), msg);
    out.hint = e.hint.clone();
    out
}

impl Src {
    fn open(ctx: &Ctx, data: Bytes, idx: usize) -> Result<Self> {
        let zip = Zip::open(data, &ctx.limits).map_err(|e| bad_input(idx, e))?;
        if let Some(bad) = zip.unsafe_names.first() {
            return Err(OxiError::corrupt(
                "E-SLIDES-PATH-TRAVERSAL",
                format!(
                    "input {}: package entry `{bad}` escapes the package root",
                    idx + 1
                ),
            ));
        }
        let ct_xml = zip.read("[Content_Types].xml")?.ok_or_else(|| {
            OxiError::corrupt(
                "E-SLIDES-NOT-PPTX",
                format!("input {} has no [Content_Types].xml", idx + 1),
            )
        })?;
        let ct = ContentTypes::parse(&xml::parse(&ct_xml, "[Content_Types].xml", &ctx.limits)?);
        let src = Self {
            zip,
            ct,
            pres: String::new(),
            pres_xml: XNode::default(),
            pres_rels: Rels::default(),
            slides: Vec::new(),
            rels_cache: std::cell::RefCell::new(BTreeMap::new()),
        };
        let root = src.rels(ctx, "").map_err(|e| bad_input(idx, e))?;
        let pres = root
            .first("officeDocument")
            .map(str::to_string)
            .ok_or_else(|| {
                OxiError::corrupt(
                    "E-SLIDES-NO-PRESENTATION",
                    format!("input {} has no presentation part", idx + 1),
                )
            })?;
        let pres_bytes = src.zip.read(&pres)?.ok_or_else(|| {
            OxiError::corrupt(
                "E-SLIDES-NO-PRESENTATION",
                format!("input {} is missing `{pres}`", idx + 1),
            )
        })?;
        let pres_xml = xml::parse(&pres_bytes, &pres, &ctx.limits)?;
        let pres_rels = src.rels(ctx, &pres).map_err(|e| bad_input(idx, e))?;
        let ids: Vec<&XNode> = pres_xml
            .child("sldIdLst")
            .map(|l| l.children_named("sldId").collect())
            .unwrap_or_default();
        ctx.limits.check_pages(ids.len() as u64)?;
        let slides = ids
            .iter()
            .filter_map(|id| id.attr_ns("id").and_then(|r| pres_rels.target(r)))
            .map(str::to_string)
            .collect();
        Ok(Self {
            pres,
            pres_xml,
            pres_rels,
            slides,
            ..src
        })
    }

    fn rels(&self, ctx: &Ctx, part: &str) -> Result<Rels> {
        if let Some(r) = self.rels_cache.borrow().get(part) {
            return Ok(r.clone());
        }
        let r = match self.zip.read(&opc::rels_name(part))? {
            Some(b) => {
                let x = xml::parse(&b, &opc::rels_name(part), &ctx.limits)?;
                opc::parse_rels(&x, part, true)?.0
            }
            None => Rels::default(),
        };
        self.rels_cache
            .borrow_mut()
            .insert(part.to_string(), r.clone());
        Ok(r)
    }

    /// Bytes of a part and of everything it reaches (two levels deep), used to
    /// recognise identical masters and layouts. Back edges to masters are cut.
    fn signature(&self, ctx: &Ctx, part: &str, depth: u32, out: &mut Vec<u8>) -> Result<()> {
        out.extend_from_slice(
            part.rsplit('/')
                .next()
                .unwrap_or_default()
                .trim_end_matches(char::is_numeric)
                .as_bytes(),
        );
        out.extend_from_slice(&self.zip.read(part)?.unwrap_or_default());
        let mut rels = self.rels(ctx, part)?.0;
        rels.sort_by(|a, b| a.id.cmp(&b.id));
        for r in rels {
            out.extend_from_slice(b"\0rel\0");
            out.extend_from_slice(r.id.as_bytes());
            out.push(0);
            out.extend_from_slice(r.typ.as_bytes());
            out.push(0);
            if r.external {
                out.extend_from_slice(r.target.as_bytes());
            } else if !opc::type_is(&r.typ, "slideMaster") && depth < 2 {
                self.signature(ctx, &r.target, depth + 1, out)?;
            }
        }
        Ok(())
    }
}

struct KnownMaster {
    sig: Vec<u8>,
    out_name: String,
    /// Layout signatures and their part names in the output.
    layouts: Vec<(Vec<u8>, String)>,
}

/// The package being written.
struct Out {
    order: Vec<String>,
    data: BTreeMap<String, Vec<u8>>,
    rels: BTreeMap<String, Vec<Rel>>,
    names: BTreeSet<String>,
    ct: ContentTypes,
}

impl Out {
    fn unique(&mut self, old: &str) -> String {
        let (dir, file) = old.rsplit_once('/').unwrap_or(("", old));
        let (stem, ext) = file.rsplit_once('.').unwrap_or((file, ""));
        let base = stem.trim_end_matches(|c: char| c.is_ascii_digit());
        let base = if base.is_empty() { "part" } else { base };
        let mut n = 1u64;
        loop {
            let mut name = String::new();
            if !dir.is_empty() {
                name.push_str(dir);
                name.push('/');
            }
            name.push_str(base);
            name.push_str(&n.to_string());
            if !ext.is_empty() {
                name.push('.');
                name.push_str(ext);
            }
            if self.names.insert(name.to_ascii_lowercase()) {
                return name;
            }
            n += 1;
        }
    }

    fn add_content_type(&mut self, new: &str, typ: &str) {
        if self.ct.of(new) == Some(typ) {
            return;
        }
        self.ct.overrides.push((new.to_string(), typ.to_string()));
    }

    fn new_rid(&self, part: &str) -> String {
        let used: BTreeSet<&str> = self
            .rels
            .get(part)
            .map(|v| v.iter().map(|r| r.id.as_str()).collect())
            .unwrap_or_default();
        let mut n = used.len() + 1;
        loop {
            let id = format!("rId{n}");
            if !used.contains(id.as_str()) {
                return id;
            }
            n += 1;
        }
    }
}

fn layout_ids(master: &XNode) -> impl Iterator<Item = u64> + '_ {
    master
        .child("sldLayoutIdLst")
        .into_iter()
        .flat_map(|l| l.children_named("sldLayoutId"))
        .filter_map(|e| e.attr_q("id")?.parse::<u64>().ok())
}

fn prefix_of(qname: &str) -> Option<&str> {
    qname.split_once(':').map(|(p, _)| p)
}

/// Merge decks into one PPTX.
pub(crate) fn merge(ctx: &Ctx, decks: Vec<Bytes>) -> Result<Vec<u8>> {
    let mut iter = decks.into_iter().enumerate();
    let Some((_, base_bytes)) = iter.next() else {
        return Err(OxiError::usage(
            "E-SLIDES-MERGE-EMPTY",
            "merge needs at least one deck",
        ));
    };
    let base = Src::open(ctx, base_bytes, 0)?;
    let mut total_slides = base.slides.len() as u64;

    // Load the base package.
    let mut out = Out {
        order: Vec::new(),
        data: BTreeMap::new(),
        rels: BTreeMap::new(),
        names: BTreeSet::new(),
        ct: base.ct.clone(),
    };
    for e in base.zip.entries() {
        let name = e.name.clone();
        out.names.insert(name.to_ascii_lowercase());
        if name.eq_ignore_ascii_case("[Content_Types].xml") {
            continue;
        }
        if let Some((prefix, file)) = name.rsplit_once("_rels/")
            && let Some(file) = file.strip_suffix(".rels")
        {
            let source = format!("{prefix}{file}");
            let source = source.trim_end_matches('/').to_string();
            out.rels.insert(source.clone(), base.rels(ctx, &source)?.0);
            continue;
        }
        let data = base
            .zip
            .read(&name)?
            .ok_or_else(|| OxiError::internal("listed entry vanished"))?;
        out.data.insert(name.clone(), data);
        out.order.push(name);
    }

    // Strip macros: the output is a plain .pptx.
    if base
        .ct
        .of(&base.pres)
        .is_some_and(|t| t.contains("macroEnabled"))
        || base.pres_rels.first("vbaProject").is_some()
    {
        let vba: Vec<String> = base
            .pres_rels
            .of_type("vbaProject")
            .map(|r| r.target.clone())
            .collect();
        for v in &vba {
            out.data.remove(v);
            out.order.retain(|p| p != v);
            out.rels.remove(v);
        }
        if let Some(r) = out.rels.get_mut(&base.pres) {
            r.retain(|r| !opc::type_is(&r.typ, "vbaProject"));
        }
        out.ct
            .overrides
            .retain(|(p, _)| !vba.iter().any(|v| v.eq_ignore_ascii_case(p)));
        if let Some(slot) = out
            .ct
            .overrides
            .iter_mut()
            .find(|(p, _)| p.eq_ignore_ascii_case(&base.pres))
        {
            slot.1 = PRES_MAIN_CT.to_string();
        }
        ctx.warn(
            "W-SLIDES-MACROS-DROPPED",
            "the first deck contains macros; they were removed from the merged deck",
        );
    }

    // Id counters.
    let mut pres = base.pres_xml.clone();
    let mut next_master_id: u64 = 2_147_483_648;
    let mut next_slide_id: u64 = 256;
    if let Some(l) = pres.child("sldMasterIdLst") {
        for m in l.children_named("sldMasterId") {
            if let Some(v) = m.attr_q("id").and_then(|v| v.parse::<u64>().ok()) {
                next_master_id = next_master_id.max(v + 1);
            }
        }
    }
    if let Some(l) = pres.child("sldIdLst") {
        for m in l.children_named("sldId") {
            if let Some(v) = m.attr_q("id").and_then(|v| v.parse::<u64>().ok()) {
                next_slide_id = next_slide_id.max(v + 1);
            }
        }
    }
    let mut known: Vec<KnownMaster> = Vec::new();
    for m in base
        .pres_rels
        .of_type("slideMaster")
        .filter(|r| !r.external)
    {
        let Some(mx) = out.data.get(&m.target) else {
            continue;
        };
        let mxml = xml::parse(mx, &m.target, &ctx.limits)?;
        for id in layout_ids(&mxml) {
            next_master_id = next_master_id.max(id + 1);
        }
        let mut sig = Vec::new();
        base.signature(ctx, &m.target, 0, &mut sig)?;
        let mut layouts = Vec::new();
        for l in base
            .rels(ctx, &m.target)?
            .of_type("slideLayout")
            .filter(|r| !r.external)
        {
            let mut ls = Vec::new();
            base.signature(ctx, &l.target, 0, &mut ls)?;
            layouts.push((ls, l.target.clone()));
        }
        known.push(KnownMaster {
            sig,
            out_name: m.target.clone(),
            layouts,
        });
    }
    let mut notes_master: Option<String> = base.pres_rels.first("notesMaster").map(str::to_string);
    let mut new_notes_master: Option<String> = None;
    let mut new_masters: Vec<String> = Vec::new();
    let mut new_slides: Vec<String> = Vec::new();
    let base_size = pres.child("sldSz").map(|s| {
        (
            s.attr("cx").map(str::to_string),
            s.attr("cy").map(str::to_string),
        )
    });

    for (idx, data) in iter {
        ctx.check_cancelled()?;
        let src = Src::open(ctx, data, idx)?;
        total_slides += src.slides.len() as u64;
        ctx.limits.check_pages(total_slides)?;
        let size = src.pres_xml.child("sldSz").map(|s| {
            (
                s.attr("cx").map(str::to_string),
                s.attr("cy").map(str::to_string),
            )
        });
        if size != base_size {
            ctx.warn(
                "W-SLIDES-SIZE-MISMATCH",
                format!(
                    "input {} has a different slide size; its slides keep their positions on the first deck's slide size",
                    idx + 1
                ),
            );
        }

        // Reuse identical masters.
        let mut map: BTreeMap<String, String> = BTreeMap::new();
        for m in src.pres_rels.of_type("slideMaster").filter(|r| !r.external) {
            let mut sig = Vec::new();
            src.signature(ctx, &m.target, 0, &mut sig)?;
            let Some(k) = known.iter().find(|k| k.sig == sig) else {
                continue;
            };
            let mut lmap = Vec::new();
            let mut ok = true;
            for l in src
                .rels(ctx, &m.target)?
                .of_type("slideLayout")
                .filter(|r| !r.external)
            {
                let mut ls = Vec::new();
                src.signature(ctx, &l.target, 0, &mut ls)?;
                match k.layouts.iter().find(|(s, _)| *s == ls) {
                    Some((_, name)) => lmap.push((l.target.clone(), name.clone())),
                    None => ok = false,
                }
            }
            if ok {
                map.insert(m.target.clone(), k.out_name.clone());
                map.extend(lmap);
            }
        }

        // Parts reachable from the slides.
        let mut copy: Vec<String> = Vec::new();
        let mut queued: BTreeSet<String> = BTreeSet::new();
        let mut queue: VecDeque<String> = src.slides.iter().cloned().collect();
        let mut dropped_types = BTreeSet::new();
        while let Some(p) = queue.pop_front() {
            if map.contains_key(&p) || !queued.insert(p.clone()) {
                continue;
            }
            if !src.zip.contains(&p) {
                continue;
            }
            copy.push(p.clone());
            for r in src.rels(ctx, &p)?.0 {
                if r.external {
                    continue;
                }
                if DROPPED.iter().any(|t| opc::type_is(&r.typ, t)) {
                    dropped_types.insert(r.typ.rsplit('/').next().unwrap_or_default().to_string());
                    continue;
                }
                if let (true, Some(nm)) = (opc::type_is(&r.typ, "notesMaster"), &notes_master) {
                    map.insert(r.target.clone(), nm.clone());
                    continue;
                }
                if !map.contains_key(&r.target) && !queued.contains(&r.target) {
                    queue.push_back(r.target.clone());
                }
            }
        }
        if !dropped_types.is_empty() {
            ctx.warn(
                "W-SLIDES-MERGE-DROPPED",
                format!(
                    "input {}: dropped parts the merged deck cannot keep consistently: {}",
                    idx + 1,
                    dropped_types.into_iter().collect::<Vec<_>>().join(", ")
                ),
            );
        }
        for p in &copy {
            let new = out.unique(p);
            map.insert(p.clone(), new);
        }

        // Copy parts with rewritten relationships.
        let mut missing = 0usize;
        for old in &copy {
            ctx.check_cancelled()?;
            let new = map
                .get(old)
                .cloned()
                .ok_or_else(|| OxiError::internal("unmapped part"))?;
            let mut bytes = src
                .zip
                .read(old)?
                .ok_or_else(|| OxiError::internal("reachable part vanished"))?;
            let typ = src.ct.of(old).map(str::to_string);
            if typ.as_deref() == Some(SLIDE_MASTER_CT) {
                let mut mx = xml::parse(&bytes, old, &ctx.limits)?;
                if let Some(list) = mx.child_mut("sldLayoutIdLst") {
                    for e in list.elements_mut().filter(|e| e.is("sldLayoutId")) {
                        let qname = e
                            .attrs
                            .iter()
                            .find(|(k, _)| k == "id")
                            .map(|(k, _)| k.clone())
                            .unwrap_or_else(|| "id".into());
                        e.set_attr(&qname, next_master_id.to_string());
                        next_master_id += 1;
                    }
                }
                bytes = mx.to_document().into_bytes();
                new_masters.push(new.clone());
            }
            if typ
                .as_deref()
                .is_some_and(|t| t.ends_with("notesMaster+xml"))
                && notes_master.is_none()
            {
                notes_master = Some(new.clone());
                new_notes_master = Some(new.clone());
            }
            let mut rels = Vec::new();
            for r in src.rels(ctx, old)?.0 {
                if DROPPED.iter().any(|t| opc::type_is(&r.typ, t)) {
                    continue;
                }
                if r.external {
                    rels.push(r);
                    continue;
                }
                match map.get(&r.target) {
                    Some(t) => rels.push(Rel {
                        target: t.clone(),
                        ..r
                    }),
                    None => missing += 1,
                }
            }
            if let Some(t) = &typ {
                out.add_content_type(&new, t);
            }
            out.data.insert(new.clone(), bytes);
            out.order.push(new.clone());
            if !rels.is_empty() {
                out.rels.insert(new, rels);
            }
        }
        if missing > 0 {
            ctx.warn(
                "W-SLIDES-MERGE-MISSING",
                format!(
                    "input {}: {missing} relationship(s) pointed to missing parts and were dropped",
                    idx + 1
                ),
            );
        }
        for m in new_masters.iter() {
            if known.iter().any(|k| &k.out_name == m) {
                continue;
            }
            let Some(old) = map.iter().find(|(_, v)| *v == m).map(|(k, _)| k.clone()) else {
                continue;
            };
            let mut sig = Vec::new();
            src.signature(ctx, &old, 0, &mut sig)?;
            let mut layouts = Vec::new();
            for l in src
                .rels(ctx, &old)?
                .of_type("slideLayout")
                .filter(|r| !r.external)
            {
                let mut ls = Vec::new();
                src.signature(ctx, &l.target, 0, &mut ls)?;
                if let Some(n) = map.get(&l.target) {
                    layouts.push((ls, n.clone()));
                }
            }
            known.push(KnownMaster {
                sig,
                out_name: m.clone(),
                layouts,
            });
        }
        for s in &src.slides {
            if let Some(n) = map.get(s) {
                new_slides.push(n.clone());
            }
        }
        // Table styles the copied tables may refer to.
        if let (Some(src_ts), Some(out_ts)) = (
            src.pres_rels.first("tableStyles").map(str::to_string),
            base.pres_rels.first("tableStyles").map(str::to_string),
        ) && let (Some(sb), Some(ob)) = (src.zip.read(&src_ts)?, out.data.get(&out_ts).cloned())
        {
            let sx = xml::parse(&sb, &src_ts, &ctx.limits)?;
            let mut ox = xml::parse(&ob, &out_ts, &ctx.limits)?;
            let have: BTreeSet<String> = ox
                .children_named("tblStyle")
                .filter_map(|s| s.attr("styleId").map(str::to_ascii_uppercase))
                .collect();
            let mut added = false;
            for s in sx.children_named("tblStyle") {
                let Some(id) = s.attr("styleId") else {
                    continue;
                };
                if have.contains(&id.to_ascii_uppercase()) {
                    continue;
                }
                let mut node = s.clone();
                for (k, v) in sx.attrs.iter().filter(|(k, _)| k.starts_with("xmlns")) {
                    if node.attr_q(k).is_none() {
                        node.attrs.push((k.clone(), v.clone()));
                    }
                }
                ox.children.push(XChild::El(node));
                added = true;
            }
            if added {
                out.data.insert(out_ts, ox.to_document().into_bytes());
            }
        }
    }

    // Register new masters, notes master and slides in presentation.xml.
    let p = prefix_of(&pres.name).unwrap_or("p").to_string();
    let r_prefix = pres
        .attrs
        .iter()
        .find(|(k, v)| k.starts_with("xmlns:") && v == REL_NS)
        .and_then(|(k, _)| k.strip_prefix("xmlns:"))
        .map(str::to_string)
        .unwrap_or_else(|| {
            pres.attrs.push(("xmlns:r".into(), REL_NS.into()));
            "r".to_string()
        });
    let qn = |local: &str| {
        if p.is_empty() {
            local.to_string()
        } else {
            format!("{p}:{local}")
        }
    };
    let pres_name = base.pres.clone();
    let add_rel = |out: &mut Out, typ: &str, target: &str| -> String {
        let id = out.new_rid(&pres_name);
        out.rels.entry(pres_name.clone()).or_default().push(Rel {
            id: id.clone(),
            typ: format!("{REL_BASE}/{typ}"),
            target: target.to_string(),
            external: false,
        });
        id
    };
    let child_index = |x: &XNode, local: &str| {
        x.children
            .iter()
            .position(|c| matches!(c, XChild::El(e) if e.is(local)))
    };
    if !new_masters.is_empty() {
        let mut entries = Vec::new();
        for m in &new_masters {
            let rid = add_rel(&mut out, "slideMaster", m);
            let mut e = XNode::new(qn("sldMasterId"));
            e.attrs.push(("id".into(), next_master_id.to_string()));
            next_master_id += 1;
            e.attrs.push((format!("{r_prefix}:id"), rid));
            entries.push(XChild::El(e));
        }
        match pres.child_mut("sldMasterIdLst") {
            Some(l) => l.children.extend(entries),
            None => {
                let mut l = XNode::new(qn("sldMasterIdLst"));
                l.children = entries;
                pres.children.insert(0, XChild::El(l));
            }
        }
    }
    if let Some(nm) = &new_notes_master {
        let rid = add_rel(&mut out, "notesMaster", nm);
        let mut e = XNode::new(qn("notesMasterId"));
        e.attrs.push((format!("{r_prefix}:id"), rid));
        let mut l = XNode::new(qn("notesMasterIdLst"));
        l.children.push(XChild::El(e));
        let at = child_index(&pres, "sldMasterIdLst").map_or(0, |i| i + 1);
        pres.children.insert(at, XChild::El(l));
    }
    if !new_slides.is_empty() {
        let mut entries = Vec::new();
        for s in &new_slides {
            let rid = add_rel(&mut out, "slide", s);
            let mut e = XNode::new(qn("sldId"));
            e.attrs.push(("id".into(), next_slide_id.to_string()));
            next_slide_id += 1;
            e.attrs.push((format!("{r_prefix}:id"), rid));
            entries.push(XChild::El(e));
        }
        match pres.child_mut("sldIdLst") {
            Some(l) => l.children.extend(entries),
            None => {
                let at = ["handoutMasterIdLst", "notesMasterIdLst", "sldMasterIdLst"]
                    .iter()
                    .find_map(|k| child_index(&pres, k))
                    .map_or(0, |i| i + 1);
                let mut l = XNode::new(qn("sldIdLst"));
                l.children = entries;
                pres.children.insert(at, XChild::El(l));
            }
        }
    }
    if let Some(ext) = pres.child_mut("extLst") {
        let before = ext.children.len();
        ext.children
            .retain(|c| !matches!(c, XChild::El(e) if e.attr("uri") == Some(SECTIONS_EXT)));
        if ext.children.len() != before {
            ctx.warn(
                "W-SLIDES-SECTIONS-DROPPED",
                "slide sections were removed so the merged slide list stays consistent",
            );
        }
    }
    out.data
        .insert(base.pres.clone(), pres.to_document().into_bytes());

    // Write the package.
    let mut w = ZipWriter::new();
    w.add("[Content_Types].xml", out.ct.to_xml().as_bytes(), true)?;
    if let Some(r) = out.rels.get("") {
        w.add("_rels/.rels", opc::rels_xml("", r).as_bytes(), true)?;
    }
    let stored_ext = [
        "png", "jpg", "jpeg", "gif", "wdp", "jdp", "mp4", "m4a", "mp3", "zip", "emz", "wmz",
    ];
    for name in &out.order {
        let Some(data) = out.data.get(name) else {
            continue;
        };
        let ext = name
            .rsplit_once('.')
            .map(|(_, e)| e.to_ascii_lowercase())
            .unwrap_or_default();
        w.add(name, data, !stored_ext.contains(&ext.as_str()))?;
        if let Some(r) = out.rels.get(name) {
            w.add(
                &opc::rels_name(name),
                opc::rels_xml(name, r).as_bytes(),
                true,
            )?;
        }
    }
    // Relationships of parts that have no data of their own (kept from the base).
    for (part, r) in &out.rels {
        if part.is_empty() || out.data.contains_key(part) {
            continue;
        }
        w.add(
            &opc::rels_name(part),
            opc::rels_xml(part, r).as_bytes(),
            true,
        )?;
    }
    w.finish()
}
