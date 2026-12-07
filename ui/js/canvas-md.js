// A small markdown renderer for the cards of a canvas: headings, paragraphs, lists (with tasks), quotes, fenced code,
// rules, tables, and the inline marks of preview-widgets.js. It builds DOM nodes (never HTML strings), so the text of a
// card cannot inject markup. It is not the editor's parser on purpose: a canvas can hold hundreds of cards and a
// CodeMirror view for each would be far too heavy.
import { renderInline } from "./preview-widgets.js";

/** The text of a note without its front matter block. */
export function stripFrontMatter(text) {
  const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  return m ? text.slice(m[0].length) : text;
}

function make(tag, parent, cls) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  parent.append(n);
  return n;
}

/** Renders `text` into `parent` (replacing what is there). `limit` caps the number of characters read. */
export function renderMarkdown(parent, text, limit = 6000) {
  parent.replaceChildren();
  const lines = text.slice(0, limit).split(/\r?\n/);
  let para = null;
  let list = null; // { el, ordered }
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if ((m = /^(```|~~~)\s*(\S*)/.exec(line))) {
      para = list = null;
      const pre = make("pre", parent);
      const code = make("code", pre);
      const body = [];
      i++;
      while (i < lines.length && !lines[i].startsWith(m[1])) body.push(lines[i++]);
      i++;
      code.textContent = body.join("\n");
      continue;
    }
    if (!line.trim()) { para = list = null; i++; continue; }
    if ((m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) {
      para = list = null;
      renderInline(make("h" + m[1].length, parent), m[2]);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { para = list = null; make("hr", parent); i++; continue; }
    if (/^\s*>\s?/.test(line)) {
      para = list = null;
      const quote = make("blockquote", parent);
      const inner = [];
      while (i < lines.length && (m = /^\s*>\s?(.*)$/.exec(lines[i]))) { inner.push(m[1]); i++; }
      renderMarkdown(quote, inner.join("\n"), limit);
      continue;
    }
    if ((m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line))) {
      para = null;
      const ordered = /\d/.test(m[2]);
      if (!list || list.ordered !== ordered) list = { el: make(ordered ? "ol" : "ul", parent), ordered };
      const li = make("li", list.el);
      let rest = m[3];
      const indent = Math.min(3, Math.floor(m[1].replace(/\t/g, "  ").length / 2));
      if (indent) li.style.marginLeft = indent * 16 + "px";
      const task = /^\[([ xX])\]\s+(.*)$/.exec(rest);
      if (task) {
        li.className = "task" + (task[1] === " " ? "" : " done");
        make("span", li, "cv-check").textContent = task[1] === " " ? "☐" : "☑";
        rest = task[2];
      }
      renderInline(li, rest);
      i++;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      para = list = null;
      const table = make("table", parent);
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        const cells = lines[i].trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        i++;
        if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
        const tr = make("tr", table);
        const head = table.rows.length === 1;
        for (const c of cells) renderInline(make(head ? "th" : "td", tr), c);
      }
      continue;
    }
    list = null;
    if (!para) para = make("p", parent);
    else para.append(document.createElement("br"));
    renderInline(para, line.trim());
    i++;
  }
}
