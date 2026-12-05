// Playwright smoke test for the Quartz UI against the in-memory mock backend.
//   node tools/ui-smoke.mjs        (screenshots go to /tmp/quartz-shots-m4/)
// Covers the app shell, editing and files (milestone 3) and live preview, the editing helpers, folding
// and the outline (milestone 4). Any console error fails the run.
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { extname, join, normalize, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ui = resolve(dirname(fileURLToPath(import.meta.url)), "../ui");
const shots = "/tmp/quartz-shots-m4";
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
  check((await tabCount(p4)) === nTabs, "Ctrl+click on a missing note's link does nothing");
  await p4.locator(".cm-wikilink:not(.cm-wikilink-missing)", { hasText: "Welcome" }).first().click({ modifiers: ["Control"] });
  await p4.waitForSelector('.tab.active[data-path="Welcome.md"]');
  check((await tabCount(p4)) === nTabs + 1, "Ctrl+click on [[Welcome]] opens that note");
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
