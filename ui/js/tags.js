// Tags in the text of a note, by the same rules as tags.colibri: `#tag` and `#parent/child` (letters,
// digits, `_`, `-`, `/`; at least one character that is not a digit), starting at the start of a line or
// after a space, tab, `(`, `[` or `{`; never `# Heading`, `Note#Heading`, `](#anchor)`. The page uses it
// to draw tags as pills and to know when `#` starts a tag to complete; the tag index itself is the
// backend's (tags.list / tags.complete).
import { syntaxTree } from "../vendor/codemirror.js";

export const TAG_CHAR = /[\p{L}\p{N}_\/-]/u;

/** Whether `tag` (no #) is a tag. */
export function validTag(tag) {
  if (!tag || tag.startsWith("/") || tag.endsWith("/") || tag.includes("//")) return false;
  return /[^\p{N}\/]/u.test(tag) && [...tag].every((c) => TAG_CHAR.test(c));
}

/** True when a tag may start right after `before` (the text of the line in front of the `#`). */
export function startsTag(before) {
  if (before === "" || /[ \t{\[]$/.test(before)) return true;
  return before.endsWith("(") && !before.endsWith("](");
}

/** The tags of one line: [{ from, to, tag }] (from is the `#`). `skip` holds [from, to) spans to leave alone. */
export function scanTags(line, skip = []) {
  const out = [];
  let from = 0;
  while (from < line.length) {
    const at = line.indexOf("#", from);
    if (at < 0) break;
    const cover = skip.find(([a, b]) => at >= a && at < b);
    if (cover) { from = cover[1]; continue; }
    if (!startsTag(line.slice(0, at))) { from = at + 1; continue; }
    let end = at + 1;
    while (end < line.length && TAG_CHAR.test(line[end])) end++;
    let tag = line.slice(at + 1, end);
    const dbl = tag.indexOf("//");
    if (dbl >= 0) tag = tag.slice(0, dbl);
    tag = tag.replace(/\/+$/, "");
    from = at + 1 + tag.length;
    if (validTag(tag)) out.push({ from: at, to: at + 1 + tag.length, tag });
  }
  return out;
}

/** The number of the last line of the front matter of a document (0 when it has none). */
export function frontMatterEnd(doc) {
  if (doc.lines < 2 || doc.line(1).text.trimEnd() !== "---") return 0;
  const last = Math.min(doc.lines, 400);
  for (let n = 2; n <= last; n++) {
    const t = doc.line(n).text.trimEnd();
    if (t === "---" || t === "...") return n;
  }
  return 0;
}

const NOT_TEXT = new Set(["FencedCode", "CodeBlock", "InlineCode", "Link", "Image", "URL", "WikiLink", "WikiEmbed", "Autolink", "HTMLBlock", "HTMLTag", "CommentBlock", "Comment"]);

/** Whether the syntax tree puts `pos` inside code, a link or HTML (where `#x` is just text). */
export function inNonText(state, pos) {
  for (let n = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) if (NOT_TEXT.has(n.name)) return true;
  return false;
}
