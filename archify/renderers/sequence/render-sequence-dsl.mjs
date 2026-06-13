// .seq DSL renderer + CLI.  text -> parse -> auto-layout -> self-contained HTML.
//
//   node renderers/sequence/render-sequence-dsl.mjs input.seq [output.html]
//
// Produces the same standalone, theme-aware HTML shell every archify renderer
// emits (toolbar / export / print), with an auto-laid-out sequence diagram in
// the SVG slot: participants, lifelines, activation bars, sync/async/return
// messages, alt/opt/loop/par fragments, notes, autonumber.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { esc, renderDefinitions, textUnits, applyTemplate } from '../shared/utils.mjs';
import { componentFill } from '../shared/geometry.mjs';
import { parse } from './seq-dsl.mjs';
import { layoutSequence } from './seq-layout.mjs';

const TYPE_FILL = {
  participant: 'backend', actor: 'external', database: 'database',
  boundary: 'frontend', control: 'security', entity: 'cloud',
};
const fillClass = (type) => componentFill[TYPE_FILL[type] || 'backend'] || 'c-backend';

const FRAG_TITLE = {
  alt: 'alt', opt: 'opt', loop: 'loop', par: 'par',
  break: 'break', critical: 'critical', group: 'group',
};

function renderParticipant(p) {
  const cls = fillClass(p.type);
  const actor = p.type === 'actor';
  const head = actor
    // stick-figure glyph above the box for actors
    ? `        <circle cx="${p.cx}" cy="${p.top - 14}" r="5" class="${cls}" stroke-width="1.4"/>
        <path d="M ${p.cx} ${p.top - 9} L ${p.cx} ${p.top - 1} M ${p.cx - 6} ${p.top - 6} L ${p.cx + 6} ${p.top - 6} M ${p.cx} ${p.top - 1} L ${p.cx - 5} ${p.top + 4} M ${p.cx} ${p.top - 1} L ${p.cx + 5} ${p.top + 4}" class="a-default" stroke-width="1.3" fill="none"/>`
    : '';
  return `        <rect x="${p.x}" y="${p.top}" width="${p.w}" height="${p.h}" rx="6" class="c-mask"/>
        <rect x="${p.x}" y="${p.top}" width="${p.w}" height="${p.h}" rx="6" class="${cls}" stroke-width="1.5"/>
        <text x="${p.cx}" y="${p.top + p.h / 2 + 4}" class="t-primary" font-size="11.5" font-weight="600" text-anchor="middle">${esc(p.label)}</text>
${head}`;
}

function renderLifeline(l) {
  return `        <path d="M ${l.cx} ${l.top} L ${l.cx} ${l.bottom}" class="a-default" stroke-width="0.8" stroke-dasharray="3,7"/>`;
}

function renderFootHead(p, bottom) {
  // mirror the participant box at the bottom of the lifeline (sequencediagram.org style)
  const cls = fillClass(p.type);
  return `        <rect x="${p.x}" y="${bottom}" width="${p.w}" height="${p.h}" rx="6" class="c-mask"/>
        <rect x="${p.x}" y="${bottom}" width="${p.w}" height="${p.h}" rx="6" class="${cls}" stroke-width="1.5"/>
        <text x="${p.cx}" y="${bottom + p.h / 2 + 4}" class="t-primary" font-size="11.5" font-weight="600" text-anchor="middle">${esc(p.label)}</text>`;
}

function renderActivation(a) {
  return `        <rect x="${a.x}" y="${a.y1}" width="${a.w}" height="${Math.max(8, a.y2 - a.y1)}" rx="2" class="c-mask"/>
        <rect x="${a.x}" y="${a.y1}" width="${a.w}" height="${Math.max(8, a.y2 - a.y1)}" rx="2" class="${componentFill[TYPE_FILL[a.type] || 'backend'] || 'c-backend'}" stroke-width="1"/>`;
}

function arrowAttrs(m) {
  const dash = m.line === 'dashed' ? ' stroke-dasharray="5,4"' : '';
  const marker = m.head === 'open' ? 'seq-open' : 'arrowhead';
  return { dash, marker };
}

function messageNumber(m, x) {
  if (m.number == null) return '';
  return `        <circle cx="${x}" cy="${m.self ? m.y1 - 6 : m.y1}" r="8" class="c-mask"/>
        <circle cx="${x}" cy="${m.self ? m.y1 - 6 : m.y1}" r="8" class="c-lane" stroke-width="1"/>
        <text x="${x}" y="${(m.self ? m.y1 - 6 : m.y1) + 3}" class="t-muted" font-size="8" text-anchor="middle">${m.number}</text>`;
}

function renderMessage(m) {
  const { dash, marker } = arrowAttrs(m);
  if (m.self) {
    const x = m.x1; const w = m.w; const y = m.y1; const h = m.h;
    const labelX = x + w + 8;
    const num = m.number != null ? messageNumber(m, x - 12) : '';
    return `        <path d="M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + h} L ${x + 1} ${y + h}" class="a-default" fill="none" stroke-width="1.3"${dash} marker-end="url(#${marker})"/>
        <text x="${labelX}" y="${y + h / 2 + 3}" class="t-primary" font-size="10">${esc(m.label)}</text>${num}`;
  }
  const cx = (m.x1 + m.x2) / 2;
  const labelW = Math.max(20, Math.ceil(textUnits(m.label) * 6.0) + 12);
  const numX = m.dir > 0 ? m.x1 + 12 : m.x1 - 12;
  const num = messageNumber(m, numX);
  const labelBox = m.label
    ? `        <rect x="${cx - labelW / 2}" y="${m.y1 - 20}" width="${labelW}" height="15" rx="3" class="c-mask"/>
        <text x="${cx}" y="${m.y1 - 9}" class="t-primary" font-size="10" text-anchor="middle">${esc(m.label)}</text>`
    : '';
  return `        <path d="M ${m.x1} ${m.y1} L ${m.x2} ${m.y2}" class="a-default" stroke-width="1.4"${dash} marker-end="url(#${marker})"/>
${labelBox}${num}`;
}

function renderNote(n) {
  const fold = 9;
  const x = n.x; const y = n.y; const w = n.w; const h = n.h;
  return `        <path d="M ${x} ${y} L ${x + w - fold} ${y} L ${x + w} ${y + fold} L ${x + w} ${y + h} L ${x} ${y + h} Z" class="c-mask"/>
        <path d="M ${x} ${y} L ${x + w - fold} ${y} L ${x + w} ${y + fold} L ${x + w} ${y + h} L ${x} ${y + h} Z" class="c-lane" stroke-width="1"/>
        <path d="M ${x + w - fold} ${y} L ${x + w - fold} ${y + fold} L ${x + w} ${y + fold}" class="a-default" fill="none" stroke-width="0.8"/>
        <text x="${x + w / 2}" y="${y + h / 2 + 3}" class="t-muted" font-size="9.5" text-anchor="middle">${esc(n.text)}</text>`;
}

const fragTabW = (f) => Math.max(34, (FRAG_TITLE[f.op] || f.op).length * 6 + 18);

// Box + branch dividers — drawn BEHIND lifelines/messages.
function renderFragmentBox(f) {
  const branchLines = (f.branches || []).map((b) =>
    `        <path d="M ${f.x} ${b.y} L ${f.x + f.w} ${b.y}" class="a-default" stroke-width="0.8" stroke-dasharray="4,3"/>`).join('\n');
  return `        <rect x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" rx="4" class="c-lane" stroke-width="1.2"/>
${branchLines}`;
}

// Operator tab + guard + else labels — drawn IN FRONT so the activation bars
// and messages never paint over the operand text.
function renderFragmentLabel(f) {
  const tabW = fragTabW(f);
  const tabH = 16;
  const guard = f.label ? `[${f.label}]` : '';
  const gx = f.x + tabW + 14;
  const gw = Math.ceil(textUnits(guard) * 5.8) + 6;
  const guardEl = guard
    ? `        <rect x="${gx - 3}" y="${f.y + 2}" width="${gw}" height="13" class="c-mask"/>
        <text x="${gx}" y="${f.y + tabH - 4}" class="t-dim" font-size="9.5" font-weight="600">${esc(guard)}</text>`
    : '';
  const branchLabels = (f.branches || []).map((b) => {
    const bw = Math.ceil(textUnits(b.label) * 5.4) + 14;
    return `        <rect x="${f.x + tabW + 9}" y="${b.y - 13}" width="${bw}" height="13" class="c-mask"/>
        <text x="${f.x + tabW + 12}" y="${b.y - 4}" class="t-dim" font-size="9" font-style="italic">[${esc(b.label)}]</text>`;
  }).join('\n');
  return `        <path d="M ${f.x} ${f.y} L ${f.x + tabW} ${f.y} L ${f.x + tabW} ${f.y + tabH - 5} L ${f.x + tabW - 6} ${f.y + tabH} L ${f.x} ${f.y + tabH} Z" class="c-mask"/>
        <path d="M ${f.x} ${f.y} L ${f.x + tabW} ${f.y} L ${f.x + tabW} ${f.y + tabH - 5} L ${f.x + tabW - 6} ${f.y + tabH} L ${f.x} ${f.y + tabH} Z" class="a-default" fill="none" stroke-width="1.1"/>
        <text x="${f.x + 7}" y="${f.y + tabH - 4}" class="t-primary" font-size="9.5" font-weight="700">${esc(FRAG_TITLE[f.op] || f.op)}</text>
${guardEl}
${branchLabels}`;
}

function openMarker() {
  return `          <marker id="seq-open" markerWidth="13" markerHeight="10" refX="10" refY="5" orient="auto">
            <path d="M1 1 L11 5 L1 9" fill="none" stroke="#64748b" stroke-width="1.4"/>
          </marker>`;
}

export function renderSvg(scene, ir) {
  const vbx = Math.min(0, scene.minX || 0);
  const W = scene.viewBox[0] - vbx;
  const H = scene.viewBox[1];
  const title = scene.title
    ? `        <text x="${(vbx + W) / 2}" y="34" class="t-primary" font-size="15" font-weight="700" text-anchor="middle">${esc(scene.title)}</text>`
    : '';
  return `      <svg viewBox="${vbx} 0 ${W} ${H}" role="img" aria-label="${esc((scene.title || 'Sequence') + ' (sequence diagram)')}">
${renderDefinitions().replace('</defs>', openMarker() + '\n        </defs>')}

        <rect x="${vbx}" width="${W}" height="${H}" fill="url(#grid)" />
${title}

        <!-- Fragment boxes (behind everything) -->
${scene.fragments.map(renderFragmentBox).join('\n\n')}

        <!-- Lifelines -->
${scene.lifelines.map(renderLifeline).join('\n')}

        <!-- Activation bars -->
${scene.activations.map(renderActivation).join('\n')}

        <!-- Messages -->
${scene.messages.map(renderMessage).join('\n\n')}

        <!-- Notes -->
${scene.notes.map(renderNote).join('\n\n')}

        <!-- Fragment labels (in front, never occluded) -->
${scene.fragments.map(renderFragmentLabel).join('\n\n')}

        <!-- Participants (heads + feet) -->
${scene.participants.map(renderParticipant).join('\n\n')}
${scene.participants.map((p) => renderFootHead(p, scene.lifelineBottom)).join('\n\n')}
      </svg>`;
}

// ---- CLI --------------------------------------------------------------------
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const skillRoot = path.resolve(__dirname, '../..');
  const inputPath = path.resolve(process.argv[2] || path.join(skillRoot, 'examples', 'auth-flow.seq'));
  const text = fs.readFileSync(inputPath, 'utf8');
  const ir = parse(text);
  const scene = layoutSequence(ir);
  const template = fs.readFileSync(path.join(skillRoot, 'assets/template.html'), 'utf8');
  const outPath = path.resolve(process.cwd(), process.argv[3] || `${path.basename(inputPath).replace(/\.seq$/, '')}.html`);
  const html = applyTemplate(template, {
    title: ir.meta.title || 'Sequence diagram',
    subtitle: '',
    footer: 'Sequence diagram &bull; Built with Archify<span class="no-print"> &bull; Press <kbd>T</kbd> for theme and <kbd>E</kbd> for export</span>',
    svg: renderSvg(scene, ir),
    cards: '    <div class="cards"></div>',
  });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, html);
  console.log(outPath);
}
