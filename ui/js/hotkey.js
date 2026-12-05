// Turns a key press into the text of a global hotkey (`Ctrl+Alt+Space`), for the recorder in Settings.
// The names are the ones hotkey.colibri writes; it checks the result (the page never decides what is valid).

const NAMED = {
  Space: "Space", Enter: "Enter", Tab: "Tab", Backspace: "Backspace", Delete: "Delete", Insert: "Insert", Home: "Home", End: "End",
  PageUp: "PageUp", PageDown: "PageDown", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  Comma: "Comma", Period: "Period", Slash: "Slash", Backslash: "Backslash", Semicolon: "Semicolon", Quote: "Quote",
  Backquote: "Backquote", Minus: "Minus", Equal: "Equal", BracketLeft: "BracketLeft", BracketRight: "BracketRight",
};
const MODIFIER_CODES = /^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/;

/** The key's name from `KeyboardEvent.code` (layout independent, as the system registers it), or null. */
export function keyName(code) {
  let m;
  if ((m = /^Key([A-Z])$/.exec(code))) return m[1];
  if ((m = /^Digit(\d)$/.exec(code))) return m[1];
  if ((m = /^F(\d{1,2})$/.exec(code)) && +m[1] >= 1 && +m[1] <= 24) return "F" + m[1];
  return NAMED[code] || null;
}

/**
 * The hotkey a keydown stands for: "Ctrl+Alt+Space". null while only modifiers are down (the recorder waits for
 * the key), and "" for a key that cannot be part of a hotkey.
 */
export function comboFromEvent(e) {
  if (MODIFIER_CODES.test(e.code || "")) return null;
  const key = keyName(e.code || "");
  if (!key) return "";
  const parts = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Win");
  parts.push(key);
  return parts.join("+");
}
