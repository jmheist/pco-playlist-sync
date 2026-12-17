import type { Stats } from './stats.js';

const esc = (v: unknown): string =>
  String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const pct = (n: number | null) => (n === null ? '—' : `${(n * 100).toFixed(1)}%`);

function table(head: string[], rows: unknown[][]): string {
  if (rows.length === 0) return '<p class="muted">Nothing yet.</p>';
  return `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>`;
}

const entries = (o: Record<string, number>, hideZero = false) =>
  Object.entries(o).filter(([, v]) => !hideZero || v > 0).sort((a, b) => b[1] - a[1]);

export function renderPage(s: Stats): string {
  const ago = (ms: number) => {
    const h = Math.floor((s.now - ms) / 3_600_000);
    return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
  };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>PCO Playlist Sync stats</title>
<style>
body{font:15px/1.45 system-ui,sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem;color:#1b1b1f}
h1{font-size:1.4rem}h2{font-size:1.05rem;margin-top:2rem;border-bottom:1px solid #ddd;padding-bottom:.25rem}
.cards{display:flex;gap:1rem;flex-wrap:wrap}.card{border:1px solid #ddd;border-radius:8px;padding:.6rem 1rem;min-width:8rem}
.card b{display:block;font-size:1.6rem}.muted{color:#666}
table{border-collapse:collapse;width:100%;margin:.5rem 0}th,td{text-align:left;padding:.25rem .6rem;border-bottom:1px solid #eee}
th{font-weight:600;color:#555}
</style></head><body>
<h1>PCO Playlist Sync stats</h1>
<div class="cards">
<div class="card"><b>${esc(s.active7)}</b>Active installs (7 d)</div>
<div class="card"><b>${esc(s.active30)}</b>Active installs (30 d)</div>
<div class="card"><b>${esc(s.ever)}</b>Installs ever (within 400 days of storage)</div>
<div class="card"><b>${esc(pct(s.unmatchedShare))}</b>Songs unmatched (7 d)</div>
</div>
<h2>New installs per week</h2>
${table(['Week starting', 'New installs'], s.newPerWeek.map((w) => [w.weekStart, w.count]))}
<h2>Versions (active 7 d)</h2>
${table(['Version', 'Installs'], entries(s.versions))}
${table(['Channel', 'Installs'], entries(s.channels))}
<h2>Totals across active installs</h2>
${table(['Measure', 'Total'], [
    ['Setlist playlists', s.totals.setlist], ['Songbook playlists', s.totals.songbook], ['Plan playlists', s.totals.plan],
    ['Disabled playlists', s.totals.disabled], ['Users', s.totals.users], ['Companion keys', s.totals.companionKeys],
    ['Installs using Companion', s.totals.installsWithCompanion],
  ])}
<h2>Failed sync items by kind (7 d)</h2>
${table(['Kind', 'Count'], entries(s.errors, true))}
<h2>Playlists by state (latest reports)</h2>
${table(['Reason', 'Playlists'], entries(s.attention, true))}
<h2>Songs waiting on review (latest reports)</h2>
${table(['Reason', 'Songs'], entries(s.review, true))}
<h2>Active installs</h2>
${table(['Install', 'Version', 'Age (days)', 'Playlists', 'Last seen', 'Top problem'],
    s.installs.map((i) => [i.shortId, i.version, i.ageDays, i.playlists, ago(i.lastSeen), i.topProblem]))}
</body></html>`;
}
