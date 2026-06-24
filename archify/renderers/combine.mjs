// Merge two rendered archify diagrams (an architecture/overview + a sequence)
// into ONE self-contained file: the system map on top, the step-by-step
// sequence below, under section headings, with a single title, theme toggle and
// the per-diagram ⤓ export menu (the template wires that up automatically when
// it sees more than one .diagram-container).
//
//   node combine.mjs <overview>.html <sequence>.html <out>.html [title] [overviewHeading] [sequenceHeading]
//
// The sequence file is the shell (its chrome works); the overview's <svg> is
// spliced in above it and its internal ids are namespaced `ov-` so the two
// SVGs' identical marker/pattern ids never collide.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Index just past the </div> that closes the <div ...> starting at `start`.
function matchDiv(html, start) {
  const re = /<div\b|<\/div>/g;
  re.lastIndex = start;
  let depth = 0; let m;
  while ((m = re.exec(html))) {
    depth += m[0] === '</div>' ? -1 : 1;
    if (depth === 0) return re.lastIndex;
  }
  throw new Error('unbalanced div');
}

function extractDiv(html, cls) {
  const m = new RegExp(`<div class="${cls}"[^>]*>`).exec(html);
  if (!m) return '';
  return html.slice(m.index, matchDiv(html, m.index));
}

function namespaceSvgIds(block) {
  return block
    .replace(/id="([^"]+)"/g, 'id="ov-$1"')
    .replace(/url\(#([^)]+)\)/g, 'url(#ov-$1)')
    .replace(/(xlink:href|href)="#([^"]+)"/g, '$1="#ov-$2"');
}

export function combine(overviewHtml, seqHtml, title, ovHeading, seqHeading) {
  const ovDiagram = namespaceSvgIds(extractDiv(overviewHtml, 'diagram-container'));

  let out = seqHtml;
  const seqStart = /<div class="diagram-container"/.exec(out).index;
  const section =
    `<h2 class="diag-section">${esc(ovHeading)}</h2>\n` +
    ovDiagram +
    `\n<h2 class="diag-section">${esc(seqHeading)}</h2>\n`;
  out = out.slice(0, seqStart) + section + out.slice(seqStart);

  // One title across the merged file.
  out = out.replace(/<h1[^>]*>[\s\S]*?<\/h1>/, `<h1>${esc(title)}</h1>`);
  out = out.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`);

  // Section-heading style.
  const css = '.diag-section{font-family:inherit;font-size:15px;font-weight:700;' +
    'color:var(--text-muted);margin:26px 0 8px 4px;letter-spacing:.04em}';
  out = out.replace('</style>', css + '</style>');
  return out;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const [ov, sq, dst, title, ovH, seqH] = process.argv.slice(2);
  if (!ov || !sq || !dst) {
    console.error('usage: combine.mjs <overview>.html <sequence>.html <out>.html [title] [overviewHeading] [sequenceHeading]');
    process.exit(2);
  }
  const merged = combine(
    fs.readFileSync(ov, 'utf8'),
    fs.readFileSync(sq, 'utf8'),
    title || path.basename(dst, '.html'),
    ovH || 'System overview',
    seqH || 'Sequence — step by step',
  );
  fs.writeFileSync(dst, merged);
  console.log(dst);
}
