// A stand-in for vault scripts (scripts.colibri) and the language server (shell/src/complete.rs), for the UI
// tests in a plain browser. Scripts are the `.colibri` files under `.colibri/scripts/` of the mock disk; the
// header is parsed like the real one, and a run understands just enough: `app.notify/status/open("text")` with
// `{vault.today()}` holes, `print("text")`, and the two sample scripts (a word count and a daily note) by what
// they do. Hooks fire for the in-app actions (save, create, rename, trash, open), like the real backend.
//
// Methods: scripts.list/start/run/toggle/new/reveal/log.clear, code.complete, code.diagnose.
// Events: scripts.changed {scripts}, scripts.log {entry}, app.notify, app.status, app.open.

export const SCRIPTS_DIR = ".colibri/scripts";
const HOOKS = ["app.start", "note.opened", "note.saved", "note.created", "note.renamed", "note.deleted"];
const MAX_LOG = 500;

export const WORD_COUNT = `// @name Word count goal
// @description Shows progress toward a 500-word goal for the open note in the status bar.
// @on note.opened
// @on note.saved

import app
import event
import vault

/// Counts the words of a text: runs of characters between white space.
fn count_words(text: str) -> int {
    let mut n = 0
    let mut inside = false
    for c in text.chars() {
        if c.is_whitespace() {
            inside = false
        } else if !inside {
            inside = true
            n += 1
        }
    }
    return n
}

fn main() -> Result[()] {
    let note = event.path() or {
        return ok(())
    }
    let words = count_words(vault.read(note)?)
    app.status("{words} / 500 words")
    return ok(())
}
`;

export const DAILY_NOTE = `// @name Daily note
// @description Opens today's note in Daily/, and makes it first when it is missing.
// @palette

import app
import vault

fn main() -> Result[()] {
    let note = "Daily/{vault.today()}.md"
    if !vault.exists(note) {
        vault.write(note, "# {vault.today()}\\n\\n")?
    }
    app.open(note)
    return ok(())
}
`;

const p2 = (n) => String(n).padStart(2, "0");
const today = () => { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };

function parseHeader(source, fallback) {
  const h = { name: fallback, description: "", palette: false, hotkey: "", hooks: [], every: 0, problems: [] };
  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === "") continue;
    if (!t.startsWith("//")) break;
    const m = /^\/\/\s*@(\w+)\s*(.*)$/.exec(t);
    if (!m) continue;
    const [, key, rest] = m;
    if (key === "name") h.name = rest.trim() || fallback;
    else if (key === "description") h.description = rest.trim();
    else if (key === "palette") h.palette = true;
    else if (key === "hotkey") h.hotkey = rest.trim();
    else if (key === "on") {
      if (!HOOKS.includes(rest.trim())) h.problems.push(`line ${i + 1}: unknown hook \`${rest.trim()}\``);
      else if (!h.hooks.includes(rest.trim())) h.hooks.push(rest.trim());
    } else if (key === "every") {
      const e = /^(\d+)\s*([smh])$/.exec(rest.trim());
      if (!e) h.problems.push(`line ${i + 1}: \`@every\` wants a number and s, m or h`);
      else {
        let secs = Number(e[1]) * { s: 1, m: 60, h: 3600 }[e[2]];
        if (secs < 10) { h.problems.push(`line ${i + 1}: \`@every\` is at least 10 s`); secs = 10; }
        h.every = secs;
      }
    } else h.problems.push(`line ${i + 1}: unknown directive \`@${key}\``);
  }
  return h;
}

const everyLabel = (s) => (s <= 0 ? "" : s % 3600 === 0 ? s / 3600 + "h" : s % 60 === 0 ? s / 60 + "m" : s + "s");
const slug = (name) => name.trim().replace(/[^\p{L}\p{N}_]+/gu, "-").replace(/^-+|-+$/g, "").toLowerCase() || "script";

const MEMBERS = {
  vault: [
    ["read", "fn(path: str) -> Result[str]"], ["write", "fn(path: str, text: str) -> Result[()]"], ["list", "fn(folder: str) -> Result[List[str]]"],
    ["exists", "fn(path: str) -> bool"], ["root", "fn() -> str"], ["now", "fn() -> int"], ["today", "fn() -> str"],
  ],
  event: [["name", "fn() -> str"], ["path", "fn() -> str?"], ["old_path", "fn() -> str?"]],
  app: [["notify", "fn(text: str)"], ["status", "fn(text: str)"], ["open", "fn(path: str)"]],
};
const TOP = [
  ...["fn", "let", "if", "else", "for", "while", "return", "import", "match", "struct", "pub"].map((k) => ({ label: k, kind: "keyword" })),
  ...["app", "event", "vault", "fs", "json", "regex", "time"].map((m) => ({ label: m, kind: "module", detail: "module" })),
  { label: "print", kind: "function", detail: "fn(value)" },
];

export function createMockScripts({ files, emit, isOpen, write }) {
  let disabled = new Set();
  let log = [];
  let n = 0;
  const last = new Map();
  let startDue = true;

  const scriptFiles = () => [...files.keys()].filter((p) => p.startsWith(SCRIPTS_DIR + "/") && p.endsWith(".colibri") && !p.slice(SCRIPTS_DIR.length + 1).includes("/")).sort();
  const idOf = (file) => file.slice(SCRIPTS_DIR.length + 1, -".colibri".length);

  function scripts() {
    const hotkeys = new Map();
    return scriptFiles().map((file) => {
      const id = idOf(file);
      const h = parseHeader(files.get(file).text || "", id);
      let bound = true;
      if (h.hotkey) { if (hotkeys.has(h.hotkey)) { bound = false; h.problems.push(`hotkey ${h.hotkey} is also used by ${hotkeys.get(h.hotkey)}`); } else hotkeys.set(h.hotkey, id); }
      const l = last.get(id);
      return {
        id, file, name: h.name, description: h.description, palette: h.palette, hotkey: h.hotkey, hotkey_bound: bound,
        hooks: h.hooks, every: h.every, every_label: everyLabel(h.every), problems: h.problems,
        enabled: !disabled.has(id), running: false, last: l ? { ok: l.ok, at: l.at, ms: l.ms, trigger: l.trigger } : null,
      };
    });
  }

  const changed = () => emit("scripts.changed", { scripts: scripts() });

  function addLog(s, trigger, kind, output, error, ms) {
    const entry = { n: ++n, at: Date.now() / 1000, script: s.id, name: s.name, trigger, kind, output, error, ms };
    log.push(entry);
    if (log.length > MAX_LOG) log.splice(0, log.length - MAX_LOG);
    emit("scripts.log", { entry });
    return entry;
  }

  /** Runs the source the way the sandbox would, for what the mock understands. */
  function execute(s, event, path, oldPath) {
    const src = (files.get(s.file) || {}).text || "";
    const out = [];
    const calls = [];
    const fill = (t) => t.replace(/\{vault\.today\(\)\}/g, today()).replace(/\\n/g, "\n").replace(/\{\{/g, "{").replace(/\}\}/g, "}");
    if (/fn main\(/.test(src) === false && !/^\s*(app|print)\./m.test(src)) return { error: "no `main` function" };
    if (/fn count_words/.test(src)) {
      if (!path) return { out, calls };
      const f = files.get(path);
      if (!f || f.text === null) return { error: `cannot read \`${path}\`: not found` };
      const words = (f.text.match(/\S+/g) || []).length;
      calls.push(["app.status", `${words} / 500 words`]);
      return { out, calls };
    }
    if (/vault\.exists\(note\)/.test(src)) {
      const note = `Daily/${today()}.md`;
      if (!files.has(note)) write(note, `# ${today()}\n\n`);
      calls.push(["app.open", note]);
      return { out, calls };
    }
    for (const line of src.split("\n")) {
      let m;
      if ((m = /^\s*(app\.(?:notify|status|open))\("((?:[^"\\]|\\.)*)"\)\s*$/.exec(line))) calls.push([m[1], fill(m[2])]);
      else if ((m = /^\s*print\("((?:[^"\\]|\\.)*)"\)\s*$/.exec(line))) out.push(fill(m[1]) + "\n");
      else if ((m = /^\s*panic\("((?:[^"\\]|\\.)*)"\)\s*$/.exec(line))) return { out, calls, error: `panic: ${fill(m[1])}` };
    }
    return { out, calls };
  }

  function start(s, trigger, path = "", oldPath = "") {
    const t0 = performance.now();
    setTimeout(() => {
      const r = execute(s, trigger, path, oldPath);
      for (const [what, text] of r.calls || []) {
        if (what === "app.notify") emit("app.notify", { script: s.id, text });
        else if (what === "app.status") emit("app.status", { script: s.id, text });
        else emit("app.open", { script: s.id, path: text });
      }
      const ms = Math.round((performance.now() - t0) * 10) / 10;
      last.set(s.id, { ok: !r.error, at: Date.now() / 1000, ms, trigger });
      addLog(s, trigger, r.error ? "error" : "ok", (r.out || []).join(""), r.error || "", ms);
      changed();
    }, 25);
  }

  function hook(name, path = "", oldPath = "") {
    if (!isOpen()) return;
    for (const s of scripts()) if (s.enabled && s.hooks.includes(name)) start(s, name, path, oldPath);
  }

  return {
    hook,
    changed,
    isScriptFile: (p) => p.startsWith(SCRIPTS_DIR + "/") && p.endsWith(".colibri"),
    seed() {
      files.set(`${SCRIPTS_DIR}/word-count.colibri`, { text: WORD_COUNT, mtime: 1796400000.5 });
      files.set(`${SCRIPTS_DIR}/daily-note.colibri`, { text: DAILY_NOTE, mtime: 1796400000.5 });
    },
    reset() { log = []; last.clear(); startDue = true; },
    handlers: {
      "scripts.list"() { return { scripts: scripts(), log: [...log], dir: SCRIPTS_DIR }; },
      "scripts.start"() {
        if (startDue) { startDue = false; hook("app.start"); }
        return null;
      },
      "scripts.run"({ id, trigger = "manual", path = "" }) {
        const s = scripts().find((x) => x.id === id);
        if (!s) throw new Error(`no script \`${id}\``);
        if (!["manual", "palette", "hotkey"].includes(trigger)) throw new Error("`trigger` must be manual, palette or hotkey");
        start(s, trigger, path);
        return null;
      },
      "scripts.toggle"({ id, enabled }) {
        if (!scripts().some((x) => x.id === id)) throw new Error(`no script \`${id}\``);
        if (enabled) disabled.delete(id); else disabled.add(id);
        changed();
        return null;
      },
      "scripts.new"({ name }) {
        const shown = String(name || "").trim();
        if (!shown) throw new Error("a script needs a name");
        const base = slug(shown);
        let id = base;
        for (let i = 1; files.has(`${SCRIPTS_DIR}/${id}.colibri`); i++) id = `${base}-${i}`;
        const text = `// @name ${shown}\n// @description What this script does.\n// @palette\n// More triggers: @hotkey Ctrl+Alt+K, @on note.saved, @every 10m (see the Scripts section of the README).\n\nimport app\nimport event\nimport vault\n\nfn main() {\n    // event.name() says what started the script; event.path() is the note it concerns, if any.\n    app.notify("Hello from ${shown}")\n}\n`;
        files.set(`${SCRIPTS_DIR}/${id}.colibri`, { text, mtime: 1796400000.5 + files.size });
        const s = scripts().find((x) => x.id === id);
        changed();
        return s;
      },
      "scripts.reveal"() { return null; },
      "scripts.log.clear"() { log = []; return null; },
      "code.complete"({ source, offset }) {
        if (typeof source !== "string") throw new Error("missing parameter `source`");
        const before = source.slice(0, offset);
        const dot = /\b([A-Za-z_]\w*)\.\w*$/.exec(before);
        if (dot) {
          const members = MEMBERS[dot[1]];
          return (members || []).map(([label, detail]) => ({ label, kind: "function", detail }));
        }
        const locals = [...new Set([...before.matchAll(/\blet\s+(?:mut\s+)?([A-Za-z_]\w*)/g)].map((m) => m[1]))].map((label) => ({ label, kind: "variable" }));
        return [...locals, ...TOP];
      },
      "code.diagnose"({ source }) {
        if (typeof source !== "string") throw new Error("missing parameter `source`");
        const bad = /\bundefined_name\b/.exec(source);
        return bad ? [{ from: bad.index, to: bad.index + bad[0].length, severity: "error", message: "unknown name `undefined_name`" }] : [];
      },
    },
  };
}
