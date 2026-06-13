// In-browser edit mode for architecture diagrams.
//
// - Drag a component: 8px snap, its boundary frame stretches to keep wrapping
//   it, attached edges re-route through a collision-aware candidate ladder
//   (arrows are repelled by every component box, never just center-routed).
// - Drag a boundary frame/label: moves the whole group + members + edges.
// - Drag an arrow: grab any interior segment and slide it perpendicular to
//   its direction (a straight arrow grows a bend first). The shape is pinned.
// - Live overlap guard: boxes closer than the validator's 8px minimum go red
//   and Save refuses while any remain.
// - Save .arch: DSL source with every component position pinned (`@ x,y`)
//   AND every edge polyline pinned (`@ x1,y1 x2,y2 ...`), so a re-render
//   reproduces the edited diagram exactly.

export function editorBlock(arch) {
  const ir = JSON.stringify(arch).replace(/</g, '\\u003c');
  return `
      <script type="application/json" id="archify-ir">${ir}</script>
      <script>
      (function () {
        var ir = JSON.parse(document.getElementById('archify-ir').textContent);
        var svg = document.querySelector('.diagram-container svg');
        if (!svg) return;
        var PAD = 30, PAD_BOTTOM = 20, SNAP = 8;

        var comps = {};
        ir.components.forEach(function (c) {
          comps[c.id] = c;
          c._el = svg.querySelector('g[data-comp="' + c.id + '"]');
          c._origin = [c.pos[0], c.pos[1]];
        });
        (ir.boundaries || []).forEach(function (b, i) {
          b._el = svg.querySelector('g[data-boundary="' + i + '"]');
        });
        var ownerOf = {};
        (ir.boundaries || []).forEach(function (b, i) {
          (b.wraps || []).forEach(function (id) { if (!(id in ownerOf)) ownerOf[id] = i; });
        });

        var editing = false;
        var drag = null;
        var hitLayer = null;
        var selection = [];

        var toolbar = document.querySelector('.toolbar');
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = 'Edit';
        btn.title = 'Drag components, group frames, or arrow segments; then Save .arch';
        toolbar.insertBefore(btn, toolbar.firstChild);
        var saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.textContent = 'Save .arch';
        saveBtn.style.display = 'none';
        toolbar.insertBefore(saveBtn, btn);

        function rebuildHitLayer() {
          if (hitLayer) hitLayer.remove();
          hitLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
          ir.connections.forEach(function (conn, i) {
            var src = svg.querySelector('path[data-conn="' + i + '"]');
            if (!src) return;
            var hit = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            hit.setAttribute('d', src.getAttribute('d'));
            hit.setAttribute('fill', 'none');
            hit.setAttribute('stroke', 'transparent');
            hit.setAttribute('stroke-width', '14');
            hit.setAttribute('data-connhit', i);
            hit.style.cursor = 'move';
            hitLayer.appendChild(hit);
          });
          svg.appendChild(hitLayer);
        }
        function syncHit(i) {
          if (!hitLayer) return;
          var hit = hitLayer.querySelector('path[data-connhit="' + i + '"]');
          var src = svg.querySelector('path[data-conn="' + i + '"]');
          if (hit && src) hit.setAttribute('d', src.getAttribute('d'));
        }

        if (svg.querySelector('animateMotion')) {
          var animBtn = document.createElement('button');
          animBtn.type = 'button';
          animBtn.textContent = 'Pause flow';
          var paused = false;
          animBtn.addEventListener('click', function () {
            paused = !paused;
            if (paused) svg.pauseAnimations();
            else svg.unpauseAnimations();
            animBtn.textContent = paused ? 'Play flow' : 'Pause flow';
          });
          toolbar.insertBefore(animBtn, toolbar.firstChild);
        }

        btn.addEventListener('click', function () {
          editing = !editing;
          btn.textContent = editing ? 'Done' : 'Edit';
          saveBtn.style.display = editing ? '' : 'none';
          svg.style.cursor = editing ? 'grab' : '';
          if (editing) rebuildHitLayer();
          else if (hitLayer) { hitLayer.remove(); hitLayer = null; }
        });

        function svgPoint(evt) {
          var pt = svg.createSVGPoint();
          pt.x = evt.clientX;
          pt.y = evt.clientY;
          var m = svg.getScreenCTM();
          return m ? pt.matrixTransform(m.inverse()) : pt;
        }
        function rectOf(c) {
          return { x: c.pos[0], y: c.pos[1], w: c.size[0], h: c.size[1],
                   cx: c.pos[0] + c.size[0] / 2, cy: c.pos[1] + c.size[1] / 2 };
        }
        function place(c) {
          var o = c._origin;
          c._el.setAttribute('transform', 'translate(' + (c.pos[0] - o[0]) + ',' + (c.pos[1] - o[1]) + ')');
        }

        function updateBoundary(bi) {
          var b = (ir.boundaries || [])[bi];
          if (!b || !b._el) return;
          var xs = [], ys = [], xe = [], ye = [];
          (b.wraps || []).forEach(function (id) {
            var c = comps[id];
            if (!c) return;
            xs.push(c.pos[0]); ys.push(c.pos[1]);
            xe.push(c.pos[0] + c.size[0]); ye.push(c.pos[1] + c.size[1]);
          });
          if (!xs.length) return;
          var rect = b._el.querySelector('rect');
          var text = b._el.querySelector('text');
          var x = Math.min.apply(null, xs) - PAD;
          var y = Math.min.apply(null, ys) - PAD;
          rect.setAttribute('x', x);
          rect.setAttribute('y', y);
          rect.setAttribute('width', Math.max.apply(null, xe) - Math.min.apply(null, xs) + PAD * 2);
          rect.setAttribute('height', Math.max.apply(null, ye) - Math.min.apply(null, ys) + PAD + PAD_BOTTOM);
          text.setAttribute('x', x + 8);
          text.setAttribute('y', y + 18);
        }

        // ---- Collision-aware orthogonal routing (the magnet-repel rule) -------
        function segHits(p1, p2, r, padding) {
          var x1 = r.x - padding, y1 = r.y - padding;
          var x2 = r.x + r.w + padding, y2 = r.y + r.h + padding;
          if (p1[0] === p2[0]) {
            if (p1[0] <= x1 || p1[0] >= x2) return false;
            var lo = Math.min(p1[1], p2[1]), hi = Math.max(p1[1], p2[1]);
            return lo < y2 && hi > y1;
          }
          if (p1[1] === p2[1]) {
            if (p1[1] <= y1 || p1[1] >= y2) return false;
            var lx = Math.min(p1[0], p2[0]), hx = Math.max(p1[0], p2[0]);
            return lx < x2 && hx > x1;
          }
          return false;
        }
        function collides(pts, skipA, skipB) {
          for (var i = 0; i < pts.length - 1; i += 1) {
            for (var j = 0; j < ir.components.length; j += 1) {
              var c = ir.components[j];
              if (c.id === skipA || c.id === skipB) continue;
              if (segHits(pts[i], pts[i + 1], rectOf(c), 6)) return true;
            }
          }
          return false;
        }
        function anchorOf(r, side) {
          if (side === 'left') return [r.x, r.cy];
          if (side === 'right') return [r.x + r.w, r.cy];
          if (side === 'top') return [r.cx, r.y];
          return [r.cx, r.y + r.h];
        }
        // Grid-based orthogonal A* obstacle router — the same magnet fallback
        // the CLI uses (auto-layout.mjs orthogonalRoute), ported to the browser
        // so a dragged box's edges route AROUND every box, never through one,
        // at any drop position the candidate ladder can't solve.
        function orthoRoute(a, b, skipA, skipB) {
          var m = 10, bend = 14;
          var obstacles = [], xs = [], ys = [], xseen = {}, yseen = {};
          function addX(v) { if (!(v in xseen)) { xseen[v] = 1; xs.push(v); } }
          function addY(v) { if (!(v in yseen)) { yseen[v] = 1; ys.push(v); } }
          for (var i = 0; i < ir.components.length; i += 1) {
            var c = ir.components[i], r = rectOf(c);
            var x1 = r.x - m, y1 = r.y - m, x2 = r.x + r.w + m, y2 = r.y + r.h + m;
            if (c.id !== skipA && c.id !== skipB) obstacles.push({ x1: x1, y1: y1, x2: x2, y2: y2 });
            addX(x1); addX(x2); addX(r.x + r.w / 2);
            addY(y1); addY(y2); addY(r.y + r.h / 2);
          }
          xs.sort(function (p, q) { return p - q; });
          ys.sort(function (p, q) { return p - q; });
          var nx = xs.length, ny = ys.length, xPos = {}, yPos = {};
          for (var i = 0; i < nx; i += 1) xPos[xs[i]] = i;
          for (var i = 0; i < ny; i += 1) yPos[ys[i]] = i;
          function segBlocked(ax, ay, bx, by) {
            for (var k = 0; k < obstacles.length; k += 1) {
              var o = obstacles[k];
              if (ax === bx) {
                if (ax <= o.x1 || ax >= o.x2) continue;
                var lo = ay < by ? ay : by, hi = ay < by ? by : ay;
                if (lo < o.y2 && hi > o.y1) return true;
              } else {
                if (ay <= o.y1 || ay >= o.y2) continue;
                var lo2 = ax < bx ? ax : bx, hi2 = ax < bx ? bx : ax;
                if (lo2 < o.x2 && hi2 > o.x1) return true;
              }
            }
            return false;
          }
          function ptInside(x, y) {
            for (var k = 0; k < obstacles.length; k += 1) {
              var o = obstacles[k];
              if (x > o.x1 && x < o.x2 && y > o.y1 && y < o.y2) return true;
            }
            return false;
          }
          function onGrid(s) { return (s[0] in xPos) && (s[1] in yPos) && !ptInside(s[0], s[1]); }
          var starts = [[a.x + a.w + m, a.cy, a.x + a.w, a.cy, 0], [a.x - m, a.cy, a.x, a.cy, 0],
            [a.cx, a.y - m, a.cx, a.y, 1], [a.cx, a.y + a.h + m, a.cx, a.y + a.h, 1]].filter(onGrid);
          var goals = [[b.x + b.w + m, b.cy, b.x + b.w, b.cy, 0], [b.x - m, b.cy, b.x, b.cy, 0],
            [b.cx, b.y - m, b.cx, b.y, 1], [b.cx, b.y + b.h + m, b.cx, b.y + b.h, 1]].filter(onGrid);
          if (!starts.length || !goals.length) return null;
          var goalAnchor = {}, goalPts = [];
          for (var i = 0; i < goals.length; i += 1) {
            goalAnchor[xPos[goals[i][0]] + ',' + yPos[goals[i][1]]] = [goals[i][2], goals[i][3]];
            goalPts.push([goals[i][0], goals[i][1]]);
          }
          function H(x, y) {
            var best = Infinity;
            for (var i = 0; i < goalPts.length; i += 1) {
              var d = Math.abs(x - goalPts[i][0]) + Math.abs(y - goalPts[i][1]);
              if (d < best) best = d;
            }
            return best;
          }
          function sid(ix, iy, d) { return (iy * nx + ix) * 2 + d; }
          var gScore = {}, came = {}, heap = [];
          function hpush(e) {
            heap.push(e); var i = heap.length - 1;
            while (i > 0) { var p = (i - 1) >> 1; if (heap[p].f <= heap[i].f) break; var t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p; }
          }
          function hpop() {
            var top = heap[0], last = heap.pop();
            if (heap.length) { heap[0] = last; var i = 0, n = heap.length;
              for (;;) { var l = 2 * i + 1, r = l + 1, s = i;
                if (l < n && heap[l].f < heap[s].f) s = l;
                if (r < n && heap[r].f < heap[s].f) s = r;
                if (s === i) break; var t = heap[s]; heap[s] = heap[i]; heap[i] = t; i = s; } }
            return top;
          }
          for (var i = 0; i < starts.length; i += 1) {
            var s = starts[i], six = xPos[s[0]], siy = yPos[s[1]], sd = s[4], sidv = sid(six, siy, sd);
            gScore[sidv] = 0; came[sidv] = { px: -1, anchor: [s[2], s[3]] };
            hpush({ id: sidv, f: H(s[0], s[1]), g: 0, ix: six, iy: siy, d: sd });
          }
          var end = null;
          while (heap.length) {
            var cur = hpop(), cid = sid(cur.ix, cur.iy, cur.d);
            if (cur.g > (cid in gScore ? gScore[cid] : Infinity)) continue;
            if ((cur.ix + ',' + cur.iy) in goalAnchor) { end = cur; break; }
            var x0 = xs[cur.ix], y0 = ys[cur.iy];
            var moves = [[cur.ix + 1, cur.iy, 0], [cur.ix - 1, cur.iy, 0], [cur.ix, cur.iy + 1, 1], [cur.ix, cur.iy - 1, 1]];
            for (var mi = 0; mi < 4; mi += 1) {
              var nix = moves[mi][0], niy = moves[mi][1], nd = moves[mi][2];
              if (nix < 0 || nix >= nx || niy < 0 || niy >= ny) continue;
              var nxx = xs[nix], nyy = ys[niy];
              if (segBlocked(x0, y0, nxx, nyy)) continue;
              var step = Math.abs(nxx - x0) + Math.abs(nyy - y0); if (step === 0) continue;
              var ng = cur.g + step + (nd !== cur.d ? bend : 0), nid = sid(nix, niy, nd);
              if (ng < (nid in gScore ? gScore[nid] : Infinity)) {
                gScore[nid] = ng; came[nid] = { px: cur.ix, py: cur.iy, pd: cur.d };
                hpush({ id: nid, f: ng + H(nxx, nyy), g: ng, ix: nix, iy: niy, d: nd });
              }
            }
          }
          if (!end) return null;
          var grid = [], walk = { ix: end.ix, iy: end.iy, d: end.d }, startAnchor = null;
          for (;;) {
            grid.push([xs[walk.ix], ys[walk.iy]]);
            var c = came[sid(walk.ix, walk.iy, walk.d)];
            if (!c || c.px === -1) { if (c) startAnchor = c.anchor; break; }
            walk = { ix: c.px, iy: c.py, d: c.pd };
          }
          grid.reverse();
          var poly = [];
          if (startAnchor) poly.push(startAnchor);
          for (var i = 0; i < grid.length; i += 1) poly.push(grid[i]);
          poly.push(goalAnchor[end.ix + ',' + end.iy]);
          var ded = [poly[0]];
          for (var i = 1; i < poly.length; i += 1) {
            var lastp = ded[ded.length - 1];
            if (Math.abs(poly[i][0] - lastp[0]) > 0.01 || Math.abs(poly[i][1] - lastp[1]) > 0.01) ded.push(poly[i]);
          }
          var clean = [ded[0]];
          for (var i = 1; i < ded.length - 1; i += 1) {
            var A = clean[clean.length - 1], B = ded[i], C = ded[i + 1];
            var col = (A[0] === B[0] && B[0] === C[0]) || (A[1] === B[1] && B[1] === C[1]);
            if (!col) clean.push(B);
          }
          clean.push(ded[ded.length - 1]);
          try { window.__archOrthoCount = (window.__archOrthoCount || 0) + 1; } catch (e) {}
          return clean;
        }
        function route(a, b, fromId, toId) {
          var cands = [];
          var vxs = [(a.x + a.w + b.x) / 2, (b.x + b.w + a.x) / 2,
                     a.x - 28, a.x + a.w + 28, b.x - 28, b.x + b.w + 28];
          var hys = [(a.y + a.h + b.y) / 2, (b.y + b.h + a.y) / 2,
                     a.y - 24, a.y + a.h + 24, b.y - 24, b.y + b.h + 24];
          if (Math.abs(a.cy - b.cy) < 1) {
            cands.push([anchorOf(a, b.cx > a.cx ? 'right' : 'left'), anchorOf(b, b.cx > a.cx ? 'left' : 'right')]);
          }
          if (Math.abs(a.cx - b.cx) < 1) {
            cands.push([anchorOf(a, b.cy > a.cy ? 'bottom' : 'top'), anchorOf(b, b.cy > a.cy ? 'top' : 'bottom')]);
          }
          vxs.forEach(function (vx) {
            var s = anchorOf(a, vx > a.cx ? 'right' : 'left');
            var e = anchorOf(b, vx > b.cx ? 'right' : 'left');
            cands.push([s, [vx, s[1]], [vx, e[1]], e]);
          });
          hys.forEach(function (hy) {
            var s = anchorOf(a, hy > a.cy ? 'bottom' : 'top');
            var e = anchorOf(b, hy > b.cy ? 'bottom' : 'top');
            cands.push([s, [s[0], hy], [e[0], hy], e]);
          });
          vxs.slice(0, 4).forEach(function (vx) {
            hys.slice(0, 4).forEach(function (hy) {
              var s1 = anchorOf(a, hy > a.cy ? 'bottom' : 'top');
              var e1 = anchorOf(b, vx > b.cx ? 'right' : 'left');
              cands.push([s1, [s1[0], hy], [vx, hy], [vx, e1[1]], e1]);
              var s2 = anchorOf(a, vx > a.cx ? 'right' : 'left');
              var e2 = anchorOf(b, hy > b.cy ? 'bottom' : 'top');
              cands.push([s2, [vx, s2[1]], [vx, hy], [e2[0], hy], e2]);
            });
          });
          var measured = cands.map(function (pts) {
            var clean = [pts[0]];
            for (var i = 1; i < pts.length; i += 1) {
              var last = clean[clean.length - 1];
              if (pts[i][0] !== last[0] || pts[i][1] !== last[1]) clean.push(pts[i]);
            }
            var len = 0;
            for (var k = 0; k < clean.length - 1; k += 1) {
              len += Math.abs(clean[k + 1][0] - clean[k][0]) + Math.abs(clean[k + 1][1] - clean[k][1]);
            }
            return { pts: clean, len: len + (clean.length - 2) * 24 };
          }).sort(function (x, y) { return x.len - y.len; });
          for (var i = 0; i < measured.length; i += 1) {
            if (!collides(measured[i].pts, fromId, toId)) return measured[i].pts;
          }
          // Ladder exhausted — grid-based orthogonal A* finds an avoiding route.
          var ortho = orthoRoute(a, b, fromId, toId);
          if (ortho && ortho.length >= 2) return ortho;
          return measured[0].pts; // genuinely boxed in — shortest anyway
        }

        function drawConn(i, pts) {
          var conn = ir.connections[i];
          var el = svg.querySelector('path[data-conn="' + i + '"]');
          if (!el) return;
          el.setAttribute('d', pts.map(function (p, j) {
            return (j ? 'L ' : 'M ') + p[0] + ' ' + p[1];
          }).join(' '));
          conn.points = pts;
          conn.via = undefined;
          syncHit(i);
          var lab = svg.querySelector('g[data-connlabel="' + i + '"]');
          if (lab) {
            var best = 0, len = -1;
            for (var k = 0; k < pts.length - 1; k += 1) {
              var l = Math.abs(pts[k + 1][0] - pts[k][0]) + Math.abs(pts[k + 1][1] - pts[k][1]);
              if (l > len) { len = l; best = k; }
            }
            var lx = (pts[best][0] + pts[best + 1][0]) / 2;
            var ly = (pts[best][1] + pts[best + 1][1]) / 2 - 8;
            if (!lab.dataset.ox) {
              var bb = lab.getBBox();
              lab.dataset.ox = bb.x + bb.width / 2;
              lab.dataset.oy = bb.y + bb.height / 2;
            }
            lab.setAttribute('transform', 'translate(' + (lx - lab.dataset.ox) + ',' + (ly - lab.dataset.oy) + ')');
            conn.labelAt = [Math.round(lx), Math.round(ly)];
          }
        }

        function redrawEdges(ids) {
          ir.connections.forEach(function (conn, i) {
            if (ids.indexOf(conn.from) === -1 && ids.indexOf(conn.to) === -1) return;
            drawConn(i, route(rectOf(comps[conn.from]), rectOf(comps[conn.to]), conn.from, conn.to));
          });
        }

        // ---- Overlap guard ----------------------------------------------------
        function overlapping() {
          var bad = [];
          var list = ir.components;
          for (var i = 0; i < list.length; i += 1) {
            for (var j = i + 1; j < list.length; j += 1) {
              var a = list[i], c = list[j];
              if (a.pos[0] < c.pos[0] + c.size[0] + 8 && c.pos[0] < a.pos[0] + a.size[0] + 8 &&
                  a.pos[1] < c.pos[1] + c.size[1] + 8 && c.pos[1] < a.pos[1] + a.size[1] + 8) {
                bad.push([a.id, c.id]);
              }
            }
          }
          return bad;
        }
        function paintOverlaps() {
          var bad = overlapping();
          var hot = {};
          bad.forEach(function (p) { hot[p[0]] = hot[p[1]] = true; });
          ir.components.forEach(function (c) {
            var rects = c._el.querySelectorAll('rect');
            var box = rects[rects.length - 1];
            if (hot[c.id]) box.setAttribute('stroke', '#ef4444');
            else if (selection.indexOf(c.id) !== -1) box.setAttribute('stroke', '#3b82f6');
            else box.removeAttribute('stroke');
          });
          return bad;
        }
        function setSelection(ids) {
          selection = ids;
          paintOverlaps();
        }

        // ---- Pointer handling ---------------------------------------------------
        function normalize(pts) {
          // ELK emits collinear duplicate bend points; merge them so segment
          // orientation alternates and segment dragging stays orthogonal.
          var out = [pts[0]];
          for (var i = 1; i < pts.length; i += 1) {
            var last = out[out.length - 1];
            if (pts[i][0] === last[0] && pts[i][1] === last[1]) continue;
            if (out.length >= 2) {
              var prev = out[out.length - 2];
              var collinear = (prev[0] === last[0] && last[0] === pts[i][0]) ||
                              (prev[1] === last[1] && last[1] === pts[i][1]);
              if (collinear) { out[out.length - 1] = pts[i]; continue; }
            }
            out.push(pts[i]);
          }
          return out;
        }
        function clampN(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
        function attach(r, q) {
          // Re-anchor an endpoint on the box border facing its neighbor point,
          // keeping the stub orthogonal whenever the neighbor is in range.
          if (q[0] <= r.x) return [r.x, clampN(q[1], r.y + 8, r.y + r.h - 8)];
          if (q[0] >= r.x + r.w) return [r.x + r.w, clampN(q[1], r.y + 8, r.y + r.h - 8)];
          if (q[1] <= r.y) return [clampN(q[0], r.x + 8, r.x + r.w - 8), r.y];
          return [clampN(q[0], r.x + 8, r.x + r.w - 8), r.y + r.h];
        }
        function distToSeg(p, a, b) {
          var dx = b[0] - a[0], dy = b[1] - a[1];
          var t = dx || dy ? Math.max(0, Math.min(1, ((p.x - a[0]) * dx + (p.y - a[1]) * dy) / (dx * dx + dy * dy))) : 0;
          return Math.hypot(p.x - (a[0] + t * dx), p.y - (a[1] + t * dy));
        }

        // Pointer model ported from Excalidraw (packages/excalidraw App.tsx):
        // a pointerDownState captures the hit + origin but commits to NOTHING
        // until the pointer travels past DRAGGING_THRESHOLD, so a click never
        // becomes an accidental nudge and double-click stays a pure click.
        var DRAGGING_THRESHOLD = 10; // px, Excalidraw @excalidraw/common constants
        var DOUBLE_CLICK_MS = 350;
        var pds = null; // pointerDownState
        var lastClick = null; // { t, hit, pos } — only set for clicks (no drag)
        function sameHit(a, b) {
          return a && b && a.kind === b.kind && a.id === b.id && a.ci === b.ci && a.bi === b.bi;
        }

        function hitTest(evt, p) {
          var hit = evt.target.closest('path[data-connhit]');
          if (hit) return { kind: 'edge', ci: Number(hit.getAttribute('data-connhit')) };
          var g = evt.target.closest('g[data-comp]');
          if (g) return { kind: 'comp', id: g.getAttribute('data-comp') };
          var bg = evt.target.closest('g[data-boundary]');
          if (bg) {
            // Group frame is grabbable only near its dashed border / label;
            // the interior is free canvas (selection works inside groups).
            var onFrame = evt.target.tagName === 'text';
            if (!onFrame) {
              var fr = bg.querySelector('rect');
              var fx = +fr.getAttribute('x'), fy = +fr.getAttribute('y');
              var fw = +fr.getAttribute('width'), fh = +fr.getAttribute('height');
              onFrame = Math.min(Math.abs(p.x - fx), Math.abs(p.x - (fx + fw)),
                                 Math.abs(p.y - fy), Math.abs(p.y - (fy + fh))) < 14;
            }
            if (onFrame) return { kind: 'boundary', bi: Number(bg.getAttribute('data-boundary')) };
          }
          return { kind: 'canvas' };
        }

        // Lazily promote a pointerDownState into an active drag once the
        // threshold is crossed (Excalidraw's onPointerMove dragStarted gate).
        function beginDrag(p) {
          var h = pds.hit;
          if (h.kind === 'edge') {
            var conn = ir.connections[h.ci];
            var raw = conn.points;
            if (!raw || raw.length < 2) {
              // Band-engine edges carry via/sides, not an explicit polyline, so
              // derive the points from the rendered path. Keeps EVERY edge
              // draggable, not just the ELK / orthogonal-fallback ones.
              var el0 = svg.querySelector('path[data-conn="' + h.ci + '"]');
              var nums = (el0 && el0.getAttribute('d') || '').match(/-?\d+(?:\.\d+)?/g);
              raw = [];
              if (nums) for (var qi = 0; qi + 1 < nums.length; qi += 2) raw.push([+nums[qi], +nums[qi + 1]]);
            }
            var pts = normalize(raw.map(function (q) { return [q[0], q[1]]; }));
            if (pts.length < 2) return false;
            if (pts.length === 2) {
              var mx = (pts[0][0] + pts[1][0]) / 2, my = (pts[0][1] + pts[1][1]) / 2;
              pts = pts[0][1] === pts[1][1]
                ? [pts[0], [mx, pts[0][1]], [mx, pts[1][1]], pts[1]]
                : [pts[0], [pts[0][0], my], [pts[1][0], my], pts[1]];
            }
            var seg = 1, dist = Infinity;
            for (var k = 1; k < pts.length - 2; k += 1) {
              var d = distToSeg(pds.origin, pts[k], pts[k + 1]);
              if (d < dist) { dist = d; seg = k; }
            }
            var vertical = pts[seg][0] === pts[seg + 1][0];
            drag = { kind: 'edge', ci: h.ci, pts: pts, seg: seg, vertical: vertical,
                     s0: vertical ? pts[seg][0] : pts[seg][1], sx: pds.origin.x, sy: pds.origin.y };
          } else if (h.kind === 'comp' || h.kind === 'boundary') {
            var ids;
            if (h.kind === 'boundary') ids = (ir.boundaries[h.bi].wraps || []).filter(function (x) { return comps[x]; });
            else ids = selection.indexOf(h.id) !== -1 ? selection.slice() : [h.id];
            drag = { kind: 'comp', ids: ids, sx: pds.origin.x, sy: pds.origin.y, starts: {},
                     boundaries: ids.map(function (x) { return ownerOf[x]; })
                       .filter(function (v, i, a) { return v !== undefined && a.indexOf(v) === i; }) };
            ids.forEach(function (x) { drag.starts[x] = [comps[x].pos[0], comps[x].pos[1]]; });
          } else {
            var band = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            band.setAttribute('fill', 'rgba(59,130,246,0.08)');
            band.setAttribute('stroke', '#3b82f6');
            band.setAttribute('stroke-dasharray', '4,3');
            svg.appendChild(band);
            drag = { kind: 'marquee', x0: pds.origin.x, y0: pds.origin.y, el: band };
          }
          svg.style.cursor = 'grabbing';
          return true;
        }

        svg.addEventListener('pointerdown', function (evt) {
          if (!editing) return;
          var p = svgPoint(evt);
          pds = { origin: p, hit: hitTest(evt, p) };
          svg.setPointerCapture(evt.pointerId);
          evt.preventDefault();
        });

        svg.addEventListener('pointermove', function (evt) {
          if (!pds && !drag) return;
          var p = svgPoint(evt);
          if (pds && !drag) {
            if (Math.hypot(p.x - pds.origin.x, p.y - pds.origin.y) < DRAGGING_THRESHOLD) return;
            if (pds.hit.kind === 'canvas' || pds.hit.kind === 'boundary') setSelection([]);
            if (!beginDrag(p)) { pds = null; return; }
          }
          if (drag.kind === 'edge') {
            var delta = drag.vertical ? p.x - drag.sx : p.y - drag.sy;
            var v = Math.round((drag.s0 + delta) / SNAP) * SNAP;
            var pts = drag.pts;
            if (drag.vertical) { pts[drag.seg][0] = v; pts[drag.seg + 1][0] = v; }
            else { pts[drag.seg][1] = v; pts[drag.seg + 1][1] = v; }
            var conn = ir.connections[drag.ci];
            pts[0] = attach(rectOf(comps[conn.from]), pts[1]);
            pts[pts.length - 1] = attach(rectOf(comps[conn.to]), pts[pts.length - 2]);
            drawConn(drag.ci, pts.map(function (q) { return [q[0], q[1]]; }));
            return;
          }
          if (drag.kind === 'marquee') {
            drag.cur = p;
            var x = Math.min(drag.x0, p.x), y = Math.min(drag.y0, p.y);
            drag.el.setAttribute('x', x);
            drag.el.setAttribute('y', y);
            drag.el.setAttribute('width', Math.abs(p.x - drag.x0));
            drag.el.setAttribute('height', Math.abs(p.y - drag.y0));
            return;
          }
          var dx = Math.round((p.x - drag.sx) / SNAP) * SNAP;
          var dy = Math.round((p.y - drag.sy) / SNAP) * SNAP;
          drag.ids.forEach(function (id) {
            var c = comps[id];
            c.pos = [drag.starts[id][0] + dx, drag.starts[id][1] + dy];
            place(c);
          });
          (drag.boundaries || []).forEach(updateBoundary);
          redrawEdges(drag.ids);
        });

        svg.addEventListener('pointerup', function (evt) {
          if (drag && drag.kind === 'marquee') {
            var bx = +drag.el.getAttribute('x') || 0;
            var by = +drag.el.getAttribute('y') || 0;
            var bw = +drag.el.getAttribute('width') || 0;
            var bh = +drag.el.getAttribute('height') || 0;
            // Excalidraw directional select: drag-right = fully-enclosed,
            // drag-left = touch/intersect (issue #692).
            var enclose = drag.cur && drag.cur.x >= drag.x0;
            drag.el.remove();
            setSelection(ir.components.filter(function (c) {
              if (c.hidden) return false;
              if (enclose) {
                return c.pos[0] >= bx && c.pos[1] >= by &&
                       c.pos[0] + c.size[0] <= bx + bw && c.pos[1] + c.size[1] <= by + bh;
              }
              return c.pos[0] < bx + bw && bx < c.pos[0] + c.size[0] &&
                     c.pos[1] < by + bh && by < c.pos[1] + c.size[1];
            }).map(function (c) { return c.id; }));
          } else if (drag && drag.kind === 'comp') {
            paintOverlaps();
          } else if (pds && !drag) {
            // No drag — a click. Decide single vs double at pointerUP, so a
            // down-move-up (drag) can never be the second half of a dblclick
            // (Excalidraw's model: dblclick = two clicks, not a click+drag).
            var hit = pds.hit;
            var dbl = lastClick && Date.now() - lastClick.t < DOUBLE_CLICK_MS &&
              sameHit(lastClick.hit, hit) &&
              Math.hypot(pds.origin.x - lastClick.pos.x, pds.origin.y - lastClick.pos.y) < 12;
            if (dbl) {
              lastClick = null;
              handleDouble(hit);
            } else {
              lastClick = { t: Date.now(), hit: hit, pos: pds.origin };
              // Single click selects the component / clears on empty canvas.
              if (hit.kind === 'comp') setSelection([hit.id]);
              else if (hit.kind === 'canvas') setSelection([]);
            }
          }
          drag = null;
          pds = null;
          if (editing) svg.style.cursor = 'grab';
        });

        // ---- Double-click editing -----------------------------------------------
        var TCOLOR = { frontend: 't-frontend', backend: 't-backend', database: 't-database',
                       cloud: 't-cloud', security: 't-security', messagebus: 't-messagebus', external: 't-external' };
        var F = Number(ir.meta.font) > 0 ? Number(ir.meta.font) : 1;
        var ICONPX = Math.round(12 * (Number(ir.meta.icon) > 0 ? Number(ir.meta.icon) : 1));
        var NS = 'http://www.w3.org/2000/svg';

        function mdFill(textEl, text) {
          while (textEl.firstChild) textEl.removeChild(textEl.firstChild);
          var re = /([*][*]([^*]+)[*][*]|[*]([^*]+)[*]|[\u0060]([^\u0060]+)[\u0060])/g;
          var last = 0, m;
          var src = String(text);
          function plain(t) { textEl.appendChild(document.createTextNode(t)); }
          while ((m = re.exec(src)) !== null) {
            if (m.index > last) plain(src.slice(last, m.index));
            var ts = document.createElementNS(NS, 'tspan');
            if (m[2] !== undefined) { ts.setAttribute('font-weight', '700'); ts.textContent = m[2]; }
            else if (m[3] !== undefined) { ts.setAttribute('font-style', 'italic'); ts.textContent = m[3]; }
            else { ts.setAttribute('class', 't-frontend'); ts.textContent = m[4]; }
            textEl.appendChild(ts);
            last = m.index + m[1].length;
          }
          plain(src.slice(last));
        }

        function addText(g, x, y, cls, size, anchor, content, bold) {
          var t = document.createElementNS(NS, 'text');
          t.setAttribute('x', x);
          t.setAttribute('y', y);
          t.setAttribute('class', cls);
          t.setAttribute('font-size', (size * F).toFixed(1));
          if (anchor) t.setAttribute('text-anchor', anchor);
          if (bold) t.setAttribute('font-weight', '600');
          mdFill(t, content);
          g.appendChild(t);
          return t;
        }

        function rebuildComp(c) {
          var g = c._el;
          g.style.display = c.hidden ? 'none' : '';
          [].slice.call(g.querySelectorAll('text')).forEach(function (t) { t.remove(); });
          var bullets = c.bullets || [];
          var stripped = function (t) { return String(t).replace(/[*\u0060]/g, ''); };
          var newW = Math.max(c.size[0],
            Math.ceil(stripped(c.label).length * 6.6 * F + 36 + ICONPX),
            Math.ceil(stripped(c.sublabel || '').length * 5.2 * F + 30 + ICONPX),
            Math.max.apply(null, [0].concat(bullets.map(function (b) { return Math.ceil(stripped(b).length * 4.8 * F + 36); }))));
          var newH = bullets.length ? Math.round((50 + bullets.length * 14) * F + (c.tag ? 14 : 6)) : Math.round(60 * F);
          c.size = [newW, newH];
          [].slice.call(g.querySelectorAll('rect')).forEach(function (r) {
            r.setAttribute('width', newW);
            r.setAttribute('height', newH);
          });
          var x = c._origin[0], y = c._origin[1]; // texts live at origin coords; g transform moves them
          var accent = TCOLOR[c.type] || 't-muted';
          if (bullets.length) {
            addText(g, x + 17 + ICONPX, y + 19, 't-primary', 11.5, null, c.label, true);
            if (c.sublabel) addText(g, x + 17 + ICONPX, y + 33, accent, 8.5, null, c.sublabel);
            var by = y + Math.round(50 * F);
            bullets.forEach(function (b) {
              addText(g, x + 12, by, 't-muted', 8, null, '\u2022 ' + b);
              by += Math.round(14 * F);
            });
            if (c.tag) addText(g, x + newW / 2, y + newH - 7, accent, 7, 'middle', c.tag);
          } else {
            var hasSub = !!c.sublabel;
            addText(g, x + 30, hasSub ? y + newH / 2 - 2 : y + newH / 2 + 4, 't-primary', 11, null, c.label, true);
            if (hasSub) addText(g, x + 30, y + newH / 2 + 12, 't-muted', 9, null, c.sublabel);
            if (c.tag) addText(g, x + newW / 2, y + newH - 8, accent, 7, 'middle', c.tag);
          }
          var ub = ownerOf[c.id];
          if (ub !== undefined) updateBoundary(ub);
          redrawEdges([c.id]);
        }

        function applyConn(i) {
          var conn = ir.connections[i];
          var path = svg.querySelector('path[data-conn="' + i + '"]');
          if (path) path.style.display = conn.hidden ? 'none' : '';
          var hit = hitLayer && hitLayer.querySelector('path[data-connhit="' + i + '"]');
          if (hit) hit.style.display = conn.hidden ? 'none' : '';
          var lab = svg.querySelector('g[data-connlabel="' + i + '"]');
          if (lab) {
            lab.style.display = conn.hidden ? 'none' : '';
            var texts = lab.querySelectorAll('text');
            if (texts[0] && conn.label) mdFill(texts[0], conn.label);
            if (texts[1] && conn.perm) texts[1].textContent = '\uD83D\uDD12 ' + conn.perm;
          }
        }

        var dlg = null;
        function closeDialog() { if (dlg) { dlg.remove(); dlg = null; } }
        function openDialog(title, fields, onSave) {
          closeDialog();
          dlg = document.createElement('div');
          dlg.style.cssText = 'position:fixed;top:20%;left:50%;transform:translateX(-50%);z-index:300;'
            + 'background:var(--toolbar-menu-bg);border:1px solid var(--toolbar-border);border-radius:10px;'
            + 'padding:16px;min-width:340px;font-family:inherit;color:var(--text);box-shadow:0 8px 40px rgba(0,0,0,.35)';
          var h = document.createElement('div');
          h.textContent = title;
          h.style.cssText = 'font-weight:700;font-size:13px;margin-bottom:10px';
          dlg.appendChild(h);
          var inputs = {};
          fields.forEach(function (f) {
            var lab = document.createElement('label');
            lab.style.cssText = 'display:block;font-size:11px;color:var(--text-muted);margin:8px 0 2px';
            lab.textContent = f.label;
            dlg.appendChild(lab);
            var el;
            if (f.kind === 'textarea') {
              el = document.createElement('textarea');
              el.rows = Math.max(3, (f.value || '').split('\\n').length + 1);
            } else if (f.kind === 'check') {
              el = document.createElement('input');
              el.type = 'checkbox';
              el.checked = !!f.value;
            } else {
              el = document.createElement('input');
              el.type = 'text';
            }
            if (f.kind !== 'check') {
              el.value = f.value || '';
              el.style.cssText = 'width:100%;box-sizing:border-box;background:var(--panel);color:var(--text);'
                + 'border:1px solid var(--toolbar-border);border-radius:6px;padding:6px;font-family:inherit;font-size:12px';
            }
            inputs[f.id] = el;
            dlg.appendChild(el);
          });
          var hint = document.createElement('div');
          hint.textContent = 'Markdown: **bold** *italic* \u0060code\u0060 \u00b7 bullets: one per line';
          hint.style.cssText = 'font-size:10px;color:var(--text-faint);margin-top:8px';
          dlg.appendChild(hint);
          var row = document.createElement('div');
          row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;margin-top:12px';
          [['Cancel', closeDialog], ['Save', function () {
            var vals = {};
            Object.keys(inputs).forEach(function (k) {
              vals[k] = inputs[k].type === 'checkbox' ? inputs[k].checked : inputs[k].value;
            });
            onSave(vals);
            closeDialog();
          }]].forEach(function (b) {
            var btn2 = document.createElement('button');
            btn2.type = 'button';
            btn2.textContent = b[0];
            btn2.style.cssText = 'padding:6px 14px;border-radius:6px;border:1px solid var(--toolbar-border);'
              + 'background:var(--toolbar-bg);color:var(--toolbar-text);cursor:pointer;font-family:inherit;font-size:12px';
            btn2.addEventListener('click', b[1]);
            row.appendChild(btn2);
          });
          dlg.appendChild(row);
          document.body.appendChild(dlg);
        }

        function handleDouble(hit) {
          if (hit.kind === 'comp') {
            var c = comps[hit.id];
            openDialog('Edit ' + c.id, [
              { id: 'label', label: 'Title', value: c.label },
              { id: 'sublabel', label: 'Sublabel', value: c.sublabel || '' },
              { id: 'bullets', label: 'Feature bullets (one per line)', kind: 'textarea', value: (c.bullets || []).join('\\n') },
              { id: 'visible', label: 'Visible', kind: 'check', value: !c.hidden },
            ], function (v) {
              c.label = v.label;
              c.sublabel = v.sublabel || undefined;
              c.bullets = v.bullets.split('\\n').map(function (x) { return x.trim(); }).filter(Boolean);
              c.hidden = !v.visible || undefined;
              rebuildComp(c);
            });
            return;
          }
          if (hit.kind === 'edge') {
            var i = hit.ci;
            var conn = ir.connections[i];
            openDialog('Edit ' + conn.from + ' \u2192 ' + conn.to, [
              { id: 'label', label: 'Label', value: conn.label || '' },
              { id: 'perm', label: 'Permission', value: conn.perm || '' },
              { id: 'visible', label: 'Visible', kind: 'check', value: !conn.hidden },
            ], function (v) {
              conn.label = v.label || undefined;
              conn.perm = v.perm || undefined;
              conn.hidden = !v.visible || undefined;
              applyConn(i);
            });
            return;
          }
          if (hit.kind === 'boundary') {
            var bi = hit.bi;
            var bg = ir.boundaries[bi]._el;
            var b = ir.boundaries[bi];
            openDialog('Edit group', [
              { id: 'label', label: 'Group label', value: b.label },
              { id: 'visible', label: 'Visible (frame only)', kind: 'check', value: !b.hidden },
            ], function (v) {
              b.label = v.label;
              b.hidden = !v.visible || undefined;
              bg.querySelector('text').textContent = v.label;
              bg.style.display = b.hidden ? 'none' : '';
            });
          }
        }

        // ---- Save: serialize IR back to .arch DSL with pins ---------------------
        var ARROW = { emphasis: '==>', dashed: '-.->', security: '~~>' };
        function compLine(c, indent) {
          var s = indent + c.type + ' ' + c.id + ' "' + c.label + '"';
          if (c.sublabel) s += ' ("' + c.sublabel + '")';
          if (c.bullets && c.bullets.length) s += ' [' + c.bullets.join(' | ') + ']';
          if (c.tag && c.tag.indexOf('perm: ') === 0) s += ' {perm: ' + c.tag.slice(6) + '}';
          if (c.icon) s += ' {icon: ' + c.icon + '}';
          if (c.hidden) s += ' {hide}';
          s += ' @ ' + Math.round(c.pos[0]) + ',' + Math.round(c.pos[1]);
          return s;
        }
        function toArch() {
          var out = [];
          out.push(ir.meta.subtitle
            ? 'arch "' + ir.meta.title + '" "' + ir.meta.subtitle + '"'
            : 'arch "' + ir.meta.title + '"');
          ['aspect', 'spacing', 'edgeStyle', 'theme', 'font', 'stroke', 'icon', 'border'].forEach(function (k) {
            if (ir.meta[k] !== undefined) out.push('set ' + k + ' ' + ir.meta[k]);
          });
          out.push('');
          var grouped = {};
          (ir.boundaries || []).forEach(function (b) {
            out.push((b.kind === 'security-group' ? 'secgroup' : 'group') + ' "' + b.label + '" {');
            b.wraps.forEach(function (id) {
              if (!comps[id]) return;
              grouped[id] = true;
              out.push(compLine(comps[id], '  '));
            });
            out.push('}');
            out.push('');
          });
          ir.components.forEach(function (c) { if (!grouped[c.id]) out.push(compLine(c, '')); });
          out.push('');
          (ir.connections || []).forEach(function (conn) {
            var s = conn.from + ' ' + (ARROW[conn.variant] || '-->') + ' ' + conn.to;
            if (conn.label) s += ' : ' + conn.label;
            if (conn.perm) s += ' [perm: ' + conn.perm + ']';
            if (conn.hidden) s += ' {hide}';
            if (conn.points && conn.points.length >= 2) {
              s += ' @ ' + conn.points.map(function (q) {
                return Math.round(q[0]) + ',' + Math.round(q[1]);
              }).join(' ');
            }
            out.push(s);
          });
          if ((ir.cards || []).length) out.push('');
          (ir.cards || []).forEach(function (card) {
            out.push('card ' + (card.dot || 'emerald') + ' "' + card.title + '" [' + (card.items || []).join(' | ') + ']');
          });
          return out.join('\\n') + '\\n';
        }

        saveBtn.addEventListener('click', function () {
          var bad = paintOverlaps();
          if (bad.length) {
            alert('Cannot save: overlapping components (min 8px gap):\\n' +
              bad.map(function (p) { return '  ' + p[0] + ' <-> ' + p[1]; }).join('\\n'));
            return;
          }
          var text = toArch();
          var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
          var a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = (ir.meta.title || 'diagram').replace(/[^a-z0-9_-]+/gi, '-').toLowerCase() + '.arch';
          document.body.appendChild(a);
          a.click();
          a.remove();
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).catch(function () {});
          }
        });
      })();
      </script>`;
}
