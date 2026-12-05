// The quick-capture window (capture.html). A small always-on-top window that the global hotkey, the tray menu
// and the jump list show; the text goes to the capture note through `capture.save`. It has its own channel to
// Colibri (the backend knows which page sent a request), so it only talks `capture.*`.
//
//   Enter      save (the window closes)       Shift+Enter  a new line
//   Esc        cancel (the text is dropped)   losing focus keeps the text as a draft: the window is only hidden
//                                             (the shell does that), and this page and its text stay as they were.
import * as backend from "./backend.js";
import { initTheme, applyTheme } from "./theme.js";

const $ = (id) => document.getElementById(id);
let info = null;
let busy = false;
let waiting = null;

function say(text, error = false) {
  const msg = $("cap-msg");
  msg.textContent = text;
  msg.classList.toggle("error", error);
}

function render() {
  const noVault = !info.vault;
  $("cap-where").textContent = noVault ? "" : `${info.vault} › ${info.target}`;
  $("cap-text").disabled = noVault;
  $("cap-novault").hidden = !noVault;
  const open = $("cap-open-last");
  open.hidden = !(noVault && info.last);
  if (info.last) open.textContent = `Open ${info.last.name}`;
  if (!noVault && $("cap-text").disabled === false && document.hasFocus()) $("cap-text").focus();
}

async function refresh() {
  info = await backend.request("capture.state", {});
  render();
  applyTheme();
  return info;
}

function focusText() {
  const t = $("cap-text");
  if (!t.disabled) {
    t.focus();
    t.setSelectionRange(t.value.length, t.value.length);
  }
}

async function save() {
  if (busy) return;
  const text = $("cap-text").value;
  if (!text.trim()) { say("Nothing to capture yet", true); return; }
  busy = true;
  say("");
  try {
    await backend.request("capture.save", { text, tz: -new Date().getTimezoneOffset() * 60 });
    $("cap-text").value = "";
    say("Saved");
  } catch (e) {
    say(e.message, true); // the text stays
  } finally {
    busy = false;
  }
}

async function cancel() {
  $("cap-text").value = "";
  say("");
  try { await backend.request("capture.hide", {}); } catch (e) { /* the window is going away */ }
}

async function openLast() {
  say("Opening " + info.last.name + "…");
  try {
    await backend.request("capture.open_last", {});
  } catch (e) { say(e.message, true); return; }
  // The main window opens the vault; look again until it is there.
  const until = Date.now() + 8000;
  clearInterval(waiting);
  waiting = setInterval(async () => {
    await refresh();
    if (info.vault || Date.now() > until) {
      clearInterval(waiting);
      say(info.vault ? "" : "The vault did not open", !info.vault);
      focusText();
    }
  }, 250);
}

async function boot() {
  await backend.init();
  await refresh();
  initTheme({ getSettings: () => ({ theme: info.theme, use_windows_accent: info.use_windows_accent }), tellBackend: false });

  $("cap-text").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); save(); }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); cancel(); }
  });
  $("cap-open-last").addEventListener("click", openLast);
  // Shown again (the hotkey): fresh state, the draft kept, the cursor at its end.
  backend.onEvent("capture.show", (data) => { info = data; render(); applyTheme(); say(""); focusText(); autoSave(); });
  window.addEventListener("focus", () => focusText());
  focusText();

  autoSave();
}

/** The self-test types by itself and saves through the same keys a person would press. */
function autoSave() {
  if (!info.selftest) return;
  const t = $("cap-text");
  t.value = info.selftest;
  t.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
}

boot().catch((e) => {
  document.body.replaceChildren(Object.assign(document.createElement("pre"), { textContent: "Quick capture could not start: " + e.message, style: "padding:12px;color:#F87171;white-space:pre-wrap" }));
});
