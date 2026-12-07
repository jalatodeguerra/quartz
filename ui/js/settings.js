// Settings modal and live application of settings.
import { state, emit } from "./state.js";
import { request } from "./backend.js";
import { el, toast } from "./dom.js";
import { icon } from "./icons.js";
import { openModal, closeModal } from "./modal.js";
import { hotkeyCommands } from "./commands.js";
import { applyTheme } from "./theme.js";
import { comboFromEvent } from "./hotkey.js";

/** Applies state.settings to the page (theme and accent, font size). Editor-specific ones are handled in editor.js. */
export function applySettings() {
  applyTheme();
  document.documentElement.style.setProperty("--editor-fs", state.settings.font_size + "px");
}

/** settings.set, then apply the full settings the backend returns. Resolves to whether it was saved. */
export async function setSetting(key, value) {
  let saved = true;
  try {
    state.settings = await request("settings.set", { key, value });
  } catch (e) {
    saved = false;
    toast("Could not save setting: " + e.message);
  }
  applySettings();
  emit("settings");
  return saved;
}

const seg = (key, label, desc, options) => ({ type: "seg", key, label, desc, options });
const toggle = (key, label, desc) => ({ type: "toggle", key, label, desc });
const text = (key, label, desc, placeholder) => ({ type: "text", key, label, desc, placeholder });
const hotkey = (key, label, desc) => ({ type: "hotkey", key, label, desc });
const number = (key, label, desc, min, max, unit) => ({ type: "number", key, label, desc, min, max, unit });

const SECTIONS = {
  Appearance: () => [
    seg("theme", "Theme", "System follows the light or dark mode of your computer, and changes with it.", [["dark", "Dark"], ["light", "Light"], ["system", "System"]]),
    toggle("use_windows_accent", "Use Windows accent colour", "Colour buttons, selections and links with the accent colour chosen in Windows (adjusted to stay readable). Windows only."),
    seg("font_size", "Font size", "Text size in the editor.", [[14, "14"], [16, "16"], [18, "18"], [20, "20"]]),
  ],
  Editor: () => [
    toggle("readable_line_length", "Readable line length", "Keep lines to about 70 characters wide."),
    toggle("show_line_numbers", "Show line numbers", "Show numbers in the gutter."),
    toggle("live_preview", "Live preview", "Hide markdown symbols until the cursor is on them. Off shows the plain text with coloured syntax."),
    toggle("drag_handles", "Drag handles", "Show a grip in the margin of the block under the mouse: drag it to move the block, click it for a menu."),
  ],
  "Files and links": () => [
    toggle("open_last_vault", "Open last vault on start", "Skip the welcome screen and reopen the vault you used last."),
    toggle("backlinks_below_note", "Backlinks below the note", "Also show linked and unlinked mentions below the text of a note (the right panel always has them)."),
    toggle("update_links_on_rename", "Update links when renaming", "When you rename or move a note, rewrite the links to it in your other notes so they keep working."),
  ],
  "Capture and tray": () => [
    hotkey("capture_hotkey", "Quick capture hotkey", "Works from any program: a small window opens, you type, Enter adds it to the capture note."),
    text("capture_target", "Capture note", "The note the captures are added to, in the vault's folders. It is made when it is missing.", "Inbox.md"),
    seg("capture_format", "Capture format", "How a capture is written: as it is typed, as a list item, or as a list item with the date and time.", [["plain", "Plain line"], ["list", "List item"], ["timestamped", "With time"]]),
    toggle("close_to_tray", "Close to tray", "Closing the window keeps Quartz running in the notification area; the tray icon (or the hotkey) brings it back. " + (state.native && !state.native.tray ? "Not available here: " + (state.native.tray_error || "no tray icon") : "")),
  ],
  Colibri: () => [
    number("code_timeout", "Run timeout", "A code block, a selection or a console entry is stopped after this many seconds.", 1, 60, "seconds"),
    toggle("code_allow_write", "Allow code to write notes", "Let `vault.write` in code blocks and the console create and change notes in this vault. Reading is always allowed; code never reaches files outside the vault."),
  ],
  Hotkeys: () => hotkeyCommands().map((c) => ({ type: "key", id: c.id, label: c.name, desc: c.desc, keys: c.keys })),
  About: () => [
    { type: "value", label: "Version", desc: "Quartz", value: state.version || "unknown" },
    { type: "value", label: "Built with", desc: "The backend is written in Colibri; the interface runs in a WebView.", value: "Colibri" },
    { type: "value", label: "Your data", desc: "Plain .md files in your vault folder. Nothing leaves your computer.", value: "Local only" },
  ],
};

let lastSection = "Appearance";

/** The hotkey recorder: press the new keys; Esc cancels. */
function hotkeyControl(r, render) {
  const shown = el("kbd.hk", { "data-setting": r.key }, state.settings[r.key] || "Off");
  const status = el("span.hk-status", { role: "status" }, state.native && state.native.hotkey_error ? state.native.hotkey_error : "");
  const change = el("button.btn", { type: "button", "aria-label": "Change " + r.label }, "Change");
  const clear = el("button.btn", { type: "button", "aria-label": "Turn off " + r.label }, "Off");
  let stop = null;
  const finish = () => { if (stop) { stop(); stop = null; } change.textContent = "Change"; shown.classList.remove("recording"); };
  change.addEventListener("click", () => {
    if (stop) { finish(); shown.textContent = state.settings[r.key] || "Off"; return; }
    change.textContent = "Cancel";
    shown.classList.add("recording");
    shown.textContent = "Press the keys…";
    const onKey = async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") { finish(); shown.textContent = state.settings[r.key] || "Off"; return; }
      const combo = comboFromEvent(e);
      if (combo === null) { shown.textContent = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Win"].filter(Boolean).join("+") + "+…"; return; }
      finish();
      if (combo === "") { toast("That key cannot be used in a hotkey"); shown.textContent = state.settings[r.key] || "Off"; return; }
      shown.textContent = combo;
      const saved = await setSetting(r.key, combo);
      if (saved && state.native) state.native.hotkey_error = "";
      render();
    };
    // On the window in the capture phase: before the dialog's own Esc and the page's hotkeys (Ctrl+P, Ctrl+, ...) see the keys.
    window.addEventListener("keydown", onKey, true);
    stop = () => window.removeEventListener("keydown", onKey, true);
  });
  clear.addEventListener("click", async () => { finish(); await setSetting(r.key, ""); if (state.native) state.native.hotkey_error = ""; render(); });
  return el("span.hkwrap", {}, status, shown, change, clear);
}

export function openSettings(section = lastSection) {
  openModal("settings", {}, (close) => {
    const title = el("h2");
    const body = el("div.settings-body");
    const nav = el("nav.settings-nav", { "aria-label": "Settings sections" }, el("span.section-title", {}, "Settings"));
    const tabButtons = {};

    function render() {
      title.textContent = lastSection;
      for (const [name, b] of Object.entries(tabButtons)) b.setAttribute("aria-current", name === lastSection ? "page" : "false");
      body.replaceChildren(...SECTIONS[lastSection]().map(row));
    }

    function row(r) {
      const text = el("div.t", {}, el("b", {}, r.label), el("span", {}, r.desc));
      let control;
      if (r.type === "seg") {
        control = el("div.seg", { role: "group", "aria-label": r.label },
          ...r.options.map(([value, label]) => el("button", {
            "aria-pressed": String(state.settings[r.key] === value),
            onclick: async () => { await setSetting(r.key, value); render(); },
          }, label)));
      } else if (r.type === "toggle") {
        control = el("button.switch", {
          role: "switch", "aria-label": r.label, "aria-checked": String(!!state.settings[r.key]),
          onclick: async () => { await setSetting(r.key, !state.settings[r.key]); render(); },
        });
      } else if (r.type === "number") {
        const input = el("input.num", {
          type: "number", min: r.min, max: r.max, step: 1, value: state.settings[r.key], "aria-label": r.label,
        });
        input.addEventListener("change", async () => {
          const n = Math.round(Number(input.value));
          if (!Number.isFinite(n) || n < r.min || n > r.max) { toast(`${r.label} must be between ${r.min} and ${r.max}`); input.value = state.settings[r.key]; return; }
          await setSetting(r.key, n);
          render();
        });
        control = el("span.numwrap", {}, input, el("span.unit", {}, r.unit));
      } else if (r.type === "text") {
        const input = el("input.txt", { type: "text", value: state.settings[r.key], placeholder: r.placeholder || "", "aria-label": r.label, spellcheck: "false" });
        input.addEventListener("change", async () => { await setSetting(r.key, input.value); render(); });
        control = input;
      } else if (r.type === "hotkey") {
        control = hotkeyControl(r, render);
      } else if (r.type === "key") {
        control = el("kbd", { "data-command": r.id }, r.keys);
      } else {
        control = el("span.value", {}, r.value);
      }
      return el("div.srow", {}, text, control);
    }

    for (const name of Object.keys(SECTIONS)) {
      tabButtons[name] = el("button.settings-tab", { onclick: () => { lastSection = name; render(); } }, name);
      nav.append(tabButtons[name]);
    }
    if (SECTIONS[section]) lastSection = section;
    render();
    return el("div.dialog.settings", { role: "dialog", "aria-label": "Settings" },
      nav,
      el("div.settings-main", {},
        el("div.settings-head", {}, title,
          el("button.ic.ic-30", { "aria-label": "Close settings", onclick: close, html: icon("close", 14, "", 1.6) })),
        body));
  });
}

export { closeModal as closeSettings };
