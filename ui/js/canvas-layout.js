// The layout tools of the canvas view as plain geometry (no DOM): align, distribute, tidy up and the layered auto-layout.
// Every function takes cards ({ id, x, y, width, height, type }) and returns a Map card -> { x, y } of the new positions of
// the cards that move; the view applies them (a group takes the cards inside it along) as one undoable change.
import { GRID, snap } from "./canvas-model.js";

const GAP = 40;

/** `mode`: left | center | right | top | middle | bottom. Cards line up with the box around all of them. */
export function align(list, mode) {
  const out = new Map();
  if (list.length < 2) return out;
  const x0 = Math.min(...list.map((n) => n.x));
  const x1 = Math.max(...list.map((n) => n.x + n.width));
  const y0 = Math.min(...list.map((n) => n.y));
  const y1 = Math.max(...list.map((n) => n.y + n.height));
  for (const n of list) {
    let { x, y } = n;
    if (mode === "left") x = x0;
    else if (mode === "right") x = x1 - n.width;
    else if (mode === "center") x = (x0 + x1) / 2 - n.width / 2;
    else if (mode === "top") y = y0;
    else if (mode === "bottom") y = y1 - n.height;
    else if (mode === "middle") y = (y0 + y1) / 2 - n.height / 2;
    if (x !== n.x || y !== n.y) out.set(n, { x, y });
  }
  return out;
}

/** `axis`: "h" (equal gaps between the cards of a row) or "v". The outermost cards stay where they are. */
export function distribute(list, axis) {
  const out = new Map();
  if (list.length < 3) return out;
  const h = axis === "h";
  const pos = (n) => (h ? n.x : n.y);
  const size = (n) => (h ? n.width : n.height);
  const sorted = [...list].sort((a, b) => pos(a) + size(a) / 2 - (pos(b) + size(b) / 2));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const span = pos(last) + size(last) - pos(first);
  const total = sorted.reduce((a, n) => a + size(n), 0);
  const gap = (span - total) / (sorted.length - 1);
  let at = pos(first) + size(first) + gap;
  for (const n of sorted.slice(1, -1)) {
    const p = Math.round(at);
    if (p !== pos(n)) out.set(n, h ? { x: p, y: n.y } : { x: n.x, y: p });
    at += size(n) + gap;
  }
  return out;
}

/** Arranges cards in a neat grid in reading order (rows found from their heights, then left to right), from the top left. */
export function tidy(list) {
  const out = new Map();
  if (list.length < 2) return out;
  const x0 = Math.min(...list.map((n) => n.x));
  const y0 = Math.min(...list.map((n) => n.y));
  const cols = Math.max(1, Math.ceil(Math.sqrt(list.length * 1.3)));
  const byY = [...list].sort((a, b) => a.y + a.height / 2 - (b.y + b.height / 2) || a.x - b.x);
  const rows = [];
  for (let i = 0; i < byY.length; i += cols) rows.push(byY.slice(i, i + cols).sort((a, b) => a.x - b.x));
  const colW = Array.from({ length: cols }, (_, c) => Math.max(0, ...rows.map((r) => (r[c] ? r[c].width : 0))));
  let y = snap(y0);
  for (const row of rows) {
    let x = snap(x0);
    row.forEach((n, c) => {
      if (x !== n.x || y !== n.y) out.set(n, { x, y });
      x += snap(colW[c] + GAP, GRID / 2 || 10);
    });
    y += snap(Math.max(...row.map((n) => n.height)) + GAP, GRID / 2 || 10);
  }
  return out;
}

/**
 * Layered layout following the edges ({ from, to } ids). `units` are the things to place (a card, or a group with everything
 * in it as one box); `dir` is "LR" (layers left to right) or "TB". Returns Map unit -> { x, y } (top left), anchored at the
 * top left of where the units were.
 */
export function layered(units, links, dir = "LR") {
  const out = new Map();
  if (units.length < 2) return out;
  const ids = new Set(units.map((u) => u.id));
  const succ = new Map(units.map((u) => [u.id, []]));
  const pred = new Map(units.map((u) => [u.id, []]));
  const seenLink = new Set();
  for (const l of links) {
    if (!ids.has(l.from) || !ids.has(l.to) || l.from === l.to) continue;
    const k = l.from + ">" + l.to;
    if (seenLink.has(k)) continue;
    seenLink.add(k);
    succ.get(l.from).push(l.to);
    pred.get(l.to).push(l.from);
  }
  // Break cycles: edges that close a loop in a depth-first walk are left out of the layering.
  const state = new Map();
  const back = new Set();
  const order = [...units].sort((a, b) => a.x - b.x || a.y - b.y).map((u) => u.id);
  const visit = (id) => {
    state.set(id, 1);
    for (const t of succ.get(id)) {
      if (state.get(t) === 1) back.add(id + ">" + t);
      else if (!state.has(t)) visit(t);
    }
    state.set(id, 2);
  };
  for (const id of order) if (!state.has(id)) visit(id);
  const down = new Map(units.map((u) => [u.id, succ.get(u.id).filter((t) => !back.has(u.id + ">" + t))]));
  const up = new Map(units.map((u) => [u.id, []]));
  for (const [a, ts] of down) for (const t of ts) up.get(t).push(a);
  // Longest path from a root gives the layer.
  const layer = new Map();
  const depth = (id) => {
    if (layer.has(id)) return layer.get(id);
    layer.set(id, 0);
    const d = up.get(id).length ? 1 + Math.max(...up.get(id).map(depth)) : 0;
    layer.set(id, d);
    return d;
  };
  for (const u of units) depth(u.id);
  // Cards with no edge at all go to a layer of their own after the connected ones.
  const loose = units.filter((u) => !down.get(u.id).length && !up.get(u.id).length);
  const connected = units.filter((u) => !loose.includes(u));
  let nLayers = connected.length ? Math.max(...connected.map((u) => layer.get(u.id))) + 1 : 0;
  const layers = Array.from({ length: nLayers }, () => []);
  for (const u of connected) layers[layer.get(u.id)].push(u);
  if (loose.length) {
    const perCol = Math.max(1, Math.ceil(Math.sqrt(loose.length)));
    const cols = Math.ceil(loose.length / perCol);
    const sortedLoose = [...loose].sort((a, b) => a.y - b.y || a.x - b.x);
    for (let c = 0; c < cols; c++) layers.push(sortedLoose.slice(c * perCol, (c + 1) * perCol));
    nLayers = layers.length;
  }
  // Order inside the layers by the average position of the neighbours (a few sweeps), starting from where they are now.
  const cross = dir === "LR" ? (u) => u.y + u.height / 2 : (u) => u.x + u.width / 2;
  const rank = new Map();
  layers.forEach((l) => { l.sort((a, b) => cross(a) - cross(b)); l.forEach((u, i) => rank.set(u.id, i)); });
  const sweep = (list, nb) => {
    for (const l of list) {
      const key = new Map(l.map((u) => {
        const ns = nb.get(u.id) || [];
        return [u.id, ns.length ? ns.reduce((a, id) => a + rank.get(id), 0) / ns.length : rank.get(u.id)];
      }));
      l.sort((a, b) => key.get(a.id) - key.get(b.id) || rank.get(a.id) - rank.get(b.id));
      l.forEach((u, i) => rank.set(u.id, i));
    }
  };
  for (let i = 0; i < 4; i++) { sweep(layers.slice(1), up); sweep([...layers].reverse().slice(1), down); }
  // Positions: layers along the main axis, cards stacked and centred across it.
  const lr = dir === "LR";
  const main = (u) => (lr ? u.width : u.height);
  const side = (u) => (lr ? u.height : u.width);
  const extent = layers.map((l) => l.reduce((a, u) => a + side(u), 0) + GAP * Math.max(0, l.length - 1));
  const widest = Math.max(...extent);
  const bx = Math.min(...units.map((u) => u.x));
  const by = Math.min(...units.map((u) => u.y));
  const origin = snap(lr ? bx : by);
  const crossOrigin = snap(lr ? by : bx);
  let at = origin;
  layers.forEach((l, i) => {
    let c = crossOrigin + (widest - extent[i]) / 2;
    for (const u of l) {
      const p = lr ? { x: Math.round(at), y: Math.round(c) } : { x: Math.round(c), y: Math.round(at) };
      c += side(u) + GAP;
      if (p.x !== u.x || p.y !== u.y) out.set(u, p);
    }
    at += Math.max(0, ...l.map(main)) + GAP * 2;
  });
  return out;
}
