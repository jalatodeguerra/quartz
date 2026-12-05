// Editing helpers: the "/" insert menu, the language list after ```, auto-closing pairs with smart
// overtyping, "- [" -> "- [ ] ", and Tab / Shift+Tab on list items. Enter continuing lists, tasks and
// quotes (and leaving them on an empty item) comes from @codemirror/lang-markdown's own keymap.
import {
  EditorView, EditorState, EditorSelection, Prec, keymap, syntaxTree, ensureSyntaxTree, autocompletion, closeBrackets,
  closeBracketsKeymap, startCompletion, indentLess, insertTab,
} from "../vendor/codemirror.js";
import { FENCE_LANGUAGES } from "./md-lang.js";
import { linkSource, linkContext } from "./linkcomplete.js";
import { tagSource, tagContext } from "./tagcomplete.js";
import { colibriComplete, colibriContext } from "./colibri-complete.js";

// ---- context -------------------------------------------------------------------------------------------------

/** True when `pos` is inside a code block (where "/" and "- [" are just text). */
function inCode(state, pos) {
  for (let n = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (n.name === "FencedCode" || n.name === "CodeBlock") return true;
  }
  return false;
}

const LIST_LINE = /^([ \t]*)([-*+]|\d+[.)])(?:[ \t]|$)/;

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ---- the slash menu ----------------------------------------------------------------------------------------

/**
 * Replaces [from, to] with `text`; the cursor goes `at` characters into it (or `at` to `end` selects).
 * Lines after the first keep the indentation of the line the menu was opened on.
 */
function put(view, from, to, text, at = text.length, end = at) {
  const indent = /^[ \t]*/.exec(view.state.doc.lineAt(from).text)[0];
  const pad = (s) => s.replace(/\n/g, "\n" + indent);
  const body = pad(text);
  // Offsets are given for the text before indentation; move them over the indentation added before them.
  const shift = (n) => pad(text.slice(0, n)).length;
  view.dispatch({
    changes: { from, to, insert: body },
    selection: EditorSelection.range(from + shift(at), from + shift(end)),
    scrollIntoView: true,
    userEvent: "input.complete",
  });
}

const TABLE = "| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |";

const SLASH = [
  { label: "Heading 1", glyph: "H1", detail: "# Big section title", run: (v, f, t) => put(v, f, t, "# ") },
  { label: "Heading 2", glyph: "H2", detail: "## Section title", run: (v, f, t) => put(v, f, t, "## ") },
  { label: "Heading 3", glyph: "H3", detail: "### Subsection title", run: (v, f, t) => put(v, f, t, "### ") },
  { label: "Task", glyph: "[ ]", detail: "A checkbox to tick off", run: (v, f, t) => put(v, f, t, "- [ ] ") },
  { label: "Bullet list", glyph: "•", detail: "A simple list", run: (v, f, t) => put(v, f, t, "- ") },
  { label: "Numbered list", glyph: "1.", detail: "A list in order", run: (v, f, t) => put(v, f, t, "1. ") },
  { label: "Table", glyph: "▦", detail: "3 columns, 2 rows", run: (v, f, t) => put(v, f, t, TABLE, 2, 10) },
  {
    label: "Code block", glyph: "{ }", detail: "Fenced code with a language",
    run: (v, f, t) => { put(v, f, t, "```\n\n```", 3); setTimeout(() => startCompletion(v), 0); },
  },
  { label: "Quote", glyph: "\"", detail: "> Set text apart", run: (v, f, t) => put(v, f, t, "> ") },
  { label: "Callout", glyph: "!", detail: "> [!note] a highlighted box", run: (v, f, t) => put(v, f, t, "> [!note] Title\n> ", 10, 15) },
  { label: "Divider", glyph: "—", detail: "A horizontal rule", run: (v, f, t) => put(v, f, t, "---\n") },
  { label: "Today's date", glyph: "31", detail: today(), run: (v, f, t) => put(v, f, t, today()) },
];

const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function slashSource(context) {
  const { state, pos } = context;
  const line = state.doc.lineAt(pos);
  const m = /^([ \t]*)\/([A-Za-z0-9 ]*)$/.exec(line.text.slice(0, pos - line.from));
  if (!m || inCode(state, line.from)) return null;
  const query = squash(m[2]);
  const options = SLASH.filter((c) => squash(c.label).includes(query)).map((c, i) => ({
    label: c.label,
    detail: c.detail,
    glyph: c.glyph,
    type: "slash",
    boost: -i, // keep the order of the list
    apply: (view, completion, from, to) => c.run(view, from, to),
  }));
  if (!options.length) return null;
  return { from: line.from + m[1].length, options, filter: false };
}

// ---- languages after ``` -----------------------------------------------------------------------------------

const LANG_NAMES = { colibri: "Colibri", js: "JavaScript", ts: "TypeScript", python: "Python", rust: "Rust", json: "JSON", html: "HTML", css: "CSS", bash: "Shell", sql: "SQL", yaml: "YAML", toml: "TOML", c: "C", cpp: "C++", go: "Go", java: "Java", xml: "XML", powershell: "PowerShell", diff: "Diff", dockerfile: "Dockerfile", markdown: "Markdown", text: "Plain text" };

function fenceSource(context) {
  const { state, pos } = context;
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const m = /^((?:[ \t]*>)*[ \t]*)(`{3,})([\w+#.-]*)$/.exec(before);
  if (!m) return null;
  // Only on the line that opens a block, not on the one that closes it.
  const tree = ensureSyntaxTree(state, line.to, 20) || syntaxTree(state);
  for (let n = tree.resolveInner(line.from + m[1].length, 1); n; n = n.parent) {
    if (n.name === "FencedCode" && n.from < line.from + m[1].length) return null;
  }
  const typed = m[3].toLowerCase();
  const options = FENCE_LANGUAGES.filter((l) => l.startsWith(typed) || (LANG_NAMES[l] || "").toLowerCase().startsWith(typed)).map((l, i) => ({
    label: l,
    detail: LANG_NAMES[l],
    type: "fence",
    boost: -i,
    apply: (view, completion, from, to) => {
      view.dispatch({ changes: { from, to, insert: m[2] + l }, selection: { anchor: from + m[2].length + l.length }, userEvent: "input.complete" });
      // A block made by typing ``` is already closed below: move into it.
      const end = view.state.doc.lineAt(from);
      if (end.number + 2 <= view.state.doc.lines && view.state.doc.line(end.number + 1).text === "" && view.state.doc.line(end.number + 2).text.trim().startsWith("```")) {
        view.dispatch({ selection: { anchor: view.state.doc.line(end.number + 1).from } });
      }
    },
  }));
  if (!options.length) return null;
  return { from: line.from + m[1].length, options, filter: false };
}

const completion = autocompletion({
  override: [slashSource, fenceSource, linkSource, tagSource, colibriComplete(false)],
  icons: false,
  defaultKeymap: true,
  maxRenderedOptions: 30,
  tooltipClass: (state) => {
    const link = linkContext(state, state.selection.main.head);
    if (link) return link.kind === "heading" ? "cm-menu-heading" : link.kind === "block" ? "cm-menu-block" : "cm-menu-link";
    if (tagContext(state, state.selection.main.head)) return "cm-menu-tag";
    if (colibriContext(state, state.selection.main.head)) return "cm-menu-code";
    const line = state.doc.lineAt(state.selection.main.head);
    return /^[ \t]*\//.test(line.text) ? "cm-menu-slash" : "cm-menu-fence";
  },
  addToOptions: [{
    // The glyph box in front of each entry of the slash menu.
    position: 20,
    render: (c) => {
      if (!c.glyph) return null;
      const g = document.createElement("span");
      g.className = "cm-menu-glyph";
      g.textContent = c.glyph;
      return g;
    },
  }],
});

// ---- typing -------------------------------------------------------------------------------------------------

const typing = EditorView.inputHandler.of((view, from, to, text) => {
  if (text.length !== 1) return false;
  const { state } = view;
  const line = state.doc.lineAt(from);
  const before = state.doc.sliceString(line.from, from);
  const after = state.doc.sliceString(to, line.to);

  // "- [" -> "- [ ] " (also "* [", "+ [", "1. [")
  if (text === "[" && from === to && after === "" && /^[ \t]*([-*+]|\d+[.)]) $/.test(before) && !inCode(state, from)) {
    view.dispatch({ changes: { from, insert: "[ ] " }, selection: { anchor: from + 4 }, userEvent: "input.type" });
    return true;
  }

  // Backticks: the third one at the start of a line opens a code block (with its closing fence).
  if (text === "`" && from === to && /^[ \t]*``$/.test(before) && after === "" && !inCode(state, from)) {
    view.dispatch({ changes: { from, insert: "`\n\n```" }, selection: { anchor: from + 1 }, userEvent: "input.type" });
    setTimeout(() => startCompletion(view), 0);
    return true;
  }

  if (text === "*" && !inCode(state, from)) {
    // Selected text is wrapped: *text*
    if (from !== to) {
      view.dispatch({ changes: [{ from, insert: "*" }, { from: to, insert: "*" }], selection: { anchor: from + 1, head: to + 1 }, userEvent: "input.type" });
      return true;
    }
    const prev = before.slice(-1);
    const next = after.slice(0, 1);
    // Typing over the closing "*" of a pair we made.
    if (next === "*" && prev !== "" && /[^*\s]/.test(prev)) {
      view.dispatch({ selection: { anchor: from + 1 }, userEvent: "input.type" });
      return true;
    }
    if (next === "*" && prev === "*") {
      view.dispatch({ selection: { anchor: from + 1 }, userEvent: "input.type" });
      return true;
    }
    // The second "*": ** becomes **|** (not after a third, and not in the middle of a word).
    if (prev === "*" && before.slice(-2, -1) !== "*" && (after === "" || /^[\s)\]]/.test(after))) {
      view.dispatch({ changes: { from, insert: "***" }, selection: { anchor: from + 1 }, userEvent: "input.type" });
      return true;
    }
  }
  return false;
});

// ---- lists --------------------------------------------------------------------------------------------------

/** Moves list items in or out. Items nest under the nearest item above that is not deeper. */
function shiftList(view, direction) {
  const { state } = view;
  const lines = new Set();
  for (const r of state.selection.ranges) {
    for (let n = state.doc.lineAt(r.from).number; n <= state.doc.lineAt(r.to).number; n++) lines.add(n);
  }
  const isList = [...lines].some((n) => LIST_LINE.test(state.doc.line(n).text));
  if (!isList) return false;
  const width = (text) => text.replace(/\t/g, "    ").length;
  const changes = [];
  for (const n of lines) {
    const line = state.doc.line(n);
    const m = LIST_LINE.exec(line.text);
    if (!m) continue;
    const indent = width(m[1]);
    let target = indent;
    for (let k = n - 1; k >= 1; k--) {
      const above = LIST_LINE.exec(state.doc.line(k).text);
      if (!above) { if (state.doc.line(k).text.trim() === "") continue; break; }
      const ai = width(above[1]);
      if (direction > 0 && ai <= indent) { target = ai + above[2].length + 1; break; }
      if (direction < 0 && ai < indent) { target = ai; break; }
      if (direction < 0 && k === 1) target = 0;
    }
    if (direction < 0 && target === indent) target = 0;
    if (direction > 0 && target <= indent) continue;
    if (direction < 0 && indent === 0) continue;
    changes.push({ from: line.from, to: line.from + m[1].length, insert: " ".repeat(target) });
  }
  // Nothing to nest under (the first item) or nowhere to go out to: the key is left to the caller, which
  // types a tab at the cursor, so that Tab never does nothing.
  if (!changes.length) return false;
  view.dispatch({ changes, userEvent: "input.indent" });
  return true;
}

const listKeys = keymap.of([
  {
    key: "Tab",
    // In a list: nest the item. Anywhere else, or when an item cannot nest: a tab character at the cursor, or
    // indent the selected lines (like any editor).
    run: (view) => shiftList(view, 1) || insertTab(view),
  },
  {
    key: "Shift-Tab",
    run: (view) => shiftList(view, -1) || indentLess(view),
  },
]);

/**
 * Enter on an empty list item, task or quote line leaves the list or quote at once. (The markdown
 * keymap does the same except that on the empty second item of a two-item list it makes the list
 * "loose" instead, and it takes the "[ ]" of an empty task for content.) Everything else, which is
 * continuing lists, tasks and quotes, is left to the markdown keymap.
 */
const EMPTY_ITEM = /^([ \t]*(?:>[ \t]*)*)([-*+]|\d+[.)])[ \t]*(?:\[[ xX]\][ \t]*)?$/;
const EMPTY_QUOTE = /^[ \t]*(?:>[ \t]*)+$/;
const emptyItemEnter = keymap.of([{
  key: "Enter",
  run(view) {
    const sel = view.state.selection.main;
    const line = view.state.doc.lineAt(sel.head);
    if (!sel.empty || sel.head !== line.to || inCode(view.state, line.from)) return false;
    let m;
    if (EMPTY_QUOTE.test(line.text) && !LIST_LINE.test(line.text)) {
      view.dispatch({ changes: { from: line.from, to: line.to }, selection: { anchor: line.from }, userEvent: "input" });
      return true;
    }
    if (!(m = EMPTY_ITEM.exec(line.text))) return false;
    if (m[1].length > 0 && m[1].indexOf(">") < 0) return shiftList(view, -1); // nested: one level out
    const keep = line.from + m[1].length;
    view.dispatch({ changes: { from: keep, to: line.to }, selection: { anchor: keep }, userEvent: "input" });
    return true;
  },
}]);

/** Auto-closing ( [ and `; the markdown language data only says which brackets (no quotes: prose has apostrophes). */
const bracketData = EditorState.languageData.of((state, pos) => (inCode(state, pos) ? [] : [{ closeBrackets: { brackets: ["(", "[", "`"], before: ")]}:;>,."} }]));

export const helpers = [
  Prec.high(typing),
  Prec.high(listKeys),
  Prec.highest(emptyItemEnter),
  bracketData,
  closeBrackets(),
  keymap.of(closeBracketsKeymap),
  completion,
];
