/* Browser glue for the live .seq editor. Loaded as RAW TEXT and interpolated
 * into the page by seq-editor.mjs (so regex backslashes survive — never write
 * this code literally inside a template literal). In scope when it runs:
 *   parse, layoutSequence, renderSvg  (from the prepended seq-core)
 *   initial                            (the .seq source string)
 */
var container = document.querySelector('.container');
var diagram = document.querySelector('.diagram-container');
if (container && diagram) {
  var st = document.createElement('style');
  st.textContent = '.seq-split{display:flex;align-items:stretch;min-height:74vh;border:1px solid var(--toolbar-border);border-radius:12px;overflow:hidden}'
    + '.seq-edit-pane{display:flex;flex-direction:column;width:40%;min-width:300px;background:var(--toolbar-menu-bg)}'
    + '.seq-src{flex:1;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;line-height:1.55;border:0;padding:14px;resize:none;outline:none;background:transparent;color:var(--text);tab-size:2}'
    + '.seq-status{font:11px/1.4 ui-monospace,Menlo,monospace;padding:7px 12px;border-top:1px solid var(--toolbar-border);color:var(--text-muted)}'
    + '.seq-status.warn{color:#d29922}.seq-status.err{color:#f85149}'
    + '.seq-split .diagram-container{flex:1;overflow:auto;border:0;border-radius:0;border-left:1px solid var(--toolbar-border)}';
  document.head.appendChild(st);

  var wrap = document.createElement('div'); wrap.className = 'seq-split';
  var pane = document.createElement('div'); pane.className = 'seq-edit-pane';
  var ta = document.createElement('textarea');
  ta.className = 'seq-src'; ta.spellcheck = false; ta.setAttribute('aria-label', 'sequence diagram source'); ta.value = initial;
  var status = document.createElement('div'); status.className = 'seq-status';
  pane.appendChild(ta); pane.appendChild(status);
  container.insertBefore(wrap, diagram);
  wrap.appendChild(pane); wrap.appendChild(diagram);

  var PDECL = /^(participant|rparticipant|actor|database|boundary|control|entity)\s+(.+)$/i;
  function declId(line) {
    var m = line.trim().match(PDECL);
    if (!m) return null;
    var rest = m[2].trim();
    var as = rest.match(/^(.+?)\s+as\s+/i);
    var id = (as ? as[1] : rest).trim();
    return id.replace(/^"(.*)"$/, '$1');
  }
  // Move a participant declaration to occupy slot toIndex among the participant
  // declarations (each decl keeps its text slot; we reorder which id sits where).
  function reorderSource(src, fromId, toIndex) {
    var lines = src.split('\n');
    var slots = [];
    for (var i = 0; i < lines.length; i += 1) { var id = declId(lines[i]); if (id) slots.push({ i: i, id: id, line: lines[i] }); }
    var order = slots.map(function (s) { return s.id; });
    var from = order.indexOf(fromId);
    if (from < 0) return src;
    toIndex = Math.max(0, Math.min(order.length - 1, toIndex));
    order.splice(toIndex, 0, order.splice(from, 1)[0]);
    var byId = {}; slots.forEach(function (s) { byId[s.id] = s.line; });
    order.forEach(function (id, k) { lines[slots[k].i] = byId[id]; });
    return lines.join('\n');
  }

  // ----- full element drag (sequencediagram.org entryMover model) -----------
  // Every drag is a SOURCE EDIT + re-parse: participants reorder by X, message/
  // note/divider entries reorder by Y, and a message end dropped on a column
  // re-anchors that endpoint. No free-floating geometry.
  var ARROW_RE = /^(.+?)\s*(<{1,2}-{1,2}x?|-{1,2}>{1,2}x?|-{1,2}>?x|-{2})\s*([+\-]?)\s*([^:]*?)\s*(?::\s*(.*))?$/;
  function splitMsg(line) {
    var m = line.match(ARROW_RE);
    if (!m || !/[<>]|--/.test(m[2])) return null;
    return { indent: (line.match(/^\s*/) || [''])[0], from: m[1].trim(), arrow: m[2], act: m[3] || '', to: (m[4] || '').trim(), label: m[5] || '' };
  }
  function buildMsg(p) { return p.indent + p.from + ' ' + p.arrow + p.act + ' ' + p.to + (p.label ? ' : ' + p.label : ''); }
  function parts() {
    return [].slice.call(diagram.querySelectorAll('g[data-participant]')).map(function (g) {
      var r = g.getBoundingClientRect();
      return { id: g.getAttribute('data-participant'), cx: r.left + r.width / 2, left: r.left, right: r.right };
    });
  }
  function participantAtX(x) {
    var ps = parts(); if (!ps.length) return null;
    for (var i = 0; i < ps.length; i += 1) if (x >= ps[i].left - 18 && x <= ps[i].right + 18) return ps[i].id;
    var best = null, bd = 1e9;
    ps.forEach(function (p) { var d = Math.abs(p.cx - x); if (d < bd) { bd = d; best = p.id; } });
    return best;
  }
  // move source line `from` to sit just before source line `before`
  function moveLine(lines, from, before) {
    var line = lines[from];
    lines.splice(from, 1);
    var tgt = before > from ? before - 1 : before;
    if (tgt < 0) tgt = 0; if (tgt > lines.length) tgt = lines.length;
    lines.splice(tgt, 0, line);
  }
  function reorderEvent(draggedLine, dropY) {
    var els = [].slice.call(diagram.querySelectorAll('g[data-evt]')).map(function (g) {
      var r = g.getBoundingClientRect();
      return { line: +g.getAttribute('data-evt'), y: r.top + r.height / 2 };
    }).filter(function (e) { return !isNaN(e.line); }).sort(function (a, b) { return a.y - b.y; });
    var lines = ta.value.split('\n');
    var before = lines.length;
    for (var i = 0; i < els.length; i += 1) { if (els[i].line === draggedLine) continue; if (els[i].y > dropY) { before = els[i].line; break; } }
    moveLine(lines, draggedLine, before);
    ta.value = lines.join('\n');
    paint();
  }
  function reanchor(draggedLine, end, dropX) {
    var pid = participantAtX(dropX); if (!pid) return false;
    var lines = ta.value.split('\n');
    var p = splitMsg(lines[draggedLine]); if (!p) return false;
    if (p.arrow[0] === '<') return false; // backward arrow: re-anchor ambiguous, fall back to reorder
    if (end === 'from') p.from = pid; else p.to = pid;
    lines[draggedLine] = buildMsg(p);
    ta.value = lines.join('\n');
    paint();
    return true;
  }
  var DRAG_MIN = 6;
  var NS = 'http://www.w3.org/2000/svg';
  function svgEl() { return diagram.querySelector('svg'); }
  function toUser(sx, sy) {
    var s = svgEl(); if (!s) return { x: sx, y: sy };
    var p = s.createSVGPoint(); p.x = sx; p.y = sy;
    var m = s.getScreenCTM();
    return m ? p.matrixTransform(m.inverse()) : { x: sx, y: sy };
  }
  function vbox() { var s = svgEl(); return s ? s.viewBox.baseVal : { x: 0, y: 0, width: 1000, height: 1000 }; }
  function scaleX() { var m = svgEl().getScreenCTM(); return m ? m.a : 1; }
  function scaleY() { var m = svgEl().getScreenCTM(); return m ? m.d : 1; }
  var dropInd = null;
  function clearInd() { if (dropInd && dropInd.parentNode) dropInd.parentNode.removeChild(dropInd); dropInd = null; }
  function indLine(x1, y1, x2, y2) {
    var s = svgEl(); if (!s) return; clearInd();
    var ln = document.createElementNS(NS, 'line');
    ln.setAttribute('x1', x1); ln.setAttribute('y1', y1); ln.setAttribute('x2', x2); ln.setAttribute('y2', y2);
    ln.setAttribute('stroke', '#3b82f6'); ln.setAttribute('stroke-width', '2.5');
    ln.setAttribute('stroke-dasharray', '7,4'); ln.setAttribute('pointer-events', 'none');
    s.appendChild(ln); dropInd = ln;
  }
  function hInsert(screenY) { var vb = vbox(); indLine(vb.x + 8, toUser(0, screenY).y, vb.x + vb.width - 8, toUser(0, screenY).y); }
  function vInsert(screenX) { var vb = vbox(); indLine(toUser(screenX, 0).x, vb.y + 8, toUser(screenX, 0).x, vb.y + vb.height - 8); }
  function ghost(g, dxu, dyu) { g.setAttribute('transform', 'translate(' + dxu + ',' + dyu + ')'); g.style.opacity = '0.45'; }
  function unghost(g) { g.removeAttribute('transform'); g.style.opacity = ''; }

  function wireDrag() {
    // participants — drag horizontally to reorder (ghost + vertical drop line)
    [].slice.call(diagram.querySelectorAll('g[data-participant]')).forEach(function (g) {
      g.style.cursor = 'grab';
      g.addEventListener('pointerdown', function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        var id = g.getAttribute('data-participant');
        var downX = ev.clientX, downY = ev.clientY, dragging = false;
        if (g.setPointerCapture) g.setPointerCapture(ev.pointerId);
        g.style.cursor = 'grabbing';
        function move(e2) {
          var dx = e2.clientX - downX;
          if (!dragging && Math.abs(dx) < DRAG_MIN && Math.abs(e2.clientY - downY) < DRAG_MIN) return;
          dragging = true;
          ghost(g, dx / scaleX(), 0);
          var ps = parts().filter(function (p) { return p.id !== id; }).sort(function (a, b) { return a.cx - b.cx; });
          var left = null, right = null;
          for (var i = 0; i < ps.length; i += 1) { if (ps[i].cx < e2.clientX) left = ps[i]; else { right = ps[i]; break; } }
          var sx = left && right ? (left.cx + right.cx) / 2 : (right ? right.cx - 44 : (left ? left.cx + 44 : e2.clientX));
          vInsert(sx);
        }
        function up(e2) {
          g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', up);
          clearInd(); unghost(g); g.style.cursor = 'grab';
          if (!dragging) return;
          var centers = parts().map(function (p) { return p.cx; });
          var toIndex = 0;
          centers.forEach(function (cx) { if (cx < e2.clientX) toIndex += 1; });
          if (toIndex > 0) toIndex -= 1;
          ta.value = reorderSource(ta.value, id, toIndex);
          paint();
        }
        g.addEventListener('pointermove', move);
        g.addEventListener('pointerup', up);
      });
    });
    // messages / notes / dividers — drag vertically to reorder (ghost + horizontal
    // drop line); a message end dragged onto a column re-anchors (vertical line on
    // the target participant).
    [].slice.call(diagram.querySelectorAll('g[data-evt]')).forEach(function (g) {
      var line = +g.getAttribute('data-evt'); if (isNaN(line)) return;
      var kind = g.getAttribute('data-kind');
      g.addEventListener('pointerdown', function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        var bb = g.getBoundingClientRect();
        var downX = ev.clientX, downY = ev.clientY, dragging = false;
        var leftEnd = kind === 'message' && downX < bb.left + bb.width / 3;
        var rightEnd = kind === 'message' && downX > bb.right - bb.width / 3;
        if (g.setPointerCapture) g.setPointerCapture(ev.pointerId);
        function move(e2) {
          var dx = e2.clientX - downX, dy = e2.clientY - downY;
          if (!dragging && Math.abs(dx) < DRAG_MIN && Math.abs(dy) < DRAG_MIN) return;
          dragging = true;
          var reanchoring = (leftEnd || rightEnd) && Math.abs(dx) > Math.abs(dy);
          if (reanchoring) {
            ghost(g, dx / scaleX(), 0);
            var pid = participantAtX(e2.clientX), tp = null;
            parts().forEach(function (p) { if (p.id === pid) tp = p; });
            if (tp) vInsert((tp.left + tp.right) / 2);
          } else {
            ghost(g, 0, dy / scaleY());
            var els = [].slice.call(diagram.querySelectorAll('g[data-evt]')).map(function (x) {
              var r = x.getBoundingClientRect(); return { l: +x.getAttribute('data-evt'), y: r.top + r.height / 2 };
            }).filter(function (e) { return !isNaN(e.l) && e.l !== line; }).sort(function (a, b) { return a.y - b.y; });
            var above = null, below = null;
            for (var i = 0; i < els.length; i += 1) { if (els[i].y < e2.clientY) above = els[i]; else { below = els[i]; break; } }
            var sy = above && below ? (above.y + below.y) / 2 : (below ? below.y - 16 : (above ? above.y + 16 : e2.clientY));
            hInsert(sy);
          }
        }
        function up(e2) {
          g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', up);
          clearInd(); unghost(g);
          if (!dragging) return;
          var dx = e2.clientX - downX, dy = e2.clientY - downY;
          if ((leftEnd || rightEnd) && Math.abs(dx) > Math.abs(dy)) {
            if (reanchor(line, leftEnd ? 'from' : 'to', e2.clientX)) return;
          }
          reorderEvent(line, e2.clientY);
        }
        g.addEventListener('pointermove', move);
        g.addEventListener('pointerup', up);
      });
    });
  }

  function paint() {
    try {
      var ir = parse(ta.value);
      var scene = layoutSequence(ir);
      diagram.innerHTML = renderSvg(scene);
      wireDrag();
      var unk = ir.events.filter(function (e) { return e.kind === 'unknown'; });
      var nMsg = ir.events.filter(function (e) { return e.kind === 'message'; }).length;
      if (unk.length) {
        status.className = 'seq-status warn';
        status.textContent = unk.length + ' unparsed line(s): ' + unk.slice(0, 3).map(function (u) { return u.text; }).join('  ·  ');
      } else {
        status.className = 'seq-status';
        status.textContent = ir.participants.length + ' participants · ' + nMsg + ' messages · drag any element to reorder / re-anchor · live';
      }
    } catch (err) {
      status.className = 'seq-status err';
      status.textContent = 'Error: ' + (err && err.message ? err.message : err);
    }
  }
  var timer = null;
  ta.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(paint, 140); });
  window.__seqPaint = paint;
  paint();
}
