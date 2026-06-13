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
const RUNTIME = fs.readFileSync(path.join(__dirname, 'drawio/drawio-runtime.js'), 'utf8')
  // keep the inline <script> from being terminated early by source content
  .replace(/<!--/g, '<\\!--').replace(/<\/script/gi, '<\\/script').replace(/<script/gi, '<\\script');

function editorScript() {
  return '\n      <script>\n' + RUNTIME + '\n      </script>';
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
