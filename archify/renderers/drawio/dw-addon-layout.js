window.DWAddon = window.DWAddon || {};
/*
 * dw-addon-layout.js — Auto-Layout add-on for the draw.io-style freeform editor.
 *
 * Capability: window.DWAddon.layout
 *   - layout.apply(model)  : MUTATES model.shapes in place (writes new x/y/w/h)
 *                            and RETURNS the same model. It builds an archify IR
 *                            from the freeform model WITHOUT pins (it intentionally
 *                            DROPS any existing shape positions) so the band engine
 *                            performs a fresh left->right / data-band / external-rail
 *                            layout, then copies the computed pos/size back onto the
 *                            shapes. Shapes whose id has no matching IR component are
 *                            left untouched. It does NOT call commit()/render().
 *   - layout.bounds(model) : convenience {maxX, maxY} over all shapes (call AFTER
 *                            apply) so the integrator can grow the otherwise-fixed
 *                            1600x1000 viewBox/scroll region to fit overflow.
 *   - layout.available     : true.
 *
 * Integrator responsibilities (this add-on is a pure library — it never touches the
 * DOM, the runtime's model/sel/render, or window.__dw):
 *   (a) wire an "Auto-Layout" toolbar button that calls DWAddon.layout.apply(model)
 *       and then the runtime's commit()/render();
 *   (b) use DWAddon.layout.bounds(model) to expand the viewBox so the (possibly
 *       overflowing) result is fully visible.
 *
 * Self-contained: the band-layout engine (autoLayout) plus its full dependency set,
 * and the shared helpers (anchor/rectsOverlap/asArray/textUnits), are PORTED VERBATIM
 * from archify (renderers/architecture/auto-layout.mjs, renderers/shared/geometry.mjs,
 * renderers/shared/utils.mjs) with import/export stripped. Nothing is imported and no
 * other DWAddon.* is referenced.
 */
(function () {
  'use strict';

  // ===== Ported from renderers/shared/geometry.mjs =============================
  function asArray(value) {
    return Array.isArray(value) ? value : [];
  }

  function rectsOverlap(a, b, gap) {
    gap = gap || 0;
    return !(
      a.x + a.width + gap <= b.x ||
      b.x + b.width + gap <= a.x ||
      a.y + a.height + gap <= b.y ||
      b.y + b.height + gap <= a.y
    );
  }

  function anchor(rect, side) {
    switch (side) {
      case 'left': return [rect.x, rect.cy];
      case 'right': return [rect.x + rect.width, rect.cy];
      case 'top': return [rect.cx, rect.y];
      case 'bottom': return [rect.cx, rect.y + rect.height];
      default:
        return [rect.x + rect.width, rect.cy];
    }
  }

  // ===== Ported from renderers/shared/utils.mjs ===============================
  // CJK and other fullwidth glyphs render at roughly twice the advance width of
  // ASCII in the monospace stacks the template uses.
  var FULLWIDTH_RE = /[ᄀ-ᅟ⺀-䶿가-힣豈-﫿︰-﹏＀-｠￠-￦　-〿]|[\uD800-\uDBFF][\uDC00-\uDFFF]/;
  function textUnits(text) {
    var units = 0;
    var s = String(text == null ? '' : text);
    for (var i = 0; i < s.length; i += 1) {
      // Iterate by code point so surrogate pairs (emoji/CJK ext) count once.
      var ch = s[i];
      var cp = s.codePointAt(i);
      if (cp > 0xffff) { ch = s.substr(i, 2); i += 1; }
      units += FULLWIDTH_RE.test(ch) ? 2 : 1;
    }
    return units;
  }

  // ===== Ported from renderers/architecture/auto-layout.mjs ===================
  var L = {
    minW: 130,
    minH: 60,
    gapX: 50,
    gapY: 44,
    groupGap: 100,
    margin: 40,
    topHighwayBase: 26,
    laneStep: 12,
  };

  // ---- Sizing ----------------------------------------------------------------
  function autoSize(c, fontScale) {
    if (fontScale == null) fontScale = 1;
    var bullets = asArray(c.bullets);
    var f = fontScale;
    var w = Math.max(
      L.minW,
      Math.ceil(textUnits(c.label) * 6.6 * f + 48),
      Math.ceil(textUnits(c.sublabel || '') * 5.2 * f + 42)
    );
    for (var bi = 0; bi < bullets.length; bi += 1) {
      w = Math.max(w, Math.ceil(textUnits(bullets[bi]) * 4.8 * f + 36));
    }
    var h = Math.round(bullets.length ? (50 + bullets.length * 14) * f + (c.tag ? 14 : 6) : L.minH * f);
    return [w, h];
  }

  // ---- Small helpers ---------------------------------------------------------
  function sum(xs) { return xs.reduce(function (a, b) { return a + b; }, 0); }

  function segmentHitsRect(p1, p2, r, pad) {
    if (pad == null) pad = 6;
    var x1 = p1[0], y1 = p1[1], x2 = p2[0], y2 = p2[1];
    var bx1 = r.x - pad;
    var by1 = r.y - pad;
    var bx2 = r.x + r.width + pad;
    var by2 = r.y + r.height + pad;
    if (x1 === x2) {
      if (x1 <= bx1 || x1 >= bx2) return false;
      var lo = y1 < y2 ? y1 : y2;
      var hi = y1 < y2 ? y2 : y1;
      return lo < by2 && hi > by1;
    }
    if (y1 === y2) {
      if (y1 <= by1 || y1 >= by2) return false;
      var lox = x1 < x2 ? x1 : x2;
      var hix = x1 < x2 ? x2 : x1;
      return lox < bx2 && hix > bx1;
    }
    var lx = x1 < x2 ? x1 : x2;
    var hx = x1 < x2 ? x2 : x1;
    var ly = y1 < y2 ? y1 : y2;
    var hy = y1 < y2 ? y2 : y1;
    return lx < bx2 && hx > bx1 && ly < by2 && hy > by1;
  }

  function routeCollides(points, rects, skip) {
    for (var i = 0; i < points.length - 1; i += 1) {
      for (var j = 0; j < rects.length; j += 1) {
        var r = rects[j];
        if (skip.has(r.id)) continue;
        if (segmentHitsRect(points[i], points[i + 1], r)) return r.id;
      }
    }
    return null;
  }

  // ---- Grid-based orthogonal A* router (obstacle-avoiding fallback) ----------
  function MinHeap() { this.a = []; }
  MinHeap.prototype.size = function () { return this.a.length; };
  MinHeap.prototype.push = function (e) {
    var a = this.a; a.push(e); var i = a.length - 1;
    while (i > 0) {
      var p = (i - 1) >> 1;
      if (a[p].f <= a[i].f) break;
      var tmp = a[p]; a[p] = a[i]; a[i] = tmp; i = p;
    }
  };
  MinHeap.prototype.pop = function () {
    var a = this.a; var top = a[0]; var last = a.pop();
    if (a.length) {
      a[0] = last; var i = 0; var n = a.length;
      for (;;) {
        var l = 2 * i + 1; var r = l + 1; var s = i;
        if (l < n && a[l].f < a[s].f) s = l;
        if (r < n && a[r].f < a[s].f) s = r;
        if (s === i) break;
        var tmp = a[s]; a[s] = a[i]; a[i] = tmp; i = s;
      }
    }
    return top;
  };

  function sideOf(p, r) {
    if (Math.abs(p[0] - r.x) < 0.6) return 'left';
    if (Math.abs(p[0] - (r.x + r.width)) < 0.6) return 'right';
    if (Math.abs(p[1] - r.y) < 0.6) return 'top';
    return 'bottom';
  }

  function orthogonalRoute(from, to, rects, opts) {
    opts = opts || {};
    var m = opts.margin != null ? opts.margin : 10;
    var bend = opts.bend != null ? opts.bend : 14;
    var skip = new Set([from.id, to.id]);
    var obstacles = [];
    var xsSet = new Set();
    var ysSet = new Set();
    for (var ri = 0; ri < rects.length; ri += 1) {
      var r = rects[ri];
      var ox1 = r.x - m, oy1 = r.y - m, ox2 = r.x + r.width + m, oy2 = r.y + r.height + m;
      if (!skip.has(r.id)) obstacles.push({ x1: ox1, y1: oy1, x2: ox2, y2: oy2 });
      xsSet.add(ox1); xsSet.add(ox2); xsSet.add(r.x + r.width / 2);
      ysSet.add(oy1); ysSet.add(oy2); ysSet.add(r.y + r.height / 2);
    }
    var xs = Array.from(xsSet).sort(function (a, b) { return a - b; });
    var ys = Array.from(ysSet).sort(function (a, b) { return a - b; });
    var nx = xs.length;
    var ny = ys.length;
    var xPos = new Map(xs.map(function (v, i) { return [v, i]; }));
    var yPos = new Map(ys.map(function (v, i) { return [v, i]; }));

    var segBlocked = function (ax, ay, bx, by) {
      for (var k = 0; k < obstacles.length; k += 1) {
        var o = obstacles[k];
        if (ax === bx) {
          if (ax <= o.x1 || ax >= o.x2) continue;
          var lo = ay < by ? ay : by; var hi = ay < by ? by : ay;
          if (lo < o.y2 && hi > o.y1) return true;
        } else {
          if (ay <= o.y1 || ay >= o.y2) continue;
          var lo2 = ax < bx ? ax : bx; var hi2 = ax < bx ? bx : ax;
          if (lo2 < o.x2 && hi2 > o.x1) return true;
        }
      }
      return false;
    };
    var ptInside = function (x, y) {
      for (var k = 0; k < obstacles.length; k += 1) {
        var o = obstacles[k];
        if (x > o.x1 && x < o.x2 && y > o.y1 && y < o.y2) return true;
      }
      return false;
    };

    var fcx = from.x + from.width / 2; var fcy = from.y + from.height / 2;
    var tcx = to.x + to.width / 2; var tcy = to.y + to.height / 2;
    var onGrid = function (s) { return xPos.has(s[0]) && yPos.has(s[1]) && !ptInside(s[0], s[1]); };
    var starts = [
      [from.x + from.width + m, fcy, from.x + from.width, fcy, 0],
      [from.x - m, fcy, from.x, fcy, 0],
      [fcx, from.y - m, fcx, from.y, 1],
      [fcx, from.y + from.height + m, fcx, from.y + from.height, 1],
    ].filter(onGrid);
    var goals = [
      [to.x + to.width + m, tcy, to.x + to.width, tcy, 0],
      [to.x - m, tcy, to.x, tcy, 0],
      [tcx, to.y - m, tcx, to.y, 1],
      [tcx, to.y + to.height + m, tcx, to.y + to.height, 1],
    ].filter(onGrid);
    if (!starts.length || !goals.length) return null;

    var goalAnchor = new Map();
    for (var gi = 0; gi < goals.length; gi += 1) {
      var g = goals[gi];
      goalAnchor.set(xPos.get(g[0]) + ',' + yPos.get(g[1]), [g[2], g[3]]);
    }
    var goalPts = goals.map(function (g2) { return [g2[0], g2[1]]; });
    var h = function (x, y) {
      var best = Infinity;
      for (var gp = 0; gp < goalPts.length; gp += 1) {
        var d = Math.abs(x - goalPts[gp][0]) + Math.abs(y - goalPts[gp][1]);
        if (d < best) best = d;
      }
      return best;
    };

    var sid = function (ix, iy, d) { return (iy * nx + ix) * 2 + d; };
    var gScore = new Map();
    var came = new Map();
    var heap = new MinHeap();
    for (var si = 0; si < starts.length; si += 1) {
      var s0 = starts[si];
      var ix0 = xPos.get(s0[0]); var iy0 = yPos.get(s0[1]); var d0 = s0[4];
      var id0 = sid(ix0, iy0, d0);
      gScore.set(id0, 0);
      came.set(id0, { px: -1, anchor: [s0[2], s0[3]] });
      heap.push({ id: id0, f: h(s0[0], s0[1]), g: 0, ix: ix0, iy: iy0, d: d0 });
    }

    var end = null;
    while (heap.size()) {
      var curHeap = heap.pop();
      var idCur = sid(curHeap.ix, curHeap.iy, curHeap.d);
      if (curHeap.g > (gScore.has(idCur) ? gScore.get(idCur) : Infinity)) continue;
      if (goalAnchor.has(curHeap.ix + ',' + curHeap.iy)) { end = curHeap; break; }
      var x0 = xs[curHeap.ix]; var y0 = ys[curHeap.iy];
      var tryMove = function (nix, niy, nd) {
        if (nix < 0 || nix >= nx || niy < 0 || niy >= ny) return;
        var x1n = xs[nix]; var y1n = ys[niy];
        if (segBlocked(x0, y0, x1n, y1n)) return;
        var step = Math.abs(x1n - x0) + Math.abs(y1n - y0);
        if (step === 0) return;
        var ng = curHeap.g + step + (nd !== curHeap.d ? bend : 0);
        var nid = sid(nix, niy, nd);
        if (ng < (gScore.has(nid) ? gScore.get(nid) : Infinity)) {
          gScore.set(nid, ng);
          came.set(nid, { px: curHeap.ix, py: curHeap.iy, pd: curHeap.d });
          heap.push({ id: nid, f: ng + h(x1n, y1n), g: ng, ix: nix, iy: niy, d: nd });
        }
      };
      tryMove(curHeap.ix + 1, curHeap.iy, 0);
      tryMove(curHeap.ix - 1, curHeap.iy, 0);
      tryMove(curHeap.ix, curHeap.iy + 1, 1);
      tryMove(curHeap.ix, curHeap.iy - 1, 1);
    }
    if (!end) return null;

    var grid = [];
    var cur = { ix: end.ix, iy: end.iy, d: end.d };
    var startAnchor = null;
    for (;;) {
      grid.push([xs[cur.ix], ys[cur.iy]]);
      var c = came.get(sid(cur.ix, cur.iy, cur.d));
      if (!c || c.px === -1) { if (c) startAnchor = c.anchor; break; }
      cur = { ix: c.px, iy: c.py, d: c.pd };
    }
    grid.reverse();
    var endAnchor = goalAnchor.get(end.ix + ',' + end.iy);
    var poly = [];
    if (startAnchor) poly.push(startAnchor);
    for (var pi = 0; pi < grid.length; pi += 1) poly.push(grid[pi]);
    poly.push(endAnchor);
    return dedupe(poly);
  }

  function dedupe(points) {
    var out = [points[0]];
    for (var i = 1; i < points.length; i += 1) {
      var p = points[i];
      var last = out[out.length - 1];
      if (Math.abs(p[0] - last[0]) > 0.01 || Math.abs(p[1] - last[1]) > 0.01) out.push(p);
    }
    var clean = [out[0]];
    for (var k = 1; k < out.length - 1; k += 1) {
      var a = clean[clean.length - 1];
      var b = out[k];
      var c = out[k + 1];
      var collinear = (a[0] === b[0] && b[0] === c[0]) || (a[1] === b[1] && b[1] === c[1]);
      if (!collinear) clean.push(b);
    }
    clean.push(out[out.length - 1]);
    return clean;
  }

  // ---- Grouping & classification ---------------------------------------------
  function buildGroups(arch, sized) {
    var groups = [];
    var memberOf = new Map();
    var boundaries = asArray(arch.boundaries);
    for (var bi = 0; bi < boundaries.length; bi += 1) {
      var b = boundaries[bi];
      var ids = asArray(b.wraps).filter(function (id) { return sized.has(id) && !memberOf.has(id); });
      if (!ids.length) continue;
      var g = { id: 'b' + groups.length, ids: ids, boundary: b };
      ids.forEach(function (id) { memberOf.set(id, g); });
      groups.push(g);
    }
    sized.forEach(function (c) {
      if (memberOf.has(c.id)) return;
      var gs = { id: 's' + groups.length, ids: [c.id], boundary: null };
      memberOf.set(c.id, gs);
      groups.push(gs);
    });
    for (var gi = 0; gi < groups.length; gi += 1) {
      var gg = groups[gi];
      var types = gg.ids.map(function (id) { return sized.get(id).type; });
      var dataish = types.filter(function (t) { return t === 'database' || t === 'messagebus'; }).length;
      if (types.every(function (t) { return t === 'external'; })) gg.band = 'rail';
      else if (dataish >= Math.ceil(types.length / 2)) gg.band = 'data';
      else gg.band = 'flow';
    }
    return { groups: groups, memberOf: memberOf };
  }

  // ---- Layering (longest path over the flow-group DAG) -----------------------
  function layerFlowGroups(flowGroups, connections, memberOf) {
    var index = new Map(flowGroups.map(function (g, i) { return [g.id, i]; }));
    var adj = flowGroups.map(function () { return new Set(); });
    for (var ci = 0; ci < connections.length; ci += 1) {
      var conn = connections[ci];
      var a = memberOf.get(conn.from);
      var b = memberOf.get(conn.to);
      if (!a || !b || a === b) continue;
      if (!index.has(a.id) || !index.has(b.id)) continue;
      adj[index.get(a.id)].add(index.get(b.id));
    }
    var state = new Array(flowGroups.length).fill(0);
    var dropBackEdges = function (u) {
      state[u] = 1;
      var neighbors = Array.from(adj[u]);
      for (var ni = 0; ni < neighbors.length; ni += 1) {
        var v = neighbors[ni];
        if (state[v] === 1) adj[u].delete(v);
        else if (state[v] === 0) dropBackEdges(v);
      }
      state[u] = 2;
    };
    for (var i = 0; i < flowGroups.length; i += 1) if (state[i] === 0) dropBackEdges(i);

    var layer = new Array(flowGroups.length).fill(0);
    var indeg = new Array(flowGroups.length).fill(0);
    adj.forEach(function (s) { s.forEach(function (v) { indeg[v] += 1; }); });
    var queue = [];
    indeg.forEach(function (d, idx) { if (d === 0) queue.push(idx); });
    while (queue.length) {
      var u2 = queue.shift();
      adj[u2].forEach(function (v) {
        layer[v] = Math.max(layer[v], layer[u2] + 1);
        indeg[v] -= 1;
        if (indeg[v] === 0) queue.push(v);
      });
    }
    flowGroups.forEach(function (g, i2) { g.layer = layer[i2]; });
  }

  // ---- Intra-group packing ---------------------------------------------------
  function packGroup(g, sized, shape) {
    var members = g.ids.map(function (id) { return sized.get(id); });
    var n = members.length;
    var cols = shape === 'row' ? n : shape === 'column' ? 1 : Math.ceil(Math.sqrt(n));
    var rows = Math.ceil(n / cols);
    var colW = [];
    var rowH = [];
    members.forEach(function (m, i) {
      var cI = i % cols;
      var rI = Math.floor(i / cols);
      colW[cI] = Math.max(colW[cI] || 0, m.width);
      rowH[rI] = Math.max(rowH[rI] || 0, m.height);
    });
    members.forEach(function (m, i) {
      var cI = i % cols;
      var rI = Math.floor(i / cols);
      m.gx = sum(colW.slice(0, cI)) + cI * L.gapX + (colW[cI] - m.width) / 2;
      m.gy = sum(rowH.slice(0, rI)) + rI * L.gapY;
    });
    g.width = sum(colW) + (cols - 1) * L.gapX;
    g.height = sum(rowH) + (rows - 1) * L.gapY;
    g.cols = cols;
    g.rows = rows;
  }

  function placeLabel(conn, pts, rects) {
    var w = Math.max(30, textUnits(conn.label) * 4.8 + 10);
    var bestSeg = 0;
    var bestLen = -1;
    for (var i = 0; i < pts.length - 1; i += 1) {
      var len = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      if (len > bestLen) { bestLen = len; bestSeg = i; }
    }
    var order = [bestSeg];
    for (var oi = 0; oi < pts.length - 1; oi += 1) if (oi !== bestSeg) order.push(oi);
    var dys = [-8, -24, 12, -40, 28, -64, 48, -80, 68];
    var ts = [0.5, 0.35, 0.65, 0.2, 0.8];
    for (var di = 0; di < dys.length; di += 1) {
      var dy = dys[di];
      for (var ki = 0; ki < order.length; ki += 1) {
        var idx = order[ki];
        for (var tj = 0; tj < ts.length; tj += 1) {
          var t = ts[tj];
          var lx = pts[idx][0] + (pts[idx + 1][0] - pts[idx][0]) * t;
          var ly = pts[idx][1] + (pts[idx + 1][1] - pts[idx][1]) * t + dy;
          var rect = { x: lx - w / 2, y: ly - 10, width: w, height: 14 };
          var hit = rects.some(function (r) { return rectsOverlap(rect, r, -2); });
          if (!hit) {
            conn.labelAt = [Math.round(lx), Math.round(ly)];
            return;
          }
        }
      }
    }
  }

  // ---- Main entry ------------------------------------------------------------
  function autoLayout(arch) {
    var metaFont = arch.meta && Number(arch.meta.font) > 0 ? Number(arch.meta.font) : 1;
    var sized = new Map(
      asArray(arch.components).map(function (c) {
        var dim = Array.isArray(c.size) ? c.size : autoSize(c, metaFont);
        var copy = {};
        for (var key in c) { if (Object.prototype.hasOwnProperty.call(c, key)) copy[key] = c[key]; }
        copy.width = dim[0];
        copy.height = dim[1];
        return [c.id, copy];
      })
    );
    var connections = asArray(arch.connections);
    var built = buildGroups(arch, sized);
    var groups = built.groups;
    var memberOf = built.memberOf;

    var flowGroups = groups.filter(function (g) { return g.band === 'flow'; });
    var dataGroups = groups.filter(function (g) { return g.band === 'data'; });
    var isSourceOnly = function (g) {
      var out = 0;
      var inn = 0;
      for (var ci = 0; ci < connections.length; ci += 1) {
        var conn = connections[ci];
        var a = memberOf.get(conn.from);
        var b = memberOf.get(conn.to);
        if (a === g && b !== g) out += 1;
        if (b === g && a !== g) inn += 1;
      }
      return out > 0 && inn === 0;
    };
    var leftRail = groups.filter(function (g) { return g.band === 'rail' && isSourceOnly(g); });
    var railGroups = groups.filter(function (g) { return g.band === 'rail' && leftRail.indexOf(g) === -1; });
    layerFlowGroups(flowGroups, connections, memberOf);

    flowGroups.forEach(function (g) { packGroup(g, sized, 'grid'); });
    dataGroups.forEach(function (g) { packGroup(g, sized, 'row'); });
    railGroups.forEach(function (g) { packGroup(g, sized, 'column'); });
    leftRail.forEach(function (g) { packGroup(g, sized, 'column'); });

    var crossEdges = connections.filter(function (c) { return memberOf.get(c.from) !== memberOf.get(c.to); }).length;
    var topPad = L.topHighwayBase + Math.min(8, Math.ceil(crossEdges / 3)) * L.laneStep + 30;
    var layers = Array.from(new Set(flowGroups.map(function (g) { return g.layer; }))).sort(function (a, b) { return a - b; });
    var x = L.margin + 20;
    if (leftRail.length) {
      var lry = topPad;
      leftRail.forEach(function (g) {
        g.x = x;
        g.y = lry;
        lry += g.height + L.groupGap;
      });
      x += Math.max.apply(null, leftRail.map(function (g) { return g.width; })) + L.groupGap;
    }
    var leftRailRight = x - L.groupGap / 2;
    var flowStartX = x;

    var aspect = arch.meta && Number(arch.meta.aspect) > 0 ? Number(arch.meta.aspect) : 1.6;
    var colsMeta = layers.map(function (ly) {
      var col = flowGroups.filter(function (g) { return g.layer === ly; });
      return {
        ly: ly,
        col: col,
        w: Math.max.apply(null, col.map(function (g) { return g.width; })),
        h: col.reduce(function (a, g) { return a + g.height + L.groupGap; }, -L.groupGap),
      };
    });
    var totalArea = colsMeta.reduce(function (a, c) { return a + c.w * c.h; }, 0);
    var naturalW = colsMeta.reduce(function (a, c) { return a + c.w + L.groupGap; }, 0);
    var targetW = Math.max(
      colsMeta.length ? Math.max.apply(null, colsMeta.map(function (c) { return c.w; })) : 0,
      Math.sqrt(totalArea * aspect) * 1.15
    );
    var wrap = naturalW > targetW * 1.3;

    var colRight = new Map();
    var rowGapYs = [];
    var rowY = topPad;
    var rowMaxH = 0;
    for (var cmi = 0; cmi < colsMeta.length; cmi += 1) {
      var cm = colsMeta[cmi];
      if (wrap && x > flowStartX && x + cm.w > flowStartX + targetW) {
        rowGapYs.push(rowY + rowMaxH + L.groupGap * 0.7);
        rowY += rowMaxH + L.groupGap * 1.4;
        rowMaxH = 0;
        x = flowStartX;
      }
      var y = rowY;
      cm.col.forEach(function (g) {
        g.x = x;
        g.y = y;
        y += g.height + L.groupGap;
      });
      rowMaxH = Math.max(rowMaxH, cm.h);
      colRight.set(cm.ly, x + cm.w);
      x = x + cm.w + L.groupGap;
    }
    var flowRight = Math.max.apply(null, [L.margin].concat(flowGroups.map(function (g) { return g.x + g.width; })));
    var flowBottom = Math.max.apply(null, [topPad].concat(flowGroups.map(function (g) { return g.y + g.height; })));

    var dx = L.margin + 20;
    var dataTop = flowBottom + L.groupGap + 20;
    dataGroups.forEach(function (g) {
      g.x = dx;
      g.y = dataTop;
      dx += g.width + L.groupGap;
    });

    var railX = Math.max.apply(null, [flowRight].concat(dataGroups.map(function (g) { return g.x + g.width; }))) + L.groupGap + 10;
    var ryRail = topPad;
    railGroups.forEach(function (g) {
      g.x = railX;
      g.y = ryRail;
      ryRail += g.height + L.groupGap;
    });

    groups.forEach(function (g) {
      g.ids.forEach(function (id) {
        var m = sized.get(id);
        m.x = g.x + m.gx;
        m.y = g.y + m.gy;
        m.cx = m.x + m.width / 2;
        m.cy = m.y + m.height / 2;
      });
    });
    var rects = Array.from(sized.values());

    var vChannels = [L.margin / 2 + 10];
    if (leftRail.length) vChannels.push(leftRailRight);
    layers.forEach(function (ly) { vChannels.push(colRight.get(ly) + L.groupGap / 2); });
    if (railGroups.length) vChannels.push(railX - L.groupGap / 2);
    var hChannels = [L.topHighwayBase, dataTop - L.groupGap / 2 - 10].concat(rowGapYs);
    layers.forEach(function (ly) {
      var col = flowGroups.filter(function (g) { return g.layer === ly; }).sort(function (a, b) { return a.y - b.y; });
      for (var i = 0; i < col.length - 1; i += 1) {
        hChannels.push((col[i].y + col[i].height + col[i + 1].y) / 2);
      }
    });
    var laneUse = new Map();
    var lane = function (base) {
      var n = laneUse.get(base) || 0;
      laneUse.set(base, n + 1);
      return base + (n % 2 ? -1 : 1) * Math.ceil(n / 2) * L.laneStep;
    };
    var near = function (channels, value) {
      return Array.from(channels).sort(function (a, b) { return Math.abs(a - value) - Math.abs(b - value); });
    };

    function routeConnection(conn) {
      var from = sized.get(conn.from);
      var to = sized.get(conn.to);
      if (!from || !to) return;
      var skip = new Set([from.id, to.id]);
      var sides = { left: 'left', right: 'right', top: 'top', bottom: 'bottom' };
      var candidates = [];

      var push = function (fromSide, toSide, mids) { candidates.push({ fromSide: fromSide, toSide: toSide, mids: mids }); };

      if (Math.abs(from.cy - to.cy) < 1) push(to.cx > from.cx ? 'right' : 'left', to.cx > from.cx ? 'left' : 'right', []);
      if (Math.abs(from.cx - to.cx) < 1) push(to.cy > from.cy ? 'bottom' : 'top', to.cy > from.cy ? 'top' : 'bottom', []);

      near(vChannels, (from.cx + to.cx) / 2).slice(0, 4).forEach(function (vx) {
        var fs = vx > from.cx ? 'right' : 'left';
        var tsd = vx > to.cx ? 'right' : 'left';
        push(fs, tsd, function (s, e) { return [[vx, s[1]], [vx, e[1]]]; });
      });
      near(hChannels, (from.cy + to.cy) / 2).slice(0, 4).forEach(function (hy) {
        var fs = hy > from.cy ? 'bottom' : 'top';
        var tsd = hy > to.cy ? 'bottom' : 'top';
        push(fs, tsd, function (s, e) { return [[s[0], hy], [e[0], hy]]; });
      });
      near(hChannels, from.cy).slice(0, 3).forEach(function (hy) {
        near(vChannels, to.cx).slice(0, 3).forEach(function (vx) {
          var fs = hy > from.cy ? 'bottom' : 'top';
          var tsd = vx > to.cx ? 'right' : 'left';
          push(fs, tsd, function (s, e) { return [[s[0], hy], [vx, hy], [vx, e[1]]]; });
        });
      });
      near(vChannels, from.cx).slice(0, 3).forEach(function (vx) {
        near(hChannels, to.cy).slice(0, 3).forEach(function (hy) {
          var fs = vx > from.cx ? 'right' : 'left';
          var tsd = hy > to.cy ? 'bottom' : 'top';
          push(fs, tsd, function (s, e) { return [[vx, s[1]], [vx, hy], [e[0], hy]]; });
        });
      });

      var measured = [];
      for (var candi = 0; candi < candidates.length; candi += 1) {
        var cand = candidates[candi];
        var s = anchor(from, sides[cand.fromSide]);
        var e = anchor(to, sides[cand.toSide]);
        var mids = typeof cand.mids === 'function' ? cand.mids(s, e) : cand.mids;
        var points = dedupe([s].concat(mids, [e]));
        if (points.length === 2 && Math.hypot(e[0] - s[0], e[1] - s[1]) < 24) continue;
        var len = 0;
        for (var li = 0; li < points.length - 1; li += 1) {
          len += Math.abs(points[li + 1][0] - points[li][0]) + Math.abs(points[li + 1][1] - points[li][1]);
        }
        measured.push({
          fromSide: cand.fromSide, toSide: cand.toSide, mids: cand.mids,
          points: points, len: len + (points.length - 2) * 24,
        });
      }
      measured.sort(function (a, b) { return a.len - b.len; });
      var chosen = null;
      for (var mi = 0; mi < measured.length; mi += 1) {
        if (!routeCollides(measured[mi].points, rects, skip)) {
          chosen = measured[mi];
          break;
        }
      }
      if (!chosen) {
        var ortho = orthogonalRoute(from, to, rects, { margin: 10 });
        if (ortho && ortho.length >= 2) {
          conn.fromSide = sideOf(ortho[0], from);
          conn.toSide = sideOf(ortho[ortho.length - 1], to);
          conn.via = ortho.slice(1, -1);
          conn.points = ortho;
          if (conn.label) placeLabel(conn, ortho, rects);
          return;
        }
        conn.route = 'auto';
        return;
      }

      var adjusted = chosen.points.map(function (p) { return p.slice(); });
      for (var ai = 1; ai < adjusted.length - 1; ai += 1) {
        var p = adjusted[ai];
        var q = adjusted[ai + 1] || p;
        if (ai < adjusted.length - 2 || adjusted.length === 4) {
          if (p[0] === q[0] && vChannels.indexOf(p[0]) !== -1) {
            var shiftedV = lane(p[0]);
            p[0] = shiftedV;
            q[0] = shiftedV;
          } else if (p[1] === q[1] && hChannels.indexOf(p[1]) !== -1) {
            var shiftedH = lane(p[1]);
            p[1] = shiftedH;
            q[1] = shiftedH;
          }
        }
      }
      var finalPts = dedupe(adjusted);
      if (routeCollides(finalPts, rects, skip)) {
        conn.fromSide = chosen.fromSide;
        conn.toSide = chosen.toSide;
        conn.via = chosen.points.slice(1, -1);
      } else {
        conn.fromSide = chosen.fromSide;
        conn.toSide = chosen.toSide;
        conn.via = finalPts.slice(1, -1);
      }

      if (conn.label) {
        var pts = [anchor(from, sides[conn.fromSide])].concat(conn.via, [anchor(to, sides[conn.toSide])]);
        placeLabel(conn, pts, rects);
      }
    }

    for (var connI = 0; connI < connections.length; connI += 1) routeConnection(connections[connI]);

    asArray(arch.components).forEach(function (c) {
      var m = sized.get(c.id);
      c.pos = [Math.round(m.x), Math.round(m.y)];
      c.size = [m.width, m.height];
    });
    return arch;
  }

  // ===== Freeform-model <-> arch-IR mapping (copied from T1, self-contained) ===
  // COERCE maps freeform primitive shape types to the nearest arch type.
  var COERCE = {
    cylinder: 'database',
    cloud: 'cloud',
    actor: 'external',
    hexagon: 'messagebus',
    note: 'external',
  };
  var ARCH_TYPES = { frontend: 1, backend: 1, database: 1, cloud: 1, security: 1, messagebus: 1, external: 1 };

  function archTypeOf(s) {
    if (s.archType && ARCH_TYPES[s.archType]) return s.archType;
    if (typeof s.type === 'string' && s.type.indexOf('comp:') === 0) {
      var bare = s.type.slice(5);
      if (ARCH_TYPES[bare]) return bare;
    }
    if (s.type && COERCE[s.type]) return COERCE[s.type];
    return 'backend';
  }

  // ===== Public capability ====================================================
  function apply(model) {
    if (!model || !Array.isArray(model.shapes)) return model;
    var shapes = model.shapes;
    var edges = Array.isArray(model.edges) ? model.edges : [];

    // (1) Build IR WITHOUT pos so the band engine does a fresh layout.
    var components = shapes.map(function (s) {
      return {
        id: s.id,
        type: archTypeOf(s),
        label: s.label || s.id,
        sublabel: s.sublabel,
        bullets: s._arch && s._arch.bullets,
        tag: s._arch && s._arch.tag,
      };
    });

    // Boundaries from groupId groupings.
    var byGroup = {};
    var groupOrder = [];
    shapes.forEach(function (s) {
      if (!s.groupId) return;
      if (!byGroup[s.groupId]) { byGroup[s.groupId] = []; groupOrder.push(s.groupId); }
      byGroup[s.groupId].push(s.id);
    });
    var boundaries = groupOrder.map(function (gid) {
      return { kind: 'region', label: 'Group ' + gid, wraps: byGroup[gid] };
    });

    var connections = edges.map(function (e) {
      return { from: e.from, to: e.to, label: e.label, variant: e.variant };
    });

    var ir = {
      meta: { title: 'Diagram', layout: 'auto' },
      components: components,
      boundaries: boundaries,
      connections: connections,
    };

    // (2) Run the band engine (mutates ir: pos+size on components, routing on conns).
    autoLayout(ir);

    // (3) Copy positions/sizes back onto the shapes.
    var byId = {};
    components.forEach(function (c) { byId[c.id] = c; });
    shapes.forEach(function (s) {
      var c = byId[s.id];
      if (!c || !Array.isArray(c.pos) || !Array.isArray(c.size)) return;
      s.x = c.pos[0];
      s.y = c.pos[1];
      s.w = c.size[0];
      s.h = c.size[1];
    });

    // (4) Return the mutated model.
    return model;
  }

  function bounds(model) {
    var maxX = 0;
    var maxY = 0;
    if (model && Array.isArray(model.shapes)) {
      model.shapes.forEach(function (s) {
        var rx = (Number(s.x) || 0) + (Number(s.w) || 0);
        var ry = (Number(s.y) || 0) + (Number(s.h) || 0);
        if (rx > maxX) maxX = rx;
        if (ry > maxY) maxY = ry;
      });
    }
    return { maxX: maxX, maxY: maxY };
  }

  window.DWAddon.layout = {
    apply: apply,
    bounds: bounds,
    available: true,
  };
})();
