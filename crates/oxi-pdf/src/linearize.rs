//! A linearized ("fast web view") writer, after ISO 32000-1 Annex F.
//!
//! Layout: header, linearization dictionary, first-page cross-reference
//! section, catalog and page tree root, primary hint stream, the first page
//! and everything it uses, the remaining pages in order, other objects, and
//! the main cross-reference section.
//!
//! Best effort: the page offset hint table is computed from real object
//! counts and lengths, but no objects are described as shared, and content
//! stream offsets are left at zero. Readers that use hints only as hints
//! (all common viewers) are fine; strict checkers may report hint warnings.

use crate::util::{self, visit};
use lopdf::{Document, Object, ObjectId, Writer};
use oxi_core::{Ctx, Result};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

/// Objects reachable from `start`, breadth-first, not following `/Parent`
/// and not entering pages other than `start`.
fn reachable(
    doc: &Document,
    start: ObjectId,
    pages: &BTreeSet<ObjectId>,
    taken: &BTreeSet<ObjectId>,
) -> Vec<ObjectId> {
    let mut out = Vec::new();
    let mut seen = BTreeSet::new();
    let mut queue = VecDeque::from([start]);
    while let Some(id) = queue.pop_front() {
        if taken.contains(&id) || !seen.insert(id) {
            continue;
        }
        let Some(obj) = doc.objects.get(&id) else {
            continue;
        };
        out.push(id);
        let mut refs = Vec::new();
        let mut collect = |o: &Object| {
            if let Object::Reference(r) = o {
                refs.push(*r);
            }
        };
        match obj {
            Object::Dictionary(d) => {
                for (k, v) in d.iter() {
                    if k != b"Parent" && k != b"P" {
                        visit(v, 0, &mut collect);
                    }
                }
            }
            other => visit(other, 0, &mut collect),
        }
        for r in refs {
            if !pages.contains(&r) || r == start {
                queue.push_back(r);
            }
        }
    }
    out
}

struct BitWriter {
    bytes: Vec<u8>,
    acc: u64,
    nbits: u32,
}

impl BitWriter {
    fn new() -> Self {
        Self {
            bytes: Vec::new(),
            acc: 0,
            nbits: 0,
        }
    }
    fn put(&mut self, value: u64, bits: u32) {
        for i in (0..bits).rev() {
            self.acc = (self.acc << 1) | ((value >> i) & 1);
            self.nbits += 1;
            if self.nbits == 8 {
                self.bytes.push(self.acc as u8);
                self.acc = 0;
                self.nbits = 0;
            }
        }
    }
    fn flush(&mut self) {
        if self.nbits > 0 {
            self.bytes.push((self.acc << (8 - self.nbits)) as u8);
            self.acc = 0;
            self.nbits = 0;
        }
    }
}

fn bits_for(max_delta: u64) -> u32 {
    64 - max_delta.leading_zeros()
}

/// Serialize a linearized file. The page tree must already be flat.
pub(crate) fn write(ctx: &Ctx, doc: &mut Document) -> Result<Vec<u8>> {
    let page_list = util::pages(ctx, doc)?;
    let page_ids: Vec<ObjectId> = page_list.iter().map(|p| p.id).collect();
    let page_set: BTreeSet<ObjectId> = page_ids.iter().copied().collect();
    let catalog_id = doc
        .trailer
        .get(b"Root")
        .and_then(Object::as_reference)
        .map_err(|_| util::corrupt("NO-CATALOG", "the document has no catalog"))?;
    let pages_root = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"Pages").ok())
        .and_then(|o| o.as_reference().ok());

    // Assign objects to sections.
    let mut taken = BTreeSet::new();
    let mut head = vec![catalog_id];
    taken.insert(catalog_id);
    if let Some(r) = pages_root {
        head.push(r);
        taken.insert(r);
    }
    let mut groups: Vec<Vec<ObjectId>> = Vec::new();
    for (k, id) in page_ids.iter().enumerate() {
        ctx.check_cancelled()?;
        ctx.progress((k + 1) as u64, page_ids.len() as u64, "page");
        let group = reachable(doc, *id, &page_set, &taken);
        taken.extend(group.iter().copied());
        groups.push(group);
    }
    let others: Vec<ObjectId> = doc
        .objects
        .keys()
        .filter(|id| !taken.contains(id))
        .copied()
        .collect();

    // Main section: pages 2.. and other objects, numbered from 1.
    let mut map: BTreeMap<ObjectId, ObjectId> = BTreeMap::new();
    let mut next = 1u32;
    for id in groups.iter().skip(1).flatten().chain(others.iter()) {
        map.insert(*id, (next, 0));
        next += 1;
    }
    let first_main = next; // the linearization dictionary
    let lin_num = next;
    next += 1;
    for id in head.iter().chain(groups.first().into_iter().flatten()) {
        map.insert(*id, (next, 0));
        next += 1;
    }
    let hint_num = next;
    let size = next + 1;

    // Renumber into a fresh object table.
    let objects = std::mem::take(&mut doc.objects);
    let mut renumbered: BTreeMap<u32, Object> = BTreeMap::new();
    let mut fix = |o: &mut Object| {
        if let Object::Reference(r) = o {
            *r = map.get(r).copied().unwrap_or((0, 0));
        }
    };
    for (id, mut obj) in objects {
        if let Some(new) = map.get(&id) {
            util::visit_mut(&mut obj, 0, &mut fix);
            renumbered.insert(new.0, obj);
        }
    }
    let mut trailer = Object::Dictionary(doc.trailer.clone());
    util::visit_mut(&mut trailer, 0, &mut fix);
    let trailer = match trailer {
        Object::Dictionary(d) => d,
        _ => lopdf::Dictionary::new(),
    };

    let serialize = |num: u32, obj: &Object| -> Result<Vec<u8>> {
        let mut buf = format!("{num} 0 obj\n").into_bytes();
        let mut obj = obj.clone();
        if let Object::Stream(s) = &mut obj {
            let len = s.content.len() as i64;
            s.dict.set("Length", len);
        }
        Writer::write_object(&mut buf, &obj).map_err(util::write_err)?;
        buf.extend_from_slice(b"\nendobj\n");
        Ok(buf)
    };
    let bytes_of = |ids: &[ObjectId]| -> Result<Vec<(u32, Vec<u8>)>> {
        ids.iter()
            .filter_map(|id| map.get(id))
            .filter_map(|(n, _)| renumbered.get(n).map(|o| (*n, o)))
            .map(|(n, o)| Ok((n, serialize(n, o)?)))
            .collect()
    };
    let head_bytes = bytes_of(&head)?;
    let page_bytes: Vec<Vec<(u32, Vec<u8>)>> =
        groups.iter().map(|g| bytes_of(g)).collect::<Result<_>>()?;
    let other_bytes = bytes_of(&others)?;

    // Primary hint stream: page offset table, then an empty shared object table.
    let counts: Vec<u64> = page_bytes.iter().map(|g| g.len() as u64).collect();
    let lengths: Vec<u64> = page_bytes
        .iter()
        .map(|g| g.iter().map(|(_, b)| b.len() as u64).sum())
        .collect();
    let min_count = counts.iter().copied().min().unwrap_or(0);
    let min_len = lengths.iter().copied().min().unwrap_or(0);
    let count_bits = bits_for(counts.iter().map(|c| c - min_count).max().unwrap_or(0));
    let len_bits = bits_for(lengths.iter().map(|l| l - min_len).max().unwrap_or(0));
    let first_page_obj = page_ids
        .first()
        .and_then(|id| map.get(id))
        .map_or(0, |(n, _)| *n);

    let build_hint = |first_page_offset: u64| -> (Vec<u8>, usize) {
        let mut w = BitWriter::new();
        w.put(min_count, 32);
        w.put(first_page_offset, 32);
        w.put(u64::from(count_bits), 16);
        w.put(min_len, 32);
        w.put(u64::from(len_bits), 16);
        w.put(0, 32); // least content offset
        w.put(0, 16);
        w.put(0, 32); // least content length
        w.put(0, 16);
        w.put(0, 16); // bits for shared object count
        w.put(0, 16); // bits for shared object id
        w.put(0, 16); // bits for numerator
        w.put(0, 16); // denominator
        for c in &counts {
            w.put(c - min_count, count_bits);
        }
        w.flush();
        for l in &lengths {
            w.put(l - min_len, len_bits);
        }
        w.flush();
        let shared_offset = w.bytes.len();
        for v in [0u64; 4] {
            w.put(v, 32);
        }
        w.put(0, 16);
        w.put(0, 32);
        w.put(0, 16);
        w.flush();
        (w.bytes, shared_offset)
    };
    let hint_obj = |first_page_offset: u64| -> Vec<u8> {
        let (data, shared) = build_hint(first_page_offset);
        let mut buf = format!(
            "{hint_num} 0 obj\n<< /S {shared:010} /Length {:010} >>\nstream\n",
            data.len()
        )
        .into_bytes();
        buf.extend_from_slice(&data);
        buf.extend_from_slice(b"\nendstream\nendobj\n");
        buf
    };

    let version = if doc.version.as_str() < "1.4" {
        "1.4".to_string()
    } else {
        doc.version.clone()
    };
    let mut out = format!("%PDF-{version}\n").into_bytes();
    out.extend_from_slice(b"%\xe2\xe3\xcf\xd3\n");

    let lin_offset = out.len();
    let lin_placeholder = format!(
        "{lin_num} 0 obj\n<< /Linearized 1 /L {:010} /H [ {:010} {:010} ] /O {first_page_obj} /E {:010} /N {} /T {:010} >>\nendobj\n",
        0,
        0,
        0,
        0,
        page_ids.len(),
        0
    );
    out.extend_from_slice(lin_placeholder.as_bytes());

    // First-page cross-reference section (objects lin_num .. size-1).
    let first_xref_offset = out.len();
    let first_count = size - first_main;
    out.extend_from_slice(format!("xref\n{first_main} {first_count}\n").as_bytes());
    let entries_at = out.len();
    out.extend(std::iter::repeat_n(b' ', 20 * first_count as usize));
    let mut first_trailer = lopdf::Dictionary::new();
    first_trailer.set("Size", i64::from(size));
    for key in [b"Root".as_slice(), b"Info", b"ID"] {
        if let Ok(v) = trailer.get(key) {
            first_trailer.set(key.to_vec(), v.clone());
        }
    }
    out.extend_from_slice(b"trailer\n");
    Writer::write_object(&mut out, &Object::Dictionary(first_trailer)).map_err(util::write_err)?;
    // `/Prev` must be patched later: append it as a fixed-width key.
    out.truncate(out.len().saturating_sub(2)); // drop ">>"
    let prev_at = out.len() + 6;
    out.extend_from_slice(format!("/Prev {:010}>>\nstartxref\n0\n%%EOF\n", 0).as_bytes());

    let mut offsets: BTreeMap<u32, usize> = BTreeMap::new();
    offsets.insert(lin_num, lin_offset);
    for (n, b) in &head_bytes {
        offsets.insert(*n, out.len());
        out.extend_from_slice(b);
    }
    let hint_offset = out.len();
    // The first page follows the hint stream, and hint-table offsets are
    // counted as if the hint stream were absent: so it starts at `hint_offset`.
    let hint = hint_obj(hint_offset as u64);
    offsets.insert(hint_num, out.len());
    out.extend_from_slice(&hint);
    for (n, b) in page_bytes.first().into_iter().flatten() {
        offsets.insert(*n, out.len());
        out.extend_from_slice(b);
    }
    let end_first = out.len();
    for (n, b) in page_bytes
        .iter()
        .skip(1)
        .flatten()
        .chain(other_bytes.iter())
    {
        offsets.insert(*n, out.len());
        out.extend_from_slice(b);
    }

    // Main cross-reference section (objects 0 .. first_main-1).
    let main_xref_offset = out.len();
    out.extend_from_slice(format!("xref\n0 {first_main}\n0000000000 65535 f\r\n").as_bytes());
    let t_offset = main_xref_offset + 4;
    for n in 1..first_main {
        let off = offsets.get(&n).copied().unwrap_or(0);
        out.extend_from_slice(format!("{off:010} 00000 n\r\n").as_bytes());
    }
    out.extend_from_slice(
        format!("trailer\n<< /Size {first_main} >>\nstartxref\n{first_xref_offset}\n%%EOF\n")
            .as_bytes(),
    );
    let total = out.len();

    // Patch the placeholders.
    let mut entries = Vec::with_capacity(20 * first_count as usize);
    for n in first_main..size {
        let off = offsets.get(&n).copied().unwrap_or(0);
        entries.extend_from_slice(format!("{off:010} 00000 n\r\n").as_bytes());
    }
    patch(&mut out, entries_at, &entries);
    patch(
        &mut out,
        prev_at,
        format!("{main_xref_offset:010}").as_bytes(),
    );
    let lin = format!(
        "{lin_num} 0 obj\n<< /Linearized 1 /L {total:010} /H [ {hint_offset:010} {:010} ] /O {first_page_obj} /E {end_first:010} /N {} /T {t_offset:010} >>\nendobj\n",
        hint.len(),
        page_ids.len()
    );
    if lin.len() == lin_placeholder.len() {
        patch(&mut out, lin_offset, lin.as_bytes());
    }
    Ok(out)
}

fn patch(buf: &mut [u8], at: usize, bytes: &[u8]) {
    if let Some(slot) = buf.get_mut(at..at + bytes.len()) {
        slot.copy_from_slice(bytes);
    }
}
