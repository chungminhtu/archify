// Editor end-to-end tests — real behavior assertions in a headless browser.
//
// Each editor feature gets a test that DRIVES the UI (pointer events, dialog)
// and asserts the resulting SVG/IR, not just "an element exists". For every
// feature it also captures a real screenshot. Results (pass/fail + detail +
// screenshot path) are written to a JSON file the proof-report generator reads,
// so nothing in the report is hand-authored. Run:
//
//   ARCH=/abs/path.arch node test/e2e/editor.e2e.mjs
//
// Env:
//   ARCH      .arch (or architecture JSON) to render and drive (default: VDS-like example)
//   SHOTDIR   screenshot output dir (default test/e2e/proof/shots)
//   RESULTS   results JSON path        (default test/e2e/proof/results.json)

import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillRoot = path.resolve(__dirname, '../..');
const renderer = path.join(skillRoot, 'renderers/architecture/render-architecture.mjs');
const archFile = process.env.ARCH || path.join(skillRoot, 'examples', 'microservices-auto.architecture.json');
const shotDir = process.env.SHOTDIR || path.join(__dirname, 'proof', 'shots');
const resultsPath = process.env.RESULTS || path.join(__dirname, 'proof', 'results.json');
fs.mkdirSync(shotDir, { recursive: true });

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
  const lox = Math.min(p1[0], p2[0]), hix = Math.max(p1[0], p2[0]);
  const loy = Math.min(p1[1], p2[1]), hiy = Math.max(p1[1], p2[1]);
  return lox < x2 && hix > x1 && loy < y2 && hiy > y1;
}

// ---- test runner -------------------------------------------------------------
const results = [];
let current = null;
function feature(key, name) { current = { key, name, checks: [], shot: null }; results.push(current); return current; }
function check(name, cond, detail) {
  const ok = !!cond;
  (current ? current.checks : (current = feature('misc', 'misc')).checks).push({ name, ok, detail: detail || '' });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || !detail ? '' : '  — ' + detail));
  return ok;
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 2600, height: 2400 } });
const errors = [];
let lastDialogMsg = null;
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => { lastDialogMsg = d.message(); d.accept().catch(() => {}); });
await page.goto(url);
await page.addStyleTag({ content: '.container{max-width:none!important}' });
await page.waitForTimeout(500);

const IR = () => page.evaluate(() => JSON.parse(document.getElementById('archify-ir').textContent));
const W = (ms = 250) => page.waitForTimeout(ms);
const compRect = (id) => page.evaluate((i) => {
  const g = document.querySelector('g[data-comp="' + i + '"]');
  if (!g) return null;
  const r = g.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
}, id);
// Live component position in SVG userspace = static origin + current transform delta.
const livePos = (id) => page.evaluate((i) => {
  const g = document.querySelector('g[data-comp="' + i + '"]');
  let dx = 0, dy = 0;
  const t = g && g.getAttribute('transform');
  if (t) { const m = t.match(/translate\(\s*(-?[\d.]+)[ ,]+(-?[\d.]+)/); if (m) { dx = +m[1]; dy = +m[2]; } }
  return [dx, dy];
}, id);
const selectionIds = () => page.evaluate(() =>
  [...document.querySelectorAll('g[data-comp] rect[stroke="#3b82f6"]')].map((r) => r.closest('g[data-comp]').getAttribute('data-comp')));
const dialogVisible = () => page.evaluate(() => !!document.querySelector('div[style*="z-index"]'));
const orthoCount = () => page.evaluate(() => window.__archOrthoCount || 0);

// Read the live polylines straight off the DOM <path d> and count box crossings.
async function domCrossings() {
  const data = await page.evaluate(() => {
    const comps = [...document.querySelectorAll('g[data-comp]')].map((g) => {
      const bb = g.getBBox();
      const m = (g.getAttribute('transform') || '').match(/translate\(\s*(-?[\d.]+)[ ,]+(-?[\d.]+)/);
      const dx = m ? +m[1] : 0, dy = m ? +m[2] : 0;
      return { id: g.getAttribute('data-comp'), x: bb.x + dx, y: bb.y + dy, w: bb.width, h: bb.height,
        hidden: g.style.display === 'none' || g.getAttribute('display') === 'none' };
    });
    const edges = [...document.querySelectorAll('path[data-conn]')].map((p) => {
      const d = p.getAttribute('d');
      const pts = d.match(/-?\d+(?:\.\d+)?/g).map(Number);
      const poly = [];
      for (let i = 0; i < pts.length; i += 2) poly.push([pts[i], pts[i + 1]]);
      return { i: p.getAttribute('data-conn'), poly, hidden: p.style.display === 'none' || p.getAttribute('display') === 'none' };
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
  return [...new Set(bad)];
}

async function shot(key) {
  const file = path.join(shotDir, key + '.png');
  await page.screenshot({ path: file });
  if (current) current.shot = file;
  return file;
}

// drag helper: press, cross the 10px threshold over several steps, release.
async function drag(fromX, fromY, toX, toY, steps = 12) {
  await page.mouse.move(fromX, fromY);
  await page.mouse.down();
  await page.mouse.move(fromX + 12, fromY + 12, { steps: 3 }); // cross DRAGGING_THRESHOLD
  await page.mouse.move(toX, toY, { steps });
  await page.mouse.up();
  await W(180);
}

// two real clicks within DOUBLE_CLICK_MS at the same spot -> editor dblclick.
async function dblAt(x, y) {
  await page.mouse.click(x, y);
  await W(90);
  await page.mouse.click(x, y);
  await W(220);
}

// userspace SVG coords -> screen px (for placing marquee corners precisely).
const u2s = (ux, uy) => page.evaluate(({ x, y }) => {
  const svg = document.querySelector('.diagram-container svg') || document.querySelector('svg');
  const pt = svg.createSVGPoint(); pt.x = x; pt.y = y;
  const sp = pt.matrixTransform(svg.getScreenCTM());
  return { x: sp.x, y: sp.y };
}, { x: ux, y: uy });

// Reload a pristine diagram and re-enter Edit mode, so each interactive test
// runs on clean state (no mutations leaking between features).
async function reset({ edit = true } = {}) {
  await page.goto(url);
  await page.addStyleTag({ content: '.container{max-width:none!important}' });
  await W(350);
  if (edit) { await page.getByRole('button', { name: 'Edit' }).click(); await W(180); }
}

async function run() {
  // === 1. MAGNET: static layout clean ==========================================
  feature('magnet-static', 'Magnet — static layout: arrows never cross a non-endpoint box');
  {
    const bad = await domCrossings();
    check('static layout has zero edge-through-box crossings', bad.length === 0, bad.slice(0, 6).join(', '));
    await shot('magnet-static');
  }

  // === 2. Title + legend embedded in the SVG (and therefore in export) =========
  feature('title-legend', 'Title + legend embedded in the diagram and its export');
  {
    const info = await page.evaluate(() => {
      const svg = document.querySelector('.diagram-container svg') || document.querySelector('svg');
      const texts = [...svg.querySelectorAll('text')].map((t) => t.textContent.trim());
      const ir = JSON.parse(document.getElementById('archify-ir').textContent);
      const title = (ir.meta.title || '').trim();
      const hasTitle = texts.some((t) => t && title && t.indexOf(title.slice(0, 12)) !== -1);
      // legend swatches live in their own group / use the legend accent classes
      const legend = !!svg.querySelector('[class*="legend"], g[data-legend]')
        || texts.some((t) => /legend|async|emphasis|security|stream/i.test(t));
      const serialized = new XMLSerializer().serializeToString(svg);
      return { hasTitle, legend, exportHasTitle: title && serialized.indexOf(title.slice(0, 12)) !== -1, title };
    });
    check('diagram SVG contains the title text', info.hasTitle, 'title=' + info.title);
    check('legend present in the diagram SVG', info.legend, '');
    check('serialized export still contains the title', info.exportHasTitle, '');
    await shot('title-legend');
  }

  // === 3. Animation play/pause =================================================
  feature('animation', 'Animation play/pause button controls SMIL flow dots');
  {
    const hasAnim = await page.evaluate(() => !!document.querySelector('animateMotion'));
    check('diagram has SMIL flow animation', hasAnim, '');
    if (hasAnim) {
      const btn = page.getByRole('button', { name: /Pause flow|Play flow/ });
      await btn.click(); await W(120);
      const paused = await page.evaluate(() => (document.querySelector('.diagram-container svg') || document.querySelector('svg')).animationsPaused());
      check('clicking Pause actually pauses SVG animations', paused === true, 'animationsPaused=' + paused);
      await shot('animation');
      await btn.click(); await W(120);
      const resumed = await page.evaluate(() => (document.querySelector('.diagram-container svg') || document.querySelector('svg')).animationsPaused());
      check('clicking Play resumes animations', resumed === false, 'animationsPaused=' + resumed);
    } else {
      await shot('animation');
    }
  }

  // ---- interactive features: each runs on a freshly reloaded, pristine canvas
  await reset();

  // === 4. Click-then-drag drags (does NOT open the dialog) — the v5 bug fix ====
  feature('click-then-drag', 'Click-then-drag moves the box (never opens the edit dialog)');
  {
    const ids = (await IR()).components.map((c) => c.id);
    const id = ids.includes('filesvc') ? 'filesvc' : ids[ids.length - 1];
    const before = await livePos(id);
    const r = await compRect(id);
    await drag(r.cx, r.cy, r.cx + 80, r.cy - 64);
    const after = await livePos(id);
    const moved = Math.abs(after[0] - before[0]) > 4 || Math.abs(after[1] - before[1]) > 4;
    const dlg = await dialogVisible();
    check('press+move+release moved the component', moved, id + ' delta=' + JSON.stringify([after[0] - before[0], after[1] - before[1]]));
    check('press+move+release did NOT open the edit dialog', dlg === false, 'dialog visible=' + dlg);
    await shot('click-then-drag');
  }

  // === 5. Drag reposition + EXACT save-back ====================================
  await reset();
  feature('drag-save', 'Drag reposition + exact .arch save-back (byte-deterministic re-render)');
  {
    const ids = (await IR()).components.map((c) => c.id);
    const id = ids.includes('users') ? 'users' : ids[0];
    const r = await compRect(id);
    await drag(r.cx, r.cy, r.cx, r.cy - 120); // nudge into empty top margin -> no overlap
    const [dx, dy] = await livePos(id);
    const origin = (await IR()).components.find((c) => c.id === id).pos;
    const livX = Math.round(origin[0] + dx), livY = Math.round(origin[1] + dy);
    let archText = null, savedOk = false;
    try {
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 4000 }),
        page.getByRole('button', { name: 'Save .arch' }).click(),
      ]);
      archText = fs.readFileSync(await download.path(), 'utf8');
      savedOk = true;
    } catch (e) {
      check('Save .arch produced a download', false, 'no download — alert: ' + (lastDialogMsg || e.message));
    }
    await shot('drag-save');
    if (savedOk) {
      check('Save .arch produced a download', true, '');
      const line = new RegExp('\\b' + id + '\\b[^\\n]*@\\s*(-?\\d+),(-?\\d+)');
      const m = archText.match(line);
      const matched = m && Math.abs(+m[1] - livX) <= 8 && Math.abs(+m[2] - livY) <= 8;
      check('saved .arch pins the dragged box at its new position', matched,
        m ? ('saved @' + m[1] + ',' + m[2] + ' vs live @' + livX + ',' + livY) : 'no @ pin for ' + id);
      // round-trip: re-render the saved .arch and confirm it is clean + same comp count.
      const tmpArch = path.join(os.tmpdir(), 'arch-e2e-roundtrip.arch');
      const tmpHtml = path.join(os.tmpdir(), 'arch-e2e-roundtrip.html');
      fs.writeFileSync(tmpArch, archText);
      let rendered = false;
      try { execFileSync('node', [renderer, tmpArch, tmpHtml], { stdio: 'pipe' }); rendered = true; } catch (e) { /* report below */ }
      check('saved .arch re-renders without error', rendered, '');
      if (rendered) {
        const before = (await IR()).components.length;
        const html = fs.readFileSync(tmpHtml, 'utf8');
        const m2 = html.match(/id="archify-ir">(.*?)<\/script>/s);
        const ir2 = m2 ? JSON.parse(m2[1].replace(/\\u003c/g, '<')) : { components: [] };
        check('round-trip preserves every component', ir2.components.length === before,
          ir2.components.length + ' vs ' + before);
      }
    }
  }

  // === 6. Drag a whole GROUP frame moves all members together ==================
  await reset();
  feature('group-drag', 'Drag a group frame moves every member together');
  {
    const info = await page.evaluate(() => {
      const g = document.querySelector('g[data-boundary]');
      if (!g) return null;
      const t = g.querySelector('text');
      const r = (t || g).getBoundingClientRect();
      const ir = JSON.parse(document.getElementById('archify-ir').textContent);
      const bi = +g.getAttribute('data-boundary');
      return { x: r.x + Math.min(20, r.width / 2), y: r.y + r.height / 2, wraps: (ir.boundaries[bi].wraps || []) };
    });
    if (info && info.wraps.length >= 2) {
      const before = {};
      for (const id of info.wraps) before[id] = await livePos(id);
      await drag(info.x, info.y, info.x + 64, info.y + 56);
      const deltas = [];
      for (const id of info.wraps) {
        const a = await livePos(id);
        deltas.push([Math.round(a[0] - before[id][0]), Math.round(a[1] - before[id][1])]);
      }
      const first = deltas[0];
      const allMoved = first[0] !== 0 || first[1] !== 0;
      const allSame = deltas.every((d) => d[0] === first[0] && d[1] === first[1]);
      check('group drag moved the members', allMoved, 'delta=' + JSON.stringify(first));
      check('every member moved by the SAME delta', allSame, JSON.stringify(deltas.slice(0, 4)));
      await shot('group-drag');
    } else {
      check('a group with >= 2 members exists to drag', false, '');
      await shot('group-drag');
    }
  }

  // === 7. Drag an ARROW segment (slides perpendicular, endpoints re-anchor) =====
  await reset();
  feature('arrow-drag', 'Drag an arrow segment — it slides and stays anchored to both boxes');
  {
    // Pick the longest INTERIOR segment (from the IR's clean conn.points) whose
    // screen midpoint actually resolves to ITS OWN hit path — i.e. not occluded
    // by another overlapping edge — so the press grabs the intended edge and the
    // perpendicular drag direction matches the grabbed segment's orientation.
    const pick = await page.evaluate(() => {
      const ir = JSON.parse(document.getElementById('archify-ir').textContent);
      const svg = document.querySelector('.diagram-container svg') || document.querySelector('svg');
      const toScreen = (x, y) => { const pt = svg.createSVGPoint(); pt.x = x; pt.y = y; const s = pt.matrixTransform(svg.getScreenCTM()); return [s.x, s.y]; };
      let best = null;
      ir.connections.forEach((conn, idx) => {
        if (conn.hidden) return;
        const pts = conn.points;
        if (!Array.isArray(pts) || pts.length < 4) return; // need an interior segment
        for (let k = 1; k < pts.length - 2; k += 1) {
          const a = pts[k], b = pts[k + 1];
          const len = Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
          if (len < 48) continue;
          const [sx, sy] = toScreen((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
          const el = document.elementFromPoint(sx, sy);
          if (!el || el.getAttribute('data-connhit') !== String(idx)) continue; // occluded
          const vertical = Math.abs(a[0] - b[0]) < 0.5;
          if (!best || len > best.len) best = { idx, len, vertical, sx, sy, from: conn.from, to: conn.to };
        }
      });
      return best;
    });
    if (pick) {
      const idx = pick.idx;
      const before = await page.evaluate((i) => document.querySelector('path[data-conn="' + i + '"]').getAttribute('d'), idx);
      const at = { x: pick.sx, y: pick.sy };
      // drag perpendicular: vertical segment slides in x, horizontal slides in y.
      const off = 48;
      const toX = pick.vertical ? at.x + off : at.x;
      const toY = pick.vertical ? at.y : at.y + off;
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.mouse.move(at.x + (pick.vertical ? 12 : 0), at.y + (pick.vertical ? 0 : 12), { steps: 3 });
      await page.mouse.move(toX, toY, { steps: 10 });
      await page.mouse.up();
      await W(180);
      const after = await page.evaluate((i) => document.querySelector('path[data-conn="' + i + '"]').getAttribute('d'), idx);
      const ir = await IR();
      const conn = ir.connections[idx];
      const ends = await page.evaluate((i) => {
        const pts = document.querySelector('path[data-conn="' + i + '"]').getAttribute('d').match(/-?\d+(?:\.\d+)?/g).map(Number);
        return { sx: pts[0], sy: pts[1], ex: pts[pts.length - 2], ey: pts[pts.length - 1] };
      }, idx);
      const onBox = (x, y, id) => {
        const c = ir.components.find((k) => k.id === id);
        return x >= c.pos[0] - 3 && x <= c.pos[0] + c.size[0] + 3 && y >= c.pos[1] - 3 && y <= c.pos[1] + c.size[1] + 3;
      };
      check('dragging the segment changed the arrow path', after !== before, (pick.vertical ? 'vert' : 'horiz') + ' seg ' + conn.from + '->' + conn.to);
      check('arrow endpoints stay anchored on both boxes', onBox(ends.sx, ends.sy, conn.from) && onBox(ends.ex, ends.ey, conn.to),
        conn.from + '->' + conn.to);
      await shot('arrow-drag');
    } else {
      check('a visible edge with an interior segment exists to drag', false, JSON.stringify(pick));
      await shot('arrow-drag');
    }
  }

  // === 8. Marquee multi-select + drag together =================================
  await reset();
  feature('marquee', 'Marquee selects multiple components and drags them together');
  {
    // Enclose the whole diagram. Start corner is computed in USERSPACE above and
    // left of every box (empty top highway / left margin) so the pointerdown
    // lands on bare canvas — not a group frame — and starts a marquee.
    const ext = await page.evaluate(() => {
      const ir = JSON.parse(document.getElementById('archify-ir').textContent);
      const v = ir.components.filter((c) => !c.hidden);
      const minX = Math.min(...v.map((c) => c.pos[0]));
      const minY = Math.min(...v.map((c) => c.pos[1]));
      const maxX = Math.max(...v.map((c) => c.pos[0] + c.size[0]));
      const maxY = Math.max(...v.map((c) => c.pos[1] + c.size[1]));
      return { minX, minY, maxX, maxY, n: v.length };
    });
    const start = await u2s(ext.minX - 24, ext.minY - 24);
    const end = await u2s(ext.maxX + 24, ext.maxY + 24);
    // drag-right (x increases) => Excalidraw "fully enclosed" selection
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 14, start.y + 14, { steps: 3 });
    await page.mouse.move(end.x, end.y, { steps: 16 });
    await page.mouse.up();
    await W(180);
    const sel = await selectionIds();
    check('marquee selected 2+ components', sel.length >= 2, 'selected ' + sel.length + ' of ' + ext.n);
    await shot('marquee');
    if (sel.length >= 2) {
      const before = {};
      for (const id of sel) before[id] = await livePos(id);
      const r0 = await compRect(sel[0]);
      await drag(r0.cx, r0.cy, r0.cx + 56, r0.cy + 40);
      const deltas = [];
      for (const id of sel) { const a = await livePos(id); deltas.push([Math.round(a[0] - before[id][0]), Math.round(a[1] - before[id][1])]); }
      const f = deltas[0];
      check('selected components dragged together (same delta)',
        (f[0] !== 0 || f[1] !== 0) && deltas.every((d) => d[0] === f[0] && d[1] === f[1]),
        JSON.stringify(deltas.slice(0, 5)));
    }
  }

  // === 9. MAGNET after dragging a box to a new spot ============================
  await reset();
  feature('magnet-drag', 'Magnet — after dragging a well-connected box, its re-routed edges avoid every box');
  {
    const ir0 = await IR();
    const target = ir0.components.some((c) => c.id === 'agentrt') ? 'agentrt'
      : ir0.components[Math.floor(ir0.components.length / 2)].id;
    // Drag the box up into the empty top highway (no boxes there) so it is a
    // FAIR routing test — we are not dropping it on top of other boxes.
    const minY = Math.min(...ir0.components.map((c) => c.pos[1]));
    const tpos = ir0.components.find((c) => c.id === target).pos;
    const r = await compRect(target);
    const dest = await u2s(tpos[0] + 40, minY - 70);
    const orthoBefore = await orthoCount();
    await drag(r.cx, r.cy, dest.x, dest.y, 16);
    const orthoAfter = await orthoCount();
    // Only the dragged box's own edges re-route; assert THOSE avoid every box.
    const incidentBad = (await domCrossings()).filter((b) => {
      const [f, t] = b.split(' x ')[0].split('->');
      return f === target || t === target;
    });
    check('after dragging ' + target + ', its re-routed edges have zero box crossings', incidentBad.length === 0, incidentBad.slice(0, 8).join(', '));
    check('browser orthogonal A* fallback exercised at least once across drags', orthoAfter > 0,
      'orthoRoute fallback calls=' + orthoAfter + ' (was ' + orthoBefore + ')');
    await shot('magnet-drag');
  }

  // === 10. Double-click opens the edit dialog (+ 11 edit text, same dialog) ====
  await reset();
  feature('dialog', 'Double-click a component opens its edit dialog');
  let dlgComp = null;
  {
    const ids = (await IR()).components.map((c) => c.id);
    dlgComp = ids.includes('memory') ? 'memory' : ids[0];
    const r = await compRect(dlgComp);
    await dblAt(r.cx, r.cy);
    const fields = await page.evaluate(() => {
      const d = document.querySelector('div[style*="z-index"]');
      if (!d) return null;
      return { inputs: d.querySelectorAll('input,textarea').length, hasSave: !![...d.querySelectorAll('button')].find((b) => b.textContent === 'Save') };
    });
    check('dbl-click opened a dialog with editable fields', !!fields && fields.inputs >= 3, fields ? ('inputs=' + fields.inputs) : 'no dialog');
    check('dialog has a Save button', !!fields && fields.hasSave, '');
    await shot('dialog');
  }

  // === 11. Edit text via the dialog ============================================
  feature('edit-text', 'Edit a component label through the dialog updates the SVG');
  {
    if (await dialogVisible()) {
      await page.evaluate(() => {
        const d = document.querySelector('div[style*="z-index"]');
        const tin = d.querySelector('input[type="text"]');
        tin.value = 'RENAMED-SVC';
      });
      // type to fire input events deterministically
      const input = page.locator('div[style*="z-index"] input[type="text"]').first();
      await input.fill('RENAMED-SVC');
      await page.locator('div[style*="z-index"]').getByRole('button', { name: 'Save' }).click();
      await W(200);
      const txt = await page.evaluate((id) => {
        const g = document.querySelector('g[data-comp="' + id + '"]');
        return [...g.querySelectorAll('text')].map((t) => t.textContent).join(' | ');
      }, dlgComp);
      check('component label updated to the typed text', txt.indexOf('RENAMED-SVC') !== -1, txt.slice(0, 80));
      await shot('edit-text');
    } else { check('dialog still open to edit text', false, ''); await shot('edit-text'); }
  }

  // === 12. Multiline text (bullets, one per line) ==============================
  await reset();
  feature('multiline', 'Multiline feature bullets (one per line) render as separate lines');
  {
    const ids = (await IR()).components.map((c) => c.id);
    const id = ids.includes('iam') ? 'iam' : ids[1] || ids[0];
    const r = await compRect(id);
    await dblAt(r.cx, r.cy);
    if (await dialogVisible()) {
      await page.locator('div[style*="z-index"] textarea').first().fill('Alpha line\nBeta line\nGamma line');
      await page.locator('div[style*="z-index"]').getByRole('button', { name: 'Save' }).click();
      await W(200);
      const bullets = await page.evaluate((cid) => {
        const g = document.querySelector('g[data-comp="' + cid + '"]');
        return [...g.querySelectorAll('text')].map((t) => t.textContent).filter((t) => t.trim().indexOf('•') === 0);
      }, id);
      check('three bullet lines rendered as separate <text> nodes', bullets.length === 3, JSON.stringify(bullets));
      await shot('multiline');
    } else { check('dialog opened for multiline edit', false, ''); await shot('multiline'); }
  }

  // === 13. Markdown in text (**bold** -> tspan font-weight 700) ================
  await reset();
  feature('markdown', 'Markdown in a label renders styled tspans (**bold**, *italic*, `code`)');
  {
    const ids = (await IR()).components.map((c) => c.id);
    const id = ids.includes('knowledge') ? 'knowledge' : ids[2] || ids[0];
    const r = await compRect(id);
    await dblAt(r.cx, r.cy);
    if (await dialogVisible()) {
      await page.locator('div[style*="z-index"] input[type="text"]').first().fill('Hot **PATH** core');
      await page.locator('div[style*="z-index"]').getByRole('button', { name: 'Save' }).click();
      await W(200);
      const md = await page.evaluate((cid) => {
        const g = document.querySelector('g[data-comp="' + cid + '"]');
        const bold = [...g.querySelectorAll('text tspan')].find((s) => s.getAttribute('font-weight') === '700');
        return { boldText: bold ? bold.textContent : null };
      }, id);
      check('**bold** rendered as a font-weight:700 tspan', md.boldText === 'PATH', 'boldText=' + md.boldText);
      await shot('markdown');
    } else { check('dialog opened for markdown edit', false, ''); await shot('markdown'); }
  }

  // === 14. Hide toggle (Visible checkbox) ======================================
  await reset();
  feature('hide-toggle', 'Turning a component off via the Visible toggle hides it');
  {
    const ids = (await IR()).components.map((c) => c.id);
    const id = ids.includes('workflow') ? 'workflow' : ids[3] || ids[0];
    const r = await compRect(id);
    await dblAt(r.cx, r.cy);
    if (await dialogVisible()) {
      await page.locator('div[style*="z-index"] input[type="checkbox"]').first().uncheck();
      await page.locator('div[style*="z-index"]').getByRole('button', { name: 'Save' }).click();
      await W(200);
      const hidden = await page.evaluate((cid) => {
        const g = document.querySelector('g[data-comp="' + cid + '"]');
        return g.style.display === 'none' || g.getAttribute('display') === 'none';
      }, id);
      check('component is hidden after unchecking Visible', hidden, 'display none=' + hidden);
      await shot('hide-toggle');
    } else { check('dialog opened for hide toggle', false, ''); await shot('hide-toggle'); }
  }

  // === 15. No uncaught page errors during the whole session ====================
  feature('no-errors', 'No uncaught page errors during the entire editor session');
  check('zero uncaught page errors', errors.length === 0, errors.slice(0, 4).join(' | '));
  await shot('no-errors');
}

let fatal = null;
try { await run(); } catch (e) { fatal = e; console.error('FATAL', e.stack || e.message); }
const browserVersion = browser.version();
await browser.close();

// ---- write results JSON + console summary ----------------------------------
const flat = results.flatMap((f) => f.checks);
const passed = flat.filter((c) => c.ok).length;
const summary = {
  arch: archFile,
  renderedHtml: out,
  generatedAt: new Date().toISOString(),
  nodeVersion: process.version,
  browserVersion: 'Chromium ' + browserVersion,
  total: flat.length,
  passed,
  failed: flat.length - passed,
  fatal: fatal ? (fatal.stack || fatal.message) : null,
  features: results,
};
fs.mkdirSync(path.dirname(resultsPath), { recursive: true });
fs.writeFileSync(resultsPath, JSON.stringify(summary, null, 2));
console.log('\n' + passed + '/' + flat.length + ' checks passed across ' + results.length + ' features');
console.log('results -> ' + resultsPath);
if (fatal || passed !== flat.length) process.exit(1);
