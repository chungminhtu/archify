// Phase 1 proof for the .seq DSL sequence-diagram clone.
//
// Asserts the parser + auto-layout produce a structurally correct scene
// (messages ordered, fragments ENCLOSE their inner messages, activations
// balanced, autonumber contiguous, round-trip stable), then renders the HTML in
// a real headless browser, confirms it paints without errors, and screenshots
// it. Writes results.json the shared report generator renders.
//
//   node test/e2e/seq.e2e.mjs && RESULTS=test/e2e/proof-seq/results.json \
//     SHOTDIR=test/e2e/proof-seq/shots REPORT=test/e2e/proof-seq/report.html node test/e2e/make-report.mjs

import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse, serialize } from '../../renderers/sequence/seq-dsl.mjs';
import { layoutSequence } from '../../renderers/sequence/seq-layout.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillRoot = path.resolve(__dirname, '../..');
const renderer = path.join(skillRoot, 'renderers/sequence/render-sequence-dsl.mjs');
const seqFile = process.env.SEQ || path.join(skillRoot, 'examples', 'auth-flow.seq');
const shotDir = process.env.SHOTDIR || path.join(__dirname, 'proof-seq', 'shots');
const resultsPath = process.env.RESULTS || path.join(__dirname, 'proof-seq', 'results.json');
fs.mkdirSync(shotDir, { recursive: true });

const results = [];
let current = null;
const feature = (key, name) => { current = { key, name, checks: [], shot: null }; results.push(current); return current; };
const check = (name, cond, detail) => {
  const ok = !!cond;
  current.checks.push({ name, ok, detail: detail || '' });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || !detail ? '' : '  — ' + detail));
  return ok;
};

const text = fs.readFileSync(seqFile, 'utf8');
const ir = parse(text);
const scene = layoutSequence(ir);
const msg = (label) => scene.messages.find((m) => m.label === label);
const mY = (label) => { const m = msg(label); return m ? (m.self ? m.y1 : m.y1) : null; };

// === 1. Parser: participants + types =========================================
feature('seq-parse', 'Parser builds participants with types from .seq text');
{
  const ids = ir.participants.map((p) => p.id);
  check('all six participants parsed', ids.length === 6 && ['User', 'Web', 'API', 'Auth', 'Redis', 'DB'].every((i) => ids.includes(i)), ids.join(','));
  check('actor + database types detected', ir.participants.find((p) => p.id === 'User').type === 'actor'
    && ir.participants.find((p) => p.id === 'Redis').type === 'database', '');
  check('display labels via "as" applied', ir.participants.find((p) => p.id === 'Web').label === 'Web App'
    && ir.participants.find((p) => p.id === 'DB').label === 'Postgres', '');
}

// === 2. Messages ordered + autonumber ========================================
feature('seq-messages', 'Messages are ordered top-to-bottom with contiguous autonumber');
{
  const ys = scene.messages.map((m) => m.y1);
  let ordered = true;
  for (let i = 1; i < ys.length; i += 1) if (ys[i] < ys[i - 1] - 0.5) ordered = false;
  check('every message row advances down the timeline', ordered, ys.join(','));
  const nums = scene.messages.map((m) => m.number);
  const contiguous = nums.every((n, i) => n === i + 1);
  check('autonumber is contiguous 1..N', contiguous && nums.length >= 12, 'N=' + nums.length);
  const setMsg = msg('SET key (async)');
  check('async (->>) message has an open arrowhead', !!setMsg && setMsg.head === 'open', setMsg ? setMsg.head : 'missing');
  check('return (-->) message is dashed', msg('claims ok') && msg('claims ok').line === 'dashed', '');
}

// === 3. Fragments ENCLOSE their inner messages ===============================
feature('seq-fragments', 'alt/loop fragment boxes geometrically enclose their inner messages');
{
  const alt = scene.fragments.find((f) => f.op === 'alt');
  const loop = scene.fragments.find((f) => f.op === 'loop');
  check('alt and loop fragments exist', !!alt && !!loop, scene.fragments.map((f) => f.op).join(','));
  if (alt) {
    const inner = ['value', 'rows', 'SET key (async)'].map(mY).filter((v) => v != null);
    const encloses = inner.every((y) => y > alt.y && y < alt.y + alt.h);
    check('alt box vertically encloses its inner messages', encloses, 'altY=[' + Math.round(alt.y) + ',' + Math.round(alt.y + alt.h) + '] inner=' + inner.map(Math.round).join(','));
    const api = scene.participants.find((p) => p.id === 'API');
    const pg = scene.participants.find((p) => p.id === 'DB');
    check('alt box horizontally spans the participants it touches', alt.x <= api.cx && alt.x + alt.w >= pg.cx, '');
    check('alt has an else divider branch', (alt.branches || []).length === 1, 'branches=' + (alt.branches || []).length);
  }
  if (loop) {
    const self = msg('emit trace span');
    check('loop box encloses the self-message', !!self && self.y1 > loop.y && self.y1 < loop.y + loop.h, '');
  }
}

// === 4. Activations balanced =================================================
feature('seq-activations', 'Activation bars are balanced and have positive extent');
{
  const allPos = scene.activations.every((a) => a.y2 > a.y1);
  // 5 activations opened via ->+ / activate (Web, API, Auth, Redis x2, DB) -> >=5
  check('every activation bar has positive height', allPos && scene.activations.length >= 5, 'n=' + scene.activations.length);
  check('API stays active across the whole request', scene.activations.some((a) => {
    const api = scene.participants.find((p) => p.id === 'API');
    return Math.abs(a.x + a.w / 2 - api.cx) < 8 && a.y2 - a.y1 > 300;
  }), '');
}

// === 5. No participant overlap + note rendered ===============================
feature('seq-layout', 'Participant columns do not overlap; notes are placed');
{
  const ps = [...scene.participants].sort((a, b) => a.x - b.x);
  let overlap = false;
  for (let i = 1; i < ps.length; i += 1) if (ps[i].x < ps[i - 1].x + ps[i - 1].w + 6) overlap = true;
  check('adjacent participant boxes have a clear gap', !overlap, '');
  check('note over rendered with its text', scene.notes.length === 1 && scene.notes[0].text.includes('token valid'), '');
}

// === 6. Round-trip stable ====================================================
feature('seq-roundtrip', 'parse -> serialize -> parse preserves the diagram');
{
  const ir2 = parse(serialize(ir));
  const count = (x) => x.events.filter((e) => e.kind === 'message').length
    + '/' + x.events.filter((e) => e.kind === 'fragment').length
    + '/' + x.events.filter((e) => e.kind === 'note').length;
  check('participant + message/fragment/note counts are stable',
    ir2.participants.length === ir.participants.length && count(ir2) === count(ir),
    count(ir) + ' -> ' + count(ir2));
}

// === 7. Renders in a real browser without errors + screenshot ================
feature('seq-render', 'The .seq renders to self-contained HTML that paints cleanly');
{
  const out = path.join(os.tmpdir(), 'seq-e2e.html');
  execFileSync('node', [renderer, seqFile, out], { stdio: 'pipe' });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 1200 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('file://' + out);
  await page.waitForTimeout(400);
  const counts = await page.evaluate(() => {
    const svg = document.querySelector('.diagram-container svg') || document.querySelector('svg');
    return {
      parts: svg.querySelectorAll('text').length,
      paths: svg.querySelectorAll('path').length,
      hasTitle: /Login & Dashboard/.test(svg.textContent),
    };
  });
  check('zero uncaught page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  check('diagram painted (title + paths present)', counts.hasTitle && counts.paths > 15, JSON.stringify(counts));
  const el = await page.$('.diagram-container svg') || await page.$('svg');
  const shot = path.join(shotDir, 'seq-render.png');
  await el.screenshot({ path: shot });
  current.shot = shot;
  // attach the same screenshot to the structural features so the report shows it
  results.forEach((f) => { if (!f.shot) f.shot = shot; });
  await browser.close();
}

const flat = results.flatMap((f) => f.checks);
const passed = flat.filter((c) => c.ok).length;
const summary = {
  arch: seqFile,
  generatedAt: new Date().toISOString(),
  nodeVersion: process.version,
  browserVersion: 'Chromium (headless)',
  total: flat.length,
  passed,
  failed: flat.length - passed,
  fatal: null,
  features: results,
};
fs.mkdirSync(path.dirname(resultsPath), { recursive: true });
fs.writeFileSync(resultsPath, JSON.stringify(summary, null, 2));
console.log('\n' + passed + '/' + flat.length + ' checks passed across ' + results.length + ' features');
console.log('results -> ' + resultsPath);
if (passed !== flat.length) process.exit(1);
