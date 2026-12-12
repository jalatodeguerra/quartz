// In-memory implementation of the whole Colibri contract, for developing and testing the UI in a plain
// browser. Only loaded by js/backend.js when window.ipc is absent; it refuses to run inside the real app.
//
// Open ui/index.html through any static server. Add ?selftest to start the self-test flow, and
// ?vault=1 to auto-open the sample vault the way a real backend does with "open last vault".
// It simulates mtimes (note.write conflicts), the file watcher (note.changed, tree.changed after our own
// operations and after outside changes) and the trash. window.__mock exposes the call log, the files and
// `outside` helpers (write, create, remove) that change the "disk" behind the UI's back, for tests.

import * as L from "./mock-links.js";
import * as S from "./mock-search.js";
import { createMockRunner } from "./mock-code.js";
import { createMockScripts } from "./mock-scripts.js";
import { createMockNative, captureLine } from "./mock-native.js";
import * as B from "./mock-base.js";

const PROJECTS_BASE = {
  name: "Projects",
  folder: "Projects",
  filters: [],
  views: [
    { name: "Table", type: "table", columns: ["file.name", "status", "priority", "due", "reviewed"], sort: [{ key: "priority", dir: "asc" }, { key: "due", dir: "asc" }], widths: { "file.name": 200 } },
    { name: "Board", type: "board", group_by: "status", card_fields: ["priority", "due", "reviewed"], columns_order: ["idea", "active", "in progress", "review", "done"], sort: [{ key: "priority", dir: "asc" }] },
  ],
  active_view: "Table",
};

const IDEAS_CANVAS = {
  nodes: [
    { id: "g1", type: "group", x: -40, y: -60, width: 760, height: 520, label: "Launch plan", color: "4" },
    { id: "t1", type: "text", x: 0, y: 0, width: 260, height: 120, text: "# Ideas\n\nA canvas is an **infinite** board. Double-click empty space to add a card.", color: "6" },
    { id: "n1", type: "file", x: 320, y: 0, width: 360, height: 280, file: "Welcome.md" },
    { id: "i1", type: "file", x: 0, y: 190, width: 260, height: 240, file: "Attachments/quartz.png" },
    { id: "t2", type: "text", x: 320, y: 340, width: 360, height: 100, text: "Drag a note from the file tree onto the canvas to add it as a card.", color: "2" },
    { id: "l1", type: "link", x: 780, y: 20, width: 280, height: 90, url: "https://jsoncanvas.org" },
    { id: "t3", type: "text", x: 780, y: 190, width: 240, height: 110, text: "Edges connect cards: drag from a side dot to another card." },
  ],
  edges: [
    { id: "e1", fromNode: "t1", fromSide: "right", toNode: "n1", toSide: "left", toEnd: "arrow" },
    { id: "e2", fromNode: "n1", fromSide: "right", toNode: "l1", toSide: "left", label: "see also", color: "5" },
    { id: "e3", fromNode: "t1", fromSide: "bottom", toNode: "i1", toSide: "top" },
  ],
};

const SAMPLE = {
  "Welcome.md": "# Welcome to Quartz\n\nQuartz is a small, fast notes app. Your notes are plain **markdown** files in a folder.\n\n- Press `Ctrl+O` to jump to any note\n- Browse the file tree on the left\n- See [[Getting started]] for the basics\n\n> Notes are editable: changes save by themselves.\n",
  "Getting started.md": "# Getting started\n\n1. Open a folder as a vault\n2. Pick a note from the tree\n3. Open several notes in tabs\n\n```js\nconsole.log(\"hello\");\n```\n\nBack to [[Welcome]]. Plans live in [[Projects/Quartz/Roadmap#Milestones|the roadmap]].\n",
  "Inbox.md": "# Inbox\n\n- [ ] Read the roadmap\n- [x] Open the sample vault\n- [ ] Try the quick switcher\n- [ ] Link it to [Welcome](Welcome.md)\n",
  "Formatting.md": "# Formatting\n\nLive preview renders *italics*, **bold**, ~~strikethrough~~, `inline code` and links as you write. Put the cursor on a line to see (and edit) its markdown. Link to a note like [[Welcome]], or to one that does not exist yet like [[Quick capture]]. Ctrl+click opens a link: a web address such as [the Colibri project](https://github.com/jalatodeguerra/Colibri) opens in your browser.\n\n## Lists and tasks\n\n- A bullet list\n  - with a nested item\n  - and another one\n- Press Tab to nest an item, Shift+Tab to go back out\n\n1. Numbered lists\n2. keep their numbers\n\n- [ ] Write the first note\n- [x] Open the sample vault\n- [ ] Try the `/` menu on an empty line\n\n## Quotes and callouts\n\n> A note is just text with a name.\n\n> [!note] A callout\n> Callouts are quotes that start with `[!type]`. This one is a note.\n\n> [!tip] Tip\n> Type `/` on an empty line to insert a table, a callout, a code block and more.\n\n> [!info]\n> A callout without a title shows its type.\n\n> [!warning] Careful\n> Folding a heading hides everything under it, up to the next heading of the same level.\n\n> [!danger] Danger zone\n> Deleting a note moves it to the vault's `.trash` folder.\n\n> [!success] Done\n> All of the types have their own colour and icon.\n\n> [!question]- Is this callout folded?\n> Yes: `[!question]-` starts folded. Click the arrow in the margin to open it.\n\n## Code\n\n```colibri\n/// Counts the words of a note.\nfn word_count(text: str) -> int {\n    let mut n = 0\n    for w in text.split(\" \") {\n        if w != \"\" and not w.starts_with(\"#\") {\n            n += 1\n        }\n    }\n    return n\n}\n\nfn main() {\n    let name = \"Quartz\"\n    print(\"Hello, {name}! {{literal braces}} and {word_count(\"a b c\") + 1}\")\n}\n```\n\n```js\nconst greet = (name) => `Hello, ${name}!`;\nconsole.log(greet(\"Quartz\"), 42, true);\n```\n\n```python\ndef greet(name: str) -> str:\n    return f\"Hello, {name}!\"  # a comment\n```\n\n## Table\n\n| Feature | Shortcut | Status |\n| --- | :---: | ---: |\n| Quick switcher | `Ctrl+O` | done |\n| **Live preview** | n/a | *new* |\n| Fold headings | `Ctrl+Shift+[` | done |\n\n## Images\n\nAn image from the vault, by path:\n\n![Quartz facets](Attachments/quartz.png)\n\nAnd by name with the wikilink form:\n\n![[quartz.png]]\n\n---\n\n## Folding\n\nFold this section with the arrow that appears next to the heading when you hover it.\n\n### A subsection\n\nEverything under a heading folds with it.\n\n- Lists with nested items fold too\n  - like this one\n",
  "Attachments/quartz.png": null,
  "logo.png": null,
  "Daily/2026-12-03.md": "# 2026-12-03\n\nWorked on the app shell.\n",
  "Daily/2026-12-04.md": "# 2026-12-04\n\nTabs, tree and the quick switcher.\n",
  "Projects/Overview.md": "---\nstatus: active\npriority: 1\ndue: 2026-12-31\nreviewed: true\n---\n# Projects\n\nA list of what is going on. See [[Roadmap]] and [[Ideas]].\n",
  "Projects/Quartz/Roadmap.md": "---\nstatus: in progress\npriority: 1\ndue: 2026-12-20\nreviewed: true\n---\n# Roadmap\n\n## Milestones\n\n1. Spike\n2. App shell\n3. Editing\n4. Links and backlinks\n",
  "Projects/Quartz/Design.md": "---\nstatus: review\npriority: 2\ndue: 2026-12-10\nreviewed: false\n---\n# Design notes\n\nThe UI is a web page; the backend is written in Colibri.\n",
  "Projects/Garden notes.md": "---\nstatus: idea\npriority: 3\nreviewed: false\n---\n# Garden notes\n\nA place for small observations about the garden.\n",
  "Projects/Website refresh.md": "---\nstatus: done\npriority: 2\ndue: 2026-11-15\nreviewed: true\n---\n# Website refresh\n\nNew colours and a shorter front page. Shipped in November.\n",
  "Dashboard.md": "# Dashboard\n\nA database and a canvas, live inside a note. Edit a cell, drag a card, or press Edit on the canvas.\n\n## Projects\n\n![[Projects.base#Board]]\n\n## Ideas\n\n![[Ideas.canvas]]\n\nUse `![[Projects.base]]` for the table, `![[Projects.base#Board|500]]` to pick a view and a height, and `![[Ideas.canvas#Launch plan]]` to frame one group.\n",
  "Ideas.canvas": JSON.stringify(IDEAS_CANVAS, null, 2) + "\n",
  "Projects/Projects.base": JSON.stringify(PROJECTS_BASE, null, 2) + "\n",
  "Projects/Quartz/Ideas.md": "# Ideas\n\n- Graph view\n- Canvas\n- Daily notes\n\nSome `inline code` and a [link](https://example.com).\n",
};

const VERSION = "0.2.0";
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|avif|bmp|svg|ico)$/i;

/**
 * Where the page loads a vault file from. The real app serves the open vault under /vault/ (see
 * Window.set_vault_root); a plain static server cannot, so every image of the mock vault is the same
 * little picture next to this file.
 */
export function vaultUrl(rel) {
  return new URL(IMAGE_FILE.test(rel) ? "dev/sample-image.png" : "dev/missing", document.baseURI).href;
}
const MTIME0 = 1796400000.5;
const TEXT_EXT = /\.(md|txt|base|canvas)$/i;
const BAD_NAME = /[\/\\:*?"<>|]/;

export function createMockBackend(deliver) {
  if (window.ipc) throw new Error("mock backend must not load inside the real app");

  const params = new URLSearchParams(location.search);
  const selftest = params.has("selftest");
  const log = [];
  const settings = { theme: "dark", font_size: 16, open_last_vault: true, readable_line_length: true, show_line_numbers: false, live_preview: true, drag_handles: true, backlinks_below_note: false, update_links_on_rename: true, code_timeout: 5, code_allow_write: true, use_windows_accent: false, close_to_tray: false, capture_hotkey: "Ctrl+Alt+Space", capture_target: "Inbox.md", capture_format: "timestamped" };
  const SETTING_KEYS = Object.keys(settings);
  let recent = [
    { path: "/home/user/Notes", name: "Notes", opened_at: 1796400000, exists: true },
    { path: "/home/user/Work", name: "Work", opened_at: 1796300000, exists: true },
    { path: "/home/user/old-archive", name: "old-archive", opened_at: 1795000000, exists: false },
  ];
  const workspaces = new Map();
  let openVaultPath = null;

  // The "disk": files (path -> { text | null for binary, mtime }), folders that exist on their own, the trash.
  let tick = 0;
  const nextMtime = () => MTIME0 + ++tick;
  const files = new Map();
  const folders = new Set();
  const trash = new Map();
  for (const [p, text] of Object.entries(SAMPLE)) files.set(p, { text, mtime: MTIME0 });
  if (!selftest) {
    // Tags for the search and tag tests (the self-test has its own, below, to match the sample vault).
    const tagged = {
      "Inbox.md": (t) => t + "\n#todo\n",
      "Daily/2026-12-03.md": (t) => "---\ntags: [daily, work/standup]\n---\n" + t,
      "Daily/2026-12-04.md": (t) => t.trimEnd() + " #daily #work/review\n",
      "Projects/Quartz/Ideas.md": (t) => t + "\n#idea #project/quartz\n",
    };
    for (const [p, f] of Object.entries(tagged)) files.get(p).text = f(files.get(p).text);
  }
  if (selftest) {
    // The self-test is written for the real sample vault: give the mock the links it relies on.
    const fixtures = {
      "Welcome.md": "# Welcome to Quartz\n\nLink notes together with wikilinks, like [[Projects/Quartz/Roadmap]] or [[Daily/2025-01-15]].\n\nSee also [[Ideas]] and [[Reading list]].\n\n#welcome\n",
      "Ideas.md": "# Ideas\n\nRelated: [[Projects/Quartz/Roadmap]]\n\n#idea #project/quartz/ideas\n",
      "Reading list.md": "# Reading list\n\nBack to [[Welcome]].\n",
      "Daily/2025-01-15.md": "# 2025-01-15\n\n- Wrote the first sketch of the roadmap: [[Projects/Quartz/Roadmap]]\n- Read two chapters from the [[Reading list]]\n",
      "Daily/2025-01-16.md": "---\ntags: [daily, journal/review]\n---\n# 2025-01-16\n\nShort day. Cleaned up [[Ideas]] and moved two items to the roadmap.\n",
      "Projects/Quartz/Roadmap.md": "---\nstatus: in progress\npriority: 1\ndue: 2026-12-20\nreviewed: true\n---\n# Quartz roadmap\n\n## Done\n\n- Window and messaging spike\n- App shell: file tree, tabs, settings\n\n## Next\n\n1. Editing with live preview\n2. Saving and a file watcher\n3. Search across the vault\n\n## Later\n\nBacklinks and a graph view. See [[Ideas]].\n\nTags: #project/quartz #roadmap\n",
    };
    for (const [p, text] of Object.entries(fixtures)) files.set(p, { text, mtime: MTIME0 });
    files.set("Projects/diagram.png", { mtime: MTIME0, text: null });
    files.set("Projects/notes.txt", { mtime: MTIME0, text: "Scratch notes.\n" });
    // The first two blocks of the real sample vault's Colibri.md (the mock only runs simple code).
    files.set("Colibri.md", { mtime: MTIME0, text: "# Colibri in notes\n\nCode blocks marked `colibri` run right here.\n\n## Hello\n\n```colibri\nlet name = \"Quartz\"\nprint(\"Hello from a note, {name}!\")\n```\n\n## How many notes?\n\n```colibri\nimport vault\n\nlet notes = vault.list(\"\") or []\nprint(\"{notes.len()} notes in this vault\")\n```\n" });
  }

  const parentOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
  const nameOf = (p) => p.slice(p.lastIndexOf("/") + 1);
  const isFolder = (p) => p === "" || folders.has(p) || [...files.keys()].some((f) => f.startsWith(p + "/"));
  const exists = (p) => files.has(p) || (p !== "" && isFolder(p));

  function buildTree() {
    const root = [];
    const byPath = new Map([["", { children: root }]]);
    const all = new Set(folders);
    const shown = (p) => !p.split("/").some((x) => x.startsWith("."));
    for (const p of files.keys()) if (shown(p)) for (let d = parentOf(p); d; d = parentOf(d)) all.add(d);
    for (const f of folders) for (let d = parentOf(f); d; d = parentOf(d)) all.add(d);
    function folder(path) {
      if (byPath.has(path)) return byPath.get(path);
      const parent = folder(parentOf(path));
      const node = { name: nameOf(path), path, kind: "folder", ext: "", children: [] };
      parent.children.push(node);
      byPath.set(path, node);
      return node;
    }
    for (const d of [...all].sort()) folder(d);
    for (const p of [...files.keys()].filter(shown).sort()) {
      const name = nameOf(p);
      const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
      folder(parentOf(p)).children.push({ name, path: p, kind: "file", ext });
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
  function needVault() {
    if (!openVaultPath) throw new Error("no vault open");
  }
  function checkName(name) {
    if (typeof name !== "string" || !name.trim()) throw new Error("The name can't be empty.");
    if (BAD_NAME.test(name)) throw new Error('A name can\'t contain / \\ : * ? " < > |');
    if (name.startsWith(".")) throw new Error("A name can't start with a dot.");
  }
  function checkFolder(p) {
    if (p !== "") { checkRel(p); if (!isFolder(p)) throw new Error("Folder not found: " + p); }
  }
  function joinPath(folder, name) {
    return folder ? folder + "/" + name : name;
  }
  /** First free "base.ext", "base 1.ext", ... in a folder. */
  function freeName(folder, base, ext) {
    for (let i = 0; ; i++) {
      const name = i ? `${base} ${i}${ext}` : base + ext;
      if (!exists(joinPath(folder, name))) return name;
    }
  }

  // Events the real backend sends: the watcher echo after our own changes, and outside changes.
  const emit = (event, data) => setTimeout(() => deliver(JSON.stringify({ event, data })), 0);
  // The real backend says so, a moment later, when the text or the tags of notes changed.
  let searchTimer = null;
  const searchSoon = () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => emit("search.changed", {}), 200); };
  const MUTATING = new Set(["note.write", "note.create", "entry.rename", "entry.move", "entry.trash", "selftest.touch"]);
  const emitTreeSoon = () => setTimeout(() => emit("tree.changed", { tree: buildTree() }), 60);
  function emitChanged(path) {
    const f = files.get(path);
    if (!f || f.text === null || !TEXT_EXT.test(path)) return;
    setTimeout(() => emit("note.changed", { path, text: f.text, mtime: f.mtime }), 40);
  }

  function rebase(from, to) {
    const mv = (p) => (p === from ? to : p.startsWith(from + "/") ? to + p.slice(from.length) : p);
    for (const [p, f] of [...files]) if (mv(p) !== p) { files.delete(p); files.set(mv(p), f); }
    for (const p of [...folders]) if (mv(p) !== p) { folders.delete(p); folders.add(mv(p)); }
  }

  /** Moves `from` to `to` on the "disk" and, when asked, rewrites the links like the real backend. */
  function relink(from, to, update) {
    const old = L.build(files);
    const under = [...old.notes.keys()].filter((p) => p === from || p.startsWith(from + "/"));
    rebase(from, to);
    const moves = under.map((p) => [p, p === from ? to : to + p.slice(from.length)]);
    if (!update || !moves.length) return [];
    const now = L.build(files);
    const newOf = new Map(moves);
    const texts = {};
    for (const src of L.rewriteSources(old, moves)) {
      const f = files.get(newOf.get(src) || src);
      if (f && f.text !== null) texts[src] = f.text;
    }
    const updated = [];
    for (const r of L.applyMoves(old, now, moves, texts)) {
      const f = files.get(r.path);
      f.text = r.text;
      f.mtime = nextMtime();
      updated.push(r.path);
      const mtime = f.mtime;
      setTimeout(() => emit("note.changed", { path: r.path, text: r.text, mtime }), 30);
    }
    if (updated.length) setTimeout(() => emit("links.changed", {}), 60);
    return updated;
  }

  /** Like canvasrefs.colibri: the file cards of every canvas that pointed at or under `from` point at `to`. */
  function recanvas(from, to) {
    const mv = (p) => (p === from ? to : p.startsWith(from + "/") ? to + p.slice(from.length) : null);
    const out = [];
    for (const [p, f] of files) {
      if (!/\.canvas$/i.test(p) || f.text === null || p.split("/").some((x) => x.startsWith("."))) continue;
      let doc;
      try { doc = JSON.parse(f.text); } catch { continue; }
      if (!doc || !Array.isArray(doc.nodes)) continue;
      let changed = false;
      for (const n of doc.nodes) {
        const now = n && typeof n.file === "string" ? mv(n.file) : null;
        if (now !== null) { n.file = now; changed = true; }
      }
      if (!changed) continue;
      f.text = JSON.stringify(doc, null, 2) + "\n";
      f.mtime = nextMtime();
      out.push(p);
      emitChanged(p);
    }
    return out;
  }

  const viewParam = (view) => {
    if (!view || typeof view !== "object" || Array.isArray(view)) throw new Error("parameter `view` must be an object");
    return view;
  };
  /** The keys of a note's tags, lower case with the parents of nested ones, and the tags as written. */
  const tagKeysOf = (p, text) => {
    const written = S.parseTags(text);
    const keys = [];
    for (const t of written) {
      const parts = t.split("/");
      for (let i = 1; i <= parts.length; i++) { const k = parts.slice(0, i).join("/").toLowerCase(); if (!keys.includes(k)) keys.push(k); }
    }
    keys.written = written;
    return keys;
  };
  /** note.set_field / note.remove_field: one front matter field of a note, written like note.write. */
  function noteField({ path, key, value, base_mtime }, remove) {
    needVault();
    checkRel(path);
    if (!/\.md$/i.test(path)) throw new Error(`\`${path}\` is not a note`);
    const f = files.get(path);
    if (!f || f.text === null) throw new Error("File not found: " + path);
    if (typeof key !== "string") throw new Error("parameter `key` must be a string");
    if (typeof base_mtime !== "number") throw new Error("missing parameter `base_mtime`");
    let next;
    if (remove) next = B.removeField(f.text, key);
    else {
      if (value === undefined) throw new Error("missing parameter `value`");
      if (value !== null && typeof value === "object" && !Array.isArray(value)) throw new Error("a field holds text, a number, true or false, or a list of those");
      if (Array.isArray(value) && value.some((x) => x !== null && typeof x === "object")) throw new Error("a list in a field holds text, numbers, true or false");
      next = B.setField(f.text, key, value);
    }
    if (f.mtime !== base_mtime) return { conflict: true, disk_text: f.text, mtime: f.mtime };
    if (next === f.text) return { mtime: f.mtime };
    f.text = next;
    f.mtime = nextMtime();
    const mtime = f.mtime;
    setTimeout(() => emit("note.changed", { path, text: next, mtime }), 30);
    searchSoon();
    scripts.hook("note.saved", path);
    return { mtime };
  }

  const recentNotes = [];
  const index = () => L.build(files);

  const runner = createMockRunner({ emit, listNotes: () => [...files.keys()].filter((p) => /\.md$/i.test(p) && !p.split("/").some((x) => x.startsWith("."))).sort() });
  const scripts = createMockScripts({
    files, emit,
    isOpen: () => openVaultPath !== null,
    write(path, text) { files.set(path, { text, mtime: nextMtime() }); emitTreeSoon(); },
  });
  scripts.seed();
  let captured = 0;
  const mockHooks = { exports: [] };
  const native = createMockNative({ params, settings, deliver, mock: mockHooks });
  const handlers = {
    ...Object.fromEntries(Object.entries(scripts.handlers).map(([k, fn]) => [k, k.startsWith("scripts.") ? (p) => { needVault(); return fn(p); } : fn])),
    "canvas.read"({ path }) {
      needVault();
      checkRel(path);
      if (!/\.canvas$/i.test(path)) throw new Error(`\`${path}\` is not a canvas (\`.canvas\`)`);
      const f = files.get(path);
      if (!f || f.text === null) throw new Error("File not found: " + path);
      let canvas = { nodes: [], edges: [] };
      if (f.text.trim()) {
        try { canvas = JSON.parse(f.text); } catch (e) { throw new Error(`\`${path}\`: not a canvas file`); }
        if (!canvas || typeof canvas !== "object" || Array.isArray(canvas)) throw new Error(`\`${path}\`: a canvas file holds a JSON object`);
      }
      return { path, canvas, mtime: f.mtime };
    },
    "canvas.write"({ path, canvas, base_mtime }) {
      needVault();
      checkRel(path);
      if (!/\.canvas$/i.test(path)) throw new Error(`\`${path}\` is not a canvas (\`.canvas\`)`);
      if (!canvas || typeof canvas !== "object" || Array.isArray(canvas)) throw new Error("a canvas file holds a JSON object");
      for (const k of ["nodes", "edges"]) if (k in canvas && !Array.isArray(canvas[k])) throw new Error(`\`${k}\` of a canvas must be a list`);
      const f = files.get(path);
      const text = JSON.stringify(canvas, null, 2) + "\n";
      if (!f) {
        if (base_mtime !== 0) throw new Error("File not found: " + path);
        files.set(path, { text, mtime: nextMtime() });
        emitTreeSoon();
        return { mtime: files.get(path).mtime };
      }
      if (f.mtime !== base_mtime) return { conflict: true, mtime: f.mtime };
      f.text = text;
      f.mtime = nextMtime();
      return { mtime: f.mtime };
    },
    // Exports (a PNG or SVG of a canvas): the call is in the log, the bytes are kept in `__mock.exports`, nothing is written.
    "file.save_as"({ suggested_name, data_base64, vault_path }) {
      if (typeof suggested_name !== "string" || typeof data_base64 !== "string") throw new Error("missing parameter");
      mockHooks.exports.push({ name: suggested_name, base64: data_base64, vault_path });
      return { saved: true, path: vault_path || suggested_name, via: "vault" };
    },
    "canvas.create"({ folder = "", name }) {
      needVault();
      checkFolder(folder);
      let file;
      if (name === undefined || name === null || name === "") file = freeName(folder, "Untitled", ".canvas");
      else { checkName(name); file = freeName(folder, name.replace(/\.canvas$/i, ""), ".canvas"); }
      const path = joinPath(folder, file);
      const f = { text: JSON.stringify({ nodes: [], edges: [] }, null, 2) + "\n", mtime: nextMtime() };
      files.set(path, f);
      emitTreeSoon();
      return { path, mtime: f.mtime, tree: buildTree() };
    },
    "base.read"({ path }) {
      needVault();
      checkRel(path);
      if (!/\.base$/i.test(path)) throw new Error(`\`${path}\` is not a database (\`.base\`)`);
      const f = files.get(path);
      if (!f || f.text === null) throw new Error("File not found: " + path);
      let view;
      try { view = B.parseView(f.text, "", parentOf(path)); } catch (e) { throw new Error(`\`${path}\`: ${e.message}`); }
      view.folder = view.folder || (f.text.trim() ? "" : parentOf(path));
      return { path, view: B.viewValue(view), mtime: f.mtime };
    },
    "base.write"({ path, view, base_mtime }) {
      needVault();
      checkRel(path);
      if (!/\.base$/i.test(path)) throw new Error(`\`${path}\` is not a database (\`.base\`)`);
      const f = files.get(path);
      const text = B.encodeView(B.viewOf(viewParam(view)));
      if (!f) {
        if (base_mtime !== 0) throw new Error("File not found: " + path);
        files.set(path, { text, mtime: nextMtime() });
        emitTreeSoon();
        return { mtime: files.get(path).mtime };
      }
      if (f.mtime !== base_mtime) return { conflict: true, mtime: f.mtime };
      f.text = text;
      f.mtime = nextMtime();
      return { mtime: f.mtime };
    },
    "base.query"({ view }) {
      needVault();
      return B.query(files, B.viewOf(viewParam(view)), tagKeysOf);
    },
    "base.create"({ folder = "", name }) {
      needVault();
      checkFolder(folder);
      const view = { name: "", folder, tag: "", filters: [], columns: B.defaultColumns(files, folder), sort: [], widths: {} };
      let file;
      if (name === undefined || name === null || name === "") file = freeName(folder, "Untitled", ".base");
      else { checkName(name); file = freeName(folder, name.replace(/\.base$/i, ""), ".base"); }
      const path = joinPath(folder, file);
      const f = { text: B.encodeView(view), mtime: nextMtime() };
      files.set(path, f);
      emitTreeSoon();
      return { path, mtime: f.mtime, tree: buildTree() };
    },
    "base.new_row"({ view, name, fields }) {
      needVault();
      const v = B.viewOf(viewParam(view));
      checkFolder(v.folder);
      const file = name ? (checkName(name), freeName(v.folder, name.replace(/\.md$/i, ""), ".md")) : freeName(v.folder, "Untitled", ".md");
      const path = joinPath(v.folder, file);
      const f = { text: B.newRowText(v, fields), mtime: nextMtime() };
      files.set(path, f);
      emitTreeSoon();
      searchSoon();
      return { path, mtime: f.mtime, tree: buildTree() };
    },
    "note.set_field"(p) { return noteField(p, false); },
    "note.remove_field"(p) { return noteField(p, true); },
    "search.query"({ q = "", limit = 0, case: matchCase = false, word = false }) {
      needVault();
      if (typeof q !== "string") throw new Error("parameter `q` must be a string");
      return S.query(files, q, { case: matchCase, word, limit });
    },
    "tags.list"() {
      needVault();
      return S.tagList(files);
    },
    "tags.complete"({ query = "" }) {
      needVault();
      return S.tagComplete(files, query);
    },
    "links.complete"({ query = "", from = "" }) {
      needVault();
      return L.complete(index(), query, from, recentNotes);
    },
    "links.headings"({ target, from = "" }) {
      needVault();
      const idx = index();
      return L.headingsOf(idx, L.resolve(idx, target, from));
    },
    "links.resolve"({ target, from = "" }) {
      needVault();
      return { path: L.resolve(index(), target, from) || null };
    },
    "links.backlinks"({ path }) {
      needVault();
      return L.backlinks(index(), path);
    },
    "links.blocks"({ target, from = "", text }) {
      needVault();
      if (typeof text === "string") return { path: null, blocks: L.blocksOf(text) };
      const idx = index();
      const path = L.resolve(idx, target, from);
      if (!path) return { path: null, blocks: [] };
      return { path, blocks: L.blocksOf(files.get(path).text || "") };
    },
    "links.ensure_block"({ path, start, id = "" }) {
      needVault();
      checkRel(path);
      const f = files.get(path);
      if (!f || f.text === null) throw new Error("File not found: " + path);
      const done = L.identifyBlock(f.text, start, id);
      if (!done) throw new Error(`there is no block starting at line ${start} of \`${path}\``);
      if (done.created) {
        f.text = done.text;
        f.mtime = nextMtime();
        setTimeout(() => emit("note.changed", { path, text: f.text, mtime: f.mtime }), 30);
        setTimeout(() => emit("links.changed", {}), 60);
        searchSoon();
      }
      return { id: done.id, created: done.created, mtime: f.mtime };
    },
    "links.unlinked"({ path }) {
      needVault();
      checkRel(path);
      return L.unlinked(index(), files, path);
    },
    "links.link_mention"({ path, source, line, n, text, mtime }) {
      needVault();
      checkRel(path);
      checkRel(source);
      const f = files.get(source);
      if (!f || f.text === null) throw new Error("File not found: " + source);
      if (f.mtime !== mtime) return { conflict: true };
      const idx = index();
      if (!idx.notes.has(path)) return { conflict: true };
      const made = L.linkInText(idx, files, path, f.text, line, n, text);
      if (made === null) return { conflict: true };
      f.text = made;
      f.mtime = nextMtime();
      const out = { linked: true, mtime: f.mtime, text: made };
      setTimeout(() => emit("note.changed", { path: source, text: made, mtime: f.mtime }), 30);
      setTimeout(() => emit("links.changed", {}), 60);
      searchSoon();
      return out;
    },
    "graph.get"({ include_unresolved = true, include_attachments = false, include_tags = false } = {}) {
      needVault();
      for (const [k, v] of Object.entries({ include_unresolved, include_attachments, include_tags })) if (typeof v !== "boolean") throw new Error(`parameter \`${k}\` must be true or false`);
      return L.graph(index(), files, { include_unresolved, include_attachments, include_tags }, S.parseTags);
    },
    "vault.health"() {
      needVault();
      return L.health(index(), files);
    },
    "links.opened"({ path }) {
      needVault();
      checkRel(path);
      const i = recentNotes.indexOf(path);
      if (i >= 0) recentNotes.splice(i, 1);
      recentNotes.unshift(path);
      recentNotes.length = Math.min(recentNotes.length, 50);
      return null;
    },
    "app.ready"() {
      let vault = null;
      if (selftest || params.has("vault")) {
        openVaultPath = "/home/user/Notes";
        touchRecent(openVaultPath);
        vault = vaultInfo(openVaultPath);
      }
      return { version: VERSION, settings: { ...settings }, recent: recent.map((r) => ({ ...r })), vault, selftest: selftest ? { note: "Welcome.md", mode: "" } : null, launch: [], native: native.native() };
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
    "code.run"(p) { needVault(); return runner.run(p); },
    "code.cancel"(p) { return runner.cancel(p); },
    "repl.eval"(p) { return runner.evalRepl(p); },
    "repl.reset"() { return runner.reset(); },
    "vault.close"() {
      runner.reset();
      openVaultPath = null;
      return null;
    },
    "vault.tree"() {
      needVault();
      return { tree: buildTree() };
    },
    "note.read"({ path }) {
      needVault();
      checkRel(path);
      const f = files.get(path);
      if (!f) throw new Error("File not found: " + path);
      if (f.text === null) throw new Error("Not a text file: " + path);
      return { path, text: f.text, mtime: f.mtime };
    },
    "note.write"({ path, text, base_mtime }) {
      needVault();
      checkRel(path);
      if (typeof text !== "string") throw new Error("text must be a string");
      const f = files.get(path);
      if (!f) {
        if (base_mtime !== 0) throw new Error("File not found: " + path);
        checkFolder(parentOf(path));
        const created = { text, mtime: nextMtime() };
        files.set(path, created);
        emitTreeSoon();
        return { mtime: created.mtime };
      }
      if (f.text === null) throw new Error("Not a text file: " + path);
      if (f.mtime !== base_mtime) return { conflict: true, disk_text: f.text, mtime: f.mtime };
      f.text = text;
      f.mtime = nextMtime();
      return { mtime: f.mtime };
    },
    "note.create"({ folder = "", name, text = "" }) {
      needVault();
      checkFolder(folder);
      let file;
      if (name === undefined || name === null || name === "") file = freeName(folder, "Untitled", ".md");
      else {
        checkName(name);
        const m = /^(.*?)(\.(md|txt))?$/i.exec(name);
        file = freeName(folder, m[1], m[2] || ".md");
      }
      const path = joinPath(folder, file);
      const f = { text, mtime: nextMtime() };
      files.set(path, f);
      emitTreeSoon();
      return { path, mtime: f.mtime, tree: buildTree() };
    },
    "folder.create"({ parent = "", name }) {
      needVault();
      checkFolder(parent);
      let n;
      if (name === undefined || name === null || name === "") n = freeName(parent, "New folder", "");
      else { checkName(name); n = freeName(parent, name, ""); }
      const path = joinPath(parent, n);
      folders.add(path);
      emitTreeSoon();
      return { path, tree: buildTree() };
    },
    "entry.rename"({ path, new_name, update_links = false }) {
      needVault();
      checkRel(path);
      if (!exists(path)) throw new Error("Not found: " + path);
      checkName(new_name);
      let name = new_name.trim();
      if (files.has(path) && /\.md$/i.test(path) && !/\.md$/i.test(name)) name += ".md";
      const to = joinPath(parentOf(path), name);
      if (to !== path && exists(to)) throw new Error(`"${name}" already exists in this folder.`);
      const rewritten = to !== path ? relink(path, to, update_links) : [];
      const canvases = to !== path ? recanvas(path, to) : [];
      emitTreeSoon();
      return { path: to, tree: buildTree(), updated: rewritten, link_errors: [], canvases };
    },
    "entry.move"({ path, to_folder, update_links = false }) {
      needVault();
      checkRel(path);
      if (!exists(path)) throw new Error("Not found: " + path);
      checkFolder(to_folder);
      if (isFolder(path) && !files.has(path) && (to_folder === path || to_folder.startsWith(path + "/"))) throw new Error("A folder can't be moved into itself.");
      const to = joinPath(to_folder, nameOf(path));
      if (to === path) return { path, tree: buildTree(), updated: [], link_errors: [], canvases: [] };
      if (exists(to)) throw new Error(`"${nameOf(path)}" already exists in ${to_folder || "the vault root"}.`);
      const rewritten = relink(path, to, update_links);
      const canvases = recanvas(path, to);
      emitTreeSoon();
      return { path: to, tree: buildTree(), updated: rewritten, link_errors: [], canvases };
    },
    "entry.trash"({ path }) {
      needVault();
      checkRel(path);
      if (!exists(path)) throw new Error("Not found: " + path);
      const inside = (p) => p === path || p.startsWith(path + "/");
      for (const [p, f] of [...files]) {
        if (!inside(p)) continue;
        let dest = ".trash/" + p;
        for (let i = 1; trash.has(dest); i++) dest = ".trash/" + p.replace(/(\.[^./]*)?$/, ` ${i}$1`);
        trash.set(dest, f);
        files.delete(p);
      }
      for (const p of [...folders]) if (inside(p)) folders.delete(p);
      emitTreeSoon();
      return { tree: buildTree() };
    },
    "entry.reveal"({ path }) {
      needVault();
      checkRel(path);
      if (!exists(path)) throw new Error("Not found: " + path);
      return null;
    },
    "app.open_url"({ url }) {
      if (typeof url !== "string" || !/^(https?:\/\/|mailto:)[^\s]+$/i.test(url)) throw new Error("only http, https and mailto links can be opened");
      return null;
    },
    "selftest.touch"({ path, text }) {
      needVault();
      outside.write(path, text);
      return null;
    },
    "settings.set"({ key, value }) {
      if (!SETTING_KEYS.includes(key)) throw new Error("Unknown setting: " + key);
      if (typeof value !== typeof settings[key]) throw new Error("Wrong type for setting " + key);
      value = native.validate(key, value);
      if (key === "code_timeout" && (!Number.isInteger(value) || value < 1 || value > 60)) throw new Error("`code_timeout` must be between 1 and 60 seconds");
      settings[key] = value;
      return { ...settings };
    },
    ...native.handlers,
    // The self-test's capture: the real backend opens the capture window and its page types and saves; here the
    // append happens at once, as an own write (note.changed, and tree.changed for a note that is new).
    "selftest.capture"({ text }) {
      needVault();
      const line = captureLine(text, settings.capture_format);
      const f = files.get(settings.capture_target);
      const before = f && f.text ? f.text : "";
      const next = before === "" ? line + "\n" : before.endsWith("\n") ? before + line + "\n" : before + "\n" + line + "\n";
      files.set(settings.capture_target, { text: next, mtime: nextMtime() });
      captured++;
      emitChanged(settings.capture_target);
      if (!f) emitTreeSoon();
      return null;
    },
    "selftest.capture_status"() { return { saved: captured, visible: false }; },
    "workspace.save"(ws) {
      needVault();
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

  // Scripts that listen: the in-app actions fire their hooks after the answer (like the real backend).
  const around = (method, after) => {
    const fn = handlers[method];
    handlers[method] = (p) => { const r = fn(p); after(p, r); return r; };
  };
  around("note.write", ({ path }, r) => {
    if (r && r.conflict) return;
    if (scripts.isScriptFile(path)) scripts.changed();
    else if (/\.md$/i.test(path)) scripts.hook("note.saved", path);
  });
  around("note.create", (p, r) => { if (/\.md$/i.test(r.path)) scripts.hook("note.created", r.path); });
  const moved = (p, r) => { if (r.path !== p.path && /\.md$/i.test(r.path)) scripts.hook("note.renamed", r.path, p.path); };
  around("entry.rename", moved);
  around("entry.move", moved);
  const trashHandler = handlers["entry.trash"];
  handlers["entry.trash"] = (p) => {
    const gone = [...files.keys()].filter((f) => (f === p.path || f.startsWith(p.path + "/")) && /\.md$/i.test(f));
    const r = trashHandler(p);
    gone.forEach((f) => scripts.hook("note.deleted", f));
    return r;
  };
  around("links.opened", ({ path }) => { if (/\.md$/i.test(path)) scripts.hook("note.opened", path); });
  around("vault.open", () => scripts.reset());
  around("vault.close", () => scripts.reset());

  // Changes made behind the UI's back (another program, a sync tool), with the watcher events they cause.
  const outside = {
    // silent: true skips the note.changed event (a watcher that has not noticed yet).
    write(path, text, { silent = false } = {}) {
      checkRel(path);
      const f = files.get(path);
      if (f) { f.text = text; f.mtime = nextMtime(); }
      else { files.set(path, { text, mtime: nextMtime() }); emitTreeSoon(); }
      searchSoon();
      if (!silent) emitChanged(path);
    },
    remove(path) {
      files.delete(path);
      for (const p of [...folders]) if (p === path || p.startsWith(path + "/")) folders.delete(p);
      searchSoon();
      emitTreeSoon();
    },
  };

  const mock = Object.assign(mockHooks, { calls: log, settings, workspaces, selftest: null, handlers, files, folders, trash, outside, text: (p) => (files.get(p) || {}).text });
  window.__mock = mock;

  return function postMessage(text) {
    const req = JSON.parse(text);
    log.push({ method: req.method, params: req.params });
    setTimeout(() => {
      let reply;
      try {
        const fn = handlers[req.method];
        if (mock.failNext === req.method) { mock.failNext = null; throw new Error("injected failure (tests)"); }
        if (!fn) throw new Error("Unknown method: " + req.method);
        reply = { id: req.id, ok: fn(req.params || {}) };
        if (MUTATING.has(req.method)) searchSoon();
      } catch (e) {
        reply = { id: req.id, error: e.message };
      }
      deliver(JSON.stringify(reply));
    }, 5);
  };
}
