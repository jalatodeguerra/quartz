//! Completions and diagnostics for Colibri source in the editor: `colibri_lsp::Analysis`, the analysis of the
//! Colibri language server as a library. The sandbox's own modules (`vault`, `event`, `app`) are described to
//! it with their interface (`.cbi`) texts, so `vault.` completes.
//!
//! `Analysis` is not `Send` and checking recurses deeply, so it lives on a thread of its own (with a big
//! stack) that the questions are sent to, and one `Completer` serves every question, one at a time.

use std::sync::Mutex;
use std::sync::mpsc::{Sender, channel};
use std::thread::JoinHandle;

use colibri_lsp::{Analysis, CompletionKind, Options, Severity, offset_at, position_of};
use serde_json::{Value, json};

/// The stack of the analysis thread (checking recurses).
const STACK_SIZE: usize = 64 * 1024 * 1024;

/// A question for the analysis thread, with the channel its answer goes back on.
enum Question {
    Complete(String, usize, Sender<String>),
    Diagnose(String, Sender<String>),
}

/// The language server of the editor. See the module documentation.
#[colibri_runtime::export]
pub struct Completer {
    questions: Mutex<Option<Sender<Question>>>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

#[colibri_runtime::export]
impl Completer {
    /// Starts the analysis and tells it about the sandbox's modules. An `err` when the thread cannot be made.
    pub fn start() -> Result<Completer, String> {
        let mut options = Options::new();
        for (_module, text) in crate::runner::interface_texts()? {
            options = options.interface_text(text);
        }
        let (tx, rx) = channel::<Question>();
        let handle = std::thread::Builder::new()
            .name("quartz-analysis".into())
            .stack_size(STACK_SIZE)
            .spawn(move || {
                let mut analysis = Analysis::new(options);
                while let Ok(question) = rx.recv() {
                    match question {
                        Question::Complete(source, offset, back) => {
                            let _ = back.send(completions_json(&mut analysis, &source, offset));
                        }
                        Question::Diagnose(source, back) => {
                            let _ = back.send(diagnostics_json(&mut analysis, &source));
                        }
                    }
                }
            })
            .map_err(|e| format!("cannot start the analysis: {e}"))?;
        Ok(Completer { questions: Mutex::new(Some(tx)), thread: Mutex::new(Some(handle)) })
    }

    /// The completions at `offset` (a position in `source` counted in UTF-16 code units, as JavaScript counts):
    /// JSON text of a list of `{"label":..,"kind":..,"detail":..}` (`detail` only when there is one). `kind` is
    /// one of function, method, variable, property, class, interface, enum, namespace, keyword, constant,
    /// type, text.
    pub fn complete(&self, source: &str, offset: i64) -> Result<String, String> {
        let (line, column) = utf16_position(source, offset.max(0) as usize);
        let at = offset_at(source, line, column);
        self.ask(|back| Question::Complete(source.to_string(), at, back))
    }

    /// The problems the checker finds in `source`: JSON text of a list of
    /// `{"from":..,"to":..,"severity":"error"|"warning","message":..}` (offsets in UTF-16 code units).
    pub fn diagnose(&self, source: &str) -> Result<String, String> {
        self.ask(|back| Question::Diagnose(source.to_string(), back))
    }
}

impl Completer {
    fn ask(&self, make: impl FnOnce(Sender<String>) -> Question) -> Result<String, String> {
        let (back, answer) = channel();
        {
            let guard = self.questions.lock().unwrap_or_else(|p| p.into_inner());
            let tx = guard.as_ref().ok_or("the analysis stopped")?;
            tx.send(make(back)).map_err(|_| "the analysis stopped".to_string())?;
        }
        answer.recv().map_err(|_| "the analysis stopped".to_string())
    }
}

impl Drop for Completer {
    fn drop(&mut self) {
        // Closing the channel ends the thread's loop.
        if let Ok(mut q) = self.questions.lock() {
            q.take();
        }
        if let Some(handle) = self.thread.lock().ok().and_then(|mut h| h.take()) {
            let _ = handle.join();
        }
    }
}

fn completions_json(analysis: &mut Analysis, source: &str, offset: usize) -> String {
    let mut items: Vec<_> = analysis.completions(source, offset).into_iter().filter(|c| !c.label.starts_with("__")).collect();
    items.sort_by(|a, b| a.sort_text.cmp(&b.sort_text));
    let list: Vec<Value> = items
        .into_iter()
        .take(300)
        .map(|c| {
            let mut out = json!({ "label": c.label, "kind": kind_name(c.kind) });
            if let Some(detail) = c.detail.filter(|d| !d.is_empty()) {
                out["detail"] = json!(detail);
            }
            out
        })
        .collect();
    Value::Array(list).to_string()
}

fn diagnostics_json(analysis: &mut Analysis, source: &str) -> String {
    let list: Vec<Value> = analysis
        .diagnostics(source)
        .iter()
        .map(|d| {
            let severity = if d.severity == Severity::Error { "error" } else { "warning" };
            json!({
                "from": utf16_offset(source, d.range.start),
                "to": utf16_offset(source, d.range.end.max(d.range.start)),
                "severity": severity,
                "message": d.message,
            })
        })
        .collect();
    Value::Array(list).to_string()
}

/// The CodeMirror name of a completion kind.
fn kind_name(kind: CompletionKind) -> &'static str {
    match kind {
        CompletionKind::Method => "method",
        CompletionKind::Function => "function",
        CompletionKind::Field => "property",
        CompletionKind::Variable => "variable",
        CompletionKind::Class | CompletionKind::Struct => "class",
        CompletionKind::Interface => "interface",
        CompletionKind::Module => "namespace",
        CompletionKind::Enum => "enum",
        CompletionKind::Keyword => "keyword",
        CompletionKind::EnumMember => "constant",
        CompletionKind::TypeParameter => "type",
        _ => "text",
    }
}

/// `(line, column)` of a UTF-16 offset in `text` (what `offset_at` takes), both from 0.
fn utf16_position(text: &str, offset: usize) -> (u32, u32) {
    let (mut line, mut col, mut at) = (0u32, 0u32, 0usize);
    for c in text.chars() {
        if at >= offset {
            break;
        }
        at += c.len_utf16();
        if c == '\n' {
            line += 1;
            col = 0;
        } else {
            col += c.len_utf16() as u32;
        }
    }
    (line, col)
}

/// The UTF-16 offset of the byte offset `byte` in `text`.
fn utf16_offset(text: &str, byte: usize) -> usize {
    let (line, col) = position_of(text, byte);
    // `position_of` counts columns in UTF-16 units, so lines before it add up with their lengths.
    let before: usize = text.split('\n').take(line as usize).map(|l| l.encode_utf16().count() + 1).sum();
    before + col as usize
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn positions() {
        let text = "ab\ncd\u{1F600}e\nx";
        assert_eq!(utf16_position(text, 0), (0, 0));
        assert_eq!(utf16_position(text, 2), (0, 2));
        assert_eq!(utf16_position(text, 3), (1, 0));
        assert_eq!(utf16_position(text, 7), (1, 4)); // after the emoji (two units)
        assert_eq!(utf16_offset(text, offset_at(text, 1, 4)), 7);
        assert_eq!(utf16_offset(text, text.len()), text.encode_utf16().count());
        assert_eq!(utf16_offset(text, 1), 1);
    }
}
