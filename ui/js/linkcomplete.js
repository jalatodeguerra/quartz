// Completion after "[[": the notes of the vault (backend method links.complete: fuzzy on name and path,
// recently opened and much linked notes first), a last row that creates the note being typed, and after
// "[[Note#" the headings of that note. After "[[Note|" there is nothing to offer. Accepting writes the name
// and the closing "]]" unless they are already there (the editor closes "[[" by itself).
import { syntaxTree } from "../vendor/codemirror.js";
import { request } from "./backend.js";
import { state } from "./state.js";
import { toast } from "./dom.js";
import { headingsOf } from "./headings.js";
import { createNamed } from "./fileops.js";

const NOTE = /!?\[\[([^\[\]|#]*)$/;
const HEADING = /!?\[\[([^\[\]|#]*)#([^\[\]|#]*)$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function inCode(st, pos) {
  for (let n = syntaxTree(st).resolveInner(pos, -1); n; n = n.parent) {
    if (n.name === "FencedCode" || n.name === "CodeBlock" || n.name === "InlineCode") return true;
  }
  return false;
}

/** What kind of link text is being typed at the cursor: { kind: "note" | "heading", from, ... } or null. */
export function linkContext(st, pos) {
  const line = st.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  let m = HEADING.exec(before);
  if (m) return { kind: "heading", page: m[1], query: m[2], from: pos - m[2].length };
  m = NOTE.exec(before);
  if (m) return { kind: "note", query: m[1], from: pos - m[1].length };
  return null;
}

/**
 * Puts `text` where the typed part (from..to) was and finishes the link: the "]]" are added when missing,
 * and the cursor ends up after them. A closing "]]" further on the line (after a "|alias" or "#heading")
 * is left as it is and the cursor stays after the text.
 */
export function acceptLink(view, from, to, text) {
  const line = view.state.doc.lineAt(to);
  const after = line.text.slice(to - line.from);
  const have = Math.min(2, /^\]*/.exec(after)[0].length);
  if (have === 0 && /^[^\[\]]*\]\]/.test(after)) {
    view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: "input.complete" });
    return;
  }
  const insert = text + "]".repeat(2 - have);
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + text.length + 2 }, userEvent: "input.complete" });
}

async function noteOptions(context, ctx) {
  await sleep(40); // typing fast: only the last question is sent
  if (context.aborted) return null;
  let list;
  try {
    list = await request("links.complete", { query: ctx.query, from: state.active || "" });
  } catch (e) {
    return null;
  }
  if (context.aborted) return null;
  const options = list.map((s, i) => ({
    label: s.name,
    detail: s.folder,
    type: "link",
    boost: -i,
    apply: (view, c, from, to) => acceptLink(view, from, to, s.link),
  }));
  const typed = ctx.query.trim();
  const exists = list.some((s) => s.link.toLowerCase() === typed.toLowerCase() || s.name.toLowerCase() === typed.toLowerCase() || s.path.toLowerCase() === typed.toLowerCase() + ".md");
  if (typed && !exists) {
    options.push({
      label: `Create note ‘${typed}’`,
      detail: typed.includes("/") ? "New note" : "New note in the vault root",
      glyph: "+",
      type: "create",
      boost: -1000,
      apply: (view, c, from, to) => {
        acceptLink(view, from, to, typed);
        createNamed(typed).catch((e) => toast("Could not create the note: " + e.message));
      },
    });
  }
  if (!options.length) return null;
  return { from: ctx.from, options, filter: false };
}

async function headingOptions(context, ctx) {
  let headings;
  if (ctx.page.trim() === "") {
    headings = headingsOf(context.state).map((h) => ({ level: h.level, text: h.text }));
  } else {
    await sleep(40);
    if (context.aborted) return null;
    try {
      headings = await request("links.headings", { target: ctx.page, from: state.active || "" });
    } catch (e) {
      return null;
    }
    if (context.aborted) return null;
  }
  const want = ctx.query.trim().toLowerCase();
  const options = headings
    .filter((h) => h.text && (!want || h.text.toLowerCase().includes(want)))
    .map((h, i) => ({
      label: h.text,
      detail: "H" + h.level,
      type: "heading",
      boost: -i,
      apply: (view, c, from, to) => acceptLink(view, from, to, h.text.replace(/[#|\[\]]/g, " ").replace(/\s+/g, " ").trim()),
    }));
  if (!options.length) return null;
  return { from: ctx.from, options, filter: false };
}

/** The completion source for the editor (see helpers.js). */
export function linkSource(context) {
  const ctx = linkContext(context.state, context.pos);
  if (!ctx || inCode(context.state, context.pos)) return null;
  return ctx.kind === "heading" ? headingOptions(context, ctx) : noteOptions(context, ctx);
}
