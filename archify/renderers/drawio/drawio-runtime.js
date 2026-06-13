/* Diagram Canvas — a draw.io-style freeform diagram editor (Phase 1 MVP).
 * Self-contained browser JS: a shape palette, a free SVG canvas, move/resize,
 * orthogonal connectors, inline label editing, marquee multi-select, delete,
 * undo/redo, and JSON save/load. Loaded as raw text and injected by drawio.mjs
 * (so $ and regex backslashes survive). Builds its own UI inside .diagram-container.
 */
(function () {
  var container = document.querySelector('.container');
  var host = document.querySelector('.diagram-container');
  if (!container || !host) return;
  var NS = 'http://www.w3.org/2000/svg';
  var W = 1600, H = 1000, GRID = 10;

  // ---- model -----------------------------------------------------------------
  var SHAPES = [
    { type: 'rect', name: 'Rectangle', glyph: '▭' },
    { type: 'rounded', name: 'Rounded', glyph: '▢' },
    { type: 'ellipse', name: 'Ellipse', glyph: '⬭' },
    { type: 'diamond', name: 'Diamond', glyph: '◇' },
    { type: 'cylinder', name: 'Database', glyph: '⛁' },
    { type: 'hexagon', name: 'Hexagon', glyph: '⬡' },
    { type: 'parallelogram', name: 'Parallelo.', glyph: '▱' },
    { type: 'cloud', name: 'Cloud', glyph: '☁' },
    { type: 'note', name: 'Note', glyph: '🗎' },
    { type: 'actor', name: 'Actor', glyph: '☺' },
    { type: 'text', name: 'Text', glyph: 'T' },
  ];
  var DEF = { rect: [120, 60], rounded: [120, 60], ellipse: [120, 70], diamond: [110, 80], cylinder: [90, 80], hexagon: [120, 70], parallelogram: [130, 60], cloud: [130, 80], note: [110, 80], actor: [40, 70], text: [80, 24] };
  var model = { shapes: [], edges: [], seq: 1 };
  var sel = [];            // selected shape ids
  var hist = [];           // undo stack (JSON)
  var future = [];         // redo stack
  var addCascade = 0;

  function uid(p) { return p + (model.seq++); }
  function snapshot() { return JSON.stringify(model); }
  function commit() { hist.push(snapshot()); if (hist.length > 100) hist.shift(); future = []; render(); }
  // hist always holds the full timeline with the CURRENT state on top; undo moves
  // the top to `future` and restores the new top (the previous state).
  function undo() { if (hist.length < 2) return; future.push(hist.pop()); model = JSON.parse(hist[hist.length - 1]); sel = sel.filter(byId); render(); }
  function redo() { if (!future.length) return; var s = future.pop(); hist.push(s); model = JSON.parse(s); sel = sel.filter(byId); render(); }
  function byId(id) { return model.shapes.some(function (s) { return s.id === id; }); }
  function shape(id) { for (var i = 0; i < model.shapes.length; i++) if (model.shapes[i].id === id) return model.shapes[i]; return null; }
  function snap(v) { return Math.round(v / GRID) * GRID; }

  // ---- UI scaffold -----------------------------------------------------------
  var st = document.createElement('style');
  st.textContent = '.dw-wrap{display:flex;align-items:stretch;min-height:80vh;border:1px solid var(--toolbar-border);border-radius:12px;overflow:hidden}'
    + '.dw-pal{width:128px;flex:0 0 128px;display:flex;flex-direction:column;gap:4px;padding:10px;background:var(--toolbar-menu-bg);border-right:1px solid var(--toolbar-border);overflow:auto}'
    + '.dw-pal h4{margin:2px 0 6px;font:600 11px ui-monospace,Menlo,monospace;color:var(--text-muted)}'
    + '.dw-pal button{display:flex;align-items:center;gap:8px;font:12px ui-monospace,Menlo,monospace;cursor:grab;background:var(--toolbar-bg);color:var(--toolbar-text);border:1px solid var(--toolbar-border);border-radius:7px;padding:7px 9px;text-align:left}'
    + '.dw-pal button:hover{background:var(--toolbar-hover)}'
    + '.dw-pal .g{font-size:15px;width:16px;text-align:center}'
    + '.dw-wrap .diagram-container{flex:1;overflow:auto;border:0;border-radius:0;position:relative}'
    + '.dw-status{font:11px/1.4 ui-monospace,Menlo,monospace;padding:6px 12px;border-top:1px solid var(--toolbar-border);color:var(--text-muted)}'
    + '.dw-lbl{position:absolute;z-index:50;border:1px solid #3b82f6;border-radius:4px;padding:1px 4px;font:13px ui-monospace,Menlo,monospace;background:var(--panel,#fff);color:var(--text,#111);outline:none}'
    + '.dw-shape{fill:var(--panel,#fff);stroke:var(--text-muted,#64748b);stroke-width:1.6}'
    + '.dw-shape.sel{stroke:#3b82f6;stroke-width:2}'
    + '.dw-lbltext{fill:var(--text,#0f172a);font:13px ui-monospace,Menlo,monospace}'
    + '.dw-edge{fill:none;stroke:var(--text-muted,#64748b);stroke-width:1.6}'
    + '.dw-handle{fill:#fff;stroke:#3b82f6;stroke-width:1.4}'
    + '.dw-port{fill:#3b82f6;opacity:.85}'
    + '.dw-marquee{fill:rgba(59,130,246,.08);stroke:#3b82f6;stroke-dasharray:4,3}'
    + '.dw-guide{stroke:#ec4899;stroke-width:1;stroke-dasharray:3,3}'
    + '.dw-grp{fill:none;stroke:#a855f7;stroke-width:1;stroke-dasharray:5,4;opacity:.7}'
    + '.dw-style{width:150px;flex:0 0 150px;padding:10px;background:var(--toolbar-menu-bg);border-left:1px solid var(--toolbar-border);font:11px ui-monospace,Menlo,monospace;color:var(--text-muted);overflow:auto}'
    + '.dw-style h4{margin:2px 0 8px;font-weight:600}'
    + '.dw-style label{display:flex;align-items:center;justify-content:space-between;gap:6px;margin:6px 0}'
    + '.dw-style input[type=color]{width:38px;height:22px;padding:0;border:1px solid var(--toolbar-border);border-radius:4px;background:none}'
    + '.dw-style input[type=range]{width:80px}'
    + '.dw-style .row{display:flex;gap:5px;margin-top:8px}'
    + '.dw-style .row button{flex:1;font:11px ui-monospace,Menlo,monospace;cursor:pointer;background:var(--toolbar-bg);color:var(--toolbar-text);border:1px solid var(--toolbar-border);border-radius:6px;padding:5px 4px}'
    + '.dw-style.dim{opacity:.45}';
  document.head.appendChild(st);

  var wrap = document.createElement('div'); wrap.className = 'dw-wrap';
  var pal = document.createElement('div'); pal.className = 'dw-pal';
  var h4 = document.createElement('h4'); h4.textContent = 'Shapes'; pal.appendChild(h4);
  SHAPES.forEach(function (sp) {
    var b = document.createElement('button'); b.type = 'button';
    b.innerHTML = '<span class="g">' + sp.glyph + '</span>' + sp.name;
    b.addEventListener('click', function () { addShape(sp.type); });
    pal.appendChild(b);
  });
  container.insertBefore(wrap, host);
  wrap.appendChild(pal); wrap.appendChild(host);

  // ---- style panel (right) ---------------------------------------------------
  var stylePanel = document.createElement('div'); stylePanel.className = 'dw-style';
  stylePanel.innerHTML = '<h4>Style</h4>'
    + '<label>Fill <input type="color" id="dw-fill" value="#ffffff"></label>'
    + '<label>Line <input type="color" id="dw-stroke" value="#64748b"></label>'
    + '<label>Text <input type="color" id="dw-font" value="#0f172a"></label>'
    + '<label>Width <input type="range" id="dw-width" min="1" max="6" step="0.5" value="1.6"></label>'
    + '<label>Dashed <input type="checkbox" id="dw-dashed"></label>'
    + '<div class="row"><button type="button" id="dw-front">Front</button><button type="button" id="dw-back">Back</button></div>'
    + '<div class="row"><button type="button" id="dw-group">Group</button><button type="button" id="dw-ungroup">Ungroup</button></div>';
  wrap.appendChild(stylePanel);
  var status = document.createElement('div'); status.className = 'dw-status';
  wrap.parentNode.insertBefore(status, wrap.nextSibling);
  var $ = function (id) { return stylePanel.querySelector('#' + id); };

  function applyStyle(prop, val) {
    if (!sel.length) return;
    sel.forEach(function (id) { var s = shape(id); if (!s) return; if (val === null || val === false || val === '') delete s[prop]; else s[prop] = val; });
    commit();
  }
  $('dw-fill').addEventListener('input', function () { applyStyle('fill', this.value); });
  $('dw-stroke').addEventListener('input', function () { applyStyle('stroke', this.value); });
  $('dw-font').addEventListener('input', function () { applyStyle('fontColor', this.value); });
  $('dw-width').addEventListener('input', function () { applyStyle('lineWidth', Number(this.value)); });
  $('dw-dashed').addEventListener('change', function () { applyStyle('dashed', this.checked ? true : false); });
  function zorder(toFront) {
    if (!sel.length) return;
    var picked = model.shapes.filter(function (s) { return sel.indexOf(s.id) !== -1; });
    var rest = model.shapes.filter(function (s) { return sel.indexOf(s.id) === -1; });
    model.shapes = toFront ? rest.concat(picked) : picked.concat(rest);
    commit();
  }
  $('dw-front').addEventListener('click', function () { zorder(true); });
  $('dw-back').addEventListener('click', function () { zorder(false); });
  $('dw-group').addEventListener('click', function () {
    if (sel.length < 2) return;
    var g = uid('g'); sel.forEach(function (id) { var s = shape(id); if (s) s.groupId = g; }); commit();
  });
  $('dw-ungroup').addEventListener('click', function () {
    sel.forEach(function (id) { var s = shape(id); if (s) delete s.groupId; }); commit();
  });
  function refreshPanel() {
    var on = sel.length > 0;
    stylePanel.classList.toggle('dim', !on);
    if (!on) return;
    var s = shape(sel[0]); if (!s) return;
    $('dw-fill').value = s.fill || '#ffffff';
    $('dw-stroke').value = s.stroke || '#64748b';
    $('dw-font').value = s.fontColor || '#0f172a';
    $('dw-width').value = s.lineWidth || 1.6;
    $('dw-dashed').checked = !!s.dashed;
  }

  // toolbar buttons (next to theme/export)
  var tb = document.querySelector('.toolbar');
  function tbBtn(label, fn) { var b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.addEventListener('click', fn); tb.insertBefore(b, tb.firstChild); return b; }
  tbBtn('Load', loadJSON); tbBtn('Save', saveJSON); tbBtn('Redo', redo); tbBtn('Undo', undo); tbBtn('Delete', delSel);

  var svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  svg.setAttribute('width', W); svg.setAttribute('height', H);
  svg.style.maxWidth = 'none'; svg.style.userSelect = 'none';
  host.innerHTML = ''; host.appendChild(svg);

  function svgPt(evt) { var p = svg.createSVGPoint(); p.x = evt.clientX; p.y = evt.clientY; var m = svg.getScreenCTM(); return m ? p.matrixTransform(m.inverse()) : p; }

  // ---- shape geometry --------------------------------------------------------
  function styleAttr(s) {
    var p = [];
    if (s.fill) p.push('fill:' + s.fill);
    if (s.stroke) p.push('stroke:' + s.stroke);
    if (s.lineWidth) p.push('stroke-width:' + s.lineWidth);
    if (s.dashed) p.push('stroke-dasharray:6,4');
    return p.length ? ' style="' + p.join(';') + '"' : '';
  }
  function shapeSvg(s, selected) {
    var x = s.x, y = s.y, w = s.w, h = s.h, cx = x + w / 2, cy = y + h / 2;
    var cls = 'dw-shape' + (selected ? ' sel' : '');
    var sa = styleAttr(s);
    var P = function (pts) { return '<polygon points="' + pts + '" class="' + cls + '"' + sa + '/>'; };
    var body;
    if (s.type === 'rect') body = '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" class="' + cls + '"' + sa + '/>';
    else if (s.type === 'rounded') body = '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="10" class="' + cls + '"' + sa + '/>';
    else if (s.type === 'ellipse') body = '<ellipse cx="' + cx + '" cy="' + cy + '" rx="' + w / 2 + '" ry="' + h / 2 + '" class="' + cls + '"' + sa + '/>';
    else if (s.type === 'diamond') body = P(cx + ',' + y + ' ' + (x + w) + ',' + cy + ' ' + cx + ',' + (y + h) + ' ' + x + ',' + cy);
    else if (s.type === 'hexagon') body = P((x + w * 0.25) + ',' + y + ' ' + (x + w * 0.75) + ',' + y + ' ' + (x + w) + ',' + cy + ' ' + (x + w * 0.75) + ',' + (y + h) + ' ' + (x + w * 0.25) + ',' + (y + h) + ' ' + x + ',' + cy);
    else if (s.type === 'parallelogram') body = P((x + w * 0.22) + ',' + y + ' ' + (x + w) + ',' + y + ' ' + (x + w * 0.78) + ',' + (y + h) + ' ' + x + ',' + (y + h));
    else if (s.type === 'cloud') body = '<path d="M ' + (x + w * 0.22) + ' ' + (y + h * 0.72) + ' C ' + (x + w * 0.02) + ' ' + (y + h * 0.72) + ' ' + (x + w * 0.02) + ' ' + (y + h * 0.42) + ' ' + (x + w * 0.2) + ' ' + (y + h * 0.4) + ' C ' + (x + w * 0.2) + ' ' + (y + h * 0.12) + ' ' + (x + w * 0.55) + ' ' + (y + h * 0.1) + ' ' + (x + w * 0.6) + ' ' + (y + h * 0.36) + ' C ' + (x + w * 0.82) + ' ' + (y + h * 0.28) + ' ' + (x + w * 0.99) + ' ' + (y + h * 0.5) + ' ' + (x + w * 0.85) + ' ' + (y + h * 0.66) + ' C ' + (x + w * 0.98) + ' ' + (y + h * 0.82) + ' ' + (x + w * 0.78) + ' ' + (y + h * 0.95) + ' ' + (x + w * 0.66) + ' ' + (y + h * 0.78) + ' C ' + (x + w * 0.6) + ' ' + (y + h * 0.95) + ' ' + (x + w * 0.3) + ' ' + (y + h * 0.95) + ' ' + (x + w * 0.22) + ' ' + (y + h * 0.72) + ' Z" class="' + cls + '"' + sa + '/>';
    else if (s.type === 'note') { var f = 14; body = '<path d="M ' + x + ' ' + y + ' L ' + (x + w - f) + ' ' + y + ' L ' + (x + w) + ' ' + (y + f) + ' L ' + (x + w) + ' ' + (y + h) + ' L ' + x + ' ' + (y + h) + ' Z" class="' + cls + '"' + sa + '/><path d="M ' + (x + w - f) + ' ' + y + ' L ' + (x + w - f) + ' ' + (y + f) + ' L ' + (x + w) + ' ' + (y + f) + '" class="' + cls + '" fill="none"' + sa + '/>'; }
    else if (s.type === 'cylinder') { var e = Math.min(14, h / 4); body = '<path d="M ' + x + ' ' + (y + e) + ' A ' + (w / 2) + ' ' + e + ' 0 0 1 ' + (x + w) + ' ' + (y + e) + ' L ' + (x + w) + ' ' + (y + h - e) + ' A ' + (w / 2) + ' ' + e + ' 0 0 1 ' + x + ' ' + (y + h - e) + ' Z" class="' + cls + '"' + sa + '/><path d="M ' + x + ' ' + (y + e) + ' A ' + (w / 2) + ' ' + e + ' 0 0 0 ' + (x + w) + ' ' + (y + e) + '" class="' + cls + '" fill="none"' + sa + '/>'; }
    else if (s.type === 'actor') body = '<circle cx="' + cx + '" cy="' + (y + 11) + '" r="9" class="' + cls + '"' + sa + '/><path d="M ' + cx + ' ' + (y + 20) + ' L ' + cx + ' ' + (y + h - 16) + ' M ' + (cx - 13) + ' ' + (y + 30) + ' L ' + (cx + 13) + ' ' + (y + 30) + ' M ' + cx + ' ' + (y + h - 16) + ' L ' + (cx - 11) + ' ' + (y + h) + ' M ' + cx + ' ' + (y + h - 16) + ' L ' + (cx + 11) + ' ' + (y + h) + '" class="' + cls + '" fill="none"' + sa + '/>';
    else if (s.type === 'text') body = '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="transparent" stroke="' + (selected ? '#3b82f6' : 'transparent') + '" stroke-dasharray="3,2"/>';
    else body = '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" class="' + cls + '"' + sa + '/>';
    var ly = s.type === 'actor' ? y + h + 12 : cy + 4;
    var lsty = s.fontColor ? ' style="fill:' + s.fontColor + '"' : '';
    var label = s.label ? '<text x="' + cx + '" y="' + ly + '" text-anchor="middle" class="dw-lbltext"' + lsty + '>' + esc(s.label) + '</text>' : '';
    return '<g data-shape="' + s.id + '">' + body + label + '</g>';
  }
  function esc(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  // orthogonal connector between two shape boxes
  function route(a, b) {
    var ax = a.x + a.w / 2, ay = a.y + a.h / 2, bx = b.x + b.w / 2, by = b.y + b.h / 2;
    var dx = bx - ax, dy = by - ay;
    var s, e, mid;
    if (Math.abs(dx) >= Math.abs(dy)) {
      s = [dx >= 0 ? a.x + a.w : a.x, ay]; e = [dx >= 0 ? b.x : b.x + b.w, by];
      var mx = (s[0] + e[0]) / 2; mid = [[mx, s[1]], [mx, e[1]]];
    } else {
      s = [ax, dy >= 0 ? a.y + a.h : a.y]; e = [bx, dy >= 0 ? b.y : b.y + b.h];
      var my = (s[1] + e[1]) / 2; mid = [[s[0], my], [e[0], my]];
    }
    return [s].concat(mid).concat([e]);
  }
  function edgePath(pts) { return pts.map(function (p, i) { return (i ? 'L ' : 'M ') + p[0] + ' ' + p[1]; }).join(' '); }

  function ports(s) {
    return [['n', s.x + s.w / 2, s.y], ['e', s.x + s.w, s.y + s.h / 2], ['s', s.x + s.w / 2, s.y + s.h], ['w', s.x, s.y + s.h / 2]];
  }

  // ---- render ----------------------------------------------------------------
  var drag = null; var preview = null; var lastClick = null; var guides = null;
  function render() {
    var edges = model.edges.map(function (ed) {
      var a = shape(ed.from), b = shape(ed.to); if (!a || !b) return '';
      return '<path d="' + edgePath(route(a, b)) + '" class="dw-edge" marker-end="url(#dw-arrow)" data-edge="' + ed.id + '"/>';
    }).join('');
    var shapes = model.shapes.map(function (s) { return shapeSvg(s, sel.indexOf(s.id) !== -1); }).join('');
    var overlay = '';
    if (sel.length === 1) {
      var s = shape(sel[0]);
      if (s) {
        ports(s).forEach(function (p) { overlay += '<circle cx="' + p[1] + '" cy="' + p[2] + '" r="5" class="dw-port" data-port="' + p[0] + '"/>'; });
        var hs = [['nw', s.x, s.y], ['ne', s.x + s.w, s.y], ['se', s.x + s.w, s.y + s.h], ['sw', s.x, s.y + s.h]];
        hs.forEach(function (hh) { overlay += '<rect x="' + (hh[1] - 4) + '" y="' + (hh[2] - 4) + '" width="8" height="8" class="dw-handle" data-handle="' + hh[0] + '"/>'; });
      }
    }
    if (preview) overlay += '<path d="' + edgePath(preview) + '" class="dw-edge" stroke-dasharray="5,4" marker-end="url(#dw-arrow)"/>';
    if (drag && drag.mode === 'marquee' && drag.cur) {
      var x0 = Math.min(drag.x0, drag.cur[0]), y0 = Math.min(drag.y0, drag.cur[1]);
      overlay += '<rect x="' + x0 + '" y="' + y0 + '" width="' + Math.abs(drag.cur[0] - drag.x0) + '" height="' + Math.abs(drag.cur[1] - drag.y0) + '" class="dw-marquee"/>';
    }
    // group bounding outlines
    var groups = {};
    model.shapes.forEach(function (s) { if (s.groupId) (groups[s.groupId] = groups[s.groupId] || []).push(s); });
    Object.keys(groups).forEach(function (gid) {
      var ms = groups[gid];
      var gx = Math.min.apply(null, ms.map(function (s) { return s.x; })) - 6;
      var gy = Math.min.apply(null, ms.map(function (s) { return s.y; })) - 6;
      var gx2 = Math.max.apply(null, ms.map(function (s) { return s.x + s.w; })) + 6;
      var gy2 = Math.max.apply(null, ms.map(function (s) { return s.y + s.h; })) + 6;
      overlay = '<rect x="' + gx + '" y="' + gy + '" width="' + (gx2 - gx) + '" height="' + (gy2 - gy) + '" class="dw-grp"/>' + overlay;
    });
    // alignment guides (during a move)
    if (guides) guides.forEach(function (g) {
      if (g.x != null) overlay += '<line x1="' + g.x + '" y1="0" x2="' + g.x + '" y2="' + H + '" class="dw-guide"/>';
      else overlay += '<line x1="0" y1="' + g.y + '" x2="' + W + '" y2="' + g.y + '" class="dw-guide"/>';
    });
    svg.innerHTML = '<defs><marker id="dw-arrow" markerWidth="11" markerHeight="8" refX="9" refY="4" orient="auto"><path d="M0 0 L10 4 L0 8 Z" fill="' + 'currentColor' + '" class="dw-edge"/></marker>'
      + '<pattern id="dw-grid" width="20" height="20" patternUnits="userSpaceOnUse"><path d="M 20 0 L 0 0 0 20" fill="none" stroke="var(--toolbar-border,#e2e8f0)" stroke-width="0.5"/></pattern></defs>'
      + '<rect width="' + W + '" height="' + H + '" fill="url(#dw-grid)"/>'
      + '<g class="dw-edges">' + edges + '</g><g class="dw-shapes">' + shapes + '</g><g class="dw-overlay">' + overlay + '</g>';
    status.textContent = model.shapes.length + ' shapes · ' + model.edges.length + ' connectors · ' + sel.length + ' selected · drag to move · port to connect · dbl-click to label · select to style/group';
    refreshPanel();
  }

  // ---- interactions ----------------------------------------------------------
  function addShape(type) {
    var d = DEF[type] || [120, 60];
    var x = snap(120 + (addCascade % 6) * 30), y = snap(120 + (addCascade % 6) * 30); addCascade++;
    var s = { id: uid('s'), type: type, x: x, y: y, w: d[0], h: d[1], label: type === 'text' ? 'Text' : '' };
    model.shapes.push(s); sel = [s.id]; commit();
  }
  function delSel() {
    if (!sel.length) return;
    model.shapes = model.shapes.filter(function (s) { return sel.indexOf(s.id) === -1; });
    model.edges = model.edges.filter(function (e) { return sel.indexOf(e.from) === -1 && sel.indexOf(e.to) === -1; });
    sel = []; commit();
  }
  function hit(evt) {
    var t = evt.target;
    if (t.getAttribute('data-handle')) return { kind: 'handle', handle: t.getAttribute('data-handle') };
    if (t.getAttribute('data-port')) return { kind: 'port', port: t.getAttribute('data-port') };
    var g = t.closest('g[data-shape]'); if (g) return { kind: 'shape', id: g.getAttribute('data-shape') };
    if (t.getAttribute('data-edge')) return { kind: 'edge', id: t.getAttribute('data-edge') };
    return { kind: 'canvas' };
  }
  function shapeUnder(pt) {
    for (var i = model.shapes.length - 1; i >= 0; i--) { var s = model.shapes[i]; if (pt[0] >= s.x && pt[0] <= s.x + s.w && pt[1] >= s.y && pt[1] <= s.y + s.h) return s.id; }
    return null;
  }

  svg.addEventListener('pointerdown', function (evt) {
    if (evt.target.closest('.dw-lbl')) return;
    var p = svgPt(evt); var pt = [p.x, p.y]; var h = hit(evt);
    svg.setPointerCapture(evt.pointerId);
    if (h.kind === 'handle') { var s = shape(sel[0]); drag = { mode: 'resize', handle: h.handle, id: s.id, box: { x: s.x, y: s.y, w: s.w, h: s.h } }; }
    else if (h.kind === 'port') { drag = { mode: 'connect', from: sel[0] }; }
    else if (h.kind === 'shape') {
      var grp = shape(h.id).groupId;
      var clickIds = grp ? model.shapes.filter(function (s) { return s.groupId === grp; }).map(function (s) { return s.id; }) : [h.id];
      if (evt.shiftKey) { clickIds.forEach(function (id) { if (sel.indexOf(id) === -1) sel.push(id); }); }
      else if (!clickIds.every(function (id) { return sel.indexOf(id) !== -1; })) sel = clickIds.slice();
      var starts = {}; sel.forEach(function (id) { var sh = shape(id); starts[id] = [sh.x, sh.y]; });
      drag = { mode: 'move', ids: sel.slice(), starts: starts, sx: pt[0], sy: pt[1], moved: false, primary: h.id };
      render();
    } else { if (!evt.shiftKey) sel = []; drag = { mode: 'marquee', x0: pt[0], y0: pt[1] }; render(); }
  });
  svg.addEventListener('pointermove', function (evt) {
    if (!drag) return;
    var p = svgPt(evt); var pt = [p.x, p.y];
    if (drag.mode === 'move') {
      var dx = snap(pt[0] - drag.sx), dy = snap(pt[1] - drag.sy);
      if (dx || dy) drag.moved = true;
      // alignment guides: snap the primary shape's edges/centers to other shapes
      guides = [];
      var pr = shape(drag.primary) || shape(drag.ids[0]);
      if (pr) {
        var TOL = 7;
        var nx = drag.starts[pr.id][0] + dx, ny = drag.starts[pr.id][1] + dy;
        var others = model.shapes.filter(function (s) { return drag.ids.indexOf(s.id) === -1; });
        var bx = null, by = null;
        var pxs = [nx, nx + pr.w / 2, nx + pr.w], pys = [ny, ny + pr.h / 2, ny + pr.h];
        others.forEach(function (s) {
          [s.x, s.x + s.w / 2, s.x + s.w].forEach(function (ox) { pxs.forEach(function (px) { var a = ox - px; if (Math.abs(a) <= TOL && (bx == null || Math.abs(a) < Math.abs(bx.a))) bx = { a: a, line: ox }; }); });
          [s.y, s.y + s.h / 2, s.y + s.h].forEach(function (oy) { pys.forEach(function (py) { var a = oy - py; if (Math.abs(a) <= TOL && (by == null || Math.abs(a) < Math.abs(by.a))) by = { a: a, line: oy }; }); });
        });
        if (bx) { dx += bx.a; guides.push({ x: bx.line }); }
        if (by) { dy += by.a; guides.push({ y: by.line }); }
      }
      drag.ids.forEach(function (id) { var s = shape(id); s.x = drag.starts[id][0] + dx; s.y = drag.starts[id][1] + dy; });
      render();
    } else if (drag.mode === 'resize') {
      var s = shape(drag.id); var b = drag.box; var nx = b.x, ny = b.y, nw = b.w, nh = b.h;
      var H_ = drag.handle;
      if (H_.indexOf('e') !== -1) nw = Math.max(20, snap(pt[0] - b.x));
      if (H_.indexOf('s') !== -1) nh = Math.max(20, snap(pt[1] - b.y));
      if (H_.indexOf('w') !== -1) { nx = snap(pt[0]); nw = Math.max(20, b.x + b.w - nx); }
      if (H_.indexOf('n') !== -1) { ny = snap(pt[1]); nh = Math.max(20, b.y + b.h - ny); }
      s.x = nx; s.y = ny; s.w = nw; s.h = nh; render();
    } else if (drag.mode === 'connect') {
      var from = shape(drag.from); if (from) { preview = route(from, { x: pt[0], y: pt[1], w: 0, h: 0 }); drag.target = shapeUnder(pt); render(); }
    } else if (drag.mode === 'marquee') { drag.cur = pt; render(); }
  });
  svg.addEventListener('pointerup', function (evt) {
    if (!drag) return;
    guides = null;
    var p = svgPt(evt); var pt = [p.x, p.y];
    if (drag.mode === 'connect') {
      var tgt = shapeUnder(pt);
      if (tgt && tgt !== drag.from) { model.edges.push({ id: uid('e'), from: drag.from, to: tgt }); preview = null; drag = null; commit(); return; }
      preview = null;
    } else if (drag.mode === 'marquee') {
      var x0 = Math.min(drag.x0, pt[0]), y0 = Math.min(drag.y0, pt[1]), x1 = Math.max(drag.x0, pt[0]), y1 = Math.max(drag.y0, pt[1]);
      if (Math.abs(x1 - x0) > 4 || Math.abs(y1 - y0) > 4) {
        sel = model.shapes.filter(function (s) { return s.x < x1 && s.x + s.w > x0 && s.y < y1 && s.y + s.h > y0; }).map(function (s) { return s.id; });
      }
    } else if (drag.mode === 'resize' || (drag.mode === 'move' && drag.moved)) { commit(); drag = null; return; }
    else if (drag.mode === 'move' && !drag.moved) {
      // own double-click detection (two clicks, same shape, <350ms) — the SVG is
      // re-rendered on each click, so the browser's dblclick never fires.
      var id = drag.ids[drag.ids.length - 1];
      var now = Date.now();
      if (lastClick && now - lastClick.t < 350 && lastClick.id === id) { lastClick = null; drag = null; editLabel(id); return; }
      lastClick = { t: now, id: id };
    }
    drag = null; render();
  });

  function editLabel(id) {
    var s = shape(id); if (!s) return;
    var ctm = svg.getScreenCTM();
    var hostRect = host.getBoundingClientRect();
    var inp = document.createElement('input'); inp.className = 'dw-lbl'; inp.value = s.label || '';
    var sx = s.x * ctm.a + ctm.e - hostRect.left + host.scrollLeft;
    var sy = (s.y + s.h / 2 - 12) * ctm.d + ctm.f - hostRect.top + host.scrollTop;
    inp.style.left = (sx + 6) + 'px'; inp.style.top = sy + 'px'; inp.style.minWidth = (s.w * ctm.a - 12) + 'px';
    host.appendChild(inp); inp.focus(); inp.select();
    function done() { s.label = inp.value; if (inp.parentNode) inp.parentNode.removeChild(inp); commit(); }
    inp.addEventListener('blur', done);
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } else if (e.key === 'Escape') { inp.value = s.label || ''; inp.blur(); } });
  }

  document.addEventListener('keydown', function (e) {
    if (/input|textarea/i.test((document.activeElement || {}).tagName || '')) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); delSel(); }
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  });

  function saveJSON() {
    var blob = new Blob([JSON.stringify(model, null, 2)], { type: 'application/json' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'diagram.json'; document.body.appendChild(a); a.click(); a.remove();
  }
  function loadJSON() {
    var inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
    inp.addEventListener('change', function () {
      var f = inp.files[0]; if (!f) return; var r = new FileReader();
      r.onload = function () { try { var m = JSON.parse(r.result); if (m && Array.isArray(m.shapes)) { model = { shapes: m.shapes, edges: m.edges || [], seq: m.seq || 1000 }; sel = []; commit(); } } catch (err) { status.textContent = 'Load failed: ' + err.message; } };
      r.readAsText(f);
    });
    inp.click();
  }

  // ---- .drawio (mxGraphModel XML) interop ------------------------------------
  var TYPE_STYLE = { rect: '', rounded: 'rounded=1;', ellipse: 'ellipse;', diamond: 'rhombus;', cylinder: 'shape=cylinder3;', hexagon: 'shape=hexagon;', parallelogram: 'shape=parallelogram;', cloud: 'shape=cloud;', note: 'shape=note;', actor: 'shape=actor;', text: 'text;html=1;' };
  function xmlEsc(t) { return String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function styleFor(s) {
    var st = TYPE_STYLE[s.type] || '';
    if (s.fill) st += 'fillColor=' + s.fill + ';';
    if (s.stroke) st += 'strokeColor=' + s.stroke + ';';
    if (s.fontColor) st += 'fontColor=' + s.fontColor + ';';
    if (s.lineWidth) st += 'strokeWidth=' + s.lineWidth + ';';
    if (s.dashed) st += 'dashed=1;';
    return st + 'whiteSpace=wrap;html=1;';
  }
  function toDrawioXml() {
    var cells = '<mxCell id="0"/><mxCell id="1" parent="0"/>';
    model.shapes.forEach(function (s) {
      cells += '<mxCell id="' + s.id + '" value="' + xmlEsc(s.label) + '" style="' + styleFor(s) + '" vertex="1" parent="1"><mxGeometry x="' + Math.round(s.x) + '" y="' + Math.round(s.y) + '" width="' + Math.round(s.w) + '" height="' + Math.round(s.h) + '" as="geometry"/></mxCell>';
    });
    model.edges.forEach(function (e) {
      cells += '<mxCell id="' + e.id + '" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;" edge="1" parent="1" source="' + e.from + '" target="' + e.to + '"><mxGeometry relative="1" as="geometry"/></mxCell>';
    });
    return '<mxfile host="archify"><diagram name="Page-1"><mxGraphModel dx="800" dy="600" grid="1" gridSize="10" guides="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="850" pageHeight="1100" math="0" shadow="0"><root>' + cells + '</root></mxGraphModel></diagram></mxfile>';
  }
  function styleType(st) {
    st = st || '';
    if (/shape=cylinder/.test(st)) return 'cylinder';
    if (/shape=hexagon/.test(st)) return 'hexagon';
    if (/shape=parallelogram/.test(st)) return 'parallelogram';
    if (/shape=cloud/.test(st)) return 'cloud';
    if (/shape=note/.test(st)) return 'note';
    if (/shape=actor/.test(st)) return 'actor';
    if (/rhombus/.test(st)) return 'diamond';
    if (/ellipse/.test(st)) return 'ellipse';
    if (/(^|;)text[;=]/.test(st)) return 'text';
    if (/rounded=1/.test(st)) return 'rounded';
    return 'rect';
  }
  function styleVal(st, key) { var m = (st || '').match(new RegExp(key + '=([^;]+)')); return m ? m[1] : null; }
  function fromDrawioXml(text) {
    if (text.indexOf('<mxGraphModel') === -1) throw new Error('compressed .drawio not supported — export uncompressed XML');
    var doc = new DOMParser().parseFromString(text, 'text/xml');
    var cells = [].slice.call(doc.getElementsByTagName('mxCell'));
    var shapes = [], edges = [], seq = 1000;
    cells.forEach(function (c) {
      if (c.getAttribute('vertex') === '1') {
        var g = c.getElementsByTagName('mxGeometry')[0]; if (!g) return;
        var st = c.getAttribute('style') || '';
        var s = { id: c.getAttribute('id') || ('s' + (seq++)), type: styleType(st), x: +g.getAttribute('x') || 0, y: +g.getAttribute('y') || 0, w: +g.getAttribute('width') || 120, h: +g.getAttribute('height') || 60, label: (c.getAttribute('value') || '').replace(/<[^>]+>/g, '') };
        var fc = styleVal(st, 'fillColor'); if (fc) s.fill = fc;
        var sc = styleVal(st, 'strokeColor'); if (sc) s.stroke = sc;
        var fo = styleVal(st, 'fontColor'); if (fo) s.fontColor = fo;
        var sw = styleVal(st, 'strokeWidth'); if (sw) s.lineWidth = +sw;
        if (/dashed=1/.test(st)) s.dashed = true;
        shapes.push(s);
      } else if (c.getAttribute('edge') === '1') {
        edges.push({ id: c.getAttribute('id') || ('e' + (seq++)), from: c.getAttribute('source'), to: c.getAttribute('target') });
      }
    });
    var have = {}; shapes.forEach(function (s) { have[s.id] = 1; });
    edges = edges.filter(function (e) { return have[e.from] && have[e.to]; });
    return { shapes: shapes, edges: edges, seq: seq };
  }
  function exportDrawio() {
    var blob = new Blob([toDrawioXml()], { type: 'application/xml' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'diagram.drawio'; document.body.appendChild(a); a.click(); a.remove();
  }
  function importDrawio() {
    var inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.drawio,.xml,application/xml,text/xml';
    inp.addEventListener('change', function () {
      var f = inp.files[0]; if (!f) return; var r = new FileReader();
      r.onload = function () { try { var mm = fromDrawioXml(r.result); model = { shapes: mm.shapes, edges: mm.edges, seq: mm.seq }; sel = []; commit(); } catch (err) { status.className = 'dw-status err'; status.textContent = 'Import failed: ' + err.message; } };
      r.readAsText(f);
    });
    inp.click();
  }
  tbBtn('Import .drawio', importDrawio); tbBtn('Export .drawio', exportDrawio);

  // expose for e2e
  window.__dw = { model: function () { return model; }, addShape: addShape, sel: function () { return sel; }, render: render, toXml: toDrawioXml, fromXml: function (t) { var mm = fromDrawioXml(t); model = { shapes: mm.shapes, edges: mm.edges, seq: mm.seq }; sel = []; commit(); return mm; } };

  // seed a tiny starter so the canvas isn't blank
  model.shapes.push({ id: uid('s'), type: 'rounded', x: 160, y: 140, w: 130, h: 60, label: 'Client' });
  model.shapes.push({ id: uid('s'), type: 'rect', x: 420, y: 140, w: 130, h: 60, label: 'Service' });
  model.shapes.push({ id: uid('s'), type: 'cylinder', x: 430, y: 320, w: 110, h: 80, label: 'Database' });
  model.edges.push({ id: uid('e'), from: model.shapes[0].id, to: model.shapes[1].id });
  model.edges.push({ id: uid('e'), from: model.shapes[1].id, to: model.shapes[2].id });
  hist.push(snapshot());
  render();
})();
