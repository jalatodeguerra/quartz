// The look of the page: light, dark, or "system" (follow the operating system live), and the accent colour.
//
// "system": `prefers-color-scheme` says whether the system is dark (WebView2 follows Windows' app mode and
// tells the page when it changes). The backend may know better (Windows' registry value), so `app.system_look`
// is asked on start, when the window gets the focus and every few seconds, and its `dark` wins when it is not
// null. The same answer carries the Windows accent colour, already moved to a readable contrast for both
// themes; with the setting "Use Windows accent colour" it replaces --acc, --acc-soft and --on-acc.
//
// The native title bar follows too: the backend is told (`app.theme`) whenever the resolved theme changes.
import { state } from "./state.js";
import { request } from "./backend.js";

const query = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
let look = { dark: null, accent: null };
let source = () => state.settings;
let notify = true;
let told = null;

/** The theme the page shows now: "dark" or "light". */
export function resolvedTheme() {
  const theme = source().theme;
  if (theme === "light") return "light";
  if (theme === "system") return (look.dark !== null && look.dark !== undefined ? look.dark : !!(query && query.matches)) ? "dark" : "light";
  return "dark";
}

/** Puts the theme and the accent on the page. */
export function applyTheme() {
  const s = source();
  const theme = resolvedTheme();
  const root = document.documentElement;
  root.dataset.theme = theme;
  const accent = s.use_windows_accent && look.accent;
  if (accent) {
    const acc = theme === "dark" ? accent.dark : accent.light;
    root.style.setProperty("--acc", acc);
    root.style.setProperty("--acc-soft", acc + "26");
    root.style.setProperty("--on-acc", theme === "dark" ? accent.on_dark : accent.on_light);
  } else {
    for (const p of ["--acc", "--acc-soft", "--on-acc"]) root.style.removeProperty(p);
  }
  if (notify && told !== theme) {
    told = theme;
    request("app.theme", { dark: theme === "dark" }).catch(() => {});
  }
}

/** Asks the backend what the system looks like now and applies it. */
export async function refreshLook() {
  try {
    const next = await request("app.system_look", {});
    if (JSON.stringify(next) !== JSON.stringify(look)) {
      look = next;
      applyTheme();
    }
  } catch (e) { /* an older backend: prefers-color-scheme alone */ }
}

/**
 * Starts following the system. `getSettings` says where the settings are (the capture window has its own
 * copy); `tellBackend` is false there, since it has no title bar.
 */
export function initTheme({ getSettings, tellBackend = true } = {}) {
  if (getSettings) source = getSettings;
  notify = tellBackend;
  if (query) query.addEventListener("change", () => applyTheme());
  window.addEventListener("focus", refreshLook);
  // Windows has no event for the accent colour or the mode through the page: look now and then, only
  // while the settings ask to follow them.
  setInterval(() => {
    const s = source();
    if (!document.hidden && (s.theme === "system" || s.use_windows_accent)) refreshLook();
  }, 5000);
  applyTheme();
  return refreshLook();
}
