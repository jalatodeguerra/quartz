// Following links. Ctrl+click on a link in a note (the same in live preview and source mode; hovering one shows a
// preview of the note, see hover.js):
//  - http, https and mailto addresses open in the system's browser (backend method app.open_url);
//  - a [[wikilink]] opens the note it finds (the backend resolves it like the link index does: by name
//    or path, the nearest of several notes with one name), at its #Heading when it names one; when no
//    note is found the note is created (in the vault root, or in the folder the link names) and opened;
//  - a markdown link to a .md file opens that note (path relative to the note, URL-decoded).
// A click without Ctrl only puts the cursor there, so the link can be edited. Right-click offers
// Open, Open in new tab and Copy link target.
import { EditorView } from "../vendor/codemirror.js";
import { request } from "./backend.js";
import { state, dirName } from "./state.js";
import { toast, copyText } from "./dom.js";
import { parseWikiTarget, findNote } from "./notes.js";
import { openFile } from "./tabs.js";
import { revealIn } from "./editor.js";
import { createNamed } from "./fileops.js";
import { searchFor } from "./search.js";

export function openExternal(url) {
  if (!/^(https?:\/\/|mailto:)/i.test(url)) return;
  request("app.open_url", { url }).catch((e) => toast("Could not open the link: " + e.message));
}

/** Opens a note, at a heading or a line when given. Tabs are unique per note, so this also activates an open one. */
export function gotoNote(path, where = {}) {
  if (!openFile(path)) return false;
  if (where.heading || where.block || where.line) revealIn(path, where);
  return true;
}

/** The path a markdown link points at ("../a%20b.md#Part" written in the note `from`): { path, heading } or null. */
export function localTarget(url, from = state.active) {
  let text = url.trim();
  if (text.startsWith("<") && text.endsWith(">")) text = text.slice(1, -1);
  if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(text)) return null;
  let heading = "";
  const hash = text.indexOf("#");
  if (hash >= 0) { heading = text.slice(hash + 1); text = text.slice(0, hash); }
  try { text = decodeURIComponent(text); heading = decodeURIComponent(heading); } catch (e) { /* as written */ }
  if (!/\.(md|base|canvas)$/i.test(text)) return null;
  const out = [];
  const base = text.startsWith("/") ? text.slice(1) : (dirName(from || "") ? dirName(from) + "/" : "") + text;
  for (const part of base.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") { if (!out.length) return null; out.pop(); } else out.push(part);
  }
  const path = out.join("/");
  const hit = [...state.files.keys()].find((p) => p.toLowerCase() === path.toLowerCase());
  return hit ? { path: hit, heading } : { path: null, heading };
}

/**
 * Follows the inside of a wikilink (`Note#Heading|alias`): opens the note it finds, or creates it.
 * Resolves through the backend (the link index), and falls back to the tree when that fails.
 */
export async function followWiki(raw, from = state.active || "") {
  const { page, heading, block } = parseWikiTarget(raw);
  let path = null;
  if (/\.(base|canvas)$/i.test(page)) {
    // A database is not a note: the tree finds it by its path or its file name.
    const lower = page.replace(/^\//, "").toLowerCase();
    const hit = [...state.files.values()].find((n) => n.kind === "file" && !n.virtual && (n.path.toLowerCase() === lower || n.name.toLowerCase() === lower));
    if (hit && gotoNote(hit.path)) return hit.path;
    toast("There is no file " + page);
    return null;
  }
  try {
    path = (await request("links.resolve", { target: raw, from })).path;
  } catch (e) {
    path = findNote(page, from);
  }
  if (path) {
    if (!gotoNote(path, { heading, block })) toast("Can't open " + path);
    return path;
  }
  try {
    const made = await createNamed(page);
    if (made) gotoNote(made);
    return made;
  } catch (e) {
    toast("Could not create the note: " + e.message);
    return null;
  }
}

/** Follows what a decorated link node stands for. */
export function followNode(node, from = state.active) {
  if (node.dataset.url !== undefined) {
    const url = node.dataset.url;
    const local = localTarget(url, from);
    if (local) {
      if (local.path) gotoNote(local.path, local.heading.startsWith("^") ? { block: local.heading.slice(1) } : { heading: local.heading });
      else toast("There is no note at " + url);
    } else {
      openExternal(url);
    }
    return;
  }
  followWiki(node.dataset.wiki, from || "");
}

const linkNode = (target) => (target instanceof Element ? target.closest("[data-url], [data-wiki]") : null);

export const linkClicks = EditorView.domEventHandlers({
  mousedown(event) {
    if (event.button !== 0 || !(event.ctrlKey || event.metaKey)) return false;
    // The decorations carry the target as an attribute, so the DOM tells us what was clicked.
    const node = linkNode(event.target);
    if (!node) return false;
    event.preventDefault();
    followNode(node);
    return true;
  },
});

/** A click on a #tag pill searches for the notes with that tag. */
export const tagClicks = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
    const node = event.target instanceof Element ? event.target.closest(".cm-tag") : null;
    if (!node || !node.dataset.tag) return false;
    event.preventDefault();
    searchFor("tag:#" + node.dataset.tag);
    return true;
  },
});

/** The context menu items for a right-click on a link, or null when it is not on one. */
export function linkMenuItems(event) {
  const node = linkNode(event.target);
  if (!node) return null;
  const text = node.dataset.url !== undefined ? node.dataset.url : node.dataset.wiki;
  return [
    { label: "Open", run: () => followNode(node) },
    { label: "Open in new tab", run: () => followNode(node) },
    { label: "Copy link target", run: async () => { if (await copyText(text)) toast("Copied " + text, "info"); } },
  ];
}
