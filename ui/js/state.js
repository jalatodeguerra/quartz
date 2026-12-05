// Shared UI state plus a minimal topic based change notification.
// Topics: "settings", "recent", "vault", "tree", "tabs", "active", "layout", "expanded".

export const state = {
  version: "",
  settings: { theme: "dark", font_size: 16, open_last_vault: true, readable_line_length: true, show_line_numbers: false },
  recent: [],
  vault: null, // { path, name }
  tree: [], // [Node]
  files: new Map(), // rel path -> Node (files and folders), rebuilt from tree
  tabs: [], // rel paths
  active: null,
  expanded: new Set(), // rel folder paths
  leftW: 260,
  rightW: 280,
  leftOpen: true,
  rightOpen: true,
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

/** Replaces the file tree and rebuilds the path index. Hook for the file watcher in later milestones. */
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
