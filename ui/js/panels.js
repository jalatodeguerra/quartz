// Left / right panels: collapse, show and drag-resize.
import { state, on, emit } from "./state.js";
import { el } from "./dom.js";
import { icon } from "./icons.js";
import { initOutline } from "./outline.js";
import { initBacklinks } from "./backlinks.js";
import { initConsole } from "./console.js";
import { createGraphView } from "./graph-view.js";

export const LIMITS = { left: [180, 520], right: [200, 520] };
const clamp = (v, [lo, hi]) => Math.max(lo, Math.min(hi, Math.round(v)));

let leftToggle, rightToggle;

export function initPanels() {
  const root = document.getElementById("app");
  const left = document.getElementById("left");
  const right = document.getElementById("right");
  const rsLeft = document.getElementById("rs-left");
  const rsRight = document.getElementById("rs-right");
  const style = document.documentElement.style;

  function apply() {
    state.leftW = clamp(state.leftW, LIMITS.left);
    state.rightW = clamp(state.rightW, LIMITS.right);
    style.setProperty("--left-w", state.leftW + "px");
    style.setProperty("--right-w", state.rightW + "px");
    left.hidden = rsLeft.hidden = !state.leftOpen;
    right.hidden = rsRight.hidden = !state.rightOpen;
    root.classList.toggle("left-open", state.leftOpen);
    if (leftToggle) {
      leftToggle.setAttribute("aria-pressed", String(state.leftOpen));
      leftToggle.setAttribute("aria-label", state.leftOpen ? "Hide left panel" : "Show left panel");
      leftToggle.title = (state.leftOpen ? "Hide" : "Show") + " left panel (Ctrl+Shift+L)";
    }
    if (rightToggle) {
      rightToggle.setAttribute("aria-pressed", String(state.rightOpen));
      rightToggle.setAttribute("aria-label", state.rightOpen ? "Hide right panel" : "Show right panel");
      rightToggle.title = (state.rightOpen ? "Hide" : "Show") + " right panel (Ctrl+Shift+R)";
    }
  }
  on("layout", apply);

  function drag(handle, side) {
    handle.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.classList.add("on");
      document.body.classList.add("resizing");
      const shellBox = document.getElementById("shell").getBoundingClientRect();
      const ribbon = document.getElementById("ribbon").getBoundingClientRect().width;
      const move = (ev) => {
        if (side === "left") state.leftW = clamp(ev.clientX - shellBox.left - ribbon, LIMITS.left);
        else state.rightW = clamp(shellBox.right - ev.clientX, LIMITS.right);
        emit("layout");
      };
      const up = () => {
        handle.classList.remove("on");
        document.body.classList.remove("resizing");
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
    });
    handle.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const dir = e.key === "ArrowRight" ? 1 : -1;
      const step = (e.shiftKey ? 48 : 16) * (side === "left" ? dir : -dir);
      if (side === "left") state.leftW += step; else state.rightW += step;
      emit("layout");
    });
  }
  drag(rsLeft, "left");
  drag(rsRight, "right");

  // Right panel: the outline of the open note, then the notes that link to it and the notes it links to.
  const outline = el("nav.outline", { "aria-label": "Outline" });
  initOutline(outline);
  const mentions = el("div.backlinks", { id: "backlinks", "aria-label": "Linked mentions" });
  const outgoing = el("div.outgoing", { id: "outgoing", "aria-label": "Outgoing links" });
  const unlinked = el("div.unlinked", { id: "unlinked", "aria-label": "Unlinked mentions" });
  const mentionsCount = el("span.count", { id: "backlinks-count" });
  const unlinkedCount = el("span.count", { id: "unlinked-count" });
  const outgoingCount = el("span.count", { id: "outgoing-count" });
  initBacklinks(mentions, outgoing, mentionsCount, outgoingCount, unlinked, unlinkedCount);
  const consoleBody = el("div.console", { id: "console", "aria-label": "Colibri console" });
  initConsole(consoleBody);
  const outlineBody = el("div.panel-body", { id: "right-outline" },
    outline,
    el("div.right-section", {}, el("span.section-title", {}, "Linked mentions ", mentionsCount)),
    mentions,
    el("div.right-section", {}, el("span.section-title", {}, "Unlinked mentions ", unlinkedCount)),
    unlinked,
    el("div.right-section", {}, el("span.section-title", {}, "Outgoing links ", outgoingCount)),
    outgoing,
  );
  const graphBody = el("div.panel-body.graph-body", { id: "right-graph", "aria-label": "Local graph" });
  const localGraph = createGraphView(graphBody, { mode: "local" });
  const tabOutline = el("button.rtab", { id: "rtab-outline", role: "tab", type: "button", onclick: () => setRightTab("outline") }, "Outline");
  const tabConsole = el("button.rtab", { id: "rtab-console", role: "tab", type: "button", onclick: () => setRightTab("console") }, "Console");
  const tabGraph = el("button.rtab", { id: "rtab-graph", role: "tab", type: "button", onclick: () => setRightTab("graph") }, "Graph");
  right.replaceChildren(
    el("div.panel-head", {},
      el("span.rtabs", { role: "tablist", "aria-label": "Right panel" }, tabOutline, tabGraph, tabConsole),
      el("button.ic.ic-28", { "aria-label": "Collapse right panel", title: "Collapse right panel", onclick: () => toggleRight(false), html: icon("panel-right-close") }),
    ),
    outlineBody,
    graphBody,
    consoleBody,
  );
  function showTab() {
    const tab = state.rightTab;
    tabOutline.setAttribute("aria-selected", String(tab === "outline"));
    tabGraph.setAttribute("aria-selected", String(tab === "graph"));
    tabConsole.setAttribute("aria-selected", String(tab === "console"));
    outlineBody.hidden = tab !== "outline";
    graphBody.hidden = tab !== "graph";
    consoleBody.hidden = tab !== "console";
    syncLocal();
  }
  /** The local graph only works while it can be seen. */
  function syncLocal() {
    if (state.rightTab === "graph" && state.rightOpen && state.vault) localGraph.show(); else localGraph.hide();
  }
  on("layout", syncLocal);
  on("vault", syncLocal);
  on("rtab", showTab);
  showTab();

  apply();
}

/** Registers the title-bar toggle buttons so their pressed state follows the layout. */
export function registerToggles(leftBtn, rightBtn) {
  leftToggle = leftBtn;
  rightToggle = rightBtn;
  emit("layout");
}

export function toggleLeft(open = !state.leftOpen) {
  state.leftOpen = open;
  emit("layout");
}

export function toggleRight(open = !state.rightOpen) {
  state.rightOpen = open;
  emit("layout");
}

export function setRightTab(tab) {
  state.rightTab = tab;
  state.rightOpen = true;
  emit("rtab");
  emit("layout");
  if (tab === "console") setTimeout(() => { const i = document.getElementById("console-input"); if (i) i.focus(); }, 0);
}
