//! MCP JSON-RPC: initialize, ping, tools/list and tools/call.
//!
//! Tool failures come back as a normal result with `isError: true`. Only a
//! broken request (bad JSON, unknown method, missing `name`) is a JSON-RPC error.

use crate::sandbox;
use crate::{McpConfig, McpMode};
use oxi::{
    Arity, CancelToken, Engine, Event, Input, Job, OptType, Output, Pipeline, Registry, Result,
    Role, RunSummary, Stability, Tool,
};
use serde_json::{Map, Value as Json};
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::{Arc, Mutex};

const PROTOCOLS: &[&str] = &["2024-11-05", "2025-03-26"];
const DEFAULT_PROTOCOL: &str = "2025-03-26";
/// Progress events kept per call. Warnings, errors and outputs are always kept.
const MAX_PROGRESS: usize = 32;
const MAX_EVENTS: usize = 512;

/// One process-wide engine and the tool catalog built from it.
pub(crate) struct Server {
    engine: Engine,
    allow: Vec<std::path::PathBuf>,
    allow_experimental: bool,
    families: Vec<String>,
    catalog: Vec<Listed>,
    model_dir: Option<std::path::PathBuf>,
}

struct Listed {
    name: String,
    /// Engine id (`data.format`) when this row is a registry tool.
    engine_id: Option<String>,
    description: String,
    schema: Json,
    call: Call,
}

enum Call {
    Probe,
    Convert,
    Run,
    Explain,
    Search,
    RunTool,
    Registered { id: String, role: Role },
}

struct RpcError {
    code: i32,
    message: String,
}

impl RpcError {
    fn params(message: impl Into<String>) -> Self {
        Self {
            code: -32602,
            message: message.into(),
        }
    }
    fn internal(message: impl Into<String>) -> Self {
        Self {
            code: -32603,
            message: message.into(),
        }
    }
}

impl Server {
    /// Build the engine, canonicalize allow directories, and list tools.
    pub(crate) fn new(config: McpConfig) -> Result<Self> {
        let allow = sandbox::prepare_allow(&config.allow_dirs)?;
        let allow_experimental = config.allow_experimental;
        let mode = config.mode;
        let families = config.families;
        let model_dir = config.model_dir;
        let engine = Engine::new(config.engine_config)?;
        let catalog = build_catalog(engine.registry().as_ref(), mode, &families);
        Ok(Self {
            engine,
            allow,
            allow_experimental,
            families,
            catalog,
            model_dir,
        })
    }

    /// Answer one JSON-RPC message. Notifications (no `id`) return `None`.
    pub(crate) fn handle_line(&self, line: &str) -> Option<Json> {
        let value: Json = match serde_json::from_str(line) {
            Ok(value) => value,
            Err(_) => return Some(parse_error()),
        };
        let Some(obj) = value.as_object() else {
            return Some(rpc_error(Json::Null, -32600, "Invalid Request"));
        };
        // A missing id is a notification. The spec says not to reply, even when
        // the rest of the message is nonsense.
        if !obj.contains_key("id") {
            return None;
        }
        if !valid_id(obj.get("id")) {
            return Some(rpc_error(Json::Null, -32600, "Invalid Request"));
        }
        let id = request_id(obj);
        if obj.get("jsonrpc").and_then(Json::as_str) != Some("2.0") {
            return Some(rpc_error(id, -32600, "Invalid Request"));
        }
        let Some(method) = obj.get("method").and_then(Json::as_str) else {
            return Some(rpc_error(id, -32600, "Invalid Request"));
        };
        let params = obj.get("params").cloned().unwrap_or(Json::Null);
        match self.dispatch(method, &params) {
            Ok(result) => Some(json_rpc_ok(id, result)),
            Err(err) => Some(rpc_error(id, err.code, err.message)),
        }
    }

    fn dispatch(&self, method: &str, params: &Json) -> std::result::Result<Json, RpcError> {
        if !(params.is_null() || params.is_object()) {
            return Err(RpcError::params(format!(
                "{method} params must be an object"
            )));
        }
        match method {
            "initialize" => initialize(params),
            "ping" => Ok(Json::Object(Map::new())),
            "tools/list" => Ok(self.tools_list()),
            "tools/call" => {
                let empty = Map::new();
                let object = params.as_object().unwrap_or(&empty);
                self.tools_call(object)
            }
            _ => Err(RpcError {
                code: -32601,
                message: format!("Method not found: {method}"),
            }),
        }
    }

    fn tools_list(&self) -> Json {
        let tools: Vec<Json> = self
            .catalog
            .iter()
            .map(|tool| {
                serde_json::json!({
                    "name": tool.name,
                    "description": tool.description,
                    "inputSchema": tool.schema,
                })
            })
            .collect();
        serde_json::json!({ "tools": tools })
    }

    fn tools_call(&self, params: &Map<String, Json>) -> std::result::Result<Json, RpcError> {
        let name = params
            .get("name")
            .and_then(Json::as_str)
            .ok_or_else(|| RpcError::params("tools/call needs a string `name`"))?;
        let arguments = match params.get("arguments") {
            None | Some(Json::Null) => Map::new(),
            Some(Json::Object(map)) => map.clone(),
            Some(_) => {
                return Err(RpcError::params("tools/call `arguments` must be an object"));
            }
        };
        let outcome = self.dispatch_tool(name, &arguments);
        let (body, is_error) = match outcome {
            Ok(body) => {
                let is_error = body.get("ok").and_then(Json::as_bool) != Some(true);
                (body, is_error)
            }
            Err(err) => (error_body(&err), true),
        };
        content_result(&body, is_error).map_err(|err| RpcError::internal(err.to_string()))
    }

    fn dispatch_tool(&self, name: &str, args: &Map<String, Json>) -> Result<Json> {
        if let Some(tool) = self
            .catalog
            .iter()
            .find(|tool| tool.name == name || tool.engine_id.as_deref() == Some(name))
        {
            return match &tool.call {
                Call::Probe => self.probe(args),
                Call::Convert => self.convert(args),
                Call::Run => self.run_job(args, false),
                Call::Explain => self.run_job(args, true),
                Call::Search => self.search_tools(args),
                Call::RunTool => self.run_named(args),
                Call::Registered { id, role } => self.registered(id, *role, args),
            };
        }
        Err(
            oxi::OxiError::usage("E-MCP-TOOL", format!("unknown tool `{name}`"))
                .with_hint("call tools/list; conversions go through oxi_convert"),
        )
    }

    fn probe(&self, args: &Map<String, Json>) -> Result<Json> {
        reject_unknown(args, &["path"])?;
        let path = require_str(args, "path")?;
        sandbox::ensure_allowed(path, &self.allow)?;
        let report = self.engine.probe_path(Path::new(path))?;
        let probe = serde_json::to_value(&report)
            .map_err(|err| oxi::OxiError::internal(format!("probe serialization failed: {err}")))?;
        Ok(serde_json::json!({ "ok": true, "probe": probe }))
    }

    fn convert(&self, args: &Map<String, Json>) -> Result<Json> {
        reject_unknown(
            args,
            &[
                "input",
                "inputs",
                "output",
                "format",
                "via",
                "overwrite",
                "dry_run",
                "strip_metadata",
                "password",
                "convert_opts",
            ],
        )?;
        let dry_run = opt_bool(args, "dry_run")?;
        let job = Job {
            inputs: path_inputs(&paths_from(args, false)?),
            pipeline: Pipeline::default(),
            output: parse_output(Some(require_str(args, "output")?), &self.allow, true)?,
            format: opt_string(args, "format")?,
            via: opt_string(args, "via")?,
            overwrite: opt_bool(args, "overwrite")?,
            dry_run,
            strip_metadata: opt_bool(args, "strip_metadata")?,
            password: opt_string(args, "password")?,
            convert_opts: opt_object(args, "convert_opts")?,
            allow_experimental: self.allow_experimental,
            ..Job::default()
        };
        self.execute(job, false)
    }

    fn run_job(&self, args: &Map<String, Json>, force_dry: bool) -> Result<Json> {
        reject_unknown(
            args,
            &[
                "input",
                "inputs",
                "pipeline",
                "output",
                "format",
                "via",
                "overwrite",
                "dry_run",
                "strip_metadata",
                "password",
                "convert_opts",
            ],
        )?;
        let output = match opt_string(args, "output")? {
            Some(path) => parse_output(Some(&path), &self.allow, true)?,
            None => Output::Memory,
        };
        let dry_run = opt_bool(args, "dry_run")? || force_dry;
        let job = Job {
            inputs: path_inputs(&paths_from(args, false)?),
            pipeline: pipeline_from(args.get("pipeline"))?,
            output,
            format: opt_string(args, "format")?,
            via: opt_string(args, "via")?,
            overwrite: opt_bool(args, "overwrite")?,
            dry_run,
            strip_metadata: opt_bool(args, "strip_metadata")?,
            password: opt_string(args, "password")?,
            convert_opts: opt_object(args, "convert_opts")?,
            allow_experimental: self.allow_experimental,
            ..Job::default()
        };
        self.execute(job, force_dry)
    }

    fn family_ok(&self, id: &str) -> bool {
        if self.families.is_empty() {
            return true;
        }
        let family = id.split('.').next().unwrap_or(id);
        self.families.iter().any(|name| name == family)
    }

    fn search_tools(&self, args: &Map<String, Json>) -> Result<Json> {
        reject_unknown(args, &["query", "family"])?;
        let query = opt_string(args, "query")?
            .unwrap_or_default()
            .to_ascii_lowercase();
        let family = opt_string(args, "family")?;
        let mut tools = Vec::new();
        for tool in self.engine.registry().user_tools() {
            let role = tool.signature().role;
            if !matches!(role, Role::Transform | Role::Inspect) {
                continue;
            }
            if !self.family_ok(tool.id()) {
                continue;
            }
            if family
                .as_deref()
                .is_some_and(|want| tool.id().split('.').next() != Some(want))
            {
                continue;
            }
            if !query.is_empty() {
                let hay = format!("{} {}", tool.id(), tool.summary()).to_ascii_lowercase();
                if !hay.contains(&query) {
                    continue;
                }
            }
            tools.push(serde_json::json!({
                "id": tool.id(),
                "summary": tool.summary(),
                "options": tool.options().json_schema(),
            }));
        }
        Ok(serde_json::json!({ "ok": true, "tools": tools }))
    }

    fn run_named(&self, args: &Map<String, Json>) -> Result<Json> {
        reject_unknown(
            args,
            &[
                "tool",
                "input",
                "inputs",
                "output",
                "options",
                "dry_run",
                "overwrite",
                "strip_metadata",
                "password",
            ],
        )?;
        let id = require_str(args, "tool")?;
        let Some(tool) = find_tool(self.engine.registry().as_ref(), id) else {
            return Err(
                oxi::OxiError::usage("E-MCP-TOOL", format!("unknown tool `{id}`"))
                    .with_hint("call oxi_search_tools to find an id"),
            );
        };
        if !self.family_ok(tool.id()) {
            return Err(oxi::OxiError::usage(
                "E-MCP-TOOL",
                format!("`{}` is not enabled for this server", tool.id()),
            )
            .with_hint("restart with --families including this tool's family, or --mode full"));
        }
        let role = tool.signature().role;
        let opts = opt_object(args, "options")?;
        for key in opts.keys() {
            if tool.options().find(key).is_none() {
                let known: Vec<&str> = tool.options().options.iter().map(|opt| opt.name).collect();
                return Err(oxi::OxiError::usage(
                    "E-OPT-UNKNOWN",
                    format!("unknown option `{key}`"),
                )
                .with_hint(if known.is_empty() {
                    "this tool takes no options".to_string()
                } else {
                    format!("known options: {}", known.join(", "))
                }));
            }
        }
        let paths = paths_from(args, tool.allows_empty_input())?;
        let dry_run = opt_bool(args, "dry_run")?;
        let output = match opt_string(args, "output")? {
            Some(path) => parse_output(Some(&path), &self.allow, true)?,
            None if role == Role::Transform && !dry_run => {
                return Err(oxi::OxiError::usage(
                    "E-MCP-OUTPUT",
                    "this tool writes a file and needs an output path",
                ));
            }
            None => Output::Memory,
        };
        let job = Job {
            inputs: path_inputs(&paths),
            pipeline: Pipeline::single(tool.id(), opts),
            output,
            overwrite: opt_bool(args, "overwrite")?,
            dry_run,
            strip_metadata: opt_bool(args, "strip_metadata")?,
            password: opt_string(args, "password")?,
            allow_experimental: self.allow_experimental,
            ..Job::default()
        };
        self.execute(job, false)
    }

    fn registered(&self, id: &str, role: Role, args: &Map<String, Json>) -> Result<Json> {
        let Some(tool) = self.engine.registry().get(id) else {
            return Err(oxi::OxiError::usage(
                "E-MCP-TOOL",
                format!("unknown tool `{id}`"),
            ));
        };
        let mut opts = Map::new();
        let mut job_args = Map::new();
        for (key, value) in args {
            let reserved = is_reserved(key) && tool.options().find(key).is_none();
            if reserved {
                job_args.insert(key.clone(), value.clone());
            } else if tool.options().find(key).is_some() {
                opts.insert(key.clone(), value.clone());
            } else {
                let known: Vec<&str> = tool.options().options.iter().map(|opt| opt.name).collect();
                let hint = if known.is_empty() {
                    "this tool takes no options; use inputs, output, dry_run, overwrite, strip_metadata and password"
                        .to_string()
                } else {
                    format!("known options: {}", known.join(", "))
                };
                return Err(oxi::OxiError::usage(
                    "E-OPT-UNKNOWN",
                    format!("unknown option `{key}`"),
                )
                .with_hint(hint));
            }
        }
        let dry_run = opt_bool(&job_args, "dry_run")?;
        let output = match opt_string(&job_args, "output")? {
            Some(path) => parse_output(Some(&path), &self.allow, true)?,
            None if role == Role::Transform => {
                return Err(oxi::OxiError::usage(
                    "E-MCP-OUTPUT",
                    "this tool writes a file and needs an output path",
                )
                .with_hint(
                    "pass output as a file, a directory ending in /, or a {stem} template inside --allow-dir",
                ));
            }
            None => Output::Memory,
        };
        let job = Job {
            inputs: path_inputs(&paths_from(&job_args, tool.allows_empty_input())?),
            pipeline: Pipeline::single(id, opts),
            output,
            overwrite: opt_bool(&job_args, "overwrite")?,
            dry_run,
            strip_metadata: opt_bool(&job_args, "strip_metadata")?,
            password: opt_string(&job_args, "password")?,
            allow_experimental: self.allow_experimental,
            ..Job::default()
        };
        self.execute(job, false)
    }

    fn execute(&self, mut job: Job, force_dry: bool) -> Result<Json> {
        if force_dry {
            job.dry_run = true;
        }
        sandbox_job(&job, self.engine.registry().as_ref(), &self.allow)?;
        if !job.allow_experimental {
            crate::model_dir::check_experimental_engines(
                self.engine.registry().as_ref(),
                &job.pipeline,
            )?;
        }
        // After the sandbox check: the client's own model_dir is held to
        // --allow-dir; the server's default directory is not.
        if let Some(dir) = &self.model_dir {
            crate::model_dir::add_model_dir_to_pipeline(
                self.engine.registry().as_ref(),
                &mut job.pipeline,
                dir,
            );
        }
        let explained = if job.dry_run {
            Some(self.engine.explain(&job)?)
        } else {
            None
        };
        let events = Arc::new(Mutex::new(Vec::<Event>::new()));
        let reporter = {
            let events = Arc::clone(&events);
            move |event: Event| push_event(&events, event)
        };
        let summary = self
            .engine
            .run(&job, Arc::new(reporter), CancelToken::new())?;
        let recorded = {
            let guard = events.lock().unwrap_or_else(|err| err.into_inner());
            guard.clone()
        };
        summary_body(&summary, explained, &recorded)
    }
}

/// JSON-RPC parse error (`-32700`) with a null id.
pub(crate) fn parse_error() -> Json {
    rpc_error(Json::Null, -32700, "Parse error")
}

fn sandbox_job(job: &Job, registry: &Registry, allow: &[std::path::PathBuf]) -> Result<()> {
    for input in &job.inputs {
        match input {
            Input::Path(path) => sandbox::ensure_allowed_path(path, allow)?,
            Input::Stdin => sandbox::ensure_allowed("-", allow)?,
            Input::Bytes { .. } => {
                return Err(oxi::OxiError::usage(
                    "E-MCP-BYTES",
                    "MCP tools accept file paths, not inline bytes",
                )
                .with_hint("write the data to a file inside --allow-dir"));
            }
        }
    }
    match &job.output {
        Output::Path(path) | Output::Dir(path) => sandbox::ensure_allowed_path(path, allow)?,
        Output::Template(template) => sandbox::ensure_allowed(template, allow)?,
        Output::Stdout => sandbox::ensure_allowed("-", allow)?,
        Output::Memory => {}
    }
    for step in &job.pipeline.steps {
        let Some(tool) = find_tool(registry, &step.tool) else {
            continue;
        };
        for (key, value) in &step.opts {
            let Some(spec) = tool.options().find(key) else {
                continue;
            };
            if is_path_type(&spec.ty) {
                let split = matches!(spec.ty, OptType::List(_));
                check_path_value(value, allow, split)?;
            }
        }
    }
    Ok(())
}

fn find_tool<'a>(registry: &'a Registry, name: &str) -> Option<&'a dyn Tool> {
    if let Some(tool) = registry.get(name) {
        return Some(tool);
    }
    let mut found = None;
    for tool in registry.user_tools() {
        let verb = tool.id().split_once('.').map_or("", |(_, verb)| verb);
        if verb == name {
            if found.is_some() {
                return None;
            }
            found = Some(tool);
        }
    }
    found
}

fn is_path_type(ty: &OptType) -> bool {
    match ty {
        OptType::Path => true,
        OptType::List(inner) => is_path_type(inner),
        _ => false,
    }
}

fn check_path_value(value: &Json, allow: &[std::path::PathBuf], split: bool) -> Result<()> {
    match value {
        Json::Null => Ok(()),
        Json::String(text) if split => {
            for part in text.split(';') {
                let part = part.trim();
                if !part.is_empty() {
                    sandbox::ensure_allowed(part, allow)?;
                }
            }
            Ok(())
        }
        Json::String(text) => sandbox::ensure_allowed(text, allow),
        Json::Array(items) => {
            for item in items {
                check_path_value(item, allow, false)?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn summary_body(
    summary: &RunSummary,
    explain: Option<Vec<String>>,
    events: &[Event],
) -> Result<Json> {
    let mut body = serde_json::to_value(summary)
        .map_err(|err| oxi::OxiError::internal(format!("summary serialization failed: {err}")))?;
    if let Some(outputs) = body.get_mut("outputs").and_then(Json::as_array_mut) {
        for output in outputs {
            if let Some(obj) = output.as_object_mut() {
                obj.remove("data");
            }
        }
    }
    let Some(obj) = body.as_object_mut() else {
        return Err(oxi::OxiError::internal("summary was not an object"));
    };
    obj.insert("ok".to_string(), Json::Bool(summary.ok()));
    obj.insert("exit_code".to_string(), Json::from(summary.exit_code()));
    obj.insert(
        "explain".to_string(),
        Json::Array(
            explain
                .unwrap_or_default()
                .into_iter()
                .map(Json::String)
                .collect(),
        ),
    );
    obj.insert(
        "warnings".to_string(),
        Json::Array(events.iter().filter_map(warning_value).collect()),
    );
    obj.insert(
        "events".to_string(),
        Json::Array(events.iter().filter_map(event_value).collect()),
    );
    Ok(body)
}

fn warning_value(event: &Event) -> Option<Json> {
    match event {
        Event::Warning {
            code,
            message,
            location,
        } => Some(serde_json::json!({
            "code": code,
            "message": message,
            "location": location,
        })),
        _ => None,
    }
}

fn event_value(event: &Event) -> Option<Json> {
    serde_json::to_value(event).ok()
}

fn push_event(buf: &Mutex<Vec<Event>>, event: Event) {
    let mut guard = buf.lock().unwrap_or_else(|err| err.into_inner());
    if guard.len() >= MAX_EVENTS {
        return;
    }
    if matches!(event, Event::Progress { .. }) {
        let progress = guard
            .iter()
            .filter(|ev| matches!(ev, Event::Progress { .. }))
            .count();
        if progress >= MAX_PROGRESS {
            return;
        }
    }
    guard.push(event);
}

fn error_body(err: &oxi::OxiError) -> Json {
    serde_json::json!({
        "ok": false,
        "error": {
            "code": err.code,
            "message": err.message,
            "hint": err.hint,
            "exit_code": err.exit_code(),
        }
    })
}

fn content_result(body: &Json, is_error: bool) -> Result<Json> {
    let text = serde_json::to_string_pretty(body)
        .map_err(|err| oxi::OxiError::internal(format!("result serialization failed: {err}")))?;
    Ok(serde_json::json!({
        "content": [{ "type": "text", "text": text }],
        "isError": is_error,
    }))
}

fn initialize(params: &Json) -> std::result::Result<Json, RpcError> {
    let requested = params
        .get("protocolVersion")
        .and_then(Json::as_str)
        .unwrap_or("");
    let version = if PROTOCOLS.contains(&requested) {
        requested
    } else {
        DEFAULT_PROTOCOL
    };
    Ok(serde_json::json!({
        "protocolVersion": version,
        "capabilities": { "tools": {} },
        "serverInfo": {
            "name": "oxibench",
            "version": env!("CARGO_PKG_VERSION"),
        }
    }))
}

fn json_rpc_ok(id: Json, result: Json) -> Json {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    })
}

fn rpc_error(id: Json, code: i32, message: impl Into<String>) -> Json {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message.into() }
    })
}

fn request_id(obj: &Map<String, Json>) -> Json {
    match obj.get("id") {
        Some(id) if id.is_null() || id.is_string() || id.is_number() => id.clone(),
        _ => Json::Null,
    }
}

fn valid_id(id: Option<&Json>) -> bool {
    match id {
        Some(id) => id.is_null() || id.is_string() || id.is_number(),
        None => false,
    }
}

fn is_reserved(key: &str) -> bool {
    matches!(
        key,
        "input" | "inputs" | "output" | "overwrite" | "dry_run" | "strip_metadata" | "password"
    )
}

fn reject_unknown(args: &Map<String, Json>, allowed: &[&str]) -> Result<()> {
    for key in args.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(
                oxi::OxiError::usage("E-OPT-UNKNOWN", format!("unknown argument `{key}`"))
                    .with_hint(format!("known arguments: {}", allowed.join(", "))),
            );
        }
    }
    Ok(())
}

fn require_str<'a>(args: &'a Map<String, Json>, key: &str) -> Result<&'a str> {
    match args.get(key) {
        Some(Json::String(value)) if !value.is_empty() => Ok(value),
        Some(_) => Err(oxi::OxiError::usage(
            "E-MCP-ARG",
            format!("`{key}` must be a non-empty string"),
        )),
        None => Err(oxi::OxiError::usage(
            "E-MCP-ARG",
            format!("`{key}` is required"),
        )),
    }
}

fn opt_bool(args: &Map<String, Json>, key: &str) -> Result<bool> {
    match args.get(key) {
        None | Some(Json::Null) => Ok(false),
        Some(Json::Bool(value)) => Ok(*value),
        Some(_) => Err(oxi::OxiError::usage(
            "E-MCP-ARG",
            format!("`{key}` must be a boolean"),
        )),
    }
}

fn opt_string(args: &Map<String, Json>, key: &str) -> Result<Option<String>> {
    match args.get(key) {
        None | Some(Json::Null) => Ok(None),
        Some(Json::String(value)) => Ok(Some(value.clone())),
        Some(_) => Err(oxi::OxiError::usage(
            "E-MCP-ARG",
            format!("`{key}` must be a string"),
        )),
    }
}

fn opt_object(args: &Map<String, Json>, key: &str) -> Result<Map<String, Json>> {
    match args.get(key) {
        None | Some(Json::Null) => Ok(Map::new()),
        Some(Json::Object(map)) => Ok(map.clone()),
        Some(_) => Err(oxi::OxiError::usage(
            "E-MCP-ARG",
            format!("`{key}` must be an object"),
        )),
    }
}

fn paths_from(args: &Map<String, Json>, allow_empty: bool) -> Result<Vec<String>> {
    let mut paths = Vec::new();
    if let Some(value) = args.get("inputs") {
        match value {
            Json::Array(items) => {
                for item in items {
                    let Some(path) = item.as_str() else {
                        return Err(oxi::OxiError::usage(
                            "E-MCP-ARG",
                            "`inputs` must be an array of paths",
                        ));
                    };
                    paths.push(path.to_string());
                }
            }
            Json::String(path) => paths.push(path.clone()),
            _ => {
                return Err(oxi::OxiError::usage(
                    "E-MCP-ARG",
                    "`inputs` must be an array of paths",
                ));
            }
        }
    }
    if let Some(value) = args.get("input") {
        let Some(path) = value.as_str() else {
            return Err(oxi::OxiError::usage("E-MCP-ARG", "`input` must be a path"));
        };
        paths.push(path.to_string());
    }
    if paths.is_empty() && !allow_empty {
        return Err(
            oxi::OxiError::usage("E-MCP-ARG", "pass `input` or `inputs`")
                .with_hint("paths must sit inside a directory passed with --allow-dir"),
        );
    }
    Ok(paths)
}

fn path_inputs(paths: &[String]) -> Vec<Input> {
    paths
        .iter()
        .map(|path| Input::path(path.as_str()))
        .collect()
}

fn parse_output(raw: Option<&str>, allow: &[std::path::PathBuf], required: bool) -> Result<Output> {
    let Some(raw) = raw else {
        if required {
            return Err(oxi::OxiError::usage(
                "E-MCP-OUTPUT",
                "an output path is required",
            ));
        }
        return Ok(Output::Memory);
    };
    sandbox::ensure_allowed(raw, allow)?;
    let output = Output::parse(raw)?;
    if matches!(output, Output::Stdout) {
        sandbox::ensure_allowed("-", allow)?;
    }
    Ok(output)
}

fn pipeline_from(value: Option<&Json>) -> Result<Pipeline> {
    match value {
        None | Some(Json::Null) => Ok(Pipeline::default()),
        Some(Json::String(filter)) if filter.trim().is_empty() => Ok(Pipeline::default()),
        Some(Json::String(filter)) => Pipeline::from_filter(filter),
        Some(other) => {
            let text = serde_json::to_string(other).map_err(|err| {
                oxi::OxiError::internal(format!("pipeline serialization failed: {err}"))
            })?;
            Pipeline::from_recipe(&text)
        }
    }
}

fn build_catalog(registry: &Registry, mode: McpMode, families: &[String]) -> Vec<Listed> {
    let mut listed = vec![
        listed_meta(
            "oxi_probe",
            "Probe a file. Returns format, size, hash and flags as JSON, never the file bytes.",
            probe_schema(),
            Call::Probe,
        ),
        listed_meta(
            "oxi_convert",
            "Convert a file to another format. Set dry_run to see the plan without writing.",
            convert_schema(),
            Call::Convert,
        ),
        listed_meta(
            "oxi_search_tools",
            "Search registered tools by query and/or family. Returns ids, summaries and option schemas.",
            search_schema(),
            Call::Search,
        ),
        listed_meta(
            "oxi_run_tool",
            "Run any registered tool by id. Paths must sit inside --allow-dir.",
            run_tool_schema(),
            Call::RunTool,
        ),
        listed_meta(
            "oxi_explain",
            "Preview the conversion route and cost. Reads inputs to detect formats and writes nothing.",
            run_schema(),
            Call::Explain,
        ),
    ];
    if mode == McpMode::Compact {
        return listed;
    }
    listed.insert(
        2,
        listed_meta(
            "oxi_run",
            "Run a pipeline (a filter string or a recipe). Returns paths, sizes and warnings, never file bytes.",
            run_schema(),
            Call::Run,
        ),
    );
    let mut used: BTreeSet<String> = listed.iter().map(|tool| tool.name.clone()).collect();
    for tool in registry.user_tools() {
        let role = tool.signature().role;
        if !matches!(role, Role::Transform | Role::Inspect) {
            continue;
        }
        if !families.is_empty() {
            let family = tool.id().split('.').next().unwrap_or("");
            if !families.iter().any(|name| name == family) {
                continue;
            }
        }
        let name = unique_name(&mut used, mcp_name(tool.id()));
        let mut description = format!("{} — {}", tool.id(), tool.summary());
        if tool.signature().input_arity == Arity::Many {
            description.push_str(" All inputs are handled in one call.");
        }
        if tool.signature().output_arity == Arity::Many {
            description
                .push_str(" May write several files; pass a directory or a {stem} template.");
        }
        if role == Role::Inspect {
            description.push_str(" Returns JSON in `inspect` and does not write a file.");
        }
        if tool.stability() == Stability::Experimental {
            description.push_str(" Experimental: start the server with -X.");
        }
        description.push_str(
            " Paths must sit inside --allow-dir. dry_run plans the work and writes nothing.",
        );
        listed.push(Listed {
            name,
            engine_id: Some(tool.id().to_string()),
            description,
            schema: tool_schema(tool),
            call: Call::Registered {
                id: tool.id().to_string(),
                role,
            },
        });
    }
    listed
}

fn listed_meta(name: &str, description: &str, schema: Json, call: Call) -> Listed {
    Listed {
        name: name.to_string(),
        engine_id: None,
        description: description.to_string(),
        schema,
        call,
    }
}

fn mcp_name(id: &str) -> String {
    let mut out = String::with_capacity(id.len());
    for ch in id.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else {
            out.push('_');
        }
    }
    out
}

fn unique_name(used: &mut BTreeSet<String>, base: String) -> String {
    if used.insert(base.clone()) {
        return base;
    }
    let mut n = 2u32;
    loop {
        let candidate = format!("{base}_{n}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
        n = n.saturating_add(1);
        if n == u32::MAX {
            let fallback = format!("{base}_fallback");
            used.insert(fallback.clone());
            return fallback;
        }
    }
}

fn tool_schema(tool: &dyn Tool) -> Json {
    let mut properties = Map::new();
    let mut required = Vec::new();
    let has = |name: &str| tool.options().find(name).is_some();
    if !has("inputs") {
        properties.insert(
            "inputs".to_string(),
            path_array("Input file paths. Every path must sit inside an --allow-dir."),
        );
        required.push("inputs".to_string());
    }
    if !has("input") {
        properties.insert(
            "input".to_string(),
            string_prop("One input path, if `inputs` is omitted."),
        );
    }
    if !has("output") {
        properties.insert(
            "output".to_string(),
            string_prop(
                "Output file, directory (trailing slash), or template such as out/{stem}.ext. Must sit inside an --allow-dir. Omit for inspect tools.",
            ),
        );
        if tool.signature().role == Role::Transform {
            required.push("output".to_string());
        }
    }
    if !has("overwrite") {
        properties.insert(
            "overwrite".to_string(),
            bool_prop("Replace an existing output file.", false),
        );
    }
    if !has("dry_run") {
        properties.insert(
            "dry_run".to_string(),
            bool_prop(
                "Plan and validate only. Writes nothing and returns the route plus the paths that would be written.",
                false,
            ),
        );
    }
    if !has("strip_metadata") {
        properties.insert(
            "strip_metadata".to_string(),
            bool_prop("Remove EXIF, author and document metadata.", false),
        );
    }
    if !has("password") {
        properties.insert(
            "password".to_string(),
            string_prop("Password for encrypted inputs and outputs."),
        );
    }
    let options = tool.options().json_schema();
    if let Some(extra) = options.get("properties").and_then(Json::as_object) {
        for (key, value) in extra {
            properties.insert(key.clone(), value.clone());
        }
    }
    if let Some(extra) = options.get("required").and_then(Json::as_array) {
        for item in extra {
            if let Some(name) = item.as_str()
                && !required.iter().any(|have| have == name)
            {
                required.push(name.to_string());
            }
        }
    }
    object_schema(properties, required)
}

fn search_schema() -> Json {
    let mut properties = Map::new();
    properties.insert(
        "query".to_string(),
        string_prop("Text matched against the tool id and summary. Omit to list a family."),
    );
    properties.insert(
        "family".to_string(),
        string_prop("Family id such as pdf or image. Omit to search every family."),
    );
    object_schema(properties, Vec::new())
}

fn run_tool_schema() -> Json {
    let mut properties = Map::new();
    properties.insert(
        "tool".to_string(),
        string_prop("Tool id such as pdf.merge or image.resize, or a unique verb."),
    );
    properties.insert(
        "inputs".to_string(),
        path_array("Input paths inside --allow-dir. Omit for tools that need no input."),
    );
    properties.insert(
        "input".to_string(),
        string_prop("One input path, if `inputs` is omitted."),
    );
    properties.insert(
        "output".to_string(),
        string_prop("Output file, directory (trailing slash), or template inside --allow-dir."),
    );
    properties.insert(
        "options".to_string(),
        serde_json::json!({
            "type": "object",
            "description": "Tool options. Use oxi_search_tools for the schema.",
            "additionalProperties": true
        }),
    );
    properties.insert(
        "overwrite".to_string(),
        bool_prop("Replace an existing output file.", false),
    );
    properties.insert(
        "dry_run".to_string(),
        bool_prop("Plan and validate only; write nothing.", false),
    );
    properties.insert(
        "strip_metadata".to_string(),
        bool_prop("Remove EXIF, author and document metadata.", false),
    );
    properties.insert(
        "password".to_string(),
        string_prop("Password for encrypted inputs and outputs."),
    );
    object_schema(properties, vec!["tool".to_string()])
}

fn probe_schema() -> Json {
    let mut properties = Map::new();
    properties.insert(
        "path".to_string(),
        string_prop(
            "File to probe. Must sit inside an --allow-dir. The file bytes are not returned.",
        ),
    );
    object_schema(properties, vec!["path".to_string()])
}

fn convert_schema() -> Json {
    let mut properties = Map::new();
    properties.insert(
        "input".to_string(),
        string_prop("Input file. Use this or `inputs`."),
    );
    properties.insert(
        "inputs".to_string(),
        path_array("Input files, when converting more than one."),
    );
    properties.insert(
        "output".to_string(),
        string_prop(
            "Output file, directory (trailing slash), or template. The extension selects the format when `format` is omitted.",
        ),
    );
    properties.insert(
        "format".to_string(),
        string_prop("Output format id or extension, such as yaml or png."),
    );
    properties.insert(
        "via".to_string(),
        string_prop("Force the conversion through this format."),
    );
    properties.insert(
        "overwrite".to_string(),
        bool_prop("Replace an existing output file.", false),
    );
    properties.insert(
        "dry_run".to_string(),
        bool_prop("Plan and validate only; write nothing.", false),
    );
    properties.insert(
        "strip_metadata".to_string(),
        bool_prop("Remove EXIF, author and document metadata.", false),
    );
    properties.insert(
        "password".to_string(),
        string_prop("Password for encrypted inputs and outputs."),
    );
    properties.insert(
        "convert_opts".to_string(),
        serde_json::json!({
            "type": "object",
            "description": "Options offered to implicit conversion steps, such as {\"quality\": 80}.",
            "additionalProperties": true
        }),
    );
    object_schema(properties, vec!["output".to_string()])
}

fn run_schema() -> Json {
    let mut properties = Map::new();
    properties.insert(
        "inputs".to_string(),
        path_array("Input file paths inside an --allow-dir."),
    );
    properties.insert(
        "input".to_string(),
        string_prop("One input path, if `inputs` is omitted."),
    );
    properties.insert(
        "pipeline".to_string(),
        serde_json::json!({
            "description": "Filter string such as \"data.format:indent=4\", or a recipe object. Omit for a plain conversion.",
            "oneOf": [{"type": "string"}, {"type": "object"}]
        }),
    );
    properties.insert(
        "output".to_string(),
        string_prop("Output file, directory (trailing slash), or template. Omit when the pipeline only inspects."),
    );
    properties.insert(
        "format".to_string(),
        string_prop("Output format id or extension."),
    );
    properties.insert(
        "via".to_string(),
        string_prop("Force the conversion through this format."),
    );
    properties.insert(
        "overwrite".to_string(),
        bool_prop("Replace an existing output file.", false),
    );
    properties.insert(
        "dry_run".to_string(),
        bool_prop(
            "Plan and validate only; write nothing. oxi_explain always does this.",
            false,
        ),
    );
    properties.insert(
        "strip_metadata".to_string(),
        bool_prop("Remove EXIF, author and document metadata.", false),
    );
    properties.insert(
        "password".to_string(),
        string_prop("Password for encrypted inputs and outputs."),
    );
    properties.insert(
        "convert_opts".to_string(),
        serde_json::json!({
            "type": "object",
            "description": "Options offered to implicit conversion steps.",
            "additionalProperties": true
        }),
    );
    object_schema(properties, Vec::new())
}

fn object_schema(properties: Map<String, Json>, required: Vec<String>) -> Json {
    let mut obj = Map::new();
    obj.insert("type".to_string(), Json::String("object".to_string()));
    obj.insert("properties".to_string(), Json::Object(properties));
    obj.insert(
        "required".to_string(),
        Json::Array(required.into_iter().map(Json::String).collect()),
    );
    obj.insert("additionalProperties".to_string(), Json::Bool(false));
    Json::Object(obj)
}

fn string_prop(description: &str) -> Json {
    serde_json::json!({ "type": "string", "description": description })
}

fn bool_prop(description: &str, default: bool) -> Json {
    serde_json::json!({
        "type": "boolean",
        "description": description,
        "default": default
    })
}

fn path_array(description: &str) -> Json {
    serde_json::json!({
        "type": "array",
        "description": description,
        "minItems": 1,
        "items": { "type": "string" }
    })
}
