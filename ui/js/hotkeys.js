// The hotkey table: one place for the handler wiring (main.js) and the read-only list in Settings.
// `match` is checked against the keydown event; Ctrl also matches Cmd so the page works on a Mac in dev.

export const HOTKEYS = [
  { id: "switcher", label: "Quick switcher", desc: "Open any note by name.", keys: "Ctrl+O", key: "o" },
  { id: "save", label: "Save note", desc: "Save now (notes also save as you type).", keys: "Ctrl+S", key: "s" },
  { id: "new-note", label: "New note", desc: "Create a note next to the current one.", keys: "Ctrl+N", key: "n" },
  { id: "close-tab", label: "Close tab", desc: "Close the current note.", keys: "Ctrl+W", key: "w" },
  { id: "left", label: "Toggle left panel", desc: "Show or hide the file tree.", keys: "Ctrl+Shift+L", key: "l", shift: true },
  { id: "right", label: "Toggle right panel", desc: "Show or hide outline and backlinks.", keys: "Ctrl+Shift+R", key: "r", shift: true },
  { id: "settings", label: "Open settings", desc: "Appearance, editor and files.", keys: "Ctrl+,", key: "," },
  { id: "back", label: "Back", desc: "Go to the previous note.", keys: "Alt+Left", key: null },
  { id: "forward", label: "Forward", desc: "Go to the next note.", keys: "Alt+Right", key: null },
  { id: "rename", label: "Rename", desc: "Rename the current note.", keys: "F2", key: null },
  { id: "find", label: "Find in note", desc: "Search inside the current note.", keys: "Ctrl+F", key: null },
  { id: "dismiss", label: "Close dialog", desc: "Close settings or the quick switcher.", keys: "Esc", key: null },
];

export function matchHotkey(e) {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const key = e.key.toLowerCase();
  return HOTKEYS.find((h) => h.key === key && !!h.shift === e.shiftKey) || null;
}
