// Playwright smoke test for the Quartz UI against the in-memory mock backend.
//   node tools/ui-smoke.mjs        (screenshots go to /tmp/quartz-shots-m7b/)
// Covers the app shell, editing and files (milestone 3) and live preview, the editing helpers, folding
// and the outline (milestone 4), and links (milestone 5): the backlinks pane, [[ completion, Ctrl+click,
// back/forward and renaming with link updates, and search, tags and the command palette (milestone 6).
// milestone 7: runnable colibri blocks (Run/Stop, Ctrl+Enter, selection), the console and its settings.
// milestone 7, part 2: vault scripts (the pane, hooks, the palette, the editor tab), completions in blocks, and Tab.
// v2 batch A: hover previews of links (also in the backlinks pane and the search results), block references
// ([[Note#^id]] completion, the id written into the target, the preview of just that paragraph), unlinked mentions
// with their Link button, and the vault health report.
// Any console error fails the run.
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { extname, join, normalize, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ui = resolve(dirname(fileURLToPath(import.meta.url)), "../ui");
const shots = "/tmp/quartz-shots-m7b";
const shotsV2 = "/tmp/quartz-shots-v2a";
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".txt": "text/plain", ".png": "image/png" };

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[\/\\])+/, "");
    const file = join(ui, rel.endsWith("/") ? rel + "index.html" : rel);
    if (!file.startsWith(ui)) throw new Error("outside");
    const body = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/`;

await mkdir(shots, { recursive: true });
await mkdir(shotsV2, { recursive: true });
const browser = await chromium.launch();
const errors = [];
let step = "start";
const failures = [];

function check(cond, message) {
  if (!cond) throw new Error(`[${step}] ${message}`);
}

async function newPage(query = "") {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console.error: ${m.text()}`); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) => errors.push(`request failed: ${r.url()}`));
  page.on("response", (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()}: ${r.url()}`); });
  await page.goto(base + query);
  return page;
}

const tabCount = (page) => page.locator(".tab").count();
/** The params of every call of a method the page made to the mock backend. */
const mockCalls = (page, method) => page.evaluate((m) => window.__mock.calls.filter((c) => c.method === m).map((c) => c.params), method);

try {
  const page = await newPage();

  step = "welcome";
  await page.waitForSelector(".recent-item");
  check((await page.locator(".recent-item").count()) === 3, "3 recent vaults");
  check((await page.locator(".recent-item.missing").count()) === 1, "1 missing vault");
  check(await page.locator(".recent-item.missing .recent-remove").isVisible(), "missing vault has a visible remove button");
  check(await page.locator(".recent-item.missing .recent-open").isDisabled(), "missing vault can't be opened");
  await page.screenshot({ path: `${shots}/welcome.png` });

  step = "remove missing recent";
  await page.locator(".recent-item.missing .recent-remove").click();
  await page.waitForFunction(() => document.querySelectorAll(".recent-item").length === 2);

  step = "open recent vault";
  await page.locator(".recent-item .recent-open").first().click();
  await page.waitForSelector('#left .tnode[data-path="Welcome.md"]');
  check(await page.locator("#shell").isVisible(), "shell visible");
  check((await tabCount(page)) === 0, "no tabs yet");

  step = "open Welcome.md";
  await page.locator('#left .tnode[data-path="Welcome.md"]').click();
  await page.waitForSelector(".tab.active");
  await page.waitForFunction(() => document.querySelector(".cm-content")?.innerText.includes("Welcome to Quartz"));
  check((await tabCount(page)) === 1, "one tab");
  check(await page.locator(".cm-content").getAttribute("contenteditable") === "true", "editor is editable");

  step = "open again";
  await page.locator('#left .tnode[data-path="Welcome.md"]').click();
  check((await tabCount(page)) === 1, "still one tab after opening twice");

  step = "folders and more tabs";
  await page.locator('#left .tnode.folder[data-path="Projects"]').click();
  await page.locator('#left .tnode.folder[data-path="Projects/Quartz"]').click();
  await page.locator('#left .tnode[data-path="Projects/Quartz/Roadmap.md"]').click();
  await page.locator('#left .tnode[data-path="Getting started.md"]').click();
  await page.waitForFunction(() => document.querySelectorAll(".tab").length === 3);
  await page.waitForFunction(() => document.querySelector(".cm-content")?.innerText.includes("Open a folder as a vault"));

  step = "close tab";
  await page.locator('.tab[data-path="Getting started.md"] .tab-close').click();
  check((await tabCount(page)) === 2, "two tabs after close");
  await page.locator('.tab[data-path="Projects/Quartz/Roadmap.md"]').click({ button: "middle" });
  check((await tabCount(page)) === 1, "one tab after middle click close");
  await page.waitForFunction(() => document.querySelector(".cm-content")?.innerText.includes("Welcome to Quartz"));
  await page.locator('#left .tnode[data-path="Projects/Quartz/Roadmap.md"]').click();
  await page.locator('#left .tnode[data-path="Getting started.md"]').click();

  step = "resize left panel";
  const w0 = (await page.locator("#left").boundingBox()).width;
  const handle = await page.locator("#rs-left").boundingBox();
  await page.mouse.move(handle.x + 0.5, handle.y + 300);
  await page.mouse.down();
  await page.mouse.move(handle.x + 80, handle.y + 300, { steps: 6 });
  await page.mouse.up();
  const w1 = (await page.locator("#left").boundingBox()).width;
  check(w1 > w0 + 50, `left panel grew (${w0} -> ${w1})`);
  await page.mouse.move(handle.x + 80, handle.y + 300);
  await page.mouse.down();
  await page.mouse.move(5, handle.y + 300, { steps: 6 });
  await page.mouse.up();
  const w2 = (await page.locator("#left").boundingBox()).width;
  check(w2 >= 180 && w2 < w1, `left panel clamped to minimum (${w2})`);

  step = "collapse panels";
  await page.locator("#toggle-left").click();
  check(!(await page.locator("#left").isVisible()), "left hidden");
  await page.locator("#toggle-left").click();
  check(await page.locator("#left").isVisible(), "left visible");
  await page.locator("#toggle-right").click();
  check(!(await page.locator("#right").isVisible()), "right hidden");
  await page.locator("#toggle-right").click();
  check(await page.locator("#right").isVisible(), "right visible");
  await page.keyboard.press("Control+Shift+L");
  check(!(await page.locator("#left").isVisible()), "left hidden by hotkey");
  await page.keyboard.press("Control+Shift+L");

  step = "quick switcher";
  await page.keyboard.press("Control+o");
  await page.waitForSelector('.dialog[aria-label="Quick switcher"]');
  await page.keyboard.type("rdmp");
  await page.waitForFunction(() => document.querySelector(".sw-item.sel")?.dataset.path === "Projects/Quartz/Roadmap.md");
  await page.screenshot({ path: `${shots}/switcher.png` });
  await page.keyboard.press("Escape");
  check((await page.locator(".overlay").count()) === 0, "Esc closes switcher");
  await page.keyboard.press("Control+o");
  await page.keyboard.type("ideas");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".tab.active")?.dataset.path === "Projects/Quartz/Ideas.md");
  await page.waitForFunction(() => document.querySelector(".cm-content")?.innerText.includes("Graph view"));
  await page.keyboard.press("Control+o");
  await page.mouse.click(10, 700);
  check((await page.locator(".overlay").count()) === 0, "outside click closes switcher");

  step = "settings";
  await page.locator("#open-settings").click();
  await page.waitForSelector('.dialog[aria-label="Settings"]');
  await page.locator(".seg button", { hasText: "Light" }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  await page.screenshot({ path: `${shots}/settings.png` });
  await page.locator(".settings-tab", { hasText: "Editor" }).click();
  await page.locator('.switch[aria-label="Show line numbers"]').click();
  await page.waitForSelector(".cm-lineNumbers");
  await page.locator('.switch[aria-label="Show line numbers"]').click();
  await page.locator(".settings-tab", { hasText: "Hotkeys" }).click();
  check((await page.locator(".settings-body kbd").count()) >= 5, "hotkeys listed");
  await page.locator(".settings-tab", { hasText: "About" }).click();
  check((await page.locator(".settings-body").innerText()).includes("0.2.0"), "version on About");
  await page.locator(".settings-tab", { hasText: "Appearance" }).click();
  await page.locator("body").click({ position: { x: 10, y: 10 } });
  check((await page.locator(".overlay").count()) === 0, "outside click closes settings");
  await page.screenshot({ path: `${shots}/app-light.png` });
  await page.locator("#open-settings").click();
  await page.locator(".seg button", { hasText: "Dark" }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await page.keyboard.press("Escape");
  check((await page.locator(".overlay").count()) === 0, "Esc closes settings");
  await page.screenshot({ path: `${shots}/app-dark.png` });
  const settingsCalls = await page.evaluate(() => window.__mock.calls.filter((c) => c.method === "settings.set").map((c) => c.params));
  check(settingsCalls.some((c) => c.key === "theme" && c.value === "light"), "settings.set theme light was sent");

  step = "workspace persistence";
  await page.waitForTimeout(800);
  const ws = await page.evaluate(() => [...window.__mock.workspaces.values()][0]);
  check(ws && ws.tabs.length === 4 && ws.active === "Projects/Quartz/Ideas.md", `workspace saved (${JSON.stringify(ws)})`);
  check(ws.expanded.includes("Projects/Quartz"), "expanded folders saved");
  // Re-open the vault through the welcome screen and check the restore (tabs, active note).
  await page.locator(".vault-btn").click();
  await page.waitForSelector(".recent-item");
  await page.locator(".recent-item .recent-open").first().click();
  await page.waitForSelector(".tab.active");
  check((await tabCount(page)) === 4, "tabs restored");
  check((await page.locator(".tab.active").getAttribute("data-path")) === "Projects/Quartz/Ideas.md", "active tab restored");

  // ---- Milestone 3: editing, saving, conflicts, file operations -------------------------------------
  const p3 = await newPage("?vault=1");
  const mock = (fn, arg) => p3.evaluate(fn, arg);
  const row = (path) => p3.locator(`#left .tnode[data-path="${path}"]`);
  const tab = (path) => p3.locator(`.tab[data-path="${path}"]`);
  const menuItems = () => p3.locator('.menu [role="menuitem"]').allInnerTexts().then((a) => a.map((t) => t.split("\n")[0].trim()));
  const status = () => p3.locator("#statusbar .sb-label").innerText();
  const typeAtEnd = async (text) => {
    await p3.locator(".cm-content").click();
    await p3.keyboard.press("Control+End");
    await p3.keyboard.type(text);
  };
  await p3.waitForSelector("#shell:not([hidden])");

  step = "edit and autosave";
  await row("Welcome.md").click();
  await p3.waitForFunction(() => document.querySelector(".cm-content")?.innerText.includes("Welcome to Quartz"));
  await typeAtEnd("\nAutosaved line.");
  await p3.waitForSelector('.tab[data-path="Welcome.md"].dirty', { timeout: 500 });
  check((await status()) === "Unsaved", `status is Unsaved while dirty (got ${await status()})`);
  await p3.screenshot({ path: `${shots}/dirty.png`, clip: { x: 300, y: 0, width: 700, height: 80 } });
  check(!(await mock(() => window.__mock.text("Welcome.md").includes("Autosaved line."))), "not written before the debounce");
  await p3.waitForFunction(() => window.__mock.text("Welcome.md").includes("Autosaved line."), null, { timeout: 3000 });
  await p3.waitForSelector('.tab[data-path="Welcome.md"]:not(.dirty)');
  await p3.waitForFunction(() => document.querySelector("#statusbar .sb-label")?.textContent === "Saved");
  check((await mock(() => window.__mock.calls.filter((c) => c.method === "note.write").length)) === 1, "one note.write for one burst of typing");
  await p3.screenshot({ path: `${shots}/editing.png` });

  step = "undo and search";
  await p3.keyboard.press("Control+z");
  await p3.waitForSelector('.tab[data-path="Welcome.md"].dirty');
  check(!(await p3.locator(".cm-content").innerText()).includes("Autosaved line."), "Ctrl+Z undid the typing");
  await p3.keyboard.press("Control+y");
  await p3.keyboard.press("Control+f");
  await p3.waitForSelector(".cm-search");
  await p3.keyboard.press("Escape");
  await p3.waitForFunction(() => !document.querySelector(".cm-search"));
  await p3.waitForFunction(() => window.__mock.text("Welcome.md").includes("Autosaved line."));
  await p3.waitForSelector('.tab[data-path="Welcome.md"]:not(.dirty)');

  step = "Ctrl+S";
  await typeAtEnd(" More.");
  await p3.keyboard.press("Control+s");
  await p3.waitForFunction(() => window.__mock.text("Welcome.md").endsWith(" More."), null, { timeout: 500 });
  await p3.waitForSelector('.tab[data-path="Welcome.md"]:not(.dirty)', { timeout: 500 });

  step = "save on tab switch";
  await typeAtEnd(" Switched.");
  await row("Inbox.md").click();
  await p3.waitForFunction(() => window.__mock.text("Welcome.md").endsWith(" Switched."), null, { timeout: 500 });

  step = "note.changed reloads a clean note";
  await p3.locator('.tab[data-path="Inbox.md"]').click();
  await p3.waitForFunction(() => document.querySelector(".cm-content")?.innerText.includes("Read the roadmap"));
  await mock(() => window.__mock.outside.write("Inbox.md", "# Inbox\n\nEdited by another program.\n"));
  await p3.waitForFunction(() => document.querySelector(".cm-content")?.innerText.includes("Edited by another program."), null, { timeout: 2000 });
  check((await status()) === "Reloaded from disk", `status says reloaded (got ${await status()})`);
  check((await tab("Inbox.md").getAttribute("class")).includes("dirty") === false, "reloaded note is not dirty");

  step = "conflict on save";
  await row("Getting started.md").click();
  await p3.waitForFunction(() => document.querySelector(".cm-content")?.innerText.includes("Open a folder as a vault"));
  await mock(() => window.__mock.outside.write("Getting started.md", "# Getting started\n\nDisk text that the UI has not seen.\n", { silent: true }));
  await typeAtEnd("\nMy local edit.");
  await p3.waitForSelector(".toast.warn", { timeout: 3000 });
  check((await p3.locator(".toast.warn").innerText()).includes("Getting started (conflict "), "toast names the conflict copy");
  await p3.waitForFunction(() => document.querySelector(".cm-content")?.innerText.includes("Disk text that the UI has not seen."));
  check(!(await p3.locator(".cm-content").innerText()).includes("My local edit."), "editor shows the disk text after a conflict");
  const copyPath = await mock(() => [...window.__mock.files.keys()].find((p) => p.startsWith("Getting started (conflict ")));
  check(!!copyPath && /^Getting started \(conflict \d{4}-\d\d-\d\d \d{4}\)\.md$/.test(copyPath), `conflict copy exists on disk (${copyPath})`);
  check((await mock((p) => window.__mock.text(p), copyPath)).includes("My local edit."), "conflict copy holds the local text");
  check((await mock(() => window.__mock.text("Getting started.md"))).includes("Disk text"), "disk file untouched by the conflicting save");
  await row(copyPath).waitFor();
  await p3.screenshot({ path: `${shots}/conflict-toast.png` });
  check((await status()) === "Reloaded from disk", "status after conflict");

  step = "conflict when changed on disk while dirty";
  await row("Projects/Overview.md").isVisible().catch(() => false);
  await p3.locator('#left .tnode.folder[data-path="Projects"]').click();
  await row("Projects/Overview.md").click();
  await p3.waitForFunction(() => document.querySelector(".cm-content")?.innerText.includes("A list of what is going on"));
  await typeAtEnd(" Local.");
  await mock(() => window.__mock.outside.write("Projects/Overview.md", "# Projects\n\nOutside wins.\n"));
  await p3.waitForFunction(() => document.querySelector(".cm-content")?.innerText.includes("Outside wins."), null, { timeout: 2000 });
  await p3.waitForFunction(() => [...window.__mock.files.keys()].some((p) => p.startsWith("Projects/Overview (conflict ")));
  check((await mock(() => window.__mock.text([...window.__mock.files.keys()].find((p) => p.startsWith("Projects/Overview (conflict "))))).includes("A list of what is going on. See [[Roadmap]] and [[Ideas]].\n Local."), "dirty edits kept in a conflict copy next to the note");

  step = "context menus";
  await row("Welcome.md").click({ button: "right" });
  await p3.waitForSelector(".menu");
  check(JSON.stringify(await menuItems()) === JSON.stringify(["Open in new tab", "Rename…", "Move to…", "Reveal in File Explorer", "Delete"]), "file menu items: " + JSON.stringify(await menuItems()));
  await p3.screenshot({ path: `${shots}/context-file.png` });
  await p3.keyboard.press("ArrowDown");
  check((await p3.evaluate(() => document.activeElement.textContent)).startsWith("Open in new tab"), "ArrowDown focuses the first item");
  await p3.keyboard.press("Escape");
  check((await p3.locator(".menu").count()) === 0, "Esc closes the menu");
  await p3.locator('#left .tnode.folder[data-path="Daily"]').click({ button: "right" });
  check(JSON.stringify(await menuItems()) === JSON.stringify(["New note", "New folder", "Rename…", "Move to…", "Reveal in File Explorer", "Delete"]), "folder menu items: " + JSON.stringify(await menuItems()));
  await p3.mouse.click(700, 500); // outside click closes
  check((await p3.locator(".menu").count()) === 0, "outside click closes the menu");
  await p3.locator("#left .tree").click({ button: "right", position: { x: 100, y: 600 } });
  check(JSON.stringify(await menuItems()) === JSON.stringify(["New note", "New folder"]), "empty area menu items: " + JSON.stringify(await menuItems()));
  await p3.keyboard.press("Escape");
  await tab("Welcome.md").click({ button: "right" });
  check(JSON.stringify(await menuItems()) === JSON.stringify(["Close", "Close others", "Close tabs to the right", "Copy path", "Reveal in File Explorer"]), "tab menu items: " + JSON.stringify(await menuItems()));
  await p3.screenshot({ path: `${shots}/context-tab.png` });
  await p3.locator('.menu [role="menuitem"]', { hasText: "Reveal in File Explorer" }).click();
  check((await mock(() => window.__mock.calls.filter((c) => c.method === "entry.reveal").map((c) => c.params.path))).includes("Welcome.md"), "entry.reveal called for the tab's path");
  await p3.locator(".cm-content").click({ button: "right" });
  check(JSON.stringify(await menuItems()) === JSON.stringify(["Cut", "Copy", "Paste", "Select all"]), "editor menu items: " + JSON.stringify(await menuItems()));
  await p3.locator('.menu [role="menuitem"]', { hasText: "Select all" }).click();
  check((await p3.evaluate(() => getSelection().toString().length)) > 20, "Select all selects the note");
  step = "tab menu actions";
  await tab("Welcome.md").click({ button: "right" });
  await p3.locator('.menu [role="menuitem"]', { hasText: "Close others" }).click();
  check((await tabCount(p3)) === 1, "Close others leaves one tab");
  await row("Inbox.md").click();
  await row("Getting started.md").click();
  await tab("Welcome.md").click({ button: "right" });
  await p3.locator('.menu [role="menuitem"]', { hasText: "Close tabs to the right" }).click();
  check((await tabCount(p3)) === 1, "Close tabs to the right leaves the first tab");
  await tab("Welcome.md").click({ button: "right" });
  await p3.locator(".menu .mi").first().click();
  check((await tabCount(p3)) === 0, "Close closes the tab");

  step = "rename via dialog";
  await row("Getting started.md").click();
  await p3.waitForSelector('.tab[data-path="Getting started.md"]');
  await row("Getting started.md").click({ button: "right" });
  await p3.locator('.menu [role="menuitem"]', { hasText: "Rename…" }).click();
  await p3.waitForSelector('.dialog[aria-label="Rename note"]');
  const sel = await p3.evaluate(() => { const i = document.querySelector("#ren-input"); return [i.value, i.selectionStart, i.selectionEnd]; });
  check(sel[0] === "Getting started.md" && sel[1] === 0 && sel[2] === "Getting started".length, "name preselected without extension: " + JSON.stringify(sel));
  await p3.screenshot({ path: `${shots}/rename.png` });
  await p3.keyboard.type("Inbox");
  await p3.keyboard.press("Enter");
  await p3.waitForSelector(".dlg-err:not([hidden])");
  check((await p3.locator(".dialog .dlg-err").innerText()).includes("already exists"), "rename onto an existing name shows the error");
  check((await p3.locator("#ren-input").count()) === 1, "dialog stays open on error");
  await p3.locator("#ren-input").fill("Start here.md");
  await p3.keyboard.press("Enter");
  await p3.waitForFunction(() => !document.querySelector(".overlay"));
  await row("Start here.md").waitFor();
  check((await row("Getting started.md").count()) === 0, "old name gone from the tree");
  check((await tab("Start here.md").count()) === 1 && (await tabCount(p3)) === 1, "tab follows the rename");
  check((await p3.locator(".tab.active").getAttribute("data-path")) === "Start here.md", "renamed tab is active");
  check((await p3.locator(".cm-content").innerText()).includes("Disk text that the UI has not seen."), "editor still shows the note after the rename");
  await p3.keyboard.press("Escape");
  await row("Start here.md").focus();
  await p3.keyboard.press("F2");
  await p3.waitForSelector('.dialog[aria-label="Rename note"]');
  await p3.keyboard.press("Escape");
  check((await p3.locator(".overlay").count()) === 0, "Esc cancels the rename dialog");

  step = "drag and drop";
  await p3.locator('#left .tnode.folder[data-path="Daily"]').click();
  await row("Inbox.md").click();
  await p3.waitForSelector('.tab[data-path="Inbox.md"].active');
  const from = await row("Inbox.md").boundingBox();
  const to = await p3.locator('#left .tnode.folder[data-path="Daily"]').boundingBox();
  await p3.mouse.move(from.x + 40, from.y + from.height / 2);
  await p3.mouse.down();
  await p3.mouse.move(from.x + 50, from.y + 40, { steps: 4 });
  await p3.mouse.move(to.x + 60, to.y + to.height / 2, { steps: 8 });
  await p3.waitForSelector('#left .tnode.folder[data-path="Daily"].drop');
  await p3.screenshot({ path: `${shots}/drag.png` });
  await p3.mouse.up();
  await row("Daily/Inbox.md").waitFor();
  check((await row("Inbox.md").count()) === 0, "note left the vault root");
  check((await tab("Daily/Inbox.md").count()) === 1 && (await tab("Inbox.md").count()) === 0, "tab path updated after the move");
  check((await p3.locator(".tab.active").getAttribute("data-path")) === "Daily/Inbox.md", "moved tab still active");
  check((await mock(() => window.__mock.files.has("Daily/Inbox.md"))), "mock has the moved file");
  // Invalid target: a folder onto its own child is refused visually and nothing moves.
  await p3.locator('#left .tnode.folder[data-path="Projects/Quartz"]').waitFor();
  const proj = await p3.locator('#left .tnode.folder[data-path="Projects"]').boundingBox();
  const child = await p3.locator('#left .tnode.folder[data-path="Projects/Quartz"]').boundingBox();
  await p3.mouse.move(proj.x + 60, proj.y + proj.height / 2);
  await p3.mouse.down();
  await p3.mouse.move(proj.x + 70, proj.y + 8, { steps: 3 });
  await p3.mouse.move(child.x + 60, child.y + child.height / 2, { steps: 6 });
  await p3.waitForSelector('#left .tnode.folder[data-path="Projects/Quartz"].drop-bad');
  await p3.mouse.up();
  check((await p3.locator("#left .drop, #left .drop-bad").count()) === 0, "drop highlight cleared");
  check((await p3.locator('#left .tnode.folder[data-path="Projects/Quartz"]').count()) === 1, "folder was not moved into itself");
  // Drop on the empty area moves to the root.
  await row("Daily/Inbox.md").dragTo(p3.locator("#left .tree"), { targetPosition: { x: 100, y: 650 } });
  await row("Inbox.md").waitFor();

  step = "move to dialog";
  await row("Inbox.md").click({ button: "right" });
  await p3.locator('.menu [role="menuitem"]', { hasText: "Move to…" }).click();
  await p3.waitForSelector('.dialog[aria-label^="Move"]');
  check((await p3.locator('.dialog [role="option"]').count()) >= 4, "folder picker lists the folders");
  await p3.keyboard.type("quartz");
  await p3.keyboard.press("Enter");
  await p3.waitForFunction(() => !document.querySelector(".overlay"));
  await row("Projects/Quartz/Inbox.md").waitFor();
  check((await tab("Projects/Quartz/Inbox.md").count()) === 1, "tab follows Move to…");

  step = "delete";
  await row("Projects/Quartz/Inbox.md").click({ button: "right" });
  await p3.locator('.menu [role="menuitem"]', { hasText: "Delete" }).click();
  await p3.waitForSelector('.dialog[aria-label="Delete"]');
  check((await p3.locator(".dialog").innerText()).includes("Move ‘Inbox’ to the vault’s trash?"), "confirm text: " + (await p3.locator(".dialog").innerText()));
  await p3.keyboard.press("Enter");
  await p3.waitForFunction(() => !document.querySelector(".overlay"));
  check((await row("Projects/Quartz/Inbox.md").count()) === 0, "deleted note gone from the tree");
  check((await tab("Projects/Quartz/Inbox.md").count()) === 0, "deleted note's tab closed");
  check((await mock(() => [...window.__mock.trash.keys()])).includes(".trash/Projects/Quartz/Inbox.md"), "note is in the mock trash");

  step = "new note, Ctrl+N and new folder";
  await row("Welcome.md").click();
  await p3.keyboard.press("Control+n");
  await p3.waitForSelector('.dialog[aria-label="Rename note"]');
  await p3.waitForSelector('.tab[data-path="Untitled.md"]');
  check((await p3.locator("#ren-input").inputValue()) === "Untitled.md", "new note is Untitled.md");
  check((await tab("Untitled.md").count()) === 1, "new note is open in a tab");
  await p3.keyboard.type("Fresh idea");
  await p3.keyboard.press("Enter");
  await p3.waitForFunction(() => !document.querySelector(".overlay"));
  await row("Fresh idea.md").waitFor();
  check((await p3.locator(".tab.active").getAttribute("data-path")) === "Fresh idea.md", "renamed new note is active");
  await p3.locator("#new-note").click();
  await p3.waitForSelector('.dialog[aria-label="Rename note"]');
  await p3.keyboard.press("Escape");
  check((await row("Untitled.md").count()) === 1, "header button creates Untitled.md");
  await p3.locator("#new-folder").click();
  await p3.waitForSelector('.dialog[aria-label="Rename folder"]');
  await p3.keyboard.type("Archive");
  await p3.keyboard.press("Enter");
  await p3.waitForSelector('#left .tnode.folder[data-path="Archive"]');
  await p3.locator('#left .tnode.folder[data-path="Daily"]').click({ button: "right" });
  await p3.locator('.menu [role="menuitem"]', { hasText: "New note" }).click();
  await p3.waitForSelector('.dialog[aria-label="Rename note"]');
  await p3.keyboard.press("Escape");
  check((await p3.locator(".tab.active").getAttribute("data-path")).startsWith("Daily/Untitled"), "folder menu creates the note inside the folder");

  step = "tree.changed from outside";
  await p3.locator('#left .tnode.folder[data-path="Daily"]').waitFor();
  await mock(() => window.__mock.outside.write("Brand new.md", "hi"));
  await row("Brand new.md").waitFor({ timeout: 2000 });
  await row("Daily/2026-12-03.md").click();
  await p3.waitForSelector('.tab[data-path="Daily/2026-12-03.md"].active');
  await mock(() => window.__mock.outside.remove("Daily/2026-12-03.md"));
  await p3.waitForFunction(() => !document.querySelector('.tab[data-path="Daily/2026-12-03.md"]'), null, { timeout: 2000 });
  check((await row("Daily/2026-12-03.md").count()) === 0, "outside delete removes the row and closes the clean tab");
  await row("Daily/2026-12-04.md").click();
  await typeAtEnd(" Unsaved at delete.");
  await mock(() => window.__mock.outside.remove("Daily/2026-12-04.md"));
  await p3.waitForSelector('.tab[data-path="Daily/2026-12-04.md"].deleted', { timeout: 2000 });
  check((await status()) === "Deleted on disk" || (await status()) === "Saving…" || (await status()).startsWith("Save failed"), "dirty deleted note stays open with a deleted state: " + (await status()));
  await p3.context().close();

  // ---- Milestone 4: live preview, editing helpers, folding, outline ---------------------------------
  const p4 = await newPage("?vault=1");
  await p4.waitForSelector("#shell:not([hidden])");
  // Runs fn(view, cm, arg) in the page, with the editor's view and the CodeMirror module.
  const inView = (fn, arg) => p4.evaluate(async ({ src, arg }) => {
    const cm = await import("/vendor/codemirror.js");
    const view = cm.EditorView.findFromDOM(document.querySelector(".cm-editor"));
    return (0, eval)("(" + src + ")")(view, cm, arg);
  }, { src: fn.toString(), arg });
  const docText = () => inView((v) => v.state.doc.toString());
  const cursorAt = (needle, offset = 0) => inView((v, cm, a) => {
    const pos = v.state.doc.toString().indexOf(a.needle) + a.offset;
    if (pos < a.offset) throw new Error("not in the note: " + a.needle);
    v.dispatch({ selection: { anchor: pos }, effects: cm.EditorView.scrollIntoView(pos, { y: "center" }) });
  }, { needle, offset });
  const cursorAtEnd = () => inView((v) => v.dispatch({ selection: { anchor: v.state.doc.length } }));
  const lineText = (sel) => p4.locator(sel).first().innerText();
  const settle = (ms = 150) => p4.waitForTimeout(ms);
  const open = async (path) => {
    await p4.locator(`#left .tnode[data-path="${path}"]`).click();
    await p4.waitForSelector(`.tab.active[data-path="${path}"]`);
    await p4.waitForFunction(() => document.querySelector(".cm-content"));
    await settle(300);
  };

  step = "live preview: markup hides off the cursor and shows on it";
  await open("Formatting.md");
  await cursorAtEnd();
  await settle();
  check((await lineText(".cm-h1")) === "Formatting", "heading hides its # off the cursor: " + (await lineText(".cm-h1")));
  const fs1 = await p4.locator(".cm-h1").evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  const fsBody = await p4.locator(".cm-content").evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  check(Math.abs(fs1 / fsBody - 1.75) < 0.05, `h1 is 1.75x the body size (${fs1} / ${fsBody})`);
  const para = p4.locator(".cm-line", { hasText: "Live preview renders" });
  let ptext = await para.innerText();
  check(!ptext.includes("**") && !ptext.includes("~~") && !ptext.includes("](https") && !ptext.includes("[["), "paragraph markup hidden: " + ptext);
  check(ptext.startsWith("Live preview renders italics, bold, strikethrough, inline code"), "paragraph reads as rendered text: " + ptext);
  await cursorAt("**bold**", 4);
  await settle();
  check((await p4.locator(".cm-line", { hasText: "Live preview renders" }).innerText()).includes("**bold**"), "bold markers show with the cursor inside");
  check(!(await p4.locator(".cm-line", { hasText: "Live preview renders" }).innerText()).includes("](https"), "the link stays rendered while the cursor is in the bold");
  await cursorAt("Colibri project", 3);
  await settle();
  ptext = await p4.locator(".cm-line", { hasText: "Live preview renders" }).innerText();
  check(ptext.includes("[the Colibri project](https://github.com/jalatodeguerra/Colibri)"), "link markup shows with the cursor in the link: " + ptext);
  await cursorAt("# Formatting", 4);
  await settle();
  check((await lineText(".cm-h1")) === "# Formatting", "heading shows its # on the cursor line");
  await cursorAtEnd();
  await settle();
  check((await p4.locator(".cm-bullet").count()) >= 4, "bullets are dots");

  step = "live preview: task checkboxes toggle the text";
  check((await p4.locator(".cm-task-box").count()) === 3, "three checkboxes: " + (await p4.locator(".cm-task-box").count()));
  check((await p4.locator(".cm-task-box.done").count()) === 1, "one is checked");
  await p4.locator(".cm-task-box:not(.done)").first().click();
  await settle();
  check((await docText()).includes("- [x] Write the first note"), "clicking the box wrote [x]");
  check((await p4.locator(".cm-task-box.done").count()) === 2, "box shows as done");
  await p4.locator(".cm-task-box.done").first().click();
  await settle();
  check((await docText()).includes("- [ ] Write the first note"), "clicking again wrote [ ]");
  check((await p4.locator('.tab.active.dirty, .tab[data-path="Formatting.md"].dirty').count()) === 1, "toggling marks the note dirty");

  step = "live preview: callouts";
  // The page only draws what is on screen: scroll to each callout in turn.
  let icons = 0;
  for (const type of ["note", "tip", "info", "warning", "danger", "success", "question"]) {
    await cursorAt(`> [!${type}]`);
    await cursorAtEnd();
    await settle();
    check((await p4.locator(`.cm-callout-${type}`).count()) >= 1, `callout of type ${type} is drawn`);
    icons += await p4.locator(`.cm-callout-${type} .cm-callout-icon svg`).count();
  }
  check(icons >= 7, "callouts have icons");
  await cursorAt("> [!note] A callout");
  await cursorAtEnd();
  await settle();
  check((await p4.locator(".cm-callout-titleline", { hasText: "A callout" }).count()) === 1, "title line shows the title");
  check(!(await p4.locator(".cm-callout-titleline", { hasText: "A callout" }).innerText()).includes("[!"), "the [!note] markup is hidden");
  check((await p4.locator(".cm-callout-fallback", { hasText: "Info" }).count()) === 1, "a callout without a title shows its type");
  check((await p4.locator(".cm-callout-note").first().evaluate((e) => getComputedStyle(e).backgroundColor)) !== "rgba(0, 0, 0, 0)", "callout has a background");
  // [!question]- starts folded: its body is not on the page; the arrow opens it.
  await cursorAt("[!question]- Is this");
  await cursorAtEnd();
  await settle();
  check(!(await p4.locator(".cm-content").innerText()).includes("starts folded"), "a callout written [!question]- starts folded");
  check((await p4.locator(".fold.on").count()) >= 1, "its arrow shows the folded state");
  await p4.locator(".cm-callout-question").first().hover();
  await p4.locator(".cm-callout-question .fold").first().click();
  await settle();
  check((await p4.locator(".cm-content").innerText()).includes("starts folded"), "the arrow unfolds the callout");

  step = "live preview: code blocks";
  await cursorAt("fn word_count");
  await cursorAtEnd();
  await settle(400);
  check((await p4.locator(".cm-fence-label", { hasText: "colibri" }).count()) === 1, "language label shown");
  const codeLine = p4.locator(".cm-line.cm-codeblock", { hasText: "word_count" }).first();
  check((await codeLine.evaluate((e) => getComputedStyle(e).backgroundColor)) !== "rgba(0, 0, 0, 0)", "code block has a background");
  await p4.waitForFunction(() => [...document.querySelectorAll(".cm-line.cm-codeblock")].some((l) => l.textContent.includes("word_count") && l.querySelectorAll("span[class]").length >= 3), null, { timeout: 4000 });
  const colours = await p4.evaluate(() => {
    const line = [...document.querySelectorAll(".cm-line.cm-codeblock")].find((l) => l.textContent.includes("word_count"));
    return [...line.querySelectorAll("span[class]")].map((s) => getComputedStyle(s).color);
  });
  check(new Set(colours).size >= 2, "colibri tokens have different colours: " + JSON.stringify(colours));
  check(await p4.locator(".cm-line.cm-codeblock span[class]", { hasText: "fn" }).first().evaluate((e) => getComputedStyle(e).color) === "rgb(196, 167, 231)", "keywords use the keyword colour");
  const interp = await p4.evaluate(() => [...document.querySelectorAll(".cm-line.cm-codeblock")].find((l) => l.textContent.includes("literal braces")).innerHTML);
  check(interp.split("<span").length > 8, "a string with {} holes is split into tokens");
  await cursorAt("```js", 3);
  await settle();
  check((await p4.locator(".cm-line", { hasText: "```js" }).count()) === 1, "the fence shows raw on the cursor line");
  await cursorAt("const greet");
  await settle(500);
  check((await p4.locator(".cm-line.cm-codeblock", { hasText: "const greet" }).locator("span[class]").count()) >= 3, "js block is highlighted (loaded lazily)");

  step = "live preview: tables";
  await cursorAt("| Feature");
  await cursorAtEnd();
  await settle();
  check((await p4.locator("table.cm-table").count()) === 1, "table drawn as a grid");
  check((await p4.locator("table.cm-table tr").count()) === 4, "grid has header + 3 rows");
  check((await p4.locator("table.cm-table th").first().innerText()) === "Feature", "header cell text");
  check((await p4.locator("table.cm-table strong", { hasText: "Live preview" }).count()) === 1, "inline bold renders in a cell");
  check((await p4.locator("table.cm-table th").nth(1).evaluate((e) => e.style.textAlign)) === "center", "column alignment from the delimiter row");
  check(!(await p4.locator(".cm-content").innerText()).includes("| --- |"), "no raw table text while the cursor is outside");
  await p4.locator("table.cm-table td", { hasText: "Quick switcher" }).click();
  await settle();
  check((await p4.locator("table.cm-table").count()) === 0, "table is raw once the cursor is inside");
  check((await p4.locator(".cm-table-raw").count()) === 5, "raw table lines are shown (5)");
  await cursorAtEnd();
  await settle();
  check((await p4.locator("table.cm-table").count()) === 1, "table is drawn again when the cursor leaves");

  step = "live preview: images";
  await cursorAt("## Folding");
  await settle();
  await p4.waitForFunction(() => [...document.querySelectorAll(".cm-image img")].length === 2 && [...document.querySelectorAll(".cm-image img")].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 4000 });
  check((await p4.locator(".cm-image img").count()) === 2, "two images drawn");
  check((await p4.locator(".cm-image img").first().evaluate((i) => i.naturalWidth)) > 0, "image loaded (naturalWidth)");
  check(!(await p4.locator(".cm-content").innerText()).includes("Attachments/quartz.png"), "the image markup is replaced by the picture");
  await p4.locator(".cm-image img").first().click();
  await settle();
  check((await p4.locator(".cm-line", { hasText: "![Quartz facets](Attachments/quartz.png)" }).count()) === 1, "clicking an image shows its source line");
  check((await p4.locator(".cm-image img").count()) === 2, "the picture stays under the source line");
  await cursorAtEnd();

  step = "live preview: links, Ctrl+click";
  await cursorAtEnd();
  await cursorAt("Live preview renders");
  await cursorAtEnd();
  await settle();
  await inView((v) => v.dispatch({ selection: { anchor: v.state.doc.length } }));
  await p4.evaluate(() => document.querySelector(".cm-scroller").scrollTop = 0);
  await settle();
  const web = p4.locator(".cm-link[data-url*='github.com']").first();
  await web.click({ modifiers: ["Control"] });
  await settle();
  check((await mockCalls(p4, "app.open_url")).some((c) => c.url === "https://github.com/jalatodeguerra/Colibri"), "Ctrl+click on a web link calls app.open_url");
  check((await p4.locator(".cm-h1").innerText()) === "Formatting", "Ctrl+click does not move the cursor into the heading");
  await p4.locator(".cm-link[data-url*='github.com']").first().click();
  check((await mockCalls(p4, "app.open_url")).length === 1, "a plain click does not open the link");
  await cursorAtEnd();
  await p4.evaluate(() => document.querySelector(".cm-scroller").scrollTop = 0);
  await settle();
  check((await p4.locator(".cm-wikilink-missing").count()) === 1, "a link to a missing note is styled as missing");
  const nTabs = await tabCount(p4);
  await p4.locator(".cm-wikilink-missing").click({ modifiers: ["Control"] });
  await settle();
  await p4.waitForSelector('.tab.active[data-path="Quick capture.md"]');
  check((await tabCount(p4)) === nTabs + 1, "Ctrl+click on a missing note's link creates and opens the note");
  check(await p4.evaluate(() => window.__mock.files.has("Quick capture.md")), "the missing note now exists in the vault");
  await open("Formatting.md");
  await p4.evaluate(() => document.querySelector(".cm-scroller").scrollTop = 0);
  await settle();
  check((await p4.locator(".cm-wikilink-missing").count()) === 0, "the created note's link is no longer styled as missing");
  await p4.locator(".cm-wikilink:not(.cm-wikilink-missing)", { hasText: "Welcome" }).first().click({ modifiers: ["Control"] });
  await p4.waitForSelector('.tab.active[data-path="Welcome.md"]');
  check((await tabCount(p4)) === nTabs + 2, "Ctrl+click on [[Welcome]] opens that note");
  await open("Formatting.md");

  step = "folding";
  await cursorAtEnd();
  await p4.evaluate(() => document.querySelector(".cm-scroller").scrollTop = 0);
  await settle();
  const listsHeading = p4.locator(".cm-line.cm-h2", { hasText: "Lists and tasks" });
  await listsHeading.hover();
  await settle(250); // the arrow fades in
  check((await listsHeading.locator(".fold").evaluate((e) => getComputedStyle(e).opacity)) === "1", "fold arrow is visible on hover");
  check((await p4.locator(".cm-line.cm-h2", { hasText: "Quotes and callouts" }).locator(".fold").evaluate((e) => getComputedStyle(e).opacity)) === "0", "fold arrow is hidden when not hovering");
  await listsHeading.locator(".fold").click();
  await settle();
  check(!(await p4.locator(".cm-content").innerText()).includes("Numbered lists"), "folding a heading hides its section");
  check((await p4.locator(".cm-line.cm-h2", { hasText: "Quotes and callouts" }).count()) === 1, "the next heading stays");
  check((await p4.locator(".cm-fold-chip").count()) >= 1, "a placeholder marks the fold");
  await p4.locator(".cm-line.cm-h2", { hasText: "Lists and tasks" }).locator(".fold").click();
  await settle();
  check((await p4.locator(".cm-content").innerText()).includes("Numbered lists"), "unfolding shows the section again");
  // A list item with children and a code block fold too.
  await p4.locator(".cm-line", { hasText: "A bullet list" }).hover();
  await p4.locator(".cm-line", { hasText: "A bullet list" }).locator(".fold").click();
  await settle();
  check(!(await p4.locator(".cm-content").innerText()).includes("with a nested item"), "a list item folds its nested items");
  await p4.locator(".cm-line", { hasText: "A bullet list" }).locator(".fold").click();
  await settle();
  await cursorAt("```colibri");
  await settle();
  await p4.locator(".cm-line", { hasText: "```colibri" }).locator(".fold").click({ force: true });
  await settle();
  check(!(await p4.locator(".cm-content").innerText()).includes("word_count"), "a code block folds");
  await p4.locator(".cm-line", { hasText: "```colibri" }).locator(".fold").click({ force: true });
  await cursorAtEnd();

  step = "outline";
  const items = p4.locator(".outline-item");
  await p4.waitForFunction(() => document.querySelectorAll(".outline-item").length === 8);
  check(JSON.stringify(await items.allInnerTexts()) === JSON.stringify(["Formatting", "Lists and tasks", "Quotes and callouts", "Code", "Table", "Images", "Folding", "A subsection"]), "outline lists the headings: " + JSON.stringify(await items.allInnerTexts()));
  const pads = await items.evaluateAll((els) => els.map((e) => parseFloat(e.style.paddingLeft)));
  check(pads[0] < pads[1] && pads[6] < pads[7], "outline items are indented by level: " + pads);
  await cursorAt("## Images", 3);
  await settle();
  check((await p4.locator('.outline-item[aria-current]').innerText()) === "Images", "the heading holding the cursor is highlighted");
  await items.nth(3).click(); // "Code"
  await settle(300);
  check((await p4.locator('.outline-item[aria-current]').innerText()) === "Code", "clicking an item moves the cursor there");
  check(await p4.locator(".cm-line.cm-h2", { hasText: /^(## )?Code$/ }).isVisible(), "and scrolls the heading into view");
  const top = await p4.locator(".cm-line.cm-h2", { hasText: /^(## )?Code$/ }).evaluate((e) => e.getBoundingClientRect().top - document.querySelector(".cm-scroller").getBoundingClientRect().top);
  check(top < 200, "the heading is near the top of the editor: " + top);
  await p4.screenshot({ path: `${shots}/outline.png` });

  step = "screenshots";
  await open("Formatting.md");
  await cursorAtEnd();
  await p4.evaluate(() => document.querySelector(".cm-scroller").scrollTop = 0);
  await settle(300);
  await p4.screenshot({ path: `${shots}/preview-dark.png` });
  await p4.evaluate(() => document.querySelector(".cm-scroller").scrollTop = 700);
  await settle(300);
  await p4.screenshot({ path: `${shots}/preview-dark-2.png` });
  await p4.evaluate(() => document.querySelector(".cm-scroller").scrollTop = 1650);
  await settle(500);
  await p4.screenshot({ path: `${shots}/preview-dark-3.png` });
  await p4.locator("#open-settings").click();
  await p4.locator(".seg button", { hasText: "Light" }).click();
  await p4.keyboard.press("Escape");
  await p4.evaluate(() => document.querySelector(".cm-scroller").scrollTop = 0);
  await settle(400);
  await p4.screenshot({ path: `${shots}/preview-light.png` });
  await p4.evaluate(() => document.querySelector(".cm-scroller").scrollTop = 700);
  await settle(300);
  await p4.screenshot({ path: `${shots}/preview-light-2.png` });
  await p4.locator("#open-settings").click();
  await p4.locator(".seg button", { hasText: "Dark" }).click();
  await p4.keyboard.press("Escape");

  step = "live preview off shows the raw markup";
  await p4.evaluate(() => document.querySelector(".cm-scroller").scrollTop = 0);
  await p4.locator("#open-settings").click();
  await p4.locator(".settings-tab", { hasText: "Editor" }).click();
  check((await p4.locator('.switch[aria-label="Live preview"]').getAttribute("aria-checked")) === "true", "Live preview is on by default");
  await p4.locator('.switch[aria-label="Live preview"]').click();
  await p4.waitForFunction(() => document.querySelector(".cm-editor.cm-source"));
  await p4.keyboard.press("Escape");
  await settle(300);
  check((await lineText(".cm-line")) === "# Formatting", "source mode shows the # : " + (await lineText(".cm-line")));
  check((await p4.locator(".cm-content").innerText()).includes("**bold**"), "source mode shows **bold**");
  check((await p4.locator("table.cm-table, .cm-callout, .cm-task-box, .cm-image").count()) === 0, "no rendered widgets in source mode");
  check((await p4.locator("#statusbar").innerText()).includes("Source mode"), "status bar says Source mode");
  check((await mockCalls(p4, "settings.set")).some((c) => c.key === "live_preview" && c.value === false), "settings.set live_preview false was sent");
  check((await p4.locator(".cm-line .cm-link, .cm-line span[class]").count()) > 3, "syntax is still coloured");
  await p4.screenshot({ path: `${shots}/source-mode.png` });
  await p4.locator("#open-settings").click();
  await p4.locator(".settings-tab", { hasText: "Editor" }).click();
  await p4.locator('.switch[aria-label="Live preview"]').click();
  await p4.waitForFunction(() => document.querySelector(".cm-editor.cm-live"));
  await p4.keyboard.press("Escape");
  await settle(300);

  step = "editing helpers: slash menu";
  await p4.evaluate(() => window.__mock.outside.write("Scratch.md", "# Scratch\n\n"));
  await p4.locator('#left .tnode[data-path="Scratch.md"]').waitFor({ timeout: 3000 });
  await open("Scratch.md");
  await p4.locator(".cm-content").click();
  await p4.keyboard.press("Control+End");
  await p4.keyboard.type("/");
  await p4.waitForSelector(".cm-tooltip-autocomplete li");
  const slashLabels = await p4.locator(".cm-tooltip-autocomplete li .cm-completionLabel").allInnerTexts();
  check(JSON.stringify(slashLabels) === JSON.stringify(["Heading 1", "Heading 2", "Heading 3", "Task", "Bullet list", "Numbered list", "Table", "Code block", "Quote", "Callout", "Divider", "Today's date"]), "slash menu entries: " + JSON.stringify(slashLabels));
  await p4.screenshot({ path: `${shots}/slash-menu.png` });
  await p4.keyboard.type("tab");
  await p4.waitForFunction(() => document.querySelectorAll(".cm-tooltip-autocomplete li").length === 1);
  await settle(120); // CodeMirror ignores Enter for 75 ms after the list changes
  await p4.keyboard.press("Enter");
  await settle();
  let doc = await docText();
  check(doc.includes("| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |"), "slash Table inserts a 3x2 template: " + JSON.stringify(doc));
  check(!doc.includes("/"), "the slash text is replaced");
  check(await inView((v) => v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to)) === "Column 1", "the first header cell is selected");
  await p4.keyboard.press("Control+End");
  await p4.keyboard.press("Enter");
  await p4.keyboard.press("Enter");
  await p4.keyboard.type("/call");
  await p4.waitForFunction(() => document.querySelectorAll(".cm-tooltip-autocomplete li").length === 1);
  await settle(120); // CodeMirror ignores Enter for 75 ms after the list changes
  await p4.keyboard.press("Enter");
  await settle();
  doc = await docText();
  check(doc.endsWith("> [!note] Title\n> "), "slash Callout inserts a callout: " + JSON.stringify(doc.slice(-30)));
  check(await inView((v) => v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to)) === "Title", "the callout title is selected");
  await p4.keyboard.press("Control+End");
  await p4.keyboard.press("Enter");
  await p4.keyboard.press("Enter");
  await p4.keyboard.press("Enter");
  await p4.keyboard.type("/date");
  await p4.waitForFunction(() => document.querySelectorAll(".cm-tooltip-autocomplete li").length === 1);
  await settle(120);
  await p4.keyboard.press("Enter");
  const d = new Date();
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  check((await docText()).trimEnd().endsWith(ymd), "slash Today's date inserts " + ymd);
  await p4.keyboard.type(" see a/b");
  check(!(await p4.locator(".cm-tooltip-autocomplete").count()), "a slash inside a line does not open the menu");

  step = "editing helpers: code fence languages";
  await p4.keyboard.press("Control+End");
  await p4.keyboard.press("Enter");
  await p4.keyboard.press("Enter");
  await p4.keyboard.type("```");
  await p4.waitForSelector(".cm-tooltip-autocomplete li");
  const langs = await p4.locator(".cm-tooltip-autocomplete li .cm-completionLabel").allInnerTexts();
  check(langs[0] === "colibri" && langs.includes("js") && langs.includes("python"), "language list starts with colibri: " + JSON.stringify(langs.slice(0, 5)));
  doc = await docText();
  check(doc.endsWith("```\n\n```"), "typing ``` also writes the closing fence: " + JSON.stringify(doc.slice(-20)));
  await settle(120);
  await p4.keyboard.press("Enter");
  await settle();
  doc = await docText();
  check(doc.endsWith("```colibri\n\n```"), "accepting inserts the language: " + JSON.stringify(doc.slice(-24)));
  await p4.keyboard.type("let x = 1");
  check((await docText()).endsWith("```colibri\nlet x = 1\n```"), "the cursor is inside the block");
  await p4.keyboard.press("Control+End");

  step = "editing helpers: pairs, tasks, lists";
  await p4.keyboard.press("Enter");
  await p4.keyboard.press("Enter");
  await p4.keyboard.type("[[");
  check((await docText()).endsWith("\n[[]]"), "[[ closes with ]]: " + JSON.stringify((await docText()).slice(-8)));
  await p4.keyboard.type("Note]]");
  check((await docText()).endsWith("\n[[Note]]"), "typing ]] overtypes the closing brackets: " + JSON.stringify((await docText()).slice(-10)));
  await p4.keyboard.press("Enter");
  await p4.keyboard.type("a (b [c");
  check((await docText()).endsWith("\na (b [c])"), "( and [ close themselves: " + JSON.stringify((await docText()).slice(-12)));
  await p4.keyboard.type("]");
  await p4.keyboard.type(")");
  check((await docText()).endsWith("\na (b [c])"), "pairs are overtyped: " + JSON.stringify((await docText()).slice(-12)));
  await p4.keyboard.press("Enter");
  await p4.keyboard.type("**bold");
  check((await docText()).endsWith("\n**bold**"), "** closes with **: " + JSON.stringify((await docText()).slice(-10)));
  await p4.keyboard.type("**");
  check((await docText()).endsWith("\n**bold**") && !(await docText()).endsWith("****"), "typing ** overtypes: " + JSON.stringify((await docText()).slice(-12)));
  await p4.keyboard.type(" and `code");
  check((await docText()).endsWith("**bold** and `code`"), "backtick closes: " + JSON.stringify((await docText()).slice(-20)));
  await p4.keyboard.type("`");
  check((await docText()).endsWith("**bold** and `code`") && !(await docText()).endsWith("``"), "backtick is overtyped");
  await p4.keyboard.press("Enter");
  await p4.keyboard.press("Enter");
  await p4.keyboard.type("- [");
  check((await docText()).endsWith("\n- [ ] "), "- [ completes to - [ ] : " + JSON.stringify((await docText()).slice(-8)));
  await p4.keyboard.type("first");
  await p4.keyboard.press("Enter");
  check((await docText()).endsWith("- [ ] first\n- [ ] "), "Enter continues a task: " + JSON.stringify((await docText()).slice(-20)));
  await p4.keyboard.press("Enter");
  check((await docText()).endsWith("- [ ] first\n"), "Enter on an empty task exits the list: " + JSON.stringify((await docText()).slice(-20)));
  // Tab outside a list types a tab where the cursor is and keeps focus in the editor.
  await p4.keyboard.type("plain");
  await p4.keyboard.press("Tab");
  check((await docText()).endsWith("plain\t"), "Tab on a plain line inserts a tab: " + JSON.stringify((await docText()).slice(-8)));
  check(await p4.evaluate(() => !!document.activeElement?.closest(".cm-editor")), "Tab keeps focus in the editor");
  await p4.keyboard.press("Shift+Tab");
  await p4.keyboard.press("Backspace");
  await p4.keyboard.press("Backspace");
  await p4.keyboard.press("Backspace");
  await p4.keyboard.press("Backspace");
  await p4.keyboard.press("Backspace");
  await p4.keyboard.press("Backspace");
  await p4.keyboard.type("\nSome text.\n\n- one");
  await p4.keyboard.press("Enter");
  check((await docText()).endsWith("- one\n- "), "Enter continues a bullet list");
  await p4.keyboard.type("two");
  await p4.keyboard.press("Tab");
  check((await docText()).endsWith("- one\n  - two"), "Tab indents a list item: " + JSON.stringify((await docText()).slice(-16)));
  await p4.keyboard.press("Enter");
  check((await docText()).endsWith("  - two\n  - "), "Enter keeps the nesting");
  await p4.keyboard.press("Shift+Tab");
  check((await docText()).endsWith("  - two\n- "), "Shift+Tab outdents: " + JSON.stringify((await docText()).slice(-16)));
  await p4.keyboard.press("Enter");
  await p4.keyboard.press("Enter");
  await p4.keyboard.type("1. x");
  await p4.keyboard.press("Enter");
  check((await docText()).endsWith("1. x\n2. "), "Enter continues a numbered list");
  await p4.keyboard.press("Enter");
  await p4.keyboard.press("Enter");
  await p4.keyboard.type("> quoted");
  await p4.keyboard.press("Enter");
  check((await docText()).endsWith("> quoted\n> "), "Enter continues a quote");
  await p4.keyboard.press("Enter");
  check(!(await docText()).endsWith("> quoted\n> "), "Enter on an empty quote line leaves the quote");

  step = "outline updates while typing";
  await open("Scratch.md");
  await p4.locator(".cm-content").click();
  await p4.keyboard.press("Control+End");
  await p4.keyboard.press("Enter");
  await p4.keyboard.press("Enter");
  await p4.keyboard.type("## Brand new");
  check((await p4.locator(".outline-item", { hasText: "Brand new" }).count()) === 0, "the outline waits for a pause in typing");
  await p4.waitForSelector(".outline-item >> text=Brand new", { timeout: 2000 });
  check((await p4.locator('.outline-item[aria-current]').innerText()) === "Brand new", "the new heading holds the cursor");
  await open("Welcome.md");
  check((await p4.locator(".outline-item").first().innerText()) === "Welcome to Quartz", "the outline follows the active note");
  await p4.locator('.tab[data-path="Scratch.md"] .tab-close').click();
  await p4.locator('.tab[data-path="Welcome.md"] .tab-close').click();
  await p4.locator('.tab[data-path="Formatting.md"] .tab-close').click();
  await p4.locator('.tab[data-path="Quick capture.md"] .tab-close').click();
  await p4.waitForFunction(() => document.querySelector("#right .outline .panel-empty"));
  check((await p4.locator("#right .outline").innerText()).includes("No note open"), "the outline is empty without a note");

  step = "performance: a 5000-line note";
  const big = [];
  for (let i = 0; i < 5000; i++) {
    const k = i % 25;
    if (k === 0) big.push(`## Section ${i / 25}`, "");
    else if (k === 5) big.push("- [ ] a task with **bold** and a [link](https://example.com)");
    else if (k === 9) big.push("> [!tip] A tip", "> body of the tip");
    else if (k === 14) big.push("| a | b |", "| --- | --- |", "| 1 | 2 |");
    else if (k === 18) big.push("```js", "const x = 1; // code", "```");
    else big.push(`Line ${i}: some plain text with *emphasis*, \`code\` and [[Welcome]] to make the parser work.`);
  }
  const bigText = big.join("\n");
  check(bigText.split("\n").length >= 5000, "generated at least 5000 lines");
  await p4.evaluate((t) => window.__mock.outside.write("Big.md", t), bigText);
  await p4.locator('#left .tnode[data-path="Big.md"]').waitFor({ timeout: 3000 });
  await p4.locator('#left .tnode[data-path="Big.md"]').click();
  await p4.waitForSelector('.tab.active[data-path="Big.md"]');
  await p4.waitForFunction(() => document.querySelector(".cm-content")?.innerText.includes("Section 0"), null, { timeout: 8000 });
  await settle(1500); // let the parser finish in the background
  await inView((v, cm) => { const pos = v.state.doc.line(2503).from + 20; v.dispatch({ selection: { anchor: pos }, effects: cm.EditorView.scrollIntoView(pos, { y: "center" }) }); v.focus(); });
  await settle(800);
  await p4.evaluate(() => {
    window.__keyMs = [];
    document.addEventListener("keydown", () => { window.__t0 = performance.now(); }, true);
  });
  for (const ch of "abcdefghij") {
    await p4.keyboard.press(ch);
    const ms = await p4.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(performance.now() - window.__t0))));
    await p4.evaluate((m) => window.__keyMs.push(m), ms);
  }
  const keyMs = await p4.evaluate(() => window.__keyMs);
  check(keyMs.length === 10 && keyMs.every((m) => m < 50), "each keystroke in a 5000-line note takes under 50 ms: " + keyMs.map((m) => m.toFixed(1)).join(", "));
  console.log("keystroke ms (5000 lines):", keyMs.map((m) => m.toFixed(1)).join(" "));
  check((await docText()).includes("abcdefghij"), "the typed text arrived");
  await p4.context().close();

  // ---- milestone 5: links ---------------------------------------------------------------------------------
  step = "links: backlinks pane";
  const p5 = await newPage("?vault=1");
  await p5.waitForSelector('#left .tnode[data-path="Welcome.md"]');
  const settle5 = (ms = 150) => p5.waitForTimeout(ms);
  const view5 = (fn, arg) => p5.evaluate(async ({ src, arg }) => {
    const cm = await import("/vendor/codemirror.js");
    const view = cm.EditorView.findFromDOM(document.querySelector(".cm-editor"));
    return (0, eval)("(" + src + ")")(view, cm, arg);
  }, { src: fn.toString(), arg });
  const text5 = () => view5((v) => v.state.doc.toString());
  const cursorLine5 = () => view5((v) => v.state.doc.lineAt(v.state.selection.main.head).number);
  const active5 = () => p5.evaluate(() => document.querySelector(".tab.active")?.dataset.path || null);
  const openTree5 = async (path) => {
    await p5.locator(`#left .tnode[data-path="${path}"]`).click();
    await p5.waitForSelector(`.tab.active[data-path="${path}"]`);
    await p5.waitForFunction(() => document.querySelector(".cm-content"));
    await settle5(250);
  };
  await openTree5("Welcome.md");
  await p5.waitForSelector("#backlinks .bl-card");
  check((await p5.locator("#right").isVisible()), "the right panel is open");
  check((await p5.locator("#right .section-title", { hasText: /^Linked mentions/ }).count()) === 1, "a Linked mentions header");
  check((await p5.locator("#right .section-title", { hasText: "Outgoing links" }).count()) === 1, "an Outgoing links header");
  const cardNames = await p5.locator("#backlinks .bl-card .bl-name").allInnerTexts();
  check(JSON.stringify(cardNames) === JSON.stringify(["Formatting", "Getting started", "Inbox"]), "Linked mentions: " + cardNames);
  check((await p5.locator("#backlinks-count").innerText()) === "3", "the mentions header counts 3 notes");
  const gs = p5.locator('#backlinks .bl-card[data-path="Getting started.md"]');
  check((await gs.locator(".bl-ctx").first().innerText()).includes("Back to Welcome."), "the context line shows the link as its text: " + (await gs.locator(".bl-ctx").first().innerText()));
  check((await gs.locator(".bl-ctx mark").first().innerText()) === "Welcome", "the link text is highlighted");
  const outNames = await p5.locator("#outgoing .og-item .og-name").allInnerTexts();
  check(JSON.stringify(outNames) === JSON.stringify(["Getting started"]), "Outgoing links: " + outNames);
  check((await p5.locator("#outgoing-count").innerText()) === "1", "the outgoing header counts 1");
  await p5.screenshot({ path: `${shots}/backlinks.png` });

  step = "links: click a mention opens the note at that line";
  await gs.locator(".bl-ctx").first().click();
  await p5.waitForSelector('.tab.active[data-path="Getting started.md"]');
  await p5.waitForFunction(() => document.querySelector(".cm-content")?.innerText.includes("Open a folder as a vault"));
  await settle5(250);
  const gsText = await text5();
  const gsLine = gsText.slice(0, gsText.indexOf("Back to [[Welcome]]")).split("\n").length;
  check((await cursorLine5()) === gsLine, `the cursor is on the line of the link (${await cursorLine5()} vs ${gsLine})`);
  await p5.waitForFunction(() => document.querySelectorAll("#outgoing .og-item").length === 2);
  check((await p5.locator('#backlinks .bl-card[data-path="Welcome.md"]').count()) === 1, "Welcome is a linked mention of Getting started");
  const og = p5.locator('#outgoing .og-item[data-path="Projects/Quartz/Roadmap.md"]');
  check((await og.count()) === 1, "the outgoing list has the Roadmap");
  await og.click();
  await p5.waitForSelector('.tab.active[data-path="Projects/Quartz/Roadmap.md"]');

  step = "links: back and forward";
  check((await active5()) === "Projects/Quartz/Roadmap.md", "on the roadmap");
  check(await p5.locator("#nav-back").isEnabled(), "the back button is enabled");
  check(await p5.locator("#nav-forward").isDisabled(), "the forward button is disabled at the end");
  await p5.keyboard.press("Alt+ArrowLeft");
  await p5.waitForSelector('.tab.active[data-path="Getting started.md"]');
  await settle5(250);
  check((await cursorLine5()) === gsLine, "going back returns the cursor to where it was");
  await p5.keyboard.press("Alt+ArrowLeft");
  await p5.waitForSelector('.tab.active[data-path="Welcome.md"]');
  check(await p5.locator("#nav-back").isDisabled(), "back is disabled at the start");
  check(await p5.locator("#nav-forward").isEnabled(), "forward is enabled");
  await p5.keyboard.press("Alt+ArrowRight");
  await p5.waitForSelector('.tab.active[data-path="Getting started.md"]');
  await p5.locator("#nav-back").click();
  await p5.waitForSelector('.tab.active[data-path="Welcome.md"]');
  await p5.locator("#nav-forward").click();
  await p5.waitForSelector('.tab.active[data-path="Getting started.md"]');
  await p5.evaluate(() => document.dispatchEvent(new MouseEvent("mouseup", { button: 3, bubbles: true, cancelable: true })));
  await p5.waitForSelector('.tab.active[data-path="Welcome.md"]');
  await p5.evaluate(() => document.dispatchEvent(new MouseEvent("mouseup", { button: 4, bubbles: true, cancelable: true })));
  await p5.waitForSelector('.tab.active[data-path="Getting started.md"]');
  // a new visit drops what was ahead
  await p5.keyboard.press("Alt+ArrowLeft");
  await p5.waitForSelector('.tab.active[data-path="Welcome.md"]');
  await openTree5("Inbox.md");
  check(await p5.locator("#nav-forward").isDisabled(), "visiting something new clears the forward history");
  await p5.keyboard.press("Alt+ArrowLeft");
  await p5.waitForSelector('.tab.active[data-path="Welcome.md"]');
  await p5.locator("#titlebar").screenshot({ path: `${shots}/nav-buttons.png` });
  await p5.keyboard.press("Alt+ArrowRight");
  await p5.waitForSelector('.tab.active[data-path="Inbox.md"]');

  step = "links: [[ completion";
  await p5.locator(".cm-content").click();
  await p5.keyboard.press("Control+End");
  await p5.keyboard.press("Enter");
  await p5.keyboard.type("See [[road");
  await p5.waitForSelector(".cm-tooltip-autocomplete li");
  await settle5(200);
  check((await text5()).endsWith("See [[road]]"), "typing [[ closes the brackets: " + JSON.stringify((await text5()).slice(-14)));
  const options = await p5.locator(".cm-tooltip-autocomplete li").allInnerTexts();
  check(options[0].startsWith("Roadmap"), "the first suggestion is the Roadmap: " + JSON.stringify(options));
  check(options[options.length - 1].includes("Create note ‘road’"), "the last row creates the note: " + JSON.stringify(options));
  check((await p5.locator(".cm-tooltip-autocomplete li").first().innerText()).includes("Projects/Quartz"), "a suggestion shows its folder");
  await p5.screenshot({ path: `${shots}/link-complete.png` });
  await p5.keyboard.press("Enter");
  await settle5(200);
  check((await text5()).endsWith("See [[Roadmap]]"), "accepting writes the name and no extra brackets: " + JSON.stringify((await text5()).slice(-20)));
  check((await view5((v) => v.state.selection.main.head === v.state.doc.length)), "the cursor ends after the closing brackets");
  check((await p5.locator(".cm-tooltip-autocomplete").count()) === 0, "the popup closes");

  step = "links: [[Note# completion";
  await p5.keyboard.type(" and [[Roadmap#");
  await p5.waitForSelector(".cm-tooltip-autocomplete li");
  await settle5(200);
  const heads = await p5.locator(".cm-tooltip-autocomplete li").allInnerTexts();
  check(heads.some((h) => h.startsWith("Milestones")) && heads.some((h) => h.startsWith("Roadmap")), "headings of the note are suggested: " + JSON.stringify(heads));
  await p5.keyboard.type("mile");
  await settle5(200);
  check((await p5.locator(".cm-tooltip-autocomplete li").count()) === 1, "typing filters the headings");
  await p5.keyboard.press("Enter");
  await settle5(200);
  check((await text5()).endsWith("and [[Roadmap#Milestones]]"), "the heading is inserted, brackets not doubled: " + JSON.stringify((await text5()).slice(-30)));
  await p5.keyboard.type(" then [[Ideas|");
  await settle5(300);
  check((await p5.locator(".cm-tooltip-autocomplete").count()) === 0, "nothing is offered after |");
  check((await text5()).endsWith("then [[Ideas|]]"), "the alias is typed between the brackets");
  await p5.keyboard.press("Escape");

  step = "links: the Create note row";
  await p5.keyboard.press("Control+End");
  await p5.keyboard.press("Enter");
  await p5.keyboard.type("Todo [[Fresh idea");
  await p5.waitForSelector(".cm-tooltip-autocomplete li");
  await settle5(200);
  const create = p5.locator(".cm-tooltip-autocomplete li", { hasText: "Create note ‘Fresh idea’" });
  check((await create.count()) === 1, "the Create note row is offered for an unknown name");
  await create.click();
  await settle5(400);
  check((await text5()).endsWith("Todo [[Fresh idea]]"), "the link is written: " + JSON.stringify((await text5()).slice(-24)));
  check(await p5.evaluate(() => window.__mock.files.has("Fresh idea.md")), "the note is created in the vault root");
  check((await active5()) === "Inbox.md", "creating from the popup does not leave the note");

  step = "links: Ctrl+click and plain click";
  await view5((v) => v.dispatch({ selection: { anchor: 0 } }));
  await settle5(200);
  const tabsBefore = await tabCount(p5);
  const resolved = p5.locator(".cm-wikilink", { hasText: "Roadmap#Milestones" }).first();
  check((await resolved.count()) === 1, "the heading link is drawn as a link");
  await resolved.click();
  await settle5(250);
  check((await tabCount(p5)) === tabsBefore, "a plain click on a link only puts the cursor there");
  check((await active5()) === "Inbox.md", "a plain click does not navigate");
  await view5((v) => v.dispatch({ selection: { anchor: 0 } }));
  await settle5(200);
  await p5.locator(".cm-wikilink", { hasText: "Roadmap#Milestones" }).first().click({ modifiers: ["Control"] });
  await p5.waitForSelector('.tab.active[data-path="Projects/Quartz/Roadmap.md"]');
  await settle5(300);
  const rmText = await text5();
  const msLine = rmText.slice(0, rmText.indexOf("## Milestones")).split("\n").length;
  check((await cursorLine5()) === msLine, `Ctrl+click on [[Roadmap#Milestones]] puts the cursor on that heading (${await cursorLine5()} vs ${msLine})`);
  await openTree5("Inbox.md");
  await view5((v) => { v.dispatch({ changes: { from: v.state.doc.length, insert: "\nLater: [[Never written]]\n" } }); v.dispatch({ selection: { anchor: 0 } }); });
  await settle5(300);
  const missing = p5.locator(".cm-wikilink-missing", { hasText: "Never written" });
  check((await missing.count()) === 1, "a link to a note that does not exist is styled as missing");
  const [dimColor, normalColor] = await p5.evaluate(() => [
    getComputedStyle(document.querySelector(".cm-wikilink-missing")).color,
    getComputedStyle(document.querySelector(".cm-wikilink:not(.cm-wikilink-missing)")).color,
  ]);
  check(dimColor !== normalColor, "an unresolved link is dimmer than a resolved one: " + dimColor + " vs " + normalColor);
  await missing.click({ modifiers: ["Control"] });
  await p5.waitForSelector('.tab.active[data-path="Never written.md"]');
  check(await p5.evaluate(() => window.__mock.files.has("Never written.md")), "Ctrl+click on an unresolved link creates the note");
  await openTree5("Inbox.md");
  await view5((v) => { v.dispatch({ changes: { from: v.state.doc.length, insert: "Deep: [[Projects/Brand new topic]]\n" } }); v.dispatch({ selection: { anchor: 0 } }); });
  await settle5(300);
  await p5.locator(".cm-wikilink-missing", { hasText: "Projects/Brand new topic" }).click({ modifiers: ["Control"] });
  await p5.waitForSelector('.tab.active[data-path="Projects/Brand new topic.md"]');
  check(await p5.evaluate(() => window.__mock.files.has("Projects/Brand new topic.md")), "a link with a folder creates the note in that folder");

  step = "links: link context menu";
  await openTree5("Inbox.md");
  await view5((v) => v.dispatch({ selection: { anchor: 0 } }));
  await settle5(200);
  await p5.locator(".cm-wikilink", { hasText: "Roadmap#Milestones" }).first().click({ button: "right" });
  await p5.waitForSelector(".menu");
  const linkMenu5 = await p5.locator(".menu .mi").allInnerTexts();
  check(["Open", "Open in new tab", "Copy link target"].every((t) => linkMenu5.some((i) => i.startsWith(t))), "the link menu offers Open, Open in new tab and Copy link target: " + JSON.stringify(linkMenu5));
  await p5.locator(".menu .mi", { hasText: "Open in new tab" }).click();
  await p5.waitForSelector('.tab.active[data-path="Projects/Quartz/Roadmap.md"]');
  check((await p5.locator('.tab[data-path="Projects/Quartz/Roadmap.md"]').count()) === 1, "a note is open once, whichever way it was opened");

  step = "links: rename with link update";
  await openTree5("Getting started.md");
  await view5((v) => v.dispatch({ changes: { from: v.state.doc.length, insert: "UNSAVED-EDIT\n" } }));
  await p5.locator('#left .tnode[data-path="Welcome.md"]').click({ button: "right" });
  await p5.locator(".menu .mi", { hasText: "Rename" }).click();
  await p5.waitForSelector(".dialog input");
  await p5.locator(".dialog input").fill("Hello.md");
  await p5.keyboard.press("Enter");
  await p5.waitForSelector('#left .tnode[data-path="Hello.md"]');
  await p5.waitForFunction(() => document.querySelector(".cm-content")?.innerText.includes("Back to Hello."), null, { timeout: 3000 });
  const gsAfter = await text5();
  check(gsAfter.includes("Back to [[Hello]]."), "the open linking note shows the rewritten link: " + JSON.stringify(gsAfter.slice(-120)));
  check(gsAfter.includes("UNSAVED-EDIT"), "the unsaved edit of an affected note is kept");
  check((await p5.evaluate(() => window.__mock.text("Getting started.md"))).includes("UNSAVED-EDIT"), "and it is on disk");
  check((await p5.evaluate(() => window.__mock.text("Formatting.md"))).includes("[[Hello]]"), "other notes are rewritten on disk");
  check((await p5.evaluate(() => window.__mock.text("Inbox.md"))).includes("[Welcome](Hello.md)"), "markdown links get the new path");
  check((await mockCalls(p5, "entry.rename")).some((c) => c.update_links === true), "the rename asked for update_links");
  check(!(await p5.locator(".tab.dirty").count()), "no note is left dirty by the rewrite");
  await p5.keyboard.press("Control+,");
  await p5.waitForSelector('.dialog[aria-label="Settings"]');
  await p5.locator(".settings-tab", { hasText: "Files and links" }).click();
  const sw = p5.locator('.switch[aria-label="Update links when renaming"]');
  check((await sw.getAttribute("aria-checked")) === "true", "the setting is on by default");
  await sw.click();
  await p5.waitForFunction(() => document.querySelector('.switch[aria-label="Update links when renaming"]').getAttribute("aria-checked") === "false");
  await p5.keyboard.press("Escape");
  await p5.waitForSelector(".overlay", { state: "detached" });
  await p5.locator('#left .tnode[data-path="Hello.md"]').click({ button: "right" });
  await p5.locator(".menu .mi", { hasText: "Rename" }).click();
  await p5.waitForSelector(".dialog input");
  await p5.locator(".dialog input").fill("Hi.md");
  await p5.keyboard.press("Enter");
  await p5.waitForSelector('#left .tnode[data-path="Hi.md"]');
  check((await mockCalls(p5, "entry.rename")).some((c) => c.update_links === false), "with the setting off the rename passes update_links: false");
  check((await p5.evaluate(() => window.__mock.text("Formatting.md"))).includes("[[Hello]]"), "with the setting off the links are left alone");
  check((await mockCalls(p5, "links.opened")).length > 3, "opened notes are reported to the backend");
  await p5.context().close();

  // ---- milestone 6: search, tags, command palette -----------------------------------------------------
  step = "search: Ctrl+Shift+F opens the pane";
  const p6 = await newPage("?vault=1");
  await p6.waitForSelector('#left .tnode[data-path="Welcome.md"]');
  const view6 = (fn, arg) => p6.evaluate(async ({ src, arg }) => {
    const cm = await import("/vendor/codemirror.js");
    const view = cm.EditorView.findFromDOM(document.querySelector(".cm-editor"));
    return (0, eval)("(" + src + ")")(view, cm, arg);
  }, { src: fn.toString(), arg });
  const text6 = () => view6((v) => v.state.doc.toString());
  const active6 = () => p6.evaluate(() => document.querySelector(".tab.active")?.dataset.path || null);
  const settle6 = (ms = 200) => p6.waitForTimeout(ms);
  const open6 = async (path) => {
    for (let i = 0; i < 100 && !(await p6.evaluate(async (p) => (await import("/js/state.js")).state.files.has(p), path)); i++) await settle6(50);
    await p6.keyboard.press("Control+o");
    await p6.waitForSelector("#switcher-input");
    await p6.keyboard.type(path.replace(/\.md$/, "").split("/").pop());
    await p6.keyboard.press("Enter");
    await p6.waitForSelector(`.tab.active[data-path="${path}"]`);
    await p6.waitForFunction(() => document.querySelector(".cm-content"));
    await settle6(250);
  };
  const searchBox = p6.locator("#search-input");
  const cards = () => p6.locator("#search-results .sr-card");
  const cardPaths = () => p6.locator("#search-results .sr-card").evaluateAll((n) => n.map((c) => c.dataset.path));
  const ask = async (q) => {
    await searchBox.fill(q);
    await p6.waitForFunction((q) => window.__mock.calls.some((c) => c.method === "search.query" && c.params.q === q.trim()), q);
    await p6.waitForFunction(() => document.querySelector("#search-info")?.textContent !== "");
    await settle6(120);
    return cardPaths();
  };
  await p6.locator("#toggle-left").click();
  check(!(await p6.locator("#left").isVisible()), "the left panel is collapsed");
  await p6.keyboard.press("Control+Shift+F");
  await p6.waitForSelector("#search-input");
  check(await p6.locator("#left").isVisible(), "Ctrl+Shift+F opens the collapsed left panel");
  check(await searchBox.isVisible(), "the search box shows");
  check((await p6.evaluate(() => document.activeElement && document.activeElement.id)) === "search-input", "the search box has the focus");
  check((await p6.locator("#left .panel-head .section-title").textContent()) === "Search", "the panel title says Search");
  check((await p6.locator("#pane-search-btn").getAttribute("aria-pressed")) === "true", "the title bar's Search button is pressed");
  check(!(await p6.locator("#left .tree").isVisible()), "the file tree is hidden while searching");
  check((await p6.locator("#search-results .sr-help-row").count()) >= 5, "an empty search lists the query syntax");
  await p6.locator("#pane-files-btn").click();
  check(await p6.locator("#left .tree").isVisible(), "the Files button brings the tree back");
  await p6.keyboard.press("Control+Shift+F");
  check(await searchBox.isVisible(), "Ctrl+Shift+F switches from Files to Search");

  step = "search: results, highlight, debounce";
  const before = (await mockCalls(p6, "search.query")).length;
  await searchBox.click();
  await p6.keyboard.type("roadmap", { delay: 25 });
  await p6.waitForSelector("#search-results .sr-card");
  await settle6(300);
  check((await mockCalls(p6, "search.query")).length - before === 1, "typing a word makes one search request (debounced), made " + ((await mockCalls(p6, "search.query")).length - before));
  let paths = await cardPaths();
  check(paths[0] === "Projects/Quartz/Roadmap.md", "a note named like the query comes first: " + paths);
  check(paths.includes("Getting started.md") && paths.includes("Inbox.md"), "notes that mention it are listed: " + paths);
  check((await p6.locator("#search-info").innerText()).startsWith(paths.length + " notes"), "the summary counts the notes: " + (await p6.locator("#search-info").innerText()));
  const gsCard = p6.locator('#search-results .sr-card[data-path="Getting started.md"]');
  const gsLineText = await gsCard.locator(".sr-line").first().innerText();
  check(gsLineText.includes("Plans live in"), "the matching line is shown: " + gsLineText);
  check((await gsCard.locator(".sr-line mark").first().innerText()).toLowerCase() === "roadmap", "the match is highlighted");
  const gsFull = await p6.evaluate(() => window.__mock.text("Getting started.md"));
  const gsLineNo = gsFull.split("\n").findIndex((l) => l.includes("Plans live in")) + 1;
  check((await gsCard.locator(".sr-line .sr-ln").first().innerText()) === String(gsLineNo), "the line number is shown (" + gsLineNo + ")");
  await p6.screenshot({ path: `${shots}/search.png` });

  step = "search: click opens the note at the line and lights the match";
  await gsCard.locator(".sr-line").first().click();
  await p6.waitForSelector('.tab.active[data-path="Getting started.md"]');
  await p6.waitForFunction(() => document.querySelector(".cm-content")?.innerText.includes("Open a folder as a vault"));
  await settle6(300);
  const hit6 = await view6((v) => { const r = v.state.selection.main; return { line: v.state.doc.lineAt(r.from).number, text: v.state.sliceDoc(r.from, r.to) }; });
  check(hit6.line === gsLineNo, `the cursor is on line ${gsLineNo}, it is on ${hit6.line}`);
  check(hit6.text.toLowerCase() === "roadmap", "the match is selected: " + JSON.stringify(hit6.text));
  check((await p6.locator(".cm-flash").count()) === 1, "the match lights up");
  await p6.waitForSelector(".cm-flash", { state: "detached", timeout: 4000 });

  step = "search: query syntax";
  check(JSON.stringify(await ask('"open a folder"')) === JSON.stringify(["Getting started.md"]), "a phrase: " + (await cardPaths()));
  { const got = await ask("back welcome -nest"); check(JSON.stringify(got) === JSON.stringify(["Getting started.md"]), "words and an exclusion: " + got); }
  paths = await ask("roadmap -milestones");
  check(!paths.includes("Getting started.md") && !paths.includes("Projects/Quartz/Roadmap.md") && paths.includes("Inbox.md"), "-exclude drops notes: " + paths);
  paths = await ask("path:daily");
  check(JSON.stringify(paths) === JSON.stringify(["Daily/2026-12-03.md", "Daily/2026-12-04.md"]), "path: " + paths);
  paths = await ask("file:ideas");
  check(JSON.stringify(paths) === JSON.stringify(["Projects/Quartz/Ideas.md"]), "file: " + paths);
  paths = await ask("tag:#work");
  check(JSON.stringify(paths) === JSON.stringify(["Daily/2026-12-03.md", "Daily/2026-12-04.md"]), "tag: finds nested tags and the front matter: " + paths);
  paths = await ask("tag:#project/quartz");
  check(JSON.stringify(paths) === JSON.stringify(["Projects/Quartz/Ideas.md"]), "tag: with a nested tag: " + paths);
  paths = await ask("tag:#todo");
  check(JSON.stringify(paths) === JSON.stringify(["Inbox.md"]), "tag:#todo: " + paths);
  paths = await ask("ideas -tag:#idea");
  check(!paths.includes("Projects/Quartz/Ideas.md"), "-tag: " + paths);
  paths = await ask("zzzznothing");
  check(paths.length === 0 && (await p6.locator("#search-info").innerText()) === "No results", "no results say so");
  paths = await ask("café");
  await ask("workspace");
  check((await mockCalls(p6, "search.query")).some((c) => c.q === "roadmap -milestones"), "the query goes to the backend as typed");

  step = "search: options";
  await ask("OPEN");
  const nOpen = (await cardPaths()).length;
  check(nOpen > 0, "a search ignores case by default");
  await p6.locator("#search-case").click();
  await p6.waitForFunction(() => window.__mock.calls.some((c) => c.method === "search.query" && c.params.case === true));
  await settle6(150);
  check((await cardPaths()).length === 0, "match case finds nothing for OPEN");
  check((await p6.locator("#search-case").getAttribute("aria-pressed")) === "true", "the toggle shows it is on");
  await p6.locator("#search-case").click();
  const loose = await ask("tab");
  check(loose.includes("Getting started.md") && loose.includes("Formatting.md"), "a plain word also matches inside longer words (Tab, tabs): " + loose);
  await p6.locator("#search-word").click();
  await p6.waitForFunction(() => window.__mock.calls.some((c) => c.method === "search.query" && c.params.word === true));
  await settle6(250);
  const whole = await cardPaths();
  check((await p6.locator("#search-word").getAttribute("aria-pressed")) === "true", "the whole word toggle shows it is on");
  check(whole.length > 0 && whole.length < loose.length && !whole.includes("Getting started.md") && whole.includes("Formatting.md"), "whole word drops notes that only have it inside a longer word: " + whole + " vs " + loose);
  await p6.locator("#search-word").click();
  await settle6(250);

  step = "search: keyboard";
  await ask("milestones");
  const firstCard = (await cardPaths())[0];
  await searchBox.focus();
  await p6.keyboard.press("ArrowDown");
  check(await p6.evaluate(() => document.activeElement.classList.contains("sr-title") || document.activeElement.classList.contains("sr-line")), "ArrowDown moves into the results");
  await p6.keyboard.press("ArrowUp");
  check((await p6.evaluate(() => document.activeElement.id)) === "search-input", "ArrowUp at the top returns to the box");
  await p6.keyboard.press("Enter");
  await p6.waitForSelector(`.tab.active[data-path="${firstCard}"]`);
  check((await active6()) === firstCard, "Enter opens the first result: " + firstCard);
  await settle6(200);
  check(await p6.evaluate(() => !!document.activeElement.closest(".cm-editor")), "the editor has the focus after Enter");
  await p6.keyboard.press("Control+Shift+F");
  await p6.waitForFunction(() => document.activeElement.id === "search-input");
  await p6.keyboard.press("Escape");
  await settle6(100);
  check(await p6.evaluate(() => !!document.activeElement.closest(".cm-editor")), "Esc in the box returns to the editor");
  check(await p6.locator("#left").isVisible(), "Esc leaves the panel open");

  step = "tags: view";
  await p6.keyboard.press("Control+Shift+F");
  await searchBox.fill("");
  await p6.waitForSelector("#search-results .sr-help-row");
  await p6.waitForSelector("#tags-list .tag-row");
  const tagRows = await p6.locator("#tags-list .tag-row").evaluateAll((n) => n.map((r) => [r.dataset.tag, r.querySelector(".tag-count").textContent, r.style.paddingLeft]));
  const tagMap = Object.fromEntries(tagRows.map((r) => [r[0], r[1]]));
  check(tagMap["project"] === "1" && tagMap["project/quartz"] === "1", "nested tags count toward their parents: " + JSON.stringify(tagRows));
  check(tagMap["work"] === "2" && tagMap["work/standup"] === "1" && tagMap["work/review"] === "1", "work and its children: " + JSON.stringify(tagMap));
  check(tagMap["daily"] === "2" && tagMap["todo"] === "1", "front matter and body tags are counted: " + JSON.stringify(tagMap));
  const depth = Object.fromEntries(tagRows.map((r) => [r[0], parseInt(r[2], 10)]));
  check(depth["work/standup"] > depth["work"], "children are indented");
  await p6.screenshot({ path: `${shots}/tags.png` });
  await p6.locator('#tags-list .tag-row[data-tag="work"] .tag-chev').click();
  check(!(await p6.locator('#tags-list .tag-row[data-tag="work/standup"]').count()), "a parent tag collapses");
  await p6.locator('#tags-list .tag-row[data-tag="work"] .tag-chev').click();
  check(await p6.locator('#tags-list .tag-row[data-tag="work/standup"]').count() === 1, "and expands again");
  await p6.locator('#tags-list .tag-row[data-tag="work"] .tag-pill').click();
  await p6.waitForSelector('#search-results .sr-card[data-path="Daily/2026-12-03.md"]');
  check((await searchBox.inputValue()) === "tag:#work", "a click on a tag searches tag:#work: " + (await searchBox.inputValue()));
  check(JSON.stringify(await cardPaths()) === JSON.stringify(["Daily/2026-12-03.md", "Daily/2026-12-04.md"]), "and lists its notes");
  await p6.locator("#tags-toggle").click();
  check(!(await p6.locator("#tags-list").isVisible()), "the Tags section collapses");
  await p6.locator("#tags-toggle").click();
  check(await p6.locator("#tags-list").isVisible(), "and opens");

  step = "tags: index follows changes";
  await p6.evaluate(() => window.__mock.outside.write("Brand new tags.md", "# New\n\nSome #freshtag here and #freshtag/child.\n"));
  await p6.waitForSelector('#tags-list .tag-row[data-tag="freshtag"]', { timeout: 4000 });
  await p6.evaluate(() => window.__mock.outside.remove("Brand new tags.md"));
  await p6.waitForSelector('#tags-list .tag-row[data-tag="freshtag"]', { state: "detached", timeout: 4000 });

  step = "tags: pills in live preview";
  await open6("Projects/Quartz/Ideas.md");
  await p6.waitForSelector(".cm-tag");
  const pills = await p6.locator(".cm-tag").evaluateAll((n) => n.map((x) => x.dataset.tag));
  check(JSON.stringify(pills) === JSON.stringify(["idea", "project/quartz"]), "the tags of the note are pills (none in code): " + pills);
  check((await p6.locator(".cm-tag").first().evaluate((n) => getComputedStyle(n).borderRadius)) !== "0px", "a tag looks like a pill");
  await p6.locator(".cm-tag", { hasText: "#idea" }).click();
  await p6.waitForFunction(() => document.querySelector("#search-input")?.value === "tag:#idea");
  await p6.waitForSelector('#search-results .sr-card[data-path="Projects/Quartz/Ideas.md"]');
  check(await p6.locator("#left .tree").isHidden(), "a pill click shows the search pane");
  check(JSON.stringify(await cardPaths()) === JSON.stringify(["Projects/Quartz/Ideas.md"]), "and searches for the tag");
  // a tag in the middle of text, in a heading, and not in code, urls or headings' hash
  await p6.evaluate(() => window.__mock.outside.write("Pills.md", "# Heading #intitle\n\nA #plain tag, `#incode`, http://x.org/#top, Note#Heading, [a](#anchor) and #2024 and (#paren).\n\n```\n#fenced\n```\n"));
  await open6("Pills.md");
  await p6.waitForSelector(".cm-tag");
  await p6.locator(".cm-content").click();
  await p6.keyboard.press("Control+End");
  await settle6(200);
  const pills2 = await p6.locator(".cm-tag").evaluateAll((n) => n.map((x) => x.dataset.tag));
  check(JSON.stringify(pills2) === JSON.stringify(["intitle", "plain", "paren"]), "only real tags are pills: " + pills2);

  step = "tags: # completion";
  await p6.locator(".cm-content").click();
  await p6.keyboard.press("Control+End");
  await p6.keyboard.press("Enter");
  await p6.keyboard.type("Typing #proj");
  await p6.waitForSelector(".cm-tooltip-autocomplete li");
  await settle6(200);
  const tagOptions = await p6.locator(".cm-tooltip-autocomplete li").allInnerTexts();
  check(tagOptions.length >= 1 && tagOptions[0].startsWith("project"), "the first suggestion is project: " + JSON.stringify(tagOptions));
  check(tagOptions[0].includes("1 note"), "a suggestion shows its count: " + JSON.stringify(tagOptions[0]));
  check(tagOptions.some((t) => t.startsWith("project/quartz")), "nested tags are offered: " + JSON.stringify(tagOptions));
  await p6.screenshot({ path: `${shots}/tag-complete.png` });
  await p6.keyboard.press("Enter");
  await settle6(200);
  check((await text6()).endsWith("Typing #project"), "accepting writes the tag: " + JSON.stringify((await text6()).slice(-20)));
  check((await p6.locator(".cm-tooltip-autocomplete").count()) === 0, "the popup closes");
  await p6.keyboard.press("Enter");
  await p6.keyboard.type("# ");
  await settle6(250);
  check((await p6.locator(".cm-tooltip-autocomplete").count()) === 0, "no popup for a heading's #");
  await p6.keyboard.type("Heading");
  await p6.keyboard.press("Enter");
  await p6.keyboard.type("word#x");
  await settle6(250);
  check((await p6.locator(".cm-tooltip-autocomplete").count()) === 0, "no popup in the middle of a word");
  await p6.keyboard.press("Enter");
  await p6.keyboard.type("[[#");
  await settle6(250);
  check((await p6.locator(".cm-tooltip-autocomplete li").allInnerTexts()).every((t) => !t.includes(" note")), "[[# offers headings, not tags");
  await p6.keyboard.press("Escape");
  await p6.keyboard.press("Control+z");
  await p6.keyboard.press("Control+z");

  step = "palette: opens, filters, runs";
  await p6.keyboard.press("Control+p");
  await p6.waitForSelector('.dialog[aria-label="Command palette"]');
  check((await p6.evaluate(() => document.activeElement.id)) === "palette-input", "the palette box has the focus");
  const allRows = await p6.locator(".pal-item .pal-name").allInnerTexts();
  for (const name of ["New note", "New folder", "Rename note", "Move note to…", "Delete note", "Reveal in file explorer", "Open quick switcher", "Search all notes", "Toggle left panel", "Toggle right panel", "Toggle live preview", "Back", "Forward", "Close tab", "Close other tabs", "Open settings", "Toggle theme", "Fold all headings", "Unfold all", "Open vault…", "Close vault", "Copy note path", "Insert today's date", "Insert table", "Insert callout"]) {
    if (name === "Back" || name === "Forward" || name === "Close other tabs") continue; // only listed while they can run
    check(allRows.includes(name), "the palette lists " + name + ": " + allRows);
  }
  await p6.screenshot({ path: `${shots}/palette.png` });
  await p6.keyboard.type("rig pan");
  await settle6(100);
  const filtered = await p6.locator(".pal-item .pal-name").allInnerTexts();
  check(filtered[0] === "Toggle right panel", "fuzzy match puts Toggle right panel first: " + filtered);
  check((await p6.locator(".pal-item.sel .pal-name mark").count()) > 0, "the matched letters are highlighted");
  check((await p6.locator(".pal-item.sel .pal-keys").innerText()) === "Ctrl+Shift+R", "the hotkey is shown on the right");
  check(await p6.locator("#right").isVisible(), "the right panel is open before");
  await p6.keyboard.press("Enter");
  await p6.waitForSelector(".overlay", { state: "detached" });
  check(!(await p6.locator("#right").isVisible()), "Enter ran Toggle right panel");
  check((await active6()) === "Pills.md", "focus order unchanged");

  step = "palette: recent first, click, Esc, outside";
  await p6.keyboard.press("Control+p");
  await p6.waitForSelector("#palette-input");
  let order = await p6.locator(".pal-item").evaluateAll((n) => n.map((x) => x.dataset.id));
  check(order[0] === "right", "the command used last comes first: " + order.slice(0, 3));
  await p6.locator('.pal-item[data-id="toggle-theme"]').click();
  await p6.waitForSelector(".overlay", { state: "detached" });
  await p6.waitForFunction(() => document.documentElement.dataset.theme === "light");
  await p6.keyboard.press("Control+p");
  order = await p6.locator(".pal-item").evaluateAll((n) => n.map((x) => x.dataset.id));
  check(order[0] === "toggle-theme" && order[1] === "right", "recent order: " + order.slice(0, 3));
  await p6.keyboard.type("theme");
  await p6.keyboard.press("Enter");
  await p6.waitForSelector(".overlay", { state: "detached" });
  await p6.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await p6.keyboard.press("Control+p");
  await p6.keyboard.press("Escape");
  await p6.waitForSelector(".overlay", { state: "detached" });
  check(await p6.evaluate(() => !!document.activeElement.closest(".cm-editor")), "Esc closes the palette and the editor has the focus back");
  await p6.keyboard.press("Control+p");
  await p6.waitForSelector(".overlay");
  await p6.mouse.click(1250, 700);
  await p6.waitForSelector(".overlay", { state: "detached" });
  await p6.keyboard.press("Control+p");
  await p6.waitForSelector(".overlay");
  await p6.keyboard.press("Control+p");
  await p6.waitForSelector(".overlay", { state: "detached" });
  await p6.keyboard.type("zzzzz");
  await p6.keyboard.press("Control+p");
  await p6.keyboard.type("zzzzz");
  check((await p6.locator(".sw-empty").innerText()) === "No matching commands", "an empty palette says so");
  await p6.keyboard.press("Escape");

  step = "palette: the commands";
  await p6.keyboard.press("Control+p");
  await p6.keyboard.type("insert table");
  await p6.keyboard.press("Enter");
  await p6.waitForSelector(".overlay", { state: "detached" });
  check((await text6()).includes("| Column 1 | Column 2 | Column 3 |"), "Insert table writes a table");
  await p6.keyboard.press("Control+p");
  await p6.keyboard.type("insert callout");
  await p6.keyboard.press("Enter");
  await p6.waitForSelector(".overlay", { state: "detached" });
  check((await text6()).includes("> [!note] Title"), "Insert callout writes a callout");
  await p6.keyboard.press("Control+p");
  await p6.keyboard.type("today");
  await p6.keyboard.press("Enter");
  await p6.waitForSelector(".overlay", { state: "detached" });
  check(/\d{4}-\d{2}-\d{2}/.test((await text6()).slice(-60)) || /\d{4}-\d{2}-\d{2}/.test(await text6()), "Insert today's date writes the date");
  await p6.keyboard.press("Control+p");
  await p6.keyboard.type("fold all");
  await p6.keyboard.press("Enter");
  await p6.waitForSelector(".overlay", { state: "detached" });
  await p6.waitForSelector(".cm-fold-chip");
  await p6.keyboard.press("Control+p");
  await p6.keyboard.type("unfold");
  await p6.keyboard.press("Enter");
  await p6.waitForSelector(".cm-fold-chip", { state: "detached" });
  await p6.keyboard.press("Control+p");
  await p6.keyboard.type("live preview");
  await p6.keyboard.press("Enter");
  await p6.waitForSelector(".overlay", { state: "detached" });
  await p6.waitForFunction(() => window.__mock.settings.live_preview === false);
  await p6.keyboard.press("Control+e");
  await p6.waitForFunction(() => window.__mock.settings.live_preview === true);
  await p6.keyboard.press("Control+p");
  await p6.keyboard.type("new folder");
  await p6.keyboard.press("Enter");
  await p6.waitForSelector(".dialog input");
  await p6.keyboard.press("Escape");
  await p6.keyboard.press("Control+p");
  await p6.keyboard.type("rename note");
  await p6.keyboard.press("Enter");
  await p6.waitForSelector(".dialog input");
  await p6.keyboard.press("Escape");
  await p6.keyboard.press("Control+p");
  await p6.keyboard.type("settings");
  await p6.keyboard.press("Enter");
  await p6.waitForSelector('.dialog[aria-label="Settings"]');

  step = "palette: hotkeys come from the registry";
  await p6.locator(".settings-tab", { hasText: "Hotkeys" }).click();
  const listed = await p6.locator(".settings-body .srow").evaluateAll((rows) => rows.map((r) => [r.querySelector("b").textContent, r.querySelector("kbd").textContent, r.querySelector("kbd").dataset.command]));
  const registry = await p6.evaluate(async () => (await import("/js/commands.js")).hotkeyCommands().map((c) => [c.name, c.keys, c.id]));
  check(JSON.stringify(listed) === JSON.stringify(registry), "Settings > Hotkeys lists the registry:\n" + JSON.stringify(listed) + "\n" + JSON.stringify(registry));
  for (const [id, keys] of [["search", "Ctrl+Shift+F"], ["palette", "Ctrl+P"], ["switcher", "Ctrl+O"], ["new-note", "Ctrl+N"], ["left", "Ctrl+Shift+L"], ["right", "Ctrl+Shift+R"], ["settings", "Ctrl+,"], ["back", "Alt+Left"]]) {
    check(listed.some((r) => r[2] === id && r[1] === keys), `${id} is listed with ${keys}`);
  }
  await p6.keyboard.press("Escape");
  await p6.waitForSelector(".overlay", { state: "detached" });
  // the hotkeys still work, and a command can be added to the registry at run time
  await p6.keyboard.press("Control+Shift+r");
  await p6.waitForSelector("#right", { state: "visible" });
  await p6.context().close();

  // ---- milestone 7: Colibri inside notes ------------------------------------------------------------------
  step = "colibri blocks: toolbar and output";
  const p7 = await newPage("?vault=1");
  await p7.waitForSelector('#left .tnode[data-path="Welcome.md"]');
  await p7.keyboard.press("Control+n");
  await p7.waitForSelector(".tab.active");
  await p7.waitForSelector('.dialog[aria-label="Rename note"]');
  await p7.keyboard.press("Enter");
  await p7.waitForSelector(".overlay", { state: "detached" });
  const note7 = [
    "# Code", "", "```colibri", 'let name = "Quartz"', 'print("Hello from a note, {name}!")', "```", "",
    "```colibri", "print(xs[7])", "```", "", "```colibri", "while true {", "}", "```", "", "plain\n",
  ].join("\n");
  await p7.evaluate(async (t) => (await import("/js/editor.js")).insertText(t), note7);
  await p7.waitForFunction(() => document.querySelectorAll(".cm-content .run-btn.run").length === 3);
  check((await p7.locator(".cm-content .run-btn.copy").count()) === 3, "each block has a Copy button");
  check((await p7.locator(".cm-content .run-out").count()) === 0, "no output runsBefore a run");

  await p7.locator(".cm-content .run-btn.run").first().dispatchEvent("mousedown");
  await p7.waitForSelector('.cm-content .run-out[data-status="ok"]');
  const out1 = await p7.locator(".cm-content .run-out-body").first().innerText();
  check(out1.includes("Hello from a note, Quartz!"), "the block printed " + JSON.stringify(out1));
  check((await mockCalls(p7, "code.run")).length === 1, "one code.run call");
  const ran = (await mockCalls(p7, "code.run"))[0];
  check(ran.source.includes('print("Hello from a note') && !ran.source.includes("```"), "only the block's code is sent: " + JSON.stringify(ran.source));
  await p7.screenshot({ path: `${shots}/block-output.png` });

  step = "colibri blocks: a compile or runtime error shows red";
  await p7.locator(".cm-content .run-btn.run").nth(1).dispatchEvent("mousedown");
  await p7.waitForSelector('.cm-content .run-out[data-status="error"]');
  check((await p7.locator(".cm-content .run-out .fail").count()) === 1, "the error is drawn in .fail");
  await p7.screenshot({ path: `${shots}/block-error.png` });

  step = "colibri blocks: Stop ends a run that never finishes";
  await p7.locator(".cm-content .run-btn.run").nth(2).dispatchEvent("mousedown");
  await p7.waitForSelector(".cm-content .run-btn.stop");
  await p7.locator(".cm-content .run-btn.stop").dispatchEvent("mousedown");
  await p7.waitForSelector('.cm-content .run-out[data-status="error"] >> text=stopped', { timeout: 3000 }).catch(async () => {
    check((await p7.locator('.cm-content .run-out[data-status="running"]').count()) === 0, "the stopped block is no longer running");
  });
  await p7.waitForFunction(() => !document.querySelector(".cm-content .run-btn.stop"));
  check((await mockCalls(p7, "code.cancel")).length >= 1, "Stop sent code.cancel");

  step = "colibri blocks: Ctrl+Enter in a block, and the selection";
  await p7.locator(".cm-content .run-out-clear").first().dispatchEvent("mousedown");
  const runsBefore = (await mockCalls(p7, "code.run")).length;
  await p7.evaluate(async () => {
    const { shownView } = await import("/js/editor.js");
    const v = shownView();
    v.focus();
    v.dispatch({ selection: { anchor: v.state.doc.toString().indexOf("print(\"Hello") + 3 } });
  });
  await p7.keyboard.press("Control+Enter");
  await p7.waitForFunction((n) => window.__mock.calls.filter((c) => c.method === "code.run").length === n + 1, runsBefore);
  await p7.waitForSelector('.cm-content .run-out[data-status="ok"]');
  // outside a block Ctrl+Enter does nothing; with a selection it runs the selection in the console
  await p7.evaluate(async () => {
    const { shownView } = await import("/js/editor.js");
    const v = shownView();
    const at = v.state.doc.toString().indexOf("plain");
    v.dispatch({ selection: { anchor: at } });
  });
  await p7.keyboard.press("Control+Enter");
  await p7.waitForTimeout(150);
  check((await mockCalls(p7, "code.run")).length === runsBefore + 1, "Ctrl+Enter outside a block runs nothing");
  await p7.evaluate(async () => {
    const { shownView } = await import("/js/editor.js");
    const v = shownView();
    const t = v.state.doc.toString();
    const from = t.indexOf('print("Hello');
    v.dispatch({ selection: { anchor: from, head: from + 'print("Hello from a note, {name}!")'.length } });
  });
  await p7.keyboard.press("Control+Enter");
  await p7.waitForSelector("#right .con-line", { timeout: 3000 });
  check((await mockCalls(p7, "code.run")).length === runsBefore + 2, "the selection ran through code.run");
  check((await p7.locator("#rtab-console").getAttribute("aria-selected")) === "true", "the Console tab opened");

  step = "console: entries keep state, errors are red, history, clear";
  const input = p7.locator("#right .con-input");
  await input.click();
  await input.fill("let x = 41");
  await input.press("Enter");
  await p7.waitForFunction(() => window.__mock.calls.some((c) => c.method === "repl.eval"));
  await p7.waitForSelector('#right .con-run[aria-label="Stop"]', { state: "hidden" });
  await input.fill("x + 1");
  await input.press("Enter");
  await p7.waitForFunction(() => document.querySelector("#right .con-log")?.innerText.includes("= 42 : int"));
  await p7.waitForSelector('#right .con-run[aria-label="Stop"]', { state: "hidden" });
  await input.fill('panic("boom")');
  await input.press("Enter");
  await p7.waitForFunction(() => [...document.querySelectorAll("#right .con-line.err")].some((l) => l.innerText.includes("boom")));
  check((await p7.locator("#right .con-line.err").last().innerText()).includes("boom"), "the panic is shown in red: " + await p7.locator("#right .con-log").innerText());
  await input.press("ArrowUp");
  check((await input.inputValue()) === 'panic("boom")', "Up recalls the last entry");
  await input.press("ArrowUp");
  check((await input.inputValue()) === "x + 1", "Up again recalls the one runsBefore");
  await p7.screenshot({ path: `${shots}/console.png` });
  await p7.locator("#console-clear").click();
  check((await p7.locator("#right .con-line").count()) === 0, "Clear empties the log");

  step = "console: palette commands";
  for (const [name, id] of [["Run code block", "run-code"], ["Run selection", "run-selection"], ["Open Colibri console", "open-console"], ["Clear console", "clear-console"]]) {
    await p7.keyboard.press("Control+p");
    await p7.keyboard.type(name);
    const hit = await p7.locator(".overlay .pitem, .overlay [role=option]").first().innerText();
    check(hit.includes(name), `the palette lists "${name}": ${JSON.stringify(hit)}`);
    await p7.keyboard.press("Escape");
    await p7.waitForSelector(".overlay", { state: "detached" });
  }

  step = "settings: Colibri tab";
  await p7.keyboard.press("Control+,");
  await p7.waitForSelector('.dialog[aria-label="Settings"]');
  await p7.locator(".settings-tab", { hasText: "Colibri" }).click();
  const timeout = p7.locator('.settings-body input[type="number"]');
  await timeout.fill("9");
  await timeout.press("Tab");
  await p7.waitForFunction(() => window.__mock.settings.code_timeout === 9);
  await p7.locator('.settings-body [role="switch"], .settings-body input[type="checkbox"]').last().click();
  await p7.waitForFunction(() => window.__mock.settings.code_allow_write === false);
  await p7.keyboard.press("Escape");
  await p7.context().close();


  // ---- milestone 7 part 2: vault scripts, completions, Tab -------------------------------------------------
  step = "scripts: the pane lists the scripts with their badges";
  const p8 = await newPage("?vault=1");
  await p8.waitForSelector('#left .tnode[data-path="Welcome.md"]');
  await p8.locator("#pane-scripts-btn").click();
  await p8.waitForSelector("#script-list .sc-row");
  check((await p8.locator("#script-list .sc-row").count()) === 2, "two sample scripts are listed");
  const wcRow = p8.locator('#script-list .sc-row[data-id="word-count"]');
  const dnRow = p8.locator('#script-list .sc-row[data-id="daily-note"]');
  check((await wcRow.locator(".sc-name").innerText()) === "Word count goal", "the name comes from @name");
  const hookBadges = await wcRow.locator(".sc-badge.hook").allInnerTexts();
  check(hookBadges.join(",") === "note.opened,note.saved", "hook badges: " + hookBadges);
  check((await dnRow.locator(".sc-badge.pal").innerText()) === "palette", "the daily note has a palette badge");
  check((await wcRow.locator(".sc-last").innerText()) === "never run", "never run yet");
  check(await p8.locator("#script-folder").isVisible() && await p8.locator("#script-new").isVisible(), "New script and Open scripts folder are there");
  check((await p8.locator("#left .section-title").first().innerText()).toLowerCase().includes("scripts"), "the pane is titled Scripts");

  step = "scripts: the switch turns a script off and on";
  await wcRow.locator(".switch").click();
  await p8.waitForSelector('#script-list .sc-row[data-id="word-count"].off');
  check((await wcRow.locator(".switch").getAttribute("aria-checked")) === "false", "the switch is off");
  await wcRow.locator(".switch").click();
  await p8.waitForSelector('#script-list .sc-row[data-id="word-count"]:not(.off)');
  const toggles = await mockCalls(p8, "scripts.toggle");
  check(toggles.length === 2 && toggles[0].enabled === false && toggles[1].enabled === true, "toggle calls: " + JSON.stringify(toggles));

  step = "scripts: Run now writes a log entry";
  await dnRow.locator(".sc-run").click({ force: true });
  await p8.waitForSelector("#script-log .sl-entry");
  check((await p8.locator("#script-log .sl-entry").first().innerText()).includes("Daily note"), "the log names the script");
  await p8.waitForFunction(() => {
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, "0");
    return document.querySelector(".tab.active")?.dataset.path === `Daily/${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}.md`;
  });
  check((await dnRow.locator(".sc-last").innerText()).startsWith("ok"), "the last run is shown as ok: " + (await dnRow.locator(".sc-last").innerText()));

  step = "scripts: New script opens a Colibri tab";
  await p8.locator("#script-new").click();
  await p8.waitForSelector('.dialog[aria-label="New script"], .dialog');
  await p8.locator("#ren-input").fill("Hello script");
  await p8.keyboard.press("Enter");
  await p8.waitForSelector('.tab.active[data-path=".colibri/scripts/hello-script.colibri"]');
  await p8.waitForSelector(".cm-editor.cm-codefile .cm-content");
  await p8.waitForFunction(() => document.querySelector(".cm-codefile .cm-content")?.innerText.includes("Hello from Hello script"));
  const colourSet = await p8.evaluate(() => new Set([...document.querySelectorAll(".cm-codefile .cm-line span[class]")].map((e) => getComputedStyle(e).color)).size);
  check(colourSet >= 3, "the script is highlighted as Colibri (" + colourSet + " colours)");
  check((await p8.locator("#script-list .sc-row").count()) === 3, "the new script is in the list");
  check((await p8.locator(".statusbar").innerText()).includes("Colibri"), "the status bar says Colibri");
  check((await p8.locator(".cm-codefile .cm-fence-label, .cm-codefile .run-btn").count()) === 0, "no markdown widgets in a script");
  await p8.screenshot({ path: `${shots}/script-editor.png` });

  step = "scripts: editing the header re-reads the script";
  await p8.evaluate(async () => {
    const v = (await import("/js/editor.js")).shownView();
    const src = '// @name Demo\n// @description Says hello twice.\n// @hotkey Ctrl+Alt+D\n// @palette\n// @on note.created\n// @every 10m\n\nimport app\n\nfn main() {\n    print("line one")\n    print("line two")\n    app.notify("demo ran")\n}\n';
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: src }, userEvent: "input.type" });
  });
  await p8.waitForSelector('#script-list .sc-row[data-id="hello-script"] .sc-name:text("Demo")');
  const demo = p8.locator('#script-list .sc-row[data-id="hello-script"]');
  const demoBadges = (await demo.locator(".sc-badge").allInnerTexts()).join("|");
  check(demoBadges === "palette|Ctrl+Alt+D|note.created|every 10m", "badges after the edit: " + demoBadges);
  await demo.locator(".sc-run").click({ force: true });
  await p8.waitForSelector("#script-log .sl-entry:has-text('line two')");
  await p8.waitForSelector(".toast:has-text('demo ran')");
  check((await demo.locator(".sc-last").innerText()).startsWith("ok"), "Demo ran ok");

  step = "scripts: the hotkey and the palette";
  await p8.locator(".cm-content").click();
  const scriptRuns0 = (await mockCalls(p8, "scripts.run")).length;
  await p8.keyboard.press("Control+Alt+d");
  await p8.waitForFunction((n) => window.__mock.calls.filter((c) => c.method === "scripts.run").length > n, scriptRuns0);
  const hot = (await mockCalls(p8, "scripts.run")).pop();
  check(hot.id === "hello-script" && hot.trigger === "hotkey", "the hotkey runs the script: " + JSON.stringify(hot));
  await p8.keyboard.press("Control+p");
  await p8.waitForSelector('.dialog[aria-label="Command palette"]');
  await p8.keyboard.type("Script:");
  const palRows = await p8.locator(".pal-item").evaluateAll((n) => n.map((x) => x.innerText.replace(/\s+/g, " ")));
  check(palRows.some((r) => r.includes("Script: Daily note")) && palRows.some((r) => r.includes("Script: Demo") && r.includes("Ctrl+Alt+D")), "the palette lists the scripts: " + JSON.stringify(palRows));
  check(!palRows.some((r) => r.includes("Script: Word count")), "a script without @palette is not in the palette");
  await p8.keyboard.press("Escape");
  await p8.waitForSelector(".overlay", { state: "detached" });
  await p8.locator("#script-log").scrollIntoViewIfNeeded();
  await p8.locator("#left").screenshot({ path: `${shots}/scripts-pane.png` });
  await p8.screenshot({ path: `${shots}/script-log.png` });

  step = "scripts: a hook sets the status after a save";
  await p8.evaluate(async () => (await import("/js/tabs.js")).openFile("Welcome.md"));
  await p8.waitForSelector('.tab.active[data-path="Welcome.md"]');
  const words = (t) => (t.match(/\S+/g) || []).length;
  const welcome = await p8.evaluate(() => window.__mock.text("Welcome.md"));
  await p8.waitForFunction((w) => document.querySelector(".statusbar .sb-script")?.textContent.includes(w), `${words(welcome)} / 500 words`);
  await p8.evaluate(async () => (await import("/js/editor.js")).insertText(" one two three four five"));
  await p8.waitForFunction((w) => document.querySelector(".statusbar .sb-script")?.textContent.includes(w), `${words(welcome) + 5} / 500 words`, { timeout: 8000 });
  const hooks = await p8.evaluate(() => window.__mock.calls.filter((c) => c.method === "scripts.list").length);
  check(hooks >= 1, "the page loaded the scripts");

  step = "scripts: Clear empties the log";
  if (!(await p8.locator("#script-clear").isVisible())) await p8.locator("#pane-scripts-btn").click();
  await p8.locator("#script-clear").click();
  await p8.waitForFunction(() => document.querySelectorAll("#script-log .sl-entry").length === 0);
  check((await mockCalls(p8, "scripts.log.clear")).length === 1, "scripts.log.clear was called");

  step = "completions: vault. in a colibri block";
  await p8.keyboard.press("Control+n");
  await p8.waitForSelector('.dialog[aria-label="Rename note"]');
  await p8.keyboard.press("Enter");
  await p8.waitForSelector(".overlay", { state: "detached" });
  await p8.locator(".cm-content").click();
  await p8.keyboard.type("```colibri\nimport vault\nlet x = vault.");
  await p8.waitForSelector(".cm-tooltip-autocomplete.cm-menu-code");
  const labels = await p8.locator(".cm-tooltip-autocomplete .cm-completionLabel").allInnerTexts();
  check(["read", "write", "list", "exists", "today"].every((l) => labels.includes(l)), "vault. offers its functions: " + labels);
  await p8.screenshot({ path: `${shots}/colibri-complete.png` });
  await p8.keyboard.type("re");
  await p8.waitForFunction(() => [...document.querySelectorAll(".cm-tooltip-autocomplete .cm-completionLabel")].map((e) => e.textContent).join() === "read");
  await p8.keyboard.press("Enter");
  check((await p8.evaluate(async () => (await import("/js/editor.js")).currentText())).includes("let x = vault.read"), "Enter accepts the completion");
  await p8.keyboard.press("Escape");

  step = "completions: also in a .colibri file";
  await p8.evaluate(async () => (await import("/js/tabs.js")).openFile(".colibri/scripts/hello-script.colibri"));
  await p8.waitForSelector('.tab.active[data-path=".colibri/scripts/hello-script.colibri"]');
  await p8.evaluate(async () => { const v = (await import("/js/editor.js")).shownView(); v.dispatch({ changes: { from: v.state.doc.length, insert: "\nlet y = event." }, selection: { anchor: v.state.doc.length + 15 } }); v.focus(); });
  await p8.keyboard.press("Control+Space");
  await p8.waitForSelector(".cm-tooltip-autocomplete");
  const evLabels = await p8.locator(".cm-tooltip-autocomplete .cm-completionLabel").allInnerTexts();
  check(["name", "path", "old_path"].every((l) => evLabels.includes(l)), "event. offers its functions: " + evLabels);
  await p8.keyboard.press("Escape");

  step = "Tab inserts an indent while editing";
  await p8.keyboard.press("Control+n");
  await p8.waitForSelector('.dialog[aria-label="Rename note"]');
  await p8.keyboard.press("Enter");
  await p8.waitForSelector(".overlay", { state: "detached" });
  check(!(await p8.locator(".tab.active").getAttribute("data-path")).startsWith("."), "New note while a script is open goes to the vault, not the hidden scripts folder");
  await p8.locator(".cm-content").click();
  const doc8 = () => p8.evaluate(async () => (await import("/js/editor.js")).currentText());
  await p8.keyboard.type("- first item");
  let d0 = await doc8();
  await p8.keyboard.press("Tab");
  let d1 = await doc8();
  check(d1 !== d0, "Tab in the first list item changes the text: " + JSON.stringify(d1));
  await p8.keyboard.press("Control+a");
  await p8.keyboard.press("Delete");
  await p8.keyboard.type("plain words");
  d0 = await doc8();
  await p8.keyboard.press("Tab");
  d1 = await doc8();
  check(d1 !== d0 && /\s/.test(d1.slice("plain words".length)), "Tab at the end of a paragraph inserts an indent: " + JSON.stringify(d1));
  await p8.keyboard.press("Control+a");
  await p8.keyboard.press("Delete");
  await p8.keyboard.type("- a");
  await p8.waitForTimeout(300);
  await p8.keyboard.press("Enter");
  await p8.keyboard.type("b");
  await p8.keyboard.press("Tab");
  check((await doc8()) === "- a\n  - b", "Tab in the second item still nests it: " + JSON.stringify(await doc8()));
  await p8.keyboard.press("Control+a");
  await p8.keyboard.press("Delete");
  await p8.keyboard.type("```colibri\nlet a = 1");
  d0 = await doc8();
  await p8.keyboard.press("Tab");
  d1 = await doc8();
  check(d1 !== d0, "Tab in a code block inserts an indent: " + JSON.stringify(d1));
  await p8.context().close();

  // ---- v2 batch A: hover previews, block references, unlinked mentions, vault health ---------------------------
  const p9 = await newPage("?vault=1");
  await p9.waitForSelector('#left .tnode[data-path="Welcome.md"]');
  const mock9 = (fn, arg) => p9.evaluate(fn, arg);
  const doc9 = () => p9.evaluate(async () => (await import("/js/editor.js")).currentText());
  const file9 = (path) => p9.evaluate((p) => window.__mock.files.get(p)?.text, path);
  const open9 = async (path) => {
    await p9.evaluate(async (p) => (await import("/js/tabs.js")).openFile(p), path);
    await p9.waitForSelector(`.tab.active[data-path="${path}"]`);
    await p9.waitForFunction((p) => document.querySelector(".cm-content") && window.__mock.files.has(p), path);
    await p9.waitForTimeout(250);
  };
  const view9 = (fn, arg) => p9.evaluate(async ({ src, arg }) => {
    const v = (await import("/js/editor.js")).shownView();
    return new Function("v", "arg", "return (" + src + ")(v, arg)")(v, arg);
  }, { src: fn.toString(), arg });
  // A long Roadmap, so that "#Milestones" is far below the top of the note.
  await p9.evaluate(() => {
    const filler = Array.from({ length: 40 }, (_, i) => `Filler paragraph number ${i + 1} so the heading is far down.\n`).join("\n");
    window.__mock.outside.write("Projects/Quartz/Roadmap.md", `# Roadmap\n\n${filler}\n## Milestones\n\n1. Spike\n2. App shell\n3. Editing\n4. Links and backlinks\n`);
  });
  await open9("Welcome.md");
  await p9.waitForFunction(() => document.querySelectorAll(".cm-wikilink").length >= 1);

  step = "hover: a link shows the note after a moment, and closes on leaving";
  const link = p9.locator(".cm-wikilink", { hasText: "Getting started" });
  const lbox = await link.boundingBox();
  await p9.mouse.move(lbox.x + 8, lbox.y + lbox.height / 2);
  await p9.waitForTimeout(150);
  check((await p9.locator(".hover-pop").count()) === 0, "no popover before the delay");
  await p9.waitForSelector(".hover-pop", { timeout: 2000 });
  check((await p9.locator(".hover-pop").count()) === 1, "one popover");
  await p9.waitForSelector(".hover-pop .cm-content");
  const popText = await p9.locator(".hover-pop .cm-content").innerText();
  check(popText.includes("Open a folder as a vault") && popText.includes("Getting started"), "the popover shows the target note: " + popText.slice(0, 60));
  check((await p9.locator(".hover-pop .cm-h1").count()) === 1 && !popText.includes("# Getting started"), "it is rendered like the editor (live preview, no raw markup)");
  check((await p9.locator(".hover-pop .cm-content").getAttribute("contenteditable")) === "false", "the preview is read-only");
  check((await p9.locator(".hover-title").innerText()).includes("Getting started"), "the title names the note");
  const pb = await p9.locator(".hover-pop").boundingBox();
  check(pb.width <= 421 && pb.height <= 321, `the popover is at most 420x320 (${pb.width}x${pb.height})`);
  check(pb.y >= lbox.y + lbox.height - 1, "it opens below the link");
  await p9.screenshot({ path: `${shotsV2}/hover.png` });

  step = "hover: a grace period lets the pointer reach the popover";
  await p9.mouse.move(lbox.x + 8, lbox.y + lbox.height + 3, { steps: 2 });
  await p9.mouse.move(pb.x + 40, pb.y + 14, { steps: 4 });
  await p9.waitForTimeout(500);
  check((await p9.locator(".hover-pop").count()) === 1, "the popover stays when the pointer moved onto it");
  await p9.mouse.move(pb.x + pb.width / 2, pb.y + 60);
  await p9.mouse.move(700, 700, { steps: 3 });
  await p9.waitForTimeout(100);
  check((await p9.locator(".hover-pop").count()) === 1, "it does not close the instant the pointer leaves");
  await p9.waitForFunction(() => !document.querySelector(".hover-pop"), null, { timeout: 2000 });

  step = "hover: Ctrl shows it at once; Esc and a click elsewhere close it";
  await p9.keyboard.down("Control");
  await p9.mouse.move(lbox.x + 10, lbox.y + lbox.height / 2);
  await p9.waitForSelector(".hover-pop", { timeout: 300 });
  await p9.keyboard.up("Control");
  await p9.keyboard.press("Escape");
  await p9.waitForFunction(() => !document.querySelector(".hover-pop"));
  await p9.mouse.move(700, 700);
  await p9.mouse.move(lbox.x + 30, lbox.y + lbox.height / 2);
  await p9.waitForSelector(".hover-pop");
  await p9.mouse.click(900, 600);
  await p9.waitForFunction(() => !document.querySelector(".hover-pop"));

  step = "hover: links inside the popover preview too, scrolled to the heading";
  await p9.mouse.move(lbox.x + 12, lbox.y + lbox.height / 2);
  await p9.waitForSelector('.hover-pop[data-level="0"] .cm-wikilink');
  const inner = p9.locator('.hover-pop[data-level="0"] .cm-wikilink', { hasText: "the roadmap" });
  const ibox = await inner.boundingBox();
  await p9.mouse.move(ibox.x + 6, ibox.y + ibox.height / 2, { steps: 3 });
  await p9.waitForSelector('.hover-pop[data-level="1"] .cm-content', { timeout: 2000 });
  check((await p9.locator(".hover-pop").count()) === 2, "a second popover opens (one nesting level)");
  check((await p9.locator('.hover-pop[data-level="1"] .hover-where').innerText()).includes("Milestones"), "its title names the heading");
  await p9.waitForTimeout(300);
  const scrolled = await p9.evaluate(() => document.querySelector('.hover-pop[data-level="1"] .cm-scroller').scrollTop);
  check(scrolled > 200, "the roadmap preview is scrolled down to #Milestones (scrollTop " + scrolled + ")");
  const hb = await p9.locator('.hover-pop[data-level="1"] .cm-h2', { hasText: "Milestones" }).boundingBox();
  const body1 = await p9.locator('.hover-pop[data-level="1"] .hover-body').boundingBox();
  check(hb.y >= body1.y - 2 && hb.y < body1.y + body1.height, `the heading is in view in the preview (it cannot go higher: the note ends below it) (${hb.y} in ${body1.y})`);
  check((await p9.locator('.hover-pop[data-level="0"]').count()) === 1, "the first popover stays while the second one is on");
  const nested = p9.locator('.hover-pop[data-level="1"] .cm-wikilink');
  check((await nested.count()) === 0, "the roadmap note has no links (no third level to test)");
  await p9.keyboard.press("Escape");
  await p9.waitForFunction(() => !document.querySelector(".hover-pop"));

  step = "hover: clicking the title opens the note";
  await p9.mouse.move(lbox.x + 12, lbox.y + lbox.height / 2);
  await p9.waitForSelector(".hover-title");
  await p9.locator(".hover-title").click();
  await p9.waitForSelector('.tab.active[data-path="Getting started.md"]');
  await p9.waitForFunction(() => !document.querySelector(".hover-pop"));
  // ... and a link in the popover opens its note.
  await open9("Welcome.md");
  await p9.mouse.move(lbox.x + 12, lbox.y + lbox.height / 2);
  await p9.waitForSelector('.hover-pop[data-level="0"] .cm-wikilink');
  await p9.locator('.hover-pop[data-level="0"] .cm-wikilink', { hasText: "Welcome" }).click();
  await p9.waitForSelector('.tab.active[data-path="Welcome.md"]');
  await p9.waitForFunction(() => !document.querySelector(".hover-pop"));

  step = "hover: a link to a note that does not exist says so";
  await open9("Formatting.md");
  await p9.waitForSelector(".cm-wikilink-missing");
  await p9.evaluate(() => document.querySelector(".cm-scroller").scrollTop = 0);
  const miss = await p9.locator(".cm-wikilink-missing").first().boundingBox();
  await p9.mouse.move(miss.x + 6, miss.y + miss.height / 2);
  await p9.waitForSelector(".hover-pop.missing", { timeout: 2000 });
  check((await p9.locator(".hover-pop .hover-missing").innerText()) === "Note doesn't exist yet. Ctrl+click to create.", "the unresolved message");
  await p9.keyboard.press("Escape");

  step = "hover: also in source mode, and in the backlinks pane and the search results";
  await p9.evaluate(async () => (await import("/js/settings.js")).setSetting("live_preview", false));
  await p9.waitForSelector(".cm-editor.cm-source");
  await open9("Welcome.md");
  await p9.evaluate(() => document.querySelector(".cm-scroller").scrollTop = 0);
  const src = p9.locator("[data-wiki]", { hasText: "Getting started" }).first();
  const sbox = await src.boundingBox();
  await p9.mouse.move(sbox.x + 20, sbox.y + sbox.height / 2);
  await p9.waitForSelector(".hover-pop .cm-content", { timeout: 2000 });
  check((await p9.locator(".hover-pop .cm-content").innerText()).includes("Open a folder as a vault"), "the source mode link previews its note");
  await p9.keyboard.press("Escape");
  await p9.evaluate(async () => (await import("/js/settings.js")).setSetting("live_preview", true));
  await p9.waitForSelector(".cm-editor.cm-live");
  await p9.evaluate(async () => { (await import("/js/panels.js")).toggleRight(true); });
  await p9.waitForSelector("#backlinks .bl-card");
  const bl = p9.locator('#backlinks .bl-card[data-path="Getting started.md"] .bl-title');
  const blb = await bl.boundingBox();
  await p9.mouse.move(blb.x + 20, blb.y + blb.height / 2);
  await p9.waitForSelector(".hover-pop .cm-content", { timeout: 2000 });
  check((await p9.locator(".hover-pop .hover-title").innerText()).includes("Getting started"), "hovering a linked mention previews that note");
  await p9.keyboard.press("Escape");
  await p9.evaluate(async () => (await import("/js/search.js")).searchFor("basics"));
  await p9.waitForSelector(".sr-card .sr-title");
  const srt = await p9.locator(".sr-card .sr-title").first().boundingBox();
  await p9.mouse.move(srt.x + 20, srt.y + srt.height / 2);
  await p9.waitForSelector(".hover-pop .cm-content", { timeout: 2000 });
  check((await p9.locator(".hover-pop .hover-title").innerText()).includes("Welcome"), "hovering a search result previews that note");
  await p9.keyboard.press("Escape");
  await p9.mouse.move(900, 700);

  // ---- block references -------------------------------------------------------------------------------------
  step = "blocks: [[Note#^ lists the paragraphs of that note";
  await p9.evaluate(() => window.__mock.outside.write("Blocks.md", "# Blocks\n\nFirst paragraph here, about apples.\n\nSecond paragraph with text ^second1\n\n- a list item about pears\n\nA paragraph that\nspans two lines.\n"));
  await open9("Welcome.md");
  await p9.locator(".cm-content").click();
  await p9.keyboard.press("Control+End");
  await p9.keyboard.type("\n\nBlock: [[Blocks#^");
  await p9.waitForSelector(".cm-tooltip-autocomplete.cm-menu-block");
  const blockOpts = await p9.locator(".cm-tooltip-autocomplete li").allInnerTexts();
  check(blockOpts.length === 4, "four paragraphs are offered: " + JSON.stringify(blockOpts));
  check(blockOpts.some((o) => o.includes("First paragraph here, about apples.")) && blockOpts.some((o) => o.includes("^second1")) && blockOpts.some((o) => o.includes("a list item about pears")) && blockOpts.some((o) => o.includes("A paragraph that")), "the paragraphs, list item and multi-line paragraph with their ids: " + JSON.stringify(blockOpts));
  await p9.screenshot({ path: `${shotsV2}/block-complete.png` });
  await p9.keyboard.type("apples");
  await p9.waitForFunction(() => document.querySelectorAll(".cm-tooltip-autocomplete li").length === 1);

  step = "blocks: accepting writes the link and appends an id to the paragraph in the target note";
  await p9.keyboard.press("Enter");
  await p9.waitForFunction(() => /\[\[Blocks#\^[a-z0-9]{6}\]\]/.test(document.querySelector(".cm-content").innerText) || true);
  const welcome9 = await doc9();
  const m = /\[\[Blocks#\^([a-z0-9]{6})\]\]/.exec(welcome9);
  check(!!m, "the link with a generated id was inserted: " + JSON.stringify(welcome9.slice(-40)));
  const blockId = m[1];
  await p9.waitForFunction((id) => window.__mock.files.get("Blocks.md").text.includes("apples. ^" + id), blockId);
  check((await file9("Blocks.md")) === `# Blocks\n\nFirst paragraph here, about apples. ^${blockId}\n\nSecond paragraph with text ^second1\n\n- a list item about pears\n\nA paragraph that\nspans two lines.\n`, "the target note got ' ^id' at the end of that paragraph: " + JSON.stringify(await file9("Blocks.md")));
  check((await mockCalls(p9, "links.ensure_block")).length === 1, "the backend was asked once (links.ensure_block)");
  await p9.keyboard.type("\nAgain: [[Blocks#^");
  await p9.waitForSelector(".cm-tooltip-autocomplete.cm-menu-block");
  await p9.keyboard.type("second");
  await p9.waitForFunction(() => document.querySelectorAll(".cm-tooltip-autocomplete li").length === 1);
  await p9.keyboard.press("Enter");
  check((await doc9()).includes("Again: [[Blocks#^second1]]"), "a paragraph that has an id keeps it: " + JSON.stringify((await doc9()).slice(-30)));
  check((await mockCalls(p9, "links.ensure_block")).length === 1, "and the target note is not written again");
  await p9.keyboard.press("Escape");

  step = "blocks: the hover preview shows just that paragraph; Ctrl+click opens at the block";
  await p9.evaluate(() => document.querySelector(".cm-scroller").scrollTop = 1e6);
  await p9.keyboard.press("Control+Home");
  await p9.keyboard.press("Control+End");
  await p9.waitForTimeout(300);
  await p9.keyboard.press("Control+Home");
  await p9.waitForTimeout(200);
  const blockLink = p9.locator(".cm-wikilink", { hasText: "Blocks" }).first();
  await blockLink.scrollIntoViewIfNeeded();
  const bbox = await blockLink.boundingBox();
  await p9.mouse.move(bbox.x + 8, bbox.y + bbox.height / 2);
  await p9.waitForSelector(".hover-pop .cm-content", { timeout: 2000 });
  const hoverPara = await p9.locator(".hover-pop .cm-content").innerText();
  check(hoverPara.trim() === "First paragraph here, about apples.", "only the paragraph is shown, without its id: " + JSON.stringify(hoverPara));
  check((await p9.locator(".hover-pop .hover-where").innerText()) === "^" + blockId, "the title names the block");
  await p9.keyboard.press("Escape");
  await blockLink.click({ modifiers: ["Control"] });
  await p9.waitForSelector('.tab.active[data-path="Blocks.md"]');
  await p9.waitForTimeout(300);
  check((await view9((v) => v.state.doc.lineAt(v.state.selection.main.head).text)).startsWith("First paragraph here"), "Ctrl+click opened the note with the cursor on the block");

  step = "blocks: a block of this very note gets its id in this note";
  await p9.locator(".cm-content").click();
  await p9.keyboard.press("Control+End");
  await p9.keyboard.type("\nSee [[#^");
  await p9.waitForSelector(".cm-tooltip-autocomplete.cm-menu-block");
  await p9.keyboard.type("pears");
  await p9.waitForFunction(() => document.querySelectorAll(".cm-tooltip-autocomplete li").length === 1);
  await p9.keyboard.press("Enter");
  const here = await doc9();
  const hm = /See \[\[#\^([a-z0-9]{6})\]\]/.exec(here);
  check(!!hm && here.includes(`- a list item about pears ^${hm[1]}`), "the id was written at the item, in this note: " + JSON.stringify(here.slice(-90)));
  check((await mockCalls(p9, "links.ensure_block")).length === 1, "no backend write for the open note");
  await p9.keyboard.press("Escape");

  step = "blocks: renaming the note keeps #^id in the links";
  await p9.waitForTimeout(1200); // the autosave
  await p9.evaluate(async () => { const f = await import("/js/fileops.js"); await f.doRename("Blocks.md", "Blocks renamed"); });
  await p9.waitForFunction((id) => window.__mock.files.get("Welcome.md").text.includes(`[[Blocks renamed#^${id}]]`), blockId, { timeout: 3000 });
  check((await file9("Welcome.md")).includes("[[Blocks renamed#^second1]]"), "both block links were rewritten, ids kept");

  // ---- unlinked mentions ------------------------------------------------------------------------------------
  step = "unlinked: the pane lists plain-text mentions of the open note";
  await p9.evaluate(() => {
    window.__mock.outside.write("Mentions.md", "---\ntitle: x\n---\n# Roadmap thoughts\nThe roadmap is long.\nSee `roadmap` in code and [[Roadmap]] linked and [the roadmap](https://example.com/roadmap).\nA RoadMap in odd case, and a Brainstorm here.\n");
    window.__mock.outside.write("Projects/Quartz/Ideas.md", "---\naliases: [Brainstorm]\n---\n# Ideas\n\n- Graph view\n");
  });
  await open9("Projects/Quartz/Roadmap.md");
  await p9.waitForSelector("#unlinked .bl-card");
  const ulNames = await p9.locator("#unlinked .bl-card .bl-name").allInnerTexts();
  check(JSON.stringify(ulNames) === JSON.stringify(["Inbox", "Mentions"]), "notes that mention the Roadmap in plain text: " + JSON.stringify(ulNames));
  check((await p9.locator("#right .section-title", { hasText: /^Unlinked mentions/ }).count()) === 1, "an Unlinked mentions header");
  check((await p9.locator("#unlinked-count").innerText()) === "2", "the header counts the notes");
  const mentionsCard = p9.locator('#unlinked .bl-card[data-path="Mentions.md"]');
  const ctxTexts = await mentionsCard.locator(".bl-ctx").allInnerTexts();
  check(ctxTexts.length === 2 && ctxTexts[0] === "The roadmap is long." && ctxTexts[1].startsWith("A RoadMap in odd case"), "only the two real mentions of Mentions.md (not the heading, the code, the links): " + JSON.stringify(ctxTexts));
  check((await mentionsCard.locator(".bl-ctx mark").first().innerText()) === "roadmap", "the mention is marked");
  check((await mentionsCard.locator(".ul-link").count()) === 2, "each mention has a Link button");
  await p9.screenshot({ path: `${shotsV2}/unlinked.png` });

  step = "unlinked: Link turns the mention into [[Name]] or [[Name|as written]]";
  await mentionsCard.locator(".ul-link").nth(1).click();
  await p9.waitForFunction(() => window.__mock.files.get("Mentions.md").text.includes("[[Roadmap|RoadMap]]"));
  check((await file9("Mentions.md")).includes("A [[Roadmap|RoadMap]] in odd case"), "case differs: the text as written is the alias: " + JSON.stringify(await file9("Mentions.md")));
  await p9.waitForFunction(() => document.querySelectorAll('#unlinked .bl-card[data-path="Mentions.md"] .ul-link').length === 1);
  const inbox = p9.locator('#unlinked .bl-card[data-path="Inbox.md"]');
  await inbox.locator(".ul-link").click();
  await p9.waitForFunction(() => window.__mock.files.get("Inbox.md").text.includes("Read the [[Roadmap|roadmap]]"));
  await p9.waitForFunction(() => document.querySelectorAll("#unlinked .bl-card").length === 1);
  await mentionsCard.locator(".ul-link").click();
  await p9.waitForFunction(() => window.__mock.files.get("Mentions.md").text.includes("The [[Roadmap|roadmap]] is long."));
  await p9.waitForFunction(() => document.querySelectorAll("#unlinked .bl-card").length === 0);
  check((await p9.locator("#unlinked .panel-empty").innerText()).includes("No other note mentions"), "the list is empty when all are linked");
  await p9.waitForFunction(() => document.querySelectorAll("#backlinks .bl-card").length >= 3);
  check((await p9.locator('#backlinks .bl-card[data-path="Inbox.md"]').count()) === 1, "Inbox is a linked mention now");

  step = "unlinked: a note that changed since the list was made is not touched";
  await open9("Projects/Quartz/Ideas.md");
  await p9.waitForSelector('#unlinked .bl-card[data-path="Mentions.md"]');
  const stale = p9.locator('#unlinked .bl-card[data-path="Mentions.md"] .ul-link');
  check((await stale.count()) === 1, "an alias from the front matter finds a mention (Brainstorm)");
  await p9.evaluate(() => window.__mock.outside.write("Mentions.md", "Rewritten: a brainstorm is now different here.\n", { silent: true }));
  const beforeMention = await file9("Mentions.md");
  await stale.click();
  await p9.waitForSelector(".toast.warn");
  check((await file9("Mentions.md")) === beforeMention, "nothing was written over the changed note");
  check((await p9.locator(".toast.warn").first().innerText()).includes("changed"), "the user is told: " + (await p9.locator(".toast.warn").first().innerText()));
  await p9.waitForFunction(() => document.querySelector('#unlinked .bl-card[data-path="Mentions.md"] .bl-ctx')?.innerText.startsWith("Rewritten"));
  await stale.click();
  await p9.waitForFunction(() => window.__mock.files.get("Mentions.md").text.includes("a [[Ideas|brainstorm]] is now"));

  // ---- vault health -----------------------------------------------------------------------------------------
  step = "health: the report has its sections";
  await p9.evaluate(() => {
    window.__mock.outside.write("Empty.md", "");
    window.__mock.outside.write("Archive/Overview.md", "# Archive overview\n");
    window.__mock.outside.write("Lonely.md", "No links in or out.\n");
    window.__mock.outside.write("Linker.md", "Look at [[Nowhere]] and [[Blocks renamed#^nothere]].\n");
  });
  await p9.waitForTimeout(300);
  await p9.locator("#open-health").click();
  await p9.waitForSelector('.dialog[aria-label="Vault health"] .hl-section');
  await p9.waitForFunction(() => document.querySelectorAll(".hl-section").length === 5);
  const titles = await p9.locator(".hl-section h3").allInnerTexts();
  check(titles.map((t) => t.replace(/ · \d+$/, "").toLowerCase()).join("|") === "broken links|orphan notes|unused attachments|empty notes|duplicate note names", "sections: " + titles);
  const section = (id) => p9.locator(`.hl-section[data-section="${id}"]`);
  const brokenRows = await section("broken").locator(".hl-item .hl-label").allInnerTexts();
  check(brokenRows.includes("[[Quick capture]]") && brokenRows.includes("[[Nowhere]]") && brokenRows.includes("[[Blocks renamed#^nothere]]"), "broken links: " + JSON.stringify(brokenRows));
  const quick = section("broken").locator(".hl-item", { hasText: "[[Quick capture]]" });
  check((await quick.locator(".hl-detail").innerText()).includes("in Formatting") && (await quick.locator(".hl-detail").innerText()).includes("line 3"), "source note and line: " + (await quick.locator(".hl-detail").innerText()));
  check((await section("broken").locator(".hl-item", { hasText: "nothere" }).locator(".hl-btn").innerText()) === "Open", "a missing paragraph can be opened, not created");
  const orphanRows = await section("orphans").locator(".hl-label").allInnerTexts();
  check(orphanRows.includes("Lonely") && !orphanRows.some((r) => /^2026-12/.test(r)), "orphans without the Daily notes: " + JSON.stringify(orphanRows));
  await section("orphans").locator("#health-daily").check();
  const withDaily = await section("orphans").locator(".hl-label").allInnerTexts();
  check(withDaily.includes("2026-12-03") && withDaily.length === orphanRows.length + 2, "the toggle brings the Daily notes in: " + JSON.stringify(withDaily));
  await section("orphans").locator("#health-daily").uncheck();
  const unused = await section("attachments").locator(".hl-label").allInnerTexts();
  check(JSON.stringify(unused) === JSON.stringify(["logo.png"]), "unused attachments (quartz.png is embedded): " + JSON.stringify(unused));
  check((await section("empty").locator(".hl-label").allInnerTexts()).join() === "Empty", "empty notes: " + (await section("empty").locator(".hl-label").allInnerTexts()));
  const dupText = await section("duplicates").innerText();
  check(dupText.includes("Overview") && dupText.includes("Projects/Overview.md") && dupText.includes("Archive/Overview.md"), "duplicate names list both paths: " + dupText.slice(0, 120));
  check((await p9.locator("#health-summary").innerText()).includes("things to look at"), "summary: " + (await p9.locator("#health-summary").innerText()));
  await p9.evaluate(() => document.querySelectorAll(".toast").forEach((t) => t.remove()));
  await p9.screenshot({ path: `${shotsV2}/health.png` });

  step = "health: Create note, Move to trash (with confirmation), and opening at the line";
  await quick.locator(".hl-btn").click();
  await p9.waitForFunction(() => window.__mock.files.has("Quick capture.md"));
  await p9.waitForFunction(() => ![...document.querySelectorAll('.hl-section[data-section="broken"] .hl-label')].some((e) => e.textContent === "[[Quick capture]]"));
  const logo = section("attachments").locator(".hl-item", { hasText: "logo.png" });
  await logo.locator(".hl-btn").click();
  check((await logo.locator(".hl-btn").allInnerTexts()).join() === "Cancel,Move to trash", "a second click is needed: " + (await logo.locator(".hl-btn").allInnerTexts()));
  await logo.locator(".hl-btn", { hasText: "Cancel" }).click();
  check((await section("attachments").locator(".hl-item .hl-btn").allInnerTexts()).join() === "Move to trash", "Cancel goes back");
  check(await p9.evaluate(() => window.__mock.files.has("logo.png")), "nothing was trashed yet");
  await section("attachments").locator(".hl-item .hl-btn").click();
  await section("attachments").locator(".hl-btn.danger").click();
  await p9.waitForFunction(() => !window.__mock.files.has("logo.png") && [...window.__mock.trash.keys()].some((k) => k.endsWith("logo.png")));
  await p9.waitForFunction(() => document.querySelector('.hl-section[data-section="attachments"] .hl-none'));
  check((await section("attachments").locator("h3").innerText()).endsWith("· 0"), "the attachment section is empty now");
  await section("broken").locator(".hl-item", { hasText: "[[Nowhere]]" }).locator(".hl-text").click();
  await p9.waitForSelector('.tab.active[data-path="Linker.md"]');
  check((await p9.locator(".overlay").count()) === 0, "the dialog closed");
  check((await view9((v) => v.state.doc.lineAt(v.state.selection.main.head).number)) === 1, "the note opened at the line of the broken link");

  step = "health: the palette command and Esc";
  await p9.keyboard.press("Control+p");
  await p9.keyboard.type("vault health");
  await p9.keyboard.press("Enter");
  await p9.waitForSelector('.dialog[aria-label="Vault health"]');
  await p9.keyboard.press("Escape");
  await p9.waitForSelector(".overlay", { state: "detached" });
  await p9.context().close();

  step = "selftest flow";
  const page2 = await newPage("?selftest");
  await page2.waitForFunction(() => window.__mock && window.__mock.selftest, null, { timeout: 15000 });
  const st = await page2.evaluate(() => window.__mock.selftest);
  check(st.ok === true, `selftest.done ok:true (got ${JSON.stringify(st)})`);
  await page2.context().close();
  await page.context().close();
} catch (e) {
  failures.push(e.stack || String(e));
}

await browser.close();
server.close();
if (errors.length) failures.push("browser errors:\n  " + errors.join("\n  "));
if (failures.length) {
  console.error("UI SMOKE FAILED\n" + failures.join("\n"));
  process.exit(1);
}
console.log("UI SMOKE OK (screenshots in " + shots + ")");
