//! Workbench layout: studio, batch queue, watch folder.

use crate::cli_gen::{cli_command, output_name, recipe_yaml};
use crate::forms::FieldKind;
use crate::model::{self, BatchStatus, Workbench, shared_engine};
use crate::present::{self, NoticeLevel};
use crate::preview::{self, Preview};
use crate::save;
use crate::sound::{self, Sound};
use crate::watch::WatchSession;
use dioxus::prelude::dioxus_elements::HasFileData;
use dioxus::prelude::*;
use oxi::{CancelToken, Engine};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

const REVEAL_LABEL: &str = if cfg!(target_os = "macos") {
    "Reveal in Finder"
} else if cfg!(target_os = "windows") {
    "Show in Explorer"
} else {
    "Show in Folder"
};

const CSS: &str = include_str!("workbench.css");

/// The stored theme, else the system's preference.
const LOAD_THEME_JS: &str = "let t = null; try { t = localStorage.getItem('oxi-theme'); } catch (e) {} return t === 'light' || t === 'dark' ? t : (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');";
const NATIVE: bool = cfg!(all(feature = "desktop", not(target_arch = "wasm32")));
const SHOW_WATCH: bool = cfg!(not(target_arch = "wasm32"));
/// The Models screen: local ML weights (download, verify, delete).
const SHOW_MODELS: bool = cfg!(all(feature = "ml", not(target_arch = "wasm32")));

/// Sound on or off. Mirrors the topbar toggle so any handler can play a cue.
static SOUND_ON: AtomicBool = AtomicBool::new(true);

pub(crate) type Session = Signal<Workbench, SyncStorage>;
pub(crate) type CancelSlot = Signal<CancelToken, SyncStorage>;
type WatchSig = Signal<WatchSession, SyncStorage>;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Studio,
    Batch,
    Watch,
    Models,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Tab {
    Convert,
    Edit,
    Organize,
    Protect,
}

/// Root component passed to [`dioxus::launch`].
pub fn app() -> Element {
    let session = use_signal_sync(Workbench::default);
    let cancel = use_signal_sync(CancelToken::new);
    let watch = use_signal_sync(WatchSession::default);
    let mut theme = use_signal(|| "dark".to_string());
    let mut mode = use_signal(|| Mode::Studio);
    let mut cli_open = use_signal(|| false);
    let tab = use_signal(|| Tab::Convert);
    let over = use_signal(|| false);
    let batch_paths = use_signal(Vec::<PathBuf>::new);
    let batch_dir = use_signal(String::new);
    let mut sound_on = use_signal(|| true);
    let mut heard = use_signal(|| 0u64);
    #[cfg(not(target_arch = "wasm32"))]
    let models_panel = use_signal_sync(crate::models::ModelsPanel::for_this_build);
    #[cfg(not(target_arch = "wasm32"))]
    use_hook(move || {
        super::models_view::install_panel(models_panel);
        if SHOW_MODELS {
            super::models_view::refresh(models_panel);
        }
    });

    // Restore the stored sound preference once, and open any files passed on the command line.
    use_hook(move || {
        #[cfg(all(feature = "desktop", not(target_arch = "wasm32")))]
        {
            let initial_paths: Vec<PathBuf> = std::env::args_os()
                .skip(1)
                .map(PathBuf::from)
                .filter(|p| p.is_file())
                .collect();
            if !initial_paths.is_empty() {
                on_background(move || open_paths(session, initial_paths, true));
            }
        }
        spawn(async move {
            let stored = dioxus::document::eval(&sound::load_pref_js())
                .join::<serde_json::Value>()
                .await
                .unwrap_or(serde_json::Value::Null);
            let on = sound::parse_pref(&stored);
            SOUND_ON.store(on, Ordering::Relaxed);
            sound_on.set(on);
        });
        // As the web app does: the theme last picked here, else the system's.
        spawn(async move {
            if let Ok(value) = dioxus::document::eval(LOAD_THEME_JS).join::<String>().await
                && value == "light"
            {
                theme.set(value);
            }
        });
    });
    // Play each cue the session raises (export done, error, save) exactly once.
    use_effect(move || {
        let (seq, cue) = {
            let current = session.read();
            (current.sound_seq, current.sound)
        };
        if seq != *heard.peek() {
            heard.set(seq);
            if let Some(cue) = cue {
                sfx(cue);
            }
        }
    });

    let engine = match shared_engine() {
        Ok(engine) => engine,
        Err(err) => {
            return rsx! {
                main { class: "ob-app",
                    p { "The engine did not start: {err}" }
                }
            };
        }
    };
    let snap = session.read().clone();
    let theme_name = theme.read().clone();
    let mode_now = *mode.read();
    let cli_is_open = *cli_open.read();
    let tab_now = *tab.read();
    let dragging = *over.read();
    let sound_now = *sound_on.read();
    let (cli, yaml) = pipeline_text(engine, &snap);

    rsx! {
        style { "{CSS}" }
        div {
            class: "ob-app",
            "data-theme": "{theme_name}",
            tabindex: "-1",
            onmounted: move |evt| async move {
                let _ = evt.set_focus(true).await;
            },
            onkeydown: move |evt| on_shortcut(session, cancel, evt),
            header { class: "ob-topbar",
                {brand_mark()}
                span { class: "ob-brand", "Oxibench" }
                div { class: "ob-seg", role: "tablist", aria_label: "Mode",
                    button {
                        aria_pressed: pressed(mode_now == Mode::Studio),
                        onclick: move |_| {
                            sfx(Sound::Click);
                            mode.set(Mode::Studio);
                        },
                        "Studio"
                    }
                    button {
                        aria_pressed: pressed(mode_now == Mode::Batch),
                        onclick: move |_| {
                            sfx(Sound::Click);
                            mode.set(Mode::Batch);
                        },
                        "Batch"
                    }
                    if SHOW_WATCH {
                        button {
                            aria_pressed: pressed(mode_now == Mode::Watch),
                            onclick: move |_| {
                                sfx(Sound::Click);
                                mode.set(Mode::Watch);
                            },
                            "Watch"
                        }
                    }
                    if SHOW_MODELS {
                        button {
                            aria_pressed: pressed(mode_now == Mode::Models),
                            onclick: move |_| {
                                sfx(Sound::Click);
                                mode.set(Mode::Models);
                            },
                            "Models"
                        }
                    }
                }
                span { class: "spacer" }
                span { class: "ob-status ob-status--clean", "Local only" }
                button {
                    class: "ob-btn ob-btn--ghost",
                    onclick: move |_| {
                        sfx(Sound::Click);
                        let next = if theme.read().as_str() == "dark" { "light" } else { "dark" };
                        theme.set(next.to_string());
                        let _ = dioxus::document::eval(&format!(
                            "try {{ localStorage.setItem('oxi-theme', '{next}'); }} catch (e) {{}}"
                        ));
                    },
                    if theme_name == "dark" { "Light" } else { "Dark" }
                }
                button {
                    class: "ob-btn ob-btn--ghost ob-sound",
                    aria_pressed: pressed(sound_now),
                    aria_label: if sound_now { "Sound on" } else { "Sound off" },
                    title: if sound_now { "Sound on: click to mute" } else { "Sound off: click to unmute" },
                    onclick: move |_| {
                        let next = !*sound_on.peek();
                        SOUND_ON.store(next, Ordering::Relaxed);
                        sound_on.set(next);
                        let _ = dioxus::document::eval(&sound::store_pref_js(next));
                        sfx(Sound::Click);
                    },
                    {speaker_icon(sound_now)}
                }
                button {
                    class: "ob-btn ob-btn--ghost",
                    aria_pressed: pressed(cli_is_open),
                    onclick: move |_| {
                        sfx(Sound::Click);
                        let open = !*cli_open.read();
                        cli_open.set(open);
                    },
                    "</> CLI"
                }
            }
            div { class: "ob-main",
                if mode_now == Mode::Batch {
                    {batch_view(session, cancel, batch_paths, batch_dir, &snap)}
                } else if mode_now == Mode::Watch && SHOW_WATCH {
                    {watch_view(session, watch, engine, &snap)}
                } else if mode_now == Mode::Models && SHOW_MODELS {
                    {models_screen_or_empty()}
                } else if snap.files.is_empty() {
                    {empty_state(session, engine, over, dragging)}
                } else {
                    {studio(
                        session,
                        cancel,
                        engine,
                        &snap,
                        StudioChrome {
                            tab,
                            tab_now,
                            cli_open,
                            cli_is_open,
                            cli: &cli,
                            yaml: &yaml,
                        },
                    )}
                }
            }
            if let Some(notice) = snap.notice.clone() {
                div { class: "ob-toast {snap.notice_level.class()}", "{notice}" }
            }
        }
    }
}

fn brand_mark() -> Element {
    rsx! {
        svg {
            class: "ob-mark",
            view_box: "0 0 16 16",
            width: "16",
            height: "16",
            role: "img",
            "aria-label": "Oxibench",
            path {
                class: "ob-mark-plate",
                fill_rule: "evenodd",
                d: "M5.5 1H10.5L13 3.5V8.5L10.5 11H5.5L3 8.5V3.5ZM6.33 3L5 4.33V7.67L6.33 9H9.67L11 7.67V4.33L9.67 3Z",
            }
            path { class: "ob-mark-bar", d: "M3 13H13V15H3Z" }
        }
    }
}

/// Inline speaker glyph: waves when sound is on, a cross when muted.
fn speaker_icon(on: bool) -> Element {
    rsx! {
        svg {
            class: "ob-icon",
            view_box: "0 0 16 16",
            width: "16",
            height: "16",
            fill: "none",
            stroke: "currentColor",
            stroke_width: "1.5",
            stroke_linecap: "round",
            stroke_linejoin: "round",
            "aria-hidden": "true",
            path { d: "M2.5 6H5L8.5 3V13L5 10H2.5Z", fill: "currentColor" }
            if on {
                path { d: "M10.75 5.75A3.2 3.2 0 0 1 10.75 10.25" }
                path { d: "M12.6 3.9A5.8 5.8 0 0 1 12.6 12.1" }
            } else {
                path { d: "M11 6L14 9M14 6L11 9" }
            }
        }
    }
}

fn empty_state(
    session: Session,
    engine: &'static Engine,
    mut over: Signal<bool>,
    dragging: bool,
) -> Element {
    let over_flag = if dragging { "true" } else { "false" };
    let vision = crate::routes::vision_landings(engine.registry());
    rsx! {
        div { class: "ob-empty",
            div {
                class: "ob-dropzone",
                "data-over": "{over_flag}",
                ondragover: move |evt| {
                    evt.prevent_default();
                    over.set(true);
                },
                ondragleave: move |_| over.set(false),
                ondrop: move |evt| {
                    evt.prevent_default();
                    over.set(false);
                    let files = evt.files();
                    if !files.is_empty() {
                        sfx(Sound::Drop);
                    }
                    ingest_files(session, files, true);
                },
                h2 { class: "ob-h3", "Drop any file or folder here" }
                p { class: "ob-meta", "Files stay on this device." }
                div { class: "ob-actions",
                    {choose_button(session, true)}
                }
            }
            div { class: "ob-tiles",
                button {
                    class: "ob-tile",
                    onclick: move |_| {
                        sfx(Sound::Click);
                        arm_pdf_export(session);
                    },
                    strong { "PDF → SVG / Word" }
                    span { "Drop a PDF, then pick a format" }
                }
                button {
                    class: "ob-tile",
                    onclick: move |_| click_path(session, "/compress-pdf"),
                    strong { "Compress PDF" }
                    span { "Smaller file, same pages" }
                }
                button {
                    class: "ob-tile",
                    onclick: move |_| click_path(session, "/convert-image"),
                    strong { "Image Studio" }
                    span { "Convert, resize, export" }
                }
                button {
                    class: "ob-tile",
                    onclick: move |_| click_path(session, "/merge-pdf"),
                    strong { "Merge PDFs" }
                    span { "Combine files, in order" }
                }
            }
            div { class: "ob-tiles ob-tiles--vision", aria_label: "On-device vectorize, vision and ML",
                button {
                    class: "ob-tile ob-tile--vision",
                    onclick: move |_| click_path(session, "/vectorize"),
                    span { class: "ob-eyebrow", "Pure Rust · VTracer" }
                    strong { "Image → SVG" }
                    span { "Trace PNG/JPG into crisp vector SVG" }
                }
                {vision.into_iter().map(|landing| {
                    let path = landing.path;
                    let is_apple = crate::routes::resolve_tool(engine.registry(), landing)
                        .is_some_and(|id| id.starts_with("apple."));
                    let badge = if is_apple {
                        "Apple Vision · on-device"
                    } else {
                        "Local ML · on-device"
                    };
                    let (title, hint) = if path == "/transcribe" {
                        ("Transcribe audio", "Local Whisper · text, SRT or VTT subtitles")
                    } else if path == "/ocr" {
                        if is_apple {
                            ("Scan OCR", "Vision OCR · searchable PDF, Word, text")
                        } else {
                            ("Scan OCR", "Local ONNX OCR · searchable PDF, text")
                        }
                    } else if is_apple {
                        ("Lift Subject", "Remove background · PNG, JPEG, HEIC")
                    } else {
                        ("Remove Background", "Local U²-Net matte · PNG, JPEG, WebP")
                    };
                    rsx! {
                        button {
                            key: "{path}",
                            class: "ob-tile ob-tile--vision",
                            onclick: move |_| click_path(session, path),
                            span { class: "ob-eyebrow", "{badge}" }
                            strong { "{title}" }
                            span { "{hint}" }
                        }
                    }
                })}
            }
        }
    }
}

struct StudioChrome<'a> {
    tab: Signal<Tab>,
    tab_now: Tab,
    cli_open: Signal<bool>,
    cli_is_open: bool,
    cli: &'a str,
    yaml: &'a str,
}

fn studio(
    session: Session,
    cancel: CancelSlot,
    engine: &'static Engine,
    snap: &Workbench,
    chrome: StudioChrome<'_>,
) -> Element {
    let StudioChrome {
        tab,
        tab_now,
        cli_open,
        cli_is_open,
        cli,
        yaml,
    } = chrome;
    let tabs = available_tabs(&snap.groups);
    let active_tab = if tabs.contains(&tab_now) {
        tab_now
    } else {
        tabs.first().copied().unwrap_or(Tab::Convert)
    };
    let studio_class = if snap.files.len() > 1 {
        "ob-studio ob-studio--multi"
    } else {
        "ob-studio"
    };
    rsx! {
        div { class: "{studio_class}",
            aside { class: "ob-thumbs",
                if snap.files.len() > 1 {
                    {file_rail(session, engine, snap)}
                } else {
                    {page_rail(session, snap)}
                }
                button {
                    class: "ob-btn ob-btn--ghost",
                    onclick: move |_| pick_more(session),
                    "+ Add files"
                }
            }
            div { class: "ob-canvas",
                {canvas(session, cancel, engine, snap)}
            }
            aside { class: "ob-inspector",
                {inspector(session, engine, snap, tab, active_tab, &tabs)}
                button {
                    class: "ob-btn ob-btn--primary ob-btn--lg ob-export",
                    disabled: snap.running || snap.files.is_empty(),
                    onclick: move |_| start_export(session, cancel),
                    "{export_label(snap)}"
                }
                if snap.running {
                    button {
                        class: "ob-btn ob-btn--danger",
                        onclick: move |_| {
                            if session.read().running {
                                sfx(Sound::Error);
                                cancel.read().cancel();
                            }
                        },
                        "Cancel"
                    }
                }
                details { class: "ob-tech",
                    summary { "Technical details" }
                    if let Some(hash) = snap.probe.as_ref().and_then(|probe| probe.blake3.clone()) {
                        p { class: "ob-mono ob-meta", "{hash}" }
                    }
                    if let Some(probe) = &snap.probe {
                        {probe.details.iter().map(|(key, value)| {
                            let key = key.clone();
                            let value = value.clone();
                            rsx! { pre { key: "{key}", class: "ob-meta", "{key}: {value}" } }
                        })}
                    }
                }
            }
            {cli_drawer(cli_is_open, cli_open, cli, yaml)}
        }
    }
}

fn canvas(
    session: Session,
    _cancel: CancelSlot,
    engine: &'static Engine,
    snap: &Workbench,
) -> Element {
    let pct = if snap.running && snap.progress_total == 0 {
        12
    } else {
        present::progress_percent(snap.progress_done, snap.progress_total)
    };
    let bar = format!("--value: {pct}%;");
    let steps = visible_steps(engine, snap);
    rsx! {
        div { class: "ob-stage",
            div { class: "ob-filebar",
                {file_header(snap)}
            }
            div { class: "ob-viewport",
                {preview_body(snap)}
            }
            {page_nav(session, snap)}
            if snap.running {
                div { class: "ob-progress ob-progress--active",
                    span { style: "{bar}" }
                }
            }
            if let Some(offer) = snap.model_offer.clone() {
                {offer_card_or_empty(session, _cancel, &offer)}
            } else if !snap.outputs.is_empty() {
                {result_banner(session, snap)}
            }
            div { class: "ob-pipeline",
                {steps.into_iter().enumerate().map(|(index, label)| {
                    rsx! {
                        span { key: "{index}", class: "ob-step", "{label}" }
                    }
                })}
                button {
                    class: "ob-btn ob-btn--ghost",
                    disabled: snap.selected_tool.is_none(),
                    onclick: move |_| chain(session),
                    "+ Chain step"
                }
            }
        }
    }
}

fn file_header(snap: &Workbench) -> Element {
    let Some(probe) = &snap.probe else {
        return rsx! { span { class: "ob-meta", "No file" } };
    };
    let format = probe.format.clone();
    let badge = present::badge_class(&format);
    let code = present::badge_code(&format);
    let size = present::format_bytes(probe.size);
    let facts = present::document_facts(&probe.details);
    let flags: Vec<(&str, bool)> = probe
        .flags
        .iter()
        .map(|flag| (flag.name.as_str(), flag.security))
        .collect();
    let (status_class, status_label) = present::security_pill(&flags);
    let name = snap.name.clone();
    rsx! {
        span { class: "{badge}", "{code}" }
        strong { "{name}" }
        span { class: "ob-num ob-meta", "{size}" }
        if !facts.is_empty() {
            span { class: "ob-num ob-meta", "{facts}" }
        }
        span { class: "{status_class}", "{status_label}" }
    }
}

fn page_nav(mut session: Session, snap: &Workbench) -> Element {
    let Some(Preview::Pages { pages, index }) = snap.preview.as_ref() else {
        return rsx! {};
    };
    if pages.len() < 2 {
        return rsx! {};
    }
    let shown = index.saturating_add(1);
    let total = pages.len();
    let at = *index;
    rsx! {
        div { class: "ob-pagebar",
            button {
                class: "ob-btn ob-btn--ghost",
                disabled: at == 0,
                onclick: move |_| session.write().show_page(at.saturating_sub(1)),
                "‹"
            }
            span { class: "ob-num", "Page {shown} of {total}" }
            // The preview stops at a few pages, so "of 8" must not read as the file's length.
            if total == crate::preview::MAX_PREVIEW_PAGES {
                span { class: "ob-meta", "previewed" }
            }
            button {
                class: "ob-btn ob-btn--ghost",
                disabled: at + 1 >= total,
                onclick: move |_| session.write().show_page(at.saturating_add(1)),
                "›"
            }
        }
    }
}

fn page_rail(mut session: Session, snap: &Workbench) -> Element {
    let Preview::Pages { pages, index } = snap.preview.clone().unwrap_or(Preview::Pages {
        pages: Vec::new(),
        index: 0,
    }) else {
        return rsx! {};
    };
    if pages.is_empty() {
        return rsx! { p { class: "ob-meta", "No pages" } };
    }
    rsx! {
        {pages.into_iter().enumerate().map(|(i, page)| {
            let current = if i == index { "true" } else { "false" };
            let uri = page.data_uri.clone();
            let number = page.number;
            rsx! {
                button {
                    key: "{number}",
                    class: "ob-thumb",
                    aria_current: "{current}",
                    onclick: move |_| session.write().show_page(i),
                    img { src: "{uri}", alt: "Page {number}" }
                    span { class: "ob-num ob-meta", "{number}" }
                }
            }
        })}
    }
}

fn file_rail(mut session: Session, engine: &'static Engine, snap: &Workbench) -> Element {
    let files = snap.files.clone();
    let active = snap.active_index;
    rsx! {
        {files.into_iter().enumerate().map(|(index, file)| {
            let name = file.name.clone();
            let size = present::format_bytes(file.bytes.len() as u64);
            let current = if index == active { "true" } else { "false" };
            rsx! {
                div { key: "{index}-{name}", class: "ob-file", aria_current: "{current}",
                    button {
                        class: "ob-btn ob-btn--ghost ob-file-main",
                        title: "{name}",
                        onclick: move |_| focus_at(session, engine, index),
                        span { class: "name", "{name}" }
                        span { class: "ob-num ob-meta", "{size}" }
                    }
                    div { class: "ob-file-actions",
                        button {
                            class: "ob-btn ob-btn--ghost",
                            aria_label: "Move up",
                            onclick: move |_| {
                                session.write().move_file(index, -1);
                            },
                            "↑"
                        }
                        button {
                            class: "ob-btn ob-btn--ghost",
                            aria_label: "Move down",
                            onclick: move |_| {
                                session.write().move_file(index, 1);
                            },
                            "↓"
                        }
                        button {
                            class: "ob-btn ob-btn--ghost",
                            aria_label: "Remove",
                            onclick: move |_| remove_at(session, engine, index),
                            "×"
                        }
                    }
                }
            }
        })}
    }
}

fn preview_body(snap: &Workbench) -> Element {
    match &snap.preview {
        None => rsx! { p { class: "ob-meta", "No preview for this file." } },
        Some(Preview::Image { data_uri, .. }) => {
            let uri = data_uri.clone();
            rsx! { img { src: "{uri}", alt: "File preview" } }
        }
        Some(Preview::Pages { pages, index }) => {
            if let Some(page) = pages.get(*index) {
                let uri = page.data_uri.clone();
                rsx! { img { src: "{uri}", alt: "Page preview" } }
            } else {
                rsx! { p { class: "ob-meta", "No page" } }
            }
        }
        Some(Preview::Text {
            body,
            kind,
            truncated,
        }) => {
            let body = body.clone();
            let kind = kind.clone();
            let truncated = *truncated;
            rsx! {
                pre { class: "ob-code", "{body}" }
                if truncated {
                    p { class: "ob-meta", "{kind} · truncated" }
                }
            }
        }
        Some(Preview::Table {
            columns,
            rows,
            sheet,
            row_count,
        }) => {
            let columns = columns.clone();
            let rows = rows.clone();
            let sheet = sheet.clone();
            let row_count = *row_count;
            rsx! {
                div { class: "ob-table-wrap",
                    p { class: "ob-label", "{sheet}" }
                    p { class: "ob-num ob-meta", "{row_count} rows" }
                    table { class: "ob-table",
                        thead { tr {
                            {columns.iter().map(|column| {
                                let column = column.clone();
                                rsx! { th { key: "{column}", "{column}" } }
                            })}
                        } }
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
        Some(Preview::Archive { entries }) => {
            let entries = entries.clone();
            rsx! {
                div { class: "ob-table-wrap",
                    table { class: "ob-table",
                        thead { tr { th { "Path" } th { "Size" } th { "Flags" } } }
                        tbody {
                            {entries.into_iter().enumerate().map(|(index, entry)| {
                                let size = present::format_bytes(entry.size);
                                rsx! {
                                    tr { key: "{index}",
                                        td { "{entry.path}" }
                                        td { class: "ob-num", "{size}" }
                                        td { "{entry.flags}" }
                                    }
                                }
                            })}
                        }
                    }
                }
            }
        }
    }
}

fn result_banner(session: Session, snap: &Workbench) -> Element {
    let change = present::size_change(snap.output_before, snap.output_after);
    let names: Vec<String> = snap.outputs.iter().map(|item| item.name.clone()).collect();
    let saved = !snap.saved_paths.is_empty();
    if let Some(found) = snap.output_text.clone() {
        let copy = found.text.clone();
        let lines = found.text.lines().count();
        let noun = if lines == 1 { "line" } else { "lines" };
        return rsx! {
            div { class: "ob-result ob-result--text",
                div { class: "ob-result-head",
                    strong { "{found.title}" }
                    span { class: "ob-num ob-meta", "{lines} {noun}" }
                }
                pre { class: "ob-code ob-result-body", "{found.text}" }
                div { class: "ob-result-actions",
                    button {
                        class: "ob-btn ob-btn--primary",
                        onclick: move |_| copy_text(&copy),
                        "Copy text"
                    }
                    button {
                        class: "ob-btn",
                        onclick: move |_| save_outputs(session),
                        "Save As…"
                    }
                    if saved {
                        button {
                            class: "ob-btn",
                            onclick: move |_| reveal_saved(session),
                            "{REVEAL_LABEL}"
                        }
                    }
                }
            }
        };
    }
    rsx! {
        div { class: "ob-result",
            strong { "Ready to save" }
            p { class: "ob-num", "{change}" }
            {names.into_iter().map(|name| rsx! { p { key: "{name}", class: "ob-mono", "{name}" } })}
            {output_preview(snap)}
            div { class: "ob-result-actions",
                button {
                    class: "ob-btn ob-btn--primary",
                    onclick: move |_| save_outputs(session),
                    "Save As…"
                }
                if saved {
                    button {
                        class: "ob-btn",
                        onclick: move |_| reveal_saved(session),
                        "{REVEAL_LABEL}"
                    }
                }
            }
        }
    }
}

fn output_preview(snap: &Workbench) -> Element {
    let uri = match snap.output_preview.as_ref() {
        Some(Preview::Image { data_uri, .. }) => Some(data_uri.clone()),
        Some(Preview::Pages { pages, index }) => {
            pages.get(*index).map(|page| page.data_uri.clone())
        }
        Some(Preview::Text { body, .. }) => {
            let body = body.chars().take(400).collect::<String>();
            return rsx! { pre { class: "ob-code", "{body}" } };
        }
        _ => None,
    };
    let Some(uri) = uri else {
        return rsx! {};
    };
    rsx! { img { src: "{uri}", alt: "Output preview" } }
}

fn inspector(
    session: Session,
    engine: &'static Engine,
    snap: &Workbench,
    mut tab: Signal<Tab>,
    active: Tab,
    tabs: &[Tab],
) -> Element {
    rsx! {
        div { class: "ob-seg", role: "tablist", aria_label: "Inspector",
            {tabs.iter().copied().map(|item| {
                let label = match item {
                    Tab::Convert => "Convert",
                    Tab::Edit => "Edit",
                    Tab::Organize => "Pages",
                    Tab::Protect => "Protect",
                };
                rsx! {
                    button {
                        key: "{label}",
                        aria_pressed: pressed(item == active),
                        onclick: move |_| {
                            sfx(Sound::Click);
                            tab.set(item);
                        },
                        "{label}"
                    }
                }
            })}
        }
        match active {
            Tab::Convert => convert_tab(session, snap),
            Tab::Edit => tool_list(session, engine, &snap.groups.edit, &snap.groups.extract, &snap.selected_tool),
            Tab::Organize => tool_list(session, engine, &snap.groups.organize, &[], &snap.selected_tool),
            Tab::Protect => tool_list(session, engine, &snap.groups.secure, &[], &snap.selected_tool),
        }
        {option_form(session, snap)}
    }
}

fn convert_tab(mut session: Session, snap: &Workbench) -> Element {
    let targets = snap.groups.targets.clone();
    let selected = snap.pipeline.output.clone();
    let tools = snap.groups.convert.clone();
    rsx! {
        div { class: "ob-pillgrid",
            {targets.into_iter().map(|target| {
                let format = target.format.clone();
                let pressed_now = selected.as_deref() == Some(format.as_str());
                let code = present::format_label(&format);
                let name = present::format_name(&format);
                rsx! {
                    button {
                        key: "{format}",
                        class: "ob-pill",
                        title: "{name}",
                        aria_pressed: pressed(pressed_now),
                        onclick: move |_| {
                            sfx(Sound::Click);
                            session.write().arm_target(&format);
                        },
                        "{code}"
                    }
                }
            })}
        }
        {tools.into_iter().map(|action| {
            let id = action.id.clone();
            let label = present::tool_label(&id);
            let id_click = id.clone();
            rsx! {
                button {
                    key: "{id}",
                    class: "ob-btn",
                    onclick: move |_| arm(session, &id_click),
                    "{label}"
                }
            }
        })}
    }
}

fn tool_list(
    session: Session,
    _engine: &'static Engine,
    primary: &[crate::model::Action],
    extra: &[crate::model::Action],
    selected: &Option<String>,
) -> Element {
    let mut actions = primary.to_vec();
    actions.extend(extra.iter().cloned());
    rsx! {
        div { class: "ob-actions",
            {actions.into_iter().map(|action| {
                let id = action.id.clone();
                let label = present::tool_label(&id);
                let on = selected.as_deref() == Some(id.as_str());
                let id_click = id.clone();
                rsx! {
                    button {
                        key: "{id}",
                        class: "ob-btn",
                        aria_pressed: pressed(on),
                        onclick: move |_| arm(session, &id_click),
                        "{label}"
                    }
                }
            })}
        }
    }
}

fn option_form(session: Session, snap: &Workbench) -> Element {
    if snap.form.is_empty() {
        return rsx! {};
    }
    let fields = snap.form.clone();
    let values = snap.form_values.clone();
    let tool = snap.selected_tool.clone();
    rsx! {
        {fields.into_iter().map(|field| {
            let name = field.name.clone();
            let label = present::option_label_for(tool.as_deref(), &name);
            let current = values.get(&field.name).cloned().unwrap_or_default();
            let control = field_control(session, &field, current);
            rsx! {
                div { key: "{name}", class: "ob-field",
                    span { class: "ob-label", "{label}" }
                    {control}
                }
            }
        })}
    }
}

fn field_control(mut session: Session, field: &crate::forms::Field, current: String) -> Element {
    let name = field.name.clone();
    match &field.kind {
        FieldKind::Bool => {
            let checked = matches!(current.as_str(), "true" | "yes" | "1");
            rsx! {
                input {
                    class: "ob-toggle",
                    r#type: "checkbox",
                    checked: checked,
                    aria_label: "{name}",
                    onkeydown: keep_arrows,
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
                div { class: "ob-seg",
                    {choices.into_iter().map(|choice| {
                        let on = choice == selected;
                        let value = choice.clone();
                        let key_name = name.clone();
                        rsx! {
                            button {
                                key: "{value}",
                                aria_pressed: pressed(on),
                                onclick: move |_| {
                                    sfx(Sound::Click);
                                    session.write().form_values.insert(key_name.clone(), value.clone());
                                },
                                "{choice}"
                            }
                        }
                    })}
                }
            }
        }
        FieldKind::Int { min, max } | FieldKind::Float { min, max }
            if min.is_some() && max.is_some() =>
        {
            let min_v = min.unwrap_or(0.0);
            let max_v = max.unwrap_or(100.0);
            let parsed = current.parse::<f64>().unwrap_or(min_v);
            let span = (max_v - min_v).abs();
            let pct = if span < f64::EPSILON {
                0.0
            } else {
                ((parsed - min_v) / span * 100.0).clamp(0.0, 100.0)
            };
            let style = format!("--fill: {pct:.0}%;");
            let min_attr = min_v.to_string();
            let max_attr = max_v.to_string();
            let step = if matches!(field.kind, FieldKind::Int { .. }) {
                "1"
            } else {
                "any"
            };
            let readout = current.clone();
            rsx! {
                div { class: "ob-slider-row",
                    input {
                        class: "ob-slider",
                        r#type: "range",
                        min: "{min_attr}",
                        max: "{max_attr}",
                        step: "{step}",
                        value: "{current}",
                        style: "{style}",
                        aria_label: "{name}",
                        onkeydown: keep_arrows,
                        oninput: move |evt| {
                            session.write().form_values.insert(name.clone(), evt.value());
                        },
                    }
                    span { class: "ob-num", "{readout}" }
                }
            }
        }
        FieldKind::Int { .. }
        | FieldKind::Float { .. }
        | FieldKind::String
        | FieldKind::List { .. } => {
            let value = current.clone();
            rsx! {
                input {
                    class: "ob-btn",
                    r#type: "text",
                    aria_label: "{name}",
                    value: "{value}",
                    onkeydown: keep_arrows,
                    oninput: move |evt| {
                        session.write().form_values.insert(name.clone(), evt.value());
                    },
                }
            }
        }
    }
}

fn cli_drawer(open: bool, mut cli_open: Signal<bool>, cli: &str, yaml: &str) -> Element {
    let cli_text = cli.to_string();
    let yaml_text = yaml.to_string();
    let cli_copy = cli_text.clone();
    let yaml_copy = yaml_text.clone();
    rsx! {
        details {
            class: "ob-cli",
            open: open,
            summary {
                onclick: move |evt| {
                    evt.prevent_default();
                    let next = !*cli_open.read();
                    cli_open.set(next);
                },
                "</> CLI"
            }
            pre { "{cli_text}" }
            pre { "{yaml_text}" }
            div { class: "ob-actions",
                button {
                    class: "ob-btn ob-btn--ghost",
                    onclick: move |_| copy_text(&cli_copy),
                    "Copy CLI"
                }
                button {
                    class: "ob-btn ob-btn--ghost",
                    onclick: move |_| copy_text(&yaml_copy),
                    "Copy YAML"
                }
            }
        }
    }
}

fn batch_view(
    session: Session,
    cancel: CancelSlot,
    batch_paths: Signal<Vec<PathBuf>>,
    batch_dir: Signal<String>,
    snap: &Workbench,
) -> Element {
    let dir = batch_dir.read().clone();
    let count = batch_paths.read().len();
    let files = if count == 1 { "file" } else { "files" };
    let about = match count {
        0 => "Choose files to run the steps picked in Studio on each of them.".to_string(),
        _ if dir.is_empty() => format!("{count} {files}"),
        _ => format!("{count} {files} · output {dir}"),
    };
    rsx! {
        section { class: "ob-batch",
            h2 { class: "ob-h3", "Batch" }
            p { class: "ob-meta", "{about}" }
            div { class: "ob-actions",
                button {
                    class: if count == 0 { "ob-btn ob-btn--primary" } else { "ob-btn" },
                    onclick: move |_| pick_batch(batch_paths, batch_dir),
                    "Choose files…"
                }
                if NATIVE {
                    button {
                        class: "ob-btn",
                        onclick: move |_| pick_batch_dir(batch_dir),
                        "Output folder…"
                    }
                }
                button {
                    class: "ob-btn ob-btn--primary",
                    disabled: snap.running || count == 0,
                    onclick: move |_| start_batch(session, cancel, batch_paths, batch_dir),
                    "Run batch"
                }
                if NATIVE && !dir.is_empty() {
                    button {
                        class: "ob-btn",
                        onclick: move |_| reveal_dir(&batch_dir.read()),
                        "Open output folder"
                    }
                }
            }
            div { class: "ob-queue",
                {snap.batch.iter().map(|row| {
                    let pct = present::progress_percent(row.done, row.total);
                    let bar = format!("--value: {pct}%;");
                    let name = row.name.clone();
                    let status = batch_label(row.status);
                    let class = match row.status {
                        BatchStatus::Ok => "ob-status ob-status--clean",
                        BatchStatus::Failed => "ob-status ob-status--danger",
                        BatchStatus::Running => "ob-status ob-status--warn",
                        BatchStatus::Pending => "ob-meta",
                    };
                    let bar_class = if row.status == BatchStatus::Running {
                        "ob-progress ob-progress--active"
                    } else {
                        "ob-progress"
                    };
                    let detail = row.error.clone().unwrap_or_else(|| row.outputs.join(", "));
                    rsx! {
                        div { key: "{row.path}", class: "ob-row",
                            span { class: "ob-badge fmt-docs", "FILE" }
                            span { class: "name", "{name}" }
                            span { class: "ob-num ob-meta", "{row.done}/{row.total}" }
                            div { class: "{bar_class}", span { style: "{bar}" } }
                            span { class: "{class}", "{status}" }
                            if !detail.is_empty() {
                                span { class: "ob-meta", "{detail}" }
                            }
                        }
                    }
                })}
            }
        }
    }
}

fn watch_view(
    session: Session,
    watch: WatchSig,
    engine: &'static Engine,
    _snap: &Workbench,
) -> Element {
    let active = watch.read().active;
    let dir = watch.read().dir.clone();
    let out = watch.read().output_dir.clone();
    let log = watch.read().log.clone();
    rsx! {
        section { class: "ob-watch",
            h2 { class: "ob-h3", "Watch folder" }
            div { class: "ob-actions",
                if active {
                    span { class: "ob-pulse", aria_label: "Watching" }
                }
                button {
                    class: "ob-btn",
                    onclick: move |_| pick_watch_dir(watch, true),
                    if dir.is_empty() { "Watch folder…" } else { "{dir}" }
                }
                button {
                    class: "ob-btn",
                    onclick: move |_| pick_watch_dir(watch, false),
                    if out.is_empty() { "Output folder…" } else { "{out}" }
                }
                button {
                    class: "ob-btn ob-btn--primary",
                    onclick: move |_| toggle_watch(session, watch, engine),
                    if active { "Stop" } else { "Start watching" }
                }
            }
            div { class: "ob-queue",
                {log.into_iter().enumerate().map(|(index, row)| {
                    let name = row.name.clone();
                    let status = batch_label(row.status);
                    rsx! {
                        div { key: "{index}-{name}", class: "ob-row",
                            span { class: "name", "{name}" }
                            span { "{status}" }
                        }
                    }
                })}
            }
        }
    }
}

fn choose_button(session: Session, replace: bool) -> Element {
    rsx! {
        if NATIVE {
            button {
                class: "ob-btn ob-btn--primary ob-btn--lg",
                onclick: move |_| pick_native(session, replace),
                "Choose Files…"
            }
        } else {
            label { class: "ob-btn ob-btn--primary ob-btn--lg",
                "Choose Files…"
                input {
                    class: "ob-file-input",
                    r#type: "file",
                    multiple: true,
                    aria_label: "Choose files",
                    onkeydown: keep_arrows,
                    onchange: move |evt| {
                        let files = evt.files();
                        if !files.is_empty() {
                            sfx(Sound::Drop);
                        }
                        ingest_files(session, files, replace);
                    },
                }
            }
        }
    }
}

fn available_tabs(groups: &crate::model::ActionGroups) -> Vec<Tab> {
    let mut tabs = Vec::new();
    if !groups.targets.is_empty() || !groups.convert.is_empty() {
        tabs.push(Tab::Convert);
    }
    if !groups.edit.is_empty() || !groups.extract.is_empty() {
        tabs.push(Tab::Edit);
    }
    if !groups.organize.is_empty() {
        tabs.push(Tab::Organize);
    }
    if !groups.secure.is_empty() {
        tabs.push(Tab::Protect);
    }
    if tabs.is_empty() {
        tabs.push(Tab::Convert);
    }
    tabs
}

/// Arrow keys in a text field, slider or toggle move the caret or value, not the page.
///
/// Every `input` in this view sets `onkeydown: keep_arrows` (a test checks it),
/// so a key the field owns never reaches [`on_shortcut`] on the root.
fn keep_arrows(evt: KeyboardEvent) {
    if model::field_owns_key(&evt.key().to_string()) {
        evt.stop_propagation();
    }
}

fn on_shortcut(mut session: Session, cancel: CancelSlot, evt: KeyboardEvent) {
    let key = evt.key().to_string();
    let mods = evt.modifiers();
    let command = mods.meta() || mods.ctrl();
    // Fields stop the keys they own (see `keep_arrows`), so a key that reaches
    // the root did not come from inside a field.
    let in_field = false;
    let Some(shortcut) = model::shortcut_for(&key, command, in_field, &session.read()) else {
        return;
    };
    evt.prevent_default();
    match shortcut {
        model::Shortcut::PrevPage => {
            session.write().step_page(-1);
        }
        model::Shortcut::NextPage => {
            session.write().step_page(1);
        }
        model::Shortcut::Export => start_export(session, cancel),
        model::Shortcut::Cancel => {
            sfx(Sound::Error);
            cancel.read().cancel();
        }
    }
}

/// Play `cue` when sound is on. Never fails: the snippet swallows every error.
fn sfx(cue: Sound) {
    if let Some(js) = sound::sound_js(cue, SOUND_ON.load(Ordering::Relaxed)) {
        let _ = dioxus::document::eval(&js);
    }
}

fn pressed(on: bool) -> &'static str {
    if on { "true" } else { "false" }
}

fn export_label(snap: &Workbench) -> String {
    if snap.pipeline.steps.is_empty()
        && let Some(id) = snap.selected_tool.as_deref()
    {
        return format!("{}…", present::tool_label(id));
    }
    if let Some(fmt) = snap.pipeline.output.as_deref() {
        return format!("Export {}…", fmt.to_uppercase());
    }
    if let Some(id) = snap.selected_tool.as_deref() {
        return format!("{}…", present::tool_label(id));
    }
    "Export…".to_string()
}

fn visible_steps(engine: &Engine, snap: &Workbench) -> Vec<String> {
    match snap.armed_pipeline(engine.registry()) {
        Ok(pipeline) => {
            if pipeline.steps.is_empty() {
                if let Some(fmt) = pipeline.output.as_deref() {
                    return vec![format!("Convert to {}", fmt.to_uppercase())];
                }
                return Vec::new();
            }
            pipeline
                .steps
                .iter()
                .map(|step| present::tool_label(&step.tool))
                .collect()
        }
        Err(_) => snap
            .pipeline
            .steps
            .iter()
            .map(|step| present::tool_label(&step.tool))
            .collect(),
    }
}

fn pipeline_text(engine: &Engine, snap: &Workbench) -> (String, String) {
    match snap.armed_pipeline(engine.registry()) {
        Ok(pipeline) => {
            let input = if snap.name.is_empty() {
                "input.bin"
            } else {
                snap.name.as_str()
            };
            let output = crate::cli_gen::output_beside(input, &pipeline);
            let cli = cli_command(input, &output, &pipeline).unwrap_or_else(|err| err.to_string());
            let yaml = recipe_yaml(&pipeline).unwrap_or_else(|err| err.to_string());
            (cli, yaml)
        }
        Err(err) => (err.to_string(), String::new()),
    }
}

fn batch_label(status: BatchStatus) -> &'static str {
    match status {
        BatchStatus::Pending => "Waiting",
        BatchStatus::Running => "Running",
        BatchStatus::Ok => "Done",
        BatchStatus::Failed => "Failed",
    }
}

fn apply_path(mut session: Session, path: &'static str) {
    let Ok(engine) = shared_engine() else {
        return;
    };
    let mut current = session.write();
    if let Err(err) = current.apply_route(engine.registry(), path) {
        current.fail(&err);
    }
}

fn click_path(session: Session, path: &'static str) {
    sfx(Sound::Click);
    apply_path(session, path);
}

fn arm_pdf_export(mut session: Session) {
    let mut current = session.write();
    current.pipeline.steps.clear();
    current.pipeline.output = Some("svg".into());
    current.selected_tool = None;
    current.armed = true;
    current.notice = None;
}

fn arm(mut session: Session, id: &str) {
    let Ok(engine) = shared_engine() else {
        return;
    };
    let mut current = session.write();
    match current.arm_tool(engine.registry(), id) {
        Ok(_) => sfx(Sound::Click),
        Err(err) => current.fail(&err),
    }
}

fn chain(mut session: Session) {
    let Ok(engine) = shared_engine() else {
        return;
    };
    let mut current = session.write();
    if let Err(err) = current.begin_chain(engine.registry()) {
        current.fail(&err);
    }
}

fn focus_at(mut session: Session, engine: &'static Engine, index: usize) {
    {
        let mut current = session.write();
        if let Err(err) = current.focus_file(engine, index) {
            current.fail(&err);
            return;
        }
    }
    on_background(move || refresh_preview(session, None));
}

fn remove_at(mut session: Session, engine: &'static Engine, index: usize) {
    {
        let mut current = session.write();
        match current.remove_file(engine, index) {
            Ok(true) => {}
            Ok(false) => return,
            Err(err) => {
                current.fail(&err);
                return;
            }
        }
    }
    on_background(move || refresh_preview(session, None));
}

fn pick_more(session: Session) {
    if NATIVE {
        pick_native(session, false);
    }
}

fn ingest_files(mut session: Session, files: Vec<dioxus_elements::FileData>, replace: bool) {
    spawn(async move {
        let mut incoming = Vec::new();
        for file in files {
            let name = file.name();
            match file.read_bytes().await {
                Ok(bytes) => incoming.push((name, bytes.to_vec(), None)),
                Err(err) => {
                    let mut current = session.write();
                    current.notice_level = NoticeLevel::Error;
                    current.notice = Some(err.to_string());
                    current.cue(Sound::Error);
                }
            }
        }
        if incoming.is_empty() {
            return;
        }
        on_background(move || install_bytes(session, incoming, replace));
    });
}

fn install_bytes(
    mut session: Session,
    incoming: Vec<(String, Vec<u8>, Option<PathBuf>)>,
    replace: bool,
) {
    let Ok(engine) = shared_engine() else {
        return;
    };
    let mut opened = Vec::new();
    let mut warning = None;
    for (name, bytes, path) in incoming {
        match model::open_one(engine, &name, bytes, path) {
            Ok(file) => opened.push(file),
            Err(err) => warning = Some(err.to_string()),
        }
    }
    {
        let mut current = session.write();
        if opened.is_empty() {
            current.notice_level = NoticeLevel::Error;
            current.notice = warning.or_else(|| Some("No file could be opened.".to_string()));
            current.cue(Sound::Error);
            return;
        }
        if let Err(err) = current.attach_opened(engine, opened, replace) {
            current.fail(&err);
            return;
        }
        if let Some(warning) = warning {
            current.notice_level = NoticeLevel::Warning;
            current.notice = Some(warning);
        }
    }
    refresh_preview(session, None);
}

fn refresh_preview(mut session: Session, cancel: Option<CancelToken>) {
    let Ok(engine) = shared_engine() else {
        return;
    };
    let preview_input = {
        let current = session.read();
        if current.bytes.is_empty() {
            None
        } else {
            Some((current.name.clone(), current.bytes.clone()))
        }
    };
    let Some((name, bytes)) = preview_input else {
        session.write().preview = None;
        return;
    };
    let token = cancel.unwrap_or_default();
    let result = preview::preview_with(engine, &bytes, Some(&name), &token);
    let mut current = session.write();
    match result {
        Ok(preview) => current.preview = Some(preview),
        Err(err) => {
            current.preview = None;
            if err.code != "E-CANCELLED" {
                current.notice_level = NoticeLevel::Warning;
                current.notice = Some(format!("{}: {}", err.code, err.message));
            }
        }
    }
}

pub(crate) fn start_export(mut session: Session, mut cancel: CancelSlot) {
    let Ok(engine) = shared_engine() else {
        return;
    };
    let (inputs, pipeline, format, before, id, token) = {
        let mut current = session.write();
        #[allow(unused_mut)]
        let mut pipeline = match current.armed_pipeline(engine.registry()) {
            Ok(pipeline) => pipeline,
            Err(err) => {
                current.fail(&err);
                return;
            }
        };
        // ML steps get the model folder; a model that is not installed is
        // offered for download instead of starting a run that would fail.
        #[cfg(not(target_arch = "wasm32"))]
        if let Some(panel) = super::models_view::panel() {
            let (specs, dir) = {
                let state = panel.read();
                let specs: Vec<_> = state.rows.iter().map(|r| r.spec.clone()).collect();
                (specs, state.dir.clone())
            };
            if let Some(missing) =
                crate::models::prepare_run(engine.registry(), &mut pipeline, &specs, dir.as_deref())
            {
                let task = crate::models::task_for(engine.registry(), &pipeline);
                current.offer_model(&missing, task, true);
                return;
            }
        }
        current.model_offer = None;
        let inputs = current.conversion_inputs(engine.registry(), &pipeline);
        if inputs.is_empty() {
            current.notice_level = NoticeLevel::Error;
            current.notice = Some("E-UI-INPUT: open a file first".to_string());
            current.cue(Sound::Error);
            return;
        }
        let before = inputs.iter().fold(0u64, |sum, (bytes, _)| {
            sum.saturating_add(bytes.len() as u64)
        });
        let format = pipeline.output.clone();
        cancel.read().cancel();
        let token = CancelToken::new();
        cancel.set(token.clone());
        current.run_id = current.run_id.saturating_add(1);
        let id = current.run_id;
        current.running = true;
        current.progress_done = 0;
        current.progress_total = 1;
        current.progress_unit = "file".to_string();
        current.notice = None;
        (inputs, pipeline, format, before, id, token)
    };
    on_background(move || {
        let Ok(engine) = shared_engine() else {
            return;
        };
        let result = model::run_memory_live(
            engine,
            &inputs,
            &pipeline,
            format.as_deref(),
            &token,
            move |done, total, unit: &str| {
                let mut session = session;
                let mut current = session.write();
                if current.run_id == id {
                    current.progress_done = done;
                    current.progress_total = total;
                    current.progress_unit = unit.to_string();
                }
            },
        );
        let mut current = session.write();
        if current.run_id != id {
            return;
        }
        current.running = false;
        match result {
            Ok(run) => {
                current.store_run(run, before);
                current.attach_output_preview(engine);
            }
            Err(err) => fail_or_offer(&mut current, engine, &pipeline, &err),
        }
    });
}

/// A run failed. A missing or broken model becomes a download offer.
fn fail_or_offer(
    current: &mut Workbench,
    engine: &'static Engine,
    pipeline: &oxi::Pipeline,
    err: &oxi::OxiError,
) {
    #[cfg(not(target_arch = "wasm32"))]
    if let Some(model) = crate::models::offer_from_error(err, engine.registry(), pipeline) {
        let task = crate::models::task_for(engine.registry(), pipeline);
        current.offer_model(&model, task, true);
        return;
    }
    let _ = (engine, pipeline);
    current.fail(err);
}

#[cfg(not(target_arch = "wasm32"))]
fn models_screen_or_empty() -> Element {
    match super::models_view::panel() {
        Some(panel) => super::models_view::models_screen(panel),
        None => rsx! {},
    }
}

#[cfg(target_arch = "wasm32")]
fn models_screen_or_empty() -> Element {
    rsx! {}
}

#[cfg(not(target_arch = "wasm32"))]
fn offer_card_or_empty(session: Session, cancel: CancelSlot, offer: &model::ModelOffer) -> Element {
    super::models_view::offer_card(session, cancel, offer)
}

#[cfg(target_arch = "wasm32")]
fn offer_card_or_empty(session: Session, cancel: CancelSlot, offer: &model::ModelOffer) -> Element {
    let _ = (session, cancel, offer);
    rsx! {}
}

fn save_outputs(mut session: Session) {
    let artifacts: Vec<(String, Vec<u8>)> = session
        .read()
        .outputs
        .iter()
        .map(|item| (item.name.clone(), item.bytes.clone()))
        .collect();
    if artifacts.is_empty() {
        return;
    }
    #[cfg(feature = "desktop")]
    {
        if artifacts.len() == 1 {
            let Some(path) = rfd::FileDialog::new()
                .set_title("Save As")
                .set_file_name(&artifacts[0].0)
                .save_file()
            else {
                return;
            };
            match save::write_bytes_atomic(&path, &artifacts[0].1) {
                Ok(()) => {
                    let mut current = session.write();
                    current.saved_paths = vec![path];
                    current.notice_level = NoticeLevel::Success;
                    current.notice = Some("Saved.".to_string());
                    current.cue(Sound::Save);
                }
                Err(err) => session.write().fail(&err),
            }
            return;
        }
        let Some(dir) = rfd::FileDialog::new().set_title("Save files").pick_folder() else {
            return;
        };
        let pairs: Vec<(&str, &[u8])> = artifacts
            .iter()
            .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
            .collect();
        match save::write_named_files(&dir, &pairs) {
            Ok(paths) => {
                let mut current = session.write();
                current.saved_paths = paths;
                current.notice_level = NoticeLevel::Success;
                current.notice = Some("Saved.".to_string());
                current.cue(Sound::Save);
            }
            Err(err) => session.write().fail(&err),
        }
    }
    #[cfg(not(feature = "desktop"))]
    {
        for (name, bytes) in &artifacts {
            download_bytes(name, bytes);
        }
        let mut current = session.write();
        current.notice_level = NoticeLevel::Success;
        current.notice = Some("Download started.".to_string());
        current.cue(Sound::Save);
    }
}

fn reveal_saved(mut session: Session) {
    let Some(path) = session.read().saved_paths.first().cloned() else {
        return;
    };
    #[cfg(not(target_arch = "wasm32"))]
    if let Err(err) = save::reveal_path(&path) {
        session.write().fail(&err);
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = path;
        let _ = session;
    }
}

fn reveal_dir(dir: &str) {
    if dir.is_empty() {
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let path = PathBuf::from(dir);
        let _ = save::reveal_path(&path);
    }
}

#[cfg(feature = "desktop")]
fn pick_native(session: Session, replace: bool) {
    let Some(paths) = rfd::FileDialog::new()
        .set_title("Choose files")
        .pick_files()
    else {
        return;
    };
    if !paths.is_empty() {
        sfx(Sound::Drop);
    }
    on_background(move || open_paths(session, paths, replace));
}

#[cfg(not(feature = "desktop"))]
fn pick_native(session: Session, replace: bool) {
    let _ = (session, replace);
}

fn open_paths(mut session: Session, paths: Vec<PathBuf>, replace: bool) {
    #[cfg(target_arch = "wasm32")]
    {
        let _ = (session, paths, replace);
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let mut incoming = Vec::new();
        for path in paths {
            match std::fs::read(&path) {
                Ok(bytes) => {
                    let name = path
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_else(|| path.display().to_string());
                    incoming.push((name, bytes, Some(path)));
                }
                Err(err) => {
                    let mut current = session.write();
                    current.notice_level = NoticeLevel::Error;
                    current.notice = Some(err.to_string());
                }
            }
        }
        if !incoming.is_empty() {
            install_bytes(session, incoming, replace);
        }
    }
}

fn pick_batch(mut batch_paths: Signal<Vec<PathBuf>>, mut batch_dir: Signal<String>) {
    #[cfg(feature = "desktop")]
    {
        let Some(paths) = rfd::FileDialog::new().set_title("Batch files").pick_files() else {
            return;
        };
        if batch_dir.read().is_empty()
            && let Some(first) = paths.first()
        {
            batch_dir.set(present::default_batch_dir(first).display().to_string());
        }
        batch_paths.set(paths);
    }
    #[cfg(not(feature = "desktop"))]
    {
        let _ = (batch_paths, batch_dir);
    }
}

fn pick_batch_dir(mut batch_dir: Signal<String>) {
    #[cfg(feature = "desktop")]
    {
        let Some(dir) = rfd::FileDialog::new()
            .set_title("Output folder")
            .pick_folder()
        else {
            return;
        };
        batch_dir.set(dir.display().to_string());
    }
    #[cfg(not(feature = "desktop"))]
    {
        let _ = batch_dir;
    }
}

fn start_batch(
    mut session: Session,
    mut cancel: CancelSlot,
    batch_paths: Signal<Vec<PathBuf>>,
    batch_dir: Signal<String>,
) {
    let Ok(engine) = shared_engine() else {
        return;
    };
    let paths = batch_paths.read().clone();
    if paths.is_empty() {
        let mut current = session.write();
        current.notice_level = NoticeLevel::Error;
        current.notice = Some("E-UI-BATCH: choose files first".to_string());
        current.cue(Sound::Error);
        return;
    }
    let dir = if batch_dir.read().is_empty() {
        present::default_batch_dir(&paths[0])
    } else {
        PathBuf::from(batch_dir.read().as_str())
    };
    let compiled = session.read().armed_pipeline(engine.registry());
    let pipeline = match compiled {
        Ok(pipeline) => pipeline,
        Err(err) => {
            session.write().fail(&err);
            return;
        }
    };
    {
        let mut current = session.write();
        current.batch = paths
            .iter()
            .map(|path| model::BatchFile {
                path: path.display().to_string(),
                name: path
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| path.display().to_string()),
                status: BatchStatus::Pending,
                done: 0,
                total: 0,
                unit: String::new(),
                warnings: Vec::new(),
                error: None,
                outputs: Vec::new(),
            })
            .collect();
        current.batch_dir = dir.display().to_string();
        current.running = true;
        current.notice = None;
        cancel.read().cancel();
        let token = CancelToken::new();
        cancel.set(token.clone());
    }
    let token = cancel.read().clone();
    on_background(move || {
        let Ok(engine) = shared_engine() else {
            return;
        };
        let result = model::run_batch_live(
            engine,
            &paths,
            &pipeline,
            &dir,
            &token,
            move |index, row: &model::BatchFile| {
                let mut session = session;
                let mut current = session.write();
                if let Some(slot) = current.batch.get_mut(index) {
                    *slot = row.clone();
                }
            },
        );
        let mut current = session.write();
        current.running = false;
        match result {
            Ok(rows) => {
                current.batch = rows;
                current.saved_paths = vec![dir];
                current.notice_level = NoticeLevel::Success;
                current.notice = Some("Batch finished.".to_string());
                current.cue(Sound::Success);
            }
            Err(err) => current.fail(&err),
        }
    });
}

fn pick_watch_dir(mut watch: WatchSig, incoming: bool) {
    #[cfg(feature = "desktop")]
    {
        let title = if incoming {
            "Watch folder"
        } else {
            "Output folder"
        };
        let Some(dir) = rfd::FileDialog::new().set_title(title).pick_folder() else {
            return;
        };
        let mut current = watch.write();
        if incoming {
            current.dir = dir.display().to_string();
        } else {
            current.output_dir = dir.display().to_string();
        }
        current.active = false;
        current.folder_clear();
    }
    #[cfg(not(feature = "desktop"))]
    {
        let _ = (watch, incoming);
    }
}

fn toggle_watch(mut session: Session, mut watch: WatchSig, engine: &'static Engine) {
    if watch.read().active {
        watch.write().stop();
        return;
    }
    let compiled = session.read().armed_pipeline(engine.registry());
    let pipeline = match compiled {
        Ok(pipeline) => pipeline,
        Err(err) => {
            session.write().fail(&err);
            return;
        }
    };
    if let Err(err) = watch.write().start(pipeline) {
        session.write().fail(&err);
        return;
    }
    spawn_watch(session, watch);
}

fn spawn_watch(mut session: Session, mut watch: WatchSig) {
    {
        let mut current = watch.write();
        if current.thread_live {
            return;
        }
        current.thread_live = true;
    }
    on_background(move || {
        loop {
            if !watch.read().active {
                watch.write().thread_live = false;
                break;
            }
            let Ok(engine) = shared_engine() else {
                break;
            };
            let pipeline = session.read().armed_pipeline(engine.registry()).ok();
            let mut slot = watch.write().take_folder();
            let polled = if let Some(folder) = slot.as_mut() {
                if let Some(pipeline) = pipeline {
                    folder.set_pipeline(pipeline);
                }
                Some(folder.poll(engine))
            } else {
                None
            };
            match polled {
                Some(Ok(rows)) => {
                    let mut current = watch.write();
                    for row in rows.iter().rev() {
                        current.log.insert(0, row.clone());
                    }
                    current.log.truncate(40);
                    current.put_folder(slot);
                }
                Some(Err(err)) => {
                    session.write().fail(&err);
                    watch.write().put_folder(slot);
                }
                None => {}
            }
            #[cfg(not(target_arch = "wasm32"))]
            for _ in 0..10 {
                if !watch.read().active {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(200));
            }
        }
    });
}

fn on_background(work: impl FnOnce() + Send + 'static) {
    #[cfg(not(target_arch = "wasm32"))]
    {
        std::thread::spawn(work);
    }
    #[cfg(target_arch = "wasm32")]
    {
        spawn(async move {
            work();
        });
    }
}

fn copy_text(text: &str) {
    let escaped = js_string(text);
    dioxus::document::eval(&format!(
        "try{{navigator.clipboard.writeText(\"{escaped}\").catch(function(){{}});}}catch(e){{}}"
    ));
    sfx(Sound::Save);
}

#[cfg(not(feature = "desktop"))]
fn download_bytes(name: &str, bytes: &[u8]) {
    let b64 = preview::base64_encode(bytes);
    let name = js_string(name);
    dioxus::document::eval(&format!(
        r#"{{
            const bin = atob("{b64}");
            const arr = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
            const blob = new Blob([arr]);
            const a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = "{name}";
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(a.href);
        }}"#
    ));
}

fn js_string(value: &str) -> String {
    let mut out = String::new();
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '<' => out.push_str("\\u003c"),
            _ => out.push(ch),
        }
    }
    out
}
