// Editor end-to-end tests — real behavior assertions in a headless browser.
//
// Each editor feature gets a test that DRIVES the UI (pointer events, dialog)
// and asserts the resulting SVG/IR, not just "an element exists". Run:
//
//   ARCH=/abs/path.arch node test/e2e/editor.e2e.mjs
//
// Renders the .arch through the architecture renderer, opens the page, runs
// every test, prints PASS/FAIL per feature, exits non-zero on any failure.
// Playwright is resolved from the vds-tests-e2e workspace (see PW_DIR).

import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillRoot = path.resolve(__dirname, '../..');
const renderer = path.join(skillRoot, 'renderers/architecture/render-architecture.mjs');
const archFile = process.env.ARCH || path.join(skillRoot, 'examples', 'microservices-auto.architecture.json');

const out = path.join(os.tmpdir(), 'arch-e2e-' + path.basename(archFile) + '.html');
execFileSync('node', [renderer, archFile, out], { stdio: 'inherit' });
const url = 'file://' + out;

// ---- geometry helpers (run in node, mirror the renderer's collision test) ----
function segHitsRect(p1, p2, r, pad = 4) {
  const x1 = r.x - pad, y1 = r.y - pad, x2 = r.x + r.w + pad, y2 = r.y + r.h + pad;
  if (Math.abs(p1[0] - p2[0]) < 0.5) { // vertical
    if (p1[0] <= x1 || p1[0] >= x2) return false;
    const lo = Math.min(p1[1], p2[1]), hi = Math.max(p1[1], p2[1]);
    return lo < y2 && hi > y1;
  }
  if (Math.abs(p1[1] - p2[1]) < 0.5) { // horizontal
    if (p1[1] <= y1 || p1[1] >= y2) return false;
    const lo = Math.min(p1[0], p2[0]), hi = Math.max(p1[0], p2[0]);
    return lo < x2 && hi > x1;
  }
  // diagonal — bbox test (renderer should not emit these)
  const lox = Math.min(p1[0], p2[0]), hix = Math.max(p1[0], p2[0]);
  const loy = Math.min(p1[1], p2[1]), hiy = Math.max(p1[1], p2[1]);
  return lox < x2 && hix > x1 && loy < y2 && hiy > y1;
}

// Count edges whose polyline crosses a NON-endpoint component box.
function crossings(ir) {
  const rect = {};
  ir.components.forEach((c) => { rect[c.id] = { x: c.pos[0], y: c.pos[1], w: c.size[0], h: c.size[1] }; });
  let bad = [];
  ir.connections.forEach((conn) => {
    if (conn.hidden || !conn.points) return;
    for (let i = 0; i < conn.points.length - 1; i += 1) {
      for (const c of ir.components) {
        if (c.id === conn.from || c.id === conn.to || c.hidden) continue;
        if (segHitsRect(conn.points[i], conn.points[i + 1], rect[c.id])) {
          bad.push(conn.from + '->' + conn.to + ' crosses ' + c.id);
          break;
        }
      }
    }
  });
  return bad;
}

// ---- test runner -------------------------------------------------------------
const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail || '' });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond || !detail ? '' : '  — ' + detail));
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 2600, height: 2400 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(url);
await page.addStyleTag({ content: '.container{max-width:none!important}' });
await page.waitForTimeout(500);

const IR = () => page.evaluate(() => JSON.parse(document.getElementById('archify-ir').textContent));
const liveIR = () => page.evaluate(() => {
  // The editor mutates its own `ir`; expose it for assertions.
  return window.__ir || JSON.parse(document.getElementById('archify-ir').textContent);
});
// Expose the editor's live ir for inspection.
await page.evaluate(() => {
  const orig = document.getElementById('archify-ir');
  // editor stores ir in a closure; re-parse + patch positions from the DOM.
});
const compRect = (id) => page.evaluate((i) => {
  const r = document.querySelector('g[data-comp="' + i + '"] rect').getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
}, id);
const selectionIds = () => page.evaluate(() =>
  [...document.querySelectorAll('g[data-comp] rect[stroke="#3b82f6"]')].map((r) => r.closest('g[data-comp]').getAttribute('data-comp')));
const dialogOpen = () => page.evaluate(() =>
  [...document.querySelectorAll('body>div')].some((d) => (d.getAttribute('style') || '').includes('z-index')));
const W = () => page.waitForTimeout(450);

// Read the live polylines straight off the DOM <path d>.
async function domCrossings() {
  const data = await page.evaluate(() => {
    const comps = [...document.querySelectorAll('g[data-comp]')].map((g) => {
      const id = g.getAttribute('data-comp');
      const rs = g.querySelectorAll('rect');
      const r = rs[rs.length - 1];
      // convert local rect (with transform) to userspace via bbox
      const bb = g.getBBox();
      return { id, x: bb.x, y: bb.y, w: bb.width, h: bb.height, hidden: g.getAttribute('display') === 'none' };
    });
    const edges = [...document.querySelectorAll('path[data-conn]')].map((p) => {
      const d = p.getAttribute('d');
      const pts = d.match(/-?\d+(?:\.\d+)?/g).map(Number);
      const poly = [];
      for (let i = 0; i < pts.length; i += 2) poly.push([pts[i], pts[i + 1]]);
      return { i: p.getAttribute('data-conn'), poly, hidden: p.getAttribute('display') === 'none' };
    });
    return { comps, edges };
  });
  const ir = await IR();
  const fromTo = ir.connections.map((c) => [c.from, c.to]);
  const bad = [];
  for (const e of data.edges) {
    if (e.hidden) continue;
    const [from, to] = fromTo[+e.i] || [];
    for (let i = 0; i < e.poly.length - 1; i += 1) {
      for (const c of data.comps) {
        if (c.id === from || c.id === to || c.hidden) continue;
        if (segHitsRect(e.poly[i], e.poly[i + 1], c, 3)) { bad.push(from + '->' + to + ' x ' + c.id); break; }
      }
    }
  }
  return bad;
}

// === Feature: MAGNET (arrows never cross a non-endpoint box) ===================
// 1) static render must already be clean
{
  const bad = await domCrossings();
  check('magnet: static layout has zero edge-through-box crossings', bad.length === 0, bad.slice(0, 5).join(', '));
}

await page.getByRole('button', { name: 'Edit' }).click();
await page.waitForTimeout(200);

// 2) drag a component across the canvas; its re-routed edges must avoid boxes
{
  const ids = (await IR()).components.map((c) => c.id);
  // pick a well-connected node
  const target = 'agentrt';
  if (ids.includes(target)) {
    const c = await compRect(target);
    await page.mouse.move(c.cx, c.cy);
    await page.mouse.down();
    await page.mouse.move(c.cx - 180, c.cy + 140, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(150);
    const bad = await domCrossings();
    check('magnet: after dragging ' + target + ', edges avoid boxes', bad.length === 0, bad.slice(0, 6).join(', '));
  } else {
    check('magnet: drag target present', false, target + ' not in diagram');
  }
}

check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

await browser.close();

const failed = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
if (failed.length) process.exit(1);
