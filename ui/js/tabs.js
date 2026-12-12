// Tab bar and the open/close/activate operations (no duplicate tabs).
import { state, on, emit, fileTitle, openPaths, isVirtual } from "./state.js";
import { splitPane, closePane, moveTabToOther, focusPane, openInPane } from "./panes.js";
import { el, toast, copyText, revealEntry } from "./dom.js";
import { icon, fileIcon } from "./icons.js";
import { isDirty } from "./editor.js";
import { menuAt, openMenu } from "./menu.js";
import { moveToItem } from "./fileops.js";
import { renameField } from "./inline-rename.js";

let tabEditing = null; // the tab whose title is being renamed in place: { path, pi, field }
let slot; // the title bar's room for the tab strip (used while there is one pane)
let openSwitcherHook = () => {};

export function setNewTabHandler(fn) {
  openSwitcherHook = fn;
}

export function initTabs() {
  slot = document.getElementById("tabs-slot");
  on("panes", render);
  on("tabs", render);
  on("active", render);
  on("focus", render);
  on("dirty", render);
  on("tree", reconcile);
  render();
}

/** The strip of a pane: made once, then moved between the title bar (one pane) and the pane's own head (split). */
function stripOf(pane) {
  if (!pane.strip) {
    const bar = el("div.tabs", { role: "tablist", "aria-label": "Open notes" });
    // Vertical wheel scrolls the strip sideways.
    bar.addEventListener("wheel", (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) bar.scrollLeft += e.deltaY;
    }, { passive: true });
    pane.strip = bar;
  }
  return pane.strip;
}

/** After every tree update: tabs whose file is gone close if clean, or stay marked "deleted" if they have edits. */
function reconcile() {
  const gone = [...openPaths()].filter((p) => !state.files.has(p));
  const keep = new Set(gone.filter((p) => isDirty(p)));
  for (const p of gone) if (!keep.has(p)) closeEverywhere(p);
  const same = keep.size === state.deleted.size && [...keep].every((p) => state.deleted.has(p));
  state.deleted = keep;
  if (!same) render();
}

/** Re-keys tabs after a rename or move. mapPath(old) returns the new path. */
export function remapTabs(mapPath) {
  for (const pane of state.panes) {
    pane.tabs = pane.tabs.map(mapPath).filter((p, i, a) => a.indexOf(p) === i);
    if (pane.active) pane.active = mapPath(pane.active);
  }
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

function openTabMenu(e, path, pi) {
  const pane = state.panes[pi];
  const i = pane.tabs.indexOf(path);
  focusPane(pi);
  menuAt(e, [
    { label: "Close", keys: "Ctrl+W", run: () => closeTab(path, pi) },
    { label: "Close others", disabled: pane.tabs.length < 2, run: () => closeAllExcept([path], path) },
    { label: "Close tabs to the right", disabled: i >= pane.tabs.length - 1, run: () => closeAllExcept(pane.tabs.slice(0, i + 1), path) },
    { sep: true },
    { label: "Split right", keys: "Ctrl+\\", run: () => splitPane("right", path) },
    { label: "Split down", run: () => splitPane("down", path) },
    { label: "Move to other pane", disabled: !state.split && pane.tabs.length < 2, run: () => moveTabToOther(path, pi) },
    { label: "Close pane", disabled: !state.split, run: () => closePane(pi) },
    { sep: true },
    { label: "Rename", disabled: isVirtual(path) || !state.files.has(path), run: () => renameInTab(path, pi) },
    { ...moveToItem(path), disabled: isVirtual(path) || !state.files.has(path) },
    { label: "Copy path", disabled: isVirtual(path), run: async () => { if (await copyText(path)) toast("Copied " + path, "info"); } },
    { label: "Reveal in File Explorer", disabled: isVirtual(path), run: () => revealEntry(path) },
  ], { label: "Tab menu" });
}

function openSplitMenu(e, pi) {
  const r = e.currentTarget.getBoundingClientRect();
  openMenu(r.right - 4, r.bottom + 2, [
    { label: "Split right", keys: "Ctrl+\\", run: () => splitPane("right", state.panes[pi].active) },
    { label: "Split down", run: () => splitPane("down", state.panes[pi].active) },
    { label: "Close pane", disabled: !state.split, run: () => closePane(pi) },
  ], { label: "Split menu" });
}

/** Opens `path` in a tab of the focused pane (or pane `pi`): activates the existing tab if there is one. */
export function openFile(path, pi = state.focus) {
  const node = state.files.get(path);
  if (!node || node.kind !== "file") return false;
  openInPane(pi, path);
  return true;
}

export function activate(path, pi = state.focus) {
  const pane = state.panes[pi];
  if (!pane) return;
  if (pi !== state.focus) { pane.active = path; focusPane(pi); return; }
  if (pane.active === path) return;
  pane.active = path;
  emit("active");
}

export function closeTab(path, pi = state.focus) {
  const pane = state.panes[pi];
  if (!pane) return;
  const i = pane.tabs.indexOf(path);
  if (i < 0) return;
  pane.tabs.splice(i, 1);
  // The last tab of a pane closes the pane when there are two.
  if (!pane.tabs.length && state.split) { if (pane.active === path) pane.active = null; closePane(pi); return; }
  if (pane.active === path) {
    pane.active = pane.tabs[i] ?? pane.tabs[i - 1] ?? null;
    emit("tabs");
    emit("active");
  } else {
    emit("tabs");
  }
}

/** Closes the note's tab in every pane. */
function closeEverywhere(path) {
  for (let i = state.panes.length - 1; i >= 0; i--) if (state.panes[i]?.tabs.includes(path)) closeTab(path, i);
}

/** Renames the note of a tab in its title (double-click on the tab). */
export function renameInTab(path, pi = state.focus) {
  if (!state.files.has(path) || isVirtual(path)) return false;
  if (tabEditing) tabEditing.field.cancel();
  const field = renameField(path, { onEnd: () => { if (tabEditing && tabEditing.field === field) { tabEditing = null; render(); } } });
  tabEditing = { path, pi, field };
  render();
  field.focus();
  return true;
}

function makeTab(path, pi, { active, dirty, gone }) {
  const node = state.files.get(path) || { kind: "file", ext: "" };
  const title = fileTitle(path);
  const renaming = !!tabEditing && tabEditing.path === path && tabEditing.pi === pi;
  const tab = el("div.tab" + (active ? ".active" : "") + (dirty ? ".dirty" : "") + (gone ? ".deleted" : ""), { "data-path": path, title: gone ? path + " (deleted on disk)" : path, oncontextmenu: (e) => openTabMenu(e, path, pi) },
    el((renaming ? "div" : "button") + ".tab-main", { role: "tab", "aria-selected": String(active), onclick: () => activate(path, pi), ondblclick: () => { if (!gone) renameInTab(path, pi); } },
      el("span", { style: "display:flex", html: fileIcon(node, 13) }),
      renaming
        ? el("span.ren-wrap.tab-ren", {}, tabEditing.field.input, tabEditing.field.err)
        : el("span.tab-title", {}, title),
    ),
    dirty ? el("span.dirty-dot", { "aria-label": "Unsaved changes", title: "Unsaved changes" }) : null,
    el("button.ic.tab-close", { "aria-label": "Close " + title, onclick: (e) => { e.stopPropagation(); closeTab(path, pi); }, html: icon("close", 10, "", 2) }),
  );
  // Middle click closes (mousedown is swallowed so the browser does not start autoscroll).
  tab.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });
  tab.addEventListener("auxclick", (e) => { if (e.button === 1) { e.preventDefault(); closeTab(path, pi); } });
  return tab;
}

function render() {
  if (!slot) return;
  state.panes.forEach((pane, pi) => {
    const bar = stripOf(pane);
    bar.id = pi === 0 ? "tabs" : "";
    bar.classList.toggle("focused", pi === state.focus);
    const host = state.split ? pane.dom.head : slot;
    if (bar.parentNode !== host) host.replaceChildren(bar);
    // Tabs that did not change keep their element: a click on a tab of the other pane first moves the focus (which
    // renders again) and the click must still land on the same element.
    const cache = bar._cache || (bar._cache = new Map());
    const used = new Map();
    const tabs = pane.tabs.map((path) => {
      const active = path === pane.active;
      const dirty = isDirty(path);
      const gone = state.deleted.has(path);
      const renaming = !!tabEditing && tabEditing.path === path && tabEditing.pi === pi;
      const key = [pi, path, active, dirty, gone, state.files.get(path)?.ext ?? "", renaming].join("|");
      let tab = cache.get(key);
      if (!tab) tab = makeTab(path, pi, { active, dirty, gone });
      used.set(key, tab);
      return tab;
    });
    bar._cache = used;
    if (!bar._new) {
      bar._new = el("button.ic.tab-new", { "aria-label": "New tab", title: "Open a note (Ctrl+O)", html: icon("plus", 14, "", 2) });
      bar._split = el("button.ic.tab-split", { "aria-label": "Split the editor", title: "Split right, split down or close the pane", "aria-haspopup": "menu" });
    }
    bar._new.onclick = () => { focusPane(pi); openSwitcherHook(); };
    bar._split.onclick = (e) => openSplitMenu(e, pi);
    const dir = state.split ? state.split.dir : "right";
    if (bar._split.dataset.dir !== dir) { bar._split.dataset.dir = dir; bar._split.innerHTML = icon("split-" + dir, 14, "", 1.8); }
    const want = [...tabs, bar._new, bar._split];
    // Only touch the DOM when the strip changed (re-attaching the element under the pointer would drop its click).
    if (want.length !== bar.children.length || want.some((n, i) => bar.children[i] !== n)) bar.replaceChildren(...want);
    const activeTab = bar.querySelector(".tab.active");
    if (activeTab) activeTab.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
  slot.classList.toggle("empty", !!state.split);
}
