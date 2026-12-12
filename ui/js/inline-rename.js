// Renaming in place, without a dialog: a text field that takes the place of a name (a row of the file tree, a tab's title, the title
// of a canvas card). The whole name is in it with the part before the extension selected, like a file manager. Enter (or leaving
// the field) renames, Esc gives up. A refused name (taken, not allowed) shows its reason under the field, which stays open.
//
// The field is made once per rename and may be moved around the DOM while it is open (the tree re-renders): the owner re-inserts
// the same element and calls `focus()` again. Losing the focus in the first moments (a note opening takes it) gives it back.
import { el } from "./dom.js";
import { state, baseName } from "./state.js";
import { doRename } from "./fileops.js";

const GRACE_MS = 400;

/**
 * A field to rename `path`. `onEnd(newPath | null)` runs once, when the rename is done (the new path) or given up (null).
 * Returns { input, err, focus, cancel }.
 */
export function renameField(path, { onEnd = () => {} } = {}) {
  const folder = state.files.get(path)?.kind === "folder";
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  const selectEnd = !folder && dot > 0 ? dot : name.length;
  const started = Date.now();
  const input = el("input.inline-rename", {
    id: "ren-input", value: name, autocomplete: "off", spellcheck: "false",
    "aria-label": folder ? "Rename folder" : "Rename note",
  });
  const err = el("div.ren-err", { role: "alert", hidden: true });
  let done = false;
  let busy = false;

  function finish(to) {
    if (done) return;
    done = true;
    onEnd(to);
  }

  async function commit() {
    if (done || busy) return;
    const value = input.value.trim();
    if (!value) { showError("The name can't be empty."); return; }
    if (value === name) { finish(null); return; }
    busy = true;
    try {
      const to = await doRename(path, value);
      finish(to);
    } catch (e) {
      showError(e.message);
    } finally {
      busy = false;
    }
  }

  function showError(text) {
    err.textContent = text;
    err.hidden = false;
    if (input.isConnected) input.focus();
  }

  input.addEventListener("keydown", (e) => {
    e.stopPropagation(); // the tree, the canvas and the editor must not see the keys typed here
    if (e.key === "Enter") { e.preventDefault(); commit(); }
    else if (e.key === "Escape") { e.preventDefault(); finish(null); }
  });
  input.addEventListener("input", () => { err.hidden = true; });
  for (const type of ["click", "dblclick", "mousedown", "pointerdown", "contextmenu"]) input.addEventListener(type, (e) => e.stopPropagation());
  input.addEventListener("blur", () => {
    setTimeout(() => {
      if (done || busy || document.activeElement === input) return;
      if (!input.isConnected) return; // moved by its owner, which focuses it again
      if (Date.now() - started < GRACE_MS) { input.focus(); return; }
      if (!err.hidden) finish(null); // leaving a refused name gives up
      else commit();
    }, 0);
  });

  return {
    input,
    err,
    focus(select = true) {
      if (!input.isConnected || done) return;
      input.focus({ preventScroll: false });
      if (select) input.setSelectionRange(0, selectEnd);
    },
    cancel: () => finish(null),
    get done() { return done; },
  };
}
