import type { InstallSummary, StoredReport } from './store.js';
import { ATTENTION_KEYS, ERROR_KINDS, REVIEW_KEYS } from './validate.js';

export const DAY = 86_400_000;
const WEEK = 7 * DAY;

export interface InstallRow {
  shortId: string; version: string; ageDays: number; playlists: number; lastSeen: number; topProblem: string;
}

export interface Stats {
  now: number;
  active7: number;
  active30: number;
  ever: number;
  /** Oldest week first; weekStart is the Monday (UTC) of the ISO week. */
  newPerWeek: { weekStart: string; count: number }[];
  versions: Record<string, number>;
  channels: Record<string, number>;
  totals: { setlist: number; songbook: number; plan: number; disabled: number; users: number; companionKeys: number; installsWithCompanion: number };
  errors: Record<string, number>;
  attention: Record<string, number>;
  review: Record<string, number>;
  unmatchedShare: number | null;
  installs: InstallRow[];
}

/** Monday 00:00 UTC of the week containing ms. */
export function weekStartOf(ms: number): number {
  const d = new Date(ms);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
}

const bump = (o: Record<string, number>, k: string, n: number) => { o[k] = (o[k] ?? 0) + n; };

function topOf(counts: Record<string, number | undefined>, skip: string[] = []): string | null {
  let best: string | null = null;
  let max = 0;
  for (const [k, v] of Object.entries(counts)) {
    if (skip.includes(k) || !v || v <= max) continue;
    best = k; max = v;
  }
  return best;
}

/**
 * `summary` covers every stored install (so "ever" means within the retention window); `reports` need only
 * cover the last 30 days, which is all the latest-report and 7-day figures use.
 */
export function computeStats(summary: InstallSummary[], reports: StoredReport[], now: number): Stats {
  const byInstall = new Map<string, StoredReport[]>();
  for (const r of reports) {
    const list = byInstall.get(r.installId);
    if (list) list.push(r); else byInstall.set(r.installId, [r]);
  }

  const s: Stats = {
    now, active7: 0, active30: 0, ever: summary.length, newPerWeek: [], versions: {}, channels: {},
    totals: { setlist: 0, songbook: 0, plan: 0, disabled: 0, users: 0, companionKeys: 0, installsWithCompanion: 0 },
    errors: {}, attention: {}, review: {}, unmatchedShare: null, installs: [],
  };
  for (const k of ERROR_KINDS) s.errors[k] = 0;
  for (const k of ATTENTION_KEYS) s.attention[k] = 0;
  for (const k of REVIEW_KEYS) s.review[k] = 0;

  const thisWeek = weekStartOf(now);
  const newCounts = new Map<number, number>();
  let matched = 0;
  let unmatched = 0;

  for (const x of summary) {
    const w = weekStartOf(x.firstSeen);
    newCounts.set(w, (newCounts.get(w) ?? 0) + 1);
  }

  for (const [installId, list] of byInstall) {
    list.sort((a, b) => a.receivedAt - b.receivedAt);
    const latest = list[list.length - 1]!;
    if (now - latest.receivedAt > 30 * DAY) continue;
    s.active30++;
    if (now - latest.receivedAt > 7 * DAY) continue;
    s.active7++;

    const b = latest.body;
    bump(s.versions, latest.appVersion, 1);
    bump(s.channels, b.updateChannel, 1);
    s.totals.setlist += b.playlists.setlist;
    s.totals.songbook += b.playlists.songbook;
    s.totals.plan += b.playlists.plan;
    s.totals.disabled += b.playlists.disabled;
    s.totals.users += b.users;
    s.totals.companionKeys += b.companionKeys;
    if (b.companionKeys > 0) s.totals.installsWithCompanion++;
    for (const k of ATTENTION_KEYS) bump(s.attention, k, b.attention[k]);
    for (const k of REVIEW_KEYS) bump(s.review, k, b.reviewQueue[k]);

    // Errors and song counts are per-period (24 h) figures, so sum every report from the last 7 days.
    const errs: Record<string, number> = {};
    for (const r of list) {
      if (now - r.receivedAt > 7 * DAY) continue;
      for (const [k, v] of Object.entries(r.body.errors)) { bump(s.errors, k, v ?? 0); bump(errs, k, v ?? 0); }
      const so = r.body.songs;
      matched += so.auto + so.pcoLink + so.manual;
      unmatched += so.unmatched;
    }

    const problem = topOf(errs) ?? topOf(b.attention, ['ok', 'frozen']) ?? '—';
    s.installs.push({
      shortId: installId.slice(0, 8), version: latest.appVersion, ageDays: b.installAgeDays,
      playlists: b.playlists.setlist + b.playlists.songbook + b.playlists.plan,
      lastSeen: latest.receivedAt, topProblem: problem,
    });
  }

  for (let i = 11; i >= 0; i--) {
    const start = thisWeek - i * WEEK;
    s.newPerWeek.push({ weekStart: new Date(start).toISOString().slice(0, 10), count: newCounts.get(start) ?? 0 });
  }
  const total = matched + unmatched;
  s.unmatchedShare = total === 0 ? null : unmatched / total;
  s.installs.sort((a, b) => b.lastSeen - a.lastSeen);
  return s;
}
