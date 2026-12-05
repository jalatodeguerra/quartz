# Quartz

A lightweight, Obsidian-like markdown editor for Windows, written mostly in
[Colibri](https://github.com/jalatodeguerra/Colibri) with a small Rust shell that owns the window.

Milestone 3 makes it an editor: a window with a file tree, tabs and settings over a vault (a folder of
notes), notes you can edit and save, and files you can create, rename, move and delete. Colibri is the
backend; the page in `ui/` is the front end.

Milestone 4 adds live preview and editing helpers, and milestone 5 links between notes (both below).

## How it fits together

- `shell/` is a Rust binding crate (tao window + wry WebView, the native folder dialog from `rfd`, and
  the file watcher from `notify`). The window lives on its own thread. Colibri never blocks on it:
  `Window.poll()` returns the next message from the page, `Window.send(json)` pushes one to the page.
  `shell.pick_folder(title)` shows the folder dialog on a worker thread, so Colibri's other
  coroutines keep running while it is open. `Watcher.start(folder)` watches the open vault on a
  thread of its own and `poll()` returns the next batch of changed paths.
- `main.colibri` parses the arguments, opens the window and runs the pump (every 16 ms: the page's
  messages, the watcher's batches, the events for the page).
- `protocol.colibri` is the request/response/event protocol and the method handlers (a comment at its
  top documents the messages); `vault.colibri` checks paths, lists the tree, reads notes and keeps
  `<vault>/.colibri/workspace.json`; `config.colibri` holds the settings, the recent vaults and the
  config folder; `fileops.colibri` saves notes and creates, renames, moves and trashes entries;
  `changes.colibri` decides which watcher reports are news; `links.colibri` is the link index (who links
  to whom, completion, rewriting links on rename); `fsutil.colibri` writes files atomically
  (`<name>.quartz-tmp`, then rename).
- `ui/` is the page, served to the WebView from disk through a `quartz` protocol.
- `sample-vault/` is a small vault for trying the app and for the self-test.

The UI folder and the sample vault are taken from the current folder or from `--ui=` / `--vault=`: a
Colibri program cannot ask where its own files are, so run it from the package folder (the scripts
below do).

## Arguments

| argument | meaning |
|---|---|
| `--vault=PATH` | open this vault at start |
| `--ui=DIR` | use another UI folder (default `./ui`) |
| `--selftest` | run the self-test (below) |

## Live preview and editing helpers

- **Live preview** (Settings > Editor, on by default) draws markdown in place and shows the raw text only
  where the cursor is: headings, bold/italic/strikethrough/inline code, links, `[[wikilinks]]`, bullets,
  task checkboxes (click to tick), quotes, callouts (`> [!note] Title`, `> [!tip]-` starts folded), rules,
  code blocks with a language label and syntax colours, tables (a grid until the cursor is inside) and images
  (`![alt](path)`, `![[picture.png]]`, vault-relative or note-relative). Off gives plain text with coloured
  syntax. `Ctrl+click` opens a web link in the system browser, or the note a wikilink names.
- **Code languages**: Colibri is built in (`ui/js/colibri-lang.js`, after the VS Code grammar of the Colibri
  project); JavaScript/TypeScript, Python, Rust, JSON, HTML/XML, CSS, SQL, YAML, C/C++, Go, Java, shell,
  PowerShell, TOML, diff and Dockerfile load on demand from `ui/vendor/chunks/`.
- **Typing**: `/` on an empty line opens an insert menu (headings, task, lists, table, code block, quote,
  callout, divider, today's date); ` ``` ` offers a list of languages (Colibri first); `[[`, `(`, `[`, `**` and
  backticks close themselves and are typed over; `- [` becomes `- [ ] `; Enter continues lists, tasks and
  quotes and leaves them on an empty item; Tab / Shift+Tab nest and un-nest list items.
- **Folding**: the arrow in the margin (on hover) folds headings (to the next heading of the same or a higher
  level), list items with children, code blocks, quotes and callouts. Fold state is not saved.
- **Outline** (right panel): the headings of the open note, updated a moment after you stop typing; click to
  jump, the heading holding the cursor is highlighted.
- Pictures reach the page through the window's `quartz` protocol: `quartz://localhost/vault/<path>` (on
  Windows `http://quartz.localhost/vault/<path>`) is served from the open vault (`Window.set_vault_root`,
  set by Colibri on `vault.open` / `vault.close`; dot folders and anything outside the vault are refused).

## Links

- **The index** (`links.colibri`) lives in memory: it is built when a vault opens (the app reads the notes a few
  per 16 ms turn, so the window stays responsive; any `links.*` question or rename finishes the build first) and
  follows saves, new notes, renames, moves, trashing and the file watcher. A generated vault of 5,000 notes
  (about 10 links each) is indexed in about 2 s (`colibri test . --filter "five thousand" --nocapture`).
- **What is a link**, outside fenced code blocks and `inline code`: `[[Note]]`, `[[Note|alias]]`,
  `[[Note#Heading]]`, `[[Note#Heading|alias]]`, `![[Note]]`, and markdown links to local `.md` files
  (`[text](Folder/Note.md)`, URL-decoded, relative to the note). Pictures, other files and web addresses are not
  note links. Headings (`#` to `######`) are indexed too.
- **How a link is resolved**, as in Obsidian: a name without a folder is the note of that name (case does not
  matter); with several the one in the same folder wins, then the shortest path. A name with a folder
  (`Projects/Overview`) is that path, or the note whose path ends with it. A link that finds nothing stays in the
  index (unresolved: dimmed in the note, marked in the Outgoing links pane).
- **`[[` completion**: notes by fuzzy match on name and path, recently opened (the last 50, kept in
  `workspace.json`) and much linked notes first; a last row `Create note ‘name’` creates it (in the vault root, or
  in the folder the name gives); `[[Note#` lists that note's headings; after `[[Note|` nothing is offered.
- **Following links**: `Ctrl+click` (also on a rendered link in live preview) opens the note, at its `#Heading`
  when it names one, and creates the note when no note is found. A plain click only puts the cursor in the link.
  Right-click offers Open, Open in new tab (a note is open once, so it activates the tab) and Copy link target.
- **Right panel**: under the outline, *Linked mentions* (the notes that link here, with the line of each link and
  the link highlighted; click opens the note at that line) and *Outgoing links*, with counts.
- **Back and forward**: `Alt+Left` / `Alt+Right`, the mouse's back and forward buttons and the arrows in the title
  bar walk through the notes visited (and the cursor in them). Notes that are gone are skipped; renamed ones follow.
- **Renaming and moving** (Settings > Files and links > *Update links when renaming*, on by default) rewrites the
  links to the note, or to the notes in the folder: alias, `#heading` and the `!` of an embed stay; a short
  `[[Name]]` stays short while the name is unique (else the shortest unambiguous path is written), a path stays a
  path, markdown links get the new relative path (URL-encoded); the relative links of a moved note are fixed too.
  Unsaved notes are saved first, the rewritten files are written atomically, and open notes reload.

## Editing, saving and outside changes

- A note is saved atomically, and only when the file on disk still has the modification time the page
  last saw. If another program changed it meanwhile nothing is overwritten: the page gets the disk
  text and keeps its own as a `<name> (conflict <date time>).md` note.
- New notes are `Untitled.md`, `Untitled 1.md`, ... and new folders `New folder`, `New folder 1`, ...
  Names may not be empty, start with `.`, or contain `/ \ : * ? " < > |`. Links in notes are rewritten
  when a note is renamed or moved, unless that setting is off (see Links).
- Delete moves an entry to `<vault>/.trash/` (keeping its path; a name already there gets ` 1`, ` 2`,
  ...). It is hidden like every dot folder; empty it by hand.
- The open vault is watched (`notify`): when another program creates, deletes, renames or edits files,
  the page gets `tree.changed` / `note.changed` events within about 200 ms. Dot folders (`.colibri`,
  `.trash`, `.git`) and the app's own temporary files (`*.quartz-tmp`) are ignored, and so are the
  app's own writes (it remembers the modification time of every note it wrote).

## Where the app keeps its files

- Settings and the recent vaults: `config.json` in the config folder: `QUARTZ_CONFIG_DIR` if set,
  else `%APPDATA%\Quartz` on Windows, else `$XDG_CONFIG_HOME/quartz` or `~/.config/quartz`.
- Per vault: `<vault>/.colibri/` (created when a vault is opened), with `workspace.json` (open tabs,
  panel sizes). Add it to the vault's ignore list if the vault is under version control.

## Prerequisites

- Windows 10/11 with the WebView2 runtime (part of Windows 11; otherwise install the Evergreen runtime
  from Microsoft).
- Rust through [rustup](https://rustup.rs), with the MSVC toolchain (Visual Studio Build Tools, "Desktop
  development with C++").
- git.

On Linux you need `libwebkit2gtk-4.1-dev` and `libgtk-3-dev` (and `xvfb` for headless runs).

## Set up and run

Colibri is pinned by the commit in `COLIBRI_COMMIT`. The setup script clones it into `.engine/colibri` and
installs `colibri` into `.engine/bin` (your global `colibri`, if any, is left alone); the binding crate's `colibri-runtime = "0.1"` is then patched by `colibri` to that
checkout through `COLIBRI_SOURCE`, which `tools/run.ps1` sets.

```powershell
tools\setup.ps1     # once
tools\run.ps1       # opens the window
```

The first run builds the project runner (engine plus wry/tao), which takes several minutes; it is cached after that.

On Linux or macOS: `tools/setup.sh`, then `tools/run.sh`.

## Self-test

Copies `sample-vault/` (or the `--vault=` folder) to a temporary folder, opens that copy with a
throw-away config folder, lets the page drive the app (tree, tabs, panels, settings, quick switcher,
editing, links and back/forward, file operations, an outside change through the self-test-only `selftest.touch`), and prints
`QUARTZ OK` and exits 0. The copy is deleted at the end; the original is never touched. Anything else
prints `QUARTZ FAILED: reason` and exits 1 (also when the page does not report within 30 s):

```powershell
tools\run.ps1 --selftest
```

Headless on Linux: `xvfb-run -a tools/run.sh --selftest`.

## Tests

```
colibri test .                    # paths, tree, settings, file operations, own-write logic, the watcher, the link index
colibri bindings --check          # shell.cbi is up to date
node tools/ui-smoke.mjs           # the page against the mock backend in headless Chromium (needs `playwright`)
```

The page's CodeMirror bundle (`ui/vendor/`) is built from `tools/ui-vendor/`: `cd tools/ui-vendor && npm install && npm run build`.

After changing the Rust API, run `colibri bindings` and commit `shell.cbi` and `colibri.rust.lock`.
