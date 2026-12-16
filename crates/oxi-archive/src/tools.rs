//! User tools: create, extract, list, test, protect and unlock.

use crate::codecs::one_blob;
use crate::dispatch::{self, WriteOpts};
use crate::model::{Fmt, RawEntry, RawKind, to_ir};
use crate::util::{self, Budget, Mode, Refusal};
use oxi_core::format::{self, FormatId};
use oxi_core::ir::{Archive, Data, Entry, EntryKind};
use oxi_core::{
    Blob, Bytes, Ctx, IrKind, Kind, OptionSchema, Options, OxiError, Result, Role, Signature, Tool,
    ToolOptions, Value,
};
use std::collections::{HashMap, HashSet};

fn fmt_from_choice(s: &str) -> Result<Fmt> {
    FormatId::parse(s)
        .and_then(Fmt::from_id)
        .filter(|f| *f != Fmt::Rar)
        .ok_or_else(|| {
            OxiError::usage(
                "E-ARCHIVE-FORMAT",
                format!("cannot write archives as `{s}`"),
            )
        })
}

// ------------------------------------------------------------------ create

#[derive(ToolOptions, Debug)]
struct CreateOpts {
    /// Archive format to write
    #[opt(
        default = "zip",
        choices = ["zip", "tar", "tgz", "tbz2", "txz", "tzst", "7z", "gz", "bz2", "xz", "zstd"]
    )]
    format: String,
    /// Compression level, 0 (store) to 9 (smallest); the format's default when unset
    #[opt(range = 0..=9)]
    level: Option<u32>,
    /// Encrypt with AES-256 using the run's password (ZIP only)
    encrypt: bool,
}

/// `archive.create`: files to one archive.
pub(crate) struct Create;

impl Tool for Create {
    fn id(&self) -> &'static str {
        "archive.create"
    }
    fn summary(&self) -> &'static str {
        "Pack files into an archive (zip, tar, tar.gz, 7z, ...)"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform).many_in()
    }
    fn options(&self) -> &'static OptionSchema {
        CreateOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = CreateOpts::from_options(opts)?;
        let fmt = fmt_from_choice(&o.format)?;
        let total = inputs.len() as u64;
        ctx.limits.check_entries(total)?;
        let mut entries = Vec::with_capacity(inputs.len());
        for (i, value) in inputs.into_iter().enumerate() {
            ctx.check_cancelled()?;
            let blob = value.into_blob()?;
            let path = match &blob.name {
                Some(n) => util::normalize(n),
                None => {
                    let ext = blob
                        .format
                        .map(|f| format!(".{}", f.extension()))
                        .unwrap_or_default();
                    format!("file-{:03}{ext}", i + 1)
                }
            };
            if let Some(refusal) = blob
                .name
                .as_deref()
                .and_then(util::check_path)
                .or_else(|| path.is_empty().then_some(Refusal::Traversal))
            {
                return Err(util::refusal_error(
                    refusal,
                    blob.name.as_deref().unwrap_or(""),
                ));
            }
            let mode = ctx.input_modes.get(i).copied().flatten().unwrap_or(0o644);
            entries.push(Entry {
                path,
                kind: EntryKind::File,
                mode: Some(mode),
                mtime: Some(ctx.now_epoch),
                data: blob.data,
            });
            ctx.progress(i as u64 + 1, total, "file");
        }
        if ctx.deterministic {
            entries.sort_by(|a, b| a.path.cmp(&b.path));
        }
        // Several files make `archive.tar.gz`; one file `notes.tar.gz`.
        let stem = match entries.as_slice() {
            [one] => util::basename(util::strip_ext(&one.path)).to_string(),
            _ => "archive".to_string(),
        };
        let archive = Archive { entries };
        let write = WriteOpts {
            level: o.level,
            password: if o.encrypt {
                Some(ctx.password.clone().ok_or_else(|| {
                    OxiError::password(
                        "E-ARCHIVE-PASSWORD-REQUIRED",
                        "encryption was requested but no password was given",
                    )
                })?)
            } else {
                None
            },
            zip64: false,
        };
        let (bytes, name) = dispatch::write_entries(ctx, fmt, &archive, &write)?;
        let mut blob = Blob::new(bytes, fmt.id());
        blob.name = name.or_else(|| {
            let stem = if stem.is_empty() { "archive" } else { &stem };
            Some(format!("{stem}.{}", fmt.file_ext()))
        });
        Ok(vec![blob.into()])
    }
}

// ------------------------------------------------------------------ strip

/// `archive.strip`: drop comments and timestamps by decoding and re-encoding.
pub(crate) struct Strip;

impl Tool for Strip {
    fn id(&self) -> &'static str {
        "archive.strip"
    }
    fn summary(&self) -> &'static str {
        "Remove archive comments and entry timestamps"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _opts: &Options) -> Result<Vec<Value>> {
        let mut out = Vec::with_capacity(inputs.len());
        for input in inputs {
            ctx.check_cancelled()?;
            out.push(strip_archive(ctx, input.into_blob()?)?);
        }
        Ok(out)
    }
}

fn strip_archive(ctx: &Ctx, blob: Blob) -> Result<Value> {
    let format = ctx.format_of(&blob)?;
    let name = blob.name.clone();
    let mut archive = ctx
        .convert(Value::Bytes(blob), Kind::Ir(oxi_core::IrKind::Archive))?
        .into_archive()?;
    for entry in &mut archive.entries {
        entry.mtime = Some(0);
    }
    let mut inner = ctx.clone();
    inner.strip_metadata = true;
    let mut stripped = inner.to_format(Value::from(archive), format)?;
    if stripped.name.is_none() {
        stripped.name = name;
    }
    Ok(Value::Bytes(stripped))
}

// ------------------------------------------------------------------ extract

#[derive(ToolOptions, Debug)]
struct ExtractOpts {
    /// Only extract entries matching one of these globs (`*`, `?`, `**`)
    include: Vec<String>,
    /// Skip entries matching one of these globs
    exclude: Vec<String>,
    /// Remove this many leading path components from each entry
    #[opt(default = 0, range = 0..=255)]
    strip_components: u32,
    /// Skip unsafe entries (path traversal, overlong names, hard links, devices) instead of failing
    skip_unsafe: bool,
    /// What to do with symbolic links; they are never followed or created
    #[opt(default = "skip", choices = ["skip", "error"])]
    symlinks: String,
    /// Also extract archives found inside the archive, under the same limits
    nested: bool,
    /// Names that differ only by letter case: rename the later one, or fail
    #[opt(default = "rename", choices = ["rename", "error"])]
    on_collision: String,
}

/// Output names collected so far, with the duplicate and collision policy.
struct Collector<'c> {
    ctx: &'c Ctx,
    out: Vec<(String, Bytes)>,
    /// Original name -> output index.
    exact: HashMap<String, usize>,
    /// Lower-cased output name -> output index.
    folded: HashMap<String, usize>,
    /// Lower-cased directories implied by output names.
    dirs: HashSet<String>,
    /// Lower-cased paths of symlink entries.
    links: HashSet<String>,
    rename: bool,
}

impl<'c> Collector<'c> {
    fn new(ctx: &'c Ctx, rename: bool) -> Self {
        Self {
            ctx,
            out: Vec::new(),
            exact: HashMap::new(),
            folded: HashMap::new(),
            dirs: HashSet::new(),
            links: HashSet::new(),
            rename,
        }
    }

    /// Whether any proper parent of `name` is a symlink entry.
    fn through_link(&self, name: &str) -> bool {
        let lower = name.to_lowercase();
        let mut prefix = String::new();
        let parts: Vec<&str> = lower.split('/').collect();
        for part in parts.iter().take(parts.len().saturating_sub(1)) {
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(part);
            if self.links.contains(&prefix) {
                return true;
            }
        }
        false
    }

    /// Whether `name` clashes with a file used as a directory, or the reverse.
    fn conflicts(&self, lower: &str) -> bool {
        if self.dirs.contains(lower) {
            return true;
        }
        let mut prefix = String::new();
        let parts: Vec<&str> = lower.split('/').collect();
        for part in parts.iter().take(parts.len().saturating_sub(1)) {
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(part);
            if self.folded.contains_key(&prefix) {
                return true;
            }
        }
        false
    }

    fn push(&mut self, name: String, data: Bytes, skip_unsafe: bool) -> Result<()> {
        if let Some(&i) = self.exact.get(&name) {
            self.ctx.warn(
                "W-ARCHIVE-DUPLICATE",
                format!("`{name}` appears more than once; the last entry is kept"),
            );
            if let Some(slot) = self.out.get_mut(i) {
                slot.1 = data;
            }
            return Ok(());
        }
        let mut chosen = name.clone();
        if self.folded.contains_key(&chosen.to_lowercase()) {
            if !self.rename {
                return Err(OxiError::corrupt(
                    "E-ARCHIVE-CASE-COLLISION",
                    format!("`{name}` differs from another entry only by letter case"),
                )
                .with_hint("pass on_collision=rename to keep both under distinct names"));
            }
            let stem = util::strip_ext(&name).to_string();
            let ext = name.get(stem.len()..).unwrap_or("").to_string();
            let mut n = 2u32;
            loop {
                let candidate = format!("{stem}~{n}{ext}");
                if !self.folded.contains_key(&candidate.to_lowercase()) {
                    chosen = candidate;
                    break;
                }
                n = n.saturating_add(1);
            }
            self.ctx.warn(
                "W-ARCHIVE-CASE-COLLISION",
                format!(
                    "`{name}` differs from another entry only by letter case; written as `{chosen}`"
                ),
            );
        }
        let lower = chosen.to_lowercase();
        if self.conflicts(&lower) {
            if skip_unsafe {
                self.ctx.warn(
                    "W-ARCHIVE-SKIPPED",
                    format!("skipped `{name}`: a file and a directory share its path"),
                );
                return Ok(());
            }
            return Err(OxiError::corrupt(
                "E-ARCHIVE-PATH-CONFLICT",
                format!("`{name}` is both a file and a directory in this archive"),
            )
            .with_hint("pass skip_unsafe to skip the later entry"));
        }
        let mut prefix = String::new();
        let parts: Vec<&str> = lower.split('/').collect();
        for part in parts.iter().take(parts.len().saturating_sub(1)) {
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(part);
            self.dirs.insert(prefix.clone());
        }
        self.exact.insert(name, self.out.len());
        self.folded.insert(lower, self.out.len());
        self.out.push((chosen, data));
        Ok(())
    }
}

/// Fail with `err`, or warn and skip when `skip` is set.
fn refuse(ctx: &Ctx, skip: bool, err: OxiError) -> Result<()> {
    if skip {
        ctx.warn("W-ARCHIVE-SKIPPED", format!("skipped: {}", err.message));
        Ok(())
    } else {
        Err(err)
    }
}

/// `dir/a.tar.gz` -> `dir/a`.
fn nested_dir(path: &str) -> String {
    let once = util::strip_ext(path);
    once.strip_suffix(".tar").unwrap_or(once).to_string()
}

struct Extractor<'a, 'c> {
    opts: &'a ExtractOpts,
    budget: &'a Budget<'c>,
    coll: Collector<'c>,
}

impl Extractor<'_, '_> {
    fn level(
        &mut self,
        fmt: Fmt,
        data: &[u8],
        stem: Option<&str>,
        prefix: &str,
        depth: u32,
    ) -> Result<()> {
        let ctx = self.budget.ctx;
        let skip = self.opts.skip_unsafe;
        let entries = dispatch::read_entries(fmt, data, stem, self.budget, Mode::Data)?;
        for e in entries {
            ctx.check_cancelled()?;
            if let Some(refusal) = util::check_path(&e.path) {
                refuse(ctx, skip, util::refusal_error(refusal, &e.path))?;
                continue;
            }
            let mut rel = util::normalize(&e.path);
            if depth == 0 {
                if !self.opts.include.is_empty()
                    && !self.opts.include.iter().any(|p| util::glob_match(p, &rel))
                {
                    continue;
                }
                if self.opts.exclude.iter().any(|p| util::glob_match(p, &rel)) {
                    continue;
                }
                let strip = self.opts.strip_components as usize;
                if strip > 0 {
                    let parts: Vec<&str> = rel.split('/').collect();
                    if parts.len() <= strip {
                        continue;
                    }
                    rel = parts.get(strip..).unwrap_or_default().join("/");
                }
            }
            if rel.is_empty() {
                continue;
            }
            let full = if prefix.is_empty() {
                rel
            } else {
                format!("{prefix}/{rel}")
            };
            match e.kind {
                RawKind::Dir => {}
                RawKind::Symlink(target) => {
                    self.coll.links.insert(full.to_lowercase());
                    if self.opts.symlinks == "error" {
                        return Err(OxiError::unsupported(
                            "E-ARCHIVE-SYMLINK",
                            format!("entry `{full}` is a symbolic link to `{target}`"),
                        )
                        .with_hint("symbolic links are never created; pass symlinks=skip to skip them"));
                    }
                    ctx.warn(
                        "W-ARCHIVE-SYMLINK-SKIPPED",
                        format!("symbolic link `{full}` -> `{target}` was not created"),
                    );
                }
                RawKind::HardLink(target) => refuse(
                    ctx,
                    skip,
                    OxiError::unsupported(
                        "E-ARCHIVE-HARDLINK",
                        format!("entry `{full}` is a hard link to `{target}`"),
                    )
                    .with_hint("hard links are never created; pass skip_unsafe to skip them"),
                )?,
                RawKind::Special(what) => refuse(
                    ctx,
                    skip,
                    OxiError::unsupported(
                        "E-ARCHIVE-SPECIAL-FILE",
                        format!("entry `{full}` is a {what}"),
                    )
                    .with_hint("device nodes, FIFOs and sockets are never created; pass skip_unsafe to skip them"),
                )?,
                RawKind::File => {
                    if self.coll.through_link(&full) {
                        refuse(
                            ctx,
                            skip,
                            OxiError::corrupt(
                                "E-ARCHIVE-PATH-TRAVERSAL",
                                format!("entry `{full}` would be written through a symbolic link in the archive"),
                            )
                            .with_hint("the archive may be malicious; pass skip_unsafe to skip such entries"),
                        )?;
                        continue;
                    }
                    if self.opts.nested && self.nested(&full, &e.data, depth)? {
                        continue;
                    }
                    self.coll.push(full, e.data, skip)?;
                }
            }
        }
        Ok(())
    }

    /// Expand an archive found inside the archive. `Ok(false)` when the entry is
    /// not an archive (or not a readable one), so it is written as a file.
    fn nested(&mut self, full: &str, data: &Bytes, depth: u32) -> Result<bool> {
        let ctx = self.budget.ctx;
        let Some(inner) = Fmt::sniff(data).map(|f| dispatch::upgrade_to_tar(f, data)) else {
            return Ok(false);
        };
        ctx.limits.check_depth(depth.saturating_add(1))?;
        let (prefix, stem) = if inner.is_single() {
            let target = util::strip_ext(full);
            let parent = target
                .rfind('/')
                .map_or("", |i| target.get(..i).unwrap_or(""));
            (parent.to_string(), Some(util::basename(target).to_string()))
        } else {
            (nested_dir(full), None)
        };
        let saved = self.coll.out.len();
        match self.level(
            inner,
            data,
            stem.as_deref(),
            &prefix,
            depth.saturating_add(1),
        ) {
            Ok(()) => Ok(true),
            Err(e)
                if matches!(
                    e.kind,
                    oxi_core::ErrorKind::Corrupt | oxi_core::ErrorKind::Unsupported
                ) && self.coll.out.len() == saved =>
            {
                ctx.warn(
                    "W-ARCHIVE-NESTED",
                    format!(
                        "`{full}` looks like an archive but could not be read ({}); kept as a file",
                        e.code
                    ),
                );
                Ok(false)
            }
            Err(e) => Err(e),
        }
    }
}

/// `archive.extract`: an archive to its files.
pub(crate) struct Extract;

impl Tool for Extract {
    fn id(&self) -> &'static str {
        "archive.extract"
    }
    fn summary(&self) -> &'static str {
        "Unpack an archive to its files, refusing unsafe paths"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Any, Role::Transform).many_out()
    }
    fn options(&self) -> &'static OptionSchema {
        ExtractOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = ExtractOpts::from_options(opts)?;
        let blob = one_blob(inputs)?;
        ctx.limits.check_input(blob.data.len() as u64)?;
        let fmt = dispatch::input_format(ctx, &blob)?;
        let budget = Budget::new(ctx, blob.data.len() as u64);
        let mut ex = Extractor {
            opts: &o,
            budget: &budget,
            coll: Collector::new(ctx, o.on_collision == "rename"),
        };
        ex.level(fmt, &blob.data, blob.stem(), "", 0)?;
        if ex.coll.out.is_empty() {
            let filtered = !o.include.is_empty() || !o.exclude.is_empty() || o.skip_unsafe;
            let (msg, hint) = if filtered {
                (
                    "nothing was extracted: the filters or --skip-unsafe left no files",
                    "check --include / --exclude, or run `oxi archive list` to see the entries",
                )
            } else {
                (
                    "the archive holds no files (only folders, links or nothing)",
                    "run `oxi archive list` to see its entries",
                )
            };
            return Err(OxiError::usage("E-ARCHIVE-EMPTY", msg).with_hint(hint));
        }
        Ok(ex
            .coll
            .out
            .into_iter()
            .map(|(name, data)| {
                let ext = name
                    .rsplit_once('.')
                    .map(|(_, e)| e)
                    .filter(|e| !e.contains('/'));
                let format = ext.and_then(FormatId::from_extension);
                Value::Bytes(Blob {
                    data,
                    format,
                    name: Some(name),
                })
            })
            .collect())
    }
}

// ------------------------------------------------------------------ list

fn opt_int(v: Option<i64>) -> Data {
    v.map_or(Data::Null, Data::Int)
}

fn entry_data(e: &RawEntry) -> Data {
    let mut fields = vec![
        ("path".to_string(), Data::String(e.path.clone())),
        ("kind".to_string(), Data::String(e.kind.name().to_string())),
        (
            "size".to_string(),
            Data::Int(i64::try_from(e.size).unwrap_or(i64::MAX)),
        ),
        (
            "compressed_size".to_string(),
            opt_int(e.compressed.map(|c| i64::try_from(c).unwrap_or(i64::MAX))),
        ),
        ("mode".to_string(), opt_int(e.mode.map(i64::from))),
        ("mtime".to_string(), opt_int(e.mtime)),
        ("encrypted".to_string(), Data::Bool(e.encrypted)),
    ];
    if let RawKind::Symlink(t) | RawKind::HardLink(t) = &e.kind
        && !t.is_empty()
    {
        fields.push(("target".to_string(), Data::String(t.clone())));
    }
    Data::Object(fields)
}

/// Read an input for `list`, `test` and `probe`.
fn read_any(ctx: &Ctx, blob: &Blob, mode: Mode) -> Result<(Fmt, Vec<RawEntry>, u64)> {
    ctx.limits.check_input(blob.data.len() as u64)?;
    let fmt = dispatch::input_format(ctx, blob)?;
    let budget = Budget::new(ctx, blob.data.len() as u64);
    let entries = dispatch::read_entries(fmt, &blob.data, blob.stem(), &budget, mode)?;
    Ok((fmt, entries, budget.produced()))
}

/// `archive.list`: the entries of an archive.
pub(crate) struct List;

impl Tool for List {
    fn id(&self) -> &'static str {
        "archive.list"
    }
    fn summary(&self) -> &'static str {
        "List the entries of an archive with sizes, modes, times and encryption"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Data), Role::Inspect)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let blob = one_blob(inputs)?;
        let (fmt, entries, _) = read_any(ctx, &blob, Mode::List)?;
        let total: u64 = entries.iter().map(|e| e.size).fold(0, u64::saturating_add);
        let list = Data::Object(vec![
            (
                "format".to_string(),
                Data::String(fmt.id().as_str().to_string()),
            ),
            ("count".to_string(), Data::Int(entries.len() as i64)),
            (
                "total_size".to_string(),
                Data::Int(i64::try_from(total).unwrap_or(i64::MAX)),
            ),
            (
                "entries".to_string(),
                Data::Array(entries.iter().map(entry_data).collect()),
            ),
        ]);
        Ok(vec![list.into()])
    }
}

/// `archive.test`: verify every entry's checksum.
pub(crate) struct Test;

impl Tool for Test {
    fn id(&self) -> &'static str {
        "archive.test"
    }
    fn summary(&self) -> &'static str {
        "Verify the integrity (CRCs, checksums) of every entry; fails on the first bad one"
    }
    fn signature(&self) -> Signature {
        Signature::new(Kind::Any, Kind::Ir(IrKind::Data), Role::Inspect)
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, _: &Options) -> Result<Vec<Value>> {
        let blob = one_blob(inputs)?;
        let (fmt, entries, produced) = read_any(ctx, &blob, Mode::Verify)?;
        let report = Data::Object(vec![
            ("ok".to_string(), Data::Bool(true)),
            (
                "format".to_string(),
                Data::String(fmt.id().as_str().to_string()),
            ),
            ("entries".to_string(), Data::Int(entries.len() as i64)),
            (
                "bytes".to_string(),
                Data::Int(i64::try_from(produced).unwrap_or(i64::MAX)),
            ),
        ]);
        Ok(vec![report.into()])
    }
}

// ------------------------------------------------------------------ protect / unlock

#[derive(ToolOptions, Debug)]
struct ZipLevelOpts {
    /// Compression level, 0 (store) to 9 (smallest)
    #[opt(range = 0..=9)]
    level: Option<u32>,
}

fn rewrite_zip(
    ctx: &Ctx,
    blob: &Blob,
    password: Option<String>,
    level: Option<u32>,
) -> Result<Vec<Value>> {
    ctx.limits.check_input(blob.data.len() as u64)?;
    let budget = Budget::new(ctx, blob.data.len() as u64);
    let entries = dispatch::read_entries(Fmt::Zip, &blob.data, None, &budget, Mode::Data)?;
    let archive = to_ir(ctx, entries);
    let opts = WriteOpts {
        level,
        password,
        zip64: false,
    };
    let (bytes, _) = dispatch::write_entries(ctx, Fmt::Zip, &archive, &opts)?;
    let mut out = Blob::new(bytes, format::ZIP);
    out.name = blob.name.clone();
    Ok(vec![out.into()])
}

/// `archive.protect`: encrypt a ZIP with AES-256.
pub(crate) struct Protect;

impl Tool for Protect {
    fn id(&self) -> &'static str {
        "archive.protect"
    }
    fn summary(&self) -> &'static str {
        "Encrypt every entry of a ZIP with AES-256 using the password"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Format(format::ZIP))
    }
    fn options(&self) -> &'static OptionSchema {
        ZipLevelOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = ZipLevelOpts::from_options(opts)?;
        let password = ctx.password.clone().ok_or_else(|| {
            OxiError::password("E-ARCHIVE-PASSWORD-REQUIRED", "protect needs a password")
        })?;
        if password.is_empty() {
            return Err(OxiError::usage(
                "E-ARCHIVE-PASSWORD-EMPTY",
                "the password is empty",
            ));
        }
        rewrite_zip(ctx, &one_blob(inputs)?, Some(password), o.level)
    }
}

/// `archive.unlock`: decrypt a ZIP.
pub(crate) struct Unlock;

impl Tool for Unlock {
    fn id(&self) -> &'static str {
        "archive.unlock"
    }
    fn summary(&self) -> &'static str {
        "Remove the encryption of a ZIP using the password"
    }
    fn signature(&self) -> Signature {
        Signature::transform(Kind::Format(format::ZIP))
    }
    fn options(&self) -> &'static OptionSchema {
        ZipLevelOpts::schema()
    }
    fn run(&self, ctx: &Ctx, inputs: Vec<Value>, opts: &Options) -> Result<Vec<Value>> {
        let o = ZipLevelOpts::from_options(opts)?;
        rewrite_zip(ctx, &one_blob(inputs)?, None, o.level)
    }
}
