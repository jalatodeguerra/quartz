// Vault scripts: the Scripts pane (left panel), the commands and hotkeys scripts declare, the log of their
// runs, and what a script may ask of the page (`app.notify`, `app.status`, `app.open`). The scripts
// themselves live in <vault>/.colibri/scripts/*.colibri and are run by the backend (scripts.colibri).
//
// Backend methods: scripts.list, scripts.start, scripts.run, scripts.toggle, scripts.new, scripts.reveal,
// scripts.log.clear. Events: scripts.changed {scripts}, scripts.log {entry}, app.notify {text, script},
// app.status {text, script}, app.open {path, script}.
import { state, on, emit, setTree, addScriptFiles } from "./state.js";
import { request, onEvent } from "./backend.js";
import { el, toast } from "./dom.js";
import { icon } from "./icons.js";
import { defineCommand, removeCommands, allCommands, parseKeys } from "./commands.js";
import { openFile } from "./tabs.js";
import { openRename } from "./dialogs.js";
import { menuAt } from "./menu.js";
import { flushAll } from "./editor.js";

const MAX_LOG = 500;
const SCRIPT_PREFIX = "script:";

/** Keys the editor and the system use that a script may not take over (the registry only lists the app's own). */
const RESERVED = ["Ctrl+A", "Ctrl+C", "Ctrl+V", "Ctrl+X", "Ctrl+Z", "Ctrl+Y", "Ctrl+Shift+Z", "Ctrl+B", "Ctrl+I", "Ctrl+K", "Ctrl+D", "Ctrl+H", "Ctrl+G", "Ctrl+R", "Ctrl+T", "Ctrl+Q", "Alt+F4", "Ctrl+Alt+Delete"];

let dom = null; // { list, log, ... } once the pane exists
let stick = true;

// ---- state -------------------------------------------------------------------------------------------------

/** Replaces the list of scripts (backend event or answer) and brings everything that depends on it up to date. */
export function setScripts(list) {
  const before = state.scripts.map((s) => s.file).join("\n");
  state.scripts = list;
  for (const [path, node] of [...state.files]) if (node.script) state.files.delete(path);
  addScriptFiles();
  registerCommands();
  emit("scripts");
  // Tabs of scripts that came or went: the tab bar and the editor look at the tree.
  if (before !== list.map((s) => s.file).join("\n")) emit("tree");
}

// ---- commands and hotkeys -----------------------------------------------------------------------------------

function sameKeys(a, b) {
  return !!a && !!b && a.ctrl === b.ctrl && a.shift === b.shift && a.alt === b.alt && a.key === b.key;
}

/** The name of what already uses this key, or "" when it is free. */
function keyConflict(keys) {
  const spec = parseKeys(keys);
  if (!spec) return "";
  for (const c of allCommands()) {
    if (c.id.startsWith(SCRIPT_PREFIX)) continue;
    if (c.spec && sameKeys(c.spec, spec)) return c.name;
  }
  for (const k of RESERVED) if (sameKeys(parseKeys(k), spec)) return "the editor (" + k + ")";
  return "";
}

/** Registers "Script: <name>" for every script that asks for the palette or a hotkey. */
function registerCommands() {
  removeCommands(SCRIPT_PREFIX);
  state.scriptConflicts = new Map();
  for (const s of state.scripts) {
    if (!s.palette && !s.hotkey) continue;
    let keys;
    if (s.hotkey && s.hotkey_bound) {
      const clash = keyConflict(s.hotkey);
      if (clash) state.scriptConflicts.set(s.id, `${s.hotkey} is already used by ${clash}, so the script has no hotkey`);
      else keys = s.hotkey;
    }
    defineCommand({
      id: SCRIPT_PREFIX + s.id,
      name: "Script: " + s.name,
      group: "Script",
      keys,
      desc: s.description || "Run the script " + s.name + ".",
      hidden: !s.palette,
      when: () => !!state.vault && state.scripts.some((x) => x.id === s.id && x.enabled),
      run: (info) => runScript(s.id, info && info.via === "hotkey" ? "hotkey" : "palette"),
    });
  }
}

// ---- running and the log ------------------------------------------------------------------------------------

export async function runScript(id, trigger = "manual") {
  try {
    await flushAll(); // the script sees the note as it is on screen
    await request("scripts.run", { id, trigger, path: state.active && /\.md$/i.test(state.active) ? state.active : "" });
  } catch (e) {
    toast(e.message);
  }
}

function logLine(entry) {
  state.scriptLog.push(entry);
  if (state.scriptLog.length > MAX_LOG) state.scriptLog.splice(0, state.scriptLog.length - MAX_LOG);
}

const p2 = (n) => String(n).padStart(2, "0");

function clock(unix) {
  const d = new Date(unix * 1000);
  return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}

function ago(unix) {
  const s = Math.max(0, Math.round(Date.now() / 1000 - unix));
  if (s < 5) return "just now";
  if (s < 60) return s + " s ago";
  if (s < 3600) return Math.floor(s / 60) + " min ago";
  if (s < 86400) return Math.floor(s / 3600) + " h ago";
  return Math.floor(s / 86400) + " d ago";
}

function fmtMs(ms) {
  return ms >= 1000 ? (ms / 1000).toFixed(1) + " s" : Math.round(ms) + " ms";
}

// ---- the pane -------------------------------------------------------------------------------------------------

/** Trigger badges of a script: palette, key, hooks, timer. */
function badges(s) {
  const out = [];
  if (s.palette) out.push(el("span.sc-badge.pal", { title: "In the command palette" }, "palette"));
  if (s.hotkey) {
    const clash = state.scriptConflicts.get(s.id) || (!s.hotkey_bound ? "another script has this key" : "");
    out.push(el("span.sc-badge.key" + (clash ? ".bad" : ""), { title: clash || "Hotkey" }, s.hotkey + (clash ? " (not bound)" : "")));
  }
  for (const h of s.hooks) out.push(el("span.sc-badge.hook", { title: "Runs on " + h }, h));
  if (s.every) out.push(el("span.sc-badge.timer", { title: "Runs every " + s.every_label }, "every " + s.every_label));
  if (!out.length) out.push(el("span.sc-none", {}, "run by hand"));
  return out;
}

function lastRun(s) {
  if (s.running) return el("span.sc-last.running", {}, el("span.sc-dot"), "running…");
  if (!s.last) return el("span.sc-last", {}, "never run");
  return el("span.sc-last " + (s.last.ok ? "ok" : "fail"), { title: new Date(s.last.at * 1000).toLocaleString() },
    el("span.sc-dot"), (s.last.ok ? "ok" : "failed") + " · " + fmtMs(s.last.ms) + " · " + ago(s.last.at));
}

function row(s) {
  const problems = s.problems || [];
  const conflict = state.scriptConflicts.get(s.id);
  const notes = [...problems, ...(conflict ? [conflict] : [])];
  return el("div.sc-row" + (s.enabled ? "" : ".off"), { "data-id": s.id, oncontextmenu: (e) => scriptMenu(e, s) },
    el("div.sc-top", {},
      el("button.sc-main", { title: s.description ? s.description + "\n" + s.file : s.file, "aria-label": "Edit " + s.name, onclick: () => editScript(s) },
        el("span.sc-name", {}, s.name),
      ),
      el("button.switch", {
        role: "switch", "aria-checked": String(s.enabled), "aria-label": (s.enabled ? "Disable " : "Enable ") + s.name,
        title: s.enabled ? "On: triggers run it. Click to switch off." : "Off: only Run now works. Click to switch on.",
        onclick: () => toggleScript(s),
      }),
      el("button.ic.ic-26.sc-run", { "aria-label": "Run " + s.name, title: "Run now", onclick: () => runScript(s.id, "manual"), html: icon("play", 12) }),
    ),
    el("div.sc-triggers", {}, ...badges(s)),
    lastRun(s),
    ...notes.map((n) => el("div.sc-problem", { title: n }, icon("warn", 12), el("span", {}, n))),
  );
}

function scriptMenu(e, s) {
  menuAt(e, [
    { label: "Run now", run: () => runScript(s.id, "manual") },
    { label: "Edit", run: () => editScript(s) },
    { label: s.enabled ? "Switch off" : "Switch on", run: () => toggleScript(s) },
  ], { label: "Script menu" });
}

function renderList() {
  if (!dom) return;
  if (!state.scripts.length) {
    dom.list.replaceChildren(el("div.panel-empty", {}, "No scripts yet. A script is a Colibri file in .colibri/scripts that runs from the palette, a key, a hook or a timer."));
    return;
  }
  dom.list.replaceChildren(...state.scripts.map(row));
}

function entryNode(x) {
  const head = el("div.sl-head", {},
    el("span.sl-time", {}, clock(x.at)),
    el("span.sl-name", {}, x.name),
    el("span.sl-trig", {}, x.trigger),
    x.kind === "skipped" ? null : el("span.sl-ms", {}, fmtMs(x.ms)));
  const body = [];
  if (x.output) body.push(el("div.sl-out", {}, x.output.replace(/\n$/, "")));
  if (x.error) body.push(el("div.sl-err", {}, x.error));
  else if (x.kind === "skipped") body.push(el("div.sl-note", {}, "skipped"));
  return el("div.sl-entry." + x.kind, { "data-n": x.n }, head, ...body);
}

function renderLog() {
  if (!dom) return;
  const log = dom.log;
  log.replaceChildren(...state.scriptLog.map(entryNode));
  if (!state.scriptLog.length) log.append(el("div.sl-empty", {}, "Run a script to see its output here."));
  if (stick) log.scrollTop = log.scrollHeight;
}

/** Adds one entry without redrawing the rest. */
function appendEntry(x) {
  if (!dom) return;
  const log = dom.log;
  if (!state.scriptLog.length || log.querySelector(".sl-empty")) return renderLog();
  log.append(entryNode(x));
  while (log.children.length > MAX_LOG) log.firstChild.remove();
  if (stick) log.scrollTop = log.scrollHeight;
}

// ---- actions --------------------------------------------------------------------------------------------------

function editScript(s) {
  addScriptFiles();
  openFile(s.file);
}

async function toggleScript(s) {
  try {
    await request("scripts.toggle", { id: s.id, enabled: !s.enabled });
  } catch (e) {
    toast(e.message);
  }
}

/** "New script": asks for a name, writes the template and opens it in an editor tab. */
export function newScript() {
  openRename({
    title: "New script",
    value: "My script",
    submit: async (name) => {
      const made = await request("scripts.new", { name });
      if (!state.scripts.some((s) => s.id === made.id)) setScripts([...state.scripts, made].sort((a, b) => a.id.localeCompare(b.id)));
      editScript(made);
    },
  });
}

export async function revealScripts() {
  try {
    await request("scripts.reveal", {});
  } catch (e) {
    toast("Could not open the folder: " + e.message);
  }
}

async function clearLog() {
  state.scriptLog = [];
  renderLog();
  try {
    await request("scripts.log.clear", {});
  } catch (e) { /* the page's log is already empty */ }
}

/** `app.open`: opens a note a script named. A note the script just made is not in the tree yet. */
async function openForScript(path) {
  if (!state.vault) return;
  if (!state.files.has(path)) {
    try {
      const { tree } = await request("vault.tree", {});
      setTree(tree);
    } catch (e) { /* the message below says it */ }
  }
  if (!openFile(path)) toast(`A script asked to open "${path}", which is not in the vault.`, "warn");
}

// ---- the vault comes and goes --------------------------------------------------------------------------------

/** Loads the scripts of the vault just opened (before the tabs are restored: a script may be open in one). */
export async function loadScripts() {
  try {
    const r = await request("scripts.list", {});
    state.scriptLog = r.log || [];
    setScripts(r.scripts || []);
    renderLog();
  } catch (e) {
    state.scripts = [];
    state.scriptLog = [];
  }
}

/** The vault is on screen: the `app.start` scripts may run. */
export function startScripts() {
  return request("scripts.start", {}).catch(() => {});
}

export function resetScripts() {
  state.scripts = [];
  state.scriptLog = [];
  state.scriptStatus = new Map();
  state.scriptConflicts = new Map();
  removeCommands(SCRIPT_PREFIX);
  emit("scripts");
  emit("scriptstatus");
  renderList();
  renderLog();
}

// ---- wiring --------------------------------------------------------------------------------------------------

export function initScripts(pane) {
  state.scriptConflicts = new Map();
  const list = el("div.sc-list", { id: "script-list", "aria-label": "Scripts" });
  const log = el("div.sc-log", { id: "script-log", role: "log", "aria-label": "Script output", tabindex: "0" });
  log.addEventListener("scroll", () => { stick = log.scrollHeight - log.scrollTop - log.clientHeight < 24; });
  dom = { list, log };
  pane.classList.add("scripts-pane");
  pane.replaceChildren(
    list,
    el("div.sc-actions", {},
      el("button.row.sc-new", { id: "script-new", onclick: () => newScript() }, el("span", { style: "display:flex", html: icon("plus", 13, "", 2) }), "New script"),
      el("button.row.sc-folder", { id: "script-folder", title: "Open the scripts folder in the file manager", onclick: () => revealScripts() }, el("span", { style: "display:flex", html: icon("files", 13) }), "Open scripts folder"),
    ),
    el("div.sc-out", {},
      el("div.sc-out-head", {},
        el("span.con-title", {}, "Output"),
        el("span.spacer"),
        el("button.con-clear", { id: "script-clear", onclick: () => clearLog() }, "Clear")),
      log,
    ),
    el("div.sc-hint", {}, "Scripts live in .colibri/scripts and can only touch this vault."),
  );
  on("scripts", renderList);
  on("vault", () => { if (!state.vault) resetScripts(); });
  // Times in the rows ("3 min ago") are redrawn now and then while the pane shows.
  setInterval(() => { if (state.pane === "scripts" && state.leftOpen && state.scripts.some((s) => s.last)) renderList(); }, 30000);
  renderList();
  renderLog();

  onEvent("scripts.changed", (d) => setScripts(d.scripts || []));
  onEvent("scripts.log", (d) => { logLine(d.entry); appendEntry(d.entry); });
  onEvent("app.notify", (d) => toast(d.text, "info"));
  onEvent("app.status", (d) => {
    const key = d.script || "console";
    if (d.text) state.scriptStatus.set(key, d.text); else state.scriptStatus.delete(key);
    emit("scriptstatus");
  });
  onEvent("app.open", (d) => { openForScript(d.path); });
}
