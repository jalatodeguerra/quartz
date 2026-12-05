// Left panel: file tree (folders expand/collapse) and the search placeholder.
import { state, on, emit } from "./state.js";
import { el } from "./dom.js";
import { icon, fileIcon } from "./icons.js";
import { openFile } from "./tabs.js";
import { toggleLeft } from "./panels.js";

let treeBox, titleEl, filesPane, searchPane, vaultName;
let leaveVaultHook = () => {};

export function setLeaveVaultHandler(fn) {
  leaveVaultHook = fn;
}

export function initTree() {
  const left = document.getElementById("left");
  titleEl = el("span.section-title", {}, "Files");
  treeBox = el("div.tree", { role: "tree", "aria-label": "Files" });
  filesPane = el("div.panel-body", {}, treeBox);
  searchPane = el("div.panel-body", { hidden: true }, el("div.panel-empty", {}, "Search across all notes arrives in a later milestone."));
  vaultName = el("span.name");
  left.replaceChildren(
    el("div.panel-head", {}, titleEl,
      el("button.ic.ic-28", { "aria-label": "Collapse left panel", title: "Collapse left panel", onclick: () => toggleLeft(false), html: icon("panel-left-close") })),
    filesPane,
    searchPane,
    el("div.panel-foot", {},
      el("button.row.vault-btn", { title: "Switch vault", "aria-label": "Switch vault", onclick: () => leaveVaultHook() },
        el("span", { style: "display:flex", html: icon("vault", 15) }), vaultName, el("span", { style: "display:flex", html: icon("switch", 12, "", 2) }))),
  );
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
  searchPane.hidden = files;
  titleEl.textContent = files ? "Files" : "Search";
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

function render() {
  if (!treeBox) return;
  const focused = document.activeElement && treeBox.contains(document.activeElement) ? document.activeElement.dataset.path : null;
  const rows = [];
  (function walk(nodes, depth) {
    for (const node of nodes) {
      const indent = 8 + depth * 14;
      if (node.kind === "folder") {
        const open = state.expanded.has(node.path);
        rows.push(el("button.tnode.folder", {
          role: "treeitem", "aria-expanded": String(open), "data-path": node.path, style: `padding-left:${indent}px`,
          onclick: () => toggleFolder(node.path),
        },
          el("span", { style: "display:flex", html: icon("chevron", 12, "chev" + (open ? "" : " collapsed"), 2.2) }),
          el("span", { style: "display:flex", html: fileIcon(node, 14, open) }),
          el("span.label", {}, node.name)));
        if (open && node.children) walk(node.children, depth + 1);
      } else {
        const label = node.name.replace(/\.md$/i, "");
        rows.push(el("button.tnode" + (node.path === state.active ? ".active" : ""), {
          role: "treeitem", "data-path": node.path, title: node.path, style: `padding-left:${indent + 18}px`,
          onclick: () => openFile(node.path),
        },
          el("span", { style: "display:flex", html: fileIcon(node, 14) }),
          el("span.label", {}, label)));
      }
    }
  })(state.tree, 0);
  if (!rows.length) rows.push(el("div.panel-empty", {}, "This vault has no files yet."));
  treeBox.replaceChildren(...rows);
  if (focused) {
    const again = [...treeBox.querySelectorAll("[data-path]")].find((n) => n.dataset.path === focused);
    if (again) again.focus();
  }
}
