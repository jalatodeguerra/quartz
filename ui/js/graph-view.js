// Graph view: the notes of the vault as dots, the links between them as lines.
//
//  - Data: graph.get (graph.colibri) gives every note, optionally unresolved link targets, attachments and tags, and the edges
//    between them. It is asked for again when the backend says the index changed (links.changed) or the kinds shown change;
//    the filters (search, orphans) and the local graph's depth work on what the page already has.
//  - Layout: graph-sim.js (springs, Barnes-Hut repulsion, centre pull, collisions). It cools down and stops; dragging a node
//    pins it to the pointer and wakes it up again. Everything is drawn on one Canvas2D at the device's pixel ratio, so a few
//    thousand nodes stay smooth: edges are batched into a few paths, nodes into one path per colour.
//  - Two views share this file: the global graph (a tab, with a settings panel) and the local graph of the open note (a section
//    of the right panel, with a depth slider: notes up to 1-3 links away).
//  - Pan: drag the background. Zoom: wheel or pinch. Drag a node to move it. Hover lights a node and its neighbours and fades the
//    rest. Click opens the note (Ctrl+click: in the other pane); right click gives a menu. Labels appear when zoomed in.
//  - `window.__graph` / `window.__graphLocal` describe the state of the view for the tests.
import { request, onEvent } from "./backend.js";
import { state, on, emit, GRAPH_PATH, isVirtual } from "./state.js";
import { el, toast } from "./dom.js";
import { icon } from "./icons.js";
import { menuAt } from "./menu.js";
import { createSim, spiral } from "./graph-sim.js";
import { followWiki } from "./links.js";
import { splitPane, openInPane, otherIndex } from "./panes.js";
import { reveal, setPane } from "./tree.js";
import { searchFor } from "./search.js";
import { moveToItem } from "./fileops.js";

const MIN_K = 0.05;
const MAX_K = 8;
const LABEL_K = 0.75; // labels fade in from here
const DRAG_PX = 4;
const PALETTE = ["#f59e0b", "#60a5fa", "#f472b6", "#34d399", "#a78bfa", "#fb7185", "#22d3ee", "#facc15"];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ---- what is "the current note" ---------------------------------------------------------------------------------------------

let current = null; // the last note that was active (the graph tab itself does not count)
const isNote = (p) => !!p && /\.md$/i.test(p) && !isVirtual(p);

function trackCurrent() {
  const p = state.active;
  if (isNote(p) && p !== current) { current = p; return true; }
  return false;
}
on("active", () => { if (trackCurrent()) emit("graphcurrent"); });
on("vault", () => { current = null; });

export function currentNote() {
  if (!current) for (const pane of state.panes) if (isNote(pane.active)) { current = pane.active; break; }
  return current;
}

// ---- colour rules --------------------------------------------------------------------------------------------------------

/** "folder:Projects -> #f59e0b" per line (also `→`, and `tag:work`); a rule without a colour takes one from the palette. */
export function parseGroups(text) {
  const rules = [];
  for (const raw of String(text || "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(.*?)\s*(?:->|→)\s*(\S+)\s*$/.exec(line);
    const query = (m ? m[1] : line).trim();
    const q = /^(folder|tag|path|file):\s*(.*)$/i.exec(query);
    if (!q || !q[2]) continue;
    rules.push({ type: q[1].toLowerCase(), value: q[2].trim().replace(/^#/, "").toLowerCase(), color: m && /^#?[0-9a-f]{3,8}$|^[a-z]+$/i.test(m[2]) ? (m[2].startsWith("#") || /^[0-9a-f]{3,8}$/i.test(m[2]) ? "#" + m[2].replace(/^#/, "") : m[2]) : PALETTE[rules.length % PALETTE.length] });
  }
  return rules;
}

function groupColor(node, rules) {
  if (node.kind !== "note") return null;
  const path = node.path.toLowerCase();
  for (const r of rules) {
    if (r.type === "folder" && (path.startsWith(r.value.replace(/\/$/, "") + "/"))) return r.color;
    if (r.type === "path" && path.includes(r.value)) return r.color;
    if (r.type === "file" && node.name.toLowerCase().includes(r.value)) return r.color;
    if (r.type === "tag" && node.tags.some((t) => { const x = t.toLowerCase(); return x === r.value || x.startsWith(r.value + "/"); })) return r.color;
  }
  return null;
}

/** The notes within `depth` links of `start` (links in either direction), as a Set of paths. */
export function neighbourhood(edges, start, depth) {
  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    if (!adj.has(e.to)) adj.set(e.to, []);
    adj.get(e.from).push(e.to);
    adj.get(e.to).push(e.from);
  }
  const seen = new Set([start]);
  let frontier = [start];
  for (let d = 0; d < depth; d++) {
    const next = [];
    for (const p of frontier) for (const q of adj.get(p) || []) if (!seen.has(q)) { seen.add(q); next.push(q); }
    frontier = next;
  }
  return seen;
}

// ---- opening things ----------------------------------------------------------------------------------------------------------

function openNode(node, paneOf, other) {
  if (node.kind === "tag") { searchFor("tag:" + node.path); return; }
  if (node.kind === "unresolved") { followWiki(node.name.replace(/\.md$/i, ""), ""); return; }
  if (!state.files.has(node.path)) { toast("There is no file " + node.path); return; }
  const here = paneOf();
  if (other) {
    if (state.split) openInPane(otherIndex(here), node.path);
    else splitPane("right", node.path);
  } else {
    openInPane(here, node.path);
  }
}

/** Opens the graph in a tab of the focused pane. */
export function openGraphTab() {
  openInPane(state.focus, GRAPH_PATH);
}

// ---- the view ------------------------------------------------------------------------------------------------------------------

/**
 * One graph inside `container`. mode "global": fills the container and has the settings panel; "local": the graph around the
 * open note, with a depth slider. Returns { show, hide, destroy, api }.
 */
export function createGraphView(container, { mode = "global", paneIndex = () => state.focus, pin = null } = {}) {
  // `pin` ({ note, depth, onDepth(d) }): a local graph of one fixed note with its own depth (a graph card on a canvas)
  // instead of the note that is open and the depth of the settings.
  const local = mode === "local";
  const hereNote = () => (pin ? pin.note : currentNote());
  const depthNow = () => (pin ? pin.depth : state.graph.depth);
  const canvas = el("canvas.gv-canvas", { tabindex: "0", role: "img", "aria-label": local ? "Local graph" : "Graph of the vault" });
  const ctx = canvas.getContext("2d");
  const info = el("div.gv-info", { "aria-live": "polite" });
  const empty = el("div.gv-empty", { hidden: true });
  const root = el("div.gv-root" + (local ? ".gv-local" : ""), {}, canvas, empty, info);
  container.append(root);

  let raw = { nodes: [], edges: [] };
  let loaded = false;
  let nodes = []; // what is on screen: { path, name, kind, exists, tags, deg, r, x, y, ... }
  let edges = []; // { a, b }
  const byPath = new Map();
  const adj = new Map(); // node -> Set of neighbours
  const keep = new Map(); // path -> last position, so that a reload does not scramble the layout
  let rules = [];
  let vp = { x: 0, y: 0, k: 1 };
  let autoFit = true;
  let w = 1;
  let h = 1;
  let dpr = window.devicePixelRatio || 1;
  let visible = false;
  let hover = null;
  let lit = null; // Set of nodes drawn at full strength while hovering
  let session = null;
  const pointers = new Map();
  let frame = 0;
  let frames = 0;
  let raf = 0;
  let dirty = false;
  let token = 0;
  let loadTimer = null;
  let colors = null;
  let sig = ""; // what the data was asked with
  const sim = createSim();
  sim.params.linkDistance = state.graph.linkDistance;
  sim.params.repulsion = state.graph.repulsion;

  // ---- data ------------------------------------------------------------------------------------------------------------------

  const wanted = () => ({ include_unresolved: state.graph.unresolved, include_attachments: state.graph.attachments, include_tags: state.graph.tags });

  async function load() {
    if (!state.vault) return;
    const mine = ++token;
    const ask = wanted();
    let data;
    try {
      data = await request("graph.get", ask);
    } catch (e) {
      if (mine === token) toast("Could not read the graph: " + e.message);
      return;
    }
    if (mine !== token) return;
    sig = JSON.stringify(ask);
    raw = data;
    loaded = true;
    rebuild();
  }

  function soon(ms = 150) {
    clearTimeout(loadTimer);
    loadTimer = setTimeout(() => { if (visible) load(); }, ms);
  }

  /** Filters the raw graph into what is shown, keeping the positions of nodes that were there before. */
  function rebuild({ refit = false } = {}) {
    const s = state.graph;
    for (const n of nodes) keep.set(n.path, { x: n.x, y: n.y });
    let list = raw.nodes;
    let links = raw.edges;
    const q = (s.search || "").trim().toLowerCase();
    if (q && !local) {
      const m = /^(tag|path|file):\s*#?(.*)$/.exec(q);
      const test = m
        ? (n) => {
            if (m[1] === "tag") return n.tags.some((t) => t.toLowerCase().startsWith(m[2])) || (n.kind === "tag" && n.path.toLowerCase().startsWith("#" + m[2]));
            if (m[1] === "path") return n.path.toLowerCase().includes(m[2]);
            return n.name.toLowerCase().includes(m[2]);
          }
        : (n) => n.name.toLowerCase().includes(q) || n.path.toLowerCase().includes(q);
      const ok = new Set(list.filter(test).map((n) => n.path));
      list = list.filter((n) => ok.has(n.path));
      links = links.filter((e) => ok.has(e.from) && ok.has(e.to));
    }
    if (local) {
      const here = hereNote();
      if (here && list.some((n) => n.path === here)) {
        const set = neighbourhood(links, here, depthNow());
        list = list.filter((n) => set.has(n.path));
        links = links.filter((e) => set.has(e.from) && set.has(e.to));
      } else {
        list = [];
        links = [];
      }
    }
    if (!s.orphans && !local) {
      const used = new Set();
      for (const e of links) { used.add(e.from); used.add(e.to); }
      list = list.filter((n) => used.has(n.path));
    }
    rules = parseGroups(s.groups);
    const old = new Map(byPath);
    byPath.clear();
    nodes = list.map((n, i) => {
      const prev = old.get(n.path) || null;
      const o = prev || { vx: 0, vy: 0, ax: 0, ay: 0 };
      Object.assign(o, { path: n.path, name: n.name, kind: n.kind, exists: n.exists, tags: n.tags || [], links_in: n.links_in, links_out: n.links_out, i });
      byPath.set(n.path, o);
      return o;
    });
    edges = [];
    adj.clear();
    for (const o of nodes) adj.set(o, new Set());
    for (const e of links) {
      const a = byPath.get(e.from);
      const b = byPath.get(e.to);
      if (!a || !b) continue;
      edges.push({ a, b });
      adj.get(a).add(b);
      adj.get(b).add(a);
    }
    // Place the new nodes: next to a neighbour that is already there, else on a spiral around the centre.
    let fresh = 0;
    for (const o of nodes) {
      o.deg = adj.get(o).size;
      o.group = groupColor(o, rules);
      if (old.has(o.path)) continue;
      const k = keep.get(o.path);
      if (k) { o.x = k.x; o.y = k.y; continue; }
      const near = [...adj.get(o)].filter((x) => old.has(x.path) || keep.has(x.path));
      if (near.length) {
        const c = near[0];
        const a = (fresh++) * 2.4;
        o.x = c.x + Math.cos(a) * 30;
        o.y = c.y + Math.sin(a) * 30;
      } else {
        const t = nodes.length + fresh++;
        o.x = 9 * Math.sqrt(t + 0.5) * Math.cos(t * 2.399963);
        o.y = 9 * Math.sqrt(t + 0.5) * Math.sin(t * 2.399963);
      }
    }
    if (!old.size || nodes.every((o) => !old.has(o.path))) spiral(nodes);
    sizeNodes();
    hover = null;
    lit = null;
    sim.setData(nodes, edges.map((e) => ({ a: e.a, b: e.b })));
    sim.reheat(old.size ? 0.5 : 1);
    if (!old.size || refit || local) autoFit = true;
    // A first layout is worth a few steps before anything is shown.
    const t0 = performance.now();
    while (sim.running() && performance.now() - t0 < 40) sim.tick();
    if (autoFit) fit(false);
    updateInfo();
    invalidate();
  }

  function sizeNodes() {
    const f = state.graph.nodeSize;
    for (const o of nodes) o.r = (2.6 + 1.7 * Math.sqrt(o.deg)) * f * (local ? 1.15 : 1);
  }

  function updateInfo() {
    if (local) {
      const here = hereNote();
      empty.hidden = nodes.length > 0 || !loaded;
      empty.textContent = here ? "No links yet." : "Open a note to see its links.";
      info.textContent = "";
      return;
    }
    info.textContent = `${nodes.length} nodes · ${edges.length} links`;
    empty.hidden = nodes.length > 0 || !loaded;
    empty.textContent = "Nothing to show. Change the filters or search.";
  }

  // ---- drawing ---------------------------------------------------------------------------------------------------------------

  function readColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n, d) => cs.getPropertyValue(n).trim() || d;
    colors = {
      acc: v("--acc", "#2dd4bf"), muted: v("--muted", "#9ba1a8"), faint: v("--faint", "#6b7079"), text: v("--text", "#dcddde"), bg: v("--bg", "#1e1f22"),
      border: v("--border", "#2e3035"), image: v("--ic-image", "#4ade80"), tag: v("--ic-code", "#a78bfa"), theme: document.documentElement.dataset.theme || "dark",
    };
  }

  function invalidate() {
    dirty = true;
    if (!raf && visible) raf = requestAnimationFrame(step);
  }

  function step() {
    raf = 0;
    if (!visible) return;
    let stepped = false;
    if (sim.running()) {
      const t0 = performance.now();
      do { sim.tick(); stepped = true; } while (sim.running() && performance.now() - t0 < 8);
      if (!sim.running()) updateInfo();
      if (autoFit && !session) fit(false);
      dirty = true;
    }
    if (dirty) draw();
    dirty = false;
    if (sim.running() || stepped) raf = requestAnimationFrame(step);
  }

  function nodeColor(o) {
    if (o.path === hereNote() && o.kind === "note") return colors.acc;
    if (o.group) return o.group;
    if (o.kind === "attachment") return colors.image;
    if (o.kind === "tag") return colors.tag;
    if (o.kind === "unresolved") return colors.faint;
    return colors.muted;
  }

  function draw() {
    if (!colors) readColors();
    frames++;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!nodes.length) return;
    ctx.save();
    ctx.translate(vp.x, vp.y);
    ctx.scale(vp.k, vp.k);
    const fading = !!lit;
    const px = 1 / vp.k;
    // edges: normal ones, then the lit ones on top
    const edgeAlpha = nodes.length > 1500 ? 0.35 : 0.55;
    ctx.lineWidth = px;
    ctx.strokeStyle = colors.faint;
    ctx.globalAlpha = fading ? 0.1 : edgeAlpha;
    ctx.beginPath();
    for (const e of edges) {
      if (fading && (e.a === hover || e.b === hover)) continue;
      ctx.moveTo(e.a.x, e.a.y);
      ctx.lineTo(e.b.x, e.b.y);
    }
    ctx.stroke();
    if (fading) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = colors.acc;
      ctx.lineWidth = 1.6 * px;
      ctx.beginPath();
      for (const e of edges) {
        if (e.a !== hover && e.b !== hover) continue;
        ctx.moveTo(e.a.x, e.a.y);
        ctx.lineTo(e.b.x, e.b.y);
      }
      ctx.stroke();
    }
    // nodes: one path per colour; unresolved ones are rings
    const fills = new Map();
    const rings = [];
    for (const o of nodes) {
      if (fading && !lit.has(o)) continue;
      if (o.kind === "unresolved") { rings.push(o); continue; }
      const c = nodeColor(o);
      let path = fills.get(c);
      if (!path) fills.set(c, (path = new Path2D()));
      path.moveTo(o.x + o.r, o.y);
      path.arc(o.x, o.y, o.r, 0, Math.PI * 2);
    }
    ctx.globalAlpha = 1;
    for (const [c, path] of fills) { ctx.fillStyle = c; ctx.fill(path); }
    ctx.lineWidth = 1.4 * px;
    ctx.strokeStyle = colors.faint;
    ctx.beginPath();
    for (const o of rings) { ctx.moveTo(o.x + o.r, o.y); ctx.arc(o.x, o.y, o.r, 0, Math.PI * 2); }
    ctx.stroke();
    if (fading) {
      // the rest, faded
      ctx.globalAlpha = 0.13;
      const rest = new Map();
      for (const o of nodes) {
        if (lit.has(o)) continue;
        const c = o.kind === "unresolved" ? colors.faint : nodeColor(o);
        let path = rest.get(c);
        if (!path) rest.set(c, (path = new Path2D()));
        path.moveTo(o.x + o.r, o.y);
        path.arc(o.x, o.y, o.r, 0, Math.PI * 2);
      }
      for (const [c, path] of rest) { ctx.fillStyle = c; ctx.fill(path); }
      ctx.globalAlpha = 1;
    }
    if (hover) {
      ctx.lineWidth = 2 * px;
      ctx.strokeStyle = colors.acc;
      ctx.beginPath();
      ctx.arc(hover.x, hover.y, hover.r + 2.5 * px, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
    // labels, in screen space
    const fade = clamp((vp.k - LABEL_K * 0.6) / (LABEL_K * 0.5), 0, 1);
    if (fade > 0 || fading) {
      ctx.font = "12px system-ui, -apple-system, Segoe UI, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillStyle = colors.text;
      for (const o of nodes) {
        const strong = fading && lit.has(o);
        if (fading && !strong) continue;
        const sx = o.x * vp.k + vp.x;
        const sy = o.y * vp.k + vp.y + o.r * vp.k + 3;
        if (sx < -80 || sx > w + 80 || sy < -20 || sy > h + 20) continue;
        ctx.globalAlpha = strong ? 1 : fade * (o.kind === "unresolved" ? 0.6 : 0.9);
        ctx.fillText(o.name.length > 36 ? o.name.slice(0, 35) + "…" : o.name, sx, sy);
      }
      ctx.globalAlpha = 1;
    }
  }

  function fit(animate = true) {
    if (!nodes.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const o of nodes) {
      x0 = Math.min(x0, o.x - o.r);
      x1 = Math.max(x1, o.x + o.r);
      y0 = Math.min(y0, o.y - o.r);
      y1 = Math.max(y1, o.y + o.r + 16);
    }
    const pad = local ? 24 : 48;
    const aw = local || !state.graph.panelOpen ? w : Math.max(w - 250, w * 0.5);
    const k = clamp(Math.min((aw - pad * 2) / Math.max(1, x1 - x0), (h - pad * 2) / Math.max(1, y1 - y0)), 0.08, local ? 1.5 : 1.6);
    vp = { k, x: aw / 2 - ((x0 + x1) / 2) * k, y: h / 2 - ((y0 + y1) / 2) * k };
    if (animate) { autoFit = true; invalidate(); }
  }

  function resize() {
    const r = container.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    // The layout size, not the drawn one: on a zoomed canvas card the box is scaled, the pixels are sharpened by that scale.
    const lw = container.clientWidth || r.width;
    const lh = container.clientHeight || r.height;
    dpr = (window.devicePixelRatio || 1) * (pin && lw ? Math.min(3, Math.max(0.5, r.width / lw)) : 1);
    w = Math.round(lw);
    h = Math.round(lh);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + "px";
    canvas.style.height = h + "px";
    if (autoFit) fit(false);
    invalidate();
  }

  // ---- pointer ---------------------------------------------------------------------------------------------------------------

  const toWorld = (sx, sy) => ({ x: (sx - vp.x) / vp.k, y: (sy - vp.y) / vp.k });

  function local2(e) {
    const r = canvas.getBoundingClientRect();
    // On a transformed page (a graph card on a zoomed canvas) the box is scaled: back to the canvas' own pixels.
    const kx = r.width ? w / r.width : 1;
    const ky = r.height ? h / r.height : 1;
    return { x: (e.clientX - r.left) * kx, y: (e.clientY - r.top) * ky };
  }

  function nodeAt(sx, sy) {
    const p = toWorld(sx, sy);
    let best = null;
    let bestD = Infinity;
    const slack = 3 / vp.k;
    for (const o of nodes) {
      const dx = o.x - p.x;
      const dy = o.y - p.y;
      const d = dx * dx + dy * dy;
      const rr = o.r + slack;
      if (d <= rr * rr && d < bestD) { best = o; bestD = d; }
    }
    return best;
  }

  function setHover(o) {
    if (o === hover) return;
    hover = o;
    lit = o ? new Set([o, ...adj.get(o)]) : null;
    canvas.style.cursor = o ? "pointer" : "";
    invalidate();
  }

  function onDown(e) {
    if (e.button === 2) return;
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, local2(e));
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      session = { type: "pinch", d: Math.hypot(a.x - b.x, a.y - b.y) || 1, k: vp.k };
      autoFit = false;
      return;
    }
    const p = local2(e);
    const hit = nodeAt(p.x, p.y);
    if (hit) {
      session = { type: "node", node: hit, sx: p.x, sy: p.y, moved: false, ctrl: e.ctrlKey || e.metaKey };
      hit.fx = hit.x;
      hit.fy = hit.y;
    } else {
      session = { type: "pan", sx: p.x, sy: p.y, ox: vp.x, oy: vp.y, moved: false };
    }
  }

  function onMove(e) {
    const p = local2(e);
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
    if (!session) {
      setHover(nodeAt(p.x, p.y));
      return;
    }
    if (session.type === "pinch") {
      if (pointers.size < 2) return;
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, clamp(session.k * (d / session.d), MIN_K, MAX_K) / vp.k);
      return;
    }
    if (!session.moved && Math.hypot(p.x - session.sx, p.y - session.sy) < DRAG_PX) return;
    session.moved = true;
    if (session.type === "pan") {
      autoFit = false;
      vp = { ...vp, x: session.ox + p.x - session.sx, y: session.oy + p.y - session.sy };
      canvas.style.cursor = "grabbing";
      invalidate();
    } else {
      const wp = toWorld(p.x, p.y);
      session.node.fx = wp.x;
      session.node.fy = wp.y;
      setHover(session.node);
      sim.reheat(0.3);
      invalidate();
    }
  }

  function onUp(e) {
    pointers.delete(e.pointerId);
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    const s = session;
    if (!s) return;
    if (s.type === "pinch") { if (!pointers.size) session = null; return; }
    session = null;
    canvas.style.cursor = s.type === "pan" ? "" : hover ? "pointer" : "";
    if (s.type === "node") {
      s.node.fx = s.node.fy = null;
      if (!s.moved) openNode(s.node, paneIndex, e.ctrlKey || e.metaKey);
    }
  }

  function zoomAt(sx, sy, factor) {
    const k = clamp(vp.k * factor, MIN_K, MAX_K);
    const f = k / vp.k;
    vp = { k, x: sx - (sx - vp.x) * f, y: sy - (sy - vp.y) * f };
    autoFit = false;
    invalidate();
  }

  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onUp);
  canvas.addEventListener("pointerleave", () => { if (!session) setHover(null); });
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const p = local2(e);
    zoomAt(p.x, p.y, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
  }, { passive: false });
  canvas.addEventListener("dblclick", (e) => { const p = local2(e); if (!nodeAt(p.x, p.y)) { autoFit = true; fit(); } });
  canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const p = local2(e);
    const hit = nodeAt(p.x, p.y);
    if (!hit) return;
    setHover(hit);
    const file = hit.kind === "note" || hit.kind === "attachment";
    menuAt(e, [
      { label: hit.kind === "unresolved" ? "Create note" : hit.kind === "tag" ? "Search this tag" : "Open", run: () => openNode(hit, paneIndex, false) },
      { label: "Open in other pane", keys: "Ctrl+click", disabled: !file, run: () => openNode(hit, paneIndex, true) },
      { label: "Reveal in file tree", disabled: !file, run: () => { reveal(hit.path); state.leftOpen = true; emit("layout"); setPane("files"); } },
      ...(file ? [{ sep: true }, moveToItem(hit.path)] : []),
    ], { label: "Graph node menu" });
  });

  // ---- the settings panel (global) ------------------------------------------------------------------------------------------------

  const controls = {};
  let panel = null;

  function buildPanel() {
    const s = state.graph;
    const set = (patch) => { Object.assign(state.graph, patch); emit("graph"); };
    const toggle = (key, label) => {
      const input = el("input", { type: "checkbox", id: "gv-" + key, onchange: () => set({ [key]: input.checked }) });
      controls[key] = input;
      return el("label.gv-row", { for: "gv-" + key }, el("span", {}, label), input);
    };
    const slider = (key, label, min, max, step) => {
      const input = el("input", { type: "range", id: "gv-" + key, min, max, step, oninput: () => set({ [key]: +input.value }) });
      controls[key] = input;
      return el("label.gv-row.gv-slider", { for: "gv-" + key }, el("span", {}, label), input);
    };
    const search = el("input.gv-search", { type: "search", id: "gv-search", placeholder: "Search files…", "aria-label": "Filter the graph", spellcheck: "false" });
    let t = null;
    search.addEventListener("input", () => { state.graph.search = search.value; clearTimeout(t); t = setTimeout(() => emit("graph"), 120); });
    controls.search = search;
    const groups = el("textarea.gv-groups", { id: "gv-groups", rows: "3", spellcheck: "false", placeholder: "folder:Projects -> #f59e0b\ntag:work -> #60a5fa", "aria-label": "Colour groups" });
    groups.addEventListener("input", () => { state.graph.groups = groups.value; clearTimeout(t); t = setTimeout(() => emit("graph"), 200); });
    controls.groups = groups;
    const body = el("div.gv-panel-body", {},
      search,
      el("div.gv-section", {}, "Filters"),
      toggle("tags", "Tags"),
      toggle("attachments", "Attachments"),
      toggle("unresolved", "Unresolved"),
      toggle("orphans", "Orphans"),
      el("div.gv-section", {}, "Groups"),
      groups,
      el("div.gv-section", {}, "Display"),
      slider("nodeSize", "Node size", 0.4, 2.5, 0.05),
      slider("linkDistance", "Link distance", 20, 200, 1),
      slider("repulsion", "Repel force", 10, 400, 1),
      el("button.gv-btn", { type: "button", id: "gv-animate", onclick: () => animate() }, "Animate"),
    );
    const head = el("button.gv-head", { type: "button", id: "gv-panel-toggle", "aria-expanded": String(s.panelOpen), "aria-controls": "gv-panel-body", title: "Graph settings", onclick: () => set({ panelOpen: !state.graph.panelOpen }) },
      el("span", { html: icon("settings", 14) }), el("span", {}, "Graph"), el("span.gv-chev", { html: icon("chevron", 12) }));
    body.id = "gv-panel-body";
    panel = el("div.gv-panel", { id: "gv-panel" }, head, body);
    root.append(panel);
    const fitBtn = el("button.gv-fit", { type: "button", title: "Fit to view", "aria-label": "Fit the graph to the view", html: icon("fit", 16), onclick: () => { autoFit = true; fit(); } });
    root.append(fitBtn);
  }

  function buildLocalBar() {
    const out = el("span.gv-depth-value", { id: "gvl-depth-value" });
    const input = el("input", { type: "range", id: "gvl-depth", min: "1", max: "3", step: "1", "aria-label": "Depth of the local graph", oninput: () => { if (pin) { pin.depth = +input.value; if (pin.onDepth) pin.onDepth(pin.depth); syncControls(); rebuild({ refit: true }); } else { state.graph.depth = +input.value; emit("graph"); } } });
    controls.depth = input;
    controls.depthOut = out;
    const bar = el("div.gv-lbar", {},
      el("span", {}, "Depth"), input, out,
      el("button.gv-fit-inline", { type: "button", id: "gvl-global", title: "Open the graph view", "aria-label": "Open the graph view", onclick: () => openGraphTab(), html: icon("graph", 14) }));
    root.append(bar);
  }

  /** The animate button: everything starts over from the spiral. */
  function animate() {
    spiral(nodes);
    for (const o of nodes) { o.fx = o.fy = null; }
    sim.reheat(1);
    autoFit = true;
    invalidate();
  }

  function syncControls() {
    const s = state.graph;
    for (const key of ["tags", "attachments", "unresolved", "orphans"]) if (controls[key]) controls[key].checked = !!s[key];
    for (const key of ["nodeSize", "linkDistance", "repulsion", "depth"]) if (controls[key] && document.activeElement !== controls[key]) controls[key].value = String(key === "depth" ? depthNow() : s[key]);
    if (controls.depthOut) controls.depthOut.textContent = String(depthNow());
    if (controls.search && document.activeElement !== controls.search) controls.search.value = s.search;
    if (controls.groups && document.activeElement !== controls.groups) controls.groups.value = s.groups;
    if (panel) {
      panel.classList.toggle("open", !!s.panelOpen);
      const head = panel.querySelector(".gv-head");
      if (head) head.setAttribute("aria-expanded", String(!!s.panelOpen));
    }
  }

  // ---- reacting to settings and the world ------------------------------------------------------------------------------------

  let applied = { ...state.graph };
  function onSettings() {
    const s = state.graph;
    syncControls();
    const was = applied;
    applied = { ...s };
    if (!visible) return;
    if (s.linkDistance !== was.linkDistance) { sim.params.linkDistance = s.linkDistance; sim.reheat(0.6); }
    if (s.repulsion !== was.repulsion) { sim.params.repulsion = s.repulsion; sim.reheat(0.6); }
    if (s.nodeSize !== was.nodeSize) { sizeNodes(); sim.reheat(0.3); }
    if (s.unresolved !== was.unresolved || s.attachments !== was.attachments || s.tags !== was.tags) { load(); return; }
    if (s.search !== was.search || s.orphans !== was.orphans || s.groups !== was.groups || (local && !pin && s.depth !== was.depth)) rebuild({ refit: true });
    invalidate();
  }

  const offs = [
    on("graph", onSettings),
    on("graphcurrent", () => { if (!visible || pin) return; if (local) rebuild(); else invalidate(); }),
    on("tree", () => { if (visible) soon(250); }),
  ];
  onEvent("links.changed", () => { if (visible) soon(); });

  const resizeObs = new ResizeObserver(() => { if (visible) resize(); });
  resizeObs.observe(container);
  const themeObs = new MutationObserver(() => { colors = null; invalidate(); });
  themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style"] });

  if (!local) buildPanel(); else buildLocalBar();
  syncControls();

  // ---- test hook ---------------------------------------------------------------------------------------------------------------

  const api = {
    get nodes() { return nodes; },
    get edges() { return edges; },
    get hover() { return hover ? hover.path : null; },
    get highlighted() { return lit ? [...lit].map((o) => o.path).sort() : []; },
    get settled() { return !sim.running(); },
    get alpha() { return sim.alpha; },
    get scale() { return vp.k; },
    get frames() { return frames; },
    get canvas() { return canvas; },
    get loaded() { return loaded; },
    get current() { return hereNote(); },
    get depth() { return depthNow(); },
    get dpr() { return dpr; },
    /** Where a node is on the page, in client coordinates (for the tests to point at it). */
    pointOf(path) {
      const o = byPath.get(path);
      if (!o) return null;
      const r = canvas.getBoundingClientRect();
      return { x: r.left + o.x * vp.k + vp.x, y: r.top + o.y * vp.k + vp.y };
    },
    fit: () => { autoFit = true; fit(); },
    reload: () => load(),
  };

  return {
    api,
    show() {
      const was = visible;
      visible = true;
      resize();
      if (was) { invalidate(); return; }
      if (pin) (window.__graphCards = window.__graphCards || new Set()).add(api);
      else if (local) window.__graphLocal = api; else window.__graph = api;
      trackCurrent();
      applied = { ...state.graph };
      sim.params.linkDistance = state.graph.linkDistance;
      sim.params.repulsion = state.graph.repulsion;
      syncControls();
      if (!loaded || sig !== JSON.stringify(wanted())) load(); else rebuild();
      invalidate();
    },
    resize() { if (visible) resize(); },
    hide() {
      visible = false;
      cancelAnimationFrame(raf);
      raf = 0;
      pointers.clear();
      session = null;
      if (pin && window.__graphCards) window.__graphCards.delete(api);
      const mine = local ? window.__graphLocal : window.__graph;
      if (mine === api) { if (local) window.__graphLocal = null; else window.__graph = null; }
    },
    destroy() {
      this.hide();
      for (const off of offs) off();
      clearTimeout(loadTimer);
      resizeObs.disconnect();
      themeObs.disconnect();
      root.remove();
    },
  };
}
