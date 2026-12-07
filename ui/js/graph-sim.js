// Force-directed layout for the graph view, no dependencies. Velocity Verlet integration with damping and a cooling
// "alpha" that scales the forces (so the layout settles and the simulation stops; `reheat` wakes it up again):
//   - links are springs towards `linkDistance` (softer for nodes that have many links),
//   - every pair of nodes repels with a force ~ 1/distance, computed with a Barnes-Hut quadtree (O(n log n)),
//   - a weak pull to the centre keeps unconnected nodes and separate clusters on screen,
//   - collisions keep the circles (radius + a gap) from overlapping, found with a hash grid.
// Nodes are plain objects { x, y, vx, vy, r, fx?, fy? }; a node with `fx`/`fy` set is pinned there (dragging).
// Links are { a, b } with a and b node objects.

const THETA2 = 0.81; // Barnes-Hut opening angle 0.9, squared
const MAX_LEAF_SIZE = 1e-3;

export const DEFAULTS = {
  linkDistance: 60,
  linkStrength: 1,
  repulsion: 30, // the force between two nodes at distance d is repulsion / d
  centerPull: 0.05,
  damping: 0.55, // the share of the velocity kept per tick
  alphaDecay: 0.0228, // ~300 ticks from 1 to alphaMin
  alphaMin: 0.002,
  gap: 2, // collision gap in pixels between circles
};

/** The nodes laid out on a phyllotaxis spiral (deterministic, no overlaps to start from). */
export function spiral(nodes, cx = 0, cy = 0) {
  nodes.forEach((n, i) => {
    const r = 9 * Math.sqrt(i + 0.5);
    const a = i * 2.399963229728653;
    n.x = cx + r * Math.cos(a);
    n.y = cy + r * Math.sin(a);
    n.vx = 0;
    n.vy = 0;
    n.ax = 0;
    n.ay = 0;
  });
}

export function createSim(params = {}) {
  const p = { ...DEFAULTS, ...params };
  let nodes = [];
  let links = [];
  let deg = new Int32Array(0);
  let linkA = new Int32Array(0);
  let linkB = new Int32Array(0);
  let linkK = new Float64Array(0);
  let bias = new Float64Array(0);
  const sim = { params: p, alpha: 0, ticks: 0 };

  // ---- the quadtree: cells in typed arrays, bodies are partitioned in `order` ----------------------------------------
  let order = new Int32Array(0);
  let tmp = new Int32Array(0);
  let cap = 0;
  let cMass, cX, cY, cSize, cX0, cY0, cLo, cHi, cKid;
  let cells = 0;

  function grow(n) {
    if (n <= cap) return;
    const next = Math.max(n, cap * 2, 64);
    const f = (Old) => { const a = new Float64Array(next); if (Old) a.set(Old); return a; };
    const i32 = (Old, k = 1) => { const a = new Int32Array(next * k); if (Old) a.set(Old); return a; };
    cMass = f(cMass);
    cX = f(cX);
    cY = f(cY);
    cSize = f(cSize);
    cX0 = f(cX0);
    cY0 = f(cY0);
    cLo = i32(cLo);
    cHi = i32(cHi);
    cKid = i32(cKid, 4);
    cap = next;
  }

  function build(lo, hi, x0, y0, size) {
    if (cells >= cap) grow(cells + 1);
    const c = cells++;
    cLo[c] = lo;
    cHi[c] = hi;
    cSize[c] = size;
    cX0[c] = x0;
    cY0[c] = y0;
    let m = 0;
    let sx = 0;
    let sy = 0;
    for (let k = lo; k < hi; k++) {
      const n = nodes[order[k]];
      m += 1;
      sx += n.x;
      sy += n.y;
    }
    cMass[c] = m;
    cX[c] = sx / m;
    cY[c] = sy / m;
    const kid = c * 4;
    cKid[kid] = cKid[kid + 1] = cKid[kid + 2] = cKid[kid + 3] = -1;
    if (hi - lo <= 1 || size < MAX_LEAF_SIZE) return c;
    // Partition [lo, hi) into the four quadrants (in place, by a counting pass).
    const half = size / 2;
    const mx = x0 + half;
    const my = y0 + half;
    const counts = [0, 0, 0, 0];
    for (let k = lo; k < hi; k++) {
      const n = nodes[order[k]];
      counts[(n.x >= mx ? 1 : 0) + (n.y >= my ? 2 : 0)]++;
    }
    const starts = [lo, lo + counts[0], lo + counts[0] + counts[1], lo + counts[0] + counts[1] + counts[2]];
    const fill = starts.slice();
    for (let k = lo; k < hi; k++) tmp[k] = order[k];
    for (let k = lo; k < hi; k++) {
      const n = nodes[tmp[k]];
      const q = (n.x >= mx ? 1 : 0) + (n.y >= my ? 2 : 0);
      order[fill[q]++] = tmp[k];
    }
    for (let q = 0; q < 4; q++) {
      if (!counts[q]) continue;
      cKid[kid + q] = build(starts[q], starts[q] + counts[q], x0 + (q & 1 ? half : 0), y0 + (q & 2 ? half : 0), half);
    }
    return c;
  }

  const stack = new Int32Array(4096);

  function repel(n, i, k) {
    let ax = 0;
    let ay = 0;
    let top = 0;
    stack[top++] = 0;
    while (top) {
      const c = stack[--top];
      const dx = cX[c] - n.x;
      const dy = cY[c] - n.y;
      let d2 = dx * dx + dy * dy;
      const leaf = cKid[c * 4] < 0 && cKid[c * 4 + 1] < 0 && cKid[c * 4 + 2] < 0 && cKid[c * 4 + 3] < 0;
      const inside = n.x >= cX0[c] && n.x <= cX0[c] + cSize[c] && n.y >= cY0[c] && n.y <= cY0[c] + cSize[c];
      if (!leaf && !inside && cSize[c] * cSize[c] < THETA2 * d2) {
        if (d2 < 1) d2 = 1;
        const w = (k * cMass[c]) / d2;
        ax -= dx * w;
        ay -= dy * w;
        continue;
      }
      if (!leaf) {
        for (let q = 0; q < 4; q++) {
          const kid = cKid[c * 4 + q];
          if (kid >= 0) stack[top++] = kid;
        }
        continue;
      }
      for (let s = cLo[c]; s < cHi[c]; s++) {
        const j = order[s];
        if (j === i) continue;
        const o = nodes[j];
        let ddx = o.x - n.x;
        let ddy = o.y - n.y;
        let dd = ddx * ddx + ddy * ddy;
        if (dd < 1e-6) { ddx = ((i - j) % 7) * 0.01 + 0.01; ddy = ((i + j) % 5) * 0.01 + 0.01; dd = ddx * ddx + ddy * ddy; }
        if (dd < 1) dd = 1;
        const w = k / dd;
        ax -= ddx * w;
        ay -= ddy * w;
      }
    }
    n.ax += ax;
    n.ay += ay;
  }

  // ---- data --------------------------------------------------------------------------------------------------------

  /** Takes the nodes and links to lay out. Positions already in the nodes are kept (`spiral` places new ones). */
  sim.setData = (ns, ls) => {
    nodes = ns;
    links = ls;
    const idx = new Map(nodes.map((n, i) => [n, i]));
    deg = new Int32Array(nodes.length);
    const usable = links.filter((l) => idx.has(l.a) && idx.has(l.b));
    linkA = new Int32Array(usable.length);
    linkB = new Int32Array(usable.length);
    usable.forEach((l, i) => {
      linkA[i] = idx.get(l.a);
      linkB[i] = idx.get(l.b);
      deg[linkA[i]]++;
      deg[linkB[i]]++;
    });
    linkK = new Float64Array(usable.length);
    bias = new Float64Array(usable.length);
    usable.forEach((l, i) => {
      const da = deg[linkA[i]];
      const db = deg[linkB[i]];
      linkK[i] = 1 / Math.max(1, Math.min(da, db));
      bias[i] = da / (da + db);
    });
    order = new Int32Array(nodes.length);
    tmp = new Int32Array(nodes.length);
    grow(Math.max(64, nodes.length * 4));
    for (const n of nodes) {
      if (n.vx === undefined) { n.vx = 0; n.vy = 0; }
      n.ax = 0;
      n.ay = 0;
    }
  };

  sim.reheat = (alpha = 0.6) => {
    sim.alpha = Math.max(sim.alpha, alpha);
  };

  sim.running = () => sim.alpha > p.alphaMin;

  function forces(alpha) {
    const n = nodes.length;
    for (let i = 0; i < n; i++) { nodes[i].ax = 0; nodes[i].ay = 0; }
    // repulsion
    if (n > 1) {
      for (let i = 0; i < n; i++) order[i] = i;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const o of nodes) {
        if (o.x < x0) x0 = o.x;
        if (o.x > x1) x1 = o.x;
        if (o.y < y0) y0 = o.y;
        if (o.y > y1) y1 = o.y;
      }
      const size = Math.max(x1 - x0, y1 - y0, 1) + 1;
      cells = 0;
      grow(n * 4 + 8);
      build(0, n, x0, y0, size);
      const k = p.repulsion * alpha;
      for (let i = 0; i < n; i++) repel(nodes[i], i, k);
    }
    // springs
    for (let i = 0; i < linkA.length; i++) {
      const a = nodes[linkA[i]];
      const b = nodes[linkB[i]];
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let d = Math.sqrt(dx * dx + dy * dy);
      if (d < 1e-6) { dx = 0.01; dy = 0.01; d = 0.0141; }
      const f = ((d - p.linkDistance) / d) * alpha * p.linkStrength * linkK[i] * 2;
      const fx = dx * f;
      const fy = dy * f;
      a.ax += fx * (1 - bias[i]) * 2;
      a.ay += fy * (1 - bias[i]) * 2;
      b.ax -= fx * bias[i] * 2;
      b.ay -= fy * bias[i] * 2;
    }
    // the pull to the centre (stronger for nodes without links: nothing else holds them)
    for (let i = 0; i < n; i++) {
      const o = nodes[i];
      const k = p.centerPull * (deg[i] ? 1 : 3) * alpha;
      o.ax -= o.x * k;
      o.ay -= o.y * k;
    }
  }

  function collide() {
    const n = nodes.length;
    if (n < 2) return;
    let maxR = 0;
    for (const o of nodes) if (o.r > maxR) maxR = o.r;
    const cell = (maxR + p.gap) * 2;
    const grid = new Map();
    for (let i = 0; i < n; i++) {
      const o = nodes[i];
      const key = Math.floor(o.x / cell) * 73856093 ^ Math.floor(o.y / cell) * 19349663;
      const list = grid.get(key);
      if (list) list.push(i); else grid.set(key, [i]);
    }
    for (let i = 0; i < n; i++) {
      const o = nodes[i];
      const gx = Math.floor(o.x / cell);
      const gy = Math.floor(o.y / cell);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const list = grid.get((gx + ox) * 73856093 ^ (gy + oy) * 19349663);
          if (!list) continue;
          for (const j of list) {
            if (j <= i) continue;
            const q = nodes[j];
            let dx = q.x - o.x;
            let dy = q.y - o.y;
            let d2 = dx * dx + dy * dy;
            const min = o.r + q.r + p.gap;
            if (d2 >= min * min) continue;
            if (d2 < 1e-9) { dx = 0.01; dy = 0.01; d2 = 2e-4; }
            const d = Math.sqrt(d2);
            const push = ((min - d) / d) * 0.5;
            const oPinned = o.fx !== undefined && o.fx !== null;
            const qPinned = q.fx !== undefined && q.fx !== null;
            if (!oPinned) { o.x -= dx * push; o.y -= dy * push; }
            if (!qPinned) { q.x += dx * push; q.y += dy * push; }
          }
        }
      }
    }
  }

  /** One step: velocity Verlet. Returns false once the simulation has cooled down. */
  sim.tick = () => {
    if (!sim.running()) return false;
    sim.alpha += (0 - sim.alpha) * p.alphaDecay;
    for (const o of nodes) {
      if (o.fx !== undefined && o.fx !== null) { o.x = o.fx; o.vx = 0; o.ax = 0; }
      else o.x += o.vx + 0.5 * o.ax;
      if (o.fy !== undefined && o.fy !== null) { o.y = o.fy; o.vy = 0; o.ay = 0; }
      else o.y += o.vy + 0.5 * o.ay;
    }
    for (const o of nodes) { o.pax = o.ax; o.pay = o.ay; }
    forces(sim.alpha);
    for (let i = 0; i < nodes.length; i++) {
      const o = nodes[i];
      if (o.fx !== undefined && o.fx !== null) { o.vx = 0; continue; }
      if (o.fy !== undefined && o.fy !== null) { o.vy = 0; continue; }
      o.vx = (o.vx + 0.5 * (o.pax + o.ax)) * p.damping;
      o.vy = (o.vy + 0.5 * (o.pay + o.ay)) * p.damping;
    }
    collide();
    sim.ticks++;
    return true;
  };

  /** Runs up to `n` ticks (or until it cools down). */
  sim.settle = (n) => {
    for (let i = 0; i < n && sim.tick(); i++);
  };

  return sim;
}
