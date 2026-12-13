//! The archive prober: entry counts, sizes, ratio, encryption and traversal,
//! from the directory alone where the format has one.

use crate::dispatch;
use crate::model::{Fmt, RawEntry, RawKind};
use crate::streams;
use crate::util::{self, Budget, Mode};
use oxi_core::format::FormatId;
use oxi_core::ir::Data;
use oxi_core::probe::flags;
use oxi_core::{Blob, Ctx, ErrorKind, ProbeReport, Prober, Result};

pub(crate) struct ArchiveProber;

static FORMATS: &[FormatId] = &[
    oxi_core::format::ZIP,
    oxi_core::format::TAR,
    oxi_core::format::TGZ,
    oxi_core::format::TBZ2,
    oxi_core::format::TXZ,
    oxi_core::format::TZST,
    oxi_core::format::SEVENZ,
    #[cfg(feature = "rar")]
    oxi_core::format::RAR,
    oxi_core::format::GZ,
    oxi_core::format::BZ2,
    oxi_core::format::XZ,
    oxi_core::format::ZSTD,
];

fn int(v: u64) -> Data {
    Data::Int(i64::try_from(v).unwrap_or(i64::MAX))
}

/// Whether an entry would escape the output directory, by its path or link target.
fn escapes(e: &RawEntry) -> bool {
    if util::check_path(&e.path) == Some(util::Refusal::Traversal) {
        return true;
    }
    match &e.kind {
        RawKind::Symlink(t) if !t.is_empty() => util::link_escapes(&e.path, t),
        RawKind::HardLink(t) => !util::is_safe_path(t),
        _ => false,
    }
}

impl Prober for ArchiveProber {
    fn formats(&self) -> &'static [FormatId] {
        FORMATS
    }

    fn probe(&self, ctx: &Ctx, blob: &Blob, report: &mut ProbeReport) -> Result<()> {
        let size = blob.data.len() as u64;
        let fmt = report
            .format_id()
            .and_then(Fmt::from_id)
            .or_else(|| Fmt::sniff(&blob.data))
            .map(|f| dispatch::upgrade_to_tar(f, &blob.data))
            .ok_or_else(|| util::corrupt("not an archive"))?;
        let budget = Budget::new(ctx, size);

        let mut declared_only = false;
        let listed = if fmt.is_single() {
            // No directory: report the size the stream declares, without decompressing.
            declared_only = true;
            let declared = fmt
                .codec()
                .and_then(|c| streams::declared_size(c, &blob.data));
            let mut e = RawEntry::new(blob.stem().unwrap_or("data").to_string(), RawKind::File);
            e.size = declared.unwrap_or(0);
            e.compressed = Some(size);
            Ok((vec![e], declared.is_some()))
        } else {
            dispatch::read_entries(fmt, &blob.data, blob.stem(), &budget, Mode::List)
                .map(|v| (v, true))
        };
        let (entries, size_known) = match listed {
            Ok(v) => v,
            Err(e) if e.kind == ErrorKind::Password => {
                // Encrypted headers: nothing can be listed without the password.
                report.set_details(
                    "archive",
                    Data::Object(vec![
                        ("format".into(), Data::String(fmt.id().as_str().into())),
                        ("encrypted_headers".into(), Data::Bool(true)),
                    ])
                    .into(),
                );
                report.flag(flags::ENCRYPTED);
                return Ok(());
            }
            Err(e) => return Err(e),
        };

        let count = |k: &str| entries.iter().filter(|e| e.kind.name() == k).count() as u64;
        // Regular file content only: ZIP and 7z store a symlink's target as its data, TAR does not.
        let total: u64 = entries
            .iter()
            .filter(|e| matches!(e.kind, RawKind::File))
            .map(|e| e.size)
            .fold(0, u64::saturating_add);
        let encrypted = entries.iter().filter(|e| e.encrypted).count() as u64;
        let traversal = entries.iter().filter(|e| escapes(e)).count() as u64;
        let ratio = if size == 0 {
            0.0
        } else {
            total as f64 / size as f64
        };
        let limits = &ctx.limits;
        let bomb = size_known
            && (total > limits.max_decompressed_bytes
                || (total > (1 << 20) && total / size.max(1) > limits.max_ratio));

        let mut details = vec![
            (
                "format".to_string(),
                Data::String(fmt.id().as_str().to_string()),
            ),
            ("entries".to_string(), int(entries.len() as u64)),
            ("files".to_string(), int(count("file"))),
            ("dirs".to_string(), int(count("dir"))),
            ("symlinks".to_string(), int(count("symlink"))),
            ("hardlinks".to_string(), int(count("hardlink"))),
            (
                "special_files".to_string(),
                int(entries
                    .iter()
                    .filter(|e| matches!(e.kind, RawKind::Special(_)))
                    .count() as u64),
            ),
            (
                "total_uncompressed_size".to_string(),
                if size_known { int(total) } else { Data::Null },
            ),
            ("compressed_size".to_string(), int(size)),
            (
                "compression_ratio".to_string(),
                if size_known {
                    Data::Float((ratio * 100.0).round() / 100.0)
                } else {
                    Data::Null
                },
            ),
            ("encrypted_entries".to_string(), int(encrypted)),
            ("path_traversal_entries".to_string(), int(traversal)),
        ];
        if declared_only {
            details.push(("size_declared".to_string(), Data::Bool(true)));
        }
        report.set_details("archive", Data::Object(details).into());
        if bomb {
            report.flag(flags::ZIP_BOMB_RATIO);
        }
        if traversal > 0 {
            report.flag(flags::PATH_TRAVERSAL);
        }
        if encrypted > 0 {
            report.flag(flags::ENCRYPTED);
        }
        Ok(())
    }
}
