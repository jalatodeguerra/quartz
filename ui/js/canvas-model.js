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

/** The size of a card (`width`, `height`) or of a drawing (`w`, `h`). */
export const wOf = (n) => n.width ?? n.w ?? 0;
export const hOf = (n) => n.height ?? n.h ?? 0;

export function boxOf(n) {
  return { x: n.x, y: n.y, w: wOf(n), h: hOf(n) };
}

/** The box around nodes (or null for none). */
export function bounds(nodes) {
  if (!nodes.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of nodes) {
    x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y);
    x1 = Math.max(x1, n.x + wOf(n)); y1 = Math.max(y1, n.y + hOf(n));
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

export const EDGE_STYLES = ["solid", "dashed", "dotted"];
export const EDGE_PATHS = ["curved", "straight", "elbow"];
export const EDGE_WIDTHS = [1, 2, 3, 5];
export const DEFAULT_EDGE_WIDTH = 2;

const quartzOf = (o) => (o && o.quartz && typeof o.quartz === "object" && !Array.isArray(o.quartz) ? o.quartz : {});

/** The look of an edge kept in its `quartz` field: line style, path shape, thickness and where along the path its label sits. */
export function edgeLook(edge) {
  const q = quartzOf(edge);
  return {
    style: EDGE_STYLES.includes(q.style) ? q.style : "solid",
    path: EDGE_PATHS.includes(q.path) ? q.path : "curved",
    width: Number.isFinite(q.width) && q.width > 0 && q.width <= 12 ? q.width : DEFAULT_EDGE_WIDTH,
    labelAt: Number.isFinite(q.labelAt) ? Math.min(0.95, Math.max(0.05, q.labelAt)) : 0.5,
  };
}

/** `edge.quartz` with `key` set to `value` (removed when `value` is undefined); `quartz` itself goes when it ends up empty. */
export function withQuartz(o, key, value) {
  const q = { ...quartzOf(o) };
  if (value === undefined) delete q[key]; else q[key] = value;
  if (Object.keys(q).length) o.quartz = q; else delete o.quartz;
}

/** The `stroke-dasharray` of a line style at a thickness ("" for solid). */
export function dashOf(style, width = DEFAULT_EDGE_WIDTH) {
  if (style === "dashed") return `${r(width * 4 + 4)} ${r(width * 3 + 3)}`;
  if (style === "dotted") return `0.1 ${r(width * 2 + 3)}`;
  return "";
}

/** The geometry of an edge between two nodes: the two ends, their sides, the path (`d`, `pts`), the middle and the arrows. */
export function edgeGeometry(edge, from, to) {
  const fromSide = SIDES.includes(edge.fromSide) ? edge.fromSide : sideToward(from, to.x + to.width / 2, to.y + to.height / 2);
  const toSide = SIDES.includes(edge.toSide) ? edge.toSide : sideToward(to, from.x + from.width / 2, from.y + from.height / 2);
  const look = edgeLook(edge);
  const g = shapePath(look.path, anchor(from, fromSide), fromSide, anchor(to, toSide), toSide);
  g.look = look;
  return g;
}

/** A path from p0 (leaving `side0`) to p1 (arriving at `side1`; null: a free point) of one of the shapes of EDGE_PATHS. */
export function shapePath(shape, p0, side0, p1, side1) {
  if (shape === "straight") return finishPath(p0, side0, p1, side1, [p0, p1]);
  if (shape === "elbow") return finishPath(p0, side0, p1, side1, elbowPoints(p0, side0, p1, side1), true);
  return curve(p0, side0, p1, side1);
}

const STUB = 24;

function elbowPoints(p0, side0, p1, side1) {
  const d0 = DIR[side0];
  const d1 = side1 ? DIR[side1] : [-d0[0], -d0[1]];
  const a = { x: p0.x + d0[0] * STUB, y: p0.y + d0[1] * STUB };
  const b = { x: p1.x + d1[0] * STUB, y: p1.y + d1[1] * STUB };
  const h0 = d0[0] !== 0;
  const h1 = d1[0] !== 0;
  let mid;
  if (h0 && h1) { const mx = (a.x + b.x) / 2; mid = [{ x: mx, y: a.y }, { x: mx, y: b.y }]; }
  else if (!h0 && !h1) { const my = (a.y + b.y) / 2; mid = [{ x: a.x, y: my }, { x: b.x, y: my }]; }
  else if (h0) mid = [{ x: b.x, y: a.y }];
  else mid = [{ x: a.x, y: b.y }];
  const pts = [p0, a, ...mid, b, p1];
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - p.x) < 0.5 && Math.abs(last.y - p.y) < 0.5) continue;
    const prev = out[out.length - 2];
    if (last && prev && ((Math.abs(prev.x - last.x) < 0.5 && Math.abs(last.x - p.x) < 0.5) || (Math.abs(prev.y - last.y) < 0.5 && Math.abs(last.y - p.y) < 0.5))) out.pop();
    out.push(p);
  }
  return out;
}

/** The d attribute of a polyline with rounded corners. */
function roundedD(pts, rad) {
  let d = `M${r(pts[0].x)} ${r(pts[0].y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1];
    const c = pts[i];
    const b = pts[i + 1];
    const l1 = Math.hypot(a.x - c.x, a.y - c.y) || 1;
    const l2 = Math.hypot(b.x - c.x, b.y - c.y) || 1;
    const k = Math.min(rad, l1 / 2, l2 / 2);
    d += ` L${r(c.x + (a.x - c.x) / l1 * k)} ${r(c.y + (a.y - c.y) / l1 * k)} Q${r(c.x)} ${r(c.y)} ${r(c.x + (b.x - c.x) / l2 * k)} ${r(c.y + (b.y - c.y) / l2 * k)}`;
  }
  const e = pts[pts.length - 1];
  return d + ` L${r(e.x)} ${r(e.y)}`;
}

/** What every path shape offers: the polyline `pts`, its length, `pointAt(t)` and `nearestT(x, y)` (t from 0 to 1 along it). */
function finishPath(p0, side0, p1, side1, pts, rounded = false, extra = {}) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const len = cum[cum.length - 1] || 1;
  const pointAt = (t) => {
    const want = Math.min(1, Math.max(0, t)) * len;
    let i = 1;
    while (i < pts.length - 1 && cum[i] < want) i++;
    const seg = cum[i] - cum[i - 1] || 1;
    const k = (want - cum[i - 1]) / seg;
    return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * k, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * k };
  };
  const nearestT = (x, y) => {
    let best = Infinity;
    let at = 0;
    for (let i = 1; i < pts.length; i++) {
      const ax = pts[i - 1].x, ay = pts[i - 1].y, dx = pts[i].x - ax, dy = pts[i].y - ay;
      const l2 = dx * dx + dy * dy || 1;
      const k = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / l2));
      const dist = Math.hypot(x - (ax + dx * k), y - (ay + dy * k));
      if (dist < best) { best = dist; at = cum[i - 1] + (cum[i] - cum[i - 1]) * k; }
    }
    return at / len;
  };
  const last = pts.length - 1;
  const away = (tip, ref) => ({ tip, dx: tip.x - ref.x || 0.001, dy: tip.y - ref.y || 0.001 });
  const d = extra.d || (rounded ? roundedD(pts, 10) : `M${r(p0.x)} ${r(p0.y)} L${r(p1.x)} ${r(p1.y)}`);
  const g = {
    p0, p1, side0, side1, pts, d, len, pointAt, nearestT,
    from: extra.from || away(p0, pts[1]),
    to: extra.to || away(p1, pts[last - 1]),
  };
  g.mid = pointAt(0.5);
  return g;
}

/** A cubic curve leaving p0 away from `side0` and arriving at p1 from `side1` (side1 null: the end is a free point). */
export function curve(p0, side0, p1, side1) {
  const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  const k = Math.min(200, Math.max(36, dist * 0.45));
  const d0 = DIR[side0];
  const d1 = side1 ? DIR[side1] : [-d0[0], -d0[1]];
  const c0 = { x: p0.x + d0[0] * k, y: p0.y + d0[1] * k };
  const c1 = { x: p1.x + d1[0] * k, y: p1.y + d1[1] * k };
  const pts = [];
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    const u = 1 - t;
    pts.push({
      x: u * u * u * p0.x + 3 * u * u * t * c0.x + 3 * u * t * t * c1.x + t * t * t * p1.x,
      y: u * u * u * p0.y + 3 * u * u * t * c0.y + 3 * u * t * t * c1.y + t * t * t * p1.y,
    });
  }
  const d = `M${r(p0.x)} ${r(p0.y)} C${r(c0.x)} ${r(c0.y)} ${r(c1.x)} ${r(c1.y)} ${r(p1.x)} ${r(p1.y)}`;
  const g = finishPath(p0, side0, p1, side1, pts, false, {
    d,
    from: { tip: p0, dx: p0.x - c0.x || 0.001, dy: p0.y - c0.y || 0.001 },
    to: { tip: p1, dx: p1.x - c1.x || 0.001, dy: p1.y - c1.y || 0.001 },
  });
  g.c0 = c0;
  g.c1 = c1;
  return g;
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

// ---- drawings and shapes -------------------------------------------------------------------------------------------------
// Strokes are not part of JSON Canvas (no node type for them, and other apps would drop an unknown type), so they live in the
// top-level `quartz.drawings` list: {id, tool, color?, width, x, y, w, h, points: [[x, y], ...]} with the points relative to
// (x, y), the corner of the box (w, h) around the stroke. Rectangles, ellipses and diamonds are ordinary text cards with
// `quartz.shape`, so other apps still show a card with its text.

export const DRAW_TOOLS = ["pen", "highlighter", "line", "arrow"];
export const SHAPES = ["rect", "ellipse", "diamond"];
export const PEN_WIDTHS = [2, 4, 8];
export const HIGHLIGHTER_FACTOR = 4;

/** "rect" | "ellipse" | "diamond" for a card drawn as that shape, else "". */
export function shapeOf(n) {
  const s = quartzOf(n).shape;
  return SHAPES.includes(s) ? s : "";
}

/** The drawings of a canvas file (the very objects of the file, or an empty list). */
export function drawingsOf(doc) {
  const q = quartzOf(doc);
  return Array.isArray(q.drawings) ? q.drawings : [];
}

/** Sets the drawings; an empty list removes the field (and `quartz` when nothing else is in it). */
export function setDrawings(doc, list) {
  withQuartz(doc, "drawings", list.length ? list : undefined);
}

const sqDist = (p, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const k = l2 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  const ex = p[0] - (a[0] + dx * k), ey = p[1] - (a[1] + dy * k);
  return ex * ex + ey * ey;
};

/** Ramer-Douglas-Peucker: the points of a stroke without those within `tol` of the line between their neighbours. */
export function simplify(points, tol = 1) {
  if (points.length < 3) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let far = -1;
    let best = tol * tol;
    for (let i = a + 1; i < b; i++) {
      const d = sqDist(points[i], points[a], points[b]);
      if (d > best) { best = d; far = i; }
    }
    if (far >= 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  return points.filter((p, i) => keep[i]);
}

/** The `d` of a smooth stroke through points (relative coordinates): quadratic curves through the midpoints. */
export function strokeD(points) {
  if (!points.length) return "";
  const [x0, y0] = points[0];
  if (points.length === 1) return `M${r(x0)} ${r(y0)} l0.01 0`;
  if (points.length === 2) return `M${r(x0)} ${r(y0)} L${r(points[1][0])} ${r(points[1][1])}`;
  let d = `M${r(x0)} ${r(y0)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const [nx, ny] = points[i + 1];
    d += ` Q${r(x)} ${r(y)} ${r((x + nx) / 2)} ${r((y + ny) / 2)}`;
  }
  const e = points[points.length - 1];
  return d + ` L${r(e[0])} ${r(e[1])}`;
}

/** A drawing from absolute points (simplified here, then made relative to the corner of their box). */
export function makeDrawing(tool, color, width, abs, tol = 1) {
  const pts = tool === "line" || tool === "arrow" ? [abs[0], abs[abs.length - 1]] : simplify(abs, tol);
  const pad = tool === "arrow" ? Math.max(width, 6) * 2 : width / 2 + 1;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  x0 = Math.floor(x0 - pad); y0 = Math.floor(y0 - pad);
  x1 = Math.ceil(x1 + pad); y1 = Math.ceil(y1 + pad);
  const d = { id: newId(), tool, width, x: x0, y: y0, w: x1 - x0, h: y1 - y0, points: pts.map(([x, y]) => [r(x - x0), r(y - y0)]) };
  if (color) d.color = color;
  return d;
}

/** The distance from the world point (x, y) to the stroke of drawing `d` (the line itself, not its box). */
export function strokeDistance(d, x, y) {
  const pts = Array.isArray(d.points) ? d.points : [];
  const p = [x - d.x, y - d.y];
  if (pts.length === 1) return Math.sqrt((p[0] - pts[0][0]) ** 2 + (p[1] - pts[0][1]) ** 2);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) best = Math.min(best, sqDist(p, pts[i - 1], pts[i]));
  return Math.sqrt(best);
}

/** The corners of an arrow head on a line/arrow drawing, as a path (relative coordinates). */
export function drawingArrow(d) {
  const pts = d.points;
  if (!Array.isArray(pts) || pts.length < 2) return "";
  const a = pts[pts.length - 2];
  const b = pts[pts.length - 1];
  return arrowPath({ x: b[0], y: b[1] }, b[0] - a[0], b[1] - a[1], Math.max(10, d.width * 3.2));
}

/** A drawing is sound when it has the numbers the view needs (others come from other tools or older versions: skipped). */
export function validDrawing(d) {
  return !!d && typeof d === "object" && typeof d.id === "string" && Array.isArray(d.points) && [d.x, d.y, d.w, d.h, d.width].every(Number.isFinite);
}

// ---- presentation --------------------------------------------------------------------------------------------------------

/** The groups in the order a presentation shows them: by `quartz.order` when they have one, then in reading order. */
export function slideOrder(nodes) {
  const groups = nodes.filter((n) => n.type === "group");
  const ord = (g) => (Number.isFinite(quartzOf(g).order) ? quartzOf(g).order : Infinity);
  const row = (g) => Math.round(g.y / 120);
  return groups.sort((a, b) => (ord(a) - ord(b)) || (ord(a) === Infinity ? row(a) - row(b) || a.x - b.x || a.y - b.y : 0));
}

// ---- cards <-> notes ---------------------------------------------------------------------------------------------------

/** A file name (no extension) for a note made from the text of a card: its first heading or line, cleaned. */
export function noteNameFrom(text) {
  const line = String(text || "").split(/\r?\n/).map((l) => l.trim()).find((l) => l) || "";
  const name = line
    .replace(/^#{1,6}\s+/, "").replace(/^([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, "").replace(/^>\s?/, "")
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~=]/g, "").replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim()
    .replace(/^\.+/, "").slice(0, 60).trim();
  return name || "Untitled";
}

/** Lines of a card's markdown reduced to plain text with a kind, for the vector export: [{text, kind}] (kind: h1..h3, li, quote, code, p). */
export function flattenMarkdown(text) {
  const out = [];
  let code = false;
  for (const raw of String(text || "").split(/\r?\n/)) {
    if (/^(```|~~~)/.test(raw)) { code = !code; continue; }
    if (code) { out.push({ text: raw, kind: "code" }); continue; }
    if (!raw.trim()) { out.push({ text: "", kind: "p" }); continue; }
    let m;
    let kind = "p";
    let t = raw;
    if ((m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(raw))) { kind = "h" + Math.min(3, m[1].length); t = m[2]; }
    else if ((m = /^(\s*)([-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(raw))) { kind = "li"; t = (m[3] === undefined ? (/\d/.test(m[2]) ? m[2] + " " : "• ") : m[3] === " " ? "☐ " : "☑ ") + m[4]; }
    else if ((m = /^\s*>\s?(.*)$/.exec(raw))) { kind = "quote"; t = m[1]; }
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(raw)) { kind = "p"; t = "———"; }
    t = t.replace(/!?\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/(\*\*|__|~~|==|`)/g, "").replace(/(^|[^\w])[*_]([^*_]+)[*_]/g, "$1$2");
    out.push({ text: t, kind });
  }
  return out;
}
