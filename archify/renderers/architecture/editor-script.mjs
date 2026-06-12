// In-browser edit mode for architecture diagrams.
//
// The generated HTML embeds the post-layout IR and a small editor:
// - dragging a component moves it (8px snap), its boundary box resizes to
//   keep wrapping it, and every attached edge re-routes orthogonally;
// - dragging a boundary's dashed frame (or its label) moves the WHOLE group;
// - "Save .arch" downloads DSL source with every position pinned (`@ x,y`),
//   so re-rendering reproduces the edited layout exactly (byte-deterministic).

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

        var toolbar = document.querySelector('.toolbar');
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = 'Edit';
        btn.title = 'Drag components or group frames, then Save .arch';
        toolbar.insertBefore(btn, toolbar.firstChild);
        var saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.textContent = 'Save .arch';
        saveBtn.style.display = 'none';
        toolbar.insertBefore(saveBtn, btn);

        btn.addEventListener('click', function () {
          editing = !editing;
          btn.textContent = editing ? 'Done' : 'Edit';
          saveBtn.style.display = editing ? '' : 'none';
          svg.style.cursor = editing ? 'grab' : '';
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

        // Orthogonal re-route between two rects: pick the facing sides, go
        // through the midpoint of the gap so arrows stay axis-aligned.
        function route(a, b) {
          var dx = b.cx - a.cx, dy = b.cy - a.cy;
          var gapX = Math.abs(dx) - (a.w + b.w) / 2;
          var gapY = Math.abs(dy) - (a.h + b.h) / 2;
          if (gapX >= gapY) {
            var sx = dx >= 0 ? a.x + a.w : a.x;
            var ex = dx >= 0 ? b.x : b.x + b.w;
            var mx = (sx + ex) / 2;
            if (Math.abs(dy) < 6) return [[sx, a.cy], [ex, a.cy]];
            return [[sx, a.cy], [mx, a.cy], [mx, b.cy], [ex, b.cy]];
          }
          var sy = dy >= 0 ? a.y + a.h : a.y;
          var ey = dy >= 0 ? b.y : b.y + b.h;
          var my = (sy + ey) / 2;
          if (Math.abs(dx) < 6) return [[a.cx, sy], [a.cx, ey]];
          return [[a.cx, sy], [a.cx, my], [b.cx, my], [b.cx, ey]];
        }

        function redrawEdges(ids) {
          ir.connections.forEach(function (conn, i) {
            if (ids.indexOf(conn.from) === -1 && ids.indexOf(conn.to) === -1) return;
            var el = svg.querySelector('path[data-conn="' + i + '"]');
            if (!el) return;
            var pts = route(rectOf(comps[conn.from]), rectOf(comps[conn.to]));
            el.setAttribute('d', pts.map(function (p, j) {
              return (j ? 'L ' : 'M ') + p[0] + ' ' + p[1];
            }).join(' '));
            conn.points = pts;
            conn.via = undefined;
            var lab = svg.querySelector('g[data-connlabel="' + i + '"]');
            if (lab) {
              // Longest segment midpoint, label floats just above it.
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
          });
        }

        svg.addEventListener('pointerdown', function (evt) {
          if (!editing) return;
          var p = svgPoint(evt);
          var g = evt.target.closest('g[data-comp]');
          if (g) {
            var id = g.getAttribute('data-comp');
            drag = { ids: [id], sx: p.x, sy: p.y,
                     starts: { }, boundary: ownerOf[id] };
            drag.starts[id] = [comps[id].pos[0], comps[id].pos[1]];
          } else {
            var bg = evt.target.closest('g[data-boundary]');
            if (!bg) return;
            var bi = Number(bg.getAttribute('data-boundary'));
            var ids = (ir.boundaries[bi].wraps || []).filter(function (x) { return comps[x]; });
            drag = { ids: ids, sx: p.x, sy: p.y, starts: {}, boundary: bi };
            ids.forEach(function (x) { drag.starts[x] = [comps[x].pos[0], comps[x].pos[1]]; });
          }
          svg.setPointerCapture(evt.pointerId);
          svg.style.cursor = 'grabbing';
          evt.preventDefault();
        });

        svg.addEventListener('pointermove', function (evt) {
          if (!drag) return;
          var p = svgPoint(evt);
          var dx = Math.round((p.x - drag.sx) / SNAP) * SNAP;
          var dy = Math.round((p.y - drag.sy) / SNAP) * SNAP;
          drag.ids.forEach(function (id) {
            var c = comps[id];
            c.pos = [drag.starts[id][0] + dx, drag.starts[id][1] + dy];
            place(c);
          });
          if (drag.boundary !== undefined) updateBoundary(drag.boundary);
          redrawEdges(drag.ids);
        });
        // Live overlap guard: the renderer hard-rejects boxes closer than 8px,
        // so flag them red while dragging and refuse to save while any remain.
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
            else box.removeAttribute('stroke');
          });
          return bad;
        }

        svg.addEventListener('pointerup', function () {
          if (drag) paintOverlaps();
          drag = null;
          if (editing) svg.style.cursor = 'grab';
        });

        // ---- Save: serialize IR back to .arch DSL with position pins -----------
        var ARROW = { emphasis: '==>', dashed: '-.->', security: '~~>' };
        function compLine(c, indent) {
          var s = indent + c.type + ' ' + c.id + ' "' + c.label + '"';
          if (c.sublabel) s += ' ("' + c.sublabel + '")';
          if (c.bullets && c.bullets.length) s += ' [' + c.bullets.join(' | ') + ']';
          if (c.tag && c.tag.indexOf('perm: ') === 0) s += ' {perm: ' + c.tag.slice(6) + '}';
          s += ' @ ' + Math.round(c.pos[0]) + ',' + Math.round(c.pos[1]);
          return s;
        }
        function toArch() {
          var out = [];
          out.push(ir.meta.subtitle
            ? 'arch "' + ir.meta.title + '" "' + ir.meta.subtitle + '"'
            : 'arch "' + ir.meta.title + '"');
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
