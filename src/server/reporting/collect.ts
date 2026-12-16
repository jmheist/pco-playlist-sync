import { and, count, eq, gte, isNotNull, isNull, lte } from 'drizzle-orm';
import { ATTENTION_KEYS, ERROR_KINDS, REVIEW_KEYS, type ErrorKind, type ReportV1 } from '../../shared/report.js';
import type { Db } from '../db/client.js';
import { apiKeys, mappings, songMatches, syncRunItems, syncRuns, users } from '../db/schema.js';
import type { Settings } from '../settings/settings.js';

const DAY_MS = 86_400_000;
const MAX_PERIOD_MS = 7 * DAY_MS;

/** Start of the counting period: the last successful send, but never more than 7 days back. */
export function periodStart(lastSentAt: number | null, now: Date): Date {
  const floor = now.getTime() - MAX_PERIOD_MS;
  return new Date(lastSentAt === null ? floor : Math.max(lastSentAt, floor));
}

const zeroed = <K extends string>(keys: readonly K[]): Record<K, number> =>
  Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;

export function collectReport(
  db: Db,
  settings: Settings,
  o: { installId: string; appVersion: string; runtime: 'docker' | 'node'; arch: string; now: Date; lastSentAt?: number | null },
): ReportV1 {
  const since = periodStart(o.lastSentAt ?? null, o.now);
  const inPeriod = and(isNotNull(syncRuns.finishedAt), gte(syncRuns.finishedAt, since), lte(syncRuns.finishedAt, o.now));

  const first = db.select({ at: users.createdAt }).from(users).orderBy(users.createdAt).limit(1).get();
  const installAgeDays = first ? Math.max(0, Math.floor((o.now.getTime() - first.at.getTime()) / DAY_MS)) : 0;
  const userCount = db.select({ n: count() }).from(users).get()!.n;
  const companionKeys = db.select({ n: count() }).from(apiKeys).where(isNull(apiKeys.revokedAt)).get()!.n;

  const playlists = { setlist: 0, songbook: 0, plan: 0, disabled: 0 };
  const attention = zeroed(ATTENTION_KEYS);
  for (const m of db.select({ type: mappings.type, enabled: mappings.enabled, state: mappings.state, reason: mappings.attentionReason }).from(mappings).all()) {
    playlists[m.type]++;
    if (!m.enabled) playlists.disabled++;
    if (m.state === 'ok') attention.ok++;
    else if (m.state === 'frozen') attention.frozen++;
    else if (m.reason) attention[m.reason]++;
  }

  const reviewQueue = zeroed(REVIEW_KEYS);
  for (const r of db.select({ reason: songMatches.reviewReason }).from(songMatches).where(eq(songMatches.needsReview, true)).all()) {
    if (r.reason) reviewQueue[r.reason]++;
  }

  const syncs = { runs: 0, ok: 0, partial: 0, error: 0, manual: 0, api: 0, playlistsUpdated: 0, playlistsUnchanged: 0, playlistsFailed: 0 };
  for (const r of db.select({ status: syncRuns.status, trigger: syncRuns.trigger }).from(syncRuns).where(inPeriod).all()) {
    syncs.runs++;
    if (r.status !== 'running') syncs[r.status]++;
    if (r.trigger === 'manual' || r.trigger === 'api') syncs[r.trigger]++;
  }

  const errors: Partial<Record<ErrorKind, number>> = {};
  const items = db
    .select({ result: syncRunItems.result, kind: syncRunItems.errorKind })
    .from(syncRunItems)
    .innerJoin(syncRuns, eq(syncRunItems.runId, syncRuns.id))
    .where(inPeriod)
    .all();
  for (const it of items) {
    if (it.result === 'updated') syncs.playlistsUpdated++;
    else if (it.result === 'unchanged') syncs.playlistsUnchanged++;
    else if (it.result === 'error') {
      syncs.playlistsFailed++;
      const kind = (ERROR_KINDS as readonly string[]).includes(it.kind ?? '') ? (it.kind as ErrorKind) : 'other';
      errors[kind] = (errors[kind] ?? 0) + 1;
    }
  }

  const songs = { auto: 0, pcoLink: 0, manual: 0, unmatched: 0 };
  for (const s of db
    .select({ source: songMatches.source, track: songMatches.spotifyTrackId })
    .from(songMatches)
    .where(and(gte(songMatches.updatedAt, since), lte(songMatches.updatedAt, o.now)))
    .all()) {
    if (s.track === null) songs.unmatched++;
    else if (s.source === 'auto') songs.auto++;
    else if (s.source === 'pco_link') songs.pcoLink++;
    else songs.manual++;
  }

  return {
    schema: 1,
    installId: o.installId,
    appVersion: o.appVersion,
    updateChannel: settings.get('updateChannel'),
    runtime: o.runtime,
    arch: o.arch,
    installAgeDays,
    users: userCount,
    companionKeys,
    playlists,
    attention,
    reviewQueue,
    syncs,
    songs,
    errors,
    settings: {
      syncIntervalMinutes: settings.get('syncIntervalMinutes'),
      skipWords: settings.get('skipWords').length,
      customThemes: settings.get('customThemes').length,
      themeIsDefault: settings.get('themeId') === 'default',
    },
  };
}
