// Shared UI state plus a minimal topic based change notification.
// Topics: "scripts", "scriptstatus", "settings", "recent", "vault", "tree", "tabs", "active", "panes", "focus", "layout", "expanded", "dirty", "history", "rtab", "console".

export const state = {
  version: "",
  settings: { theme: "dark", font_size: 16, open_last_vault: true, readable_line_length: true, show_line_numbers: false, live_preview: true, backlinks_in_note: true, update_links_on_rename: true, code_timeout: 5, code_allow_write: true },
  recent: [],
  vault: null, // { path, name }
  tree: [], // [Node]
  files: new Map(), // rel path -> Node (files and folders), rebuilt from tree
  // The editor area: one pane, or two when split (see panes.js). `state.tabs` and `state.active` always mean the
  // focused pane's (accessors below), so what works on "the current note" follows the focus.
  panes: [{ tabs: [], active: null }], // each: { tabs: [rel paths], active }
  focus: 0, // index of the focused pane
  split: null, // null (one pane) or { dir: "right" | "down", ratio } for two panes
  deleted: new Set(), // open tab paths whose file is gone from the tree (kept because they have unsaved edits)
  expanded: new Set(), // rel folder paths
  leftW: 260,
  rightW: 280,
  leftOpen: true,
  rightOpen: true,
  rightTab: "outline", // right panel: "outline" | "console"
  pane: "files", // left panel: "files" | "search" | "scripts"
  scripts: [], // the vault's scripts (scripts.js): { id, file, name, palette, hotkey, hooks, every, enabled, ... }
  scriptLog: [], // what the runs of scripts printed, oldest first
  scriptStatus: new Map(), // script id -> the text it put in the status bar (app.status)
  scriptConflicts: new Map(), // script id -> why its hotkey is not bound
};

Object.defineProperties(state, {
  tabs: { enumerable: true, get: () => state.panes[state.focus].tabs, set: (v) => { state.panes[state.focus].tabs = v; } },
  active: { enumerable: true, get: () => state.panes[state.focus].active, set: (v) => { state.panes[state.focus].active = v; } },
});

/** Back to a single empty pane (a vault was closed or is being restored). */
export function resetPanes() {
  state.panes = [{ tabs: [], active: null }];
  state.focus = 0;
  state.split = null;
}

/** Every path open in some pane. */
export function openPaths() {
  return new Set(state.panes.flatMap((p) => p.tabs));
}

const subs = new Map();

export function on(topic, fn) {
  if (!subs.has(topic)) subs.set(topic, new Set());
  subs.get(topic).add(fn);
  return () => subs.get(topic).delete(fn);
}

export function emit(topic) {
  for (const fn of [...(subs.get(topic) || [])]) fn();
}

/** Replaces the file tree and rebuilds the path index. Called for every tree the backend sends. */
export function setTree(tree) {
  state.tree = tree;
  state.files = new Map();
  (function walk(nodes) {
    for (const n of nodes) {
      state.files.set(n.path, n);
      if (n.children) walk(n.children);
    }
  })(tree);
  addScriptFiles();
  emit("tree");
}

/** The script files are hidden from the tree but open in tabs like notes, so they are known by path too. */
export function addScriptFiles() {
  for (const s of state.scripts) state.files.set(s.file, { name: s.id + ".colibri", path: s.file, kind: "file", ext: "colibri", script: true });
}

/** What scripts put in the status bar (`app.status`), joined. */
export function scriptStatusText() {
  return [...state.scriptStatus.values()].filter((t) => t).join("  ·  ");
}

export function fileTitle(path) {
  const name = path.split("/").pop();
  return name.replace(/\.(md|base|canvas)$/i, "");
}

export function dirName(path) {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

export function baseName(path) {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Every folder node in the tree, depth first, with its depth. */
export function folderList() {
  const out = [];
  (function walk(nodes, depth) {
    for (const n of nodes) if (n.kind === "folder") { out.push({ node: n, depth }); walk(n.children || [], depth + 1); }
  })(state.tree, 0);
  return out;
}
