// Completion after "[[": the notes of the vault (backend method links.complete: fuzzy on name and path,
// recently opened and much linked notes first), a last row that creates the note being typed, and after
// "[[Note#" the headings of that note, and after "[[Note#^" its paragraphs (a block reference: the one you pick gets a
// generated "^abc123" id at the end of its last line when it has none, and the link names that id). After
// "[[Note|" there is nothing to offer. Accepting writes the name
// and the closing "]]" unless they are already there (the editor closes "[[" by itself).
import { syntaxTree } from "../vendor/codemirror.js";
import { request } from "./backend.js";
import { state } from "./state.js";
import { toast } from "./dom.js";
import { headingsOf } from "./headings.js";
import { createNamed } from "./fileops.js";
import { flushPath } from "./editor.js";

const NOTE = /!?\[\[([^\[\]|#]*)$/;
const BLOCK = /!?\[\[([^\[\]|#]*)#\^([^\[\]|#]*)$/;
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
  let m = BLOCK.exec(before);
  if (m) return { kind: "block", page: m[1], query: m[2], from: pos - m[2].length, line: line.number };
  m = HEADING.exec(before);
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

/** The databases and canvases whose name or path matches the typed text (the backend's list is of notes only). */
function fileOptions(query) {
  const q = query.trim().toLowerCase();
  const out = [];
  for (const [path, node] of state.files) {
    if (node.kind !== "file" || node.virtual || !/\.(base|canvas)$/i.test(path)) continue;
    const name = path.slice(path.lastIndexOf("/") + 1);
    const at = q ? name.toLowerCase().indexOf(q) : 0;
    if (at < 0 && !path.toLowerCase().includes(q)) continue;
    out.push({ name, path, at: at < 0 ? 99 : at });
  }
  out.sort((a, b) => a.at - b.at || a.name.localeCompare(b.name));
  return out.slice(0, 8).map((f, i) => ({
    label: f.name,
    detail: /\.base$/i.test(f.name) ? "Database" : "Canvas",
    type: "link",
    boost: -500 - i,
    apply: (view, c, from, to) => acceptLink(view, from, to, f.name),
  }));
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
  const files = fileOptions(ctx.query);
  const exists = files.some((o) => o.label.toLowerCase() === typed.toLowerCase()) || list.some((s) => s.link.toLowerCase() === typed.toLowerCase() || s.name.toLowerCase() === typed.toLowerCase() || s.path.toLowerCase() === typed.toLowerCase() + ".md");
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
  options.splice(options.findIndex((o) => o.type === "create") < 0 ? options.length : options.findIndex((o) => o.type === "create"), 0, ...files);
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

const ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

/** A fresh block id: six random letters and digits (the backend makes sure it is not used in the note). */
export function newBlockId() {
  return Array.from({ length: 6 }, () => ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)]).join("");
}

/**
 * Block references: the paragraphs, list items and quotes of the note (the note being written, or the one the
 * link names). Picking one writes its id into the link. A block without an id gets one: in this note by an edit
 * of the text, in another note through the backend (links.ensure_block), after that note's unsaved text is saved.
 */
async function blockOptions(context, ctx) {
  const here = ctx.page.trim() === "";
  let data;
  await sleep(40);
  if (context.aborted) return null;
  try {
    if (here) data = await request("links.blocks", { text: context.state.doc.toString() });
    else {
      const found = await request("links.resolve", { target: ctx.page, from: state.active || "" });
      if (!found.path) return null;
      await flushPath(found.path); // the lines the backend counts are the ones on disk
      data = await request("links.blocks", { target: ctx.page, from: state.active || "" });
    }
  } catch (e) {
    return null;
  }
  if (context.aborted || !data.blocks) return null;
  const want = ctx.query.trim().toLowerCase();
  const cursorLine = context.state.doc.lineAt(context.pos).number;
  const blocks = data.blocks.filter((b) => b.text && (!here || cursorLine < b.start || cursorLine > b.end) && (!want || b.text.toLowerCase().includes(want) || b.id.toLowerCase().startsWith(want)));
  if (!blocks.length) return null;
  const options = blocks.map((b, i) => ({
    label: b.text,
    detail: b.id ? "^" + b.id : "new id",
    type: "block",
    boost: -i,
    apply: (view, c, from, to) => acceptBlock(view, from, to, b, here ? null : data.path),
  }));
  return { from: ctx.from, options, filter: false };
}

function acceptBlock(view, from, to, block, path) {
  const id = block.id || newBlockId();
  acceptLink(view, from, to, id);
  if (block.id) return;
  if (!path) {
    // This note: the id goes on the last line of the block, in the same note the link is written in.
    const line = view.state.doc.line(Math.min(block.end, view.state.doc.lines));
    view.dispatch({ changes: { from: line.to, insert: " ^" + id }, userEvent: "input.complete" });
    return;
  }
  request("links.ensure_block", { path, start: block.start, id }).then((r) => {
    if (r.id === id) return;
    // The paragraph had an id after all: the link names that one.
    const doc = view.state.doc.toString();
    const at = doc.indexOf("#^" + id);
    if (at >= 0) view.dispatch({ changes: { from: at + 2, to: at + 2 + id.length, insert: r.id }, userEvent: "input.complete" });
  }).catch((e) => toast("Could not give the paragraph an id: " + e.message));
}

/** The completion source for the editor (see helpers.js). */
export function linkSource(context) {
  const ctx = linkContext(context.state, context.pos);
  if (!ctx || inCode(context.state, context.pos)) return null;
  if (ctx.kind === "block") return blockOptions(context, ctx);
  return ctx.kind === "heading" ? headingOptions(context, ctx) : noteOptions(context, ctx);
}
