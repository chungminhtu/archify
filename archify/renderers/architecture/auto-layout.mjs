// Automatic layout for architecture diagrams.
//
// Given components WITHOUT pos (or meta.layout === "auto"), this module:
//   1. sizes each component from its label / sublabel / bullets,
//   2. groups components by boundary membership and classifies each group
//      into a band: flow (left→right layers), data (bottom band) or
//      external rail (right column),
//   3. layers the flow groups by longest path over the group-level
//      connection graph (cycles broken on DFS back-edges),
//   4. packs each group into a near-square grid (single row for the data
//      band, single column for the external rail),
//   5. routes every connection orthogonally through the component-free
//      gutters between groups, picking the first collision-free candidate
//      from a route-family ladder and spreading parallel edges across
//      lanes inside each gutter,
//   6. places connection labels at a sampled collision-free point on the
//      chosen route.
//
// The output is plain archify IR: pos/size on components, via/fromSide/
// toSide/labelAt on connections. The normal validator still runs after.

import { asArray, anchor, rectsOverlap } from '../shared/geometry.mjs';
import { textUnits } from '../shared/utils.mjs';

const L = {
  minW: 130,
  minH: 60,
  gapX: 50, // gap between cells inside a group
  gapY: 44,
  groupGap: 100, // gutter between groups — edges route here
  margin: 40,
  topHighwayBase: 26, // y of the first lane of the top edge highway
  laneStep: 12,
};

// ---- Sizing -------------------------------------------------------------------
export function autoSize(c, fontScale = 1) {
  const bullets = asArray(c.bullets);
  const f = fontScale;
  // 29px left inset: icon chip + gap before the left-aligned title/sublabel.
  const w = Math.max(
    L.minW,
    Math.ceil(textUnits(c.label) * 6.6 * f + 48),
    Math.ceil(textUnits(c.sublabel || '') * 5.2 * f + 42),
    ...bullets.map((b) => Math.ceil(textUnits(b) * 4.8 * f + 36)),
  );
  const h = Math.round(bullets.length ? (50 + bullets.length * 14) * f + (c.tag ? 14 : 6) : L.minH * f);
  return [w, h];
}

// ---- Small helpers ------------------------------------------------------------
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

function segmentHitsRect([x1, y1], [x2, y2], r, pad = 6) {
  const bx1 = r.x - pad;
  const by1 = r.y - pad;
  const bx2 = r.x + r.width + pad;
  const by2 = r.y + r.height + pad;
  if (x1 === x2) {
    if (x1 <= bx1 || x1 >= bx2) return false;
    const [lo, hi] = y1 < y2 ? [y1, y2] : [y2, y1];
    return lo < by2 && hi > by1;
  }
  if (y1 === y2) {
    if (y1 <= by1 || y1 >= by2) return false;
    const [lo, hi] = x1 < x2 ? [x1, x2] : [x2, x1];
    return lo < bx2 && hi > bx1;
  }
  // Diagonal fallback segments are only emitted as a last resort; treat a
  // bounding-box intersection as a hit so the ladder prefers orthogonal routes.
  const [lox, hix] = x1 < x2 ? [x1, x2] : [x2, x1];
  const [loy, hiy] = y1 < y2 ? [y1, y2] : [y2, y1];
  return lox < bx2 && hix > bx1 && loy < by2 && hiy > by1;
}

function routeCollides(points, rects, skip) {
  for (let i = 0; i < points.length - 1; i += 1) {
    for (const r of rects) {
      if (skip.has(r.id)) continue;
      if (segmentHitsRect(points[i], points[i + 1], r)) return r.id;
    }
  }
  return null;
}

// ---- Grid-based orthogonal A* router (obstacle-avoiding fallback) ------------
// When the candidate ladder finds no collision-free route family, search a grid
// built from every box's inflated edges (+ centers) for the shortest orthogonal
// path that never crosses a non-endpoint box. Same approach draw.io / libavoid
// use for obstacle routing: nodes = grid intersections, edges = clear segments,
// A* with a per-bend penalty. Returns a border-anchor → border-anchor polyline
// [[x,y]...], or null when both boxes are fully enclosed.
class MinHeap {
  constructor() { this.a = []; }
  size() { return this.a.length; }
  push(e) {
    const a = this.a; a.push(e); let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (a[p].f <= a[i].f) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  }
  pop() {
    const a = this.a; const top = a[0]; const last = a.pop();
    if (a.length) {
      a[0] = last; let i = 0; const n = a.length;
      for (;;) { let l = 2 * i + 1; const r = l + 1; let s = i;
        if (l < n && a[l].f < a[s].f) s = l;
        if (r < n && a[r].f < a[s].f) s = r;
        if (s === i) break; [a[s], a[i]] = [a[i], a[s]]; i = s; }
    }
    return top;
  }
}

function sideOf(p, r) {
  if (Math.abs(p[0] - r.x) < 0.6) return 'left';
  if (Math.abs(p[0] - (r.x + r.width)) < 0.6) return 'right';
  if (Math.abs(p[1] - r.y) < 0.6) return 'top';
  return 'bottom';
}

export function orthogonalRoute(from, to, rects, opts = {}) {
  const m = opts.margin != null ? opts.margin : 10;
  const bend = opts.bend != null ? opts.bend : 14;
  const skip = new Set([from.id, to.id]);
  const obstacles = [];
  const xsSet = new Set();
  const ysSet = new Set();
  for (const r of rects) {
    const x1 = r.x - m, y1 = r.y - m, x2 = r.x + r.width + m, y2 = r.y + r.height + m;
    if (!skip.has(r.id)) obstacles.push({ x1, y1, x2, y2 });
    xsSet.add(x1); xsSet.add(x2); xsSet.add(r.x + r.width / 2);
    ysSet.add(y1); ysSet.add(y2); ysSet.add(r.y + r.height / 2);
  }
  const xs = [...xsSet].sort((a, b) => a - b);
  const ys = [...ysSet].sort((a, b) => a - b);
  const nx = xs.length;
  const ny = ys.length;
  const xPos = new Map(xs.map((v, i) => [v, i]));
  const yPos = new Map(ys.map((v, i) => [v, i]));

  const segBlocked = (ax, ay, bx, by) => {
    for (let k = 0; k < obstacles.length; k += 1) {
      const o = obstacles[k];
      if (ax === bx) {
        if (ax <= o.x1 || ax >= o.x2) continue;
        const lo = ay < by ? ay : by; const hi = ay < by ? by : ay;
        if (lo < o.y2 && hi > o.y1) return true;
      } else {
        if (ay <= o.y1 || ay >= o.y2) continue;
        const lo = ax < bx ? ax : bx; const hi = ax < bx ? bx : ax;
        if (lo < o.x2 && hi > o.x1) return true;
      }
    }
    return false;
  };
  const ptInside = (x, y) => {
    for (let k = 0; k < obstacles.length; k += 1) {
      const o = obstacles[k];
      if (x > o.x1 && x < o.x2 && y > o.y1 && y < o.y2) return true;
    }
    return false;
  };

  // Side stubs: [gridX, gridY, anchorX, anchorY, dir]  dir 0=horizontal,1=vertical.
  const fcx = from.x + from.width / 2; const fcy = from.y + from.height / 2;
  const tcx = to.x + to.width / 2; const tcy = to.y + to.height / 2;
  const onGrid = (s) => xPos.has(s[0]) && yPos.has(s[1]) && !ptInside(s[0], s[1]);
  const starts = [
    [from.x + from.width + m, fcy, from.x + from.width, fcy, 0],
    [from.x - m, fcy, from.x, fcy, 0],
    [fcx, from.y - m, fcx, from.y, 1],
    [fcx, from.y + from.height + m, fcx, from.y + from.height, 1],
  ].filter(onGrid);
  const goals = [
    [to.x + to.width + m, tcy, to.x + to.width, tcy, 0],
    [to.x - m, tcy, to.x, tcy, 0],
    [tcx, to.y - m, tcx, to.y, 1],
    [tcx, to.y + to.height + m, tcx, to.y + to.height, 1],
  ].filter(onGrid);
  if (!starts.length || !goals.length) return null;

  const goalAnchor = new Map(); // "ix,iy" -> [anchorX, anchorY]
  for (const g of goals) goalAnchor.set(xPos.get(g[0]) + ',' + yPos.get(g[1]), [g[2], g[3]]);
  const goalPts = goals.map((g) => [g[0], g[1]]);
  const h = (x, y) => {
    let best = Infinity;
    for (const gp of goalPts) { const d = Math.abs(x - gp[0]) + Math.abs(y - gp[1]); if (d < best) best = d; }
    return best;
  };

  const sid = (ix, iy, d) => (iy * nx + ix) * 2 + d;
  const gScore = new Map();
  const came = new Map();
  const heap = new MinHeap();
  for (const s of starts) {
    const ix = xPos.get(s[0]); const iy = yPos.get(s[1]); const d = s[4];
    const id = sid(ix, iy, d);
    gScore.set(id, 0);
    came.set(id, { px: -1, anchor: [s[2], s[3]] });
    heap.push({ id, f: h(s[0], s[1]), g: 0, ix, iy, d });
  }

  let end = null;
  while (heap.size()) {
    const cur = heap.pop();
    const id = sid(cur.ix, cur.iy, cur.d);
    if (cur.g > (gScore.has(id) ? gScore.get(id) : Infinity)) continue;
    if (goalAnchor.has(cur.ix + ',' + cur.iy)) { end = cur; break; }
    const x0 = xs[cur.ix]; const y0 = ys[cur.iy];
    const tryMove = (nix, niy, nd) => {
      if (nix < 0 || nix >= nx || niy < 0 || niy >= ny) return;
      const x1 = xs[nix]; const y1 = ys[niy];
      if (segBlocked(x0, y0, x1, y1)) return;
      const step = Math.abs(x1 - x0) + Math.abs(y1 - y0);
      if (step === 0) return;
      const ng = cur.g + step + (nd !== cur.d ? bend : 0);
      const nid = sid(nix, niy, nd);
      if (ng < (gScore.has(nid) ? gScore.get(nid) : Infinity)) {
        gScore.set(nid, ng);
        came.set(nid, { px: cur.ix, py: cur.iy, pd: cur.d });
        heap.push({ id: nid, f: ng + h(x1, y1), g: ng, ix: nix, iy: niy, d: nd });
      }
    };
    tryMove(cur.ix + 1, cur.iy, 0);
    tryMove(cur.ix - 1, cur.iy, 0);
    tryMove(cur.ix, cur.iy + 1, 1);
    tryMove(cur.ix, cur.iy - 1, 1);
  }
  if (!end) return null;

  const grid = [];
  let cur = { ix: end.ix, iy: end.iy, d: end.d };
  let startAnchor = null;
  for (;;) {
    grid.push([xs[cur.ix], ys[cur.iy]]);
    const c = came.get(sid(cur.ix, cur.iy, cur.d));
    if (!c || c.px === -1) { if (c) startAnchor = c.anchor; break; }
    cur = { ix: c.px, iy: c.py, d: c.pd };
  }
  grid.reverse();
  const endAnchor = goalAnchor.get(end.ix + ',' + end.iy);
  const poly = [];
  if (startAnchor) poly.push(startAnchor);
  for (const p of grid) poly.push(p);
  poly.push(endAnchor);
  return dedupe(poly);
}

function dedupe(points) {
  const out = [points[0]];
  for (const p of points.slice(1)) {
    const last = out[out.length - 1];
    if (Math.abs(p[0] - last[0]) > 0.01 || Math.abs(p[1] - last[1]) > 0.01) out.push(p);
  }
  // Drop collinear middle points so labelSegment indexes stay meaningful.
  const clean = [out[0]];
  for (let i = 1; i < out.length - 1; i += 1) {
    const [a, b, c] = [clean[clean.length - 1], out[i], out[i + 1]];
    const collinear = (a[0] === b[0] && b[0] === c[0]) || (a[1] === b[1] && b[1] === c[1]);
    if (!collinear) clean.push(b);
  }
  clean.push(out[out.length - 1]);
  return clean;
}

// ---- Grouping & classification --------------------------------------------------
function buildGroups(arch, sized) {
  const groups = [];
  const memberOf = new Map();
  for (const b of asArray(arch.boundaries)) {
    const ids = asArray(b.wraps).filter((id) => sized.has(id) && !memberOf.has(id));
    if (!ids.length) continue;
    const g = { id: `b${groups.length}`, ids, boundary: b };
    for (const id of ids) memberOf.set(id, g);
    groups.push(g);
  }
  for (const c of sized.values()) {
    if (memberOf.has(c.id)) continue;
    const g = { id: `s${groups.length}`, ids: [c.id], boundary: null };
    memberOf.set(c.id, g);
    groups.push(g);
  }
  for (const g of groups) {
    const types = g.ids.map((id) => sized.get(id).type);
    const dataish = types.filter((t) => t === 'database' || t === 'messagebus').length;
    if (types.every((t) => t === 'external')) g.band = 'rail';
    else if (dataish >= Math.ceil(types.length / 2)) g.band = 'data';
    else g.band = 'flow';
  }
  return { groups, memberOf };
}

// ---- Layering (longest path over the flow-group DAG) ---------------------------
function layerFlowGroups(flowGroups, connections, memberOf) {
  const index = new Map(flowGroups.map((g, i) => [g.id, i]));
  const adj = flowGroups.map(() => new Set());
  for (const conn of connections) {
    const a = memberOf.get(conn.from);
    const b = memberOf.get(conn.to);
    if (!a || !b || a === b) continue;
    if (!index.has(a.id) || !index.has(b.id)) continue;
    adj[index.get(a.id)].add(index.get(b.id));
  }
  // Break cycles: drop DFS back-edges.
  const state = new Array(flowGroups.length).fill(0);
  const dropBackEdges = (u) => {
    state[u] = 1;
    for (const v of [...adj[u]]) {
      if (state[v] === 1) adj[u].delete(v);
      else if (state[v] === 0) dropBackEdges(v);
    }
    state[u] = 2;
  };
  for (let i = 0; i < flowGroups.length; i += 1) if (state[i] === 0) dropBackEdges(i);

  // Longest-path layering via memoized DFS depth from sources.
  const layer = new Array(flowGroups.length).fill(0);
  const indeg = new Array(flowGroups.length).fill(0);
  adj.forEach((s) => s.forEach((v) => { indeg[v] += 1; }));
  const queue = [];
  indeg.forEach((d, i) => { if (d === 0) queue.push(i); });
  while (queue.length) {
    const u = queue.shift();
    for (const v of adj[u]) {
      layer[v] = Math.max(layer[v], layer[u] + 1);
      indeg[v] -= 1;
      if (indeg[v] === 0) queue.push(v);
    }
  }
  flowGroups.forEach((g, i) => { g.layer = layer[i]; });
}

// ---- Intra-group packing --------------------------------------------------------
function packGroup(g, sized, shape) {
  const members = g.ids.map((id) => sized.get(id));
  const n = members.length;
  const cols = shape === 'row' ? n : shape === 'column' ? 1 : Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const colW = [];
  const rowH = [];
  members.forEach((m, i) => {
    const cI = i % cols;
    const rI = Math.floor(i / cols);
    colW[cI] = Math.max(colW[cI] || 0, m.width);
    rowH[rI] = Math.max(rowH[rI] || 0, m.height);
  });
  members.forEach((m, i) => {
    const cI = i % cols;
    const rI = Math.floor(i / cols);
    m.gx = sum(colW.slice(0, cI)) + cI * L.gapX + (colW[cI] - m.width) / 2;
    m.gy = sum(rowH.slice(0, rI)) + rI * L.gapY;
  });
  g.width = sum(colW) + (cols - 1) * L.gapX;
  g.height = sum(rowH) + (rows - 1) * L.gapY;
  g.cols = cols;
  g.rows = rows;
}

// ---- Routing for pinned/manual diagrams -------------------------------------------
// Positions are given (hand-placed or saved back from the drag editor); only
// the edges and labels need computing. Channel candidates are derived per
// connection from the facing gaps between the two boxes, then the same
// shortest-collision-free ladder and label sampler apply.
export function routeConnections(arch) {
  const rects = asArray(arch.components).map((c) => {
    const [w, h] = Array.isArray(c.size) ? c.size : autoSize(c, Number(arch.meta?.font) > 0 ? Number(arch.meta.font) : 1);
    return { id: c.id, x: c.pos[0], y: c.pos[1], width: w, height: h,
      cx: c.pos[0] + w / 2, cy: c.pos[1] + h / 2 };
  });
  const byId = new Map(rects.map((r) => [r.id, r]));

  for (const conn of asArray(arch.connections)) {
    // Pinned routes keep their shape; their labels still need a clear spot.
    if (Array.isArray(conn.points) || Array.isArray(conn.via)) {
      if (conn.label && !conn.labelAt && Array.isArray(conn.points)) {
        placeLabel(conn, conn.points, rects);
      }
      continue;
    }
    if (conn.route || conn.fromSide || conn.toSide || conn.labelAt
      || conn.labelDx !== undefined || conn.labelDy !== undefined || conn.labelSegment !== undefined) continue;
    const a = byId.get(conn.from);
    const b = byId.get(conn.to);
    if (!a || !b) continue;
    const skip = new Set([a.id, b.id]);
    const vxs = [
      (a.x + a.width + b.x) / 2, (b.x + b.width + a.x) / 2,
      a.x - 28, a.x + a.width + 28, b.x - 28, b.x + b.width + 28,
    ];
    const hys = [
      (a.y + a.height + b.y) / 2, (b.y + b.height + a.y) / 2,
      a.y - 24, a.y + a.height + 24, b.y - 24, b.y + b.height + 24,
    ];
    const sides = { left: 'left', right: 'right', top: 'top', bottom: 'bottom' };
    const candidates = [];
    if (Math.abs(a.cy - b.cy) < 1) candidates.push({ fs: b.cx > a.cx ? 'right' : 'left', ts: b.cx > a.cx ? 'left' : 'right', mids: () => [] });
    if (Math.abs(a.cx - b.cx) < 1) candidates.push({ fs: b.cy > a.cy ? 'bottom' : 'top', ts: b.cy > a.cy ? 'top' : 'bottom', mids: () => [] });
    for (const vx of vxs) {
      candidates.push({ fs: vx > a.cx ? 'right' : 'left', ts: vx > b.cx ? 'right' : 'left',
        mids: (s, e) => [[vx, s[1]], [vx, e[1]]] });
    }
    for (const hy of hys) {
      candidates.push({ fs: hy > a.cy ? 'bottom' : 'top', ts: hy > b.cy ? 'bottom' : 'top',
        mids: (s, e) => [[s[0], hy], [e[0], hy]] });
    }
    for (const vx of vxs.slice(0, 4)) {
      for (const hy of hys.slice(0, 4)) {
        candidates.push({ fs: hy > a.cy ? 'bottom' : 'top', ts: vx > b.cx ? 'right' : 'left',
          mids: (s, e) => [[s[0], hy], [vx, hy], [vx, e[1]]] });
        candidates.push({ fs: vx > a.cx ? 'right' : 'left', ts: hy > b.cy ? 'bottom' : 'top',
          mids: (s, e) => [[vx, s[1]], [vx, hy], [e[0], hy]] });
      }
    }
    const measured = [];
    for (const cand of candidates) {
      const s = anchor(a, sides[cand.fs]);
      const e = anchor(b, sides[cand.ts]);
      const points = dedupe([s, ...cand.mids(s, e), e]);
      if (points.length === 2 && Math.hypot(e[0] - s[0], e[1] - s[1]) < 24) continue;
      let len = 0;
      for (let i = 0; i < points.length - 1; i += 1) {
        len += Math.abs(points[i + 1][0] - points[i][0]) + Math.abs(points[i + 1][1] - points[i][1]);
      }
      measured.push({ cand, points, len: len + (points.length - 2) * 24 });
    }
    measured.sort((x, y) => x.len - y.len);
    for (const m of measured) {
      if (!routeCollides(m.points, rects, skip)) {
        conn.fromSide = m.cand.fs;
        conn.toSide = m.cand.ts;
        conn.via = m.points.slice(1, -1);
        conn.points = m.points;
        break;
      }
    }
    if (!Array.isArray(conn.points)) {
      // Ladder found nothing clean — grid-based orthogonal A* fallback so the
      // arrow still routes around every box instead of cutting straight through.
      const ortho = orthogonalRoute(a, b, rects, { margin: 10 });
      if (ortho && ortho.length >= 2) {
        conn.fromSide = sideOf(ortho[0], a);
        conn.toSide = sideOf(ortho[ortho.length - 1], b);
        conn.via = ortho.slice(1, -1);
        conn.points = ortho;
      }
    }
    if (conn.label && !conn.labelAt && Array.isArray(conn.points)) {
      placeLabel(conn, conn.points, rects);
    } else if (conn.label && !conn.labelAt) {
      // Direct fallback route — still find the label a free spot.
      const s = anchor(a, 'right');
      const e = anchor(b, 'left');
      placeLabel(conn, [s, e], rects);
    }
  }
  return arch;
}

function placeLabel(conn, pts, rects) {
  const w = Math.max(30, textUnits(conn.label) * 4.8 + 10);
  let bestSeg = 0;
  let bestLen = -1;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const len = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
    if (len > bestLen) { bestLen = len; bestSeg = i; }
  }
  const order = [bestSeg, ...pts.slice(0, -1).map((_, i) => i).filter((i) => i !== bestSeg)];
  // Second loop pushes the label off the segment (above/below) — needed for
  // short edges between adjacent boxes where no on-segment spot is clear.
  for (const dy of [-8, -24, 12, -40, 28, -64, 48, -80, 68]) {
    for (const i of order) {
      for (const t of [0.5, 0.35, 0.65, 0.2, 0.8]) {
        const lx = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t;
        const ly = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t + dy;
        const rect = { x: lx - w / 2, y: ly - 10, width: w, height: 14 };
        if (!rects.some((r) => rectsOverlap(rect, r, -2))) {
          conn.labelAt = [Math.round(lx), Math.round(ly)];
          return;
        }
      }
    }
  }
}

// ---- Main entry ------------------------------------------------------------------
export function autoLayout(arch) {
  const sized = new Map(
    asArray(arch.components).map((c) => {
      const [w, h] = Array.isArray(c.size) ? c.size : autoSize(c, Number(arch.meta?.font) > 0 ? Number(arch.meta.font) : 1);
      return [c.id, { ...c, width: w, height: h }];
    }),
  );
  const connections = asArray(arch.connections);
  const { groups, memberOf } = buildGroups(arch, sized);

  const flowGroups = groups.filter((g) => g.band === 'flow');
  const dataGroups = groups.filter((g) => g.band === 'data');
  // Externals that only SEND into the system (users, upstream callers) read
  // better as the entry point on the left; everything else (providers,
  // downstream APIs) goes to the right rail.
  const isSourceOnly = (g) => {
    let out = 0;
    let inn = 0;
    for (const conn of connections) {
      const a = memberOf.get(conn.from);
      const b = memberOf.get(conn.to);
      if (a === g && b !== g) out += 1;
      if (b === g && a !== g) inn += 1;
    }
    return out > 0 && inn === 0;
  };
  const leftRail = groups.filter((g) => g.band === 'rail' && isSourceOnly(g));
  const railGroups = groups.filter((g) => g.band === 'rail' && !leftRail.includes(g));
  layerFlowGroups(flowGroups, connections, memberOf);

  for (const g of flowGroups) packGroup(g, sized, 'grid');
  for (const g of dataGroups) packGroup(g, sized, 'row');
  for (const g of railGroups) packGroup(g, sized, 'column');
  for (const g of leftRail) packGroup(g, sized, 'column');

  // ---- Place flow columns -------------------------------------------------------
  const crossEdges = connections.filter((c) => memberOf.get(c.from) !== memberOf.get(c.to)).length;
  const topPad = L.topHighwayBase + Math.min(8, Math.ceil(crossEdges / 3)) * L.laneStep + 30;
  const layers = [...new Set(flowGroups.map((g) => g.layer))].sort((a, b) => a - b);
  let x = L.margin + 20;
  // Left rail (source-only externals) before the first flow column.
  if (leftRail.length) {
    let lry = topPad;
    for (const g of leftRail) {
      g.x = x;
      g.y = lry;
      lry += g.height + L.groupGap;
    }
    x += Math.max(...leftRail.map((g) => g.width)) + L.groupGap;
  }
  const leftRailRight = x - L.groupGap / 2;
  const flowStartX = x;

  // Column metrics first, then wrap columns into rows so a long layer chain
  // does not produce an unprintable strip. Target row width derives from the
  // print aspect (meta.aspect, default 1.6).
  const aspect = Number(arch.meta?.aspect) > 0 ? Number(arch.meta.aspect) : 1.6;
  const colsMeta = layers.map((ly) => {
    const col = flowGroups.filter((g) => g.layer === ly);
    return {
      ly,
      col,
      w: Math.max(...col.map((g) => g.width)),
      h: col.reduce((a, g) => a + g.height + L.groupGap, -L.groupGap),
    };
  });
  const totalArea = colsMeta.reduce((a, c) => a + c.w * c.h, 0);
  const naturalW = colsMeta.reduce((a, c) => a + c.w + L.groupGap, 0);
  const targetW = Math.max(
    Math.max(...colsMeta.map((c) => c.w)),
    Math.sqrt(totalArea * aspect) * 1.15,
  );
  const wrap = naturalW > targetW * 1.3;

  const colRight = new Map();
  const rowGapYs = [];
  let rowY = topPad;
  let rowMaxH = 0;
  for (const cm of colsMeta) {
    if (wrap && x > flowStartX && x + cm.w > flowStartX + targetW) {
      rowGapYs.push(rowY + rowMaxH + L.groupGap * 0.7);
      rowY += rowMaxH + L.groupGap * 1.4;
      rowMaxH = 0;
      x = flowStartX;
    }
    let y = rowY;
    for (const g of cm.col) {
      g.x = x;
      g.y = y;
      y += g.height + L.groupGap;
    }
    rowMaxH = Math.max(rowMaxH, cm.h);
    colRight.set(cm.ly, x + cm.w);
    x = x + cm.w + L.groupGap;
  }
  const flowRight = Math.max(L.margin, ...flowGroups.map((g) => g.x + g.width));
  const flowBottom = Math.max(topPad, ...flowGroups.map((g) => g.y + g.height));

  // ---- Data band under the flow area --------------------------------------------
  let dx = L.margin + 20;
  const dataTop = flowBottom + L.groupGap + 20;
  for (const g of dataGroups) {
    g.x = dx;
    g.y = dataTop;
    dx += g.width + L.groupGap;
  }
  const dataBottom = dataGroups.length ? Math.max(...dataGroups.map((g) => g.y + g.height)) : flowBottom;

  // ---- External rail on the right ------------------------------------------------
  const railX = Math.max(flowRight, ...dataGroups.map((g) => g.x + g.width)) + L.groupGap + 10;
  let ry = topPad;
  for (const g of railGroups) {
    g.x = railX;
    g.y = ry;
    ry += g.height + L.groupGap;
  }

  // Materialize absolute component positions.
  for (const g of groups) {
    for (const id of g.ids) {
      const m = sized.get(id);
      m.x = g.x + m.gx;
      m.y = g.y + m.gy;
      m.cx = m.x + m.width / 2;
      m.cy = m.y + m.height / 2;
    }
  }
  const rects = [...sized.values()];

  // ---- Channels -------------------------------------------------------------------
  // Vertical gutters: before the first column, between columns, before the rail.
  const vChannels = [L.margin / 2 + 10];
  if (leftRail.length) vChannels.push(leftRailRight);
  for (const ly of layers) vChannels.push(colRight.get(ly) + L.groupGap / 2);
  if (railGroups.length) vChannels.push(railX - L.groupGap / 2);
  // Horizontal: top highway, the flow/data gutter, gaps between stacked groups.
  const hChannels = [L.topHighwayBase, dataTop - L.groupGap / 2 - 10, ...rowGapYs];
  for (const ly of layers) {
    const col = flowGroups.filter((g) => g.layer === ly).sort((a, b) => a.y - b.y);
    for (let i = 0; i < col.length - 1; i += 1) {
      hChannels.push((col[i].y + col[i].height + col[i + 1].y) / 2);
    }
  }
  const laneUse = new Map();
  const lane = (base) => {
    const n = laneUse.get(base) || 0;
    laneUse.set(base, n + 1);
    return base + (n % 2 ? -1 : 1) * Math.ceil(n / 2) * L.laneStep;
  };
  const near = (channels, value) => [...channels].sort((a, b) => Math.abs(a - value) - Math.abs(b - value));

  // ---- Route one connection ---------------------------------------------------------
  function routeConnection(conn) {
    const from = sized.get(conn.from);
    const to = sized.get(conn.to);
    if (!from || !to) return;
    const skip = new Set([from.id, to.id]);
    const sides = { left: 'left', right: 'right', top: 'top', bottom: 'bottom' };
    const candidates = [];

    const push = (fromSide, toSide, mids) => candidates.push({ fromSide, toSide, mids });

    // F1: straight, axis-aligned.
    if (Math.abs(from.cy - to.cy) < 1) push(to.cx > from.cx ? 'right' : 'left', to.cx > from.cx ? 'left' : 'right', []);
    if (Math.abs(from.cx - to.cx) < 1) push(to.cy > from.cy ? 'bottom' : 'top', to.cy > from.cy ? 'top' : 'bottom', []);

    // F2: horizontal-vertical-horizontal through a vertical gutter.
    for (const vx of near(vChannels, (from.cx + to.cx) / 2).slice(0, 4)) {
      const fs = vx > from.cx ? 'right' : 'left';
      const ts = vx > to.cx ? 'right' : 'left';
      push(fs, ts, (s, e) => [[vx, s[1]], [vx, e[1]]]);
    }
    // F3: vertical-horizontal-vertical through a horizontal channel.
    for (const hy of near(hChannels, (from.cy + to.cy) / 2).slice(0, 4)) {
      const fs = hy > from.cy ? 'bottom' : 'top';
      const ts = hy > to.cy ? 'bottom' : 'top';
      push(fs, ts, (s, e) => [[s[0], hy], [e[0], hy]]);
    }
    // F4: top/bottom exit, horizontal channel, vertical gutter, side entry.
    for (const hy of near(hChannels, from.cy).slice(0, 3)) {
      for (const vx of near(vChannels, to.cx).slice(0, 3)) {
        const fs = hy > from.cy ? 'bottom' : 'top';
        const ts = vx > to.cx ? 'right' : 'left';
        push(fs, ts, (s, e) => [[s[0], hy], [vx, hy], [vx, e[1]]]);
      }
    }
    // F4 mirrored: side exit, vertical gutter, horizontal channel, top/bottom entry.
    for (const vx of near(vChannels, from.cx).slice(0, 3)) {
      for (const hy of near(hChannels, to.cy).slice(0, 3)) {
        const fs = vx > from.cx ? 'right' : 'left';
        const ts = hy > to.cy ? 'bottom' : 'top';
        push(fs, ts, (s, e) => [[vx, s[1]], [vx, hy], [e[0], hy]]);
      }
    }

    // Materialize every candidate, then test in ascending path length so the
    // shortest clean route wins (not merely the first family that fits).
    const measured = [];
    for (const cand of candidates) {
      const s = anchor(from, sides[cand.fromSide]);
      const e = anchor(to, sides[cand.toSide]);
      const mids = typeof cand.mids === 'function' ? cand.mids(s, e) : cand.mids;
      const points = dedupe([s, ...mids, e]);
      if (points.length === 2 && Math.hypot(e[0] - s[0], e[1] - s[1]) < 24) continue;
      let len = 0;
      for (let i = 0; i < points.length - 1; i += 1) {
        len += Math.abs(points[i + 1][0] - points[i][0]) + Math.abs(points[i + 1][1] - points[i][1]);
      }
      // Bends cost a little, so an equal-length straighter route is preferred.
      measured.push({ ...cand, points, len: len + (points.length - 2) * 24 });
    }
    measured.sort((a, b) => a.len - b.len);
    let chosen = null;
    for (const cand of measured) {
      if (!routeCollides(cand.points, rects, skip)) {
        chosen = cand;
        break;
      }
    }
    if (!chosen) {
      // Ladder exhausted — fall back to grid-based orthogonal A* obstacle
      // routing, which finds an avoiding path whenever the gutters allow one.
      const ortho = orthogonalRoute(from, to, rects, { margin: 10 });
      if (ortho && ortho.length >= 2) {
        conn.fromSide = sideOf(ortho[0], from);
        conn.toSide = sideOf(ortho[ortho.length - 1], to);
        conn.via = ortho.slice(1, -1);
        conn.points = ortho;
        if (conn.label) placeLabel(conn, ortho, rects);
        return;
      }
      // Genuinely boxed in: plain auto route; operator can pin this one by hand.
      console.warn(`archify auto-layout: no clean route for "${conn.from}" -> "${conn.to}" — emitting a direct route.`);
      conn.route = 'auto';
      return;
    }

    // Spread collinear edges across lanes inside the shared channel.
    const adjusted = chosen.points.map((p) => [...p]);
    for (let i = 1; i < adjusted.length - 1; i += 1) {
      const p = adjusted[i];
      const q = adjusted[i + 1] || p;
      if (i < adjusted.length - 2 || adjusted.length === 4) {
        if (p[0] === q[0] && vChannels.includes(p[0])) {
          const shifted = lane(p[0]);
          p[0] = shifted;
          q[0] = shifted;
        } else if (p[1] === q[1] && hChannels.includes(p[1])) {
          const shifted = lane(p[1]);
          p[1] = shifted;
          q[1] = shifted;
        }
      }
    }
    const finalPts = dedupe(adjusted);
    if (routeCollides(finalPts, rects, skip)) {
      // Lane shift pushed the route into a box — keep the unshifted route.
      conn.fromSide = chosen.fromSide;
      conn.toSide = chosen.toSide;
      conn.via = chosen.points.slice(1, -1);
    } else {
      conn.fromSide = chosen.fromSide;
      conn.toSide = chosen.toSide;
      conn.via = finalPts.slice(1, -1);
    }

    // ---- Label placement: shared sampler (on-segment spots, then pushed off).
    if (conn.label) {
      const pts = [anchor(from, sides[conn.fromSide]), ...conn.via, anchor(to, sides[conn.toSide])];
      placeLabel(conn, pts, rects);
    }
  }

  for (const conn of connections) routeConnection(conn);

  // Write back pos/size.
  for (const c of asArray(arch.components)) {
    const m = sized.get(c.id);
    c.pos = [Math.round(m.x), Math.round(m.y)];
    c.size = [m.width, m.height];
  }
  return arch;
}
