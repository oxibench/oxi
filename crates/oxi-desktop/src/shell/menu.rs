//! The macOS menu bar.
//!
//! WebKit gives the page every shortcut first and the menu only what the page left alone, so an editor's
//! own shortcuts win.

use muda::accelerator::{Accelerator, CMD_OR_CTRL, Code, Modifiers};
use muda::{AboutMetadata, Menu, MenuEvent, MenuItem, PredefinedMenuItem as Native, Submenu};

/// Builds the menu bar. `chosen` gets the id of every item that is not the system's own.
pub fn install(chosen: &(impl Fn(String) + Send + Sync + Clone + 'static)) -> muda::Result<Menu> {
    let item = |id: &str, text: &str, key: Option<(bool, Code)>| {
        let key = key.map(|(shift, code)| {
            let mods = if shift {
                CMD_OR_CTRL | Modifiers::SHIFT
            } else {
                CMD_OR_CTRL
            };
            Accelerator::new(Some(mods), code)
        });
        MenuItem::with_id(id, text, true, key)
    };
    let line = Native::separator;
    let about = AboutMetadata {
        name: Some("Oxibench".into()),
        version: Some(env!("CARGO_PKG_VERSION").into()),
        ..AboutMetadata::default()
    };
    let app = Submenu::with_items(
        "Oxibench",
        true,
        &[
            &Native::about(Some("About Oxibench"), Some(about)),
            &line(),
            &Native::services(None),
            &line(),
            &Native::hide(Some("Hide Oxibench")),
            &Native::hide_others(None),
            &Native::show_all(None),
            &line(),
            // Not the system's own: that one ends the app without asking about unsaved work.
            &item("quit", "Quit Oxibench", Some((false, Code::KeyQ))),
        ],
    )?;
    let file = Submenu::with_items(
        "File",
        true,
        &[
            &item("new", "New", Some((false, Code::KeyN))),
            &item("open", "Open…", Some((false, Code::KeyO))),
            &line(),
            &item("save", "Save", Some((false, Code::KeyS))),
            &item("save-as", "Save As…", Some((true, Code::KeyS))),
            &item("export", "Export…", None),
            &line(),
            &Native::close_window(Some("Close Window")),
        ],
    )?;
    let edit = Submenu::with_items(
        "Edit",
        true,
        &[
            &item("undo", "Undo", Some((false, Code::KeyZ))),
            &item("redo", "Redo", Some((true, Code::KeyZ))),
            &line(),
            &Native::cut(None),
            &Native::copy(None),
            &Native::paste(None),
            &item("select-all", "Select All", Some((false, Code::KeyA))),
            &line(),
            &item("find", "Find…", Some((false, Code::KeyF))),
        ],
    )?;
    let view = Submenu::with_items(
        "View",
        true,
        &[
            &item("studio", "Studio", Some((false, Code::Digit1))),
            &item("batch", "Batch", Some((false, Code::Digit2))),
            &item("watch", "Watch", Some((false, Code::Digit3))),
            &item("models", "Models", Some((false, Code::Digit4))),
            &item("tools", "All Tools", Some((false, Code::Digit5))),
            &line(),
            &item("dev", "Developer Panel", Some((false, Code::KeyJ))),
            &item("theme", "Switch Light and Dark", None),
            &line(),
            &item("zoom-reset", "Actual Size", Some((false, Code::Digit0))),
            &item("zoom-in", "Zoom In", Some((false, Code::Equal))),
            &item("zoom-out", "Zoom Out", Some((false, Code::Minus))),
            &line(),
            &Native::fullscreen(Some("Enter Full Screen")),
        ],
    )?;
    let window = Submenu::with_items(
        "Window",
        true,
        &[
            &Native::minimize(None),
            &Native::maximize(Some("Zoom")),
            &line(),
            &Native::bring_all_to_front(None),
        ],
    )?;
    let help = Submenu::with_items(
        "Help",
        true,
        &[
            &item(
                "shortcuts",
                "Keyboard Shortcuts",
                Some((false, Code::Slash)),
            ),
            &item("website", "Oxibench on GitHub", None),
        ],
    )?;
    let menu = Menu::with_items(&[&app, &file, &edit, &view, &window, &help])?;
    menu.init_for_nsapp();
    window.set_as_windows_menu_for_nsapp();
    help.set_as_help_menu_for_nsapp();
    let chosen = chosen.clone();
    MenuEvent::set_event_handler(Some(move |e: MenuEvent| chosen(e.id.0)));
    Ok(menu)
}
