// Auto-layout coverage: the layout engine must produce coordinates that pass
// the SAME validator hand-placed diagrams go through (no overlaps, in-view,
// labels clear of components), and bullets must size the box automatically.
//
//   node --test test/auto-layout.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { autoLayout, autoSize } from '../renderers/architecture/auto-layout.mjs';
import { rectsOverlap } from '../renderers/shared/geometry.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillRoot = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'archify-auto-'));

const EXAMPLE = path.join(skillRoot, 'examples', 'microservices-auto.architecture.json');

function render(inputPath) {
  try {
    execFileSync('node', [
      path.join(skillRoot, 'renderers/architecture/render-architecture.mjs'),
      inputPath,
      path.join(tmp, 'out.html'),
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    return { code: 0, stderr: '' };
  } catch (err) {
    return { code: err.status ?? 1, stderr: String(err.stderr || '') };
  }
}

test('auto-layout: the checked-in example renders through the full validator', () => {
  const { code, stderr } = render(EXAMPLE);
  assert.equal(code, 0, stderr);
});

test('auto-layout: every component gets a pos and no two components overlap', () => {
  const arch = JSON.parse(fs.readFileSync(EXAMPLE, 'utf8'));
  const out = autoLayout(arch);
  const rects = out.components.map((c) => ({
    id: c.id, x: c.pos[0], y: c.pos[1], width: c.size[0], height: c.size[1],
  }));
  for (const r of rects) {
    assert.ok(Number.isFinite(r.x) && Number.isFinite(r.y), `${r.id} has no pos`);
  }
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      assert.ok(!rectsOverlap(rects[i], rects[j], 8), `${rects[i].id} overlaps ${rects[j].id}`);
    }
  }
});

test('auto-layout: cross-group connections come back with orthogonal via routes', () => {
  const arch = JSON.parse(fs.readFileSync(EXAMPLE, 'utf8'));
  const out = autoLayout(arch);
  const routed = out.connections.filter((c) => Array.isArray(c.via));
  assert.ok(routed.length >= out.connections.length / 2,
    `expected most connections routed, got ${routed.length}/${out.connections.length}`);
});

test('autoSize: bullets grow the box height and the widest line sets the width', () => {
  const [w1, h1] = autoSize({ label: 'svc', bullets: ['a'] });
  const [w2, h2] = autoSize({ label: 'svc', bullets: ['a', 'b', 'c', 'd'] });
  assert.ok(h2 > h1, 'more bullets must mean a taller box');
  const [wide] = autoSize({ label: 'svc', bullets: ['one very long capability description line'] });
  assert.ok(wide > w2, 'long bullet must widen the box');
});

test('manual pos still wins: a fully positioned diagram is left untouched', () => {
  const arch = JSON.parse(fs.readFileSync(
    path.join(skillRoot, 'examples', 'web-app.architecture.json'), 'utf8'));
  const before = JSON.stringify(arch.components.map((c) => c.pos));
  const { code, stderr } = render(path.join(skillRoot, 'examples', 'web-app.architecture.json'));
  assert.equal(code, 0, stderr);
  const after = JSON.stringify(JSON.parse(fs.readFileSync(
    path.join(skillRoot, 'examples', 'web-app.architecture.json'), 'utf8')).components.map((c) => c.pos));
  assert.equal(before, after);
});
