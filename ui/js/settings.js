// Settings modal and live application of settings.
import { state, emit } from "./state.js";
import { request } from "./backend.js";
import { el, toast } from "./dom.js";
import { icon } from "./icons.js";
import { openModal, closeModal } from "./modal.js";
import { hotkeyCommands } from "./commands.js";

/** Applies state.settings to the page (theme, font size). Editor-specific ones are handled in editor.js. */
export function applySettings() {
  const s = state.settings;
  document.documentElement.dataset.theme = s.theme === "light" ? "light" : "dark";
  document.documentElement.style.setProperty("--editor-fs", s.font_size + "px");
}

/** settings.set, then apply the full settings the backend returns. */
export async function setSetting(key, value) {
  try {
    state.settings = await request("settings.set", { key, value });
  } catch (e) {
    toast("Could not save setting: " + e.message);
  }
  applySettings();
  emit("settings");
}

const seg = (key, label, desc, options) => ({ type: "seg", key, label, desc, options });
const toggle = (key, label, desc) => ({ type: "toggle", key, label, desc });
const number = (key, label, desc, min, max, unit) => ({ type: "number", key, label, desc, min, max, unit });

const SECTIONS = {
  Appearance: () => [
    seg("theme", "Theme", "Dark is the default.", [["dark", "Dark"], ["light", "Light"]]),
    seg("font_size", "Font size", "Text size in the editor.", [[14, "14"], [16, "16"], [18, "18"], [20, "20"]]),
  ],
  Editor: () => [
    toggle("readable_line_length", "Readable line length", "Keep lines to about 70 characters wide."),
    toggle("show_line_numbers", "Show line numbers", "Show numbers in the gutter."),
    toggle("live_preview", "Live preview", "Hide markdown symbols until the cursor is on them. Off shows the plain text with coloured syntax."),
  ],
  "Files and links": () => [
    toggle("open_last_vault", "Open last vault on start", "Skip the welcome screen and reopen the vault you used last."),
    toggle("update_links_on_rename", "Update links when renaming", "When you rename or move a note, rewrite the links to it in your other notes so they keep working."),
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
