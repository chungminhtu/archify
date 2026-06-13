// Unit tests for the .seq DSL parser + auto-layout (pure, no browser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, serialize } from '../renderers/sequence/seq-dsl.mjs';
import { layoutSequence } from '../renderers/sequence/seq-layout.mjs';

const SRC = `title T
actor User
participant API
database DB as Postgres
autonumber
User->API: hi
API->+DB: q
DB-->-API: rows
alt ok
  API->API: self
else nope
  API->User: 204
end
note over API: a note
`;

test('seq: participants, types and "as" labels', () => {
  const ir = parse(SRC);
  assert.equal(ir.participants.length, 3);
  assert.equal(ir.participants.find((p) => p.id === 'User').type, 'actor');
  assert.equal(ir.participants.find((p) => p.id === 'DB').type, 'database');
  assert.equal(ir.participants.find((p) => p.id === 'DB').label, 'Postgres');
  assert.equal(ir.meta.title, 'T');
  assert.equal(ir.meta.autonumber, true);
});

test('seq: arrow line/head and activation shorthand', () => {
  const ir = parse(SRC);
  const msgs = ir.events.filter((e) => e.kind === 'message');
  const q = msgs.find((m) => m.label === 'q');
  assert.equal(q.line, 'solid');
  assert.equal(q.head, 'filled');
  assert.equal(q.activate, 1); // ->+
  const rows = msgs.find((m) => m.label === 'rows');
  assert.equal(rows.line, 'dashed'); // -->
  assert.equal(rows.deactivate, 1); // -
  assert.equal(msgs.find((m) => m.label === 'self').self, true);
});

test('seq: fragment + else + note parsed in order', () => {
  const ir = parse(SRC);
  const kinds = ir.events.map((e) => e.kind);
  assert.ok(kinds.includes('fragment'));
  assert.ok(kinds.includes('else'));
  assert.ok(kinds.includes('end'));
  assert.equal(ir.events.find((e) => e.kind === 'fragment').op, 'alt');
  assert.equal(ir.events.find((e) => e.kind === 'note').text, 'a note');
});

test('seq: round-trip preserves counts', () => {
  const ir = parse(SRC);
  const ir2 = parse(serialize(ir));
  const sig = (x) => [x.participants.length,
    x.events.filter((e) => e.kind === 'message').length,
    x.events.filter((e) => e.kind === 'fragment').length,
    x.events.filter((e) => e.kind === 'note').length].join('/');
  assert.equal(sig(ir2), sig(ir));
});

test('seq: layout fragment vertically encloses its inner messages', () => {
  const scene = layoutSequence(parse(SRC));
  const alt = scene.fragments.find((f) => f.op === 'alt');
  assert.ok(alt, 'alt fragment exists');
  const inner = scene.messages.filter((m) => m.label === 'self' || m.label === '204');
  assert.ok(inner.length >= 2);
  for (const m of inner) assert.ok(m.y1 > alt.y && m.y1 < alt.y + alt.h, `${m.label} inside alt`);
  assert.equal((alt.branches || []).length, 1, 'one else divider');
});

test('seq: layout columns never overlap', () => {
  const scene = layoutSequence(parse(SRC));
  const ps = [...scene.participants].sort((a, b) => a.x - b.x);
  for (let i = 1; i < ps.length; i += 1) {
    assert.ok(ps[i].x >= ps[i - 1].x + ps[i - 1].w, 'no column overlap');
  }
});

test('seq: full sequencediagram.org arrow table decodes correctly', () => {
  const ir = parse(`participant A
participant B
A->B: s
A-->B: r
A->>B: a
A<-B: bs
A<--B: br
A<<-B: ba
A->xB: lost`);
  const m = ir.events.filter((e) => e.kind === 'message');
  assert.deepEqual([m[0].line, m[0].head], ['solid', 'filled']);     // ->
  assert.deepEqual([m[1].line, m[1].head], ['dashed', 'filled']);    // -->
  assert.deepEqual([m[2].line, m[2].head], ['solid', 'open']);       // ->>
  assert.deepEqual([m[3].from, m[3].to], ['B', 'A']);                // <- backward swap
  assert.deepEqual([m[4].line, m[4].from], ['dashed', 'B']);         // <--
  assert.deepEqual([m[5].head, m[5].from], ['open', 'B']);           // <<-
  assert.equal(m[6].lost, true);                                     // ->x
});

test('seq: hyphenated participant ids are not split by the arrow matcher', () => {
  const ir = parse('participant web-bff\nparticipant api\nweb-bff->api: call');
  const m = ir.events.find((e) => e.kind === 'message');
  assert.deepEqual([m.from, m.to], ['web-bff', 'api']);
});

test('seq: divider + extended fragment operators parse', () => {
  const ir = parse('A->B: x\ndivider PHASE 2\ncritical db up\n  A->B: y\nend');
  assert.ok(ir.events.some((e) => e.kind === 'divider' && e.text === 'PHASE 2'));
  assert.equal(ir.events.find((e) => e.kind === 'fragment').op, 'critical');
});

test('seq: participantgroup wraps its members and end closes the group', () => {
  const ir = parse('participantgroup Edge\nactor U\nparticipant W\nend\nparticipant API\nU->API: go');
  assert.equal(ir.participantGroups.length, 1);
  assert.deepEqual(ir.participantGroups[0].ids, ['U', 'W']);
  assert.equal(ir.participantGroups[0].label, 'Edge');
  // the group's `end` must NOT leak into events as a fragment-end
  assert.equal(ir.events.filter((e) => e.kind === 'end').length, 0);
});

test('seq: create/destroy/parallel/lost reach the layout scene', () => {
  const scene = layoutSequence(parse(
    'participant A\nparticipant B\nparallel on\nA->B: x\nA->B: y\nparallel off\ncreate B\nA->xB: lost\ndestroy B',
  ));
  assert.ok(scene.participants.find((p) => p.id === 'B').created, 'B created');
  assert.ok(scene.participants.find((p) => p.id === 'B').destroyed, 'B destroyed');
  assert.ok(scene.messages.some((m) => m.lost), 'lost message');
  const ys = scene.messages.map((m) => m.y1);
  assert.ok(ys.some((v, i) => ys.indexOf(v) !== i), 'parallel msgs share a y');
});

test('seq: activations are balanced (positive extent)', () => {
  const scene = layoutSequence(parse(SRC));
  assert.ok(scene.activations.length >= 1);
  for (const a of scene.activations) assert.ok(a.y2 > a.y1, 'activation has height');
});
