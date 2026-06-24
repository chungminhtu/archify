// seq-core — the .seq sequence-diagram engine with ZERO imports, so the exact
// same parse + auto-layout + SVG code runs in node (CLI / tests) and, stripped
// of its `export` keywords, inside the browser (the live editor in Phase 2).
//
// Exports: parse, serialize, layoutSequence, renderSvg, DEFS, esc, textUnits.

// ---- tiny shared helpers (inlined; no shared/utils import) -------------------
const ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ESCAPE_MAP[c]);
}
const FULLWIDTH_RE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-￦]/;
export function textUnits(text) {
  let units = 0;
  for (const ch of String(text == null ? '' : text)) units += FULLWIDTH_RE.test(ch) ? 2 : 1;
  return units;
}

// Greedy word-wrap to a max unit-width per line; never splits a token so
// endpoints/paths (POST /v1/...) stay intact. Returns at least one line.
export function wrapText(text, maxUnits) {
  const lines = [];
  let cur = '';
  for (const word of String(text == null ? '' : text).split(/\s+/).filter(Boolean)) {
    if (!cur) cur = word;
    else if (textUnits(cur) + 1 + textUnits(word) <= maxUnits) cur += ' ' + word;
    else { lines.push(cur); cur = word; }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

// Type sizes (px) + mono advance factor. VN diacritics count as 1 unit (the
// fullwidth test only catches CJK), so a unit is about one mono glyph (font*0.6 px).
const FS = {
  msgLabel: 13.5, msgLabelLH: 17, msgLabelCW: 13.5 * 0.6,
  msgSub: 11, msgSubLH: 14, msgSubCW: 11 * 0.6,
  partLabel: 13, partSub: 9.5, partSubLH: 12, partSubCW: 9.5 * 0.6,
};
const WRAP = { colTarget: 250, selfUsable: 230, partMaxW: 320 };

// ============================ PARSER =========================================
// Grammar follows sequencediagram.org (see docs/sequencediagram-org-grammar.md,
// reverse-engineered from all.min.js). Clean-room reimplementation of the public
// text syntax + the entityMessage arrow decode rules.
const STEREOTYPE = new Set(['participant', 'rparticipant', 'actor', 'database', 'boundary', 'control', 'entity']);
const FRAG_OPS = new Set(['alt', 'opt', 'loop', 'par', 'break', 'critical', 'group', 'seq', 'strict', 'neg', 'ignore', 'consider', 'assert', 'thread']);
const NOTE_KW = new Set(['note', 'box', 'rbox', 'abox', 'aboxleft', 'aboxright', 'ref']);
// message arrow: forward (-{1,2}>{1,2}), backward (<{1,2}-{1,2}), headless (--),
// each optionally a lost-message X. Requires a head or `--` so hyphens in ids
// never split a message line.
const ARROW = '(<{1,2}-{1,2}x?|-{1,2}>{1,2}x?|-{1,2}>?x|-{2})';
const MSG_RE = new RegExp('^(.+?)\\s*' + ARROW + '\\s*([+\\-]?)\\s*([^:]*?)\\s*(?::\\s*(.*))?$');
function unquote(s) {
  const t = String(s).trim();
  const m = t.match(/^"(.*)"$/);
  return m ? m[1] : t;
}

export function parse(text) {
  const meta = { title: '', autonumber: false };
  const participants = [];
  const index = new Map();
  const events = [];
  const participantGroups = [];
  let pgroup = null;
  const blockStack = []; // 'frag' | 'pgroup' — so `end` closes the right block
  const ensure = (id, type) => {
    if (!index.has(id)) {
      index.set(id, participants.length);
      participants.push({ id, label: id, type: type || 'participant' });
    } else if (type && type !== 'participant') {
      participants[index.get(id)].type = type;
    }
    return id;
  };

  const srcLines = String(text).split(/\r?\n/);
  let lineNo = 0;
  // stamp every event with the source line it came from, so the live editor can
  // map a dragged element back to the text and rewrite it (sequencediagram.org's
  // entryMover model: a drag is a source edit + re-parse).
  const push = (ev) => { ev._line = lineNo; events.push(ev); };
  for (lineNo = 0; lineNo < srcLines.length; lineNo += 1) {
    const rawLine = srcLines[lineNo];
    const t = rawLine.trim();
    if (!t || t.startsWith('#') || t.startsWith('//')) continue;
    let m;
    if ((m = t.match(/^title\s+(.+)$/i))) { meta.title = m[1].trim(); continue; }
    if (/^autonumber\b/i.test(t)) { meta.autonumber = true; continue; }
    if ((m = t.match(/^parallel\s+(on|off)\b/i))) { push({ kind: 'parallel', on: m[1].toLowerCase() === 'on' }); continue; }
    if ((m = t.match(/^participantgroup\b\s*(.*)$/i))) {
      pgroup = { label: unquote(m[1].trim()), ids: [] };
      participantGroups.push(pgroup); blockStack.push('pgroup'); continue;
    }
    if ((m = t.match(/^([a-z]+)\s+(.+)$/i)) && STEREOTYPE.has(m[1].toLowerCase())) {
      const kw = m[1].toLowerCase();
      const type = kw === 'rparticipant' ? 'participant' : kw;
      const rest = m[2].trim();
      const asM = rest.match(/^(.+?)\s+as\s+(.+)$/i);
      const id = asM ? unquote(asM[1]) : unquote(rest);
      const label = asM ? unquote(asM[2]) : id;
      ensure(id, type);
      const p = participants[index.get(id)];
      p.label = label; p.type = type;
      if (kw === 'rparticipant') p.rAlign = true;
      if (pgroup) pgroup.ids.push(id);
      continue;
    }
    if ((m = t.match(/^(activate|deactivate|deactivateafter)\s+(\S+)/i))) {
      const kind = m[1].toLowerCase().startsWith('activate') ? 'activate' : 'deactivate';
      ensure(m[2]); push({ kind, id: m[2] }); continue;
    }
    if ((m = t.match(/^([a-z]+)\b\s*(.*)$/i)) && FRAG_OPS.has(m[1].toLowerCase())) {
      push({ kind: 'fragment', op: m[1].toLowerCase(), label: m[2].trim() }); blockStack.push('frag'); continue;
    }
    if ((m = t.match(/^(else|and)\b\s*(.*)$/i))) { push({ kind: 'else', label: m[2].trim() }); continue; }
    if (/^end\b/i.test(t)) {
      if (blockStack.length && blockStack[blockStack.length - 1] === 'pgroup') { blockStack.pop(); pgroup = null; }
      else { push({ kind: 'end' }); if (blockStack.length) blockStack.pop(); }
      continue;
    }
    if ((m = t.match(/^([a-z]+)\s+(over|left of|right of)\s+(.+?)\s*:\s*(.*)$/i)) && NOTE_KW.has(m[1].toLowerCase())) {
      const pl = m[2].toLowerCase();
      const placement = pl.startsWith('over') ? 'over' : (pl.startsWith('left') ? 'left' : 'right');
      const ids = m[3].split(',').map((s) => s.trim()).filter(Boolean);
      ids.forEach((id) => ensure(id));
      push({ kind: 'note', noteType: m[1].toLowerCase(), placement, ids, text: m[4].trim() });
      continue;
    }
    if ((m = t.match(/^divider\b\s*(.*)$/i))) { push({ kind: 'divider', text: m[1].trim() }); continue; }
    if ((m = t.match(/^(create|destroy|destroyafter|destroysilent)\s+(\S+)/i))) {
      ensure(m[2]); push({ kind: m[1].toLowerCase().startsWith('create') ? 'create' : 'destroy', id: m[2] }); continue;
    }
    // message — full sequencediagram.org arrow table + decode rules
    if ((m = t.match(MSG_RE)) && /[<>]|--/.test(m[2])) {
      const tok = m[2];
      const backward = tok[0] === '<';
      let from = m[1].trim();
      let to = m[4].trim();
      if (backward) { const tmp = from; from = to || from; to = tmp; } // arrow points at written `from`
      ensure(from); if (to) ensure(to); else to = from;
      push({
        kind: 'message', from, to,
        line: tok.indexOf('--') > -1 ? 'dashed' : 'solid',
        head: (tok.indexOf('>>') > -1 || tok.indexOf('<<') > -1) ? 'open' : (tok.indexOf('>') > -1 || tok.indexOf('<') > -1 ? 'filled' : 'none'),
        lost: tok.indexOf('x') > -1,
        activate: m[3] === '+' ? 1 : 0,
        deactivate: m[3] === '-' ? 1 : 0,
        self: from === to,
        label: (m[5] || '').trim(),
      });
      continue;
    }
    push({ kind: 'unknown', text: t });
  }
  return { diagram_type: 'sequence', schema_version: 1, meta, participants, events, participantGroups };
}

export function serialize(ir) {
  const out = [];
  if (ir.meta && ir.meta.title) out.push('title ' + ir.meta.title);
  if (ir.meta && ir.meta.autonumber) out.push('autonumber');
  if (out.length) out.push('');
  for (const p of ir.participants || []) {
    const kw = p.type && p.type !== 'participant' ? p.type : 'participant';
    out.push(p.label && p.label !== p.id ? (kw + ' ' + p.id + ' as ' + p.label) : (kw + ' ' + p.id));
  }
  out.push('');
  let indent = 0;
  const pad = () => '  '.repeat(Math.max(0, indent));
  for (const ev of ir.events || []) {
    if (ev.kind === 'message') {
      const arrow = (ev.line === 'dashed' ? '--' : '-') + (ev.head === 'open' ? '>>' : '>')
        + (ev.activate ? '+' : ev.deactivate ? '-' : '');
      out.push(pad() + ev.from + ' ' + arrow + ' ' + ev.to + (ev.label ? ' : ' + ev.label : ''));
    } else if (ev.kind === 'activate') out.push(pad() + 'activate ' + ev.id);
    else if (ev.kind === 'deactivate') out.push(pad() + 'deactivate ' + ev.id);
    else if (ev.kind === 'create') out.push(pad() + 'create ' + ev.id);
    else if (ev.kind === 'destroy') out.push(pad() + 'destroy ' + ev.id);
    else if (ev.kind === 'divider') out.push(pad() + 'divider ' + ev.text);
    else if (ev.kind === 'note') out.push(pad() + (ev.noteType || 'note') + ' ' + (ev.placement === 'over' ? 'over' : ev.placement + ' of') + ' ' + ev.ids.join(',') + ' : ' + ev.text);
    else if (ev.kind === 'fragment') { out.push(pad() + ev.op + (ev.label ? ' ' + ev.label : '')); indent += 1; }
    else if (ev.kind === 'else') { indent = Math.max(0, indent - 1); out.push(pad() + 'else' + (ev.label ? ' ' + ev.label : '')); indent += 1; }
    else if (ev.kind === 'end') { indent = Math.max(0, indent - 1); out.push(pad() + 'end'); }
    else if (ev.kind === 'unknown') out.push(pad() + ev.text);
  }
  return out.join('\n') + '\n';
}

// ============================ AUTO-LAYOUT ====================================
const L = {
  marginX: 46, partTop: 70, partH: 44, gapBelowHead: 34, msgGap: 40,
  selfH: 34, selfW: 44, noteGapY: 10, noteH: 30, notePadX: 12,
  fragHeadGap: 26, fragLabelH: 22, fragInnerTop: 16, fragEndPad: 12, fragPadX: 12,
  barW: 10, barNest: 6, bottomPad: 40,
};
function participantWidth(p) {
  // Box must fit the (non-wrapping) label; cap only guards pathological widths.
  const labW = Math.ceil(textUnits(p.label) * (FS.partLabel * 0.62)) + 24;
  return Math.min(WRAP.partMaxW, Math.max(96, labW));
}

export function layoutSequence(ir) {
  // Wrap participant sublabels first so the head band height fits the tallest.
  const parts = (ir.participants || []).map((p) => {
    const w = participantWidth(p);
    const subLines = p.sublabel
      ? wrapText(p.sublabel, Math.max(6, Math.floor((w - 14) / FS.partSubCW)))
      : [];
    return { ...p, w, subLines };
  });
  const maxSub = parts.reduce((mx, p) => Math.max(mx, p.subLines.length), 0);
  const partH = 26 + (maxSub ? maxSub * FS.partSubLH + 6 : 6);
  const index = new Map(parts.map((p, i) => [p.id, i]));
  const events = ir.events || [];

  // Widen columns toward WRAP.colTarget when a message between two adjacent
  // participants carries a long label/sublabel — the text then wraps to fit
  // that span instead of overrunning into neighbouring columns.
  const gap = new Array(Math.max(0, parts.length - 1)).fill(74);
  for (const ev of events) {
    if (ev.kind !== 'message' || ev.self || !ev.label) continue;
    const a = index.get(ev.from); const b = index.get(ev.to);
    if (a == null || b == null) continue;
    const lo = Math.min(a, b); const hi = Math.max(a, b);
    if (hi - lo !== 1) continue;
    const lblPx = textUnits(ev.label) * FS.msgLabelCW;
    const subPx = ev.sublabel ? textUnits(ev.sublabel) * FS.msgSubCW : 0;
    const want = Math.min(Math.max(lblPx, subPx) + 20, WRAP.colTarget);
    const need = want - (parts[lo].w / 2 + parts[hi].w / 2);
    if (need > gap[lo]) gap[lo] = Math.min(Math.max(need, 74), 360);
  }
  let cx = L.marginX + (parts[0] ? parts[0].w / 2 : 0);
  parts.forEach((p, i) => {
    if (i > 0) cx += parts[i - 1].w / 2 + gap[i - 1] + p.w / 2;
    p.cx = cx; p.x = cx - p.w / 2;
  });

  const lifelineTop = L.partTop + partH;
  let y = lifelineTop + L.gapBelowHead;
  const open = {};
  const activations = [];
  const messages = [];
  const notes = [];
  const fragments = [];
  const dividers = [];
  const fragStack = [];
  const createY = {};
  const destroyY = {};
  let parActive = false;
  let parY = 0;
  let num = 1;

  const touch = (i) => { for (const f of fragStack) { if (i < f.minI) f.minI = i; if (i > f.maxI) f.maxI = i; } };
  const isActive = (id) => (open[id] && open[id].length > 0);
  const activeLevel = (id) => (open[id] ? open[id].length : 0);
  const edge = (id, i, otherI) => {
    if (!isActive(id)) return parts[i].cx;
    const lvl = activeLevel(id) - 1;
    const half = L.barW / 2 + lvl * L.barNest;
    return parts[i].cx + (otherI > i ? half : -half);
  };
  const openAct = (id, atY) => {
    if (!index.has(id)) return;
    (open[id] = open[id] || []).push({ y1: atY != null ? atY : y, level: open[id] ? open[id].length : 0 });
  };
  const closeAct = (id, atY) => {
    const st = open[id];
    if (!st || !st.length) return;
    const rec = st.pop();
    const i = index.get(id);
    activations.push({
      type: parts[i].type,
      x: parts[i].cx - L.barW / 2 + rec.level * L.barNest,
      w: L.barW, y1: rec.y1, y2: Math.max(atY, rec.y1 + 12),
    });
  };

  for (const ev of events) {
    if (ev.kind === 'message') {
      const fi = index.get(ev.from); const ti = index.get(ev.to);
      if (fi == null || ti == null) continue;
      touch(fi); touch(ti);
      const top = parActive ? parY : y;
      const num0 = ir.meta && ir.meta.autonumber ? num++ : null;
      if (ev.self) {
        const labelLines = wrapText(ev.label, Math.max(6, Math.floor(WRAP.selfUsable / FS.msgLabelCW)));
        const subLines = ev.sublabel ? wrapText(ev.sublabel, Math.max(8, Math.floor(WRAP.selfUsable / FS.msgSubCW))) : [];
        const textH = labelLines.length * FS.msgLabelLH + subLines.length * FS.msgSubLH;
        const blockH = Math.max(L.selfH, textH + 6);
        const baseX = edge(ev.from, fi, fi + 1);
        messages.push({ self: true, x1: baseX, y1: top, w: L.selfW, h: L.selfH, line: ev.line, head: ev.head, variant: ev.variant || 'default', labelLines, subLines, number: num0, _line: ev._line, from: ev.from, to: ev.to });
        if (ev.activate) openAct(ev.to, top);
        if (ev.deactivate) closeAct(ev.from, top + L.selfH);
        if (!parActive) y = top + blockH + 12;
      } else {
        const dir = ti > fi ? 1 : -1;
        const span = Math.abs(parts[ti].cx - parts[fi].cx);
        // Cap the wrap width so a message spanning many columns gets a compact
        // centred text block over its long arrow, not one stretched line.
        const usable = Math.max(Math.min(span - 24, WRAP.colTarget + 90), 130);
        const labelLines = wrapText(ev.label, Math.max(6, Math.floor(usable / FS.msgLabelCW)));
        const subLines = ev.sublabel ? wrapText(ev.sublabel, Math.max(8, Math.floor(usable / FS.msgSubCW))) : [];
        const textH = labelLines.length * FS.msgLabelLH + subLines.length * FS.msgSubLH;
        const arrowY = top + textH + 10;
        if (ev.activate) openAct(ev.to, arrowY);
        const x1 = edge(ev.from, fi, ti);
        const x2 = ev.lost ? x1 + dir * 72 : edge(ev.to, ti, fi);
        messages.push({ self: false, x1, y1: arrowY, x2, y2: arrowY, textTop: top, line: ev.line, head: ev.head, variant: ev.variant || 'default', labelLines, subLines, dir, lost: !!ev.lost, number: num0, _line: ev._line, from: ev.from, to: ev.to });
        if (ev.deactivate) closeAct(ev.from, arrowY);
        if (!parActive) y = arrowY + 18;
      }
    } else if (ev.kind === 'activate') openAct(ev.id);
    else if (ev.kind === 'deactivate') closeAct(ev.id, y);
    else if (ev.kind === 'parallel') { if (ev.on) { parActive = true; parY = y; } else { parActive = false; y = parY + L.msgGap; } }
    else if (ev.kind === 'create') { if (index.has(ev.id)) { createY[ev.id] = y; touch(index.get(ev.id)); } y += 10; }
    else if (ev.kind === 'destroy') { if (index.has(ev.id)) { destroyY[ev.id] = y; touch(index.get(ev.id)); } y += 14; }
    else if (ev.kind === 'divider') {
      const span = parts.length > 1 ? parts[parts.length - 1].cx - parts[0].cx : 360;
      const lines = wrapText(ev.text, Math.max(24, Math.floor((span - 40) / (9.5 * 0.6))));
      y += 14; dividers.push({ y, lines, _line: ev._line }); y += lines.length * 14 + 12;
    }
    else if (ev.kind === 'note') {
      const ids = ev.ids.map((id) => index.get(id)).filter((i) => i != null);
      if (!ids.length) continue;
      ids.forEach(touch);
      const tw = Math.ceil(textUnits(ev.text) * 6.6) + L.notePadX * 2;
      let nx; let nw;
      if (ev.placement === 'over') {
        const lo = Math.min(...ids); const hi = Math.max(...ids);
        const left = parts[lo].cx; const right = parts[hi].cx;
        nw = Math.max(tw, right - left + 70);
        nx = (left + right) / 2 - nw / 2;
      } else if (ev.placement === 'left') { nw = tw; nx = parts[ids[0]].cx - parts[ids[0]].w / 2 - 16 - nw; }
      else { nw = tw; nx = parts[ids[0]].cx + parts[ids[0]].w / 2 + 16; }
      y += L.noteGapY;
      notes.push({ x: nx, y, w: nw, h: L.noteH, text: ev.text, _line: ev._line });
      y += L.noteH + L.noteGapY;
    } else if (ev.kind === 'fragment') {
      y += L.fragHeadGap;
      fragStack.push({ op: ev.op, label: ev.label, y1: y, minI: parts.length, maxI: -1, branches: [] });
      y += L.fragLabelH + L.fragInnerTop;
    } else if (ev.kind === 'else') {
      const f = fragStack[fragStack.length - 1];
      if (f) { y += 6; f.branches.push({ y, label: ev.label }); y += L.fragInnerTop; }
    } else if (ev.kind === 'end') {
      const f = fragStack.pop();
      if (f) {
        const y2 = y + L.fragEndPad;
        const has = f.maxI >= 0;
        const lo = has ? f.minI : 0;
        const hi = has ? f.maxI : parts.length - 1;
        const x = parts[lo].cx - parts[lo].w / 2 - L.fragPadX;
        const x2 = parts[hi].cx + parts[hi].w / 2 + L.fragPadX;
        fragments.push({ op: f.op, label: f.label, x, y: f.y1, w: x2 - x, h: y2 - f.y1, branches: f.branches });
        y = y2 + 8;
      }
    }
  }
  for (const id of Object.keys(open)) while (open[id] && open[id].length) closeAct(id, y);

  const lifelineBottom = y + 6;
  const rightX = parts.length ? Math.max(...parts.map((p) => p.x + p.w)) : 200;
  const fragRight = fragments.length ? Math.max(...fragments.map((f) => f.x + f.w)) : 0;
  const noteRight = notes.length ? Math.max(...notes.map((n) => n.x + n.w)) : 0;
  const noteLeft = notes.length ? Math.min(...notes.map((n) => n.x)) : L.marginX;
  const W = Math.ceil(Math.max(rightX, fragRight, noteRight) + L.marginX);
  // Foot participant boxes sit below the lifelines and are partH tall — the
  // viewBox must clear the whole box (incl. its wrapped sublabel) plus margin.
  const H = Math.ceil(lifelineBottom + partH + 20);
  const minX = Math.min(L.marginX, noteLeft - 8);

  const participantsScene = parts.map((p) => {
    const cre = createY[p.id];
    const des = destroyY[p.id];
    return {
      id: p.id, label: p.label, type: p.type, subLines: p.subLines, cx: p.cx, x: p.x, w: p.w,
      headY: cre != null ? cre : L.partTop, h: partH,
      created: cre != null, destroyed: des != null, destroyY: des != null ? des : null,
    };
  });
  const lifelinesScene = parts.map((p) => {
    const cre = createY[p.id]; const des = destroyY[p.id];
    return { cx: p.cx, top: cre != null ? cre + partH : lifelineTop, bottom: des != null ? des : lifelineBottom };
  });
  const groupsScene = (ir.participantGroups || []).map((g) => {
    const cols = g.ids.map((id) => index.get(id)).filter((i) => i != null).map((i) => parts[i]);
    if (!cols.length) return null;
    const left = Math.min(...cols.map((c) => c.x)) - 12;
    const right = Math.max(...cols.map((c) => c.x + c.w)) + 12;
    return { label: g.label, x: left, y: L.partTop - 22, w: right - left, h: partH + 36 };
  }).filter(Boolean);

  return {
    title: (ir.meta && ir.meta.title) || '',
    subtitle: (ir.meta && ir.meta.subtitle) || '',
    participants: participantsScene,
    lifelines: lifelinesScene,
    participantGroups: groupsScene,
    activations, messages, notes, fragments, dividers,
    contentLeft: parts.length ? parts[0].x : L.marginX,
    contentRight: rightX,
    viewBox: [W, H], minX, lifelineTop, lifelineBottom,
  };
}

// ============================ RENDER (SVG string) ============================
const componentFill = { frontend: 'c-frontend', backend: 'c-backend', database: 'c-database', cloud: 'c-cloud', security: 'c-security', messagebus: 'c-messagebus', external: 'c-external' };
// DSL stereotypes (participant/actor/...) map to a semantic fill; VDS specs pass
// the semantic type (frontend/backend/security/...) straight through.
const TYPE_FILL = { participant: 'backend', actor: 'external', database: 'database', boundary: 'frontend', control: 'security', entity: 'cloud' };
const FRAG_TITLE = { alt: 'alt', opt: 'opt', loop: 'loop', par: 'par', break: 'break', critical: 'critical', group: 'group' };
const fillClass = (type) => componentFill[type] || componentFill[TYPE_FILL[type]] || 'c-backend';
// variant → [arrow line class, marker id, label accent class]
const VARIANT_ARROW = {
  emphasis: ['a-emphasis', 'arrowhead-emphasis'],
  security: ['a-security', 'arrowhead-security'],
  dashed: ['a-dashed', 'arrowhead-dashed'],
  return: ['a-default', 'arrowhead'],
  default: ['a-default', 'arrowhead'],
};
const VARIANT_ACCENT = { emphasis: 't-frontend', security: 't-security', dashed: 't-messagebus', return: 't-muted', default: 't-primary' };

export function DEFS() {
  return `        <defs>
          <marker id="arrowhead" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto"><polygon points="0 0, 10 3.5, 0 7" class="m-default"/></marker>
          <marker id="arrowhead-emphasis" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto"><polygon points="0 0, 10 3.5, 0 7" class="m-emphasis"/></marker>
          <marker id="arrowhead-security" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto"><polygon points="0 0, 10 3.5, 0 7" class="m-security"/></marker>
          <marker id="arrowhead-dashed" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto"><polygon points="0 0, 10 3.5, 0 7" class="m-dashed"/></marker>
          <marker id="seq-open" markerWidth="13" markerHeight="10" refX="10" refY="5" orient="auto"><path d="M1 1 L11 5 L1 9" fill="none" stroke="#64748b" stroke-width="1.4"/></marker>
          <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M 40 0 L 0 0 0 40" class="c-grid" stroke-width="0.5"/></pattern>
        </defs>`;
}

// Box label (font 13, bold) plus wrapped sublabel lines (font 9.5, dim),
// shared by the top and bottom participant boxes.
function headLabels(p, topY) {
  const hasSub = p.subLines && p.subLines.length;
  const labY = hasSub ? topY + 17 : topY + p.h / 2 + 4;
  const lab = `        <text x="${p.cx}" y="${labY}" class="t-primary" font-size="${FS.partLabel}" font-weight="700" text-anchor="middle">${esc(p.label)}</text>`;
  const subs = (p.subLines || []).map((ln, i) =>
    `        <text x="${p.cx}" y="${topY + 31 + i * FS.partSubLH}" class="t-muted" font-size="${FS.partSub}" text-anchor="middle">${esc(ln)}</text>`).join('\n');
  return subs ? lab + '\n' + subs : lab;
}
function rParticipant(p) {
  const cls = fillClass(p.type);
  const ty = p.headY;
  const head = p.type === 'actor'
    ? `        <circle cx="${p.cx}" cy="${ty - 14}" r="5" class="${cls}" stroke-width="1.4"/>
        <path d="M ${p.cx} ${ty - 9} L ${p.cx} ${ty - 1} M ${p.cx - 6} ${ty - 6} L ${p.cx + 6} ${ty - 6} M ${p.cx} ${ty - 1} L ${p.cx - 5} ${ty + 4} M ${p.cx} ${ty - 1} L ${p.cx + 5} ${ty + 4}" class="a-default" stroke-width="1.3" fill="none"/>`
    : '';
  return `        <g data-participant="${esc(p.id)}">
        <rect x="${p.x}" y="${ty}" width="${p.w}" height="${p.h}" rx="6" class="c-mask"/>
        <rect x="${p.x}" y="${ty}" width="${p.w}" height="${p.h}" rx="6" class="${cls}" stroke-width="1.5"/>
${headLabels(p, ty)}
${head}
        </g>`;
}
function rDestroyX(p) {
  const s = 7; const cy = p.destroyY;
  return `        <path d="M ${p.cx - s} ${cy - s} L ${p.cx + s} ${cy + s} M ${p.cx + s} ${cy - s} L ${p.cx - s} ${cy + s}" class="a-default" stroke-width="2"/>`;
}
function rGroup(g) {
  return `        <rect x="${g.x}" y="${g.y}" width="${g.w}" height="${g.h}" rx="8" class="c-lane" stroke-width="1.2" stroke-dasharray="6,4"/>
        <text x="${g.x + 8}" y="${g.y + 14}" class="t-dim" font-size="10" font-weight="700">${esc(g.label)}</text>`;
}
function rFoot(p, bottom) {
  const cls = fillClass(p.type);
  return `        <rect x="${p.x}" y="${bottom}" width="${p.w}" height="${p.h}" rx="6" class="c-mask"/>
        <rect x="${p.x}" y="${bottom}" width="${p.w}" height="${p.h}" rx="6" class="${cls}" stroke-width="1.5"/>
${headLabels(p, bottom)}`;
}
function rLifeline(l) { return `        <path d="M ${l.cx} ${l.top} L ${l.cx} ${l.bottom}" class="a-default" stroke-width="0.8" stroke-dasharray="3,7"/>`; }
function rActivation(a) {
  const h = Math.max(8, a.y2 - a.y1);
  return `        <rect x="${a.x}" y="${a.y1}" width="${a.w}" height="${h}" rx="2" class="c-mask"/>
        <rect x="${a.x}" y="${a.y1}" width="${a.w}" height="${h}" rx="2" class="${fillClass(a.type)}" stroke-width="1"/>`;
}
function rNumber(m, x) {
  if (m.number == null) return '';
  const cy = m.self ? m.y1 - 6 : m.y1;
  return `        <circle cx="${x}" cy="${cy}" r="8" class="c-mask"/>
        <circle cx="${x}" cy="${cy}" r="8" class="c-lane" stroke-width="1"/>
        <text x="${x}" y="${cy + 3}" class="t-muted" font-size="8" text-anchor="middle">${m.number}</text>`;
}
// Wrap an entry's SVG in a <g> the live editor can grab and map back to its
// source line (sequencediagram.org's entryMover model: drag === source edit).
function gEvt(kind, o, inner) {
  const da = (o._line == null ? '' : ' data-evt="' + o._line + '"')
    + ' data-kind="' + kind + '"'
    + (o.from != null ? ' data-from="' + esc(o.from) + '"' : '')
    + (o.to != null ? ' data-to="' + esc(o.to) + '"' : '');
  return `        <g${da} style="cursor:grab">
${inner}
        </g>`;
}
// Stacked multi-line message text (bold label lines, then dim sublabel lines)
// over a single mask so it stays readable across lifelines/arrows. anchor is
// 'middle' (over an arrow) or 'start' (beside a self-loop).
function textBlock(anchorX, top, labelLines, subLines, accent, anchor) {
  const labW = labelLines.length ? Math.max(...labelLines.map((l) => textUnits(l) * FS.msgLabelCW)) : 0;
  const subW = subLines.length ? Math.max(...subLines.map((l) => textUnits(l) * FS.msgSubCW)) : 0;
  const wpx = Math.max(labW, subW) + 12;
  const totalH = labelLines.length * FS.msgLabelLH + subLines.length * FS.msgSubLH;
  const mx = anchor === 'middle' ? anchorX - wpx / 2 : anchorX - 4;
  const out = [`        <rect x="${mx.toFixed(1)}" y="${top.toFixed(1)}" width="${wpx.toFixed(1)}" height="${(totalH + 4).toFixed(1)}" rx="3" class="c-mask"/>`];
  let yy = top;
  for (const ln of labelLines) {
    yy += FS.msgLabelLH;
    out.push(`        <text x="${anchorX}" y="${(yy - 4).toFixed(1)}" class="${accent}" font-size="${FS.msgLabel}" font-weight="700" text-anchor="${anchor}">${esc(ln)}</text>`);
  }
  for (const ln of subLines) {
    yy += FS.msgSubLH;
    out.push(`        <text x="${anchorX}" y="${(yy - 4).toFixed(1)}" class="t-dim" font-size="${FS.msgSub}" text-anchor="${anchor}">${esc(ln)}</text>`);
  }
  return out.join('\n');
}
function rMessage(m) {
  const dash = m.line === 'dashed' ? ' stroke-dasharray="5,4"' : '';
  const [acls, marker0] = VARIANT_ARROW[m.variant] || VARIANT_ARROW.default;
  const marker = m.head === 'open' ? 'seq-open' : marker0;
  const accent = VARIANT_ACCENT[m.variant] || 't-primary';
  const sw = (m.variant === 'emphasis' || m.variant === 'security') ? 1.9 : 1.4;
  if (m.self) {
    const x = m.x1; const w = m.w; const y = m.y1; const h = m.h;
    const num = m.number != null ? rNumber(m, x - 12) : '';
    const txt = textBlock(x + w + 8, y - 2, m.labelLines || [], m.subLines || [], accent, 'start');
    return gEvt('message', m, `        <path d="M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + h} L ${x + 1} ${y + h}" class="${acls}" fill="none" stroke-width="${sw}"${dash} marker-end="url(#${marker})"/>
${txt}${num}`);
  }
  const cx = (m.x1 + m.x2) / 2;
  const num = rNumber(m, m.dir > 0 ? m.x1 + 12 : m.x1 - 12);
  const txt = textBlock(cx, m.textTop, m.labelLines || [], m.subLines || [], accent, 'middle');
  if (m.lost) {
    // lost message: arrow stops short, ending in a failure X (no target anchor)
    const ex = m.x2; const s = 6;
    return gEvt('message', m, `        <path d="M ${m.x1} ${m.y1} L ${ex} ${m.y2}" class="${acls}" stroke-width="${sw}"${dash}/>
        <path d="M ${ex - s} ${m.y2 - s} L ${ex + s} ${m.y2 + s} M ${ex + s} ${m.y2 - s} L ${ex - s} ${m.y2 + s}" class="a-default" stroke-width="2"/>
${txt}${num}`);
  }
  return gEvt('message', m, `        <path d="M ${m.x1} ${m.y1} L ${m.x2} ${m.y2}" class="${acls}" stroke-width="${sw}"${dash} marker-end="url(#${marker})"/>
${txt}${num}`);
}
function rNote(n) {
  const fold = 9; const x = n.x; const y = n.y; const w = n.w; const h = n.h;
  return gEvt('note', n, `        <path d="M ${x} ${y} L ${x + w - fold} ${y} L ${x + w} ${y + fold} L ${x + w} ${y + h} L ${x} ${y + h} Z" class="c-mask"/>
        <path d="M ${x} ${y} L ${x + w - fold} ${y} L ${x + w} ${y + fold} L ${x + w} ${y + h} L ${x} ${y + h} Z" class="c-lane" stroke-width="1"/>
        <path d="M ${x + w - fold} ${y} L ${x + w - fold} ${y + fold} L ${x + w} ${y + fold}" class="a-default" fill="none" stroke-width="0.8"/>
        <text x="${x + w / 2}" y="${y + h / 2 + 3}" class="t-muted" font-size="9.5" text-anchor="middle">${esc(n.text)}</text>`);
}
const fragTabW = (f) => Math.max(34, (FRAG_TITLE[f.op] || f.op).length * 6 + 18);
function rFragBox(f) {
  const branchLines = (f.branches || []).map((b) =>
    `        <path d="M ${f.x} ${b.y} L ${f.x + f.w} ${b.y}" class="a-default" stroke-width="0.8" stroke-dasharray="4,3"/>`).join('\n');
  return `        <rect x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" rx="4" class="c-lane" stroke-width="1.2"/>
${branchLines}`;
}
function rFragLabel(f) {
  const tabW = fragTabW(f); const tabH = 16;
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

function rDivider(d, left, right) {
  const lines = d.lines || [d.text || ''];
  const tw = Math.ceil(Math.max(...lines.map((l) => textUnits(l))) * 6.2) + 18;
  const cx = (left + right) / 2;
  const boxH = lines.length * 14 + 6;
  const txt = lines.map((ln, i) =>
    `        <text x="${cx}" y="${d.y + 4 + i * 14}" class="t-dim" font-size="9.5" font-weight="600" text-anchor="middle">${esc(ln)}</text>`).join('\n');
  return gEvt('divider', d, `        <path d="M ${left} ${d.y} L ${right} ${d.y}" class="a-default" stroke-width="0.8" stroke-dasharray="2,4"/>
        <rect x="${cx - tw / 2}" y="${d.y - 9}" width="${tw}" height="${boxH}" rx="3" class="c-mask"/>
        <rect x="${cx - tw / 2}" y="${d.y - 9}" width="${tw}" height="${boxH}" rx="3" class="c-lane" stroke-width="1"/>
${txt}`);
}

export function renderSvg(scene) {
  const vbx = Math.min(0, scene.minX || 0);
  const W = scene.viewBox[0] - vbx;
  const H = scene.viewBox[1];
  const left = (scene.contentLeft || 40) - 6;
  const right = (scene.contentRight || W) + 6;
  const midX = (vbx + W) / 2;
  const title = scene.title
    ? `        <text x="${midX}" y="32" class="t-primary" font-size="17" font-weight="700" text-anchor="middle">${esc(scene.title)}</text>`
    : '';
  const subtitle = scene.subtitle
    ? `        <text x="${midX}" y="52" class="t-dim" font-size="11" text-anchor="middle">${esc(scene.subtitle)}</text>`
    : '';
  return `      <svg viewBox="${vbx} 0 ${W} ${H}" role="img" aria-label="${esc((scene.title || 'Sequence') + ' (sequence diagram)')}">
${DEFS()}
        <rect x="${vbx}" width="${W}" height="${H}" fill="url(#grid)"/>
${title}
${subtitle}
${(scene.participantGroups || []).map(rGroup).join('\n\n')}
${scene.fragments.map(rFragBox).join('\n\n')}
${scene.lifelines.map(rLifeline).join('\n')}
${scene.activations.map(rActivation).join('\n')}
${scene.messages.map(rMessage).join('\n\n')}
${(scene.dividers || []).map((d) => rDivider(d, left, right)).join('\n\n')}
${scene.notes.map(rNote).join('\n\n')}
${scene.fragments.map(rFragLabel).join('\n\n')}
${scene.participants.map(rParticipant).join('\n\n')}
${scene.participants.filter((p) => !p.destroyed).map((p) => rFoot(p, scene.lifelineBottom)).join('\n\n')}
${scene.participants.filter((p) => p.destroyed).map(rDestroyX).join('\n')}
      </svg>`;
}
