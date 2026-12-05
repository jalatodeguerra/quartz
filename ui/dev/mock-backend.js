// In-memory implementation of the whole Colibri contract, for developing and testing the UI in a plain
// browser. Only loaded by js/backend.js when window.ipc is absent; it refuses to run inside the real app.
//
// Open ui/index.html through any static server. Add ?selftest to start the self-test flow, and
// ?vault=1 to auto-open the sample vault the way a real backend does with "open last vault".
// window.__mock exposes the call log and state for tests.

const SAMPLE = {
  "Welcome.md": "# Welcome to Quartz\n\nQuartz is a small, fast notes app. Your notes are plain **markdown** files in a folder.\n\n- Press `Ctrl+O` to jump to any note\n- Browse the file tree on the left\n- See [[Getting started]] for the basics\n\n> Editing arrives in a later milestone: notes open read-only for now.\n",
  "Getting started.md": "# Getting started\n\n1. Open a folder as a vault\n2. Pick a note from the tree\n3. Open several notes in tabs\n\n```js\nconsole.log(\"hello\");\n```\n",
  "Inbox.md": "# Inbox\n\n- [ ] Read the roadmap\n- [x] Open the sample vault\n- [ ] Try the quick switcher\n",
  "logo.png": null,
  "Daily/2026-12-03.md": "# 2026-12-03\n\nWorked on the app shell.\n",
  "Daily/2026-12-04.md": "# 2026-12-04\n\nTabs, tree and the quick switcher.\n",
  "Projects/Overview.md": "# Projects\n\nA list of what is going on. See [[Roadmap]] and [[Ideas]].\n",
  "Projects/Quartz/Roadmap.md": "# Roadmap\n\n## Milestones\n\n1. Spike\n2. App shell\n3. Editing\n4. Links and backlinks\n",
  "Projects/Quartz/Ideas.md": "# Ideas\n\n- Graph view\n- Canvas\n- Daily notes\n\nSome `inline code` and a [link](https://example.com).\n",
};

const VERSION = "0.2.0";

export function createMockBackend(deliver) {
  if (window.ipc) throw new Error("mock backend must not load inside the real app");

  const params = new URLSearchParams(location.search);
  const selftest = params.has("selftest");
  const log = [];
  const settings = { theme: "dark", font_size: 16, open_last_vault: true, readable_line_length: true, show_line_numbers: false };
  const SETTING_KEYS = Object.keys(settings);
  let recent = [
    { path: "/home/user/Notes", name: "Notes", opened_at: 1796400000, exists: true },
    { path: "/home/user/Work", name: "Work", opened_at: 1796300000, exists: true },
    { path: "/home/user/old-archive", name: "old-archive", opened_at: 1795000000, exists: false },
  ];
  const workspaces = new Map();
  let openVaultPath = null;
  const mtime = 1796400000.5;

  function buildTree() {
    const root = [];
    const folders = new Map([["", { children: root }]]);
    const paths = Object.keys(SAMPLE).sort();
    function folder(path) {
      if (folders.has(path)) return folders.get(path);
      const parent = folder(path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
      const node = { name: path.split("/").pop(), path, kind: "folder", ext: "", children: [] };
      parent.children.push(node);
      folders.set(path, node);
      return node;
    }
    for (const p of paths) {
      const dir = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
      const name = p.split("/").pop();
      const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
      folder(dir).children.push({ name, path: p, kind: "file", ext });
    }
    const sortRec = (nodes) => {
      nodes.sort((a, b) => (a.kind !== b.kind ? (a.kind === "folder" ? -1 : 1) : a.name.toLowerCase().localeCompare(b.name.toLowerCase())));
      nodes.forEach((n) => n.children && sortRec(n.children));
    };
    sortRec(root);
    return root;
  }

  function vaultInfo(path) {
    return { path, name: path.split("/").filter(Boolean).pop() || path, tree: buildTree(), workspace: workspaces.get(path) || null };
  }

  function touchRecent(path) {
    const name = path.split("/").filter(Boolean).pop() || path;
    recent = [{ path, name, opened_at: Date.now() / 1000, exists: true }, ...recent.filter((r) => r.path !== path)].slice(0, 10);
  }

  function checkRel(p) {
    if (typeof p !== "string" || !p || p.startsWith("/") || p.includes("\\") || p.split("/").some((s) => s === ".." || s === "")) throw new Error("invalid path: " + p);
  }

  const handlers = {
    "app.ready"() {
      let vault = null;
      if (selftest || params.has("vault")) {
        openVaultPath = "/home/user/Notes";
        touchRecent(openVaultPath);
        vault = vaultInfo(openVaultPath);
      }
      return { version: VERSION, settings: { ...settings }, recent: recent.map((r) => ({ ...r })), vault, selftest: selftest ? { note: "Welcome.md" } : null };
    },
    "app.pick_folder"() {
      return { path: "/home/user/Picked" };
    },
    "vault.open"({ path }) {
      const known = recent.find((r) => r.path === path);
      if (known && !known.exists) throw new Error("Folder not found: " + path);
      openVaultPath = path;
      touchRecent(path);
      return vaultInfo(path);
    },
    "vault.close"() {
      openVaultPath = null;
      return null;
    },
    "vault.tree"() {
      if (!openVaultPath) throw new Error("no vault open");
      return { tree: buildTree() };
    },
    "note.read"({ path }) {
      if (!openVaultPath) throw new Error("no vault open");
      checkRel(path);
      if (!(path in SAMPLE)) throw new Error("File not found: " + path);
      if (SAMPLE[path] === null) throw new Error("Not a text file: " + path);
      return { path, text: SAMPLE[path], mtime };
    },
    "settings.set"({ key, value }) {
      if (!SETTING_KEYS.includes(key)) throw new Error("Unknown setting: " + key);
      if (typeof value !== typeof settings[key]) throw new Error("Wrong type for setting " + key);
      if (key === "theme" && value !== "dark" && value !== "light") throw new Error("Invalid theme");
      settings[key] = value;
      return { ...settings };
    },
    "workspace.save"(ws) {
      if (!openVaultPath) throw new Error("no vault open");
      workspaces.set(openVaultPath, JSON.parse(JSON.stringify(ws)));
      return null;
    },
    "recent.remove"({ path }) {
      recent = recent.filter((r) => r.path !== path);
      return { recent: recent.map((r) => ({ ...r })) };
    },
    "selftest.done"(p) {
      mock.selftest = p;
      return null;
    },
  };

  const mock = { calls: log, settings, workspaces, selftest: null, handlers };
  window.__mock = mock;

  return function postMessage(text) {
    const req = JSON.parse(text);
    log.push({ method: req.method, params: req.params });
    setTimeout(() => {
      let reply;
      try {
        const fn = handlers[req.method];
        if (!fn) throw new Error("Unknown method: " + req.method);
        reply = { id: req.id, ok: fn(req.params || {}) };
      } catch (e) {
        reply = { id: req.id, error: e.message };
      }
      deliver(JSON.stringify(reply));
    }, 5);
  };
}
