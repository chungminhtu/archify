// Diagram Canvas (draw.io-style editor) — full feature proof.
// Drives the REAL editor for every feature and captures a screenshot per feature
// (no feature is left without a frame). Asserts real state, not just existence.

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
const page = await browser.newPage({ viewport: { width: 1680, height: 1100 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto('file://' + out);
await page.waitForTimeout(500);

const m = () => page.evaluate(() => window.__dw.model());
const ev = (fn, arg) => page.evaluate(fn, arg);
// EVERY feature ends here — guarantees a screenshot, never "no screenshot".
async function shot(key) {
  const f = path.join(shotDir, key + '.png');
  try { await page.locator('.dw-wrap').screenshot({ path: f }); } catch (e) { await page.screenshot({ path: f }); }
  if (current) current.shot = f;
}
const screenOf = (id) => page.evaluate((sid) => {
  const mod = window.__dw.model(); const s = mod.shapes.find((x) => x.id === sid);
  const svg = document.querySelector('.diagram-container svg'); const ctm = svg.getScreenCTM();
  const pt = (x, y) => { const p = svg.createSVGPoint(); p.x = x; p.y = y; const q = p.matrixTransform(ctm); return { x: q.x, y: q.y }; };
  return { c: pt(s.x + s.w / 2, s.y + s.h / 2), e: pt(s.x + s.w, s.y + s.h / 2), se: pt(s.x + s.w, s.y + s.h), x: s.x, y: s.y, w: s.w, h: s.h };
}, id);
const reseed = () => ev(() => { window.__dw.fromXml('<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="a" value="A" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="160" y="160" width="120" height="60" as="geometry"/></mxCell><mxCell id="b" value="B" style="" vertex="1" parent="1"><mxGeometry x="420" y="160" width="120" height="60" as="geometry"/></mxCell><mxCell id="c" value="C" style="ellipse;" vertex="1" parent="1"><mxGeometry x="420" y="340" width="120" height="60" as="geometry"/></mxCell></root></mxGraphModel>'); });

async function run() {
  // 1. shell
  feature('dw-shell', 'Editor shell: palette + canvas + starter diagram');
  { const s = await ev(() => ({ pal: document.querySelectorAll('.dw-pal button').length, shapes: document.querySelectorAll('.dw-shapes g[data-shape]').length, edges: document.querySelectorAll('path[data-edge]').length, dw: typeof window.__dw }));
    check('11-shape palette present', s.pal === 11, 'palette=' + s.pal);
    check('starter shapes + connectors drawn', s.shapes >= 3 && s.edges >= 2, JSON.stringify(s)); }
  await shot('dw-shell');

  // 2. add
  feature('dw-add', 'Palette click adds a shape');
  { const b = (await m()).shapes.length; await page.click('.dw-pal button:has-text("Hexagon")'); await page.waitForTimeout(120);
    const a = (await m()).shapes; check('shape added', a.length === b + 1, b + '->' + a.length); check('correct type', a[a.length - 1].type === 'hexagon', a[a.length - 1].type); }
  await shot('dw-add');

  // 3. move
  feature('dw-move', 'Dragging a shape moves it');
  { reseed && await reseed(); await page.waitForTimeout(100); const id = (await m()).shapes[0].id; const r = await screenOf(id);
    await page.mouse.move(r.c.x, r.c.y); await page.mouse.down(); await page.mouse.move(r.c.x + 120, r.c.y + 80, { steps: 10 }); await page.mouse.up(); await page.waitForTimeout(120);
    const s = (await m()).shapes.find((x) => x.id === id); check('position changed', Math.abs(s.x - r.x) > 40 && Math.abs(s.y - r.y) > 30, 'd=' + (s.x - r.x) + ',' + (s.y - r.y)); }
  await shot('dw-move');

  // 4. resize
  feature('dw-resize', 'Corner handle resizes the shape');
  { reseed && await reseed(); await page.waitForTimeout(100); const id = (await m()).shapes[0].id; await page.mouse.click((await screenOf(id)).c.x, (await screenOf(id)).c.y); await page.waitForTimeout(80);
    const r = await screenOf(id); await page.mouse.move(r.se.x, r.se.y); await page.mouse.down(); await page.mouse.move(r.se.x + 60, r.se.y + 40, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(120);
    const s = (await m()).shapes.find((x) => x.id === id); check('width or height grew', s.w > r.w + 20 || s.h > r.h + 10, 'w=' + s.w + ' h=' + s.h); }
  await shot('dw-resize');

  // 5. connect
  feature('dw-connect', 'Port-drag creates an orthogonal connector');
  { reseed && await reseed(); await page.waitForTimeout(120); const mod = await m(); const a = mod.shapes[0].id, b = mod.shapes[1].id; const be = mod.edges.length;
    let ra = await screenOf(a); await page.mouse.click(ra.c.x, ra.c.y); await page.waitForTimeout(100); ra = await screenOf(a); const rb = await screenOf(b);
    await page.mouse.move(ra.e.x, ra.e.y); await page.mouse.down(); await page.mouse.move(rb.c.x, rb.c.y, { steps: 12 }); await page.mouse.up(); await page.waitForTimeout(120);
    check('connector created', (await m()).edges.length === be + 1, be + '->' + (await m()).edges.length); }
  await shot('dw-connect');

  // 6. label
  feature('dw-label', 'Double-click edits a label');
  { const id = (await m()).shapes[0].id; const r = await screenOf(id); await page.mouse.dblclick(r.c.x, r.c.y); await page.waitForTimeout(150);
    check('inline editor opened', await ev(() => !!document.querySelector('input.dw-lbl')), '');
    await page.fill('input.dw-lbl', 'Renamed'); await page.keyboard.press('Enter'); await page.waitForTimeout(120);
    check('label updated', (await m()).shapes.find((x) => x.id === id).label === 'Renamed', ''); }
  await shot('dw-label');

  // 7. delete + undo
  feature('dw-delete-undo', 'Delete removes; Undo restores');
  { const before = (await m()).shapes.length; const id = (await m()).shapes[0].id; const r = await screenOf(id);
    await page.mouse.click(r.c.x, r.c.y); await page.keyboard.press('Delete'); await page.waitForTimeout(100);
    check('deleted', (await m()).shapes.length === before - 1, '');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z'); await page.waitForTimeout(100);
    check('undo restored', (await m()).shapes.length === before, ''); }
  await shot('dw-delete-undo');

  // 8. style
  feature('dw-style', 'Style panel sets fill color');
  { const id = (await m()).shapes[0].id; const r = await screenOf(id); await page.mouse.click(r.c.x, r.c.y); await page.waitForTimeout(80);
    await ev(() => { const i = document.querySelector('#dw-fill'); i.value = '#ffcc00'; i.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForTimeout(100);
    check('fill applied', (await m()).shapes.find((x) => x.id === id).fill === '#ffcc00', ''); }
  await shot('dw-style');

  // 9. z-order front/back
  feature('dw-zorder', 'Bring to Front reorders to top');
  { const first = (await m()).shapes[0].id; await page.mouse.click((await screenOf(first)).c.x, (await screenOf(first)).c.y); await page.click('#dw-front'); await page.waitForTimeout(100);
    const ids = (await m()).shapes.map((x) => x.id); check('moved to front', ids[ids.length - 1] === first, ''); }
  await shot('dw-zorder');

  // 10. z-step
  feature('dw-zstep', 'Send Backward moves one step down');
  { const ids0 = (await m()).shapes.map((x) => x.id); const last = ids0[ids0.length - 1];
    await page.mouse.click((await screenOf(last)).c.x, (await screenOf(last)).c.y); await page.click('#dw-bwd'); await page.waitForTimeout(100);
    const ids = (await m()).shapes.map((x) => x.id); check('shape moved one step back', ids[ids.length - 1] !== last && ids.indexOf(last) === ids.length - 2, 'idx=' + ids.indexOf(last)); }
  await shot('dw-zstep');

  // 11. group
  feature('dw-group', 'Group: selecting a member selects the group');
  { reseed && await reseed(); await page.waitForTimeout(120); const mod = await m(); const a = mod.shapes[0].id, b = mod.shapes[1].id;
    await ev((ids) => window.__dw.setSel(ids), [a, b]);
    await page.click('#dw-group'); await page.waitForTimeout(100);
    const sa = (await m()).shapes.find((x) => x.id === a), sb = (await m()).shapes.find((x) => x.id === b);
    check('shared groupId', !!sa.groupId && sa.groupId === sb.groupId, '');
    await ev(() => window.__dw.setSel([])); await page.mouse.click((await screenOf(a)).c.x, (await screenOf(a)).c.y); await page.waitForTimeout(80);
    check('clicking member selects group', (await ev(() => window.__dw.sel().length)) === 2, ''); }
  await shot('dw-group');

  // 12. alignment guide
  feature('dw-guide', 'Dragging near another shape shows an alignment guide');
  { reseed && await reseed(); await page.waitForTimeout(120); const mod = await m(); const a = mod.shapes[2].id, b = mod.shapes[0].id;
    const ra = await screenOf(a); const rb = await screenOf(b);
    await page.mouse.move(ra.c.x, ra.c.y); await page.mouse.down(); await page.mouse.move(rb.c.x, ra.c.y + 30, { steps: 12 });
    check('magenta guide shown mid-drag', await ev(() => !!document.querySelector('.diagram-container svg line.dw-guide')), '');
    await page.mouse.up(); await page.waitForTimeout(80);
    check('guide cleared on drop', await ev(() => !document.querySelector('.diagram-container svg line.dw-guide')), ''); }
  await shot('dw-guide');

  // 13. zoom
  feature('dw-zoom', 'Zoom in/out/fit/reset change the scale');
  { await ev(() => window.__dw.zoomReset()); const s0 = await ev(() => window.__dw.getScale());
    await ev(() => window.__dw.zoomIn()); const s1 = await ev(() => window.__dw.getScale());
    check('zoom in increases scale', s1 > s0, s0 + '->' + s1);
    await ev(() => window.__dw.zoomReset()); check('reset returns to 1', (await ev(() => window.__dw.getScale())) === 1, '');
    await ev(() => window.__dw.zoomFit()); check('fit produces a finite positive scale', (await ev(() => window.__dw.getScale())) > 0, ''); }
  await ev(() => window.__dw.zoomReset());
  await shot('dw-zoom');

  // 14. grid toggle
  feature('dw-grid', 'Grid can be toggled off and on');
  { const g0 = await ev(() => window.__dw.gridOn()); await ev(() => window.__dw.toggleGrid()); const g1 = await ev(() => window.__dw.gridOn());
    check('grid state flips', g0 !== g1, g0 + '->' + g1); await ev(() => window.__dw.toggleGrid()); }
  await shot('dw-grid');

  // 15. duplicate
  feature('dw-duplicate', 'Duplicate (Ctrl+D) clones the selection');
  { reseed && await reseed(); await page.waitForTimeout(100); const before = (await m()).shapes.length; const id = (await m()).shapes[0].id;
    await page.mouse.click((await screenOf(id)).c.x, (await screenOf(id)).c.y);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+d' : 'Control+d'); await page.waitForTimeout(100);
    check('a clone was added', (await m()).shapes.length === before + 1, ''); }
  await shot('dw-duplicate');

  // 16. nudge
  feature('dw-nudge', 'Arrow keys nudge the selected shape');
  { const id = (await m()).shapes[0].id; await ev((i) => window.__dw.setSel([i]), id); await page.mouse.move(800, 600);
    const x0 = (await m()).shapes.find((x) => x.id === id).x;
    await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await page.waitForTimeout(80);
    check('shape x increased by 2', (await m()).shapes.find((x) => x.id === id).x === x0 + 2, ''); }
  await shot('dw-nudge');

  // 17. select all
  feature('dw-selall', 'Ctrl+A selects all shapes');
  { await page.mouse.click(900, 700); await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a'); await page.waitForTimeout(80);
    check('all shapes selected', (await ev(() => window.__dw.sel().length)) === (await m()).shapes.length, ''); }
  await shot('dw-selall');

  // 18. clipboard
  feature('dw-clipboard', 'Copy + Paste adds copies');
  { reseed && await reseed(); await page.waitForTimeout(100); const before = (await m()).shapes.length;
    await ev(() => window.__dw.setSel(window.__dw.model().shapes.slice(0, 2).map((s) => s.id)));
    await ev(() => window.__dw.copy()); await ev(() => window.__dw.paste()); await page.waitForTimeout(80);
    check('two pasted shapes added', (await m()).shapes.length === before + 2, ''); }
  await shot('dw-clipboard');

  // 19. align
  feature('dw-align', 'Align left puts selected shapes at the same x');
  { reseed && await reseed(); await page.waitForTimeout(100);
    await ev(() => window.__dw.setSel(window.__dw.model().shapes.map((s) => s.id)));
    await ev(() => window.__dw.align('left')); await page.waitForTimeout(80);
    const xs = (await m()).shapes.map((s) => s.x); check('all x equal after align-left', xs.every((x) => x === xs[0]), xs.join(',')); }
  await shot('dw-align');

  // 20. distribute
  feature('dw-distribute', 'Distribute horizontally equalizes spacing');
  { reseed && await reseed(); await page.waitForTimeout(100);
    // spread to 3 distinct x first
    await ev(() => { var m = window.__dw.model(); m.shapes[0].x = 100; m.shapes[1].x = 250; m.shapes[2].x = 700; window.__dw.render(); });
    await ev(() => window.__dw.setSel(window.__dw.model().shapes.map((s) => s.id)));
    await ev(() => window.__dw.distribute('h')); await page.waitForTimeout(80);
    const xs = (await m()).shapes.map((s) => s.x).sort((a, b) => a - b);
    const g1 = xs[1] - xs[0], g2 = xs[2] - xs[1]; check('equal gaps after distribute', Math.abs(g1 - g2) < 2, 'gaps=' + g1 + ',' + g2); }
  await shot('dw-distribute');

  // 21. rotate
  feature('dw-rotate', 'Rotate sets a rotation transform');
  { const id = (await m()).shapes[0].id; await ev((i) => window.__dw.setSel([i]), id); await ev(() => window.__dw.rotate()); await page.waitForTimeout(80);
    check('rotation stored', (await m()).shapes.find((x) => x.id === id).rotation === 90, '');
    check('rotate transform rendered', await ev((i) => { const g = document.querySelector('g[data-shape="' + i + '"]'); return /rotate\(/.test(g.getAttribute('transform') || ''); }, id), ''); }
  await shot('dw-rotate');

  // 22. autosize
  feature('dw-autosize', 'Autosize fits the shape width to its label');
  { reseed && await reseed(); await page.waitForTimeout(100); const id = (await m()).shapes[0].id;
    await ev((i) => { var s = window.__dw.model().shapes.find((x) => x.id === i); s.label = 'A very long label here'; window.__dw.setSel([i]); }, id);
    const w0 = (await m()).shapes.find((x) => x.id === id).w; await ev(() => window.__dw.autosize()); await page.waitForTimeout(80);
    check('width grew to fit label', (await m()).shapes.find((x) => x.id === id).w > w0, ''); }
  await shot('dw-autosize');

  // 23. context menu
  feature('dw-context', 'Right-click opens a context menu that acts on the shape');
  { reseed && await reseed(); await page.waitForTimeout(100); const id = (await m()).shapes[0].id; const r = await screenOf(id);
    await page.mouse.click(r.c.x, r.c.y, { button: 'right' }); await page.waitForTimeout(120);
    check('context menu shown', await ev(() => !!document.querySelector('.dw-menu')), '');
    const before = (await m()).shapes.length;
    await page.click('.dw-menu button:has-text("Duplicate")'); await page.waitForTimeout(100);
    check('menu action (Duplicate) worked', (await m()).shapes.length === before + 1, ''); }
  await shot('dw-context');

  // 24. export .drawio
  feature('dw-export-xml', 'Exports valid draw.io mxGraphModel XML');
  { const xml = await ev(() => window.__dw.toXml());
    check('mxfile/mxGraphModel document', /<mxfile/.test(xml) && /<mxGraphModel/.test(xml) && /<\/root><\/mxGraphModel>/.test(xml), '');
    check('has vertex mxCells with geometry', /vertex="1"/.test(xml) && /<mxGeometry /.test(xml), ''); }
  await shot('dw-export-xml');

  // 25. round-trip
  feature('dw-roundtrip', 'model -> .drawio -> model preserves shapes/edges');
  { const before = await m(); const xml = await ev(() => window.__dw.toXml());
    const rt = await ev((x) => window.__dw.fromXml(x), xml);
    check('counts preserved', rt.shapes.length === before.shapes.length && rt.edges.length === before.edges.length, before.shapes.length + '/' + before.edges.length + ' -> ' + rt.shapes.length + '/' + rt.edges.length); }
  await shot('dw-roundtrip');

  // 26. import real draw.io xml
  feature('dw-import-xml', 'Imports hand-written draw.io XML, mapping shapes');
  { const sample = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>'
      + '<mxCell id="n1" value="Start" style="rounded=1;fillColor=#dae8fc;" vertex="1" parent="1"><mxGeometry x="80" y="80" width="120" height="60" as="geometry"/></mxCell>'
      + '<mxCell id="n2" value="Decide" style="rhombus;" vertex="1" parent="1"><mxGeometry x="80" y="220" width="120" height="80" as="geometry"/></mxCell>'
      + '<mxCell id="n3" value="DB" style="shape=cylinder3;" vertex="1" parent="1"><mxGeometry x="320" y="220" width="90" height="80" as="geometry"/></mxCell>'
      + '<mxCell id="e1" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="n1" target="n2"><mxGeometry relative="1" as="geometry"/></mxCell>'
      + '</root></mxGraphModel>';
    await ev((x) => window.__dw.fromXml(x), sample); await page.waitForTimeout(120);
    const mod = await m(); const t = (id) => (mod.shapes.find((s) => s.id === id) || {}).type;
    check('3 shapes + 1 edge imported', mod.shapes.length === 3 && mod.edges.length === 1, mod.shapes.length + '/' + mod.edges.length);
    check('styles mapped to types', t('n1') === 'rounded' && t('n2') === 'diamond' && t('n3') === 'cylinder', t('n1') + ',' + t('n2') + ',' + t('n3'));
    check('fillColor imported', (mod.shapes.find((s) => s.id === 'n1') || {}).fill === '#dae8fc', '');
    check('rendered on canvas', (await ev(() => document.querySelectorAll('.dw-shapes g[data-shape]').length)) === 3, ''); }
  await shot('dw-import-xml');

  // 27. label safety on import (regression for validator-found bug)
  feature('dw-label-safe', 'Import keeps literal angle brackets, strips only real HTML tags');
  { await ev(() => window.__dw.fromXml('<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>'
      + '<mxCell id="p1" value="List&lt;T&gt; item" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="80" y="80" width="160" height="60" as="geometry"/></mxCell>'
      + '<mxCell id="p2" value="&lt;div&gt;Hi &lt;b&gt;there&lt;/b&gt;&lt;/div&gt;" style="" vertex="1" parent="1"><mxGeometry x="320" y="80" width="160" height="60" as="geometry"/></mxCell>'
      + '</root></mxGraphModel>')); await page.waitForTimeout(120);
    const mod = await m();
    check('literal "List<T> item" preserved', (mod.shapes.find((s) => s.id === 'p1') || {}).label === 'List<T> item', (mod.shapes.find((s) => s.id === 'p1') || {}).label);
    check('real HTML tags stripped to "Hi there"', (mod.shapes.find((s) => s.id === 'p2') || {}).label === 'Hi there', (mod.shapes.find((s) => s.id === 'p2') || {}).label); }
  await shot('dw-label-safe');

  feature('dw-noerror', 'No uncaught page errors across the whole session');
  check('zero uncaught page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  await shot('dw-noerror');
}

let fatal = null;
try { await run(); } catch (e) { fatal = e; console.error('FATAL', e.stack || e.message); }
await browser.close();

const flat = results.flatMap((f) => f.checks);
const passed = flat.filter((c) => c.ok).length;
const noShot = results.filter((f) => !f.shot).map((f) => f.key);
fs.writeFileSync(resultsPath, JSON.stringify({
  arch: 'Diagram Canvas — draw.io-style editor (full feature proof)',
  generatedAt: new Date().toISOString(), nodeVersion: process.version, browserVersion: 'Chromium (headless)',
  total: flat.length, passed, failed: flat.length - passed, fatal: fatal ? (fatal.stack || fatal.message) : null, features: results,
}, null, 2));
console.log('\n' + passed + '/' + flat.length + ' checks passed across ' + results.length + ' features');
console.log('features missing a screenshot: ' + (noShot.length ? noShot.join(', ') : 'NONE'));
if (fatal || passed !== flat.length || noShot.length) process.exit(1);
