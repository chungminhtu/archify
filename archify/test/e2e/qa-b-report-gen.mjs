// Build a self-contained HTML report from qa-b-results.json + the screenshots.
// Every image is inlined as base64 so the report renders standalone.
import fs from 'node:fs';
import path from 'node:path';

const SHOTS = '/tmp/qa-b-shots';
const data = JSON.parse(fs.readFileSync('/tmp/qa-b-results.json', 'utf8'));
const { results, pageErrors, inventory } = data;

function b64(file) {
  const p = path.join(SHOTS, file);
  if (!file || !fs.existsSync(p)) return null;
  return 'data:image/png;base64,' + fs.readFileSync(p).toString('base64');
}

const counts = results.reduce((a, r) => (a[r.verdict] = (a[r.verdict] || 0) + 1, a), {});
const badge = (v) => `<span class="badge ${v}">${v}</span>`;
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const rows = results.map((r, i) => `
  <tr class="row ${r.verdict}">
    <td class="num">${i + 1}</td>
    <td class="key">${esc(r.key)}</td>
    <td class="title">${esc(r.title)}</td>
    <td>${badge(r.verdict)}</td>
    <td class="ev">${esc(r.assertion)}${r.notes ? `<div class="note">${esc(r.notes)}</div>` : ''}</td>
    <td class="shotcell">${r.shot ? `<code>${esc(r.shot)}</code>` : '<em>—</em>'}</td>
  </tr>`).join('');

const cards = results.map((r, i) => {
  const img = b64(r.shot);
  return `
  <section class="card ${r.verdict}" id="card-${r.key}">
    <h3>${i + 1}. ${esc(r.title)} ${badge(r.verdict)}</h3>
    <p class="meta"><strong>key:</strong> <code>${esc(r.key)}</code> &nbsp;·&nbsp; <strong>shot:</strong> <code>${esc(r.shot || '—')}</code></p>
    <p class="assertion"><strong>Asserted evidence:</strong> ${esc(r.assertion)}</p>
    ${r.notes ? `<p class="note">${esc(r.notes)}</p>` : ''}
    ${img ? `<a href="${img}" target="_blank"><img src="${img}" alt="${esc(r.title)}"></a>` : '<p class="missing">NO SCREENSHOT</p>'}
  </section>`;
}).join('');

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>QA-B — draw.io-style editor independent audit</title>
<style>
  :root{--pass:#16a34a;--fail:#dc2626;--partial:#d97706;--bg:#0f172a;--panel:#1e293b;--ink:#e2e8f0;--mut:#94a3b8;--line:#334155}
  *{box-sizing:border-box}
  body{margin:0;font:14px/1.55 ui-monospace,Menlo,Consolas,monospace;background:var(--bg);color:var(--ink)}
  header{padding:28px 32px;border-bottom:1px solid var(--line);background:linear-gradient(180deg,#111827,#0f172a)}
  h1{margin:0 0 6px;font-size:22px}
  .sub{color:var(--mut);font-size:13px}
  .wrap{max-width:1200px;margin:0 auto;padding:24px 32px}
  .scoreboard{display:flex;gap:14px;flex-wrap:wrap;margin:18px 0}
  .stat{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:12px 18px;min-width:120px}
  .stat .n{font-size:26px;font-weight:700}
  .stat .l{color:var(--mut);font-size:12px;text-transform:uppercase;letter-spacing:.05em}
  .stat.pass .n{color:var(--pass)} .stat.fail .n{color:var(--fail)} .stat.partial .n{color:var(--partial)}
  table{width:100%;border-collapse:collapse;margin:8px 0 32px;background:var(--panel);border-radius:10px;overflow:hidden}
  th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top;font-size:12.5px}
  th{background:#0b1220;color:var(--mut);text-transform:uppercase;letter-spacing:.04em;font-size:11px;position:sticky;top:0}
  td.num{color:var(--mut);text-align:right;width:30px}
  td.key code,td.ev code{font-size:11.5px}
  td.ev{max-width:520px}
  .note{color:var(--partial);margin-top:5px;font-size:11.5px;border-left:3px solid var(--partial);padding-left:8px}
  .row.FAIL .note,.card.FAIL .note{color:#fca5a5;border-color:var(--fail)}
  .badge{display:inline-block;padding:2px 9px;border-radius:999px;font-size:11px;font-weight:700;letter-spacing:.03em}
  .badge.PASS{background:rgba(22,163,74,.18);color:#4ade80;border:1px solid #166534}
  .badge.FAIL{background:rgba(220,38,38,.18);color:#f87171;border:1px solid #991b1b}
  .badge.PARTIAL{background:rgba(217,119,6,.18);color:#fbbf24;border:1px solid #92400e}
  .row.FAIL td{background:rgba(220,38,38,.06)}
  .row.PARTIAL td{background:rgba(217,119,6,.05)}
  .card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:18px;margin:0 0 22px}
  .card.FAIL{border-color:#7f1d1d} .card.PARTIAL{border-color:#78350f}
  .card h3{margin:0 0 8px;font-size:16px;display:flex;align-items:center;gap:10px}
  .card .meta{color:var(--mut);font-size:12px;margin:2px 0}
  .card .assertion{margin:8px 0;font-size:13px}
  .card img{max-width:100%;border:1px solid var(--line);border-radius:8px;margin-top:8px;display:block;background:#fff}
  .missing{color:var(--fail);font-weight:700}
  h2{margin:34px 0 12px;font-size:18px;border-bottom:1px solid var(--line);padding-bottom:8px}
  .inv{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px 18px;font-size:12.5px}
  .inv b{color:#93c5fd}
  .errlist{background:rgba(22,163,74,.08);border:1px solid #166534;border-radius:8px;padding:10px 14px;color:#4ade80}
  a{color:#60a5fa}
  .legend{color:var(--mut);font-size:12px;margin-top:6px}
</style></head>
<body>
<header>
  <h1>QA-B · Independent Audit — draw.io-style Freeform Diagram Editor</h1>
  <div class="sub">Artifact: <code>node renderers/drawio.mjs</code> → <code>file:///tmp/qa-b-editor.html</code> · Driver: Playwright (Chromium) real gestures · Generated ${new Date().toISOString()}</div>
  <div class="legend">Trust-nothing audit. Every PASS is backed by a state assertion + screenshot. Click any image to open full-size.</div>
</header>
<div class="wrap">

  <div class="scoreboard">
    <div class="stat"><div class="n">${results.length}</div><div class="l">Features tested</div></div>
    <div class="stat pass"><div class="n">${counts.PASS || 0}</div><div class="l">Pass</div></div>
    <div class="stat fail"><div class="n">${counts.FAIL || 0}</div><div class="l">Fail</div></div>
    <div class="stat partial"><div class="n">${counts.PARTIAL || 0}</div><div class="l">Partial</div></div>
    <div class="stat"><div class="n">${results.filter(r => r.shot).length}</div><div class="l">Screenshots</div></div>
    <div class="stat"><div class="n">${pageErrors.length}</div><div class="l">Page errors</div></div>
  </div>

  <h2>Feature inventory (derived from the live DOM, not from any description)</h2>
  <div class="inv">
    <p><b>Palette (${inventory.pal.length}):</b> ${esc(inventory.pal.join(' · '))}</p>
    <p><b>Toolbar (${inventory.tb.length}):</b> ${esc(inventory.tb.join(' · ').replace(/\s+/g, ' '))}</p>
    <p><b>Export menu:</b> ${esc(inventory.exportItems.join(' · '))}</p>
    <p><b>Style panel buttons:</b> ${esc(inventory.styleBtns.join(' · '))}</p>
    <p><b>Style inputs:</b> ${esc(inventory.styleInputs.join(' · '))}</p>
    <p><b>Add-on capabilities:</b> ${esc(inventory.addons.join(', '))} &nbsp;|&nbsp; <b>e2e hooks:</b> ${esc(inventory.dwApi.join(', '))}</p>
  </div>

  <h2>Verdict table</h2>
  <table>
    <thead><tr><th>#</th><th>key</th><th>Feature</th><th>Verdict</th><th>Asserted evidence</th><th>Screenshot</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>

  <h2>Page errors during session</h2>
  ${pageErrors.length === 0
    ? '<div class="errlist">Zero uncaught pageerror / console.error events across the entire ' + results.length + '-feature session.</div>'
    : '<div class="inv">' + pageErrors.map(e => '<div>' + esc(e) + '</div>').join('') + '</div>'}

  <h2>Per-feature evidence (assertion + screenshot)</h2>
  ${cards}

</div></body></html>`;

fs.writeFileSync('/tmp/qa-b-report.html', html);
console.log('Wrote /tmp/qa-b-report.html (' + (html.length / 1024).toFixed(0) + ' KB, ' + results.length + ' features, ' + results.filter(r => r.shot).length + ' inlined screenshots)');
