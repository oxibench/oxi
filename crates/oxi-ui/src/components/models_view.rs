//! The Models screen and the "this tool needs a model" card.
//!
//! State and rules live in [`crate::models`]; this file draws them and runs
//! the download (system `curl`, via `oxi::io::models`) on a worker thread.

use super::workbench::{CancelSlot, Session, start_export};
use crate::model::ModelOffer;
use crate::models::{self, Job, ModelRow, ModelsPanel};
use dioxus::prelude::*;
use oxi::CancelToken;
use oxi::io::models::{ModelStatus, human_size};
use std::ffi::OsStr;
use std::sync::{Mutex, OnceLock};

pub(crate) type ModelsSig = Signal<ModelsPanel, SyncStorage>;

/// The panel signal, so `start_export` (a plain function) can read the model
/// directory and offer downloads. Set once by the root component.
static PANEL: OnceLock<ModelsSig> = OnceLock::new();

/// Cancels the download in flight.
static DOWNLOAD_CANCEL: Mutex<Option<CancelToken>> = Mutex::new(None);

pub(crate) fn install_panel(panel: ModelsSig) {
    let _ = PANEL.set(panel);
}

pub(crate) fn panel() -> Option<ModelsSig> {
    PANEL.get().copied()
}

/// Hash every model on a worker thread and fill in the statuses.
pub(crate) fn refresh(mut panel: ModelsSig) {
    let mut copy = panel.read().clone();
    std::thread::spawn(move || {
        copy.refresh(&CancelToken::new());
        let mut current = panel.write();
        for row in copy.rows {
            current.set_status(&row.spec.name, row.status);
        }
    });
}

/// Press Download (or accept the licence) for `name`. With `rerun`, Export
/// runs again once the model is installed.
fn download(
    mut panel: ModelsSig,
    name: String,
    accept: bool,
    rerun: Option<(Session, CancelSlot)>,
) {
    let plan = {
        let mut current = panel.write();
        if accept {
            current.accept_licence(&name)
        } else {
            current.request_download(&name)
        }
    };
    let Some(plan) = plan else {
        return; // licence question shown, or refused with a notice
    };
    let token = CancelToken::new();
    if let Ok(mut slot) = DOWNLOAD_CANCEL.lock() {
        *slot = Some(token.clone());
    }
    std::thread::spawn(move || {
        let model = plan.spec.name.clone();
        let progress = {
            let model = model.clone();
            move |done: u64, total: u64| {
                let mut panel = panel;
                panel.write().progress(&model, done, total);
            }
        };
        let result = models::run_download(&plan, OsStr::new("curl"), &token, &progress);
        let installed = panel.write().finish(&model, &result);
        if installed && let Some((mut session, cancel)) = rerun {
            session.write().model_offer = None;
            start_export(session, cancel);
        }
    });
}

fn cancel_download() {
    if let Ok(slot) = DOWNLOAD_CANCEL.lock()
        && let Some(token) = slot.as_ref()
    {
        token.cancel();
    }
}

fn delete(mut panel: ModelsSig, name: &str) {
    let mut current = panel.write();
    if let Err(err) = current.delete(name) {
        current.notice = Some(format!("{}: {}", err.code, err.message));
        current.notice_error = true;
    }
}

/// Progress bar and Cancel for the download in flight, if it is `name` (or
/// any model when `name` is `None`).
fn progress_block(state: &ModelsPanel, name: Option<&str>) -> Element {
    let Job::Downloading { model, .. } = &state.job else {
        return rsx! {};
    };
    if name.is_some_and(|n| n != model) {
        return rsx! {};
    }
    let Some((text, done, total)) = state.progress_text() else {
        return rsx! {};
    };
    let pct = crate::present::progress_percent(done, total);
    let bar = format!("--value: {pct}%;");
    rsx! {
        div { class: "ob-model-progress",
            div { class: "ob-progress ob-progress--active", role: "progressbar",
                aria_valuenow: "{pct}", aria_valuemin: "0", aria_valuemax: "100",
                span { style: "{bar}" }
            }
            span { class: "ob-num ob-meta", "{text}" }
            button {
                class: "ob-btn ob-btn--danger",
                onclick: move |_| cancel_download(),
                "Cancel download"
            }
        }
    }
}

/// The licence question for `name`, if it is the one being asked.
fn licence_block(
    panel: ModelsSig,
    state: &ModelsPanel,
    name: &str,
    rerun: Option<(Session, CancelSlot)>,
) -> Element {
    let Job::Confirming { model, notice } = &state.job else {
        return rsx! {};
    };
    if model != name {
        return rsx! {};
    }
    let licence = state
        .row(name)
        .map(|r| r.spec.licence.clone())
        .unwrap_or_default();
    let name = name.to_string();
    rsx! {
        div { class: "ob-licence", role: "alertdialog", aria_label: "Licence confirmation",
            strong { "These weights are licensed {licence}" }
            pre { class: "ob-code ob-licence-text", "{notice}" }
            p { class: "ob-meta",
                "{licence} is not one of the permissive licences Oxibench ships under. Nothing downloads unless you accept it."
            }
            div { class: "ob-actions",
                button {
                    class: "ob-btn ob-btn--primary",
                    onclick: move |_| download(panel, name.clone(), true, rerun),
                    "Accept {licence} and download"
                }
                button {
                    class: "ob-btn",
                    onclick: move |_| {
                        let mut panel = panel;
                        panel.write().decline_licence();
                    },
                    "Don't download"
                }
            }
        }
    }
}

fn status_class(row: &ModelRow) -> &'static str {
    match row.status {
        Some(ModelStatus::Installed) => "ob-status ob-status--clean",
        Some(ModelStatus::Partial | ModelStatus::Invalid) => "ob-status ob-status--danger",
        _ => "ob-status ob-status--warn",
    }
}

/// The Models screen: every manifest model with its size, licence and state.
pub(crate) fn models_screen(panel: ModelsSig) -> Element {
    let state = panel.read().clone();
    let dir = state
        .dir
        .as_ref()
        .map(|d| d.display().to_string())
        .unwrap_or_else(|| "not set (set OXI_MODEL_DIR)".to_string());
    let source = state.dir_source;
    let busy = state.busy();
    rsx! {
        div { class: "ob-models",
            div { class: "ob-models-head",
                h2 { class: "ob-h3", "Local models" }
                p { class: "ob-meta",
                    "OCR, background removal and transcription run on this device with these weights. "
                    "Downloads use the system curl, then each file's size and SHA-256 are checked before it is kept."
                }
                p { class: "ob-mono ob-meta", "Folder: {dir} ({source})" }
                div { class: "ob-actions",
                    button { class: "ob-btn", onclick: move |_| refresh(panel), "Check again" }
                }
            }
            if state.rows.is_empty() {
                p { class: "ob-meta", "This build has no ML tools. Build with --features ml." }
            }
            if let Some(notice) = state.notice.clone() {
                p {
                    class: if state.notice_error { "ob-status ob-status--danger" } else { "ob-status ob-status--clean" },
                    "{notice}"
                }
            }
            {progress_block(&state, None)}
            div { class: "ob-model-list",
                {state.rows.iter().map(|row| {
                    let name = row.spec.name.clone();
                    let delete_name = name.clone();
                    let get_name = name.clone();
                    let size = human_size(row.spec.bytes());
                    let licence = row.spec.licence.clone();
                    let installed = row.status == Some(ModelStatus::Installed);
                    let present = matches!(row.status, Some(ModelStatus::Installed | ModelStatus::Partial | ModelStatus::Invalid));
                    let consent = row.needs_consent();
                    let label = row.status_label();
                    let class = status_class(row);
                    let note = if row.spec.runnable { "" } else { " · no tool runs it yet" };
                    let summary = row.spec.summary.clone();
                    let get_label = if present && !installed { "Repair" } else { "Download" };
                    rsx! {
                        div { key: "{name}", class: "ob-model",
                            div { class: "ob-model-main",
                                strong { "{name}" }
                                span { class: "ob-meta", "{summary}{note}" }
                            }
                            span { class: "ob-num", "{size}" }
                            span {
                                class: if consent { "ob-status ob-status--warn" } else { "ob-meta" },
                                title: if consent { "Needs your acceptance before download" } else { "Permissive licence" },
                                "{licence}"
                            }
                            span { class: "{class}", "{label}" }
                            div { class: "ob-actions",
                                if !installed {
                                    button {
                                        class: "ob-btn ob-btn--primary",
                                        disabled: busy,
                                        onclick: move |_| download(panel, get_name.clone(), false, None),
                                        "{get_label}"
                                    }
                                }
                                if present {
                                    button {
                                        class: "ob-btn ob-btn--ghost",
                                        disabled: busy,
                                        onclick: move |_| delete(panel, &delete_name),
                                        "Delete"
                                    }
                                }
                            }
                            {licence_block(panel, &state, &name, None)}
                        }
                    }
                })}
            }
        }
    }
}

/// The card shown when a run needs a model that is not installed.
pub(crate) fn offer_card(session: Session, cancel: CancelSlot, offer: &ModelOffer) -> Element {
    let Some(panel) = panel() else {
        return rsx! {};
    };
    let state = panel.read().clone();
    let text = models::offer_text(&state, offer);
    let name = offer.model.clone();
    let rerun = offer.rerun.then_some((session, cancel));
    let consent = state.row(&name).is_some_and(ModelRow::needs_consent);
    let asking = matches!(&state.job, Job::Confirming { model, .. } if *model == name);
    let busy = state.busy();
    let get_name = name.clone();
    let failed = state.notice_error.then(|| state.notice.clone()).flatten();
    rsx! {
        div { class: "ob-result ob-offer", role: "status",
            strong { "Model needed" }
            p { "{text}" }
            if consent && !asking {
                p { class: "ob-meta", "Its licence needs your acceptance; you will see it before anything downloads." }
            }
            if let Some(failed) = failed {
                p { class: "ob-status ob-status--danger", "{failed}" }
            }
            {licence_block(panel, &state, &name, rerun)}
            {progress_block(&state, Some(&name))}
            if !asking && !busy {
                div { class: "ob-result-actions",
                    button {
                        class: "ob-btn ob-btn--primary",
                        onclick: move |_| download(panel, get_name.clone(), false, rerun),
                        "Download model"
                    }
                    button {
                        class: "ob-btn",
                        onclick: move |_| {
                            let mut session = session;
                            let mut current = session.write();
                            current.model_offer = None;
                            current.notice = None;
                        },
                        "Not now"
                    }
                }
            }
        }
    }
}
