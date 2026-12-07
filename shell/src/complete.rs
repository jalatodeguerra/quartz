//! Completions and diagnostics for Colibri source in the editor: `colibri_lsp::Analysis`, the analysis of the
//! Colibri language server as a library. The sandbox's own modules (`vault`, `event`, `app`) are described to
//! it with their interface (`.cbi`) texts, so `vault.` completes.
//!
//! Checking recurses with the nesting of the source, and the VM's thread (the process's main thread) may have
//! little stack (1 MiB on Windows), more than `Options::stack_budget` allows by default. So every question is
//! answered on a short-lived thread with a big stack, which borrows the one `Analysis` for the duration of the
//! question (`Analysis` is `Send`, so a `Mutex` is all it takes; one question at a time, as the VM asks them).
//! No thread outlives a question: there is nothing to start, stop or join.

use std::sync::Mutex;
use std::thread::Builder;

use colibri_lsp::{Analysis, CompletionKind, InsertFormat, Options, Severity, offset_at, position_of};
use serde_json::{Value, json};

/// The stack of the thread a question runs on (checking recurses).
const STACK_SIZE: usize = 64 * 1024 * 1024;
/// How much of it checking may use: the rest is for the frames around it.
const STACK_BUDGET: usize = 48 * 1024 * 1024;

/// The language server of the editor. See the module documentation.
#[colibri_runtime::export]
pub struct Completer {
    analysis: Mutex<Analysis>,
}

#[colibri_runtime::export]
impl Completer {
    /// Starts the analysis and tells it about the sandbox's modules. An `err` when an interface is refused.
    pub fn start() -> Result<Completer, String> {
        let mut options = Options::new();
        options.stack_budget = STACK_BUDGET;
        for (_module, text) in crate::runner::interface_texts()? {
            options = options.interface_text(text);
        }
        Ok(Completer { analysis: Mutex::new(Analysis::new(options)) })
    }

    /// The completions at `offset` (a position in `source` counted in UTF-16 code units, as JavaScript counts):
    /// JSON text of a list of `{"label":..,"kind":..,"detail":..,"apply":..}` (`detail` and `apply` only when
    /// there is one: `apply` is the text to insert when it is not the label). `kind` is one of function,
    /// method, variable, property, class, interface, enum, namespace, keyword, constant, type, text.
    pub fn complete(&self, source: &str, offset: i64) -> Result<String, String> {
        let (line, column) = utf16_position(source, offset.max(0) as usize);
        let at = offset_at(source, line, column);
        self.ask(|analysis| completions_json(analysis, source, at))
    }

    /// The problems the checker finds in `source`: JSON text of a list of
    /// `{"from":..,"to":..,"severity":"error"|"warning","message":..}` (offsets in UTF-16 code units).
    pub fn diagnose(&self, source: &str) -> Result<String, String> {
        self.ask(|analysis| diagnostics_json(analysis, source))
    }
}

impl Completer {
    /// Runs `work` on a thread with a big stack, with the analysis.
    fn ask<T: Send>(&self, work: impl FnOnce(&mut Analysis) -> T + Send) -> Result<T, String> {
        std::thread::scope(|scope| {
            let handle = Builder::new()
                .name("quartz-analysis".into())
                .stack_size(STACK_SIZE)
                .spawn_scoped(scope, || {
                    let mut analysis = self.analysis.lock().unwrap_or_else(|p| p.into_inner());
                    work(&mut analysis)
                })
                .map_err(|e| format!("cannot start the analysis: {e}"))?;
            handle.join().map_err(|_| "the analysis failed".to_string())
        })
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
            if let Some(text) = c.insert_text.filter(|t| !t.is_empty()) {
                let text = if c.insert_format == InsertFormat::Snippet { snippet_text(&text) } else { text };
                if text != c.label {
                    out["apply"] = json!(text);
                }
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

/// A snippet as plain text: `${1:name}` is `name`, `$1` and `$0` are nothing, `\\$` is `$` (the editor has no
/// snippet engine, so the tab stops are dropped).
fn snippet_text(snippet: &str) -> String {
    let chars: Vec<char> = snippet.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    // Nesting depth of the `${n:..}` placeholders being copied.
    let mut depth = 0;
    while i < chars.len() {
        let c = chars[i];
        let next = chars.get(i + 1).copied();
        if c == '\\' && matches!(next, Some('$' | '}' | '\\')) {
            out.push(next.unwrap_or(c));
            i += 2;
        } else if c == '$' && next.is_some_and(|n| n.is_ascii_digit()) {
            i += 1;
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
        } else if c == '$' && next == Some('{') && chars.get(i + 2).is_some_and(|d| d.is_ascii_digit()) {
            i += 2;
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
            if chars.get(i) == Some(&':') {
                i += 1;
            }
            depth += 1;
        } else if c == '}' && depth > 0 {
            depth -= 1;
            i += 1;
        } else {
            out.push(c);
            i += 1;
        }
    }
    out
}

/// The CodeMirror name of a completion kind.
fn kind_name(kind: CompletionKind) -> &'static str {
    match kind {
        CompletionKind::Method => "method",
        CompletionKind::Function => "function",
        CompletionKind::Field | CompletionKind::Property => "property",
        CompletionKind::Variable => "variable",
        CompletionKind::Class | CompletionKind::Struct | CompletionKind::Constructor => "class",
        CompletionKind::Interface => "interface",
        CompletionKind::Module => "namespace",
        CompletionKind::Enum => "enum",
        CompletionKind::Keyword => "keyword",
        CompletionKind::EnumMember | CompletionKind::Constant => "constant",
        CompletionKind::TypeParameter | CompletionKind::Unit => "type",
        CompletionKind::Value | CompletionKind::Reference => "variable",
        CompletionKind::Event => "function",
        CompletionKind::Operator => "keyword",
        CompletionKind::Snippet => "text",
        CompletionKind::File | CompletionKind::Folder | CompletionKind::Color => "text",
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
    fn snippets_become_plain_text() {
        assert_eq!(snippet_text("double(${1:n})$0"), "double(n)");
        assert_eq!(snippet_text("f($1, $2)"), "f(, )");
        assert_eq!(snippet_text("a\\$b ${1:x ${2:y}}"), "a$b x y");
        assert_eq!(snippet_text("plain"), "plain");
    }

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
