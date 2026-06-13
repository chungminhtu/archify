// Unified Diagram Studio proof — one app, paste + live-edit BOTH .arch and .seq.

import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillRoot = path.resolve(__dirname, '../..');
const gen = path.join(skillRoot, 'renderers/studio.mjs');
const shotDir = process.env.SHOTDIR || path.join(__dirname, 'proof-studio', 'shots');
const resultsPath = process.env.RESULTS || path.join(__dirname, 'proof-studio', 'results.json');
fs.mkdirSync(shotDir, { recursive: true });

const out = path.join(os.tmpdir(), 'studio-e2e.html');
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
await page.waitForTimeout(700);

const archComps = () => page.evaluate(() => document.querySelectorAll('.diagram-container g[data-comp]').length);
const seqParts = () => page.evaluate(() => document.querySelectorAll('.diagram-container g[data-participant]').length);
const chip = () => page.evaluate(() => (document.querySelector('.st-chip') || {}).textContent);
const setSrc = (t) => page.evaluate((text) => {
  const ta = document.querySelector('.st-src'); ta.value = text; ta.dispatchEvent(new Event('input', { bubbles: true }));
}, t);

// === 1. one app, both engines + split pane ===================================
feature('studio-shell', 'One app hosts both engines with a paste/live-edit split pane');
{
  const s = await page.evaluate(() => ({ ARCH: typeof window.ARCH, SEQ: typeof window.SEQ, split: !!document.querySelector('.st-split'), ta: !!document.querySelector('.st-src') }));
  check('architecture engine (window.ARCH) loaded', s.ARCH === 'object', s.ARCH);
  check('sequence engine (window.SEQ) loaded', s.SEQ === 'object', s.SEQ);
  check('split-pane source editor present', s.split && s.ta, JSON.stringify(s));
}

// === 2. default = architecture, rendered live ===============================
feature('studio-arch', 'Architecture (.arch) renders live in the studio');
{
  check('default sample auto-detected as .arch', (await chip()) === '.arch', await chip());
  check('architecture diagram drawn (components present)', (await archComps()) >= 5, 'comps=' + (await archComps()));
  await page.locator('.st-split').screenshot({ path: path.join(shotDir, 'studio-arch.png') });
  current.shot = path.join(shotDir, 'studio-arch.png');
}

// === 3. sequence renders live in the SAME app ================================
feature('studio-seq', 'Sequence (.seq) renders live in the same app');
{
  await page.click('button:has-text("Sequence sample")');
  await page.waitForTimeout(400);
  check('sequence sample auto-detected as .seq', (await chip()) === '.seq', await chip());
  check('sequence diagram drawn (participants present)', (await seqParts()) >= 3, 'parts=' + (await seqParts()));
  await page.locator('.st-split').screenshot({ path: path.join(shotDir, 'studio-seq.png') });
  current.shot = path.join(shotDir, 'studio-seq.png');
}

// === 4. PASTE either type — auto-detected + live re-render ====================
feature('studio-paste', 'Pasting either diagram type is auto-detected and rendered live');
{
  // paste a custom .arch (while currently in seq mode) -> must flip to arch
  await setSrc('arch "Pasted System"\nfrontend ui "UI"\nbackend svc "Service"\ndatabase db "DB"\nui --> svc : call\nsvc --> db : query');
  await page.waitForTimeout(350);
  check('pasted .arch auto-detected + rendered', (await chip()) === '.arch' && (await archComps()) >= 3, 'chip=' + (await chip()) + ' comps=' + (await archComps()));
  // paste a custom .seq -> must flip back to seq
  await setSrc('title Pasted Flow\nactor U\nparticipant S\nU->S: hi\nS-->U: ok');
  await page.waitForTimeout(350);
  check('pasted .seq auto-detected + rendered', (await chip()) === '.seq' && (await seqParts()) >= 2, 'chip=' + (await chip()) + ' parts=' + (await seqParts()));
}

feature('studio-noerror', 'No uncaught page errors in the studio');
check('zero uncaught page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
current.shot = path.join(shotDir, 'studio-arch.png');

await browser.close();

const flat = results.flatMap((f) => f.checks);
const passed = flat.filter((c) => c.ok).length;
fs.writeFileSync(resultsPath, JSON.stringify({
  arch: 'Unified Diagram Studio — paste + live-edit .arch and .seq in one app',
  generatedAt: new Date().toISOString(), nodeVersion: process.version, browserVersion: 'Chromium (headless)',
  total: flat.length, passed, failed: flat.length - passed, fatal: null, features: results,
}, null, 2));
console.log('\n' + passed + '/' + flat.length + ' checks passed across ' + results.length + ' features');
if (passed !== flat.length) process.exit(1);
