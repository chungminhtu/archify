// .seq DSL — a sequencediagram.org / Mermaid-style text grammar for sequence
// diagrams. parse(text) -> sequence IR; serialize(ir) -> text (round-trippable).
//
// Grammar (Phase 1):
//   # comment            (also //)
//   title <text...>
//   autonumber           (turn message numbering on)
//   participant <id> [as <label...>]     # plain box
//   actor|database|boundary|control|entity <id> [as <label>]
//   <A> -> <B>  : <label>     sync     (solid line, filled head)
//   <A> -->: <B> : <label>    return   (dashed line, filled head)   [-- = dashed]
//   <A> ->> <B> : <label>     async    (solid line, open head)      [>> = open]
//   <A> -->> <B> : <label>    async return
//   activation shorthand:  A ->+ B : x  (activate B) · B -->- A : y (deactivate B's source)
//   activate <id> / deactivate <id>
//   alt <c> / else <c> / opt <c> / loop <c> / par <c> / and <c> / end
//   note over <id>[,<id>] : <text>   ·   note left of <id> : <text>   ·   note right of <id> : ...
//   self message when <A> === <B>.
//
// Unknown lines are preserved as {kind:'unknown'} so the editor can flag them
// rather than silently dropping input.

const STEREOTYPE = new Set(['participant', 'actor', 'database', 'boundary', 'control', 'entity']);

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

  const ensure = (id, type) => {
    if (!index.has(id)) {
      index.set(id, participants.length);
      participants.push({ id, label: id, type: type || 'participant' });
    } else if (type && type !== 'participant') {
      participants[index.get(id)].type = type;
    }
    return id;
  };

  for (const rawLine of String(text).split(/\r?\n/)) {
    const t = rawLine.trim();
    if (!t || t.startsWith('#') || t.startsWith('//')) continue;
    let m;

    if ((m = t.match(/^title\s+(.+)$/i))) { meta.title = m[1].trim(); continue; }
    if (/^autonumber\b/i.test(t)) { meta.autonumber = true; continue; }

    if ((m = t.match(/^(participant|actor|database|boundary|control|entity)\s+(.+)$/i))
        && STEREOTYPE.has(m[1].toLowerCase())) {
      const type = m[1].toLowerCase();
      const rest = m[2].trim();
      const asM = rest.match(/^(.+?)\s+as\s+(.+)$/i);
      const id = asM ? unquote(asM[1]) : unquote(rest);
      const label = asM ? unquote(asM[2]) : id;
      ensure(id, type);
      const p = participants[index.get(id)];
      p.label = label;
      p.type = type;
      continue;
    }

    if ((m = t.match(/^activate\s+(\S+)/i))) { ensure(m[1]); events.push({ kind: 'activate', id: m[1] }); continue; }
    if ((m = t.match(/^deactivate\s+(\S+)/i))) { ensure(m[1]); events.push({ kind: 'deactivate', id: m[1] }); continue; }

    if ((m = t.match(/^(alt|opt|loop|par|break|critical|group)\b\s*(.*)$/i))) {
      events.push({ kind: 'fragment', op: m[1].toLowerCase(), label: m[2].trim() });
      continue;
    }
    if ((m = t.match(/^(else|and)\b\s*(.*)$/i))) { events.push({ kind: 'else', label: m[2].trim() }); continue; }
    if (/^end\b/i.test(t)) { events.push({ kind: 'end' }); continue; }

    if ((m = t.match(/^note\s+(over|left of|right of)\s+(.+?)\s*:\s*(.*)$/i))) {
      const pl = m[1].toLowerCase();
      const placement = pl.startsWith('over') ? 'over' : (pl.startsWith('left') ? 'left' : 'right');
      const ids = m[2].split(',').map((s) => s.trim()).filter(Boolean);
      ids.forEach((id) => ensure(id));
      events.push({ kind: 'note', placement, ids, text: m[3].trim() });
      continue;
    }

    // message:  from (-|--)(>|>>) (+|-)? to (: label)?
    if ((m = t.match(/^(.+?)\s*(-{1,2})(>{1,2})\s*([+\-]?)\s*([^:]+?)\s*(?::\s*(.*))?$/))) {
      const from = m[1].trim();
      const to = m[5].trim();
      ensure(from); ensure(to);
      events.push({
        kind: 'message',
        from,
        to,
        line: m[2].length === 2 ? 'dashed' : 'solid',
        head: m[3].length === 2 ? 'open' : 'filled',
        activate: m[4] === '+' ? 1 : 0,
        deactivate: m[4] === '-' ? 1 : 0,
        self: from === to,
        label: (m[6] || '').trim(),
      });
      continue;
    }

    events.push({ kind: 'unknown', text: t });
  }

  return { diagram_type: 'sequence', schema_version: 1, meta, participants, events };
}

// Serialize back to .seq text (semantic round-trip; not guaranteed byte-equal).
export function serialize(ir) {
  const out = [];
  if (ir.meta?.title) out.push('title ' + ir.meta.title);
  if (ir.meta?.autonumber) out.push('autonumber');
  if (out.length) out.push('');
  for (const p of ir.participants || []) {
    const kw = p.type && p.type !== 'participant' ? p.type : 'participant';
    out.push(p.label && p.label !== p.id ? `${kw} ${p.id} as ${p.label}` : `${kw} ${p.id}`);
  }
  out.push('');
  let indent = 0;
  const pad = () => '  '.repeat(Math.max(0, indent));
  for (const ev of ir.events || []) {
    if (ev.kind === 'message') {
      const arrow = (ev.line === 'dashed' ? '--' : '-') + (ev.head === 'open' ? '>>' : '>')
        + (ev.activate ? '+' : ev.deactivate ? '-' : '');
      out.push(`${pad()}${ev.from} ${arrow} ${ev.to}${ev.label ? ' : ' + ev.label : ''}`);
    } else if (ev.kind === 'activate') out.push(`${pad()}activate ${ev.id}`);
    else if (ev.kind === 'deactivate') out.push(`${pad()}deactivate ${ev.id}`);
    else if (ev.kind === 'note') out.push(`${pad()}note ${ev.placement === 'over' ? 'over' : ev.placement + ' of'} ${ev.ids.join(',')} : ${ev.text}`);
    else if (ev.kind === 'fragment') { out.push(`${pad()}${ev.op}${ev.label ? ' ' + ev.label : ''}`); indent += 1; }
    else if (ev.kind === 'else') { indent = Math.max(0, indent - 1); out.push(`${pad()}else${ev.label ? ' ' + ev.label : ''}`); indent += 1; }
    else if (ev.kind === 'end') { indent = Math.max(0, indent - 1); out.push(`${pad()}end`); }
    else if (ev.kind === 'unknown') out.push(`${pad()}${ev.text}`);
  }
  return out.join('\n') + '\n';
}
