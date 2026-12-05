// Static chrome of the app shell: title-bar buttons and the ribbon.
import { state, on } from "./state.js";
import { el } from "./dom.js";
import { icon } from "./icons.js";
import { toggleLeft, toggleRight, registerToggles } from "./panels.js";
import { setPane } from "./tree.js";
import { openSettings } from "./settings.js";

export function initShell() {
  const leftBtn = el("button.ic.ic-30", { id: "toggle-left", html: icon("panel-left") });
  leftBtn.addEventListener("click", () => toggleLeft());
  const filesBtn = el("button.ic.ic-30.gap", { id: "pane-files-btn", "aria-label": "Files", title: "Files", html: icon("files"), onclick: () => setPane("files") });
  const searchBtn = el("button.ic.ic-30", { id: "pane-search-btn", "aria-label": "Search all notes", title: "Search (coming later)", html: icon("search"), onclick: () => setPane("search") });
  document.getElementById("title-left").replaceChildren(leftBtn, filesBtn, searchBtn);

  const rightBtn = el("button.ic.ic-30", { id: "toggle-right", html: icon("panel-right"), onclick: () => toggleRight() });
  document.querySelector(".title-right").replaceChildren(rightBtn);
  registerToggles(leftBtn, rightBtn);

  const paneButtons = () => {
    filesBtn.setAttribute("aria-pressed", String(state.leftOpen && state.pane === "files"));
    searchBtn.setAttribute("aria-pressed", String(state.leftOpen && state.pane === "search"));
  };
  on("layout", paneButtons);
  paneButtons();

  document.getElementById("ribbon").replaceChildren(
    el("div.spacer"),
    el("button.ic.ic-36", { id: "open-settings", "aria-label": "Settings", title: "Settings (Ctrl+,)", onclick: () => openSettings(), html: icon("settings", 19) }),
  );
}
