//! Colibri code inside notes: the `Runner`.
//!
//! A `Runner` runs Colibri source in a fresh `colibri_runtime::Vm` of its own (never the app's VM),
//! on a thread of its own, and reports what happens as JSON events that Colibri collects with
//! `poll()`, like the window's messages and the watcher's batches:
//!
//! - `{"id":"..","kind":"stdout","text":".."}` (and `"stderr"`) as output arrives, in chunks about 30 ms apart,
//! - `{"id":"..","kind":"result","text":".."}` the value an expression of the console gave,
//! - `{"id":"..","kind":"done","ok":true,"ms":12.5}` or `..,"ok":false,"error":"..","line":3,..}` at the end.
//!
//! What a script may do is decided here, not by trust: it gets the pure part of the standard library
//! (`math`, `str`, `json`, `regex`, `rand`, `path`, `datetime`, `hash`, ... but no `fs`, `os`, `process`,
//! `http`, `net`: those need capabilities that are never granted) and a `vault` module, scoped to
//! the vault's folder. A run ends by itself after a wall-clock timeout, after 256 MiB of memory
//! or 1 MiB of output, or when `cancel` is called.
//!
//! The console (`repl_eval`) is a session: a Vm that lives between entries and keeps the definitions
//! and values, the way `colibri repl` does.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use colibri_runtime as colibri;

/// The memory limit of a run needs the counting allocator to be the program's allocator.
#[global_allocator]
static ALLOC: colibri::CountingAlloc<std::alloc::System> = colibri::CountingAlloc(std::alloc::System);

/// What one run (or the console's Vm) may hold.
const MEMORY_LIMIT: u64 = 256 * 1024 * 1024;
/// Output beyond this ends the run (a script printing in a loop would flood the page).
const OUTPUT_LIMIT: usize = 1024 * 1024;
/// Runs at the same time (each is a thread and a Vm).
const MAX_RUNS: usize = 4;
/// The Rust stack of a run's thread; Colibri calls live on the heap, host calls need some.
const STACK_SIZE: usize = 128 * 1024 * 1024;
/// How often a run's output is handed on, and how often the watchdog looks at the clock and the cancel flag.
const TICK: Duration = Duration::from_millis(30);
/// The most a file the script reads may hold.
const MAX_READ: u64 = 32 * 1024 * 1024;
/// The most notes `vault.list` gives.
const MAX_LIST: usize = 200_000;
/// A step budget as a second line of defence behind the clock (steps are not time). It has to stay
/// well above what the VM runs in a second on a fast machine, or a busy loop runs out of steps before
/// it reaches the timeout.
const STEPS_PER_SECOND: u64 = 4_000_000_000;

// ---------------------------------------------------------------------------------------------
// The class Colibri sees
// ---------------------------------------------------------------------------------------------

/// What the vault module of a run may touch; the console changes it between entries.
struct VaultCfg {
    /// The vault folder (canonical), none when no vault is open.
    root: Option<PathBuf>,
    allow_write: bool,
    /// Where the `app` module's calls go (the same event stream as the output).
    events: Sender<String>,
    /// Who is running now and why: what the `event` and `app` modules answer from.
    ctx: RunCtx,
}

/// The context of a run: its id (the `app` events carry it), the event that started it (`event.name()`
/// and friends) and the clock's offset from UTC (`vault.today()`).
#[derive(Clone, Default)]
struct RunCtx {
    id: String,
    event: String,
    path: String,
    old_path: String,
    /// Seconds east of UTC.
    tz: i64,
    /// How many `app` calls this run made (a script in a loop must not flood the page).
    app_calls: u32,
}

/// The most `app.notify` / `app.status` / `app.open` calls one run may make.
const MAX_APP_CALLS: u32 = 50;

impl RunCtx {
    /// The context from the JSON text Colibri passes (`{"event":..,"path":..,"old_path":..,"tz":..}`); anything missing is empty.
    fn parse(id: &str, json: &str) -> RunCtx {
        let mut ctx = RunCtx { id: id.to_string(), ..RunCtx::default() };
        if let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(json) {
            let text = |k: &str| map.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
            ctx.event = text("event");
            ctx.path = text("path");
            ctx.old_path = text("old_path");
        }
        ctx
    }
}

type SharedCfg = Arc<Mutex<VaultCfg>>;

/// Why a run was stopped from outside.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Stop {
    Cancelled,
    TimedOut,
    Output,
}

/// The state of a run that `cancel` reaches.
struct Control {
    cancelled: AtomicBool,
}

type Running = Arc<Mutex<HashMap<String, Arc<Control>>>>;

/// A message to the console's thread.
enum SessionMsg {
    Eval { id: String, input: String, timeout: Duration, control: Arc<Control> },
    Reset,
}

/// Runs Colibri source for the notes. Holds no Vm itself: every run builds one on its own thread.
#[colibri::export]
pub struct Runner {
    events_tx: Sender<String>,
    events: Receiver<String>,
    running: Running,
    /// The console's thread, started by the first `repl_eval`.
    session: Mutex<Option<(Sender<SessionMsg>, SharedCfg)>>,
    /// Seconds east of UTC, for `vault.today()`.
    tz: Arc<AtomicI64>,
}

#[colibri::export]
impl Runner {
    /// A runner with nothing running.
    pub fn start() -> Runner {
        let (events_tx, events) = mpsc::channel();
        Runner { events_tx, events, running: Arc::default(), session: Mutex::new(None), tz: Arc::default() }
    }

    /// Tells the runner how far the user's clock is from UTC (seconds east), so that `vault.today()` is the local date.
    pub fn set_timezone(&self, seconds_east: i64) {
        self.tz.store(seconds_east.clamp(-18 * 3600, 18 * 3600), Ordering::SeqCst);
    }

    /// Queues `source` as a program in a new Vm and returns at once. `id` names the run in the events
    /// (an `err` when a run with this id is still going, or four runs are). `vault_root` is the vault
    /// folder the `vault` module works in (empty for none); `timeout_secs` is the wall-clock limit;
    /// `allow_write` lets `vault.write` work.
    pub fn run(
        &self,
        id: &str,
        source: &str,
        vault_root: &str,
        timeout_secs: i64,
        allow_write: bool,
    ) -> Result<(), String> {
        self.run_script(id, source, vault_root, timeout_secs, allow_write, "{\"event\":\"block\"}")
    }

    /// Like `run`, for a vault script: `context` is JSON text with what started it (`{"event":"note.saved",
    /// "path":"Note.md","old_path":""}`: what `event.name()`, `event.path()` and `event.old_path()` answer); every field may be left out. Its `app` calls arrive as
    /// `{"id":..,"kind":"app","action":"notify"|"status"|"open","text":..}` events.
    pub fn run_script(
        &self,
        id: &str,
        source: &str,
        vault_root: &str,
        timeout_secs: i64,
        allow_write: bool,
        context: &str,
    ) -> Result<(), String> {
        let control = self.register(id)?;
        let mut ctx = RunCtx::parse(id, context);
        ctx.tz = self.tz.load(Ordering::SeqCst);
        let cfg = new_cfg(vault_root, allow_write, &self.events_tx, ctx);
        let timeout = timeout_of(timeout_secs);
        let (id, source) = (id.to_string(), source.to_string());
        let (events, running) = (self.events_tx.clone(), self.running.clone());
        let spawned = std::thread::Builder::new().name("quartz-run".into()).stack_size(STACK_SIZE).spawn({
            let id = id.clone();
            move || {
                let started = Instant::now();
                let out = Sink::new();
                let err = Sink::new();
                let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let mut vm = match build_vm(&cfg, &out, &err) {
                        Ok(vm) => vm,
                        Err(message) => return Outcome::failed(message),
                    };
                    let stop = vm.stop_handle();
                    vm.set_instruction_budget(Some(STEPS_PER_SECOND.saturating_mul(timeout.as_secs().max(1))));
                    let watch = Watch::start(&id, &control, &stop, timeout, &out, &err, &events);
                    let result = exec_program(&mut vm, &source, &stop);
                    let reason = watch.finish(&out, &err);
                    drop(vm);
                    Outcome::from(result, reason, timeout)
                }));
                let outcome = outcome.unwrap_or_else(|_| Outcome::failed("the Colibri run crashed".into()));
                finish(&id, &events, &out, &err, &outcome, started);
                running.lock().unwrap_or_else(|p| p.into_inner()).remove(&id);
            }
        });
        if let Err(e) = spawned {
            self.running.lock().unwrap_or_else(|p| p.into_inner()).remove(&id);
            return Err(format!("cannot start a thread for the run: {e}"));
        }
        Ok(())
    }

    /// Evaluates one console entry in the session (state is kept from entry to entry): declarations
    /// are kept, statements run, an expression's value comes as a `result` event. The events carry
    /// `id`. Entries are queued, one at a time, in order.
    pub fn repl_eval(
        &self,
        id: &str,
        input: &str,
        vault_root: &str,
        timeout_secs: i64,
        allow_write: bool,
    ) -> Result<(), String> {
        let control = self.register(id)?;
        let timeout = timeout_of(timeout_secs);
        let sender = {
            let mut session = self.session.lock().unwrap_or_else(|p| p.into_inner());
            if session.is_none() {
                match self.start_session(vault_root, allow_write) {
                    Ok(started) => *session = Some(started),
                    Err(e) => {
                        self.running.lock().unwrap_or_else(|p| p.into_inner()).remove(id);
                        return Err(e);
                    }
                }
            }
            let (tx, cfg) = session.as_ref().expect("the session was just started");
            set_cfg(cfg, vault_root, allow_write);
            cfg.lock().unwrap_or_else(|p| p.into_inner()).ctx.tz = self.tz.load(Ordering::SeqCst);
            tx.clone()
        };
        let msg = SessionMsg::Eval { id: id.to_string(), input: input.to_string(), timeout, control };
        if sender.send(msg).is_err() {
            self.running.lock().unwrap_or_else(|p| p.into_inner()).remove(id);
            *self.session.lock().unwrap_or_else(|p| p.into_inner()) = None;
            return Err("the console stopped; try again".into());
        }
        Ok(())
    }

    /// Forgets everything the console defined: the next entry starts a new session.
    pub fn repl_reset(&self) {
        let session = self.session.lock().unwrap_or_else(|p| p.into_inner());
        if let Some((tx, _)) = session.as_ref() {
            let _ = tx.send(SessionMsg::Reset);
        }
    }

    /// Asks the run (or console entry) `id` to stop; it ends with `ok:false` "stopped" within about 30 ms
    /// (a program in a host call that waits ends when the call returns). Does nothing for an id that is not running.
    pub fn cancel(&self, id: &str) {
        if let Some(control) = self.running.lock().unwrap_or_else(|p| p.into_inner()).get(id) {
            control.cancelled.store(true, Ordering::SeqCst);
        }
    }

    /// Whether the run `id` has not finished.
    pub fn is_running(&self, id: &str) -> bool {
        self.running.lock().unwrap_or_else(|p| p.into_inner()).contains_key(id)
    }

    /// The next event (a JSON object), or `none`. Never waits.
    pub fn poll(&self) -> Option<String> {
        self.events.try_recv().ok()
    }
}

impl Runner {
    fn register(&self, id: &str) -> Result<Arc<Control>, String> {
        if id.is_empty() {
            return Err("a run needs an id".into());
        }
        let mut running = self.running.lock().unwrap_or_else(|p| p.into_inner());
        if running.contains_key(id) {
            return Err(format!("`{id}` is still running"));
        }
        // The console is one thread and queues its entries; it does not count as a parallel run.
        let runs = running.keys().filter(|k| !k.starts_with("repl")).count();
        if !id.starts_with("repl") && runs >= MAX_RUNS {
            return Err(format!("{MAX_RUNS} runs are going already; stop one first"));
        }
        let control = Arc::new(Control { cancelled: AtomicBool::new(false) });
        running.insert(id.to_string(), control.clone());
        Ok(control)
    }

    fn start_session(&self, vault_root: &str, allow_write: bool) -> Result<(Sender<SessionMsg>, SharedCfg), String> {
        let (tx, rx) = mpsc::channel::<SessionMsg>();
        let cfg = new_cfg(vault_root, allow_write, &self.events_tx, RunCtx { event: "console".into(), ..RunCtx::default() });
        let thread_cfg = cfg.clone();
        let (events, running) = (self.events_tx.clone(), self.running.clone());
        std::thread::Builder::new()
            .name("quartz-console".into())
            .stack_size(STACK_SIZE)
            .spawn(move || session_thread(rx, thread_cfg, events, running))
            .map_err(|e| format!("cannot start the console: {e}"))?;
        Ok((tx, cfg))
    }
}

fn timeout_of(secs: i64) -> Duration {
    Duration::from_secs(secs.clamp(1, 600) as u64)
}

// ---------------------------------------------------------------------------------------------
// Building the Vm and running a program
// ---------------------------------------------------------------------------------------------

fn build_vm(cfg: &SharedCfg, out: &Sink, err: &Sink) -> Result<colibri::Vm, String> {
    let mut vm = colibri::Vm::builder()
        .stdout(Box::new(out.clone()))
        .native_stack_budget(STACK_SIZE - 16 * 1024 * 1024)
        .memory_limit(MEMORY_LIMIT)
        .build();
    // No capability is granted: `fs`, `os`, `process`, `http`, `net` and the wall clock fail to check.
    colibri_std::install(&mut vm).map_err(|e| format!("cannot set up the standard library: {e:?}"))?;
    colibri_std::set_stderr(&mut vm, Box::new(err.clone()));
    register_vault(&mut vm, cfg).map_err(|e| format!("cannot set up the vault module: {e:?}"))?;
    Ok(vm)
}

/// Loads `source` (which runs its top-level statements), calls `fn main()` if there is one, then lets
/// the coroutines it started run to the end, looking at `stop` between ticks.
fn exec_program(vm: &mut colibri::Vm, source: &str, stop: &Arc<AtomicBool>) -> Result<(), colibri::Error> {
    vm.load_source("code", source)?;
    vm.run_main()?;
    settle(vm, stop)
}

fn settle(vm: &mut colibri::Vm, stop: &Arc<AtomicBool>) -> Result<(), colibri::Error> {
    let flag = stop.clone();
    let result = vm.run_event_loop_watching(0.001, 0.02, move |_| {
        if flag.load(Ordering::SeqCst) {
            Err(colibri::Error::Internal("stopped".into()))
        } else {
            Ok(())
        }
    });
    if result.is_err() {
        vm.cancel_coroutines();
    }
    result
}

/// How a run ended, for the `done` event.
struct Outcome {
    ok: bool,
    error: String,
    line: Option<u32>,
}

impl Outcome {
    fn ok() -> Outcome {
        Outcome { ok: true, error: String::new(), line: None }
    }

    fn failed(error: String) -> Outcome {
        Outcome { ok: false, error, line: None }
    }

    fn from(result: Result<(), colibri::Error>, reason: Option<Stop>, timeout: Duration) -> Outcome {
        let Err(e) = result else { return Outcome::ok() };
        let line = error_line(&e);
        let text = match (reason, &e) {
            (Some(Stop::Cancelled), _) => "stopped".to_string(),
            (Some(Stop::TimedOut), _) => format!("stopped: it ran for more than {} s (the run timeout)", timeout.as_secs()),
            (Some(Stop::Output), _) => format!("stopped: it printed more than {} KiB", OUTPUT_LIMIT / 1024),
            (None, colibri::Error::BudgetExhausted { .. }) => {
                format!("stopped: it ran out of steps\n{}", e.render(false))
            }
            _ => e.render(false),
        };
        let text = if line.is_some() && reason.is_some() { format!("{text} (at line {})", line.unwrap_or(0)) } else { text };
        Outcome { ok: false, error: text.trim_end().to_string(), line }
    }
}

/// The line (1-based, in the source the script was given) an error points at.
fn error_line(e: &colibri::Error) -> Option<u32> {
    match e {
        colibri::Error::Panic { location, .. }
        | colibri::Error::BudgetExhausted { location, .. }
        | colibri::Error::MemoryLimit { location, .. } => location.as_ref().map(|l| l.line),
        colibri::Error::Compile(report) => report
            .diagnostics
            .iter()
            .find(|d| d.is_error())
            .map(|d| report.sources.line_col(d.span.file, d.span.start).0),
        _ => None,
    }
}

/// Hands on the last output and sends the `done` event.
fn finish(id: &str, events: &Sender<String>, out: &Sink, err: &Sink, outcome: &Outcome, started: Instant) {
    out.flush_to(id, "stdout", events);
    err.flush_to(id, "stderr", events);
    let ms = started.elapsed().as_secs_f64() * 1000.0;
    let mut json = format!("{{\"id\":{},\"kind\":\"done\",\"ok\":{},\"ms\":{:.1}", jstr(id), outcome.ok, ms);
    if !outcome.ok {
        json.push_str(&format!(",\"error\":{}", jstr(&outcome.error)));
        if let Some(line) = outcome.line {
            json.push_str(&format!(",\"line\":{line}"));
        }
    }
    json.push('}');
    let _ = events.send(json);
}

// ---------------------------------------------------------------------------------------------
// Output, and the watchdog that hands it on and enforces the clock
// ---------------------------------------------------------------------------------------------

#[derive(Default)]
struct SinkBuf {
    /// Bytes not handed on yet (may end in the middle of a character).
    data: Vec<u8>,
    total: usize,
    overflow: bool,
}

/// A writer for `print`: collects bytes until the watchdog (or the end) hands them on as an event.
#[derive(Clone, Default)]
struct Sink(Arc<Mutex<SinkBuf>>);

impl Sink {
    fn new() -> Sink {
        Sink::default()
    }

    fn overflowed(&self) -> bool {
        self.0.lock().unwrap_or_else(|p| p.into_inner()).overflow
    }

    /// Sends what is collected as one event (a partial character at the end waits for its rest).
    fn flush_to(&self, id: &str, kind: &str, events: &Sender<String>) {
        let text = {
            let mut buf = self.0.lock().unwrap_or_else(|p| p.into_inner());
            if buf.data.is_empty() {
                return;
            }
            let valid = match std::str::from_utf8(&buf.data) {
                Ok(_) => buf.data.len(),
                Err(e) if e.error_len().is_none() => e.valid_up_to(),
                Err(_) => buf.data.len(),
            };
            let rest = buf.data.split_off(valid);
            let chunk = std::mem::replace(&mut buf.data, rest);
            String::from_utf8_lossy(&chunk).into_owned()
        };
        if !text.is_empty() {
            let _ = events.send(format!("{{\"id\":{},\"kind\":\"{kind}\",\"text\":{}}}", jstr(id), jstr(&text)));
        }
    }
}

impl Write for Sink {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        let mut buf = self.0.lock().unwrap_or_else(|p| p.into_inner());
        if buf.total + bytes.len() > OUTPUT_LIMIT {
            buf.overflow = true;
            return Ok(bytes.len());
        }
        buf.total += bytes.len();
        buf.data.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// The thread beside a run: every 30 ms it hands on the output, stops the run when it was cancelled,
/// ran out of time or printed too much.
struct Watch {
    done: Sender<()>,
    handle: JoinHandle<()>,
    reason: Arc<Mutex<Option<Stop>>>,
}

impl Watch {
    fn start(
        id: &str,
        control: &Arc<Control>,
        stop: &Arc<AtomicBool>,
        timeout: Duration,
        out: &Sink,
        err: &Sink,
        events: &Sender<String>,
    ) -> Watch {
        let (done, rx) = mpsc::channel::<()>();
        let reason = Arc::new(Mutex::new(None));
        let (id, control, stop, out, err, events, why) =
            (id.to_string(), control.clone(), stop.clone(), out.clone(), err.clone(), events.clone(), reason.clone());
        let started = Instant::now();
        let handle = std::thread::spawn(move || {
            loop {
                match rx.recv_timeout(TICK) {
                    Err(RecvTimeoutError::Timeout) => {}
                    _ => return,
                }
                out.flush_to(&id, "stdout", &events);
                err.flush_to(&id, "stderr", &events);
                let mut why = why.lock().unwrap_or_else(|p| p.into_inner());
                if why.is_none() {
                    let found = if control.cancelled.load(Ordering::SeqCst) {
                        Some(Stop::Cancelled)
                    } else if started.elapsed() >= timeout {
                        Some(Stop::TimedOut)
                    } else if out.overflowed() || err.overflowed() {
                        Some(Stop::Output)
                    } else {
                        None
                    };
                    if found.is_some() {
                        *why = found;
                        stop.store(true, Ordering::SeqCst);
                    }
                }
            }
        });
        Watch { done, handle, reason }
    }

    /// Ends the watchdog; why it stopped the run, if it did.
    fn finish(self, _out: &Sink, _err: &Sink) -> Option<Stop> {
        let _ = self.done.send(());
        let _ = self.handle.join();
        let reason = *self.reason.lock().unwrap_or_else(|p| p.into_inner());
        reason
    }
}

// ---------------------------------------------------------------------------------------------
// The `vault` module
// ---------------------------------------------------------------------------------------------

fn new_cfg(vault_root: &str, allow_write: bool, events: &Sender<String>, ctx: RunCtx) -> SharedCfg {
    let cfg = Arc::new(Mutex::new(VaultCfg { root: None, allow_write, events: events.clone(), ctx }));
    set_cfg(&cfg, vault_root, allow_write);
    cfg
}

fn set_cfg(cfg: &SharedCfg, vault_root: &str, allow_write: bool) {
    let root = if vault_root.is_empty() { None } else { std::fs::canonicalize(vault_root).ok().filter(|p| p.is_dir()) };
    let mut cfg = cfg.lock().unwrap_or_else(|p| p.into_inner());
    cfg.root = root;
    cfg.allow_write = allow_write;
}

fn register_vault(vm: &mut colibri::Vm, cfg: &SharedCfg) -> Result<(), colibri::Error> {
    let mut m = vm.module("vault");
    let c = cfg.clone();
    m.register_fn_named("read", ["path"], move |path: String| -> Result<String, String> {
        let path = path.as_str();
        let root = root_of(&c)?;
        let file = resolve(&root, path, false)?;
        let meta = std::fs::metadata(&file).map_err(|e| format!("cannot read `{path}`: {}", reason(&e)))?;
        if !meta.is_file() {
            return Err(format!("`{path}` is not a file"));
        }
        if meta.len() > MAX_READ {
            return Err(format!("`{path}` is larger than {} MiB", MAX_READ / 1024 / 1024));
        }
        let bytes = std::fs::read(&file).map_err(|e| format!("cannot read `{path}`: {}", reason(&e)))?;
        String::from_utf8(bytes).map_err(|_| format!("`{path}` is not UTF-8 text"))
    })?;
    let c = cfg.clone();
    m.register_fn_named("write", ["path", "text"], move |path: String, text: String| -> Result<(), String> {
        let path = path.as_str();
        let (root, allowed) = {
            let cfg = c.lock().unwrap_or_else(|p| p.into_inner());
            (cfg.root.clone().ok_or("no vault is open")?, cfg.allow_write)
        };
        if !allowed {
            return Err("writing to the vault from code is turned off (Settings > Colibri)".into());
        }
        let file = resolve(&root, path, true)?;
        if file.is_dir() {
            return Err(format!("`{path}` is a folder"));
        }
        if let Some(parent) = file.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("cannot create the folder of `{path}`: {}", reason(&e)))?;
            // A link made in between must not lead out.
            let canon = std::fs::canonicalize(parent).map_err(|e| e.to_string())?;
            if !canon.starts_with(&root) {
                return Err(format!("`{path}` is outside the vault"));
            }
        }
        write_atomic(&file, text.as_bytes()).map_err(|e| format!("cannot write `{path}`: {}", reason(&e)))
    })?;
    let c = cfg.clone();
    m.register_fn_named("list", ["folder"], move |folder: String| -> Result<Vec<String>, String> {
        let folder = folder.as_str();
        let root = root_of(&c)?;
        let start = resolve(&root, folder, false)?;
        if !start.is_dir() {
            return Err(format!("`{folder}` is not a folder"));
        }
        let mut found = Vec::new();
        walk(&start, &root, &mut found)?;
        found.sort();
        Ok(found)
    })?;
    let c = cfg.clone();
    m.register_fn_named("exists", ["path"], move |path: String| -> bool {
        let Ok(root) = root_of(&c) else { return false };
        resolve(&root, &path, false).map(|p| p.exists()).unwrap_or(false)
    })?;
    let c = cfg.clone();
    m.register_fn_named("root", [], move || -> String {
        // Empty when no vault is open.
        let root = root_of(&c).unwrap_or_default();
        root.to_string_lossy().replace('\\', "/").trim_start_matches("//?/").to_string()
    })?;
    // The wall clock is a capability scripts do not have; the date matters in notes.
    m.register_fn_named("now", [], || -> i64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
    })?;
    // Today's date where the user is (the page tells the app its UTC offset).
    let c = cfg.clone();
    m.register_fn_named("today", [], move || -> String {
        let tz = c.lock().unwrap_or_else(|p| p.into_inner()).ctx.tz;
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
        civil_date(now + tz)
    })?;
    register_script_api(vm, cfg)
}

/// `YYYY-MM-DD` of a unix time already shifted to local time.
fn civil_date(local_secs: i64) -> String {
    let days = local_secs.div_euclid(86_400);
    // Howard Hinnant's days-to-civil.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

/// The `event` module (what started this run) and the `app` module (what a script may ask of the page).
fn register_script_api(vm: &mut colibri::Vm, cfg: &SharedCfg) -> Result<(), colibri::Error> {
    let c = cfg.clone();
    let mut m = vm.module("event");
    m.register_fn_named("name", [], move || -> String { c.lock().unwrap_or_else(|p| p.into_inner()).ctx.event.clone() })?;
    let c = cfg.clone();
    m.register_fn_named("path", [], move || -> Option<String> {
        let path = c.lock().unwrap_or_else(|p| p.into_inner()).ctx.path.clone();
        if path.is_empty() { None } else { Some(path) }
    })?;
    let c = cfg.clone();
    m.register_fn_named("old_path", [], move || -> Option<String> {
        let path = c.lock().unwrap_or_else(|p| p.into_inner()).ctx.old_path.clone();
        if path.is_empty() { None } else { Some(path) }
    })?;
    let mut m = vm.module("app");
    for (name, action) in [("notify", "notify"), ("status", "status"), ("open", "open")] {
        let c = cfg.clone();
        m.register_fn_named(name, ["text"], move |text: String| {
            let mut cfg = c.lock().unwrap_or_else(|p| p.into_inner());
            cfg.ctx.app_calls += 1;
            if cfg.ctx.app_calls > MAX_APP_CALLS {
                return;
            }
            let json = format!(
                "{{\"id\":{},\"kind\":\"app\",\"action\":\"{action}\",\"text\":{}}}",
                jstr(&cfg.ctx.id),
                jstr(&text)
            );
            let _ = cfg.events.send(json);
        })?;
    }
    Ok(())
}

/// The interface (`.cbi`) text of each module the runner adds to the standard library, as `(module, text)`:
/// what the completion server is told about.
pub(crate) fn interface_texts() -> Result<Vec<(String, String)>, String> {
    let (tx, _rx) = mpsc::channel();
    let cfg = new_cfg("", true, &tx, RunCtx::default());
    let mut vm = colibri::Vm::builder().build();
    register_vault(&mut vm, &cfg).map_err(|e| format!("cannot describe the vault module: {e:?}"))?;
    Ok(["vault", "event", "app"].iter().map(|name| (name.to_string(), vm.module(name).interface_text())).collect())
}

fn root_of(cfg: &SharedCfg) -> Result<PathBuf, String> {
    cfg.lock().unwrap_or_else(|p| p.into_inner()).root.clone().ok_or_else(|| "no vault is open".to_string())
}

fn reason(e: &std::io::Error) -> String {
    match e.kind() {
        std::io::ErrorKind::NotFound => "no such file".into(),
        std::io::ErrorKind::PermissionDenied => "permission denied".into(),
        _ => e.to_string(),
    }
}

/// The parts of a vault-relative path (`/` separated): refused when it is absolute, climbs out, or
/// goes through a dot folder (`.colibri`, `.trash`, `.git`).
fn parts_of(rel: &str) -> Result<Vec<&str>, String> {
    if rel.contains('\0') || rel.contains('\\') {
        return Err(format!("`{rel}`: vault paths use `/` and no special characters"));
    }
    if rel.starts_with('/') {
        return Err(format!("`{rel}`: vault paths are relative to the vault's folder"));
    }
    let mut parts = Vec::new();
    for part in rel.split('/') {
        match part {
            "" | "." => {}
            ".." => return Err(format!("`{rel}` is outside the vault")),
            p if p.starts_with('.') => return Err(format!("`{rel}`: folders and files that start with `.` are off limits")),
            p if p.contains(':') => return Err(format!("`{rel}` is outside the vault")),
            p => parts.push(p),
        }
    }
    Ok(parts)
}

/// The place `rel` names inside `root` (canonical). The deepest part that exists is checked for links
/// that lead out of the vault or into a dot folder. With `for_write` the file need not exist yet.
fn resolve(root: &Path, rel: &str, for_write: bool) -> Result<PathBuf, String> {
    let parts = parts_of(rel)?;
    if for_write && parts.is_empty() {
        return Err("a file name is needed".into());
    }
    let mut candidate = root.to_path_buf();
    candidate.extend(&parts);
    // Canonicalise the deepest ancestor that exists (the file itself when it does).
    let mut existing = candidate.clone();
    while !existing.exists() {
        if !existing.pop() || existing.as_os_str().len() < root.as_os_str().len() {
            return Err(format!("`{rel}` is outside the vault"));
        }
    }
    let canon = std::fs::canonicalize(&existing).map_err(|e| format!("`{rel}`: {}", reason(&e)))?;
    let inside = canon.strip_prefix(root).map_err(|_| format!("`{rel}` is outside the vault"))?;
    if inside.components().any(|c| c.as_os_str().to_string_lossy().starts_with('.')) {
        return Err(format!("`{rel}`: folders and files that start with `.` are off limits"));
    }
    if !for_write && !candidate.exists() {
        return Err(format!("cannot read `{rel}`: no such file"));
    }
    Ok(candidate)
}

/// `<name>.quartz-tmp`, then rename: the watcher ignores the temporary file, and a crash never leaves half a note.
fn write_atomic(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut name = file.file_name().unwrap_or_default().to_os_string();
    name.push(".quartz-tmp");
    let tmp = file.with_file_name(name);
    let result = std::fs::write(&tmp, bytes).and_then(|_| std::fs::rename(&tmp, file));
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// Collects the `.md` files below `dir` as vault paths; dot entries and links are skipped.
fn walk(dir: &Path, root: &Path, found: &mut Vec<String>) -> Result<(), String> {
    let entries = std::fs::read_dir(dir).map_err(|e| format!("cannot list a folder: {}", reason(&e)))?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() {
            walk(&entry.path(), root, found)?;
        } else if kind.is_file() && name.to_lowercase().ends_with(".md") {
            if let Ok(rel) = entry.path().strip_prefix(root) {
                let parts: Vec<String> = rel.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
                found.push(parts.join("/"));
            }
            if found.len() >= MAX_LIST {
                return Err(format!("more than {MAX_LIST} notes"));
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// JSON text
// ---------------------------------------------------------------------------------------------

/// `text` as a JSON string literal.
fn jstr(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

// ---------------------------------------------------------------------------------------------
// The console
// ---------------------------------------------------------------------------------------------

fn session_thread(rx: Receiver<SessionMsg>, cfg: SharedCfg, events: Sender<String>, running: Running) {
    let out = Sink::new();
    let err = Sink::new();
    let mut session: Option<repl::Session> = None;
    for msg in rx {
        match msg {
            SessionMsg::Reset => session = None,
            SessionMsg::Eval { id, input, timeout, control } => {
                let started = Instant::now();
                let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    if session.is_none() {
                        match repl::Session::new(&cfg, &out, &err) {
                            Ok(s) => session = Some(s),
                            Err(e) => return Outcome::failed(e),
                        }
                    }
                    let s = session.as_mut().expect("the session exists");
                    {
                        let mut c = cfg.lock().unwrap_or_else(|p| p.into_inner());
                        c.ctx.id = id.clone();
                        c.ctx.app_calls = 0;
                    }
                    s.stop.store(false, Ordering::SeqCst);
                    let watch = Watch::start(&id, &control, &s.stop, timeout, &out, &err, &events);
                    s.vm.set_instruction_budget(Some(STEPS_PER_SECOND.saturating_mul(timeout.as_secs().max(1))));
                    let result = s.eval(&input);
                    let reason = watch.finish(&out, &err);
                    s.stop.store(false, Ordering::SeqCst);
                    match result {
                        repl::Eval::Value(text) => {
                            out.flush_to(&id, "stdout", &events);
                            let _ = events.send(format!("{{\"id\":{},\"kind\":\"result\",\"text\":{}}}", jstr(&id), jstr(&text)));
                            Outcome::ok()
                        }
                        repl::Eval::Done => Outcome::ok(),
                        repl::Eval::Failed { text, line, error } => match (reason, error) {
                            (Some(_), Some(e)) => Outcome::from(Err(e), reason, timeout),
                            _ => Outcome { ok: false, error: text, line },
                        },
                    }
                }));
                let outcome = outcome.unwrap_or_else(|_| {
                    session = None;
                    Outcome::failed("the console crashed and was reset".into())
                });
                finish(&id, &events, &out, &err, &outcome, started);
                running.lock().unwrap_or_else(|p| p.into_inner()).remove(&id);
            }
        }
    }
}

/// The console's session: `colibri repl`'s approach (`crates/colibri-cli/src/repl.rs`) on the embedding API.
/// The session is one growing program: every declaration and module-level binding entered so far is kept
/// as text; an entry is checked together with all of them (`Vm::session_check`) and put to work in the
/// running Vm (`Vm::session_commit`), which keeps the values and runs only the new code.
mod repl {
    use super::*;
    use colibri_syntax::ast::{BindKind, ItemKind, PatKind, StmtKind, TopLevel};
    use colibri_syntax::{FileId, parse_file};

    /// The module-level value that holds the result of an expression entry.
    const LAST: &str = "__last";

    pub enum Eval {
        /// An expression's value and type: `= 2 : int`.
        Value(String),
        Done,
        Failed {
            text: String,
            line: Option<u32>,
            /// The error itself when it came from running (not from checking), so a stop reads right.
            error: Option<colibri::Error>,
        },
    }

    #[derive(Clone)]
    struct Item {
        key: Option<String>,
        text: String,
        /// Typed in the entry being checked.
        new: bool,
    }

    struct Parts {
        items: Vec<Item>,
        script: String,
        expr: Option<String>,
        statements: usize,
    }

    struct Built {
        source: String,
        /// `(start in source, end in source, start in shown)`.
        segments: Vec<(usize, usize, usize)>,
        shown: String,
    }

    pub struct Session {
        pub vm: colibri::Vm,
        pub stop: Arc<AtomicBool>,
        items: Vec<Item>,
        entries: u32,
        last_tick: Instant,
    }

    impl Session {
        pub fn new(cfg: &SharedCfg, out: &Sink, err: &Sink) -> Result<Session, String> {
            let mut vm = build_vm(cfg, out, err)?;
            let stop = vm.stop_handle();
            vm.session_start().map_err(|e| e.render(false))?;
            // The vault API is there from the first entry.
            let items = vec![Item { key: Some("import:import vault".into()), text: "import vault".into(), new: false }];
            Ok(Session { vm, stop, items, entries: 0, last_tick: Instant::now() })
        }

        /// One entry. It runs top to bottom like a script: an entry where a `let` follows a statement
        /// runs in pieces, so that the binding sees what the statement did; only the last piece shows
        /// its value, and a piece that fails stops the rest.
        pub fn eval(&mut self, text: &str) -> Eval {
            let mut result = Eval::Done;
            if !text.trim().is_empty() {
                let pieces = pieces(text);
                let last = pieces.len() - 1;
                for (i, piece) in pieces.into_iter().enumerate() {
                    result = self.eval_piece(piece, i == last);
                    if matches!(result, Eval::Failed { .. }) {
                        break;
                    }
                }
            }
            if matches!(result, Eval::Failed { .. }) {
                return result;
            }
            match self.settle() {
                Ok(()) => result,
                Err(e) => failed_with(e),
            }
        }

        /// Runs the coroutines that are due now, and keeps going while any is waiting (a `wait(1)`
        /// finishes in the entry that started it), looking at the stop flag.
        fn settle(&mut self) -> Result<(), colibri::Error> {
            self.last_tick = Instant::now();
            settle(&mut self.vm, &self.stop)
        }

        fn eval_piece(&mut self, text: &str, echo: bool) -> Eval {
            let mut parts = split(text);
            if !echo {
                parts.expr = None;
            }
            let mut items = self.items.clone();
            let mut replaced: Vec<String> = Vec::new();
            let mut reinit: Vec<String> = Vec::new();
            for item in std::mem::take(&mut parts.items) {
                let same = item.key.as_ref().and_then(|k| items.iter().position(|i| i.key.as_ref() == Some(k)));
                let Some(at) = same else {
                    items.push(item);
                    continue;
                };
                let key = item.key.clone().unwrap_or_default();
                if let Some(name) = key.strip_prefix("type:") {
                    return failed(format!("`{name}` is already defined; types cannot be redefined (reset the console to start over)"));
                }
                if key.starts_with("import:") {
                    continue;
                }
                if let Some(name) = key.strip_prefix("fn:") {
                    replaced.push(name.to_string());
                } else if let Some(name) = key.strip_prefix("val:") {
                    reinit.push(name.to_string());
                }
                items[at] = item;
            }
            // An expression entry: `let __last = (expr)` gives its type and value in one go.
            if let Some(expr) = &parts.expr {
                let mut with = items.clone();
                upsert(&mut with, last_item(expr, LAST));
                let built = build(&with, "");
                if let Ok(check) = self.vm.session_check(&built.source)
                    && !matches!(check.global_type(LAST).as_deref(), Some("()" | "!") | None)
                {
                    let mut reinit2 = reinit.clone();
                    reinit2.push(LAST.to_string());
                    if let Some(failure) = self.commit(check, &reinit2, &replaced) {
                        return failure;
                    }
                    self.items = with;
                    for item in &mut self.items {
                        item.new = false;
                    }
                    return match self.vm.session_display(LAST) {
                        Some((value, ty)) => Eval::Value(format!("= {value} : {ty}")),
                        None => Eval::Done,
                    };
                }
            }
            // Declarations and statements.
            let mut script = parts.script;
            let mut built = build(&items, &script);
            let mut check = match self.vm.session_check(&built.source) {
                Ok(c) => c,
                Err(e) => return self.compile_failure(&e, &built),
            };
            let mut entry_fn = false;
            if check.script_has_closures() {
                // The closures of the statements outlive the entry, so their code stays in the program
                // as a function that is never called again.
                let n = self.entries + 1;
                items.push(Item { key: None, text: format!("fn __entry_{n}() {{\n{}\n}}", locals_only(&script)), new: true });
                script = format!("__entry_{n}()");
                built = build(&items, &script);
                check = match self.vm.session_check(&built.source) {
                    Ok(c) => c,
                    Err(e) => return self.compile_failure(&e, &built),
                };
                entry_fn = true;
            }
            if let Some(failure) = self.commit(check, &reinit, &replaced) {
                return failure;
            }
            self.items = items;
            for item in &mut self.items {
                item.new = false;
            }
            if entry_fn {
                self.entries += 1;
            }
            Eval::Done
        }

        /// Puts a checked entry to work; the failure when it was not taken.
        fn commit(&mut self, check: colibri::SessionCheck, reinit: &[String], replaced: &[String]) -> Option<Eval> {
            let reinit: Vec<&str> = reinit.iter().map(String::as_str).collect();
            let replaced: Vec<&str> = replaced.iter().map(String::as_str).collect();
            match self.vm.session_commit(check, &reinit, &replaced) {
                Ok(()) => None,
                Err(colibri::SessionError::Conflict(why)) => Some(failed(why)),
                Err(colibri::SessionError::Failed(e)) => Some(failed_with(e)),
            }
        }

        fn compile_failure(&self, error: &colibri::Error, built: &Built) -> Eval {
            let colibri::Error::Compile(report) = error else {
                return failed_with(clone_error(error));
            };
            let errors: Vec<colibri::Diagnostic> = report.diagnostics.iter().filter(|d| d.is_error()).cloned().collect();
            let remapped = remapped(&report.sources, errors, built);
            let line = remapped
                .diagnostics
                .first()
                .map(|d| remapped.sources.line_col(d.span.file, d.span.start).0);
            Eval::Failed { text: remapped.render(false).trim_end().to_string(), line, error: None }
        }
    }

    fn failed(text: String) -> Eval {
        Eval::Failed { text, line: None, error: None }
    }

    fn failed_with(e: colibri::Error) -> Eval {
        Eval::Failed { text: e.render(false).trim_end().to_string(), line: error_line(&e), error: Some(e) }
    }

    /// A copy of an error that is not a compile error (only its text matters).
    fn clone_error(e: &colibri::Error) -> colibri::Error {
        colibri::Error::Internal(e.render(false))
    }

    /// `diagnostics` with their places moved into the text the user typed.
    fn remapped(sources: &colibri::SourceMap, diagnostics: Vec<colibri::Diagnostic>, built: &Built) -> colibri::Report {
        let mut sources = sources.clone();
        let shown = sources.add_file("<console>", built.shown.as_str());
        let all = sources.add_file("<session>", built.source.as_str());
        let session_file = (0..)
            .map(FileId)
            .take_while(|f| sources.contains(*f))
            .find(|f| sources.name(*f) == "<repl>" && *f != shown);
        let remap = |span: colibri::Span| -> colibri::Span {
            if Some(span.file) != session_file {
                return span;
            }
            let (s, e) = (span.start as usize, span.end as usize);
            for &(from, to, at) in &built.segments {
                if s >= from && s <= to {
                    let end = e.min(to) - from + at;
                    return colibri::Span::new(shown, (s - from + at) as u32, end as u32);
                }
            }
            colibri::Span::new(all, span.start, span.end)
        };
        let diagnostics = diagnostics
            .into_iter()
            .map(|mut d| {
                d.span = remap(d.span);
                d.labels = d.labels.into_iter().map(|(span, text)| (remap(span), text)).collect();
                d
            })
            .collect();
        colibri::Report { sources, diagnostics }
    }

    fn last_item(expr: &str, name: &str) -> Item {
        Item { key: Some(format!("val:{name}")), text: format!("let {name} = (\n{}\n)", expr.trim()), new: true }
    }

    fn upsert(items: &mut Vec<Item>, item: Item) {
        match items.iter().position(|i| i.key == item.key) {
            Some(pos) => items[pos] = item,
            None => items.push(item),
        }
    }

    /// The statements of an entry for the body of a function, where a `const` is not allowed.
    fn locals_only(script: &str) -> String {
        let (file, _) = parse_file(FileId(0), script);
        let mut out = script.to_string();
        let mut starts: Vec<usize> = file
            .items
            .iter()
            .filter_map(|top| match top {
                TopLevel::Stmt(s) => match &s.kind {
                    StmtKind::Let(l) if l.kind == BindKind::Const => Some(s.span.start as usize),
                    _ => None,
                },
                _ => None,
            })
            .collect();
        starts.sort_unstable_by(|a, b| b.cmp(a));
        for start in starts {
            if out[start..].starts_with("const") {
                out.replace_range(start..start + "const".len(), "let");
            }
        }
        out
    }

    /// The program text: the entry's statements first (so that their positions are the ones the user
    /// typed), then the declarations.
    fn build(items: &[Item], script: &str) -> Built {
        let mut source = String::new();
        let mut shown = String::new();
        let mut segments = Vec::new();
        if !script.is_empty() {
            segments.push((0, script.len(), 0));
            source.push_str(script);
            shown.push_str(script);
        }
        for item in items {
            source.push('\n');
            shown.push('\n');
            segments.push((source.len(), source.len() + item.text.len(), shown.len()));
            shown.push_str(&item.text);
            source.push_str(&item.text);
        }
        Built { source, segments, shown }
    }

    /// An entry cut before every `let` that follows a statement, so that each binding runs after the
    /// statements above it. Text that does not parse is one piece (the checker reports it).
    fn pieces(text: &str) -> Vec<&str> {
        let (file, diagnostics) = parse_file(FileId(0), text);
        if diagnostics.iter().any(|d| d.is_error()) {
            return vec![text];
        }
        let mut out = Vec::new();
        let (mut start, mut prev_end, mut after_stmt) = (0usize, 0usize, false);
        for top in &file.items {
            let (end, binding, stmt) = match top {
                TopLevel::Item(i) => {
                    let binding = matches!(&i.kind, ItemKind::Binding(b) if b.kind != BindKind::Const);
                    (i.span.end as usize, binding, false)
                }
                TopLevel::Stmt(s) => (s.span.end as usize, false, true),
            };
            if binding && after_stmt {
                out.push(&text[start..prev_end]);
                start = prev_end + text[prev_end..].len()
                    - text[prev_end..].trim_start_matches(|c: char| c == ';' || c.is_whitespace()).len();
            }
            after_stmt = (after_stmt && !binding) || stmt;
            prev_end = end.min(text.len());
        }
        out.push(&text[start..]);
        out
    }

    /// Splits an entry into declarations, statements and the expression it may be.
    fn split(text: &str) -> Parts {
        let (file, diagnostics) = parse_file(FileId(0), text);
        if diagnostics.iter().any(|d| d.is_error()) {
            return Parts { items: Vec::new(), script: text.trim().to_string(), expr: None, statements: 1 };
        }
        let mut parts = Parts { items: Vec::new(), script: String::new(), expr: None, statements: 0 };
        let mut prev = 0usize;
        let mut last_expr = None;
        for top in &file.items {
            let end = match top {
                TopLevel::Item(i) => i.span.end as usize,
                TopLevel::Stmt(s) => s.span.end as usize,
            }
            .min(text.len());
            let chunk = text[prev.min(end)..end]
                .trim_start_matches(|c: char| c == ';' || c.is_whitespace())
                .trim_end()
                .to_string();
            prev = end;
            match top {
                TopLevel::Item(item) => {
                    let key = match &item.kind {
                        ItemKind::Fn(f) if f.receiver.is_none() => Some(format!("fn:{}", f.name.name)),
                        ItemKind::Struct(s) => Some(format!("type:{}", s.name.name)),
                        ItemKind::Enum(e) => Some(format!("type:{}", e.name.name)),
                        ItemKind::Interface(i) => Some(format!("type:{}", i.name.name)),
                        ItemKind::TypeAlias(t) => Some(format!("type:{}", t.name.name)),
                        ItemKind::Binding(b) => match &b.pat.kind {
                            PatKind::Ident(id) => Some(format!("val:{}", id.name)),
                            _ => None,
                        },
                        ItemKind::Import(_) => {
                            Some(format!("import:{}", chunk.split_whitespace().collect::<Vec<_>>().join(" ")))
                        }
                        _ => None,
                    };
                    parts.items.push(Item { key, text: chunk, new: true });
                }
                TopLevel::Stmt(stmt) => {
                    parts.statements += 1;
                    if !parts.script.is_empty() {
                        parts.script.push('\n');
                    }
                    parts.script.push_str(&chunk);
                    last_expr = matches!(stmt.kind, StmtKind::Expr(_)).then(|| chunk.clone());
                }
            }
        }
        if parts.statements == 1 {
            parts.expr = last_expr;
        }
        parts
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vault_paths() {
        assert_eq!(parts_of("a/b.md").unwrap(), ["a", "b.md"]);
        assert_eq!(parts_of("./a//b.md").unwrap(), ["a", "b.md"]);
        assert!(parts_of("../x").is_err());
        assert!(parts_of("a/../../x").is_err());
        assert!(parts_of(".colibri/x").is_err());
        assert!(parts_of("a/.trash/x").is_err());
        assert!(parts_of("/etc/passwd").is_err());
        assert!(parts_of("C:/x").is_err());
        assert!(parts_of("a\\b").is_err());
    }

    #[test]
    fn json_text() {
        assert_eq!(jstr("a\"b\\c\n\u{1}"), "\"a\\\"b\\\\c\\n\\u0001\"");
    }
}
