// Phase 3 (export + themes) and Phase 4 (advanced grammar + drag-reorder) proof.

import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse, layoutSequence } from '../../renderers/sequence/seq-core.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillRoot = path.resolve(__dirname, '../..');
const renderer = path.join(skillRoot, 'renderers/sequence/render-sequence-dsl.mjs');
const seqFile = process.env.SEQ || path.join(skillRoot, 'examples', 'feature-showcase.seq');
const shotDir = process.env.SHOTDIR || path.join(__dirname, 'proof-seq', 'shots');
const resultsPath = process.env.RESULTS || path.join(__dirname, 'proof-seq', 'results.json');
fs.mkdirSync(shotDir, { recursive: true });

const staticOut = path.join(os.tmpdir(), 'seq-adv.html');
const editorOut = path.join(os.tmpdir(), 'seq-adv-editor.html');
execFileSync('node', [renderer, seqFile, staticOut], { stdio: 'pipe' });
execFileSync('node', [renderer, seqFile, editorOut, '--editor'], { stdio: 'pipe' });

const results = [];
let current = null;
const feature = (key, name) => { current = { key, name, checks: [], shot: null }; results.push(current); return current; };
const check = (name, cond, detail) => {
  const ok = !!cond; current.checks.push({ name, ok, detail: detail || '' });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || !detail ? '' : '  — ' + detail));
  return ok;
};

const browser = await chromium.launch({ args: ['--allow-file-access-from-files'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 1500 }, acceptDownloads: true });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

// ===== Phase 4: advanced grammar present in the render =======================
feature('adv-grammar', 'Advanced constructs render: participantgroup, create/destroy, lost, parallel');
{
  const ir = parse(fs.readFileSync(seqFile, 'utf8'));
  const scene = layoutSequence(ir);
  check('participantgroup box laid out', scene.participantGroups.length >= 1, 'groups=' + scene.participantGroups.length);
  check('a participant is destroyed (lifeline ends in X)', scene.participants.some((p) => p.destroyed), '');
  check('a participant is created mid-diagram', scene.participants.some((p) => p.created), '');
  check('lost message present', scene.messages.some((m) => m.lost), '');
  // parallel: two messages share the same y
  const ys = scene.messages.map((m) => m.y1);
  check('parallel messages share a y (concurrent)', ys.some((v, i) => ys.indexOf(v) !== i), '');
  await page.goto('file://' + staticOut);
  await page.waitForTimeout(400);
  const dom = await page.evaluate(() => ({
    parts: document.querySelectorAll('g[data-participant]').length,
    group: !!document.querySelector('rect[stroke-dasharray="6,4"]'),
    title: /Feature Showcase/.test((document.querySelector('.diagram-container svg') || {}).textContent || ''),
  }));
  check('participant head groups tagged for drag', dom.parts === scene.participants.length, 'dom=' + dom.parts);
  check('group box + title painted in the SVG', dom.group && dom.title, JSON.stringify(dom));
  await page.locator('.diagram-container svg').screenshot({ path: path.join(shotDir, 'adv-grammar.png') });
  current.shot = path.join(shotDir, 'adv-grammar.png');
}

// ===== Phase 3: theme toggle =================================================
feature('theme', 'Theme toggle switches the whole diagram between dark and light');
{
  await page.goto('file://' + staticOut);
  await page.waitForTimeout(300);
  const before = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  await page.click('#btn-theme');
  await page.waitForTimeout(200);
  const after = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  check('clicking theme toggle flips data-theme', before !== after && (after === 'light' || after === 'dark'), before + ' -> ' + after);
  const svgOk = await page.evaluate(() => !!document.querySelector('.diagram-container svg text'));
  check('diagram still rendered after theme switch', svgOk, '');
  await page.locator('.diagram-container svg').screenshot({ path: path.join(shotDir, 'theme.png') });
  current.shot = path.join(shotDir, 'theme.png');
}

// ===== Phase 3: export SVG + PNG =============================================
feature('export', 'Export produces a downloadable SVG (vector) and PNG (raster)');
{
  await page.goto('file://' + staticOut);
  await page.waitForTimeout(300);
  // SVG
  try {
    await page.click('#btn-export');
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 6000 }),
      page.click('button[data-format="svg"]'),
    ]);
    const svgText = fs.readFileSync(await dl.path(), 'utf8');
    check('SVG export downloads valid vector with our content', /<svg[\s\S]*Feature Showcase[\s\S]*<\/svg>/.test(svgText), 'len=' + svgText.length);
  } catch (e) { check('SVG export downloads valid vector with our content', false, e.message); }
  // PNG
  try {
    await page.click('#btn-export');
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 9000 }),
      page.click('button[data-format="png"]'),
    ]);
    const buf = fs.readFileSync(await dl.path());
    const isPng = buf.length > 100 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    check('PNG export downloads a real raster image', isPng, 'bytes=' + buf.length + ' sig=' + buf.slice(0, 4).toString('hex'));
  } catch (e) { check('PNG export downloads a real raster image', false, e.message); }
}

// ===== Phase 4: drag-reorder participants ====================================
feature('drag-reorder', 'Dragging a participant header reorders it in the source + re-renders');
{
  await page.goto('file://' + editorOut);
  await page.waitForTimeout(500);
  const orderOf = () => page.evaluate(() => {
    const re = /^(participant|rparticipant|actor|database|boundary|control|entity)\s+(.+)$/i;
    return document.querySelector('textarea.seq-src').value.split('\n').map((l) => {
      const m = l.trim().match(re); if (!m) return null;
      const rest = m[2].trim(); const as = rest.match(/^(.+?)\s+as\s+/i);
      return (as ? as[1] : rest).trim().replace(/^"(.*)"$/, '$1');
    }).filter(Boolean);
  });
  const before = await orderOf();
  // drag the FIRST participant head to the far right of the diagram
  const box = await page.evaluate(() => {
    const g = document.querySelector('.diagram-container g[data-participant]');
    const r = g.getBoundingClientRect();
    const svg = document.querySelector('.diagram-container svg').getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, rightX: svg.right - 30 };
  });
  await page.mouse.move(box.cx, box.cy);
  await page.mouse.down();
  await page.mouse.move(box.rightX, box.cy, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const after = await orderOf();
  check('participant order changed in the source', JSON.stringify(before) !== JSON.stringify(after), before.join(',') + ' -> ' + after.join(','));
  check('the dragged participant moved to the right', after.indexOf(before[0]) > 0, 'moved ' + before[0] + ' to index ' + after.indexOf(before[0]));
  const stillRenders = await page.evaluate(() => document.querySelectorAll('.diagram-container svg g[data-participant]').length);
  check('diagram re-rendered after reorder', stillRenders === before.length, 'parts=' + stillRenders);
  await page.locator('.seq-split').screenshot({ path: path.join(shotDir, 'drag-reorder.png') });
  current.shot = path.join(shotDir, 'drag-reorder.png');
}

// ===== Phase 4: EVERY element draggable (entryMover model) ===================
feature('element-drag', 'Dragging a message reorders it in the source (every element draggable)');
{
  await page.goto('file://' + editorOut);
  await page.waitForTimeout(500);
  const MSG = /(-{1,2}>{1,2}|<{1,2}-{1,2}|-{2})/;
  const msgLines = () => page.evaluate(() => {
    const re = /(-{1,2}>{1,2}|<{1,2}-{1,2}|-{2})/;
    return document.querySelector('textarea.seq-src').value.split('\n')
      .map((l) => l.trim()).filter((l) => re.test(l) && l.indexOf(':') !== -1);
  });
  const tagged = await page.evaluate(() => document.querySelectorAll('.diagram-container g[data-evt][data-kind="message"]').length);
  check('messages are tagged as draggable elements', tagged >= 4, 'data-evt messages=' + tagged);
  const before = await msgLines();
  // grab the FIRST message by its body (center) and drag it down past the 4th message
  const box = await page.evaluate(() => {
    const els = [...document.querySelectorAll('.diagram-container g[data-evt][data-kind="message"]')];
    const a = els[0].getBoundingClientRect();
    const t = els[Math.min(3, els.length - 1)].getBoundingClientRect();
    return { fromX: a.left + a.width / 2, fromY: a.top + a.height / 2, toY: t.top + t.height + 24, first: els[0].textContent.replace(/\s+/g, ' ').trim() };
  });
  await page.mouse.move(box.fromX, box.fromY);
  await page.mouse.down();
  await page.mouse.move(box.fromX, box.fromY + (box.toY - box.fromY) / 2, { steps: 8 });
  // mid-drag: a blue drop-position indicator line must be visible (live feedback)
  const indicatorShown = await page.evaluate(() => !!document.querySelector('.diagram-container svg line[stroke="#3b82f6"]'));
  check('a drop-position indicator is shown mid-drag', indicatorShown, '');
  await page.mouse.move(box.fromX, box.toY, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const indicatorGone = await page.evaluate(() => !document.querySelector('.diagram-container svg line[stroke="#3b82f6"]'));
  check('the indicator is cleared after drop', indicatorGone, '');
  const after = await msgLines();
  check('dragging a message rewrote the source order', JSON.stringify(before) !== JSON.stringify(after),
    'first="' + box.first + '" before[0]=' + before[0] + ' after[0]=' + after[0]);
  const stillMsgs = await page.evaluate(() => document.querySelectorAll('.diagram-container g[data-evt][data-kind="message"]').length);
  check('diagram re-rendered with all messages intact', stillMsgs === tagged, 'after=' + stillMsgs);
  await page.locator('.seq-split').screenshot({ path: path.join(shotDir, 'element-drag.png') });
  current.shot = path.join(shotDir, 'element-drag.png');
}

feature('adv-noerror', 'No uncaught page errors across advanced features');
check('zero uncaught page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
current.shot = path.join(shotDir, 'adv-grammar.png');

await browser.close();

const flat = results.flatMap((f) => f.checks);
const passed = flat.filter((c) => c.ok).length;
fs.writeFileSync(resultsPath, JSON.stringify({
  arch: seqFile + ' (Phase 3 export+themes / Phase 4 advanced+drag)',
  generatedAt: new Date().toISOString(), nodeVersion: process.version, browserVersion: 'Chromium (headless)',
  total: flat.length, passed, failed: flat.length - passed, fatal: null, features: results,
}, null, 2));
console.log('\n' + passed + '/' + flat.length + ' checks passed across ' + results.length + ' features');
if (passed !== flat.length) process.exit(1);
