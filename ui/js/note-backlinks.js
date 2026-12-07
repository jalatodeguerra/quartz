// "Linked mentions" at the bottom of a note, inside the editor (like Obsidian's "Backlinks in document"). It is a CodeMirror
// block widget at the end of the document: it takes part in the editor's height and scrolling, scrolls with the text and
// is not part of the text (no selection, undo or find match can reach it). Every pane's view has its own panel element
// (attach); the widget only hands that element to CodeMirror. The data are the ones of the right panel (links.backlinks,
// links.unlinked) and are drawn with the same pieces (backlinks.js). It is looked up again when the note shown in a pane
// changes, when a note is saved and when the backend says the index changed. "backlinks_below_note" turns it off. Whether the
// two sections are open is remembered per vault (localStorage).
import { StateField, Decoration, WidgetType, EditorView } from "../vendor/codemirror.js";
import { state, on } from "./state.js";
import { request, onEvent } from "./backend.js";
import { el, toast } from "./dom.js";
import { icon } from "./icons.js";
import { onEditorChange, revealIn } from "./editor.js";
import { gotoNote } from "./links.js";
import { openInPane, splitPane, otherIndex } from "./panes.js";
import { contextNodes, mentionNodes, linkUnlinked } from "./backlinks.js";

const DEBOUNCE_MS = 150;
const STORE_KEY = "quartz.backlinks-in-note";
const panels = new Map(); // EditorView -> panel
const isNote = (path) => !!path && /\.md$/i.test(path);

// ---- what is remembered ----------------------------------------------------------------------------

function load() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || "{}")[state.vault ? state.vault.path : ""] || {}; } catch (e) { return {}; }
}

/** `linked` is true when the linked mentions are folded away, `unlinked` when the unlinked ones are open. */
function save(patch) {
  try {
    const all = JSON.parse(localStorage.getItem(STORE_KEY) || "{}");
    const key = state.vault ? state.vault.path : "";
    all[key] = { ...(all[key] || {}), ...patch };
    localStorage.setItem(STORE_KEY, JSON.stringify(all));
  } catch (e) { /* not remembered */ }
}

// ---- the widget ------------------------------------------------------------------------------------

class PanelWidget extends WidgetType {
  eq() { return true; }
  toDOM(view) {
    const p = panels.get(view);
    return p ? p.root : el("div");
  }
  ignoreEvent() { return true; }
}

const widget = new PanelWidget();
const atEnd = (doc) => Decoration.set([Decoration.widget({ widget, block: true, side: 1 }).range(doc.length)]);

/** The extension of a note's editor state: the panel after the last line. */
export const noteBacklinks = StateField.define({
  create: (st) => atEnd(st.doc),
  update: (value, tr) => (tr.docChanged ? atEnd(tr.state.doc) : value),
  provide: (f) => EditorView.decorations.from(f),
});

// ---- the panel -------------------------------------------------------------------------------------

/** Makes the panel of a pane's view; `ed` is the pane's editor parts (ed.shown is the note, ed.mode what the pane shows). */
export function attachBacklinks(ed) {
  const p = {
    ed,
    token: 0,
    path: null,
    linked: null,
    unlinked: null,
    root: el("section.nb", { "aria-label": "Linked mentions", contenteditable: "false", hidden: true }),
  };
  panels.set(ed.view, p);
  return p;
}

export function detachBacklinks(ed) {
  panels.delete(ed.view);
}

/** Brings one pane's panel in line with what the pane shows. */
export function syncBacklinks(ed) {
  const p = panels.get(ed.view);
  if (!p) return;
  const path = ed.mode === "doc" && ed.shown ? ed.shown.path : null;
  const on_ = state.settings.backlinks_below_note === true && isNote(path) && !!state.vault;
  if (!on_) {
    p.token++;
    p.path = null;
    p.root.hidden = true;
    return;
  }
  if (p.path !== path) { p.path = path; p.linked = null; p.unlinked = null; p.root.replaceChildren(); }
  p.root.hidden = false;
  refresh(p);
}

function remeasure(p) {
  p.ed.view.requestMeasure();
}

async function refresh(p) {
  const mine = ++p.token;
  const path = p.path;
  let linked;
  try {
    linked = (await request("links.backlinks", { path })).backlinks;
  } catch (e) {
    return;
  }
  if (mine !== p.token || p.path !== path) return;
  p.linked = linked;
  if (!load().unlinkedOpen) p.unlinked = null;
  else {
    try {
      p.unlinked = await request("links.unlinked", { path });
    } catch (e) { p.unlinked = null; }
    if (mine !== p.token || p.path !== path) return;
  }
  render(p);
}

/** Opens a note at a line: Ctrl+click puts it in the other pane (the editor is split when it is not). */
function open(p, e, path, where) {
  if (e.ctrlKey || e.metaKey) {
    if (state.split) openInPane(otherIndex(state.panes.indexOf(p.ed.pane)), path);
    else splitPane("right", path);
    if (where.line) revealIn(path, where);
  } else gotoNote(path, where);
}

function render(p) {
  const path = p.path;
  const mem = load();
  const folded = !!mem.linked;
  const n = p.linked.length;
  const head = el("button.nb-head", { type: "button", "aria-expanded": String(!folded), onclick: () => { save({ linked: !folded }); render(p); } },
    el("span.nb-chev", { html: icon("chevron", 13) }),
    el("span.nb-title", {}, `${n} linked mention${n === 1 ? "" : "s"}`));
  const parts = [head];
  if (!folded) {
    if (!n) parts.push(el("div.nb-empty", {}, "No notes link here yet."));
    else {
      parts.push(el("div.nb-list", {}, ...p.linked.map((b) => el("div.bl-card", { "data-path": b.path },
        el("button.bl-title", { type: "button", title: b.path + "\nCtrl+click opens it in the other pane", onclick: (e) => open(p, e, b.path, b.contexts[0] ? { line: b.contexts[0].line } : {}) },
          el("span.bl-name", {}, b.name),
          b.count > 1 ? el("span.bl-count", { title: b.count + " links" }, String(b.count)) : null),
        ...b.contexts.map((c) => el("button.bl-ctx", { type: "button", title: "Line " + c.line, onclick: (e) => open(p, e, b.path, { line: c.line }) },
          ...contextNodes(c.text, c.link)))))));
    }
    parts.push(renderUnlinked(p, mem));
  }
  p.root.replaceChildren(...parts);
  remeasure(p);
}

function renderUnlinked(p, mem) {
  const openU = !!mem.unlinkedOpen;
  const total = p.unlinked ? p.unlinked.total : 0;
  const head = el("button.nb-head.nb-sub", { type: "button", "aria-expanded": String(openU), onclick: () => { save({ unlinkedOpen: !openU }); if (openU) { p.unlinked = null; render(p); } else refresh(p); } },
    el("span.nb-chev", { html: icon("chevron", 13) }),
    el("span.nb-title", {}, openU && p.unlinked ? `${total} unlinked mention${total === 1 ? "" : "s"}` : "Unlinked mentions"));
  const box = el("div.nb-unlinked", {}, head);
  if (openU && p.unlinked) {
    if (!p.unlinked.mentions.length) box.append(el("div.nb-empty", {}, "No other note mentions this one by name."));
    else {
      const target = p.path;
      box.append(el("div.nb-list", {}, ...p.unlinked.mentions.map((b) => el("div.bl-card.ul-card", { "data-path": b.path },
        el("button.bl-title", { type: "button", title: b.path, onclick: (e) => open(p, e, b.path, b.contexts[0] ? { line: b.contexts[0].line } : {}) },
          el("span.bl-name", {}, b.name),
          b.count > 1 ? el("span.bl-count", { title: b.count + " mentions" }, String(b.count)) : null),
        ...b.contexts.map((c) => el("div.ul-row", { "data-line": c.line },
          el("button.bl-ctx", { type: "button", title: "Line " + c.line, onclick: (e) => open(p, e, b.path, { line: c.line, needle: c.matched }) }, ...mentionNodes(c)),
          el("button.ul-link", { type: "button", title: `Turn “${c.matched}” into a link`, onclick: () => link(p, b, c, target) }, "Link")))))));
    }
  }
  return box;
}

async function link(p, note, c, target) {
  try {
    const r = await linkUnlinked(note, c, target);
    if (r.changed && p.path === target) { p.unlinked = r.fresh; return render(p); }
  } catch (e) {
    toast("Could not link the mention: " + e.message);
  }
  refresh(p);
}

// ---- keeping them current --------------------------------------------------------------------------

export function initNoteBacklinks() {
  let timer = null;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { for (const p of [...panels.values()]) syncBacklinks(p.ed); }, DEBOUNCE_MS);
  };
  on("settings", () => { for (const p of [...panels.values()]) syncBacklinks(p.ed); });
  on("vault", soon);
  on("active", soon);
  onEditorChange((kind) => { if (kind === "saved") soon(); });
  onEvent("links.changed", soon);
}
