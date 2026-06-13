// .seq DSL renderer + CLI.  text -> parse -> auto-layout -> self-contained HTML.
//
//   node renderers/sequence/render-sequence-dsl.mjs input.seq [output.html]
//
// All diagram logic lives in seq-core.mjs (shared with the browser editor). This
// file only wires the static SVG into archify's standard theme-aware HTML shell.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyTemplate } from '../shared/utils.mjs';
import { parse, layoutSequence, renderSvg } from './seq-core.mjs';
import { seqEditorBlock } from './seq-editor.mjs';

export function renderSequenceHtml(text, template, opts = {}) {
  const ir = parse(text);
  const scene = layoutSequence(ir);
  const editor = opts.editor
    ? seqEditorBlock(text, opts.coreSource || '', opts.runtimeSource || '')
    : '';
  return applyTemplate(template, {
    title: ir.meta.title || 'Sequence diagram',
    subtitle: '',
    footer: 'Sequence diagram &bull; Built with Archify<span class="no-print"> &bull; Press <kbd>T</kbd> for theme and <kbd>E</kbd> for export</span>',
    svg: renderSvg(scene, ir) + editor,
    cards: '    <div class="cards"></div>',
  });
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const skillRoot = path.resolve(__dirname, '../..');
  const args = process.argv.slice(2).filter((a) => a !== '--editor');
  const editor = process.argv.includes('--editor');
  const inputPath = path.resolve(args[0] || path.join(skillRoot, 'examples', 'auth-flow.seq'));
  const text = fs.readFileSync(inputPath, 'utf8');
  const template = fs.readFileSync(path.join(skillRoot, 'assets/template.html'), 'utf8');
  const coreSource = editor ? fs.readFileSync(path.join(__dirname, 'seq-core.mjs'), 'utf8') : '';
  const runtimeSource = editor ? fs.readFileSync(path.join(__dirname, 'seq-editor-runtime.js'), 'utf8') : '';
  const outPath = path.resolve(process.cwd(), args[1] || `${path.basename(inputPath).replace(/\.seq$/, '')}${editor ? '-editor' : ''}.html`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, renderSequenceHtml(text, template, { editor, coreSource, runtimeSource }));
  console.log(outPath);
}
