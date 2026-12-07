// The parts of the canvas view that are plain data and geometry (no DOM): colours, ids, the anchors and curves of
// edges, bounding boxes, and the undo history. JSON Canvas 1.0 (jsoncanvas.org): nodes {id, type, x, y, width, height,
// color?} and edges {id, fromNode, fromSide?, toNode, toSide?, fromEnd?, toEnd?, color?, label?}.

export const GRID = 20;
export const MIN_W = 60;
export const MIN_H = 40;

/** The preset colours "1" to "6" (red, orange, yellow, green, cyan, purple), as in the JSON Canvas spec's suggestions. */
export const PRESETS = { 1: "#fb464c", 2: "#e9973f", 3: "#e0de71", 4: "#44cf6e", 5: "#53dfdd", 6: "#a882ff" };
export const PRESET_NAMES = { 1: "Red", 2: "Orange", 3: "Yellow", 4: "Green", 5: "Cyan", 6: "Purple" };

/** The CSS colour of a canvas colour ("1".."6" or "#rrggbb"), or "" for none or something unknown. */
export function colorOf(c) {
  if (c === undefined || c === null || c === "") return "";
  const s = String(c);
  if (PRESETS[s]) return PRESETS[s];
  return /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s) ? s : "";
}

/** A new id: 16 hex digits, like the ones other canvas apps write. */
export function newId() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const snap = (v, step = GRID) => Math.round(v / step) * step;

export function boxOf(n) {
  return { x: n.x, y: n.y, w: n.width, h: n.height };
}

/** The box around nodes (or null for none). */
export function bounds(nodes) {
  if (!nodes.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of nodes) {
    x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y);
    x1 = Math.max(x1, n.x + n.width); y1 = Math.max(y1, n.y + n.height);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function contains(outer, inner) {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
}

export function intersects(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** The nodes that lie completely inside the group `g` (other than itself): what moves with it. */
export function groupMembers(nodes, g) {
  const box = boxOf(g);
  return nodes.filter((n) => n !== g && contains(box, boxOf(n)));
}

const DIR = { top: [0, -1], right: [1, 0], bottom: [0, 1], left: [-1, 0] };
export const SIDES = ["top", "right", "bottom", "left"];

/** The middle of a side of a node. */
export function anchor(n, side) {
  switch (side) {
    case "top": return { x: n.x + n.width / 2, y: n.y };
    case "bottom": return { x: n.x + n.width / 2, y: n.y + n.height };
    case "left": return { x: n.x, y: n.y + n.height / 2 };
    default: return { x: n.x + n.width, y: n.y + n.height / 2 };
  }
}

/** The side of `n` that faces the point (px, py). */
export function sideToward(n, px, py) {
  const cx = n.x + n.width / 2;
  const cy = n.y + n.height / 2;
  const dx = (px - cx) / n.width;
  const dy = (py - cy) / n.height;
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? "right" : "left";
  return dy > 0 ? "bottom" : "top";
}

/** The geometry of an edge between two nodes: the two ends, their sides, the control points and the middle. */
export function edgeGeometry(edge, from, to) {
  const fromSide = SIDES.includes(edge.fromSide) ? edge.fromSide : sideToward(from, to.x + to.width / 2, to.y + to.height / 2);
  const toSide = SIDES.includes(edge.toSide) ? edge.toSide : sideToward(to, from.x + from.width / 2, from.y + from.height / 2);
  return curve(anchor(from, fromSide), fromSide, anchor(to, toSide), toSide);
}

/** A cubic curve leaving p0 away from `side0` and arriving at p1 from `side1` (side1 null: the end is a free point). */
export function curve(p0, side0, p1, side1) {
  const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  const k = Math.min(200, Math.max(36, dist * 0.45));
  const d0 = DIR[side0];
  const d1 = side1 ? DIR[side1] : [-d0[0], -d0[1]];
  const c0 = { x: p0.x + d0[0] * k, y: p0.y + d0[1] * k };
  const c1 = { x: p1.x + d1[0] * k, y: p1.y + d1[1] * k };
  const mid = {
    x: (p0.x + 3 * c0.x + 3 * c1.x + p1.x) / 8,
    y: (p0.y + 3 * c0.y + 3 * c1.y + p1.y) / 8,
  };
  const d = `M${r(p0.x)} ${r(p0.y)} C${r(c0.x)} ${r(c0.y)} ${r(c1.x)} ${r(c1.y)} ${r(p1.x)} ${r(p1.y)}`;
  return { p0, p1, c0, c1, side0, side1, mid, d };
}

const r = (v) => Math.round(v * 10) / 10;

/** The path of an arrowhead whose tip is `tip` and that points along (dx, dy). */
export function arrowPath(tip, dx, dy, size = 11) {
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const bx = tip.x - ux * size;
  const by = tip.y - uy * size;
  const nx = -uy * size * 0.5;
  const ny = ux * size * 0.5;
  return `M${r(tip.x)} ${r(tip.y)} L${r(bx + nx)} ${r(by + ny)} L${r(bx - nx)} ${r(by - ny)} Z`;
}

/** The ends of an edge that carry an arrow: toEnd defaults to an arrow, fromEnd to none (as in the spec). */
export function endsOf(edge) {
  return { from: edge.fromEnd === "arrow", to: (edge.toEnd ?? "arrow") === "arrow" };
}

/**
 * Undo history of whole snapshots (the JSON text of nodes and edges). `push` is called before a change, `undo` and `redo`
 * give the snapshot to go to, given the current one.
 */
export function createHistory(limit = 200) {
  const past = [];
  const future = [];
  return {
    push(snapshot) {
      if (past.length && past[past.length - 1] === snapshot) return;
      past.push(snapshot);
      if (past.length > limit) past.shift();
      future.length = 0;
    },
    /** Drops the last snapshot (a change that turned out to change nothing). */
    drop() { past.pop(); },
    undo(current) {
      const s = past.pop();
      if (s === undefined) return null;
      future.push(current);
      return s;
    },
    redo(current) {
      const s = future.pop();
      if (s === undefined) return null;
      past.push(current);
      return s;
    },
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
    clear() { past.length = 0; future.length = 0; },
  };
}
