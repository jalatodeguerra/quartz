// Finding things in the vault tree for the editor: the note a [[wikilink]] names, the file an image
// points to, and the URL the page loads it from. All lookups use the tree the page already has
// (state.files), so they are cheap and never touch the backend.
import { state, baseName, dirName } from "./state.js";
import { vaultUrl } from "./backend.js";

export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|svg|ico)$/i;

let indexed = null; // the files Map the name index was built from
let byName = new Map(); // "Name" (a note without .md, or a file name) -> first path with it

function index() {
  if (indexed === state.files) return;
  indexed = state.files;
  byName = new Map();
  for (const [path, node] of state.files) {
    if (node.kind === "folder") continue;
    const name = baseName(path);
    const bare = name.replace(/\.md$/i, "");
    if (!byName.has(bare)) byName.set(bare, path);
    if (!byName.has(name)) byName.set(name, path);
  }
}

/** Splits the inside of a wikilink: "Note#Heading|alias" -> { page: "Note", heading: "Heading", alias: "alias" }. */
export function parseWikiTarget(text) {
  const bar = text.indexOf("|");
  const alias = bar < 0 ? "" : text.slice(bar + 1).trim();
  let page = (bar < 0 ? text : text.slice(0, bar)).trim();
  let heading = "";
  const hash = page.search(/[#^]/);
  if (hash >= 0) { heading = page.slice(hash + 1); page = page.slice(0, hash).trim(); }
  return { page, heading, alias };
}

/** The vault path of the note a wikilink names, by exact name (or exact path), or null. */
export function findNote(page) {
  index();
  if (!page) return state.active; // [[#Heading]] is a link inside this note
  for (const cand of [page + ".md", page]) {
    const node = state.files.get(cand);
    if (node && node.kind !== "folder") return cand;
  }
  if (page.includes("/")) return null;
  const path = byName.get(page);
  return path && /\.(md|txt)$/i.test(path) ? path : null;
}

/** Normalises "a/./b/../c" (no leading ..; a path that climbs above the vault is null). */
function normalize(path) {
  const out = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") { if (!out.length) return null; out.pop(); } else out.push(part);
  }
  return out.join("/");
}

/**
 * The src of an image: { url } for an address on the web, { rel, url } for a file in the vault, or null
 * when it cannot be found. `target` is as written in the note (percent-encoding and <angle brackets>
 * allowed); it is tried relative to the note, then relative to the vault, and when it has no folder,
 * by file name anywhere in the vault (what ![[picture.png]] means).
 */
export function resolveImage(target, notePath = state.active) {
  let text = target.trim();
  if (text.startsWith("<") && text.endsWith(">")) text = text.slice(1, -1);
  if (/^https?:\/\//i.test(text)) return { url: text };
  try { text = decodeURIComponent(text); } catch (e) { /* keep as written */ }
  text = text.replace(/[?#].*$/, "");
  if (!text || text === "/") return null;
  const candidates = [];
  if (!text.startsWith("/")) candidates.push(normalize((dirName(notePath || "") ? dirName(notePath) + "/" : "") + text));
  candidates.push(normalize(text.replace(/^\/+/, "")));
  for (const rel of candidates) {
    const node = rel && state.files.get(rel);
    if (node && node.kind !== "folder") return { rel, url: vaultUrl(rel) };
  }
  if (!text.includes("/")) {
    index();
    const rel = byName.get(text);
    if (rel && IMAGE_EXT.test(rel)) return { rel, url: vaultUrl(rel) };
  }
  return null;
}
