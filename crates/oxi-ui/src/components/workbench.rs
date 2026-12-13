//! Workbench layout: drop zone, probe, actions, preview, form, pipeline, batch.

use crate::cli_gen::{cli_command, output_name, recipe_yaml};
use crate::forms::FieldKind;
use crate::model::{self, BatchStatus, Workbench, shared_engine};
use crate::preview::Preview;
use crate::routes;
use crate::watch::WatchFolder;
use dioxus::prelude::*;
use std::path::PathBuf;

const CSS: &str = include_str!("workbench.css");

/// Root component passed to [`dioxus::launch`].
pub fn app() -> Element {
    let mut session = use_signal(Workbench::default);
    let mut path_text = use_signal(String::new);
    let mut batch_text = use_signal(String::new);
    let mut watch_dir = use_signal(String::new);
    let mut watch_out = use_signal(String::new);
    let watcher = use_signal(|| None::<WatchFolder>);

    let engine = match shared_engine() {
        Ok(engine) => engine,
        Err(err) => {
            return rsx! {
                main { class: "bench",
                    p { "The engine did not start: {err}" }
                }
            };
        }
    };
    let snap = session.read().clone();
    let (cli, yaml) = pipeline_text(engine, &snap);

    rsx! {
        style { "{CSS}" }
        main { class: "bench",
            header { class: "top",
                p { class: "mark", "Oxi" span { "bench" } }
                p { class: "landing-title", "{snap.landing_title}" }
            }
            nav { class: "routes",
                {routes::landings().iter().copied().map(|landing| {
                    let path = landing.path;
                    let on = snap.landing_path == landing.path;
                    rsx! {
                        button {
                            key: "{landing.path}",
                            class: if on { "route on" } else { "route" },
                            onclick: move |_| apply_path(session, path),
                            "{landing.title}"
                        }
                    }
                })}
            }
            if let Some(notice) = &snap.notice {
                p { class: "notice", "{notice}" }
            }
            section { class: "stage",
                div { class: "col",
                    h2 { "File" }
                    label { class: "drop",
                        "Drop a file here, or choose one"
                        input {
                            r#type: "file",
                            aria_label: "Choose a file",
                            onchange: move |evt| ingest_files(session, evt),
                        }
                    }
                    div { class: "path-row",
                        input {
                            r#type: "text",
                            placeholder: "Or a filesystem path",
                            aria_label: "Filesystem path",
                            value: "{path_text}",
                            oninput: move |evt| path_text.set(evt.value()),
                        }
                        button {
                            class: "primary",
                            onclick: move |_| open_typed_path(session, path_text),
                            "Open path"
                        }
                    }
                    if let Some(probe) = &snap.probe {
                        {probe_banner(probe)}
                    }
                    h2 { "Options" }
                    {option_form(session, &snap)}
                    button {
                        class: "primary",
                        onclick: move |_| push_tool(session),
                        "Add to pipeline"
                    }
                }
                div { class: "col",
                    h2 { "Preview" }
                    div { class: "preview-frame",
                        {preview_body(&snap)}
                    }
                    button {
                        class: "primary",
                        onclick: move |_| run_open_file(session),
                        "Run on this file"
                    }
                }
                div { class: "col",
                    h2 { "Actions" }
                    {action_sidebar(session, &snap)}
                }
            }
            section { class: "pipeline",
                h2 { "Pipeline" }
                p { class: "hint", "Copy the command or the recipe. Both are generated from the steps above." }
                p { class: "cli", "{cli}" }
                pre { class: "yaml", "{yaml}" }
                div { class: "row",
                    input {
                        r#type: "text",
                        placeholder: "Target format, such as pdf or csv",
                        aria_label: "Target format",
                        value: snap.pipeline.output.clone().unwrap_or_default(),
                        oninput: move |evt| {
                            let text = evt.value();
                            let mut current = session.write();
                            current.pipeline.output = if text.trim().is_empty() {
                                None
                            } else {
                                Some(text)
                            };
                        },
                    }
                }
                ol {
                    {snap.pipeline.steps.iter().enumerate().map(|(index, step)| {
                        let label = step.tool.clone();
                        rsx! {
                            li { key: "{index}-{label}",
                                "{label}"
                                button {
                                    onclick: move |_| {
                                        let mut current = session.write();
                                        if let Err(err) = current.pipeline.remove(index) {
                                            current.notice = Some(err.to_string());
                                        }
                                    },
                                    "Remove"
                                }
                            }
                        }
                    })}
                }
            }
            section { class: "queue",
                h2 { "Batch" }
                textarea {
                    aria_label: "Batch input paths",
                    placeholder: "One input path per line",
                    value: "{batch_text}",
                    oninput: move |evt| batch_text.set(evt.value()),
                }
                button {
                    class: "primary",
                    onclick: move |_| run_batch_text(session, batch_text),
                    "Run batch"
                }
                {batch_table(&snap)}
                h2 { "Watch folder" }
                div { class: "row",
                    input {
                        r#type: "text",
                        placeholder: "Folder to watch",
                        aria_label: "Watch folder",
                        value: "{watch_dir}",
                        oninput: move |evt| watch_dir.set(evt.value()),
                    }
                    input {
                        r#type: "text",
                        placeholder: "Output folder",
                        aria_label: "Watch output folder",
                        value: "{watch_out}",
                        oninput: move |evt| watch_out.set(evt.value()),
                    }
                }
                div { class: "row",
                    button {
                        onclick: move |_| prime_watch(session, watcher, watch_dir, watch_out),
                        "Remember current files"
                    }
                    button {
                        class: "primary",
                        onclick: move |_| poll_watch(session, watcher, watch_dir, watch_out),
                        "Scan for new files"
                    }
                }
            }
        }
    }
}

fn apply_path(mut session: Signal<Workbench>, path: &'static str) {
    let Ok(engine) = shared_engine() else {
        return;
    };
    let mut current = session.write();
    if let Err(err) = current.apply_route(engine.registry(), path) {
        current.notice = Some(err.to_string());
    }
}

fn ingest_files(mut session: Signal<Workbench>, evt: Event<FormData>) {
    let files = evt.files();
    spawn(async move {
        for file in files {
            let name = file.name();
            match file.read_bytes().await {
                Ok(bytes) => {
                    let Ok(engine) = shared_engine() else {
                        return;
                    };
                    let mut current = session.write();
                    if let Err(err) = current.open_bytes(engine, &name, bytes.to_vec()) {
                        current.notice = Some(err.to_string());
                    }
                }
                Err(err) => {
                    session.write().notice = Some(err.to_string());
                }
            }
        }
    });
}

fn open_typed_path(mut session: Signal<Workbench>, path_text: Signal<String>) {
    let Ok(engine) = shared_engine() else {
        return;
    };
    let path = path_text.read().clone();
    let mut current = session.write();
    if let Err(err) = current.open_path(engine, std::path::Path::new(&path)) {
        current.notice = Some(err.to_string());
    }
}

fn push_tool(mut session: Signal<Workbench>) {
    let Ok(engine) = shared_engine() else {
        return;
    };
    let mut current = session.write();
    if let Err(err) = current.push_selected(engine.registry()) {
        current.notice = Some(err.to_string());
    }
}

fn run_open_file(mut session: Signal<Workbench>) {
    let Ok(engine) = shared_engine() else {
        return;
    };
    let mut current = session.write();
    let compiled = current.pipeline.compile(engine.registry());
    match compiled {
        Ok(pipeline) => {
            let name = if current.name.is_empty() {
                "input.bin".to_string()
            } else {
                current.name.clone()
            };
            let bytes = current.bytes.clone();
            let format = pipeline.output.clone();
            match model::run_memory(engine, &bytes, &name, &pipeline, format.as_deref()) {
                Ok(done) => {
                    let total: usize = done.bytes.iter().map(Vec::len).sum();
                    current.notice = Some(format!("{} output(s), {total} bytes", done.bytes.len()));
                }
                Err(err) => current.notice = Some(err.to_string()),
            }
        }
        Err(err) => current.notice = Some(err.to_string()),
    }
}

fn run_batch_text(mut session: Signal<Workbench>, batch_text: Signal<String>) {
    let Ok(engine) = shared_engine() else {
        return;
    };
    let text = batch_text.read().clone();
    let files: Vec<PathBuf> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(PathBuf::from)
        .collect();
    let mut current = session.write();
    match current.pipeline.compile(engine.registry()) {
        Ok(pipeline) => {
            let dir = std::env::temp_dir().join(format!("oxi-ui-batch-{}", std::process::id()));
            match model::run_batch(engine, &files, &pipeline, &dir) {
                Ok(rows) => current.batch = rows,
                Err(err) => current.notice = Some(err.to_string()),
            }
        }
        Err(err) => current.notice = Some(err.to_string()),
    }
}

fn watch_pipeline(session: Signal<Workbench>) -> Option<oxi::Pipeline> {
    let Ok(engine) = shared_engine() else {
        return None;
    };
    session.read().pipeline.compile(engine.registry()).ok()
}

fn prime_watch(
    mut session: Signal<Workbench>,
    mut watcher: Signal<Option<WatchFolder>>,
    watch_dir: Signal<String>,
    watch_out: Signal<String>,
) {
    let Some(pipeline) = watch_pipeline(session) else {
        session.write().notice = Some("Fix the pipeline before watching a folder.".to_string());
        return;
    };
    let mut folder = WatchFolder::new(
        watch_dir.read().as_str(),
        watch_out.read().as_str(),
        pipeline,
    );
    match folder.prime() {
        Ok(count) => {
            session.write().notice =
                Some(format!("Remembered {count} file(s) already in the folder."));
            watcher.set(Some(folder));
        }
        Err(err) => session.write().notice = Some(err.to_string()),
    }
}

fn poll_watch(
    mut session: Signal<Workbench>,
    mut watcher: Signal<Option<WatchFolder>>,
    watch_dir: Signal<String>,
    watch_out: Signal<String>,
) {
    let Ok(engine) = shared_engine() else {
        return;
    };
    let Some(pipeline) = watch_pipeline(session) else {
        session.write().notice = Some("Fix the pipeline before scanning.".to_string());
        return;
    };
    if watcher.read().is_none() {
        let mut folder = WatchFolder::new(
            watch_dir.read().as_str(),
            watch_out.read().as_str(),
            pipeline.clone(),
        );
        if let Err(err) = folder.prime() {
            session.write().notice = Some(err.to_string());
            return;
        }
        watcher.set(Some(folder));
    }
    let mut slot = watcher.write();
    let Some(folder) = slot.as_mut() else {
        return;
    };
    folder.set_pipeline(pipeline);
    match folder.poll(engine) {
        Ok(rows) => {
            if !rows.is_empty() {
                session.write().batch = rows;
            }
            session.write().notice = Some("Watch scan finished.".to_string());
        }
        Err(err) => session.write().notice = Some(err.to_string()),
    }
}

fn pipeline_text(engine: &oxi::Engine, snap: &Workbench) -> (String, String) {
    match snap.pipeline.compile(engine.registry()) {
        Ok(pipeline) => {
            let input = if snap.name.is_empty() {
                "input.bin"
            } else {
                snap.name.as_str()
            };
            let output = output_name(input, &pipeline);
            let cli = cli_command(input, &output, &pipeline).unwrap_or_else(|err| err.to_string());
            let yaml = recipe_yaml(&pipeline).unwrap_or_else(|err| err.to_string());
            (cli, yaml)
        }
        Err(err) => (err.to_string(), String::new()),
    }
}

fn probe_banner(probe: &model::ProbeView) -> Element {
    let hash = probe.blake3.clone().unwrap_or_default();
    let confidence = format!("{:.0}%", probe.confidence * 100.0);
    let size = probe.size;
    let format = probe.format.clone();
    let mime = probe.mime.clone();
    let flags = probe.flags.clone();
    let details = probe.details.clone();
    rsx! {
        div { class: "probe",
            p { strong { "{format}" } "  {mime}" }
            p { class: "meta", "{size} bytes · {confidence} confidence" }
            if !hash.is_empty() {
                p { class: "hash", "{hash}" }
            }
            div { class: "flags",
                {flags.into_iter().map(|flag| {
                    let hot = flag.security;
                    let name = flag.name.clone();
                    rsx! {
                        span {
                            key: "{name}",
                            class: if hot { "flag hot" } else { "flag" },
                            "{name}"
                        }
                    }
                })}
            }
            {details.into_iter().map(|(key, value)| rsx! {
                p { key: "{key}", class: "meta", "{key}: {value}" }
            })}
        }
    }
}

fn preview_body(snap: &Workbench) -> Element {
    match &snap.preview {
        None => rsx! { p { class: "hint", "Open a file to preview it." } },
        Some(Preview::Image { data_uri, .. }) | Some(Preview::Page { data_uri }) => {
            let uri = data_uri.clone();
            rsx! { img { src: "{uri}", alt: "File preview" } }
        }
        Some(Preview::Text { body, truncated }) => {
            let body = body.clone();
            let truncated = *truncated;
            rsx! {
                pre { "{body}" }
                if truncated {
                    p { class: "hint", "Truncated." }
                }
            }
        }
        Some(Preview::Table { columns, rows }) => {
            let columns = columns.clone();
            let rows = rows.clone();
            rsx! {
                table {
                    thead {
                        tr {
                            {columns.iter().map(|column| {
                                let column = column.clone();
                                rsx! { th { key: "{column}", "{column}" } }
                            })}
                        }
                    }
                    tbody {
                        {rows.iter().enumerate().map(|(index, row)| {
                            let row = row.clone();
                            rsx! {
                                tr { key: "{index}",
                                    {row.into_iter().enumerate().map(|(cell_index, cell)| rsx! {
                                        td { key: "{cell_index}", "{cell}" }
                                    })}
                                }
                            }
                        })}
                    }
                }
            }
        }
    }
}

fn option_form(session: Signal<Workbench>, snap: &Workbench) -> Element {
    if snap.form.is_empty() {
        return rsx! { p { class: "hint", "Choose an action to fill in its options." } };
    }
    let fields = snap.form.clone();
    let values = snap.form_values.clone();
    rsx! {
        div {
            {fields.into_iter().map(|field| {
                let name = field.name.clone();
                let doc = field.doc.clone();
                let current = values.get(&field.name).cloned().unwrap_or_default();
                let control = field_control(session, &field, current);
                rsx! {
                    div { key: "{name}", class: "field",
                        label { "{name}"
                            if field.required { " (required)" }
                        }
                        p { class: "hint", "{doc}" }
                        {control}
                    }
                }
            })}
        }
    }
}

fn field_control(
    mut session: Signal<Workbench>,
    field: &crate::forms::Field,
    current: String,
) -> Element {
    let name = field.name.clone();
    match &field.kind {
        FieldKind::Bool => {
            let checked = current == "true" || current == "yes" || current == "1";
            rsx! {
                input {
                    r#type: "checkbox",
                    checked: checked,
                    aria_label: "{name}",
                    onchange: move |evt| {
                        let value = if evt.checked() { "true" } else { "false" };
                        session.write().form_values.insert(name.clone(), value.to_string());
                    },
                }
            }
        }
        FieldKind::Choice { choices } => {
            let choices = choices.clone();
            let selected = current.clone();
            rsx! {
                select {
                    aria_label: "{name}",
                    value: "{selected}",
                    onchange: move |evt| {
                        session.write().form_values.insert(name.clone(), evt.value());
                    },
                    {choices.into_iter().map(|choice| {
                        let choice_label = choice.clone();
                        rsx! { option { key: "{choice_label}", value: "{choice_label}", "{choice}" } }
                    })}
                }
            }
        }
        FieldKind::Int { min, max } | FieldKind::Float { min, max } => {
            let min_attr = min.map(|v| v.to_string()).unwrap_or_default();
            let max_attr = max.map(|v| v.to_string()).unwrap_or_default();
            let value = current.clone();
            rsx! {
                input {
                    r#type: "number",
                    aria_label: "{name}",
                    min: "{min_attr}",
                    max: "{max_attr}",
                    value: "{value}",
                    oninput: move |evt| {
                        session.write().form_values.insert(name.clone(), evt.value());
                    },
                }
            }
        }
        FieldKind::String | FieldKind::List { .. } => {
            let value = current.clone();
            rsx! {
                input {
                    r#type: "text",
                    aria_label: "{name}",
                    value: "{value}",
                    oninput: move |evt| {
                        session.write().form_values.insert(name.clone(), evt.value());
                    },
                }
            }
        }
    }
}

fn action_sidebar(mut session: Signal<Workbench>, snap: &Workbench) -> Element {
    if snap.probe.is_none() {
        return rsx! { p { class: "hint", "Actions appear after a file is probed." } };
    }
    let groups = snap.groups.clone();
    rsx! {
        div {
            {action_group(session, "Convert", groups.convert)}
            div { class: "group",
                h2 { "Convert to" }
                {groups.targets.iter().map(|target| {
                    let format = target.format.clone();
                    let label = format!("{} .{}", target.label, target.extension);
                    rsx! {
                        button {
                            key: "{format}",
                            class: "target",
                            onclick: move |_| {
                                session.write().pipeline.output = Some(format.clone());
                            },
                            "{label}"
                        }
                    }
                })}
            }
            {action_group(session, "Edit", groups.edit)}
            {action_group(session, "Organize", groups.organize)}
            {action_group(session, "Secure", groups.secure)}
            {action_group(session, "Extract", groups.extract)}
        }
    }
}

fn action_group(
    mut session: Signal<Workbench>,
    title: &'static str,
    actions: Vec<model::Action>,
) -> Element {
    rsx! {
        div { class: "group",
            h2 { "{title}" }
            {actions.into_iter().map(|action| {
                let id = action.id.clone();
                let summary = action.summary.clone();
                let lossy = action.lossy;
                let id_for_click = id.clone();
                rsx! {
                    button {
                        key: "{id}",
                        class: "action",
                        onclick: move |_| {
                            let Ok(engine) = shared_engine() else { return };
                            let mut current = session.write();
                            if let Err(err) = current.select_tool(engine.registry(), &id_for_click) {
                                current.notice = Some(err.to_string());
                            }
                        },
                        "{summary}"
                        small { "{id}" }
                        if lossy {
                            span { class: "lossy", "lossy" }
                        }
                    }
                }
            })}
        }
    }
}

fn batch_table(snap: &Workbench) -> Element {
    if snap.batch.is_empty() {
        return rsx! { p { class: "hint", "No batch yet." } };
    }
    let rows = snap.batch.clone();
    rsx! {
        table { class: "batch-table",
            thead {
                tr {
                    th { "File" }
                    th { "Status" }
                    th { "Progress" }
                    th { "Warnings" }
                    th { "Output" }
                }
            }
            tbody {
                {rows.into_iter().map(|row| {
                    let status = match row.status {
                        BatchStatus::Pending => "pending",
                        BatchStatus::Running => "running",
                        BatchStatus::Ok => "ok",
                        BatchStatus::Failed => "failed",
                    };
                    let class = if row.status == BatchStatus::Failed { "bad" } else { "ok" };
                    let progress = format!("{} / {} {}", row.done, row.total, row.unit);
                    let warnings = if row.warnings.is_empty() {
                        String::new()
                    } else {
                        row.warnings.join(", ")
                    };
                    let output = row.error.clone().unwrap_or_else(|| row.outputs.join(", "));
                    let name = row.name.clone();
                    rsx! {
                        tr { key: "{row.path}",
                            td { "{name}" }
                            td { class: "{class}", "{status}" }
                            td { "{progress}" }
                            td { "{warnings}" }
                            td { "{output}" }
                        }
                    }
                })}
            }
        }
    }
}
