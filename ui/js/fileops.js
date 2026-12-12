// File operations from the UI: new note / folder, rename, move, trash. Each one asks the backend, then
// applies the tree it returns and moves open tabs, editor documents, expanded folders and the
// workspace along (a rename or move rewrites paths in place, so tabs follow their file).
import { state, emit, setTree, dirName, baseName, fileTitle } from "./state.js";
import { request, onEvent } from "./backend.js";
import { toast } from "./dom.js";
import { openFile, remapTabs } from "./tabs.js";
import { flushPath, flushAll, remapDocs } from "./editor.js";
import { flushCanvases, remapCanvases } from "./canvas-view.js";
import { remapHistory } from "./history.js";
import { openRename, openConfirm, openFolderPicker } from "./dialogs.js";

let inFlight = 0;

/** Runs a backend call that returns a tree. A tree.changed event arriving meanwhile is stale: the result wins. */
async function op(fn) {
  inFlight++;
  try {
    return await fn();
  } finally {
    inFlight--;
  }
}

export function initFileOps() {
  onEvent("tree.changed", (data) => {
    if (inFlight) return;
    applyTree(data.tree);
  });
}

function applyTree(tree) {
  setTree(tree);
  const stale = [...state.expanded].filter((p) => state.files.get(p)?.kind !== "folder");
  if (stale.length) {
    for (const p of stale) state.expanded.delete(p);
    emit("expanded");
  }
}

function expand(folder) {
  const parts = folder ? folder.split("/") : [];
  for (let i = 1; i <= parts.length; i++) state.expanded.add(parts.slice(0, i).join("/"));
  emit("expanded");
}

const mapFor = (from, to) => (p) => (p === from ? to : p.startsWith(from + "/") ? to + p.slice(from.length) : p);

/** Applies a rename/move result: tabs, documents and expanded folders follow, then the new tree shows. */
function applyMove(from, to, tree) {
  const map = mapFor(from, to);
  remapDocs(map);
  remapTabs(map);
  remapHistory(map);
  remapCanvases(map);
  state.expanded = new Set([...state.expanded].map(map));
  setTree(tree);
  emit("tabs");
  emit("active");
  emit("expanded");
}

const isFolder = (path) => state.files.get(path)?.kind === "folder";

// ---- create ------------------------------------------------------------------------------------------

/** The folder a new note goes into by default: the active note's folder, or the vault root. */
export function defaultFolder() {
  // A script lives in a hidden folder, where notes can't go: the vault's root then.
  const dir = state.active ? dirName(state.active) : "";
  return dir.split("/").some((part) => part.startsWith(".")) ? "" : dir;
}

export async function createNote(folder = defaultFolder(), { rename = true } = {}) {
  let res;
  try {
    res = await op(() => request("note.create", { folder }));
  } catch (e) {
    toast("Could not create the note: " + e.message);
    return null;
  }
  setTree(res.tree);
  expand(folder);
  openFile(res.path);
  if (rename) renameEntry(res.path);
  return res.path;
}

/** A new database (`Untitled.base`) over the notes of `folder`, opened in a tab. */
export async function createBase(folder = defaultFolder()) {
  let res;
  try {
    res = await op(() => request("base.create", { folder }));
  } catch (e) {
    toast("Could not create the database: " + e.message);
    return null;
  }
  setTree(res.tree);
  expand(folder);
  openFile(res.path);
  return res.path;
}

/** A new canvas (`Untitled.canvas`) in `folder`, opened in a tab. */
export async function createCanvas(folder = defaultFolder()) {
  let res;
  try {
    res = await op(() => request("canvas.create", { folder }));
  } catch (e) {
    toast("Could not create the canvas: " + e.message);
    return null;
  }
  setTree(res.tree);
  expand(folder);
  openFile(res.path);
  return res.path;
}

export async function createFolder(parent = defaultFolder(), { rename = true } = {}) {
  let res;
  try {
    res = await op(() => request("folder.create", { parent }));
  } catch (e) {
    toast("Could not create the folder: " + e.message);
    return null;
  }
  setTree(res.tree);
  expand(parent);
  if (rename) renameEntry(res.path);
  return res.path;
}

/**
 * Creates the note a link names (`Folder/Name`, folders as needed, matched without regard to case) and
 * returns its path, without opening it. The backend adds " 1" when the name is taken.
 */
export async function createNamed(target) {
  const parts = target.trim().replace(/^\/+/, "").replace(/\.md$/i, "").split("/").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const name = parts.pop();
  const bad = validateName(name);
  if (bad) throw new Error(bad);
  let folder = "";
  for (const part of parts) {
    const badPart = validateName(part);
    if (badPart) throw new Error(badPart);
    const lower = part.toLowerCase();
    const have = [...state.files.values()].find((n) => n.kind === "folder" && dirName(n.path) === folder && n.name.toLowerCase() === lower);
    if (have) { folder = have.path; continue; }
    const res = await op(() => request("folder.create", { parent: folder, name: part }));
    setTree(res.tree);
    folder = res.path;
  }
  const res = await op(() => request("note.create", { folder, name }));
  setTree(res.tree);
  expand(folder);
  return res.path;
}

// ---- rename ------------------------------------------------------------------------------------------

export function validateName(name) {
  if (!name) return "The name can't be empty.";
  if (/[\/\\:*?"<>|]/.test(name)) return 'A name can\'t contain / \\ : * ? " < > |';
  if (name.startsWith(".")) return "A name can't start with a dot.";
  return null;
}

let inlineRenamer = null;
/** The file tree renames in place (tree.js); the dialog is only the fallback when there is no tree. */
export function setInlineRenamer(fn) {
  inlineRenamer = fn;
}

export function renameEntry(path) {
  if (inlineRenamer && inlineRenamer(path)) return;
  const folder = isFolder(path);
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  openRename({
    title: folder ? "Rename folder" : "Rename note",
    value: name,
    selectEnd: !folder && dot > 0 ? dot : name.length,
    submit: (newName) => doRename(path, newName),
  });
}

export function renameActive() {
  if (state.active) renameEntry(state.active);
}

/** Renames and moves everything that points at it. Throws with the backend's message on failure. */
export async function doRename(path, newName) {
  const bad = validateName(newName);
  if (bad) throw new Error(bad);
  const update = updateLinks();
  await saveBeforeMove(path, update);
  const res = await op(() => request("entry.rename", { path, new_name: newName, update_links: update }));
  applyMove(path, res.path, res.tree);
  toast(`Renamed to "${fileTitle(res.path)}"` + linksNote(res), "info");
  return res.path;
}

/** The setting: rewrite the links to a renamed or moved note. */
const updateLinks = () => state.settings.update_links_on_rename !== false;

/**
 * Unsaved text must be on disk before the files move, and before other notes are rewritten (a note that
 * is rewritten while it holds unsaved edits would be reloaded over them): every note when links are
 * updated, else only the entry itself.
 */
function saveBeforeMove(path, update) {
  // Open canvases are saved too: the backend rewrites the cards that show the moved files.
  return update ? flushAll() : Promise.all([flushPath(path), flushCanvases()]);
}

/** ". Updated links in 3 notes." for the toast after a rename or move. */
function linksNote(res) {
  const n = (res.updated || []).length;
  const failed = (res.link_errors || []).length;
  const parts = [];
  if (n) parts.push(`Updated links in ${n} note${n === 1 ? "" : "s"}`);
  if (failed) parts.push(`Could not update ${failed}`);
  const c = (res.canvases || []).length;
  if (c) parts.push(`Updated ${c} canvas${c === 1 ? "" : "es"}`);
  return parts.length ? ". " + parts.join(". ") + "." : "";
}

// ---- move --------------------------------------------------------------------------------------------

/** False for a no-op (same folder) and for moving a folder into itself or below itself. */
export function canMoveTo(path, folder) {
  if (dirName(path) === folder) return false;
  if (isFolder(path) && (folder === path || folder.startsWith(path + "/"))) return false;
  return true;
}

export async function doMove(path, toFolder) {
  const update = updateLinks();
  await saveBeforeMove(path, update);
  const res = await op(() => request("entry.move", { path, to_folder: toFolder, update_links: update }));
  applyMove(path, res.path, res.tree);
  expand(toFolder);
  toast(`Moved "${fileTitle(res.path)}" to ${toFolder || "the vault root"}` + linksNote(res), "info");
  return res.path;
}

/**
 * The "Move to" item of a context menu for `path`: a submenu with the vault root and every folder (indented by depth;
 * the folder it is in and folders it can't go into are greyed out), then "Choose folder…" for the searchable picker.
 */
export function moveToItem(path, { label = "Move to" } = {}) {
  return {
    label,
    disabled: !path || !state.files.has(path),
    submenu: () => {
      const folders = [...state.files.values()].filter((n) => n.kind === "folder").map((n) => n.path).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));
      const item = (folder) => ({
        label: folder ? baseName(folder) : "Vault root",
        title: folder || "The top of the vault",
        indent: folder ? folder.split("/").length - 1 : 0,
        disabled: !canMoveTo(path, folder),
        run: () => doMove(path, folder).catch((e) => toast("Could not move: " + e.message)),
      });
      return [item(""), ...folders.map(item), { sep: true }, { label: "Choose folder…", run: () => moveEntry(path) }];
    },
  };
}

export function moveEntry(path) {
  openFolderPicker({
    title: `Move “${fileTitle(path)}” to…`,
    disabled: (folder) => !canMoveTo(path, folder),
    pick: (folder) => doMove(path, folder),
  });
}

// ---- trash -------------------------------------------------------------------------------------------

export async function doTrash(path) {
  await flushPath(path); // unsaved edits end up in the trashed file, not nowhere
  const res = await op(() => request("entry.trash", { path }));
  setTree(res.tree); // tabs of the trashed notes close (they are clean now)
  toast(`Moved "${fileTitle(path)}" to the trash`, "info");
}

export function trashEntry(path) {
  const title = fileTitle(path);
  openConfirm({
    title: "Delete",
    body: isFolder(path) ? `Move the folder ‘${title}’ and everything in it to the vault’s trash?` : `Move ‘${title}’ to the vault’s trash?`,
    confirmLabel: "Move to trash",
    danger: true,
    run: () => doTrash(path),
  });
}
