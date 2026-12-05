// The note view: one CodeMirror 6 instance (markdown), swapped between per-note states.
//
// Every open note has an entry: its editor state, the mtime we last saw on disk, the text we last
// know to be on disk and a dirty flag. Saving (note.write with base_mtime) is debounced 800 ms after the
// last keystroke and also runs on tab switch/close, Ctrl+S, vault close and window unload. A conflict
// (the file changed on disk since we read or wrote it) never overwrites anything: the local text goes to
// a sibling "<name> (conflict <date time>).md" note and the editor shows the disk text.
import {
  EditorState, EditorView, Compartment, Transaction, keymap, history, historyKeymap, defaultKeymap, search, searchKeymap,
  lineNumbers, syntaxHighlighting, ensureSyntaxTree, StateField, StateEffect, Decoration, foldable, foldedRanges, foldEffect, unfoldEffect,
} from "../vendor/codemirror.js";
import { state, on, emit, fileTitle, dirName, baseName, setTree, scriptStatusText } from "./state.js";
import { request, onEvent } from "./backend.js";
import { el, toast } from "./dom.js";
import { icon, fileIcon, fileKind, isPreviewable } from "./icons.js";
import { initImageView, showImage, hideImage } from "./imageview.js";
import { isModalOpen } from "./modal.js";
import { menuAt } from "./menu.js";
import { markdownSupport } from "./md-lang.js";
import { livePreview, sourceLinks, refreshPreview } from "./preview.js";
import { folding, initialFolds } from "./fold.js";
import { helpers } from "./helpers.js";
import { linkClicks, tagClicks, linkMenuItems } from "./links.js";
import { findHeading, findBlock } from "./headings.js";
import { codeStyle, previewProse, sourceProse } from "./highlight.js";
import { codeBlocks, setCodeHost } from "./code-blocks.js";
import { isColibriFile, codeFileSupport, blockDiagnostics } from "./colibri-complete.js";

const SAVE_DELAY_MS = 800;

// Colours come from CSS variables so the theme switches without rebuilding the editor. The look of
// the markdown itself (headings, callouts, code blocks, ...) is in css/editor.css.
export const theme = EditorView.theme({
  "&": { height: "100%", color: "var(--text)", backgroundColor: "var(--bg)", fontSize: "var(--editor-fs)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "Inter, system-ui, sans-serif", lineHeight: "1.7", overflow: "auto" },
  ".cm-content": { padding: "20px 48px 80px", caretColor: "var(--acc)", boxSizing: "border-box" },
  ".cm-line": { padding: "0", position: "relative" },
  ".cm-gutters": { backgroundColor: "transparent", color: "var(--faint)", border: "none" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 6px 0 16px", minWidth: "36px", fontSize: "12px" },
  ".cm-content ::selection, .cm-line::selection": { backgroundColor: "var(--acc-soft)" },
});

/** Live preview (markup hides off the cursor) or plain source mode, by the setting. */
const previewExt = () => (state.settings.live_preview !== false
  ? [livePreview, syntaxHighlighting(previewProse), EditorView.editorAttributes.of({ class: "cm-live" })]
  : [sourceLinks, syntaxHighlighting(sourceProse), EditorView.editorAttributes.of({ class: "cm-source" })]);

let view = null;
let host, empty, msg, crumbs, bar, imageHost;
const lineNumbersSlot = new Compartment();
const previewSlot = new Compartment();
const docs = new Map(); // path -> entry
const closing = new Map(); // path -> promise of the save of a tab that was just closed
let shown = null; // entry currently in the view
let token = 0;
let applyingExternal = false; // true while we replace the document with disk text (not a user edit)

const lineNumberExt = () => (state.settings.show_line_numbers ? lineNumbers() : []);

function makeEntry(path, text, mtime) {
  const entry = { path, st: null, mtime, diskText: text, dirty: false, rev: 0, timer: null, chain: Promise.resolve(), status: "Saved", scroll: 0 };
  if (isColibriFile(path)) {
    // A script: Colibri source, edited as code (highlighting, completions from the language server, squiggles for errors).
    entry.st = EditorState.create({
      doc: text,
      extensions: [
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
        search({ top: true }),
        ...codeFileSupport(),
        flashField,
        syntaxHighlighting(codeStyle),
        theme,
        EditorView.updateListener.of((u) => onUpdate(entry, u)),
        EditorView.domEventHandlers({ contextmenu: (e) => { openEditorMenu(e); return true; } }),
      ],
    });
    return entry;
  }
  entry.st = EditorState.create({
    doc: text,
    extensions: [
      history(),
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
      search({ top: true }),
      EditorView.lineWrapping,
      markdownSupport(),
      helpers,
      folding,
      linkClicks,
      tagClicks,
      codeBlocks,
      blockDiagnostics,
      flashField,
      syntaxHighlighting(codeStyle),
      previewSlot.of(previewExt()),
      theme,
      lineNumbersSlot.of(lineNumberExt()),
      EditorView.updateListener.of((u) => onUpdate(entry, u)),
      EditorView.domEventHandlers({ contextmenu: (e) => { openEditorMenu(e); return true; } }),
    ],
  });
  // Callouts written "> [!note]-" start folded (the fold state itself is not saved).
  const folds = initialFolds(ensured(entry.st));
  if (folds.length) entry.st = entry.st.update({ effects: folds }).state;
  return entry;
}

/** The state, after the parser had a moment to read all of the note (the folds need the whole tree). */
function ensured(st) {
  ensureSyntaxTree(st, st.doc.length, 100);
  return st;
}

function onUpdate(entry, u) {
  entry.st = u.state;
  if (u.docChanged && !applyingExternal) onEdit(entry);
  if (entry === shown && (u.docChanged || u.selectionSet)) {
    renderStats();
    notifyEditor(u.docChanged ? "doc" : "selection");
  }
}

// ---- what the outline needs ------------------------------------------------------------------------------

const editorListeners = new Set();

/** fn(kind) runs when the shown note changes ("shown"), its text ("doc") or the cursor ("selection"). */
export function onEditorChange(fn) {
  editorListeners.add(fn);
  return () => editorListeners.delete(fn);
}

function notifyEditor(kind) {
  for (const fn of [...editorListeners]) fn(kind);
}

/** Applies state effects to an open note, shown or not (output of a code block arriving while another tab is shown). */
function applyEffects(path, effects) {
  const entry = docs.get(path);
  if (!entry) return;
  if (entry === shown && view) view.dispatch({ effects });
  else entry.st = entry.st.update({ effects }).state;
}

/** The view of the shown note (null when none), for commands that work on the editor itself. */
export function shownView() {
  return shown && view ? view : null;
}

/** The state of the shown note (null when none is open) for the outline. */
export function shownState() {
  return shown && view ? view.state : null;
}

/** Puts the cursor at `pos` in the shown note and scrolls it to the top of the editor. */
export function jumpTo(pos) {
  if (!shown || !view) return;
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: 16 }) });
  view.focus();
}

/** A range lit up for a moment after a search result was opened (the match the result showed). */
const flashEffect = StateEffect.define();
const flashField = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(flashEffect)) value = e.value ? Decoration.set([Decoration.mark({ class: "cm-flash" }).range(e.value.from, e.value.to)]) : Decoration.none;
    }
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

let flashTimer = null;

let pendingReveal = null; // { path, heading? | line? | pos?, needle? }: where to put the cursor once the note is shown

/**
 * Opens a place in a note: `{ heading }` (the text after # in a link), `{ block }` (an id after #^), `{ line }` (1-based) or `{ pos }`;
 * with `line`, `needle` is text on that line to select and light up (a search match).
 * Applied at once when the note is shown, else when it has been loaded into the editor.
 */
export function revealIn(path, target) {
  pendingReveal = { path, ...target };
  if (shown && view && shown.path === path) applyReveal();
}

function applyReveal() {
  const r = pendingReveal;
  if (!r || !shown || !view || shown.path !== r.path) return;
  pendingReveal = null;
  const doc = view.state.doc;
  let pos = null;
  if (r.heading) pos = findHeading(view.state, r.heading);
  else if (r.block) pos = findBlock(view.state, r.block);
  else if (r.line) pos = doc.line(Math.min(Math.max(1, r.line), doc.lines)).from;
  else if (typeof r.pos === "number") pos = Math.min(r.pos, doc.length);
  if (pos === null) return;
  let hit = null;
  if (r.line && r.needle) {
    const line = doc.lineAt(pos);
    let i = line.text.indexOf(r.needle);
    if (i < 0) i = line.text.toLowerCase().indexOf(r.needle.toLowerCase());
    if (i >= 0) hit = { from: line.from + i, to: line.from + i + r.needle.length };
  }
  const effects = [EditorView.scrollIntoView(hit ? hit.from : pos, { y: hit ? "center" : r.heading || r.block || r.line ? "start" : "center", yMargin: 24 })];
  if (hit) effects.push(flashEffect.of(hit));
  view.dispatch({ selection: hit ? { anchor: hit.from, head: hit.to } : { anchor: pos }, effects });
  if (hit) {
    clearTimeout(flashTimer);
    const shownView = view;
    flashTimer = setTimeout(() => { try { shownView.dispatch({ effects: flashEffect.of(null) }); } catch (err) { /* the state changed */ } }, 2200);
  }
  if (!isModalOpen()) view.focus();
}

function onEdit(entry) {
  entry.rev++;
  entry.status = "Unsaved";
  if (!entry.dirty) { entry.dirty = true; emit("dirty"); }
  renderStatus();
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => save(entry), SAVE_DELAY_MS);
}

export function isDirty(path) {
  const entry = docs.get(path);
  return !!entry && entry.dirty;
}

// ---- saving ----------------------------------------------------------------------------------------

/** Saves the entry now (queued behind a save already running). Resolves when it is on disk. */
function save(entry) {
  clearTimeout(entry.timer);
  entry.timer = null;
  entry.chain = entry.chain.then(() => doSave(entry)).catch(() => {});
  return entry.chain;
}

async function doSave(entry) {
  if (!entry.dirty) return;
  const rev = entry.rev;
  const text = entry.st.doc.toString();
  entry.status = "Saving…";
  renderStatus();
  let res;
  try {
    res = await request("note.write", { path: entry.path, text, base_mtime: entry.mtime });
  } catch (e) {
    entry.status = "Save failed: " + e.message;
    renderStatus();
    toast(`Could not save "${fileTitle(entry.path)}": ${e.message}`);
    return;
  }
  if (res.conflict) return handleConflict(entry, res.disk_text, res.mtime);
  entry.mtime = res.mtime;
  entry.diskText = text;
  if (entry.rev === rev) {
    entry.dirty = false;
    entry.status = "Saved";
    emit("dirty");
  } else {
    entry.status = "Unsaved"; // typed during the save: the debounce timer is already running
  }
  renderStatus();
  notifyEditor("saved");
}

/** Resolves when every unsaved note under `path` (the note itself or a folder) is on disk. */
export function flushPath(path) {
  const inside = (p) => p === path || p.startsWith(path + "/");
  return Promise.all([...docs.values()].filter((e) => inside(e.path) && (e.dirty || e.timer)).map(save));
}

export function flushAll() {
  return Promise.all([...docs.values()].filter((e) => e.dirty || e.timer).map(save));
}

/** Ctrl+S: saves the shown note now. */
export async function saveActive() {
  if (!shown) return;
  if (!shown.dirty) { shown.status = "Saved"; renderStatus(); return; }
  await save(shown);
}

// ---- conflicts and changes on disk -----------------------------------------------------------------

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`;
}

/** The file changed on disk while we hold edits: keep our text in a conflict copy, take the disk text. */
async function handleConflict(entry, diskText, diskMtime) {
  const local = entry.st.doc.toString(); // includes anything typed while the save was running
  if (local === diskText) return adoptDisk(entry, diskText, diskMtime, "Saved");
  const name = baseName(entry.path);
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : ".md";
  let copy;
  try {
    copy = await request("note.create", { folder: dirName(entry.path), name: `${stem} (conflict ${stamp()})${ext}`, text: local });
  } catch (e) {
    // Nothing is replaced: our text stays in the editor, still unsaved, and the next save tries again.
    entry.status = "Conflict: could not keep a copy";
    renderStatus();
    toast(`"${fileTitle(entry.path)}" changed on disk and a conflict copy could not be saved: ${e.message}`);
    return;
  }
  if (copy.tree) setTree(copy.tree);
  adoptDisk(entry, diskText, diskMtime, "Reloaded from disk");
  toast(`"${fileTitle(entry.path)}" changed on disk. Your version was saved as "${fileTitle(copy.path)}".`, "warn");
}

function adoptDisk(entry, text, mtime, status) {
  replaceDoc(entry, text);
  entry.mtime = mtime;
  entry.diskText = text;
  clearTimeout(entry.timer);
  entry.timer = null;
  const wasDirty = entry.dirty;
  entry.dirty = false;
  entry.rev++;
  entry.status = status;
  if (wasDirty) emit("dirty");
  renderStatus();
}

/** Smallest single change that turns `a` into `b`, so the cursor and scroll position survive a reload. */
function diff(a, b) {
  const max = Math.min(a.length, b.length);
  let from = 0;
  while (from < max && a.charCodeAt(from) === b.charCodeAt(from)) from++;
  let endA = a.length;
  let endB = b.length;
  while (endA > from && endB > from && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) { endA--; endB--; }
  return { from, to: endA, insert: b.slice(from, endB) };
}

function replaceDoc(entry, text) {
  const change = diff(entry.st.doc.toString(), text);
  const spec = { changes: change, annotations: Transaction.addToHistory.of(false) };
  if (entry === shown && view) {
    applyingExternal = true;
    try { view.dispatch(spec); } finally { applyingExternal = false; }
  } else {
    entry.st = entry.st.update(spec).state;
  }
}

async function onNoteChanged(data) {
  const entry = docs.get(data.path);
  if (!entry) return; // not open: it is read fresh when it is opened
  let text = data.text;
  let mtime = data.mtime;
  if (typeof text !== "string") {
    try {
      const note = await request("note.read", { path: data.path });
      text = note.text;
      mtime = note.mtime;
    } catch (e) {
      return;
    }
  }
  if (docs.get(data.path) !== entry) return;
  const local = entry.st.doc.toString();
  if (text === local) { entry.mtime = mtime; entry.diskText = text; if (entry.dirty) { entry.dirty = false; entry.rev++; entry.status = "Saved"; emit("dirty"); renderStatus(); } return; }
  if (entry.dirty) return handleConflict(entry, text, mtime);
  adoptDisk(entry, text, mtime, "Reloaded from disk");
}

// ---- remapping after rename / move -------------------------------------------------------------------

/** Re-keys open notes after a rename or move: mapPath(old) returns the new path (or the same one). */
export function remapDocs(mapPath) {
  const next = new Map();
  for (const [path, entry] of docs) {
    entry.path = mapPath(path);
    next.set(entry.path, entry);
  }
  docs.clear();
  for (const [path, entry] of next) docs.set(path, entry);
  for (const [path, p] of [...closing]) { const to = mapPath(path); if (to !== path) { closing.delete(path); closing.set(to, p); } }
}

// ---- view ------------------------------------------------------------------------------------------

export function initEditor(openSwitcher) {
  host = document.getElementById("editor-host");
  empty = document.getElementById("empty");
  msg = document.getElementById("note-msg");
  imageHost = document.getElementById("image-view");
  initImageView(imageHost);
  crumbs = document.getElementById("crumbs");
  view = new EditorView({ parent: host });
  setCodeHost({ path: () => (shown ? shown.path : null), apply: applyEffects });
  bar = el("div.statusbar", { id: "statusbar", role: "status", "aria-label": "Note status", hidden: true });
  document.getElementById("main").append(bar);
  empty.replaceChildren(
    el("span", {}, "No note open"),
    el("button.row.btn", { onclick: () => openSwitcher() }, "Open a note (Ctrl+O)"),
  );
  on("active", show);
  on("active", refreshView);
  on("tabs", prune);
  on("settings", applySettings);
  on("dirty", renderStatus);
  on("scriptstatus", renderStatus);
  on("tree", () => { renderStatus(); refreshView(); });
  on("vault", () => { docs.clear(); closing.clear(); shown = null; });
  onEvent("note.changed", (data) => { onNoteChanged(data); });
  window.addEventListener("beforeunload", () => { flushAll(); });
  applySettings();
  show();
}

function applySettings() {
  document.getElementById("main").classList.toggle("readable", !!state.settings.readable_line_length);
  if (!view) return;
  // Reconfigure every cached state too, so switching tabs keeps the current setting.
  const effects = () => [lineNumbersSlot.reconfigure(lineNumberExt()), previewSlot.reconfigure(previewExt())];
  for (const entry of docs.values()) if (entry !== shown) entry.st = entry.st.update({ effects: effects() }).state;
  // Only when something changed: reconfiguring rebuilds the decorations of a big note.
  const mode = state.settings.live_preview !== false;
  if (applied.lineNumbers !== !!state.settings.show_line_numbers || applied.live !== mode) {
    applied = { lineNumbers: !!state.settings.show_line_numbers, live: mode };
    view.dispatch({ effects: effects() });
  }
  renderStatus();
}
let applied = {};

/** Decorations that depend on the vault tree (wikilinks, pictures) look again. */
function refreshView() {
  if (view && shown) view.dispatch({ effects: refreshPreview.of(null) });
}

/** A tab was closed: save what is unsaved, then forget the note. */
function prune() {
  for (const [path, entry] of [...docs]) {
    if (state.tabs.includes(path)) continue;
    docs.delete(path);
    if (entry.dirty || entry.timer) {
      const p = save(entry);
      closing.set(path, p);
      p.then(() => { if (closing.get(path) === p) closing.delete(path); });
    }
  }
}

function setMode(mode) {
  host.hidden = mode !== "doc";
  imageHost.hidden = mode !== "image";
  if (mode !== "image") hideImage();
  msg.hidden = mode !== "msg";
  empty.hidden = mode !== "empty";
  crumbs.hidden = mode === "empty";
  bar.hidden = mode !== "doc";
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
  crumbs.replaceChildren(el("nav", { "aria-label": "Note location" }, ...nodes));
}

async function show() {
  const mine = ++token;
  const path = state.active;
  if (pendingReveal && pendingReveal.path !== path) pendingReveal = null;
  // Same note under the same entry (a rename or move): keep the view as it is.
  if (path && shown && shown.path === path) {
    renderCrumbs(path);
    renderStatus();
    return;
  }
  if (shown) {
    shown.scroll = view.scrollDOM.scrollTop;
    if (shown.dirty) save(shown);
  }
  shown = null;
  notifyEditor("shown");
  if (!path) return setMode("empty");
  renderCrumbs(path);
  const node = state.files.get(path);
  if (node && fileKind(node.ext) === "image") {
    setMode("image");
    showImage(path);
    if (!isModalOpen()) imageHost.querySelector(".iv-stage").focus({ preventScroll: true });
    return;
  }
  if (node && !isPreviewable(node.ext)) {
    msg.replaceChildren(el("span", { html: icon(fileKind(node.ext) === "pdf" ? "pdf" : "image", 36, "", 1.4) }), el("span", {}, "This kind of file can't be previewed yet."));
    return setMode("msg");
  }
  let entry = docs.get(path);
  if (!entry) {
    try {
      if (closing.has(path)) await closing.get(path); // a save of this very note is still running
      const note = await request("note.read", { path });
      if (mine !== token) return;
      entry = docs.get(path) || makeEntry(path, note.text, note.mtime);
      docs.set(path, entry);
    } catch (e) {
      if (mine !== token) return;
      msg.replaceChildren(el("span", {}, "Can't show this file."), el("span", {}, e.message));
      return setMode("msg");
    }
  }
  setMode("doc");
  view.setState(entry.st);
  shown = entry;
  refreshView();
  view.scrollDOM.scrollTop = entry.scroll || 0;
  renderStatus();
  renderStats();
  notifyEditor("shown");
  if (!isModalOpen()) view.focus();
  applyReveal();
}

// ---- status bar ------------------------------------------------------------------------------------

let bits = {};

function renderStatus() {
  if (!bar || !shown) return;
  let label = shown.status;
  let kind = shown.dirty ? "warn" : "ok";
  if (state.deleted.has(shown.path)) { label = "Deleted on disk"; kind = "error"; }
  else if (label.startsWith("Save failed") || label.startsWith("Conflict")) kind = "error";
  else if (label === "Saving…") kind = "busy";
  if (!bits.save) {
    bits = { script: el("span.sb-script", { id: "sb-script", title: "From your scripts (app.status)" }), save: el("span.sb-save", {}, el("span.dot"), el("span.sb-label")), mode: el("span.sb-mode"), words: el("span.sb-words"), pos: el("span.sb-pos"), enc: el("span", {}, "UTF-8") };
    bar.replaceChildren(bits.script, bits.save, bits.mode, bits.words, bits.pos, bits.enc);
  }
  const fromScripts = scriptStatusText();
  bits.script.textContent = fromScripts;
  bits.script.hidden = !fromScripts;
  bits.mode.textContent = isColibriFile(shown.path) ? "Colibri" : state.settings.live_preview !== false ? "Live preview" : "Source mode";
  bits.save.className = "sb-save " + kind;
  bits.save.title = label === "Reloaded from disk" ? "Changed on disk and reloaded" : label;
  bits.save.querySelector(".sb-label").textContent = label;
}

let statsTimer = null;
function renderStats() {
  if (!bar || !shown) return;
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  if (bits.pos) bits.pos.textContent = `Ln ${line.number}, Col ${head - line.from + 1}`;
  clearTimeout(statsTimer);
  statsTimer = setTimeout(() => {
    if (!shown || !bits.words) return;
    const n = (view.state.doc.toString().match(/\S+/g) || []).length;
    bits.words.textContent = n + (n === 1 ? " word" : " words");
  }, 120);
}

// ---- editor context menu ---------------------------------------------------------------------------

function openEditorMenu(e) {
  const sel = view.state.selection.main;
  const has = !sel.empty;
  const link = linkMenuItems(e);
  menuAt(e, [
    ...(link ? [...link, { sep: true }] : []),
    { label: "Cut", keys: "Ctrl+X", disabled: !has, run: () => clip("cut") },
    { label: "Copy", keys: "Ctrl+C", disabled: !has, run: () => clip("copy") },
    { label: "Paste", keys: "Ctrl+V", run: () => clip("paste") },
    { sep: true },
    { label: "Select all", keys: "Ctrl+A", run: () => { view.focus(); view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } }); } },
  ], { label: "Editor menu" });
}

async function clip(kind) {
  view.focus();
  const sel = view.state.selection.main;
  if (kind === "paste") {
    try {
      const text = await navigator.clipboard.readText();
      view.dispatch(view.state.update(view.state.replaceSelection(text), { scrollIntoView: true, userEvent: "input.paste" }));
    } catch (e) {
      document.execCommand("paste"); // WebView2 may refuse the async clipboard; this path asks the page itself
    }
    return;
  }
  const text = view.state.sliceDoc(sel.from, sel.to);
  try {
    await navigator.clipboard.writeText(text);
    if (kind === "cut") view.dispatch({ changes: { from: sel.from, to: sel.to }, userEvent: "delete.cut" });
  } catch (e) {
    document.execCommand(kind);
  }
}

// ---- helpers for the self-test and tests ---------------------------------------------------------------

/** Text of the document currently shown ("" when none). */
export function currentText() {
  return shown && view ? view.state.doc.toString() : "";
}

/** Types `text` at the end of the shown note, the way a user edit would arrive. */
export function insertText(text) {
  if (!shown || !view) throw new Error("no note is open in the editor");
  const end = view.state.doc.length;
  view.dispatch({ changes: { from: end, insert: text }, selection: { anchor: end + text.length }, userEvent: "input.type" });
}

/** Path of the note shown in the editor, or null. */
export function shownPath() {
  return shown ? shown.path : null;
}

export function focusEditor() {
  if (view && shown) view.focus();
}

/**
 * Inserts a block of text (a table, a callout) where the cursor is: on the cursor's line when that is
 * empty, else on a new line below it. The selection afterwards runs from `at` to `end` characters into it.
 */
export function insertBlock(text, at = text.length, end = at) {
  if (!shown || !view) return false;
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  const empty = line.text.trim() === "";
  const from = empty ? line.from : line.to;
  const to = empty ? line.to : line.to;
  const insert = (empty ? "" : "\n") + text;
  const base = from + (empty ? 0 : 1);
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: base + at, head: base + end }, scrollIntoView: true, userEvent: "input.complete" });
  view.focus();
  return true;
}

/** Inserts text at the cursor (replacing the selection). */
export function insertAtCursor(text) {
  if (!shown || !view) return false;
  view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true, userEvent: "input.complete" });
  view.focus();
  return true;
}

/** Folds every heading (and the other foldable blocks that start a section) of the shown note. */
export function foldAll() {
  if (!shown || !view) return false;
  const st = view.state;
  const effects = [];
  for (let n = 1; n <= st.doc.lines; n++) {
    const line = st.doc.line(n);
    if (!/^#{1,6}[ \t]/.test(line.text)) continue;
    const range = foldable(st, line.from, line.to);
    if (range) effects.push(foldEffect.of(range));
  }
  if (effects.length) view.dispatch({ effects });
  return true;
}

/** Unfolds everything in the shown note. */
export function unfoldAll() {
  if (!shown || !view) return false;
  const effects = [];
  foldedRanges(view.state).between(0, view.state.doc.length, (from, to) => { effects.push(unfoldEffect.of({ from, to })); });
  if (effects.length) view.dispatch({ effects });
  return true;
}
