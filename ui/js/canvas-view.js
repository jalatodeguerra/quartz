// Canvas view: a .canvas file (JSON Canvas 1.0, jsoncanvas.org) as an infinite whiteboard in its tab.
//
//  - Cards are absolutely positioned DOM in one transformed "world" layer (pan and zoom only change that transform and the
//    dotted background), edges are SVG paths in one <svg> inside the same layer. Groups live in a layer below the edges.
//  - Text cards render markdown (canvas-md.js, a small renderer, no CodeMirror per card); double-click edits them in a
//    textarea. Note cards (type "file" pointing at a .md) show the title and the first part of the note, image cards show the
//    picture, link cards show the address and open it in the browser. A group is a labelled rectangle; moving it moves
//    the cards that lie completely inside it.
//  - Pan: drag empty space, Space + drag, middle button, wheel; zoom: Ctrl+wheel, pinch, + / - / 0, Shift+1 (fit).
//    Select: click, Shift+click, Shift+drag on empty space (rubber band). Move and resize snap to the grid; Alt turns that off.
//  - Edges: drag from a dot on the side of a card to another card. Double-click an edge to name it.
//  - File cards by kind: a note is a live editor (the real live-preview CodeMirror on the note's shared document, see
//    editor.js attachNoteCard; read-only until double-clicked, Esc leaves; only for cards in view at a legible zoom, at most
//    LIVE_MAX of them, otherwise a static preview), a .base is the database (base-view embed), a file with
//    `quartz: {kind: "graph", depth}` is the local graph of its note, a .canvas is a thumbnail of that canvas.
//  - Layout: snap to grid (a toggle kept in the file's top level `quartz` field), smart guides while dragging, align,
//    distribute, tidy up and a layered auto-layout (canvas-layout.js), from the toolbar, the context menu and the keyboard.
//  - Edges have a style menu (colour, line style, ends, path shape, thickness; kept in the edge's `quartz` field), labels that sit
//    on the path and slide along it, and dropping one on empty space makes a new text card there.
//  - Draw tool: pen, highlighter, eraser, lines and arrows are "drawings" (top-level `quartz.drawings`, see canvas-model.js);
//    rectangles, ellipses and diamonds are text cards with `quartz.shape`. Drawings select, move, copy, delete and undo like cards.
//  - Minimap (M), zoom to fit / selection / 100% (Shift+1 / 2 / 0), presentation of the groups as slides, export as PNG and SVG
//    (canvas-export.js; saved through file.save_as) and "Convert to note" for a text card.
//  - New note (N, the context menu, the + menu): creates "Untitled" next to the canvas at once, drops its card where the pointer is
//    and lets the name be typed in the card's title (no dialog), then the note itself. "Rename" on a file card works the same way. A file card's menu has "Move to" (a submenu of folders); the backend keeps the cards of every
//    canvas pointing at files that are moved or renamed (canvasrefs.colibri).
//  - Everything that changes the canvas goes through history (Ctrl+Z / Ctrl+Shift+Z) and a debounced save (canvas.write with
//    base_mtime). Fields the view does not know are kept: the cards and edges are the very objects read from the file.
import { request, onEvent, vaultUrl } from "./backend.js";
import { state, on, fileTitle, setTree, dirName } from "./state.js";
import { el, toast } from "./dom.js";
import { icon, fileIcon, fileKind } from "./icons.js";
import { openFile } from "./tabs.js";
import { splitPane } from "./panes.js";
import { openExternal, gotoNote } from "./links.js";
import { openSwitcher } from "./switcher.js";
import { menuAt, openMenu } from "./menu.js";
import { attachNoteCard, openText } from "./editor.js";
import { createBaseView } from "./base-view.js";
import { createGraphView } from "./graph-view.js";
import * as L from "./canvas-layout.js";
import { renderMarkdown, stripFrontMatter } from "./canvas-md.js";
import * as M from "./canvas-model.js";
import * as X from "./canvas-export.js";
import { moveToItem } from "./fileops.js";
import { renameField } from "./inline-rename.js";

const SAVE_DELAY_MS = 800;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 3;
const NS = "http://www.w3.org/2000/svg";
const DRAG_PX = 3;
const LIVE_MAX = { note: 12, base: 6, graph: 6 }; // live cards at a time, by kind
const LIVE_MIN_ZOOM = { note: 0.5, base: 0.3, graph: 0.3 }; // below this zoom a card shows its static preview
const LIVE_MARGIN = 240; // screen px around the view in which cards are already made live
const GUIDE_PX = 6;
const ANIM_MS = 260;
const MINI_W = 200;
const MINI_H = 140;
const SLIDE_MS = 560;
const MINI_KEY = "quartz.canvas.minimap";
const TOOL_KEYS = { v: "select", p: "pen", h: "highlighter", e: "eraser", r: "rect", o: "ellipse", d: "diamond", l: "line", a: "arrow" };
const TOOL_NAMES = { select: "Select (V)", pen: "Pen (P)", highlighter: "Highlighter (H)", eraser: "Eraser (E)", rect: "Rectangle (R)", ellipse: "Ellipse (O)", diamond: "Diamond (D)", line: "Line (L)", arrow: "Arrow (A)" };
const TOOL_ICONS = { select: "cursor", pen: "pen", highlighter: "highlighter", eraser: "eraser", rect: "shape-rect", ellipse: "shape-ellipse", diamond: "shape-diamond", line: "tool-line", arrow: "tool-arrow" };

const bus = new EventTarget(); // "saved" (a canvas was written) and "preview" (a note changed)
const instances = new Set();
const viewports = new Map(); // path -> { x, y, z }, kept while the page lives
const previews = new Map(); // note path -> Promise of its text (null when it can't be read)
const thumbs = new Map(); // canvas path -> Promise of its parsed file (null when it can't be read)

/** Writes every canvas with unsaved changes now (the editor calls this on Ctrl+S, closing and quitting). */
export function flushCanvases() {
  return Promise.all([...instances].map((c) => c.flush()));
}

/** The canvas that shows in the focused pane (for the palette), or null. */
/** A rename or move: the open canvases point their file cards at the new places right away (`map` gives the new path of a path, or
 *  the same one). The backend rewrites the canvas files the same way and the views reload them quietly when that arrives. */
export function remapCanvases(map) {
  for (const c of instances) c.remapFiles(map);
}

export function activeCanvas() {
  for (const c of instances) if (c.isActive()) return c;
  return null;
}

let miniDefault = false;
try { miniDefault = localStorage.getItem(MINI_KEY) === "1"; } catch (e) { /* no storage: off */ }

function svgEl(tag, attrs = {}) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

function loadPreview(path) {
  if (!previews.has(path)) {
    previews.set(path, request("note.read", { path }).then((r) => r.text, () => null));
  }
  return previews.get(path);
}

function loadThumb(path) {
  if (!thumbs.has(path)) thumbs.set(path, request("canvas.read", { path }).then((r) => r.canvas, () => null));
  return thumbs.get(path);
}

/** A small picture of a canvas: its cards as boxes (with the first words) and its edges, in one SVG. */
function thumbnail(c) {
  const list = (Array.isArray(c.nodes) ? c.nodes : []).filter((n) => n && Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.width) && Number.isFinite(n.height));
  const b = M.bounds(list);
  if (!b) return el("span.cv-placeholder", {}, "Empty canvas");
  const pad = Math.max(b.w, b.h) * 0.04 + 10;
  const svg = svgEl("svg", { class: "cv-thumb", viewBox: `${b.x - pad} ${b.y - pad} ${b.w + pad * 2} ${b.h + pad * 2}`, preserveAspectRatio: "xMidYMid meet" });
  const fs = Math.max(14, Math.max(b.w, b.h) / 45);
  const byId = new Map(list.map((n) => [n.id, n]));
  for (const n of list.filter((x) => x.type === "group")) svg.append(svgEl("rect", { class: "cv-thumb-group", x: n.x, y: n.y, width: n.width, height: n.height, rx: fs, style: M.colorOf(n.color) ? `--c:${M.colorOf(n.color)}` : "" }));
  for (const e of Array.isArray(c.edges) ? c.edges : []) {
    const a = byId.get(e.fromNode);
    const z = byId.get(e.toNode);
    if (a && z) svg.append(svgEl("path", { class: "cv-thumb-edge", d: M.edgeGeometry(e, a, z).d, style: M.colorOf(e.color) ? `--c:${M.colorOf(e.color)}` : "" }));
  }
  for (const n of list.filter((x) => x.type !== "group")) {
    svg.append(svgEl("rect", { class: "cv-thumb-card", x: n.x, y: n.y, width: n.width, height: n.height, rx: fs * 0.5, style: M.colorOf(n.color) ? `--c:${M.colorOf(n.color)}` : "" }));
    const label = n.type === "text" ? String(n.text || "").replace(/^#+\s*/, "").split("\n").find((x) => x.trim()) : n.type === "file" ? fileTitle(String(n.file || "")) : n.type === "link" ? String(n.url || "") : "";
    if (label) {
      const max = Math.max(3, Math.floor(n.width / (fs * 0.62)));
      const t = svgEl("text", { class: "cv-thumb-text", x: n.x + fs * 0.6, y: n.y + fs * 1.5, "font-size": fs });
      t.textContent = label.length > max ? label.slice(0, max - 1) + "…" : label;
      svg.append(t);
    }
  }
  return svg;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** One canvas view inside `container` (every pane of the split view has its own). Returns { show, hide, flush, destroy }. */
export function createCanvasView(container, { paneIndex = () => state.focus, embed = false } = {}) {
  // `embed`: the canvas lives inside a note. It starts read-only (pan, zoom, open a card's note); `setEditable(true)`
  // gives the full editing, saved like the tab's view. The wheel zooms only with Ctrl unless the canvas has the focus.
  let editable = !embed;
  let group = "";
  let path = null;
  let doc = null; // the file's JSON object: nodes and edges are arrays inside it, everything else is kept as it is
  let mtime = 0;
  let dirty = false;
  let saveTimer = null;
  let chain = Promise.resolve();
  let vp = { x: 0, y: 0, z: 1 };
  let needFit = false;
  let token = 0;
  let editing = null; // { close(commit) } while a card, label or address is being edited
  let spaceDown = false;
  let session = null; // the drag in progress
  const selEdges = new Set(); // ids of the selected edges (the cards and drawings are in `sel`)
  const sel = new Set(); // ids of the selected cards and drawings
  let tool = "select"; // the draw tool: select, pen, highlighter, eraser, rect, ellipse, diamond, line, arrow
  const drawCfg = { color: "", size: 1 }; // colour of new strokes and shapes ("" = the text colour), index into PEN_WIDTHS
  let miniOn = miniDefault && !embed;
  let miniFrame = 0;
  let miniMap = null; // { k, ox, oy }: world -> minimap pixels
  let pres = null; // the presentation in progress
  let vpAnim = null; // the animated viewport change running: { cancel() }
  const history = M.createHistory();
  const nodeEls = new Map(); // id -> element of a card
  const edgeEls = new Map(); // id -> { g, hit, line, to, from, pill, label }
  const drawEls = new Map(); // id -> { g, hit, line, arrow, box } of a drawing
  const touches = new Map();
  const lives = new Map(); // node id -> { kind, host, inst, detach, gone } for the cards that are live (editor, database, graph)
  let liveFrame = 0;
  let zoomTimer = null;
  let anim = null; // the layout animation running: { finish() }
  const self = {};

  // ---- the DOM -----------------------------------------------------------------------------------------------

  const groupsLayer = el("div.cv-groups");
  const edgesSvg = svgEl("svg", { class: "cv-edges", width: 1, height: 1 });
  const tempPath = svgEl("path", { class: "cv-temp" });
  edgesSvg.append(tempPath);
  const nodesLayer = el("div.cv-nodes");
  const drawingsSvg = svgEl("svg", { class: "cv-drawings", width: 1, height: 1 });
  const liveStroke = svgEl("path", { class: "cv-live-stroke" });
  drawingsSvg.append(liveStroke);
  const guidesLayer = el("div.cv-guides");
  const world = el("div.cv-world", {}, groupsLayer, edgesSvg, nodesLayer, drawingsSvg, guidesLayer);
  const rubber = el("div.cv-rubber", { hidden: true });
  const hint = el("div.cv-hint", {}, "Double-click to add a card. Drag a note from the file tree to add it.");
  const view = el("div.cv-view", { tabindex: "0", role: "application", "aria-label": "Canvas" }, world, rubber, hint);
  const msg = el("div.cv-msg", { hidden: true });

  const btn = (act, label, ic, extra = {}) => el("button.cv-btn", { type: "button", "data-act": act, title: label, "aria-label": label, html: icon(ic, 16), ...extra });
  let snapBtn;
  let drawBtn;
  let miniBtn;
  const undoBtn = btn("undo", "Undo (Ctrl+Z)", "undo");
  const redoBtn = btn("redo", "Redo (Ctrl+Shift+Z)", "redo");
  const bar = el("div.cv-bar", { role: "toolbar", "aria-label": "Canvas tools" },
    btn("add-text", "Add text card", "text-card"),
    btn("add-note", "Add note from the vault", "note"),
    btn("add-link", "Add link card", "link"),
    btn("add-group", "Add group", "group"),
    btn("add-menu", "Add a card, database, graph or canvas…", "plus", { "aria-haspopup": "menu" }),
    el("span.cv-sep"),
    snapBtn = btn("snap", "Snap to grid (G)", "grid", { "aria-pressed": "true" }),
    btn("layout-menu", "Align, distribute and lay out…", "layout", { "aria-haspopup": "menu" }),
    el("span.cv-sep"),
    drawBtn = btn("draw", "Draw: pen, highlighter, eraser (P)", "pen", { "aria-pressed": "false" }),
    btn("shapes", "Shapes and lines…", "shapes", { "aria-haspopup": "menu" }),
    el("span.cv-sep"), undoBtn, redoBtn,
    el("span.cv-sep"),
    btn("export-menu", "Export as PNG or SVG…", "export", { "aria-haspopup": "menu" }),
    btn("present", "Present the groups as slides", "present"));
  const zoomLabel = el("button.cv-zoom", { type: "button", "data-act": "zoom-reset", title: "Reset zoom to 100%", "aria-label": "Reset zoom" }, "100%");
  const zoomBar = el("div.cv-bar.cv-zoombar", { role: "toolbar", "aria-label": "Zoom" },
    miniBtn = btn("minimap", "Minimap (M)", "minimap", { "aria-pressed": "false" }),
    btn("zoom-out", "Zoom out (-)", "minus"), zoomLabel, btn("zoom-in", "Zoom in (+)", "plus"), btn("zoom-fit", "Zoom to fit (Shift+1)", "fit"));
  const swatches = ["", "1", "2", "3", "4", "5", "6"].map((c) => el("button.cv-swatch" + (c ? "" : ".none"), {
    type: "button", "data-color": c, title: c ? M.PRESET_NAMES[c] : "No colour", "aria-label": c ? M.PRESET_NAMES[c] : "No colour",
    style: c ? `--sw:${M.PRESETS[c]}` : "",
  }));
  const customColor = el("input.cv-custom", { type: "color", value: "#888888", title: "Custom colour", "aria-label": "Custom colour", "data-act": "custom-color" });
  const edgeBtn = el("button.cv-btn.cv-txt", { type: "button", "data-act": "edge-style", title: "Edge style: colour, line, ends, path, thickness", "aria-label": "Edge style", "aria-haspopup": "true", "aria-expanded": "false", hidden: true }, "Edge");
  const seltools = el("div.cv-bar.cv-seltools", { role: "toolbar", "aria-label": "Selection", hidden: true },
    ...swatches, customColor, el("span.cv-sep"), edgeBtn, btn("duplicate", "Duplicate (Ctrl+D)", "copy"), btn("delete", "Delete (Del)", "trash"));

  // The panel of the edge style, under the selection tools while edges are selected.
  const seg = (attr, items) => el("div.cv-seg", {}, ...items.map(([v, label, title]) => el("button.cv-segbtn", { type: "button", [attr]: v, title: title || label, "aria-pressed": "false" }, label)));
  const estyle = el("div.cv-estyle", { role: "group", "aria-label": "Edge style", hidden: true },
    el("div.cv-erow", {}, el("span.cv-elabel", {}, "Colour"), el("div.cv-seg", {}, ...["", "1", "2", "3", "4", "5", "6"].map((c) => el("button.cv-swatch" + (c ? "" : ".none"), { type: "button", "data-ecolor": c, title: c ? M.PRESET_NAMES[c] : "No colour", "aria-label": c ? M.PRESET_NAMES[c] : "No colour", style: c ? `--sw:${M.PRESETS[c]}` : "" })))),
    el("div.cv-erow", {}, el("span.cv-elabel", {}, "Line"), seg("data-estyle", [["solid", "Solid"], ["dashed", "Dashed"], ["dotted", "Dotted"]])),
    el("div.cv-erow", {}, el("span.cv-elabel", {}, "Path"), seg("data-epath", [["curved", "Curved"], ["straight", "Straight"], ["elbow", "Elbow"]])),
    el("div.cv-erow", {}, el("span.cv-elabel", {}, "Start"), seg("data-efrom", [["none", "None"], ["arrow", "Arrow"]])),
    el("div.cv-erow", {}, el("span.cv-elabel", {}, "End"), seg("data-eto", [["none", "None"], ["arrow", "Arrow"]])),
    el("div.cv-erow", {}, el("span.cv-elabel", {}, "Thickness"), seg("data-ewidth", M.EDGE_WIDTHS.map((w) => [String(w), String(w) + " px", "Thickness " + w]))));

  // The draw bar: tools, colour and size, under the main toolbar while a draw tool is active.
  const toolBtn = (t) => btn("tool", TOOL_NAMES[t], TOOL_ICONS[t], { "data-tool": t, "aria-pressed": "false" });
  const drawbar = el("div.cv-bar.cv-drawbar", { role: "toolbar", "aria-label": "Draw tools", hidden: true },
    ...["select", "pen", "highlighter", "eraser"].map(toolBtn), el("span.cv-sep"),
    ...["rect", "ellipse", "diamond", "line", "arrow"].map(toolBtn), el("span.cv-sep"),
    ...["", "1", "2", "3", "4", "5", "6"].map((c) => el("button.cv-swatch" + (c ? "" : ".none"), { type: "button", "data-dcolor": c, title: c ? M.PRESET_NAMES[c] : "Text colour", "aria-label": c ? "Draw in " + M.PRESET_NAMES[c] : "Draw in the text colour", style: c ? `--sw:${M.PRESETS[c]}` : "" })),
    el("span.cv-sep"),
    ...M.PEN_WIDTHS.map((w, i) => el("button.cv-btn.cv-size", { type: "button", "data-dsize": String(i), title: "Width " + w, "aria-label": "Width " + w, "aria-pressed": "false" }, el("span.cv-dot", { style: `--d:${w + 2}px` }))));

  // The minimap: the cards, groups and drawings small, with the part in view; click or drag to move there.
  const miniSvg = svgEl("svg", { class: "cv-mini-svg", width: MINI_W, height: MINI_H, viewBox: `0 0 ${MINI_W} ${MINI_H}` });
  const mini = el("div.cv-minimap", { hidden: true, role: "img", "aria-label": "Minimap" }, miniSvg);
  container.replaceChildren(view, bar, drawbar, zoomBar, seltools, estyle, mini, msg);
  container.classList.add("canvas-view");
  if (embed) container.classList.add("cv-embed");

  // ---- small helpers -----------------------------------------------------------------------------------------

  const nodes = () => doc.nodes;
  const edges = () => doc.edges;
  const byId = (id) => doc.nodes.find((n) => n.id === id);
  const drawingList = () => M.drawingsOf(doc);
  const drawById = (id) => drawingList().find((d) => d && d.id === id) || null;
  const itemOf = (id) => byId(id) || drawById(id); // a card or a drawing
  const snapshot = () => JSON.stringify([doc.nodes, doc.edges, drawingList()]);
  const byIdSafe = (id) => (doc ? byId(id) : null);
  let cardRename = null; // the file card whose name is being typed in its title: { id, field }
  const shownNow = () => path !== null && doc !== null;
  const quartzOf = () => (doc && doc.quartz && typeof doc.quartz === "object" && !Array.isArray(doc.quartz) ? doc.quartz : {});
  const snapOn = () => quartzOf().snap !== false;
  /** Snaps a coordinate to the grid when snapping is on (`flip`: Alt held, which turns it the other way for one drag). */
  const sn = (v, flip = false) => ((snapOn() !== flip) ? M.snap(v) : Math.round(v));

  function toWorld(cx, cy) {
    const r = view.getBoundingClientRect();
    return { x: (cx - r.left - vp.x) / vp.z, y: (cy - r.top - vp.y) / vp.z };
  }

  function viewCenter() {
    const r = view.getBoundingClientRect();
    return toWorld(r.left + r.width / 2, r.top + r.height / 2);
  }

  function showMessage(text) {
    msg.textContent = text;
    msg.hidden = false;
    view.hidden = bar.hidden = zoomBar.hidden = true;
    seltools.hidden = estyle.hidden = drawbar.hidden = mini.hidden = true;
  }

  function normalize() {
    if (!Array.isArray(doc.nodes)) doc.nodes = [];
    if (!Array.isArray(doc.edges)) doc.edges = [];
    const seen = new Set();
    doc.nodes = doc.nodes.filter((n) => n && typeof n === "object");
    for (const n of doc.nodes) {
      if (typeof n.id !== "string" || !n.id || seen.has(n.id)) n.id = M.newId();
      seen.add(n.id);
      for (const [k, d] of [["x", 0], ["y", 0], ["width", 250], ["height", 60]]) if (!Number.isFinite(n[k])) n[k] = d;
      if (!["text", "file", "link", "group"].includes(n.type)) n.type = "text";
    }
    doc.edges = doc.edges.filter((e) => e && typeof e === "object" && typeof e.fromNode === "string" && typeof e.toNode === "string");
    const eseen = new Set();
    for (const e of doc.edges) {
      if (typeof e.id !== "string" || !e.id || eseen.has(e.id)) e.id = M.newId();
      eseen.add(e.id);
    }
    // Drawings that are not ours to understand stay in the file as they are; the others get an id of their own.
    for (const d of drawingList()) {
      if (!d || typeof d !== "object" || !Array.isArray(d.points)) continue;
      if (typeof d.id !== "string" || !d.id || seen.has(d.id)) d.id = M.newId();
      seen.add(d.id);
    }
  }

  // ---- loading and saving ------------------------------------------------------------------------------------

  async function load() {
    const mine = path;
    try {
      const res = await request("canvas.read", { path });
      if (path !== mine) return false;
      doc = res.canvas;
      normalize();
      mtime = res.mtime;
      dirty = false;
      msg.hidden = true;
      view.hidden = bar.hidden = zoomBar.hidden = false;
      mini.hidden = !miniOn;
      return true;
    } catch (e) {
      if (path !== mine) return false;
      doc = null;
      showMessage("Can't open this canvas. " + e.message);
      return false;
    }
  }

  function scheduleSave() {
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, SAVE_DELAY_MS);
  }

  /** Writes the canvas (queued behind a write already running). */
  function save() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const mine = path;
    const what = doc;
    if (!mine || !what || !dirty) return chain;
    dirty = false;
    chain = chain.then(async () => {
      const res = await request("canvas.write", { path: mine, canvas: what, base_mtime: mtime });
      if (path !== mine) return;
      if (res.conflict) {
        // The file changed under us (another program): its content wins, the change made here is dropped.
        toast(`“${fileTitle(mine)}” changed on disk and was reloaded.`, "warn");
        if (await load()) { history.clear(); clearSelection(); renderAll(); }
        return;
      }
      mtime = res.mtime;
      bus.dispatchEvent(new CustomEvent("saved", { detail: { path: mine, from: self } }));
    }).catch((e) => { dirty = true; toast("Could not save the canvas: " + e.message); });
    return chain;
  }

  const onSaved = (e) => {
    if (thumbs.delete(e.detail.path) && shownNow()) for (const n of nodes()) if (n.type === "file" && n.file === e.detail.path) fillNode(n, true);
    if (e.detail.from === self || !path || e.detail.path !== path || dirty || container.hidden) return;
    load().then((ok) => { if (ok) { history.clear(); pruneSelection(); renderAll(); } });
  };
  bus.addEventListener("saved", onSaved);
  const onPreview = (e) => { if (shownNow()) for (const n of nodes()) if (n.type === "file" && n.file === e.detail.path) fillNode(n, true); };
  bus.addEventListener("preview", onPreview);

  // ---- the viewport ------------------------------------------------------------------------------------------

  function applyViewport() {
    world.style.transform = `translate(${vp.x}px, ${vp.y}px) scale(${vp.z})`;
    world.style.setProperty("--cv-z", String(vp.z));
    const step = M.GRID * vp.z * (vp.z < 0.45 ? 4 : vp.z < 0.9 ? 2 : 1);
    view.style.backgroundSize = `${step}px ${step}px`;
    view.style.backgroundPosition = `${vp.x}px ${vp.y}px`;
    zoomLabel.textContent = Math.round(vp.z * 100) + "%";
    if (path && !embed) viewports.set(path, { ...vp });
    placeSeltools();
    scheduleLive();
    scheduleMini();
    clearTimeout(zoomTimer);
    zoomTimer = setTimeout(() => { for (const l of lives.values()) if (l.kind === "graph" && l.inst) l.inst.resize(); }, 250); // sharper pixels at the new zoom
  }

  function zoomAt(factor, cx, cy) {
    const r = view.getBoundingClientRect();
    const px = (cx === undefined ? r.left + r.width / 2 : cx) - r.left;
    const py = (cy === undefined ? r.top + r.height / 2 : cy) - r.top;
    const z = clamp(vp.z * factor, MIN_ZOOM, MAX_ZOOM);
    const f = z / vp.z;
    vp = { x: px - (px - vp.x) * f, y: py - (py - vp.y) * f, z };
    applyViewport();
  }

  function zoomTo(z) {
    zoomAt(z / vp.z);
  }

  /** The boxes of everything on the canvas: the cards and the drawings. */
  const contentBoxes = () => [...nodes(), ...drawingList().filter(M.validDrawing).map(M.boxOf).map((b) => ({ x: b.x, y: b.y, width: b.w, height: b.h }))];

  /** The cards and drawings that are selected, as boxes (for zoom to selection, export). */
  const selectedBoxes = () => [...sel].map(itemOf).filter(Boolean).map((o) => ({ x: o.x, y: o.y, width: M.wOf(o), height: M.hOf(o) }));

  /** The viewport that frames the box `b` in a view of r.width x r.height with `pad` around. */
  function frameOf(b, r, pad = 64, maxZ = 1.2) {
    const z = clamp(Math.min((r.width - pad * 2) / Math.max(b.w, 1), (r.height - pad * 2) / Math.max(b.h, 1)), MIN_ZOOM, maxZ);
    return { z, x: (r.width - b.w * z) / 2 - b.x * z, y: (r.height - b.h * z) / 2 - b.y * z };
  }

  /** Moves the viewport to `to` over `ms` (the zoom changes geometrically, so it feels even); `done` runs at the end. */
  function animateVp(to, ms = SLIDE_MS, done) {
    if (vpAnim) vpAnim.cancel();
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce || ms <= 0) { vp = { ...to }; applyViewport(); if (done) done(); return; }
    const from = { ...vp };
    const t0 = performance.now();
    let raf = 0;
    const step = (now) => {
      const t = Math.min(1, (now - t0) / ms);
      const k = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const z = from.z * Math.pow(to.z / from.z, k);
      vp = { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, z };
      applyViewport();
      if (t < 1) raf = requestAnimationFrame(step);
      else { vpAnim = null; vp = { ...to }; applyViewport(); if (done) done(); }
    };
    vpAnim = { cancel: () => { cancelAnimationFrame(raf); vpAnim = null; } };
    raf = requestAnimationFrame(step);
  }

  function fit(list = contentBoxes()) {
    const r = view.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) { needFit = true; return; }
    needFit = false;
    const b = M.bounds(list);
    if (!b) { vp = { x: r.width / 2, y: r.height / 2, z: 1 }; return applyViewport(); }
    vp = frameOf(b, r);
    applyViewport();
  }

  /** Zoom to the selection (Shift+2), or to everything when nothing is selected. */
  function fitSelection() {
    const list = selectedBoxes();
    if (!list.length) { toast("Select something to zoom to."); return; }
    fit(list);
  }

  const ro = new ResizeObserver(() => { if (needFit && shownNow()) { if (embed) fitGroup(group); else fit(); } placeSeltools(); });
  ro.observe(view);

  view.addEventListener("wheel", (e) => {
    if (!shownNow()) return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      zoomAt(Math.exp(-e.deltaY * 0.0025), e.clientX, e.clientY);
      return;
    }
    // In a note the page keeps scrolling until the canvas was clicked.
    if (embed && !view.contains(document.activeElement)) return;
    // A card being worked in (editor, table) scrolls itself.
    const act = e.target.closest && e.target.closest(".cv-live");
    if (act && !act.inert) return;
    // A card with more text than fits scrolls itself first.
    const sc = e.target.closest && e.target.closest(".cv-scroll");
    if (sc && sc.scrollHeight > sc.clientHeight + 1 && ((e.deltaY < 0 && sc.scrollTop > 0) || (e.deltaY > 0 && sc.scrollTop + sc.clientHeight < sc.scrollHeight - 1))) return;
    e.preventDefault();
    const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
    const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
    vp = { ...vp, x: vp.x - dx, y: vp.y - dy };
    applyViewport();
  }, { passive: false });

  // ---- selection -----------------------------------------------------------------------------------------------

  function clearSelection() {
    sel.clear();
    selEdges.clear();
  }

  function pruneSelection() {
    for (const id of [...sel]) if (!itemOf(id)) sel.delete(id);
    for (const id of [...selEdges]) if (!edges().some((e) => e.id === id)) selEdges.delete(id);
  }

  function selectNodes(ids, { add = false } = {}) {
    if (!add) sel.clear();
    for (const id of ids) sel.add(id);
    selEdges.clear();
    markSelection();
  }

  function selectEdge(id) {
    sel.clear();
    selEdges.clear();
    selEdges.add(id);
    markSelection();
  }

  /** Shift+click on an edge: it joins the selection or leaves it. */
  function toggleEdge(id) {
    if (selEdges.has(id)) selEdges.delete(id); else selEdges.add(id);
    markSelection();
  }

  function selectAll() {
    sel.clear();
    for (const o of [...nodes(), ...drawingList().filter(M.validDrawing)]) sel.add(o.id);
    selEdges.clear();
    for (const e of edges()) if (edgeEls.has(e.id)) selEdges.add(e.id);
    markSelection();
  }

  const selectedEdges = () => edges().filter((e) => selEdges.has(e.id));

  function markSelection() {
    for (const [id, e] of nodeEls) e.classList.toggle("sel", sel.has(id));
    for (const [id, d] of drawEls) d.g.classList.toggle("sel", sel.has(id));
    for (const [id, p] of edgeEls) p.g.classList.toggle("sel", selEdges.has(id));
    const only = sel.size === 1 && !selEdges.size ? byId([...sel][0]) : null;
    world.classList.toggle("single", !!only);
    snapBtn.setAttribute("aria-pressed", String(snapOn()));
    snapBtn.classList.toggle("on", snapOn());
    undoBtn.disabled = !history.canUndo();
    redoBtn.disabled = !history.canRedo();
    const any = sel.size > 0 || selEdges.size > 0;
    seltools.hidden = !any || !editable;
    edgeBtn.hidden = !selEdges.size;
    if (!selEdges.size) closeEdgeStyle();
    const targets = [...selectedEdges(), ...[...sel].map(itemOf).filter(Boolean)];
    const cur = new Set(targets.map((o) => String(o.color ?? "")));
    for (const s of swatches) s.classList.toggle("on", any && cur.size === 1 && cur.has(s.dataset.color));
    const one = cur.size === 1 ? [...cur][0] : "";
    if (/^#/.test(one) && /^#[0-9a-f]{6}$/i.test(one)) customColor.value = one;
    customColor.classList.toggle("on", any && cur.size === 1 && /^#/.test(one));
    refreshEdgeStyle();
    placeSeltools();
  }

  /** The box of what is selected: cards, drawings and the middle of edges. */
  function selectionBox() {
    const boxes = [...sel].map(itemOf).filter(Boolean).map(M.boxOf);
    for (const e of selectedEdges()) {
      const g = edgeGeometryOf(e);
      if (g) boxes.push({ x: g.mid.x, y: g.mid.y, w: 0, h: 0 });
    }
    return boxes.length ? M.bounds(boxes) : null;
  }

  function placeSeltools() {
    if (seltools.hidden || !doc) { estyle.hidden = true; return; }
    const box = selectionBox();
    if (!box) { seltools.hidden = true; estyle.hidden = true; return; }
    const vr = view.getBoundingClientRect();
    const cr = container.getBoundingClientRect();
    const w = seltools.offsetWidth || 260;
    const h = seltools.offsetHeight || 38;
    let x = vr.left - cr.left + vp.x + (box.x + box.w / 2) * vp.z - w / 2;
    let y = vr.top - cr.top + vp.y + box.y * vp.z - h - 12;
    if (y < vr.top - cr.top + 52) y = vr.top - cr.top + vp.y + (box.y + box.h) * vp.z + 12; // no room above: below
    x = clamp(x, 8, Math.max(8, cr.width - w - 8));
    y = clamp(y, 8, Math.max(8, cr.height - h - 8));
    seltools.style.left = x + "px";
    seltools.style.top = y + "px";
    if (!estyle.hidden) {
      const ew = estyle.offsetWidth || 260;
      const eh = estyle.offsetHeight || 200;
      estyle.style.left = clamp(x, 8, Math.max(8, cr.width - ew - 8)) + "px";
      estyle.style.top = clamp(y + h + 6 + eh > cr.height - 8 ? y - eh - 6 : y + h + 6, 8, Math.max(8, cr.height - eh - 8)) + "px";
    }
  }

  // ---- the edge style panel --------------------------------------------------------------------------------------------------

  function closeEdgeStyle() {
    estyle.hidden = true;
    edgeBtn.setAttribute("aria-expanded", "false");
    edgeBtn.classList.remove("on");
  }

  function toggleEdgeStyle() {
    if (!selEdges.size) return;
    const open = estyle.hidden;
    estyle.hidden = !open;
    edgeBtn.setAttribute("aria-expanded", String(open));
    edgeBtn.classList.toggle("on", open);
    refreshEdgeStyle();
    placeSeltools();
  }

  /** Marks the buttons of the panel that match the selected edges (none when they differ). */
  function refreshEdgeStyle() {
    if (estyle.hidden) return;
    const list = selectedEdges();
    const same = (get) => (list.length && list.every((e) => get(e) === get(list[0])) ? get(list[0]) : null);
    const looks = {
      "data-estyle": same((e) => M.edgeLook(e).style),
      "data-epath": same((e) => M.edgeLook(e).path),
      "data-efrom": same((e) => (M.endsOf(e).from ? "arrow" : "none")),
      "data-eto": same((e) => (M.endsOf(e).to ? "arrow" : "none")),
      "data-ewidth": same((e) => String(M.edgeLook(e).width)),
    };
    for (const [attr, val] of Object.entries(looks)) for (const b of estyle.querySelectorAll(`[${attr}]`)) b.setAttribute("aria-pressed", String(b.getAttribute(attr) === val));
    const col = same((e) => String(e.color ?? ""));
    for (const b of estyle.querySelectorAll("[data-ecolor]")) b.classList.toggle("on", col !== null && b.dataset.ecolor === col);
  }

  /** Changes the look of every selected edge as one undoable step. */
  function styleEdges(fn) {
    const list = selectedEdges();
    if (!list.length) return;
    change(() => { for (const e of list) fn(e); });
  }

  function setEdgeProp(attr, val) {
    if (attr === "data-estyle") styleEdges((e) => M.withQuartz(e, "style", val === "solid" ? undefined : val));
    else if (attr === "data-epath") styleEdges((e) => M.withQuartz(e, "path", val === "curved" ? undefined : val));
    else if (attr === "data-efrom") styleEdges((e) => { e.fromEnd = val; });
    else if (attr === "data-eto") styleEdges((e) => { e.toEnd = val; });
    else if (attr === "data-ewidth") styleEdges((e) => M.withQuartz(e, "width", Number(val) === M.DEFAULT_EDGE_WIDTH ? undefined : Number(val)));
  }

  // ---- rendering the cards -------------------------------------------------------------------------------------

  function buildNode(n) {
    const e = el("div.cv-node.cv-" + n.type, { "data-id": n.id, "data-type": n.type });
    e._parts = {};
    if (n.type === "group") {
      e._parts.label = el("div.cv-glabel", { title: "Group" });
      e.append(e._parts.label);
      for (const s of M.SIDES) e.append(el("div.cv-gedge", { "data-edge": s }));
    } else {
      const card = el("div.cv-card");
      e._parts.card = card;
      if (n.type === "file" || n.type === "link") e._parts.head = el("div.cv-head");
      e._parts.body = el("div.cv-body");
      card.append(...(e._parts.head ? [e._parts.head] : []), e._parts.body);
      e.append(card);
    }
    for (const s of M.SIDES) e.append(el("div.cv-handle", { "data-side": s, title: "Drag to connect" }));
    for (const d of ["n", "ne", "e", "se", "s", "sw", "w", "nw"]) e.append(el("div.cv-rz", { "data-dir": d }));
    return e;
  }

  function applyGeometry(n, e) {
    e.style.left = n.x + "px";
    e.style.top = n.y + "px";
    e.style.width = n.width + "px";
    e.style.height = n.height + "px";
    scheduleMini();
  }

  function applyNode(n) {
    let e = nodeEls.get(n.id);
    if (e && e.dataset.type !== n.type) {
      // A card that became another kind (a text card converted to a note): built again.
      unmountLive(n.id, { refill: false });
      e.remove();
      nodeEls.delete(n.id);
      e = null;
    }
    if (!e) {
      e = buildNode(n);
      nodeEls.set(n.id, e);
      (n.type === "group" ? groupsLayer : nodesLayer).append(e);
    }
    applyGeometry(n, e);
    const css = M.colorOf(n.color);
    e.classList.toggle("colored", !!css);
    if (css) e.style.setProperty("--cv-c", css); else e.style.removeProperty("--cv-c");
    const shape = M.shapeOf(n);
    if (e._shape !== shape) {
      e._shape = shape;
      for (const c of [...e.classList]) if (c.startsWith("cv-shape")) e.classList.remove(c);
      if (e._parts.shapeSvg) { e._parts.shapeSvg.remove(); e._parts.shapeSvg = null; }
      if (shape && e._parts.card) {
        const sv = svgEl("svg", { class: "cv-shape-svg", viewBox: "0 0 100 100", preserveAspectRatio: "none" });
        sv.append(shape === "ellipse" ? svgEl("ellipse", { cx: 50, cy: 50, rx: 50, ry: 50 }) : shape === "diamond" ? svgEl("polygon", { points: "50,0 100,50 50,100 0,50" }) : svgEl("rect", { x: 0, y: 0, width: 100, height: 100, rx: 3 }));
        for (const c of sv.children) c.setAttribute("vector-effect", "non-scaling-stroke");
        e._parts.card.prepend(sv);
        e._parts.shapeSvg = sv;
        e.classList.add("cv-shape", "cv-shape-" + shape);
      }
    }
    fillNode(n);
    return e;
  }

  const keyOf = (n) => n.type + "|" + (n.type === "text" ? n.text : n.type === "file" ? n.file + "#" + (n.subpath || "") + "|" + (n.quartz && n.quartz.kind || "") : n.type === "link" ? n.url : n.label);

  /** Puts the content of a card in place (again only when what it shows changed, or `force`). */
  function fillNode(n, force = false) {
    const e = nodeEls.get(n.id);
    if (!e || (editing && editing.id === n.id)) return;
    const key = keyOf(n);
    if (!force && e._key === key) return;
    e._key = key;
    if (lives.has(n.id)) { unmountLive(n.id, { refill: false }); scheduleLive(); }
    const p = e._parts;
    if (n.type === "group") {
      p.label.textContent = n.label || "";
      p.label.classList.toggle("empty", !n.label);
    } else if (n.type === "text") {
      p.body.className = "cv-body cv-md cv-scroll";
      renderMarkdown(p.body, typeof n.text === "string" ? n.text : "");
    } else if (n.type === "link") {
      fillLink(n, p);
    } else {
      fillFile(n, e, p);
    }
  }

  function fillLink(n, p) {
    const url = typeof n.url === "string" ? n.url : "";
    let host = url;
    try { host = new URL(url).hostname.replace(/^www\./, "") || url; } catch (err) { /* shown as written */ }
    p.head.replaceChildren(el("span.cv-ic", { html: icon("link", 14) }), el("span.cv-title", {}, host || "Link"));
    p.body.className = "cv-body cv-linkbody";
    p.body.replaceChildren(url
      ? el("a.cv-link-open", { href: url, title: "Open in the browser" }, url)
      : el("span.cv-placeholder", {}, "Double-click to set the address"));
  }

  function fillFile(n, e, p) {
    const file = typeof n.file === "string" ? n.file : "";
    const node = state.files.get(file);
    const kind = node ? fileKind(node.ext) : fileKind((file.split(".").pop() || ""));
    e.classList.toggle("missing", !node);
    e.classList.toggle("cv-image", kind === "image" && !!node);
    const sub = n.subpath ? " " + n.subpath : "";
    p.head.replaceChildren(el("span.cv-ic", { html: fileIcon(node || { kind: "file", ext: file.split(".").pop() }, 14) }), el("span.cv-title", {}, fileTitle(file || "?") + sub));
    p.head.hidden = kind === "image" && !!node;
    placeCardRename(n, p);
    if (!node) {
      p.body.className = "cv-body cv-missing";
      p.body.replaceChildren(el("span", {}, "File not found: " + file));
    } else if (kind === "image") {
      p.body.className = "cv-body cv-imgbody";
      const img = el("img", { src: vaultUrl(file), alt: fileTitle(file), draggable: "false" });
      img.addEventListener("error", () => p.body.replaceChildren(el("span.cv-missing", {}, "Can't load " + file)));
      p.body.replaceChildren(img);
    } else if (kind === "md" && isGraph(n)) {
      p.body.className = "cv-body cv-statusbody";
      p.body.replaceChildren(el("span", { html: icon("graph", 28, "", 1.4) }), el("span", {}, "Local graph of " + fileTitle(file)));
      p.head.replaceChildren(el("span.cv-ic", { html: icon("graph", 14) }), el("span.cv-title", {}, "Graph · " + fileTitle(file)));
    } else if (kind === "md") {
      p.body.className = "cv-body cv-md cv-scroll cv-notebody";
      if (!p.body.firstChild) p.body.textContent = "Loading…";
      const open = openText(file);
      if (open !== null) { renderMarkdown(p.body, stripFrontMatter(open).replace(/^\s+/, ""), 4000); return; }
      loadPreview(file).then((text) => {
        if (nodeEls.get(n.id) !== e || e._key.split("|")[1] !== file + "#" + (n.subpath || "")) return;
        if (text === null) { p.body.className = "cv-body cv-missing"; p.body.replaceChildren(el("span", {}, "Can't read " + file)); return; }
        renderMarkdown(p.body, stripFrontMatter(text).replace(/^\s+/, ""), 4000);
      });
    } else if (kind === "base") {
      p.body.className = "cv-body cv-statusbody";
      p.body.replaceChildren(el("span", { html: icon("table", 28, "", 1.4) }), el("span", {}, "Database " + fileTitle(file) + (n.subpath ? " · " + n.subpath.replace(/^#/, "") : "")));
    } else if (kind === "canvas") {
      p.body.className = "cv-body cv-canvasbody";
      if (!p.body.firstChild) p.body.textContent = "Loading…";
      loadThumb(file).then((c) => {
        if (nodeEls.get(n.id) !== e || e._key.split("|")[1] !== file + "#" + (n.subpath || "")) return;
        if (!c) { p.body.className = "cv-body cv-missing"; p.body.replaceChildren(el("span", {}, "Can't read " + file)); return; }
        p.body.replaceChildren(thumbnail(c));
      });
    } else {
      p.body.className = "cv-body cv-filebody";
      p.body.replaceChildren(el("span", {}, file));
    }
  }

  const isGraph = (n) => !!(n.quartz && typeof n.quartz === "object" && n.quartz.kind === "graph");

  // ---- live cards: the editor, the database and the graph of a file card --------------------------------------------

  /** "note", "base" or "graph" for a file card that can be made live, else "". */
  function liveKind(n) {
    if (n.type !== "file" || typeof n.file !== "string") return "";
    const node = state.files.get(n.file);
    if (!node) return "";
    const k = fileKind(node.ext);
    if (k === "base") return "base";
    if (k === "md") return isGraph(n) ? "graph" : embed ? "" : "note"; // no editors inside the embed of a note
    return "";
  }

  function scheduleLive() {
    if (liveFrame || !shownNow()) return;
    liveFrame = requestAnimationFrame(() => { liveFrame = 0; refreshLive(); });
  }

  /** Makes the cards that are in sight and big enough live, unmakes the others, at most LIVE_MAX of each kind. */
  function refreshLive() {
    if (!shownNow() || container.hidden || !view.clientWidth) return;
    const vw = view.clientWidth;
    const vh = view.clientHeight;
    const want = [];
    for (const n of nodes()) {
      const k = liveKind(n);
      if (!k || vp.z < LIVE_MIN_ZOOM[k]) continue;
      const x0 = vp.x + n.x * vp.z;
      const y0 = vp.y + n.y * vp.z;
      const x1 = x0 + n.width * vp.z;
      const y1 = y0 + n.height * vp.z;
      if (x1 < -LIVE_MARGIN || y1 < -LIVE_MARGIN || x0 > vw + LIVE_MARGIN || y0 > vh + LIVE_MARGIN) continue;
      want.push({ n, k, d: Math.hypot((x0 + x1) / 2 - vw / 2, (y0 + y1) / 2 - vh / 2) });
    }
    want.sort((a, b) => a.d - b.d);
    const used = { note: 0, base: 0, graph: 0 };
    const keep = new Set();
    for (const w of want) {
      const active = editing && editing.id === w.n.id;
      if (used[w.k] >= LIVE_MAX[w.k] && !active) continue;
      used[w.k]++;
      keep.add(w.n.id);
    }
    if (editing) keep.add(editing.id);
    for (const id of [...lives.keys()]) if (!keep.has(id)) unmountLive(id);
    for (const w of want) if (keep.has(w.n.id) && !lives.has(w.n.id)) mountLive(w.n, w.k);
  }

  async function mountLive(n, kind) {
    const e = nodeEls.get(n.id);
    if (!e || !e._parts.card || lives.has(n.id)) return;
    const host = el("div.cv-live.cv-live-" + kind, { "data-kind": kind });
    host.inert = true;
    const rec = { kind, host, inst: null, detach: null, gone: false, view: null };
    lives.set(n.id, rec);
    e._parts.card.append(host);
    try {
      const fresh = () => (doc && byId(n.id)) || n;
      if (kind === "note") {
        const r = await attachNoteCard(n.file, host, { subpath: n.subpath, gone: () => rec.gone });
        if (!r) return;
        rec.view = r.view;
        rec.detach = r.detach;
        if (rec.gone) { r.detach(); return; }
      } else if (kind === "base") {
        host.classList.add("base-view", "bv-embed");
        const inst = createBaseView(host, { paneIndex, embed: { view: String(n.subpath || "").replace(/^#/, ""), onOpen: (ev) => openNode(fresh(), ev), onSize: () => {} } });
        rec.inst = inst;
        rec.detach = () => inst.destroy();
        await inst.show(n.file);
      } else {
        const pin = {
          note: n.file,
          depth: clamp(Math.round(Number(n.quartz.depth) || 1), 1, 3),
          onDepth: (d) => {
            const cur = fresh();
            change(() => { cur.quartz = { ...cur.quartz, depth: d }; });
          },
        };
        const inst = createGraphView(host, { mode: "local", paneIndex, pin });
        rec.inst = inst;
        rec.detach = () => inst.destroy();
        inst.show();
      }
      if (rec.gone) return;
      e.classList.add("has-live");
    } catch (err) {
      unmountLive(n.id);
    }
  }

  function unmountLive(id, { refill = true } = {}) {
    const rec = lives.get(id);
    if (!rec) return;
    lives.delete(id);
    rec.gone = true;
    if (editing && editing.id === id) endEditing(true);
    // What the card shows statically from now on is what the editor had (the note may not be open anywhere else).
    const file = byIdSafe(id) && byIdSafe(id).file;
    if (rec.view && file) {
      previews.set(file, Promise.resolve(rec.view.state.doc.toString()));
      bus.dispatchEvent(new CustomEvent("preview", { detail: { path: file } }));
    }
    try { if (rec.inst && rec.inst.hide) rec.inst.hide(); if (rec.detach) rec.detach(); } catch (err) { /* the view is gone anyway */ }
    rec.host.remove();
    const e = nodeEls.get(id);
    if (e) e.classList.remove("has-live", "cv-active");
    const n = refill && doc ? byId(id) : null;
    if (n && e) fillNode(n, true); // the static preview, with what was typed
  }

  /** Double-click or Enter on a live card: it takes the keyboard (Esc gives it back). */
  function activateLive(n) {
    const rec = lives.get(n.id);
    const e = nodeEls.get(n.id);
    if (!rec || !e || !e.classList.contains("has-live")) return false;
    if (editing && editing.id === n.id) return true;
    endEditing(true);
    rec.host.inert = false;
    e.classList.add("cv-active");
    editing = {
      id: n.id,
      close: () => {
        if (!editing || editing.id !== n.id) return;
        editing = null;
        rec.host.inert = true;
        e.classList.remove("cv-active");
        if (rec.gone) return;
        if (document.activeElement && rec.host.contains(document.activeElement)) document.activeElement.blur();
        view.focus({ preventScroll: true });
      },
    };
    if (rec.view) rec.view.focus();
    else (rec.host.querySelector("canvas, input, button, [tabindex]") || rec.host).focus?.({ preventScroll: true });
    return true;
  }

  function syncNodes() {
    const live = new Set(nodes().map((n) => n.id));
    for (const [id, e] of nodeEls) if (!live.has(id)) { unmountLive(id, { refill: false }); e.remove(); nodeEls.delete(id); }
    for (const n of nodes()) applyNode(n);
  }

  // ---- rendering the edges -------------------------------------------------------------------------------------

  function edgeGeometryOf(edge) {
    if (!edge) return null;
    const a = byId(edge.fromNode);
    const b = byId(edge.toNode);
    return a && b ? M.edgeGeometry(edge, a, b) : null;
  }

  function applyEdge(edge) {
    let p = edgeEls.get(edge.id);
    const g = edgeGeometryOf(edge);
    if (!g) { if (p) { p.g.remove(); edgeEls.delete(edge.id); } return; }
    if (!p) {
      p = {
        g: svgEl("g", { class: "cv-edge", "data-id": edge.id }),
        hit: svgEl("path", { class: "cv-edge-hit" }),
        line: svgEl("path", { class: "cv-edge-line" }),
        from: svgEl("path", { class: "cv-edge-arrow" }),
        to: svgEl("path", { class: "cv-edge-arrow" }),
        pill: svgEl("rect", { class: "cv-edge-pill", rx: 11, ry: 11 }),
        label: svgEl("text", { class: "cv-edge-label", "text-anchor": "middle", "dominant-baseline": "central" }),
      };
      p.g.append(p.hit, p.line, p.from, p.to, p.pill, p.label);
      edgesSvg.insertBefore(p.g, tempPath);
      edgeEls.set(edge.id, p);
    }
    const look = g.look;
    p.hit.setAttribute("d", g.d);
    p.line.setAttribute("d", g.d);
    const dash = M.dashOf(look.style, look.width);
    if (dash) p.line.setAttribute("stroke-dasharray", dash); else p.line.removeAttribute("stroke-dasharray");
    p.line.setAttribute("stroke-linecap", look.style === "dotted" ? "round" : "butt");
    p.g.style.setProperty("--ew", look.width + "px");
    const ends = M.endsOf(edge);
    const size = Math.max(10, 7 + look.width * 2);
    p.to.setAttribute("d", ends.to ? M.arrowPath(g.to.tip, g.to.dx, g.to.dy, size) : "");
    p.from.setAttribute("d", ends.from ? M.arrowPath(g.from.tip, g.from.dx, g.from.dy, size) : "");
    const css = M.colorOf(edge.color);
    p.g.style.setProperty("--cv-c", css || "");
    p.g.classList.toggle("colored", !!css);
    const text = typeof edge.label === "string" ? edge.label : "";
    const at = g.pointAt(look.labelAt);
    p.label.textContent = text;
    p.label.setAttribute("x", String(at.x));
    p.label.setAttribute("y", String(at.y));
    p.pill.style.display = p.label.style.display = text ? "" : "none";
    if (text) {
      let w = text.length * 7 + 18;
      try { const bb = p.label.getBBox(); if (bb.width > 1) w = bb.width + 18; } catch (err) { /* not laid out yet: the estimate does */ }
      p.pill.setAttribute("x", String(at.x - w / 2));
      p.pill.setAttribute("y", String(at.y - 11));
      p.pill.setAttribute("width", String(w));
      p.pill.setAttribute("height", "22");
    }
    scheduleMini();
  }

  function syncEdges() {
    const live = new Set(edges().map((e) => e.id));
    for (const [id, p] of edgeEls) if (!live.has(id)) { p.g.remove(); edgeEls.delete(id); }
    for (const e of edges()) applyEdge(e);
  }

  // ---- rendering the drawings ------------------------------------------------------------------------------------------------

  const colorOfDrawing = (d) => M.colorOf(d.color) || "var(--text)";

  function applyDrawingPos(d, p) {
    p.g.setAttribute("transform", `translate(${d.x} ${d.y})`);
    scheduleMini();
  }

  function applyDrawing(d) {
    let p = drawEls.get(d.id);
    if (!p) {
      p = {
        g: svgEl("g", { class: "cv-draw", "data-id": d.id }),
        box: svgEl("rect", { class: "cv-draw-box" }),
        hit: svgEl("path", { class: "cv-draw-hit" }),
        line: svgEl("path", { class: "cv-draw-line" }),
        arrow: svgEl("path", { class: "cv-draw-arrow" }),
      };
      p.g.append(p.box, p.line, p.arrow, p.hit);
      drawingsSvg.insertBefore(p.g, liveStroke);
      drawEls.set(d.id, p);
    }
    applyDrawingPos(d, p);
    const path = M.strokeD(d.points);
    const c = colorOfDrawing(d);
    p.hit.setAttribute("d", path);
    p.hit.style.setProperty("--w", d.width + "px");
    p.line.setAttribute("d", path);
    p.line.style.stroke = c;
    p.line.style.strokeWidth = d.width + "px";
    p.g.classList.toggle("hl", d.tool === "highlighter");
    p.arrow.setAttribute("d", d.tool === "arrow" ? M.drawingArrow(d) : "");
    p.arrow.style.fill = c;
    p.box.setAttribute("width", String(d.w));
    p.box.setAttribute("height", String(d.h));
  }

  function syncDrawings() {
    const list = drawingList().filter(M.validDrawing);
    const live = new Set(list.map((d) => d.id));
    for (const [id, p] of drawEls) if (!live.has(id)) { p.g.remove(); drawEls.delete(id); }
    for (const d of list) applyDrawing(d);
  }

  /** Puts a card or a drawing at its place (during a drag). */
  function placeItem(m) {
    const ne = nodeEls.get(m.id);
    if (ne) { applyGeometry(m, ne); return; }
    const de = drawEls.get(m.id);
    if (de) applyDrawingPos(m, de);
  }

  function edgesOf(ids) {
    return edges().filter((e) => ids.has(e.fromNode) || ids.has(e.toNode));
  }

  function renderAll() {
    if (!shownNow()) return;
    syncNodes();
    syncEdges();
    syncDrawings();
    hint.hidden = nodes().length > 0 || drawingList().length > 0;
    markSelection();
    scheduleLive();
    scheduleMini();
  }

  // ---- changing the canvas ---------------------------------------------------------------------------------------

  /** Runs `fn` as one undoable change and saves afterwards. */
  function change(fn) {
    if (anim) anim.finish();
    history.push(snapshot());
    fn();
    renderAll();
    scheduleSave();
  }

  function restore(snap) {
    const [ns, es, ds = []] = JSON.parse(snap);
    doc.nodes = ns;
    doc.edges = es;
    M.setDrawings(doc, ds);
    pruneSelection();
    renderAll();
    scheduleSave();
  }

  function undo() {
    if (anim) anim.finish();
    const s = history.undo(snapshot());
    if (s !== null) restore(s);
  }

  function redo() {
    if (anim) anim.finish();
    const s = history.redo(snapshot());
    if (s !== null) restore(s);
  }

  function freeSpot(x, y) {
    while (nodes().some((n) => n.x === x && n.y === y)) { x += M.GRID; y += M.GRID; }
    return { x, y };
  }

  function addNode(props, { select = true, at } = {}) {
    const c = at || viewCenter();
    const w = props.width ?? 250;
    const h = props.height ?? 60;
    const pos = freeSpot(sn(c.x - w / 2), sn(c.y - h / 2));
    const n = { id: M.newId(), x: pos.x, y: pos.y, width: w, height: h, ...props };
    n.width = w;
    n.height = h;
    if (props.x !== undefined) { n.x = props.x; n.y = props.y; }
    change(() => { doc.nodes.push(n); });
    if (select) selectNodes([n.id]);
    return n;
  }

  function addText(at) {
    const n = addNode({ type: "text", text: "" }, { at });
    editNode(n);
    return n;
  }

  function addNote() { pickAndAdd("note"); }

  function addFile(p, at) {
    const node = state.files.get(p);
    if (!node || node.kind === "folder" || p === path) return null;
    const kind = fileKind(node.ext);
    const size = kind === "image" ? { width: 320, height: 240 } : kind === "md" ? { width: 400, height: 300 }
      : kind === "base" ? { width: 560, height: 360 } : kind === "canvas" ? { width: 360, height: 240 } : { width: 260, height: 80 };
    return addNode({ type: "file", file: p, ...size }, { at });
  }

  /** Makes a note right away ("Untitled", numbered when taken; in the canvas's note folder, by default the canvas's own folder),
   *  puts it on the canvas as a note card at `at` and lets the name be typed in the card's title. Enter (or Esc to keep
   *  "Untitled") then goes on to typing in the note itself. */
  async function newNoteCard(at) {
    const target = at || viewCenter();
    const mine = path;
    const q = quartzOf();
    const folder = typeof q.noteFolder === "string" ? q.noteFolder : dirName(mine || "");
    let res;
    try {
      res = await request("note.create", { folder, text: "" });
    } catch (e) {
      toast("Could not create the note: " + e.message);
      return;
    }
    setTree(res.tree);
    if (path !== mine || !doc) return;
    const n = addFile(res.path, target);
    if (!n) return;
    selectNodes([n.id]);
    renameCard(n);
  }

  /** Renames the file of a file card in the card's title, without a dialog. */
  function renameCard(n) {
    if (!n || n.type !== "file" || typeof n.file !== "string" || !state.files.has(n.file)) return;
    if (cardRename) cardRename.field.cancel();
    const id = n.id;
    const field = renameField(n.file, {
      onEnd: () => {
        if (!cardRename || cardRename.field !== field) return;
        cardRename = null;
        const cur = byIdSafe(id);
        if (!cur) return;
        fillNode(cur, true);
        // Then the note itself: its live editor mounts on the next frames.
        let tries = 0;
        const tryLive = () => { const c = byIdSafe(id); if (!c || cardRename) return; if (!activateLive(c) && ++tries < 20) setTimeout(tryLive, 50); };
        setTimeout(tryLive, 50);
      },
    });
    cardRename = { id, field };
    fillNode(n, true);
    field.focus();
  }

  /** Puts the rename field into the head of the card being renamed (fillFile calls it after every fill). */
  function placeCardRename(n, p) {
    if (!cardRename || cardRename.id !== n.id || cardRename.field.done) return;
    const title = p.head.querySelector(".cv-title");
    const wrap = el("span.ren-wrap", {}, cardRename.field.input, cardRename.field.err);
    if (title) title.replaceWith(wrap); else p.head.append(wrap);
    p.head.hidden = false;
    requestAnimationFrame(() => { if (cardRename && cardRename.id === n.id) cardRename.field.focus(false); });
  }

  function addGraph(p, at) {
    if (!state.files.has(p)) return null;
    return addNode({ type: "file", file: p, width: 380, height: 320, quartz: { kind: "graph", depth: 1 } }, { at });
  }

  /** Picks a file of one kind from the switcher and adds it as a card. */
  function pickAndAdd(what, at) {
    const spec = {
      note: { placeholder: "Add a note to the canvas…", accept: () => true, add: addFile },
      base: { placeholder: "Add a database to the canvas…", accept: (f) => fileKind(f.ext) === "base", add: addFile },
      canvas: { placeholder: "Add a canvas to the canvas…", accept: (f) => fileKind(f.ext) === "canvas" && f.path !== path, add: addFile },
      graph: { placeholder: "Local graph of which note?", accept: (f) => fileKind(f.ext) === "md", add: addGraph },
    }[what];
    openSwitcher({ placeholder: spec.placeholder, accept: spec.accept, onPick: (p) => { spec.add(p, at); view.focus({ preventScroll: true }); } });
  }

  function addMenuItems(at) {
    return [
      { label: "Text card", run: () => addText(at) },
      { label: "New note", keys: "N", run: () => newNoteCard(at) },
      { label: "Existing note…", run: () => pickAndAdd("note", at) },
      { label: "Database…", run: () => pickAndAdd("base", at) },
      { label: "Local graph of a note…", run: () => pickAndAdd("graph", at) },
      { label: "Canvas…", run: () => pickAndAdd("canvas", at) },
      { label: "Link card", run: () => addLink("", at) },
      { sep: true },
      { label: "Rectangle", run: () => addShape("rect", at) },
      { label: "Ellipse", run: () => addShape("ellipse", at) },
      { label: "Diamond", run: () => addShape("diamond", at) },
      { sep: true },
      { label: "Group", run: addGroup },
    ];
  }

  /** A shape card (a text card drawn as a rectangle, ellipse or diamond; its text is centred). */
  function addShape(shape, at, box) {
    const c = at || viewCenter();
    const w = box ? box.w : 180;
    const h = box ? box.h : 110;
    const n = { id: M.newId(), type: "text", text: "", x: box ? box.x : sn(c.x - w / 2), y: box ? box.y : sn(c.y - h / 2), width: w, height: h, quartz: { shape } };
    if (drawCfg.color) n.color = drawCfg.color;
    change(() => { doc.nodes.push(n); });
    selectNodes([n.id]);
    editNode(n);
    return n;
  }

  function addLink(url, at) {
    const n = addNode({ type: "link", url: url || "", width: 300, height: 100 }, { at });
    if (!url) editNode(n);
    return n;
  }

  function addGroup() {
    const picked = nodes().filter((n) => sel.has(n.id));
    let box;
    if (picked.length) {
      const b = M.bounds(picked);
      box = { x: b.x - 40, y: b.y - 40, w: b.w + 80, h: b.h + 80 };
    } else {
      const c = viewCenter();
      box = { x: M.snap(c.x - 200), y: M.snap(c.y - 150), w: 400, h: 300 };
    }
    const g = { id: M.newId(), type: "group", x: box.x, y: box.y, width: box.w, height: box.h, label: "Group" };
    change(() => { doc.nodes.push(g); });
    selectNodes([g.id]);
    editNode(g);
  }

  function setColor(c) {
    if (!sel.size && !selEdges.size) return;
    change(() => {
      const targets = [...selectedEdges(), ...[...sel].map(itemOf).filter(Boolean)];
      for (const o of targets) { if (c) o.color = c; else delete o.color; }
    });
  }

  function deleteSelection() {
    if (!sel.size && !selEdges.size) return;
    change(() => {
      doc.nodes = nodes().filter((n) => !sel.has(n.id));
      doc.edges = edges().filter((e) => !selEdges.has(e.id) && !sel.has(e.fromNode) && !sel.has(e.toNode));
      if (drawingList().some((d) => sel.has(d && d.id))) M.setDrawings(doc, drawingList().filter((d) => !(d && sel.has(d.id))));
    });
    sel.clear();
    selEdges.clear();
    markSelection();
  }

  function duplicateSelection() {
    const picked = nodes().filter((n) => sel.has(n.id));
    const drawn = drawingList().filter((d) => d && sel.has(d.id));
    if (!picked.length && !drawn.length) return;
    const ids = new Map();
    const copies = picked.map((n) => {
      const c = JSON.parse(JSON.stringify(n));
      ids.set(n.id, c.id = M.newId());
      c.x += 40;
      c.y += 40;
      return c;
    });
    const drawCopies = drawn.map((d) => ({ ...JSON.parse(JSON.stringify(d)), id: M.newId(), x: d.x + 40, y: d.y + 40 }));
    const links = edges().filter((e) => ids.has(e.fromNode) && ids.has(e.toNode)).map((e) => ({ ...JSON.parse(JSON.stringify(e)), id: M.newId(), fromNode: ids.get(e.fromNode), toNode: ids.get(e.toNode) }));
    change(() => {
      doc.nodes.push(...copies);
      doc.edges.push(...links);
      if (drawCopies.length) M.setDrawings(doc, [...drawingList(), ...drawCopies]);
    });
    selectNodes([...copies, ...drawCopies].map((c) => c.id));
  }

  function addEdge(from, fromSide, to, toSide) {
    if (from === to) return null;
    if (edges().some((e) => e.fromNode === from && e.toNode === to && (e.fromSide || "") === fromSide && (e.toSide || "") === toSide)) return null;
    const edge = { id: M.newId(), fromNode: from, fromSide, toNode: to, toSide };
    change(() => { doc.edges.push(edge); });
    selectEdge(edge.id);
    return edge;
  }

  function nudge(dx, dy) {
    const moving = movingSet([...sel].map(itemOf).filter(Boolean));
    if (!moving.length) return;
    change(() => { for (const n of moving) { n.x += dx; n.y += dy; } });
  }

  /** The cards and drawings that move when `picked` is dragged: these, and what lies inside any group among them. */
  function movingSet(picked) {
    const out = new Set(picked);
    for (const g of picked) {
      if (g.type !== "group") continue;
      for (const m of M.groupMembers(nodes(), g)) out.add(m);
      const box = M.boxOf(g);
      for (const d of drawingList()) if (M.validDrawing(d) && M.contains(box, M.boxOf(d))) out.add(d);
    }
    return [...out];
  }

  // ---- layout: snap, align, distribute, tidy up, auto-layout -------------------------------------------------------------

  function setSnap(on) {
    if (!doc) return;
    const q = { ...quartzOf() };
    if (on) delete q.snap; else q.snap = false;
    if (Object.keys(q).length) doc.quartz = q; else delete doc.quartz;
    markSelection();
    scheduleSave();
  }

  /** The selected cards, without those that lie inside a selected group (they move with it). */
  function topSelection() {
    const picked = nodes().filter((n) => sel.has(n.id));
    const inside = new Set();
    for (const g of picked) if (g.type === "group") for (const m of M.groupMembers(nodes(), g)) inside.add(m);
    return picked.filter((n) => !inside.has(n));
  }

  /** Where every card ends up when `moves` (card -> {x, y}) is applied: a group takes the cards inside it along. */
  function withMembers(moves) {
    const out = new Map();
    for (const [n, p] of moves) {
      out.set(n, p);
      if (n.type !== "group") continue;
      for (const m of M.groupMembers(nodes(), n)) if (!moves.has(m)) out.set(m, { x: m.x + p.x - n.x, y: m.y + p.y - n.y });
    }
    return out;
  }

  function finishMoves(final) {
    for (const [n, p] of final) { n.x = p.x; n.y = p.y; }
  }

  /** Applies new positions as one undoable change, gliding there when `glide`. */
  function moveCards(moves, { glide = false } = {}) {
    const final = withMembers(moves);
    if (!final.size) return;
    if (anim) anim.finish();
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!glide || reduce) { change(() => finishMoves(final)); return; }
    const before = snapshot();
    history.push(before);
    const from = new Map([...final.keys()].map((n) => [n, { x: n.x, y: n.y }]));
    const ids = new Set([...final.keys()].map((n) => n.id));
    const t0 = performance.now();
    let raf = 0;
    const draw = (k) => {
      for (const [n, p] of final) {
        const f = from.get(n);
        n.x = Math.round(f.x + (p.x - f.x) * k);
        n.y = Math.round(f.y + (p.y - f.y) * k);
        const ne = nodeEls.get(n.id);
        if (ne) applyGeometry(n, ne);
      }
      for (const ed of edgesOf(ids)) applyEdge(ed);
      placeSeltools();
    };
    const finish = () => {
      cancelAnimationFrame(raf);
      anim = null;
      finishMoves(final);
      for (const n of final.keys()) { const ne = nodeEls.get(n.id); if (ne) applyGeometry(n, ne); }
      syncEdges();
      if (snapshot() === before) history.drop(); else scheduleSave();
      markSelection();
      scheduleLive();
    };
    const step = (now) => {
      const t = Math.min(1, (now - t0) / ANIM_MS);
      if (t >= 1) { finish(); return; }
      draw(1 - Math.pow(1 - t, 3));
      raf = requestAnimationFrame(step);
    };
    anim = { finish };
    raf = requestAnimationFrame(step);
  }

  function alignSel(mode) {
    const list = topSelection();
    if (list.length < 2) { toast("Select two or more cards to align."); return; }
    moveCards(L.align(list, mode));
  }

  function distributeSel(axis) {
    const list = topSelection();
    if (list.length < 3) { toast("Select three or more cards to distribute."); return; }
    moveCards(L.distribute(list, axis));
  }

  function tidySel() {
    const list = topSelection();
    if (list.length < 2) { toast("Select two or more cards to tidy up."); return; }
    moveCards(L.tidy(list), { glide: true });
  }

  /** Layers along the edges: the selection if there is one (two or more cards), else every card. A group and what it holds
   *  move as one box, so cards stay inside their group. */
  function autoLayout(dir) {
    const picked = topSelection();
    const scope = picked.length >= 2 ? picked : nodes();
    const groups = nodes().filter((n) => n.type === "group");
    const owner = new Map(); // card -> the group that holds it (the smallest)
    for (const g of groups) for (const m of M.groupMembers(nodes(), g)) {
      const cur = owner.get(m);
      if (!cur || g.width * g.height < cur.width * cur.height) owner.set(m, g);
    }
    const top = (n) => { let c = n; while (owner.has(c)) c = owner.get(c); return c; };
    const units = scope.filter((n) => !owner.has(n));
    const inScope = new Set(units.map((u) => u.id));
    const links = edges().map((e) => {
      const a = byId(e.fromNode);
      const b = byId(e.toNode);
      return a && b ? { from: top(a).id, to: top(b).id } : null;
    }).filter((l) => l && inScope.has(l.from) && inScope.has(l.to));
    if (units.length < 2) { toast("Nothing to lay out."); return; }
    moveCards(L.layered(units, links, dir), { glide: true });
  }

  const layoutItems = () => {
    const n = topSelection().length;
    const some = n >= 2;
    return [
      { label: "Align left", keys: "Alt+Shift+L", disabled: !some, run: () => alignSel("left") },
      { label: "Align centre", keys: "Alt+Shift+C", disabled: !some, run: () => alignSel("center") },
      { label: "Align right", keys: "Alt+Shift+R", disabled: !some, run: () => alignSel("right") },
      { label: "Align top", keys: "Alt+Shift+T", disabled: !some, run: () => alignSel("top") },
      { label: "Align middle", keys: "Alt+Shift+M", disabled: !some, run: () => alignSel("middle") },
      { label: "Align bottom", keys: "Alt+Shift+B", disabled: !some, run: () => alignSel("bottom") },
      { sep: true },
      { label: "Distribute horizontally", keys: "Alt+Shift+H", disabled: n < 3, run: () => distributeSel("h") },
      { label: "Distribute vertically", keys: "Alt+Shift+V", disabled: n < 3, run: () => distributeSel("v") },
      { label: "Tidy up", keys: "Alt+Shift+G", disabled: !some, run: tidySel },
      { sep: true },
      { label: "Auto-layout left to right", keys: "Alt+Shift+Y", run: () => autoLayout("LR") },
      { label: "Auto-layout top to bottom", keys: "Alt+Shift+U", run: () => autoLayout("TB") },
      { sep: true },
      { label: snapOn() ? "Turn off snap to grid" : "Turn on snap to grid", keys: "G", run: () => setSnap(!snapOn()) },
    ];
  };

  const LAYOUT_KEYS = {
    KeyL: () => alignSel("left"), KeyC: () => alignSel("center"), KeyR: () => alignSel("right"),
    KeyT: () => alignSel("top"), KeyM: () => alignSel("middle"), KeyB: () => alignSel("bottom"),
    KeyH: () => distributeSel("h"), KeyV: () => distributeSel("v"), KeyG: tidySel,
    KeyY: () => autoLayout("LR"), KeyU: () => autoLayout("TB"),
  };

  function menuUnder(button, items, label) {
    const r = button.getBoundingClientRect();
    openMenu(r.left, r.bottom + 4, items, { label });
  }

  // ---- smart guides ------------------------------------------------------------------------------------------------------

  function showGuides(gx, gy, moving) {
    guidesLayer.replaceChildren();
    const others = nodes().filter((o) => !moving.includes(o));
    const line = (cls, a, b, at) => guidesLayer.append(el("div.cv-guide." + cls, { style: cls === "v" ? `left:${at}px;top:${a}px;height:${b - a}px` : `top:${at}px;left:${a}px;width:${b - a}px` }));
    if (gx !== null) {
      const hit = others.filter((o) => [o.x, o.x + o.width / 2, o.x + o.width].some((v) => Math.abs(v - gx) < 0.5));
      const all = [...hit, ...moving];
      line("v", Math.min(...all.map((o) => o.y)), Math.max(...all.map((o) => o.y + M.hOf(o))), gx);
    }
    if (gy !== null) {
      const hit = others.filter((o) => [o.y, o.y + o.height / 2, o.y + o.height].some((v) => Math.abs(v - gy) < 0.5));
      const all = [...hit, ...moving];
      line("h", Math.min(...all.map((o) => o.x)), Math.max(...all.map((o) => o.x + M.wOf(o))), gy);
    }
  }

  function clearGuides() { guidesLayer.replaceChildren(); }

  /** The nudge that lines the box `b` (moved by mx, my) up with the edges or centres of other cards, within a few screen px. */
  function guideSnap(b, mx, my, others) {
    const thr = GUIDE_PX / vp.z;
    let gx = null;
    let gy = null;
    const xs = [b.x + mx, b.x + mx + b.w / 2, b.x + mx + b.w];
    const ys = [b.y + my, b.y + my + b.h / 2, b.y + my + b.h];
    for (const o of others) {
      for (const t of [o.x, o.x + o.width / 2, o.x + o.width]) for (const v of xs) { const d = t - v; if (Math.abs(d) <= thr && (gx === null || Math.abs(d) < Math.abs(gx.d))) gx = { d, at: t }; }
      for (const t of [o.y, o.y + o.height / 2, o.y + o.height]) for (const v of ys) { const d = t - v; if (Math.abs(d) <= thr && (gy === null || Math.abs(d) < Math.abs(gy.d))) gy = { d, at: t }; }
    }
    return { gx, gy };
  }

  // ---- editing text, labels and addresses ---------------------------------------------------------------------------

  function endEditing(commit = true) {
    if (editing) editing.close(commit);
  }

  /** An input over `host`; `commit(value)` is called when it is done (Esc, Enter, blur, Ctrl+Enter in a textarea). */
  function openEditor({ id, host, value, multiline, className, commit }) {
    endEditing(true);
    const input = el(multiline ? "textarea" : "input", { class: "cv-edit " + (className || ""), spellcheck: "false", "aria-label": "Edit" });
    input.value = value;
    let done = false;
    const close = (ok) => {
      if (done) return;
      done = true;
      editing = null;
      input.remove();
      commit(ok ? input.value : null);
      view.focus({ preventScroll: true });
    };
    editing = { id, close };
    host.append(input);
    input.addEventListener("blur", () => close(true));
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") { e.preventDefault(); close(true); }
      else if (e.key === "Enter" && (!multiline || e.ctrlKey || e.metaKey)) { e.preventDefault(); close(true); }
    });
    input.addEventListener("pointerdown", (e) => e.stopPropagation());
    input.addEventListener("dblclick", (e) => e.stopPropagation());
    input.focus();
    if (!multiline) input.select(); else input.setSelectionRange(value.length, value.length);
    return input;
  }

  function editNode(n) {
    const e = nodeEls.get(n.id);
    if (!e) return;
    if (n.type === "text") {
      const input = openEditor({
        id: n.id, host: e._parts.card, value: n.text || "", multiline: true, className: "cv-edit-text",
        commit: (v) => finishEdit(n, "text", v),
      });
      e.classList.add("editing");
      input.addEventListener("blur", () => e.classList.remove("editing"));
    } else if (n.type === "group") {
      openEditor({ id: n.id, host: e, value: n.label || "", className: "cv-edit-label", commit: (v) => finishEdit(n, "label", v) });
    } else if (n.type === "link") {
      openEditor({ id: n.id, host: e._parts.card, value: n.url || "", className: "cv-edit-url", commit: (v) => finishEdit(n, "url", v) });
    }
  }

  function finishEdit(n, field, value) {
    const e = nodeEls.get(n.id);
    if (value !== null && value !== (n[field] || "")) {
      change(() => { n[field] = value; });
    } else if (e) {
      fillNode(n, true);
    }
    if (e) e.classList.remove("editing");
  }

  function editEdgeLabel(edge) {
    const g = edgeGeometryOf(edge);
    if (!g) return;
    const input = openEditor({
      id: edge.id, host: nodesLayer, value: edge.label || "", className: "cv-edit-elabel",
      commit: (v) => {
        if (v === null || v === (edge.label || "")) return;
        change(() => { if (v) edge.label = v; else delete edge.label; });
      },
    });
    const at = g.pointAt(g.look.labelAt);
    input.style.left = at.x + "px";
    input.style.top = at.y + "px";
  }

  // ---- opening what a card points at ---------------------------------------------------------------------------------

  function openNode(n, e) {
    if (n.type === "link") { if (n.url) openExternal(n.url); return; }
    if (n.type !== "file" || !n.file) return;
    if (!state.files.has(n.file)) { toast("There is no file " + n.file); return; }
    const mine = paneIndex();
    const other = e && (e.ctrlKey || e.metaKey);
    if (other) {
      if (state.split) openFile(n.file, 1 - mine);
      else splitPane("right", n.file);
    } else if (n.subpath && /\.md$/i.test(n.file)) {
      gotoNote(n.file, n.subpath.startsWith("#^") ? { block: n.subpath.slice(2) } : { heading: n.subpath.replace(/^#/, "") });
    } else {
      openFile(n.file, mine);
    }
  }

  // ---- pointer input -------------------------------------------------------------------------------------------------

  /** Follows the pointer with window listeners until it is released. `move(e, dx, dy, moved)`, `up(e, moved)`. */
  function track(start, { move, up }) {
    const s = { x0: start.clientX, y0: start.clientY, moved: false };
    const onMove = (e) => {
      if (e.pointerId !== start.pointerId && e.pointerType !== "mouse") return;
      const dx = e.clientX - s.x0;
      const dy = e.clientY - s.y0;
      if (!s.moved && Math.abs(dx) + Math.abs(dy) < DRAG_PX) return;
      s.moved = true;
      move(e, dx, dy);
    };
    const end = (e) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      session = null;
      view.classList.remove("panning");
      up(e, s.moved);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    session = { end: () => end({}) };
  }

  function startPan(e, { clear = false } = {}) {
    const v0 = { ...vp };
    view.classList.add("panning");
    track(e, {
      move: (ev, dx, dy) => { vp = { ...v0, x: v0.x + dx, y: v0.y + dy }; applyViewport(); },
      up: (ev, moved) => { if (!moved && clear) { clearSelection(); markSelection(); } },
    });
  }

  function startRubber(e) {
    const vr = view.getBoundingClientRect();
    const base = new Set(e.ctrlKey || e.metaKey ? sel : []);
    track(e, {
      move: (ev) => {
        const x0 = Math.min(e.clientX, ev.clientX) - vr.left;
        const y0 = Math.min(e.clientY, ev.clientY) - vr.top;
        const w = Math.abs(ev.clientX - e.clientX);
        const h = Math.abs(ev.clientY - e.clientY);
        rubber.hidden = false;
        Object.assign(rubber.style, { left: x0 + "px", top: y0 + "px", width: w + "px", height: h + "px" });
        const a = toWorld(Math.min(e.clientX, ev.clientX), Math.min(e.clientY, ev.clientY));
        const b = toWorld(Math.max(e.clientX, ev.clientX), Math.max(e.clientY, ev.clientY));
        const box = { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
        const hit = nodes().filter((n) => (n.type === "group" ? M.contains(box, M.boxOf(n)) : M.intersects(box, M.boxOf(n)))).map((n) => n.id);
        for (const d of drawingList()) if (M.validDrawing(d) && M.intersects(box, M.boxOf(d))) hit.push(d.id);
        sel.clear();
        for (const id of [...base, ...hit]) sel.add(id);
        selEdges.clear();
        for (const ed of edges()) {
          const g = edgeGeometryOf(ed);
          if (g && g.mid.x >= box.x && g.mid.x <= box.x + box.w && g.mid.y >= box.y && g.mid.y <= box.y + box.h) selEdges.add(ed.id);
        }
        markSelection();
      },
      up: (ev, moved) => {
        rubber.hidden = true;
        if (!moved) { clearSelection(); markSelection(); }
      },
    });
  }

  function startNodeDrag(e, n) {
    const wasSel = sel.has(n.id);
    if (e.shiftKey) {
      if (wasSel) sel.delete(n.id); else sel.add(n.id);
      markSelection();
      if (!sel.has(n.id)) return;
    } else if (!wasSel) {
      selectNodes([n.id]);
    }
    const moving = movingSet([...sel].map(itemOf).filter(Boolean));
    const starts = new Map(moving.map((m) => [m, { x: m.x, y: m.y }]));
    const ids = new Set(moving.map((m) => m.id));
    const others = nodes().filter((o) => !ids.has(o.id));
    const box0 = M.bounds(moving.map((m) => ({ x: m.x, y: m.y, width: M.wOf(m), height: M.hOf(m) })));
    const before = snapshot();
    let pushed = false;
    track(e, {
      move: (ev, dx, dy) => {
        if (!pushed) { history.push(before); pushed = true; }
        let mx = dx / vp.z;
        let my = dy / vp.z;
        const s0 = starts.get(n) || { x: n.x, y: n.y };
        mx = sn(s0.x + mx, ev.altKey) - s0.x;
        my = sn(s0.y + my, ev.altKey) - s0.y;
        let gx = null;
        let gy = null;
        if (!ev.altKey && box0) {
          // Smart guides: line up with the edges and centres of the other cards (they win over the grid).
          const g = guideSnap(box0, mx, my, others);
          if (g.gx) { mx += g.gx.d; gx = g.gx.at; }
          if (g.gy) { my += g.gy.d; gy = g.gy.at; }
        }
        for (const [m, s] of starts) { m.x = s.x + mx; m.y = s.y + my; placeItem(m); }
        if (gx !== null || gy !== null) showGuides(gx, gy, moving); else clearGuides();
        for (const ed of edgesOf(ids)) applyEdge(ed);
        placeSeltools();
      },
      up: (ev, moved) => {
        clearGuides();
        if (moved) {
          if (snapshot() === before) history.drop(); else scheduleSave();
          markSelection();
          scheduleLive();
        } else if (!e.shiftKey && sel.size > 1) {
          selectNodes([n.id]);
        }
      },
    });
  }

  function startResize(e, n, dir) {
    selectNodes([n.id]);
    const s0 = { x: n.x, y: n.y, w: n.width, h: n.height };
    const before = snapshot();
    let pushed = false;
    track(e, {
      move: (ev, dx, dy) => {
        if (!pushed) { history.push(before); pushed = true; }
        const mx = dx / vp.z;
        const my = dy / vp.z;
        const sv = (v) => sn(v, ev.altKey);
        let { x, y, w, h } = s0;
        if (dir.includes("e")) w = Math.max(M.MIN_W, sv(s0.x + s0.w + mx) - s0.x);
        if (dir.includes("s")) h = Math.max(M.MIN_H, sv(s0.y + s0.h + my) - s0.y);
        if (dir.includes("w")) { const nx = Math.min(sv(s0.x + mx), s0.x + s0.w - M.MIN_W); w = s0.x + s0.w - nx; x = nx; }
        if (dir.includes("n")) { const ny = Math.min(sv(s0.y + my), s0.y + s0.h - M.MIN_H); h = s0.y + s0.h - ny; y = ny; }
        Object.assign(n, { x, y, width: w, height: h });
        applyGeometry(n, nodeEls.get(n.id));
        for (const ed of edgesOf(new Set([n.id]))) applyEdge(ed);
        placeSeltools();
      },
      up: (ev, moved) => {
        if (moved) { if (snapshot() === before) history.drop(); else scheduleSave(); scheduleLive(); }
      },
    });
  }

  function startConnect(e, n, side) {
    const p0 = M.anchor(n, side);
    let target = null;
    let tside = null;
    const clearTarget = () => { if (target) nodeEls.get(target.id)?.classList.remove("cv-target"); target = null; tside = null; };
    view.classList.add("connecting");
    track(e, {
      move: (ev) => {
        const w = toWorld(ev.clientX, ev.clientY);
        const under = document.elementFromPoint(ev.clientX, ev.clientY);
        const ne = under && under.closest ? under.closest(".cv-node") : null;
        const cand = ne && nodeEls.get(ne.dataset.id) === ne ? byId(ne.dataset.id) : null;
        clearTarget();
        if (cand && cand !== n) {
          target = cand;
          nodeEls.get(cand.id).classList.add("cv-target");
          // Let go in the middle of a card: the side that faces the one the edge comes from.
          const cx = cand.x + cand.width / 2;
          const cy = cand.y + cand.height / 2;
          const mid = Math.abs(w.x - cx) < cand.width * 0.2 && Math.abs(w.y - cy) < cand.height * 0.2;
          tside = mid ? M.sideToward(cand, p0.x, p0.y) : M.sideToward(cand, w.x, w.y);
        }
        const g = target ? M.curve(p0, side, M.anchor(target, tside), tside) : M.curve(p0, side, w, null);
        tempPath.setAttribute("d", g.d);
        tempPath.classList.add("on");
      },
      up: (ev, moved) => {
        view.classList.remove("connecting");
        tempPath.classList.remove("on");
        tempPath.setAttribute("d", "");
        const t = target;
        const ts = tside;
        clearTarget();
        if (t) addEdge(n.id, side, t.id, ts);
        else if (moved && Number.isFinite(ev.clientX)) dropEdgeOnEmpty(n, side, toWorld(ev.clientX, ev.clientY));
      },
    });
  }

  /** An edge let go on empty space (as in Obsidian): a new text card there, joined to the card the edge came from. */
  function dropEdgeOnEmpty(from, side, at) {
    const opp = { top: "bottom", bottom: "top", left: "right", right: "left" }[side];
    const w = 250;
    const h = 60;
    const px = sn(at.x);
    const py = sn(at.y);
    const x = opp === "left" ? px : opp === "right" ? px - w : px - w / 2;
    const y = opp === "top" ? py : opp === "bottom" ? py - h : py - h / 2;
    const card = { id: M.newId(), type: "text", text: "", x: sn(x), y: sn(y), width: w, height: h };
    const edge = { id: M.newId(), fromNode: from.id, fromSide: side, toNode: card.id, toSide: opp };
    change(() => { doc.nodes.push(card); doc.edges.push(edge); });
    selectNodes([card.id]);
    editNode(card);
  }

  /** Dragging the label of the selected edge slides it along the path (kept in the edge's quartz.labelAt). */
  function startLabelDrag(e, edge) {
    const before = snapshot();
    let pushed = false;
    track(e, {
      move: (ev) => {
        const g = edgeGeometryOf(edge);
        if (!g) return;
        if (!pushed) { history.push(before); pushed = true; }
        const w = toWorld(ev.clientX, ev.clientY);
        const t = g.nearestT(w.x, w.y);
        M.withQuartz(edge, "labelAt", Math.abs(t - 0.5) < 0.02 ? undefined : Math.round(t * 1000) / 1000);
        applyEdge(edge);
        placeSeltools();
      },
      up: (ev, moved) => { if (moved) { if (snapshot() === before) history.drop(); else scheduleSave(); } },
    });
  }

  // ---- the draw tools --------------------------------------------------------------------------------------------------------

  function setTool(t) {
    if (!editable && t !== "select") return;
    tool = t;
    if (t !== "select") { endEditing(true); clearSelection(); markSelection(); }
    view.classList.toggle("tooling", t !== "select");
    view.classList.toggle("tool-eraser", t === "eraser");
    drawbar.hidden = t === "select" || !editable;
    drawBtn.setAttribute("aria-pressed", String(t !== "select"));
    drawBtn.classList.toggle("on", t !== "select");
    for (const b of drawbar.querySelectorAll("[data-tool]")) b.setAttribute("aria-pressed", String(b.dataset.tool === t));
    refreshDrawBar();
  }

  function refreshDrawBar() {
    for (const b of drawbar.querySelectorAll("[data-dcolor]")) b.classList.toggle("on", b.dataset.dcolor === drawCfg.color);
    for (const b of drawbar.querySelectorAll("[data-dsize]")) b.setAttribute("aria-pressed", String(Number(b.dataset.dsize) === drawCfg.size));
  }

  /** The colour a new stroke gets: the chosen one (a highlighter is yellow unless one was chosen). */
  const strokeColor = (t) => drawCfg.color || (t === "highlighter" ? "3" : "");
  const strokeWidth = (t) => M.PEN_WIDTHS[drawCfg.size] * (t === "highlighter" ? M.HIGHLIGHTER_FACTOR : 1);

  function addDrawing(d) {
    change(() => { M.setDrawings(doc, [...drawingList(), d]); });
  }

  function startTool(e) {
    if (tool === "eraser") return startErase(e);
    if (tool === "pen" || tool === "highlighter") return startStroke(e);
    if (tool === "line" || tool === "arrow") return startLine(e);
    return startShape(e);
  }

  function showLive(t, abs) {
    liveStroke.setAttribute("d", M.strokeD(abs));
    liveStroke.style.stroke = M.colorOf(strokeColor(t)) || "var(--text)";
    liveStroke.style.strokeWidth = strokeWidth(t) + "px";
    liveStroke.classList.toggle("hl", t === "highlighter");
    liveStroke.classList.add("on");
  }

  function hideLive() {
    liveStroke.classList.remove("on");
    liveStroke.setAttribute("d", "");
  }

  function startStroke(e) {
    const t = tool;
    const first = toWorld(e.clientX, e.clientY);
    const pts = [[first.x, first.y]];
    showLive(t, [[first.x, first.y], [first.x + 0.01, first.y]]);
    track(e, {
      move: (ev) => {
        const w = toWorld(ev.clientX, ev.clientY);
        pts.push([w.x, w.y]);
        showLive(t, pts);
      },
      up: (ev, moved) => {
        hideLive();
        if (!moved) pts.push([first.x + 0.01, first.y]);
        else if (Number.isFinite(ev.clientX)) { const w = toWorld(ev.clientX, ev.clientY); pts.push([w.x, w.y]); }
        addDrawing(M.makeDrawing(t, strokeColor(t), strokeWidth(t), pts, clamp(1.2 / vp.z, 0.4, 4)));
      },
    });
  }

  function startLine(e) {
    const t = tool;
    const a = toWorld(e.clientX, e.clientY);
    let b = a;
    track(e, {
      move: (ev) => {
        const w = toWorld(ev.clientX, ev.clientY);
        b = ev.shiftKey ? snapAngle(a, w) : w;
        showLive(t, [[a.x, a.y], [b.x, b.y]]);
      },
      up: (ev, moved) => {
        hideLive();
        if (moved && Math.hypot(b.x - a.x, b.y - a.y) > 4) addDrawing(M.makeDrawing(t, strokeColor(t), strokeWidth(t), [[a.x, a.y], [b.x, b.y]]));
      },
    });
  }

  /** `to` moved to the nearest multiple of 45 degrees around `from` (Shift while drawing a line). */
  function snapAngle(from, to) {
    const len = Math.hypot(to.x - from.x, to.y - from.y);
    const ang = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / (Math.PI / 4)) * (Math.PI / 4);
    return { x: from.x + Math.cos(ang) * len, y: from.y + Math.sin(ang) * len };
  }

  function startShape(e) {
    const shape = tool;
    const a = toWorld(e.clientX, e.clientY);
    const vr = view.getBoundingClientRect();
    const boxOf = (ev) => {
      const b = toWorld(ev.clientX, ev.clientY);
      const x0 = sn(Math.min(a.x, b.x), ev.altKey);
      const y0 = sn(Math.min(a.y, b.y), ev.altKey);
      return { x: x0, y: y0, w: Math.max(M.MIN_W, sn(Math.max(a.x, b.x), ev.altKey) - x0), h: Math.max(M.MIN_H, sn(Math.max(a.y, b.y), ev.altKey) - y0) };
    };
    track(e, {
      move: (ev) => {
        const x0 = Math.min(e.clientX, ev.clientX) - vr.left;
        const y0 = Math.min(e.clientY, ev.clientY) - vr.top;
        rubber.hidden = false;
        rubber.classList.add("cv-ghost-" + shape);
        Object.assign(rubber.style, { left: x0 + "px", top: y0 + "px", width: Math.abs(ev.clientX - e.clientX) + "px", height: Math.abs(ev.clientY - e.clientY) + "px" });
      },
      up: (ev, moved) => {
        rubber.hidden = true;
        rubber.className = "cv-rubber";
        const b = moved && Number.isFinite(ev.clientX) ? boxOf(ev) : null;
        setTool("select");
        addShape(shape, a, b && b.w >= 40 && b.h >= 30 ? b : null);
      },
    });
  }

  function startErase(e) {
    const before = snapshot();
    let pushed = false;
    const at = (ev) => {
      if (!Number.isFinite(ev.clientX)) return;
      const w = toWorld(ev.clientX, ev.clientY);
      const tol = 6 / vp.z;
      const list = drawingList();
      const hit = list.filter((d) => M.validDrawing(d) && M.strokeDistance(d, w.x, w.y) <= d.width / 2 + tol);
      if (!hit.length) return;
      if (!pushed) { history.push(before); pushed = true; }
      const gone = new Set(hit.map((d) => d.id));
      M.setDrawings(doc, list.filter((d) => !gone.has(d && d.id)));
      pruneSelection();
      syncDrawings();
      scheduleSave();
    };
    at(e);
    track(e, { move: at, up: (ev) => { at(ev); markSelection(); } });
  }

  // Two fingers: pan and zoom together.
  function pinch() {
    const pts = [...touches.values()];
    return { cx: (pts[0].x + pts[1].x) / 2, cy: (pts[0].y + pts[1].y) / 2, d: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) };
  }

  view.addEventListener("pointerdown", (e) => {
    if (!shownNow()) return;
    if (e.pointerType === "touch") {
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) {
        if (session) session.end();
        let last = pinch();
        const move = (ev) => {
          if (!touches.has(ev.pointerId)) return;
          touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
          if (touches.size < 2) return;
          const now = pinch();
          vp = { ...vp, x: vp.x + now.cx - last.cx, y: vp.y + now.cy - last.cy };
          zoomAt(now.d / (last.d || 1), now.cx, now.cy);
          last = now;
        };
        const end = (ev) => {
          touches.delete(ev.pointerId);
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", end);
          window.removeEventListener("pointercancel", end);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", end);
        window.addEventListener("pointercancel", end);
        return;
      }
    }
    if (e.target.closest("textarea, input")) return;
    const act = e.target.closest(".cv-live");
    if (act && !act.inert && e.button === 0) return; // working in a card: the editor or the table takes the mouse
    if (editing) endEditing(true);
    if (session) return;
    const t = e.target;
    if (e.button === 1 || (e.button === 0 && spaceDown)) { e.preventDefault(); startPan(e); return; }
    if (e.button !== 0) return;
    view.focus({ preventScroll: true });
    if (editable && tool !== "select") { e.preventDefault(); startTool(e); return; }
    if (!editable) {
      // Read-only: drag pans, Ctrl+click on a note card opens the note.
      const ne = t.closest(".cv-node");
      const n = ne ? byId(ne.dataset.id) : null;
      e.preventDefault();
      if (n && n.type === "file" && (e.ctrlKey || e.metaKey) && t.closest(".cv-card")) return openNode(n, e);
      if (t.closest(".cv-link-open")) return;
      startPan(e, { clear: true });
      return;
    }
    const ne = t.closest(".cv-node");
    const n = ne ? byId(ne.dataset.id) : null;
    if (n) {
      e.preventDefault();
      const handle = t.closest(".cv-handle");
      const rz = t.closest(".cv-rz");
      if (handle) return startConnect(e, n, handle.dataset.side);
      if (rz && sel.has(n.id) && sel.size === 1) return startResize(e, n, rz.dataset.dir);
      if (rz && !handle) return;
      if (t.closest(".cv-card, .cv-glabel, .cv-gedge")) {
        if (n.type === "file" && (e.ctrlKey || e.metaKey) && !e.shiftKey) { selectNodes([n.id]); return openNode(n, e); }
        return startNodeDrag(e, n);
      }
      return;
    }
    const de = t.closest(".cv-draw");
    if (de) {
      const d = drawById(de.dataset.id);
      if (d) { e.preventDefault(); startNodeDrag(e, d); return; }
    }
    const eg = t.closest(".cv-edge");
    if (eg) {
      e.preventDefault();
      const edge = edges().find((x) => x.id === eg.dataset.id);
      if (e.shiftKey) toggleEdge(eg.dataset.id);
      else if (edge && edge.label && t.closest(".cv-edge-label, .cv-edge-pill") && selEdges.size === 1 && selEdges.has(edge.id)) startLabelDrag(e, edge);
      else selectEdge(eg.dataset.id);
      return;
    }
    e.preventDefault();
    if (e.shiftKey) startRubber(e); else startPan(e, { clear: true });
  });

  view.addEventListener("click", (e) => {
    const a = e.target.closest && e.target.closest(".cv-link-open");
    if (a) {
      e.preventDefault();
      if (e.detail === 1) { const n = byId(a.closest(".cv-node").dataset.id); if (n && n.url) openExternal(n.url); }
    }
  });

  view.addEventListener("dblclick", (e) => {
    if (!shownNow() || e.target.closest("textarea, input, .cv-live:not([inert])")) return;
    if (!editable) {
      const ne = e.target.closest(".cv-node");
      const n = ne ? byId(ne.dataset.id) : null;
      if (n && n.type === "file" && e.target.closest(".cv-card")) { e.preventDefault(); openNode(n, e); }
      return;
    }
    if (tool !== "select") return;
    const t = e.target;
    const eg = t.closest(".cv-edge");
    if (eg) { e.preventDefault(); editEdgeLabel(edges().find((x) => x.id === eg.dataset.id)); return; }
    const ne = t.closest(".cv-node");
    const n = ne ? byId(ne.dataset.id) : null;
    if (n && t.closest(".cv-card, .cv-glabel, .cv-gedge")) {
      e.preventDefault();
      if (n.type === "file") { if (!(t.closest(".cv-head") || e.ctrlKey || e.metaKey) && activateLive(n)) return; openNode(n, e); } else editNode(n);
      return;
    }
    if (!n) {
      e.preventDefault();
      addText(toWorld(e.clientX, e.clientY));
    }
  });

  let lastPointer = null; // where the pointer last was over the canvas (world coordinates), for N
  view.addEventListener("pointermove", (e) => { if (doc) lastPointer = toWorld(e.clientX, e.clientY); });
  view.addEventListener("pointerleave", () => { lastPointer = null; });

  view.addEventListener("contextmenu", (e) => {
    if (!shownNow() || !editable || e.target.closest("textarea, input, .cv-live:not([inert])")) return;
    const ne = e.target.closest(".cv-node");
    const n = ne ? byId(ne.dataset.id) : null;
    const at = toWorld(e.clientX, e.clientY);
    const items = [];
    const de = e.target.closest(".cv-draw");
    const drawn = de ? drawById(de.dataset.id) : null;
    if (drawn) {
      if (!sel.has(drawn.id)) selectNodes([drawn.id]);
      items.push({ label: "Duplicate", run: duplicateSelection }, { label: "Delete", run: deleteSelection });
    } else if (n) {
      if (!sel.has(n.id)) selectNodes([n.id]);
      if (n.type === "file") items.push({ label: "Open", run: () => openNode(n) });
      if (n.type === "file" && liveKind(n) && nodeEls.get(n.id).classList.contains("has-live")) items.push({ label: liveKind(n) === "note" ? "Edit here" : "Use here", run: () => activateLive(n) });
      if (n.type === "file" && isGraph(n)) for (const d of [1, 2, 3]) items.push({ label: "Graph depth " + d, run: () => { change(() => { n.quartz = { ...n.quartz, depth: d }; }); const cur = byId(n.id); if (cur) fillNode(cur, true); } });
      if (n.type === "file" && state.split) items.push({ label: "Open in other pane", run: () => openNode(n, { ctrlKey: true }) });
      if (n.type === "file" && typeof n.file === "string" && state.files.has(n.file)) items.push({ label: "Rename", run: () => renameCard(n) }, moveToItem(n.file));
      if (n.type !== "file") items.push({ label: n.type === "group" ? "Rename group" : n.type === "link" ? "Edit address" : "Edit", run: () => editNode(n) });
      if (n.type === "text") items.push({ label: "Convert to note", run: () => convertToNote(n) });
      if (n.type === "group") items.push({ label: "Move earlier in the presentation", run: () => moveSlide(n, -1) }, { label: "Move later in the presentation", run: () => moveSlide(n, 1) });
      items.push({ label: "Duplicate", run: duplicateSelection }, { label: "Delete", run: deleteSelection });
      if (topSelection().length >= 2) items.push({ sep: true }, ...layoutItems());
    } else {
      items.push(
        { label: "New text card", run: () => addText(at) },
        { label: "New note", keys: "N", run: () => newNoteCard(at) },
        { label: "Add existing note…", run: () => pickAndAdd("note", at) },
        { label: "Add database…", run: () => pickAndAdd("base", at) },
        { label: "Add local graph…", run: () => pickAndAdd("graph", at) },
        { label: "Add canvas…", run: () => pickAndAdd("canvas", at) },
        { label: "New group", run: addGroup },
        { label: "Rectangle", run: () => addShape("rect", at) },
        { label: "Ellipse", run: () => addShape("ellipse", at) },
        { label: "Diamond", run: () => addShape("diamond", at) },
        { sep: true },
        ...layoutItems().filter((it) => it.sep || /Auto-layout|snap/.test(it.label)),
        { sep: true },
        { label: "Zoom to fit", keys: "Shift+1", run: () => fit() },
        { label: miniOn ? "Hide the minimap" : "Show the minimap", keys: "M", run: () => setMini(!miniOn) },
        { label: "Present", run: startPresent });
    }
    menuAt(e, items, { label: "Canvas menu" });
  });

  // Dragging a note or an image from the file tree (or a web address from elsewhere) onto the canvas.
  view.addEventListener("dragover", (e) => {
    if (!shownNow() || !editable || !e.dataTransfer || ![...e.dataTransfer.types].some((t) => t === "text/plain" || t === "text/uri-list")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    view.classList.add("drop");
  });
  view.addEventListener("dragleave", (e) => { if (!view.contains(e.relatedTarget)) view.classList.remove("drop"); });
  view.addEventListener("drop", (e) => {
    view.classList.remove("drop");
    if (!shownNow() || !editable || !e.dataTransfer) return;
    e.preventDefault();
    const text = (e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain") || "").trim();
    const at = toWorld(e.clientX, e.clientY);
    if (/^https?:\/\/\S+$/i.test(text)) { addLink(text, at); return; }
    const node = state.files.get(text);
    if (node && node.kind !== "folder") addFile(text, at);
  });

  view.addEventListener("paste", (e) => {
    if (!shownNow() || !editable || e.target.closest("textarea, input, .cv-live:not([inert])")) return;
    const text = ((e.clipboardData && e.clipboardData.getData("text/plain")) || "").trim();
    if (!text) return;
    e.preventDefault();
    if (/^https?:\/\/\S+$/i.test(text)) addLink(text);
    else addNode({ type: "text", text, width: 300, height: 120 });
  });

  // ---- keys and buttons --------------------------------------------------------------------------------------------

  view.addEventListener("keydown", (e) => {
    if (!shownNow()) return;
    if (e.target.closest("textarea, input")) return;
    const live = e.target.closest(".cv-live");
    if (live && !live.inert) {
      // Working in a card: its editor has the keys; Esc (when the editor did not use it) gives the canvas back.
      if (e.key === "Escape" && !e.defaultPrevented && editing) { e.preventDefault(); e.stopPropagation(); endEditing(true); }
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key;
    if (!editable) {
      // Only the keys that move the view.
      if (mod) return;
      if (key === "+" || key === "=") zoomAt(1.25);
      else if (key === "-" || key === "_") zoomAt(0.8);
      else if (key === "0" || e.code === "Digit0") zoomTo(1);
      else if (e.shiftKey && e.code === "Digit1") fit();
      else if (e.shiftKey && e.code === "Digit2") fitSelection();
      else return;
      e.preventDefault();
      return;
    }
    if (e.altKey && e.shiftKey && !mod && LAYOUT_KEYS[e.code]) { e.preventDefault(); LAYOUT_KEYS[e.code](); return; }
    if (key === " " && !mod) { spaceDown = true; view.classList.add("pan-ready"); e.preventDefault(); return; }
    let handled = true;
    if (mod && key.toLowerCase() === "z") (e.shiftKey ? redo : undo)();
    else if (mod && key.toLowerCase() === "y") redo();
    else if (mod && key.toLowerCase() === "d") duplicateSelection();
    else if (mod && key.toLowerCase() === "a") selectAll();
    else if (mod) handled = false;
    else if (key === "Delete" || key === "Backspace") deleteSelection();
    else if (key === "Escape") { if (tool !== "select") setTool("select"); else { clearSelection(); markSelection(); } }
    else if (key === "Enter" || key === "F2") {
      const n = sel.size === 1 && !selEdges.size ? byId([...sel][0]) : null;
      if (n && n.type !== "file") editNode(n); else if (n) { if (!e.ctrlKey && !e.metaKey && activateLive(n)) { /* typing goes into the card */ } else openNode(n, e); } else if (selEdges.size === 1 && !sel.size) editEdgeLabel(selectedEdges()[0]); else handled = false;
    }
    else if (key === "+" || key === "=") zoomAt(1.25);
    else if (key === "-" || key === "_") zoomAt(0.8);
    else if (key === "0" || e.code === "Digit0") zoomTo(1);
    else if (e.shiftKey && e.code === "Digit1") fit();
    else if (e.shiftKey && e.code === "Digit2") fitSelection();
    else if ((key === "g" || key === "G") && !e.altKey && !e.shiftKey) setSnap(!snapOn());
    else if ((key === "n" || key === "N") && !e.altKey && !e.shiftKey && editable) newNoteCard(lastPointer || viewCenter());
    else if ((key === "m" || key === "M") && !e.altKey && !e.shiftKey) setMini(!miniOn);
    else if (TOOL_KEYS[key.toLowerCase()] && !e.altKey && !e.shiftKey) setTool(TOOL_KEYS[key.toLowerCase()]);
    else if (key.startsWith("Arrow") && (sel.size || selEdges.size)) {
      const step = (e.shiftKey ? 10 : 1) * (e.altKey ? 1 : M.GRID / 2);
      nudge(key === "ArrowLeft" ? -step : key === "ArrowRight" ? step : 0, key === "ArrowUp" ? -step : key === "ArrowDown" ? step : 0);
    } else handled = false;
    if (handled) e.preventDefault();
  });
  view.addEventListener("keyup", (e) => {
    if (e.key === " ") { spaceDown = false; view.classList.remove("pan-ready"); }
  });
  view.addEventListener("blur", () => { spaceDown = false; view.classList.remove("pan-ready"); });

  const acts = {
    "add-text": () => addText(),
    "add-note": addNote,
    "add-link": () => addLink(""),
    "add-group": addGroup,
    draw: () => setTool(tool === "select" ? "pen" : "select"),
    shapes: () => menuUnder(bar.querySelector('[data-act="shapes"]'), [
      { label: "Rectangle", keys: "R", run: () => setTool("rect") },
      { label: "Ellipse", keys: "O", run: () => setTool("ellipse") },
      { label: "Diamond", keys: "D", run: () => setTool("diamond") },
      { sep: true },
      { label: "Line", keys: "L", run: () => setTool("line") },
      { label: "Arrow", keys: "A", run: () => setTool("arrow") },
    ], "Shapes and lines"),
    "export-menu": () => menuUnder(bar.querySelector('[data-act="export-menu"]'), exportItems(), "Export"),
    present: () => startPresent(),
    minimap: () => setMini(!miniOn),
    "edge-style": toggleEdgeStyle,
    "add-menu": () => menuUnder(bar.querySelector('[data-act="add-menu"]'), addMenuItems(), "Add to the canvas"),
    "layout-menu": () => menuUnder(bar.querySelector('[data-act="layout-menu"]'), layoutItems(), "Layout"),
    snap: () => setSnap(!snapOn()),
    undo, redo,
    "zoom-in": () => zoomAt(1.25),
    "zoom-out": () => zoomAt(0.8),
    "zoom-reset": () => zoomTo(1),
    "zoom-fit": () => fit(),
    "zoom-sel": fitSelection,
    duplicate: duplicateSelection,
    delete: deleteSelection,
  };
  for (const root of [bar, zoomBar, seltools, drawbar, estyle]) {
    root.addEventListener("pointerdown", (e) => { if (e.target.closest("button")) e.preventDefault(); });
    root.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b || b.disabled) return;
      if (b.dataset.tool) { setTool(b.dataset.tool); return; }
      if (b.dataset.dcolor !== undefined) { drawCfg.color = b.dataset.dcolor; refreshDrawBar(); return; }
      if (b.dataset.dsize !== undefined) { drawCfg.size = Number(b.dataset.dsize); refreshDrawBar(); return; }
      if (b.dataset.ecolor !== undefined) { styleEdges((ed) => { if (b.dataset.ecolor) ed.color = b.dataset.ecolor; else delete ed.color; }); return; }
      for (const attr of ["data-estyle", "data-epath", "data-efrom", "data-eto", "data-ewidth"]) if (b.hasAttribute(attr)) { setEdgeProp(attr, b.getAttribute(attr)); return; }
      if (b.dataset.color !== undefined) { setColor(b.dataset.color); return; }
      const fn = acts[b.dataset.act];
      if (fn) { fn(); if (!["add-note", "add-menu", "layout-menu", "shapes", "export-menu"].includes(b.dataset.act) && !editing) view.focus({ preventScroll: true }); }
    });
  }

  customColor.addEventListener("change", () => setColor(customColor.value));

  // ---- the events that change what a card shows -----------------------------------------------------------------------------

  const offs = [
    onEvent("note.changed", (d) => {
      if (path && d.path === path && !container.hidden) {
        chain.then(() => {
          if (d.mtime === mtime || !path) return;
          if (dirty) toast(`“${fileTitle(path)}” changed on disk and was reloaded.`, "warn");
          return load().then((ok) => { if (ok) { history.clear(); pruneSelection(); renderAll(); } });
        });
        return;
      }
      if (previews.has(d.path)) {
        previews.delete(d.path);
        bus.dispatchEvent(new CustomEvent("preview", { detail: { path: d.path } }));
      }
    }),
    on("tree", () => { if (shownNow() && !container.hidden) for (const n of nodes()) if (n.type === "file") fillNode(n, true); }),
  ];

  // ---- the minimap -----------------------------------------------------------------------------------------------------------

  function setMini(on, keep = true) {
    miniOn = !!on && !embed;
    if (keep) {
      miniDefault = miniOn;
      try { localStorage.setItem(MINI_KEY, miniOn ? "1" : "0"); } catch (e) { /* not kept */ }
    }
    mini.hidden = !miniOn || !shownNow();
    miniBtn.setAttribute("aria-pressed", String(miniOn));
    miniBtn.classList.toggle("on", miniOn);
    scheduleMini();
  }

  function scheduleMini() {
    if (miniFrame || !miniOn || !doc) return;
    miniFrame = requestAnimationFrame(() => { miniFrame = 0; renderMini(); });
  }

  /** The part of the canvas in view, in canvas units. */
  const viewWorldRect = () => ({ x: -vp.x / vp.z, y: -vp.y / vp.z, w: view.clientWidth / vp.z, h: view.clientHeight / vp.z });

  let miniViewRect = null;
  function renderMini() {
    if (!miniOn || !shownNow() || mini.hidden) return;
    const vr = viewWorldRect();
    const content = contentBoxes();
    const all = M.bounds([...content, { x: vr.x, y: vr.y, width: vr.w, height: vr.h }]);
    const pad = Math.max(all.w, all.h) * 0.06 + 10;
    const u = { x: all.x - pad, y: all.y - pad, w: all.w + pad * 2, h: all.h + pad * 2 };
    const k = Math.min(MINI_W / u.w, MINI_H / u.h);
    const ox = (MINI_W - u.w * k) / 2 - u.x * k;
    const oy = (MINI_H - u.h * k) / 2 - u.y * k;
    miniMap = { k, ox, oy };
    const kids = [];
    const rect = (cls, x, y, w, h, style) => {
      const r = svgEl("rect", { class: cls, x: x * k + ox, y: y * k + oy, width: Math.max(1.5, w * k), height: Math.max(1.5, h * k) });
      if (style) r.setAttribute("style", style);
      kids.push(r);
    };
    for (const n of nodes()) {
      const c = M.colorOf(n.color);
      rect(n.type === "group" ? "cv-mini-group" : "cv-mini-card", n.x, n.y, n.width, n.height, c ? `--c:${c}` : "");
    }
    for (const d of drawingList()) {
      if (!M.validDrawing(d)) continue;
      const path = svgEl("path", { class: "cv-mini-draw", d: M.strokeD(d.points), transform: `translate(${d.x * k + ox} ${d.y * k + oy}) scale(${k})` });
      path.style.stroke = colorOfDrawing(d);
      path.style.strokeWidth = Math.max(1, d.width * k) + "px";
      kids.push(path);
    }
    // The view rectangle is one element kept across renders, so it can be grabbed (and measured) while the rest redraws.
    if (!miniViewRect) miniViewRect = svgEl("rect", { class: "cv-mini-view" });
    miniViewRect.setAttribute("x", vr.x * k + ox);
    miniViewRect.setAttribute("y", vr.y * k + oy);
    miniViewRect.setAttribute("width", Math.max(1.5, vr.w * k));
    miniViewRect.setAttribute("height", Math.max(1.5, vr.h * k));
    kids.push(miniViewRect);
    miniSvg.replaceChildren(...kids);
  }

  function centerOn(wx, wy) {
    vp = { ...vp, x: view.clientWidth / 2 - wx * vp.z, y: view.clientHeight / 2 - wy * vp.z };
    applyViewport();
  }

  mini.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !miniMap) return;
    e.preventDefault();
    e.stopPropagation();
    const r = miniSvg.getBoundingClientRect();
    const at = (ev) => ({ x: (ev.clientX - r.left - miniMap.ox) / miniMap.k, y: (ev.clientY - r.top - miniMap.oy) / miniMap.k });
    const w0 = at(e);
    const vr = viewWorldRect();
    const inside = w0.x >= vr.x && w0.x <= vr.x + vr.w && w0.y >= vr.y && w0.y <= vr.y + vr.h;
    // Grabbing the rectangle keeps the grip; anywhere else the view jumps there (and can be dragged on from there).
    const off = inside ? { x: w0.x - (vr.x + vr.w / 2), y: w0.y - (vr.y + vr.h / 2) } : { x: 0, y: 0 };
    const keep = { ...miniMap };
    const go = (ev) => { const w = at(ev); centerOn(w.x - off.x, w.y - off.y); miniMap = keep; };
    go(e);
    const move = (ev) => go(ev);
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  });

  // ---- presentation ----------------------------------------------------------------------------------------------------------

  function slides() {
    return M.slideOrder(nodes());
  }

  /** Gives every group its place in the presentation (`quartz.order`), after moving `g` one step. */
  function moveSlide(g, step) {
    const list = slides();
    const i = list.indexOf(g);
    const j = i + step;
    if (i < 0 || j < 0 || j >= list.length) { toast(step < 0 ? "Already the first slide." : "Already the last slide."); return; }
    [list[i], list[j]] = [list[j], list[i]];
    change(() => { list.forEach((n, k) => M.withQuartz(n, "order", k + 1)); });
  }

  function startPresent() {
    if (embed || !shownNow() || pres) return;
    const list = slides();
    if (!list.length) { toast("Add groups to the canvas: each group is a slide."); return; }
    endEditing(true);
    setTool("select");
    clearSelection();
    markSelection();
    const counter = el("div.cv-present-count");
    const shield = el("div.cv-present", { tabindex: "-1", role: "dialog", "aria-label": "Presentation" }, counter,
      el("div.cv-present-hint", {}, "Arrow keys, Space or a click: next. Esc: leave."));
    pres = { list, i: 0, saved: { ...vp }, shield, counter };
    container.classList.add("cv-presenting");
    container.append(shield);
    const go = (i, animate = true) => {
      pres.i = clamp(i, 0, list.length - 1);
      const g = list[pres.i];
      counter.textContent = `${pres.i + 1} / ${list.length}`;
      const r = view.getBoundingClientRect();
      animateVp(frameOf({ x: g.x, y: g.y, w: g.width, h: g.height }, r, 56, 3), animate ? SLIDE_MS : 0);
    };
    pres.go = go;
    pres.onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key;
      if (k === "Escape") endPresent();
      else if ([" ", "ArrowRight", "ArrowDown", "PageDown", "Enter"].includes(k)) go(pres.i + 1);
      else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(k)) go(pres.i - 1);
      else if (k === "Home") go(0);
      else if (k === "End") go(list.length - 1);
      else if (k === "F5" || k === "F11") return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", pres.onKey, true);
    shield.addEventListener("click", (e) => go(pres.i + (e.shiftKey ? -1 : 1)));
    shield.addEventListener("contextmenu", (e) => { e.preventDefault(); go(pres.i - 1); });
    shield.addEventListener("wheel", (e) => { e.preventDefault(); }, { passive: false });
    requestAnimationFrame(() => { if (pres) go(0, false); });
    shield.focus({ preventScroll: true });
  }

  function endPresent() {
    if (!pres) return;
    const p = pres;
    pres = null;
    window.removeEventListener("keydown", p.onKey, true);
    if (vpAnim) vpAnim.cancel();
    p.shield.remove();
    container.classList.remove("cv-presenting");
    requestAnimationFrame(() => { vp = { ...p.saved }; applyViewport(); });
    view.focus({ preventScroll: true });
  }

  // ---- export ----------------------------------------------------------------------------------------------------------------

  function exportItems() {
    const some = sel.size > 0 || selEdges.size > 0;
    return [
      { label: "PNG image (2x)", run: () => exportAs("png", false) },
      { label: "SVG vector", run: () => exportAs("svg", false) },
      { sep: true },
      { label: "PNG of the selection", disabled: !some, run: () => exportAs("png", true) },
      { label: "SVG of the selection", disabled: !some, run: () => exportAs("svg", true) },
    ];
  }

  function themeColors() {
    const cs = getComputedStyle(container);
    const v = (name, fb) => cs.getPropertyValue(name).trim() || fb;
    return {
      bg: v("--bg", "#1E1F22"), card: v("--cv-card", v("--panel", "#191A1D")), text: v("--text", "#DCDDDE"), soft: v("--soft", "#C3C7CC"),
      border: v("--border", "#2E3035"), faint: v("--faint", "#6B7079"), edge: v("--cv-edge", v("--faint", "#6B7079")),
      font: getComputedStyle(view).fontFamily || "sans-serif",
    };
  }

  /** What an export shows for a card that is not plain text. */
  async function cardInfo(n) {
    if (n.type === "link") {
      let host = String(n.url || "");
      try { host = new URL(host).hostname.replace(/^www\./, "") || host; } catch (err) { /* as written */ }
      return { kind: "link", title: host || "Link", text: String(n.url || "") };
    }
    const file = typeof n.file === "string" ? n.file : "";
    const node = state.files.get(file);
    const title = fileTitle(file || "?") + (n.subpath ? " " + n.subpath : "");
    if (!node) return { kind: "missing", title, text: "File not found: " + file };
    const kind = fileKind(node.ext);
    if (kind === "image") return { kind: "image", title, image: await X.fileDataUrl(vaultUrl(file)) };
    if (kind === "md" && isGraph(n)) return { kind: "graph", title: "Graph · " + fileTitle(file), text: "Local graph of " + fileTitle(file) };
    if (kind === "md") {
      const text = openText(file) ?? (await loadPreview(file));
      return { kind: "md", title, text: stripFrontMatter(text || "").replace(/^\s+/, "") };
    }
    if (kind === "base") return { kind: "base", title: "Database · " + fileTitle(file), text: "Database " + fileTitle(file) };
    if (kind === "canvas") return { kind: "canvas", title: "Canvas · " + fileTitle(file), text: "Canvas " + fileTitle(file) };
    return { kind: "file", title, text: file };
  }

  /** Exports the canvas (or the selection) as "png" or "svg" and saves it through file.save_as. */
  async function exportAs(kind, selectionOnly = false) {
    if (!shownNow()) return;
    let ns;
    let es;
    let ds;
    if (selectionOnly) {
      const picked = movingSet([...sel].map(itemOf).filter(Boolean));
      const ids = new Set(picked.filter((o) => byId(o.id)).map((o) => o.id));
      ns = nodes().filter((n) => ids.has(n.id));
      ds = picked.filter((o) => !byId(o.id));
      es = edges().filter((e) => selEdges.has(e.id) || (ids.has(e.fromNode) && ids.has(e.toNode)));
      for (const e of es) for (const id of [e.fromNode, e.toNode]) { const n = byId(id); if (n && !ns.includes(n)) ns.push(n); }
    } else {
      ns = nodes().slice();
      es = edges().slice();
      ds = drawingList().filter(M.validDrawing);
    }
    const b = M.bounds([...ns, ...ds.map((d) => ({ x: d.x, y: d.y, width: d.w, height: d.h }))]);
    if (!b) { toast("There is nothing to export."); return; }
    const box = { x: b.x - X.EXPORT_PAD, y: b.y - X.EXPORT_PAD, w: b.w + X.EXPORT_PAD * 2, h: b.h + X.EXPORT_PAD * 2 };
    try {
      const out = await X.buildSvg({ nodes: ns, edges: es, drawings: ds, box, theme: themeColors(), info: cardInfo });
      const data = kind === "png" ? await X.svgToPngBase64(out.svg, out.width, out.height, 2) : X.textToBase64(out.svg);
      const name = fileTitle(path) + (selectionOnly ? " (selection)" : "") + "." + kind;
      const dir = dirName(path);
      const res = await request("file.save_as", { suggested_name: name, data_base64: data, vault_path: (dir ? dir + "/" : "") + name });
      if (res && res.saved) toast("Saved " + (res.path || name), "info");
    } catch (e) {
      toast("Could not export the canvas: " + e.message);
    }
  }

  // ---- cards <-> notes -------------------------------------------------------------------------------------------------------

  /** A text card becomes a note: its text moves into a new note, and the card turns into a note card with the same id, place and size
   *  (so its edges stay). One undo step on the canvas; the note stays. */
  async function convertToNote(n) {
    if (n.type !== "text") return;
    const text = typeof n.text === "string" ? n.text : "";
    const q = quartzOf();
    const folder = typeof q.noteFolder === "string" ? q.noteFolder : dirName(path);
    let res;
    try {
      res = await request("note.create", { folder, name: M.noteNameFrom(text), text });
    } catch (e) {
      toast("Could not create the note: " + e.message);
      return;
    }
    setTree(res.tree);
    const cur = byIdSafe(n.id);
    if (!cur || cur.type !== "text") { toast("The card is gone; the note " + res.path + " was made.", "info"); return; }
    change(() => {
      cur.type = "file";
      cur.file = res.path;
      delete cur.text;
      if (cur.quartz) M.withQuartz(cur, "shape", undefined);
    });
    toast("Moved the text into " + res.path, "info");
  }

  // ---- the part editor.js uses ----------------------------------------------------------------------------------------------

  function clearScene() {
    if (anim) anim.finish();
    for (const id of [...lives.keys()]) unmountLive(id, { refill: false });
    for (const e of nodeEls.values()) e.remove();
    nodeEls.clear();
    for (const p of edgeEls.values()) p.g.remove();
    edgeEls.clear();
    for (const p of drawEls.values()) p.g.remove();
    drawEls.clear();
    sel.clear();
    selEdges.clear();
    history.clear();
  }

  /** The group a `#label` in the embed names: the view fits it instead of the whole canvas. */
  function fitGroup(label) {
    const want = String(label || "").trim().toLowerCase();
    const g = want && nodes().find((n) => n.type === "group" && String(n.label || "").trim().toLowerCase() === want);
    fit(g ? [g] : nodes());
  }

  async function showCanvas(rel, opts = {}) {
    group = opts.group || "";
    if (path === rel && doc) { renderAll(); return; }
    if (path && dirty) await save();
    await chain;
    endEditing(false);
    path = rel;
    doc = null;
    clearScene();
    const mine = ++token;
    if (!(await load()) || path !== rel || mine !== token) return;
    clearScene();
    renderAll();
    setMini(miniDefault, false);
    const saved = embed ? null : viewports.get(rel);
    if (saved) { vp = { ...saved }; needFit = false; applyViewport(); } else if (embed) fitGroup(group); else fit();
    for (const n of nodes()) if (n.type === "file") fillNode(n, true);
    if (!embed) view.focus({ preventScroll: true });
  }

  function hideCanvas() {
    if (cardRename) cardRename.field.cancel();
    if (pres) endPresent();
    if (vpAnim) vpAnim.cancel();
    if (anim) anim.finish();
    endEditing(true);
    if (dirty) save();
    if (session) session.end();
    path = null;
    doc = null;
    token++;
    clearScene();
    seltools.hidden = true;
    estyle.hidden = mini.hidden = true;
    setTool("select");
  }

  function destroy() {
    hideCanvas();
    ro.disconnect();
    cancelAnimationFrame(liveFrame);
    cancelAnimationFrame(miniFrame);
    clearTimeout(zoomTimer);
    bus.removeEventListener("saved", onSaved);
    bus.removeEventListener("preview", onPreview);
    for (const off of offs) off();
    instances.delete(self);
  }

  /** Embeds: switches between looking and editing. */
  function setEditable(on) {
    editable = !!on;
    container.classList.toggle("cv-editing", editable);
    if (!editable) { setTool("select"); endEditing(true); clearSelection(); markSelection(); if (dirty) save(); }
    placeSeltools();
  }

  function remapFiles(map) {
    if (!doc) return;
    for (const n of nodes()) if (n.type === "file" && typeof n.file === "string") { const to = map(n.file); if (to !== n.file) n.file = to; }
  }

  Object.assign(self, { remapFiles, show: showCanvas, hide: hideCanvas, destroy, setEditable, fit: () => fit(), fitGroup: () => fitGroup(group), isEditable: () => editable, flush: () => { if (dirty || saveTimer) return save(); return chain; },
    isActive: () => !embed && shownNow() && !container.hidden && container.offsetParent !== null && paneIndex() === state.focus,
    present: startPresent, exportAs, setMinimap: setMini, fitSelection,
    status: () => ({ tool, minimap: miniOn, presenting: !!pres, slide: pres ? pres.i : -1 }) });
  instances.add(self);
  return self;
}
