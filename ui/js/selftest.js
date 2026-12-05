// UI side of the self-test flow (colibri run . -- --selftest): drives the real UI through its normal code
// paths, then reports with selftest.done {ok, detail}. Any exception means ok: false.
import { request } from "./backend.js";
import { state, setTree } from "./state.js";
import { waitFor } from "./dom.js";
import { currentText, insertText, isDirty, shownPath } from "./editor.js";
import { openFile } from "./tabs.js";
import { doRename, doMove, doTrash } from "./fileops.js";

const $ = (sel) => document.querySelector(sel);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

export async function runSelftest({ note }) {
  let result;
  try {
    // 1. App shell is up and the tree lists the note.
    await waitFor(() => !$("#shell").hidden, "the app shell");
    const row = await waitFor(() => $(`#left .tnode[data-path="${note}"]`) || (revealFolders(note), null), "the tree entry for " + note);

    // 2. Open it through the tree, then again: still one tab.
    row.click();
    await waitFor(() => $(`.tab[data-path="${note}"]`), "the tab for " + note);
    $(`#left .tnode[data-path="${note}"]`).click();
    await sleep(100);
    assert(document.querySelectorAll(".tab").length === 1, `expected exactly one tab, found ${document.querySelectorAll(".tab").length}`);

    // 3. CodeMirror shows the text.
    await waitFor(() => currentText().includes("Welcome to Quartz"), "CodeMirror to show \"Welcome to Quartz\"");

    // 4. Left panel closes and opens.
    $("#toggle-left").click();
    assert($("#left").hidden, "left panel should be hidden");
    $("#toggle-left").click();
    assert(!$("#left").hidden, "left panel should be visible again");

    // 5. Settings and quick switcher open and close.
    $("#open-settings").click();
    await waitFor(() => $('.dialog[aria-label="Settings"]'), "the settings dialog");
    esc();
    await waitFor(() => !$(".overlay"), "settings to close");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "o", ctrlKey: true, bubbles: true }));
    await waitFor(() => $('.dialog[aria-label="Quick switcher"]'), "the quick switcher");
    esc();
    await waitFor(() => !$(".overlay"), "the quick switcher to close");

    assert(state.active === note, "the note should still be active");

    // 6. Milestone 4: Formatting.md in live preview (a callout, a table, a checkbox, a vault image).
    await livePreview();

    // 7. Milestone 3: create, edit, autosave, outside change, rename, move, trash.
    await editAndFiles();
    result = { ok: true, detail: "ui selftest passed" };
  } catch (e) {
    result = { ok: false, detail: String(e && e.message ? e.message : e) };
  }
  try {
    await request("selftest.done", result);
  } catch (e) {
    /* backend is gone already */
  }
}

/**
 * Opens Formatting.md and looks for the widgets of live preview. The picture comes through the
 * `quartz` protocol's /vault/ route, so naturalWidth > 0 means the shell served a file of the vault.
 */
async function livePreview() {
  openFile("Formatting.md");
  await waitFor(() => shownPath() === "Formatting.md" && currentText().includes("# Formatting"), "Formatting.md in the editor");
  // The cursor is at the top, so the table and the picture further down are drawn as widgets. Scroll
  // to them: the editor only builds what is on screen.
  const scroller = $(".cm-scroller");
  const find = async (selector, what) => {
    for (const top of [0, 600, 1200, 1800, 2400, 3000]) {
      scroller.scrollTop = top;
      await sleep(150);
      const node = $(selector);
      if (node) return node;
    }
    throw new Error(`${what} did not show up in Formatting.md`);
  };
  const callout = await find(".cm-callout .cm-callout-icon svg", "a callout");
  assert(callout, "no callout");
  assert($(".cm-task-box"), "no checkbox widget");
  const table = await find("table.cm-table", "a table");
  assert(table.querySelectorAll("tr").length === 4, "the table widget should have 4 rows");
  const img = await find(".cm-image img", "an image");
  await waitFor(() => img.complete && img.naturalWidth > 0, "the vault image to load (" + img.src + ")", 5000);
  assert(img.src.includes("/vault/Attachments/quartz.png") || img.src.includes("sample-image"), "unexpected image address " + img.src);
  // A js block is highlighted by a language module that is fetched on demand (import() through the
  // quartz protocol), and the Colibri block by the built-in one.
  for (const [word, what] of [["const greet", "js"], ["word_count", "colibri"]]) {
    const lineOf = () => [...document.querySelectorAll(".cm-line.cm-codeblock")].find((l) => l.textContent.includes(word));
    for (const top of [0, 600, 1200, 1800, 2400]) {
      scroller.scrollTop = top;
      await sleep(150);
      if (lineOf()) break;
    }
    await waitFor(() => lineOf() && lineOf().querySelectorAll("span[class]").length >= 3, `the highlighted ${what} code`, 5000);
  }
  scroller.scrollTop = 0;
  // The outline lists the headings of the note.
  await waitFor(() => document.querySelectorAll(".outline-item").length >= 6, "the outline");
}

async function editAndFiles() {
  const created = await request("note.create", { folder: "" });
  setTree(created.tree);
  let path = created.path;
  openFile(path);
  await waitFor(() => shownPath() === path, "the new note in the editor");

  // Typing marks the tab dirty at once; the autosave writes it and clears the dot.
  const typed = "Selftest line one.\n";
  insertText(typed);
  assert(isDirty(path), "the note should be dirty right after typing");
  await waitFor(() => $(`.tab[data-path="${path}"].dirty`), "the dirty dot on the tab");
  await waitFor(() => !isDirty(path), "the autosave to finish", 5000);
  assert(!$(`.tab[data-path="${path}"].dirty`), "the dirty dot should be gone after saving");
  const onDisk = await request("note.read", { path });
  assert(onDisk.text === typed, `the autosaved text on disk is ${JSON.stringify(onDisk.text)}`);

  // An outside edit of the open, clean note shows up in the editor.
  const outside = "Changed outside the app.\n";
  await request("selftest.touch", { path, text: outside });
  await waitFor(() => currentText() === outside, "the note.changed reload of the outside edit", 3000);
  assert(!isDirty(path), "a reloaded note should not be dirty");

  // Rename, move into Projects/, trash: the tab follows each step.
  path = await doRename(path, "Selftest renamed.md");
  assert(state.files.has(path) && state.tabs.includes(path) && state.active === path, "the tab should follow the rename to " + path);
  await waitFor(() => currentText() === outside && shownPath() === path, "the renamed note in the editor");
  path = await doMove(path, "Projects");
  assert(path === "Projects/Selftest renamed.md" && state.tabs.includes(path) && state.active === path, "the tab should follow the move to " + path);
  assert((await request("note.read", { path })).text === outside, "the moved note keeps its text");
  await doTrash(path);
  assert(!state.files.has(path), "the trashed note should be gone from the tree");
  assert(!state.tabs.includes(path), "the trashed note's tab should be closed");
  const tree = await request("vault.tree", {});
  assert(!JSON.stringify(tree.tree).includes("Selftest renamed"), "the trashed note should be gone from the backend tree");
}

function esc() {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
}

// The tree starts collapsed; if the note lives in a folder, expand its ancestors by clicking them.
function revealFolders(note) {
  const parts = note.split("/").slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const dir = $(`#left .tnode.folder[data-path="${parts.slice(0, i).join("/")}"]`);
    if (dir && dir.getAttribute("aria-expanded") === "false") dir.click();
  }
}
