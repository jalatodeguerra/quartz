// Left panel: file tree (folders expand/collapse) and the search pane (search.js).
import { state, on, emit, dirName } from "./state.js";
import { el, toast, revealEntry } from "./dom.js";
import { icon, fileIcon } from "./icons.js";
import { openFile } from "./tabs.js";
import { toggleLeft } from "./panels.js";
import { menuAt } from "./menu.js";
import { initSearch } from "./search.js";
import { initScripts } from "./scripts.js";
import { createNote, createBase, createCanvas, createFolder, renameEntry, moveEntry, moveToItem, trashEntry, canMoveTo, doMove, defaultFolder, setInlineRenamer } from "./fileops.js";
import { renameField } from "./inline-rename.js";
import { focusEditor } from "./editor.js";

let treeBox, titleEl, filesPane, searchPane, scriptsPane, vaultName, headActions;
let dragPath = null; // path of the entry being dragged (dataTransfer is not readable during dragover)
let leaveVaultHook = () => {};
let editing = null; // the rename in place: { path, field }

export function setLeaveVaultHandler(fn) {
  leaveVaultHook = fn;
}

export function initTree() {
  const left = document.getElementById("left");
  titleEl = el("span.section-title", {}, "Files");
  treeBox = el("div.tree", { role: "tree", "aria-label": "Files" });
  filesPane = el("div.panel-body", {}, treeBox);
  searchPane = el("div.panel-body", { hidden: true });
  initSearch(searchPane);
  scriptsPane = el("div.panel-body", { id: "scripts-pane", hidden: true });
  initScripts(scriptsPane);
  vaultName = el("span.name");
  left.replaceChildren(
    el("div.panel-head", {}, titleEl,
      el("span.head-btns", {},
        headActions = el("span.head-actions", {},
          el("button.ic.ic-28", { id: "new-note", "aria-label": "New note", title: "New note (Ctrl+N)", onclick: () => createNote(defaultFolder()), oncontextmenu: (e) => menuAt(e, [{ label: "New note", run: () => createNote(defaultFolder()) }, { label: "New database", run: () => createBase(defaultFolder()) }, { label: "New canvas", run: () => createCanvas(defaultFolder()) }], { label: "New file menu" }), html: icon("note-plus", 16) }),
          el("button.ic.ic-28", { id: "new-folder", "aria-label": "New folder", title: "New folder", onclick: () => createFolder(defaultFolder()), html: icon("folder-plus", 16) })),
        el("button.ic.ic-28", { "aria-label": "Collapse left panel", title: "Collapse left panel", onclick: () => toggleLeft(false), html: icon("panel-left-close") }))),
    filesPane,
    searchPane,
    scriptsPane,
    el("div.panel-foot", {},
      el("button.row.vault-btn", { title: "Switch vault", "aria-label": "Switch vault", onclick: () => leaveVaultHook() },
        el("span", { style: "display:flex", html: icon("vault", 15) }), vaultName, el("span", { style: "display:flex", html: icon("switch", 12, "", 2) }))),
  );
  treeBox.addEventListener("contextmenu", (e) => {
    if (e.target.closest(".tnode")) return;
    menuAt(e, [
      { label: "New note", run: () => createNote("") },
      { label: "New database", run: () => createBase("") },
      { label: "New canvas", run: () => createCanvas("") },
      { label: "New folder", run: () => createFolder("") },
    ], { label: "Files menu" });
  });
  initDrop();
  setInlineRenamer(renameInTree);
  on("tree", render);
  on("expanded", render);
  on("active", () => { if (state.active) reveal(state.active); render(); });
  on("vault", () => { vaultName.textContent = state.vault ? state.vault.name : ""; });
  on("layout", showPane);
  showPane();
  render();
}

function showPane() {
  if (!filesPane) return;
  const files = state.pane === "files";
  filesPane.hidden = !files;
  searchPane.hidden = state.pane !== "search";
  scriptsPane.hidden = state.pane !== "scripts";
  titleEl.textContent = files ? "Files" : state.pane === "scripts" ? "Scripts" : "Search";
  headActions.hidden = !files;
}

export function setPane(pane) {
  state.pane = pane;
  state.leftOpen = true;
  emit("layout");
}

export function toggleFolder(path, open = !state.expanded.has(path)) {
  if (open) state.expanded.add(path); else state.expanded.delete(path);
  emit("expanded");
}

/** Expands every ancestor folder of `path` so the file is visible in the tree. */
export function reveal(path) {
  const parts = path.split("/").slice(0, -1);
  let changed = false;
  for (let i = 1; i <= parts.length; i++) {
    const dir = parts.slice(0, i).join("/");
    if (!state.expanded.has(dir)) { state.expanded.add(dir); changed = true; }
  }
  if (changed) emit("expanded");
}

/** Renames `path` in its row of the tree (the left panel opens on the files when it is closed). */
export function renameInTree(path) {
  if (!treeBox || !state.files.has(path)) return false;
  if (editing) editing.field.cancel();
  const fromEditor = !treeBox.contains(document.activeElement) && !document.activeElement?.closest?.(".menu");
  if (!state.leftOpen || state.pane !== "files") setPane("files");
  reveal(path);
  const field = renameField(path, {
    onEnd: (to) => {
      if (!editing || editing.field !== field) return;
      editing = null;
      render();
      const now = to || path;
      // A note that is open in the editor (a new note, F2 from the editor) goes on to its text; a row named from the tree keeps the focus.
      if (fromEditor && now === state.active && state.files.get(now)?.kind === "file") { focusEditor(); return; }
      const row = [...treeBox.querySelectorAll("[data-path]")].find((n) => n.dataset.path === now);
      if (row) row.focus();
    },
  });
  editing = { path, field };
  render();
  field.focus();
  // A new note opens in a tab, which may take the focus a moment later.
  requestAnimationFrame(() => { if (editing && editing.field === field && document.activeElement !== field.input) field.focus(); });
  return true;
}

function render() {
  if (!treeBox) return;
  const editFocused = editing && document.activeElement === editing.field.input;
  let editShown = false;
  const focused = document.activeElement && treeBox.contains(document.activeElement) ? document.activeElement.dataset.path : null;
  const rows = [];
  (function walk(nodes, depth) {
    for (const node of nodes) {
      const indent = 8 + depth * 14;
      if (node.kind === "folder") {
        const open = state.expanded.has(node.path);
        if (editing && editing.path === node.path) {
          rows.push(editRow(node, indent, el("span", { style: "display:flex", html: fileIcon(node, 14, open) })));
          editShown = true;
          if (open && node.children) walk(node.children, depth + 1);
          continue;
        }
        rows.push(el("button.tnode.folder", {
          role: "treeitem", "aria-expanded": String(open), "data-path": node.path, style: `padding-left:${indent}px`,
          draggable: "true",
          onclick: () => toggleFolder(node.path),
          oncontextmenu: (e) => openFolderMenu(e, node),
          onkeydown: (e) => rowKey(e, node.path),
          ondragstart: (e) => dragStart(e, node.path),
          ondragend: dragEnd,
        },
          el("span", { style: "display:flex", html: icon("chevron", 12, "chev" + (open ? "" : " collapsed"), 2.2) }),
          el("span", { style: "display:flex", html: fileIcon(node, 14, open) }),
          el("span.label", {}, node.name)));
        if (open && node.children) walk(node.children, depth + 1);
      } else {
        if (editing && editing.path === node.path) {
          rows.push(editRow(node, indent + 18, el("span", { style: "display:flex", html: fileIcon(node, 14) })));
          editShown = true;
          continue;
        }
        const label = node.name.replace(/\.(md|base|canvas)$/i, "");
        rows.push(el("button.tnode" + (node.path === state.active ? ".active" : ""), {
          role: "treeitem", "data-path": node.path, title: node.path, style: `padding-left:${indent + 18}px`,
          draggable: "true",
          onclick: () => openFile(node.path),
          oncontextmenu: (e) => openFileMenu(e, node),
          onkeydown: (e) => rowKey(e, node.path),
          ondragstart: (e) => dragStart(e, node.path),
          ondragend: dragEnd,
        },
          el("span", { style: "display:flex", html: fileIcon(node, 14) }),
          el("span.label", {}, label)));
      }
    }
  })(state.tree, 0);
  if (!rows.length) rows.push(el("div.panel-empty", {}, "This vault has no files yet."));
  treeBox.replaceChildren(...rows);
  if (editing && !editShown) editing.field.cancel(); // its row is gone (deleted, or a folder above it closed)
  else if (editFocused) editing.field.focus(false);
  if (focused) {
    const again = [...treeBox.querySelectorAll("[data-path]")].find((n) => n.dataset.path === focused);
    if (again) again.focus();
  }
}

// ---- context menus and keys --------------------------------------------------------------------------

function editRow(node, indent, iconEl) {
  const { field } = editing;
  return el("div.tnode.renaming" + (node.path === state.active ? ".active" : ""), { "data-path": node.path, style: `padding-left:${indent}px` },
    iconEl, el("span.ren-wrap", {}, field.input, field.err));
}

function openFileMenu(e, node) {
  menuAt(e, [
    { label: "Open in new tab", run: () => openFile(node.path) },
    { sep: true },
    { label: "Rename", keys: "F2", run: () => renameEntry(node.path) },
    moveToItem(node.path),
    { label: "Reveal in File Explorer", run: () => revealEntry(node.path) },
    { sep: true },
    { label: "Delete", keys: "Del", danger: true, run: () => trashEntry(node.path) },
  ], { label: "File menu" });
}

function openFolderMenu(e, node) {
  menuAt(e, [
    { label: "New note", run: () => createNote(node.path) },
    { label: "New database", run: () => createBase(node.path) },
    { label: "New canvas", run: () => createCanvas(node.path) },
    { label: "New folder", run: () => createFolder(node.path) },
    { sep: true },
    { label: "Rename", keys: "F2", run: () => renameEntry(node.path) },
    moveToItem(node.path),
    { label: "Reveal in File Explorer", run: () => revealEntry(node.path) },
    { sep: true },
    { label: "Delete", keys: "Del", danger: true, run: () => trashEntry(node.path) },
  ], { label: "Folder menu" });
}

function rowKey(e, path) {
  if (e.key === "F2") { e.preventDefault(); renameEntry(path); }
  else if (e.key === "Delete") { e.preventDefault(); trashEntry(path); }
}

// ---- drag and drop -----------------------------------------------------------------------------------

function dragStart(e, path) {
  dragPath = path;
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", path);
  e.currentTarget.classList.add("dragging");
}

function dragEnd() {
  dragPath = null;
  clearDrop();
  for (const n of treeBox.querySelectorAll(".dragging")) n.classList.remove("dragging");
}

function clearDrop() {
  for (const n of document.querySelectorAll("#left .drop, #left .drop-bad")) n.classList.remove("drop", "drop-bad");
}

/** The folder a drop at this event would land in: the folder row under the pointer, the folder of a file row, or the root. */
function dropTarget(e) {
  const row = e.target.closest ? e.target.closest(".tnode") : null;
  if (!row) return { folder: "", node: treeBox };
  const node = state.files.get(row.dataset.path);
  if (node && node.kind === "folder") return { folder: node.path, node: row };
  const parent = dirName(row.dataset.path);
  return { folder: parent, node: parent ? treeBox.querySelector(`.tnode.folder[data-path="${CSS.escape(parent)}"]`) || treeBox : treeBox };
}

function initDrop() {
  const over = (e) => {
    if (dragPath === null) return;
    const { folder, node } = dropTarget(e);
    clearDrop();
    if (canMoveTo(dragPath, folder)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      node.classList.add("drop");
    } else {
      e.dataTransfer.dropEffect = "none";
      node.classList.add("drop-bad");
    }
  };
  treeBox.addEventListener("dragenter", over);
  treeBox.addEventListener("dragover", over);
  treeBox.addEventListener("dragleave", (e) => {
    if (!e.relatedTarget || !treeBox.contains(e.relatedTarget)) clearDrop();
  });
  treeBox.addEventListener("drop", async (e) => {
    if (dragPath === null) return;
    e.preventDefault();
    const path = dragPath;
    const { folder } = dropTarget(e);
    dragEnd();
    if (!canMoveTo(path, folder)) return;
    try {
      await doMove(path, folder);
    } catch (err) {
      toast("Could not move: " + err.message);
    }
  });
}
