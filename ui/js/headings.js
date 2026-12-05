// The headings of a CodeMirror state (shared by the outline and by links that jump to a heading).
import { syntaxTree, ensureSyntaxTree } from "../vendor/codemirror.js";

/** Plain text of a heading's markdown (no #, no emphasis, links reduced to their text). */
export function plain(text) {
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

/** The position of the heading a link names (`Heading` as written after the #), or null. */
export function findHeading(st, wanted) {
  const want = plain(wanted).toLowerCase();
  if (!want) return null;
  const list = headingsOf(st);
  const exact = list.find((h) => h.text.toLowerCase() === want);
  if (exact) return exact.from;
  const part = list.find((h) => h.text.toLowerCase().includes(want));
  return part ? part.from : null;
}

const BLOCK_END = /(?:^|[ \t])\^([\p{L}\p{N}-]+)[ \t]*$/u;

/** The id at the end of a line of text (`some words ^abc123`), or "". */
export function blockIdOf(line) {
  const m = BLOCK_END.exec(line);
  return m ? m[1] : "";
}

/**
 * Where the block `id` is in `text`: { start, end } (1-based lines of its paragraph or list item) or null.
 * An id alone on its line belongs to the block before it.
 */
export function findBlockLines(text, id) {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => blockIdOf(l) === id);
  if (at < 0) return null;
  let end = at;
  if (lines[at].trim() === "^" + id) {
    end = at - 1;
    while (end >= 0 && lines[end].trim() === "") end--;
    if (end < 0) return null;
  }
  let start = end;
  const isItem = (l) => /^\s*([-*+]|\d+[.)])\s/.test(l);
  const isQuote = (l) => /^\s*>/.test(l);
  while (start > 0) {
    const prev = lines[start - 1];
    if (prev.trim() === "" || /^\s{0,3}#{1,6}(\s|$)/.test(prev) || /^\s*(```|~~~)/.test(prev)) break;
    if (isItem(lines[start]) || isQuote(prev) !== isQuote(lines[end])) break;
    start--;
  }
  return { start: start + 1, end: end + 1 };
}

/** The position of the start of the block `id` in a state, or null. */
export function findBlock(st, id) {
  const range = findBlockLines(st.doc.toString(), id);
  return range ? st.doc.line(Math.min(range.start, st.doc.lines)).from : null;
}
