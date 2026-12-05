// Tab bar and the open/close/activate operations (no duplicate tabs).
import { state, on, emit, fileTitle } from "./state.js";
import { el } from "./dom.js";
import { icon, fileIcon } from "./icons.js";

let bar;
let openSwitcherHook = () => {};

export function setNewTabHandler(fn) {
  openSwitcherHook = fn;
}

export function initTabs() {
  bar = document.getElementById("tabs");
  // Vertical wheel scrolls the strip sideways.
  bar.addEventListener("wheel", (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) bar.scrollLeft += e.deltaY;
  }, { passive: true });
  on("tabs", render);
  on("active", render);
  on("tree", () => { /* icons depend only on the extension; nothing to do */ });
  render();
}

/** Opens `path` in a tab: activates the existing tab if there is one. */
export function openFile(path) {
  const node = state.files.get(path);
  if (!node || node.kind !== "file") return false;
  if (!state.tabs.includes(path)) {
    state.tabs.push(path);
    emit("tabs");
  }
  activate(path);
  return true;
}

export function activate(path) {
  if (state.active === path) return;
  state.active = path;
  emit("active");
}

export function closeTab(path) {
  const i = state.tabs.indexOf(path);
  if (i < 0) return;
  state.tabs.splice(i, 1);
  if (state.active === path) {
    state.active = state.tabs[i] ?? state.tabs[i - 1] ?? null;
    emit("tabs");
    emit("active");
  } else {
    emit("tabs");
  }
}

function render() {
  if (!bar) return;
  bar.replaceChildren(
    ...state.tabs.map((path) => {
      const node = state.files.get(path) || { kind: "file", ext: "" };
      const active = path === state.active;
      const title = fileTitle(path);
      const tab = el("div.tab" + (active ? ".active" : ""), { "data-path": path, title: path },
        el("button.tab-main", { role: "tab", "aria-selected": String(active), onclick: () => activate(path) },
          el("span", { style: "display:flex", html: fileIcon(node, 13) }),
          el("span.tab-title", {}, title),
        ),
        el("button.ic.tab-close", { "aria-label": "Close " + title, onclick: (e) => { e.stopPropagation(); closeTab(path); }, html: icon("close", 10, "", 2) }),
      );
      // Middle click closes (mousedown is swallowed so the browser does not start autoscroll).
      tab.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });
      tab.addEventListener("auxclick", (e) => { if (e.button === 1) { e.preventDefault(); closeTab(path); } });
      return tab;
    }),
    el("button.ic.tab-new", { "aria-label": "New tab", title: "Open a note (Ctrl+O)", onclick: () => openSwitcherHook(), html: icon("plus", 14, "", 2) }),
  );
  const activeTab = bar.querySelector(".tab.active");
  if (activeTab) activeTab.scrollIntoView({ block: "nearest", inline: "nearest" });
}
