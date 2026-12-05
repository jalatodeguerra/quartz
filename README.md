# Quartz

A lightweight, Obsidian-like markdown editor for Windows, written mostly in
[Colibri](https://github.com/jalatodeguerra/Colibri) with a small Rust shell that owns the window.

This is milestone 1, a spike: a WebView window opened from Colibri, a page that sends messages,
Colibri answering, and Colibri coroutines that keep running while the window is open.

## How it fits together

- `shell/` is a Rust binding crate (tao window + wry WebView). The window lives on its own thread.
  Colibri never blocks on it: `Window.poll()` returns the next message from the page, `Window.send(json)`
  pushes one to the page.
- `main.colibri` opens the window and runs two coroutines: `pump` (polls every 16 ms and answers)
  and `ticker` (pushes a tick every second).
- `protocol.colibri` holds the message decoding and encoding as pure code, tested by `tests.colibri`.
- `ui/` is the page (`index.html`, `app.js`), served to the WebView from disk through a `quartz` protocol.

The UI folder is taken from the current folder (`./ui`) or from `--ui=FOLDER`: a Colibri program cannot
ask where its own files are, so run it from the package folder (the scripts below do).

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

The page pings Colibri by itself, Colibri checks it got the ping and saw at least two ticks, prints
`SPIKE OK`, closes the window and exits 0 (exit 1 after 15 s otherwise):

```powershell
tools\run.ps1 --selftest
```

Headless on Linux: `xvfb-run -a tools/run.sh --selftest`.

## Tests

```
colibri test .                    # message protocol, no window
colibri bindings --check          # shell.cbi is up to date
```

After changing the Rust API, run `colibri bindings` and commit `shell.cbi` and `colibri.rust.lock`.
