// Quartz UI entry point: boot state from the backend, wire modules together.
import * as backend from "./backend.js";
import { state, emit, setTree, resetPanes } from "./state.js";
import { el, toast } from "./dom.js";
import { initPanels } from "./panels.js";
import { initShell } from "./shell.js";
import { initControls } from "./controls.js";
import { initTabs, setNewTabHandler } from "./tabs.js";
import { initPanes } from "./panes.js";
import { initTree, setLeaveVaultHandler } from "./tree.js";
import { initEditor, flushAll } from "./editor.js";
import { initFileOps } from "./fileops.js";
import { isMenuOpen, closeMenu } from "./menu.js";
import { initWelcome, setOpenVaultHandler } from "./welcome.js";
import { applySettings } from "./settings.js";
import { openSwitcher } from "./switcher.js";
import { isModalOpen, closeModal } from "./modal.js";
import { matchCommand } from "./commands.js";
import { registerBuiltinCommands } from "./builtin-commands.js";
import { initWorkspace, restore, setEnabled, flush } from "./workspace.js";
import { runSelftest } from "./selftest.js";
import { initHistory, goBack, goForward } from "./history.js";
import { loadScripts, startScripts } from "./scripts.js";
import { initHover } from "./hover.js";
import { initTheme } from "./theme.js";
import { openFile } from "./tabs.js";
import { createNote, defaultFolder } from "./fileops.js";

function showScreen(name) {
  const app = name === "app";
  document.getElementById("welcome").hidden = app;
  document.getElementById("title-welcome").hidden = app;
  document.getElementById("shell").hidden = !app;
  document.getElementById("title-app").hidden = !app;
}

async function enterVault(vault) {
  setEnabled(false);
  state.vault = { path: vault.path, name: vault.name };
  emit("vault");
  setTree(vault.tree);
  await loadScripts(); // before the tabs: a script may be open in one
  restore(vault.workspace);
  // Keep the welcome list in step with what the backend did (vault moved to the front of recent).
  state.recent = [{ path: vault.path, name: vault.name, opened_at: Date.now() / 1000, exists: true }, ...state.recent.filter((r) => r.path !== vault.path)].slice(0, 10);
  emit("recent");
  emit("panes");
  emit("tabs");
  emit("expanded");
  emit("layout");
  emit("focus");
  emit("active");
  showScreen("app");
  setEnabled(true);
  startScripts(); // the app.start scripts, now that the vault is on screen
}

async function openVault(path) {
  try {
    await enterVault(await backend.request("vault.open", { path }));
  } catch (e) {
    toast(e.message);
  }
}

async function leaveVault() {
  closeModal();
  closeMenu();
  await flushAll();
  await flush();
  setEnabled(false);
  try {
    await backend.request("vault.close", {});
  } catch (e) {
    toast(e.message);
  }
  state.vault = null;
  resetPanes();
  setTree([]);
  emit("vault");
  emit("panes");
  emit("tabs");
  emit("focus");
  emit("active");
  showScreen("welcome");
}

/** Every hotkey goes through the command registry (commands.js). */
function onKeydown(e) {
  const cmd = matchCommand(e);
  if (!cmd) return;
  if (!cmd.global && !state.vault) return;
  if (isModalOpen() && !cmd.inModal) return;
  if (cmd.id === "rename" && isMenuOpen()) return;
  if (isMenuOpen()) closeMenu();
  e.preventDefault();
  if (!cmd.when || cmd.when()) cmd.run({ via: "hotkey" });
}

/**
 * What a launch asked for, from a second `quartz --open=...` (or the jump list, or the tray menu): another vault is
 * opened after the unsaved notes are saved, then the note opens in a tab or a new note is made.
 */
async function handleLaunch(d) {
  try {
    if ((d.kind === "open" || d.kind === "vault") && d.vault && !d.same_vault) {
      if (state.vault) { await flushAll(); await flush(); }
      await openVault(d.vault);
    }
    if (d.kind === "open") {
      if (!state.vault) toast("Open a vault first: " + d.path);
      else await openFile(d.path);
    } else if (d.kind === "new_note") {
      if (!state.vault) toast("Open a vault first to make a note");
      else await createNote(defaultFolder());
    }
  } catch (e) {
    toast(e.message);
  }
}

async function pickVault() {
  try {
    const { path } = await backend.request("app.pick_folder", {});
    if (path) await openVault(path);
  } catch (e) {
    toast(e.message);
  }
}

/** Alt+Left / Alt+Right: back and forward (in the capture phase, before the editor moves the cursor by word). */
function onNavKey(e) {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
  if (!state.vault || isModalOpen()) return;
  e.preventDefault();
  e.stopPropagation();
  if (isMenuOpen()) closeMenu();
  (e.key === "ArrowLeft" ? goBack : goForward)();
}

async function boot() {
  await backend.init();
  const ready = await backend.request("app.ready", { tz: -new Date().getTimezoneOffset() * 60 });
  state.version = ready.version;
  state.settings = ready.settings;
  state.recent = ready.recent;
  state.native = ready.native || null;
  // A launch that comes while the vault is still opening waits until the app is up.
  const earlyLaunches = [];
  let launchesLive = false;
  backend.onEvent("app.launch", (d) => { if (launchesLive) handleLaunch(d); else earlyLaunches.push(d); });
  applySettings();
  initTheme();

  registerBuiltinCommands({ pickVault, leaveVault });
  initHistory(); // before the editor: it reads the cursor of the note being left
  initPanels();
  initControls();
  initShell();
  initPanes(); // the pane boxes, before the tab strips and the editors that go into them
  initTabs();
  initTree();
  initFileOps();
  initEditor(openSwitcher);
  initHover();
  initWelcome();
  initWorkspace();
  setNewTabHandler(openSwitcher);
  setOpenVaultHandler(openVault);
  setLeaveVaultHandler(leaveVault);
  document.addEventListener("keydown", onKeydown);
  document.addEventListener("keydown", onNavKey, true);
  // The mouse's back and forward buttons (the page itself has no history to go back in).
  for (const type of ["mousedown", "mouseup", "auxclick"]) {
    document.addEventListener(type, (e) => {
      if ((e.button !== 3 && e.button !== 4) || !state.vault) return;
      e.preventDefault();
      if (type === "mouseup") (e.button === 3 ? goBack : goForward)();
    });
  }

  if (ready.vault) await enterVault(ready.vault);
  else showScreen("welcome");
  emit("settings");

  for (const d of [...(ready.launch || []), ...earlyLaunches]) await handleLaunch(d);
  launchesLive = true;
  if (ready.native && ready.native.hotkey_error && state.settings.capture_hotkey) toast("Quick capture hotkey: " + ready.native.hotkey_error);

  if (ready.selftest) runSelftest(ready.selftest);
}

boot().catch((e) => {
  document.body.replaceChildren(el("pre", { style: "padding:24px;color:#F87171;white-space:pre-wrap" }, "Quartz could not start: " + e.message));
});
