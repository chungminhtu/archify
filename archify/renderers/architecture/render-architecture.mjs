import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { esc, renderDefinitions, textUnits } from '../shared/utils.mjs';
import { loadDiagram, writeDiagram, svgRootAttrs } from '../shared/cli.mjs';
import {
  asArray,
  isFinitePoint,
  rectsOverlap,
  anchor,
  defaultFromSide,
  defaultToSide,
  chosenSide,
  polylinePath,
  roundedPath,
  labelPoint,
  componentFill,
  componentText,
  arrowClassMap,
  variantAccent,
} from '../shared/geometry.mjs';

import { autoLayout, autoSize, routeConnections } from './auto-layout.mjs';
import { editorBlock } from './editor-script.mjs';
import { resolveLogos } from './icon-resolver.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { diagram: loaded, template, outPath } = await loadDiagram({
  rendererDir: __dirname,
  diagramType: 'architecture',
  defaultExample: 'web-app.architecture.json',
});

import { elkLayout } from './elk-adapter.mjs';

// Auto layout kicks in when asked for explicitly, or when any component has
// no pos — hand-placed and generated diagrams share everything downstream.
// ELK (layered + orthogonal routing, crossing minimization) is preferred;
// the home-grown heuristic engine is the no-dependency fallback.
const wantsAuto = loaded.meta?.layout === 'auto'
  || asArray(loaded.components).some((c) => !Array.isArray(c.pos));
const arch = wantsAuto ? ((await elkLayout(loaded)) || autoLayout(loaded)) : routeConnections(loaded);

// Typography / line-weight knobs (set font 1.2 / set stroke 2 in .arch).
const FS = Number(arch.meta?.font) > 0 ? Number(arch.meta.font) : 1;
const SW = Number(arch.meta?.stroke) > 0 ? Number(arch.meta.stroke) : 1;
const IS = Number(arch.meta?.icon) > 0 ? Number(arch.meta.icon) : 1;
const BW = Number(arch.meta?.border) > 0 ? Number(arch.meta.border) : 1;
const fz = (base) => +(base * FS).toFixed(1);
const ICON = Math.round(12 * IS);

// Inline-markdown -> tspans: **bold**, *italic*, `code`. Multi-line text comes
// in as separate bullets; this handles emphasis inside one line.
function mdSpans(text) {
  const out = [];
  const re = /(\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`)/g;
  let last = 0;
  let m;
  while ((m = re.exec(String(text))) !== null) {
    if (m.index > last) out.push(esc(text.slice(last, m.index)));
    if (m[2] !== undefined) out.push(`<tspan font-weight="700">${esc(m[2])}</tspan>`);
    else if (m[3] !== undefined) out.push(`<tspan font-style="italic">${esc(m[3])}</tspan>`);
    else out.push(`<tspan class="t-frontend">${esc(m[4])}</tspan>`);
    last = m.index + m[1].length;
  }
  out.push(esc(String(text).slice(last)));
  return out.join('');
}

const layout = {
  defaultW: 120,
  defaultH: 60,
  margin: 40,
  // Boundary padding — the 30/50 rule that was a hand-arithmetic footgun
  // (CHANGELOG v2.2.1): 30px on top/left/right, plus 20px extra at the bottom.
  boundaryPad: 30,
  boundaryExtraBottom: 20,
  legendH: 28,
};

// ---- Measure components from free coordinates --------------------------------
function measureComponent(c) {
  const [x, y] = Array.isArray(c.pos) ? c.pos : [NaN, NaN];
  // Components with bullets self-size so the feature list always fits, even
  // when the diagram is otherwise hand-placed.
  const fallback = asArray(c.bullets).length ? autoSize(c, FS) : [layout.defaultW, layout.defaultH];
  const [w, h] = Array.isArray(c.size) ? c.size : fallback;
  return { ...c, x, y, width: w, height: h, cx: x + w / 2, cy: y + h / 2 };
}

const components = new Map(asArray(arch.components).map((c) => [c.id, measureComponent(c)]));
const { defs: logoDefs, hrefById: logoHrefs } = await resolveLogos(arch.components);
const iconHref = (c) => logoHrefs.get(c.id) || `#ai-${c.type}`;

// ---- Boundaries computed from the `wraps` id list ---------------------------
function boundaryRect(boundary) {
  const members = asArray(boundary.wraps).map((id) => components.get(id)).filter(Boolean);
  if (!members.length) return null;
  const minX = Math.min(...members.map((m) => m.x));
  const minY = Math.min(...members.map((m) => m.y));
  const maxX = Math.max(...members.map((m) => m.x + m.width));
  const maxY = Math.max(...members.map((m) => m.y + m.height));
  const pad = boundary.pad ?? layout.boundaryPad;
  return {
    ...boundary,
    x: minX - pad,
    y: minY - pad,
    width: maxX - minX + pad * 2,
    height: maxY - minY + pad + layout.boundaryExtraBottom,
  };
}

const boundaries = asArray(arch.boundaries).map(boundaryRect).filter(Boolean);

// ---- Auto viewBox: fit all geometry + a legend row --------------------------
function autoViewBox() {
  let maxX = 0;
  let maxY = 0;
  for (const c of components.values()) {
    maxX = Math.max(maxX, c.x + c.width);
    maxY = Math.max(maxY, c.y + c.height);
  }
  for (const b of boundaries) {
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  return [
    Math.ceil(maxX + layout.margin),
    Math.ceil(maxY + layout.margin + layout.legendH),
  ];
}

const viewBox = arch.meta?.viewBox || autoViewBox();
const legendY = () => viewBox[1] - 16;

// ---- Validation: mechanical correctness, never layout taste -----------------
function validateArchitecture() {
  const problems = [];
  if (arch.schema_version !== 1) problems.push('Architecture files must set "schema_version": 1.');
  if (arch.diagram_type !== 'architecture') problems.push('Architecture files must set "diagram_type": "architecture".');
  if (!arch.meta?.title) problems.push('Architecture files must include meta.title.');
  if (!Array.isArray(arch.components) || arch.components.length < 1) {
    problems.push('Architecture diagrams need at least one component.');
  }
  if (arch.connections !== undefined && !Array.isArray(arch.connections)) problems.push('Architecture "connections" must be an array.');
  if (arch.boundaries !== undefined && !Array.isArray(arch.boundaries)) problems.push('Architecture "boundaries" must be an array.');
  if (arch.cards !== undefined && !Array.isArray(arch.cards)) problems.push('Architecture "cards" must be an array.');
  if (components.size !== asArray(arch.components).length) problems.push('Component ids must be unique.');
  if (problems.length) {
    throw new Error(`Architecture layout validation failed:\n- ${problems.join('\n- ')}`);
  }

  for (const c of components.values()) {
    if (!isFinitePoint(c.x, c.y, c.width, c.height)) {
      problems.push(`Component "${c.id}" has non-finite pos/size — pos and size must be [number, number].`);
      continue;
    }
    if (c.x < 0 || c.y < 0 || c.x + c.width > viewBox[0] || c.y + c.height > viewBox[1]) {
      problems.push(`Component "${c.id}" falls outside the viewBox ${viewBox[0]}x${viewBox[1]} — adjust pos/size or set a larger meta.viewBox.`);
    }
    const estLabelW = textUnits(c.label) * 6.6;
    if (estLabelW > c.width + 8) {
      problems.push(`Label "${c.label}" (~${Math.round(estLabelW)}px) is wider than component "${c.id}" (${c.width}px) — shorten the label, move detail to sublabel, or widen size.`);
    }
  }

  // Component overlap — the highest-traffic hand-placement failure mode.
  const list = [...components.values()];
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      if (rectsOverlap(list[i], list[j], 8)) {
        problems.push(`Components "${list[i].id}" and "${list[j].id}" are less than 8px apart — move one or shrink its size.`);
      }
    }
  }

  // Boundaries: every wrapped id must exist; the computed box must stay in view.
  for (const boundary of asArray(arch.boundaries)) {
    for (const id of asArray(boundary.wraps)) {
      if (!components.has(id)) problems.push(`Boundary "${boundary.label}" wraps unknown component "${id}".`);
    }
  }
  for (const b of boundaries) {
    if (b.x < 0 || b.y < 0 || b.x + b.width > viewBox[0] || b.y + b.height > viewBox[1]) {
      problems.push(`Boundary "${b.label}" extends outside the viewBox — its members sit too close to the canvas edge; add margin or enlarge meta.viewBox.`);
    }
  }

  for (const conn of asArray(arch.connections)) {
    if (!components.has(conn.from)) problems.push(`Connection "${conn.label || conn.from}" references unknown source "${conn.from}".`);
    if (!components.has(conn.to)) problems.push(`Connection "${conn.label || conn.to}" references unknown target "${conn.to}".`);
    if (components.has(conn.from) && components.has(conn.to)) {
      const routed = pathFor(conn);
      const [start, end] = [routed.points[0], routed.points[routed.points.length - 1]];
      const distance = Math.hypot(end[0] - start[0], end[1] - start[1]);
      if (distance < 24) problems.push(`Connection "${conn.label || `${conn.from}->${conn.to}`}" is too short (${Math.round(distance)}px; minimum 24px) — place its components farther apart.`);
    }
  }

  // Connection labels must not land on top of components.
  const labelRects = [];
  for (const conn of asArray(arch.connections)) {
    if (!conn.label || !components.has(conn.from) || !components.has(conn.to)) continue;
    const [lx, ly] = labelPoint(conn, pathFor(conn).points);
    const w = Math.max(30, textUnits(conn.label) * 4.8 + 10);
    labelRects.push({ label: conn.label, x: lx - w / 2, y: ly - 10, width: w, height: 14 });
  }
  for (const rect of labelRects) {
    for (const c of components.values()) {
      if (rectsOverlap(rect, c, -2)) {
        problems.push(`Label "${rect.label}" overlaps component "${c.id}" — adjust labelDx/labelDy/labelSegment or set labelAt.`);
      }
    }
  }

  if (problems.length) {
    throw new Error(`Architecture layout validation failed:\n- ${problems.join('\n- ')}`);
  }
}

// ---- Connection routing ------------------------------------------------------
function routeVia(conn, from, to, start, end) {
  if (conn.via) return conn.via;
  switch (conn.route || 'auto') {
    case 'straight':
      return [];
    case 'orthogonal-h': {
      const midX = (start[0] + end[0]) / 2;
      return [[midX, start[1]], [midX, end[1]]];
    }
    case 'orthogonal-v': {
      const midY = (start[1] + end[1]) / 2;
      return [[start[0], midY], [end[0], midY]];
    }
    case 'auto':
    default: {
      // Direct line unless the anchors are clearly orthogonal-friendly.
      if (Math.abs(start[0] - end[0]) < 4 || Math.abs(start[1] - end[1]) < 4) return [];
      const midX = (start[0] + end[0]) / 2;
      return [[midX, start[1]], [midX, end[1]]];
    }
  }
}

const pathCache = new Map();
function pathFor(conn) {
  if (pathCache.has(conn)) return pathCache.get(conn);
  // Pre-routed polyline (ELK emits exact port positions) — draw verbatim.
  if (Array.isArray(conn.points) && conn.points.length >= 2) {
    const routed = { d: roundedPath(conn.points, 6), points: conn.points };
    pathCache.set(conn, routed);
    return routed;
  }
  const from = components.get(conn.from);
  const to = components.get(conn.to);
  const start = anchor(from, chosenSide(conn.fromSide, defaultFromSide(from, to)));
  const end = anchor(to, chosenSide(conn.toSide, defaultToSide(from, to)));
  const points = [start, ...routeVia(conn, from, to, start, end), end];
  const routed = { d: roundedPath(points, 8), points };
  pathCache.set(conn, routed);
  return routed;
}


// Inline icon glyphs (solid silhouettes, fill via t-<type> accent classes) —
// no external icon font/CDN so generated HTML stays self-contained.
const ICON_DEFS = `        <symbol id="ai-frontend" viewBox="0 0 12 12"><path d="M1 1.5h10v6.5H1z M4.5 9.5h3V11h-3z"/></symbol>
        <symbol id="ai-backend" viewBox="0 0 12 12"><path fill-rule="evenodd" d="M5 1h2l.3 1.4 1.2.5 1.2-.8 1.4 1.4-.8 1.2.5 1.2L12 6.2V7l-1.4.3-.5 1.2.8 1.2-1.4 1.4-1.2-.8-1.2.5L7 12H5l-.3-1.4-1.2-.5-1.2.8L.9 9.5l.8-1.2-.5-1.2L0 6.8V6l1.4-.3.5-1.2-.8-1.2L2.5 1.9l1.2.8 1.2-.5L5 1zm1 3.4A1.6 1.6 0 1 0 6 7.6 1.6 1.6 0 0 0 6 4.4z"/></symbol>
        <symbol id="ai-database" viewBox="0 0 12 12"><path d="M6 .8c2.6 0 4.6.8 4.6 1.9v6.6c0 1.1-2 1.9-4.6 1.9s-4.6-.8-4.6-1.9V2.7C1.4 1.6 3.4.8 6 .8zm4.6 4c-.8.7-2.6 1.1-4.6 1.1S2.2 5.5 1.4 4.8"/></symbol>
        <symbol id="ai-security" viewBox="0 0 12 12"><path d="M6 .6 10.8 2.5v3.8c0 2.7-2.6 4.5-4.8 5.1C3.8 10.8 1.2 9 1.2 6.3V2.5z"/></symbol>
        <symbol id="ai-messagebus" viewBox="0 0 12 12"><path d="M.8 3.4h5.4V1.2L10.8 5 6.2 8.8V6.6H.8z M2 9.6h7v1.2H2z"/></symbol>
        <symbol id="ai-cloud" viewBox="0 0 12 12"><path d="M3.4 9.8a2.6 2.6 0 0 1-.3-5.2 3.2 3.2 0 0 1 6.2-.6 2.4 2.4 0 0 1-.4 4.8z"/></symbol>
        <symbol id="ai-external" viewBox="0 0 12 12"><path d="M6 1.2a2.3 2.3 0 1 1 0 4.6 2.3 2.3 0 0 1 0-4.6zM1.4 11c0-2.5 2.1-4 4.6-4s4.6 1.5 4.6 4z"/></symbol>`;

// ---- Rendering ---------------------------------------------------------------
function renderBoundary(b, index) {
  const cls = b.kind === 'security-group' ? 'c-security-group' : 'c-region';
  const labelCls = b.kind === 'security-group' ? 't-security' : 't-cloud';
  const rx = b.kind === 'security-group' ? 8 : 12;
  const icon = b.kind === 'security-group' ? 'ai-security' : 'ai-cloud';
  return `        <g data-boundary="${index}">
        <rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="${rx}" class="${cls}" stroke-width="1"/>
        <use href="#${icon}" x="${b.x + 9}" y="${b.y + 9}" width="10" height="10" class="${labelCls}"/>
        <text x="${b.x + 23}" y="${b.y + 18}" class="${labelCls}" font-size="${fz(9)}" font-weight="600">${esc(b.label)}</text>
        </g>`;
}

function renderConnectionPath(conn, index) {
  const [cls, marker] = arrowClassMap[conn.variant || 'default'] || arrowClassMap.default;
  const routed = pathFor(conn);
  const strokeWidth = (conn.width || (conn.variant === 'emphasis' ? 1.8 : 1.5)) * SW;
  let dot = '';
  if (arch.meta?.animate) {
    // SMIL flow dot riding the connection — works in every browser, ships
    // inside the SVG export, pausable via svg.pauseAnimations().
    let len = 0;
    const pts = routed.points;
    for (let i = 0; i < pts.length - 1; i += 1) {
      len += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
    }
    const dur = Math.min(14, Math.max(2.5, len / 130)).toFixed(1);
    const [, dotMarker] = arrowClassMap[conn.variant || 'default'] || arrowClassMap.default;
    dot = `\n        <circle r="${(conn.variant === 'emphasis' ? 3.4 : 2.6) * SW}" class="m-${(conn.variant || 'default') === 'default' ? 'default' : conn.variant}" opacity="0.9">
          <animateMotion dur="${dur}s" repeatCount="indefinite" path="${routed.d.replace(/^M /, 'M ').replace(/"/g, '')}"/>
        </circle>`;
  }
  return `        <path d="${routed.d}" class="${cls}" stroke-width="${strokeWidth}" marker-end="url(#${marker})" data-conn="${index}"${conn.hidden ? ' display="none"' : ''}/>${dot}`;
}

function renderConnectionLabel(conn, index) {
  if (!conn.label && !conn.perm) return '';
  const [lx, ly] = labelPoint(conn, pathFor(conn).points);
  const w = Math.max(30, textUnits(conn.label || conn.perm) * 4.8 + 10);
  const permH = conn.perm ? 12 : 0;
  const parts = [`        <g data-connlabel="${index}"${conn.hidden ? ' display="none"' : ''}>`,
    `        <rect x="${lx - w / 2}" y="${ly - 10}" width="${w}" height="${14 + permH}" rx="3" class="c-mask"/>`];
  if (conn.label) {
    parts.push(`        <text x="${lx}" y="${ly}" class="${variantAccent(conn.variant)}" font-size="${fz(8)}" text-anchor="middle">${mdSpans(conn.label)}</text>`);
  }
  if (conn.perm) {
    // Permission annotation — the thing mermaid/C4 have no slot for.
    parts.push(`        <text x="${lx}" y="${ly + (conn.label ? 11 : 0)}" class="t-security" font-size="${fz(7)}" text-anchor="middle">&#128274; ${esc(conn.perm)}</text>`);
  }
  parts.push('        </g>');
  return parts.join('\n');
}

function renderComponent(c) {
  const fill = componentFill[c.type] || 'c-external';
  const accent = componentText[c.type] || 't-muted';
  const cx = c.cx;
  const bullets = asArray(c.bullets);
  if (bullets.length) return renderFeatureComponent(c, fill, accent, bullets);
  const hasSub = c.sublabel != null && c.sublabel !== '';
  const labelY = hasSub ? c.y + c.height / 2 - 2 : c.y + c.height / 2 + 4;
  const tx = c.x + 30;
  const sub = hasSub
    ? `\n        <text x="${tx}" y="${c.y + c.height / 2 + 12}" class="t-muted" font-size="${fz(9)}">${esc(c.sublabel)}</text>`
    : '';
  const tag = c.tag
    ? `\n        <text x="${cx}" y="${c.y + c.height - 8}" class="${accent}" font-size="${fz(7)}" text-anchor="middle">${esc(c.tag)}</text>`
    : '';
  return `        <rect x="${c.x}" y="${c.y}" width="${c.width}" height="${c.height}" rx="6" class="c-mask"/>
        <rect x="${c.x}" y="${c.y}" width="${c.width}" height="${c.height}" rx="6" class="${fill}" stroke-width="${1.5 * BW}"/>
        <use href="${iconHref(c)}" x="${c.x + 11}" y="${c.y + c.height / 2 - 11}" width="${ICON}" height="${ICON}" class="${accent}"/>
        <text x="${tx}" y="${labelY}" class="t-primary" font-size="${fz(11)}" font-weight="600">${esc(c.label)}</text>${sub}${tag}`;
}

// Feature-card variant: title + accent sublabel + left-aligned bullet list.
// Used whenever a component declares `bullets` — turns the box from a plain
// node into a capability showcase.
function renderFeatureComponent(c, fill, accent, bullets) {
  const parts = [
    `        <rect x="${c.x}" y="${c.y}" width="${c.width}" height="${c.height}" rx="8" class="c-mask"/>`,
    `        <rect x="${c.x}" y="${c.y}" width="${c.width}" height="${c.height}" rx="8" class="${fill}" stroke-width="${1.5 * BW}"/>`,
    `        <use href="${iconHref(c)}" x="${c.x + 11}" y="${c.y + 10}" width="${ICON}" height="${ICON}" class="${accent}"/>`,
    `        <text x="${c.x + 17 + ICON}" y="${c.y + 19}" class="t-primary" font-size="${fz(11.5)}" font-weight="600">${mdSpans(c.label)}</text>`,
  ];
  if (c.sublabel) {
    parts.push(`        <text x="${c.x + 17 + ICON}" y="${c.y + 33}" class="${accent}" font-size="${fz(8.5)}">${mdSpans(c.sublabel)}</text>`);
  }
  let by = c.y + Math.round(50 * FS);
  for (const b of bullets) {
    parts.push(`        <text x="${c.x + 12}" y="${by}" class="t-muted" font-size="${fz(8)}">&#8226; ${mdSpans(b)}</text>`);
    by += Math.round(14 * FS);
  }
  if (c.tag) {
    parts.push(`        <text x="${c.cx}" y="${c.y + c.height - 7}" class="${accent}" font-size="${fz(7)}" text-anchor="middle">${esc(c.tag)}</text>`);
  }
  return parts.join('\n');
}

// Auto legend: one swatch per component type actually used, left to right.
const TYPE_LABELS = {
  frontend: 'Frontend', backend: 'Backend', database: 'Database', cloud: 'Cloud',
  security: 'Security', messagebus: 'Message bus', external: 'External',
};
function renderLegend() {
  const used = [];
  const seen = new Set();
  for (const c of components.values()) {
    if (!seen.has(c.type)) { seen.add(c.type); used.push(c.type); }
  }
  const y = legendY();
  let x = layout.margin;
  const parts = [`        <text x="${x}" y="${y - 13}" class="t-primary" font-size="${fz(9)}" font-weight="600">Legend</text>`];
  for (const type of used) {
    parts.push(`        <rect x="${x}" y="${y - 8}" width="14" height="9" rx="2" class="${componentFill[type] || 'c-external'}" stroke-width="1"/>`);
    parts.push(`        <text x="${x + 20}" y="${y}" class="t-muted" font-size="${fz(8)}">${TYPE_LABELS[type] || type}</text>`);
    x += 30 + (textUnits(TYPE_LABELS[type] || type) * 5 + 28);
  }
  return parts.join('\n');
}

function renderSvg() {
  // Title band lives in negative-y space so exports carry title + subtitle
  // without shifting any content/editor coordinates.
  const titleH = Math.round(60 * Math.max(1, FS));
  const titleBlock = `        <text x="40" y="${-titleH + 26}" class="t-primary" font-size="${fz(16)}" font-weight="700">${esc(arch.meta.title)}</text>`
    + (arch.meta.subtitle ? `\n        <text x="40" y="${-titleH + 44}" class="t-muted" font-size="${fz(9.5)}">${esc(arch.meta.subtitle)}</text>` : '');
  return `      <svg viewBox="0 ${-titleH} ${viewBox[0]} ${viewBox[1] + titleH}" ${svgRootAttrs(arch.meta, 'architecture diagram')}>
${titleBlock}
${renderDefinitions()}
${ICON_DEFS}
${logoDefs}

        <!-- Background Grid -->
        <rect width="100%" height="100%" fill="url(#grid)" />

        <!-- Boundaries (behind everything) -->
${boundaries.map((b, i) => renderBoundary(b, i)).join('\n\n')}

        <!-- Connection paths (before components for correct z-order) -->
${asArray(arch.connections).map((c, i) => renderConnectionPath(c, i)).join('\n')}

        <!-- Components -->
${[...components.values()].map((c) => `        <g data-comp="${esc(c.id)}"${c.hidden ? ' display="none"' : ''}>\n${renderComponent(c)}\n        </g>`).join('\n\n')}

        <!-- Connection labels -->
${asArray(arch.connections).map((c, i) => renderConnectionLabel(c, i)).join('\n')}

        <!-- Legend -->
${renderLegend()}
      </svg>`;
}

validateArchitecture();
// Strip DOM references and write geometry back so the embedded IR matches
// what was drawn (pos/size/points all resolved).
const irForEditor = { ...arch, components: asArray(arch.components).map((c) => ({ ...c })) };
writeDiagram({
  outPath,
  template,
  meta: arch.meta,
  footerLabel: 'Architecture diagram',
  svg: renderSvg() + editorBlock(irForEditor),
  cards: arch.cards,
});

// meta.theme picks the default theme for first paint; the toolbar toggle and
// a saved user preference still win afterwards.
if (arch.meta?.theme === 'light' || arch.meta?.theme === 'dark') {
  const fs = await import('node:fs');
  let html = fs.readFileSync(outPath, 'utf8');
  html = html.replace('<html lang="en" data-theme="dark">', `<html lang="en" data-theme="${arch.meta.theme}">`);
  html = html.split("window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'")
    .join(`'${arch.meta.theme}'`);
  fs.writeFileSync(outPath, html);
}
