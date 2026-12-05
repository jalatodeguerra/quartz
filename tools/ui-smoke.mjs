// Playwright smoke test for the Quartz UI against the in-memory mock backend.
//   node tools/ui-smoke.mjs        (screenshots go to /tmp/quartz-shots/)
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { extname, join, normalize, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ui = resolve(dirname(fileURLToPath(import.meta.url)), "../ui");
const shots = "/tmp/quartz-shots";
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
  check(await page.locator(".cm-content").getAttribute("contenteditable") === "false", "editor is not editable");
  check(await page.locator(".cm-content").getAttribute("aria-readonly") === "true", "editor is read only");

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
