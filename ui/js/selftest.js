// UI side of the self-test flow (colibri run . -- --selftest): drives the real UI through its normal code
// paths, then reports with selftest.done {ok, detail}. Any exception means ok: false.
import { request } from "./backend.js";
import { state } from "./state.js";
import { waitFor } from "./dom.js";
import { currentText } from "./editor.js";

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
