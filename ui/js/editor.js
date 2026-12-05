// The note view: one read-only CodeMirror 6 instance (markdown), swapped between per-note states.
import { EditorState, EditorView, Compartment, lineNumbers, markdown, syntaxHighlighting, HighlightStyle, tags as t } from "../vendor/codemirror.js";
import { state, on, fileTitle } from "./state.js";
import { request } from "./backend.js";
import { el } from "./dom.js";
import { icon, fileIcon, fileKind, isPreviewable } from "./icons.js";

// Colours come from CSS variables so the theme switches without rebuilding the editor.
const theme = EditorView.theme({
  "&": { height: "100%", color: "var(--text)", backgroundColor: "var(--bg)", fontSize: "var(--editor-fs)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "Inter, system-ui, sans-serif", lineHeight: "1.7", overflow: "auto" },
  ".cm-content": { padding: "20px 48px 80px", caretColor: "var(--acc)", boxSizing: "border-box" },
  ".cm-line": { padding: "0" },
  ".cm-gutters": { backgroundColor: "transparent", color: "var(--faint)", border: "none" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 6px 0 16px", minWidth: "36px", fontSize: "12px" },
  ".cm-content ::selection, .cm-line::selection": { backgroundColor: "var(--acc-soft)" },
});

const highlight = HighlightStyle.define([
  { tag: t.heading1, fontWeight: "700", fontSize: "1.5em", lineHeight: "1.3" },
  { tag: t.heading2, fontWeight: "600", fontSize: "1.25em" },
  { tag: [t.heading3, t.heading4, t.heading5, t.heading6], fontWeight: "600" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: [t.link, t.url], color: "var(--acc)" },
  { tag: t.quote, color: "var(--soft)", fontStyle: "italic" },
  { tag: t.monospace, fontFamily: "var(--mono)", fontSize: "0.9em", color: "var(--soft)" },
  { tag: [t.processingInstruction, t.contentSeparator, t.meta], color: "var(--faint)" },
  { tag: t.comment, color: "var(--muted)" },
]);

let view = null;
let host, empty, msg, crumbs;
const lineNumbersSlot = new Compartment();
const docs = new Map(); // path -> EditorState
const scrolls = new Map(); // path -> scrollTop
let shown = null; // path currently in the view
let token = 0;

const lineNumberExt = () => (state.settings.show_line_numbers ? lineNumbers() : []);

function makeState(text) {
  return EditorState.create({
    doc: text,
    extensions: [
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      EditorView.lineWrapping,
      markdown(),
      syntaxHighlighting(highlight),
      theme,
      lineNumbersSlot.of(lineNumberExt()),
    ],
  });
}

export function initEditor(openSwitcher) {
  host = document.getElementById("editor-host");
  empty = document.getElementById("empty");
  msg = document.getElementById("note-msg");
  crumbs = document.getElementById("crumbs");
  view = new EditorView({ parent: host });
  empty.replaceChildren(
    el("span", {}, "No note open"),
    el("button.row.btn", { onclick: () => openSwitcher() }, "Open a note (Ctrl+O)"),
  );
  on("active", show);
  on("tabs", prune);
  on("settings", applySettings);
  on("vault", () => { docs.clear(); scrolls.clear(); shown = null; });
  applySettings();
  show();
}

function applySettings() {
  document.getElementById("main").classList.toggle("readable", !!state.settings.readable_line_length);
  if (!view) return;
  // Reconfigure every cached state too, so switching tabs keeps the current setting.
  for (const [path, st] of docs) docs.set(path, st.update({ effects: lineNumbersSlot.reconfigure(lineNumberExt()) }).state);
  view.dispatch({ effects: lineNumbersSlot.reconfigure(lineNumberExt()) });
}

function prune() {
  for (const path of [...docs.keys()]) if (!state.tabs.includes(path)) { docs.delete(path); scrolls.delete(path); }
}

function setMode(mode) {
  host.hidden = mode !== "doc";
  msg.hidden = mode !== "msg";
  empty.hidden = mode !== "empty";
  crumbs.hidden = mode === "empty";
}

function renderCrumbs(path) {
  const parts = path.split("/");
  const nodes = [];
  parts.forEach((part, i) => {
    const last = i === parts.length - 1;
    if (i) nodes.push(el("span.sep", { "aria-hidden": "true" }, "/"));
    nodes.push(last
      ? el("span.crumb.last", {}, el("span", { style: "display:flex", html: fileIcon(state.files.get(path) || { kind: "file", ext: "" }, 12) }), fileTitle(part))
      : el("span.crumb", {}, part));
  });
  crumbs.replaceChildren(el("nav", { "aria-label": "Note location" }, ...nodes), el("span.ro", { title: "Editing arrives in a later milestone" }, "Read-only"));
}

async function show() {
  const mine = ++token;
  // Remember the scroll position of the note we are leaving.
  if (shown && view && docs.has(shown)) scrolls.set(shown, view.scrollDOM.scrollTop);
  const path = state.active;
  shown = null;
  if (!path) return setMode("empty");
  renderCrumbs(path);
  const node = state.files.get(path);
  if (node && !isPreviewable(node.ext)) {
    msg.replaceChildren(el("span", { html: icon(fileKind(node.ext) === "pdf" ? "pdf" : "image", 36, "", 1.4) }), el("span", {}, "This kind of file can't be previewed yet."));
    return setMode("msg");
  }
  let st = docs.get(path);
  if (!st) {
    try {
      const note = await request("note.read", { path });
      if (mine !== token) return;
      st = makeState(note.text);
      docs.set(path, st);
    } catch (e) {
      if (mine !== token) return;
      msg.replaceChildren(el("span", {}, "Can't show this file."), el("span", {}, e.message));
      return setMode("msg");
    }
  }
  setMode("doc");
  view.setState(st);
  shown = path;
  view.scrollDOM.scrollTop = scrolls.get(path) || 0;
}

/** Text of the document currently shown ("" when none). Used by the self-test. */
export function currentText() {
  return shown && view ? view.state.doc.toString() : "";
}
