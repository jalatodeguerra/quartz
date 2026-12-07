// The links panes of the right panel: "Linked mentions" (the notes that link to the open note, with the
// line of each link and the link itself highlighted), "Unlinked mentions" (notes that write the open note's
// name, or an alias from its front matter, as plain text: a Link button turns that mention into a [[link]])
// and "Outgoing links" (what the open note links to; notes that do not exist yet are dimmed, and a click
// creates them). They come from the backend (links.backlinks, links.unlinked). They are looked up again when
// another note becomes active, when a note is saved and when the backend says the index changed (links.changed).
// Hovering a note's name shows a preview of it (hover.js).
import { state, on } from "./state.js";
import { request, onEvent } from "./backend.js";
import { el, toast } from "./dom.js";
import { icon } from "./icons.js";
import { onEditorChange, isDirty, flushPath } from "./editor.js";
import { gotoNote, followWiki } from "./links.js";
import { parseWikiTarget } from "./notes.js";

const DEBOUNCE_MS = 120;

/** What a link shows in the text: the alias or the note name for [[...]], the text for [text](...). */
function shownText(raw) {
  let m = /^!?\[\[([^\]]*)\]\]$/.exec(raw);
  if (m) {
    const { page, heading, alias } = parseWikiTarget(m[1]);
    return alias || (page + (heading ? " › " + heading : ""));
  }
  m = /^!?\[([^\]]*)\]\(/.exec(raw);
  return m ? m[1] : raw;
}

/** The context line with every link replaced by its shown text; the one that points here is marked. */
export function contextNodes(text, link) {
  const out = [];
  let marked = false;
  let last = 0;
  const re = /!?\[\[[^\[\]]+\]\]|!?\[[^\[\]]*\]\((?:<[^>]*>|[^)\s]*)(?:\s+"[^"]*")?\)/g;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (!marked && m[0] === link) { marked = true; out.push(el("mark.bl-hit", {}, shownText(m[0]))); } else out.push(shownText(m[0]));
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** The text of an unlinked mention with the mention itself marked (`from`..`to` count characters). */
export function mentionNodes(c) {
  const chars = Array.from(c.text);
  return [chars.slice(0, c.from).join(""), el("mark.bl-hit", {}, chars.slice(c.from, c.to).join("")), chars.slice(c.to).join("")];
}

/**
 * Turns one unlinked mention (`c` in the note `note` of the list for `target`) into a link; the note is saved first when it
 * has unsaved changes. Shows the toast. Resolves to { changed: true, fresh } when the note changed while it was saved (`fresh`
 * is the list as it is now; nothing was linked), else { changed: false }.
 */
export async function linkUnlinked(note, c, target) {
  let mtime = note.mtime;
  if (isDirty(note.path)) {
    await flushPath(note.path);
    const fresh = await request("links.unlinked", { path: target });
    const again = fresh.mentions.find((m) => m.path === note.path);
    const same = again && again.contexts.find((x) => x.line === c.line && x.n === c.n && x.matched === c.matched);
    if (!same) { toast("The note changed while it was saved; the list is up to date again.", "warn"); return { changed: true, fresh }; }
    mtime = again.mtime;
  }
  const r = await request("links.link_mention", { path: target, source: note.path, line: c.line, n: c.n, text: c.matched, mtime });
  if (r.conflict) toast(`"${note.name}" changed since the list was made; it is up to date again.`, "warn");
  else toast(`Linked "${c.matched}" in ${note.name}.`, "info");
  return { changed: false };
}

export function initBacklinks(mentions, outgoing, mentionsCount, outgoingCount, unlinked, unlinkedCount) {
  let token = 0;
  let unlinkedToken = 0;
  let timer = null;

  function empty(host, text) {
    host.replaceChildren(el("div.panel-empty", {}, text));
  }

  /** Turns one unlinked mention into a link (the note is saved first when it has unsaved changes). */
  async function linkMention(note, c, target) {
    try {
      const r = await linkUnlinked(note, c, target);
      if (r.changed) return renderUnlinked(r.fresh);
    } catch (e) {
      toast("Could not link the mention: " + e.message);
    }
    refresh();
  }

  function renderUnlinked(data) {
    const target = state.active;
    unlinkedCount.textContent = data.total ? String(data.total) : "";
    if (!data.mentions.length) return empty(unlinked, "No other note mentions this one by name.");
    unlinked.replaceChildren(...data.mentions.map((b) => el("section.bl-card.ul-card", { "data-path": b.path },
      el("button.bl-title", { type: "button", title: b.path, "data-preview-path": b.path, onclick: () => gotoNote(b.path, b.contexts[0] ? { line: b.contexts[0].line } : {}) },
        el("span.bl-name", {}, b.name),
        b.count > 1 ? el("span.bl-count", { title: b.count + " mentions" }, String(b.count)) : null),
      ...b.contexts.map((c) => el("div.ul-row", { "data-line": c.line },
        el("button.bl-ctx", { type: "button", title: "Line " + c.line, "data-preview-path": b.path, "data-preview-line": c.line, onclick: () => gotoNote(b.path, { line: c.line, needle: c.matched }) }, ...mentionNodes(c)),
        el("button.ul-link", { type: "button", title: `Turn “${c.matched}” into a link`, onclick: () => linkMention(b, c, target) }, "Link"))))));
  }

  async function refreshUnlinked(path) {
    const mine = ++unlinkedToken;
    if (!state.vault || !path || !/\.md$/i.test(path) || !state.rightOpen) {
      unlinkedCount.textContent = "";
      empty(unlinked, path && /\.md$/i.test(path) ? "" : "No note open.");
      return;
    }
    let data;
    try {
      data = await request("links.unlinked", { path });
    } catch (e) {
      return;
    }
    if (mine !== unlinkedToken || state.active !== path) return;
    renderUnlinked(data);
  }

  function render(data) {
    mentionsCount.textContent = String(data.backlinks.length);
    outgoingCount.textContent = String(data.outgoing.length);
    if (!data.backlinks.length) empty(mentions, "No notes link here yet.");
    else {
      mentions.replaceChildren(...data.backlinks.map((b) => el("section.bl-card", { "data-path": b.path },
        el("button.bl-title", { type: "button", title: b.path, "data-preview-path": b.path, onclick: () => gotoNote(b.path, b.contexts[0] ? { line: b.contexts[0].line } : {}) },
          el("span.bl-name", {}, b.name),
          b.count > 1 ? el("span.bl-count", { title: b.count + " links" }, String(b.count)) : null),
        ...b.contexts.map((c) => el("button.bl-ctx", { type: "button", title: "Line " + c.line, "data-preview-path": b.path, "data-preview-line": c.line, onclick: () => gotoNote(b.path, { line: c.line }) },
          ...contextNodes(c.text, c.link))))));
    }
    if (!data.outgoing.length) empty(outgoing, "This note has no links.");
    else {
      outgoing.replaceChildren(...data.outgoing.map((o) => {
        const missing = !o.path;
        const label = o.path ? o.path.split("/").pop().replace(/\.md$/i, "") : o.target;
        return el("button.row.og-item" + (missing ? ".missing" : ""), {
          type: "button", "data-path": o.path || "", "data-target": o.target, "data-preview-path": o.path || false,
          title: missing ? `“${o.target}” does not exist yet. Click to create it.` : o.path,
          onclick: () => (missing ? followWiki(o.target) : gotoNote(o.path)),
        },
          el("span", { style: "display:flex", html: icon("link", 13) }),
          el("span.og-name", {}, label),
          o.count > 1 ? el("span.bl-count", { title: o.count + " links" }, String(o.count)) : null,
          missing ? el("span.og-missing", {}, "not created") : null);
      }));
    }
  }

  async function refresh() {
    const mine = ++token;
    const path = state.active;
    refreshUnlinked(path);
    if (!state.vault || !path || !/\.md$/i.test(path)) {
      mentionsCount.textContent = outgoingCount.textContent = "";
      empty(mentions, path ? "Links are shown for markdown notes." : "No note open.");
      empty(outgoing, path ? "" : "No note open.");
      return;
    }
    let data;
    try {
      data = await request("links.backlinks", { path });
    } catch (e) {
      if (mine === token) toast("Could not look up the links: " + e.message);
      return;
    }
    if (mine !== token || state.active !== path) return;
    render(data);
  }

  function soon() {
    clearTimeout(timer);
    timer = setTimeout(refresh, DEBOUNCE_MS);
  }

  on("active", soon);
  on("vault", soon);
  on("layout", () => { if (state.rightOpen) soon(); });
  onEditorChange((kind) => { if (kind === "saved") soon(); });
  onEvent("links.changed", soon);
  refresh();
}
