// Every command of the app (see commands.js). main.js calls registerBuiltinCommands once, with the two
// things only it knows how to do: leaving the vault and opening another one.
import { state, isVirtual } from "./state.js";
import { toast, copyText, revealEntry } from "./dom.js";
import { defineCommand } from "./commands.js";
import { toggleLeft, toggleRight, setRightTab } from "./panels.js";
import { closeTab, closeOthers } from "./tabs.js";
import { splitPane, closePane, moveTabToOther, focusOtherPane } from "./panes.js";
import { createNote, createBase, createCanvas, createFolder, renameEntry, moveEntry, trashEntry, defaultFolder } from "./fileops.js";
import { saveActive, shownPath, shownView, foldAll, unfoldAll, insertBlock, insertAtCursor } from "./editor.js";
import { moveBlock } from "./drag-handles.js";
import { runCursorBlock, runSelection, cursorInBlock, selectedSource } from "./code-blocks.js";
import { showConsole, clearConsole } from "./console.js";
import { goBack, goForward, canBack, canForward } from "./history.js";
import { openSettings, setSetting } from "./settings.js";
import { openHealth } from "./health.js";
import { openGraphTab } from "./graph-view.js";
import { activeCanvas } from "./canvas-view.js";
import { openSwitcher } from "./switcher.js";
import { openPalette } from "./palette.js";
import { focusSearch, showTags } from "./search.js";
import { modalName, closeModal } from "./modal.js";
import { request } from "./backend.js";
import { resolvedTheme } from "./theme.js";

const p2 = (n) => String(n).padStart(2, "0");

export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}

const TABLE = "| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |";
const CALLOUT = "> [!note] Title\n> ";

const hasNote = () => !!state.active && !isVirtual(state.active);
const inEditor = () => !!shownPath();

export function registerBuiltinCommands({ pickVault, leaveVault }) {
  const def = defineCommand;

  // Notes and files
  def({ id: "new-note", name: "New note", group: "Note", keys: "Ctrl+N", desc: "Create a note next to the current one.", run: () => createNote(defaultFolder()) });
  def({ id: "new-database", name: "New database", group: "Note", desc: "Create a database (a table over the front matter of notes) in the current folder.", run: () => createBase(defaultFolder()) });
  def({ id: "new-canvas", name: "New canvas", group: "Note", desc: "Create a canvas (an infinite whiteboard of cards and connections) in the current folder.", run: () => createCanvas(defaultFolder()) });
  def({ id: "new-folder", name: "New folder", group: "Note", desc: "Create a folder next to the current note.", run: () => createFolder(defaultFolder()) });
  def({ id: "rename", name: "Rename note", group: "Note", keys: "F2", desc: "Rename the current note.", when: hasNote, run: () => renameEntry(state.active) });
  def({ id: "move-note", name: "Move note to…", group: "Note", desc: "Move the current note to another folder.", when: hasNote, run: () => moveEntry(state.active) });
  def({ id: "delete-note", name: "Delete note", group: "Note", desc: "Move the current note to the vault's trash.", when: hasNote, run: () => trashEntry(state.active) });
  def({ id: "reveal", name: "Reveal in file explorer", group: "Note", desc: "Show the current note in the system's file manager.", when: hasNote, run: () => revealEntry(state.active) });
  def({ id: "copy-path", name: "Copy note path", group: "Note", desc: "Copy the vault-relative path of the current note.", when: hasNote, run: async () => { if (await copyText(state.active)) toast("Copied " + state.active, "info"); } });
  def({ id: "save", name: "Save note", group: "Note", keys: "Ctrl+S", desc: "Save now (notes also save as you type).", when: hasNote, run: () => saveActive() });
  def({ id: "close-tab", name: "Close tab", group: "Note", keys: "Ctrl+W", desc: "Close the current note.", when: hasNote, run: () => closeTab(state.active) });
  def({ id: "close-others", name: "Close other tabs", group: "Note", desc: "Close every tab but the current one.", when: () => hasNote() && state.tabs.length > 1, run: () => closeOthers(state.active) });
  // Split view
  def({ id: "split-right", name: "Split right", group: "View", keys: "Ctrl+\\", desc: "Open the current note in a second pane to the right (or, when already split, in the other pane, side by side).", run: () => splitPane("right") });
  def({ id: "split-down", name: "Split down", group: "View", desc: "Open the current note in a second pane below (or, when already split, in the other pane, stacked).", run: () => splitPane("down") });
  def({ id: "close-pane", name: "Close pane", group: "View", desc: "Close the focused pane and its tabs; the other pane takes all the room.", when: () => !!state.split, run: () => closePane() });
  def({ id: "move-tab-other-pane", name: "Move tab to other pane", group: "View", desc: "Move the current tab to the other pane (making a split first when there is none).", when: () => hasNote() && (!!state.split || state.tabs.length > 1), run: () => moveTabToOther(state.active) });
  def({ id: "focus-other-pane", name: "Focus other pane", group: "View", desc: "Move the focus to the other pane of the split view.", when: () => !!state.split, run: () => focusOtherPane() });

  // Going places
  def({ id: "switcher", name: "Open quick switcher", group: "Go", keys: "Ctrl+O", desc: "Open any note by name.", inModal: true, run: () => (modalName() === "switcher" ? closeModal() : openSwitcher()) });
  def({ id: "palette", name: "Open command palette", group: "Go", keys: "Ctrl+P", desc: "Run any command by name.", inModal: true, hidden: true, run: () => (modalName() === "palette" ? closeModal() : openPalette()) });
  def({ id: "search", name: "Search all notes", group: "Go", keys: "Ctrl+Shift+F", desc: "Full-text search in the left panel.", run: () => focusSearch() });
  def({ id: "tags", name: "Show tags", group: "Go", desc: "List the tags of the vault under the search box.", run: () => showTags() });
  def({ id: "back", name: "Back", group: "Go", keys: "Alt+Left", passive: true, desc: "Go to the previous note.", when: canBack, run: () => goBack() });
  def({ id: "forward", name: "Forward", group: "Go", keys: "Alt+Right", passive: true, desc: "Go to the next note.", when: canForward, run: () => goForward() });

  // The window
  def({ id: "left", name: "Toggle left panel", group: "View", keys: "Ctrl+Shift+L", desc: "Show or hide the file tree and search.", run: () => toggleLeft() });
  def({ id: "right", name: "Toggle right panel", group: "View", keys: "Ctrl+Shift+R", desc: "Show or hide outline and backlinks.", run: () => toggleRight() });
  def({ id: "toggle-preview", name: "Toggle live preview", group: "View", keys: "Ctrl+E", desc: "Switch between live preview and source mode.", run: () => setSetting("live_preview", state.settings.live_preview === false) });
  def({ id: "toggle-drag-handles", name: "Toggle drag handles", group: "View", desc: "Show or hide the grips in the margin that move blocks (paragraphs, headings, list items, ...) by dragging.", run: () => setSetting("drag_handles", state.settings.drag_handles === false) });
  def({ id: "toggle-backlinks-in-note", name: "Toggle backlinks below the note", group: "View", desc: "Show or hide the linked mentions below the text of a note.", run: () => setSetting("backlinks_below_note", state.settings.backlinks_below_note !== true) });
  def({ id: "toggle-theme", name: "Toggle theme", group: "View", desc: "Switch between the dark and the light theme.", run: () => setSetting("theme", resolvedTheme() === "light" ? "dark" : "light") });
  def({ id: "quick-capture", name: "Quick capture", group: "App", desc: "Open the small capture window: type a thought, Enter adds it to the capture note (the same window the global hotkey opens).", global: true, run: () => request("capture.open", {}).catch((e) => toast(e.message)) });
  def({ id: "hide-window", name: "Hide window to tray", group: "App", desc: "Hide Quartz in the notification area; the tray icon or the capture hotkey brings it back.", global: true, when: () => !!(state.native && state.native.tray), run: () => request("app.hide", {}).catch((e) => toast(e.message)) });
  def({ id: "settings", name: "Open settings", group: "App", keys: "Ctrl+,", desc: "Appearance, editor and files.", global: true, inModal: true, run: () => openSettings() });
  def({ id: "vault-health", name: "Vault health", group: "App", desc: "Broken links, orphan notes, unused attachments, empty notes and duplicate names.", run: () => openHealth() });
  // The canvas in the focused pane
  def({ id: "present-canvas", name: "Present canvas", group: "View", desc: "Show the groups of the canvas one after the other, full window (arrow keys, Space or a click go on, Esc leaves). The order is the groups' position, or set with Move earlier / later in the presentation in a group's menu.", when: () => !!activeCanvas(), run: () => activeCanvas()?.present() });
  def({ id: "export-canvas-png", name: "Export canvas as PNG", group: "Note", desc: "Save the canvas as a PNG picture (2x) with the current theme's background.", when: () => !!activeCanvas(), run: () => activeCanvas()?.exportAs("png", false) });
  def({ id: "export-canvas-svg", name: "Export canvas as SVG", group: "Note", desc: "Save the canvas as a vector SVG picture: cards as rectangles with their text, edges and drawings.", when: () => !!activeCanvas(), run: () => activeCanvas()?.exportAs("svg", false) });
  def({ id: "toggle-canvas-minimap", name: "Toggle canvas minimap", group: "View", desc: "Show or hide the minimap in the corner of the canvas (M).", when: () => !!activeCanvas(), run: () => { const c = activeCanvas(); if (c) c.setMinimap(!c.status().minimap); } });
  def({ id: "open-graph", name: "Open graph view", group: "Go", desc: "Show the notes of the vault and the links between them as a graph, in a tab.", run: () => openGraphTab() });
  def({ id: "open-local-graph", name: "Open local graph", group: "Go", desc: "Show the notes around the current note (1 to 3 links away) in the right panel.", run: () => setRightTab("graph") });
  def({ id: "open-vault", name: "Open vault…", group: "App", desc: "Open another folder as a vault.", run: () => pickVault() });
  def({ id: "close-vault", name: "Close vault", group: "App", desc: "Close this vault and go back to the start screen.", run: () => leaveVault() });

  // In the note
  def({ id: "fold-all", name: "Fold all headings", group: "Editor", desc: "Fold every heading of the note.", when: inEditor, run: () => foldAll() });
  def({ id: "unfold-all", name: "Unfold all", group: "Editor", desc: "Unfold everything in the note.", when: inEditor, run: () => unfoldAll() });
  def({ id: "move-block-up", name: "Move block up", group: "Editor", keys: "Alt+Shift+Up", passive: true, desc: "Move the paragraph, heading, list item or other block at the cursor above the one before it.", when: inEditor, run: () => moveBlock(shownView(), -1) });
  def({ id: "move-block-down", name: "Move block down", group: "Editor", keys: "Alt+Shift+Down", passive: true, desc: "Move the paragraph, heading, list item or other block at the cursor below the one after it.", when: inEditor, run: () => moveBlock(shownView(), 1) });
  def({ id: "insert-date", name: "Insert today's date", group: "Editor", desc: "Write today's date (YYYY-MM-DD) at the cursor.", when: inEditor, run: () => insertAtCursor(today()) });
  def({ id: "insert-table", name: "Insert table", group: "Editor", desc: "Insert a table with 3 columns.", when: inEditor, run: () => insertBlock(TABLE, 2, 10) });
  def({ id: "insert-callout", name: "Insert callout", group: "Editor", desc: "Insert a highlighted callout box.", when: inEditor, run: () => insertBlock(CALLOUT, 10, 15) });

  // Colibri code
  const selection = () => { const v = shownView(); return !!v && selectedSource(v.state).trim() !== ""; };
  def({ id: "run-code", name: "Run code block", group: "Code", keys: "Ctrl+Enter", passive: true, desc: "Run the colibri code block the cursor is in; output appears under it. With text selected, Ctrl+Enter runs the selection instead.", when: () => { const v = shownView(); return !!v && cursorInBlock(v.state); }, run: () => { const v = shownView(); if (v) runCursorBlock(v); } });
  def({ id: "run-selection", name: "Run selection", group: "Code", desc: "Run the selected text as Colibri code; the output goes to the console.", when: selection, run: () => { const v = shownView(); if (v) runSelection(v); } });
  def({ id: "open-console", name: "Open Colibri console", group: "Code", desc: "Show the console in the right panel: try the vault API, run one line at a time.", run: () => showConsole() });
  def({ id: "clear-console", name: "Clear console", group: "Code", desc: "Empty the console's log (what it defined stays; Reset forgets that too).", run: () => clearConsole() });

  // Only listed in Settings > Hotkeys: the key is handled by the editor or the dialog itself.
  def({ id: "find", name: "Find in note", group: "Editor", keys: "Ctrl+F", passive: true, hidden: true, desc: "Search inside the current note." });
  def({ id: "dismiss", name: "Close dialog", group: "App", keys: "Esc", passive: true, hidden: true, desc: "Close settings, the quick switcher or the palette." });
}
