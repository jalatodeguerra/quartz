// Welcome screen: recent vaults and "Open folder as vault".
import { state, on } from "./state.js";
import { request } from "./backend.js";
import { el, toast } from "./dom.js";
import { icon } from "./icons.js";
import { openSettings } from "./settings.js";

let box;
let openVaultHook = async () => {};

/** `fn(path)` opens the vault at an absolute path (calls vault.open and enters the shell). */
export function setOpenVaultHandler(fn) {
  openVaultHook = fn;
}

export function initWelcome() {
  box = document.getElementById("welcome");
  document.getElementById("title-welcome").innerHTML = icon("logo", 18, "", 2) + "<span>Quartz</span>";
  on("recent", render);
  render();
}

async function pickFolder() {
  try {
    const { path } = await request("app.pick_folder", {});
    if (path) await openVaultHook(path);
  } catch (e) {
    toast(e.message);
  }
}

async function removeRecent(path) {
  try {
    const res = await request("recent.remove", { path });
    state.recent = res.recent;
    render();
  } catch (e) {
    toast(e.message);
  }
}


function render() {
  if (!box) return;
  const recent = state.recent.length
    ? state.recent.map((r) => el("div.recent-item" + (r.exists ? "" : ".missing"), { "data-path": r.path },
      el("button.recent-open", {
        disabled: !r.exists, title: r.exists ? "Open " + r.path : "This folder no longer exists",
        onclick: () => openVaultHook(r.path),
      },
        el("span.recent-name", {}, r.name),
        el("span.recent-path", {}, r.path),
        r.exists ? null : el("span.recent-note", {}, "Folder not found")),
      el("button.ic.recent-remove", { "aria-label": "Remove " + r.name + " from the list", title: "Remove from list", onclick: () => removeRecent(r.path), html: icon("close", 11, "", 1.8) })))
    : [el("div.recent-empty", {}, "No vaults yet. Open a folder to get started.")];

  box.replaceChildren(el("div.welcome-card", {},
    el("div.recent", {}, el("h2.section-title", {}, "Recent vaults"), ...recent),
    el("div.start", {},
      el("div.start-head", {},
        el("div.start-logo", { html: icon("logo", 36) }),
        el("h1", {}, "Quartz"),
        el("span", {}, state.version ? "Version " + state.version : "")),
      el("div.start-action", {},
        el("div.t", {}, el("b", {}, "Open folder as vault"), el("span", {}, "Use a folder of .md files you already have.")),
        el("button.btn.primary", { id: "open-folder", onclick: pickFolder }, "Open")),
      el("button.ic.start-settings", { onclick: () => openSettings() }, el("span", { style: "display:flex", html: icon("settings", 15) }), "Settings"))));
}
