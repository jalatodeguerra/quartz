// Hover preview. Holding the pointer on a link to a note (a [[wikilink]] or a markdown link to a .md file, in live
// preview and in source mode), or on a note's name in the backlinks pane and the search results, shows the note
// in a small popover: after about 400 ms, at once when Ctrl is held. The popover is a read-only CodeMirror view
// with the editor's own extensions, so the note looks the way it does in the editor. It opens scrolled to the
// #Heading of the link, or, for a block reference ([[Note#^id]]), shows just that paragraph.
//
// The popover stays while the pointer is on it or on the link it belongs to, and closes a moment after the
// pointer left both (so the pointer can cross the gap), on Esc, on a click elsewhere and when the page scrolls.
// Links inside the popover preview too (one level deeper, no more). A click on the title, or on a link in the
// popover, opens that note. A link to a note that does not exist says so.
//
// Anything with data-wiki / data-url (the editor's link decorations) or data-preview-path (+ optional
// data-preview-line) is a trigger.
import { EditorState, EditorView, syntaxHighlighting } from "../vendor/codemirror.js";
import { request } from "./backend.js";
import { state, fileTitle, dirName } from "./state.js";
import { el } from "./dom.js";
import { isModalOpen } from "./modal.js";
import { isMenuOpen } from "./menu.js";
import { markdownSupport } from "./md-lang.js";
import { livePreview, sourceLinks } from "./preview.js";
import { codeStyle, previewProse, sourceProse } from "./highlight.js";
import { theme, currentText, shownPath } from "./editor.js";
import { gotoNote, followNode, localTarget } from "./links.js";
import { parseWikiTarget, resolveImage, findFile, IMAGE_EXT, EMBED_EXT } from "./notes.js";
import { findHeading, findBlockLines, blockIdOf } from "./headings.js";

const OPEN_MS = 400;
const GRACE_MS = 250;
const MAX_LEVEL = 1; // the popover of a link in the editor is level 0, one inside it level 1
const MAX_CHARS = 200000;

const TRIGGER = "[data-wiki], [data-url], [data-preview-path]";

/** Open popovers, outermost first: { el, view, anchor, path, token }. */
let stack = [];
let openTimer = null;
let closeTimer = null;
let pending = null; // { node, level, x, y }: a trigger the pointer rests on, not shown yet
let seq = 0;

let root = null;

function levelOf(node) {
  const pop = node.closest(".hover-pop");
  return pop ? Number(pop.dataset.level) + 1 : 0;
}

/** The note a trigger stands for: { path, heading, block, line, label } or { path: null, label } for a missing note. */
async function describe(node, level) {
  const from = level > 0 && stack[level - 1] ? stack[level - 1].path : state.active || "";
  if (node.dataset.previewPath !== undefined) {
    const line = Number(node.dataset.previewLine) || 0;
    return { path: node.dataset.previewPath, heading: "", block: "", line, label: fileTitle(node.dataset.previewPath) };
  }
  if (node.dataset.wiki !== undefined) {
    const raw = node.dataset.wiki;
    const { page, heading, block } = parseWikiTarget(raw);
    if (IMAGE_EXT.test(page)) return imageInfo(page, from);
    // A database or canvas: its name and what it is (no live preview).
    if (EMBED_EXT.test(page)) return { path: null, file: findFile(page, from) || "", label: page };
    let path = null;
    try {
      path = (await request("links.resolve", { target: raw, from })).path;
    } catch (e) {
      return null;
    }
    return { path, heading, block, line: 0, label: page || fileTitle(from) };
  }
  const url = node.dataset.url;
  if (IMAGE_EXT.test(url.replace(/[?#].*$/, ""))) return imageInfo(url, from);
  const local = localTarget(url, from);
  if (!local) return null; // an address on the web: nothing to preview
  const block = local.heading.startsWith("^") ? local.heading.slice(1) : "";
  return { path: local.path, heading: block ? "" : local.heading, block, line: 0, label: fileTitle(url.replace(/#.*$/, "").replace(/%20/g, " ")) };
}

/** A link to a picture: { image: { url, rel }, label } (url null when the file is not in the vault). */
function imageInfo(target, from) {
  const found = resolveImage(target, from);
  const name = target.replace(/[?#].*$/, "").split("/").pop();
  let label = name;
  try { label = decodeURIComponent(name); } catch (e) { /* as written */ }
  return { path: null, image: found || { url: null, rel: null }, label };
}

// ---- the popover ---------------------------------------------------------------------------------------------

function previewExtensions() {
  const live = state.settings.live_preview !== false;
  return [
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    EditorView.lineWrapping,
    markdownSupport(),
    ...(live
      ? [livePreview, syntaxHighlighting(previewProse), EditorView.editorAttributes.of({ class: "cm-live" })]
      : [sourceLinks, syntaxHighlighting(sourceProse), EditorView.editorAttributes.of({ class: "cm-source" })]),
    syntaxHighlighting(codeStyle),
    theme,
  ];
}

/** The text a popover shows: the whole note, or only the lines of the block a reference names. */
function shownText(text, info) {
  if (info.block) {
    const range = findBlockLines(text, info.block);
    if (range) {
      const lines = text.split("\n").slice(range.start - 1, range.end);
      const last = lines.length - 1;
      const id = blockIdOf(lines[last]);
      if (id === info.block) lines[last] = lines[last].replace(/[ \t]*\^[^\s]+[ \t]*$/, "");
      return lines.join("\n").replace(/\s+$/, "");
    }
    return "Block ^" + info.block + " was not found in this note.";
  }
  return text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) + "\n…" : text;
}

function place(pop, anchor, at) {
  const margin = 8;
  const rects = [...anchor.getClientRects()];
  const rect = rects.find((r) => at && at.x >= r.left - 2 && at.x <= r.right + 2 && at.y >= r.top - 2 && at.y <= r.bottom + 2) || anchor.getBoundingClientRect();
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  let left = Math.min(Math.max(margin, rect.left - 12), window.innerWidth - w - margin);
  let top = rect.bottom + 6;
  if (top + h > window.innerHeight - margin) top = Math.max(margin, rect.top - h - 6);
  pop.style.left = left + "px";
  pop.style.top = top + "px";
}

async function show(node, level, at) {
  const info = await describe(node, level);
  if (!info || pending === null || pending.node !== node) return;
  closeAbove(level - 1);
  const mine = ++seq;
  const pop = el("div.hover-pop", { "data-level": String(level), role: "dialog", "aria-label": "Preview of " + info.label });
  const item = { el: pop, view: null, anchor: node, path: info.path, token: mine };
  if (info.image) {
    item.path = info.image.rel;
    const open = info.image.rel ? () => { closeAll(); gotoNote(info.image.rel); } : null;
    const head = open
      ? el("button.hover-title", { type: "button", title: "Open " + info.image.rel, onclick: open }, el("span.hover-name", {}, info.label), dirName(info.image.rel) ? el("span.hover-dir", {}, dirName(info.image.rel)) : null)
      : el("span.hover-title.static", {}, info.label);
    const body = el("div.hover-image");
    pop.classList.add("has-image");
    pop.append(el("div.hover-head", {}, head), body);
    if (!info.image.url) {
      pop.classList.add("missing");
      body.replaceChildren(el("div.hover-missing", {}, "Image not found."));
      mount(pop, item, node, at);
      return;
    }
    const img = el("img", { alt: info.label, draggable: "false" });
    img.addEventListener("load", () => { if (item.el.isConnected) place(pop, node, at); });
    img.addEventListener("error", () => { body.replaceChildren(el("div.hover-missing", {}, "Can't load this image.")); });
    img.src = info.image.url;
    body.append(img);
    mount(pop, item, node, at);
    return;
  }
  if (info.file !== undefined) {
    const canvas = /\.canvas$/i.test(info.label);
    const open = info.file ? () => { closeAll(); gotoNote(info.file); } : null;
    const head = open
      ? el("button.hover-title", { type: "button", title: "Open " + info.file, onclick: open }, el("span.hover-name", {}, fileTitle(info.file)), dirName(info.file) ? el("span.hover-dir", {}, dirName(info.file)) : null)
      : el("span.hover-title.static", {}, info.label);
    pop.append(el("div.hover-head", {}, head), el("div.hover-missing", {}, info.file ? (canvas ? "Canvas. Click to open it." : "Database. Click to open it.") : "There is no file " + info.label + "."));
    if (!info.file) pop.classList.add("missing");
    mount(pop, item, node, at);
    return;
  }
  if (!info.path) {
    pop.classList.add("missing");
    pop.append(
      el("div.hover-head", {}, el("span.hover-title.static", {}, info.label)),
      el("div.hover-missing", {}, "Note doesn't exist yet. Ctrl+click to create."));
    mount(pop, item, node, at);
    return;
  }
  const open = () => { closeAll(); gotoNote(info.path, info.block ? { block: info.block } : info.heading ? { heading: info.heading } : info.line ? { line: info.line } : {}); };
  const folder = dirName(info.path);
  const title = el("button.hover-title", { type: "button", title: "Open " + info.path, onclick: open },
    el("span.hover-name", {}, fileTitle(info.path)),
    info.block ? el("span.hover-where", {}, "^" + info.block) : info.heading ? el("span.hover-where", {}, "› " + info.heading) : null,
    folder ? el("span.hover-dir", {}, folder) : null);
  const body = el("div.hover-body");
  pop.append(el("div.hover-head", {}, title), body);
  let text;
  try {
    text = info.path === shownPath() ? currentText() : (await request("note.read", { path: info.path })).text;
  } catch (e) {
    pop.classList.add("missing");
    body.replaceChildren(el("div.hover-missing", {}, "Can't show this note: " + e.message));
    if (pending && pending.node === node) mount(pop, item, node, at);
    return;
  }
  if (pending === null || pending.node !== node || seq !== mine) return; // the pointer moved on while the note was read
  mount(pop, item, node, at);
  item.view = new EditorView({ parent: body, state: EditorState.create({ doc: shownText(text, info), extensions: previewExtensions() }) });
  place(pop, node, at);
  const target = info.heading ? findHeading(item.view.state, info.heading) : info.line && !info.block ? item.view.state.doc.line(Math.min(info.line, item.view.state.doc.lines)).from : null;
  if (target !== null) {
    item.view.dispatch({ effects: EditorView.scrollIntoView(target, { y: "start", yMargin: 4 }) });
    requestAnimationFrame(() => { if (item.view) item.view.dispatch({ effects: EditorView.scrollIntoView(target, { y: "start", yMargin: 4 }) }); });
  }
}

function mount(pop, item, anchor, at) {
  if (!root) root = el("div", { id: "hover-root" });
  if (!root.isConnected) document.body.append(root);
  root.append(pop);
  stack.push(item);
  place(pop, anchor, at);
}

function closeAbove(level) {
  while (stack.length > level + 1) {
    const item = stack.pop();
    if (item.view) item.view.destroy();
    item.el.remove();
  }
}

export function closeAll() {
  clearTimeout(openTimer);
  clearTimeout(closeTimer);
  openTimer = closeTimer = null;
  pending = null;
  seq++;
  closeAbove(-1);
}

/** Whether any preview is on screen. */
export function isHoverOpen() {
  return stack.length > 0;
}

// ---- the pointer -------------------------------------------------------------------------------------------

/** The deepest popover that keeps the pointer on `target` alive: on it, on a deeper one, or on the link of one. */
function keepLevel(target) {
  let keep = -1;
  if (target) {
    const pop = target.closest(".hover-pop");
    if (pop) keep = Number(pop.dataset.level);
    stack.forEach((item, i) => { if (item.anchor.contains(target)) keep = Math.max(keep, i); });
  }
  return keep;
}

function onOver(e) {
  const target = e.target instanceof Element ? e.target : null;
  const keep = keepLevel(target);
  if (stack.length - 1 > keep) {
    if (closeTimer === null) closeTimer = setTimeout(() => { closeTimer = null; closeAbove(keepLevel(lastTarget)); }, GRACE_MS);
  } else {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
  lastTarget = target;
  const node = target ? target.closest(TRIGGER) : null;
  if (!node) {
    clearTimeout(openTimer);
    openTimer = null;
    pending = null;
    return;
  }
  const level = levelOf(node);
  if (level > MAX_LEVEL || isModalOpen() || isMenuOpen() || e.buttons) return;
  if (stack[level] && stack[level].anchor === node) {
    pending = null;
    clearTimeout(openTimer);
    return;
  }
  if (pending && pending.node === node) return;
  clearTimeout(openTimer);
  pending = { node, level, x: e.clientX, y: e.clientY };
  const fire = () => { openTimer = null; if (pending && pending.node === node) show(node, level, { x: pending.x, y: pending.y }); };
  if (e.ctrlKey || e.metaKey) fire();
  else openTimer = setTimeout(fire, OPEN_MS);
}

let lastTarget = null;

function onKey(e) {
  if (e.key === "Escape" && (stack.length || pending)) closeAll();
  else if ((e.key === "Control" || e.key === "Meta") && pending && openTimer !== null) {
    clearTimeout(openTimer);
    openTimer = null;
    show(pending.node, pending.level, { x: pending.x, y: pending.y });
  }
}

/** A click on a link inside a popover opens its note (the popover is read-only, so there is nothing to edit). */
function onClick(e) {
  const target = e.target instanceof Element ? e.target : null;
  const pop = target && target.closest(".hover-pop");
  if (!pop) return;
  const node = target.closest("[data-wiki], [data-url]");
  if (!node || e.button !== 0) return;
  e.preventDefault();
  const from = stack[Number(pop.dataset.level)] ? stack[Number(pop.dataset.level)].path : state.active;
  closeAll();
  followNode(node, from);
}

export function initHover() {
  document.addEventListener("mouseover", onOver);
  document.addEventListener("mouseout", (e) => { if (!e.relatedTarget) onOver({ target: null, buttons: 0 }); });
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("mousedown", (e) => {
    if (!(e.target instanceof Element) || !e.target.closest(".hover-pop")) closeAll();
  }, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("scroll", (e) => {
    if (e.target instanceof Element && e.target.closest(".hover-pop")) return;
    if (stack.length || pending) closeAll();
  }, true);
  window.addEventListener("blur", () => closeAll());
}
