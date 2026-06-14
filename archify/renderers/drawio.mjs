// Diagram Canvas generator — emits a self-contained draw.io-style freeform
// diagram editor (Phase 1 MVP) as one standalone HTML file.
//
//   node renderers/drawio.mjs [output.html]
//
// Wraps drawio/drawio-runtime.js in archify's theme-aware template shell (so the
// theme toggle + PNG/SVG export work), appended after applyTemplate runs.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyTemplate } from './shared/utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// neutralize sequences that would terminate the inline <script> early
const neutralize = (s) => s.replace(/<!--/g, '<\\!--').replace(/<\/script/gi, '<\\/script').replace(/<script/gi, '<\\script');
const read = (rel) => neutralize(fs.readFileSync(path.join(__dirname, rel), 'utf8'));

// Add-on modules (the merge of archify system-diagram power into the freeform
// editor) MUST load BEFORE the runtime so window.DWAddon is populated when the
// runtime IIFE runs. Order: types, magnet, archio, layout, then the runtime.
const ADDONS = ['drawio/dw-addon-types.js', 'drawio/dw-addon-magnet.js', 'drawio/dw-addon-archio.js', 'drawio/dw-addon-layout.js'];
const RUNTIME = read('drawio/drawio-runtime.js');

function editorScript() {
  const addons = ADDONS.map((f) => '\n      <script>\n' + read(f) + '\n      </script>').join('');
  return addons + '\n      <script>\n' + RUNTIME + '\n      </script>';
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const skillRoot = path.resolve(__dirname, '..');
  const template = fs.readFileSync(path.join(skillRoot, 'assets/template.html'), 'utf8');
  const outPath = path.resolve(process.cwd(), process.argv[2] || 'diagram-editor.html');
  let html = applyTemplate(template, {
    title: 'Diagram Canvas',
    subtitle: 'draw.io-style freeform editor — drag shapes, connect, label, export',
    footer: 'Diagram Canvas &bull; Built with Archify<span class="no-print"> &bull; <kbd>T</kbd> theme &bull; <kbd>E</kbd> export</span>',
    svg: '      <svg viewBox="0 0 10 10" aria-hidden="true"></svg>',
    cards: '    <div class="cards"></div>',
  });
  // Function replacer: the runtime contains `$&`/`$1` etc.; a string replacement
  // would treat those as special patterns.
  html = html.replace('</body>', () => editorScript() + '\n</body>');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, html);
  console.log(outPath);
}
