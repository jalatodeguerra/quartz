// Workspace persistence: restore on vault open, debounced save on change.
import { state, on } from "./state.js";
import { request } from "./backend.js";
import { toast } from "./dom.js";

const SAVE_DELAY_MS = 500;
let timer = null;
let enabled = false;

export function snapshot() {
  return {
    tabs: [...state.tabs],
    active: state.active,
    left_width: state.leftW,
    right_width: state.rightW,
    left_open: state.leftOpen,
    right_open: state.rightOpen,
    expanded: [...state.expanded],
  };
}

/** Applies a saved workspace (or defaults). Missing files are dropped silently. */
export function restore(ws) {
  const files = state.files;
  state.tabs = [];
  state.expanded = new Set();
  state.active = null;
  if (ws) {
    state.tabs = (ws.tabs || []).filter((p, i, a) => files.get(p)?.kind === "file" && a.indexOf(p) === i);
    state.active = state.tabs.includes(ws.active) ? ws.active : (state.tabs[0] ?? null);
    state.expanded = new Set((ws.expanded || []).filter((p) => files.get(p)?.kind === "folder"));
    if (Number.isFinite(ws.left_width)) state.leftW = ws.left_width;
    if (Number.isFinite(ws.right_width)) state.rightW = ws.right_width;
    if (typeof ws.left_open === "boolean") state.leftOpen = ws.left_open;
    if (typeof ws.right_open === "boolean") state.rightOpen = ws.right_open;
  }
}

export function initWorkspace() {
  for (const topic of ["tabs", "active", "layout", "expanded"]) on(topic, schedule);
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
