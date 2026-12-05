# Quartz

A lightweight, Obsidian-like markdown editor for Windows, written mostly in
[Colibri](https://github.com/jalatodeguerra/Colibri) with a small Rust shell that owns the window.

Milestone 3 makes it an editor: a window with a file tree, tabs and settings over a vault (a folder of
notes), notes you can edit and save, and files you can create, rename, move and delete. Colibri is the
backend; the page in `ui/` is the front end.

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
  `changes.colibri` decides which watcher reports are news; `fsutil.colibri` writes files atomically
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

## Editing, saving and outside changes

- A note is saved atomically, and only when the file on disk still has the modification time the page
  last saw. If another program changed it meanwhile nothing is overwritten: the page gets the disk
  text and keeps its own as a `<name> (conflict <date time>).md` note.
- New notes are `Untitled.md`, `Untitled 1.md`, ... and new folders `New folder`, `New folder 1`, ...
  Names may not be empty, start with `.`, or contain `/ \ : * ? " < > |`. Links in notes are not
  rewritten when a note is renamed (milestone 5).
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
editing, file operations, an outside change through the self-test-only `selftest.touch`), and prints
`QUARTZ OK` and exits 0. The copy is deleted at the end; the original is never touched. Anything else
prints `QUARTZ FAILED: reason` and exits 1 (also when the page does not report within 30 s):

```powershell
tools\run.ps1 --selftest
```

Headless on Linux: `xvfb-run -a tools/run.sh --selftest`.

## Tests

```
colibri test .                    # paths, tree, settings, file operations, own-write logic, the watcher
colibri bindings --check          # shell.cbi is up to date
```

After changing the Rust API, run `colibri bindings` and commit `shell.cbi` and `colibri.rust.lock`.
