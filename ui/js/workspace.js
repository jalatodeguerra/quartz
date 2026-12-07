// Workspace persistence: restore on vault open, debounced save on change.
import { state, on, resetPanes, loadGraphSettings } from "./state.js";
import { layoutSnapshot, MIN_RATIO } from "./panes.js";
import { request } from "./backend.js";
import { toast } from "./dom.js";

const SAVE_DELAY_MS = 500;
let timer = null;
let enabled = false;

export function snapshot() {
  return {
    tabs: [...state.panes[0].tabs],
    active: state.panes[0].active,
    split: null, // set by layoutSnapshot when the editor is split: { split, split_ratio, split_focus, tabs2, active2 }
    left_width: state.leftW,
    right_width: state.rightW,
    left_open: state.leftOpen,
    right_open: state.rightOpen,
    expanded: [...state.expanded],
    graph: { ...state.graph },
    ...layoutSnapshot(),
  };
}

/** Applies a saved workspace (or defaults). Missing files are dropped silently. */
export function restore(ws) {
  const files = state.files;
  resetPanes();
  state.expanded = new Set();
  loadGraphSettings(ws && ws.graph);
  if (ws) {
    const pane = (tabs, active) => {
      const list = (tabs || []).filter((p, i, a) => files.get(p)?.kind === "file" && a.indexOf(p) === i);
      return { tabs: list, active: list.includes(active) ? active : (list[0] ?? null) };
    };
    // Old workspace files have no split: just the first pane's tabs. A split with an empty pane is no split.
    const first = pane(ws.tabs, ws.active);
    const second = ws.split === "right" || ws.split === "down" ? pane(ws.tabs2, ws.active2) : null;
    if (second && second.tabs.length && first.tabs.length) {
      state.panes = [first, second];
      const ratio = Number.isFinite(ws.split_ratio) ? ws.split_ratio : 0.5;
      state.split = { dir: ws.split, ratio: Math.min(Math.max(ratio, MIN_RATIO), 1 - MIN_RATIO) };
      state.focus = ws.split_focus === 1 ? 1 : 0;
    } else {
      state.panes = [second && second.tabs.length && !first.tabs.length ? second : first];
    }
    state.expanded = new Set((ws.expanded || []).filter((p) => files.get(p)?.kind === "folder"));
    if (Number.isFinite(ws.left_width)) state.leftW = ws.left_width;
    if (Number.isFinite(ws.right_width)) state.rightW = ws.right_width;
    if (typeof ws.left_open === "boolean") state.leftOpen = ws.left_open;
    if (typeof ws.right_open === "boolean") state.rightOpen = ws.right_open;
  }
}

export function initWorkspace() {
  for (const topic of ["tabs", "active", "panes", "focus", "layout", "expanded", "graph"]) on(topic, schedule);
  window.addEventListener("beforeunload", () => flush());
}

/** Saving is off while a vault is being restored or when none is open. */
export function setEnabled(value) {
  enabled = value;
  if (!value && timer) { clearTimeout(timer); timer = null; }
}

function schedule() {
  if (!enabled) return;
  clearTimeout(timer);
  timer = setTimeout(flush, SAVE_DELAY_MS);
}

export async function flush() {
  if (!enabled) return;
  if (timer) { clearTimeout(timer); timer = null; }
  try {
    await request("workspace.save", snapshot());
  } catch (e) {
    toast("Could not save workspace: " + e.message);
  }
}
