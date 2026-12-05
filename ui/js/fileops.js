// File operations from the UI: new note / folder, rename, move, trash. Each one asks the backend, then
// applies the tree it returns and moves open tabs, editor documents, expanded folders and the
// workspace along (a rename or move rewrites paths in place, so tabs follow their file).
import { state, emit, setTree, dirName, baseName, fileTitle } from "./state.js";
import { request, onEvent } from "./backend.js";
import { toast } from "./dom.js";
import { openFile, remapTabs } from "./tabs.js";
import { flushPath, remapDocs } from "./editor.js";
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
  return state.active ? dirName(state.active) : "";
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

// ---- rename ------------------------------------------------------------------------------------------

export function validateName(name) {
  if (!name) return "The name can't be empty.";
  if (/[\/\\:*?"<>|]/.test(name)) return 'A name can\'t contain / \\ : * ? " < > |';
  if (name.startsWith(".")) return "A name can't start with a dot.";
  return null;
}

export function renameEntry(path) {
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
  await flushPath(path);
  const res = await op(() => request("entry.rename", { path, new_name: newName }));
  applyMove(path, res.path, res.tree);
  toast(`Renamed to "${fileTitle(res.path)}"`, "info");
  return res.path;
}

// ---- move --------------------------------------------------------------------------------------------

/** False for a no-op (same folder) and for moving a folder into itself or below itself. */
export function canMoveTo(path, folder) {
  if (dirName(path) === folder) return false;
  if (isFolder(path) && (folder === path || folder.startsWith(path + "/"))) return false;
  return true;
}

export async function doMove(path, toFolder) {
  await flushPath(path);
  const res = await op(() => request("entry.move", { path, to_folder: toFolder }));
  applyMove(path, res.path, res.tree);
  expand(toFolder);
  toast(`Moved "${fileTitle(res.path)}" to ${toFolder || "the vault root"}`, "info");
  return res.path;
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
