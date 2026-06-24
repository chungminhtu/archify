// Rich JSON sequence renderer — the "best sequence" path.
//
//   node render-sequence-json.mjs <spec>.json [out.html]
//
// Unlike render-sequence.mjs (the strict grid format), this builds the seq-core
// IR directly from a rich spec, so it gets seq-core's auto-widening columns,
// multi-line WRAPPED message label + sublabel that fit between the lifelines,
// variant colours, phase dividers and activation bars. Use it for flows whose
// arrows carry full endpoints + header/auth detail (the cramped grid renderer
// truncates those). Pair it with an architecture diagram + combine.mjs to ship
// an overview and a sequence in one file.
//
// Spec shape (all y values are in one shared vertical coordinate space):
//   {
//     "meta": { "title": "...", "subtitle": "..." },
//     "participants": [ { "id", "type", "label", "sublabel" } ],
//     "messages": [ { "y", "from", "to", "label", "sublabel"?, "variant"? } ],
//     "phases":   [ { "from", "to", "label" } ],   // (or "segments") → divider banners
//     "activations": [ { "participant", "from", "to" } ]
//   }
// type ∈ frontend|backend|database|cloud|security|messagebus|external
// variant ∈ emphasis|security|dashed|return|default
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { layoutSequence, renderSvg } from './seq-core.mjs';
import { applyTemplate } from '../shared/utils.mjs';

const VAR_LINE = { emphasis: 'solid', security: 'solid', dashed: 'dashed', return: 'dashed', default: 'solid' };
const VAR_HEAD = { dashed: 'open', default: 'filled' };

export function buildIR(spec) {
  const meta = {
    title: (spec.meta && spec.meta.title) || '',
    subtitle: (spec.meta && spec.meta.subtitle) || '',
    autonumber: false,
  };
  const participants = (spec.participants || []).map((p) => ({
    id: p.id, label: p.label, type: p.type || 'backend', sublabel: p.sublabel || '',
  }));

  const msgs = [...(spec.messages || [])].sort((a, b) => a.y - b.y);
  const phases = [...(spec.phases || spec.segments || [])].sort((a, b) => a.from - b.from);
  const ctrl = [];
  for (const a of spec.activations || []) {
    ctrl.push({ y: a.from, kind: 'activate', id: a.participant });
    ctrl.push({ y: a.to, kind: 'deactivate', id: a.participant });
  }
  ctrl.sort((a, b) => a.y - b.y || (a.kind === 'deactivate' ? -1 : 1));

  const events = [];
  let pIdx = 0; let ci = 0;
  for (const m of msgs) {
    while (pIdx < phases.length && phases[pIdx].from <= m.y) {
      events.push({ kind: 'divider', text: phases[pIdx].label });
      pIdx += 1;
    }
    while (ci < ctrl.length && ctrl[ci].y <= m.y) {
      events.push({ kind: ctrl[ci].kind, id: ctrl[ci].id });
      ci += 1;
    }
    const variant = m.variant || 'default';
    events.push({
      kind: 'message', from: m.from, to: m.to, self: m.from === m.to,
      line: VAR_LINE[variant] || 'solid', head: VAR_HEAD[variant] || 'filled',
      variant, label: m.label || '', sublabel: m.sublabel || '', activate: 0, deactivate: 0,
    });
  }
  while (pIdx < phases.length) { events.push({ kind: 'divider', text: phases[pIdx].label }); pIdx += 1; }
  while (ci < ctrl.length) { events.push({ kind: ctrl[ci].kind, id: ctrl[ci].id }); ci += 1; }

  return { diagram_type: 'sequence', schema_version: 1, meta, participants, events, participantGroups: [] };
}

export function renderSequenceJson(spec, template) {
  const ir = buildIR(spec);
  const scene = layoutSequence(ir);
  return applyTemplate(template, {
    title: ir.meta.title || 'Sequence diagram',
    subtitle: ir.meta.subtitle || '',
    footer: 'Sequence diagram &bull; Built with Archify<span class="no-print"> &bull; Press <kbd>T</kbd> for theme and <kbd>E</kbd> for export</span>',
    svg: renderSvg(scene),
    cards: '    <div class="cards"></div>',
  });
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const skillRoot = path.resolve(__dirname, '../..');
  const inputPath = path.resolve(process.argv[2] || path.join(skillRoot, 'examples', 'rich-flow.sequence.json'));
  const spec = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const template = fs.readFileSync(path.join(skillRoot, 'assets/template.html'), 'utf8');
  const outPath = path.resolve(process.cwd(), process.argv[3] ||
    `${path.basename(inputPath).replace(/\.(sequence\.)?json$/, '')}.html`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, renderSequenceJson(spec, template));
  console.log(outPath);
}
