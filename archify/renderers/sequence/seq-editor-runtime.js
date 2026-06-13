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

  function wireDrag() {
    var heads = [].slice.call(diagram.querySelectorAll('g[data-participant]'));
    heads.forEach(function (g) {
      g.style.cursor = 'grab';
      g.addEventListener('pointerdown', function (ev) {
        ev.preventDefault();
        var id = g.getAttribute('data-participant');
        if (g.setPointerCapture) g.setPointerCapture(ev.pointerId);
        g.style.cursor = 'grabbing';
        function up(e2) {
          g.removeEventListener('pointerup', up);
          g.style.cursor = 'grab';
          var centers = heads.map(function (h) { var r = h.getBoundingClientRect(); return r.left + r.width / 2; });
          var toIndex = 0;
          centers.forEach(function (cx) { if (cx < e2.clientX) toIndex += 1; });
          if (toIndex > 0) toIndex -= 1;
          ta.value = reorderSource(ta.value, id, toIndex);
          paint();
        }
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
        status.textContent = ir.participants.length + ' participants · ' + nMsg + ' messages · drag a box to reorder · live';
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
