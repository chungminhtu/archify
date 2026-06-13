// Live split-pane editor block for .seq diagrams (Phase 2).
//
// Embeds the SHARED engine (seq-core.mjs, stripped of its `export` keywords) into
// the page, then builds a CodeMirror-free split view: a <textarea> on the left,
// the live SVG on the right. Typing re-parses + re-lays-out + re-renders the SVG
// (debounced), exactly like sequencediagram.org's editor — same engine the CLI
// uses, so the live diagram is byte-identical to the static render.
//
// seqEditorBlock(text, coreSource) -> a string appended into the SVG slot.

export function seqEditorBlock(text, coreSource) {
  const core = String(coreSource).replace(/^export\s+/gm, ''); // make it plain decls
  const initial = JSON.stringify(text);
  return `
      <script>
      (function () {
${core}
        var initial = ${initial};
        var container = document.querySelector('.container');
        var diagram = document.querySelector('.diagram-container');
        if (!container || !diagram) return;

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

        function paint() {
          try {
            var ir = parse(ta.value);
            var scene = layoutSequence(ir);
            diagram.innerHTML = renderSvg(scene);
            var unk = ir.events.filter(function (e) { return e.kind === 'unknown'; });
            var nMsg = ir.events.filter(function (e) { return e.kind === 'message'; }).length;
            if (unk.length) {
              status.className = 'seq-status warn';
              status.textContent = unk.length + ' unparsed line(s): ' + unk.slice(0, 3).map(function (u) { return u.text; }).join('  ·  ');
            } else {
              status.className = 'seq-status';
              status.textContent = ir.participants.length + ' participants · ' + nMsg + ' messages · live';
            }
          } catch (err) {
            status.className = 'seq-status err';
            status.textContent = 'Error: ' + (err && err.message ? err.message : err);
          }
        }
        var timer = null;
        ta.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(paint, 140); });
        // expose for e2e
        window.__seqPaint = paint;
        paint();
      })();
      </script>`;
}
