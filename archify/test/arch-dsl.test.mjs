// .arch DSL coverage: grammar, permission annotations, position pins, and the
// editor round-trip guarantee — parse(serialize(x)) must preserve every
// component (by id), connection, boundary, and pin, and a fully pinned file
// must come back as layout:"manual" so a re-render reproduces it exactly.
//
//   node --test test/arch-dsl.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parse, serialize } from '../renderers/architecture/arch-dsl.mjs';

const SRC = `
arch "Demo" "subtitle here"

group "SERVICES" {
  backend api "api-svc" (":8080") [Order lifecycle | Outbox events] {perm: admin}
  backend worker "worker-svc"
}
secgroup "SAFETY" {
  security guard "guard" (":8000")
}
external users "Users"
database pg "PostgreSQL" @ 100,200

users ==> api : HTTPS [perm: end-user JWT]
api --> pg : SQL
api -.-> worker : jobs
api ~~> guard : check

card rose "Notes" [one | two]
`;

test('dsl: parses components, groups, arrows, perms, cards', () => {
  const arch = parse(SRC);
  assert.equal(arch.meta.title, 'Demo');
  assert.equal(arch.meta.subtitle, 'subtitle here');
  assert.equal(arch.components.length, 5);
  const api = arch.components.find((c) => c.id === 'api');
  assert.equal(api.sublabel, ':8080');
  assert.deepEqual(api.bullets, ['Order lifecycle', 'Outbox events']);
  assert.equal(api.tag, 'perm: admin');
  assert.deepEqual(arch.components.find((c) => c.id === 'pg').pos, [100, 200]);
  assert.equal(arch.boundaries.length, 2);
  assert.equal(arch.boundaries[1].kind, 'security-group');
  assert.equal(arch.connections.length, 4);
  assert.equal(arch.connections[0].variant, 'emphasis');
  assert.equal(arch.connections[0].perm, 'end-user JWT');
  assert.equal(arch.connections[2].variant, 'dashed');
  assert.equal(arch.connections[3].variant, 'security');
  assert.deepEqual(arch.cards[0].items, ['one', 'two']);
  assert.equal(arch.meta.layout, 'auto'); // not all pinned
});

test('dsl: parse errors carry line numbers', () => {
  assert.throws(() => parse('arch "x"\nbogus line here'), /line 2/);
  assert.throws(() => parse('group "open" {'), /never closed/);
});

test('dsl: round-trip preserves everything by id, pins force manual mode', () => {
  const a1 = parse(SRC);
  a1.components.forEach((c, i) => { c.pos = [i * 16, i * 24]; });
  const a2 = parse(serialize(a1));
  assert.equal(a2.meta.layout, 'manual');
  const byId = new Map(a2.components.map((c) => [c.id, c]));
  for (const c of a1.components) {
    const d = byId.get(c.id);
    assert.ok(d, `missing ${c.id}`);
    assert.deepEqual(d.pos, c.pos);
    assert.equal(d.label, c.label);
    assert.equal(d.sublabel, c.sublabel);
    assert.deepEqual(d.bullets, c.bullets);
    assert.equal(d.tag, c.tag);
  }
  const key = (x) => `${x.from}|${x.to}|${x.label || ''}|${x.variant || ''}|${x.perm || ''}`;
  assert.deepEqual(a2.connections.map(key).sort(), a1.connections.map(key).sort());
  assert.deepEqual(
    a2.boundaries.map((b) => [b.kind, b.label, [...b.wraps].sort()]),
    a1.boundaries.map((b) => [b.kind, b.label, [...b.wraps].sort()]),
  );
});

test('dsl: edge route pins parse and round-trip', () => {
  const src = 'arch "x"\nbackend a "A" @ 0,0\nbackend b "B" @ 300,0\na ==> b : hot [perm: jwt] @ 130,30 200,30 200,80 300,80\n';
  const arch = parse(src);
  assert.deepEqual(arch.connections[0].points, [[130, 30], [200, 30], [200, 80], [300, 80]]);
  assert.equal(arch.connections[0].perm, 'jwt');
  const again = parse(serialize(arch));
  assert.deepEqual(again.connections[0].points, arch.connections[0].points);
});

test('dsl: icon attribute parses and round-trips alongside perm', () => {
  const src = 'arch "x"\ndatabase pg "PostgreSQL" ("HA") [a | b] {perm: ro} {icon: postgresql} @ 10,20\n';
  const arch = parse(src);
  const c = arch.components[0];
  assert.equal(c.icon, 'postgresql');
  assert.equal(c.tag, 'perm: ro');
  assert.deepEqual(c.pos, [10, 20]);
  const again = parse(serialize(arch));
  assert.equal(again.components[0].icon, 'postgresql');
  assert.equal(again.components[0].tag, 'perm: ro');
});
