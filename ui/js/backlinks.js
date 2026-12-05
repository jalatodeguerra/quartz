// The links panes of the right panel: "Linked mentions" (the notes that link to the open note, with the
// line of each link and the link itself highlighted) and "Outgoing links" (what the open note links to;
// notes that do not exist yet are dimmed, and a click creates them). Both come from the backend's link
// index (links.backlinks). They are looked up again when another note becomes active, when a note is saved
// and when the backend says the index changed (links.changed).
import { state, on } from "./state.js";
import { request, onEvent } from "./backend.js";
import { el, toast } from "./dom.js";
import { icon } from "./icons.js";
import { onEditorChange } from "./editor.js";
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
function contextNodes(text, link) {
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

export function initBacklinks(mentions, outgoing, mentionsCount, outgoingCount) {
  let token = 0;
  let timer = null;

  function empty(host, text) {
    host.replaceChildren(el("div.panel-empty", {}, text));
  }

  function render(data) {
    mentionsCount.textContent = String(data.backlinks.length);
    outgoingCount.textContent = String(data.outgoing.length);
    if (!data.backlinks.length) empty(mentions, "No notes link here yet.");
    else {
      mentions.replaceChildren(...data.backlinks.map((b) => el("section.bl-card", { "data-path": b.path },
        el("button.bl-title", { type: "button", title: b.path, onclick: () => gotoNote(b.path, b.contexts[0] ? { line: b.contexts[0].line } : {}) },
          el("span.bl-name", {}, b.name),
          b.count > 1 ? el("span.bl-count", { title: b.count + " links" }, String(b.count)) : null),
        ...b.contexts.map((c) => el("button.bl-ctx", { type: "button", title: "Line " + c.line, onclick: () => gotoNote(b.path, { line: c.line }) },
          ...contextNodes(c.text, c.link))))));
    }
    if (!data.outgoing.length) empty(outgoing, "This note has no links.");
    else {
      outgoing.replaceChildren(...data.outgoing.map((o) => {
        const missing = !o.path;
        const label = o.path ? o.path.split("/").pop().replace(/\.md$/i, "") : o.target;
        return el("button.row.og-item" + (missing ? ".missing" : ""), {
          type: "button", "data-path": o.path || "", "data-target": o.target,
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
