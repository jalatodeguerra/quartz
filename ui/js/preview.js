// Live preview: decorations over the markdown syntax tree that hide markup while the cursor is
// elsewhere, and show it again where the cursor is. Two parts, because CodeMirror requires it:
//
//  - `inlinePlugin` (a ViewPlugin): everything inside lines. Headings, emphasis, links, lists, tasks,
//    quotes, callouts, rules, code block backgrounds. It only walks the *visible* ranges, so the cost
//    does not grow with the note.
//  - `blockField` (a StateField): tables and images, which are block widgets that may replace several
//    lines, something a ViewPlugin may not do. It looks at the whole document, so it keeps its previous
//    result when an edit cannot have changed it (see `needsRebuild`).
//
// "Cursor is there" means a selection range touches the line (headings, quotes, list markers, fences) or
// the span itself (bold, links, code, wikilinks): the raw text then shows and can be edited.
import {
  Decoration, ViewPlugin, StateField, StateEffect, EditorView, syntaxTree, foldedRanges,
} from "../vendor/codemirror.js";
import { parseWikiTarget, findNote, findFile, resolveImage, IMAGE_EXT, EMBED_EXT } from "./notes.js";
import { EmbedWidget } from "./embeds.js";
import { scanTags, frontMatterEnd, inNonText } from "./tags.js";
import {
  BulletWidget, RuleWidget, CheckboxWidget, CalloutIconWidget, FenceLabelWidget, ImageWidget, TableWidget, calloutKind,
} from "./preview-widgets.js";

/** Dispatch this to make decorations that depend on the vault tree (wikilinks, images) look again. */
export const refreshPreview = StateEffect.define();

const hide = Decoration.replace({});
const CALLOUT_HEAD = /^([ \t]*>[ \t]?)\[!([A-Za-z0-9_-]+)\]([+-])?[ \t]*/;

// A view that cannot be edited (the hover preview of a note) has no cursor to show the raw text for.
const touches = (state, from, to) => state.facet(EditorView.editable) && state.selection.ranges.some((r) => r.from <= to && r.to >= from);

// ---- inside lines ------------------------------------------------------------------------------------------

function buildInline(view) {
  const { state } = view;
  const doc = state.doc;
  const out = [];
  const add = (deco, from, to) => { if (to > from) out.push(deco.range(from, to)); };
  const addLine = (cls, pos, style) => out.push(Decoration.line(style ? { class: cls, attributes: { style } } : { class: cls }).range(pos));
  const lineOn = (pos) => { const l = doc.lineAt(pos); return touches(state, l.from, l.to); };
  const text = (n) => doc.sliceString(n.from, n.to);
  // Lines whose "> [!type]" head is replaced by the icon (their ">" must not be hidden separately).
  const calloutHeads = new Set();
  const tree = syntaxTree(state);

  for (const range of view.visibleRanges) {
    const firstLine = doc.lineAt(range.from).number;
    const lastLine = doc.lineAt(range.to).number;
    // Every line of [from, to] that is on screen.
    const eachLine = (from, to, fn) => {
      const a = Math.max(doc.lineAt(from).number, firstLine);
      const b = Math.min(doc.lineAt(to).number, lastLine);
      for (let n = a; n <= b; n++) fn(doc.line(n), n);
    };

    tree.iterate({
      from: range.from,
      to: range.to,
      enter: (ref) => {
        const node = ref.node;
        const name = ref.name;
        let m;

        if ((m = /^ATXHeading([1-6])$/.exec(name))) {
          const line = doc.lineAt(ref.from);
          addLine("cm-heading cm-h" + m[1], line.from);
          if (!lineOn(ref.from)) {
            for (const mark of node.getChildren("HeaderMark")) {
              if (mark.from === ref.from) add(hide, mark.from, Math.min(mark.to + 1, line.to)); // "## "
              else add(hide, Math.max(ref.from, mark.from - (doc.sliceString(mark.from - 1, mark.from) === " " ? 1 : 0)), mark.to); // " ##"
            }
          }
        } else if ((m = /^SetextHeading([12])$/.exec(name))) {
          const last = doc.lineAt(ref.to).number;
          eachLine(ref.from, ref.to, (line, n) => addLine(n === last ? "cm-setext-underline" : "cm-heading cm-h" + m[1], line.from));
          // The ---/=== underline is hidden while the cursor is off the heading.
          if (!touches(state, ref.from, ref.to)) for (const mark of node.getChildren("HeaderMark")) add(hide, mark.from, mark.to);
        } else if (name === "StrongEmphasis" || name === "Emphasis" || name === "Strikethrough") {
          if (!touches(state, ref.from, ref.to)) {
            for (const mark of node.getChildren(name === "Strikethrough" ? "StrikethroughMark" : "EmphasisMark")) add(hide, mark.from, mark.to);
          }
        } else if (name === "InlineCode") {
          add(Decoration.mark({ class: "cm-inline-code" }), ref.from, ref.to);
          if (!touches(state, ref.from, ref.to)) for (const mark of node.getChildren("CodeMark")) add(hide, mark.from, mark.to);
          return false;
        } else if (name === "Link") {
          linkDecorations(state, node, add);
        } else if (name === "URL") {
          // A bare address (or <address>): the URLs of [text](url) are hidden with their link.
          const parent = node.parent && node.parent.name;
          if (parent !== "Link" && parent !== "Image") add(Decoration.mark({ class: "cm-link", attributes: { "data-url": text(ref), title: "Ctrl+click to open" } }), ref.from, ref.to);
        } else if (name === "Autolink") {
          if (!touches(state, ref.from, ref.to)) for (const mark of node.getChildren("LinkMark")) add(hide, mark.from, mark.to);
        } else if (name === "WikiLink" || name === "WikiEmbed") {
          wikiDecorations(state, node, name === "WikiEmbed", add);
          return false;
        } else if (name === "ListMark") {
          listMark(state, node, add, addLine, lineOn(ref.from));
        } else if (name === "Task") {
          const marker = node.getChild("TaskMarker");
          if (marker && /\[[xX]\]/.test(text(marker))) addLine("cm-task-done", doc.lineAt(ref.from).from);
        } else if (name === "Blockquote") {
          blockquote(state, node, add, addLine, eachLine, calloutHeads);
        } else if (name === "QuoteMark") {
          const line = doc.lineAt(ref.from);
          if (!calloutHeads.has(line.from) && !touches(state, line.from, line.to)) add(hide, ref.from, Math.min(ref.to + (doc.sliceString(ref.to, ref.to + 1) === " " ? 1 : 0), line.to));
        } else if (name === "HorizontalRule") {
          if (!lineOn(ref.from)) add(Decoration.replace({ widget: new RuleWidget("hr") }), ref.from, ref.to);
        } else if (name === "FencedCode") {
          fencedCode(state, node, add, addLine, eachLine);
          return false;
        } else if (name === "CodeBlock") {
          eachLine(ref.from, ref.to, (line) => addLine("cm-codeblock", line.from));
          return false;
        } else if (name === "Table") {
          // Shown raw only when the cursor is inside (the block field draws it otherwise).
          if (touches(state, ref.from, ref.to)) eachLine(ref.from, ref.to, (line) => addLine("cm-table-raw", line.from));
          return false;
        } else if (name === "Image") {
          return false; // the block field shows the picture; the text stays as written
        }
        return undefined;
      },
    });

    // #tags (not in code, links or the front matter): a pill in live preview, plain colour in source mode.
    const fm = frontMatterEnd(doc);
    for (let n = Math.max(firstLine, fm + 1); n <= lastLine; n++) {
      const line = doc.line(n);
      if (!line.text.includes("#")) continue;
      for (const t of scanTags(line.text)) {
        if (inNonText(state, line.from + t.from)) continue;
        add(Decoration.mark({ class: "cm-tag", attributes: { "data-tag": t.tag, title: "Search for #" + t.tag } }), line.from + t.from, line.from + t.to);
      }
    }
  }
  return Decoration.set(out, true);
}

/** [text](url): the text styled as a link; "[" and "](url)" hidden unless the cursor is in the link. */
function linkDecorations(state, node, add) {
  const url = node.getChild("URL");
  const marks = node.getChildren("LinkMark");
  if (!url || marks.length < 2) return; // a reference link, or the "[!note]" of a callout
  const doc = state.doc;
  const target = doc.sliceString(url.from, url.to);
  add(Decoration.mark({ class: "cm-link", attributes: { "data-url": target, title: "Ctrl+click to open" } }), marks[0].to, marks[1].from);
  if (!touches(state, node.from, node.to) && doc.lineAt(node.from).to >= node.to) {
    add(hide, marks[0].from, marks[0].to);
    add(hide, marks[1].from, node.to);
  }
}

/** [[Note]], [[Note|alias]], ![[file]] (a picture is drawn by the block field). */
function wikiDecorations(state, node, embed, add) {
  const doc = state.doc;
  const targetNode = node.getChild("WikiTarget");
  const aliasNode = node.getChild("WikiAlias");
  const marks = node.getChildren("WikiMark");
  if (!targetNode || marks.length < 2) return;
  const { page } = parseWikiTarget(doc.sliceString(targetNode.from, targetNode.to));
  const exists = !!findNote(page) || (embed && !!resolveImage(page));
  const cls = "cm-wikilink" + (exists ? "" : " cm-wikilink-missing");
  const attributes = { "data-wiki": doc.sliceString(targetNode.from, targetNode.to), title: exists ? "Ctrl+click to open" : "Note not found" };
  const raw = touches(state, node.from, node.to) || doc.lineAt(node.from).to < node.to;
  if (raw) {
    add(Decoration.mark({ class: cls, attributes }), node.from, node.to);
    return;
  }
  add(hide, marks[0].from, marks[0].to);
  add(hide, marks[marks.length - 1].from, marks[marks.length - 1].to);
  if (aliasNode) {
    add(hide, targetNode.from, aliasNode.from); // "Note|"
    add(Decoration.mark({ class: cls, attributes }), aliasNode.from, aliasNode.to);
  } else {
    add(Decoration.mark({ class: cls, attributes }), targetNode.from, targetNode.to);
  }
}

/**
 * Bullets become dots, "- [ ]" a checkbox, numbers stay (muted). Off the cursor line the indentation is
 * drawn as padding instead of spaces, with a hanging indent so wrapped text lines up under the first word.
 */
function listMark(state, mark, add, addLine, lineActive) {
  const doc = state.doc;
  const symbol = doc.sliceString(mark.from, mark.to);
  const line = doc.lineAt(mark.from);
  const task = mark.nextSibling && mark.nextSibling.name === "Task" ? mark.nextSibling.getChild("TaskMarker") : null;
  if (!lineActive) {
    let depth = -1;
    for (let p = mark.parent; p; p = p.parent) if (p.name === "ListItem") depth++;
    const style = `padding-left: calc(${1.5 * depth}em + 1.3em); text-indent: -1.3em`;
    addLine("cm-li", line.from, style);
    if (mark.from > line.from && /^[ \t]+$/.test(doc.sliceString(line.from, mark.from))) add(hide, line.from, mark.from);
  }
  if (/^[-*+]$/.test(symbol)) {
    if (lineActive) return;
    if (task) {
      const done = doc.sliceString(task.from + 1, task.from + 2);
      add(Decoration.replace({ widget: new CheckboxWidget(done === "x" || done === "X", task.from + 1) }), mark.from, task.to);
    } else {
      add(Decoration.replace({ widget: new BulletWidget("•") }), mark.from, mark.to);
    }
  } else {
    add(Decoration.mark({ class: "cm-olist-mark" }), mark.from, mark.to);
  }
}

/** Quotes get a bar; a quote that starts with "[!type]" is a callout (coloured block with an icon). */
function blockquote(state, node, add, addLine, eachLine, calloutHeads) {
  const doc = state.doc;
  const first = doc.lineAt(node.from);
  const head = CALLOUT_HEAD.exec(first.text);
  if (!head) {
    eachLine(node.from, node.to, (line) => addLine("cm-quote", line.from));
    return;
  }
  const kind = calloutKind(head[2]);
  const lastNumber = doc.lineAt(node.to).number;
  eachLine(node.from, node.to, (line, n) => {
    const edges = (n === first.number ? " cm-callout-first" : "") + (n === lastNumber ? " cm-callout-last" : "");
    addLine(`cm-callout cm-callout-${kind.color}${edges}` + (n === first.number ? " cm-callout-titleline" : ""), line.from);
  });
  // The head line: "> [!note]- Title" -> icon + Title (raw while the cursor is on it).
  const lineEnd = first.to;
  if (!touches(state, first.from, lineEnd)) {
    const gt = first.from + first.text.indexOf(">");
    const title = first.text.slice(head[0].length).trim();
    calloutHeads.add(first.from);
    add(Decoration.replace({ widget: new CalloutIconWidget(head[2], title ? "" : kind.title) }), gt, first.from + head[0].length);
    if (title) add(Decoration.mark({ class: "cm-callout-title" }), first.from + head[0].length, lineEnd);
  }
}

/** Code blocks: a background on every line, the language as a label, the fence lines hidden. */
function fencedCode(state, node, add, addLine, eachLine) {
  const doc = state.doc;
  const marks = node.getChildren("CodeMark");
  const info = node.getChild("CodeInfo");
  const closed = marks.length >= 2;
  const open = doc.lineAt(node.from);
  const close = doc.lineAt(node.to);
  eachLine(node.from, node.to, (line, n) => {
    let cls = "cm-codeblock";
    if (n === open.number) cls += " cm-code-first";
    if (closed && n === close.number) cls += " cm-code-last";
    if (n === open.number && !touches(state, line.from, line.to)) cls += info ? " cm-fence-labelled" : " cm-fence-bare";
    if (closed && n === close.number && n !== open.number && !touches(state, line.from, line.to)) cls += " cm-fence-bare";
    addLine(cls, line.from);
    // The fence text itself: "```colibri" -> a small label, the closing "```" -> nothing.
    if (n === open.number && marks.length && !touches(state, line.from, line.to)) {
      const lang = info ? doc.sliceString(info.from, info.to).trim() : "";
      const to = info ? info.to : marks[0].to;
      if (lang) add(Decoration.replace({ widget: new FenceLabelWidget(lang) }), marks[0].from, to);
      else add(hide, marks[0].from, to);
    } else if (closed && n === close.number && n !== open.number && !touches(state, line.from, line.to)) {
      const last = marks[marks.length - 1];
      add(hide, last.from, last.to);
    }
  });
}

const inlinePlugin = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = buildInline(view); }
  update(u) {
    const refresh = u.transactions.some((tr) => tr.effects.some((e) => e.is(refreshPreview)));
    if (u.docChanged || u.viewportChanged || u.selectionSet || refresh || syntaxTree(u.startState) !== syntaxTree(u.state) || foldedRanges(u.startState) !== foldedRanges(u.state)) {
      this.decorations = buildInline(u.view);
    }
  }
}, { decorations: (v) => v.decorations });

// ---- tables and images (block widgets) ---------------------------------------------------------------------

function buildBlocks(state) {
  const doc = state.doc;
  const out = [];
  // Places where a table or picture is drawn as text because the cursor is on it. The cursor leaving
  // them must rebuild the widgets, which a set of decorations alone could not tell us (see needsRebuild).
  const raw = [];
  // Not ensureSyntaxTree: calling it while a transaction is applied makes the parser finish its work
  // without the editor ever publishing the result (nested code blocks then stay unhighlighted). The
  // tree may be partial in a long note; `needsRebuild` runs this again as the parser gets further.
  const tree = syntaxTree(state);

  const imageWidget = (target, alt, from, to, width) => {
    const found = resolveImage(target);
    blockWidget(new ImageWidget(found ? found.url : "", alt, target.split("/").pop(), width || 0), from, to);
  };

  // A picture, database or canvas alone on its line replaces the line; otherwise it is shown under the text.
  const blockWidget = (w, from, to) => {
    const line = doc.lineAt(from);
    // A picture alone on its line replaces the line; otherwise it is shown under the text.
    const alone = from === line.from + (line.text.length - line.text.trimStart().length) && doc.sliceString(from, to) === line.text.trim();
    if (alone && !touches(state, line.from, line.to)) {
      out.push(Decoration.replace({ widget: w, block: true }).range(line.from, line.to));
    } else {
      if (alone) raw.push(line.from, line.to);
      out.push(Decoration.widget({ widget: w, block: true, side: 1 }).range(line.to));
    }
  };

  tree.iterate({
    enter: (ref) => {
      const name = ref.name;
      if (name === "Table") {
        const first = doc.lineAt(ref.from);
        const last = doc.lineAt(ref.to);
        if (first.from === ref.from && last.number - first.number >= 1) {
          if (touches(state, first.from, last.to)) {
            raw.push(first.from, last.to);
          } else {
            const rows = [];
            for (let n = first.number; n <= last.number; n++) rows.push({ from: doc.line(n).from, text: doc.line(n).text });
            out.push(Decoration.replace({ widget: new TableWidget(rows), block: true }).range(first.from, last.to));
          }
        }
        return false;
      }
      if (name === "Image") {
        const url = ref.node.getChild("URL");
        const marks = ref.node.getChildren("LinkMark");
        if (url && marks.length >= 2) {
          imageWidget(doc.sliceString(url.from, url.to), doc.sliceString(marks[0].to, marks[1].from), ref.from, ref.to);
        }
        return false;
      }
      if (name === "WikiEmbed") {
        const target = ref.node.getChild("WikiTarget");
        const alias = ref.node.getChild("WikiAlias");
        if (target) {
          const { page } = parseWikiTarget(doc.sliceString(target.from, target.to));
          if (IMAGE_EXT.test(page)) {
            const size = alias ? parseInt(doc.sliceString(alias.from, alias.to), 10) : NaN;
            imageWidget(page, "", ref.from, ref.to, Number.isFinite(size) ? size : 0);
          } else if (EMBED_EXT.test(page)) {
            const { heading } = parseWikiTarget(doc.sliceString(target.from, target.to));
            const size = alias ? parseInt(doc.sliceString(alias.from, alias.to), 10) : NaN;
            const hit = findFile(page);
            blockWidget(new EmbedWidget(/\.canvas$/i.test(page) ? "canvas" : "base", hit, page, heading || "", Number.isFinite(size) && size > 0 ? size : 0), ref.from, ref.to);
          }
        }
        return false;
      }
      // Nothing to find inside code, or inside paragraphs without "![" (the common case: skipping them
      // keeps this walk cheap in a note of thousands of lines).
      if (name === "FencedCode" || name === "CodeBlock" || name === "InlineCode" || name === "CommentBlock" || name === "HTMLBlock") return false;
      if (name === "Paragraph" && !doc.sliceString(ref.from, ref.to).includes("![")) return false;
      return undefined;
    },
  });
  return { decos: Decoration.set(out, true), raw };
}

const RISKY = /[|!\[\]()\n]/;

/**
 * Whether the block widgets must be computed again. The common edit (typing in a paragraph) cannot
 * create or remove a table or picture, so then the old result is only shifted along with the text.
 */
function needsRebuild(tr, value) {
  if (tr.effects.some((e) => e.is(refreshPreview))) return true;
  const { decos, raw } = value;
  const nearRaw = (from, to, ranges = raw) => { for (let i = 0; i < ranges.length; i += 2) if (ranges[i] <= to + 1 && ranges[i + 1] >= from - 1) return true; return false; };
  const nearDeco = (from, to) => { let hit = false; decos.between(Math.max(0, from - 1), to + 1, () => { hit = true; }); return hit; };
  if (tr.docChanged) {
    let risky = false;
    tr.changes.iterChanges((fromA, toA, fromB, toB) => {
      if (risky) return;
      const before = tr.startState.sliceDoc(Math.max(0, fromA - 1), Math.min(tr.startState.doc.length, toA + 1));
      const after = tr.state.sliceDoc(Math.max(0, fromB - 1), Math.min(tr.state.doc.length, toB + 1));
      if (RISKY.test(before) || RISKY.test(after) || nearDeco(fromA, toA) || nearRaw(fromA, toA)) risky = true;
    });
    if (risky) return true;
  }
  if (tr.selection || tr.docChanged) {
    // The cursor going into, or out of, a table or a picture's line changes what is drawn.
    const mapped = tr.docChanged ? raw.map((p) => tr.changes.mapPos(p)) : raw;
    const check = (state, ranges) => state.selection.ranges.some((r) => {
      const line = state.doc.lineAt(Math.min(r.head, state.doc.length));
      const from = Math.min(line.from, r.from);
      const to = Math.max(line.to, r.to);
      return nearDeco(from, to) || nearRaw(from, to, ranges);
    });
    if (!tr.docChanged && check(tr.startState, raw)) return true;
    if (check(tr.state, mapped)) return true;
  }
  // The parser finished more of the document.
  return !tr.docChanged && syntaxTree(tr.startState) !== syntaxTree(tr.state);
}

const blockField = StateField.define({
  create: (state) => buildBlocks(state),
  update(value, tr) {
    if (needsRebuild(tr, value)) return buildBlocks(tr.state);
    if (!tr.docChanged) return value;
    return { decos: value.decos.map(tr.changes), raw: value.raw.map((p) => tr.changes.mapPos(p)) };
  },
  provide: (f) => EditorView.decorations.from(f, (value) => value.decos),
});

/** The extensions of live preview (add them to the editor, or leave them out for source mode). */
export const livePreview = [inlinePlugin, blockField];

// ---- links in source mode ----------------------------------------------------------------------------------

/**
 * Source mode shows the markdown as it is written, but a link is still a link: this marks the ranges of
 * [[wikilinks]], [text](url) and bare addresses with the same data attributes live preview uses, so that
 * Ctrl+click and the hover preview work the same in both modes. Nothing is hidden or restyled.
 */
function buildSourceLinks(view) {
  const { state } = view;
  const doc = state.doc;
  const out = [];
  for (const range of view.visibleRanges) {
    syntaxTree(state).iterate({
      from: range.from,
      to: range.to,
      enter: (ref) => {
        const name = ref.name;
        if (name === "WikiLink" || name === "WikiEmbed") {
          const target = ref.node.getChild("WikiTarget");
          if (target) out.push(Decoration.mark({ attributes: { "data-wiki": doc.sliceString(target.from, target.to), title: "Ctrl+click to open" } }).range(ref.from, ref.to));
          return false;
        }
        if (name === "Link") {
          const url = ref.node.getChild("URL");
          if (url) out.push(Decoration.mark({ attributes: { "data-url": doc.sliceString(url.from, url.to), title: "Ctrl+click to open" } }).range(ref.from, ref.to));
          return false;
        }
        if (name === "URL") {
          out.push(Decoration.mark({ attributes: { "data-url": doc.sliceString(ref.from, ref.to), title: "Ctrl+click to open" } }).range(ref.from, ref.to));
          return false;
        }
        if (name === "FencedCode" || name === "CodeBlock" || name === "InlineCode" || name === "Image") return false;
        return undefined;
      },
    });
  }
  return Decoration.set(out, true);
}

export const sourceLinks = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = buildSourceLinks(view); }
  update(u) {
    if (u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = buildSourceLinks(u.view);
  }
}, { decorations: (v) => v.decorations });
