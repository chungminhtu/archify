// QA-A: skeptical end-to-end audit of the in-browser draw.io-style editor.
// Drives the REAL editor with real mouse/keyboard gestures (not internal JS
// calls) and asserts on real state read back through the window.__dw debug hook.
// Every capability ends in a PNG screenshot under /tmp/qa-a-shots/.

import { chromium } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EDITOR = 'file:///tmp/qa-a-editor.html';
const SHOTDIR = '/tmp/qa-a-shots';
fs.mkdirSync(SHOTDIR, { recursive: true });

const results = [];
let cur = null;
function cap(key, name) { cur = { key, name, checks: [], shots: [], notes: [] }; results.push(cur); return cur; }
function check(name, cond, detail) {
  const ok = !!cond;
  cur.checks.push({ name, ok, detail: detail == null ? '' : String(detail) });
  console.log((ok ? 'PASS ' : 'FAIL ') + '[' + cur.key + '] ' + name + (ok || !detail ? '' : '  -- ' + detail));
  return ok;
}
function note(t) { cur.notes.push(t); console.log('NOTE [' + cur.key + '] ' + t); }

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1720, height: 1120 } });
const pageErrors = [];
const consoleErrs = [];
page.on('pageerror', (e) => pageErrors.push(String(e.message)));
page.on('console', (m) => { if (m.type() === 'error') consoleErrs.push(m.text()); });

await page.goto(EDITOR);
await page.waitForTimeout(500);

const m = () => page.evaluate(() => window.__dw.model());
const ev = (fn, arg) => page.evaluate(fn, arg);

async function shot(name) {
  const f = path.join(SHOTDIR, name + '.png');
  try { await page.locator('.dw-wrap').screenshot({ path: f }); }
  catch { await page.screenshot({ path: f }); }
  cur.shots.push(path.basename(f));
  return f;
}
async function shotFull(name) {
  const f = path.join(SHOTDIR, name + '.png');
  await page.screenshot({ path: f });
  cur.shots.push(path.basename(f));
  return f;
}

// screen coords for a shape (centre / right-edge port / SE corner handle)
const screenOf = (id) => page.evaluate((sid) => {
  const mod = window.__dw.model();
  const s = mod.shapes.find((x) => x.id === sid);
  if (!s) return null;
  const svg = document.querySelector('.diagram-container svg');
  const ctm = svg.getScreenCTM();
  const pt = (x, y) => { const p = svg.createSVGPoint(); p.x = x; p.y = y; const q = p.matrixTransform(ctm); return { x: q.x, y: q.y }; };
  return { c: pt(s.x + s.w / 2, s.y + s.h / 2), e: pt(s.x + s.w, s.y + s.h / 2),
    se: pt(s.x + s.w, s.y + s.h), nw: pt(s.x, s.y), x: s.x, y: s.y, w: s.w, h: s.h };
}, id);

// reseed three plain shapes A,B,C with deterministic ids (real import path)
const reseed = () => ev(() => {
  window.__dw.fromXml('<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>'
    + '<mxCell id="a" value="A" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="180" y="160" width="120" height="60" as="geometry"/></mxCell>'
    + '<mxCell id="b" value="B" style="" vertex="1" parent="1"><mxGeometry x="460" y="160" width="120" height="60" as="geometry"/></mxCell>'
    + '<mxCell id="c" value="C" style="ellipse;" vertex="1" parent="1"><mxGeometry x="460" y="360" width="120" height="60" as="geometry"/></mxCell>'
    + '</root></mxGraphModel>');
});
async function clickShape(id) { const r = await screenOf(id); await page.mouse.click(r.c.x, r.c.y); await page.waitForTimeout(80); }

// Open the inline label editor by double-clicking a shape. The editor uses its
// own <350ms two-click detection, which can occasionally miss under Playwright;
// retry up to 4x so a flaky timing miss never masquerades as an editor bug.
async function openLabelEditor(id) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await screenOf(id);
    await page.mouse.click(r.c.x, r.c.y); await page.waitForTimeout(40);
    await page.mouse.click(r.c.x, r.c.y); await page.waitForTimeout(120);
    const ok = await ev(() => !!document.querySelector('input.dw-lbl'));
    if (ok) return true;
    await page.waitForTimeout(120);
  }
  return false;
}
// Replace the (already auto-selected) text in the open inline editor and commit.
async function typeLabel(text) {
  if (!(await ev(() => !!document.querySelector('input.dw-lbl')))) return false;
  await page.click('input.dw-lbl', { clickCount: 3 });
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(120);
  return true;
}
// Dismiss any open export menu / context menu so the next test starts clean.
async function closeOverlays() {
  await ev(() => {
    const em = document.querySelector('.export-menu'); if (em) em.classList.remove('open');
    const cm = document.querySelector('.dw-menu'); if (cm && cm.parentNode) cm.parentNode.removeChild(cm);
  });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(60);
}
// Return to a known-clean view: no overlays, 100% zoom, scrolled to origin.
async function resetView() {
  await closeOverlays();
  await ev(() => { window.__dw.zoomReset(); const h = document.querySelector('.diagram-container'); if (h) { h.scrollLeft = 0; h.scrollTop = 0; } });
  await page.waitForTimeout(80);
}

async function run() {
  // ---- 1. shell / inventory -------------------------------------------------
  cap('01-shell', 'Editor shell: palette, toolbar, canvas, starter diagram');
  {
    const inv = await ev(() => ({
      pal: document.querySelectorAll('.dw-pal button').length,
      toolbarBtns: Array.from(document.querySelectorAll('.toolbar > button')).map((b) => b.textContent.trim()),
      shapes: document.querySelectorAll('.dw-shapes g[data-shape]').length,
      edges: document.querySelectorAll('path.dw-edge[data-edge]').length,
      dw: typeof window.__dw,
      addons: Object.keys((window.__dw.addons && window.__dw.addons()) || {}),
      stylePanel: !!document.querySelector('.dw-style'),
      status: (document.querySelector('.dw-status') || {}).textContent || '',
    }));
    check('palette has 18 shape buttons', inv.pal === 18, 'pal=' + inv.pal);
    check('all 4 add-ons loaded', inv.addons.length === 4, inv.addons.join(','));
    check('starter has >=3 shapes & >=2 edges', inv.shapes >= 3 && inv.edges >= 2, 's=' + inv.shapes + ' e=' + inv.edges);
    check('debug hook __dw present', inv.dw === 'object');
    check('style panel present', inv.stylePanel);
    note('toolbar buttons: ' + inv.toolbarBtns.join(' | '));
    note('status: ' + inv.status);
  }
  await shotFull('01-shell-full');
  await shot('01-shell');

  // ---- 2. palette add (click) ----------------------------------------------
  cap('02-add', 'Palette click adds a shape to canvas');
  {
    const before = (await m()).shapes.length;
    await page.click('.dw-pal button:has-text("Hexagon")');
    await page.waitForTimeout(150);
    const after = (await m()).shapes;
    check('shape count +1', after.length === before + 1, before + '->' + after.length);
    check('new shape type=hexagon', after[after.length - 1].type === 'hexagon', after[after.length - 1].type);
  }
  await shot('02-add');

  // ---- 3. add a typed/system shape -----------------------------------------
  cap('03-add-system', 'Palette adds a typed system component (comp:*)');
  {
    const sysBtn = await ev(() => {
      const btns = Array.from(document.querySelectorAll('.dw-pal button'));
      // system buttons sit after the "System" header
      const names = btns.map((b) => b.textContent.trim());
      return names;
    });
    note('palette labels: ' + sysBtn.join(', '));
    const before = (await m()).shapes.length;
    // click the 13th palette button (first system one is index 11 in 0-based after 11 freeform)
    await page.click('.dw-pal button >> nth=12');
    await page.waitForTimeout(150);
    const after = (await m()).shapes;
    const last = after[after.length - 1];
    check('shape added', after.length === before + 1, before + '->' + after.length);
    check('is comp:* typed shape', String(last.type).indexOf('comp:') === 0, last.type);
  }
  await shot('03-add-system');

  // ---- 4. move (drag) -------------------------------------------------------
  cap('04-move', 'Drag a shape to move it (snapped to grid)');
  {
    await reseed(); await page.waitForTimeout(120);
    const id = 'a'; const r = await screenOf(id);
    await page.mouse.move(r.c.x, r.c.y); await page.mouse.down();
    await page.mouse.move(r.c.x + 140, r.c.y + 100, { steps: 12 }); await page.mouse.up();
    await page.waitForTimeout(120);
    const s = (await m()).shapes.find((x) => x.id === id);
    check('x moved ~right', s.x > r.x + 80, 'dx=' + (s.x - r.x));
    check('y moved ~down', s.y > r.y + 50, 'dy=' + (s.y - r.y));
    check('snapped to grid 10', s.x % 10 === 0 && s.y % 10 === 0, s.x + ',' + s.y);
  }
  await shot('04-move');

  // ---- 5. resize (corner handle) -------------------------------------------
  cap('05-resize', 'Drag SE corner handle resizes shape');
  {
    await reseed(); await page.waitForTimeout(120);
    await clickShape('a');
    const r = await screenOf('a');
    await page.mouse.move(r.se.x, r.se.y); await page.mouse.down();
    await page.mouse.move(r.se.x + 70, r.se.y + 50, { steps: 10 }); await page.mouse.up();
    await page.waitForTimeout(120);
    const s = (await m()).shapes.find((x) => x.id === 'a');
    check('width grew', s.w > r.w + 40, 'w ' + r.w + '->' + s.w);
    check('height grew', s.h > r.h + 25, 'h ' + r.h + '->' + s.h);
  }
  await shot('05-resize');

  // ---- 6. connect (port-drag) ----------------------------------------------
  cap('06-connect', 'Drag from a port to another shape creates a connector');
  {
    await reseed(); await page.waitForTimeout(120);
    const before = (await m()).edges.length;
    await clickShape('a');
    const ra = await screenOf('a'); const rb = await screenOf('b');
    await page.mouse.move(ra.e.x, ra.e.y); await page.mouse.down();
    await page.mouse.move(rb.c.x, rb.c.y, { steps: 14 }); await page.mouse.up();
    await page.waitForTimeout(150);
    const edges = (await m()).edges;
    check('edge count +1', edges.length === before + 1, before + '->' + edges.length);
    const e = edges[edges.length - 1];
    check('edge a->b', e && e.from === 'a' && e.to === 'b', e ? e.from + '->' + e.to : 'none');
    const arrow = await ev(() => !!document.querySelector('path.dw-edge[marker-end]'));
    check('arrowhead marker rendered', arrow);
  }
  await shot('06-connect');

  // ---- 7. label edit (double-click shape) ----------------------------------
  cap('07-label', 'Double-click a shape to edit its label');
  {
    await reseed(); await page.waitForTimeout(120);
    const hasInput = await openLabelEditor('b');
    check('inline input appeared (double-click)', hasInput);
    await typeLabel('Payments API');
    const s = (await m()).shapes.find((x) => x.id === 'b');
    check('label committed', s.label === 'Payments API', JSON.stringify(s.label));
    const rendered = await ev(() => Array.from(document.querySelectorAll('.dw-lbltext')).map((t) => t.textContent).join('|'));
    check('label rendered in svg', rendered.indexOf('Payments API') !== -1, rendered);
  }
  await shot('07-label');

  // ---- 8. edge label (double-click connector) ------------------------------
  cap('08-edge-label', 'Double-click a connector to label it');
  {
    await reseed(); await page.waitForTimeout(120);
    // make an edge a->b first
    await clickShape('a');
    let ra = await screenOf('a'); let rb = await screenOf('b');
    await page.mouse.move(ra.e.x, ra.e.y); await page.mouse.down();
    await page.mouse.move(rb.c.x, rb.c.y, { steps: 12 }); await page.mouse.up();
    await page.waitForTimeout(120);
    // click empty to deselect (ports hide), so the edge is hittable
    await page.mouse.click(900, 600); await page.waitForTimeout(80);
    // midpoint of edge in screen coords
    const mid = await ev(() => {
      const mod = window.__dw.model(); const e = mod.edges[mod.edges.length - 1];
      const a = mod.shapes.find((s) => s.id === e.from), b = mod.shapes.find((s) => s.id === e.to);
      const svg = document.querySelector('.diagram-container svg'); const ctm = svg.getScreenCTM();
      const cx = (a.x + a.w / 2 + b.x + b.w / 2) / 2, cy = (a.y + a.h / 2 + b.y + b.h / 2) / 2;
      const p = svg.createSVGPoint(); p.x = cx; p.y = cy; const q = p.matrixTransform(ctm); return { x: q.x, y: q.y };
    });
    await page.mouse.click(mid.x, mid.y); await page.waitForTimeout(60);
    await page.mouse.click(mid.x, mid.y); await page.waitForTimeout(150);
    const hasInput = await ev(() => !!document.querySelector('input.dw-lbl'));
    check('edge inline input appeared', hasInput, 'dblclick on edge midpoint');
    if (hasInput) {
      await page.keyboard.type('uses');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(120);
    }
    const e = (await m()).edges.slice(-1)[0];
    check('edge label committed', e && e.label === 'uses', e ? JSON.stringify(e.label) : 'none');
  }
  await shot('08-edge-label');

  // ---- 9. marquee multi-select ---------------------------------------------
  cap('09-marquee', 'Rubber-band marquee selects multiple shapes');
  {
    await reseed(); await page.waitForTimeout(120);
    // marquee from blank area covering all three
    const tl = await ev(() => {
      const svg = document.querySelector('.diagram-container svg'); const ctm = svg.getScreenCTM();
      const p = svg.createSVGPoint(); p.x = 120; p.y = 100; const q = p.matrixTransform(ctm); return { x: q.x, y: q.y };
    });
    const br = await ev(() => {
      const svg = document.querySelector('.diagram-container svg'); const ctm = svg.getScreenCTM();
      const p = svg.createSVGPoint(); p.x = 640; p.y = 460; const q = p.matrixTransform(ctm); return { x: q.x, y: q.y };
    });
    await page.mouse.move(tl.x, tl.y); await page.mouse.down();
    await page.mouse.move(br.x, br.y, { steps: 14 });
    await shot('09-marquee-drag'); // capture rubber band mid-drag
    await page.mouse.up(); await page.waitForTimeout(120);
    const sel = await ev(() => window.__dw.sel());
    check('3 shapes selected', sel.length === 3, 'sel=' + sel.length);
  }
  await shot('09-marquee');

  // ---- 10. shift multi-select ----------------------------------------------
  cap('10-shift-select', 'Shift-click adds shapes to selection');
  {
    await reseed(); await page.waitForTimeout(120);
    await clickShape('a');
    const rb = await screenOf('b');
    await page.keyboard.down('Shift');
    await page.mouse.click(rb.c.x, rb.c.y);
    await page.keyboard.up('Shift');
    await page.waitForTimeout(100);
    const sel = await ev(() => window.__dw.sel());
    check('2 shapes selected', sel.length === 2, 'sel=' + sel.join(','));
  }
  await shot('10-shift-select');

  // ---- 11. delete (keyboard) -----------------------------------------------
  cap('11-delete', 'Delete key removes selected shape + its edges');
  {
    await reseed(); await page.waitForTimeout(120);
    // connect a->b so we can confirm edge cleanup
    await clickShape('a');
    const ra = await screenOf('a'); const rb = await screenOf('b');
    await page.mouse.move(ra.e.x, ra.e.y); await page.mouse.down();
    await page.mouse.move(rb.c.x, rb.c.y, { steps: 10 }); await page.mouse.up();
    await page.waitForTimeout(100);
    await clickShape('a');
    const before = await m();
    await page.keyboard.press('Delete'); await page.waitForTimeout(120);
    const after = await m();
    check('shape removed', after.shapes.length === before.shapes.length - 1, before.shapes.length + '->' + after.shapes.length);
    check('dangling edge removed', after.edges.every((e) => e.from !== 'a' && e.to !== 'a'), 'edges=' + after.edges.length);
  }
  await shot('11-delete');

  // ---- 12. undo / redo (keyboard) ------------------------------------------
  cap('12-undo-redo', 'Cmd/Ctrl+Z undo and Shift+Z redo');
  {
    await reseed(); await page.waitForTimeout(120);
    const base = (await m()).shapes.length;
    await page.click('.dw-pal button:has-text("Diamond")'); await page.waitForTimeout(120);
    const added = (await m()).shapes.length;
    check('add bumped count', added === base + 1, base + '->' + added);
    await page.keyboard.press('Control+z'); await page.waitForTimeout(120);
    const undone = (await m()).shapes.length;
    check('undo reverted', undone === base, 'count=' + undone);
    await page.keyboard.press('Control+Shift+z'); await page.waitForTimeout(120);
    const redone = (await m()).shapes.length;
    check('redo restored', redone === base + 1, 'count=' + redone);
  }
  await shot('12-undo-redo');

  // ---- 13. duplicate (toolbar + keyboard) ----------------------------------
  cap('13-duplicate', 'Duplicate via Dup toolbar button');
  {
    await reseed(); await page.waitForTimeout(120);
    await clickShape('a');
    const before = (await m()).shapes.length;
    await page.click('.toolbar button:has-text("Dup")'); await page.waitForTimeout(120);
    const after = (await m()).shapes.length;
    check('count +1', after === before + 1, before + '->' + after);
  }
  await shot('13-duplicate');

  // ---- 14. copy / paste (keyboard) -----------------------------------------
  cap('14-copy-paste', 'Ctrl+C / Ctrl+V copy & paste');
  {
    await reseed(); await page.waitForTimeout(120);
    await clickShape('a');
    const before = (await m()).shapes.length;
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+v'); await page.waitForTimeout(120);
    const after = (await m()).shapes.length;
    check('paste added a shape', after === before + 1, before + '->' + after);
  }
  await shot('14-copy-paste');

  // ---- 15. arrow-key nudge -------------------------------------------------
  cap('15-nudge', 'Arrow keys nudge selected shape; Shift = grid step');
  {
    await reseed(); await page.waitForTimeout(120);
    await clickShape('a');
    const x0 = (await m()).shapes.find((s) => s.id === 'a').x;
    await page.keyboard.press('ArrowRight'); await page.waitForTimeout(40);
    const x1 = (await m()).shapes.find((s) => s.id === 'a').x;
    check('1px nudge', x1 === x0 + 1, x0 + '->' + x1);
    await page.keyboard.press('Shift+ArrowRight'); await page.waitForTimeout(40);
    const x2 = (await m()).shapes.find((s) => s.id === 'a').x;
    check('10px grid nudge with shift', x2 === x1 + 10, x1 + '->' + x2);
  }
  await shot('15-nudge');

  // ---- 16. style: fill colour ----------------------------------------------
  cap('16-style-fill', 'Style panel changes fill colour');
  {
    await reseed(); await page.waitForTimeout(120);
    await clickShape('a');
    // set color input value + dispatch input event (a color picker can't be
    // "typed", but the action is on the real DOM control, not __dw)
    await page.$eval('#dw-fill', (el) => { el.value = '#ff8800'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.waitForTimeout(120);
    const s = (await m()).shapes.find((x) => x.id === 'a');
    check('fill stored on model', s.fill === '#ff8800', s.fill);
    const painted = await ev(() => {
      const g = document.querySelector('g[data-shape="a"]');
      const el = g && g.querySelector('rect,polygon,ellipse,path');
      return el ? (el.getAttribute('style') || '') : '';
    });
    check('fill painted in svg', /ff8800/i.test(painted), painted);
  }
  await shot('16-style-fill');

  // ---- 17. style: dashed + line width --------------------------------------
  cap('17-style-line', 'Style panel: dashed toggle + line width');
  {
    await reseed(); await page.waitForTimeout(120);
    await clickShape('a');
    await page.$eval('#dw-dashed', (el) => { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.$eval('#dw-width', (el) => { el.value = '4'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.waitForTimeout(120);
    const s = (await m()).shapes.find((x) => x.id === 'a');
    check('dashed stored', s.dashed === true, JSON.stringify(s.dashed));
    check('lineWidth stored', s.lineWidth === 4, s.lineWidth);
  }
  await shot('17-style-line');

  // ---- 18. align ------------------------------------------------------------
  cap('18-align', 'Align left on multi-selection');
  {
    await reseed(); await page.waitForTimeout(120);
    await ev(() => window.__dw.setSel(['a', 'b', 'c'])); // selection set, but ACTION is the button
    await page.waitForTimeout(60);
    await page.click('#dw-al'); await page.waitForTimeout(120);
    const sh = (await m()).shapes;
    const xs = ['a', 'b', 'c'].map((id) => sh.find((s) => s.id === id).x);
    check('all x equal after align-left', xs[0] === xs[1] && xs[1] === xs[2], xs.join(','));
  }
  await shot('18-align');

  // ---- 19. distribute -------------------------------------------------------
  cap('19-distribute', 'Distribute horizontally');
  {
    await ev(() => window.__dw.fromXml('<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>'
      + '<mxCell id="a" style="" vertex="1" parent="1"><mxGeometry x="100" y="200" width="80" height="50" as="geometry"/></mxCell>'
      + '<mxCell id="b" style="" vertex="1" parent="1"><mxGeometry x="170" y="200" width="80" height="50" as="geometry"/></mxCell>'
      + '<mxCell id="c" style="" vertex="1" parent="1"><mxGeometry x="600" y="200" width="80" height="50" as="geometry"/></mxCell>'
      + '</root></mxGraphModel>'));
    await page.waitForTimeout(80);
    await ev(() => window.__dw.setSel(['a', 'b', 'c'])); await page.waitForTimeout(60);
    await page.click('#dw-dh'); await page.waitForTimeout(120);
    const sh = (await m()).shapes;
    const xs = ['a', 'b', 'c'].map((id) => sh.find((s) => s.id === id).x).sort((p, q) => p - q);
    const g1 = xs[1] - xs[0], g2 = xs[2] - xs[1];
    check('even horizontal gaps', Math.abs(g1 - g2) < 2, 'gaps=' + g1 + ',' + g2);
  }
  await shot('19-distribute');

  // ---- 20. rotate (R key) ---------------------------------------------------
  cap('20-rotate', 'R key rotates selected shape 90 deg');
  {
    await reseed(); await page.waitForTimeout(120);
    await clickShape('a');
    await page.keyboard.press('r'); await page.waitForTimeout(120);
    const s = (await m()).shapes.find((x) => x.id === 'a');
    check('rotation = 90', s.rotation === 90, 'rot=' + s.rotation);
    const hasTransform = await ev(() => /rotate/.test(document.querySelector('g[data-shape="a"]').getAttribute('transform') || ''));
    check('rotate transform applied', hasTransform);
  }
  await shot('20-rotate');

  // ---- 21. group / ungroup --------------------------------------------------
  cap('21-group', 'Group two shapes; group moves together');
  {
    await reseed(); await page.waitForTimeout(120);
    await ev(() => window.__dw.setSel(['a', 'b'])); await page.waitForTimeout(60);
    await page.click('#dw-group'); await page.waitForTimeout(120);
    const sh = (await m()).shapes;
    const ga = sh.find((s) => s.id === 'a').groupId, gb = sh.find((s) => s.id === 'b').groupId;
    check('both share a groupId', ga && ga === gb, ga + '/' + gb);
    // drag one member -> both move
    const r = await screenOf('a');
    await page.mouse.move(r.c.x, r.c.y); await page.mouse.down();
    await page.mouse.move(r.c.x + 60, r.c.y + 60, { steps: 8 }); await page.mouse.up();
    await page.waitForTimeout(120);
    const sh2 = (await m()).shapes;
    check('group dragged together (b moved too)', sh2.find((s) => s.id === 'b').x > sh.find((s) => s.id === 'b').x + 30,
      'b dx=' + (sh2.find((s) => s.id === 'b').x - sh.find((s) => s.id === 'b').x));
  }
  await shot('21-group');

  // ---- 22. z-order front/back ----------------------------------------------
  cap('22-zorder', 'Bring to front / send to back reorders shapes');
  {
    await reseed(); await page.waitForTimeout(120);
    const order0 = (await m()).shapes.map((s) => s.id).join(',');
    await clickShape('a'); // 'a' is first (back)
    await page.click('#dw-front'); await page.waitForTimeout(120);
    const order1 = (await m()).shapes.map((s) => s.id).join(',');
    check('a moved to end (front)', (await m()).shapes.slice(-1)[0].id === 'a', order0 + ' => ' + order1);
  }
  await shot('22-zorder');

  // ---- 23. zoom in/out/fit/reset -------------------------------------------
  cap('23-zoom', 'Zoom buttons change scale; fit & reset');
  {
    await reseed(); await page.waitForTimeout(120);
    const s0 = await ev(() => window.__dw.getScale());
    await page.click('.toolbar button:has-text("Zoom+")'); await page.waitForTimeout(80);
    const s1 = await ev(() => window.__dw.getScale());
    check('zoom in increased scale', s1 > s0, s0 + '->' + s1);
    await page.click('.toolbar button:has-text("Zoom-")'); await page.click('.toolbar button:has-text("Zoom-")'); await page.waitForTimeout(80);
    const s2 = await ev(() => window.__dw.getScale());
    check('zoom out decreased scale', s2 < s1, s1 + '->' + s2);
    await page.click('.toolbar button:has-text("100%")'); await page.waitForTimeout(80);
    const s3 = await ev(() => window.__dw.getScale());
    check('reset = 1.0', Math.abs(s3 - 1) < 0.001, 'scale=' + s3);
    await page.click('.toolbar button:has-text("Fit")'); await page.waitForTimeout(120);
    const s4 = await ev(() => window.__dw.getScale());
    check('fit produced a finite scale', isFinite(s4) && s4 > 0, 'scale=' + s4);
  }
  await shot('23-zoom');

  // ---- 24. grid toggle ------------------------------------------------------
  cap('24-grid', 'Grid toggle button hides/shows the grid');
  {
    await reseed(); await page.waitForTimeout(80);
    const g0 = await ev(() => window.__dw.gridOn());
    await page.click('.toolbar button:has-text("Grid")'); await page.waitForTimeout(100);
    const g1 = await ev(() => window.__dw.gridOn());
    check('grid state toggled', g0 !== g1, g0 + '->' + g1);
    const fillRef = await ev(() => document.querySelector('.dw-shapes') ? (document.querySelector('svg > rect') || {}).getAttribute('fill') : null);
    check('background rect fill matches state', g1 ? /grid/.test(fillRef) : fillRef === 'transparent', String(fillRef));
    await page.click('.toolbar button:has-text("Grid")'); await page.waitForTimeout(80); // restore
  }
  await shot('24-grid');

  // ---- 25. context menu (right-click) --------------------------------------
  cap('25-context-menu', 'Right-click shape opens context menu');
  {
    await reseed(); await page.waitForTimeout(120);
    const r = await screenOf('a');
    await page.mouse.click(r.c.x, r.c.y, { button: 'right' }); await page.waitForTimeout(150);
    const items = await ev(() => Array.from(document.querySelectorAll('.dw-menu button')).map((b) => b.textContent.trim()));
    check('menu shown with items', items.length >= 4, items.join(','));
    check('has Delete item', items.indexOf('Delete') !== -1, items.join(','));
    await shot('25-context-menu');
    // exercise: click Duplicate
    const before = (await m()).shapes.length;
    await page.click('.dw-menu button:has-text("Duplicate")'); await page.waitForTimeout(120);
    const after = (await m()).shapes.length;
    check('Duplicate menu item works', after === before + 1, before + '->' + after);
  }
  await shot('25-context-menu-after');

  // ---- 26. drawio export round-trip ----------------------------------------
  cap('26-drawio-roundtrip', 'Export .drawio XML then re-import = same model');
  {
    await reseed(); await page.waitForTimeout(120);
    // give b a styled fill + label to test fidelity
    await clickShape('b');
    await page.$eval('#dw-fill', (el) => { el.value = '#22aa55'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.waitForTimeout(80);
    const xml = await ev(() => window.__dw.toXml());
    check('xml has mxGraphModel', xml.indexOf('<mxGraphModel') !== -1);
    check('xml carries fill color', /fillColor=#22aa55/.test(xml), 'fill in xml');
    const before = await m();
    const re = await ev((t) => { window.__dw.fromXml(t); const mm = window.__dw.model(); return { s: mm.shapes.length, e: mm.edges.length, fill: (mm.shapes.find((x) => x.id === 'b') || {}).fill }; }, xml);
    check('shapes survive round-trip', re.s === before.shapes.length, before.shapes.length + '->' + re.s);
    check('edges survive round-trip', re.e === before.edges.length, before.edges.length + '->' + re.e);
    check('fill survives round-trip', re.fill === '#22aa55', re.fill);
  }
  await shot('26-drawio-roundtrip');

  // ---- 27. .arch export round-trip -----------------------------------------
  cap('27-arch-roundtrip', 'Export .arch then re-import preserves shapes/edges');
  {
    await reseed(); await page.waitForTimeout(120);
    // connect so there's a connection to preserve
    await clickShape('a');
    const ra = await screenOf('a'); const rb = await screenOf('b');
    await page.mouse.move(ra.e.x, ra.e.y); await page.mouse.down();
    await page.mouse.move(rb.c.x, rb.c.y, { steps: 10 }); await page.mouse.up();
    await page.waitForTimeout(120);
    const before = await m();
    const txt = await ev(() => window.__dw.toArch());
    check('.arch text produced', typeof txt === 'string' && txt.length > 0, 'len=' + (txt ? txt.length : 0));
    const re = await ev((t) => { const mm = window.__dw.fromArch(t); return { s: mm.shapes.length, e: mm.edges.length }; }, txt);
    check('shapes preserved', re.s === before.shapes.length, before.shapes.length + '->' + re.s);
    check('edges preserved', re.e === before.edges.length, before.edges.length + '->' + re.e);
  }
  await shot('27-arch-roundtrip');

  // ---- 28. auto-layout ------------------------------------------------------
  cap('28-auto-layout', 'Auto-Layout button repositions shapes');
  {
    await reseed(); await page.waitForTimeout(120);
    // connect a->b->c so layout has a graph
    await ev(() => { const mm = window.__dw.model(); mm.edges.push({ id: 'e1', from: 'a', to: 'b' }); mm.edges.push({ id: 'e2', from: 'b', to: 'c' }); window.__dw.render(); });
    const before = (await m()).shapes.map((s) => ({ id: s.id, x: s.x, y: s.y }));
    await page.click('.toolbar button:has-text("Auto-Layout")'); await page.waitForTimeout(250);
    const after = (await m()).shapes.map((s) => ({ id: s.id, x: s.x, y: s.y }));
    const moved = after.some((a, i) => a.x !== before[i].x || a.y !== before[i].y);
    check('positions changed', moved, JSON.stringify(after));
  }
  await shot('28-auto-layout');

  // ---- 29. magnet router ----------------------------------------------------
  cap('29-magnet', 'Magnet toggle routes connectors around obstacles');
  {
    // a -> c with b sitting directly between them (obstacle)
    await ev(() => window.__dw.fromXml('<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>'
      + '<mxCell id="a" value="A" style="" vertex="1" parent="1"><mxGeometry x="120" y="300" width="100" height="60" as="geometry"/></mxCell>'
      + '<mxCell id="b" value="B" style="" vertex="1" parent="1"><mxGeometry x="360" y="300" width="100" height="60" as="geometry"/></mxCell>'
      + '<mxCell id="c" value="C" style="" vertex="1" parent="1"><mxGeometry x="600" y="300" width="100" height="60" as="geometry"/></mxCell>'
      + '</root></mxGraphModel>'));
    await page.waitForTimeout(80);
    await ev(() => { const mm = window.__dw.model(); mm.edges.push({ id: 'eac', from: 'a', to: 'c' }); window.__dw.render(); });
    await page.waitForTimeout(80);
    const offBefore = await ev(() => window.__dw.magnetOn());
    // ACTION: click the Magnet toolbar button (real gesture)
    await page.click('.toolbar button:has-text("Magnet")'); await page.waitForTimeout(150);
    const onAfter = await ev(() => window.__dw.magnetOn());
    check('magnet toggled on', offBefore === false && onAfter === true, offBefore + '->' + onAfter);
    // does the rendered a->c edge path avoid going straight through b?
    const pathInfo = await ev(() => {
      const p = document.querySelector('path.dw-edge[data-edge="eac"]');
      if (!p) return { found: false };
      const d = p.getAttribute('d') || '';
      // count vertices (M/L commands); a straight route through b would be ~4 pts
      const verts = (d.match(/[ML]/g) || []).length;
      return { found: true, d, verts };
    });
    check('a->c edge present', pathInfo.found, JSON.stringify(pathInfo));
    note('a->c path with magnet on: ' + (pathInfo.d || 'n/a'));
    // detour check: with b as obstacle the magnet should add a vertical detour
    // (a y != 330 vertex). If path stays on y center only, magnet did nothing.
    const detour = pathInfo.found && /(\b2[0-9][0-9]\b|\b3[5-9][0-9]\b|\b4[0-9][0-9]\b)/.test(pathInfo.d) && pathInfo.verts > 4;
    check('connector detours around obstacle (verts>4)', detour, 'verts=' + pathInfo.verts);
  }
  await shot('29-magnet');

  // ---- 30. theme toggle -----------------------------------------------------
  cap('30-theme', 'Theme toggle switches dark/light');
  {
    await reseed(); await page.waitForTimeout(80);
    const t0 = await ev(() => document.documentElement.getAttribute('data-theme') || document.body.getAttribute('data-theme') || getComputedStyle(document.body).backgroundColor);
    await page.click('#btn-theme'); await page.waitForTimeout(200);
    const t1 = await ev(() => document.documentElement.getAttribute('data-theme') || document.body.getAttribute('data-theme') || getComputedStyle(document.body).backgroundColor);
    check('theme attribute/bg changed', t0 !== t1, t0 + ' -> ' + t1);
  }
  await shot('30-theme');
  await page.click('#btn-theme'); await page.waitForTimeout(150); // restore light

  // ---- 31. export menu opens + SVG download produces real svg --------------
  cap('31-export-svg', 'Export menu > Download SVG serializes the live diagram');
  {
    await reseed(); await page.waitForTimeout(120);
    await page.click('#btn-export'); await page.waitForTimeout(150);
    const open = await ev(() => document.querySelector('.export-menu').classList.contains('open'));
    check('export menu opened', open);
    await shot('31-export-menu');
    // intercept the SVG download
    const dl = await Promise.all([
      page.waitForEvent('download', { timeout: 5000 }).catch(() => null),
      page.click('.export-menu button[data-format="svg"]'),
    ]).then((r) => r[0]);
    check('svg download triggered', !!dl, dl ? dl.suggestedFilename() : 'no download');
    if (dl) {
      const p = path.join(SHOTDIR, 'export.svg');
      await dl.saveAs(p);
      const txt = fs.readFileSync(p, 'utf8');
      check('svg file is valid <svg>', /<svg[\s>]/.test(txt) && txt.length > 500, 'len=' + txt.length);
      check('svg contains diagram shapes', /data-shape=/.test(txt) || /dw-shape/.test(txt), 'has shapes');
      cur.notes.push('SVG bytes: ' + txt.length);
    }
  }
  await shot('31-export-svg');

  // ---- 32. export PNG download (raster) ------------------------------------
  cap('32-export-png', 'Export menu > Download PNG produces a non-empty PNG');
  {
    await ev(() => document.querySelector('.export-menu').classList.contains('open') || document.getElementById('btn-export').click());
    await page.waitForTimeout(120);
    const isOpen = await ev(() => document.querySelector('.export-menu').classList.contains('open'));
    if (!isOpen) { await page.click('#btn-export'); await page.waitForTimeout(120); }
    const dl = await Promise.all([
      page.waitForEvent('download', { timeout: 8000 }).catch(() => null),
      page.click('.export-menu button[data-format="png"]'),
    ]).then((r) => r[0]);
    check('png download triggered', !!dl, dl ? dl.suggestedFilename() : 'no download');
    if (dl) {
      const p = path.join(SHOTDIR, 'export.png');
      await dl.saveAs(p);
      const buf = fs.readFileSync(p);
      const isPng = buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
      check('valid PNG signature', isPng, 'bytes=' + buf.length);
      check('PNG non-trivial size', buf.length > 2000, 'bytes=' + buf.length);
      cur.notes.push('PNG bytes: ' + buf.length);
      // copy into shots so the report can show the real exported raster
      fs.copyFileSync(p, path.join(SHOTDIR, '32-exported-png.png'));
      cur.shots.push('32-exported-png.png');
    }
  }
  await shot('32-export-png');
  await closeOverlays(); // export menu can linger open after a download

  // ---- 33. save JSON download ----------------------------------------------
  cap('33-save-json', 'Save button downloads model JSON');
  {
    await reseed(); await page.waitForTimeout(100);
    const dl = await Promise.all([
      page.waitForEvent('download', { timeout: 5000 }).catch(() => null),
      page.click('.toolbar button:has-text("Save")'),
    ]).then((r) => r[0]);
    check('json download triggered', !!dl, dl ? dl.suggestedFilename() : 'no download');
    if (dl) {
      const p = path.join(SHOTDIR, 'diagram.json');
      await dl.saveAs(p);
      const obj = JSON.parse(fs.readFileSync(p, 'utf8'));
      check('json has shapes array', Array.isArray(obj.shapes) && obj.shapes.length >= 3, 'shapes=' + (obj.shapes || []).length);
    }
  }
  await shot('33-save-json');

  // ==== ADVERSARIAL ==========================================================

  // ---- A1. special-char label (quotes < > &) -------------------------------
  cap('A1-special-label', 'ADVERSARIAL: label with < > & " survives & is escaped');
  {
    await resetView();
    await reseed(); await page.waitForTimeout(120);
    const tricky = 'List<T> & "co" <script>';
    const opened = await openLabelEditor('a');
    check('inline editor opened', opened);
    await typeLabel(tricky);
    const s = (await m()).shapes.find((x) => x.id === 'a');
    check('label stored verbatim', s.label === tricky, JSON.stringify(s.label));
    const noInjection = await ev(() => !document.querySelector('g[data-shape="a"] script'));
    check('no script element injected (escaped)', noInjection);
    const txt = await ev(() => { const t = document.querySelector('g[data-shape="a"] text.dw-lbltext'); return t ? t.textContent : null; });
    check('rendered text matches', txt === tricky, JSON.stringify(txt));
    // round-trip the tricky label through drawio xml
    const rt = await ev(() => { const x = window.__dw.toXml(); window.__dw.fromXml(x); return (window.__dw.model().shapes.find((q) => q.id === 'a') || {}).label; });
    check('tricky label survives drawio round-trip', rt === tricky, JSON.stringify(rt));
  }
  await shot('A1-special-label');

  // ---- A2. very long label --------------------------------------------------
  cap('A2-long-label', 'ADVERSARIAL: very long label does not crash / autosize');
  {
    await resetView();
    await reseed(); await page.waitForTimeout(120);
    const long = 'Lorem ipsum dolor sit amet '.repeat(8).trim();
    const opened = await openLabelEditor('a');
    check('inline editor opened', opened);
    await typeLabel(long);
    const s = (await m()).shapes.find((x) => x.id === 'a');
    check('long label stored', s.label === long, 'len=' + s.label.length);
    // autosize
    await clickShape('a');
    await page.click('#dw-auto'); await page.waitForTimeout(120);
    const s2 = (await m()).shapes.find((x) => x.id === 'a');
    check('autosize widened the shape', s2.w > 200, 'w=' + s2.w);
    note('NOTE: SVG text does not wrap; long single-line label overflows shape visually (see screenshot)');
  }
  await shot('A2-long-label');

  // ---- A3. rapid double-add (cascade) --------------------------------------
  cap('A3-rapid-add', 'ADVERSARIAL: rapid repeated palette clicks');
  {
    await reseed(); await page.waitForTimeout(120);
    const before = (await m()).shapes.length;
    for (let i = 0; i < 8; i++) { await page.click('.dw-pal button:has-text("Rectangle")'); }
    await page.waitForTimeout(200);
    const after = (await m()).shapes.length;
    check('8 shapes added (no dropped clicks)', after === before + 8, before + '->' + after);
    check('no page errors during burst', pageErrors.length === 0, pageErrors.join(' || '));
  }
  await shot('A3-rapid-add');

  // ---- A4. undo past beginning + redo past end -----------------------------
  cap('A4-undo-bounds', 'ADVERSARIAL: spam undo past start, redo past end');
  {
    await reseed(); await page.waitForTimeout(120);
    const base = (await m()).shapes.length;
    for (let i = 0; i < 30; i++) { await page.keyboard.press('Control+z'); }
    await page.waitForTimeout(150);
    const after = await m();
    check('did not crash / model intact', Array.isArray(after.shapes), 'shapes=' + after.shapes.length);
    check('no page errors after undo spam', pageErrors.length === 0, pageErrors.join(' || '));
    for (let i = 0; i < 30; i++) { await page.keyboard.press('Control+Shift+z'); }
    await page.waitForTimeout(150);
    check('redo restored to reseeded count', (await m()).shapes.length === base, 'count=' + (await m()).shapes.length);
  }
  await shot('A4-undo-bounds');

  // ---- A5. delete with nothing selected ------------------------------------
  cap('A5-empty-delete', 'ADVERSARIAL: Delete / Dup with empty selection is a no-op');
  {
    await reseed(); await page.waitForTimeout(120);
    await page.keyboard.press('Escape'); await page.waitForTimeout(60);
    const before = (await m()).shapes.length;
    await page.keyboard.press('Delete'); await page.waitForTimeout(80);
    await page.click('.toolbar button:has-text("Dup")'); await page.waitForTimeout(80);
    const after = (await m()).shapes.length;
    check('empty delete/dup did nothing', after === before, before + '->' + after);
    check('no errors', pageErrors.length === 0, pageErrors.join(' || '));
  }
  await shot('A5-empty-delete');

  // ---- A6. self-connect (drag port back onto same shape) -------------------
  cap('A6-self-connect', 'ADVERSARIAL: dragging a port back onto its own shape');
  {
    await reseed(); await page.waitForTimeout(120);
    await clickShape('a');
    const r = await screenOf('a');
    const before = (await m()).edges.length;
    await page.mouse.move(r.e.x, r.e.y); await page.mouse.down();
    await page.mouse.move(r.c.x, r.c.y, { steps: 8 }); await page.mouse.up(); // drop on self
    await page.waitForTimeout(120);
    const after = (await m()).edges.length;
    check('no self-loop edge created', after === before, before + '->' + after);
  }
  await shot('A6-self-connect');

  // ---- A7. empty / blank canvas --------------------------------------------
  cap('A7-empty-canvas', 'ADVERSARIAL: delete everything -> blank canvas state');
  {
    await reseed(); await page.waitForTimeout(120);
    await page.keyboard.press('Control+a'); await page.waitForTimeout(80);
    await page.keyboard.press('Delete'); await page.waitForTimeout(120);
    const after = await m();
    check('canvas empty', after.shapes.length === 0 && after.edges.length === 0, 's=' + after.shapes.length + ' e=' + after.edges.length);
    // fit on empty should not throw
    await page.click('.toolbar button:has-text("Fit")'); await page.waitForTimeout(100);
    check('fit on empty did not error', pageErrors.length === 0, pageErrors.join(' || '));
  }
  await shot('A7-empty-canvas');

  // ---- A8. malformed .arch import ------------------------------------------
  cap('A8-bad-arch', 'ADVERSARIAL: importing garbage .arch shows error, no crash');
  {
    await reseed(); await page.waitForTimeout(120);
    const r = await ev(() => {
      try { window.__dw.fromArch('@@@ not valid arch @@@ {{{'); return { threw: false, status: (document.querySelector('.dw-status') || {}).textContent }; }
      catch (e) { return { threw: true, msg: e.message, status: (document.querySelector('.dw-status') || {}).textContent }; }
    });
    note('fromArch(garbage) -> ' + JSON.stringify(r));
    check('did not hard-crash the page', pageErrors.length === 0, pageErrors.join(' || '));
    // model should still be usable
    const usable = await ev(() => { try { window.__dw.addShape('rect'); return true; } catch (e) { return false; } });
    check('editor still usable after bad import', usable);
  }
  await shot('A8-bad-arch');

  // ---- final: full-page visual ---------------------------------------------
  cap('Z-final', 'Final full-page render with a built diagram');
  {
    await ev(() => window.__dw.fromArch ? null : null);
    await reseed(); await page.waitForTimeout(100);
    await clickShape('a');
    const ra = await screenOf('a'); const rb = await screenOf('b');
    await page.mouse.move(ra.e.x, ra.e.y); await page.mouse.down();
    await page.mouse.move(rb.c.x, rb.c.y, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(100);
    check('final model has shapes+edges', (await m()).shapes.length >= 3 && (await m()).edges.length >= 1, '');
  }
  await shotFull('Z-final-full');

  // collected runtime errors
  cap('errors', 'Runtime error log');
  check('zero uncaught page errors across whole run', pageErrors.length === 0, pageErrors.join(' || ') || 'none');
  note('console.error count: ' + consoleErrs.length);
  if (consoleErrs.length) note('console errors: ' + consoleErrs.slice(0, 8).join(' || '));
}

try {
  await run();
} catch (e) {
  console.error('HARNESS ERROR:', e && e.stack || e);
  if (cur) { cur.checks.push({ name: 'harness exception', ok: false, detail: String(e && e.message || e) }); }
  try { await shotFull('HARNESS-ERROR'); } catch {}
} finally {
  fs.writeFileSync(path.join(SHOTDIR, 'results.json'), JSON.stringify({ results, pageErrors, consoleErrs }, null, 2));
  await browser.close();
  // summary
  let total = 0, pass = 0;
  for (const r of results) for (const c of r.checks) { total++; if (c.ok) pass++; }
  console.log('\n==== SUMMARY: ' + pass + '/' + total + ' checks passed across ' + results.length + ' capabilities ====');
  console.log('pageErrors=' + pageErrors.length + ' consoleErrs=' + consoleErrs.length);
}
