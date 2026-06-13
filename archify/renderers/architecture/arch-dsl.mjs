// .arch — a minimal text DSL for architecture diagrams.
//
// Mermaid/C4 cover topology but have no first-class permission/auth notion;
// .arch edges and components carry one. Grammar (line-based, # comments):
//
//   arch "Title" ("subtitle")?
//
//   group "EDGE PLANE" {            region boundary
//   secgroup "SAFETY" {             security-group boundary
//     backend iam "iam-svc" (":50051") [bullet | bullet | bullet] {perm: admin} @ 320,420
//   }
//
//   a --> b : label [perm: scope]   default arrow
//   a ==> b : label                 emphasis (hot path)
//   a -.-> b : label                dashed (async)
//   a ~~> b : label                 security
//
//   card rose "Hard invariants" [item | item | item]
//
// Component line: <type> <id> "Label" ("sublabel")? ([bullets])? ({perm: ...})? (@ x,y)?
// `@ x,y` is a position pin — written back by the drag editor so a re-render
// reproduces the edited layout exactly.
//
// parse() returns standard architecture IR; serialize() is its inverse and is
// what the in-browser editor uses to save edits back to source.

const TYPES = new Set(['external', 'frontend', 'backend', 'database', 'cloud', 'security', 'messagebus']);
const ARROWS = [
  ['==>', 'emphasis'],
  ['-.->', 'dashed'],
  ['~~>', 'security'],
  ['-->', 'default'],
];

function stripComment(line) {
  // Respect # inside quoted strings.
  let out = '';
  let inStr = false;
  for (const ch of line) {
    if (ch === '"') inStr = !inStr;
    if (ch === '#' && !inStr) break;
    out += ch;
  }
  return out.trim();
}

// Component lines parse right-to-left: position pin, then any number of
// {perm: ...} / {icon: ...} attribute braces, bullets, sublabel, head.
function parseComponent(line) {
  let rest = line;
  const c = {};
  let m = rest.match(/\s+@\s*(-?\d+)\s*,\s*(-?\d+)$/);
  if (m) { c.pos = [Number(m[1]), Number(m[2])]; rest = rest.slice(0, m.index); }
  for (;;) {
    m = rest.match(/\s+\{hide\}$/);
    if (m) { c.hidden = true; rest = rest.slice(0, m.index); continue; }
    m = rest.match(/\s+\{(perm|icon):\s*([^}]*)\}$/);
    if (!m) break;
    if (m[1] === 'perm') c.tag = `perm: ${m[2].trim()}`;
    else c.icon = m[2].trim();
    rest = rest.slice(0, m.index);
  }
  m = rest.match(/\s+\[([^\]]*)\]$/);
  if (m) { c.bullets = m[1].split('|').map((x) => x.trim()).filter(Boolean); rest = rest.slice(0, m.index); }
  m = rest.match(/\s+\("([^"]*)"\)$/) || rest.match(/\s+\(([^()]*)\)$/);
  if (m) { c.sublabel = m[1]; rest = rest.slice(0, m.index); }
  m = rest.match(/^(\w+)\s+([A-Za-z0-9_-]+)\s+"([^"]+)"$/);
  if (!m) return null;
  c.type = m[1];
  c.id = m[2];
  c.label = m[3];
  return c;
}

export function parse(text, { output } = {}) {
  const arch = {
    schema_version: 1,
    diagram_type: 'architecture',
    meta: { title: 'Architecture', layout: 'auto' },
    components: [],
    boundaries: [],
    connections: [],
    cards: [],
  };
  if (output) arch.meta.output = output;
  let currentGroup = null;
  const errors = [];

  const lines = text.split('\n');
  for (let n = 0; n < lines.length; n += 1) {
    const line = stripComment(lines[n]);
    if (!line) continue;
    const fail = (msg) => errors.push(`line ${n + 1}: ${msg} — "${line}"`);

    // arch "Title" "subtitle"?
    let m = line.match(/^arch\s+"([^"]+)"(?:\s+"([^"]*)")?$/);
    if (m) {
      arch.meta.title = m[1];
      if (m[2]) arch.meta.subtitle = m[2];
      continue;
    }

    // set aspect|spacing|edgeStyle <value> — layout knobs
    m = line.match(/^set\s+(aspect|spacing|edgeStyle|theme|font|stroke|animate|icon|border)\s+(\S+)$/);
    if (m) {
      arch.meta[m[1]] = m[1] === 'animate' ? m[2] === 'on'
        : (m[1] === 'edgeStyle' || m[1] === 'theme') ? m[2] : Number(m[2]);
      if (m[1] !== 'edgeStyle' && m[1] !== 'theme' && m[1] !== 'animate' && !(arch.meta[m[1]] > 0)) { fail(`${m[1]} must be a positive number`); }
      continue;
    }

    // group / secgroup
    m = line.match(/^(group|secgroup)\s+"([^"]+)"\s*\{$/);
    if (m) {
      if (currentGroup) { fail('nested groups are not supported'); continue; }
      currentGroup = { kind: m[1] === 'secgroup' ? 'security-group' : 'region', label: m[2], wraps: [] };
      arch.boundaries.push(currentGroup);
      continue;
    }
    if (line === '}') {
      if (!currentGroup) { fail('unmatched "}"'); continue; }
      currentGroup = null;
      continue;
    }

    // card
    m = line.match(/^card\s+(?:(\w+)\s+)?"([^"]+)"\s+\[([^\]]*)\]$/);
    if (m) {
      arch.cards.push({
        title: m[2],
        dot: m[1] || 'emerald',
        items: m[3].split('|').map((s) => s.trim()).filter(Boolean),
      });
      continue;
    }

    // connection: a ARROW b (: label)? ([perm: ...])?
    const arrow = ARROWS.find(([sym]) => line.includes(` ${sym} `));
    if (arrow) {
      const [sym, variant] = arrow;
      m = line.match(new RegExp(
        `^([A-Za-z0-9_-]+)\\s+${sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+([A-Za-z0-9_-]+)` +
        '(?:\\s*:\\s*([^\\[@]+?))?' +
        '(?:\\s*\\[perm:\\s*([^\\]]*)\\])?' +
        '(?:\\s*(\\{hide\\}))?' +
        '(?:\\s*@\\s*((?:-?\\d+,-?\\d+\\s*)+))?$',
      ));
      if (!m) { fail('bad connection syntax'); continue; }
      const conn = { from: m[1], to: m[2] };
      if (variant !== 'default') conn.variant = variant;
      if (m[3]) conn.label = m[3].trim();
      if (m[4]) conn.perm = m[4].trim();
      if (m[5]) conn.hidden = true;
      if (m[6]) {
        // Pinned route: full polyline including both endpoints, written back
        // by the drag editor so edge shapes survive a re-render exactly.
        conn.points = m[6].trim().split(/\s+/).map((pair) => pair.split(',').map(Number));
        if (conn.points.length < 2) { fail('route pin needs at least 2 points'); continue; }
      }
      arch.connections.push(conn);
      continue;
    }

    // component
    const c = parseComponent(line);
    if (c && TYPES.has(c.type)) {
      const ordered = { id: c.id, type: c.type, label: c.label };
      if (c.sublabel !== undefined) ordered.sublabel = c.sublabel;
      if (c.bullets) ordered.bullets = c.bullets;
      if (c.tag) ordered.tag = c.tag;
      if (c.icon) ordered.icon = c.icon;
      if (c.hidden) ordered.hidden = true;
      if (c.pos) ordered.pos = c.pos;
      arch.components.push(ordered);
      if (currentGroup) currentGroup.wraps.push(c.id);
      continue;
    }
    if (c) { fail(`unknown component type "${c.type}" (use ${[...TYPES].join('/')})`); continue; }
    fail('unrecognized syntax');
  }

  if (currentGroup) errors.push(`group "${currentGroup.label}" is never closed — add "}"`);
  if (errors.length) {
    throw new Error(`.arch parse failed:\n- ${errors.join('\n- ')}`);
  }
  // A fully pinned file renders exactly as saved; any unpinned component
  // re-enters auto layout.
  if (arch.components.length && arch.components.every((c) => Array.isArray(c.pos))) {
    arch.meta.layout = 'manual';
  }
  return arch;
}

// ---- Inverse: IR -> .arch text ---------------------------------------------------
const VARIANT_ARROW = { emphasis: '==>', dashed: '-.->', security: '~~>', default: '-->' };

function componentLine(c, indent) {
  let s = `${indent}${c.type} ${c.id} "${c.label}"`;
  if (c.sublabel) s += ` ("${c.sublabel}")`;
  if (Array.isArray(c.bullets) && c.bullets.length) s += ` [${c.bullets.join(' | ')}]`;
  if (c.tag && c.tag.startsWith('perm: ')) s += ` {perm: ${c.tag.slice(6)}}`;
  if (c.icon) s += ` {icon: ${c.icon}}`;
  if (c.hidden) s += ' {hide}';
  if (Array.isArray(c.pos)) s += ` @ ${Math.round(c.pos[0])},${Math.round(c.pos[1])}`;
  return s;
}

export function serialize(arch) {
  const out = [];
  out.push(arch.meta.subtitle
    ? `arch "${arch.meta.title}" "${arch.meta.subtitle}"`
    : `arch "${arch.meta.title}"`);
  for (const k of ['aspect', 'spacing', 'edgeStyle', 'theme', 'font', 'stroke', 'icon', 'border']) {
    if (arch.meta[k] !== undefined) out.push(`set ${k} ${arch.meta[k]}`);
  }
  if (arch.meta.animate !== undefined) out.push(`set animate ${arch.meta.animate ? 'on' : 'off'}`);
  out.push('');
  const grouped = new Set();
  for (const b of arch.boundaries || []) {
    out.push(`${b.kind === 'security-group' ? 'secgroup' : 'group'} "${b.label}" {`);
    for (const id of b.wraps) {
      const c = (arch.components || []).find((x) => x.id === id);
      if (!c) continue;
      grouped.add(id);
      out.push(componentLine(c, '  '));
    }
    out.push('}');
    out.push('');
  }
  for (const c of arch.components || []) {
    if (!grouped.has(c.id)) out.push(componentLine(c, ''));
  }
  out.push('');
  for (const conn of arch.connections || []) {
    let s = `${conn.from} ${VARIANT_ARROW[conn.variant || 'default']} ${conn.to}`;
    if (conn.label) s += ` : ${conn.label}`;
    if (conn.perm) s += ` [perm: ${conn.perm}]`;
    if (conn.hidden) s += ' {hide}';
    if (Array.isArray(conn.points)) {
      s += ` @ ${conn.points.map(([x, y]) => `${Math.round(x)},${Math.round(y)}`).join(' ')}`;
    }
    out.push(s);
  }
  if ((arch.cards || []).length) out.push('');
  for (const card of arch.cards || []) {
    out.push(`card ${card.dot || 'emerald'} "${card.title}" [${(card.items || []).join(' | ')}]`);
  }
  return `${out.join('\n')}\n`;
}
