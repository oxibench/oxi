//! Oxibench: Archive family.
//!
//! Codecs `archive.decode.<format>` / `archive.encode.<format>` connect ZIP, TAR,
//! TGZ, TBZ2, TXZ, TZST, 7z, GZ, BZ2, XZ and ZSTD with `Ir(Archive)`; RAR is
//! decode only. User tools: `archive.create`, `archive.strip`, `archive.extract`, `archive.list`,
//! `archive.test`, `archive.protect` and `archive.unlock`. Conversion between
//! archive formats goes through the planner (zip -> `Ir(Archive)` -> tgz).
//!
//! # Safety model
//!
//! Archives are the inputs most often crafted to attack, so every reader:
//!
//! - checks the declared entry count against `max_entries` before reading
//!   entries (ZIP, 7z, RAR), or counts entries one by one (TAR);
//! - decompresses in 64 KiB chunks and calls `check_decompressed` after every
//!   chunk, so a bomb stops at the limit; buffers grow with the bytes actually
//!   produced, never with a size a header declares;
//! - shares one budget with archives nested inside it, so the decompression,
//!   ratio and entry limits apply across the whole run. Nested archives are
//!   only expanded by `archive.extract` with `nested=true`, `max_depth` deep.
//!
//! Decoders keep each stored path as is in `Entry::path`, so `probe` and `list`
//! can report hostile entries. Every tool that produces files refuses:
//!
//! - unsafe paths (`..`, absolute, drive-qualified, NUL): `E-ARCHIVE-PATH-TRAVERSAL`;
//! - paths over 4096 bytes or with a component over 255 bytes: `E-ARCHIVE-NAME-TOO-LONG`;
//! - files written through a symbolic link stored earlier: `E-ARCHIVE-PATH-TRAVERSAL`;
//! - hard links (`E-ARCHIVE-HARDLINK`) and device nodes, FIFOs and sockets
//!   (`E-ARCHIVE-SPECIAL-FILE`);
//!
//! unless `skip_unsafe` is set, which skips them with a warning. Symbolic links
//! are never followed and never created (skipped with a warning by default).
//!
//! # Names
//!
//! - Directory paths are stored without their trailing `/` in the IR.
//! - Duplicate paths: decoders keep every entry in stored order. `extract` and
//!   the ZIP writer keep the last entry of a duplicated path, in the position of
//!   the first, and warn `W-ARCHIVE-DUPLICATE` (TAR semantics: later wins).
//! - Paths that differ only by letter case: `extract` renames the later one to
//!   `name~2.ext` (`~3`, ...) and warns `W-ARCHIVE-CASE-COLLISION`, or fails with
//!   `E-ARCHIVE-CASE-COLLISION` when `on_collision=error`.
//! - A path that is a file and also the parent of another entry fails with
//!   `E-ARCHIVE-PATH-CONFLICT` (or is skipped with `skip_unsafe`).
//! - Overlong names are kept by decoders and refused by `extract` (see above).
//! - Names that are not valid UTF-8 have invalid bytes replaced (`W-ARCHIVE-NAME-ENCODING`).
//!
//! # Encryption
//!
//! ZIP AES (and ZipCrypto for reading) and 7z AES use `ctx.password`. Without a
//! password an encrypted entry fails with `E-ARCHIVE-ENCRYPTED`; a wrong one
//! with `E-ARCHIVE-PASSWORD-WRONG`. AES salts are random, so encrypted output
//! is never byte-identical even with `ctx.deterministic`.

mod codecs;
mod dispatch;
mod model;
mod probe;
#[cfg(feature = "rar")]
mod rar;
mod sevenz;
mod streams;
mod tarf;
mod tools;
mod util;
mod zipf;

use model::Fmt;
use oxi_core::Registry;

/// Register this crate's tools, probers and detectors.
pub fn register(reg: &mut Registry) {
    for fmt in Fmt::ALL {
        #[cfg(not(feature = "rar"))]
        if fmt == Fmt::Rar {
            continue;
        }
        reg.add(codecs::Decode(fmt));
        if fmt != Fmt::Rar {
            reg.add(codecs::Encode(fmt));
        }
    }
    reg.add(tools::Create);
    reg.add(tools::Strip);
    reg.add(tools::Extract);
    reg.add(tools::List);
    reg.add(tools::Test);
    reg.add(tools::Protect);
    reg.add(tools::Unlock);
    reg.add_prober(probe::ArchiveProber);
}
