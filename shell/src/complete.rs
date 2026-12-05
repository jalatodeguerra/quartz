//! Completions and diagnostics for Colibri source in the editor: the Colibri language server
//! (`colibri-lsp`), running inside this process on a thread of its own and spoken to over an in-memory
//! connection, the way an editor speaks to `colibri lsp`. The sandbox's own modules (`vault`, `event`, `app`)
//! are described to it with interface (`.cbi`) files written to a scratch folder, so `vault.` completes.
//!
//! One `Completer` serves every question; they are answered one at a time. Each question opens the text as a
//! document of its own, asks, and closes it again, so no state is kept between questions.

use std::path::PathBuf;
use std::sync::Mutex;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use colibri_lsp::Config;
use lsp_server::{Connection, Message, Notification, Request, RequestId};
use serde_json::{Value, json};

/// How long one question may take before it is given up.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(10);
/// The quiet period the server waits after a change before it publishes diagnostics.
const DEBOUNCE: Duration = Duration::from_millis(20);
/// The stack of the server's thread (checking recurses).
const STACK_SIZE: usize = 64 * 1024 * 1024;

struct Session {
    client: Connection,
    next_id: i32,
    docs: u32,
    dir: PathBuf,
}

/// The language server of the editor. See the module documentation.
#[colibri_runtime::export]
pub struct Completer {
    session: Mutex<Session>,
    server: Mutex<Option<JoinHandle<()>>>,
}

#[colibri_runtime::export]
impl Completer {
    /// Starts the server and tells it about the sandbox's modules. An `err` when the scratch folder or the
    /// server cannot be made.
    pub fn start() -> Result<Completer, String> {
        let dir = std::env::temp_dir().join(format!("quartz-complete-{}", std::process::id()));
        std::fs::create_dir_all(&dir).map_err(|e| format!("cannot make a scratch folder for the completions: {e}"))?;
        let mut interfaces = Vec::new();
        for (module, text) in crate::runner::interface_texts()? {
            let file = dir.join(format!("{module}.cbi"));
            std::fs::write(&file, text).map_err(|e| format!("cannot write the interface of `{module}`: {e}"))?;
            interfaces.push(file.to_string_lossy().into_owned());
        }
        let (client, server_side) = Connection::memory();
        let config = Config { debounce: DEBOUNCE, ..Config::default() };
        let handle = std::thread::Builder::new()
            .name("quartz-lsp".into())
            .stack_size(STACK_SIZE)
            .spawn(move || {
                let _ = colibri_lsp::serve(server_side, config);
            })
            .map_err(|e| format!("cannot start the language server: {e}"))?;
        let mut session = Session { client, next_id: 0, docs: 0, dir };
        let init = json!({
            "processId": null,
            "rootUri": null,
            "capabilities": {},
            "initializationOptions": { "interfaces": interfaces },
        });
        session.call("initialize", init)?;
        session.notify("initialized", json!({}))?;
        Ok(Completer { session: Mutex::new(session), server: Mutex::new(Some(handle)) })
    }

    /// The completions at `offset` (a position in `source` counted in UTF-16 code units, as JavaScript counts):
    /// JSON text of a list of `{"label":..,"kind":..,"detail":..,"apply":..}` (`detail` and `apply` only when
    /// there are some). `kind` is one of function, method, variable, property, class, interface, enum,
    /// namespace, keyword, constant, type, text.
    pub fn complete(&self, source: &str, offset: i64) -> Result<String, String> {
        let mut s = self.session.lock().unwrap_or_else(|p| p.into_inner());
        let (uri, _) = s.open(source)?;
        let (line, character) = position_of(source, offset.max(0) as usize);
        let params = json!({ "textDocument": { "uri": uri }, "position": { "line": line, "character": character } });
        let answer = s.call("textDocument/completion", params);
        s.close(&uri);
        Ok(items_json(&answer?))
    }

    /// The problems the checker finds in `source`: JSON text of a list of
    /// `{"from":..,"to":..,"severity":"error"|"warning","message":..}` (offsets in UTF-16 code units).
    pub fn diagnose(&self, source: &str) -> Result<String, String> {
        let mut s = self.session.lock().unwrap_or_else(|p| p.into_inner());
        let (uri, _) = s.open(source)?;
        let found = s.wait_diagnostics(&uri);
        s.close(&uri);
        let list = found?;
        let out: Vec<Value> = list
            .iter()
            .map(|d| {
                let at = |p: &Value| offset_of(source, p["line"].as_u64().unwrap_or(0) as usize, p["character"].as_u64().unwrap_or(0) as usize);
                let from = at(&d["range"]["start"]);
                let to = at(&d["range"]["end"]).max(from);
                let severity = if d["severity"].as_u64().unwrap_or(1) == 1 { "error" } else { "warning" };
                json!({ "from": from, "to": to, "severity": severity, "message": d["message"].as_str().unwrap_or("") })
            })
            .collect();
        Ok(Value::Array(out).to_string())
    }
}

impl Drop for Completer {
    fn drop(&mut self) {
        if let Ok(mut s) = self.session.lock() {
            let _ = s.call("shutdown", Value::Null);
            let _ = s.notify("exit", Value::Null);
            let _ = std::fs::remove_dir_all(&s.dir);
        }
        if let Some(handle) = self.server.lock().ok().and_then(|mut h| h.take()) {
            let _ = handle.join();
        }
    }
}

impl Session {
    fn send(&self, msg: Message) -> Result<(), String> {
        self.client.sender.send(msg).map_err(|_| "the language server stopped".to_string())
    }

    fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.send(Message::Notification(Notification { method: method.to_string(), params }))
    }

    /// A request and its answer (notifications in between are dropped).
    fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.next_id += 1;
        let id = RequestId::from(self.next_id);
        self.send(Message::Request(Request { id: id.clone(), method: method.to_string(), params }))?;
        let end = Instant::now() + ANSWER_TIMEOUT;
        loop {
            match self.client.receiver.recv_timeout(end.saturating_duration_since(Instant::now())) {
                Ok(Message::Response(r)) if r.id == id => {
                    return match r.error {
                        Some(e) => Err(e.message),
                        None => Ok(r.result.unwrap_or(Value::Null)),
                    };
                }
                Ok(Message::Request(r)) => {
                    // The server asking the client something: nothing is supported.
                    let _ = self.send(Message::Response(lsp_server::Response::new_err(r.id, -32601, "not supported".into())));
                }
                Ok(_) => {}
                Err(_) => return Err("the language server did not answer".into()),
            }
        }
    }

    /// Opens `source` as a new document: its URI and the path it has.
    fn open(&mut self, source: &str) -> Result<(String, PathBuf), String> {
        self.docs += 1;
        let path = self.dir.join(format!("doc-{}.colibri", self.docs));
        let uri = file_uri(&path);
        self.notify(
            "textDocument/didOpen",
            json!({ "textDocument": { "uri": uri, "languageId": "colibri", "version": 1, "text": source } }),
        )?;
        Ok((uri, path))
    }

    fn close(&self, uri: &str) {
        let _ = self.notify("textDocument/didClose", json!({ "textDocument": { "uri": uri } }));
    }

    /// Waits for the diagnostics the server publishes for `uri` once it has checked the document.
    fn wait_diagnostics(&mut self, uri: &str) -> Result<Vec<Value>, String> {
        let end = Instant::now() + ANSWER_TIMEOUT;
        loop {
            match self.client.receiver.recv_timeout(end.saturating_duration_since(Instant::now())) {
                Ok(Message::Notification(n)) if n.method == "textDocument/publishDiagnostics" && n.params["uri"] == uri => {
                    return Ok(n.params["diagnostics"].as_array().cloned().unwrap_or_default());
                }
                Ok(_) => {}
                Err(_) => return Err("the language server did not answer".into()),
            }
        }
    }
}

/// The items of a completion answer, as the page wants them.
fn items_json(answer: &Value) -> String {
    let list = match answer {
        Value::Array(a) => a.clone(),
        other => other["items"].as_array().cloned().unwrap_or_default(),
    };
    let mut items: Vec<(String, Value)> = list
        .iter()
        .filter_map(|item| {
            let label = item["label"].as_str().filter(|l| !l.starts_with("__"))?;
            let mut out = json!({ "label": label, "kind": kind_name(item["kind"].as_u64().unwrap_or(0)) });
            if let Some(detail) = item["detail"].as_str().filter(|d| !d.is_empty()) {
                out["detail"] = json!(detail);
            }
            if let Some(text) = item["insertText"].as_str().filter(|t| *t != label) {
                out["apply"] = json!(text);
            }
            let sort = item["sortText"].as_str().unwrap_or(label).to_string();
            Some((sort, out))
        })
        .collect();
    items.sort_by(|a, b| a.0.cmp(&b.0));
    Value::Array(items.into_iter().map(|(_, v)| v).take(300).collect()).to_string()
}

/// The CodeMirror name of an LSP `CompletionItemKind`.
fn kind_name(kind: u64) -> &'static str {
    match kind {
        2 => "method",
        3 | 4 => "function",
        5 | 10 => "property",
        6 => "variable",
        7 | 22 => "class",
        8 => "interface",
        9 => "namespace",
        13 => "enum",
        14 => "keyword",
        20 | 12 | 21 => "constant",
        25 => "type",
        _ => "text",
    }
}

/// `(line, character)` of the UTF-16 offset in `text`, both from 0 (what the protocol uses).
fn position_of(text: &str, offset: usize) -> (usize, usize) {
    let (mut line, mut col, mut at) = (0, 0, 0);
    for c in text.chars() {
        if at >= offset {
            break;
        }
        at += c.len_utf16();
        if c == '\n' {
            line += 1;
            col = 0;
        } else {
            col += c.len_utf16();
        }
    }
    (line, col)
}

/// The UTF-16 offset of `(line, character)` in `text` (the end of the line when it is shorter).
fn offset_of(text: &str, line: usize, character: usize) -> usize {
    let (mut l, mut col, mut at) = (0, 0, 0);
    for c in text.chars() {
        if l == line && (c == '\n' || col >= character) {
            break;
        }
        at += c.len_utf16();
        if c == '\n' {
            l += 1;
        } else if l == line {
            col += c.len_utf16();
        }
    }
    at
}

/// `file:///...` for a path, with the characters a URI cannot hold escaped.
fn file_uri(path: &std::path::Path) -> String {
    let text = path.to_string_lossy().replace('\\', "/");
    let mut out = String::from("file://");
    if !text.starts_with('/') {
        out.push('/');
    }
    for b in text.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b'-' | b'_' | b'.' | b'~' | b':' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn positions() {
        let text = "ab\ncd\u{1F600}e\nx";
        assert_eq!(position_of(text, 0), (0, 0));
        assert_eq!(position_of(text, 2), (0, 2));
        assert_eq!(position_of(text, 3), (1, 0));
        assert_eq!(position_of(text, 7), (1, 4)); // after the emoji (two units)
        assert_eq!(offset_of(text, 1, 4), 7);
        assert_eq!(offset_of(text, 2, 1), text.encode_utf16().count());
        assert_eq!(offset_of(text, 0, 1), 1);
    }

    #[test]
    fn uris() {
        assert_eq!(file_uri(std::path::Path::new("/tmp/a b/x.colibri")), "file:///tmp/a%20b/x.colibri");
        assert_eq!(file_uri(std::path::Path::new("C:\\Users\\Jo\\x.colibri")), "file:///C:/Users/Jo/x.colibri");
    }
}
