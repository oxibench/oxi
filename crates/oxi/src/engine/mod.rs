//! The engine: the one entry point every shell calls.
//!
//! An [`Engine`] owns a registry, a [`Config`] and one rayon pool. It runs
//! [`Job`]s (inputs, a pipeline and an output) and probes files. The CLI, the
//! C ABI, the bindings and the MCP server all go through it, so they behave the
//! same. The public contract is documented in `docs/engine-api.md`.
//!
//! On `wasm32-unknown-unknown` without the `atomics` target feature there are no
//! threads: the engine has no pool and runs units one after another on the
//! calling thread. On every `wasm32` build there is no file system (path, stdin
//! and file outputs fail at run time with the usual I/O errors) and no temp
//! directory (`Ctx::temp_dir` is empty), and the clock is JavaScript's `Date.now()`.

mod b64;
mod clock;
mod job;
#[cfg(not(target_arch = "wasm32"))]
mod resources;

pub use job::{
    Config, DEFAULT_MEM_LIMIT, Failure, Input, InspectRecord, Job, Output, OutputRecord, Planned,
    RunSummary,
};

use clock::Stopwatch;
use oxi_core::pipeline::{self, ExecOptions, POSITIONAL_KEY, Pipeline};
use oxi_core::{
    Arity, Blob, Bytes, CancelToken, Ctx, Event, FormatId, Kind, Limits, OxiError, ProbeReport,
    Registry, Reporter, Result, Role, Stability, Tool, Value, planner,
};
use oxi_io::{OutputSpec, TemplateVars, WriteOptions};
use std::collections::HashSet;
use std::io::Write;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
#[cfg(not(all(target_arch = "wasm32", not(target_feature = "atomics"))))]
use std::sync::Condvar;
use std::sync::{Arc, Mutex, MutexGuard};

/// Runs jobs and probes files. Cheap to share: wrap it in an `Arc` and call it
/// from any thread.
pub struct Engine {
    config: Config,
    registry: Arc<Registry>,
    #[cfg(not(all(target_arch = "wasm32", not(target_feature = "atomics"))))]
    pool: rayon::ThreadPool,
}

impl std::fmt::Debug for Engine {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        #[cfg(not(all(target_arch = "wasm32", not(target_feature = "atomics"))))]
        let threads = self.pool.current_num_threads();
        #[cfg(all(target_arch = "wasm32", not(target_feature = "atomics")))]
        let threads = 1usize;
        f.debug_struct("Engine")
            .field("config", &self.config)
            .field("threads", &threads)
            .finish_non_exhaustive()
    }
}

/// Where outputs go, after resolving defaults.
enum OutPlan {
    Spec(OutputSpec),
    Memory,
    InPlace,
}

/// A validated job.
struct Prepared<'j> {
    job: &'j Job,
    limits: Limits,
    target: Option<Kind>,
    via: Option<Kind>,
    many: bool,
    out: OutPlan,
    write: WriteOptions,
}

/// Inputs processed together: one per input, or all of them for `Arity::Many` tools.
struct Unit {
    index: usize,
    inputs: Vec<usize>,
}

#[derive(Default)]
struct UnitOut {
    outputs: Vec<OutputRecord>,
    inspect: Vec<InspectRecord>,
    planned: Vec<Planned>,
}

type UnitResult = std::result::Result<UnitOut, Box<Failure>>;

/// Permission bits that archive readers keep (`0o755` versus `0o644`).
fn unix_mode(meta: &std::fs::Metadata) -> Option<u32> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        Some(meta.permissions().mode() & 0o7777)
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        None
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Memory-budget semaphore: inputs reserve bytes before they are read.
#[cfg(not(all(target_arch = "wasm32", not(target_feature = "atomics"))))]
struct Budget {
    total: u64,
    used: Mutex<u64>,
    freed: Condvar,
}

#[cfg(not(all(target_arch = "wasm32", not(target_feature = "atomics"))))]
impl Budget {
    fn new(total: u64) -> Self {
        Self {
            total,
            used: Mutex::new(0),
            freed: Condvar::new(),
        }
    }
    fn weight(&self, input_bytes: u64) -> u64 {
        if self.total == 0 {
            return 0;
        }
        input_bytes.saturating_mul(3).max(1 << 20).min(self.total)
    }
    fn acquire(&self, w: u64) {
        if w == 0 {
            return;
        }
        let mut used = lock(&self.used);
        // `*used > 0` guarantees progress: a reservation as large as the whole
        // budget still runs once nothing else is in flight.
        while *used > 0 && used.saturating_add(w) > self.total {
            used = self
                .freed
                .wait(used)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
        }
        *used = used.saturating_add(w);
    }
    fn release(&self, w: u64) {
        if w == 0 {
            return;
        }
        let mut used = lock(&self.used);
        *used = used.saturating_sub(w);
        self.freed.notify_all();
    }
}

fn parse_format(s: &str) -> Result<FormatId> {
    let s = s.trim().trim_start_matches('.');
    FormatId::parse(s)
        .or_else(|| FormatId::from_file_name(&format!("x.{s}")))
        .ok_or_else(|| {
            OxiError::unsupported("E-FORMAT-UNKNOWN", format!("unknown format `{s}`"))
                .with_hint("run `oxi tools` to see the formats this build supports")
        })
}

fn stem_of(name: Option<&str>) -> String {
    match name {
        Some(n) => {
            let lower = n.to_ascii_lowercase();
            for suffix in [".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst"] {
                if lower.ends_with(suffix) {
                    return n.get(..n.len() - suffix.len()).unwrap_or(n).to_string();
                }
            }
            n.rsplit_once('.')
                .map_or(n, |(s, _)| if s.is_empty() { n } else { s })
                .to_string()
        }
        None => "stdin".to_string(),
    }
}

/// `out.png` with page 2 becomes `out-002.png`.
fn numbered(path: &Path, page: usize) -> PathBuf {
    let stem = path
        .file_stem()
        .map_or_else(|| "output".into(), |s| s.to_string_lossy().into_owned());
    let name = match path.extension() {
        Some(ext) => format!("{stem}-{page:03}.{}", ext.to_string_lossy()),
        None => format!("{stem}-{page:03}"),
    };
    path.with_file_name(name)
}

fn deadline(limits: &Limits) -> Option<Arc<dyn Fn() -> bool + Send + Sync>> {
    if limits.timeout_ms == 0 {
        return None;
    }
    let expired = Stopwatch::deadline(limits.timeout_ms)?;
    Some(Arc::new(expired))
}

impl Engine {
    /// An engine over every tool compiled into this build ([`crate::registry`]).
    pub fn new(config: Config) -> Result<Self> {
        Self::with_registry(config, crate::registry())
    }

    /// An engine over a given registry (tests, embedders with their own tools).
    #[cfg(all(target_arch = "wasm32", not(target_feature = "atomics")))]
    pub fn with_registry(config: Config, registry: Arc<Registry>) -> Result<Self> {
        Ok(Self { config, registry })
    }

    /// An engine over a given registry (tests, embedders with their own tools).
    #[cfg(not(all(target_arch = "wasm32", not(target_feature = "atomics"))))]
    pub fn with_registry(config: Config, registry: Arc<Registry>) -> Result<Self> {
        let mut builder =
            rayon::ThreadPoolBuilder::new().thread_name(|i| format!("oxi-worker-{i}"));
        if config.jobs > 0 {
            builder = builder.num_threads(config.jobs);
        }
        let pool = builder
            .build()
            .map_err(|e| OxiError::internal(format!("cannot start the worker pool: {e}")))?;
        Ok(Self {
            config,
            registry,
            pool,
        })
    }

    /// The registry of tools, probers and the detector.
    pub fn registry(&self) -> &Arc<Registry> {
        &self.registry
    }

    /// The engine's configuration.
    pub fn config(&self) -> &Config {
        &self.config
    }

    /// Current time for `Ctx::now_epoch`: `SOURCE_DATE_EPOCH` or 0 when deterministic.
    pub fn now_epoch(&self) -> i64 {
        if self.config.deterministic {
            return std::env::var("SOURCE_DATE_EPOCH")
                .ok()
                .and_then(|s| s.trim().parse().ok())
                .unwrap_or(0);
        }
        clock::epoch_secs()
    }

    fn ctx(
        &self,
        job: Option<&Job>,
        limits: Limits,
        reporter: Arc<dyn Reporter>,
        cancel: CancelToken,
        temp_dir: &Path,
    ) -> Ctx {
        Ctx {
            registry: self.registry.clone(),
            limits,
            cancel,
            reporter,
            deterministic: self.config.deterministic,
            now_epoch: self.now_epoch(),
            temp_dir: temp_dir.to_path_buf(),
            password: job.and_then(|j| j.password.clone()),
            font_dirs: oxi_io::system_fonts::font_dirs_with_system(
                self.config.font_dirs.clone(),
                self.config.system_fonts && !oxi_io::system_fonts::system_fonts_disabled_by_env(),
            ),
            strip_metadata: job.is_some_and(|j| j.strip_metadata),
            deadline: None,
            depth: 0,
            decompressed: Arc::new(std::sync::atomic::AtomicU64::new(0)),
            input_modes: Vec::new(),
            resources: None,
        }
    }

    /// A resolver for the local resources of a unit's inputs: only when local
    /// resources are on and every input is a file path in the same directory.
    #[cfg(not(target_arch = "wasm32"))]
    fn resolver_for(
        &self,
        inputs: &[&Input],
        limits: &Limits,
    ) -> Option<Arc<dyn oxi_core::ResourceResolver>> {
        if !self.config.local_resources {
            return None;
        }
        let mut found: Option<resources::DirResolver> = None;
        for input in inputs {
            let Input::Path(path) = input else {
                return None;
            };
            let r = resources::DirResolver::for_input(path, limits)?;
            match &found {
                Some(prev) if prev.base() != r.base() => return None,
                Some(_) => {}
                None => found = Some(r),
            }
        }
        found.map(|r| Arc::new(r) as Arc<dyn oxi_core::ResourceResolver>)
    }

    #[cfg(target_arch = "wasm32")]
    fn resolver_for(
        &self,
        _inputs: &[&Input],
        _limits: &Limits,
    ) -> Option<Arc<dyn oxi_core::ResourceResolver>> {
        None
    }

    // ------------------------------------------------------------ preparation

    fn prepare<'j>(&self, job: &'j Job) -> Result<Prepared<'j>> {
        let first = job
            .pipeline
            .steps
            .first()
            .map(|s| pipeline::resolve_tool(&self.registry, &s.tool, None))
            .transpose()?;
        let zero = first.is_some_and(|t| t.allows_empty_input());
        if job.inputs.is_empty() && !zero {
            return Err(OxiError::usage("E-INPUT-NONE", "the job has no inputs")
                .with_hint("give at least one input file, `-` for stdin, or @list.txt"));
        }
        let mut limits = self.config.limits.clone();
        if let Some(t) = job.timeout {
            limits.timeout_ms = t;
        }
        let target = match &job.format {
            Some(f) => Some(Kind::Format(parse_format(f)?)),
            None => {
                let hint = match &job.output {
                    Output::Path(p) => OutputSpec::Path(p.clone()).format_hint(),
                    Output::Template(t) => OutputSpec::Template(t.clone()).format_hint(),
                    _ => None,
                };
                hint.and_then(|h| FormatId::from_file_name(&h))
                    .map(Kind::Format)
            }
        };
        let via = job
            .via
            .as_deref()
            .map(parse_format)
            .transpose()?
            .map(Kind::Format);
        if via.is_some() && target.is_none() {
            return Err(OxiError::usage(
                "E-VIA-TARGET",
                "--via needs an output format to convert to",
            )
            .with_hint("give the output a file extension, or pass --format"));
        }
        let many = first.is_some_and(|t| t.signature().input_arity == Arity::Many);

        let out = match &job.output {
            Output::Memory if job.in_place => OutPlan::InPlace,
            Output::Memory => OutPlan::Memory,
            Output::Path(p) => OutPlan::Spec(OutputSpec::Path(p.clone())),
            Output::Dir(p) => OutPlan::Spec(OutputSpec::Dir(p.clone())),
            Output::Template(t) => {
                // Validate the placeholders now, not after the first input ran.
                OutputSpec::Template(t.clone()).resolve(&TemplateVars {
                    stem: "x".into(),
                    name: "x".into(),
                    ext: "x".into(),
                    n: 1,
                    page: 1,
                })?;
                OutPlan::Spec(OutputSpec::Template(t.clone()))
            }
            Output::Stdout => OutPlan::Spec(OutputSpec::Stdout),
        };
        if matches!(out, OutPlan::InPlace)
            && job.inputs.iter().any(|i| !matches!(i, Input::Path(_)))
        {
            return Err(OxiError::usage(
                "E-INPLACE-INPUT",
                "--in-place needs file inputs; stdin and memory inputs have nowhere to go back to",
            ));
        }
        let single_out = matches!(out, OutPlan::Spec(OutputSpec::Path(_) | OutputSpec::Stdout));
        if !many && !zero && job.inputs.len() > 1 && single_out {
            return Err(OxiError::usage(
                "E-OUTPUT-AMBIGUOUS",
                format!(
                    "{} inputs cannot all be written to one output",
                    job.inputs.len()
                ),
            )
            .with_hint("use a directory (`out/`) or a template (`out/{stem}.pdf`)"));
        }
        if job.pipeline.steps.is_empty() && target.is_none() && job.pipeline.output.is_none() {
            return Err(OxiError::usage(
                "E-OUTPUT-FORMAT",
                "cannot tell which format to convert to",
            )
            .with_hint("give the output a file extension, or pass --format"));
        }
        let inputs = job
            .inputs
            .iter()
            .filter_map(|i| match i {
                Input::Path(p) => std::fs::canonicalize(p).ok(),
                _ => None,
            })
            .collect();
        Ok(Prepared {
            job,
            limits,
            target,
            via,
            many,
            out,
            write: WriteOptions {
                overwrite: job.overwrite,
                in_place: job.in_place,
                inputs,
                create_dirs: true,
            },
        })
    }

    /// Resolve every step against the data kind flowing into it, validating
    /// options and the experimental gate. Returns the tools in order.
    fn walk(&self, job: &Job, pipeline: &Pipeline, mut kind: Kind) -> Result<Vec<&dyn Tool>> {
        let mut tools = Vec::with_capacity(pipeline.steps.len());
        for step in &pipeline.steps {
            let tool = pipeline::resolve_tool(&self.registry, &step.tool, Some(kind))?;
            if !job.allow_experimental && tool.stability() == Stability::Experimental {
                return Err(OxiError::usage(
                    "E-TOOL-EXPERIMENTAL",
                    format!("`{}` is experimental", tool.id()),
                )
                .with_hint("pass -X to enable experimental tools"));
            }
            let schema = tool.options();
            let mut raw = step.opts.clone();
            if let Some(v) = raw.remove(POSITIONAL_KEY) {
                let spec = schema.positional().ok_or_else(|| {
                    OxiError::usage(
                        "E-OPT-POSITIONAL",
                        format!("`{}` takes no bare value; use key=value", tool.id()),
                    )
                })?;
                raw.insert(spec.name.to_string(), v);
            }
            schema.resolve(&raw)?;
            let out = tool.signature().output;
            if out != Kind::Any {
                kind = out;
            }
            tools.push(tool);
        }
        Ok(tools)
    }

    fn packs_archive(&self, job: &Job) -> bool {
        job.pipeline.steps.first().is_some_and(|step| {
            pipeline::resolve_tool(&self.registry, &step.tool, None)
                .is_ok_and(|tool| tool.id() == "archive.create")
        })
    }

    /// Tool ids that strip metadata from `format`, or a decode/encode pair
    /// when the family has no strip tool. `None` when nothing can strip it.
    fn strip_steps(&self, format: FormatId) -> Option<Vec<String>> {
        if let Some(info) = format.info() {
            let id = format!("{}.strip", info.family.as_str());
            if self.registry.get(&id).is_some() {
                return Some(vec![id]);
            }
        }
        if self.registry.get("crypto.strip").is_some() {
            return Some(vec!["crypto.strip".to_string()]);
        }
        let decode = self.registry.tools().find(|tool| {
            let sig = tool.signature();
            sig.is_edge() && sig.role == Role::Decode && sig.input == Kind::Format(format)
        })?;
        let ir = decode.signature().output;
        let encode = self.registry.tools().find(|tool| {
            let sig = tool.signature();
            sig.is_edge()
                && sig.role == Role::Encode
                && sig.input == ir
                && sig.output == Kind::Format(format)
        })?;
        Some(vec![decode.id().to_string(), encode.id().to_string()])
    }

    /// Same-format `--strip-metadata` must not copy the bytes. Inject the
    /// family's strip tool (or a decode/encode round trip) when the pipeline
    /// would otherwise be empty.
    fn effective_pipeline(
        &self,
        job: &Job,
        input: Option<FormatId>,
        target: Option<Kind>,
    ) -> Result<Pipeline> {
        let same = matches!(
            (input, target),
            (Some(input), Some(Kind::Format(output))) if input == output
        );
        if !job.strip_metadata || !job.pipeline.steps.is_empty() || !same {
            return Ok(job.pipeline.clone());
        }
        let format = input.ok_or_else(|| OxiError::internal("strip without a format"))?;
        let steps = self.strip_steps(format).ok_or_else(|| {
            OxiError::unsupported(
                "E-STRIP-UNSUPPORTED",
                format!("metadata stripping is not available for {format} files"),
            )
            .with_hint("this build has no strip tool and no decode/encode pair for the format")
        })?;
        let mut pipeline = job.pipeline.clone();
        for id in steps {
            pipeline.steps.push(oxi_core::Step {
                tool: id,
                ..oxi_core::Step::default()
            });
        }
        Ok(pipeline)
    }

    /// Every `--opt` key must be accepted by at least one implicit conversion
    /// step. Misspelled keys are `E-OPT-UNKNOWN` instead of being ignored.
    fn check_convert_opts(
        &self,
        pipeline: &Pipeline,
        mut kind: Kind,
        target: Option<Kind>,
        then: Option<Kind>,
        opts: &serde_json::Map<String, serde_json::Value>,
    ) -> Result<()> {
        if opts.is_empty() {
            return Ok(());
        }
        let mut pending: Vec<String> = opts.keys().cloned().collect();
        let consume = |pending: &mut Vec<String>, steps: &[&str]| {
            pending.retain(|key| {
                !steps.iter().any(|id| {
                    self.registry
                        .get(id)
                        .is_some_and(|tool| tool.options().find(key).is_some())
                })
            });
        };
        for step in &pipeline.steps {
            let tool = pipeline::resolve_tool(&self.registry, &step.tool, Some(kind))?;
            let sig = tool.signature();
            if sig.input != Kind::Any && sig.input != kind {
                let route = planner::plan(&self.registry, kind, sig.input)?;
                consume(&mut pending, &route.steps);
            }
            if sig.output != Kind::Any {
                kind = sig.output;
            }
        }
        // `then` is where `--via` goes on to; its options count too. Each codec
        // on a route ignores the keys it does not have.
        for target in [target, then].into_iter().flatten() {
            if target != kind && target != Kind::Any {
                let route = planner::plan(&self.registry, kind, target)?;
                consume(&mut pending, &route.steps);
                kind = target;
            }
        }
        if let Some(key) = pending.first() {
            return Err(
                OxiError::usage("E-OPT-UNKNOWN", format!("unknown option `{key}`"))
                    .with_hint("conversion options must name a real option of a step on the route"),
            );
        }
        Ok(())
    }

    /// Read one input. `mode` is the Unix permission bits when this job is
    /// packing an archive. Symbolic links are refused in that case unless
    /// `follow_symlinks` is set, so a link to `/etc/passwd` is not stored.
    fn load(&self, input: &Input, limits: &Limits, job: &Job) -> Result<(Blob, Option<u32>)> {
        let pack = self.packs_archive(job);
        let (data, mode) = match input {
            Input::Path(p) => {
                let shown = p.display().to_string();
                let meta = std::fs::symlink_metadata(p)
                    .map_err(|err| OxiError::io(format!("cannot stat {shown}"), err))?;
                if meta.file_type().is_symlink() && pack && !job.follow_symlinks {
                    return Err(OxiError::usage(
                        "E-IO-SYMLINK",
                        format!("{shown} is a symbolic link"),
                    )
                    .with_hint(
                        "pass --follow-symlinks to store the target's contents, or archive the file it points at",
                    ));
                }
                let data = oxi_io::read_path(p, limits)?;
                let mode = if pack {
                    let bits = if meta.file_type().is_symlink() {
                        std::fs::metadata(p).unwrap_or(meta)
                    } else {
                        meta
                    };
                    unix_mode(&bits)
                } else {
                    None
                };
                (data, mode)
            }
            Input::Bytes { data, .. } => (oxi_io::read_memory(data.clone(), limits)?, None),
            Input::Stdin => (oxi_io::read_stdin(limits)?, None),
        };
        let blob = Blob::unknown(data);
        let blob = match input.file_name() {
            Some(n) => blob.named(n),
            None => blob,
        };
        Ok((blob, mode))
    }

    // ------------------------------------------------------------ running

    /// Run a job. Per-input failures do not abort a batch: they emit an `Error`
    /// event and land in [`RunSummary::failures`]. `Err` is returned only for
    /// an invalid job (bad output, unknown tool, no inputs) or cancellation.
    pub fn run(
        &self,
        job: &Job,
        reporter: Arc<dyn Reporter>,
        cancel: CancelToken,
    ) -> Result<RunSummary> {
        let start = Stopwatch::start();
        let p = self.prepare(job)?;
        // No file system on wasm32: tools get an empty `temp_dir`.
        #[cfg(not(target_arch = "wasm32"))]
        let temp = oxi_io::TempDir::new(self.config.temp_dir.as_deref())?;
        #[cfg(not(target_arch = "wasm32"))]
        let temp_path = temp.path();
        #[cfg(target_arch = "wasm32")]
        let temp_path = Path::new("");
        let base = self.ctx(
            Some(job),
            p.limits.clone(),
            reporter,
            cancel.clone(),
            temp_path,
        );
        let units: Vec<Unit> = if job.inputs.is_empty() {
            vec![Unit {
                index: 0,
                inputs: Vec::new(),
            }]
        } else if p.many {
            vec![Unit {
                index: 0,
                inputs: (0..job.inputs.len()).collect(),
            }]
        } else {
            (0..job.inputs.len())
                .map(|i| Unit {
                    index: i,
                    inputs: vec![i],
                })
                .collect()
        };
        let slots: Mutex<Vec<Option<UnitResult>>> =
            Mutex::new((0..units.len()).map(|_| None).collect());
        let written: Mutex<HashSet<PathBuf>> = Mutex::new(HashSet::new());

        let work = |unit: &Unit| {
            if cancel.is_cancelled() {
                return;
            }
            let result = self.work(&p, unit, &base, &written);
            if let Some(slot) = lock(&slots).get_mut(unit.index) {
                *slot = Some(result);
            }
        };

        // No threads: run the units in order on this thread. The memory budget
        // is moot, since only one input is in flight at a time.
        #[cfg(all(target_arch = "wasm32", not(target_feature = "atomics")))]
        for unit in &units {
            work(unit);
        }
        #[cfg(not(all(target_arch = "wasm32", not(target_feature = "atomics"))))]
        if let [unit] = units.as_slice() {
            self.pool.install(|| work(unit));
        } else {
            let budget = Budget::new(self.config.mem_limit);
            let (work, budget) = (&work, &budget);
            self.pool.in_place_scope(|s| {
                for unit in &units {
                    if cancel.is_cancelled() {
                        break;
                    }
                    let w = budget.weight(self.size_hint(job, unit));
                    // Blocks this (calling) thread, never a worker, so workers
                    // holding budget always run to completion and release it.
                    budget.acquire(w);
                    s.spawn(move |_| {
                        work(unit);
                        budget.release(w);
                    });
                }
            });
        }

        let mut summary = RunSummary {
            inputs: job.inputs.len() as u64,
            ..RunSummary::default()
        };
        for slot in std::mem::take(&mut *lock(&slots)).into_iter().flatten() {
            match slot {
                Ok(out) => {
                    summary.outputs.extend(out.outputs);
                    summary.inspect.extend(out.inspect);
                    summary.planned.extend(out.planned);
                }
                Err(f) => summary.failures.push(*f),
            }
        }
        summary.elapsed_ms = start.elapsed_ms();
        base.emit(Event::Finished {
            ok: summary.ok() && !cancel.is_cancelled(),
            outputs: summary.outputs.len() as u64,
            failed: summary.failures.len() as u64,
            elapsed_ms: summary.elapsed_ms,
        });
        if cancel.is_cancelled() {
            return Err(OxiError::cancelled());
        }
        Ok(summary)
    }

    /// Parse a job from JSON (the "recipe JSON" of the C ABI) and run it.
    pub fn run_json(
        &self,
        job_json: &str,
        reporter: Arc<dyn Reporter>,
        cancel: CancelToken,
    ) -> Result<RunSummary> {
        self.run(&Job::from_json(job_json)?, reporter, cancel)
    }

    #[cfg(not(all(target_arch = "wasm32", not(target_feature = "atomics"))))]
    fn size_hint(&self, job: &Job, unit: &Unit) -> u64 {
        unit.inputs
            .iter()
            .filter_map(|i| job.inputs.get(*i))
            .map(|input| match input {
                Input::Path(p) => {
                    // Archive packing refuses symlinks unless asked to follow
                    // them, so the budget must not stat the link target.
                    let meta = if self.packs_archive(job) && !job.follow_symlinks {
                        std::fs::symlink_metadata(p)
                    } else {
                        std::fs::metadata(p)
                    };
                    meta.map_or(0, |m| if m.is_file() { m.len() } else { 0 })
                }
                Input::Bytes { data, .. } => data.len() as u64,
                Input::Stdin => 0,
            })
            .fold(0u64, u64::saturating_add)
    }

    fn unit_name(job: &Job, unit: &Unit) -> String {
        if unit.inputs.is_empty() {
            return "(generated)".to_string();
        }
        unit.inputs
            .iter()
            .filter_map(|i| job.inputs.get(*i))
            .map(Input::display_name)
            .collect::<Vec<_>>()
            .join(", ")
    }

    fn work(
        &self,
        p: &Prepared<'_>,
        unit: &Unit,
        base: &Ctx,
        written: &Mutex<HashSet<PathBuf>>,
    ) -> UnitResult {
        let name = Self::unit_name(p.job, unit);
        let mut ctx = base.clone();
        ctx.deadline = deadline(&p.limits);
        // Limits are per input: each unit gets its own decompression budget.
        ctx.decompressed = Arc::new(std::sync::atomic::AtomicU64::new(0));
        pipeline::announce(&ctx, &name, &p.job.pipeline);
        let result = catch_unwind(AssertUnwindSafe(|| {
            if p.job.dry_run {
                self.plan_unit(p, unit, &ctx)
            } else {
                self.run_unit(p, unit, &ctx, written)
            }
        }))
        .unwrap_or_else(|_| {
            Err(OxiError::internal(
                "a tool panicked while processing this input; this is a bug in Oxibench",
            ))
        });
        result.map_err(|mut e| {
            if e.location.as_ref().is_none_or(|l| l.file.is_none()) {
                e = e.in_file(name.clone());
            }
            ctx.emit(Event::from_error(&e));
            Box::new(Failure::from_error(&name, &e))
        })
    }

    fn inputs_of<'a>(p: &'a Prepared<'_>, unit: &Unit) -> Vec<&'a Input> {
        unit.inputs
            .iter()
            .filter_map(|i| p.job.inputs.get(*i))
            .collect()
    }

    fn run_unit(
        &self,
        p: &Prepared<'_>,
        unit: &Unit,
        ctx: &Ctx,
        written: &Mutex<HashSet<PathBuf>>,
    ) -> Result<UnitOut> {
        let inputs = Self::inputs_of(p, unit);
        let generated;
        let first = if let Some(input) = inputs.first().copied() {
            input
        } else {
            generated = Input::bytes(Bytes::new(), Some("output"));
            &generated
        };
        let mut values = Vec::with_capacity(inputs.len());
        let mut input_format = None;
        let mut modes = Vec::with_capacity(inputs.len());
        let mut unknown: Option<OxiError> = None;
        for input in &inputs {
            ctx.check_cancelled()?;
            let (mut blob, mode) = self.load(input, &p.limits, p.job)?;
            match ctx.format_of(&blob) {
                Ok(f) => {
                    blob.format = Some(f);
                    input_format.get_or_insert(f);
                }
                // Kept for tools that take any file; reported below otherwise.
                Err(e) if e.code == "E-DETECT-UNKNOWN" => {
                    unknown.get_or_insert(e);
                }
                Err(e) => return Err(e),
            }
            modes.push(mode);
            values.push(Value::Bytes(blob));
        }
        let start_kind = match input_format {
            Some(format) => Kind::Format(format),
            None => Kind::Any,
        };
        let pipeline = match self.effective_pipeline(p.job, input_format, p.target) {
            Ok(pipeline) => pipeline,
            Err(e) => return Err(unknown.unwrap_or(e)),
        };
        if let Some(e) = unknown
            && !self.any_file_first(&pipeline)
        {
            return Err(e);
        }
        let tools = self.walk(p.job, &pipeline, start_kind)?;
        let inspect = tools
            .last()
            .is_some_and(|t| t.signature().role == Role::Inspect);
        let last_id = tools.last().map(|t| t.id().to_string());
        let target = if inspect { None } else { p.via.or(p.target) };
        let then = p.target.filter(|_| p.via.is_some() && !inspect);
        self.check_convert_opts(&pipeline, start_kind, target, then, &p.job.convert_opts)?;
        let exec = ExecOptions {
            target,
            convert_opts: p.job.convert_opts.clone(),
        };
        let stem = stem_of(first.file_name().as_deref());
        let mut run_ctx = ctx.clone();
        run_ctx.resources = self.resolver_for(&inputs, &p.limits);
        if self.packs_archive(p.job) {
            run_ctx.input_modes = modes;
        }
        let mut produced = pipeline::execute(&run_ctx, &pipeline, values, &exec)?;
        if let (Some(via), Some(target)) = (p.via, p.target)
            && !inspect
            && via != target
        {
            produced = produced
                .into_iter()
                .map(|v| {
                    let name = match &v {
                        Value::Bytes(b) => b.stem().map(str::to_string),
                        _ => None,
                    };
                    let mut blob = ctx
                        .convert_with(v, target, &p.job.convert_opts)?
                        .into_blob()?;
                    let ext = blob.format.map_or("", FormatId::extension);
                    blob.name = Some(format!("{}.{ext}", name.unwrap_or_else(|| stem.clone())));
                    Ok(Value::Bytes(blob))
                })
                .collect::<Result<_>>()?;
        }

        let mut out = UnitOut::default();
        let mut blobs = Vec::new();
        for value in produced {
            match value {
                Value::Data(d) if inspect => out.inspect.push(InspectRecord {
                    input: Self::unit_name(p.job, unit),
                    tool: last_id.clone().unwrap_or_default(),
                    result: Arc::unwrap_or_clone(d).into(),
                }),
                Value::Bytes(b) => blobs.push(b),
                other => {
                    // An IR is left (a transform without an output format):
                    // encode it back to the input's format.
                    let format = input_format.ok_or_else(|| {
                        OxiError::internal("no input format to encode this value")
                    })?;
                    // A raster left over from a non-image input (pages rendered
                    // from a PDF or document) is written as PNG: encoding it back
                    // to the input's format would wrap each page in a new PDF, or
                    // fail when that format has no route from a raster (HTML
                    // saved as `.pdf`).
                    let from_image = format
                        .info()
                        .is_some_and(|i| i.family == oxi_core::Family::Image);
                    let format = if matches!(other, Value::Raster(_)) && !from_image {
                        FormatId("png")
                    } else {
                        format
                    };
                    let mut blob = ctx.to_format(other, format)?;
                    if blob.name.is_none() {
                        let ext = blob.format.unwrap_or(format).extension();
                        blob.name = Some(format!("{stem}.{ext}"));
                    }
                    blobs.push(blob);
                }
            }
        }
        let count = blobs.len();
        if count > 1 {
            // When a many-out IR tool (e.g. `pdf.render`) produces several outputs
            // whose names were all derived from the same input stem, clear those
            // colliding names so `write_one` numbers them `{stem}-001.{ext}`, ...
            let mut seen_names = HashSet::with_capacity(count);
            let has_duplicate_name = blobs
                .iter()
                .filter_map(|b| b.name.as_deref())
                .any(|n| !seen_names.insert(n));
            if has_duplicate_name {
                for b in &mut blobs {
                    b.name = None;
                }
            }
        }
        for (i, blob) in blobs.into_iter().enumerate() {
            ctx.check_cancelled()?;
            out.outputs.push(self.write_one(
                p,
                unit,
                first,
                i + 1,
                count,
                blob,
                &stem,
                ctx,
                written,
            )?);
        }
        Ok(out)
    }

    #[allow(clippy::too_many_arguments)]
    fn write_one(
        &self,
        p: &Prepared<'_>,
        unit: &Unit,
        first: &Input,
        page: usize,
        count: usize,
        blob: Blob,
        stem: &str,
        ctx: &Ctx,
        written: &Mutex<HashSet<PathBuf>>,
    ) -> Result<OutputRecord> {
        let format = blob.format.map(|f| f.as_str().to_string());
        let ext = blob.format.map_or_else(
            || {
                blob.name
                    .as_deref()
                    .and_then(|n| n.rsplit_once('.'))
                    .map_or(String::new(), |(_, e)| e.to_string())
            },
            |f| f.extension().to_string(),
        );
        let name = blob.name.clone().unwrap_or_else(|| {
            if count > 1 {
                if ext.is_empty() {
                    format!("{stem}-{page:03}")
                } else {
                    format!("{stem}-{page:03}.{ext}")
                }
            } else if ext.is_empty() {
                stem.to_string()
            } else {
                format!("{stem}.{ext}")
            }
        });
        let input_name = Self::unit_name(p.job, unit);
        let size = blob.data.len() as u64;
        let path: PathBuf = match &p.out {
            OutPlan::Memory => {
                ctx.emit(Event::Output {
                    path: name.clone(),
                    format: format.clone(),
                    size,
                });
                return Ok(OutputRecord {
                    input: input_name,
                    path: name,
                    format,
                    size,
                    data: Some(blob.data),
                });
            }
            OutPlan::Spec(OutputSpec::Stdout) => {
                if count > 1 {
                    return Err(OxiError::usage(
                        "E-OUTPUT-STDOUT",
                        format!("this run produced {count} outputs; only one can go to stdout"),
                    )
                    .with_hint("write to a directory (`out/`) or a template instead"));
                }
                let mut stdout = std::io::stdout().lock();
                stdout
                    .write_all(&blob.data)
                    .and_then(|()| stdout.flush())
                    .map_err(|e| OxiError::io("cannot write to stdout", e))?;
                ctx.emit(Event::Output {
                    path: "-".into(),
                    format: format.clone(),
                    size,
                });
                return Ok(OutputRecord {
                    input: input_name,
                    path: "-".into(),
                    format,
                    size,
                    data: None,
                });
            }
            OutPlan::InPlace => {
                let Input::Path(src) = first else {
                    return Err(OxiError::internal("in-place output without a file input"));
                };
                if count > 1 {
                    return Err(OxiError::usage(
                        "E-INPLACE-MANY",
                        format!("this run produced {count} outputs; --in-place needs exactly one"),
                    ));
                }
                src.clone()
            }
            OutPlan::Spec(OutputSpec::Path(path)) if count > 1 => numbered(path, page),
            OutPlan::Spec(spec) => spec.resolve(&TemplateVars {
                stem: stem.to_string(),
                name: name.clone(),
                ext,
                n: unit.index as u64 + 1,
                page: page as u64,
            })?,
        };
        let key = oxi_io::normalize_lexically(&path);
        if !lock(written).insert(key) {
            return Err(OxiError::usage(
                "E-OUTPUT-COLLISION",
                format!(
                    "two outputs of this run would both be written to {}",
                    path.display()
                ),
            )
            .with_hint("add {n}, {page} or {name} to the output template"));
        }
        let size = oxi_io::write_atomic(&path, &blob.data, &p.write)?;
        let shown = path.display().to_string();
        ctx.emit(Event::Output {
            path: shown.clone(),
            format: format.clone(),
            size,
        });
        Ok(OutputRecord {
            input: input_name,
            path: shown,
            format,
            size,
            data: None,
        })
    }

    // ------------------------------------------------------------ planning

    fn explain_kind(
        &self,
        p: &Prepared<'_>,
        kind: Kind,
        pipeline: &Pipeline,
    ) -> Result<(Vec<String>, Vec<&dyn Tool>)> {
        let tools = self.walk(p.job, pipeline, kind)?;
        let inspect = tools
            .last()
            .is_some_and(|t| t.signature().role == Role::Inspect);
        let target = if inspect { None } else { p.via.or(p.target) };
        let then = p.target.filter(|_| p.via.is_some() && !inspect);
        self.check_convert_opts(pipeline, kind, target, then, &p.job.convert_opts)?;
        let mut lines = pipeline::explain(&self.registry, pipeline, kind, target)?;
        if let (Some(via), Some(t)) = (p.via, p.target)
            && !inspect
            && via != t
        {
            let route = planner::plan(&self.registry, via, t)?;
            lines.push(format!("convert  {}", route.explain(&self.registry)));
        }
        if lines.is_empty() {
            lines.push(format!("copy     (the input is already {kind})"));
        }
        Ok((lines, tools))
    }

    /// Whether undetectable input may go on: only when the pipeline's first
    /// step is a tool that takes any file (hashing, encryption).
    fn any_file_first(&self, pipeline: &Pipeline) -> bool {
        pipeline.steps.first().is_some_and(|step| {
            pipeline::resolve_tool(&self.registry, &step.tool, None)
                .is_ok_and(|tool| tool.signature().input == Kind::Any)
        })
    }

    fn plan_unit(&self, p: &Prepared<'_>, unit: &Unit, ctx: &Ctx) -> Result<UnitOut> {
        let inputs = Self::inputs_of(p, unit);
        let generated;
        let first = if let Some(input) = inputs.first().copied() {
            input
        } else {
            generated = Input::bytes(Bytes::new(), Some("output"));
            &generated
        };
        let mut formats = Vec::new();
        let mut unknown: Option<OxiError> = None;
        for input in &inputs {
            let (blob, _) = self.load(input, &p.limits, p.job)?;
            match ctx.format_of(&blob) {
                Ok(f) => formats.push(f),
                Err(e) if e.code == "E-DETECT-UNKNOWN" => {
                    unknown.get_or_insert(e);
                }
                Err(e) => return Err(e),
            }
        }
        let format = formats.first().copied();
        let kind = format.map(Kind::Format).unwrap_or(Kind::Any);
        let pipeline = match self.effective_pipeline(p.job, format, p.target) {
            Ok(pipeline) => pipeline,
            Err(e) => return Err(unknown.unwrap_or(e)),
        };
        if let Some(e) = unknown
            && !self.any_file_first(&pipeline)
        {
            return Err(e);
        }
        let (steps, tools) = self.explain_kind(p, kind, &pipeline)?;
        let last = tools.last().map(|t| t.signature());
        let inspect = last.is_some_and(|s| s.role == Role::Inspect);
        let stem = stem_of(first.file_name().as_deref());
        let mut outputs = Vec::new();
        if !inspect {
            let out_format = match (p.via.or(p.target), last.map(|s| s.output)) {
                (Some(Kind::Format(f)), _) => f,
                (_, Some(Kind::Format(f))) => f,
                // Same rule as the run: a raster left from a non-image input
                // is written as PNG.
                (_, Some(Kind::Ir(oxi_core::IrKind::Raster)))
                    if !format
                        .and_then(FormatId::info)
                        .is_some_and(|i| i.family == oxi_core::Family::Image) =>
                {
                    FormatId("png")
                }
                _ => format.unwrap_or(oxi_core::format::TXT),
            };
            let ext = out_format.extension().to_string();
            let many_out = last.is_some_and(|s| s.output_arity == Arity::Many);
            let name = format!("{stem}.{ext}");
            let path = match &p.out {
                OutPlan::Memory => None,
                OutPlan::Spec(OutputSpec::Stdout) => {
                    outputs.push("-".to_string());
                    None
                }
                OutPlan::InPlace => match first {
                    Input::Path(src) => Some(src.clone()),
                    _ => None,
                },
                OutPlan::Spec(spec) => Some(spec.resolve(&TemplateVars {
                    stem: stem.clone(),
                    name: name.clone(),
                    ext,
                    n: unit.index as u64 + 1,
                    page: 1,
                })?),
            };
            match path {
                Some(path) => {
                    if !many_out {
                        p.write.check(&path)?;
                    }
                    let mut shown = path.display().to_string();
                    if many_out {
                        shown.push_str("  (one file per output; names chosen by the tool)");
                    }
                    outputs.push(shown);
                }
                None if matches!(p.out, OutPlan::Memory) => outputs.push(format!("memory:{name}")),
                None => {}
            }
        }
        Ok(UnitOut {
            planned: vec![Planned {
                input: Self::unit_name(p.job, unit),
                format: format.map(|id| id.to_string()).unwrap_or_default(),
                steps,
                outputs,
            }],
            ..UnitOut::default()
        })
    }

    /// Describe what [`run`](Self::run) would do: for each distinct input format,
    /// the resolved tools and the planner's conversion routes with their cost.
    /// Reads (but never writes) the inputs to detect their formats; standard
    /// input is not read.
    pub fn explain(&self, job: &Job) -> Result<Vec<String>> {
        let p = self.prepare(job)?;
        let ctx = self.ctx(
            Some(job),
            p.limits.clone(),
            Arc::new(oxi_core::NullReporter),
            CancelToken::new(),
            Path::new(""),
        );
        let mut lines = Vec::new();
        let mut seen = HashSet::new();
        let inputs: &[Input] = if p.many {
            job.inputs.get(..1).unwrap_or_default()
        } else {
            &job.inputs
        };
        if inputs.is_empty() {
            let pipeline = self.effective_pipeline(job, None, p.target)?;
            let (steps, _) = self.explain_kind(&p, Kind::Any, &pipeline)?;
            lines.push("(generated)".to_string());
            lines.extend(steps.into_iter().map(|l| format!("  {l}")));
            return Ok(lines);
        }
        for input in inputs {
            if matches!(input, Input::Stdin) {
                lines.push("-: standard input (format detected when read)".to_string());
                continue;
            }
            let (blob, _) = self.load(input, &p.limits, job)?;
            let f = ctx
                .format_of(&blob)
                .map_err(|e| e.in_file(input.display_name()))?;
            if !seen.insert(f) {
                continue;
            }
            lines.push(format!("{}: {f}", input.display_name()));
            let pipeline = self.effective_pipeline(job, Some(f), p.target)?;
            let (steps, _) = self.explain_kind(&p, Kind::Format(f), &pipeline)?;
            lines.extend(steps.into_iter().map(|l| format!("  {l}")));
        }
        Ok(lines)
    }

    // ------------------------------------------------------------ probe

    /// Probe a file: detect it, hash it and ask the family's prober for details.
    pub fn probe_path(&self, path: &Path) -> Result<ProbeReport> {
        let shown = path.display().to_string();
        let data = oxi_io::read_path(path, &self.config.limits)?;
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned());
        self.probe_data(data, name.as_deref()).map_err(|e| {
            if e.location.is_none() {
                e.in_file(shown)
            } else {
                e
            }
        })
    }

    /// Probe bytes in memory. `name` is a file-name hint for detection.
    pub fn probe_bytes(&self, data: impl Into<Bytes>, name: Option<&str>) -> Result<ProbeReport> {
        let data = oxi_io::read_memory(data, &self.config.limits)?;
        self.probe_data(data, name)
    }

    /// Probe standard input.
    pub fn probe_stdin(&self) -> Result<ProbeReport> {
        let data = oxi_io::read_stdin(&self.config.limits)?;
        self.probe_data(data, None)
    }

    fn probe_data(&self, data: Bytes, name: Option<&str>) -> Result<ProbeReport> {
        let detection = self.registry.detect(&data, name).ok_or_else(|| {
            OxiError::unsupported("E-DETECT-UNKNOWN", "could not recognise the file format")
                .with_hint(
                    "the file may be empty, truncated, or in a format Oxibench does not know",
                )
        })?;
        let mut report = ProbeReport::new(detection, data.len() as u64);
        report.blake3 = Some(blake3::hash(&data).to_hex().to_string());
        if let Some(prober) = self.registry.prober_for(detection.format) {
            let mut ctx = self.ctx(
                None,
                self.config.limits.clone(),
                Arc::new(oxi_core::NullReporter),
                CancelToken::new(),
                Path::new(""),
            );
            ctx.deadline = deadline(&self.config.limits);
            let mut blob = Blob::new(data, detection.format);
            if let Some(n) = name {
                blob = blob.named(n);
            }
            catch_unwind(AssertUnwindSafe(|| prober.probe(&ctx, &blob, &mut report)))
                .unwrap_or_else(|_| {
                    Err(OxiError::internal(
                        "the prober panicked on this file; this is a bug in Oxibench",
                    ))
                })?;
        }
        Ok(report)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests;
