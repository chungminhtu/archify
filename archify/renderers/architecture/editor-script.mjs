// In-browser edit mode for architecture diagrams.
//
// The generated HTML embeds the post-layout IR and a small editor script:
// an "Edit" toolbar button enables dragging components (8px snap); connected
// edges re-route live with simple orthogonal paths; "Save .arch" downloads
// the diagram as DSL source with every component position pinned (`@ x,y`),
// so re-rendering that file reproduces the edited layout exactly.

export function editorBlock(arch) {
  const ir = JSON.stringify(arch).replace(/</g, '\\u003c');
  return `
      <script type="application/json" id="archify-ir">${ir}</script>
      <script>
      (function () {
        var ir = JSON.parse(document.getElementById('archify-ir').textContent);
        var svg = document.querySelector('.diagram-container svg');
        if (!svg) return;
        var comps = {};
        ir.components.forEach(function (c) {
          comps[c.id] = c;
          c._el = svg.querySelector('g[data-comp="' + c.id + '"]');
        });
        var editing = false;
        var drag = null;

        // Toolbar button
        var toolbar = document.querySelector('.toolbar');
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = 'Edit';
        btn.title = 'Drag components, then Save .arch';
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

        // Simple orthogonal re-route between two rects (drag preview quality;
        // a re-render runs the full ELK routing again).
        function route(a, b) {
          var pts;
          if (Math.abs(a.cy - b.cy) < 12) {
            var y = (a.cy + b.cy) / 2;
            pts = a.cx < b.cx ? [[a.x + a.w, y], [b.x, y]] : [[a.x, y], [b.x + b.w, y]];
          } else if (Math.abs(a.cx - b.cx) < 12) {
            var x = (a.cx + b.cx) / 2;
            pts = a.cy < b.cy ? [[x, a.y + a.h], [x, b.y]] : [[x, a.y], [x, b.y + b.h]];
          } else if (Math.abs(a.cx - b.cx) > (a.w + b.w) / 2 + 20) {
            var sx = a.cx < b.cx ? a.x + a.w : a.x;
            var ex = a.cx < b.cx ? b.x : b.x + b.w;
            var mx = (sx + ex) / 2;
            pts = [[sx, a.cy], [mx, a.cy], [mx, b.cy], [ex, b.cy]];
          } else {
            var sy = a.cy < b.cy ? a.y + a.h : a.y;
            var ey = a.cy < b.cy ? b.y : b.y + b.h;
            var my = (sy + ey) / 2;
            pts = [[a.cx, sy], [a.cx, my], [b.cx, my], [b.cx, ey]];
          }
          return pts;
        }

        function redrawEdges(id) {
          ir.connections.forEach(function (conn, i) {
            if (conn.from !== id && conn.to !== id) return;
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
              var mid = pts[Math.floor((pts.length - 1) / 2)];
              var mid2 = pts[Math.floor((pts.length - 1) / 2) + (pts.length > 2 ? 1 : 0)] || mid;
              var lx = (mid[0] + mid2[0]) / 2;
              var ly = (mid[1] + mid2[1]) / 2 - 6;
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
          var g = evt.target.closest('g[data-comp]');
          if (!g) return;
          var id = g.getAttribute('data-comp');
          var p = svgPoint(evt);
          drag = { id: id, sx: p.x, sy: p.y, ox: comps[id].pos[0], oy: comps[id].pos[1] };
          svg.setPointerCapture(evt.pointerId);
          evt.preventDefault();
        });
        // Each component's render-time origin: transforms are deltas from it.
        var origins = {};
        ir.components.forEach(function (c) { origins[c.id] = [c.pos[0], c.pos[1]]; });

        svg.addEventListener('pointermove', function (evt) {
          if (!drag) return;
          var p = svgPoint(evt);
          var c = comps[drag.id];
          var nx = Math.round((drag.ox + p.x - drag.sx) / 8) * 8;
          var ny = Math.round((drag.oy + p.y - drag.sy) / 8) * 8;
          c.pos = [nx, ny];
          var o = origins[c.id];
          c._el.setAttribute('transform', 'translate(' + (nx - o[0]) + ',' + (ny - o[1]) + ')');
          redrawEdges(c.id);
        });
        svg.addEventListener('pointerup', function () { drag = null; });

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
