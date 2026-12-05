// The command registry: every action of the app in one place. A command has an id, a name (shown in
// the palette), a hotkey (shown in Settings > Hotkeys and in the palette, and matched by main.js) and
// run(). The palette lists them, Settings lists their hotkeys, and the keyboard handler runs them.
//
//   defineCommand({ id, name, group, keys: "Ctrl+Shift+F", desc, run, when?, global?, inModal?, passive?, hidden? })
//   run({ via })  says how it was started: "palette" or "hotkey" (most commands ignore it).
//
//   keys     "Ctrl+O", "Ctrl+Shift+L", "F2", "Alt+Left"; Ctrl also matches Cmd so the page works on a Mac.
//   when     () => bool: the command is offered (and run) only then.
//   global   works outside a vault too (settings).
//   inModal  works while a dialog is open (the dialogs that open from a key toggle themselves).
//   passive  the hotkey is handled elsewhere (the editor, the capture handler for Alt+Left): only listed.
//   hidden   not offered in the palette (listed in Settings > Hotkeys only).

const registry = new Map();

const KEY_NAMES = { esc: "escape", left: "arrowleft", right: "arrowright", up: "arrowup", down: "arrowdown", enter: "enter", space: " " };

/** "Ctrl+Shift+F" -> { ctrl, shift, alt, key } with key as KeyboardEvent.key in lower case. */
export function parseKeys(keys) {
  if (!keys) return null;
  const parts = keys.split("+");
  // "Ctrl++" would be a plus; none of ours is, but "Ctrl+," ends in a comma and splits fine.
  const spec = { ctrl: false, shift: false, alt: false, key: "" };
  for (const p of parts) {
    const low = p.toLowerCase();
    if (low === "ctrl" || low === "cmd" || low === "mod") spec.ctrl = true;
    else if (low === "shift") spec.shift = true;
    else if (low === "alt") spec.alt = true;
    else spec.key = KEY_NAMES[low] || low;
  }
  return spec;
}

export function defineCommand(cmd) {
  if (registry.has(cmd.id)) throw new Error("command defined twice: " + cmd.id);
  registry.set(cmd.id, { group: "App", desc: "", ...cmd, spec: parseKeys(cmd.keys) });
}

/** Removes every command whose id starts with `prefix` (the commands of vault scripts come and go). */
export function removeCommands(prefix) {
  for (const id of [...registry.keys()]) if (id.startsWith(prefix)) registry.delete(id);
}

export function getCommand(id) {
  return registry.get(id) || null;
}

/** Every command, in the order they were defined. */
export function allCommands() {
  return [...registry.values()];
}

/** The commands the palette offers right now. */
export function paletteCommands() {
  return allCommands().filter((c) => !c.hidden && (!c.when || c.when()));
}

/** The commands that have a hotkey (for Settings > Hotkeys). */
export function hotkeyCommands() {
  return allCommands().filter((c) => c.keys);
}

/** The command a keydown event stands for, or null. */
export function matchCommand(e) {
  const key = (e.key || "").toLowerCase();
  const ctrl = e.ctrlKey || e.metaKey;
  for (const c of registry.values()) {
    const s = c.spec;
    if (!s || c.passive || s.key !== key) continue;
    if (s.ctrl !== ctrl || s.shift !== e.shiftKey || s.alt !== e.altKey) continue;
    return c;
  }
  return null;
}

/** Runs a command by id (false when it does not exist or is not available). */
export function runCommand(id) {
  const c = registry.get(id);
  if (!c || (c.when && !c.when())) return false;
  noteUsed(id);
  const out = c.run({ via: "palette" });
  if (out && typeof out.catch === "function") out.catch((e) => console.error("command " + id + " failed", e));
  return true;
}

// ---- recently used --------------------------------------------------------------------------------------

const STORE_KEY = "quartz.recentCommands";
const MAX_RECENT = 20;
let recent = null;

function load() {
  if (recent) return recent;
  try {
    const list = JSON.parse(localStorage.getItem(STORE_KEY) || "[]");
    recent = Array.isArray(list) ? list.filter((x) => typeof x === "string") : [];
  } catch (e) {
    recent = [];
  }
  return recent;
}

/** Command ids, the one used last first. */
export function recentCommandIds() {
  return [...load()];
}

export function noteUsed(id) {
  const list = load();
  const i = list.indexOf(id);
  if (i >= 0) list.splice(i, 1);
  list.unshift(id);
  list.length = Math.min(list.length, MAX_RECENT);
  try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); } catch (e) { /* no storage: recents last for this session */ }
}
