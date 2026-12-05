# Quartz

A lightweight, Obsidian-like markdown editor for Windows, written mostly in
[Colibri](https://github.com/jalatodeguerra/Colibri) with a small Rust shell that owns the window.

Milestone 2 is the app shell: a window with a file tree, tabs and settings over a vault (a folder of
notes). Colibri is the backend; the page in `ui/` is the front end.

## How it fits together

- `shell/` is a Rust binding crate (tao window + wry WebView, and the native folder dialog from `rfd`).
  The window lives on its own thread. Colibri never blocks on it: `Window.poll()` returns the next
  message from the page, `Window.send(json)` pushes one to the page. `shell.pick_folder(title)` shows
  the folder dialog on a worker thread, so Colibri's other coroutines keep running while it is open.
- `main.colibri` parses the arguments, opens the window and runs the pump (polls every 16 ms).
- `protocol.colibri` is the request/response/event protocol and the method handlers (a comment at its
  top documents the messages); `vault.colibri` checks paths, lists the tree, reads notes and keeps
  `<vault>/.colibri/workspace.json`; `config.colibri` holds the settings, the recent vaults and the
  config folder; `fsutil.colibri` writes files atomically (temp file, then rename).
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

Opens `sample-vault/` (or `--vault=`) with a throw-away config folder, lets the page drive the app
(tree, tabs, panels, settings, quick switcher), and prints `QUARTZ OK` and exits 0. Anything else prints
`QUARTZ FAILED: reason` and exits 1 (also when the page does not report within 20 s):

```powershell
tools\run.ps1 --selftest
```

Headless on Linux: `xvfb-run -a tools/run.sh --selftest`.

## Tests

```
colibri test .                    # paths, tree, settings, recent list, request dispatch (no window)
colibri bindings --check          # shell.cbi is up to date
```

After changing the Rust API, run `colibri bindings` and commit `shell.cbi` and `colibri.rust.lock`.
