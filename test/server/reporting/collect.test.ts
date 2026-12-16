import { describe, expect, it } from 'vitest';
import { collectReport, periodStart } from '../../../src/server/reporting/collect.js';
import { apiKeys, mappings, songMatches, syncRunItems, syncRuns, users } from '../../../src/server/db/schema.js';
import { createSettings } from '../../../src/server/settings/settings.js';
import { makeTestDb } from '../../helpers/db.js';

const DAY = 86_400_000;
const now = new Date('2026-12-16T12:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms);
const opts = { installId: 'iid', appVersion: '1.2.3', runtime: 'node' as const, arch: 'arm64', now };

let n = 0;
const id = () => `id${++n}`;
type Mapping = typeof mappings.$inferInsert;
const mapping = (over: Partial<Mapping> = {}): Mapping => ({
  id: id(), type: 'setlist', name: 'Playlist', spotifyPlaylistId: id(), ...over,
});

function setup() {
  const { db } = makeTestDb();
  return { db, settings: createSettings(db) };
}

describe('collectReport', () => {
  it('counts users, install age and active companion keys', () => {
    const { db, settings } = setup();
    db.insert(users).values([
      { id: 'u1', email: 'a@x.test', passwordHash: 'h', role: 'owner', createdAt: ago(12.5 * DAY) },
      { id: 'u2', email: 'b@x.test', passwordHash: 'h', role: 'admin', createdAt: ago(DAY) },
    ]).run();
    db.insert(apiKeys).values([
      { id: 'k1', name: 'one', keyHash: 'h1', prefix: 'p' },
      { id: 'k2', name: 'two', keyHash: 'h2', prefix: 'p', revokedAt: ago(DAY) },
    ]).run();
    const r = collectReport(db, settings, opts);
    expect(r).toMatchObject({ schema: 1, installId: 'iid', appVersion: '1.2.3', runtime: 'node', arch: 'arm64', installAgeDays: 12, users: 2, companionKeys: 1 });
  });

  it('counts playlists by type, including disabled ones', () => {
    const { db, settings } = setup();
    db.insert(mappings).values([
      mapping(), mapping({ enabled: false }), mapping({ type: 'songbook' }), mapping({ type: 'plan' }),
    ]).run();
    expect(collectReport(db, settings, opts).playlists).toEqual({ setlist: 2, songbook: 1, plan: 1, disabled: 1 });
  });

  it('counts attention states and reasons', () => {
    const { db, settings } = setup();
    db.insert(mappings).values([
      mapping(),
      mapping({ state: 'needs_attention', attentionReason: 'waiting_for_songs' }),
      mapping({ state: 'needs_attention', attentionReason: 'sync_error' }),
      mapping({ state: 'frozen' }),
    ]).run();
    expect(collectReport(db, settings, opts).attention).toEqual({
      ok: 1, frozen: 1, choose_plan: 0, no_upcoming: 0, waiting_for_songs: 1, playlist_missing: 0, connection_broken: 0, sync_error: 1,
    });
  });

  it('counts the review queue by reason', () => {
    const { db, settings } = setup();
    const m = (reviewReason: 'no_match' | 'close_call', needsReview = true) =>
      ({ id: id(), pcoSongId: id(), source: 'auto', needsReview, reviewReason }) as const;
    db.insert(songMatches).values([m('no_match'), m('no_match'), m('close_call'), m('close_call', false)]).run();
    expect(collectReport(db, settings, opts).reviewQueue).toEqual({
      low_confidence: 0, close_call: 1, no_match: 2, explicit: 0, pco_link_changed: 0, other_arrangement: 0,
    });
  });

  it('counts only finished syncs inside the period, with items and error kinds', () => {
    const { db, settings } = setup();
    const map = mapping();
    db.insert(mappings).values(map).run();
    db.insert(syncRuns).values([
      { id: 'in', trigger: 'manual', status: 'partial', startedAt: ago(3 * DAY), finishedAt: ago(3 * DAY) },
      { id: 'old', trigger: 'api', status: 'error', startedAt: ago(10 * DAY), finishedAt: ago(10 * DAY) },
      { id: 'run', trigger: 'schedule', status: 'running', startedAt: ago(1000) },
    ]).run();
    const item = (runId: string, result: 'updated' | 'unchanged' | 'error', errorKind?: string) =>
      ({ id: id(), runId, mappingId: map.id, result, errorKind }) as const;
    db.insert(syncRunItems).values([
      item('in', 'updated'), item('in', 'unchanged'), item('in', 'error', 'spotify_rate_limit'),
      item('old', 'error', 'network'), item('run', 'updated'),
    ]).run();
    const r = collectReport(db, settings, opts);
    expect(r.syncs).toEqual({ runs: 1, ok: 0, partial: 1, error: 0, manual: 1, api: 0, playlistsUpdated: 1, playlistsUnchanged: 1, playlistsFailed: 1 });
    expect(r.errors).toEqual({ spotify_rate_limit: 1 });
  });

  it('counts a failed item with no error kind as other', () => {
    const { db, settings } = setup();
    db.insert(syncRuns).values({ id: 'r', trigger: 'schedule', status: 'error', startedAt: ago(DAY), finishedAt: ago(DAY) }).run();
    db.insert(syncRunItems).values({ id: id(), runId: 'r', result: 'error' }).run();
    expect(collectReport(db, settings, opts).errors).toEqual({ other: 1 });
  });

  it('counts songs matched in the period by source, and unmatched', () => {
    const { db, settings } = setup();
    const s = (source: 'auto' | 'pco_link' | 'manual', spotifyTrackId: string | null, updatedAt = ago(DAY)) =>
      ({ id: id(), pcoSongId: id(), source, spotifyTrackId, updatedAt }) as const;
    db.insert(songMatches).values([
      s('auto', 't1'), s('pco_link', 't2'), s('manual', 't3'), s('auto', null), s('auto', 't4', ago(20 * DAY)),
    ]).run();
    expect(collectReport(db, settings, opts).songs).toEqual({ auto: 1, pcoLink: 1, manual: 1, unmatched: 1 });
  });

  it('reports settings as counts and flags only', () => {
    const { db, settings } = setup();
    settings.set('skipWords', ['rehearsal', 'camp'], { kind: 'system' });
    settings.set('syncIntervalMinutes', 30, { kind: 'system' });
    settings.set('updateChannel', 'beta', { kind: 'system' });
    const r = collectReport(db, settings, opts);
    expect(r.settings).toEqual({ syncIntervalMinutes: 30, skipWords: 2, customThemes: 0, themeIsDefault: true });
    expect(r.updateChannel).toBe('beta');
  });

  it('never includes names or error text', () => {
    const { db, settings } = setup();
    const map = mapping({ name: 'Secret Church Setlist' });
    db.insert(mappings).values(map).run();
    db.insert(syncRuns).values({ id: 'r', trigger: 'schedule', status: 'error', startedAt: ago(DAY), finishedAt: ago(DAY) }).run();
    db.insert(syncRunItems).values({ id: id(), runId: 'r', mappingId: map.id, result: 'error', error: 'boom Secret Plan', errorKind: 'other' }).run();
    const json = JSON.stringify(collectReport(db, settings, opts));
    expect(json).not.toContain('Secret');
    expect(json).not.toContain('boom');
  });
});

describe('periodStart', () => {
  it('is 7 days ago when never sent', () => {
    expect(periodStart(null, now)).toEqual(ago(7 * DAY));
  });
  it('is the last send when recent', () => {
    expect(periodStart(ago(2 * 3_600_000).getTime(), now)).toEqual(ago(2 * 3_600_000));
  });
  it('is capped at 7 days ago', () => {
    expect(periodStart(ago(30 * DAY).getTime(), now)).toEqual(ago(7 * DAY));
  });
});
