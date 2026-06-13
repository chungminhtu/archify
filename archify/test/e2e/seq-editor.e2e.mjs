// Phase 2 proof — the live split-pane .seq editor.
// Drives the real textarea: types new lines, asserts the SVG re-renders from the
// SAME engine (parse->layout->renderSvg) the CLI uses. Screenshots the editor.

import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillRoot = path.resolve(__dirname, '../..');
const renderer = path.join(skillRoot, 'renderers/sequence/render-sequence-dsl.mjs');
const seqFile = process.env.SEQ || path.join(skillRoot, 'examples', 'auth-flow.seq');
const shotDir = process.env.SHOTDIR || path.join(__dirname, 'proof-seq', 'shots');
const resultsPath = process.env.RESULTS || path.join(__dirname, 'proof-seq', 'results.json');
fs.mkdirSync(shotDir, { recursive: true });

const out = path.join(os.tmpdir(), 'seq-editor-e2e.html');
execFileSync('node', [renderer, seqFile, out, '--editor'], { stdio: 'pipe' });

const results = [];
let current = null;
const feature = (key, name) => { current = { key, name, checks: [], shot: null }; results.push(current); return current; };
const check = (name, cond, detail) => {
  const ok = !!cond;
  current.checks.push({ name, ok, detail: detail || '' });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || !detail ? '' : '  — ' + detail));
  return ok;
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto('file://' + out);
await page.waitForTimeout(500);

const msgCount = () => page.evaluate(() => document.querySelectorAll('.diagram-container svg path[marker-end]').length);
const svgText = () => page.evaluate(() => (document.querySelector('.diagram-container svg') || {}).textContent || '');

// === 1. split layout present ================================================
feature('editor-split', 'Editor renders a split pane: source textarea + live SVG');
{
  const has = await page.evaluate(() => ({
    ta: !!document.querySelector('textarea.seq-src'),
    svg: !!document.querySelector('.seq-split .diagram-container svg'),
    status: !!document.querySelector('.seq-status'),
  }));
  check('textarea source pane exists', has.ta, '');
  check('live SVG pane exists', has.svg, '');
  check('status line exists', has.status, '');
}

// === 2. typing a new message re-renders the diagram =========================
feature('editor-live', 'Typing in the source live-updates the rendered diagram');
{
  const before = await msgCount();
  await page.evaluate(() => {
    const ta = document.querySelector('textarea.seq-src');
    ta.value = ta.value + '\nAPI->User: LIVE EDIT PING\n';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(300);
  const after = await msgCount();
  const txt = await svgText();
  check('a new message arrow was added to the SVG', after === before + 1, before + ' -> ' + after);
  check('the typed label appears in the rendered SVG', txt.includes('LIVE EDIT PING'), '');
}

// === 3. removing lines shrinks the diagram + status reflects it =============
feature('editor-reparse', 'Editing re-parses: removing a participant drops its column');
{
  await page.evaluate(() => {
    const ta = document.querySelector('textarea.seq-src');
    ta.value = 'title Tiny\nactor U\nparticipant S\nU->S: hello\nS-->U: hi back\n';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(300);
  const cols = await page.evaluate(() => {
    // count participant head boxes (top row) by distinct lifelines
    return document.querySelectorAll('.diagram-container svg path[stroke-dasharray="3,7"]').length;
  });
  const status = await page.evaluate(() => document.querySelector('.seq-status').textContent);
  check('diagram now has exactly 2 lifelines', cols === 2, 'lifelines=' + cols);
  check('status line reports the live parse', /2 participants/.test(status), status);
}

// === 4. invalid line surfaces in the status (not a crash) ===================
feature('editor-errors', 'Unparsed lines are reported in the status, not swallowed');
{
  await page.evaluate(() => {
    const ta = document.querySelector('textarea.seq-src');
    ta.value = 'actor U\nparticipant S\nU->S: ok\nthis is not valid grammar at all\n';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(300);
  const status = await page.evaluate(() => document.querySelector('.seq-status').textContent);
  check('status warns about the unparsed line', /unparsed line/.test(status), status);
}

// restore the demo + screenshot
await page.evaluate(() => {
  const ta = document.querySelector('textarea.seq-src');
  ta.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.goto('file://' + out);
await page.waitForTimeout(500);
const shot = path.join(shotDir, 'seq-editor.png');
await page.screenshot({ path: shot });
results.forEach((f) => { f.shot = shot; });

feature('editor-noerror', 'No uncaught page errors while editing');
check('zero uncaught page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
current.shot = shot;

await browser.close();

const flat = results.flatMap((f) => f.checks);
const passed = flat.filter((c) => c.ok).length;
const summary = {
  arch: seqFile + ' (live editor)',
  generatedAt: new Date().toISOString(),
  nodeVersion: process.version,
  browserVersion: 'Chromium (headless)',
  total: flat.length, passed, failed: flat.length - passed, fatal: null,
  features: results,
};
fs.mkdirSync(path.dirname(resultsPath), { recursive: true });
fs.writeFileSync(resultsPath, JSON.stringify(summary, null, 2));
console.log('\n' + passed + '/' + flat.length + ' checks passed across ' + results.length + ' features');
if (passed !== flat.length) process.exit(1);
