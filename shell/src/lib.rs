//! The window of Quartz: a tao window with a wry WebView, owned by a thread of its own.
//!
//! Colibri never blocks on the window. The UI thread runs the native event loop; the two sides talk
//! through queues:
//!
//! - page to Colibri: the page calls `window.ipc.postMessage(text)`, wry hands the text to the UI
//!   thread, which pushes it into an `mpsc` channel. Colibri drains it with `poll()`.
//! - Colibri to page: `send(json)` posts a user event to the event loop (an `EventLoopProxy`, which
//!   may be used from any thread); the UI thread then runs `window.quartz.receive("<json>")`.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

use colibri_runtime as colibri;
use notify::{EventKind, RecursiveMode, Watcher as _};
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::platform::run_return::EventLoopExtRunReturn;
use tao::window::WindowBuilder;
use wry::http::{header::CONTENT_TYPE, Request, Response};
use wry::WebViewBuilder;

#[cfg(target_os = "windows")]
use tao::platform::windows::EventLoopBuilderExtWindows;
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
use tao::platform::unix::EventLoopBuilderExtUnix;

/// How long `open` waits for the UI thread to report that the window exists.
const OPEN_TIMEOUT: Duration = Duration::from_secs(20);

/// What Colibri can ask the event loop to do.
#[derive(Debug)]
enum UiEvent {
    /// Run this script in the page.
    Eval(String),
    /// Close the window and end the loop.
    Close,
}

/// A window with a WebView. The script holds a reference; the window lives on its own thread.
#[colibri::export]
pub struct Window {
    /// Messages from the page, oldest first.
    inbox: Receiver<String>,
    proxy: EventLoopProxy<UiEvent>,
    /// Cleared by the UI thread when the event loop has ended.
    open: Arc<AtomicBool>,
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

        let (inbox_tx, inbox) = mpsc::channel::<String>();
        // The UI thread reports once: the proxy to talk to it, or why it could not start.
        let (ready_tx, ready_rx) = mpsc::channel::<Result<EventLoopProxy<UiEvent>, String>>();
        let open = Arc::new(AtomicBool::new(true));
        let open_flag = open.clone();

        let spawned = std::thread::Builder::new()
            .name("quartz-ui".into())
            .spawn(move || {
                // A panic here must end this thread only, never the VM.
                let ran = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    run_ui(title, root, width, height, inbox_tx, &ready_tx);
                }));
                if ran.is_err() {
                    let _ = ready_tx.send(Err("the UI thread panicked".into()));
                }
                open_flag.store(false, Ordering::SeqCst);
            });
        if let Err(e) = spawned {
            return Err(format!("cannot start the UI thread: {e}"));
        }

        match ready_rx.recv_timeout(OPEN_TIMEOUT) {
            Ok(Ok(proxy)) => Ok(Window { inbox, proxy, open }),
            Ok(Err(message)) => Err(message),
            Err(_) => Err("the window did not come up in time".into()),
        }
    }

    /// The next message the page sent with `window.quartz.send`, or `none` when there is none.
    /// Never waits.
    pub fn poll(&self) -> Option<String> {
        self.inbox.try_recv().ok()
    }

    /// Delivers `json` (the text of a JSON document) to `window.quartz.receive` in the page.
    /// An `err` when the window is closed.
    pub fn send(&self, json: &str) -> Result<(), String> {
        if !self.is_open() {
            return Err("the window is closed".into());
        }
        let script = format!("window.quartz.receive({})", js_string_literal(json));
        self.proxy
            .send_event(UiEvent::Eval(script))
            .map_err(|_| "the window is closed".to_string())
    }

    /// Whether the window is still there. False once the user closed it (or `close` ran).
    pub fn is_open(&self) -> bool {
        self.open.load(Ordering::SeqCst)
    }

    /// Closes the window. Closing a closed window does nothing.
    pub fn close(&self) {
        let _ = self.proxy.send_event(UiEvent::Close);
    }
}

impl Drop for Window {
    fn drop(&mut self) {
        // The script let go of the window: do not leave it open without anyone to talk to.
        let _ = self.proxy.send_event(UiEvent::Close);
    }
}

/// The body of the UI thread. Reports on `ready` exactly once, then runs the event loop until the
/// window closes.
fn run_ui(
    title: String,
    root: PathBuf,
    width: f64,
    height: f64,
    inbox: mpsc::Sender<String>,
    ready: &mpsc::Sender<Result<EventLoopProxy<UiEvent>, String>>,
) {
    let mut builder = EventLoopBuilder::<UiEvent>::with_user_event();
    // The event loop is not on the main thread: the VM owns that one.
    builder.with_any_thread(true);
    let mut event_loop = builder.build();

    let window = match WindowBuilder::new()
        .with_title(title)
        .with_inner_size(LogicalSize::new(width, height))
        .build(&event_loop)
    {
        Ok(window) => window,
        Err(e) => {
            let _ = ready.send(Err(format!("cannot create the window: {e}")));
            return;
        }
    };

    let webview_builder = WebViewBuilder::new()
        .with_custom_protocol("quartz".into(), move |_id, request| serve(&root, &request))
        .with_ipc_handler(move |request| {
            // The receiver is gone when the script dropped the window: nothing to tell.
            let _ = inbox.send(request.into_body());
        })
        // wry maps this to `http://quartz.localhost/` on Windows (WebView2).
        .with_url("quartz://localhost/index.html");

    #[cfg(any(target_os = "windows", target_os = "macos"))]
    let webview = webview_builder.build(&window);
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        match window.default_vbox() {
            Some(vbox) => webview_builder.build_gtk(vbox),
            None => {
                let _ = ready.send(Err("the window has no GTK container".into()));
                return;
            }
        }
    };
    let webview = match webview {
        Ok(webview) => webview,
        Err(e) => {
            let _ = ready.send(Err(format!("cannot create the WebView: {e}")));
            return;
        }
    };

    if ready.send(Ok(event_loop.create_proxy())).is_err() {
        return; // `open` gave up waiting
    }

    // `run_return`, not `run`: `run` never returns and ends the whole process.
    event_loop.run_return(|event, _target, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(UiEvent::Eval(script)) => {
                let _ = webview.evaluate_script(&script);
            }
            Event::UserEvent(UiEvent::Close)
            | Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => *control_flow = ControlFlow::Exit,
            _ => {}
        }
    });
    // The webview and the window drop here, before the flag says "closed".
}

/// Answers a request of the `quartz` protocol with a file under `root`.
fn serve(root: &Path, request: &Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let respond = |status: u16, mime: &str, body: Vec<u8>| {
        Response::builder()
            .status(status)
            .header(CONTENT_TYPE, mime)
            // The page is local; do not let it be cached across edits of the UI.
            .header("Cache-Control", "no-store")
            .body(Cow::Owned(body))
            .expect("a response with valid headers")
    };
    let Some(file) = resolve(root, request.uri().path()) else {
        return respond(404, "text/plain; charset=utf-8", b"not found".to_vec());
    };
    match std::fs::read(&file) {
        Ok(bytes) => respond(200, mime_for(&file), bytes),
        Err(_) => respond(404, "text/plain; charset=utf-8", b"not found".to_vec()),
    }
}

/// The file a URL path names, if it is a file inside `root` (already canonical).
/// `/` is `index.html`. Anything that climbs out of `root` is refused, whether by `..`, a
/// drive letter, or a symlink (the canonical path is checked, not only the text).
fn resolve(root: &Path, url_path: &str) -> Option<PathBuf> {
    let decoded = percent_decode(url_path)?;
    let relative = decoded.trim_start_matches('/');
    let relative = if relative.is_empty() { "index.html" } else { relative };
    if relative.contains('\\') || relative.contains('\0') {
        return None;
    }
    let mut candidate = root.to_path_buf();
    for component in Path::new(relative).components() {
        match component {
            Component::Normal(part) => candidate.push(part),
            _ => return None, // `..`, `.`, a root or a drive prefix
        }
    }
    let canonical = std::fs::canonicalize(candidate).ok()?;
    (canonical.starts_with(root) && canonical.is_file()).then_some(canonical)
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
/// when the user cancelled. The dialog runs on a worker thread (`run_async`), so the coroutines of
/// the program, the pump among them, keep running while it is open. (Where a coroutine cannot wait,
/// say in a `Drop` hook, the call simply blocks.)
#[colibri::export]
pub fn pick_folder(cx: &mut colibri::Ctx, title: &str) -> Option<String> {
    let title = title.to_string();
    cx.run_async(move || {
        rfd::FileDialog::new()
            .set_title(title)
            .pick_folder()
            .map(|p| p.to_string_lossy().into_owned())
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
    m.add_fn(pick_folder::export)?;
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
        assert!(resolve(&root, "/../etc/passwd").is_none());
        assert!(resolve(&root, "/%2e%2e/x").is_none());
        assert!(resolve(&root, "/a\\b").is_none());
    }
}
