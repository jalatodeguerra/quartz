// The search pane of the left panel (Ctrl+Shift+F): full-text search over the vault (backend method
// search.query) and the tags of the vault as a tree (tags.list).
//
//  - The box takes the query syntax of search.colibri: words, "phrases", -exclude, path:, file:, tag:#x.
//    Typing searches after 150 ms; "Aa" matches case, "ab" whole words. Results are grouped by note, with
//    the matching lines (the match highlighted); a click opens the note at that line and lights the match.
//  - Enter in the box opens the first result, Esc goes back to the editor, the arrow keys walk the results.
//  - "Tags" lists every tag with its count (nested tags as a tree); a click searches `tag:#x`.
//  - The index changing in the backend (search.changed: a note was saved, created, moved, ...) runs the
//    query again while the pane is showing.
import { state, on, emit } from "./state.js";
import { request, onEvent } from "./backend.js";
import { el } from "./dom.js";
import { icon } from "./icons.js";
import { gotoNote } from "./links.js";
import { focusEditor } from "./editor.js";

const DEBOUNCE_MS = 150;

let input, info, resultsBox, tagsBox, tagsHead, tagsCount, caseBtn, wordBtn;
let timer = null;
let token = 0;
let lastSig = "";
let lastResults = [];
let opts = { case: false, word: false };
let tagsOpen = true;
let tagList = [];
let tagsSig = "";
let tagOpen = new Set();
let tagsSeeded = false;
let stale = true; // the index changed (or nothing was asked yet) since the results on screen
let tagTimer = null;
let tagsStale = true; // the tag list on screen may be out of date

const visible = () => state.leftOpen && state.pane === "search" && !!state.vault;

/** UTF-16 index of every code point offset of `text` (the backend counts characters, not UTF-16 units). */
function toUnits(text, offsets) {
  if (!/[\ud800-\udfff]/.test(text)) return offsets;
  const cps = Array.from(text);
  return offsets.map((o) => cps.slice(0, o).join("").length);
}

/** The text of a result line with the matches in <mark>. `ranges` are [start, end) in code points. */
export function highlighted(text, ranges) {
  const flat = toUnits(text, ranges.flat());
  const out = [];
  let at = 0;
  for (let i = 0; i < flat.length; i += 2) {
    const a = Math.max(at, flat[i]);
    const b = Math.max(a, flat[i + 1]);
    if (a > at) out.push(text.slice(at, a));
    if (b > a) out.push(el("mark", {}, text.slice(a, b)));
    at = b;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** The text of the first match of a line (to find it again in the note). */
function firstMatch(m) {
  if (!m.ranges.length) return "";
  const [a, b] = toUnits(m.text, m.ranges[0]);
  return m.text.slice(a, b);
}

function openMatch(r, m) {
  gotoNote(r.path, m ? { line: m.line, needle: firstMatch(m) } : {});
}

// ---- results ---------------------------------------------------------------------------------------------

function emptyHint() {
  resultsBox.replaceChildren(
    el("div.panel-empty", {}, "Full-text search across the vault."),
    el("div.sr-help", {},
      ...[["word another", "every word"], ["\"exact phrase\"", "a phrase"], ["-word", "leave out"], ["path:Folder", "in a folder"], ["file:name", "by file name"], ["tag:#project", "with a tag"]].map(
        ([q, what]) => el("button.sr-help-row", { type: "button", onclick: () => { input.value = q.startsWith("word") ? "" : q; input.focus(); if (input.value) schedule(0); } }, el("code", {}, q), el("span", {}, what)))));
  info.textContent = "";
}

function render(data) {
  lastResults = data.results;
  const n = data.total;
  info.textContent = n === 0 ? "No results" : `${n} ${n === 1 ? "note" : "notes"}` + (n > data.results.length ? `, first ${data.results.length}` : "") + ` · ${Math.max(0, Math.round(data.took_ms))} ms`;
  if (!data.results.length) {
    resultsBox.replaceChildren(el("div.panel-empty", {}, "No notes match."));
    return;
  }
  resultsBox.replaceChildren(...data.results.map((r) => {
    const dir = r.path.includes("/") ? r.path.slice(0, r.path.lastIndexOf("/")) : "";
    const shown = r.matches.length + r.more;
    const last = r.matches[r.matches.length - 1];
    return el("section.sr-card", { "data-path": r.path },
      el("button.sr-title", { type: "button", title: r.path, "data-preview-path": r.path, onclick: () => openMatch(r, r.matches[0]) },
        el("span.sr-name", {}, r.name),
        dir ? el("span.sr-dir", {}, dir) : null,
        shown > 1 ? el("span.bl-count", { title: shown + " matching lines" }, String(shown)) : null),
      ...r.matches.map((m) => el("button.sr-line", { type: "button", "data-line": m.line, "data-preview-path": r.path, "data-preview-line": m.line, title: "Line " + m.line, onclick: () => openMatch(r, m) },
        el("span.sr-ln", {}, String(m.line)),
        el("span.sr-text", {}, ...highlighted(m.text, m.ranges)))),
      r.more > 0 ? el("button.sr-more", { type: "button", onclick: () => openMatch(r, last) }, `${r.more} more`) : null);
  }));
}

async function run({ quiet = false } = {}) {
  const q = input.value.trim();
  const mine = ++token;
  stale = false;
  if (!q || !state.vault) {
    lastSig = "";
    lastResults = [];
    emptyHint();
    return;
  }
  let data;
  try {
    data = await request("search.query", { q, case: opts.case, word: opts.word });
  } catch (e) {
    if (mine === token) {
      info.textContent = "";
      resultsBox.replaceChildren(el("div.panel-empty", {}, "The search failed: " + e.message));
    }
    return;
  }
  if (mine !== token) return;
  // The same answer as on screen (after search.changed): leave the DOM alone.
  const sig = JSON.stringify([q, opts, data.total, data.results]);
  if (quiet && sig === lastSig) return;
  lastSig = sig;
  render(data);
}

function schedule(delay = DEBOUNCE_MS) {
  clearTimeout(timer);
  timer = setTimeout(() => run(), delay);
}

// ---- tags ------------------------------------------------------------------------------------------------

/** [{ tag, count, children }] roots, from the flat list (parents are in the list: nested tags count for them). */
function tagTree(list) {
  const byKey = new Map();
  const roots = [];
  const sorted = [...list].sort((a, b) => a.tag.toLowerCase().localeCompare(b.tag.toLowerCase()));
  for (const t of sorted) byKey.set(t.tag.toLowerCase(), { tag: t.tag, count: t.count, children: [] });
  for (const [key, node] of byKey) {
    const cut = key.lastIndexOf("/");
    let parent = null;
    for (let k = cut; k > 0 && !parent; k = key.lastIndexOf("/", k - 1)) parent = byKey.get(key.slice(0, k));
    (parent ? parent.children : roots).push(node);
  }
  return roots;
}

function renderTags() {
  tagsCount.textContent = tagList.length ? String(tagList.length) : "";
  tagsHead.setAttribute("aria-expanded", String(tagsOpen));
  tagsHead.querySelector(".chev").classList.toggle("collapsed", !tagsOpen);
  tagsBox.hidden = !tagsOpen;
  if (!tagsOpen) return;
  if (!tagList.length) {
    tagsBox.replaceChildren(el("div.panel-empty", {}, "No tags yet. Write #tag in a note, or tags: [a, b] in its front matter."));
    return;
  }
  const rows = [];
  (function walk(nodes, depth) {
    for (const n of nodes) {
      const key = n.tag.toLowerCase();
      const open = tagOpen.has(key);
      const leaf = n.tag.slice(n.tag.lastIndexOf("/") + 1);
      rows.push(el("div.tag-row", { "data-tag": n.tag, style: `padding-left:${6 + depth * 14}px` },
        n.children.length
          ? el("button.tag-chev", { type: "button", "aria-label": (open ? "Collapse " : "Expand ") + n.tag, "aria-expanded": String(open), onclick: () => { if (open) tagOpen.delete(key); else tagOpen.add(key); renderTags(); }, html: icon("chevron", 11, "chev" + (open ? "" : " collapsed"), 2.2) })
          : el("span.tag-chev-gap"),
        el("button.tag-pill", { type: "button", title: "Search for #" + n.tag, onclick: () => searchFor("tag:#" + n.tag) }, "#" + leaf),
        el("span.tag-count", { title: n.count + (n.count === 1 ? " note" : " notes") }, String(n.count))));
      if (open && n.children.length) walk(n.children, depth + 1);
    }
  })(tagTree(tagList), 0);
  tagsBox.replaceChildren(...rows);
}

async function refreshTags() {
  tagsStale = false;
  if (!state.vault) { tagList = []; tagsSig = ""; renderTags(); return; }
  let list;
  try {
    list = await request("tags.list", {});
  } catch (e) {
    return;
  }
  const sig = JSON.stringify(list);
  if (sig === tagsSig) return;
  tagsSig = sig;
  tagList = list;
  if (!tagsSeeded && list.length) {
    // A small vault shows its whole tag tree; a big one starts collapsed.
    tagsSeeded = true;
    if (list.length <= 14) for (const t of list) tagOpen.add(t.tag.toLowerCase());
  }
  renderTags();
}

/** Opens the Tags section (and the pane). */
export function showTags() {
  tagsOpen = true;
  openPane();
  refreshTags();
  renderTags();
  const first = tagsBox.querySelector(".tag-pill");
  if (first) first.focus();
}

// ---- the pane --------------------------------------------------------------------------------------------

function openPane() {
  state.pane = "search";
  state.leftOpen = true;
  emit("layout");
}

/** Ctrl+Shift+F: shows the pane and puts the cursor in the box. */
export function focusSearch() {
  openPane();
  input.focus();
  input.select();
}

/** Searches for `q` now: fills the box, shows the pane and the results. */
export function searchFor(q) {
  openPane();
  input.value = q;
  clearTimeout(timer);
  run();
  input.focus();
  input.setSelectionRange(q.length, q.length);
}

function rowsInResults() {
  return [...resultsBox.querySelectorAll(".sr-title, .sr-line, .sr-more")];
}

export function initSearch(host) {
  host.classList.add("search-pane");
  input = el("input", { id: "search-input", placeholder: "Search all notes…", autocomplete: "off", spellcheck: "false", "aria-label": "Search all notes" });
  caseBtn = el("button.ic.sr-opt", { id: "search-case", type: "button", "aria-pressed": "false", "aria-label": "Match case", title: "Match case", onclick: () => toggle("case", caseBtn) }, "Aa");
  wordBtn = el("button.ic.sr-opt", { id: "search-word", type: "button", "aria-pressed": "false", "aria-label": "Whole word", title: "Whole word", onclick: () => toggle("word", wordBtn) }, el("span.sr-word", {}, "ab"));
  info = el("div.sr-info", { id: "search-info", role: "status", "aria-live": "polite" });
  resultsBox = el("div.sr-results", { id: "search-results" });
  tagsCount = el("span.bl-count");
  tagsHead = el("button.tags-head", { id: "tags-toggle", type: "button", "aria-expanded": "true", onclick: () => { tagsOpen = !tagsOpen; if (tagsOpen) refreshTags(); renderTags(); } },
    el("span", { style: "display:flex", html: icon("chevron", 12, "chev", 2.2) }), el("span.section-title", {}, "Tags"), tagsCount);
  tagsBox = el("div.tags-list", { id: "tags-list", role: "tree", "aria-label": "Tags" });
  host.replaceChildren(
    el("div.sr-box", {},
      el("div.sr-input", {}, el("span.sr-glass", { html: icon("search", 14) }), input, caseBtn, wordBtn),
      info),
    el("div.tags-section", {}, tagsHead, tagsBox),
    resultsBox);

  input.addEventListener("input", () => schedule());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      clearTimeout(timer);
      openFirst();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      focusEditor();
    } else if (e.key === "ArrowDown") {
      const rows = rowsInResults();
      if (rows.length) { e.preventDefault(); rows[0].focus(); }
    }
  });
  resultsBox.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); focusEditor(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = rowsInResults();
    const i = rows.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    if (e.key === "ArrowUp" && i === 0) input.focus();
    else rows[Math.min(rows.length - 1, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)))].focus();
  });
  tagsBox.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); focusEditor(); } });

  on("layout", () => {
    if (!visible()) return;
    if (stale) run();
    if (tagsStale) refreshTags();
  });
  on("vault", () => {
    lastResults = []; lastSig = ""; tagList = []; tagsSig = ""; tagOpen = new Set(); tagsSeeded = false; stale = true; tagsStale = true;
    input.value = "";
    emptyHint();
    renderTags();
    if (visible()) refreshTags();
  });
  onEvent("search.changed", () => {
    stale = true;
    tagsStale = true;
    if (!visible()) return;
    if (input.value.trim()) run({ quiet: true });
    clearTimeout(tagTimer);
    tagTimer = setTimeout(refreshTags, 150);
  });
  emptyHint();
  renderTags();
}

function toggle(key, button) {
  opts = { ...opts, [key]: !opts[key] };
  button.setAttribute("aria-pressed", String(opts[key]));
  if (input.value.trim()) run();
  input.focus();
}

/** Enter in the box: runs the query now and opens the first result at its first match. */
async function openFirst() {
  await run();
  const r = lastResults[0];
  if (r) openMatch(r, r.matches[0]);
}
