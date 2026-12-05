// Runnable ```colibri blocks in the note: a small toolbar (Run / Stop, Copy) at the right of the block's first
// line, and the output of the last run under the block. Works in live preview and in source mode.
//
// The output is not part of the note: it lives in the note's editor state (a StateField), follows the block
// when text is added above it, and goes away with the tab. Ctrl+Enter runs the block the cursor is in; with a
// selection it runs the selection in the console instead (see console.js).
import {
  StateField, StateEffect, Decoration, WidgetType, EditorView, keymap, Prec, syntaxTree,
} from "../vendor/codemirror.js";
import { toast, copyText } from "./dom.js";
import { icon } from "./icons.js";
import { newRunId, startRun, stopRun } from "./code.js";
import { runSource, fmtMs } from "./console.js";

/** What the editor tells this module: which note is shown and how to change the state of any open note. */
let host = { path: () => null, apply: () => {} };
export function setCodeHost(h) { host = h; }

const MAX_OUT_CHARS = 200_000;
const FENCE_OPEN = /^[\s>]*(```+|~~~+)\s*colibri\b/i;

// ---- finding the blocks ----------------------------------------------------------------------------------

const SKIP = new Set(["Paragraph", "ATXHeading1", "ATXHeading2", "ATXHeading3", "ATXHeading4", "ATXHeading5", "ATXHeading6", "Table", "HTMLBlock", "CommentBlock"]);

/** The ```colibri blocks of the document: { from, openTo, bodyFrom, bodyTo, to, closed, body, startLine }. */
export function colibriBlocks(state) {
  const doc = state.doc;
  const out = [];
  syntaxTree(state).iterate({
    enter: (ref) => {
      if (ref.name === "FencedCode") {
        const info = ref.node.getChild("CodeInfo");
        const lang = info ? doc.sliceString(info.from, info.to).trim().split(/\s+/)[0].toLowerCase() : "";
        if (lang === "colibri") {
          const open = doc.lineAt(ref.from);
          const marks = ref.node.getChildren("CodeMark");
          const closed = marks.length >= 2;
          const close = closed ? doc.lineAt(ref.to) : doc.line(doc.lines);
          const bodyFrom = Math.min(open.to + 1, doc.length);
          const bodyTo = closed ? Math.max(bodyFrom, close.from - 1) : doc.length;
          const body = open.number === (closed ? close.number : doc.lines) ? "" : doc.sliceString(bodyFrom, bodyTo);
          out.push({ from: open.from, openTo: open.to, bodyFrom, bodyTo, to: close.to, closed, body, startLine: open.number + 1 });
        }
        return false;
      }
      return SKIP.has(ref.name) ? false : undefined;
    },
  });
  return out;
}

/** The colibri block the position is in (fences included), or null. */
export function blockAt(state, pos) {
  return colibriBlocks(state).find((b) => pos >= b.from && pos <= b.to) || null;
}

// ---- the output of runs, per note ------------------------------------------------------------------------

const startEffect = StateEffect.define(); // { id, pos }
const appendEffect = StateEffect.define(); // { id, kind, text }
const doneEffect = StateEffect.define(); // { id, ok, ms, error, line }
const clearEffect = StateEffect.define(); // { id }

function startOutput(list, { id, pos }) {
  return [...list.filter((o) => o.pos !== pos), { id, pos, status: "running", segs: [], chars: 0, ms: 0, error: "", line: 0, rev: 0 }];
}

function appendOutput(o, { kind, text }) {
  const stream = kind === "stderr" ? "err" : "out";
  const segs = o.segs.slice();
  const last = segs[segs.length - 1];
  if (last && last.stream === stream) segs[segs.length - 1] = { stream, text: last.text + text };
  else segs.push({ stream, text });
  let chars = o.chars + text.length;
  while (chars > MAX_OUT_CHARS && segs.length) {
    const drop = chars - MAX_OUT_CHARS;
    if (segs[0].text.length <= drop) { chars -= segs[0].text.length; segs.shift(); } else { segs[0] = { ...segs[0], text: segs[0].text.slice(drop) }; chars -= drop; }
  }
  return { ...o, segs, chars, rev: o.rev + 1 };
}

const outputs = StateField.define({
  create: () => [],
  update(list, tr) {
    let next = list;
    if (tr.docChanged && next.length) {
      next = next.map((o) => ({ ...o, pos: tr.changes.mapPos(o.pos, 1) }));
      // An output stays only while a colibri fence still starts on the line where it was.
      next = next.filter((o) => {
        const line = tr.state.doc.lineAt(Math.min(o.pos, tr.state.doc.length));
        return line.from === o.pos && FENCE_OPEN.test(line.text);
      });
    }
    for (const e of tr.effects) {
      if (e.is(startEffect)) next = startOutput(next, e.value);
      else if (e.is(appendEffect)) next = next.map((o) => (o.id === e.value.id ? appendOutput(o, e.value) : o));
      else if (e.is(doneEffect)) next = next.map((o) => (o.id === e.value.id ? { ...o, status: e.value.ok ? "ok" : "error", ms: e.value.ms || 0, error: e.value.error || "", line: e.value.line || 0, rev: o.rev + 1 } : o));
      else if (e.is(clearEffect)) next = next.filter((o) => o.id !== e.value.id);
    }
    return next;
  },
});

// ---- widgets -----------------------------------------------------------------------------------------------

function button(cls, label, title, iconHtml, onclick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "run-btn " + cls;
  b.tabIndex = -1;
  b.title = title;
  b.setAttribute("aria-label", title);
  b.innerHTML = iconHtml + (label ? `<span>${label}</span>` : "");
  // mousedown, not click: the editor must keep its cursor where it is.
  b.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); onclick(); });
  return b;
}

class ToolbarWidget extends WidgetType {
  constructor(pos, runId) { super(); this.pos = pos; this.runId = runId; } // runId: set while the block runs
  eq(o) { return o.pos === this.pos && o.runId === this.runId; }
  toDOM(view) {
    const bar = document.createElement("span");
    bar.className = "run-bar";
    bar.contentEditable = "false";
    const id = this.runId;
    if (id) bar.append(button("stop", "Stop", "Stop (the run ends at once)", icon("stop", 11), () => stopRun(id)));
    else bar.append(button("run", "Run", "Run the block (Ctrl+Enter)", icon("play", 11), () => { const b = blockAt(view.state, view.posAtDOM(bar)); if (b) runBlock(view, b); }));
    bar.append(button("copy", "", "Copy the code", icon("copy", 12), async () => {
      const b = blockAt(view.state, view.posAtDOM(bar));
      if (b && await copyText(b.body)) toast("Copied the code", "info");
    }));
    return bar;
  }
  ignoreEvent() { return true; }
}

function fillOutput(dom, o, view) {
  dom.dataset.status = o.status;
  dom.dataset.id = o.id;
  const head = dom.querySelector(".run-out-head");
  const body = dom.querySelector(".run-out-body");
  const label = o.status === "running" ? "Running…" : o.status === "ok" ? "Output" : "Error";
  head.querySelector(".run-out-state").textContent = label;
  head.querySelector(".run-out-ms").textContent = o.status === "running" ? "" : fmtMs(o.ms);
  const stick = body.scrollHeight - body.scrollTop - body.clientHeight < 12;
  const nodes = o.segs.map((s) => {
    const span = document.createElement("span");
    span.className = s.stream;
    span.textContent = s.text;
    return span;
  });
  if (o.status === "error") {
    const err = document.createElement("span");
    err.className = "fail";
    err.textContent = (o.segs.length && !o.segs[o.segs.length - 1].text.endsWith("\n") ? "\n" : "") + o.error;
    nodes.push(err);
  } else if (o.status === "ok" && !o.segs.length) {
    const none = document.createElement("span");
    none.className = "none";
    none.textContent = "(no output)";
    nodes.push(none);
  }
  body.replaceChildren(...nodes);
  if (stick) body.scrollTop = body.scrollHeight;
}

class OutputWidget extends WidgetType {
  constructor(o) { super(); this.o = o; }
  eq(other) { return other.o.id === this.o.id && other.o.rev === this.o.rev && other.o.status === this.o.status; }
  toDOM(view) {
    const dom = document.createElement("div");
    dom.className = "run-out";
    dom.contentEditable = "false";
    const head = document.createElement("div");
    head.className = "run-out-head";
    const dot = document.createElement("span");
    dot.className = "run-out-dot";
    const state = document.createElement("span");
    state.className = "run-out-state";
    const ms = document.createElement("span");
    ms.className = "run-out-ms";
    const close = button("close", "", "Clear the output", icon("close", 11), () => {
      const id = dom.dataset.id;
      if (dom.dataset.status === "running") stopRun(id);
      view.dispatch({ effects: clearEffect.of({ id }) });
    });
    close.classList.add("run-out-clear");
    head.append(dot, state, ms, close);
    const body = document.createElement("pre");
    body.className = "run-out-body";
    body.tabIndex = 0;
    dom.append(head, body);
    fillOutput(dom, this.o, view);
    return dom;
  }
  updateDOM(dom, view) { fillOutput(dom, this.o, view); return true; }
  get estimatedHeight() { return 70; }
  ignoreEvent() { return true; }
}

function build(state) {
  const list = state.field(outputs);
  const out = [];
  for (const b of colibriBlocks(state)) {
    const o = list.find((x) => x.pos === b.from);
    out.push(Decoration.line({ class: "cm-runnable" }).range(b.from));
    out.push(Decoration.widget({ widget: new ToolbarWidget(b.from, o && o.status === "running" ? o.id : ""), side: 1 }).range(b.openTo));
    if (o) {
      out.push(Decoration.line({ class: "cm-run-last" }).range(state.doc.lineAt(b.to).from));
      out.push(Decoration.widget({ widget: new OutputWidget(o), block: true, side: 1 }).range(b.to));
    }
  }
  return Decoration.set(out, true);
}

const decorations = StateField.define({
  create: (state) => build(state),
  update(value, tr) {
    const changed = tr.docChanged || tr.effects.some((e) => e.is(startEffect) || e.is(appendEffect) || e.is(doneEffect) || e.is(clearEffect)) || syntaxTree(tr.startState) !== syntaxTree(tr.state);
    return changed ? build(tr.state) : value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// ---- running ---------------------------------------------------------------------------------------------

/** Runs a block of the shown note: its output appears under it. A block that is running is left alone. */
export function runBlock(view, block) {
  const path = host.path();
  if (!path) return false;
  if (!block.closed && !block.body.trim()) { toast("The block is empty.", "info"); return false; }
  const running = view.state.field(outputs).find((o) => o.pos === block.from && o.status === "running");
  if (running) return true;
  const id = newRunId("blk");
  view.dispatch({ effects: startEffect.of({ id, pos: block.from }) });
  startRun(id, block.body, path, {
    output: (kind, text) => host.apply(path, [appendEffect.of({ id, kind, text })]),
    done: (d) => host.apply(path, [doneEffect.of({ id, ok: d.ok, ms: d.ms, error: d.error, line: d.line })]),
  });
  return true;
}

/** The selected text of the shown note (several ranges are joined with a newline). */
export function selectedSource(state) {
  return state.selection.ranges.filter((r) => !r.empty).map((r) => state.sliceDoc(r.from, r.to)).join("\n");
}

/** Runs the selection as Colibri, in the console. */
export function runSelection(view) {
  const source = selectedSource(view.state);
  if (!source.trim()) return false;
  const path = host.path() || "note";
  runSource(source, "selection of " + path.split("/").pop().replace(/\.md$/i, ""));
  return true;
}

/** Runs the colibri block the cursor is in. */
export function runCursorBlock(view) {
  const block = blockAt(view.state, view.state.selection.main.head);
  return block ? runBlock(view, block) : false;
}

/** Ctrl+Enter: the selection when there is one, else the colibri block the cursor is in. */
export function runAtCursor(view) {
  if (view.state.selection.ranges.some((r) => !r.empty)) return runSelection(view);
  return runCursorBlock(view);
}

export function cursorInBlock(state) {
  return !!blockAt(state, state.selection.main.head);
}

export const codeBlocks = [
  outputs,
  decorations,
  Prec.highest(keymap.of([{ key: "Mod-Enter", run: runAtCursor }])),
];
