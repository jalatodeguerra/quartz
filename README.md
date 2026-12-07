# Quartz

A lightweight, Obsidian-like markdown editor for Windows, written mostly in
[Colibri](https://github.com/jalatodeguerra/Colibri) with a small Rust shell that owns the window.

Colibri is the backend; the page in `ui/` is the front end.

## What Quartz does (v1)

- **Vaults**: open any folder of notes as a vault; recent vaults on the start screen; the last one reopens on start.
- **Files**: a file tree with drag and drop, tabs, new notes and folders, rename, move, delete (to the vault's
  `.trash`), reveal in the file manager. Outside changes show up within a moment (the vault is watched).
- **Split view**: split the editor into two panes, side by side or stacked, with a draggable divider (double click
  resets it to 50/50). Each pane has its own tabs; notes open in the focused pane, the same note may be open in both
  (the two views share one document, so typing, saving and reloads stay in step), pictures work in either pane, and
  the layout is restored with the workspace.
- **Editing**: notes are edited with CodeMirror and saved by themselves (atomically, never over a newer file on
  disk: a conflict keeps your text as a copy). Markdown with a **live preview**: headings, emphasis, links, task
  boxes, callouts, tables, pictures and highlighted code blocks drawn in place; `/` menu, auto-closing pairs, list
  helpers, folding, an outline.
- **Links**: `[[wikilinks]]` with completion, backlinks and outgoing links, links rewritten on rename or move,
  back and forward.
- **Hover preview**: rest the pointer on a link to a note (or Ctrl+hover for an instant one) to read the note in a
  small popover, drawn like the editor.
- **Block references**: `[[Note#^id]]`, with `[[Note#^` listing the paragraphs of a note.
- **Unlinked mentions**: plain-text mentions of a note's name or aliases, each with a *Link* button.
- **Vault health**: a report of broken links, orphan notes, unused attachments, empty notes and duplicate names.
- **Search**: full-text search of the whole vault (`Ctrl+Shift+F`) with phrases, exclusions and `path:`, `file:`,
  `tag:` filters; results by note with the matching lines.
- **Tags**: `#tag`, `#nested/tags` and front matter `tags:`; pills in the note, `#` completion, a tag tree with counts.
- **Canvas**: a `.canvas` file is an infinite whiteboard of cards, notes, images, links and groups joined by edges (see below).
- **Databases**: a `.base` file is a table over the front matter of your notes: filters, columns, sorting, editing cells in place (see below).
- **Colibri in notes**: run ```` ```colibri ```` blocks in place and use a console (below).
- **Command palette** (`Ctrl+P`): every action by name, recently used first; the hotkeys are listed in Settings.
- Dark and light themes; settings for font size, line length, line numbers, live preview and more. Your notes stay
  plain `.md` files; nothing leaves your computer.

### Hotkeys

| key | action |
|---|---|
| `Ctrl+P` | command palette |
| `Ctrl+O` | quick switcher (open a note by name) |
| `Ctrl+Shift+F` | search all notes |
| `Ctrl+N` | new note |
| `F2` | rename the note |
| `Ctrl+S` | save now |
| `Ctrl+W` | close tab |
| `Ctrl+\` | split the editor to the right (*Split down*, *Close pane*, *Move tab to other pane* are in the palette and the tab menu) |
| `Ctrl+E` | toggle live preview |
| `Ctrl+Shift+L` / `Ctrl+Shift+R` | toggle the left / right panel |
| `Alt+Left` / `Alt+Right` | back / forward (the mouse buttons work too) |
| `Alt+Shift+Up` / `Alt+Shift+Down` | move the block at the cursor (paragraph, heading, list item with its children, quote, code block, table) up / down; `Alt+Up` / `Alt+Down` still move the line (and the old copy-line on `Alt+Shift+Up/Down` is replaced) |
| `Ctrl+F` | find in the note |
| `Ctrl+,` | settings |
| `Esc` | close a dialog; in the search box, back to the note |

Everything else (new folder, move, delete, reveal, fold all, insert table, toggle theme, open or close a vault ...)
is in the palette, and Settings > Hotkeys lists every command that has a key.

## Databases

The data stays where it is, in each note's YAML front matter (`status: done`, `due: 2026-12-10`, `priority: 2`,
`reviewed: true`, `tags: [a, b]`). A database is a saved *view* of it: a file with the extension `.base` anywhere in
the vault. Open it from the tree, the quick switcher or a link (`[[Projects.base]]`) and it shows one row per matching
note. *New database* (palette, the tree's context menus) makes an `Untitled.base` over the current folder, with the keys
its notes use as columns.

- Click a header to sort (a second click flips it, a third drops it), **Shift+click** adds a secondary sort; right click
  a header to move or hide the column, drag its edge to resize. **Columns** lists every front matter key seen in the
  matching notes and the built-ins. **Filter** adds a condition, the source folder or a tag; a click on a chip edits it.
- **Views**: tabs above the table (Table, Board, **+** adds one; right click to rename or delete). A **board** has one
  column per value of a field (`group_by`); drag a card to another column to change that field in the note, drag a
  column header to reorder (`columns_order`), **New** under a column adds a note with that value. A list field (tags)
  puts a card in each of its columns; a drag replaces just that value. A file with several views holds
  `"views": [{"name": "Board", "type": "board", "group_by": "status", "card_fields": ["priority"], "columns_order": [...]}]`
  and `"active_view"`; folder, tag and filters are shared. Old single-view files still open unchanged.
- Click a cell to edit that value in the note: **Enter** or leaving saves, **Esc** cancels, **Tab** goes on; true/false
  is a checkbox, a list is comma separated text, empty removes the field. Only that field's lines change (other keys,
  comments, line endings and the body stay as they were); a note with no front matter gets a block. The write is an
  ordinary note save (it is refused when the file changed meanwhile, and an open editor shows the change).
- The note's name opens it (**Ctrl+click** opens it in the other pane when the editor is split). **+ New row** makes a
  note in the database's folder with the `key = value` conditions already in its front matter.
- Changes to columns, sort, filters and widths are written back to the `.base` file.

```json
{
  "name": "Projects",
  "folder": "Projects",
  "tag": "project",
  "filters": ["status != done", "due < 2026-12-31", "priority >= 2", "owner exists"],
  "columns": ["file.name", "status", "priority", "due"],
  "sort": [{"key": "priority", "dir": "asc"}, {"key": "due", "dir": "asc"}],
  "widths": {"file.name": 220}
}
```

`folder` (with its subfolders; `""` is the whole vault) and `tag` (or a tag below it) choose the notes; `filters` narrow
them. A condition is `KEY OP VALUE` with `=`, `!=`, `<`, `<=`, `>`, `>=` or `contains`, or `KEY exists` / `KEY missing`.
Keys are front matter keys (case does not matter) or `file.name`, `file.folder`, `file.path`, `file.mtime` and
`file.tags`. Two numbers compare as numbers, `true`/`false` as booleans, anything else as text without regard to case
(so ISO dates compare right). A list is equal to a value when one of its items is. A note without the key never matches
(except for `!=` and `missing`). Sorting puts numbers before text and notes without a value last, whichever way it goes.
The front matter reader understands plain and quoted scalars, inline lists `[a, b]` and block lists; nested maps are
shown as text and left alone. `sample-vault/Projects/Projects.base` is an example. Backend: `frontmatter.colibri`,
`base.colibri`; the messages (`base.*`, `note.set_field`, `note.remove_field`) are documented in `protocol.colibri`.

## Canvas

A `.canvas` file is an infinite whiteboard in the open [JSON Canvas 1.0](https://jsoncanvas.org/spec/1.0/) format, so it
also opens in other apps; fields Quartz does not know are kept when it saves. *New canvas* (palette, tree menus) makes an
`Untitled.canvas`. It opens in either pane like a note.

- Pan: drag empty space, Space + drag, middle button or the wheel. Zoom: Ctrl+wheel, pinch, `+` / `-` / `0`, or the zoom
  buttons; Shift+1 (or the fit button) shows everything.
- Double-click empty space for a text card (markdown, Esc or click away to finish). Drag a note or image from the tree
  onto the board, or use *Add note*, to make a file card (double-click opens the note, Ctrl+click in the other pane).
  Pasting an address makes a link card; *Add group* draws a labelled rectangle that moves the cards inside it.
- Click, Shift+click or Shift+drag to select; drag to move (snaps to the grid, Alt turns that off), drag the handles to
  resize, Delete, Ctrl+D, the colour palette, Ctrl+Z / Ctrl+Shift+Z.
- **Live cards.** A note card is the real live-preview editor on the note: read-only until you double-click it (or press
  Enter), then you type in place; Esc (or a click outside) leaves. It shares the document of the editor tabs, so a note
  open in a tab and on a canvas stay in sync and save, show as unsaved and resolve conflicts like any other view of the
  note. `#Heading` (or `#^block`) on the card scrolls to that section. Editors exist only for cards in view at a zoom of
  50% or more, at most 12 at a time; everything else shows the static preview (editors are also not used inside a canvas
  embedded in a note). Use *Open* in the card's menu, Ctrl+click or double-click the title bar to open the note.
- **Other cards** (all stored as JSON Canvas `file` nodes, so other apps show them as plain file cards): a `.base` file is
  the database, live (table or board; `#Board` picks the view); a note with `"quartz": {"kind": "graph", "depth": 1}` is
  the local graph of that note (depth slider on the card, or *Graph depth* in its menu); a `.canvas` file is a thumbnail of
  that canvas (double-click opens it). The toolbar *Add* menu (plus) adds them; dragging a `.base` or `.canvas` from the
  tree works too.
- **Layout.** The grid button (or `G`) turns snapping on and off; the choice is kept per canvas in the file's top-level
  `quartz` field (`{"quartz": {"snap": false}}`, absent when on). Smart guides (pink lines) show while dragging a card
  near the edges or centres of others and pull it into line; Alt turns guides and snapping off for the drag. The layout
  button, the context menu and the keys do the rest, for the selected cards:

  | Command | Keys |
  | --- | --- |
  | Align left / centre / right | `Alt+Shift+L` / `C` / `R` |
  | Align top / middle / bottom | `Alt+Shift+T` / `M` / `B` |
  | Distribute horizontally / vertically (3 or more) | `Alt+Shift+H` / `V` |
  | Tidy up: a neat grid in reading order from the top left | `Alt+Shift+G` |
  | Auto-layout, layers along the edges, left to right / top to bottom (the selection, else all cards) | `Alt+Shift+Y` / `U` |

  A group moves with the cards inside it; auto-layout treats a group and its cards as one box, so cards stay inside their
  group (the arrangement inside a group is not changed). Tidy up and auto-layout glide to the new places, and each
  command is one undo step.
- **Edges.** Drag from a dot on the side of a card to another card to connect them; let go on empty space and a new text
  card appears there, joined to it. Click an edge (Shift+click for several) and press *Edge* in the small toolbar: colour
  (six presets or a custom one), line (solid, dashed, dotted), start and end (none or arrow: `fromEnd` / `toEnd`), path
  (curved, straight, elbow) and thickness. The look is kept in the edge's `quartz` field (`style`, `path`, `width`,
  `labelAt`), the ends and colour in the standard fields. Double-click an edge to name it: the label sits in a pill on the
  path and, when the edge is selected, slides along it.
- **Drawing and shapes.** The pen button (`P`) opens the draw bar: select `V`, pen `P`, highlighter `H`, eraser `E`,
  rectangle `R`, ellipse `O`, diamond `D`, line `L` (Shift: 45 degree steps), arrow `A`; colour and three widths; Esc goes
  back to select. Strokes are not in JSON Canvas, so they are kept in the file's top-level `quartz.drawings` (`id`, `tool`,
  `color`, `width`, `x`, `y`, `w`, `h`, `points` relative to x/y); other apps ignore them and keep them. They select, move
  (with a group), copy, delete and undo like cards, and are part of the minimap and the exports. Rectangles, ellipses and
  diamonds are ordinary text cards with `quartz.shape`, so other apps still show a card with its text; the text is centred
  and they take edges like any card. The eraser removes whole strokes.
- **View.** `M` toggles the minimap (bottom right: cards, groups and drawings; click to jump, drag the rectangle). Shift+1
  zoom to fit, Shift+2 zoom to the selection, Shift+0 (or `0`) zoom to 100%.
- **Present.** The *Present* button or the palette command *Present canvas* shows the groups one after the other, filling
  the window: arrow keys, Space or a click go on, Shift+click or Left go back, Esc leaves. Order: the groups' `quartz.order`
  (set with *Move earlier / later in the presentation* in a group's menu), else reading order from the top left.
- **Export.** The export button (or *Export canvas as PNG / SVG* in the palette) saves a PNG (2x, with the theme's
  background) or an SVG (cards as rectangles with their text, edges, drawings, images embedded), of the whole canvas or the
  selection. In the app a "save as" dialog (`file.save_as`) asks where; without a dialog (the browser dev page) the file is
  written next to the canvas.
- **Convert to note.** In a text card's menu: the text moves into a new note (named from its first line, in the canvas's
  folder, or `quartz.noteFolder`), the card becomes a note card in the same place and size with its edges; one undo step on
  the canvas (the note stays).
- Saved after a short pause (`canvas.read`, `canvas.write` with `base_mtime`, `canvas.create`); a change on disk
  reloads the canvas. `sample-vault/Ideas.canvas` is an example. Limitations: an image used only on a canvas still shows
  as an unused attachment in the health report; the static preview of a note card is plain markdown, not live preview.

## Embedding a database or a canvas in a note

Put an embed on a line of its own and live preview draws the real thing inside the note (`sample-vault/Dashboard.md`):

| Write | Shows |
| --- | --- |
| `![[Projects.base]]` | the database's active view; the table scrolls inside after 12 rows |
| `![[Projects.base#Board]]` | the view named *Board* (the file's own active view is not changed) |
| `![[Projects.base#Board\|500]]` | the same, with the scrolling part 500 px high (a board is 420 px by default) |
| `![[Ideas.canvas]]` | the canvas, 400 px high, read-only: drag pans, Ctrl+wheel (or the wheel once it was clicked) zooms |
| `![[Ideas.canvas\|600]]` | 600 px high |
| `![[Ideas.canvas#Launch plan]]` | frames the group labelled *Launch plan* |

A database embed is fully live (sorting, filter chips, cell editing, board drags, New row) and saves to the `.base` file
and the notes like the full view; its header has an *Open* button (Ctrl+click: other pane). A canvas embed has *Edit* (turns
on full editing in place), *Fit* and *Open*. Esc gives the keyboard back to the note. Putting the cursor on the line shows the
markdown. Embeds are created when they scroll into sight, refresh when the files change, and share the load/save path
(and the reload on a conflicting change) with the same file open in a tab or in the other pane. `[[` and `![[` completion
offers `.base` and `.canvas` files. Limitation: the hover preview of such a link shows the name only.

## Graph view

The notes of the vault as dots and the links between them as lines (`[[wikilinks]]`, embeds and markdown links to notes).

- **Global graph**: palette command "Open graph view" or the ribbon button. It opens in a tab ("Graph") of either pane and
  comes back with the workspace. **Local graph**: the "Graph" tab of the right panel shows the notes up to 1 to 3 links away
  from the open note (depth slider).
- **Using it**: drag the background to pan, wheel or pinch to zoom, drag a dot to move it (it is pinned while you hold it and
  the layout wakes up again), hover to light a note and its neighbours and fade the rest, click to open a note (Ctrl+click:
  in the other pane), right click for open / open in other pane / reveal in tree. Labels appear when zoomed in. A dot's size
  follows its number of links; the open note is in the accent colour, unresolved link targets are hollow rings.
- **Settings panel** (top right, collapsible): search (`text`, `tag:x`, `path:x`, `file:x`), toggles for tags, attachments,
  unresolved links and orphans, colour groups (one rule per line, `folder:Projects -> #f59e0b` or `tag:work -> #60a5fa`),
  sliders for node size, link distance and repel force, and "Animate" to lay everything out again. The settings are kept in
  `.colibri/workspace.json` (`graph`).
- **Under the hood**: `graph.get {include_unresolved?, include_attachments?, include_tags?}` (graph.colibri) answers from the
  link index with `{nodes: [{path, name, kind, exists, links_in, links_out, tags}], edges: [{from, to}]}`; the view asks again
  on `links.changed`. The layout (`ui/js/graph-sim.js`) is velocity Verlet with link springs, Barnes-Hut repulsion, a pull to
  the centre and collisions; it cools down and stops. Drawing is one Canvas2D at the device pixel ratio, batched so that
  about 5000 notes and 20000 links stay usable.

## How it fits together

- `shell/` is a Rust binding crate (tao windows + wry WebViews, the native folder dialog from `rfd`, the
  file watcher from `notify`, the tray from `tray-icon`, the global hotkey from `global-hotkey`). The windows (the
  main one and the quick-capture one) share one event loop on a thread of their own, each with a queue of its own
  (`poll` / `poll_capture`), and what the system does arrives with `poll_native`. Colibri never blocks on it:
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
  to whom, completion, rewriting links on rename); `search.colibri` holds the text and tags of the notes for
  full-text search (`tags.colibri` reads the tags); `fsutil.colibri` writes files atomically
  (`<name>.quartz-tmp`, then rename); `scripts.colibri` is the vault scripts engine (headers, hooks,
  timers, guards, the log; pure Colibri, with its own tests). The Rust side also runs the Colibri
  language server in-process (`shell/src/complete.rs`) for completions.
- `ui/` is the page, served to the WebView from disk through a `quartz` protocol.
- `sample-vault/` is a small vault for trying the app and for the self-test.

The UI folder and the sample vault are taken from the package folder (`os.program_dir`) unless
`--ui=` / `--vault=` name others, so the program can be started from any folder.

## Arguments

| argument | meaning |
|---|---|
| `--vault=PATH` | open this vault at start |
| `--ui=DIR` | use another UI folder (default `./ui`) |
| `--selftest` | run the self-test (below) |
| `--open="<vault>\|<note>"` | open that note of that vault (starts Quartz, or goes to the one that is running) |
| `--new-note` | a new note in the open vault |
| `--capture` | the quick-capture window |
| `--selftest-instance` | the self-test that waits for a second launch's `--open` (`tools/instance-check.sh`) |

## Windows integration

Quartz lives in the notification area, takes a note from anywhere, and looks like the rest of Windows. Everything
below is optional and off or harmless where the system has no place for it (a Linux desktop without a tray, a hotkey
another program owns): a line is logged, the app goes on.

Settings keys (under `settings` in `config.json` in the config folder, or Settings in the app): `theme` (`dark`, `light`, `system`), `use_windows_accent`, `close_to_tray`, `capture_hotkey` (empty disables the hotkey), `capture_target` (a note of the vault, default `Inbox.md`), `capture_format` (`plain`, `list`, `timestamped`).

- **Tray icon** (the Quartz crystal). The menu: *Quick capture*, *Open Quartz*, *New note*, *Quit*. A left click
  shows and focuses the main window. **Settings > Capture and tray > Close to tray** (off by default) makes the window's
  close button hide it instead of quitting while the tray icon exists; *Quit* in the tray menu really quits. The
  palette has *Hide window to tray*.
- **Quick capture**: the global hotkey (default `Ctrl+Alt+Space`, change it under Settings > Capture and tray by
  pressing the keys you want; it needs Ctrl, Alt or Win; an error says so when another program owns the keys, and the old
  hotkey keeps working) opens a small always-on-top window, centred on the monitor of the mouse, with no taskbar entry.
  Type; **Enter** saves and closes, **Shift+Enter** is a new line, **Esc** cancels, and losing focus only hides it
  (what you typed is still there next time). A capture is **appended** to the capture note (setting, default
  `Inbox.md` in the vault's top folder, made when missing) as `- text (2026-12-05 14:07)`; the format setting
  chooses a plain line, a list item or the list item with the time. It is written like any save: the file is never
  overwritten when it changed meanwhile (the append starts again from the new text), the open tab shows the new line at
  once, and it works while the main window is hidden in the tray. With no vault open the window says so and offers to
  open the last one. *Quick capture* is also in the palette.
- **Taskbar jump list**: right-click Quartz on the taskbar: the tasks *New note* and *Quick capture*, and *Recent
  notes* (the last 8 opened notes of the open vault). Each entry starts Quartz with `--new-note`, `--capture` or
  `--open="<vault>|<note>"`.
- **One instance**: a second launch hands its arguments to the running Quartz and ends (a launch with no arguments
  only brings the window forward), so a jump-list click opens the note in a tab of the window you already have.
  The first Quartz listens on a loopback port and writes it, with a random token, to `instance.json` in the config
  folder; a lock file left by a crash is found dead and replaced. The process also has the AppUserModelID
  `Santiago.Quartz`, so the taskbar groups and pins it as one app.
- **Theme**: Settings > Appearance > Theme has *System*: the page follows Windows' light or dark mode while it runs
  (`prefers-color-scheme`, and the registry value `AppsUseLightTheme` when the backend can read it), and the native
  title bar is dark when the theme is (`DwmSetWindowAttribute`, set again whenever the theme changes).
  **Use Windows accent colour** (off by default) takes the accent colour chosen in Windows settings
  (`HKCU\Software\Microsoft\Windows\DWM\AccentColor`) for buttons, selections and links; it is moved towards white or black until it
  reaches a 4.5:1 contrast against the theme's background, separately for the dark and the light theme, and the text on
  buttons is chosen for the result. Both are looked at again whenever the window gets the focus and every five seconds.

### Making the jump list appear (a Start-menu shortcut)

Windows only shows a jump list for a program that is *running or pinned* under the identity `Santiago.Quartz`.
Run Quartz once, then right-click its taskbar button and *Pin to taskbar*, or make a Start-menu shortcut for it:

```powershell
# a shortcut to tools\run.ps1 in the Start menu (the working folder must be the package folder)
$root = "C:\path\to\quartz"
$lnk  = Join-Path ([Environment]::GetFolderPath("Programs")) "Quartz.lnk"
$sh   = New-Object -ComObject WScript.Shell
$s    = $sh.CreateShortcut($lnk)
$s.TargetPath       = "powershell.exe"
$s.Arguments        = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$root\tools\run.ps1`""
$s.WorkingDirectory = $root
$s.IconLocation     = "$root\shell\assets\quartz.ico"
$s.Save()
# the shortcut carries the identity, so the taskbar button and the jump list belong together
```

(For a built executable, `colibri build` and point `TargetPath` at the `.exe` instead, with the package folder as
`WorkingDirectory`.) Then pin that shortcut. The icons are in `shell/assets/` (`quartz-16/32/48/256.png`, `quartz.ico`).

**How a jump-list click restarts Quartz.** The entries start `current_exe()` with the arguments this process was started
with, up to and including `--`, then the entry's own arguments, in the folder Quartz runs in. Under `colibri run .` the
executable is the project's *runner* (in the Colibri cache folder), so an entry runs `<runner> run . -- --open=...` in the
package folder (the log prints it at start: `launch: {"exe": ..., "prefix": [...]}`). That works as long as the runner
is still in the cache (it is rebuilt when the Rust side or the engine changes) and shows a console window; a built
executable (`colibri build`) takes the program's arguments directly and does not. The entries' icon is
`shell/assets/quartz.ico` found from the working folder, else the executable's own. A built `.exe` has no embedded icon yet
(it would need a resource script); the window and the tray get theirs at run time.

## Live preview and editing helpers

- **Drag handles** (Settings > Editor, on by default; palette: *Toggle drag handles*): hover a block and a grip appears in
  the margin, left of the fold arrow. Drag it to move the block (a line shows where it lands, the editor scrolls near its
  edges, `Esc` cancels); for list items the drop level follows the pointer, and ordered lists are renumbered. Click the grip
  for Delete, Duplicate, Move up/down and Turn into (paragraph, heading 1-3, bullet, numbered, task, quote, code). A move is
  one undo step. Front matter is not a block; a folded heading moves alone.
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
- **Right panel**: under the outline, *Linked mentions* (also below the note text if you turn on "Backlinks below the note") (the notes that link here, with the line of each link and
  the link highlighted; click opens the note at that line) and *Outgoing links*, with counts.
- **Back and forward**: `Alt+Left` / `Alt+Right`, the mouse's back and forward buttons and the arrows in the title
  bar walk through the notes visited (and the cursor in them). Notes that are gone are skipped; renamed ones follow.
- **Renaming and moving** (Settings > Files and links > *Update links when renaming*, on by default) rewrites the
  links to the note, or to the notes in the folder: alias, `#heading` and the `!` of an embed stay; a short
  `[[Name]]` stays short while the name is unique (else the shortest unambiguous path is written), a path stays a
  path, markdown links get the new relative path (URL-encoded); the relative links of a moved note are fixed too.
  Unsaved notes are saved first, the rewritten files are written atomically, and open notes reload.

- **Hover preview** (`ui/js/hover.js`): after about 400 ms on a `[[wikilink]]` or a markdown link to a note (live
  preview or source mode, the backlinks pane, search results), at once with Ctrl held, a popover shows the note as
  read-only CodeMirror with the editor's own rendering, at most 420x320 and scrollable, opened at the `#Heading`
  (or showing only the paragraph of a `^id`). It stays while the pointer is on it or the link (with a short
  grace), closes on Esc, a click elsewhere or scrolling; links inside it preview one level deeper; the title opens
  the note. A link to a missing note says "Note doesn't exist yet. Ctrl+click to create." It uses `note.read` and
  `links.resolve`.
- **Block references**: a `^id` (letters, digits, `-`) at the end of a paragraph, list item or quote line names that
  block; the index keeps them per note. `[[Note#^id]]` links to it (Ctrl+click opens the note at the block, hover
  shows the paragraph, rename keeps `#^id`). `[[Note#^` lists the paragraphs (first ~80 characters); accepting one
  without an id appends a generated ` ^abc123` to it (in the open note by an edit, in another through
  `links.ensure_block`, an own write with an mtime check) and inserts the link. Protocol: `links.blocks`
  (`{target, from}` or `{text}`), `links.ensure_block` (`{path, start, id?}`).
- **Unlinked mentions** (`health.colibri`, `links.unlinked {path}`): notes that contain the name or a front matter
  `aliases:` entry of the open note as a whole word (case-insensitive) outside links, code and headings, answered
  from the search store. *Link* (`links.link_mention {path, source, line, n, text, mtime}`) turns it into `[[Name]]`
  or `[[Name|text as written]]`; a note that changed meanwhile (mtime) is left alone and the list reloads.
- **Vault health** (`vault.health {}`, command *Vault health* and the heartbeat button in the ribbon): broken links
  (with line; *Create note*), orphan notes (Daily notes can be left out), unused attachments (*Move to trash*),
  empty notes and duplicate note names. 5,000 notes take about 0.1 s each for `links.unlinked` and `vault.health`
  (`colibri test health_test.colibri --filter thousand --nocapture`).

## Search, tags and the palette

- **Search** (`Ctrl+Shift+F`, or the search button in the title bar) shows the search pane in the left panel. The
  index lives in memory in `search.colibri` and is fed by the same reads as the link index (built in the
  background when the vault opens; saves, new notes, renames, moves, trashing and outside changes keep it current).
  Query syntax: `word another` (every word must be in the note's text or name, without regard to case or accents),
  `"exact phrase"`, `-exclude`, `path:Projects`, `file:name`, `tag:#project` (also `-path:`, `-file:`, `-tag:`).
  `Aa` matches the case, `ab` whole words. Notes whose name matches come first, then the ones with most matches;
  each shows up to 5 matching lines (`N more` for the rest), at most 200 notes. A click opens the note at the line
  and lights up the match; `Enter` in the box opens the first result, the arrow keys walk the results, `Esc` goes
  back to the note. 5,000 notes are indexed in about 1 s of background work; a query takes 5 to 100 ms
  (`colibri test . --filter "five thousand" --nocapture` prints the timings).
- **Tags**: `#tag` and `#parent/child` in a note (letters, digits, `_`, `-`, `/`, at least one non-digit; not in
  code, links or headings; `#123` is not a tag) and `tags: [a, b]` or a `tags:` list in the front matter. A nested
  tag counts for its parents. They are pills in live preview (a click searches `tag:#x`), `#` offers the tags of the
  vault with their counts, and the *Tags* section of the search pane is the tag tree (a click searches).
- **Command palette** (`Ctrl+P`): every action is registered in `ui/js/commands.js` (id, name, hotkey, `run`);
  the palette, Settings > Hotkeys and the keyboard handler all read that registry. Fuzzy match on the name, the
  commands used last first, `Enter` runs, `Esc` or a click outside closes.

## Colibri in notes

Code blocks marked `colibri` get a **Run** button (and Copy) at the top right. Press `Ctrl+Enter` with the cursor in a
block to run it: the output (stdout and stderr as it arrives, the time, red errors with the line in the block) appears
under the block. It is not saved in the note; the x clears it (as does editing the fence line). **Stop** ends a running block at once. With text selected, `Ctrl+Enter` runs just the selection, in the
console. Try `sample-vault/Colibri.md`.

The **Console** tab of the right panel (`Open Colibri console` in the palette) is a REPL: `let x = 41`, then `x + 1`
prints `= 42 : int`; definitions stay until you press Reset or close the vault. Up and Down recall earlier entries,
`Enter` runs, `Esc` stops, `Ctrl+L` clears. Commands: Run code block, Run selection, Open Colibri console, Clear console.

Every run gets a fresh Colibri `Vm` on a thread of its own (the console keeps one for its session):

- Sandbox: the std modules that are pure computation (`math`, `json`, `regex`, `str`, `collections`, ...) and a
  `vault` module (and `event` and `app`, see Vault scripts). No file system, processes, environment, or network (the only capability granted is the clock: `time.unix()`, `datetime.now()`).
- `vault` (write `import vault` first): `vault.read(path) -> Result[str]`, `vault.write(path, text) -> Result[()]`
  (atomic; creates folders), `vault.list(folder) -> Result[List[str]]` (the `.md` notes below a folder, recursively, as paths relative to the
  vault, sorted; dot folders hidden; `vault.list("") or []` is the usual form), `vault.exists(path) -> bool`, `vault.root() -> str` (the
  vault's folder, with `/` separators) and `vault.now() -> int` (unix seconds, the same as `time.unix()`).
  Paths are relative to the vault; `..`, absolute paths, drive letters and links that leave the vault are refused.
- Limits: a wall-clock timeout (Settings > Colibri, 1 to 60 s, default 5), 256 MB of memory, 1 MB of output, at most 4
  blocks at once. A block that runs too long, uses too much, or panics ends with an error, never a crash of the app.
- Settings > Colibri also has "Allow vault writes" (default on); when off `vault.write` fails.
- A block is a complete program: top-level statements run, and `fn main()` is called if there is one.

The shell's Colibri crates (`colibri-runtime`, `colibri-std`, `colibri-lsp`) are named by version in `shell/Cargo.toml`; `colibri`
patches them to the engine checkout in `.engine/colibri` (what `tools/setup.*` makes; `COLIBRI_SOURCE` points at it, `tools/run.*` sets
it). `colibri-std` is built without its `http` feature, so there is no TLS stack in the app.

## Vault scripts

A vault can have scripts: Colibri programs in `<vault>/.colibri/scripts/*.colibri` that Quartz runs for you, from the
command palette, a hotkey, a hook (something you did in the app) or a timer. They run in the same sandbox as the blocks
in notes (a fresh `Vm` per run, the same limits and timeout, `vault` and nothing else of your computer).
Open the **Scripts** pane with the `>_` button of the title bar (or "Show scripts" in the palette): it lists the scripts
with a badge for each trigger, a switch (off: only Run now works; kept in `<vault>/.colibri/scripts.json`), Run now
(the triangle), when the script last ran and how it went, and the **Output** log (the last 500 runs, with what they printed
and their errors; Clear empties it). **New script** asks for a name, writes a template and opens it in a tab; **Open scripts
folder** shows the folder in the file manager. The files are hidden like every dot folder, but they open in the editor
(from the pane, with the highlighting and completion of Colibri) and are read again when they change, whether you save
them in Quartz or in another editor.

A script starts with a header of `//` comment lines:

```colibri
// @name Word count
// @description Shows the number of words of the open note in the status bar.
// @palette
// @hotkey Ctrl+Alt+W
// @on note.saved
// @on note.opened
// @every 10m
```

| directive | meaning |
|---|---|
| `@name` | the name shown (default: the file name) |
| `@description` | one line, shown as a tooltip and in the palette |
| `@palette` | a command "Script: <name>" in the palette |
| `@hotkey` | a key such as `Ctrl+Alt+W` or `F9`; needs `Ctrl` or `Alt` (or is an F-key). A key that a command of the app, the editor or another script already has is not bound, and the pane says so |
| `@on <hook>` | `app.start` (once the vault is on screen), `note.opened`, `note.saved`, `note.created`, `note.renamed`, `note.deleted` |
| `@every <n>s\|m\|h` | a timer; at least 10 s (a smaller one is raised to 10 s and the pane notes it) |

A script is a program like a block: top-level statements run, then `fn main()` is called. Besides `vault` it can `import`:

- `event`: `event.name() -> str` (what started the run: a hook name, `timer`, `palette`, `hotkey` or `manual`),
  `event.path() -> str?` (the note the event is about: the saved, opened, created, renamed or deleted note, or the note on
  screen for a manual, palette or hotkey run) and `event.old_path() -> str?` (the old path for `note.renamed`).
- `app`: `app.notify(text)` (a message in the corner of the window), `app.status(text)` (text in the status bar, until
  the script sets another; empty clears it) and `app.open(path)` (opens a note of the vault). At most 50 calls per run.
- `vault.today() -> str`: today's date as `YYYY-MM-DD`, where you are (`datetime.now_local()` is the same moment with the system's time zone).

Blocks in notes and the console know `event` and `app` too (`event.name()` is `block` or `console`).

Guard rails, so that a script cannot run away with the app:

- Hooks fire for what **you** do in the app (save, create, rename or move, delete, open), never for what scripts write
  (a script that saves a note does not trigger `note.saved`) and not for changes made by other programs. Renaming or deleting a folder fires
  the hook for each note in it, up to 50.
- A script runs once at a time. A hook that arrives while it runs waits (only the latest waits); a timer that comes
  due is skipped and logged as skipped; Run now says it is already running.
- For one script, hook and note there is at most one run every 2 seconds; the events in between are merged into one run
  that follows.
- Every run has the timeout of Settings > Colibri, and `vault.write` follows "Allow vault writes". A script can't write into dot folders
  (so it can't change scripts).

Two examples are in `sample-vault/.colibri/scripts/`: `word-count.colibri` (on `note.opened` and `note.saved`: counts the words of the
note and shows progress toward a 500-word goal, "N / 500 words", in the status bar) and `daily-note.colibri` (in the palette: makes `Daily/<today>.md` when it is missing
and opens it). Their sources are the best documentation. A short version of the first one (it counts runs of text between spaces, the real one between any white space):

```colibri
// @name Word count goal
// @on note.opened
// @on note.saved

import app
import event
import vault

fn main() -> Result[()] {
    let note = event.path() or {
        return ok(())
    }
    let text = vault.read(note)?
    app.status("{text.split(" ").len()} / 500 words")
    return ok(())
}
```

**Completion.** Inside `colibri` blocks and in script files, the editor asks the Colibri language server (running inside the app)
what fits at the cursor: `vault.` offers `read`, `write`, ..., `event.` and `app.` their functions, and so do the
standard modules, your own functions and variables. It opens as you type a word or a `.`, and with `Ctrl+Space`. Compile errors
are underlined in red (a moment after you stop typing). The protocol's `code.complete {source, offset}` and
`code.diagnose {source}` are documented at the top of `protocol.colibri`.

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
  panel sizes), `scripts.json` (which scripts are switched off) and `scripts/` (your scripts). Add it to the vault's
  ignore list if the vault is under version control (or just `workspace.json`, to keep the scripts).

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
editing, links and back/forward, search, tags and the command palette, Colibri blocks and the console, vault scripts (the word count follows a save, the daily note is made and opened, `code.complete` offers `read` after `vault.`), file operations, an outside change through the self-test-only `selftest.touch`), and prints
`QUARTZ OK` and exits 0. The copy is deleted at the end; the original is never touched. Anything else
prints `QUARTZ FAILED: reason` and exits 1 (also when the page does not report within 30 s):

```powershell
tools\run.ps1 --selftest
```

Headless on Linux: `xvfb-run -a tools/run.sh --selftest`.

## Tests

```
tools/instance-check.sh           # single instance: a second launch with --open reaches the running one (Linux/macOS; xvfb is started when there is no display)
colibri test .                    # paths, tree, settings, file operations, own-write logic, the watcher, the link index, search and tags, the code runner and its protocol, vault scripts (headers, hooks, guards, timers on the test clock) and completions, block references, unlinked mentions and the health report
colibri bindings --check          # shell.cbi is up to date
node tools/ui-smoke.mjs           # the page against the mock backend in headless Chromium (needs `playwright`); blocks, the console, settings and vault scripts too; screenshots in /tmp/quartz-shots-m7b
```

The page's CodeMirror bundle (`ui/vendor/`) is built from `tools/ui-vendor/`: `cd tools/ui-vendor && npm install && npm run build`.

After changing the Rust API, run `colibri bindings` and commit `shell.cbi` and `colibri.rust.lock`.
