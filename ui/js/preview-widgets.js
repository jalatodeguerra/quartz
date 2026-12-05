// The DOM widgets of live preview: bullets, checkboxes, rules, callout icons, code language labels,
// rendered tables and images, and the fold arrow.
import { WidgetType, EditorView, foldEffect, unfoldEffect, foldable, foldedRanges } from "../vendor/codemirror.js";
import { icon } from "./icons.js";

const SVG = "http://www.w3.org/2000/svg";

function span(cls, text) {
  const s = document.createElement("span");
  s.className = cls;
  if (text !== undefined) s.textContent = text;
  return s;
}

function svg(size, paths, sw = 2) {
  const s = document.createElementNS(SVG, "svg");
  for (const [k, v] of Object.entries({ width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": sw, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) s.setAttribute(k, v);
  for (const d of paths) {
    const p = document.createElementNS(SVG, "path");
    p.setAttribute("d", d);
    s.append(p);
  }
  return s;
}

/** A widget that only differs by a few values: `eq` compares them, so CodeMirror keeps the DOM. */
class Simple extends WidgetType {
  constructor(key) { super(); this.key = key; }
  eq(other) { return other.constructor === this.constructor && other.key === this.key; }
}

export class BulletWidget extends Simple {
  toDOM() { return span("cm-bullet", "•"); }
}

export class RuleWidget extends Simple {
  toDOM() {
    const hr = document.createElement("div");
    hr.className = "cm-rule";
    return hr;
  }
}

/** `[ ]` / `[x]` as a box. Clicking toggles the text of the note: the doc stays the only truth. */
export class CheckboxWidget extends WidgetType {
  /** `at` is the position of the character between the brackets. */
  constructor(checked, at) { super(); this.checked = checked; this.at = at; }
  eq(other) { return other.checked === this.checked && other.at === this.at; }
  toDOM(view) {
    const box = span("cm-task-box" + (this.checked ? " done" : ""));
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(this.checked));
    if (this.checked) box.append(svg(10, ["m5 12 5 5 9-11"], 2.6));
    // mousedown, not click: the editor must not move its cursor (and show the raw line) first.
    box.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!view.state.facet(EditorView.editable)) return; // the hover preview does not edit
      const now = view.state.sliceDoc(this.at, this.at + 1);
      if (now !== " " && now !== "x" && now !== "X") return;
      view.dispatch({ changes: { from: this.at, to: this.at + 1, insert: now === " " ? "x" : " " }, userEvent: "input.toggle" });
    });
    return box;
  }
  ignoreEvent() { return true; }
}

export const CALLOUTS = {
  note: { color: "note", title: "Note", paths: ["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"] },
  tip: { color: "tip", title: "Tip", paths: ["M12 3c1 3 5 4.5 5 9a5 5 0 0 1-10 0c0-2 1-3 2-4 .5 1 1 1.5 2 1.5 0-3 .5-4.5 1-6.5z"] },
  info: { color: "info", title: "Info", paths: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 16v-5", "M12 8h.01"] },
  warning: { color: "warning", title: "Warning", paths: ["M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z", "M12 9v4", "M12 17h.01"] },
  danger: { color: "danger", title: "Danger", paths: ["M13 2 4 14h7l-1 8 9-12h-7z"] },
  success: { color: "success", title: "Success", paths: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "m8.5 12 2.5 2.5 4.5-5"] },
  question: { color: "question", title: "Question", paths: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3", "M12 17h.01"] },
  quote: { color: "quote", title: "Quote", paths: ["M3 21c3 0 7-1 7-8V5H4v6h4", "M14 21c3 0 7-1 7-8V5h-6v6h4"] },
};
// Obsidian's other names for the same looks.
const ALIASES = {
  abstract: "note", summary: "note", tldr: "note", todo: "info", hint: "tip", important: "tip", check: "success", done: "success",
  help: "question", faq: "question", caution: "warning", attention: "warning", fail: "danger", failure: "danger", missing: "danger",
  error: "danger", bug: "danger", example: "note", cite: "quote",
};

/** The look (colour class, icon) of a callout type; unknown types look like a note. */
export function calloutKind(type) {
  const key = type.toLowerCase();
  return CALLOUTS[key] || CALLOUTS[ALIASES[key]] || CALLOUTS.note;
}

/** The icon of a callout's title line, followed by the title text when the note gave none. */
export class CalloutIconWidget extends Simple {
  constructor(type, fallbackTitle) { super(type + "|" + fallbackTitle); this.type = type; this.fallbackTitle = fallbackTitle; }
  toDOM() {
    const wrap = span("cm-callout-head" + (this.fallbackTitle ? "" : " solo"));
    wrap.append(span("cm-callout-icon"));
    wrap.firstChild.append(svg(16, calloutKind(this.type).paths, 2));
    if (this.fallbackTitle) wrap.append(span("cm-callout-fallback", this.fallbackTitle));
    return wrap;
  }
}

/** The language name at the top right of a code block. */
export class FenceLabelWidget extends Simple {
  toDOM() { return span("cm-fence-label", this.key); }
}

/** An image (or a note of why there is none) under or instead of its line. */
export class ImageWidget extends WidgetType {
  constructor(src, alt, name, width = 0) { super(); this.src = src; this.alt = alt; this.name = name; this.width = width; }
  eq(other) { return other.src === this.src && other.alt === this.alt && other.name === this.name && other.width === this.width; }
  toDOM() {
    const wrap = document.createElement("div");
    wrap.className = "cm-image";
    const missing = (why) => {
      wrap.replaceChildren(svg(26, ["M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", "M9 10a1 1 0 1 0 0-.01", "m21 16-5-5-9 9"], 1.6), span("", why + ": " + this.name));
      wrap.classList.add("missing");
    };
    if (!this.src) { missing("Image not found"); return wrap; }
    const img = document.createElement("img");
    img.alt = this.alt || this.name;
    img.draggable = false;
    img.addEventListener("error", () => missing("Can't load image"));
    if (this.width > 0) img.style.width = this.width + "px"; // ![[picture.png|300]]
    img.src = this.src;
    wrap.append(img);
    return wrap;
  }
  get estimatedHeight() { return 200; }
  ignoreEvent() { return false; }
}

// ---- tables ------------------------------------------------------------------------------------------

/** Splits a table row into trimmed cells; `\|` stays inside its cell. */
export function splitRow(line) {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  const cells = [];
  let cur = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\" && text[i + 1] === "|") { cur += "|"; i++; } else if (text[i] === "|") { cells.push(cur.trim()); cur = ""; } else cur += text[i];
  }
  cells.push(cur.trim());
  return cells;
}

/** Appends `text` to `parent` with `code`, **bold**, *italic*, ~~strike~~, [[wikilinks]] and [links](url) rendered. */
export function renderInline(parent, text) {
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|~~([^~]+)~~|\[\[([^\]]+)\]\]|\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) parent.append(text.slice(last, m.index));
    let node;
    if (m[1] !== undefined) { node = document.createElement("code"); node.textContent = m[1]; }
    else if (m[2] !== undefined || m[3] !== undefined) { node = document.createElement("strong"); renderInline(node, m[2] ?? m[3]); }
    else if (m[4] !== undefined) { node = document.createElement("em"); renderInline(node, m[4]); }
    else if (m[5] !== undefined) { node = document.createElement("del"); renderInline(node, m[5]); }
    else if (m[6] !== undefined) { node = span("cm-wikilink"); node.textContent = m[6].split("|").pop(); }
    else { node = span("cm-link"); node.textContent = m[7]; }
    parent.append(node);
    last = m.index + m[0].length;
  }
  if (last < text.length) parent.append(text.slice(last));
}

/** A table drawn as a grid. `rows` are { from, text } of the source lines (header, delimiter, body...). */
export class TableWidget extends WidgetType {
  constructor(rows) { super(); this.rows = rows; }
  eq(other) { return other.rows.length === this.rows.length && other.rows.every((r, i) => r.text === this.rows[i].text && r.from === this.rows[i].from); }
  toDOM(view) {
    const table = document.createElement("table");
    table.className = "cm-table";
    const align = (this.rows[1] ? splitRow(this.rows[1].text) : []).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : ""));
    const head = table.createTHead().insertRow();
    const body = table.createTBody();
    this.rows.forEach((row, i) => {
      if (i === 1) return; // the delimiter row
      const tr = i === 0 ? head : body.insertRow();
      tr.dataset.from = String(row.from);
      splitRow(row.text).forEach((cell, c) => {
        const td = document.createElement(i === 0 ? "th" : "td");
        if (align[c]) td.style.textAlign = align[c];
        renderInline(td, cell);
        tr.append(td);
      });
    });
    // A click puts the cursor on the row that was clicked, which turns the table back into text.
    table.addEventListener("mousedown", (e) => {
      const tr = e.target.closest("tr");
      if (!tr) return;
      e.preventDefault();
      const from = Number(tr.dataset.from);
      view.dispatch({ selection: { anchor: Math.min(view.state.doc.length, from) }, scrollIntoView: true });
      view.focus();
    });
    return table;
  }
  get estimatedHeight() { return this.rows.length * 34; }
  ignoreEvent() { return true; }
}

// ---- folding ---------------------------------------------------------------------------------------------

/** The arrow in the margin of a line that can fold: shown on hover, always shown when folded. */
export class FoldWidget extends WidgetType {
  constructor(folded) { super(); this.folded = folded; }
  eq(other) { return other.folded === this.folded; }
  toDOM(view) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "fold" + (this.folded ? " on" : "");
    b.tabIndex = -1;
    b.setAttribute("aria-label", this.folded ? "Unfold" : "Fold");
    b.setAttribute("aria-expanded", String(!this.folded));
    b.innerHTML = icon("chevron", 12, "", 2.4);
    b.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleFold(view, view.posAtDOM(b));
    });
    return b;
  }
  ignoreEvent() { return true; }
}

/** Folds the line at `pos` (the start of its line), or unfolds it when it is folded. */
export function toggleFold(view, pos) {
  const line = view.state.doc.lineAt(pos);
  let existing = null;
  foldedRanges(view.state).between(line.to, line.to, (from, to) => { if (from === line.to) existing = { from, to }; });
  if (existing) { view.dispatch({ effects: unfoldEffect.of(existing) }); return; }
  const range = foldable(view.state, line.from, line.to);
  if (range) view.dispatch({ effects: foldEffect.of(range) });
}
