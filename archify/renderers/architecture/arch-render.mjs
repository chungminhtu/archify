// arch-render — pure SVG renderer for a LAID-OUT architecture IR.
//
// Takes an arch whose components already carry pos/size (from auto-layout's
// autoLayout) and connections carry via/fromSide/toSide (or an explicit points
// polyline), and returns the inner `<svg>…</svg>` markup. No ELK, no
// simple-icons, no CLI — just the draw. Dual-use: imported by node, and
// concatenated (import-stripped) into the unified studio's browser bundle, so
// the same renderer runs live in the browser.

import { esc, textUnits, renderDefinitions } from '../shared/utils.mjs';
import {
  asArray, anchor, componentFill, componentText, arrowClassMap, roundedPath,
  variantAccent, chosenSide, defaultFromSide, defaultToSide, labelPoint,
} from '../shared/geometry.mjs';

const ICON_DEFS = `        <symbol id="ai-frontend" viewBox="0 0 12 12"><path d="M1 1.5h10v6.5H1z M4.5 9.5h3V11h-3z"/></symbol>
        <symbol id="ai-backend" viewBox="0 0 12 12"><path fill-rule="evenodd" d="M5 1h2l.3 1.4 1.2.5 1.2-.8 1.4 1.4-.8 1.2.5 1.2L12 6.2V7l-1.4.3-.5 1.2.8 1.2-1.4 1.4-1.2-.8-1.2.5L7 12H5l-.3-1.4-1.2-.5-1.2.8L.9 9.5l.8-1.2-.5-1.2L0 6.8V6l1.4-.3.5-1.2-.8-1.2L2.5 1.9l1.2.8 1.2-.5L5 1zm1 3.4A1.6 1.6 0 1 0 6 7.6 1.6 1.6 0 0 0 6 4.4z"/></symbol>
        <symbol id="ai-database" viewBox="0 0 12 12"><path d="M6 .8c2.6 0 4.6.8 4.6 1.9v6.6c0 1.1-2 1.9-4.6 1.9s-4.6-.8-4.6-1.9V2.7C1.4 1.6 3.4.8 6 .8zm4.6 4c-.8.7-2.6 1.1-4.6 1.1S2.2 5.5 1.4 4.8"/></symbol>
        <symbol id="ai-security" viewBox="0 0 12 12"><path d="M6 .6 10.8 2.5v3.8c0 2.7-2.6 4.5-4.8 5.1C3.8 10.8 1.2 9 1.2 6.3V2.5z"/></symbol>
        <symbol id="ai-messagebus" viewBox="0 0 12 12"><path d="M.8 3.4h5.4V1.2L10.8 5 6.2 8.8V6.6H.8z M2 9.6h7v1.2H2z"/></symbol>
        <symbol id="ai-cloud" viewBox="0 0 12 12"><path d="M3.4 9.8a2.6 2.6 0 0 1-.3-5.2 3.2 3.2 0 0 1 6.2-.6 2.4 2.4 0 0 1-.4 4.8z"/></symbol>
        <symbol id="ai-external" viewBox="0 0 12 12"><path d="M6 1.2a2.3 2.3 0 1 1 0 4.6 2.3 2.3 0 0 1 0-4.6zM1.4 11c0-2.5 2.1-4 4.6-4s4.6 1.5 4.6 4z"/></symbol>`;
const TYPE_LABELS = { frontend: 'Frontend', backend: 'Backend', database: 'Database', cloud: 'Cloud', security: 'Security', messagebus: 'Message bus', external: 'External' };
const ARL = { margin: 40, legendH: 44, bPad: 18, bExtra: 16 };

// minimal markdown: **bold**, *italic*, `code` -> styled tspans (escaped)
function mdSpans(text) {
  const src = String(text == null ? '' : text);
  const re = /(\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`)/g;
  let out = ''; let last = 0; let m;
  while ((m = re.exec(src)) !== null) {
    if (m.index > last) out += esc(src.slice(last, m.index));
    if (m[2] !== undefined) out += `<tspan font-weight="700">${esc(m[2])}</tspan>`;
    else if (m[3] !== undefined) out += `<tspan font-style="italic">${esc(m[3])}</tspan>`;
    else out += `<tspan class="t-frontend">${esc(m[4])}</tspan>`;
    last = m.index + m[1].length;
  }
  out += esc(src.slice(last));
  return out;
}
function iconHref(c) { return '#ai-' + (c.type || 'external'); }

export function renderArchSvg(arch) {
  const comps = asArray(arch.components).map((c) => {
    const pos = Array.isArray(c.pos) ? c.pos : [0, 0];
    const size = Array.isArray(c.size) ? c.size : [130, 60];
    return { ...c, x: pos[0], y: pos[1], width: size[0], height: size[1], cx: pos[0] + size[0] / 2, cy: pos[1] + size[1] / 2 };
  });
  const byId = new Map(comps.map((c) => [c.id, c]));

  const boundaries = asArray(arch.boundaries).map((b) => {
    const members = asArray(b.wraps).map((id) => byId.get(id)).filter(Boolean);
    if (!members.length) return null;
    const minX = Math.min(...members.map((m) => m.x));
    const minY = Math.min(...members.map((m) => m.y));
    const maxX = Math.max(...members.map((m) => m.x + m.width));
    const maxY = Math.max(...members.map((m) => m.y + m.height));
    return { ...b, x: minX - ARL.bPad, y: minY - ARL.bPad, width: maxX - minX + ARL.bPad * 2, height: maxY - minY + ARL.bPad + ARL.bExtra };
  }).filter(Boolean);

  let maxX = 0; let maxY = 0;
  comps.forEach((c) => { maxX = Math.max(maxX, c.x + c.width); maxY = Math.max(maxY, c.y + c.height); });
  boundaries.forEach((b) => { maxX = Math.max(maxX, b.x + b.width); maxY = Math.max(maxY, b.y + b.height); });
  const vbw = Math.ceil(maxX + ARL.margin);
  const vbh = Math.ceil(maxY + ARL.margin + ARL.legendH);
  const legendY = vbh - 16;

  const pathFor = (conn) => {
    if (Array.isArray(conn.points) && conn.points.length >= 2) return { points: conn.points, d: roundedPath(conn.points, 6) };
    const from = byId.get(conn.from); const to = byId.get(conn.to);
    if (!from || !to) return { points: [[0, 0], [0, 0]], d: '' };
    const start = anchor(from, chosenSide(conn.fromSide, defaultFromSide(from, to)));
    const end = anchor(to, chosenSide(conn.toSide, defaultToSide(from, to)));
    const points = [start, ...(conn.via || []), end];
    return { points, d: roundedPath(points, 8) };
  };

  const rBoundary = (b, i) => {
    const cls = b.kind === 'security-group' ? 'c-security-group' : 'c-region';
    const labelCls = b.kind === 'security-group' ? 't-security' : 't-cloud';
    const rx = b.kind === 'security-group' ? 8 : 12;
    const icon = b.kind === 'security-group' ? 'ai-security' : 'ai-cloud';
    return `        <g data-boundary="${i}">
        <rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="${rx}" class="${cls}" stroke-width="1"/>
        <use href="#${icon}" x="${b.x + 9}" y="${b.y + 9}" width="10" height="10" class="${labelCls}"/>
        <text x="${b.x + 23}" y="${b.y + 18}" class="${labelCls}" font-size="9" font-weight="600">${esc(b.label)}</text>
        </g>`;
  };

  const rPath = (conn, i) => {
    const [cls, marker] = arrowClassMap[conn.variant || 'default'] || arrowClassMap.default;
    const routed = pathFor(conn);
    if (!routed.d) return '';
    const sw = conn.variant === 'emphasis' ? 1.8 : 1.5;
    let dot = '';
    if (arch.meta && arch.meta.animate) {
      let len = 0; const pts = routed.points;
      for (let k = 0; k < pts.length - 1; k += 1) len += Math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1]);
      const dur = Math.min(14, Math.max(2.5, len / 130)).toFixed(1);
      dot = `\n        <circle r="${conn.variant === 'emphasis' ? 3.4 : 2.6}" class="m-${(conn.variant || 'default') === 'default' ? 'default' : conn.variant}" opacity="0.9"><animateMotion dur="${dur}s" repeatCount="indefinite" path="${routed.d.replace(/"/g, '')}"/></circle>`;
    }
    return `        <path d="${routed.d}" class="${cls}" stroke-width="${sw}" marker-end="url(#${marker})" data-conn="${i}"${conn.hidden ? ' display="none"' : ''}/>${dot}`;
  };

  const rLabel = (conn, i) => {
    if (!conn.label && !conn.perm) return '';
    const [lx, ly] = labelPoint(conn, pathFor(conn).points);
    const w = Math.max(30, textUnits(conn.label || conn.perm) * 4.8 + 10);
    const permH = conn.perm ? 12 : 0;
    const parts = [`        <g data-connlabel="${i}"${conn.hidden ? ' display="none"' : ''}>`,
      `        <rect x="${lx - w / 2}" y="${ly - 10}" width="${w}" height="${14 + permH}" rx="3" class="c-mask"/>`];
    if (conn.label) parts.push(`        <text x="${lx}" y="${ly}" class="${variantAccent(conn.variant)}" font-size="8" text-anchor="middle">${mdSpans(conn.label)}</text>`);
    if (conn.perm) parts.push(`        <text x="${lx}" y="${ly + (conn.label ? 11 : 0)}" class="t-security" font-size="7" text-anchor="middle">&#128274; ${esc(conn.perm)}</text>`);
    parts.push('        </g>');
    return parts.join('\n');
  };

  const rComp = (c) => {
    const fill = componentFill[c.type] || 'c-external';
    const accent = componentText[c.type] || 't-muted';
    const bullets = asArray(c.bullets);
    let body;
    if (bullets.length) {
      const parts = [
        `        <rect x="${c.x}" y="${c.y}" width="${c.width}" height="${c.height}" rx="8" class="c-mask"/>`,
        `        <rect x="${c.x}" y="${c.y}" width="${c.width}" height="${c.height}" rx="8" class="${fill}" stroke-width="1.5"/>`,
        `        <use href="${iconHref(c)}" x="${c.x + 11}" y="${c.y + 10}" width="12" height="12" class="${accent}"/>`,
        `        <text x="${c.x + 29}" y="${c.y + 19}" class="t-primary" font-size="11.5" font-weight="600">${mdSpans(c.label)}</text>`,
      ];
      if (c.sublabel) parts.push(`        <text x="${c.x + 29}" y="${c.y + 33}" class="${accent}" font-size="8.5">${mdSpans(c.sublabel)}</text>`);
      let by = c.y + 50;
      for (const b of bullets) { parts.push(`        <text x="${c.x + 12}" y="${by}" class="t-muted" font-size="8">&#8226; ${mdSpans(b)}</text>`); by += 14; }
      if (c.tag) parts.push(`        <text x="${c.cx}" y="${c.y + c.height - 7}" class="${accent}" font-size="7" text-anchor="middle">${esc(c.tag)}</text>`);
      body = parts.join('\n');
    } else {
      const hasSub = c.sublabel != null && c.sublabel !== '';
      const labelY = hasSub ? c.y + c.height / 2 - 2 : c.y + c.height / 2 + 4;
      const sub = hasSub ? `\n        <text x="${c.x + 30}" y="${c.y + c.height / 2 + 12}" class="t-muted" font-size="9">${esc(c.sublabel)}</text>` : '';
      const tag = c.tag ? `\n        <text x="${c.cx}" y="${c.y + c.height - 8}" class="${accent}" font-size="7" text-anchor="middle">${esc(c.tag)}</text>` : '';
      body = `        <rect x="${c.x}" y="${c.y}" width="${c.width}" height="${c.height}" rx="6" class="c-mask"/>
        <rect x="${c.x}" y="${c.y}" width="${c.width}" height="${c.height}" rx="6" class="${fill}" stroke-width="1.5"/>
        <use href="${iconHref(c)}" x="${c.x + 11}" y="${c.y + c.height / 2 - 11}" width="12" height="12" class="${accent}"/>
        <text x="${c.x + 30}" y="${labelY}" class="t-primary" font-size="11" font-weight="600">${esc(c.label)}</text>${sub}${tag}`;
    }
    return `        <g data-comp="${esc(c.id)}"${c.hidden ? ' display="none"' : ''}>
${body}
        </g>`;
  };

  const rLegend = () => {
    const used = []; const seen = new Set();
    comps.forEach((c) => { if (!seen.has(c.type)) { seen.add(c.type); used.push(c.type); } });
    let x = ARL.margin;
    const parts = [`        <text x="${x}" y="${legendY - 13}" class="t-primary" font-size="9" font-weight="600">Legend</text>`];
    for (const type of used) {
      parts.push(`        <rect x="${x}" y="${legendY - 8}" width="14" height="9" rx="2" class="${componentFill[type] || 'c-external'}" stroke-width="1"/>`);
      parts.push(`        <text x="${x + 20}" y="${legendY}" class="t-muted" font-size="8">${TYPE_LABELS[type] || type}</text>`);
      x += 30 + (textUnits(TYPE_LABELS[type] || type) * 5 + 28);
    }
    return parts.join('\n');
  };

  const titleH = 60;
  const title = `        <text x="40" y="${-titleH + 26}" class="t-primary" font-size="16" font-weight="700">${esc((arch.meta && arch.meta.title) || 'Architecture')}</text>`
    + (arch.meta && arch.meta.subtitle ? `\n        <text x="40" y="${-titleH + 44}" class="t-muted" font-size="9.5">${esc(arch.meta.subtitle)}</text>` : '');

  return `      <svg viewBox="0 ${-titleH} ${vbw} ${vbh + titleH}" role="img" aria-label="${esc(((arch.meta && arch.meta.title) || 'Architecture') + ' (architecture diagram)')}">
${title}
${renderDefinitions()}
${ICON_DEFS}
        <rect width="100%" height="100%" fill="url(#grid)"/>
${boundaries.map(rBoundary).join('\n\n')}
${asArray(arch.connections).map(rPath).join('\n')}
${comps.map(rComp).join('\n\n')}
${asArray(arch.connections).map(rLabel).join('\n')}
${rLegend()}
      </svg>`;
}
