// The Windows-integration part of the mock backend: the theme and accent the system reports, the tray and
// hotkey state, and the capture window's requests (capture.html talks to its own copy of the mock, so the
// "capture note" lives in `window.__mock.captures`). Test hooks, all on window.__mock:
//
//   look      what app.system_look answers: { dark: true|false|null, accent: {dark, light, on_dark, on_light}|null }
//   captures  every capture.save the page made: { text, line }
//   hidden    how often the capture window was asked to hide
//   launch(d) delivers an `app.launch` event like a second launch would
//
// Query: ?novault (the capture page finds no vault open), ?autotext=... (the self-test typing), ?notray, ?hotkeyerror.

const TAKEN_HOTKEY = "Ctrl+Alt+K";

/** The mock's own check of a hotkey, as hotkey.colibri does it (the real rules are tested there). */
function normalizeHotkey(spec) {
  const parts = spec.split("+").map((p) => p.trim());
  const mods = { ctrl: false, alt: false, shift: false, win: false };
  let key = "";
  for (const p of parts) {
    const low = p.toLowerCase();
    if (low === "ctrl" || low === "control") mods.ctrl = true;
    else if (low === "alt") mods.alt = true;
    else if (low === "shift") mods.shift = true;
    else if (low === "win") mods.win = true;
    else if (key || !p) throw new Error("`" + spec + "` is not a hotkey");
    else key = p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1);
  }
  if (!key) throw new Error("the hotkey has no key, only modifiers");
  if (!(mods.ctrl || mods.alt || mods.win)) throw new Error("the hotkey needs Ctrl, Alt or Win (Shift alone would take over typing)");
  return [mods.ctrl && "Ctrl", mods.alt && "Alt", mods.shift && "Shift", mods.win && "Win", key].filter(Boolean).join("+");
}

const pad = (n) => String(n).padStart(2, "0");

/** capture.colibri's formats, for the mock. */
export function captureLine(text, format, now = new Date()) {
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (!clean) throw new Error("there is nothing to capture");
  if (format === "plain") return clean;
  const lines = clean.split("\n").filter((l) => l.trim() !== "");
  let out = "- " + lines[0].trimEnd() + lines.slice(1).map((l) => "\n  " + l.trim()).join("");
  if (format === "timestamped") out += ` (${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())})`;
  return out;
}

export function createMockNative({ params, settings, deliver, mock }) {
  mock.look = { dark: null, accent: { dark: "#4CC2FF", light: "#0067C0", on_dark: "#0B1F1C", on_light: "#FFFFFF" } };
  mock.captures = [];
  mock.hidden = 0;
  mock.titleDark = null;
  mock.launch = (data) => setTimeout(() => deliver(JSON.stringify({ event: "app.launch", data })), 0);
  let novault = params.has("novault");
  const tray = !params.has("notray");
  const hotkeyError = params.has("hotkeyerror") ? "`Ctrl+Alt+Space` could not be registered, another program probably uses it" : "";

  const state = () => ({
    vault: novault ? null : "Notes",
    target: settings.capture_target,
    format: settings.capture_format,
    hotkey: settings.capture_hotkey,
    theme: settings.theme,
    use_windows_accent: settings.use_windows_accent,
    last: novault ? { name: "Notes", path: "/home/user/Notes" } : null,
    selftest: params.get("autotext"),
  });

  return {
    native: () => ({ platform: "windows", tray, tray_error: tray ? "" : "the system has no notification area for the tray icon", hotkey_error: hotkeyError }),
    validate(key, value) {
      if (key === "theme" && !["dark", "light", "system"].includes(value)) throw new Error("Invalid theme");
      if (key === "capture_format" && !["plain", "list", "timestamped"].includes(value)) throw new Error("Invalid capture format");
      if (key === "capture_hotkey") {
        const canon = value.trim() === "" ? "" : normalizeHotkey(value);
        if (canon === TAKEN_HOTKEY) throw new Error("`" + canon + "` could not be registered, another program probably uses it");
        return canon;
      }
      if (key === "capture_target") {
        const t = value.trim().replace(/\\/g, "/");
        if (!t || t.startsWith("/") || t.split("/").some((p) => p === ".." || p.startsWith(".") || p === "")) throw new Error("the capture note `" + value + "` is not a valid path");
        return /\.md$/i.test(t) ? t : t + ".md";
      }
      return value;
    },
    handlers: {
      "app.system_look"() { return { ...mock.look }; },
      "app.theme"({ dark }) { if (typeof dark !== "boolean") throw new Error("parameter `dark` must be true or false"); mock.titleDark = dark; return null; },
      "app.hide"() { if (!tray) throw new Error("there is no tray icon to bring the window back from"); return null; },
      "capture.open"() { return null; },
      "capture.state"() { return state(); },
      "capture.save"({ text }) {
        if (novault) throw new Error("no vault is open");
        const line = captureLine(String(text), settings.capture_format);
        mock.captures.push({ text, line });
        return { path: settings.capture_target, created: mock.captures.length === 1 };
      },
      "capture.hide"() { mock.hidden++; return null; },
      "capture.open_last"() { setTimeout(() => { novault = false; }, 400); return null; },
      "selftest.capture"() { return null; },
      "selftest.capture_status"() { return { saved: mock.captures.length, visible: false }; },
    },
  };
}
