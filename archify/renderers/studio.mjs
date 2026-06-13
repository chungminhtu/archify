// Unified Diagram Studio — one self-contained HTML app where you paste + live-
// edit BOTH .arch (architecture / system) and .seq (sequence) diagrams.
//
//   node renderers/studio.mjs [output.html]
//
// It bundles the EXISTING, proven engines into the page (no rewrite): the
// architecture stack (arch-dsl + auto-layout band engine + arch-render) and the
// sequence engine (seq-core), each concatenated with its `import`/`export`
// stripped and wrapped in its own IIFE (window.ARCH / window.SEQ) so their
// identically-named `parse()` etc. don't collide. A small shell auto-detects the
// diagram type from the pasted text and re-renders live on every keystroke.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyTemplate } from './shared/utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8');

// Strip ESM module syntax so the source can run as a plain script inside an IIFE,
// and neutralize HTML-significant sequences that would otherwise break out of the
// inline <script> (e.g. the `<!-- … -->` comment inside renderDefinitions, or any
// `</script`). The backslash is a no-op JS escape inside the string literals where
// these only occur, so runtime values are unchanged.
function strip(src) {
  return src
    .replace(/import\s+\{[\s\S]*?\}\s+from\s+['"][^'"]+['"];?/g, '')
    .replace(/import\s+[A-Za-z0-9_$]+\s+from\s+['"][^'"]+['"];?/g, '')
    .replace(/^export\s+/gm, '')
    .replace(/<!--/g, '<\\!--')
    .replace(/<\/script/gi, '<\\/script')
    .replace(/<script/gi, '<\\script');
}

const ARCH_BUNDLE = [
  read('shared/utils.mjs'),
  read('shared/geometry.mjs'),
  read('architecture/arch-dsl.mjs'),
  read('architecture/auto-layout.mjs'),
  read('architecture/arch-render.mjs'),
].map(strip).join('\n\n');

const SEQ_BUNDLE = strip(read('sequence/seq-core.mjs'));

const SAMPLE_ARCH = `arch "Payments Platform" "paste your own .arch — edits render live"
set animate on

external user "Customer" ("browser")
group "EDGE" {
  frontend web "Checkout UI" (":3000") [Stripe Elements | SSE status]
  security gw "API Gateway" ("Kong") [JWT verify | rate limit]
}
group "CORE" {
  backend api "Payments API" (":8080") [REST + gRPC | idempotency keys]
  backend ledger "Ledger" ("double-entry")
  messagebus bus "Event Bus" ("Kafka")
}
database db "Postgres" ("RLS per-tenant")

user --> web : pay
web ==> gw : POST /charge
gw --> api : route [perm: payments:write]
api --> ledger : post entry
api -.-> bus : payment.succeeded
ledger --> db : persist`;

const SAMPLE_SEQ = `title Checkout — payment flow
actor Customer
participant Web as Checkout UI
participant API as Payments API
database DB as Postgres
autonumber

Customer->Web: enter card
Web->>API: POST /charge
API->+DB: insert intent
DB-->-API: id
alt authorized
  API->Web: 200 ok
else declined
  API-->Web: 402
end
Web-->Customer: receipt`;

function studioScript() {
  return `
      <script>window.ARCH = (function () {
${ARCH_BUNDLE}
        return { parse: parse, autoLayout: autoLayout, routeConnections: routeConnections, render: renderArchSvg };
      })();
      window.SEQ = (function () {
${SEQ_BUNDLE}
        return { parse: parse, layout: layoutSequence, render: renderSvg };
      })();
      (function () {
        var SAMPLE_ARCH = ${JSON.stringify(SAMPLE_ARCH)};
        var SAMPLE_SEQ = ${JSON.stringify(SAMPLE_SEQ)};
        var container = document.querySelector('.container');
        var diagram = document.querySelector('.diagram-container');
        if (!container || !diagram) return;

        var st = document.createElement('style');
        st.textContent = '.st-split{display:flex;align-items:stretch;min-height:78vh;border:1px solid var(--toolbar-border);border-radius:12px;overflow:hidden}'
          + '.st-pane{display:flex;flex-direction:column;width:40%;min-width:320px;background:var(--toolbar-menu-bg)}'
          + '.st-bar{display:flex;gap:6px;align-items:center;padding:7px 10px;border-bottom:1px solid var(--toolbar-border);font:11px ui-monospace,Menlo,monospace;color:var(--text-muted)}'
          + '.st-bar button{font:inherit;cursor:pointer;background:var(--toolbar-bg);color:var(--toolbar-text);border:1px solid var(--toolbar-border);border-radius:6px;padding:3px 9px}'
          + '.st-chip{margin-left:auto;font-weight:700;color:var(--text)}'
          + '.st-src{flex:1;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;line-height:1.55;border:0;padding:14px;resize:none;outline:none;background:transparent;color:var(--text);tab-size:2}'
          + '.st-status{font:11px/1.4 ui-monospace,Menlo,monospace;padding:7px 12px;border-top:1px solid var(--toolbar-border);color:var(--text-muted)}'
          + '.st-status.err{color:#f85149}'
          + '.st-split .diagram-container{flex:1;overflow:auto;border:0;border-radius:0;border-left:1px solid var(--toolbar-border)}';
        document.head.appendChild(st);

        var wrap = document.createElement('div'); wrap.className = 'st-split';
        var pane = document.createElement('div'); pane.className = 'st-pane';
        var bar = document.createElement('div'); bar.className = 'st-bar';
        var bArch = document.createElement('button'); bArch.type = 'button'; bArch.textContent = 'Architecture sample';
        var bSeq = document.createElement('button'); bSeq.type = 'button'; bSeq.textContent = 'Sequence sample';
        var chip = document.createElement('span'); chip.className = 'st-chip';
        bar.appendChild(bArch); bar.appendChild(bSeq); bar.appendChild(chip);
        var ta = document.createElement('textarea'); ta.className = 'st-src'; ta.spellcheck = false; ta.setAttribute('aria-label', 'diagram source');
        var status = document.createElement('div'); status.className = 'st-status';
        pane.appendChild(bar); pane.appendChild(ta); pane.appendChild(status);
        container.insertBefore(wrap, diagram);
        wrap.appendChild(pane); wrap.appendChild(diagram);

        // Auto-detect on every change: an 'arch "..."' header, a group, or a
        // typed component line is unambiguously architecture; otherwise sequence.
        function detect(text) {
          if (/^\\s*arch\\s+"/m.test(text)) return 'arch';
          if (/^\\s*(group|secgroup)\\s+"/m.test(text)) return 'arch';
          if (/^\\s*(external|frontend|backend|database|cloud|security|messagebus)\\s+[\\w-]+\\s+"/m.test(text)) return 'arch';
          return 'seq';
        }
        function paint() {
          var text = ta.value;
          var mode = detect(text);
          try {
            if (mode === 'arch') {
              var ir = window.ARCH.parse(text);
              if (ir.meta.layout === 'manual') window.ARCH.routeConnections(ir); else window.ARCH.autoLayout(ir);
              diagram.innerHTML = window.ARCH.render(ir);
              status.className = 'st-status';
              status.textContent = 'architecture · ' + ir.components.length + ' components · ' + ir.connections.length + ' connections · live';
            } else {
              var scene = window.SEQ.layout(window.SEQ.parse(text));
              diagram.innerHTML = window.SEQ.render(scene);
              status.className = 'st-status';
              status.textContent = 'sequence · ' + scene.participants.length + ' participants · ' + scene.messages.length + ' messages · live';
            }
            chip.textContent = mode === 'arch' ? '.arch' : '.seq';
          } catch (err) {
            status.className = 'st-status err';
            status.textContent = 'Error: ' + (err && err.message ? String(err.message).split('\\n')[0] : err);
          }
        }
        var timer = null;
        ta.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(paint, 160); });
        bArch.addEventListener('click', function () { ta.value = SAMPLE_ARCH; paint(); });
        bSeq.addEventListener('click', function () { ta.value = SAMPLE_SEQ; paint(); });
        ta.value = SAMPLE_ARCH;
        paint();
      })();
      </script>`;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const skillRoot = path.resolve(__dirname, '..');
  const template = fs.readFileSync(path.join(skillRoot, 'assets/template.html'), 'utf8');
  const outPath = path.resolve(process.cwd(), process.argv[2] || 'diagram-studio.html');
  // Render the shell FIRST, then append the studio script — the bundle embeds
  // utils.mjs source, which contains applyTemplate's own slot sentinels; running
  // applyTemplate over it would corrupt those regex literals.
  let html = applyTemplate(template, {
    title: 'Diagram Studio',
    subtitle: 'paste .arch or .seq — edits render live',
    footer: 'Diagram Studio &bull; Built with Archify<span class="no-print"> &bull; <kbd>T</kbd> theme &bull; <kbd>E</kbd> export</span>',
    svg: '      <svg viewBox="0 0 10 10" aria-hidden="true"></svg>',
    cards: '    <div class="cards"></div>',
  });
  // Function replacer: the script contains `$&`/`$1` (from regex code in the
  // bundled modules); a string replacement would treat those as patterns.
  html = html.replace('</body>', () => studioScript() + '\n</body>');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, html);
  console.log(outPath);
}
