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
