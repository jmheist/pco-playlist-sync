import { describe, expect, it } from 'vitest';
import { renderPage } from '../src/page.js';
import { computeStats } from '../src/stats.js';
import type { InstallSummary, StoredReport } from '../src/store.js';
import { report } from './helpers.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 16, 12);
const stored = (id: string, ago: number, over: Parameters<typeof report>[0] = {}): StoredReport => {
  const body = report({ installId: id, ...over });
  return { receivedAt: NOW - ago, installId: id, appVersion: body.appVersion, body };
};
const summaryOf = (rs: StoredReport[]): InstallSummary[] => {
  const m = new Map<string, InstallSummary>();
  for (const r of rs) {
    const e = m.get(r.installId);
    if (!e) m.set(r.installId, { installId: r.installId, firstSeen: r.receivedAt, lastSeen: r.receivedAt });
    else { e.firstSeen = Math.min(e.firstSeen, r.receivedAt); e.lastSeen = Math.max(e.lastSeen, r.receivedAt); }
  }
  return [...m.values()];
};
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const C = 'cccccccc-0000-4000-8000-000000000003';

describe('computeStats', () => {
  const reports = [
    stored(A, 2 * DAY, { appVersion: '1.0.0', updateChannel: 'stable', errors: { network: 3 } }),
    stored(B, DAY, { appVersion: '1.1.0', songs: { auto: 5, pcoLink: 0, manual: 0, unmatched: 5 }, errors: {} }),
    stored(C, 10 * DAY, { appVersion: '1.0.0' }),
  ];
  const s = computeStats(summaryOf(reports), reports, NOW);

  it('counts active installs', () => {
    expect(s.active7).toBe(2);
    expect(s.active30).toBe(3);
    expect(s.ever).toBe(3);
  });
  it('counts versions and channels for 7 d installs', () => {
    expect(s.versions).toEqual({ '1.0.0': 1, '1.1.0': 1 });
    expect(s.channels).toEqual({ stable: 1, beta: 1 });
  });
  it('computes the unmatched share over 7 d', () => {
    // A: 15 matched + 2 unmatched, B: 5 + 5
    expect(s.unmatchedShare).toBeCloseTo(7 / 27);
  });
  it('sums errors and totals', () => {
    expect(s.errors.network).toBe(3);
    expect(s.totals.users).toBe(6);
    expect(s.totals.setlist).toBe(4);
    expect(s.attention.waiting_for_songs).toBe(2);
    expect(s.review.no_match).toBe(4);
  });
  it('lists new installs per week, 12 weeks', () => {
    expect(s.newPerWeek).toHaveLength(12);
    expect(s.newPerWeek.reduce((n, w) => n + w.count, 0)).toBe(3);
  });
  it('builds the installs table with the top problem', () => {
    const a = s.installs.find((i) => i.shortId === 'aaaaaaaa')!;
    expect(a.topProblem).toBe('network');
    const b = s.installs.find((i) => i.shortId === 'bbbbbbbb')!;
    expect(b.topProblem).toBe('waiting_for_songs');
    expect(s.installs).toHaveLength(2);
  });
  it('shows a dash when there is no problem, and null share with no songs', () => {
    const clean = stored(A, DAY, {
      errors: {}, songs: { auto: 0, pcoLink: 0, manual: 0, unmatched: 0 },
      attention: { ok: 1, frozen: 1, choose_plan: 0, no_upcoming: 0, waiting_for_songs: 0, playlist_missing: 0, connection_broken: 0, sync_error: 0 },
    });
    const c = computeStats(summaryOf([clean]), [clean], NOW);
    expect(c.installs[0]!.topProblem).toBe('—');
    expect(c.unmatchedShare).toBeNull();
  });
});

describe('computeStats with a long history', () => {
  it('counts an install first seen long ago and last seen recently as new in its first week only', () => {
    const old = stored(A, 100 * DAY);
    const recent = stored(A, DAY);
    // The summary covers everything; only the last 30 days of bodies are passed.
    const s = computeStats(summaryOf([old, recent]), [recent], NOW);
    expect(s.ever).toBe(1);
    expect(s.active7).toBe(1);
    expect(s.newPerWeek.reduce((n, w) => n + w.count, 0)).toBe(0);
  });
});

describe('renderPage', () => {
  it('escapes values', () => {
    const one = [stored(A, DAY)];
    const s = computeStats(summaryOf(one), one, NOW);
    s.versions['<script>alert(1)</script>'] = 1;
    s.installs[0]!.topProblem = '<img src=x onerror=1>';
    const html = renderPage(s);
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;');
  });
});
