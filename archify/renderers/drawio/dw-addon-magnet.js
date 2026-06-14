/* dw-addon-magnet — magnet orthogonal connector router for the freeform editor.
 * Reuses archify PROVEN grid-based A* obstacle-avoiding router (ported verbatim from
 * renderers/architecture/auto-layout.mjs: MinHeap + dedupe + orthogonalRoute).
 * Contract: DWAddon.magnet.route(from,to,rects,opts), {id,x,y,width,height} -> polyline|null.
 */
window.DWAddon = window.DWAddon || {};
(function () {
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
function orthogonalRoute(from, to, rects, opts = {}) {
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
  window.DWAddon.magnet = {
    route: function (from, to, rects, opts) { try { var r = orthogonalRoute(from, to, rects, opts || {}); return (r && r.length >= 2) ? r : null; } catch (e) { return null; } },
    available: true,
    clearCache: function () {},
  };
})();
