// Playwright smoke test for the Quartz UI against the in-memory mock backend.
//   node tools/ui-smoke.mjs        (screenshots go to /tmp/quartz-shots-m3/)
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { extname, join, normalize, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ui = resolve(dirname(fileURLToPath(import.meta.url)), "../ui");
const shots = "/tmp/quartz-shots-m3";
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".txt": "text/plain" };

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
