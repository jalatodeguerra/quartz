// Finding things in the vault tree for the editor: the note a [[wikilink]] names, the file an image
// points to, and the URL the page loads it from. All lookups use the tree the page already has
// (state.files), so they are cheap and never touch the backend.
import { state, baseName, dirName } from "./state.js";
import { vaultUrl } from "./backend.js";

export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|svg|ico)$/i;

let indexed = null; // the files Map the name index was built from
let byName = new Map(); // "Name" (a note without .md, or a file name) -> first path with it
let notesByName = new Map(); // lower case note name -> paths of the notes with it

function index() {
  if (indexed === state.files) return;
  indexed = state.files;
  byName = new Map();
  notesByName = new Map();
  for (const [path, node] of state.files) {
    if (node.kind === "folder" || node.virtual) continue;
    const name = baseName(path);
    const bare = name.replace(/\.md$/i, "");
    if (!byName.has(bare)) byName.set(bare, path);
    if (!byName.has(name)) byName.set(name, path);
    if (/\.md$/i.test(name)) {
      const key = bare.toLowerCase();
      if (!notesByName.has(key)) notesByName.set(key, []);
      notesByName.get(key).push(path);
    }
  }
}

/**
 * Splits the inside of a wikilink: "Note#Heading|alias" -> { page: "Note", heading: "Heading", block: "", alias: "alias" };
 * "Note#^abc123" is a block reference: heading is "" and block is "abc123".
 */
export function parseWikiTarget(text) {
  const bar = text.indexOf("|");
  const alias = bar < 0 ? "" : text.slice(bar + 1).trim();
  let page = (bar < 0 ? text : text.slice(0, bar)).trim();
  let heading = "";
  let block = "";
  const hash = page.search(/[#^]/);
  if (hash >= 0) { heading = page.slice(hash + 1); page = page.slice(0, hash).trim(); }
  if (heading.startsWith("^")) { block = heading.slice(1).trim(); heading = ""; }
  return { page, heading, block, alias };
}

/** The better of two notes with one name for a link written in the folder `dir` (as links.colibri does). */
function better(a, b, dir) {
  const ah = dirName(a) === dir;
  const bh = dirName(b) === dir;
  if (ah !== bh) return ah ? a : b;
  const da = a.split("/").length;
  const db = b.split("/").length;
  if (da !== db) return da < db ? a : b;
  if (a.length !== b.length) return a.length < b.length ? a : b;
  return a < b ? a : b;
}

/**
 * The vault path of the note a wikilink names, or null. The same rules as the backend's index: the name
 * without a folder finds the note of that name (case does not matter; with several the one in the same
 * folder, then the shortest path); a name with a folder finds that path, or the note whose path ends with it.
 */
export function findNote(page, from = state.active) {
  index();
  let t = page.trim();
  if (!t) return from;
  if (t.startsWith("/")) t = t.slice(1);
  const exact = state.files.get(t);
  if (exact && exact.kind !== "folder" && /\.(md|txt|base|canvas)$/i.test(t)) return t;
  t = t.replace(/\.md$/i, "");
  const lower = t.toLowerCase();
  if (lower.includes("/")) {
    let found = null;
    const withMd = lower + ".md";
    for (const p of notesByName.get(lower.slice(lower.lastIndexOf("/") + 1)) || []) {
      const lp = p.toLowerCase();
      if (lp === withMd) return p;
      if (lp.endsWith("/" + withMd)) found = found ? better(found, p, "") : p;
    }
    return found;
  }
  const cands = notesByName.get(lower);
  if (!cands) return null;
  const dir = dirName(from || "");
  return cands.reduce((best, c) => better(best, c, dir));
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

export const EMBED_EXT = /\.(base|canvas)$/i;

/**
 * The path of the database or canvas a `![[Name.base]]` names: the path as written (from the vault root or the
 * note's folder), else the file of that name anywhere in the vault (the one nearest the note first). Null when none.
 */
export function findFile(page, from = state.active) {
  let t = page.trim().replace(/^\/+/, "");
  if (!t) return null;
  const here = dirName(from || "");
  for (const rel of [normalize((here ? here + "/" : "") + t), normalize(t)]) {
    const node = rel && state.files.get(rel);
    if (node && node.kind === "file") return rel;
  }
  const lower = t.toLowerCase();
  let best = null;
  for (const [path, node] of state.files) {
    if (node.kind !== "file" || node.virtual) continue;
    const lp = path.toLowerCase();
    if (lp === lower || lp.endsWith("/" + lower)) best = best ? better(best, path, here) : path;
  }
  return best;
}
