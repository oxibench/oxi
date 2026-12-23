//! The native window around the site.

use std::cell::OnceCell;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::rc::Rc;
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tao::dpi::{LogicalPosition, LogicalSize};
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::window::{Theme, Window, WindowBuilder};
use wry::http::{Request, Response};
use wry::{
    DragDropEvent, NewWindowResponse, RequestAsyncResponder, WebContext, WebView, WebViewBuilder,
};

use super::instance;
use super::{Answer, App, Call, Front, Light, Pick, Site, WindowOp, is_web_link};

/// Where the page lives. Windows has no custom schemes; wry maps ours to this address.
const ORIGIN: &str = if cfg!(windows) {
    "https://oxi.app/"
} else {
    "oxi://app/"
};

/// The window shows after this long even when the page has not painted.
const SHOW_AFTER: Duration = Duration::from_secs(3);
/// Smallest window the site is laid out for.
const MIN_SIZE: (f64, f64) = (760.0, 520.0);

/// What to run.
pub struct Start {
    /// The site to show.
    pub site: Site,
    /// The data folder.
    pub data: PathBuf,
    /// `data` is not the usual one, so the browser storage is separate too.
    pub own_data: bool,
    /// Files to open.
    pub open: Vec<PathBuf>,
    /// Answers dialogs from a folder.
    #[cfg(debug_assertions)]
    pub files: Option<PathBuf>,
    /// Script to run in the page instead of showing the app.
    #[cfg(debug_assertions)]
    pub self_test: Option<PathBuf>,
}

enum Msg {
    Emit(Value),
    Window(WindowOp),
    /// Answers go out on the window's thread: WebKit may cancel a request there at any time.
    Answer(RequestAsyncResponder, Answer),
    Browse(String),
    Open(Vec<PathBuf>),
    #[cfg(target_os = "macos")]
    Menu(String),
    #[cfg(target_os = "macos")]
    Reload,
    #[cfg(debug_assertions)]
    Tested(String),
}

struct WindowFront {
    proxy: EventLoopProxy<Msg>,
    #[cfg(debug_assertions)]
    scripted: Option<super::serve::Scripted>,
}

impl Front for WindowFront {
    fn emit(&self, event: Value) {
        let _ = self.proxy.send_event(Msg::Emit(event));
    }

    fn pick(&self, ask: &Pick) -> Vec<PathBuf> {
        #[cfg(debug_assertions)]
        if let Some(s) = &self.scripted {
            return s.pick(ask);
        }
        let mut dialog = rfd::FileDialog::new();
        if !ask.extensions.is_empty() {
            dialog = dialog.add_filter("Files", &ask.extensions);
        }
        match (ask.folder, ask.multiple) {
            (true, true) => dialog.pick_folders().unwrap_or_default(),
            (true, false) => dialog.pick_folder().into_iter().collect(),
            (false, true) => dialog.pick_files().unwrap_or_default(),
            (false, false) => dialog.pick_file().into_iter().collect(),
        }
    }

    fn save_as(&self, name: &str, folder: Option<&Path>) -> Option<PathBuf> {
        #[cfg(debug_assertions)]
        if let Some(s) = &self.scripted {
            return s.save_as(name);
        }
        let mut dialog = rfd::FileDialog::new().set_file_name(name);
        if let Some(folder) = folder {
            dialog = dialog.set_directory(folder);
        }
        if let Some(ext) = Path::new(name).extension().and_then(|e| e.to_str()) {
            dialog = dialog.add_filter(ext.to_uppercase(), &[ext]);
        }
        dialog.save_file()
    }

    fn window(&self, op: WindowOp) {
        let _ = self.proxy.send_event(Msg::Window(op));
    }

    fn browse(&self, url: &str) {
        #[cfg(debug_assertions)]
        if self.scripted.is_some() {
            return eprintln!("open in browser: {url}");
        }
        browse(url);
    }

    fn reveal(&self, path: &Path) {
        #[cfg(debug_assertions)]
        if self.scripted.is_some() {
            return eprintln!("reveal: {}", path.display());
        }
        if cfg!(target_os = "macos") {
            spawn(Command::new("/usr/bin/open").arg("-R").arg(path));
        } else if cfg!(windows) {
            spawn(Command::new("explorer").arg("/select,").arg(path));
        } else {
            spawn(Command::new("xdg-open").arg(path.parent().unwrap_or(path)));
        }
    }
}

/// Opens an address that passed `is_web_link`.
fn browse(url: &str) {
    if cfg!(target_os = "macos") {
        spawn(Command::new("/usr/bin/open").arg(url));
    } else if cfg!(windows) {
        spawn(Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]));
    } else {
        spawn(Command::new("xdg-open").arg(url));
    }
}

fn spawn(command: &mut Command) {
    match command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        // Collect the child so it does not stay as a zombie.
        Ok(mut child) => drop(std::thread::spawn(move || child.wait())),
        Err(e) => eprintln!("cannot start a helper: {e}"),
    }
}

/// Requests go to a few fixed workers for files and to their own thread for commands, which may block.
struct Workers {
    files: mpsc::Sender<Box<dyn FnOnce() + Send>>,
}

impl Workers {
    fn new() -> Self {
        let (files, jobs) = mpsc::channel::<Box<dyn FnOnce() + Send>>();
        let jobs = Arc::new(std::sync::Mutex::new(jobs));
        for _ in 0..4 {
            let jobs = jobs.clone();
            std::thread::spawn(move || {
                loop {
                    let next = jobs.lock().ok().and_then(|j| j.recv().ok());
                    let Some(job) = next else { return };
                    job();
                }
            });
        }
        Self { files }
    }

    fn run(&self, call: &Call, job: Box<dyn FnOnce() + Send>) {
        if call.method == "POST" {
            std::thread::spawn(job);
        } else {
            let _ = self.files.send(job);
        }
    }
}

fn to_call(request: Request<Vec<u8>>) -> Call {
    let (head, body) = request.into_parts();
    let header = |name: &str| Some(head.headers.get(name)?.to_str().ok()?.to_string());
    Call {
        method: head.method.to_string(),
        path: head.uri.path().to_string(),
        args: header("x-oxi-args"),
        range: header("range"),
        length: header("x-oxi-length"),
        body,
    }
}

fn to_response(answer: Answer) -> Response<Vec<u8>> {
    let mut out = Response::builder().status(answer.status);
    for (name, value) in &answer.headers {
        out = out.header(name, value);
    }
    out.body(answer.body).unwrap_or_default()
}

fn theme(light: Light) -> Theme {
    match light {
        Light::Light => Theme::Light,
        Light::Dark => Theme::Dark,
    }
}

/// Size and place of the window, in points.
fn save_place(window: &Window, file: &Path) {
    let scale = window.scale_factor();
    let size = window.inner_size().to_logical::<f64>(scale);
    let Ok(at) = window.outer_position() else {
        return;
    };
    let at = at.to_logical::<f64>(scale);
    let place = json!({
        "x": at.x, "y": at.y, "w": size.width, "h": size.height,
        "maximized": window.is_maximized(),
    });
    let options = oxi::io::WriteOptions {
        overwrite: true,
        ..oxi::io::WriteOptions::default()
    };
    if let Err(e) = oxi::io::write_atomic(file, place.to_string().as_bytes(), &options) {
        eprintln!("cannot save the window's place: {}", e.message);
    }
}

/// The saved size, and the saved position when some of the title bar would be on a screen.
/// `screens` are `(x, y, width, height)`.
fn restore(place: Option<&Value>, screens: &[(f64, f64, f64, f64)]) -> Place {
    let num = |k: &str| {
        place
            .and_then(|p| p.get(k))
            .and_then(Value::as_f64)
            .filter(|n| n.abs() < 1e5)
    };
    let size = (
        num("w").unwrap_or(1280.0).max(MIN_SIZE.0),
        num("h").unwrap_or(860.0).max(MIN_SIZE.1),
    );
    let at = num("x").zip(num("y")).filter(|(x, y)| {
        screens.iter().any(|(sx, sy, sw, sh)| {
            x + size.0 > sx + 100.0 && *x < sx + sw - 100.0 && *y >= *sy && *y < sy + sh - 60.0
        })
    });
    Place {
        size,
        at,
        maximized: place.and_then(|p| p.get("maximized")) == Some(&Value::Bool(true)),
    }
}

#[derive(Debug, PartialEq)]
struct Place {
    size: (f64, f64),
    at: Option<(f64, f64)>,
    maximized: bool,
}

/// A stable id for the browser storage of a data folder that is not the usual one.
#[cfg(target_os = "macos")]
fn storage_id(data: &Path) -> [u8; 16] {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut id = [0u8; 16];
    for (i, half) in id.as_chunks_mut::<8>().0.iter_mut().enumerate() {
        let mut h = DefaultHasher::new();
        (i, data).hash(&mut h);
        *half = h.finish().to_le_bytes();
    }
    id
}

/// Opens the window and stays until it closes.
#[allow(clippy::too_many_lines)]
pub fn run(start: Start) -> Result<(), String> {
    let began = Instant::now();
    let data = start.data;
    let Some(first) = instance::claim(&data, &start.open).map_err(|e| e.to_string())? else {
        return Ok(());
    };
    // One path for one folder, whatever way it was written.
    let data = data.canonicalize().map_err(|e| e.to_string())?;

    let mut events = EventLoopBuilder::<Msg>::with_user_event();
    #[cfg_attr(not(all(debug_assertions, target_os = "macos")), allow(unused_mut))]
    let mut event_loop = events.build();
    #[cfg(debug_assertions)]
    let script = match &start.self_test {
        Some(file) => Some(std::fs::read_to_string(file).map_err(|e| e.to_string())?),
        None => None,
    };
    #[cfg(debug_assertions)]
    let testing = script.is_some();
    #[cfg(not(debug_assertions))]
    let testing = false;
    #[cfg(all(debug_assertions, target_os = "macos"))]
    if testing {
        // Never takes the focus, has no Dock icon and no menu bar.
        use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS};
        event_loop.set_activation_policy(ActivationPolicy::Prohibited);
        event_loop.set_activate_ignoring_other_apps(false);
    }

    let proxy = event_loop.create_proxy();
    let front = WindowFront {
        proxy: proxy.clone(),
        #[cfg(debug_assertions)]
        scripted: (testing || start.files.is_some())
            .then_some(super::serve::Scripted { files: start.files }),
    };
    let app = App::new(start.site, data.clone(), Box::new(front)).map_err(|e| e.message)?;
    {
        let proxy = proxy.clone();
        first.listen(move |files| drop(proxy.send_event(Msg::Open(files))));
    }
    app.start();
    app.open(start.open);

    let place_file = data.join("window.json");
    let screens: Vec<_> = event_loop
        .available_monitors()
        .map(|m| {
            let scale = m.scale_factor();
            let (at, size) = (
                m.position().to_logical::<f64>(scale),
                m.size().to_logical::<f64>(scale),
            );
            (at.x, at.y, size.width, size.height)
        })
        .collect();
    let place = restore(super::read_json(&place_file).as_ref(), &screens);
    let mut builder = WindowBuilder::new()
        .with_title("Oxibench")
        .with_inner_size(LogicalSize::new(place.size.0, place.size.1))
        .with_min_inner_size(LogicalSize::new(MIN_SIZE.0, MIN_SIZE.1))
        .with_maximized(place.maximized && !testing)
        .with_visible(false);
    // The page's header is the title bar; the system's three buttons sit on it.
    #[cfg(target_os = "macos")]
    {
        use tao::platform::macos::WindowBuilderExtMacOS;
        builder = builder
            .with_titlebar_transparent(true)
            .with_title_hidden(true)
            .with_fullsize_content_view(true);
    }
    if let Some((x, y)) = place.at {
        builder = builder.with_position(LogicalPosition::new(x, y));
    }
    if testing {
        builder = builder.with_focused(false).with_always_on_bottom(true);
    }
    let window = builder.build(&event_loop).map_err(|e| e.to_string())?;

    // Filled right after the view is built; the drop handler needs it.
    let view: Rc<OnceCell<WebView>> = Rc::default();
    let mut context = WebContext::new(Some(data.join("browser")));
    let web = web_view(&mut context, &app, &proxy, &view, testing);
    #[cfg(target_os = "macos")]
    let web = {
        use wry::WebViewBuilderExtDarwin;
        // Set on the web view: it covers the window's own view, which would otherwise place the buttons.
        let web = web
            .with_allow_link_preview(false)
            .with_traffic_light_inset(LogicalPosition::new(18.0, 25.5));
        let web = {
            let proxy = proxy.clone();
            web.with_on_web_content_process_terminate_handler(move || {
                let _ = proxy.send_event(Msg::Reload);
            })
        };
        if start.own_data {
            web.with_data_store_identifier(storage_id(&data))
        } else {
            web
        }
    };
    #[cfg(windows)]
    let web = {
        use wry::WebViewBuilderExtWindows;
        web.with_https_scheme(true)
    };
    #[cfg(any(windows, target_os = "macos"))]
    let built = web.build(&window);
    #[cfg(not(any(windows, target_os = "macos")))]
    let built = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        web.build_gtk(window.default_vbox().ok_or("no window")?)
    };
    let _ = view.set(built.map_err(|e| e.to_string())?);
    #[cfg(target_os = "macos")]
    let _menu = super::menu::install(&proxy_menu(&proxy)).map_err(|e| e.to_string())?;

    #[cfg(debug_assertions)]
    let mut script = script;
    let mut dirty = false;
    let mut shown = false;
    #[cfg(target_os = "macos")]
    let mut zoom = 1.0f64;
    let mut stopped = false;
    event_loop.run(move |event, _, flow| {
        let Some(view) = view.get() else { return };
        let mut show = |why: &str| {
            if !shown && !testing {
                shown = true;
                window.set_visible(true);
                window.set_focus();
                eprintln!(
                    "window shown after {} ms ({why})",
                    began.elapsed().as_millis()
                );
            }
        };
        match event {
            Event::NewEvents(StartCause::Init) => {
                *flow =
                    ControlFlow::WaitUntil(began + if testing { TEST_LIMIT } else { SHOW_AFTER });
                if testing {
                    window.set_visible(true);
                }
            }
            Event::NewEvents(StartCause::ResumeTimeReached { .. }) => {
                if testing {
                    eprintln!("the self-test took too long");
                    *flow = ControlFlow::ExitWithCode(1);
                    return;
                }
                show("the page is slow");
                *flow = ControlFlow::Wait;
            }
            Event::UserEvent(msg) => match msg {
                Msg::Emit(event) => send(view, &event),
                Msg::Answer(responder, answer) => responder.respond(to_response(answer)),
                Msg::Browse(url) => browse(&url),
                #[cfg(target_os = "macos")]
                Msg::Reload => {
                    let _ = view.load_url(ORIGIN);
                }
                Msg::Open(files) => {
                    window.set_minimized(false);
                    window.set_focus();
                    app.open(files);
                }
                Msg::Window(op) => match op {
                    WindowOp::Theme(light) => {
                        window.set_theme(light.map(theme));
                        // The first one comes when the page has its colours.
                        show("the page is up");
                    }
                    WindowOp::Dirty(now) => {
                        dirty = now;
                        #[cfg(target_os = "macos")]
                        tao::platform::macos::WindowExtMacOS::set_is_document_edited(&window, now);
                    }
                    WindowOp::Ready => {
                        eprintln!("page ready after {} ms", began.elapsed().as_millis());
                    }
                    // Refused when the button is already up again.
                    WindowOp::Drag => {
                        let _ = window.drag_window();
                    }
                    WindowOp::Zoom => window.set_maximized(!window.is_maximized()),
                    WindowOp::Close => *flow = ControlFlow::Exit,
                },
                #[cfg(target_os = "macos")]
                Msg::Menu(id) => match id.as_str() {
                    "quit" if dirty => send(view, &json!({ "type": "closing" })),
                    "quit" => *flow = ControlFlow::Exit,
                    "website" => browse(env!("CARGO_PKG_REPOSITORY")),
                    "zoom-in" | "zoom-out" | "zoom-reset" => {
                        zoom = match id.as_str() {
                            "zoom-in" => (zoom + 0.1).min(3.0),
                            "zoom-out" => (zoom - 0.1).max(0.5),
                            _ => 1.0,
                        };
                        let _ = view.zoom(zoom);
                    }
                    id => send(view, &json!({ "type": "menu", "id": id })),
                },
                #[cfg(debug_assertions)]
                Msg::Tested(result) => {
                    if result == "loaded" {
                        if let Some(js) = script.take() {
                            let _ = view.evaluate_script(&test_script(&js));
                        }
                        return;
                    }
                    println!("{result}");
                    let ok = result.starts_with("{\"ok\"");
                    *flow = ControlFlow::ExitWithCode(i32::from(!ok));
                }
            },
            Event::Opened { urls } => {
                let files = urls.iter().filter_map(|u| u.to_file_path().ok()).collect();
                app.open(files);
            }
            Event::Reopen { .. } => window.set_focus(),
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if dirty {
                    send(view, &json!({ "type": "closing" }));
                } else {
                    *flow = ControlFlow::Exit;
                }
            }
            Event::LoopDestroyed if !stopped => {
                stopped = true;
                save_place(&window, &place_file);
                app.stop();
            }
            _ => {}
        }
    });
}

/// Longest self-test.
const TEST_LIMIT: Duration = Duration::from_secs(300);

fn send(view: &WebView, event: &Value) {
    if let Err(e) = view.evaluate_script(&format!("window.__oxiEvent&&__oxiEvent({event})")) {
        eprintln!("cannot reach the page: {e}");
    }
}

#[cfg(target_os = "macos")]
fn proxy_menu(proxy: &EventLoopProxy<Msg>) -> impl Fn(String) + Send + Sync + Clone + 'static {
    let proxy = proxy.clone();
    move |id| drop(proxy.send_event(Msg::Menu(id)))
}

fn web_view<'a>(
    context: &'a mut WebContext,
    app: &Arc<App>,
    proxy: &EventLoopProxy<Msg>,
    view: &Rc<OnceCell<WebView>>,
    testing: bool,
) -> WebViewBuilder<'a> {
    let workers = Workers::new();
    let serving = (app.clone(), proxy.clone());
    let links = proxy.clone();
    let windows = proxy.clone();
    let (drop_app, drop_view) = (app.clone(), view.clone());
    let web = WebViewBuilder::new_with_web_context(context)
        .with_asynchronous_custom_protocol("oxi".into(), move |_, request, responder| {
            let (app, proxy) = serving.clone();
            let call = to_call(request);
            let for_post = Call {
                method: call.method.clone(),
                ..Call::default()
            };
            workers.run(
                &for_post,
                Box::new(move || {
                    let answer = app.answer(call, false);
                    let _ = proxy.send_event(Msg::Answer(responder, answer));
                }),
            );
        })
        .with_navigation_handler(move |url| {
            // The app itself, by reload or by link to a section.
            if url.starts_with(ORIGIN) {
                return true;
            }
            if is_web_link(&url) {
                let _ = links.send_event(Msg::Browse(url));
            }
            false
        })
        .with_new_window_req_handler(move |url, _| {
            if is_web_link(&url) {
                let _ = windows.send_event(Msg::Browse(url));
            }
            NewWindowResponse::Deny
        })
        .with_drag_drop_handler(move |event| {
            if let DragDropEvent::Drop { paths, .. } = event
                && let (Some(event), Some(view)) = (drop_app.dropped(paths), drop_view.get())
            {
                send(view, &event);
            }
            // The page still gets its own drop, right after the event above.
            false
        })
        .with_accept_first_mouse(true)
        .with_devtools(cfg!(debug_assertions))
        .with_url(ORIGIN);
    #[cfg(debug_assertions)]
    if testing {
        let proxy = proxy.clone();
        return web
            .with_background_throttling(wry::BackgroundThrottlingPolicy::Disabled)
            .with_focused(false)
            .with_initialization_script(TEST_SETUP)
            .with_ipc_handler(move |m| drop(proxy.send_event(Msg::Tested(m.into_body()))));
    }
    let _ = testing;
    web
}

/// Collects page errors from the first moment on.
#[cfg(debug_assertions)]
const TEST_SETUP: &str = r"window.__errors = [];
// A window behind others gets no animation frames.
window.requestAnimationFrame = f => setTimeout(() => f(performance.now()), 16);
window.cancelAnimationFrame = clearTimeout;
addEventListener('load', () => setTimeout(() => ipc.postMessage('loaded'), 300));
addEventListener('error', e => __errors.push('error: ' + (e.message ? e.message + ' ' + e.filename + ':' + e.lineno : e.target && (e.target.src || e.target.href))), true);
addEventListener('unhandledrejection', e => __errors.push('rejection: ' + (e.reason && e.reason.message || e.reason)));
addEventListener('securitypolicyviolation', e => __errors.push('csp: ' + e.violatedDirective + ' ' + e.blockedURI));
{ const log = console.error; console.error = (...a) => { __errors.push('console: ' + a.join(' ')); log.apply(console, a); }; }";

/// The script is the body of an async function; what it returns is printed as `{"ok": …}`.
#[cfg(debug_assertions)]
fn test_script(js: &str) -> String {
    format!(
        "(async()=>{{let r;try{{r={{ok:(await(async()=>{{{js}\n}})())??null}}}}\
         catch(e){{r={{error:String(e),stack:e&&e.stack,errors:__errors}}}}\
         ipc.postMessage(JSON.stringify(r))}})()"
    )
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    #[test]
    fn a_saved_place_is_used_only_when_it_is_on_a_screen() {
        let screens = [(0.0, 0.0, 1440.0, 900.0), (1440.0, 0.0, 1920.0, 1080.0)];
        let at = |v: Value| restore(Some(&v), &screens);
        let good = at(json!({ "x": 1500, "y": 40, "w": 900, "h": 700, "maximized": true }));
        assert_eq!(good.at, Some((1500.0, 40.0)));
        assert_eq!((good.size, good.maximized), ((900.0, 700.0), true));
        assert_eq!(
            at(json!({ "x": 5000, "y": 40, "w": 900, "h": 700 })).at,
            None
        );
        assert_eq!(
            at(json!({ "x": 10, "y": -500, "w": 900, "h": 700 })).at,
            None
        );
        let odd = at(json!({ "x": "a", "y": 1e300, "w": 1, "h": 1e99 }));
        assert_eq!((odd.at, odd.size), (None, (760.0, 860.0)));
        assert_eq!(restore(None, &[]).size, (1280.0, 860.0));
    }
}
