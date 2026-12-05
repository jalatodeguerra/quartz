// The outline pane: the headings of the shown note, indented by level, rebuilt a moment after you stop
// typing. Click one to jump there; the heading that contains the cursor is highlighted.
import { syntaxTree, ensureSyntaxTree } from "../vendor/codemirror.js";
import { el } from "./dom.js";
import { onEditorChange, shownState, jumpTo } from "./editor.js";

const DEBOUNCE_MS = 200;

/** Plain text of a heading's markdown (no #, no emphasis, links reduced to their text). */
function plain(text) {
  return text
    .replace(/!?\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*_~]/g, "")
    .trim();
}

/** [{ level, text, from }] for the headings of a state (top level headings only). */
export function headingsOf(st) {
  const tree = ensureSyntaxTree(st, st.doc.length, 50) || syntaxTree(st);
  const out = [];
  for (let n = tree.topNode.firstChild; n; n = n.nextSibling) {
    const m = /^(ATX|Setext)Heading(\d)$/.exec(n.name);
    if (!m) continue;
    let text;
    if (m[1] === "ATX") text = st.doc.sliceString(n.from, n.to).replace(/^#{1,6}[ \t]*/, "").replace(/[ \t]+#+[ \t]*$/, "");
    else text = st.doc.lineAt(n.from).text;
    out.push({ level: Number(m[2]), text: plain(text), from: n.from });
  }
  return out;
}

export function initOutline(host) {
  let headings = [];
  let items = [];
  let timer = null;

  function rebuild() {
    const st = shownState();
    headings = st ? headingsOf(st) : [];
    if (!headings.length) {
      host.replaceChildren(el("div.panel-empty", {}, st ? "No headings in this note." : "No note open."));
      items = [];
      return;
    }
    items = headings.map((h) => el("button.row.outline-item", {
      type: "button",
      "data-level": h.level,
      "data-pos": h.from,
      title: h.text,
      style: `padding-left: ${8 + (h.level - 1) * 12}px`,
      onclick: () => jumpTo(h.from),
    }, h.text || "(empty heading)"));
    host.replaceChildren(...items);
    highlight();
  }

  /** Marks the last heading at or before the cursor. */
  function highlight() {
    const st = shownState();
    if (!st) return;
    const head = st.selection.main.head;
    let current = -1;
    headings.forEach((h, i) => { if (h.from <= head) current = i; });
    items.forEach((b, i) => {
      if (i === current) b.setAttribute("aria-current", "location");
      else b.removeAttribute("aria-current");
    });
  }

  onEditorChange((kind) => {
    if (kind === "selection") { highlight(); return; }
    clearTimeout(timer);
    if (kind === "shown") { rebuild(); return; }
    timer = setTimeout(rebuild, DEBOUNCE_MS);
    highlight();
  });
  rebuild();
}
