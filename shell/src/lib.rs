//! The windows of Quartz: tao windows with wry WebViews, owned by a thread of their own.
//!
//! Colibri never blocks on a window. The UI thread runs the native event loop; the two sides talk
//! through queues:
//!
//! - page to Colibri: the page calls `window.ipc.postMessage(text)`, wry hands the text to the UI
//!   thread, which pushes it into an `mpsc` channel. Colibri drains it with `poll()`.
//! - Colibri to page: `send(json)` posts a user event to the event loop (an `EventLoopProxy`, which
//!   may be used from any thread); the UI thread then runs `window.quartz.receive("<json>")`.
//!
//! There are two windows on that one loop: the main window (`poll`, `send`) and, once asked for with
//! `open_capture`, the small always-on-top quick-capture window (`poll_capture`, `send_capture`). Each
//! has its own queue, so Colibri knows which page a message came from. Everything the system does
//! without a page being involved (the tray icon's menu, the global hotkey, the main window being
//! hidden instead of closed, the capture window losing focus) arrives as a JSON text from
//! `poll_native`: `{"event": "hotkey" | "tray.capture" | "tray.open" | "tray.new_note" | "tray.quit" |
//! "tray.click" | "main.hidden" | "capture.blur" | "capture.closed"}`.

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
mod accent;
mod complete;
mod geometry;
mod hotkey;
mod instance;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
mod jumplist;
mod runner;
#[cfg(target_os = "windows")]
mod winint;

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use colibri_runtime as colibri;
use notify::{EventKind, RecursiveMode, Watcher as _};
use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::platform::run_return::EventLoopExtRunReturn;
use tao::window::{Icon, WindowBuilder};
use wry::http::{header::CONTENT_TYPE, Request, Response};
use wry::{WebView, WebViewBuilder};

pub use complete::Completer;
pub use runner::Runner;

#[cfg(target_os = "windows")]
use tao::platform::windows::{EventLoopBuilderExtWindows, WindowBuilderExtWindows, WindowExtWindows};
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
use tao::platform::unix::{EventLoopBuilderExtUnix, WindowBuilderExtUnix};

/// How long `open` waits for the UI thread to report that the window exists.
const OPEN_TIMEOUT: Duration = Duration::from_secs(20);
/// How long a call that needs an answer from the UI thread (the tray, the hotkey) waits for it.
const ASK_TIMEOUT: Duration = Duration::from_secs(5);
/// The size of the quick-capture window, in logical pixels.
const CAPTURE_SIZE: (f64, f64) = (520.0, 220.0);
/// A capture window that loses focus within this long of being shown is not taken for dismissed:
/// windows get and lose focus while they come up.
const BLUR_GRACE: Duration = Duration::from_millis(400);

/// What Colibri can ask the event loop to do.
#[derive(Debug)]
enum UiEvent {
    /// Run this script in the main page.
    Eval(String),
    /// Run this script in the capture page (dropped when that window does not exist yet).
    EvalCapture(String),
    /// Close every window and end the loop.
    Close,
    /// Show the capture window (made on first use), centred on the monitor of the mouse, focused.
    OpenCapture,
    HideCapture,
    /// Bring the main window back (un-minimise, show, focus) / hide it (it stays in the tray).
    ShowMain,
    HideMain,
    /// The theme is dark: the native title bars follow.
    SetDark(bool),
    /// Create the tray icon; answers with why it could not.
    StartTray(Sender<Result<(), String>>),
    /// Register the global hotkey (canonical text, "" to remove it); answers with why it could not.
    SetHotkey(String, Sender<Result<(), String>>),
    /// The tray icon's menu item with this id was chosen.
    TrayMenu(String),
    /// The tray icon was clicked with the left button.
    TrayClick,
    /// The registered hotkey was pressed.
    HotkeyPressed,
}

/// State shared between the VM's thread and the UI thread.
struct Shared {
    /// Cleared by the UI thread when the event loop has ended.
    open: AtomicBool,
    /// Closing the main window hides it while the tray icon exists (the setting "Close to tray").
    close_to_tray: AtomicBool,
    tray: AtomicBool,
    main_visible: AtomicBool,
    capture_visible: AtomicBool,
}

/// The windows. The script holds a reference; the windows live on a thread of their own.
#[colibri::export]
pub struct Window {
    /// Messages from the main page, oldest first.
    inbox: Receiver<String>,
    /// Messages from the capture page.
    capture_inbox: Receiver<String>,
    /// What the system did (see the top of this file).
    native: Receiver<String>,
    proxy: EventLoopProxy<UiEvent>,
    shared: Arc<Shared>,
    /// The open vault's folder (canonical), shared with the protocol handler. `/vault/<path>`
    /// requests are served from it; none while no vault is open.
    vault_root: VaultRoot,
}

/// The folder `/vault/...` URLs are served from, shared between the script's thread and the UI
/// thread's protocol handler.
type VaultRoot = Arc<Mutex<Option<PathBuf>>>;

/// The URL path prefix under which vault files are served (everything else comes from the UI folder).
const VAULT_PREFIX: &str = "/vault/";

/// What the UI thread needs to start, bundled.
struct UiSetup {
    title: String,
    root: PathBuf,
    vault_root: VaultRoot,
    width: f64,
    height: f64,
    inbox: Sender<String>,
    capture_inbox: Sender<String>,
    native: Sender<String>,
    shared: Arc<Shared>,
}

#[colibri::export]
impl Window {
    /// Opens a window of `width` x `height` (logical pixels) that shows `ui_dir/index.html`.
    /// Gives an `err` when the window or the WebView cannot be created.
    pub fn open(title: &str, ui_dir: &str, width: i64, height: i64) -> Result<Window, String> {
        let root = std::fs::canonicalize(ui_dir)
            .map_err(|e| format!("cannot open the UI folder `{ui_dir}`: {e}"))?;
        if !root.is_dir() {
            return Err(format!("`{ui_dir}` is not a folder"));
        }
        let (width, height) = (width.clamp(100, 10_000) as f64, height.clamp(100, 10_000) as f64);
        let title = title.to_string();

        // The taskbar groups windows, and shows the jump list, by this identity; without it a program
        // started by `colibri run` would be filed under the runner.
        #[cfg(target_os = "windows")]
        if let Err(e) = winint::set_app_user_model_id() {
            eprintln!("quartz: {e}");
        }

        let (inbox_tx, inbox) = mpsc::channel::<String>();
        let (capture_tx, capture_inbox) = mpsc::channel::<String>();
        let (native_tx, native) = mpsc::channel::<String>();
        // The UI thread reports once: the proxy to talk to it, or why it could not start.
        let (ready_tx, ready_rx) = mpsc::channel::<Result<EventLoopProxy<UiEvent>, String>>();
        let shared = Arc::new(Shared {
            open: AtomicBool::new(true),
            close_to_tray: AtomicBool::new(false),
            tray: AtomicBool::new(false),
            main_visible: AtomicBool::new(true),
            capture_visible: AtomicBool::new(false),
        });
        let open_flag = shared.clone();
        let vault_root: VaultRoot = Arc::new(Mutex::new(None));
        let setup = UiSetup {
            title,
            root,
            vault_root: vault_root.clone(),
            width,
            height,
            inbox: inbox_tx,
            capture_inbox: capture_tx,
            native: native_tx,
            shared: shared.clone(),
        };

        let spawned = std::thread::Builder::new()
            .name("quartz-ui".into())
            .spawn(move || {
                // A panic here must end this thread only, never the VM.
                let ran = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    run_ui(setup, &ready_tx);
                }));
                if ran.is_err() {
                    let _ = ready_tx.send(Err("the UI thread panicked".into()));
                }
                open_flag.open.store(false, Ordering::SeqCst);
            });
        if let Err(e) = spawned {
            return Err(format!("cannot start the UI thread: {e}"));
        }

        match ready_rx.recv_timeout(OPEN_TIMEOUT) {
            Ok(Ok(proxy)) => Ok(Window { inbox, capture_inbox, native, proxy, shared, vault_root }),
            Ok(Err(message)) => Err(message),
            Err(_) => Err("the window did not come up in time".into()),
        }
    }

    /// The next message the main page sent with `window.quartz.send`, or `none` when there is none.
    /// Never waits.
    pub fn poll(&self) -> Option<String> {
        self.inbox.try_recv().ok()
    }

    /// The next message the capture page sent (the same kind of request as the main page's), or `none`.
    pub fn poll_capture(&self) -> Option<String> {
        self.capture_inbox.try_recv().ok()
    }

    /// The next thing the system did, as a JSON text `{"event": "..."}` (see the top of lib.rs), or `none`.
    pub fn poll_native(&self) -> Option<String> {
        self.native.try_recv().ok()
    }

    /// Delivers `json` (the text of a JSON document) to `window.quartz.receive` in the main page.
    /// An `err` when the window is closed.
    pub fn send(&self, json: &str) -> Result<(), String> {
        self.post(UiEvent::Eval(receive_script(json)))
    }

    /// Like `send`, to the capture page. Nothing happens (and no error) while that window has not been
    /// made yet.
    pub fn send_capture(&self, json: &str) -> Result<(), String> {
        self.post(UiEvent::EvalCapture(receive_script(json)))
    }

    /// Sets the folder that `quartz://localhost/vault/<path>` (on Windows
    /// `http://quartz.localhost/vault/<path>`) is served from, so the page can show the vault's
    /// images. An empty `path` clears it. An `err` when the folder does not exist.
    pub fn set_vault_root(&self, path: &str) -> Result<(), String> {
        let root = if path.is_empty() {
            None
        } else {
            let canonical = std::fs::canonicalize(path)
                .map_err(|e| format!("cannot open the vault folder `{path}`: {e}"))?;
            if !canonical.is_dir() {
                return Err(format!("`{path}` is not a folder"));
            }
            Some(canonical)
        };
        *self.vault_root.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = root;
        Ok(())
    }

    /// Whether the window is still there. False once the user closed it (or `close` ran).
    pub fn is_open(&self) -> bool {
        self.shared.open.load(Ordering::SeqCst)
    }

    /// Closes the windows and ends the loop. Closing a closed window does nothing.
    pub fn close(&self) {
        let _ = self.proxy.send_event(UiEvent::Close);
    }

    /// Shows the quick-capture window: made the first time, then only shown again; centred on the
    /// monitor the mouse is on, on top of everything, without a taskbar entry, with the focus.
    pub fn open_capture(&self) -> Result<(), String> {
        self.post(UiEvent::OpenCapture)
    }

    /// Hides the capture window (its page, and what is typed in it, stays).
    pub fn hide_capture(&self) {
        let _ = self.proxy.send_event(UiEvent::HideCapture);
    }

    /// Whether the capture window is on screen.
    pub fn capture_visible(&self) -> bool {
        self.shared.capture_visible.load(Ordering::SeqCst)
    }

    /// Brings the main window forward: shown again when it was hidden in the tray, restored when
    /// minimised, focused.
    pub fn show_main(&self) -> Result<(), String> {
        self.post(UiEvent::ShowMain)
    }

    /// Hides the main window (it keeps running; the tray icon or the hotkey brings it back). Only
    /// done while the tray icon exists, so the user is never left without a way back: an `err` otherwise.
    pub fn hide_main(&self) -> Result<(), String> {
        if !self.shared.tray.load(Ordering::SeqCst) {
            return Err("there is no tray icon to bring the window back from".into());
        }
        self.post(UiEvent::HideMain)
    }

    /// Whether the main window is on screen (false while hidden in the tray).
    pub fn main_visible(&self) -> bool {
        self.shared.main_visible.load(Ordering::SeqCst)
    }

    /// The setting "Close to tray": with it on (and the tray icon there) closing the main window hides it.
    pub fn set_close_to_tray(&self, on: bool) {
        self.shared.close_to_tray.store(on, Ordering::SeqCst);
    }

    /// Whether the tray icon exists.
    pub fn has_tray(&self) -> bool {
        self.shared.tray.load(Ordering::SeqCst)
    }

    /// Puts the Quartz icon and its menu in the notification area. An `err` (with the reason) when the
    /// system has no place for it; the app goes on without.
    pub fn start_tray(&self) -> Result<(), String> {
        self.ask(UiEvent::StartTray)
    }

    /// Registers `spec` (`Ctrl+Alt+Space`, the form `hotkey.colibri` makes) as the global hotkey in
    /// place of the one before; the empty text only removes it. An `err` when it is not a hotkey or
    /// another program holds it.
    pub fn set_hotkey(&self, spec: &str) -> Result<(), String> {
        if !spec.is_empty() {
            hotkey::parse(spec)?;
        }
        let spec = spec.to_string();
        self.ask(|reply| UiEvent::SetHotkey(spec, reply))
    }

    /// Tells the windows whether the page is dark, so the native title bars match (Windows).
    pub fn set_dark(&self, dark: bool) {
        let _ = self.proxy.send_event(UiEvent::SetDark(dark));
    }

    /// Gives the taskbar jump list (Windows; nothing happens elsewhere): the JSON text of the model
    /// jumplist.colibri makes. The entries start this program again with their arguments (see
    /// `jumplist::launch_prefix`). The shell is called on a thread of its own: this returns at once.
    pub fn set_jump_list(&self, json: &str) -> Result<(), String> {
        let model = jumplist::parse_model(json)?;
        apply_jump_list(model)
    }
}

impl Window {
    fn post(&self, event: UiEvent) -> Result<(), String> {
        if !self.is_open() {
            return Err("the window is closed".into());
        }
        self.proxy.send_event(event).map_err(|_| "the window is closed".to_string())
    }

    /// Sends an event that carries a reply channel and waits for the answer.
    fn ask(&self, make: impl FnOnce(Sender<Result<(), String>>) -> UiEvent) -> Result<(), String> {
        let (reply, answer) = mpsc::channel();
        self.post(make(reply))?;
        answer.recv_timeout(ASK_TIMEOUT).map_err(|_| "the window did not answer".to_string())?
    }
}

impl Drop for Window {
    fn drop(&mut self) {
        // The script let go of the window: do not leave it open without anyone to talk to.
        let _ = self.proxy.send_event(UiEvent::Close);
    }
}

fn receive_script(json: &str) -> String {
    format!("window.quartz.receive({})", js_string_literal(json))
}

#[cfg(target_os = "windows")]
fn apply_jump_list(model: jumplist::Model) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("cannot tell where this program is: {e}"))?;
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let prefix = jumplist::launch_prefix(&argv);
    let workdir = std::env::current_dir().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
    // The entries show the Quartz icon when the folder that has it is at hand; else the program's own.
    let ico = Path::new(&workdir).join("shell").join("assets").join("quartz.ico");
    let icon = if ico.is_file() { ico.to_string_lossy().into_owned() } else { exe.to_string_lossy().into_owned() };
    let launcher = exe.to_string_lossy().into_owned();
    // One update at a time: a quick series of changes must not interleave its COM calls.
    static LOCK: Mutex<()> = Mutex::new(());
    std::thread::Builder::new()
        .name("quartz-jumplist".into())
        .spawn(move || {
            let _one = LOCK.lock().unwrap_or_else(|p| p.into_inner());
            let tasks = jumplist::entries(&model.tasks, &prefix);
            let recent = jumplist::entries(&model.recent, &prefix);
            if let Err(e) = winint::set_jump_list(&launcher, &workdir, &icon, &tasks, &model.recent_title, &recent) {
                eprintln!("quartz: the jump list could not be set: {e}");
            }
        })
        .map(|_| ())
        .map_err(|e| format!("cannot start the jump list thread: {e}"))
}

#[cfg(not(target_os = "windows"))]
fn apply_jump_list(_model: jumplist::Model) -> Result<(), String> {
    Ok(()) // a Windows taskbar feature
}

/// What the system says about the look of the desktop, as JSON: `{"dark": true|false|null, "accent":
/// {"dark", "light", "on_dark", "on_light"}|null}`. `dark` is the "app mode" (light or dark) of
/// Windows; `accent` the accent colour made readable for both themes (accent.rs). Both are null where
/// the system does not tell (everything but Windows), and the page falls back to `prefers-color-scheme`.
#[colibri::export]
pub fn system_look() -> String {
    #[cfg(target_os = "windows")]
    {
        let dark = winint::apps_use_light_theme().map(|light| (!light).to_string()).unwrap_or_else(|| "null".into());
        let accent = winint::accent_abgr().map(|v| accent::variants(accent::from_abgr(v)).json()).unwrap_or_else(|| "null".into());
        return format!("{{\"dark\":{dark},\"accent\":{accent}}}");
    }
    #[cfg(not(target_os = "windows"))]
    "{\"dark\":null,\"accent\":null}".to_string()
}

/// Hands `message` (one line of JSON) to the Quartz that is already running, the one that wrote the
/// lock file in `config_dir`. True when it took it (the caller then ends); false when none is running.
#[colibri::export]
pub fn forward_to_running(config_dir: &str, message: &str) -> bool {
    instance::forward(Path::new(config_dir), message)
}

/// What a second launch needs to be recognised: the first Quartz listens for them on a loopback port
/// and says where in `<config dir>/instance.json` (see instance.rs).
#[colibri::export]
pub struct Instance {
    listener: instance::Listener,
}

#[colibri::export]
impl Instance {
    /// Becomes "the running instance": starts listening and writes the lock file in `config_dir`.
    pub fn listen(config_dir: &str) -> Result<Instance, String> {
        Ok(Instance { listener: instance::listen(Path::new(config_dir))? })
    }

    /// The next message another launch forwarded (one line of JSON), or `none`. Never waits.
    pub fn poll(&self) -> Option<String> {
        self.listener.messages.try_recv().ok()
    }
}

/// The arguments this process was started with, minus the program's own (everything up to the first `--`
/// is the host's, see `jumplist::launch_prefix`): the text of a JSON object `{"prefix": [...], "exe": "..."}`,
/// for the README and the log; the jump list uses the same values.
#[colibri::export]
pub fn launch_info() -> String {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let prefix = jumplist::launch_prefix(&argv);
    let exe = std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    serde_json::json!({ "exe": exe, "prefix": prefix }).to_string()
}

/// The icon of the app, from shell/assets (compiled in), as RGBA.
fn load_icon(png_bytes: &[u8]) -> Result<(Vec<u8>, u32, u32), String> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(png_bytes));
    decoder.set_transformations(png::Transformations::EXPAND);
    let mut reader = decoder.read_info().map_err(|e| format!("the icon is not a PNG: {e}"))?;
    let mut buf = vec![0; reader.output_buffer_size().ok_or("the icon is too large")?];
    let info = reader.next_frame(&mut buf).map_err(|e| format!("the icon cannot be read: {e}"))?;
    if info.color_type != png::ColorType::Rgba || info.bit_depth != png::BitDepth::Eight {
        return Err("the icon must be 8-bit RGBA".into());
    }
    buf.truncate(info.buffer_size());
    Ok((buf, info.width, info.height))
}

const ICON_WINDOW: &[u8] = include_bytes!("../assets/quartz-256.png");
const ICON_TRAY: &[u8] = include_bytes!("../assets/quartz-32.png");

fn window_icon() -> Option<Icon> {
    let (rgba, w, h) = load_icon(ICON_WINDOW).ok()?;
    Icon::from_rgba(rgba, w, h).ok()
}

/// Makes the WebView of `window` showing `url`.
fn make_webview(
    window: &tao::window::Window,
    root: PathBuf,
    vault_root: VaultRoot,
    inbox: Sender<String>,
    url: &str,
) -> Result<WebView, String> {
    let builder = WebViewBuilder::new()
        .with_custom_protocol("quartz".into(), move |_id, request| serve(&root, &vault_root, &request))
        .with_ipc_handler(move |request| {
            // The receiver is gone when the script dropped the window: nothing to tell.
            let _ = inbox.send(request.into_body());
        })
        // wry maps this to `http://quartz.localhost/` on Windows (WebView2).
        .with_url(url);

    #[cfg(any(target_os = "windows", target_os = "macos"))]
    let webview = builder.build(window);
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        match window.default_vbox() {
            Some(vbox) => builder.build_gtk(vbox),
            None => return Err("the window has no GTK container".into()),
        }
    };
    webview.map_err(|e| format!("cannot create the WebView: {e}"))
}

/// The capture window and its page.
struct Capture {
    window: tao::window::Window,
    webview: WebView,
    /// When it was last shown (a focus loss just after does not dismiss it).
    shown_at: Instant,
}

fn build_capture(
    target: &EventLoopWindowTarget<UiEvent>,
    setup: &UiSetup,
) -> Result<Capture, String> {
    let builder = WindowBuilder::new()
        .with_title("Quartz quick capture")
        .with_inner_size(LogicalSize::new(CAPTURE_SIZE.0, CAPTURE_SIZE.1))
        .with_decorations(false)
        .with_resizable(false)
        .with_always_on_top(true)
        .with_visible(false)
        .with_window_icon(window_icon());
    // No taskbar entry for a small popup.
    #[cfg(any(target_os = "windows", not(target_os = "macos")))]
    let builder = builder.with_skip_taskbar(true);
    let window = builder.build(target).map_err(|e| format!("cannot create the capture window: {e}"))?;
    let webview = make_webview(
        &window,
        setup.root.clone(),
        setup.vault_root.clone(),
        setup.capture_inbox.clone(),
        "quartz://localhost/capture.html",
    )?;
    Ok(Capture { window, webview, shown_at: Instant::now() })
}

/// Puts the capture window in the middle of the monitor the mouse is on.
fn center_capture(window: &tao::window::Window) {
    let monitors: Vec<_> = window.available_monitors().collect();
    let rects: Vec<geometry::Rect> = monitors
        .iter()
        .map(|m| geometry::Rect { x: m.position().x, y: m.position().y, w: m.size().width, h: m.size().height })
        .collect();
    let cursor = window.cursor_position().ok().map(|p| (p.x as i32, p.y as i32));
    let Some(i) = geometry::monitor_at(&rects, cursor) else { return };
    let scale = monitors[i].scale_factor();
    let (w, h) = ((CAPTURE_SIZE.0 * scale) as u32, (CAPTURE_SIZE.1 * scale) as u32);
    let (x, y) = geometry::centered(rects[i], w, h);
    window.set_outer_position(PhysicalPosition::new(x, y));
}

/// The tray icon with its menu. Needs the thread of the event loop.
fn build_tray() -> Result<tray_icon::TrayIcon, String> {
    use tray_icon::menu::{Menu, MenuItem, PredefinedMenuItem};
    let menu = Menu::new();
    let items = [
        MenuItem::with_id("capture", "Quick capture", true, None),
        MenuItem::with_id("open", "Open Quartz", true, None),
        MenuItem::with_id("new_note", "New note", true, None),
    ];
    let quit = MenuItem::with_id("quit", "Quit", true, None);
    for item in &items {
        menu.append(item).map_err(|e| format!("tray menu: {e}"))?;
    }
    menu.append(&PredefinedMenuItem::separator()).map_err(|e| format!("tray menu: {e}"))?;
    menu.append(&quit).map_err(|e| format!("tray menu: {e}"))?;
    let (rgba, w, h) = load_icon(ICON_TRAY)?;
    let icon = tray_icon::Icon::from_rgba(rgba, w, h).map_err(|e| format!("tray icon: {e}"))?;
    tray_icon::TrayIconBuilder::new()
        .with_menu(Box::new(menu))
        .with_menu_on_left_click(false)
        .with_tooltip("Quartz")
        .with_icon(icon)
        .build()
        .map_err(|e| format!("the system has no notification area for the tray icon: {e}"))
}

/// Runs `f`, turning a panic (a system library the crate needs is missing, say the appindicator one for the
/// tray on Linux) into an `err`. The panic message is kept out of the output: the `err` is logged instead.
fn guarded<T>(what: &str, f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {}));
    let ran = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f));
    std::panic::set_hook(previous);
    match ran {
        Ok(r) => r,
        Err(_) => Err(format!("{what} is not available on this system (a library it needs is missing)")),
    }
}

/// Registers `spec` with the manager, after taking `old` off. The manager is made on first use.
fn register_hotkey(
    manager: &mut Option<global_hotkey::GlobalHotKeyManager>,
    current: &mut Option<global_hotkey::hotkey::HotKey>,
    spec: &str,
) -> Result<(), String> {
    use global_hotkey::hotkey::{Code, HotKey, Modifiers};
    use std::str::FromStr;
    if manager.is_none() {
        let m = guarded("the global hotkey", || {
            global_hotkey::GlobalHotKeyManager::new().map_err(|e| format!("global hotkeys are not available here: {e}"))
        })?;
        *manager = Some(m);
    }
    let manager = manager.as_ref().expect("made above");
    let wanted = if spec.is_empty() {
        None
    } else {
        let hk = hotkey::parse(spec)?;
        let mut mods = Modifiers::empty();
        for (on, m) in [(hk.ctrl, Modifiers::CONTROL), (hk.alt, Modifiers::ALT), (hk.shift, Modifiers::SHIFT), (hk.win, Modifiers::META)] {
            if on {
                mods |= m;
            }
        }
        let code = Code::from_str(&hk.code_name()).map_err(|_| format!("`{}` is not a key this system knows", hk.key))?;
        Some(HotKey::new(Some(mods), code))
    };
    if wanted.map(|h| h.id()) == current.map(|h| h.id()) {
        return Ok(());
    }
    // Take the new one first: when another program has it, the old one keeps working.
    if let Some(next) = wanted {
        manager.register(next).map_err(|e| {
            format!("`{spec}` could not be registered, another program probably uses it ({e})")
        })?;
    }
    if let Some(old) = current.take() {
        let _ = manager.unregister(old);
    }
    *current = wanted;
    Ok(())
}

/// The body of the UI thread. Reports on `ready` exactly once, then runs the event loop until the
/// window closes.
fn run_ui(setup: UiSetup, ready: &Sender<Result<EventLoopProxy<UiEvent>, String>>) {
    let mut builder = EventLoopBuilder::<UiEvent>::with_user_event();
    // The event loop is not on the main thread: the VM owns that one.
    builder.with_any_thread(true);
    let mut event_loop = builder.build();

    let window = match WindowBuilder::new()
        .with_title(setup.title.clone())
        .with_inner_size(LogicalSize::new(setup.width, setup.height))
        .with_window_icon(window_icon())
        .build(&event_loop)
    {
        Ok(window) => window,
        Err(e) => {
            let _ = ready.send(Err(format!("cannot create the window: {e}")));
            return;
        }
    };
    let webview = match make_webview(&window, setup.root.clone(), setup.vault_root.clone(), setup.inbox.clone(), "quartz://localhost/index.html") {
        Ok(webview) => webview,
        Err(e) => {
            let _ = ready.send(Err(e));
            return;
        }
    };

    let proxy = event_loop.create_proxy();
    if ready.send(Ok(proxy.clone())).is_err() {
        return; // `open` gave up waiting
    }

    let main_id = window.id();
    let mut capture: Option<Capture> = None;
    let mut tray: Option<tray_icon::TrayIcon> = None;
    let mut manager: Option<global_hotkey::GlobalHotKeyManager> = None;
    let mut hotkey_now: Option<global_hotkey::hotkey::HotKey> = None;
    let mut dark = false;
    let native = |event: &str| {
        let _ = setup.native.send(format!("{{\"event\":\"{event}\"}}"));
    };

    // `run_return`, not `run`: `run` never returns and ends the whole process.
    event_loop.run_return(|event, target, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(UiEvent::Eval(script)) => {
                let _ = webview.evaluate_script(&script);
            }
            Event::UserEvent(UiEvent::EvalCapture(script)) => {
                if let Some(c) = &capture {
                    let _ = c.webview.evaluate_script(&script);
                }
            }
            Event::UserEvent(UiEvent::OpenCapture) => {
                if capture.is_none() {
                    match build_capture(target, &setup) {
                        Ok(c) => {
                            set_dark_title(&c.window, dark);
                            capture = Some(c);
                        }
                        Err(e) => eprintln!("quartz: {e}"),
                    }
                }
                if let Some(c) = &mut capture {
                    center_capture(&c.window);
                    c.window.set_visible(true);
                    c.window.set_focus();
                    c.shown_at = Instant::now();
                    setup.shared.capture_visible.store(true, Ordering::SeqCst);
                }
            }
            Event::UserEvent(UiEvent::HideCapture) => {
                if let Some(c) = &capture {
                    c.window.set_visible(false);
                }
                setup.shared.capture_visible.store(false, Ordering::SeqCst);
            }
            Event::UserEvent(UiEvent::ShowMain) => {
                window.set_visible(true);
                window.set_minimized(false);
                window.set_focus();
                setup.shared.main_visible.store(true, Ordering::SeqCst);
            }
            Event::UserEvent(UiEvent::HideMain) => {
                window.set_visible(false);
                setup.shared.main_visible.store(false, Ordering::SeqCst);
            }
            Event::UserEvent(UiEvent::SetDark(on)) => {
                dark = on;
                set_dark_title(&window, on);
                if let Some(c) = &capture {
                    set_dark_title(&c.window, on);
                }
            }
            Event::UserEvent(UiEvent::StartTray(reply)) => {
                let result = if tray.is_some() {
                    Ok(())
                } else {
                    guarded("the tray icon", build_tray).map(|t| {
                        let p = Mutex::new(proxy.clone());
                        tray_icon::menu::MenuEvent::set_event_handler(Some(Arc::new(move |e: tray_icon::menu::MenuEvent| {
                            let _ = p.lock().map(|p| p.send_event(UiEvent::TrayMenu(e.id.0)));
                        })));
                        let p = Mutex::new(proxy.clone());
                        tray_icon::TrayIconEvent::set_event_handler(Some(move |e: tray_icon::TrayIconEvent| {
                            if let tray_icon::TrayIconEvent::Click {
                                button: tray_icon::MouseButton::Left,
                                button_state: tray_icon::MouseButtonState::Up,
                                ..
                            } = e
                            {
                                let _ = p.lock().map(|p| p.send_event(UiEvent::TrayClick));
                            }
                        }));
                        tray = Some(t);
                        setup.shared.tray.store(true, Ordering::SeqCst);
                    })
                };
                let _ = reply.send(result);
            }
            Event::UserEvent(UiEvent::SetHotkey(spec, reply)) => {
                let first = manager.is_none();
                let result = register_hotkey(&mut manager, &mut hotkey_now, &spec);
                if first && manager.is_some() {
                    let p = Mutex::new(proxy.clone());
                    global_hotkey::GlobalHotKeyEvent::set_event_handler(Some(move |e: global_hotkey::GlobalHotKeyEvent| {
                        if e.state == global_hotkey::HotKeyState::Pressed {
                            let _ = p.lock().map(|p| p.send_event(UiEvent::HotkeyPressed));
                        }
                    }));
                }
                let _ = reply.send(result);
            }
            Event::UserEvent(UiEvent::HotkeyPressed) => native("hotkey"),
            Event::UserEvent(UiEvent::TrayClick) => {
                // A left click brings the main window back.
                window.set_visible(true);
                window.set_minimized(false);
                window.set_focus();
                setup.shared.main_visible.store(true, Ordering::SeqCst);
                native("tray.click");
            }
            Event::UserEvent(UiEvent::TrayMenu(id)) => match id.as_str() {
                "capture" => native("tray.capture"),
                "open" => {
                    window.set_visible(true);
                    window.set_minimized(false);
                    window.set_focus();
                    setup.shared.main_visible.store(true, Ordering::SeqCst);
                    native("tray.open");
                }
                "new_note" => native("tray.new_note"),
                "quit" => native("tray.quit"),
                _ => {}
            },
            Event::UserEvent(UiEvent::Close) => *control_flow = ControlFlow::Exit,
            Event::WindowEvent { window_id, event: WindowEvent::CloseRequested, .. } => {
                if window_id == main_id {
                    if setup.shared.close_to_tray.load(Ordering::SeqCst) && tray.is_some() {
                        window.set_visible(false);
                        setup.shared.main_visible.store(false, Ordering::SeqCst);
                        native("main.hidden");
                    } else {
                        *control_flow = ControlFlow::Exit;
                    }
                } else if let Some(c) = &capture {
                    // Alt+F4 on the capture window: the same as Esc.
                    c.window.set_visible(false);
                    setup.shared.capture_visible.store(false, Ordering::SeqCst);
                    native("capture.closed");
                }
            }
            Event::WindowEvent { window_id, event: WindowEvent::Focused(false), .. } => {
                if let Some(c) = &capture {
                    if window_id == c.window.id() && setup.shared.capture_visible.load(Ordering::SeqCst) && c.shown_at.elapsed() > BLUR_GRACE {
                        // Losing the focus dismisses it; what was typed stays in the page as a draft.
                        c.window.set_visible(false);
                        setup.shared.capture_visible.store(false, Ordering::SeqCst);
                        native("capture.blur");
                    }
                }
            }
            _ => {}
        }
    });
    // The webviews, the tray and the windows drop here, before the flag says "closed".
    drop(tray);
}

/// Makes the native title bar follow the theme (Windows; the other systems draw their own).
fn set_dark_title(window: &tao::window::Window, dark: bool) {
    #[cfg(target_os = "windows")]
    winint::set_dark_title(window.hwnd(), dark);
    #[cfg(not(target_os = "windows"))]
    let _ = (window, dark);
}

/// Answers a request of the `quartz` protocol: `/vault/<path>` with a file of the open vault, anything
/// else with a file under `root` (the UI folder).
fn serve(root: &Path, vault_root: &VaultRoot, request: &Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let respond = |status: u16, mime: &str, body: Vec<u8>| {
        Response::builder()
            .status(status)
            .header(CONTENT_TYPE, mime)
            // The page is local; do not let it be cached across edits of the UI.
            .header("Cache-Control", "no-store")
            .body(Cow::Owned(body))
            .expect("a response with valid headers")
    };
    let path = request.uri().path();
    let file = if let Some(rest) = path.strip_prefix(VAULT_PREFIX) {
        let vault = vault_root.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone();
        // Dot folders (`.colibri`, `.trash`, `.git`) are the app's and the user's business, not the page's.
        vault.and_then(|vault| resolve_in(&vault, rest, false))
    } else {
        resolve_in(root, path.trim_start_matches('/'), true)
    };
    let Some(file) = file else {
        return respond(404, "text/plain; charset=utf-8", b"not found".to_vec());
    };
    match std::fs::read(&file) {
        Ok(bytes) => respond(200, mime_for(&file), bytes),
        Err(_) => respond(404, "text/plain; charset=utf-8", b"not found".to_vec()),
    }
}

/// The file a (percent-encoded) relative URL path names, if it is a file inside `root` (already
/// canonical). An empty path is `index.html` when `allow_hidden` (the UI folder) and nothing
/// otherwise. Anything that climbs out of `root` is refused, whether by `..`, a drive letter, or a
/// symlink (the canonical path is checked, not only the text). Unless `allow_hidden`, a path with a
/// part that starts with `.` is refused too, both as written and after links are resolved.
fn resolve_in(root: &Path, url_path: &str, allow_hidden: bool) -> Option<PathBuf> {
    let decoded = percent_decode(url_path)?;
    let relative = decoded.trim_start_matches('/');
    let relative = if relative.is_empty() && allow_hidden { "index.html" } else { relative };
    if relative.is_empty() || relative.contains('\\') || relative.contains('\0') {
        return None;
    }
    let mut candidate = root.to_path_buf();
    for component in Path::new(relative).components() {
        match component {
            Component::Normal(part) => {
                if !allow_hidden && part.to_string_lossy().starts_with('.') {
                    return None;
                }
                candidate.push(part)
            }
            _ => return None, // `..`, `.`, a root or a drive prefix
        }
    }
    let canonical = std::fs::canonicalize(candidate).ok()?;
    let inside = canonical.strip_prefix(root).ok()?;
    if !allow_hidden && inside.components().any(|c| c.as_os_str().to_string_lossy().starts_with('.')) {
        return None; // a link into a dot folder
    }
    canonical.is_file().then_some(canonical)
}

/// Decodes `%XX` escapes; `None` when the result is not UTF-8 or an escape is malformed.
fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = text.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("avif") => "image/avif",
        Some("bmp") => "image/bmp",
        Some("ico") => "image/x-icon",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("txt" | "md") => "text/plain; charset=utf-8",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}

/// `text` as a JavaScript string literal (double quoted), safe to embed in a script.
/// JSON's own escaping is almost enough; U+2028 and U+2029 are the exceptions that older engines
/// refuse inside a literal, so they are escaped too.
fn js_string_literal(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{2028}' => out.push_str("\\u2028"),
            '\u{2029}' => out.push_str("\\u2029"),
            // `</script>` cannot matter in evaluate_script, but control characters can.
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Shows the system's "choose a folder" dialog and gives the folder as a native path, or `none`
/// when the user cancelled. The dialog runs on a worker thread (`run_async_background`), so the
/// coroutines of the program, the pump among them, keep running while it is open, and a dialog nobody
/// answers does not keep the program alive once `main` has returned. (Where a coroutine cannot wait,
/// say in a `Drop` hook, the call simply blocks.)
#[colibri::export]
pub fn pick_folder(cx: &mut colibri::Ctx, title: &str) -> Option<String> {
    let title = title.to_string();
    cx.run_async_background(move || {
        rfd::FileDialog::new()
            .set_title(title)
            .pick_folder()
            .map(|p| p.to_string_lossy().into_owned())
    })
}

/// Shows the system's "save as" dialog (with `name` suggested) and gives the chosen native path, or `none`
/// when the user cancelled. Runs on a worker thread like `pick_folder`.
#[colibri::export]
pub fn pick_save_file(cx: &mut colibri::Ctx, title: &str, name: &str) -> Option<String> {
    let title = title.to_string();
    let name = name.to_string();
    cx.run_async_background(move || {
        let mut dialog = rfd::FileDialog::new().set_title(title).set_file_name(name.clone());
        if let Some((_, ext)) = name.rsplit_once('.') {
            if !ext.is_empty() && ext.len() <= 8 {
                dialog = dialog.add_filter(ext.to_uppercase(), &[ext]);
            }
        }
        dialog.save_file().map(|p| p.to_string_lossy().into_owned())
    })
}

/// How long the folder must stay quiet before a burst of changes is reported.
const QUIET: Duration = Duration::from_millis(150);
/// A burst that never goes quiet is reported at the latest after this long.
const MAX_BURST: Duration = Duration::from_millis(1500);

/// What happened to one path during a burst.
#[derive(Default, Clone, Copy)]
struct Seen {
    /// Created, removed or renamed (the tree may look different), as opposed to only modified.
    structural: bool,
}

/// Watches a folder and everything below it for changes made by anyone. A thread of its own
/// coalesces bursts of file system events (a save is several: temp file, rename, ...) into batches;
/// Colibri collects them with `poll()`, like the window's messages.
#[colibri::export]
pub struct Watcher {
    /// Batches, oldest first: a JSON array `[{"path": "a/b.md", "structural": true}, ...]`.
    batches: Receiver<String>,
    /// Dropping it stops the notify thread, which ends the coalescing thread.
    _watcher: notify::RecommendedWatcher,
}

#[colibri::export]
impl Watcher {
    /// Starts watching `root` (a native path of a folder), recursively. Paths in the batches are
    /// relative to `root` and written with `/`. Anything inside a folder or file whose name starts
    /// with `.` is ignored (`.colibri`, `.trash`, `.git`, ...), and so is `*.quartz-tmp`, the
    /// temporary file of the app's own atomic writes. An `err` when the folder cannot be watched.
    pub fn start(root: &str) -> Result<Watcher, String> {
        let root = PathBuf::from(root);
        if !root.is_dir() {
            return Err(format!("`{}` is not a folder", root.display()));
        }
        // Event paths start with the path given to `watch`; the canonical form is a fallback.
        let canonical = std::fs::canonicalize(&root).ok();
        let (raw_tx, raw_rx) = mpsc::channel::<Result<notify::Event, notify::Error>>();
        let (batch_tx, batches) = mpsc::channel::<String>();

        let mut watcher = notify::recommended_watcher(move |event| {
            let _ = raw_tx.send(event);
        })
        .map_err(|e| format!("cannot start the file watcher: {e}"))?;
        watcher
            .watch(&root, RecursiveMode::Recursive)
            .map_err(|e| format!("cannot watch `{}`: {e}", root.display()))?;

        std::thread::Builder::new()
            .name("quartz-watch".into())
            .spawn(move || coalesce(raw_rx, batch_tx, root, canonical))
            .map_err(|e| format!("cannot start the watcher thread: {e}"))?;
        Ok(Watcher { batches, _watcher: watcher })
    }

    /// The next batch of changes as the text of a JSON array, or `none` when nothing happened.
    /// Never waits. Each entry is `{"path": "a/b.md", "structural": bool}`: `structural` is true
    /// when the path was created, removed or renamed. A path of `""` means "events were lost,
    /// look at everything again". Whether the path still exists is for the caller to check.
    pub fn poll(&self) -> Option<String> {
        self.batches.try_recv().ok()
    }
}

/// The body of the coalescing thread: gathers events until the folder has been quiet for `QUIET`
/// (or the burst has lasted `MAX_BURST`), then sends one batch. Ends when the watcher is dropped.
fn coalesce(
    raw: Receiver<Result<notify::Event, notify::Error>>,
    out: mpsc::Sender<String>,
    root: PathBuf,
    canonical: Option<PathBuf>,
) {
    let mut pending: BTreeMap<String, Seen> = BTreeMap::new();
    // When the oldest event of the batch arrived, and the newest.
    let mut first = Instant::now();
    let mut last = Instant::now();
    loop {
        let wait = if pending.is_empty() {
            Duration::from_secs(3600)
        } else {
            QUIET.saturating_sub(last.elapsed()).max(Duration::from_millis(1))
        };
        let mut flush = false;
        match raw.recv_timeout(wait) {
            Ok(event) => {
                let was_empty = pending.is_empty();
                match event {
                    Ok(event) => note_event(&mut pending, &event, &root, canonical.as_deref()),
                    Err(_) => {
                        pending.insert(String::new(), Seen { structural: true });
                    }
                }
                if !pending.is_empty() {
                    let now = Instant::now();
                    if was_empty {
                        first = now;
                    }
                    last = now;
                    flush = now.duration_since(first) >= MAX_BURST;
                }
            }
            Err(RecvTimeoutError::Timeout) => flush = !pending.is_empty(),
            Err(RecvTimeoutError::Disconnected) => return,
        }
        if flush {
            if out.send(batch_json(&pending)).is_err() {
                return;
            }
            pending.clear();
        }
    }
}

/// Records what one event says, leaving out the paths that are ignored.
fn note_event(
    pending: &mut BTreeMap<String, Seen>,
    event: &notify::Event,
    root: &Path,
    canonical: Option<&Path>,
) {
    let structural = match event.kind {
        EventKind::Access(_) => return,
        EventKind::Create(_) | EventKind::Remove(_) => true,
        EventKind::Modify(notify::event::ModifyKind::Name(_)) => true,
        _ => false,
    };
    for p in &event.paths {
        let Some(rel) = relative(p, root, canonical) else { continue };
        let entry = pending.entry(rel).or_default();
        entry.structural |= structural;
    }
}

/// The `/`-separated path of `p` below `root`, or `None` for the root itself, for a path outside
/// it, and for anything the app ignores (a dot name anywhere in it, or a `.quartz-tmp` file).
fn relative(p: &Path, root: &Path, canonical: Option<&Path>) -> Option<String> {
    let rest = p
        .strip_prefix(root)
        .ok()
        .or_else(|| canonical.and_then(|c| p.strip_prefix(c).ok()))?;
    let mut parts = Vec::new();
    for component in rest.components() {
        let Component::Normal(name) = component else { return None };
        let name = name.to_string_lossy();
        if name.starts_with('.') {
            return None;
        }
        parts.push(name.into_owned());
    }
    let last = parts.last()?;
    if last.ends_with(".quartz-tmp") {
        return None;
    }
    Some(parts.join("/"))
}

fn batch_json(pending: &BTreeMap<String, Seen>) -> String {
    let items: Vec<String> = pending
        .iter()
        .map(|(path, seen)| {
            format!("{{\"path\":{},\"structural\":{}}}", js_string_literal(path), seen.structural)
        })
        .collect();
    format!("[{}]", items.join(","))
}

#[colibri::module]
fn shell(m: &mut colibri::Module<'_>) -> Result<(), colibri::Error> {
    m.add_class::<Window>()?;
    m.add_class::<Watcher>()?;
    m.add_class::<Runner>()?;
    m.add_class::<Completer>()?;
    m.add_class::<Instance>()?;
    m.add_fn(pick_folder::export)?;
    m.add_fn(pick_save_file::export)?;
    m.add_fn(system_look::export)?;
    m.add_fn(forward_to_running::export)?;
    m.add_fn(launch_info::export)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_literal_escapes() {
        assert_eq!(js_string_literal("a\"b\\c\n\u{2028}"), "\"a\\\"b\\\\c\\n\\u2028\"");
    }

    #[test]
    fn watcher_paths() {
        let root = Path::new("/v");
        let rel = |p: &str| relative(Path::new(p), root, None);
        assert_eq!(rel("/v/a/b.md").as_deref(), Some("a/b.md"));
        assert_eq!(rel("/v"), None);
        assert_eq!(rel("/other/a.md"), None);
        assert_eq!(rel("/v/.colibri/workspace.json"), None);
        assert_eq!(rel("/v/.trash/a.md"), None);
        assert_eq!(rel("/v/a/.git/x"), None);
        assert_eq!(rel("/v/a/b.md.quartz-tmp"), None);
        assert_eq!(rel("/v/é ü.md").as_deref(), Some("é ü.md"));
    }

    #[test]
    fn batch_is_json() {
        let mut m = BTreeMap::new();
        m.insert("a\"b.md".to_string(), Seen { structural: true });
        assert_eq!(batch_json(&m), "[{\"path\":\"a\\\"b.md\",\"structural\":true}]");
    }

    #[test]
    fn resolve_refuses_escapes() {
        let root = std::fs::canonicalize(std::env::temp_dir()).unwrap();
        for hidden in [true, false] {
            assert!(resolve_in(&root, "../etc/passwd", hidden).is_none());
            assert!(resolve_in(&root, "%2e%2e/x", hidden).is_none());
            assert!(resolve_in(&root, "a\\b", hidden).is_none());
        }
    }

    #[test]
    fn vault_files_are_served_without_dot_folders_or_escapes() {
        let dir = std::fs::canonicalize(std::env::temp_dir()).unwrap().join(format!("quartz-serve-{}", std::process::id()));
        let vault = dir.join("vault");
        std::fs::create_dir_all(vault.join("img dir")).unwrap();
        std::fs::create_dir_all(vault.join(".trash")).unwrap();
        std::fs::write(vault.join("img dir/a b.png"), b"png").unwrap();
        std::fs::write(vault.join(".trash/x.png"), b"png").unwrap();
        std::fs::write(vault.join(".secret.png"), b"png").unwrap();
        std::fs::write(dir.join("outside.png"), b"png").unwrap();
        let vault = std::fs::canonicalize(vault).unwrap();
        assert!(resolve_in(&vault, "img%20dir/a%20b.png", false).is_some());
        assert!(resolve_in(&vault, ".trash/x.png", false).is_none());
        assert!(resolve_in(&vault, "%2etrash/x.png", false).is_none());
        assert!(resolve_in(&vault, ".secret.png", false).is_none());
        assert!(resolve_in(&vault, "../outside.png", false).is_none());
        assert!(resolve_in(&vault, "img%20dir/%2e%2e/%2e%2e/outside.png", false).is_none());
        assert!(resolve_in(&vault, "", false).is_none());
        assert!(resolve_in(&vault, "img%20dir", false).is_none());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("outside.png"), vault.join("link.png")).unwrap();
            std::os::unix::fs::symlink(vault.join(".trash"), vault.join("trashlink")).unwrap();
            assert!(resolve_in(&vault, "link.png", false).is_none());
            assert!(resolve_in(&vault, "trashlink/x.png", false).is_none());
        }
        // The UI folder may hold dot names and serves index.html for the root.
        std::fs::write(vault.join("index.html"), b"x").unwrap();
        assert!(resolve_in(&vault, "", true).is_some());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn image_mime_types() {
        for (name, mime) in [("a.svg", "image/svg+xml"), ("a.WEBP", "image/webp"), ("a.avif", "image/avif"), ("a.bmp", "image/bmp"), ("a.png", "image/png")] {
            assert_eq!(mime_for(Path::new(name)), mime);
        }
    }
}
