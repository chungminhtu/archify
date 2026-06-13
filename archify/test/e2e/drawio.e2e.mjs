// Diagram Canvas (draw.io-style freeform editor) Phase 1 proof.
// Drives the real editor: add from palette, move, connect, label, delete, undo.

import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillRoot = path.resolve(__dirname, '../..');
const gen = path.join(skillRoot, 'renderers/drawio.mjs');
const shotDir = process.env.SHOTDIR || path.join(__dirname, 'proof-drawio', 'shots');
const resultsPath = process.env.RESULTS || path.join(__dirname, 'proof-drawio', 'results.json');
fs.mkdirSync(shotDir, { recursive: true });

const out = path.join(os.tmpdir(), 'drawio-e2e.html');
execFileSync('node', [gen, out], { stdio: 'pipe' });

const results = [];
let current = null;
const feature = (key, name) => { current = { key, name, checks: [], shot: null }; results.push(current); return current; };
const check = (name, cond, detail) => {
  const ok = !!cond; current.checks.push({ name, ok, detail: detail || '' });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || !detail ? '' : '  — ' + detail));
  return ok;
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1100 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto('file://' + out);
await page.waitForTimeout(500);

const m = () => page.evaluate(() => window.__dw.model());
const screenOf = (id) => page.evaluate((sid) => {
  const mod = window.__dw.model(); const s = mod.shapes.find((x) => x.id === sid);
  const svg = document.querySelector('.diagram-container svg'); const ctm = svg.getScreenCTM();
  const pt = (x, y) => { const p = svg.createSVGPoint(); p.x = x; p.y = y; const q = p.matrixTransform(ctm); return { x: q.x, y: q.y }; };
  return { c: pt(s.x + s.w / 2, s.y + s.h / 2), e: pt(s.x + s.w, s.y + s.h / 2), x: s.x, y: s.y };
}, id);

// === 1. shell + palette ======================================================
feature('dw-shell', 'Editor shell: palette + canvas + starter diagram');
{
  const s = await page.evaluate(() => ({ pal: document.querySelectorAll('.dw-pal button').length, shapes: document.querySelectorAll('.dw-shapes g[data-shape]').length, edges: document.querySelectorAll('path[data-edge]').length, dw: typeof window.__dw }));
  check('shape palette present (7 shapes)', s.pal === 7, 'palette=' + s.pal);
  check('canvas has starter shapes + connectors', s.shapes >= 3 && s.edges >= 2, JSON.stringify(s));
  await page.locator('.dw-wrap').screenshot({ path: path.join(shotDir, 'dw-shell.png') });
  current.shot = path.join(shotDir, 'dw-shell.png');
}

// === 2. add a shape from the palette =========================================
feature('dw-add', 'Clicking a palette shape adds it to the canvas');
{
  const before = (await m()).shapes.length;
  await page.click('.dw-pal button:has-text("Diamond")');
  await page.waitForTimeout(150);
  const after = (await m()).shapes.length;
  check('palette click added a shape', after === before + 1, before + ' -> ' + after);
  const added = (await m()).shapes[after - 1];
  check('added shape is the chosen type', added.type === 'diamond', added.type);
}

// === 3. move a shape by dragging =============================================
feature('dw-move', 'Dragging a shape moves it on the canvas');
{
  const id = (await m()).shapes[0].id;
  const r = await screenOf(id);
  await page.mouse.move(r.c.x, r.c.y);
  await page.mouse.down();
  await page.mouse.move(r.c.x + 120, r.c.y + 80, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const s = (await m()).shapes.find((x) => x.id === id);
  check('shape position changed after drag', Math.abs(s.x - r.x) > 40 && Math.abs(s.y - r.y) > 30, 'dx=' + (s.x - r.x) + ' dy=' + (s.y - r.y));
}

// === 4. connect two shapes via a port ========================================
feature('dw-connect', 'Dragging from a shape port to another shape creates a connector');
{
  const mod = await m();
  const a = mod.shapes[0].id; const b = mod.shapes[1].id;
  const beforeEdges = mod.edges.length;
  // select A so its ports render, then drag its east port onto B
  let ra = await screenOf(a);
  await page.mouse.click(ra.c.x, ra.c.y);
  await page.waitForTimeout(120);
  ra = await screenOf(a);
  const rb = await screenOf(b);
  await page.mouse.move(ra.e.x, ra.e.y);
  await page.mouse.down();
  await page.mouse.move(rb.c.x, rb.c.y, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const afterEdges = (await m()).edges.length;
  check('a new connector was created', afterEdges === beforeEdges + 1, beforeEdges + ' -> ' + afterEdges);
  await page.locator('.dw-wrap').screenshot({ path: path.join(shotDir, 'dw-connect.png') });
  current.shot = path.join(shotDir, 'dw-connect.png');
}

// === 5. edit a label via double-click ========================================
feature('dw-label', 'Double-click edits a shape label');
{
  const id = (await m()).shapes[0].id;
  const r = await screenOf(id);
  await page.mouse.dblclick(r.c.x, r.c.y);
  await page.waitForTimeout(150);
  const hasInput = await page.evaluate(() => !!document.querySelector('input.dw-lbl'));
  check('inline label editor opened', hasInput, '');
  await page.fill('input.dw-lbl', 'Renamed Node');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  const s = (await m()).shapes.find((x) => x.id === id);
  check('label updated to typed text', s.label === 'Renamed Node', s.label);
}

// === 6. delete + undo ========================================================
feature('dw-delete-undo', 'Delete removes the selected shape; undo restores it');
{
  const before = (await m()).shapes.length;
  const id = (await m()).shapes[0].id;
  const r = await screenOf(id);
  await page.mouse.click(r.c.x, r.c.y);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(150);
  const afterDel = (await m()).shapes.length;
  check('Delete removed the selected shape', afterDel === before - 1, before + ' -> ' + afterDel);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await page.waitForTimeout(150);
  const afterUndo = (await m()).shapes.length;
  check('Undo restored the shape', afterUndo === before, afterDel + ' -> ' + afterUndo);
}

feature('dw-noerror', 'No uncaught page errors');
check('zero uncaught page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
current.shot = path.join(shotDir, 'dw-connect.png');

await browser.close();

const flat = results.flatMap((f) => f.checks);
const passed = flat.filter((c) => c.ok).length;
fs.writeFileSync(resultsPath, JSON.stringify({
  arch: 'Diagram Canvas — draw.io-style freeform editor (Phase 1 MVP)',
  generatedAt: new Date().toISOString(), nodeVersion: process.version, browserVersion: 'Chromium (headless)',
  total: flat.length, passed, failed: flat.length - passed, fatal: null, features: results,
}, null, 2));
console.log('\n' + passed + '/' + flat.length + ' checks passed across ' + results.length + ' features');
if (passed !== flat.length) process.exit(1);
