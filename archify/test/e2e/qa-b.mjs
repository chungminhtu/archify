// QA-B independent verification harness for the draw.io-style freeform editor.
// Drives file:///tmp/qa-b-editor.html with real user gestures, asserts the
// resulting __dw state, exercises exports, and screenshots every feature.
//
// Run from /Volumes/DATA/AHT/archify/archify:  node test/e2e/qa-b.mjs
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const URL = 'file:///tmp/qa-b-editor.html';
const SHOTS = '/tmp/qa-b-shots';
const DL = '/tmp/qa-b-downloads';
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(DL, { recursive: true });

const results = [];      // {key,title,verdict,assertion,shot,notes}
const pageErrors = [];
let shotN = 0;

function rec(key, title, verdict, assertion, shot, notes) {
  results.push({ key, title, verdict, assertion, shot: shot || '', notes: notes || '' });
  const tag = verdict.padEnd(7);
  console.log(`[${tag}] ${key.padEnd(22)} ${assertion}${notes ? '  («' + notes + '»)' : ''}`);
}

async function shot(page, name) {
  shotN += 1;
  const file = `${String(shotN).padStart(2, '0')}-${name}.png`;
  await page.screenshot({ path: path.join(SHOTS, file) });
  return file;
}
async function shotEl(locator, name) {
  shotN += 1;
  const file = `${String(shotN).padStart(2, '0')}-${name}.png`;
  await locator.screenshot({ path: path.join(SHOTS, file) });
  return file;
}

// SVG-coordinate -> screen helper, run in page, returns client px for an svg pt.
async function svgToClient(page, sx, sy) {
  return await page.evaluate(([x, y]) => {
    const svg = document.querySelector('.diagram-container svg');
    const pt = svg.createSVGPoint(); pt.x = x; pt.y = y;
    const m = svg.getScreenCTM();
    const r = pt.matrixTransform(m);
    return { x: r.x, y: r.y };
  }, [sx, sy]);
}

// reset model to a clean known state (clears the seed)
async function resetModel(page, shapes = [], edges = [], seq = 1000) {
  await page.evaluate(([s, e, sq]) => {
    const d = window.__dw;
    // load via fromXml is risky; instead poke model through a fresh import path:
    // there is no setModel; emulate by clearing + adding. Use internal: set seq.
    // Simplest deterministic reset: build minimal drawio xml and use fromXml.
    void d; void s; void e; void sq;
  }, [shapes, edges, seq]);
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  page.on('console', (msg) => { if (msg.type() === 'error') pageErrors.push('console.error: ' + msg.text()); });

  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__dw && typeof window.__dw.model === 'function');
  await page.waitForTimeout(300);

  // ============================================================ 0. INVENTORY
  const inventory = await page.evaluate(() => {
    const pal = Array.from(document.querySelectorAll('.dw-pal button')).map(b => b.textContent.trim());
    const tb = Array.from(document.querySelectorAll('.toolbar > button')).map(b => b.textContent.trim());
    const styleBtns = Array.from(document.querySelectorAll('.dw-style button')).map(b => (b.textContent.trim() || b.title));
    const styleInputs = Array.from(document.querySelectorAll('.dw-style input')).map(i => i.id + ':' + i.type);
    const exportItems = Array.from(document.querySelectorAll('#export-menu button')).map(b => b.textContent.trim());
    const dwApi = Object.keys(window.__dw);
    const addons = Object.keys(window.__dw.addons());
    return { pal, tb, styleBtns, styleInputs, exportItems, dwApi, addons };
  });
  console.log('\n=== INVENTORY ===');
  console.log('Palette (' + inventory.pal.length + '):', inventory.pal.join(' | '));
  console.log('Toolbar (' + inventory.tb.length + '):', inventory.tb.join(' | '));
  console.log('Export menu:', inventory.exportItems.join(' | '));
  console.log('Style buttons:', inventory.styleBtns.join(' | '));
  console.log('Style inputs:', inventory.styleInputs.join(' | '));
  console.log('Addons present:', inventory.addons.join(', '));
  console.log('__dw API:', inventory.dwApi.join(', '));
  console.log('=================\n');
  const invShot = await shot(page, 'inventory-initial');
  rec('inventory', 'Initial load & inventory', 'PASS',
    `${inventory.pal.length} palette btns, ${inventory.tb.length} toolbar btns, seed model rendered`,
    invShot, 'palette=' + inventory.pal.join(',') );

  const seed = await page.evaluate(() => window.__dw.model());
  rec('seed', 'Seed diagram renders', seed.shapes.length === 3 && seed.edges.length === 2 ? 'PASS' : 'FAIL',
    `seed model has ${seed.shapes.length} shapes / ${seed.edges.length} edges (expected 3/2)`, invShot);

  // helper: click a palette button by visible text (exact-ish)
  async function addByPalette(label) {
    const btn = page.locator('.dw-pal button', { hasText: new RegExp('^\\s*[^A-Za-z]*' + label, 'i') });
    // fall back to nth match on exact name compare
    const all = await page.locator('.dw-pal button').all();
    for (const b of all) {
      const t = (await b.textContent()).trim();
      if (t.toLowerCase().includes(label.toLowerCase())) { await b.click(); return; }
    }
    await btn.first().click();
  }

  // ============================================================ 1. ADD SHAPE (palette click)
  {
    const before = (await page.evaluate(() => window.__dw.model())).shapes.length;
    await addByPalette('Rectangle');
    const after = await page.evaluate(() => window.__dw.model());
    const ok = after.shapes.length === before + 1 && after.shapes[after.shapes.length - 1].type === 'rect';
    const s = await shot(page, 'add-rectangle');
    rec('add-shape', 'Add shape via palette (Rectangle)', ok ? 'PASS' : 'FAIL',
      `shape count ${before}->${after.shapes.length}, last type=${after.shapes[after.shapes.length-1].type}`, s);
  }

  // ============================================================ 1b. ADD EVERY PALETTE SHAPE
  {
    // start from a clean slate by deleting all via selAll + delete
    await page.evaluate(() => { window.__dw.selAll(); });
    await page.keyboard.press('Delete');
    const labels = inventory.pal.slice(); // every palette button
    const added = [];
    for (const lab of labels) {
      const all = await page.locator('.dw-pal button').all();
      for (const b of all) {
        const t = (await b.textContent()).trim();
        if (t === lab) { await b.click(); break; }
      }
    }
    const m = await page.evaluate(() => window.__dw.model());
    const types = m.shapes.map(s => s.type);
    const typedCount = types.filter(t => t.indexOf('comp:') === 0).length;
    await page.evaluate(() => window.__dw.zoomFit());
    await page.waitForTimeout(150);
    const s = await shot(page, 'all-palette-shapes');
    const ok = m.shapes.length === labels.length;
    rec('all-shapes', 'Every palette shape renders', ok ? 'PASS' : 'PARTIAL',
      `added ${m.shapes.length}/${labels.length} shapes (${typedCount} typed system shapes)`, s,
      'types=' + types.join(','));
  }

  // reset to a controlled scene via drawio XML import for deterministic geometry
  async function loadScene(xml) {
    await page.evaluate((x) => { window.__dw.fromXml(x); window.__dw.zoomReset(); }, xml);
    await page.waitForTimeout(100);
  }
  const SCENE = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="A" value="Alpha" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="200" y="160" width="140" height="60" as="geometry"/></mxCell>
    <mxCell id="B" value="Beta" style="" vertex="1" parent="1"><mxGeometry x="600" y="160" width="140" height="60" as="geometry"/></mxCell>
    <mxCell id="C" value="Gamma" style="shape=cylinder3;" vertex="1" parent="1"><mxGeometry x="600" y="400" width="120" height="80" as="geometry"/></mxCell>
    <mxCell id="e1" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="A" target="B"><mxGeometry relative="1" as="geometry"/></mxCell>
  </root></mxGraphModel>`;

  // ============================================================ 2. MOVE (drag)
  {
    await loadScene(SCENE);
    await page.evaluate(() => window.__dw.setSel(['A']));
    const start = await svgToClient(page, 270, 190);   // center of A
    const before = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'A');
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 60, start.y + 90, { steps: 8 });
    await page.mouse.move(start.x + 120, start.y + 150, { steps: 8 });
    await page.mouse.up();
    const after = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'A');
    const moved = Math.abs(after.x - before.x) > 40 && Math.abs(after.y - before.y) > 40;
    const s = await shot(page, 'move-drag');
    rec('move', 'Move shape by drag', moved ? 'PASS' : 'FAIL',
      `A moved (${before.x},${before.y}) -> (${after.x},${after.y})`, s);
  }

  // ============================================================ 3. RESIZE (handle drag)
  {
    await loadScene(SCENE);
    await page.evaluate(() => window.__dw.setSel(['A']));
    await page.waitForTimeout(60);
    const before = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'A');
    // SE handle is at (x+w, y+h) = (340,220)
    const se = await svgToClient(page, before.x + before.w, before.y + before.h);
    await page.mouse.move(se.x, se.y);
    await page.mouse.down();
    await page.mouse.move(se.x + 80, se.y + 60, { steps: 10 });
    await page.mouse.up();
    const after = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'A');
    const grew = after.w > before.w + 30 && after.h > before.h + 20;
    const s = await shot(page, 'resize-handle');
    rec('resize', 'Resize via corner handle', grew ? 'PASS' : 'FAIL',
      `A size ${before.w}x${before.h} -> ${after.w}x${after.h}`, s);
  }

  // ============================================================ 4. CONNECT (port drag)
  {
    await loadScene(SCENE);
    await page.evaluate(() => window.__dw.setSel(['A']));
    await page.waitForTimeout(60);
    const edgesBefore = (await page.evaluate(() => window.__dw.model())).edges.length;
    const A = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'A');
    const C = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'C');
    // east port of A
    const port = await svgToClient(page, A.x + A.w, A.y + A.h / 2);
    const target = await svgToClient(page, C.x + C.w / 2, C.y + C.h / 2);
    await page.mouse.move(port.x, port.y);
    await page.mouse.down();
    await page.mouse.move(target.x, target.y, { steps: 14 });
    await page.mouse.up();
    const m = await page.evaluate(() => window.__dw.model());
    const newEdge = m.edges.find(e => e.from === 'A' && e.to === 'C');
    const ok = m.edges.length === edgesBefore + 1 && !!newEdge;
    const s = await shot(page, 'connect-port');
    rec('connect', 'Create connector via port drag', ok ? 'PASS' : 'FAIL',
      `edges ${edgesBefore}->${m.edges.length}, A->C edge ${newEdge ? 'created' : 'MISSING'}`, s);
  }

  // ============================================================ 5. LABEL EDIT (double-click)
  {
    await loadScene(SCENE);
    const B = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'B');
    const c = await svgToClient(page, B.x + B.w / 2, B.y + B.h / 2);
    // two quick clicks (<350ms) = double-click in the editor's own detector
    await page.mouse.click(c.x, c.y);
    await page.waitForTimeout(80);
    await page.mouse.click(c.x, c.y);
    await page.waitForTimeout(120);
    const hasInput = await page.evaluate(() => !!document.querySelector('input.dw-lbl'));
    // The editor calls inp.select() on open, so the existing text is highlighted;
    // typing replaces it (genuine user behavior). Verify pre-selection then type.
    const preselected = hasInput ? await page.evaluate(() => { const i = document.querySelector('input.dw-lbl'); return i.selectionStart === 0 && i.selectionEnd === i.value.length; }) : false;
    let labelOk = false, newLabel = '';
    if (hasInput) {
      await page.keyboard.type('Renamed-β!');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(80);
      const after = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'B');
      newLabel = after.label; labelOk = after.label === 'Renamed-β!';
    }
    const s = await shot(page, 'label-edit');
    rec('label-edit', 'Edit shape label (double-click)', labelOk ? 'PASS' : (hasInput ? 'PARTIAL' : 'FAIL'),
      hasInput ? `inline input appeared (preselected=${preselected}); type replaces -> label now "${newLabel}"` : 'inline label input never appeared after 2 clicks', s);
  }

  // ============================================================ 6. EDGE LABEL EDIT (double-click edge)
  {
    await loadScene(SCENE);
    await page.waitForTimeout(60);
    // edge e1 between A(200..340,160..220) and B(600..740,160..220) -> horizontal mid ~ y190
    const mid = await svgToClient(page, 470, 190);
    await page.mouse.click(mid.x, mid.y);
    await page.waitForTimeout(80);
    await page.mouse.click(mid.x, mid.y);
    await page.waitForTimeout(150);
    const hasInput = await page.evaluate(() => !!document.querySelector('input.dw-lbl'));
    let ok = false, lbl = '';
    if (hasInput) {
      await page.keyboard.type('calls');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(80);
      const e = (await page.evaluate(() => window.__dw.model())).edges.find(e => e.id === 'e1');
      lbl = e ? e.label : ''; ok = e && e.label === 'calls';
    }
    const s = await shot(page, 'edge-label-edit');
    rec('edge-label', 'Edit connector label (double-click edge)', ok ? 'PASS' : (hasInput ? 'PARTIAL' : 'FAIL'),
      hasInput ? `edge label set to "${lbl}"` : 'no edge-label input appeared (edge hit/dblclick failed)', s);
  }

  // ============================================================ 7. MARQUEE SELECT
  {
    await loadScene(SCENE);
    await page.evaluate(() => window.__dw.setSel([]));
    // drag a rubber band over A and B (empty-canvas start at ~150,120 to 760,260)
    const p0 = await svgToClient(page, 150, 120);
    const p1 = await svgToClient(page, 760, 270);
    await page.mouse.move(p0.x, p0.y);
    await page.mouse.down();
    await page.mouse.move((p0.x + p1.x) / 2, (p0.y + p1.y) / 2, { steps: 6 });
    await page.mouse.move(p1.x, p1.y, { steps: 6 });
    const sMid = await shot(page, 'marquee-band');
    await page.mouse.up();
    const sel = await page.evaluate(() => window.__dw.sel());
    const ok = sel.includes('A') && sel.includes('B');
    const s = await shot(page, 'marquee-selected');
    rec('marquee', 'Marquee multi-select', ok ? 'PASS' : 'FAIL',
      `selected [${sel.join(',')}] (expected A,B)`, s, 'band frame: ' + sMid);
  }

  // ============================================================ 8. DELETE (keyboard)
  {
    await loadScene(SCENE);
    await page.evaluate(() => window.__dw.setSel(['C']));
    await page.waitForTimeout(40);
    const before = (await page.evaluate(() => window.__dw.model())).shapes.length;
    // focus canvas, press Delete
    await page.locator('.diagram-container svg').click({ position: { x: 5, y: 5 } });
    await page.evaluate(() => window.__dw.setSel(['C']));
    await page.keyboard.press('Delete');
    const after = (await page.evaluate(() => window.__dw.model()));
    const gone = !after.shapes.some(s => s.id === 'C') && after.shapes.length === before - 1;
    const s = await shot(page, 'delete-shape');
    rec('delete', 'Delete shape (Delete key)', gone ? 'PASS' : 'FAIL',
      `shapes ${before}->${after.shapes.length}, C ${gone ? 'removed' : 'STILL PRESENT'}`, s);
  }

  // ============================================================ 9. UNDO / REDO
  {
    await loadScene(SCENE);
    const n0 = (await page.evaluate(() => window.__dw.model())).shapes.length;
    await addByPalette('Ellipse');
    const n1 = (await page.evaluate(() => window.__dw.model())).shapes.length;
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(60);
    const n2 = (await page.evaluate(() => window.__dw.model())).shapes.length;
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(60);
    const n3 = (await page.evaluate(() => window.__dw.model())).shapes.length;
    const ok = n1 === n0 + 1 && n2 === n0 && n3 === n0 + 1;
    const s = await shot(page, 'undo-redo');
    rec('undo-redo', 'Undo / Redo', ok ? 'PASS' : 'FAIL',
      `counts add=${n1} undo=${n2} redo=${n3} (base ${n0})`, s);
  }

  // ============================================================ 10. DUPLICATE
  {
    await loadScene(SCENE);
    await page.evaluate(() => window.__dw.setSel(['A']));
    const before = (await page.evaluate(() => window.__dw.model())).shapes.length;
    await page.keyboard.press('Control+d');
    await page.waitForTimeout(60);
    const m = await page.evaluate(() => window.__dw.model());
    const ok = m.shapes.length === before + 1;
    const s = await shot(page, 'duplicate');
    rec('duplicate', 'Duplicate (Ctrl+D)', ok ? 'PASS' : 'FAIL',
      `shapes ${before}->${m.shapes.length}`, s);
  }

  // ============================================================ 11. COPY / PASTE
  {
    await loadScene(SCENE);
    await page.evaluate(() => window.__dw.setSel(['A']));
    const before = (await page.evaluate(() => window.__dw.model())).shapes.length;
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+v');
    await page.waitForTimeout(60);
    const m = await page.evaluate(() => window.__dw.model());
    const ok = m.shapes.length === before + 1;
    const s = await shot(page, 'copy-paste');
    rec('copy-paste', 'Copy / Paste (Ctrl+C/V)', ok ? 'PASS' : 'FAIL',
      `shapes ${before}->${m.shapes.length}`, s);
  }

  // ============================================================ 12. NUDGE (arrows)
  {
    await loadScene(SCENE);
    await page.evaluate(() => window.__dw.setSel(['A']));
    const before = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'A');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowDown'); // GRID=10 step
    const after = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'A');
    const ok = after.x === before.x + 2 && after.y === before.y + 10;
    const s = await shot(page, 'nudge');
    rec('nudge', 'Arrow-key nudge (+Shift=grid)', ok ? 'PASS' : 'FAIL',
      `A (${before.x},${before.y}) -> (${after.x},${after.y}) (expected +2,+10)`, s);
  }

  // ============================================================ 13. STYLE PANEL: fill/stroke/font/width/dashed
  {
    await loadScene(SCENE);
    await page.evaluate(() => window.__dw.setSel(['A']));
    await page.waitForTimeout(60);
    // set fill color
    await page.evaluate(() => {
      const set = (id, val) => { const el = document.getElementById(id); el.value = val; el.dispatchEvent(new Event('input', { bubbles: true })); };
      set('dw-fill', '#ffcc00');
      set('dw-stroke', '#cc0033');
      set('dw-font', '#003366');
      set('dw-width', '4');
    });
    await page.evaluate(() => { const el = document.getElementById('dw-dashed'); el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.waitForTimeout(60);
    const a = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'A');
    const ok = a.fill === '#ffcc00' && a.stroke === '#cc0033' && a.fontColor === '#003366' && a.lineWidth === 4 && a.dashed === true;
    // verify it shows up in the actual SVG fill
    const svgFill = await page.evaluate(() => {
      const g = document.querySelector('g[data-shape="A"] rect, g[data-shape="A"] polygon, g[data-shape="A"] ellipse');
      return g ? (g.getAttribute('style') || '') : 'NO-NODE';
    });
    const s = await shot(page, 'style-panel');
    rec('style', 'Style panel: fill/line/text/width/dashed', ok ? 'PASS' : 'FAIL',
      `A.fill=${a.fill} stroke=${a.stroke} font=${a.fontColor} width=${a.lineWidth} dashed=${a.dashed}; svg style="${svgFill}"`, s);
  }

  // ============================================================ 14. GROUP / UNGROUP
  {
    await loadScene(SCENE);
    await page.evaluate(() => window.__dw.setSel(['A', 'B']));
    await page.waitForTimeout(40);
    await page.locator('#dw-group').click();
    await page.waitForTimeout(40);
    const grouped = (await page.evaluate(() => window.__dw.model())).shapes.filter(s => s.groupId);
    const sameGid = grouped.length === 2 && grouped[0].groupId === grouped[1].groupId;
    const s1 = await shot(page, 'group');
    await page.evaluate(() => window.__dw.setSel(['A', 'B']));
    await page.locator('#dw-ungroup').click();
    await page.waitForTimeout(40);
    const ung = (await page.evaluate(() => window.__dw.model())).shapes.filter(s => s.groupId).length;
    const ok = sameGid && ung === 0;
    rec('group', 'Group / Ungroup', ok ? 'PASS' : 'FAIL',
      `grouped ${grouped.length} w/ shared gid=${sameGid}; after ungroup ${ung} still grouped`, s1);
  }

  // ============================================================ 15. ALIGN
  {
    await loadScene(SCENE);
    await page.evaluate(() => window.__dw.setSel(['A', 'B', 'C']));
    await page.waitForTimeout(40);
    await page.locator('#dw-al').click();  // align left
    await page.waitForTimeout(40);
    const xs = (await page.evaluate(() => window.__dw.model())).shapes.map(s => s.x);
    const allEqual = new Set(xs).size === 1;
    const s = await shot(page, 'align-left');
    rec('align', 'Align left', allEqual ? 'PASS' : 'FAIL',
      `x coords after align-left: [${xs.join(',')}] all-equal=${allEqual}`, s);
  }

  // ============================================================ 16. DISTRIBUTE
  {
    await loadScene(`<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="A" value="A" style="" vertex="1" parent="1"><mxGeometry x="100" y="200" width="80" height="50" as="geometry"/></mxCell>
      <mxCell id="B" value="B" style="" vertex="1" parent="1"><mxGeometry x="180" y="200" width="80" height="50" as="geometry"/></mxCell>
      <mxCell id="C" value="C" style="" vertex="1" parent="1"><mxGeometry x="600" y="200" width="80" height="50" as="geometry"/></mxCell>
    </root></mxGraphModel>`);
    await page.evaluate(() => window.__dw.setSel(['A', 'B', 'C']));
    await page.locator('#dw-dh').click();
    await page.waitForTimeout(40);
    const sh = (await page.evaluate(() => window.__dw.model())).shapes.sort((a, b) => a.x - b.x);
    const gap1 = sh[1].x - sh[0].x, gap2 = sh[2].x - sh[1].x;
    const ok = Math.abs(gap1 - gap2) < 2;
    const s = await shot(page, 'distribute-h');
    rec('distribute', 'Distribute horizontally', ok ? 'PASS' : 'FAIL',
      `x=[${sh.map(s => s.x).join(',')}] gaps ${gap1}/${gap2}`, s);
  }

  // ============================================================ 17. ROTATE
  {
    await loadScene(SCENE);
    await page.evaluate(() => window.__dw.setSel(['A']));
    await page.locator('#dw-rot').click();
    await page.waitForTimeout(40);
    const a = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'A');
    const hasTransform = await page.evaluate(() => {
      const g = document.querySelector('g[data-shape="A"]');
      return g ? (g.getAttribute('transform') || '') : '';
    });
    const ok = a.rotation === 90 && /rotate\(90/.test(hasTransform);
    const s = await shot(page, 'rotate');
    rec('rotate', 'Rotate 90°', ok ? 'PASS' : 'FAIL',
      `A.rotation=${a.rotation}, g transform="${hasTransform}"`, s);
  }

  // ============================================================ 18. Z-ORDER front/back
  {
    await loadScene(SCENE);
    await page.evaluate(() => window.__dw.setSel(['A']));
    const ord0 = (await page.evaluate(() => window.__dw.model())).shapes.map(s => s.id).join(',');
    await page.locator('#dw-front').click();
    await page.waitForTimeout(40);
    const ord1 = (await page.evaluate(() => window.__dw.model())).shapes.map(s => s.id).join(',');
    await page.evaluate(() => window.__dw.setSel(['A']));
    await page.locator('#dw-back').click();
    await page.waitForTimeout(40);
    const ord2 = (await page.evaluate(() => window.__dw.model())).shapes.map(s => s.id);
    const ok = ord2[0] === 'A' && ord1 !== ord0;
    const s = await shot(page, 'zorder');
    rec('zorder', 'Z-order Front/Back', ok ? 'PASS' : 'FAIL',
      `order base=[${ord0}] front=[${ord1}] back=[${ord2.join(',')}]`, s);
  }

  // ============================================================ 19. AUTOSIZE
  {
    await loadScene(SCENE);
    await page.evaluate(() => { window.__dw.setSel(['B']); });
    // give B a long label first
    await page.evaluate(() => {
      const m = window.__dw.model();
      m.shapes.find(s => s.id === 'B').label = 'A very long label indeed';
      window.__dw.render();
    });
    const before = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'B').w;
    await page.evaluate(() => window.__dw.setSel(['B']));
    await page.locator('#dw-auto').click();
    await page.waitForTimeout(40);
    const after = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'B').w;
    const ok = after > before;
    const s = await shot(page, 'autosize');
    rec('autosize', 'Autosize to label', ok ? 'PASS' : 'FAIL',
      `B width ${before} -> ${after}`, s);
  }

  // ============================================================ 20. ZOOM
  {
    await loadScene(SCENE);
    const z0 = await page.evaluate(() => window.__dw.getScale());
    await page.locator('.toolbar button', { hasText: /^Zoom\+$/ }).click();
    const z1 = await page.evaluate(() => window.__dw.getScale());
    await page.locator('.toolbar button', { hasText: /^Zoom-$/ }).click();
    const z2 = await page.evaluate(() => window.__dw.getScale());
    await page.locator('.toolbar button', { hasText: /^Fit$/ }).click();
    const zf = await page.evaluate(() => window.__dw.getScale());
    await page.locator('.toolbar button', { hasText: /^100%$/ }).click();
    const zr = await page.evaluate(() => window.__dw.getScale());
    const ok = z1 > z0 && z2 < z1 && zr === 1;
    const s = await shot(page, 'zoom');
    rec('zoom', 'Zoom in/out/fit/100%', ok ? 'PASS' : 'FAIL',
      `scale base=${z0.toFixed(2)} in=${z1.toFixed(2)} out=${z2.toFixed(2)} fit=${zf.toFixed(2)} reset=${zr}`, s);
  }

  // ============================================================ 21. GRID TOGGLE
  {
    await loadScene(SCENE);
    const g0 = await page.evaluate(() => window.__dw.gridOn());
    await page.locator('.toolbar button', { hasText: /^Grid$/ }).click();
    const g1 = await page.evaluate(() => window.__dw.gridOn());
    const gridRectFill = await page.evaluate(() => {
      const r = document.querySelector('.diagram-container svg > rect');
      return r ? r.getAttribute('fill') : '';
    });
    const ok = g0 === true && g1 === false && gridRectFill === 'transparent';
    const s = await shot(page, 'grid-off');
    rec('grid', 'Grid toggle', ok ? 'PASS' : 'FAIL',
      `gridOn ${g0}->${g1}, bg rect fill=${gridRectFill}`, s);
    await page.locator('.toolbar button', { hasText: /^Grid$/ }).click(); // restore
  }

  // ============================================================ 22. CONTEXT MENU
  {
    await loadScene(SCENE);
    const B = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'B');
    const c = await svgToClient(page, B.x + B.w / 2, B.y + B.h / 2);
    await page.mouse.click(c.x, c.y, { button: 'right' });
    await page.waitForTimeout(80);
    const menuItems = await page.evaluate(() => {
      const m = document.querySelector('.dw-menu');
      return m ? Array.from(m.querySelectorAll('button')).map(b => b.textContent) : null;
    });
    const sCtx = await shot(page, 'context-menu');
    let dupOk = false;
    if (menuItems) {
      const before = (await page.evaluate(() => window.__dw.model())).shapes.length;
      // click "Duplicate"
      await page.evaluate(() => {
        const m = document.querySelector('.dw-menu');
        Array.from(m.querySelectorAll('button')).find(b => /Duplicate/.test(b.textContent)).click();
      });
      await page.waitForTimeout(60);
      const after = (await page.evaluate(() => window.__dw.model())).shapes.length;
      dupOk = after === before + 1;
    }
    rec('context-menu', 'Right-click context menu', menuItems && dupOk ? 'PASS' : (menuItems ? 'PARTIAL' : 'FAIL'),
      menuItems ? `menu items: [${menuItems.join(', ')}]; Duplicate action ${dupOk ? 'worked' : 'FAILED'}` : 'no context menu appeared', sCtx);
  }

  // ============================================================ 23. MAGNET ROUTING
  {
    // scene: A and B with an obstacle box D directly between them on the straight line
    await loadScene(`<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="A" value="A" style="" vertex="1" parent="1"><mxGeometry x="100" y="300" width="120" height="60" as="geometry"/></mxCell>
      <mxCell id="D" value="Obstacle" style="" vertex="1" parent="1"><mxGeometry x="360" y="290" width="160" height="80" as="geometry"/></mxCell>
      <mxCell id="B" value="B" style="" vertex="1" parent="1"><mxGeometry x="660" y="300" width="120" height="60" as="geometry"/></mxCell>
      <mxCell id="e1" style="" edge="1" parent="1" source="A" target="B"><mxGeometry relative="1" as="geometry"/></mxCell>
    </root></mxGraphModel>`);
    // magnet OFF: capture the path d
    const dOff = await page.evaluate(() => {
      const p = document.querySelector('path.dw-edge[data-edge="e1"]');
      return p ? p.getAttribute('d') : null;
    });
    const sOff = await shot(page, 'magnet-off');
    // turn magnet ON via toolbar
    await page.locator('.toolbar button', { hasText: /^Magnet$/ }).click();
    await page.waitForTimeout(80);
    const magOn = await page.evaluate(() => window.__dw.magnetOn());
    const dOn = await page.evaluate(() => {
      const p = document.querySelector('path.dw-edge[data-edge="e1"]');
      return p ? p.getAttribute('d') : null;
    });
    // does the routed path avoid the obstacle box D (100..)?  test: does ANY
    // horizontal/vertical segment cross the box interior?  We approximate by
    // checking the path has more than the 4 baseline points (i.e. it detoured)
    // AND by sampling points against D's rect.
    const crosses = await page.evaluate(() => {
      const p = document.querySelector('path.dw-edge[data-edge="e1"]');
      if (!p) return null;
      const D = window.__dw.model().shapes.find(s => s.id === 'D');
      const len = p.getTotalLength();
      let inside = 0;
      for (let i = 0; i <= 100; i++) {
        const pt = p.getPointAtLength(len * i / 100);
        if (pt.x > D.x + 2 && pt.x < D.x + D.w - 2 && pt.y > D.y + 2 && pt.y < D.y + D.h - 2) inside++;
      }
      return inside;
    });
    const sOn = await shot(page, 'magnet-on');
    const ok = magOn === true && crosses === 0 && dOn !== dOff;
    rec('magnet', 'Magnet obstacle-avoiding routing', ok ? 'PASS' : (magOn ? 'FAIL' : 'FAIL'),
      `magnetOn=${magOn}; path changed=${dOn !== dOff}; sampled pts INSIDE obstacle=${crosses} (must be 0)`, sOn,
      'off-path=' + (dOff || '').slice(0, 60));
  }

  // ============================================================ 24. AUTO-LAYOUT
  {
    await loadScene(`<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="A" value="A" style="" vertex="1" parent="1"><mxGeometry x="50" y="50" width="120" height="60" as="geometry"/></mxCell>
      <mxCell id="B" value="B" style="" vertex="1" parent="1"><mxGeometry x="55" y="55" width="120" height="60" as="geometry"/></mxCell>
      <mxCell id="C" value="C" style="" vertex="1" parent="1"><mxGeometry x="60" y="60" width="120" height="60" as="geometry"/></mxCell>
      <mxCell id="e1" style="" edge="1" parent="1" source="A" target="B"><mxGeometry relative="1" as="geometry"/></mxCell>
      <mxCell id="e2" style="" edge="1" parent="1" source="B" target="C"><mxGeometry relative="1" as="geometry"/></mxCell>
    </root></mxGraphModel>`);
    const before = (await page.evaluate(() => window.__dw.model())).shapes.map(s => ({ id: s.id, x: s.x, y: s.y }));
    const overlapBefore = before.some((a, i) => before.some((b, j) => j > i && Math.abs(a.x - b.x) < 50 && Math.abs(a.y - b.y) < 30));
    await page.locator('.toolbar button', { hasText: /Auto-Layout/ }).click();
    await page.waitForTimeout(150);
    const after = (await page.evaluate(() => window.__dw.model())).shapes.map(s => ({ id: s.id, x: s.x, y: s.y, w: s.w, h: s.h }));
    // check shapes no longer overlap
    function overlap(a, b) { return !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y); }
    const stillOverlap = after.some((a, i) => after.some((b, j) => j > i && overlap(
      { x: a.x, y: a.y, w: a.w, h: a.h }, { x: b.x, y: b.y, w: b.w, h: b.h })));
    await page.evaluate(() => window.__dw.zoomFit());
    await page.waitForTimeout(80);
    const s = await shot(page, 'auto-layout');
    const ok = overlapBefore && !stillOverlap;
    rec('auto-layout', 'Auto-Layout de-overlaps', ok ? 'PASS' : 'FAIL',
      `overlapping before=${overlapBefore}, after=${stillOverlap}; positions=${JSON.stringify(after.map(a => [a.id, a.x, a.y]))}`, s);
  }

  // ============================================================ 25. DRAWIO XML ROUND-TRIP
  {
    await loadScene(SCENE);
    // style A so we can verify style survival
    await page.evaluate(() => {
      const m = window.__dw.model();
      const a = m.shapes.find(s => s.id === 'A'); a.fill = '#ff8800'; a.stroke = '#220088'; a.label = 'List<T> & "Q"';
      window.__dw.render();
    });
    const xml = await page.evaluate(() => window.__dw.toXml());
    const hasFill = /fillColor=#ff8800/.test(xml);
    const hasEsc = /List&lt;T&gt;\s*&amp;\s*&quot;Q&quot;/.test(xml);
    // re-import
    await page.evaluate((x) => window.__dw.fromXml(x), xml);
    await page.waitForTimeout(60);
    const a2 = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'A');
    const styleSurvived = a2 && a2.fill === '#ff8800' && a2.stroke === '#220088' && a2.label === 'List<T> & "Q"';
    const s = await shot(page, 'drawio-roundtrip');
    const ok = hasFill && hasEsc && styleSurvived;
    rec('drawio-xml', 'draw.io XML export+reimport round-trip', ok ? 'PASS' : (styleSurvived ? 'PARTIAL' : 'FAIL'),
      `xml has fillColor=${hasFill}, escaped label=${hasEsc}; reimport kept fill/stroke/label=${styleSurvived} (label="${a2 ? a2.label : ''}")`, s);
    // write xml to disk for inspection
    fs.writeFileSync(path.join(DL, 'roundtrip.drawio'), xml);
  }

  // ============================================================ 26. ARCH EXPORT/IMPORT ROUND-TRIP
  {
    await loadScene(SCENE);
    await page.evaluate(() => {
      const m = window.__dw.model();
      m.shapes.find(s => s.id === 'A').label = 'Frontend App';
      window.__dw.render();
    });
    const arch = await page.evaluate(() => window.__dw.toArch());
    fs.writeFileSync(path.join(DL, 'export.arch'), arch || '(null)');
    const archOk = arch && /-->/.test(arch) && /"Frontend App"/.test(arch);
    // re-import
    let reimportOk = false, reimportErr = '';
    try {
      await page.evaluate((t) => window.__dw.fromArch(t), arch);
      await page.waitForTimeout(60);
      const m2 = await page.evaluate(() => window.__dw.model());
      reimportOk = m2.shapes.length === 3 && m2.edges.length >= 1;
    } catch (e) { reimportErr = String(e); }
    await page.evaluate(() => window.__dw.zoomFit());
    await page.waitForTimeout(80);
    const s = await shot(page, 'arch-roundtrip');
    const ok = archOk && reimportOk;
    rec('arch-io', '.arch export + import round-trip', ok ? 'PASS' : (archOk ? 'PARTIAL' : 'FAIL'),
      `export valid=${archOk}; reimport shapes/edges ok=${reimportOk} ${reimportErr}`, s, 'arch head: ' + (arch || '').split('\n').slice(0, 4).join(' / '));
  }

  // ============================================================ 27. SAVE JSON (download)
  {
    await loadScene(SCENE);
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('.toolbar button', { hasText: /^Save$/ }).click(),
    ]).catch(() => [null]);
    let ok = false, fn = '';
    if (dl) {
      fn = dl.suggestedFilename();
      const p = path.join(DL, fn);
      await dl.saveAs(p);
      const txt = fs.readFileSync(p, 'utf8');
      const j = JSON.parse(txt);
      ok = Array.isArray(j.shapes) && j.shapes.length === 3;
    }
    const s = await shot(page, 'save-json');
    rec('save-json', 'Save diagram as JSON', ok ? 'PASS' : 'FAIL',
      dl ? `downloaded ${fn}, ${ok ? 'valid JSON w/ 3 shapes' : 'INVALID'}` : 'no download triggered', s);
  }

  // ============================================================ 28. EXPORT SVG (download + inspect)
  {
    await loadScene(SCENE);
    await page.evaluate(() => {
      const m = window.__dw.model();
      m.shapes.find(s => s.id === 'A').fill = '#22cc88';
      window.__dw.render();
    });
    // open export menu, click Download SVG
    await page.locator('#btn-export').click();
    await page.waitForTimeout(80);
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#export-menu button[data-format="svg"]').click(),
    ]).catch(() => [null]);
    let ok = false, info = '', hasFill = false, hasShapes = false;
    if (dl) {
      const p = path.join(DL, dl.suggestedFilename());
      await dl.saveAs(p);
      const svg = fs.readFileSync(p, 'utf8');
      hasFill = /#22cc88/.test(svg);
      hasShapes = /data-shape="A"/.test(svg) && /data-shape="B"/.test(svg);
      const hasDwClass = /\.dw-shape/.test(svg);
      const hasArrowMarker = /dw-arrow/.test(svg);
      ok = hasShapes && hasDwClass && hasFill && hasArrowMarker;
      info = `svg ${svg.length}B; shapes=${hasShapes} dwCSS=${hasDwClass} customFill=${hasFill} arrowMarker=${hasArrowMarker}`;
      // render the exported svg in a fresh page tab to screenshot it as an image
      const svgB64 = Buffer.from(svg).toString('base64');
      const viewer = await ctx.newPage();
      await viewer.setContent(`<body style="margin:0;background:#fff"><img src="data:image/svg+xml;base64,${svgB64}" style="width:900px"></body>`);
      await viewer.waitForTimeout(300);
      shotN += 1; const f = `${String(shotN).padStart(2, '0')}-export-svg-rendered.png`;
      await viewer.screenshot({ path: path.join(SHOTS, f) });
      await viewer.close();
      rec('export-svg', 'Export SVG (vector, rendered)', ok ? 'PASS' : 'PARTIAL', info, f);
    } else {
      const s = await shot(page, 'export-svg-failed');
      rec('export-svg', 'Export SVG (vector)', 'FAIL', 'no SVG download triggered', s);
    }
  }

  // ============================================================ 29. EXPORT PNG (download + inspect non-blank)
  {
    await loadScene(SCENE);
    await page.locator('#btn-export').click();
    await page.waitForTimeout(80);
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#export-menu button[data-format="png"]').click(),
    ]).catch(() => [null]);
    let ok = false, info = '';
    if (dl) {
      const p = path.join(DL, dl.suggestedFilename());
      await dl.saveAs(p);
      const buf = fs.readFileSync(p);
      const isPng = buf[0] === 0x89 && buf[1] === 0x50;
      // analyze pixels: render png into a page and read color variety
      const b64 = buf.toString('base64');
      const viewer = await ctx.newPage();
      await viewer.setContent(`<body style="margin:0"><img id="im" src="data:image/png;base64,${b64}"></body>`);
      await viewer.waitForFunction(() => { const i = document.getElementById('im'); return i && i.complete && i.naturalWidth > 0; });
      const stats = await viewer.evaluate(() => {
        const im = document.getElementById('im');
        const c = document.createElement('canvas'); c.width = Math.min(400, im.naturalWidth); c.height = Math.min(260, im.naturalHeight);
        const x = c.getContext('2d'); x.drawImage(im, 0, 0, c.width, c.height);
        const d = x.getImageData(0, 0, c.width, c.height).data;
        const colors = new Set(); let nonBg = 0;
        for (let i = 0; i < d.length; i += 4) {
          const key = (d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4);
          colors.add(key);
        }
        return { w: im.naturalWidth, h: im.naturalHeight, distinctColors: colors.size };
      });
      shotN += 1; const f = `${String(shotN).padStart(2, '0')}-export-png-rendered.png`;
      await viewer.screenshot({ path: path.join(SHOTS, f) });
      await viewer.close();
      // a real diagram should have many distinct colors (not a black/blank box)
      ok = isPng && stats.w > 0 && stats.distinctColors > 5;
      info = `PNG ${stats.w}x${stats.h}, distinctColors=${stats.distinctColors} (>5 => not blank/black box)`;
      rec('export-png', 'Export PNG (raster, non-blank)', ok ? 'PASS' : 'FAIL', info, f);
    } else {
      const s = await shot(page, 'export-png-failed');
      rec('export-png', 'Export PNG (raster)', 'FAIL', 'no PNG download triggered', s);
    }
  }

  // ============================================================ 30. THEME TOGGLE
  {
    await loadScene(SCENE);
    const t0 = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    await page.locator('#btn-theme').click();
    await page.waitForTimeout(120);
    const t1 = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    const s = await shot(page, 'theme-light');
    const ok = t0 !== t1;
    rec('theme', 'Theme toggle (dark/light)', ok ? 'PASS' : 'FAIL',
      `data-theme ${t0} -> ${t1}`, s);
    await page.locator('#btn-theme').click(); // restore
    await page.waitForTimeout(80);
  }

  // ============================================================ 31. TYPED SYSTEM SHAPE RENDER (icon + theme fill)
  // Lay the 7 typed shapes out non-overlapping so they're all visible, then
  // assert each renders its icon <use> and a per-type theme-fill class.
  {
    const typedScene = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
      ${['frontend','backend','database','cloud','security','messagebus','external'].map((t,i)=>
        `<mxCell id="${t}" value="${t}" style="rounded=1;archType=${t};" vertex="1" parent="1"><mxGeometry x="${120+(i%4)*210}" y="${120+Math.floor(i/4)*120}" width="170" height="70" as="geometry"/></mxCell>`
      ).join('')}
    </root></mxGraphModel>`;
    await page.evaluate((x) => { window.__dw.fromXml(x); window.__dw.zoomReset(); }, typedScene);
    await page.waitForTimeout(150);
    const info = await page.evaluate(() => {
      const uses = Array.from(document.querySelectorAll('.dw-shapes use')).map(u => u.getAttribute('href'));
      const symbols = Array.from(document.querySelectorAll('defs symbol[id^="ai-"]')).map(s => s.id);
      const cls = Array.from(document.querySelectorAll('.dw-shapes rect')).map(r => r.getAttribute('class')).filter(Boolean);
      const typedFills = cls.filter(c => /c-(frontend|backend|database|cloud|security|messagebus|external)/.test(c)).length;
      return { uses, symbols, typedFills };
    });
    const ok = info.symbols.length === 7 && info.uses.length >= 7 && info.typedFills >= 7;
    const s = await shot(page, 'typed-shapes');
    rec('typed-shapes', 'Typed system shapes render (icons + class wiring)', ok ? 'PASS' : 'FAIL',
      `<symbol> defs=${info.symbols.length}, <use> icons=${info.uses.length}, per-type fill-class rects=${info.typedFills}`, s);

    // ----- 31b. DEFECT CHECK: do the per-type fills produce DISTINCT colors? ---
    const fills = await page.evaluate(() => {
      const out = {};
      document.querySelectorAll('.dw-shapes rect').forEach(r => {
        const m = (r.getAttribute('class') || '').match(/c-(frontend|backend|database|cloud|security|messagebus|external)/);
        if (m) out[m[1]] = getComputedStyle(r).fill;
      });
      // what the type author intended (the --*-fill vars):
      const cs = getComputedStyle(document.documentElement);
      const intended = {};
      ['frontend','backend','database','cloud','security','messagebus','external'].forEach(t => intended[t] = cs.getPropertyValue('--' + t + '-fill').trim());
      return { actual: out, intended };
    });
    const actualVals = Object.values(fills.actual);
    const distinct = new Set(actualVals).size;
    const allWhite = actualVals.every(v => v === 'rgb(255, 255, 255)');
    const intendedDistinct = new Set(Object.values(fills.intended)).size;
    const fillDefect = allWhite && intendedDistinct > 1; // intended differ but all render white
    const sF = await shot(page, 'typed-fill-colors');
    rec('typed-fill', 'Typed shapes show distinct per-type fill colors', fillDefect ? 'FAIL' : (distinct >= 5 ? 'PASS' : 'PARTIAL'),
      `rendered fills distinct=${distinct}/7, all-white=${allWhite}; INTENDED --*-fill vars distinct=${intendedDistinct} (e.g. frontend=${fills.intended.frontend})`, sF,
      fillDefect ? 'DEFECT: .dw-shape{fill:var(--panel)} clobbers .c-* fill (later in cascade, equal specificity) — all 7 types render identical white' : '');
  }

  // ============================================================ 31c. ZOOMFIT VISIBILITY (regression)
  // After Fit, the diagram content must be inside the scroll viewport.
  {
    const tight = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="A" value="A" style="" vertex="1" parent="1"><mxGeometry x="120" y="120" width="120" height="60" as="geometry"/></mxCell>
      <mxCell id="B" value="B" style="" vertex="1" parent="1"><mxGeometry x="140" y="140" width="120" height="60" as="geometry"/></mxCell>
      <mxCell id="C" value="C" style="" vertex="1" parent="1"><mxGeometry x="160" y="160" width="120" height="60" as="geometry"/></mxCell>
    </root></mxGraphModel>`;
    await page.evaluate((x) => window.__dw.fromXml(x), tight);
    await page.evaluate(() => window.__dw.zoomFit());
    await page.waitForTimeout(150);
    const vis = await page.evaluate(() => {
      const host = document.querySelector('.diagram-container');
      const hr = host.getBoundingClientRect();
      const gs = Array.from(document.querySelectorAll('.dw-shapes g[data-shape]'));
      let visible = 0;
      gs.forEach(g => { const r = g.getBoundingClientRect(); if (r.top < hr.bottom && r.bottom > hr.top && r.left < hr.right && r.right > hr.left && r.width > 0) visible++; });
      return { total: gs.length, visible, scale: window.__dw.getScale() };
    });
    const s = await shot(page, 'zoomfit-visibility');
    const ok = vis.visible === vis.total && vis.total > 0;
    rec('zoomfit-vis', 'Fit keeps content in viewport (tight cluster)', ok ? 'PASS' : 'FAIL',
      `after Fit: ${vis.visible}/${vis.total} shapes inside viewport at scale ${vis.scale.toFixed(2)}`, s,
      ok ? '' : 'DEFECT: zoomFit scrolls a tight/cascaded cluster out of the visible viewport (content appears blank)');
  }

  // ============================================================ STRESS TESTS
  // 32. malformed XML import
  {
    await loadScene(SCENE);
    let threw = false, msg = '';
    const ok = await page.evaluate(() => {
      try { window.__dw.fromXml('<not valid xml at all'); return 'no-throw'; }
      catch (e) { return 'threw:' + e.message; }
    });
    threw = ok.startsWith('threw'); msg = ok;
    // editor should not be dead — model still queryable, add still works
    const before = (await page.evaluate(() => window.__dw.model())).shapes.length;
    await addByPalette('Rectangle');
    const alive = (await page.evaluate(() => window.__dw.model())).shapes.length > before || threw;
    const s = await shot(page, 'stress-malformed-xml');
    rec('stress-malformed', 'Stress: malformed XML import', alive ? 'PASS' : 'FAIL',
      `fromXml('<not valid') => ${msg}; editor still responsive=${alive}`, s);
  }

  // 33. compressed drawio rejection (clear error, not crash)
  {
    const r = await page.evaluate(() => {
      try { window.__dw.fromXml('<mxfile><diagram>0VtbXXXcompressed</diagram></mxfile>'); return 'no-throw'; }
      catch (e) { return 'threw:' + e.message; }
    });
    const ok = r.startsWith('threw') && /compressed/.test(r);
    const s = await shot(page, 'stress-compressed');
    rec('stress-compressed', 'Stress: compressed .drawio rejected cleanly', ok ? 'PASS' : 'FAIL',
      `=> ${r}`, s);
  }

  // 34. undo/redo storm
  {
    await loadScene(SCENE);
    const base = (await page.evaluate(() => window.__dw.model())).shapes.length;
    for (let i = 0; i < 12; i++) await addByPalette('Rectangle');
    const peak = (await page.evaluate(() => window.__dw.model())).shapes.length;
    for (let i = 0; i < 30; i++) await page.keyboard.press('Control+z');
    const low = (await page.evaluate(() => window.__dw.model())).shapes.length;
    for (let i = 0; i < 30; i++) await page.keyboard.press('Control+y');
    const high = (await page.evaluate(() => window.__dw.model())).shapes.length;
    const ok = peak === base + 12 && low <= base && high === peak;
    const s = await shot(page, 'stress-undo-storm');
    rec('stress-undo', 'Stress: undo/redo storm', ok ? 'PASS' : 'FAIL',
      `base=${base} peak=${peak} after30undo=${low} after30redo=${high}`, s);
  }

  // 35. special characters in label + round-trip through .arch and .drawio
  {
    await loadScene(SCENE);
    const tricky = 'A&B <x> "q" 中文 🚀 | end';
    await page.evaluate((t) => {
      const m = window.__dw.model(); m.shapes.find(s => s.id === 'A').label = t; window.__dw.render();
    }, tricky);
    const xml = await page.evaluate(() => window.__dw.toXml());
    await page.evaluate((x) => window.__dw.fromXml(x), xml);
    const afterXml = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'A').label;
    const xmlOk = afterXml === tricky;
    // arch round trip
    await page.evaluate((t) => {
      const m = window.__dw.model(); m.shapes.find(s => s.id === 'A').label = t; window.__dw.render();
    }, tricky);
    const arch = await page.evaluate(() => window.__dw.toArch());
    await page.evaluate((t) => window.__dw.fromArch(t), arch);
    const afterArch = (await page.evaluate(() => window.__dw.model())).shapes.find(s => s.id === 'A').label;
    const archOk = afterArch === tricky;
    const s = await shot(page, 'stress-special-chars');
    const ok = xmlOk && archOk;
    rec('stress-special', 'Stress: special chars round-trip', ok ? 'PASS' : 'PARTIAL',
      `input="${tricky}"; via XML="${afterXml}" (lossless=${xmlOk}); via .arch="${afterArch}" (lossless=${archOk})`, s,
      archOk ? '' : 'LOSSY (documented): .arch serializer converts straight quote " -> typographic ” because the .arch parser cannot read literal quotes. draw.io XML path is lossless.');
  }

  // 36. empty-canvas operations (delete all, then ops shouldn't crash)
  {
    await page.evaluate(() => { window.__dw.selAll(); });
    await page.keyboard.press('Delete');
    const empty = (await page.evaluate(() => window.__dw.model())).shapes.length;
    const r = await page.evaluate(() => {
      const out = [];
      try { window.__dw.zoomFit(); out.push('fit-ok'); } catch (e) { out.push('fit-ERR:' + e.message); }
      try { window.__dw.align('left'); out.push('align-ok'); } catch (e) { out.push('align-ERR:' + e.message); }
      try { window.__dw.distribute('h'); out.push('dist-ok'); } catch (e) { out.push('dist-ERR:' + e.message); }
      try { window.__dw.autoLayout(); out.push('autolayout-ok'); } catch (e) { out.push('autolayout-ERR:' + e.message); }
      try { const a = window.__dw.toArch(); out.push('arch-ok:' + (a ? a.length : 0) + 'B'); } catch (e) { out.push('arch-ERR:' + e.message); }
      try { const x = window.__dw.toXml(); out.push('xml-ok'); } catch (e) { out.push('xml-ERR:' + e.message); }
      return out;
    });
    const noErr = !r.some(x => x.includes('ERR'));
    const s = await shot(page, 'stress-empty-canvas');
    rec('stress-empty', 'Stress: empty-canvas operations', empty === 0 && noErr ? 'PASS' : 'FAIL',
      `cleared=${empty === 0}; ops: ${r.join(', ')}`, s);
  }

  // 37. overlapping shapes + connector routing (visual)
  {
    await loadScene(`<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
      <mxCell id="A" value="A" style="" vertex="1" parent="1"><mxGeometry x="150" y="200" width="120" height="60" as="geometry"/></mxCell>
      <mxCell id="B" value="B" style="" vertex="1" parent="1"><mxGeometry x="170" y="220" width="120" height="60" as="geometry"/></mxCell>
      <mxCell id="C" value="C" style="" vertex="1" parent="1"><mxGeometry x="500" y="210" width="120" height="60" as="geometry"/></mxCell>
      <mxCell id="e1" style="" edge="1" parent="1" source="A" target="C"><mxGeometry relative="1" as="geometry"/></mxCell>
      <mxCell id="e2" style="" edge="1" parent="1" source="B" target="C"><mxGeometry relative="1" as="geometry"/></mxCell>
    </root></mxGraphModel>`);
    await page.waitForTimeout(80);
    const edgeCount = await page.evaluate(() => document.querySelectorAll('path.dw-edge[marker-end]').length);
    const s = await shot(page, 'stress-overlap-routing');
    rec('stress-overlap', 'Stress: overlapping shapes + connectors render', edgeCount >= 2 ? 'PASS' : 'FAIL',
      `${edgeCount} connector paths drawn over overlapping shapes`, s);
  }

  // ============================================================ no page errors
  {
    const ok = pageErrors.length === 0;
    const s = await shot(page, 'final-state');
    rec('no-errors', 'No uncaught page errors during session', ok ? 'PASS' : 'FAIL',
      ok ? 'zero pageerror/console.error events' : `${pageErrors.length} errors: ${pageErrors.slice(0, 5).join(' | ')}`, s);
  }

  // ===== write results json =====
  fs.writeFileSync('/tmp/qa-b-results.json', JSON.stringify({ results, pageErrors, inventory }, null, 2));
  console.log('\n=== SUMMARY ===');
  const counts = results.reduce((a, r) => (a[r.verdict] = (a[r.verdict] || 0) + 1, a), {});
  console.log('Features:', results.length, '| PASS:', counts.PASS || 0, '| FAIL:', counts.FAIL || 0, '| PARTIAL:', counts.PARTIAL || 0);
  console.log('Screenshots:', shotN, 'in', SHOTS);
  console.log('Page errors:', pageErrors.length);

  await browser.close();
})().catch(e => { console.error('HARNESS CRASH:', e); process.exit(1); });
