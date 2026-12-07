// Blocks of a markdown note and the edits that move them: the logic behind the drag handles (drag-handles.js).
//
// A block is a top-level piece of the Lezer markdown tree (paragraph, heading, quote or callout, code block, table, rule, ...)
// or a list item with everything nested in it. Front matter is not a block. Everything here works on an EditorState and
// returns changes; nothing touches a view, so it can run (and be tested) without a DOM.
//
//   blocksAt(state, line)         the blocks a line belongs to, outermost first (a nested item has its parent items before it)
//   blockAt(state, line)          the innermost one, or null on a blank line, in front matter and the like
//   moveSlots(state, block, line) the places a block may be dropped near `line` (each a "slot"), see dropSlots
//   buildMove(state, block, slot) the transaction specs that move the block into the slot
//   deleteBlock, duplicateBlock, turnInto, stepSlot: the same for the block menu and the Alt+Shift+Up/Down keys
import { syntaxTree, ensureSyntaxTree } from "../vendor/codemirror.js";
import { frontMatterEnd } from "./tags.js";

const LISTS = new Set(["BulletList", "OrderedList"]);
const ITEM = /^([ \t]*)(?:([-*+])|(\d+)([.)]))([ \t]+)/;
const TASK = /^\[[ xX]\][ \t]+/;

const widthOf = (ws) => ws.replace(/\t/g, "    ").length;
const blank = (doc, n) => n < 1 || n > doc.lines || !doc.line(n).text.trim();

/** The number of lines that have text or blank lines between them: a final empty line (the newline at the end) is not one. */
function lineCount(doc) {
  return doc.lines > 1 && doc.line(doc.lines).text === "" ? doc.lines - 1 : doc.lines;
}

function treeAt(state, pos) {
  return ensureSyntaxTree(state, Math.min(state.doc.length, pos + 1), 50) || syntaxTree(state);
}

/** Removes up to `k` columns of leading white space (tabs count 4); a blank line stays as it is. */
function dedent(text, k) {
  if (!text.trim() || k <= 0) return text;
  const lead = /^[ \t]*/.exec(text)[0];
  return " ".repeat(Math.max(0, widthOf(lead) - k)) + text.slice(lead.length);
}

/** Moves the indentation of a line by `k` columns (negative: out). */
function shift(text, k) {
  if (!text.trim() || k === 0) return text;
  const lead = /^[ \t]*/.exec(text)[0];
  return " ".repeat(Math.max(0, widthOf(lead) + k)) + text.slice(lead.length);
}

// ---- finding blocks ----------------------------------------------------------------------------------------

function makeBlock(state, node, kind, extra = {}) {
  const doc = state.doc;
  const first = doc.lineAt(node.from).number;
  const last = doc.lineAt(node.to).number;
  return { node, kind, first, last, from: doc.line(first).from, to: doc.line(last).to, item: false, ...extra };
}

function topKind(node) {
  const name = node.name;
  if (/^(ATX|Setext)Heading\d$/.test(name)) return "heading";
  switch (name) {
    case "Paragraph": return "paragraph";
    case "FencedCode": case "CodeBlock": return "code";
    case "Blockquote": return "quote";
    case "Table": return "table";
    case "HorizontalRule": return "rule";
    default: return "other";
  }
}

function itemBlock(state, node) {
  const text = state.doc.lineAt(node.from).text;
  const m = ITEM.exec(text);
  const rest = m ? text.slice(m[0].length) : "";
  const kind = TASK.test(rest) || /^\[[ xX]\]$/.test(rest) ? "task" : node.parent && node.parent.name === "OrderedList" ? "numbered" : "bullet";
  return makeBlock(state, node, kind, { item: true, list: node.parent });
}

function topBlock(state, node) {
  if (LISTS.has(node.name)) return makeBlock(state, node, "list");
  return makeBlock(state, node, topKind(node));
}

/** The blocks line `n` is part of, outermost first (parent items, then the item itself); [] for a blank line or front matter. */
export function blocksAt(state, n) {
  const doc = state.doc;
  if (n < 1 || n > doc.lines || n <= frontMatterEnd(doc)) return [];
  const line = doc.line(n);
  if (!line.text.trim()) return [];
  const pos = line.from + /^[ \t]*/.exec(line.text)[0].length;
  const chain = [];
  for (let node = treeAt(state, line.to).resolveInner(pos, 1); node; node = node.parent) chain.push(node);
  chain.reverse(); // Document first
  const top = chain[1];
  if (!top) return [];
  if (!LISTS.has(top.name)) return [topBlock(state, top)];
  const out = [];
  for (const node of chain.slice(1)) {
    if (node.name === "ListItem") out.push(itemBlock(state, node));
    else if (!LISTS.has(node.name)) break; // a quote or code inside an item is part of the item
  }
  return out;
}

export function blockAt(state, n) {
  const all = blocksAt(state, n);
  return all.length ? all[all.length - 1] : null;
}

/** The block the cursor is in; a selection that is exactly one block (a click on its handle) picks that block. */
export function currentBlock(state) {
  const sel = state.selection.main;
  const all = blocksAt(state, state.doc.lineAt(sel.head).number);
  if (!all.length) return null;
  return all.find((b) => b.from === sel.from && b.to === sel.to) || all[all.length - 1];
}

/** The nearest block to line `n`: its own, else the one above or below a blank line (null when the note has none near). */
export function nearestBlock(state, n) {
  const doc = state.doc;
  for (let k = 0; k <= 12; k++) {
    for (const m of k ? [n - k, n + k] : [n]) {
      if (m < 1 || m > doc.lines) continue;
      const found = blocksAt(state, m);
      if (found.length) return found; // a pointer on a blank line is above or below this block, as good as on it
    }
  }
  return [];
}

function siblingNode(node, dir, ok) {
  for (let s = dir < 0 ? node.prevSibling : node.nextSibling; s; s = dir < 0 ? s.prevSibling : s.nextSibling) if (ok(s)) return s;
  return null;
}

/** The block before (dir -1) or after (1) `block` at its own level, or null. */
export function neighbour(state, block, dir) {
  const fm = frontMatterEnd(state.doc);
  const s = siblingNode(block.node, dir, block.item ? (x) => x.name === "ListItem" : (x) => state.doc.lineAt(x.from).number > fm);
  if (!s) return null;
  return block.item ? itemBlock(state, s) : topBlock(state, s);
}

/** The items nested directly in an item (its child list's items), as blocks. */
function childItems(state, block) {
  const out = [];
  for (let c = block.node.firstChild; c; c = c.nextSibling) {
    if (!LISTS.has(c.name)) continue;
    for (let i = c.firstChild; i; i = i.nextSibling) if (i.name === "ListItem") out.push(itemBlock(state, i));
  }
  return out;
}

/** What a list item looks like: its indentation and marker (so a moved item can take the look of its new list). */
function levelOf(state, block) {
  const text = state.doc.line(block.first).text;
  const m = ITEM.exec(text) || [text, "", "-", undefined, undefined, " "];
  return { indent: m[1], bullet: m[2] || null, number: m[3] ? +m[3] : null, delim: m[4] || ".", ordered: !!m[3], offset: widthOf(m[1]) + (m[2] ? 1 : m[3].length + 1) + m[5].length };
}

// ---- slots: where a block may go ---------------------------------------------------------------------------

/**
 * A slot is a place between blocks: { N, level, pad, atPos? }.
 *   N       the block goes in front of line N (N = lines + 1: at the end)
 *   level   for list items: how the moved item must look { indent, bullet | number+delim }; null: at the top level of the note
 *   pad     separate it from its neighbours with blank lines (blocks outside lists)
 *   edge    "before" | "after" (which side of `ref` it is on) for drawing the indicator; `ref` is the block it touches
 */
function topSlots(state, ref) {
  const out = [];
  const prev = neighbour(state, ref, -1);
  const next = neighbour(state, ref, 1);
  out.push({ N: ref.first, level: null, pad: true, ref, edge: "before", gapFrom: prev ? prev.last : 0, gapTo: ref.first });
  out.push({ N: next ? next.first : ref.last + 1, level: null, pad: true, ref, edge: "after", gapFrom: ref.last, gapTo: next ? next.first : ref.last + 1 });
  return out;
}

function itemSlots(state, chain, dragged) {
  const out = [];
  const add = (b, edge) => {
    const lv = levelOf(state, b);
    out.push({ N: edge === "before" ? b.first : b.last + 1, level: { indent: lv.indent, bullet: lv.bullet, number: lv.number === null ? null : lv.number + (edge === "after" ? 1 : 0), delim: lv.delim, ordered: lv.ordered }, pad: false, ref: b, edge, markerPos: b.node.from });
  };
  for (const b of chain) { add(b, "before"); add(b, "after"); }
  const inner = chain[chain.length - 1];
  const prev = neighbour(state, inner, -1);
  // After the previous item or the last item nested in it: the same place on screen, at another level.
  for (let p = prev; p; p = childItems(state, p).pop() || null) add(p, "after");
  // As a child of the item itself (when it has none yet, that is the place to nest under it).
  if (!childItems(state, inner).length) {
    const lv = levelOf(state, inner);
    out.push({ N: inner.last + 1, level: { indent: " ".repeat(lv.offset), bullet: dragged.item && dragged.kind === "numbered" ? null : "-", number: dragged.kind === "numbered" ? 1 : null, delim: ".", ordered: dragged.kind === "numbered" }, pad: false, ref: inner, edge: "after", child: true, markerPos: inner.node.from + (lv.offset - lv.indent.length) });
  }
  return out;
}

/** True when moving `block` into slot N would change nothing or put it inside itself. */
function noMove(state, block, N) {
  const { d1, d2 } = deletionRange(state.doc, block.first, block.last);
  return N >= d1 && N <= d2 + 1;
}

/** The slots near line `n` that `block` may be dropped in. */
export function dropSlots(state, block, n) {
  const found = nearestBlock(state, n);
  if (!found.length) return [];
  const top = found[0];
  let slots;
  if (!top.item) slots = topSlots(state, top);
  else if (block.item) slots = itemSlots(state, found, block);
  else {
    // A whole list is one unit for blocks that are not list items.
    let node = top.node;
    while (node.parent && node.parent.name !== "Document") node = node.parent;
    slots = topSlots(state, topBlock(state, node));
  }
  return slots.filter((s) => !noMove(state, block, s.N));
}

/** The slot one step up (-1) or down (1) from `block`, or null at the end of its list or of the note. */
export function stepSlot(state, block, dir) {
  const other = neighbour(state, block, dir);
  if (!other) return null;
  let slot;
  if (block.item) slot = itemSlots(state, [other], block).find((s) => s.edge === (dir < 0 ? "before" : "after") && !s.child);
  else slot = topSlots(state, other).find((s) => s.edge === (dir < 0 ? "before" : "after"));
  return slot && !noMove(state, block, slot.N) ? slot : null;
}

// ---- deleting and inserting lines --------------------------------------------------------------------------

/** The lines to remove for lines a..b: one blank line goes with the block so that no double gap is left. */
export function deletionRange(doc, a, b) {
  const n = lineCount(doc);
  let d1 = a;
  let d2 = b;
  if (b >= n) while (d1 > 1 && blank(doc, d1 - 1)) d1--;
  else if ((a === 1 || blank(doc, a - 1)) && blank(doc, b + 1)) d2 = b + 1;
  return { d1, d2 };
}

function deleteSpec(doc, d1, d2) {
  if (d2 < doc.lines) return { from: doc.line(d1).from, to: doc.line(d2 + 1).from };
  return { from: d1 > 1 ? doc.line(d1 - 1).to : 0, to: doc.line(d2).to };
}

/** A change that puts `text` (lines) in front of line N; `pad` keeps blank lines around it. Returns { spec, offset } (where the text starts). */
function insertSpec(doc, N, lines, pad, removed) {
  const n = lineCount(doc);
  const gone = (k) => removed && k >= removed.d1 && k <= removed.d2;
  const has = (k) => k >= 1 && k <= n && !gone(k) && !blank(doc, k);
  const lead = pad && has(N - 1);
  const trail = pad && N <= n && has(N);
  const body = lines.join("\n");
  if (N <= n) {
    const pre = lead ? "\n" : "";
    return { spec: { from: doc.line(N).from, insert: pre + body + (trail ? "\n\n" : "\n") }, offset: pre.length, at: doc.line(N).from };
  }
  const pre = "\n" + (lead ? "\n" : "");
  return { spec: { from: doc.line(n).to, insert: pre + body }, offset: pre.length, at: doc.line(n).to };
}

function linesOf(doc, a, b) {
  const out = [];
  for (let k = a; k <= b; k++) out.push(doc.line(k).text);
  return out;
}

/** The lines of an item made to fit a slot: re-indented to the slot's level, with the marker of the list it joins. */
function fitItem(lines, level) {
  const m = ITEM.exec(lines[0]);
  if (!m || !level) return lines;
  const oldWidth = widthOf(m[1]);
  const newIndent = widthOf(level.indent);
  const oldMarker = m[0].length - m[1].length;
  let marker;
  if (level.ordered) marker = `${level.number === null ? 1 : level.number}${level.delim}`;
  else marker = level.bullet || "-";
  const head = level.indent + marker + " ";
  const grow = head.length - m[0].length;
  const out = [head + lines[0].slice(m[0].length)];
  for (let i = 1; i < lines.length; i++) out.push(shift(lines[i], newIndent - oldWidth + (marker.length + 1 - oldMarker)));
  void grow;
  return out;
}

// ---- moving ---------------------------------------------------------------------------------------------------

/**
 * The transaction specs that move `block` into `slot`: one change list (delete, insert), then the renumbering of the ordered
 * lists it touched, as a second spec (sequential). Returns null when nothing would move.
 */
export function buildMove(state, block, slot) {
  const doc = state.doc;
  if (noMove(state, block, slot.N)) return null;
  const removed = deletionRange(doc, block.first, block.last);
  let lines = linesOf(doc, block.first, block.last);
  if (block.item) lines = slot.level ? fitItem(lines, slot.level) : fitItem(lines, { indent: "", bullet: levelOf(state, block).bullet, number: levelOf(state, block).number, delim: levelOf(state, block).delim, ordered: levelOf(state, block).ordered });
  const del = deleteSpec(doc, removed.d1, removed.d2);
  const ins = insertSpec(doc, slot.N, lines, slot.pad, removed);
  const tr = state.update({ changes: [del, ins.spec] });
  const start = tr.changes.mapPos(ins.at, -1) + ins.offset;
  const end = start + lines.join("\n").length;
  const at = tr.changes.mapPos(del.from, 1);
  const touched = [start, end, at];
  // An ordered list that lost its first item keeps counting from the number it started at.
  const hints = [];
  if (block.item && block.list && block.list.name === "OrderedList" && block.list.firstChild.from === block.node.from) {
    const m = /^(\d+)/.exec(doc.sliceString(block.node.from, block.node.from + 12));
    if (m) hints.push({ at, start: +m[1] });
  }
  return finish(state, tr, [del, ins.spec], touched, { from: start, to: end }, { hints, moved: { from: start, to: end } });
}

/** Adds the renumbering pass for the lists around `touched` (positions in the new document) and the selection. */
function finish(state, tr, changes, touched, sel, opts = {}) {
  const next = tr.state;
  const renum = renumber(next, touched, opts);
  const specs = [{ changes, userEvent: "move.block" }];
  if (renum.length) {
    const cs = next.changes(renum);
    specs.push({ changes: renum, sequential: true, selection: { anchor: cs.mapPos(sel.from, 1), head: cs.mapPos(sel.to, -1) }, userEvent: "move.block", scrollIntoView: true });
  } else {
    specs[0].selection = { anchor: sel.from, head: sel.to };
    specs[0].scrollIntoView = true;
  }
  return specs;
}

/** Changes that number the ordered lists around the given positions 1, 2, 3 again (from their smallest number up). */
export function renumber(state, positions, { hints = [], moved = null } = {}) {
  const doc = state.doc;
  const tree = treeAt(state, doc.length);
  const lists = new Map();
  for (const p of positions) {
    for (const at of [p - 1, p, p + 1]) {
      if (at < 0 || at > doc.length) continue;
      for (const side of [-1, 1]) for (let n = tree.resolveInner(at, side); n; n = n.parent) if (n.name === "OrderedList") lists.set(n.from, n);
    }
  }
  const changes = [];
  for (const list of lists.values()) {
    const items = [];
    for (let c = list.firstChild; c; c = c.nextSibling) {
      if (c.name !== "ListItem") continue;
      const m = /^(\d+)[.)]/.exec(doc.sliceString(c.from, c.from + 12));
      if (m) items.push({ node: c, digits: m[1] });
    }
    if (!items.length) continue;
    // The item that was just moved says nothing about how the list counts (1, 2, 3 or 1, 1, 1).
    const others = items.filter((i) => !(moved && i.node.from >= moved.from && i.node.from <= moved.to));
    const nums = (others.length ? others : items).map((i) => +i.digits);
    const hint = hints.find((h) => doc.lineAt(h.at).from === doc.lineAt(items[0].node.from).from);
    const start = hint ? hint.start : +items[0].digits;
    const step = nums.length > 1 && nums.every((x) => x === nums[0]) ? 0 : 1;
    items.forEach((it, i) => {
      const want = String(start + i * step);
      if (want === it.digits) return;
      changes.push({ from: it.node.from, to: it.node.from + it.digits.length, insert: want });
      const d = want.length - it.digits.length;
      if (!d) return;
      // The marker got wider or narrower: what is nested in the item moves along with the text.
      const a = doc.lineAt(it.node.from).number;
      const b = doc.lineAt(it.node.to).number;
      for (let k = a + 1; k <= b; k++) {
        const line = doc.line(k);
        if (!line.text.trim()) continue;
        if (d > 0) changes.push({ from: line.from, insert: " ".repeat(d) });
        else {
          const lead = /^ */.exec(line.text)[0].length;
          changes.push({ from: line.from, to: line.from + Math.min(lead, -d) });
        }
      }
    });
  }
  return changes;
}

// ---- delete, duplicate, turn into ------------------------------------------------------------------------------

export function deleteBlock(state, block) {
  const { d1, d2 } = deletionRange(state.doc, block.first, block.last);
  const del = deleteSpec(state.doc, d1, d2);
  const tr = state.update({ changes: del });
  const at = Math.min(tr.changes.mapPos(del.from, 1), tr.state.doc.length);
  return finish(state, tr, [del], [at], { from: at, to: at }).map((s, i, a) => (i === a.length - 1 ? { ...s, userEvent: "delete.block" } : s));
}

export function duplicateBlock(state, block) {
  const doc = state.doc;
  const lines = linesOf(doc, block.first, block.last);
  const next = neighbour(state, block, 1);
  const N = block.item ? block.last + 1 : next ? next.first : block.last + 1;
  const ins = insertSpec(doc, N, lines, !block.item, null);
  const tr = state.update({ changes: ins.spec });
  const start = tr.changes.mapPos(ins.at, -1) + ins.offset;
  return finish(state, tr, [ins.spec], [start], { from: start, to: start + lines.join("\n").length });
}

/** The text of a block without its markup: { lines, rest } (rest: what is nested in a list item, as top-level lines). */
function plain(state, block) {
  const lines = linesOf(state.doc, block.first, block.last);
  const name = block.node.name;
  if (block.item) {
    const m = ITEM.exec(lines[0]);
    const body = lines[0].slice(m ? m[0].length : 0).replace(TASK, "").replace(/^\[[ xX]\]$/, "");
    const off = m ? widthOf(m[1]) + m[0].length - m[1].length : 0;
    return { lines: [body], rest: lines.slice(1).map((l) => dedent(l, off)) };
  }
  if (block.kind === "heading") {
    if (name.startsWith("Setext")) return { lines: lines.slice(0, -1), rest: [] };
    return { lines: [lines[0].replace(/^[ \t]{0,3}#{1,6}[ \t]*/, "").replace(/[ \t]+#+[ \t]*$/, "")], rest: [] };
  }
  if (block.kind === "code") {
    if (name === "CodeBlock") return { lines: lines.map((l) => dedent(l, 4)), rest: [] };
    const closed = lines.length > 1 && /^[ \t]*(`{3,}|~{3,})[ \t]*$/.test(lines[lines.length - 1]);
    return { lines: lines.slice(1, closed ? -1 : undefined), rest: [] };
  }
  if (block.kind === "quote") return { lines: lines.map((l) => l.replace(/^[ \t]{0,3}>[ \t]?/, "")), rest: [] };
  return { lines, rest: [] };
}

export const TURN_INTO = [
  { id: "paragraph", label: "Paragraph" },
  { id: "h1", label: "Heading 1" },
  { id: "h2", label: "Heading 2" },
  { id: "h3", label: "Heading 3" },
  { id: "bullet", label: "Bulleted list" },
  { id: "numbered", label: "Numbered list" },
  { id: "task", label: "Task" },
  { id: "quote", label: "Quote" },
  { id: "code", label: "Code block" },
];

/** Changes that turn the block into another kind (a list item keeps what is nested in it when it stays an item). */
export function turnInto(state, block, target) {
  const doc = state.doc;
  const listKind = target === "bullet" || target === "numbered" || target === "task";
  if (block.item && listKind) {
    const line = doc.line(block.first);
    const m = ITEM.exec(line.text);
    if (!m) return null;
    const had = TASK.exec(line.text.slice(m[0].length));
    const mark = target === "numbered" ? "1." : "-";
    const box = target === "task" ? "[ ] " : "";
    const to = line.from + m[0].length + (had ? had[0].length : 0);
    const insert = m[1] + mark + " " + box;
    if (doc.sliceString(line.from, to) === insert) return null;
    const tr = state.update({ changes: { from: line.from, to, insert } });
    return finish(state, tr, [{ from: line.from, to, insert }], [line.from], { from: line.from, to: tr.changes.mapPos(block.to, 1) });
  }
  const { lines, rest } = plain(state, block);
  const indent = block.item ? "" : "";
  let out;
  if (target === "paragraph") out = lines;
  else if (target === "h1" || target === "h2" || target === "h3") out = ["#".repeat(+target[1]) + " " + lines.join(" ").trim()];
  else if (target === "quote") out = lines.map((l) => (l ? "> " + l : ">"));
  else if (target === "code") out = ["```", ...lines, "```"];
  else {
    const mark = target === "numbered" ? "1. " : target === "task" ? "- [ ] " : "- ";
    out = lines.map((l, i) => (i === 0 ? indent + mark + l : " ".repeat(mark.length) + l));
  }
  if (rest.length && !listKind && target !== "h1" && target !== "h2" && target !== "h3") out = [...out, "", ...rest];
  else if (rest.length) out = [...out, ...rest];
  const pad = target === "paragraph" || target === "quote";
  const lead = pad && !blank(doc, block.first - 1) && block.first > 1;
  const trail = pad && block.last < lineCount(doc) && !blank(doc, block.last + 1);
  const insert = (lead ? "\n" : "") + out.join("\n") + (trail ? "\n" : "");
  const change = { from: block.from, to: block.to, insert };
  const tr = state.update({ changes: change });
  const start = block.from + (lead ? 1 : 0);
  return finish(state, tr, [change], [start], { from: start, to: start + out.join("\n").length });
}
