// Shared UI state plus a minimal topic based change notification.
// Topics: "settings", "recent", "vault", "tree", "tabs", "active", "layout", "expanded", "dirty", "history", "rtab", "console".

export const state = {
  version: "",
  settings: { theme: "dark", font_size: 16, open_last_vault: true, readable_line_length: true, show_line_numbers: false, live_preview: true, update_links_on_rename: true, code_timeout: 5, code_allow_write: true },
  recent: [],
  vault: null, // { path, name }
  tree: [], // [Node]
  files: new Map(), // rel path -> Node (files and folders), rebuilt from tree
  tabs: [], // rel paths
  active: null,
  deleted: new Set(), // open tab paths whose file is gone from the tree (kept because they have unsaved edits)
  expanded: new Set(), // rel folder paths
  leftW: 260,
  rightW: 280,
  leftOpen: true,
  rightOpen: true,
  rightTab: "outline", // right panel: "outline" | "console"
  pane: "files", // left panel: "files" | "search"
};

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
  emit("tree");
}

export function fileTitle(path) {
  const name = path.split("/").pop();
  return name.replace(/\.md$/i, "");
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
