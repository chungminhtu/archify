// Auto-layout for the .seq DSL. Consumes the parser IR and produces a fully
// placed "scene" the renderer draws verbatim — no manual coordinates anywhere.
//
//   - participants get x columns sized to their labels (+ widened so the longest
//     message label between two neighbours still fits)
//   - a single y cursor advances down the timeline, one row per message / note /
//     fragment edge
//   - activations become bars with proper nesting offsets; message endpoints
//     re-anchor onto the active bar edge facing the other lifeline
//   - fragments (alt/opt/loop/par/…) become boxes that enclose exactly the
//     events between their open and `end`, with `else`/`and` divider lines
//   - viewBox is derived from the final extents

import { textUnits } from '../shared/utils.mjs';

const L = {
  marginX: 46,
  titleH: 0,
  partTop: 70,
  partH: 44,
  gapBelowHead: 34, // first row below the participant boxes
  msgGap: 40,
  selfH: 34,
  selfW: 44,
  noteGapY: 10,
  noteH: 30,
  notePadX: 12,
  fragHeadGap: 26,
  fragLabelH: 22,
  fragInnerTop: 16,
  fragEndPad: 12,
  fragPadX: 12,
  barW: 10,
  barNest: 6,
  bottomPad: 40,
};

function participantWidth(p) {
  return Math.max(78, Math.ceil(textUnits(p.label) * 7.2) + 26);
}

export function layoutSequence(ir) {
  const parts = (ir.participants || []).map((p) => ({ ...p, w: participantWidth(p) }));
  const index = new Map(parts.map((p, i) => [p.id, i]));
  const events = ir.events || [];

  // --- column x positions ----------------------------------------------------
  // base neighbour gap, then widen any adjacent pair whose direct message label
  // is too long to sit between them.
  const gap = new Array(Math.max(0, parts.length - 1)).fill(74);
  for (const ev of events) {
    if (ev.kind !== 'message' || ev.self || !ev.label) continue;
    const a = index.get(ev.from); const b = index.get(ev.to);
    if (a == null || b == null) continue;
    const lo = Math.min(a, b); const hi = Math.max(a, b);
    if (hi - lo !== 1) continue; // only adjacent pairs constrain the gap directly
    const need = Math.ceil(textUnits(ev.label) * 6.4) + 24
      - (parts[lo].w / 2 + parts[hi].w / 2);
    if (need > gap[lo]) gap[lo] = Math.min(need, 360);
  }
  let cx = L.marginX + (parts[0] ? parts[0].w / 2 : 0);
  parts.forEach((p, i) => {
    if (i > 0) cx += parts[i - 1].w / 2 + gap[i - 1] + p.w / 2;
    p.cx = cx;
    p.x = cx - p.w / 2;
  });

  // --- timeline walk ----------------------------------------------------------
  const lifelineTop = L.partTop + L.partH;
  let y = lifelineTop + L.gapBelowHead;

  const open = {};            // id -> [{ y1, level }] open activation stack
  const activations = [];     // finalized bars
  const messages = [];
  const notes = [];
  const fragments = [];
  const fragStack = [];
  let num = 1;

  const touch = (i) => { for (const f of fragStack) { if (i < f.minI) f.minI = i; if (i > f.maxI) f.maxI = i; } };
  const isActive = (id) => (open[id] && open[id].length > 0);
  const activeLevel = (id) => (open[id] ? open[id].length : 0);
  // edge of `id`'s activation bar facing `otherI` (or its lifeline if inactive)
  const edge = (id, i, otherI) => {
    if (!isActive(id)) return parts[i].cx;
    const lvl = activeLevel(id) - 1;
    const half = L.barW / 2 + lvl * L.barNest;
    return parts[i].cx + (otherI > i ? half : -half);
  };
  const openAct = (id) => {
    if (!index.has(id)) return;
    (open[id] = open[id] || []).push({ y1: y, level: open[id] ? open[id].length : 0 });
  };
  const closeAct = (id, atY) => {
    const st = open[id];
    if (!st || !st.length) return;
    const rec = st.pop();
    const i = index.get(id);
    const lvl = rec.level;
    activations.push({
      type: parts[i].type,
      x: parts[i].cx - L.barW / 2 + lvl * L.barNest,
      w: L.barW,
      y1: rec.y1,
      y2: Math.max(atY, rec.y1 + 12),
    });
  };

  for (const ev of events) {
    if (ev.kind === 'message') {
      const fi = index.get(ev.from);
      const ti = index.get(ev.to);
      if (fi == null || ti == null) continue;
      touch(fi); touch(ti);

      if (ev.self) {
        const baseX = edge(ev.from, fi, fi + 1); // self loops bulge to the right
        messages.push({
          self: true, x1: baseX, y1: y, w: L.selfW, h: L.selfH,
          line: ev.line, head: ev.head, label: ev.label,
          number: ir.meta?.autonumber ? num++ : null,
        });
        if (ev.activate) openAct(ev.to);
        if (ev.deactivate) closeAct(ev.from, y + L.selfH);
        y += L.selfH + 10;
      } else {
        if (ev.activate) openAct(ev.to);
        const x1 = edge(ev.from, fi, ti);
        const x2 = edge(ev.to, ti, fi);
        messages.push({
          self: false, x1, y1: y, x2, y2: y,
          line: ev.line, head: ev.head, label: ev.label,
          dir: ti > fi ? 1 : -1,
          number: ir.meta?.autonumber ? num++ : null,
        });
        if (ev.deactivate) closeAct(ev.from, y);
        y += L.msgGap;
      }
    } else if (ev.kind === 'activate') {
      openAct(ev.id);
    } else if (ev.kind === 'deactivate') {
      closeAct(ev.id, y);
    } else if (ev.kind === 'note') {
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
      } else if (ev.placement === 'left') {
        nw = tw; nx = parts[ids[0]].cx - parts[ids[0]].w / 2 - 16 - nw;
      } else {
        nw = tw; nx = parts[ids[0]].cx + parts[ids[0]].w / 2 + 16;
      }
      y += L.noteGapY;
      notes.push({ x: nx, y, w: nw, h: L.noteH, text: ev.text });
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

  // close any activations left open at the bottom of the timeline
  for (const id of Object.keys(open)) while (open[id] && open[id].length) closeAct(id, y);

  const lifelineBottom = y + 6;
  const rightX = parts.length ? Math.max(...parts.map((p) => p.x + p.w)) : 200;
  const fragRight = fragments.length ? Math.max(...fragments.map((f) => f.x + f.w)) : 0;
  const noteRight = notes.length ? Math.max(...notes.map((n) => n.x + n.w)) : 0;
  const noteLeft = notes.length ? Math.min(...notes.map((n) => n.x)) : L.marginX;
  const W = Math.ceil(Math.max(rightX, fragRight, noteRight) + L.marginX);
  const H = Math.ceil(lifelineBottom + L.bottomPad);
  const minX = Math.min(L.marginX, noteLeft - 8);

  return {
    title: ir.meta?.title || '',
    participants: parts.map((p) => ({ id: p.id, label: p.label, type: p.type, cx: p.cx, x: p.x, w: p.w, top: L.partTop, h: L.partH })),
    lifelines: parts.map((p) => ({ cx: p.cx, top: lifelineTop, bottom: lifelineBottom })),
    activations,
    messages,
    notes,
    fragments,
    viewBox: [W, H],
    minX,
    lifelineTop,
    lifelineBottom,
  };
}
