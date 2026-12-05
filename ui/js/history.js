// Back and forward through the notes visited, like a browser: every note that becomes active is a visit
// (opened from the tree, a link, the switcher, or by clicking its tab), and going back returns to the
// note and to where the cursor was in it. Visiting something new after going back drops what was ahead.
// The history is per window and survives tab switches and closed tabs; a note that is gone from the vault
// is skipped; renamed and moved notes keep their place in it (remapHistory).
//
// Alt+Left / Alt+Right, the mouse's back and forward buttons and the title-bar buttons all end up in go().
import { state, on, emit } from "./state.js";
import { request } from "./backend.js";
import { shownPath, shownState, revealIn } from "./editor.js";
import { openFile } from "./tabs.js";

const MAX = 200;
let entries = []; // [{ path, pos }]
let at = -1;
let navigating = false;

export function initHistory() {
  on("active", onActive);
  on("vault", () => { entries = []; at = -1; emit("history"); });
}

/** Remembers where the cursor was in the note being left. Must run before the editor swaps notes. */
function savePosition() {
  const st = shownState();
  const path = shownPath();
  if (st && path && at >= 0 && entries[at] && entries[at].path === path) entries[at].pos = st.selection.main.head;
}

function onActive() {
  savePosition();
  const path = state.active;
  if (!path) return;
  if (/\.md$/i.test(path)) request("links.opened", { path }).catch(() => {});
  if (navigating) return;
  if (at >= 0 && entries[at] && entries[at].path === path) return;
  entries.length = at + 1; // what was ahead is gone
  entries.push({ path, pos: 0 });
  if (entries.length > MAX) entries.shift();
  at = entries.length - 1;
  emit("history");
}

/** The index to go to from `at` in a direction, skipping notes that no longer exist; -1 for none. */
function target(dir) {
  const here = at >= 0 && entries[at] ? entries[at].path : null;
  for (let i = at + dir; i >= 0 && i < entries.length; i += dir) {
    const p = entries[i].path;
    if (state.files.has(p) && p !== here) return i;
  }
  return -1;
}

export const canBack = () => target(-1) >= 0;
export const canForward = () => target(1) >= 0;

/** One step back (-1) or forward (+1). Returns false when there is nowhere to go. */
export function go(dir) {
  const i = target(dir);
  if (i < 0) return false;
  savePosition();
  at = i;
  const entry = entries[i];
  navigating = true;
  try {
    openFile(entry.path);
  } finally {
    navigating = false;
  }
  revealIn(entry.path, { pos: entry.pos });
  emit("history");
  return true;
}

export const goBack = () => go(-1);
export const goForward = () => go(1);

/** Re-keys the history after a rename or move: mapPath(old) returns the new path. */
export function remapHistory(mapPath) {
  for (const e of entries) e.path = mapPath(e.path);
  // Two neighbours that became one note are one visit.
  const out = [];
  let newAt = at;
  entries.forEach((e, i) => {
    if (out.length && out[out.length - 1].path === e.path) { if (i <= at) newAt--; } else out.push(e);
  });
  entries = out;
  at = Math.min(Math.max(newAt, -1), entries.length - 1);
  emit("history");
}

/** The paths in the history, oldest first, and the index of the current one (for tests). */
export function historyState() {
  return { paths: entries.map((e) => e.path), at };
}
