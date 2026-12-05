// Tab bar and the open/close/activate operations (no duplicate tabs).
import { state, on, emit, fileTitle } from "./state.js";
import { el, toast, copyText, revealEntry } from "./dom.js";
import { icon, fileIcon } from "./icons.js";
import { isDirty } from "./editor.js";
import { menuAt } from "./menu.js";

let bar;
let openSwitcherHook = () => {};

export function setNewTabHandler(fn) {
  openSwitcherHook = fn;
}

export function initTabs() {
  bar = document.getElementById("tabs");
  // Vertical wheel scrolls the strip sideways.
  bar.addEventListener("wheel", (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) bar.scrollLeft += e.deltaY;
  }, { passive: true });
  on("tabs", render);
  on("active", render);
  on("dirty", render);
  on("tree", reconcile);
  render();
}

/** After every tree update: tabs whose file is gone close if clean, or stay marked "deleted" if they have edits. */
function reconcile() {
  const gone = state.tabs.filter((p) => !state.files.has(p));
  const keep = new Set(gone.filter((p) => isDirty(p)));
  for (const p of gone) if (!keep.has(p)) closeTab(p);
  const same = keep.size === state.deleted.size && [...keep].every((p) => state.deleted.has(p));
  state.deleted = keep;
  if (!same) render();
}

/** Re-keys tabs after a rename or move. mapPath(old) returns the new path. */
export function remapTabs(mapPath) {
  state.tabs = state.tabs.map(mapPath);
  if (state.active) state.active = mapPath(state.active);
  state.deleted = new Set([...state.deleted].map(mapPath));
}

/** Keeps only the tabs in `keep` (in their current order); `focus` becomes active if the active tab was closed. */
function closeAllExcept(keep, focus) {
  const wasActive = state.active;
  state.tabs = state.tabs.filter((p) => keep.includes(p));
  emit("tabs");
  if (!state.tabs.includes(wasActive)) {
    state.active = focus ?? state.tabs[0] ?? null;
    emit("active");
  }
}

/** Closes every tab but `path`. */
export function closeOthers(path) {
  closeAllExcept([path], path);
}

function openTabMenu(e, path) {
  const i = state.tabs.indexOf(path);
  menuAt(e, [
    { label: "Close", keys: "Ctrl+W", run: () => closeTab(path) },
    { label: "Close others", disabled: state.tabs.length < 2, run: () => closeAllExcept([path], path) },
    { label: "Close tabs to the right", disabled: i >= state.tabs.length - 1, run: () => closeAllExcept(state.tabs.slice(0, i + 1), path) },
    { sep: true },
    { label: "Copy path", run: async () => { if (await copyText(path)) toast("Copied " + path, "info"); } },
    { label: "Reveal in File Explorer", run: () => revealEntry(path) },
  ], { label: "Tab menu" });
}

/** Opens `path` in a tab: activates the existing tab if there is one. */
export function openFile(path) {
  const node = state.files.get(path);
  if (!node || node.kind !== "file") return false;
  if (!state.tabs.includes(path)) {
    state.tabs.push(path);
    emit("tabs");
  }
  activate(path);
  return true;
}

export function activate(path) {
  if (state.active === path) return;
  state.active = path;
  emit("active");
}

export function closeTab(path) {
  const i = state.tabs.indexOf(path);
  if (i < 0) return;
  state.tabs.splice(i, 1);
  if (state.active === path) {
    state.active = state.tabs[i] ?? state.tabs[i - 1] ?? null;
    emit("tabs");
    emit("active");
  } else {
    emit("tabs");
  }
}

function render() {
  if (!bar) return;
  bar.replaceChildren(
    ...state.tabs.map((path) => {
      const node = state.files.get(path) || { kind: "file", ext: "" };
      const active = path === state.active;
      const title = fileTitle(path);
      const dirty = isDirty(path);
      const gone = state.deleted.has(path);
      const tab = el("div.tab" + (active ? ".active" : "") + (dirty ? ".dirty" : "") + (gone ? ".deleted" : ""), { "data-path": path, title: gone ? path + " (deleted on disk)" : path, oncontextmenu: (e) => openTabMenu(e, path) },
        el("button.tab-main", { role: "tab", "aria-selected": String(active), onclick: () => activate(path) },
          el("span", { style: "display:flex", html: fileIcon(node, 13) }),
          el("span.tab-title", {}, title),
        ),
        dirty ? el("span.dirty-dot", { "aria-label": "Unsaved changes", title: "Unsaved changes" }) : null,
        el("button.ic.tab-close", { "aria-label": "Close " + title, onclick: (e) => { e.stopPropagation(); closeTab(path); }, html: icon("close", 10, "", 2) }),
      );
      // Middle click closes (mousedown is swallowed so the browser does not start autoscroll).
      tab.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });
      tab.addEventListener("auxclick", (e) => { if (e.button === 1) { e.preventDefault(); closeTab(path); } });
      return tab;
    }),
    el("button.ic.tab-new", { "aria-label": "New tab", title: "Open a note (Ctrl+O)", onclick: () => openSwitcherHook(), html: icon("plus", 14, "", 2) }),
  );
  const activeTab = bar.querySelector(".tab.active");
  if (activeTab) activeTab.scrollIntoView({ block: "nearest", inline: "nearest" });
}
