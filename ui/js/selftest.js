// UI side of the self-test flow (colibri run . -- --selftest): drives the real UI through its normal code
// paths, then reports with selftest.done {ok, detail}. Any exception means ok: false.
import { request } from "./backend.js";
import { state, setTree, scriptStatusText } from "./state.js";
import { waitFor } from "./dom.js";
import { currentText, insertText, isDirty, shownPath, shownView, paneTexts } from "./editor.js";
import { runCommand } from "./commands.js";
import { evaluate, runSource, showConsole, clearConsole, consoleText, consoleRunning } from "./console.js";
import { openFile, closeTab } from "./tabs.js";
import { goBack, goForward } from "./history.js";
import { doRename, doMove, doTrash } from "./fileops.js";
import { applyTheme, resolvedTheme } from "./theme.js";

const $ = (sel) => document.querySelector(sel);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

export async function runSelftest({ note, mode }) {
  let result;
  try {
    if (mode === "instance") {
      result = await instanceFlow();
      await finish(result);
      return;
    }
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

    // 7. Milestone 5: the link index, completion, rewriting links on rename, back and forward.
    await links();

    // 8. Milestone 6: full-text search, tags, the # completion and the command palette.
    await searchTagsPalette();

    // 9. Milestone 3: create, edit, autosave, outside change, rename, move, trash.
    await editAndFiles();

    // 10. Milestone 7: runnable colibri blocks, the output widget, the console.
    await colibriInNotes();

    // 11. Milestone 7 part 2: vault scripts (hooks, the palette, the app API) and completions.
    await vaultScripts();

    // 12. Batch A: hover preview, unlinked mentions, the vault health report.
    await hoverHealth();

    // 12b. Split view: the same note in two panes shares one document.
    await splitView();

    // 12c. Databases: a .base file as a table, and a front matter change that reaches it.
    await database();

    // 12d. Canvas: a .canvas file as cards and edges, saved through canvas.write.
    await canvas();

    // 13. Windows integration: Tab in the real WebView, the theme and the quick-capture window.
    await tabKey();
    await systemTheme();
    await quickCapture();
    result = { ok: true, detail: "ui selftest passed" };
  } catch (e) {
    result = { ok: false, detail: String(e && e.message ? e.message : e) };
  }
  await finish(result);
}

async function finish(result) {
  try {
    await request("selftest.done", result);
  } catch (e) {
    /* backend is gone already */
  }
}

/**
 * `--selftest-instance`: the app was started, and the script (tools/instance-check.sh) launches a second one with
 * `--open="<vault>|Formatting.md"`. The first must show that note in a tab, as the page of a real launch would.
 */
async function instanceFlow() {
  try {
    await waitFor(() => !$("#shell").hidden, "the app shell");
    await waitFor(() => state.active === "Formatting.md" && $('.tab.active[data-path="Formatting.md"]'), "the second launch's note, Formatting.md, to open in a tab", 25000);
    await waitFor(() => currentText().includes("# Formatting"), "Formatting.md to show in the editor");
    return { ok: true, detail: "a second launch opened Formatting.md in the running instance" };
  } catch (e) {
    return { ok: false, detail: String(e && e.message ? e.message : e) };
  }
}

/** Tab types an indent in the editor of the real WebView (CodeMirror's own handling, in any note, with no selection). */
async function database() {
  assert(openFile("Projects/Projects.base"), "the sample database should be in the tree");
  await waitFor(() => document.querySelectorAll(".bv-table tbody tr").length >= 3, "the rows of the database");
  const names = [...document.querySelectorAll(".bv-table tbody tr td.bv-name")].map((t) => t.textContent);
  assert(names.includes("Roadmap") && names.includes("Overview"), "the database should list the project notes, got " + JSON.stringify(names));
  assert(document.querySelector('.bv-table th[data-col="status"]'), "the status column");
  const q = await request("base.query", { view: { folder: "Projects", columns: ["status"], filters: ["status = review"] } });
  assert(q.total === 1 && q.rows[0].path === "Projects/Quartz/Design.md", "base.query should find the one note in review: " + JSON.stringify(q));
  // A field changed through the backend shows up in the open table.
  const mtime = q.rows[0].mtime;
  const done = await request("note.set_field", { path: "Projects/Quartz/Design.md", key: "status", value: "selftest", base_mtime: mtime });
  assert(!done.conflict, "set_field should not conflict");
  await waitFor(() => [...document.querySelectorAll('tr[data-path="Projects/Quartz/Design.md"] td')].some((t) => t.textContent === "selftest"), "the table to show the new status");
  const back = await request("note.set_field", { path: "Projects/Quartz/Design.md", key: "status", value: "review", base_mtime: done.mtime });
  assert(!back.conflict, "the status should be put back");
  await waitFor(() => [...document.querySelectorAll('tr[data-path="Projects/Quartz/Design.md"] td')].some((t) => t.textContent === "review"), "the table to show the old status again");
  // The Board view of the file (the backend reads and writes the `views` form): one column per status.
  document.querySelector('.bv-tab[data-view="Board"]').click();
  await waitFor(() => document.querySelector('.bv-column[data-value="review"] .bv-card[data-path="Projects/Quartz/Design.md"]'), "the board to show the review card");
  const cols = [...document.querySelectorAll(".bv-col-title")].map((t) => t.textContent);
  assert(cols.slice(0, 5).join() === "idea,active,in progress,review,done", "the board columns follow columns_order, got " + JSON.stringify(cols));
  document.querySelector('.bv-tab[data-view="Table"]').click();
  await waitFor(() => document.querySelector(".bv-table tbody tr"), "the table again");
  closeTab("Projects/Projects.base");
}

async function canvas() {
  assert(openFile("Ideas.canvas"), "the sample canvas should be in the tree");
  await waitFor(() => document.querySelectorAll(".cv-node").length === 7 && document.querySelectorAll(".cv-edge").length === 3, "the cards and edges of the canvas");
  await waitFor(() => document.querySelector('.cv-node[data-id="n1"] .cv-notebody h1'), "the note card to show its note");
  const read = await request("canvas.read", { path: "Ideas.canvas" });
  assert(read.canvas.nodes.length === 7, "canvas.read should return the 7 cards");
  // A copy through the backend: unknown fields stay, and a stale write is refused.
  const doc = { ...read.canvas, plugin: { keep: true } };
  const w = await request("canvas.write", { path: "Ideas.canvas", canvas: doc, base_mtime: read.mtime });
  assert(!w.conflict, "canvas.write should not conflict");
  const stale = await request("canvas.write", { path: "Ideas.canvas", canvas: { ...doc, plugin: { keep: false } }, base_mtime: read.mtime - 5 });
  assert(stale.conflict === true, "a stale canvas.write should conflict");
  const again = await request("canvas.read", { path: "Ideas.canvas" });
  assert(again.canvas.plugin && again.canvas.plugin.keep === true, "an unknown field should survive");
  const back = await request("canvas.write", { path: "Ideas.canvas", canvas: read.canvas, base_mtime: again.mtime });
  assert(!back.conflict, "the canvas should be put back");
  closeTab("Ideas.canvas");
}

async function splitView() {
  const path = shownPath();
  assert(path, "a note should be shown before the split");
  assert(runCommand("split-right"), "the Split right command should run");
  await waitFor(() => state.panes.length === 2 && document.querySelectorAll("#panes .cm-content").length === 2, "two panes with an editor each");
  assert(state.split.dir === "right" && state.focus === 1 && state.panes[1].active === path, "the new pane shows the same note and has the focus");
  const mark = `\nsplit view ${Date.now()}`;
  insertText(mark);
  await waitFor(() => paneTexts().every((t) => t.includes(mark.trim())), "the other pane to hold the typed text");
  await waitFor(() => !isDirty(path), "the note to be saved once");
  assert((await request("note.read", { path })).text.includes(mark.trim()), "the text typed in one pane should be on disk");
  assert(runCommand("close-pane"), "the Close pane command should run");
  await waitFor(() => state.panes.length === 1 && document.querySelectorAll("#panes .cm-content").length === 1, "back to one pane");
  assert(shownPath() === path, "the note stays shown after closing the pane");
}

async function tabKey() {
  await openFile("Welcome.md");
  await waitFor(() => shownPath() === "Welcome.md", "Welcome.md");
  const v = shownView();
  const end = v.state.doc.length;
  v.dispatch({ changes: { from: end, insert: "\n\nplain words" }, selection: { anchor: end + 13 } });
  const before = currentText();
  v.contentDOM.focus();
  v.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", code: "Tab", keyCode: 9, bubbles: true, cancelable: true }));
  assert(currentText() !== before, "Tab with no selection should type an indent, the text is unchanged");
  assert(currentText().endsWith("plain words\t") || /plain words\s+$/.test(currentText()), "the indent should come at the cursor: " + JSON.stringify(currentText().slice(-20)));
  // With a selection it indents the line (the way that already worked).
  const len = v.state.doc.length;
  v.dispatch({ selection: { anchor: len - 11, head: len } });
  const sel = currentText();
  v.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", code: "Tab", keyCode: 9, bubbles: true, cancelable: true }));
  assert(currentText() !== sel, "Tab with a selection should indent");
  v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: before.slice(0, end) } });
}

/** The theme setting "system" resolves to a theme, and the page follows when the setting changes. */
async function systemTheme() {
  const dataTheme = () => document.documentElement.dataset.theme;
  await request("settings.set", { key: "theme", value: "light" }).then((s) => { state.settings = s; applyTheme(); });
  assert(dataTheme() === "light", "light theme, got " + dataTheme());
  state.settings = await request("settings.set", { key: "theme", value: "system" });
  applyTheme();
  const expected = resolvedTheme();
  assert(dataTheme() === expected && (expected === "dark" || expected === "light"), "system theme resolves to dark or light, got " + dataTheme());
  const bad = await request("settings.set", { key: "theme", value: "sepia" }).then(() => null, (e) => e.message);
  assert(bad && /theme/.test(bad), "an unknown theme is refused: " + bad);
  state.settings = await request("settings.set", { key: "theme", value: "dark" });
  applyTheme();
  assert(dataTheme() === "dark", "back to dark");
}

/**
 * The quick-capture window of the shell, for real: a second window with its own page opens, types and saves by itself
 * (selftest.capture), and the text lands in Inbox.md through the normal write path. Run twice: the note is made, then
 * appended to, and where it is open in a tab the tab shows the new line.
 */
async function quickCapture() {
  const status = () => request("selftest.capture_status", {});
  const textOf = (path) => request("note.read", { path }).then((n) => n.text, () => "");
  const once = async (text, saved) => {
    await request("selftest.capture", { text });
    let s;
    await waitFor(() => { status().then((x) => { s = x; }); return s && s.saved === saved; }, "the capture window to save " + JSON.stringify(text), 20000);
    await waitFor(() => { status().then((x) => { s = x; }); return s && !s.visible; }, "the capture window to close after saving", 5000);
  };
  const stamped = (text) => new RegExp("(^|\\n)- " + text + " \\(\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}\\)\\n$");
  const start = await textOf("Inbox.md"); // the sample vault has no Inbox.md, so the first capture makes it
  await once("selftest capture one", 1);
  let text = await textOf("Inbox.md");
  assert(text.startsWith(start) && stamped("selftest capture one").test(text), "Inbox.md after the first capture: " + JSON.stringify(text));
  await waitFor(() => $('#left .tnode[data-path="Inbox.md"]') || (revealFolders("Inbox.md"), null), "Inbox.md in the tree");
  openFile("Inbox.md");
  await waitFor(() => shownPath() === "Inbox.md" && currentText().includes("selftest capture one"), "Inbox.md in the editor");
  await once("selftest capture two", 2);
  text = await textOf("Inbox.md");
  assert(stamped("selftest capture two").test(text) && text.includes("selftest capture one"), "Inbox.md after the second capture: " + JSON.stringify(text));
  await waitFor(() => currentText().includes("selftest capture two"), "the open tab to show the captured line (note.changed)");
  assert(!isDirty(), "the captured line is not an unsaved edit");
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
  // The syntax tree is parsed in the background in time slices, so on a busy machine a pass over the
  // note can come before the parser has reached the widget's line: keep passing until a deadline.
  const find = async (selector, what) => {
    const deadline = Date.now() + 8000;
    do {
      for (const top of [0, 600, 1200, 1800, 2400, 3000]) {
        scroller.scrollTop = top;
        await sleep(150);
        const node = $(selector);
        if (node) return node;
      }
    } while (Date.now() < deadline);
    throw new Error(`${what} did not show up in Formatting.md`);
  };
  const callout = await find(".cm-callout .cm-callout-icon svg", "a callout");
  assert(callout, "no callout");
  assert(await find(".cm-task-box", "a checkbox"), "no checkbox widget");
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

/**
 * The link index of the real backend, through the real UI paths: Welcome.md's links are indexed and
 * resolved, the notes it links to list it as a backlink, completion finds notes, renaming a linked note
 * rewrites Welcome.md (on disk and in the open editor) and back/forward walk through the notes opened.
 */
async function links() {
  const outgoing = (await request("links.backlinks", { path: "Welcome.md" })).outgoing;
  const names = outgoing.map((o) => o.target).sort();
  assert(JSON.stringify(names) === JSON.stringify(["Daily/2025-01-15", "Ideas", "Projects/Quartz/Roadmap", "Reading list"]), "the index should see Welcome's four links, found " + JSON.stringify(names));
  assert(outgoing.every((o) => o.path), "every link of Welcome.md should resolve: " + JSON.stringify(outgoing));
  const back = (await request("links.backlinks", { path: "Reading list.md" })).backlinks;
  assert(back.some((b) => b.path === "Welcome.md" && b.count === 1 && b.contexts[0].text.includes("[[Reading list]]")), "Reading list.md should list Welcome.md as a backlink: " + JSON.stringify(back));
  const found = await request("links.complete", { query: "road", from: "Welcome.md" });
  assert(found.length > 0 && found[0].path === "Projects/Quartz/Roadmap.md", "completion for 'road' should find the roadmap: " + JSON.stringify(found));
  const heads = await request("links.headings", { target: "Projects/Quartz/Roadmap", from: "Welcome.md" });
  assert(heads.length > 0 && heads[0].level === 1, "the roadmap's headings should be known: " + JSON.stringify(heads));
  assert((await request("links.resolve", { target: "reading list#x|y", from: "Daily/2025-01-15.md" })).path === "Reading list.md", "links.resolve should find Reading list.md");

  // The panes show it.
  openFile("Welcome.md");
  await waitFor(() => shownPath() === "Welcome.md" && currentText().includes("Reading list"), "Welcome.md in the editor");
  await waitFor(() => document.querySelectorAll("#outgoing .og-item").length === 4, "the outgoing links pane");
  openFile("Ideas.md");
  await waitFor(() => shownPath() === "Ideas.md", "Ideas.md in the editor");
  await waitFor(() => [...document.querySelectorAll("#backlinks .bl-card")].some((c) => c.dataset.path === "Welcome.md"), "Welcome.md in the linked mentions of Ideas.md");
  // Below the text only when the setting asks for it (off by default).
  assert(!document.querySelector(".cm-content .nb:not([hidden]) .bl-card"), "no linked mentions below the text by default");

  // Back and forward.
  openFile("Welcome.md");
  await waitFor(() => shownPath() === "Welcome.md", "Welcome.md again");
  assert(goBack() && state.active === "Ideas.md", "back should return to Ideas.md");
  await waitFor(() => shownPath() === "Ideas.md", "Ideas.md after back");
  assert(goForward() && state.active === "Welcome.md", "forward should return to Welcome.md");
  await waitFor(() => shownPath() === "Welcome.md", "Welcome.md after forward");

  // Renaming a note Welcome links to rewrites Welcome (the editor shows it too).
  assert(state.settings.update_links_on_rename === true, "update_links_on_rename should default to true");
  const renamed = await doRename("Reading list.md", "Books.md");
  assert(renamed === "Books.md", "the note should be renamed to Books.md");
  const disk = (await request("note.read", { path: "Welcome.md" })).text;
  assert(disk.includes("[[Books]]") && !disk.includes("[[Reading list]]"), "Welcome.md on disk should link to Books now: " + disk);
  assert((await request("note.read", { path: "Daily/2025-01-15.md" })).text.includes("[[Books]]"), "the daily note should follow too");
  await waitFor(() => currentText().includes("[[Books]]"), "the open Welcome.md to show the rewritten link", 3000);
  await waitFor(() => !isDirty("Welcome.md"), "Welcome.md to be clean");
  const again = (await request("links.backlinks", { path: "Books.md" })).backlinks.map((b) => b.path);
  assert(again.includes("Welcome.md") && again.includes("Daily/2025-01-15.md"), "the index should know the new name: " + JSON.stringify(again));
  await waitFor(() => [...document.querySelectorAll("#outgoing .og-item")].some((o) => o.dataset.path === "Books.md"), "the outgoing pane to show Books");
}

/**
 * Search and tags of the real backend, then through the UI: a phrase is found on the right line, the tag
 * filter and the tag list know a nested tag and a front matter one, `#` offers them in the editor, and the
 * command palette runs "Toggle right panel".
 */
async function searchTagsPalette() {
  const found = await request("search.query", { q: '"across the vault"' });
  assert(found.total === 1 && found.results[0].path === "Projects/Quartz/Roadmap.md", "the phrase should be found in the roadmap: " + JSON.stringify(found));
  const hit = found.results[0].matches[0];
  assert(hit.line === 18 && hit.text === "3. Search across the vault" && JSON.stringify(hit.ranges) === "[[10,26]]", "the match should be on line 18 with its range: " + JSON.stringify(hit));
  assert(typeof found.took_ms === "number", "search.query reports took_ms");
  const plain = await request("search.query", { q: "ROADMAP -tag:#idea" });
  assert(plain.results.length > 0 && plain.results[0].name === "Roadmap" && !plain.results.some((r) => r.path === "Ideas.md"), "a name match comes first and -tag: leaves notes out: " + JSON.stringify(plain.results.map((r) => r.path)));
  const byTag = await request("search.query", { q: "tag:#project/quartz" });
  const tagged = byTag.results.map((r) => r.path).sort();
  assert(JSON.stringify(tagged) === JSON.stringify(["Ideas.md", "Projects/Quartz/Roadmap.md"]), "tag:#project/quartz should find the roadmap and (by the nested tag) Ideas: " + JSON.stringify(tagged));
  const byFront = await request("search.query", { q: "tag:#journal" });
  assert(byFront.results.length === 1 && byFront.results[0].path === "Daily/2025-01-16.md", "the front matter tag journal/review should be found by tag:#journal: " + JSON.stringify(byFront.results));
  const list = await request("tags.list", {});
  const count = (tag) => (list.find((t) => t.tag === tag) || {}).count;
  assert(count("project/quartz") === 2 && count("project") === 2 && count("journal/review") === 1 && count("daily") === 1 && count("welcome") === 1, "tags.list should count nested and front matter tags: " + JSON.stringify(list));
  assert(!list.some((t) => t.tag === "123" || t.tag === "Heading"), "headings and numbers are not tags");
  const complete = await request("tags.complete", { query: "proj" });
  assert(complete.length >= 2 && complete[0].tag === "project" && complete.some((t) => t.tag === "project/quartz" && t.count === 2), "tags.complete should rank project first: " + JSON.stringify(complete));

  // The search pane, by the hotkey.
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "F", ctrlKey: true, shiftKey: true, bubbles: true }));
  const box = await waitFor(() => $("#search-input"), "the search box");
  assert(document.activeElement === box, "Ctrl+Shift+F should focus the search box");
  box.value = '"across the vault"';
  box.dispatchEvent(new Event("input", { bubbles: true }));
  const line = await waitFor(() => $('#search-results .sr-card[data-path="Projects/Quartz/Roadmap.md"] .sr-line'), "the search result");
  assert(line.querySelector(".sr-ln").textContent === "18" && line.querySelector("mark").textContent === "across the vault", "the result should show line 18 with the match marked");
  await waitFor(() => $("#tags-list .tag-row"), "the tags view");
  line.click();
  await waitFor(() => shownPath() === "Projects/Quartz/Roadmap.md", "the roadmap to open");
  await waitFor(() => $(".cm-flash"), "the match to light up");
  box.value = "";
  box.dispatchEvent(new Event("input", { bubbles: true }));

  // # completion in the editor.
  openFile("Daily/2025-01-16.md");
  await waitFor(() => shownPath() === "Daily/2025-01-16.md" && currentText().includes("Short day"), "the daily note");
  insertText("\n\nTagged #proj");
  const popup = await waitFor(() => [...document.querySelectorAll(".cm-tooltip-autocomplete li")].map((li) => li.textContent).filter((t) => t.startsWith("project")).length && $(".cm-tooltip-autocomplete"), "the tag completion popup");
  assert(popup.textContent.includes("project/quartz") && popup.textContent.includes("2 notes"), "the popup should offer project/quartz with its count: " + popup.textContent);
  document.querySelector(".cm-content").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

  // The command palette: Ctrl+P, type, Enter.
  const rightOpen = state.rightOpen;
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "p", ctrlKey: true, bubbles: true }));
  const pal = await waitFor(() => $("#palette-input"), "the command palette");
  assert($('.dialog[aria-label="Command palette"]') && document.activeElement === pal, "the palette opens with its box focused");
  pal.value = "toggle right";
  pal.dispatchEvent(new Event("input", { bubbles: true }));
  await waitFor(() => $(".pal-item.sel .pal-name") && $(".pal-item.sel .pal-name").textContent === "Toggle right panel", "Toggle right panel to be the first match");
  pal.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await waitFor(() => !$(".overlay"), "the palette to close");
  assert(state.rightOpen === !rightOpen && $("#right").hidden === rightOpen, "the right panel should have toggled");
  $("#toggle-right").click();
  assert(state.rightOpen === rightOpen, "the right panel toggles back");
  $("#pane-files-btn").click();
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

// ---- Colibri in notes ------------------------------------------------------------------------------------

function outputsOf() {
  return [...document.querySelectorAll(".cm-content .run-out")];
}

/** Puts the cursor on the first occurrence of `needle` in the shown note. */
function cursorAt(needle) {
  const v = shownView();
  const at = v.state.doc.toString().indexOf(needle);
  assert(at >= 0, "the note should contain " + needle);
  v.dispatch({ selection: { anchor: at }, scrollIntoView: true });
  return v;
}

/** Waits for the output widget of the block holding `needle` to settle; returns its text and status. */
async function blockResult(needle, what) {
  const v = shownView();
  const at = v.state.doc.toString().indexOf(needle);
  assert(at >= 0, "the note should contain " + needle);
  let found = null;
  await waitFor(() => {
    // The output sits under the block: keep the end of the block on screen, or the editor does not draw it.
    const end = v.state.doc.toString().indexOf("\n```", at) + 1;
    v.dispatch({ selection: { anchor: end }, scrollIntoView: true });
    const widgets = outputsOf();
    found = widgets.find((w) => w.dataset.status !== "running" && w.querySelector(".run-out-body").textContent.length && sameBlock(w, at, v));
    return found;
  }, what, 20000);
  return { text: found.querySelector(".run-out-body").textContent, status: found.dataset.status };
}

// The output widget that sits right after the block holding position `at`.
function sameBlock(widget, at, view) {
  const wpos = view.posAtDOM(widget);
  const close = view.state.doc.toString().indexOf("\n```", at);
  return wpos >= close && wpos <= close + 5;
}

async function colibriInNotes() {
  openFile("Colibri.md");
  await waitFor(() => shownPath() === "Colibri.md" && currentText().includes("# Colibri in notes"), "Colibri.md in the editor");
  const runBtns = await waitFor(() => { const b = document.querySelectorAll(".cm-content .run-btn.run"); return b.length >= 2 ? b : null; }, "the Run buttons of the code blocks");

  // 1. The Run button of the first block shows its output under it.
  const mouse = (el) => el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  mouse(runBtns[0]);
  const hello = await blockResult("Hello from a note", "the output of the first block");
  assert(hello.status === "ok" && hello.text.includes("Hello from a note, Quartz!"), "the hello block printed " + JSON.stringify(hello.text));

  // 2. Ctrl+Enter's command runs the block at the cursor: the vault listing.
  cursorAt('print("{notes.len()}');
  assert(runCommand("run-code"), "the run-code command should be available inside a block");
  const mdCount = [...state.files.keys()].filter((p) => p.toLowerCase().endsWith(".md")).length;
  const counted = await blockResult("notes in this vault", "the output of the count block");
  assert(counted.status === "ok" && counted.text.trim() === `${mdCount} notes in this vault`, `the count block printed ${JSON.stringify(counted.text)}, expected ${mdCount}`);

  // 3. The console: state between entries, results, errors, the history of runs.
  showConsole(false);
  await waitFor(() => $("#console-input, .con-input"), "the console input");
  const idle = () => !consoleRunning();
  evaluate("let x = 41");
  await waitFor(idle, "the first console entry");
  evaluate("x + 1");
  await waitFor(idle, "the second console entry");
  await waitFor(() => consoleText().includes("= 42"), "the value of x + 1 in the console");
  assert(consoleText().includes("42 : int") || consoleText().includes("= 42"), "the console shows 42");
  evaluate('panic("boom")');
  await waitFor(idle, "the panicking console entry");
  await waitFor(() => consoleText().includes("boom"), "the panic message in the console");
  assert(document.querySelector(".con-line.err, .con-err, .con .err"), "the panic is drawn as an error");

  // 4. A selection runs in the console.
  const v = cursorAt('let name = "Quartz"');
  const from = v.state.selection.main.head;
  v.dispatch({ selection: { anchor: from, head: from + 'let name = "Quartz"'.length } });
  assert(runCommand("run-selection"), "run-selection should be available with a selection");
  await waitFor(() => consoleText().includes("selection of Colibri"), "the selection's run in the console");
  await waitFor(idle, "the selection's run to finish");
  clearConsole();
  assert(consoleText() === "", "Clear empties the console");
  runSource('print("from the helper")', "selftest");
  await waitFor(() => consoleText().includes("from the helper"), "runSource's output");
  await waitFor(idle, "runSource to finish");

  // The rest needs the real vault (and the real runner): the mock does not run blocks that use it.
  if (window.__mock) return;

  const tags = (await runBlockAndWait("let tag = regex.compile", "the tags block"));
  assert(tags.status === "ok" && tags.text.includes("#colibri"), "the tags block printed " + JSON.stringify(tags.text));

  const wrote = (await runBlockAndWait('vault.write("Note index.md"', "the write block"));
  assert(wrote.status === "ok" && wrote.text.includes("wrote Note index.md"), "the write block printed " + JSON.stringify(wrote.text));
  await waitFor(() => state.files.has("Note index.md"), "Note index.md in the tree", 5000);

  const failed = (await runBlockAndWait("print(xs[7])", "the error block"));
  assert(failed.status === "error" && /out of bounds/.test(failed.text), "the error block printed " + JSON.stringify(failed.text));
  clearConsole();
}

async function runBlockAndWait(needle, what) {
  cursorAt(needle);
  assert(runCommand("run-code"), "run-code should be available for " + what);
  try {
    return await blockResult(needle, "the output of " + what);
  } catch (e) {
    const seen = outputsOf().map((w) => `${w.dataset.status}:${JSON.stringify(w.querySelector(".run-out-body").textContent.slice(0, 80))}`);
    const v = shownView();
    const info = `sel=${v.state.selection.main.head} stop=${document.querySelectorAll(".cm-content .run-btn.stop").length} runbtns=${document.querySelectorAll(".cm-content .run-btn.run").length} con=${JSON.stringify(consoleText().slice(-200))}`;
    throw new Error(e.message + " (widgets: " + seen.join(" | ") + "; " + info + ")");
  }
}

/** Vault scripts: the word count follows saves, the daily-note script is in the palette, completions come from the server. */
async function vaultScripts() {
  await waitFor(() => state.scripts.some((s) => s.id === "word-count") && state.scripts.some((s) => s.id === "daily-note"), "the two sample scripts in the list", 8000);
  const wc = state.scripts.find((s) => s.id === "word-count");
  assert(wc.enabled && wc.hooks.includes("note.saved") && wc.hooks.includes("note.opened"), "the word count listens to note.opened and note.saved");
  assert(state.scripts.find((s) => s.id === "daily-note").palette, "the daily note is a palette script");

  // 1. Opening a note runs the word count; saving a changed note runs it again with the new count.
  const note = "Ideas.md";
  openFile(note);
  await waitFor(() => shownPath() === note, "Ideas.md in the editor");
  const count = () => (currentText().match(/\S+/g) || []).length;
  await waitFor(() => scriptStatusText() === `${count()} / 500 words`, "the word count of the opened note in the status bar", 10000);
  insertText(" alpha beta gamma");
  const expected = count();
  await waitFor(() => !isDirty(note), "the autosave of Ideas.md", 5000);
  await waitFor(() => scriptStatusText() === `${expected} / 500 words`, `"${expected} / 500 words" in the status bar after the save`, 10000);
  assert(document.querySelector(".statusbar .sb-script") && document.querySelector(".statusbar .sb-script").textContent.includes(`${expected} / 500 words`), "the status bar shows the script's text");
  await waitFor(() => state.scriptLog.some((e) => e.script === "word-count" && e.kind === "ok"), "an ok entry in the script log");

  // 2. The daily note: a palette script that makes today's note when it is missing, and opens it.
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, "0");
  const today = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const daily = `Daily/${today}.md`;
  assert(!state.files.has(daily), "today's note should not exist yet");
  assert(runCommand("script:daily-note"), "the daily note script should be in the command palette");
  await waitFor(() => state.active === daily, `${daily} to be created and opened`, 10000);
  await waitFor(() => shownPath() === daily && currentText().includes(`# ${today}`), "today's note to show its heading");

  // 3. The language server: `vault.` completes with the module's functions.
  const source = "import vault\n\nfn main() {\n    vault.";
  const items = await request("code.complete", { source, offset: source.length });
  assert(Array.isArray(items) && items.some((i) => i.label === "read"), "code.complete after `vault.` offers read, got " + JSON.stringify((items || []).slice(0, 5)));
}

/** Hover preview of a link, an unlinked mention of a note, and the vault health report. */
async function hoverHealth() {
  // 1. Hover: Formatting.md links to [[Welcome]]; holding the pointer there (Ctrl: at once) shows that note.
  openFile("Formatting.md");
  await waitFor(() => shownPath() === "Formatting.md" && document.querySelector('.cm-content [data-wiki="Welcome"]'), "the Welcome link in Formatting.md", 5000);
  await sleep(300); // the editor redraws its decorations once more after opening
  const hoverIt = () => {
    const link = document.querySelector('.cm-content [data-wiki="Welcome"]');
    if (link && !document.querySelector(".hover-pop")) link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, ctrlKey: true, clientX: 10, clientY: 10 }));
    return document.querySelector(".hover-pop .cm-content");
  };
  await waitFor(() => hoverIt() && document.querySelector(".hover-pop .cm-content").textContent.includes("Welcome to Quartz"), "the hover preview of Welcome.md", 5000);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await waitFor(() => !document.querySelector(".hover-pop"), "the hover preview to close on Esc");

  // 2. Unlinked mentions: Daily/2025-01-16.md says "the roadmap" without a link.
  const un = await request("links.unlinked", { path: "Projects/Quartz/Roadmap.md" });
  const daily = un.mentions.find((m) => m.path === "Daily/2025-01-16.md");
  assert(daily && daily.contexts.some((c) => /roadmap/i.test(c.matched)), "an unlinked mention of the Roadmap in Daily/2025-01-16.md, got " + JSON.stringify(un.mentions.map((m) => m.path)));

  // 3. Vault health: a broken link, the unused attachment and the empty-note list answer.
  const h = await request("vault.health", {});
  assert(h.broken.some((b) => b.path === "Formatting.md" && /quick capture/i.test(b.target)), "Formatting.md's [[Quick capture]] in the broken links, got " + JSON.stringify(h.broken.slice(0, 4)));
  const unused = h.attachments.map((a) => a.path);
  assert(unused.includes("Projects/diagram.png") && unused.includes("Projects/notes.txt"), "the unused attachments, got " + JSON.stringify(unused));
  assert(!unused.includes("Attachments/quartz.png"), "quartz.png is embedded, so it is not unused");
  assert(runCommand("vault-health"), "the Vault health command should be in the palette");
  await waitFor(() => document.querySelector('.dialog[aria-label="Vault health"] .hl-section'), "the health report");
  esc();
  await waitFor(() => !$(".overlay"), "the health report to close");
}
