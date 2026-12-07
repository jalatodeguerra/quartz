// Static chrome of the app shell: title-bar buttons and the ribbon.
import { state, on } from "./state.js";
import { el } from "./dom.js";
import { icon } from "./icons.js";
import { toggleLeft, toggleRight, registerToggles } from "./panels.js";
import { setPane } from "./tree.js";
import { focusSearch } from "./search.js";
import { openSettings } from "./settings.js";
import { openHealth } from "./health.js";
import { openGraphTab } from "./graph-view.js";
import { goBack, goForward, canBack, canForward } from "./history.js";

export function initShell() {
  const leftBtn = el("button.ic.ic-30", { id: "toggle-left", html: icon("panel-left") });
  leftBtn.addEventListener("click", () => toggleLeft());
  const filesBtn = el("button.ic.ic-30.gap", { id: "pane-files-btn", "aria-label": "Files", title: "Files", html: icon("files"), onclick: () => setPane("files") });
  const searchBtn = el("button.ic.ic-30", { id: "pane-search-btn", "aria-label": "Search all notes", title: "Search (Ctrl+Shift+F)", html: icon("search"), onclick: () => focusSearch() });
  const scriptsBtn = el("button.ic.ic-30", { id: "pane-scripts-btn", "aria-label": "Scripts", title: "Scripts", html: icon("script"), onclick: () => (state.leftOpen && state.pane === "scripts" ? toggleLeft(false) : setPane("scripts")) });
  document.getElementById("title-left").replaceChildren(leftBtn, filesBtn, searchBtn, scriptsBtn);

  const backBtn = el("button.ic.nav-btn", { id: "nav-back", "aria-label": "Back, Alt+Left", title: "Back (Alt+←)", html: icon("back", 15, "", 2), onclick: () => goBack() });
  const fwdBtn = el("button.ic.nav-btn", { id: "nav-forward", "aria-label": "Forward, Alt+Right", title: "Forward (Alt+→)", html: icon("forward", 15, "", 2), onclick: () => goForward() });
  document.getElementById("title-nav").replaceChildren(backBtn, fwdBtn);
  const navState = () => { backBtn.disabled = !canBack(); fwdBtn.disabled = !canForward(); };
  for (const topic of ["history", "tree", "vault"]) on(topic, navState);
  navState();

  const rightBtn = el("button.ic.ic-30", { id: "toggle-right", html: icon("panel-right"), onclick: () => toggleRight() });
  document.querySelector(".title-right").replaceChildren(rightBtn);
  registerToggles(leftBtn, rightBtn);

  const paneButtons = () => {
    filesBtn.setAttribute("aria-pressed", String(state.leftOpen && state.pane === "files"));
    searchBtn.setAttribute("aria-pressed", String(state.leftOpen && state.pane === "search"));
    scriptsBtn.setAttribute("aria-pressed", String(state.leftOpen && state.pane === "scripts"));
  };
  on("layout", paneButtons);
  paneButtons();

  document.getElementById("ribbon").replaceChildren(
    el("button.ic.ic-36", { id: "open-graph", "aria-label": "Open graph view", title: "Open graph view", onclick: () => openGraphTab(), html: icon("graph", 18) }),
    el("button.ic.ic-36", { id: "open-health", "aria-label": "Vault health", title: "Vault health", onclick: () => openHealth(), html: icon("health", 18) }),
    el("div.spacer"),
    el("button.ic.ic-36", { id: "open-settings", "aria-label": "Settings", title: "Settings (Ctrl+,)", onclick: () => openSettings(), html: icon("settings", 19) }),
  );
}
