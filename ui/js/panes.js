// The editor area as one or two panes (split view). A pane is { tabs, active } in `state.panes`; this module owns
// the operations (split, close, focus, move a tab) and the layout (the pane boxes and the divider between them).
// What a pane shows is up to editor.js (the note or the picture) and tabs.js (its tab strip); both build on the
// `pane.dom` boxes made here: { el, head, body }.
//
//   state.panes   [{ tabs, active }, ...]  at most two
//   state.focus   index of the focused pane (new notes open there; the right panel follows it)
//   state.split   null | { dir: "right" (side by side) | "down" (stacked), ratio: share of the first pane }
import { state, emit, on } from "./state.js";
import { el } from "./dom.js";

export const MAX_PANES = 2;
export const MIN_RATIO = 0.15;
const MIN_PX = { right: 220, down: 120 }; // the smallest a pane may get by dragging
const KEY_STEP = 0.02;

let root = null;
let divider = null;

export function initPanes() {
  root = document.getElementById("panes");
  divider = el("div.pane-divider", { role: "separator", tabindex: "0", "aria-label": "Resize panes, use arrow keys, double click to reset", title: "Drag to resize, double click to reset" });
  divider.addEventListener("pointerdown", startDrag);
  divider.addEventListener("dblclick", () => setRatio(0.5));
  divider.addEventListener("keydown", (e) => {
    const horizontal = state.split && state.split.dir === "right";
    const less = e.key === (horizontal ? "ArrowLeft" : "ArrowUp");
    const more = e.key === (horizontal ? "ArrowRight" : "ArrowDown");
    if (!less && !more) { if (e.key === "Home" || e.key === "Enter") { e.preventDefault(); setRatio(0.5); } return; }
    e.preventDefault();
    setRatio(state.split.ratio + (more ? KEY_STEP : -KEY_STEP));
  });
  on("panes", layout);
  on("focus", markFocus);
  layout();
}

function makeDom(pane, index) {
  const dom = { el: null, head: el("div.pane-head"), body: el("div.pane-body") };
  dom.el = el("div.pane", { "data-pane": String(index) }, dom.head, dom.body);
  // A click or the focus landing inside a pane makes it the focused one.
  dom.el.addEventListener("pointerdown", () => focusPane(state.panes.indexOf(pane)), true);
  dom.el.addEventListener("focusin", () => focusPane(state.panes.indexOf(pane)));
  return dom;
}

/** Builds / removes / orders the pane boxes after the panes changed. */
function layout() {
  if (!root) return;
  state.panes.forEach((p, i) => {
    if (!p.dom) p.dom = makeDom(p, i);
    p.dom.el.dataset.pane = String(i);
  });
  const want = [];
  state.panes.forEach((p, i) => { if (i) want.push(divider); want.push(p.dom.el); });
  for (const child of [...root.children]) if (!want.includes(child)) child.remove();
  want.forEach((node, i) => { if (root.children[i] !== node) root.insertBefore(node, root.children[i] || null); });
  const split = state.split;
  root.classList.toggle("split", !!split);
  root.classList.toggle("split-right", !!split && split.dir === "right");
  root.classList.toggle("split-down", !!split && split.dir === "down");
  applyRatio();
  markFocus();
}

function applyRatio() {
  if (!root) return;
  const r = state.split ? state.split.ratio : 1;
  state.panes.forEach((p, i) => { p.dom.el.style.flex = state.split ? `${i ? 1 - r : r} 1 0` : "1 1 0"; });
  if (divider) {
    divider.setAttribute("aria-orientation", state.split && state.split.dir === "down" ? "horizontal" : "vertical");
    divider.setAttribute("aria-valuenow", String(Math.round(r * 100)));
  }
}

function markFocus() {
  state.panes.forEach((p, i) => { if (p.dom) p.dom.el.classList.toggle("focused", !!state.split && i === state.focus); });
}

// ---- the divider -----------------------------------------------------------------------------------

function clampRatio(r) {
  if (!state.split) return 1;
  const box = root.getBoundingClientRect();
  const total = state.split.dir === "right" ? box.width : box.height;
  const min = Math.max(MIN_RATIO, total > 0 ? MIN_PX[state.split.dir] / total : 0);
  return Math.min(Math.max(r, min), Math.max(min, 1 - min));
}

export function setRatio(r) {
  if (!state.split) return;
  state.split.ratio = clampRatio(r);
  applyRatio();
  emit("layout");
}

function startDrag(e) {
  if (!state.split || e.button !== 0) return;
  e.preventDefault();
  divider.setPointerCapture(e.pointerId);
  document.body.classList.add(state.split.dir === "right" ? "resizing" : "resizing-v");
  root.classList.add("dragging");
  const move = (ev) => {
    if (!state.split) return;
    const box = root.getBoundingClientRect();
    const r = state.split.dir === "right" ? (ev.clientX - box.left) / box.width : (ev.clientY - box.top) / box.height;
    setRatio(r);
  };
  const end = () => {
    divider.removeEventListener("pointermove", move);
    divider.removeEventListener("pointerup", end);
    divider.removeEventListener("pointercancel", end);
    document.body.classList.remove("resizing", "resizing-v");
    root.classList.remove("dragging");
  };
  divider.addEventListener("pointermove", move);
  divider.addEventListener("pointerup", end);
  divider.addEventListener("pointercancel", end);
}

// ---- operations --------------------------------------------------------------------------------------

/** The pane that is not `i` (null when there is only one). */
export function otherIndex(i = state.focus) {
  return state.split ? 1 - i : -1;
}

export function focusPane(i) {
  if (i < 0 || i >= state.panes.length || i === state.focus) return;
  state.focus = i;
  emit("focus");
  emit("active");
}

/**
 * Splits the editor area: `dir` is "right" (side by side) or "down" (stacked). The new pane opens `path` (default: the
 * focused pane's note) and takes the focus. When already split, the layout turns to `dir` and the note opens in the
 * other pane.
 */
export function splitPane(dir, path = state.active) {
  if (dir !== "right" && dir !== "down") return false;
  if (state.split) {
    state.split.dir = dir;
    emit("panes");
    emit("layout");
    if (path) openInPane(otherIndex(), path);
    return true;
  }
  const pane = { tabs: path ? [path] : [], active: path || null };
  state.panes = [...state.panes, pane];
  state.split = { dir, ratio: 0.5 };
  state.focus = 1;
  emit("panes");
  emit("tabs");
  emit("focus");
  emit("active");
  emit("layout");
  return true;
}

/** Opens `path` in pane `i` (no duplicate tab there), activates it and focuses that pane. */
export function openInPane(i, path) {
  const pane = state.panes[i];
  if (!pane) return false;
  if (!pane.tabs.includes(path)) { pane.tabs.push(path); emit("tabs"); }
  pane.active = path;
  state.focus = i;
  emit("focus");
  emit("active");
  return true;
}

/** Closes pane `i` and its tabs (unsaved notes are saved by the editor); the other pane takes all the room. */
export function closePane(i = state.focus) {
  if (!state.split || !state.panes[i]) return false;
  const keep = state.panes[1 - i];
  state.panes = [keep];
  state.split = null;
  state.focus = 0;
  emit("panes");
  emit("tabs");
  emit("focus");
  emit("active");
  emit("layout");
  return true;
}

/** Moves a tab to the other pane (making the split first when there is none). The pane left empty closes. */
export function moveTabToOther(path, from = state.focus) {
  const src = state.panes[from];
  if (!src || !src.tabs.includes(path)) return false;
  if (!state.split) {
    if (src.tabs.length < 2) return false; // nothing would be left behind: the note is already alone
    const i = src.tabs.indexOf(path);
    src.tabs.splice(i, 1);
    if (src.active === path) src.active = src.tabs[i] ?? src.tabs[i - 1] ?? null;
    state.panes = [src, { tabs: [path], active: path }];
    state.split = { dir: "right", ratio: 0.5 };
    state.focus = 1;
    emit("panes");
    emit("tabs");
    emit("focus");
    emit("active");
    emit("layout");
    return true;
  }
  const to = 1 - from;
  const dst = state.panes[to];
  if (!dst.tabs.includes(path)) dst.tabs.push(path);
  dst.active = path;
  const i = src.tabs.indexOf(path);
  src.tabs.splice(i, 1);
  if (src.active === path) src.active = src.tabs[i] ?? src.tabs[i - 1] ?? null;
  state.focus = to;
  if (!src.tabs.length) return closePane(from);
  emit("tabs");
  emit("focus");
  emit("active");
  return true;
}

/** Moves the focus to the other pane. */
export function focusOtherPane() {
  if (state.split) focusPane(1 - state.focus);
}

/** What the workspace file keeps of the layout (see workspace.js). */
export function layoutSnapshot() {
  if (!state.split) return {};
  const [a, b] = state.panes;
  return { split: state.split.dir, split_ratio: state.split.ratio, split_focus: state.focus, tabs: [...a.tabs], active: a.active, tabs2: [...b.tabs], active2: b.active };
}
