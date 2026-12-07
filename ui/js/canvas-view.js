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
//  - Everything that changes the canvas goes through history (Ctrl+Z / Ctrl+Shift+Z) and a debounced save (canvas.write with
//    base_mtime). Fields the view does not know are kept: the cards and edges are the very objects read from the file.
import { request, onEvent, vaultUrl } from "./backend.js";
import { state, on, fileTitle } from "./state.js";
import { el, toast } from "./dom.js";
import { icon, fileIcon, fileKind } from "./icons.js";
import { openFile } from "./tabs.js";
import { splitPane } from "./panes.js";
import { openExternal, gotoNote } from "./links.js";
import { openSwitcher } from "./switcher.js";
import { menuAt } from "./menu.js";
import { renderMarkdown, stripFrontMatter } from "./canvas-md.js";
import * as M from "./canvas-model.js";

const SAVE_DELAY_MS = 800;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 3;
const NS = "http://www.w3.org/2000/svg";
const DRAG_PX = 3;

const bus = new EventTarget(); // "saved" (a canvas was written) and "preview" (a note changed)
const instances = new Set();
const viewports = new Map(); // path -> { x, y, z }, kept while the page lives
const previews = new Map(); // note path -> Promise of its text (null when it can't be read)

/** Writes every canvas with unsaved changes now (the editor calls this on Ctrl+S, closing and quitting). */
export function flushCanvases() {
  return Promise.all([...instances].map((c) => c.flush()));
}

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
  let selEdge = null;
  const sel = new Set();
  const history = M.createHistory();
  const nodeEls = new Map(); // id -> element of a card
  const edgeEls = new Map(); // id -> { g, hit, line, to, from, label }
  const touches = new Map();
  const self = {};

  // ---- the DOM -----------------------------------------------------------------------------------------------

  const groupsLayer = el("div.cv-groups");
  const edgesSvg = svgEl("svg", { class: "cv-edges", width: 1, height: 1 });
  const tempPath = svgEl("path", { class: "cv-temp" });
  edgesSvg.append(tempPath);
  const nodesLayer = el("div.cv-nodes");
  const world = el("div.cv-world", {}, groupsLayer, edgesSvg, nodesLayer);
  const rubber = el("div.cv-rubber", { hidden: true });
  const hint = el("div.cv-hint", {}, "Double-click to add a card. Drag a note from the file tree to add it.");
  const view = el("div.cv-view", { tabindex: "0", role: "application", "aria-label": "Canvas" }, world, rubber, hint);
  const msg = el("div.cv-msg", { hidden: true });

  const btn = (act, label, ic, extra = {}) => el("button.cv-btn", { type: "button", "data-act": act, title: label, "aria-label": label, html: icon(ic, 16), ...extra });
  const undoBtn = btn("undo", "Undo (Ctrl+Z)", "undo");
  const redoBtn = btn("redo", "Redo (Ctrl+Shift+Z)", "redo");
  const bar = el("div.cv-bar", { role: "toolbar", "aria-label": "Canvas tools" },
    btn("add-text", "Add text card", "text-card"),
    btn("add-note", "Add note from the vault", "note"),
    btn("add-link", "Add link card", "link"),
    btn("add-group", "Add group", "group"),
    el("span.cv-sep"), undoBtn, redoBtn);
  const zoomLabel = el("button.cv-zoom", { type: "button", "data-act": "zoom-reset", title: "Reset zoom to 100%", "aria-label": "Reset zoom" }, "100%");
  const zoomBar = el("div.cv-bar.cv-zoombar", { role: "toolbar", "aria-label": "Zoom" },
    btn("zoom-out", "Zoom out (-)", "minus"), zoomLabel, btn("zoom-in", "Zoom in (+)", "plus"), btn("zoom-fit", "Zoom to fit (Shift+1)", "fit"));
  const swatches = ["", "1", "2", "3", "4", "5", "6"].map((c) => el("button.cv-swatch" + (c ? "" : ".none"), {
    type: "button", "data-color": c, title: c ? M.PRESET_NAMES[c] : "No colour", "aria-label": c ? M.PRESET_NAMES[c] : "No colour",
    style: c ? `--sw:${M.PRESETS[c]}` : "",
  }));
  const seltools = el("div.cv-bar.cv-seltools", { role: "toolbar", "aria-label": "Selection", hidden: true },
    ...swatches, el("span.cv-sep"), btn("duplicate", "Duplicate (Ctrl+D)", "copy"), btn("delete", "Delete (Del)", "trash"));
  container.replaceChildren(view, bar, zoomBar, seltools, msg);
  container.classList.add("canvas-view");
  if (embed) container.classList.add("cv-embed");

  // ---- small helpers -----------------------------------------------------------------------------------------

  const nodes = () => doc.nodes;
  const edges = () => doc.edges;
  const byId = (id) => doc.nodes.find((n) => n.id === id);
  const snapshot = () => JSON.stringify([doc.nodes, doc.edges]);
  const shownNow = () => path !== null && doc !== null;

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
    seltools.hidden = true;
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

  function fit(list = nodes()) {
    const r = view.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) { needFit = true; return; }
    needFit = false;
    const b = M.bounds(list);
    if (!b) { vp = { x: r.width / 2, y: r.height / 2, z: 1 }; return applyViewport(); }
    const pad = 64;
    const z = clamp(Math.min((r.width - pad * 2) / Math.max(b.w, 1), (r.height - pad * 2) / Math.max(b.h, 1)), MIN_ZOOM, 1.2);
    vp = { z, x: (r.width - b.w * z) / 2 - b.x * z, y: (r.height - b.h * z) / 2 - b.y * z };
    applyViewport();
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
    selEdge = null;
  }

  function pruneSelection() {
    for (const id of [...sel]) if (!byId(id)) sel.delete(id);
    if (selEdge && !edges().some((e) => e.id === selEdge)) selEdge = null;
  }

  function selectNodes(ids, { add = false } = {}) {
    if (!add) sel.clear();
    for (const id of ids) sel.add(id);
    selEdge = null;
    markSelection();
  }

  function selectEdge(id) {
    sel.clear();
    selEdge = id;
    markSelection();
  }

  function markSelection() {
    for (const [id, e] of nodeEls) e.classList.toggle("sel", sel.has(id));
    for (const [id, p] of edgeEls) p.g.classList.toggle("sel", id === selEdge);
    world.classList.toggle("single", sel.size === 1 && !selEdge);
    undoBtn.disabled = !history.canUndo();
    redoBtn.disabled = !history.canRedo();
    const any = sel.size > 0 || selEdge !== null;
    seltools.hidden = !any;
    const cur = new Set((selEdge ? edges().filter((e) => e.id === selEdge) : nodes().filter((n) => sel.has(n.id))).map((o) => String(o.color ?? "")));
    for (const s of swatches) s.classList.toggle("on", any && cur.size === 1 && cur.has(s.dataset.color));
    placeSeltools();
  }

  function placeSeltools() {
    if (seltools.hidden || !doc) return;
    let box = null;
    if (selEdge) {
      const g = edgeGeometryOf(edges().find((e) => e.id === selEdge));
      if (g) box = { x: g.mid.x, y: g.mid.y, w: 0, h: 0 };
    } else {
      box = M.bounds(nodes().filter((n) => sel.has(n.id)));
    }
    if (!box) { seltools.hidden = true; return; }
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
  }

  function applyNode(n) {
    let e = nodeEls.get(n.id);
    if (!e) {
      e = buildNode(n);
      nodeEls.set(n.id, e);
      (n.type === "group" ? groupsLayer : nodesLayer).append(e);
    }
    applyGeometry(n, e);
    const css = M.colorOf(n.color);
    e.classList.toggle("colored", !!css);
    if (css) e.style.setProperty("--cv-c", css); else e.style.removeProperty("--cv-c");
    fillNode(n);
    return e;
  }

  /** Puts the content of a card in place (again only when what it shows changed, or `force`). */
  function fillNode(n, force = false) {
    const e = nodeEls.get(n.id);
    if (!e || (editing && editing.id === n.id)) return;
    const key = n.type + "|" + (n.type === "text" ? n.text : n.type === "file" ? n.file + "#" + (n.subpath || "") : n.type === "link" ? n.url : n.label);
    if (!force && e._key === key) return;
    e._key = key;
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
    if (!node) {
      p.body.className = "cv-body cv-missing";
      p.body.replaceChildren(el("span", {}, "File not found: " + file));
    } else if (kind === "image") {
      p.body.className = "cv-body cv-imgbody";
      const img = el("img", { src: vaultUrl(file), alt: fileTitle(file), draggable: "false" });
      img.addEventListener("error", () => p.body.replaceChildren(el("span.cv-missing", {}, "Can't load " + file)));
      p.body.replaceChildren(img);
    } else if (kind === "md") {
      p.body.className = "cv-body cv-md cv-scroll cv-notebody";
      if (!p.body.firstChild) p.body.textContent = "Loading…";
      loadPreview(file).then((text) => {
        if (nodeEls.get(n.id) !== e || e._key.split("|")[1] !== file + "#" + (n.subpath || "")) return;
        if (text === null) { p.body.className = "cv-body cv-missing"; p.body.replaceChildren(el("span", {}, "Can't read " + file)); return; }
        renderMarkdown(p.body, stripFrontMatter(text).replace(/^\s+/, ""), 4000);
      });
    } else {
      p.body.className = "cv-body cv-filebody";
      p.body.replaceChildren(el("span", {}, file));
    }
  }

  function syncNodes() {
    const live = new Set(nodes().map((n) => n.id));
    for (const [id, e] of nodeEls) if (!live.has(id)) { e.remove(); nodeEls.delete(id); }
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
        label: svgEl("text", { class: "cv-edge-label", "text-anchor": "middle", "dominant-baseline": "middle" }),
      };
      p.g.append(p.hit, p.line, p.from, p.to, p.label);
      edgesSvg.insertBefore(p.g, tempPath);
      edgeEls.set(edge.id, p);
    }
    p.hit.setAttribute("d", g.d);
    p.line.setAttribute("d", g.d);
    const ends = M.endsOf(edge);
    p.to.setAttribute("d", ends.to ? M.arrowPath(g.p1, g.p1.x - g.c1.x || 0.001, g.p1.y - g.c1.y || 0.001) : "");
    p.from.setAttribute("d", ends.from ? M.arrowPath(g.p0, g.p0.x - g.c0.x || 0.001, g.p0.y - g.c0.y || 0.001) : "");
    const css = M.colorOf(edge.color);
    p.g.style.setProperty("--cv-c", css || "");
    p.g.classList.toggle("colored", !!css);
    p.label.textContent = typeof edge.label === "string" ? edge.label : "";
    p.label.setAttribute("x", String(g.mid.x));
    p.label.setAttribute("y", String(g.mid.y));
  }

  function syncEdges() {
    const live = new Set(edges().map((e) => e.id));
    for (const [id, p] of edgeEls) if (!live.has(id)) { p.g.remove(); edgeEls.delete(id); }
    for (const e of edges()) applyEdge(e);
  }

  function edgesOf(ids) {
    return edges().filter((e) => ids.has(e.fromNode) || ids.has(e.toNode));
  }

  function renderAll() {
    if (!shownNow()) return;
    syncNodes();
    syncEdges();
    hint.hidden = nodes().length > 0;
    markSelection();
  }

  // ---- changing the canvas ---------------------------------------------------------------------------------------

  /** Runs `fn` as one undoable change and saves afterwards. */
  function change(fn) {
    history.push(snapshot());
    fn();
    renderAll();
    scheduleSave();
  }

  function restore(snap) {
    const [ns, es] = JSON.parse(snap);
    doc.nodes = ns;
    doc.edges = es;
    pruneSelection();
    renderAll();
    scheduleSave();
  }

  function undo() {
    const s = history.undo(snapshot());
    if (s !== null) restore(s);
  }

  function redo() {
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
    const pos = freeSpot(M.snap(c.x - w / 2), M.snap(c.y - h / 2));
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

  function addNote() {
    openSwitcher({ placeholder: "Add a note to the canvas…", onPick: (p) => { addFile(p); view.focus({ preventScroll: true }); } });
  }

  function addFile(p, at) {
    const node = state.files.get(p);
    if (!node || node.kind === "folder") return null;
    const kind = fileKind(node.ext);
    const size = kind === "image" ? { width: 320, height: 240 } : kind === "md" ? { width: 400, height: 300 } : { width: 260, height: 80 };
    return addNode({ type: "file", file: p, ...size }, { at });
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
    if (!sel.size && !selEdge) return;
    change(() => {
      const targets = selEdge ? edges().filter((e) => e.id === selEdge) : nodes().filter((n) => sel.has(n.id));
      for (const o of targets) { if (c) o.color = c; else delete o.color; }
    });
  }

  function deleteSelection() {
    if (selEdge) {
      change(() => { doc.edges = edges().filter((e) => e.id !== selEdge); });
      selEdge = null;
    } else if (sel.size) {
      change(() => {
        doc.nodes = nodes().filter((n) => !sel.has(n.id));
        doc.edges = edges().filter((e) => !sel.has(e.fromNode) && !sel.has(e.toNode));
      });
      sel.clear();
    }
    markSelection();
  }

  function duplicateSelection() {
    const picked = nodes().filter((n) => sel.has(n.id));
    if (!picked.length) return;
    const ids = new Map();
    const copies = picked.map((n) => {
      const c = JSON.parse(JSON.stringify(n));
      ids.set(n.id, c.id = M.newId());
      c.x += 40;
      c.y += 40;
      return c;
    });
    const links = edges().filter((e) => ids.has(e.fromNode) && ids.has(e.toNode)).map((e) => ({ ...JSON.parse(JSON.stringify(e)), id: M.newId(), fromNode: ids.get(e.fromNode), toNode: ids.get(e.toNode) }));
    change(() => { doc.nodes.push(...copies); doc.edges.push(...links); });
    selectNodes(copies.map((c) => c.id));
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
    const moving = movingSet([...sel].map(byId).filter(Boolean));
    if (!moving.length) return;
    change(() => { for (const n of moving) { n.x += dx; n.y += dy; } });
  }

  /** The cards that move when `picked` is dragged: these, and what lies inside any group among them. */
  function movingSet(picked) {
    const out = new Set(picked);
    for (const g of picked) if (g.type === "group") for (const m of M.groupMembers(nodes(), g)) out.add(m);
    return [...out];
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
    input.style.left = g.mid.x + "px";
    input.style.top = g.mid.y + "px";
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
        sel.clear();
        for (const id of [...base, ...hit]) sel.add(id);
        selEdge = null;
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
      selEdge = null;
      markSelection();
      if (!sel.has(n.id)) return;
    } else if (!wasSel) {
      selectNodes([n.id]);
    }
    const moving = movingSet([...sel].map(byId).filter(Boolean));
    const starts = new Map(moving.map((m) => [m, { x: m.x, y: m.y }]));
    const ids = new Set(moving.map((m) => m.id));
    const before = snapshot();
    let pushed = false;
    track(e, {
      move: (ev, dx, dy) => {
        if (!pushed) { history.push(before); pushed = true; }
        let mx = dx / vp.z;
        let my = dy / vp.z;
        if (!ev.altKey) {
          const s0 = starts.get(n) || { x: n.x, y: n.y };
          mx = M.snap(s0.x + mx) - s0.x;
          my = M.snap(s0.y + my) - s0.y;
        }
        for (const [m, s] of starts) { m.x = s.x + mx; m.y = s.y + my; const me = nodeEls.get(m.id); if (me) applyGeometry(m, me); }
        for (const ed of edgesOf(ids)) applyEdge(ed);
        placeSeltools();
      },
      up: (ev, moved) => {
        if (moved) {
          if (snapshot() === before) history.drop(); else scheduleSave();
          markSelection();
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
        const sn = (v) => (ev.altKey ? v : M.snap(v));
        let { x, y, w, h } = s0;
        if (dir.includes("e")) w = Math.max(M.MIN_W, sn(s0.x + s0.w + mx) - s0.x);
        if (dir.includes("s")) h = Math.max(M.MIN_H, sn(s0.y + s0.h + my) - s0.y);
        if (dir.includes("w")) { const nx = Math.min(sn(s0.x + mx), s0.x + s0.w - M.MIN_W); w = s0.x + s0.w - nx; x = nx; }
        if (dir.includes("n")) { const ny = Math.min(sn(s0.y + my), s0.y + s0.h - M.MIN_H); h = s0.y + s0.h - ny; y = ny; }
        Object.assign(n, { x, y, width: w, height: h });
        applyGeometry(n, nodeEls.get(n.id));
        for (const ed of edgesOf(new Set([n.id]))) applyEdge(ed);
        placeSeltools();
      },
      up: (ev, moved) => {
        if (moved) { if (snapshot() === before) history.drop(); else scheduleSave(); }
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
          tside = M.sideToward(cand, w.x, w.y);
        }
        const g = target ? M.curve(p0, side, M.anchor(target, tside), tside) : M.curve(p0, side, w, null);
        tempPath.setAttribute("d", g.d);
        tempPath.classList.add("on");
      },
      up: () => {
        view.classList.remove("connecting");
        tempPath.classList.remove("on");
        tempPath.setAttribute("d", "");
        const t = target;
        const ts = tside;
        clearTarget();
        if (t) addEdge(n.id, side, t.id, ts);
      },
    });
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
    if (editing) endEditing(true);
    if (session) return;
    const t = e.target;
    if (e.button === 1 || (e.button === 0 && spaceDown)) { e.preventDefault(); startPan(e); return; }
    if (e.button !== 0) return;
    view.focus({ preventScroll: true });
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
    const eg = t.closest(".cv-edge");
    if (eg) { e.preventDefault(); selectEdge(eg.dataset.id); return; }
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
    if (!shownNow() || e.target.closest("textarea, input")) return;
    if (!editable) {
      const ne = e.target.closest(".cv-node");
      const n = ne ? byId(ne.dataset.id) : null;
      if (n && n.type === "file" && e.target.closest(".cv-card")) { e.preventDefault(); openNode(n, e); }
      return;
    }
    const t = e.target;
    const eg = t.closest(".cv-edge");
    if (eg) { e.preventDefault(); editEdgeLabel(edges().find((x) => x.id === eg.dataset.id)); return; }
    const ne = t.closest(".cv-node");
    const n = ne ? byId(ne.dataset.id) : null;
    if (n && t.closest(".cv-card, .cv-glabel, .cv-gedge")) {
      e.preventDefault();
      if (n.type === "file") openNode(n, e); else editNode(n);
      return;
    }
    if (!n) {
      e.preventDefault();
      addText(toWorld(e.clientX, e.clientY));
    }
  });

  view.addEventListener("contextmenu", (e) => {
    if (!shownNow() || !editable || e.target.closest("textarea, input")) return;
    const ne = e.target.closest(".cv-node");
    const n = ne ? byId(ne.dataset.id) : null;
    const at = toWorld(e.clientX, e.clientY);
    const items = [];
    if (n) {
      if (!sel.has(n.id)) selectNodes([n.id]);
      if (n.type === "file") items.push({ label: "Open", run: () => openNode(n) });
      if (n.type === "file" && state.split) items.push({ label: "Open in other pane", run: () => openNode(n, { ctrlKey: true }) });
      if (n.type !== "file") items.push({ label: n.type === "group" ? "Rename group" : n.type === "link" ? "Edit address" : "Edit", run: () => editNode(n) });
      items.push({ label: "Duplicate", run: duplicateSelection }, { label: "Delete", run: deleteSelection });
    } else {
      items.push(
        { label: "New text card", run: () => addText(at) },
        { label: "Add note…", run: addNote },
        { label: "New group", run: addGroup },
        { label: "Zoom to fit", run: () => fit() });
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
    if (!shownNow() || !editable || e.target.closest("textarea, input")) return;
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
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key;
    if (!editable) {
      // Only the keys that move the view.
      if (mod) return;
      if (key === "+" || key === "=") zoomAt(1.25);
      else if (key === "-" || key === "_") zoomAt(0.8);
      else if (key === "0" && !e.shiftKey) zoomTo(1);
      else if (key === "!" || (key === "1" && e.shiftKey)) fit();
      else return;
      e.preventDefault();
      return;
    }
    if (key === " " && !mod) { spaceDown = true; view.classList.add("pan-ready"); e.preventDefault(); return; }
    let handled = true;
    if (mod && key.toLowerCase() === "z") (e.shiftKey ? redo : undo)();
    else if (mod && key.toLowerCase() === "y") redo();
    else if (mod && key.toLowerCase() === "d") duplicateSelection();
    else if (mod && key.toLowerCase() === "a") selectNodes(nodes().map((n) => n.id));
    else if (mod) handled = false;
    else if (key === "Delete" || key === "Backspace") deleteSelection();
    else if (key === "Escape") { clearSelection(); markSelection(); }
    else if (key === "Enter" || key === "F2") {
      const n = sel.size === 1 ? byId([...sel][0]) : null;
      if (n && n.type !== "file") editNode(n); else if (n) openNode(n, e); else if (selEdge) editEdgeLabel(edges().find((x) => x.id === selEdge)); else handled = false;
    }
    else if (key === "+" || key === "=") zoomAt(1.25);
    else if (key === "-" || key === "_") zoomAt(0.8);
    else if (key === "0" && !e.shiftKey) zoomTo(1);
    else if (key === "!" || (key === "1" && e.shiftKey)) fit();
    else if (key === "2" && e.shiftKey) fit(nodes().filter((n) => sel.has(n.id)));
    else if (key.startsWith("Arrow") && (sel.size || selEdge)) {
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
    undo, redo,
    "zoom-in": () => zoomAt(1.25),
    "zoom-out": () => zoomAt(0.8),
    "zoom-reset": () => zoomTo(1),
    "zoom-fit": () => fit(),
    duplicate: duplicateSelection,
    delete: deleteSelection,
  };
  for (const root of [bar, zoomBar, seltools]) {
    root.addEventListener("pointerdown", (e) => { if (e.target.closest("button")) e.preventDefault(); });
    root.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b || b.disabled) return;
      if (b.dataset.color !== undefined) { setColor(b.dataset.color); return; }
      const fn = acts[b.dataset.act];
      if (fn) { fn(); if (b.dataset.act !== "add-note" && !editing) view.focus({ preventScroll: true }); }
    });
  }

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

  // ---- the part editor.js uses ----------------------------------------------------------------------------------------------

  function clearScene() {
    for (const e of nodeEls.values()) e.remove();
    nodeEls.clear();
    for (const p of edgeEls.values()) p.g.remove();
    edgeEls.clear();
    sel.clear();
    selEdge = null;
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
    const saved = embed ? null : viewports.get(rel);
    if (saved) { vp = { ...saved }; needFit = false; applyViewport(); } else if (embed) fitGroup(group); else fit();
    for (const n of nodes()) if (n.type === "file") fillNode(n, true);
    if (!embed) view.focus({ preventScroll: true });
  }

  function hideCanvas() {
    endEditing(true);
    if (dirty) save();
    if (session) session.end();
    path = null;
    doc = null;
    token++;
    clearScene();
    seltools.hidden = true;
  }

  function destroy() {
    hideCanvas();
    ro.disconnect();
    bus.removeEventListener("saved", onSaved);
    bus.removeEventListener("preview", onPreview);
    for (const off of offs) off();
    instances.delete(self);
  }

  /** Embeds: switches between looking and editing. */
  function setEditable(on) {
    editable = !!on;
    container.classList.toggle("cv-editing", editable);
    if (!editable) { endEditing(true); clearSelection(); markSelection(); if (dirty) save(); }
    placeSeltools();
  }

  Object.assign(self, { show: showCanvas, hide: hideCanvas, destroy, setEditable, fit: () => fit(), fitGroup: () => fitGroup(group), isEditable: () => editable, flush: () => { if (dirty || saveTimer) return save(); return chain; } });
  instances.add(self);
  return self;
}
