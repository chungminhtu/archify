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
  check('shape palette present (11 shapes)', s.pal === 11, 'palette=' + s.pal);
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

// === 7. style panel changes fill/stroke =====================================
feature('dw-style', 'Style panel changes the selected shape fill');
{
  const id = (await m()).shapes[0].id;
  const r = await screenOf(id);
  await page.mouse.click(r.c.x, r.c.y);
  await page.waitForTimeout(120);
  await page.evaluate(() => { const i = document.querySelector('#dw-fill'); i.value = '#ffcc00'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForTimeout(120);
  const s = (await m()).shapes.find((x) => x.id === id);
  check('selected shape fill updated from the panel', s.fill === '#ffcc00', 'fill=' + s.fill);
}

// === 8. z-order (bring to front) =============================================
feature('dw-zorder', 'Bring-to-front reorders the shape to the top');
{
  const first = (await m()).shapes[0].id;
  const r = await screenOf(first);
  await page.mouse.click(r.c.x, r.c.y);
  await page.click('#dw-front');
  await page.waitForTimeout(120);
  const ids = (await m()).shapes.map((x) => x.id);
  check('shape moved to end of z-order (front)', ids[ids.length - 1] === first, 'last=' + ids[ids.length - 1]);
}

// === 9. group two shapes =====================================================
feature('dw-group', 'Grouping two shapes; selecting one selects the group');
{
  const mod = await m(); const a = mod.shapes[0].id; const b = mod.shapes[1].id;
  const ra = await screenOf(a); const rb = await screenOf(b);
  await page.mouse.click(ra.c.x, ra.c.y);
  await page.keyboard.down('Shift'); await page.mouse.click(rb.c.x, rb.c.y); await page.keyboard.up('Shift');
  await page.click('#dw-group');
  await page.waitForTimeout(120);
  const sa = (await m()).shapes.find((x) => x.id === a); const sb = (await m()).shapes.find((x) => x.id === b);
  check('both shapes share a groupId', !!sa.groupId && sa.groupId === sb.groupId, 'g=' + sa.groupId);
  const ra2 = await screenOf(a);
  await page.mouse.click(ra2.c.x, ra2.c.y);
  await page.waitForTimeout(80);
  const selN = await page.evaluate(() => window.__dw.sel().length);
  check('clicking one grouped shape selects the whole group', selN === 2, 'selected=' + selN);
}

// === 10. alignment guide appears mid-drag ====================================
feature('dw-guide', 'Dragging a shape near another shows an alignment guide');
{
  const mod = await m();
  const a = mod.shapes[2].id; const b = mod.shapes[0].id;
  const ra = await screenOf(a); const rb = await screenOf(b);
  await page.mouse.move(ra.c.x, ra.c.y);
  await page.mouse.down();
  // drag a's center toward b's center-x so a vertical guide snaps
  await page.mouse.move(rb.c.x, ra.c.y + 30, { steps: 12 });
  const guide = await page.evaluate(() => !!document.querySelector('.diagram-container svg line.dw-guide'));
  check('a magenta alignment guide is shown mid-drag', guide, '');
  await page.mouse.up();
  await page.waitForTimeout(80);
  const gone = await page.evaluate(() => !document.querySelector('.diagram-container svg line.dw-guide'));
  check('the guide clears after drop', gone, '');
  await page.locator('.dw-wrap').screenshot({ path: path.join(shotDir, 'dw-phase2.png') });
  current.shot = path.join(shotDir, 'dw-phase2.png');
}

// === 11. export to .drawio (mxGraphModel) XML ================================
feature('dw-export-xml', 'Exports valid draw.io mxGraphModel XML');
{
  const xml = await page.evaluate(() => window.__dw.toXml());
  check('export is an mxfile/mxGraphModel document', /<mxfile/.test(xml) && /<mxGraphModel/.test(xml) && /<\/root><\/mxGraphModel>/.test(xml), 'len=' + xml.length);
  check('export contains vertex + edge mxCells', /vertex="1"/.test(xml) && /edge="1"/.test(xml), '');
}

// === 12. round-trip model -> .drawio -> model ================================
feature('dw-roundtrip', 'model -> .drawio XML -> model preserves shapes/edges/style');
{
  const before = await m();
  const xml = await page.evaluate(() => window.__dw.toXml());
  const rt = await page.evaluate((x) => window.__dw.fromXml(x), xml);
  check('shape + edge counts survive the round-trip', rt.shapes.length === before.shapes.length && rt.edges.length === before.edges.length,
    before.shapes.length + '/' + before.edges.length + ' -> ' + rt.shapes.length + '/' + rt.edges.length);
}

// === 13. import real draw.io XML =============================================
feature('dw-import-xml', 'Imports a hand-written draw.io mxGraphModel and maps shapes');
{
  const sample = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>'
    + '<mxCell id="n1" value="Start" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#dae8fc;" vertex="1" parent="1"><mxGeometry x="80" y="80" width="120" height="60" as="geometry"/></mxCell>'
    + '<mxCell id="n2" value="Decide" style="rhombus;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="80" y="220" width="120" height="80" as="geometry"/></mxCell>'
    + '<mxCell id="n3" value="DB" style="shape=cylinder3;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry x="320" y="220" width="90" height="80" as="geometry"/></mxCell>'
    + '<mxCell id="e1" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="n1" target="n2"><mxGeometry relative="1" as="geometry"/></mxCell>'
    + '</root></mxGraphModel>';
  await page.evaluate((x) => window.__dw.fromXml(x), sample);
  await page.waitForTimeout(150);
  const mod = await m();
  const t = (id) => (mod.shapes.find((s) => s.id === id) || {}).type;
  check('3 shapes + 1 edge imported', mod.shapes.length === 3 && mod.edges.length === 1, mod.shapes.length + '/' + mod.edges.length);
  check('styles mapped to shape types (rounded/diamond/cylinder)', t('n1') === 'rounded' && t('n2') === 'diamond' && t('n3') === 'cylinder', t('n1') + ',' + t('n2') + ',' + t('n3'));
  check('fillColor imported from style', (mod.shapes.find((s) => s.id === 'n1') || {}).fill === '#dae8fc', '');
  const drawn = await page.evaluate(() => document.querySelectorAll('.dw-shapes g[data-shape]').length);
  check('imported diagram rendered on the canvas', drawn === 3, 'drawn=' + drawn);
  await page.locator('.dw-wrap').screenshot({ path: path.join(shotDir, 'dw-import.png') });
  current.shot = path.join(shotDir, 'dw-import.png');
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
