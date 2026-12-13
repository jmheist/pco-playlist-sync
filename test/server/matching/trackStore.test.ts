import { beforeEach, describe, expect, it } from 'vitest';
import { makeTestDb } from '../../helpers/db.js';
import { createSettings, type Settings } from '../../../src/server/settings/settings.js';
import { songMatches } from '../../../src/server/db/schema.js';
import type { Db } from '../../../src/server/db/client.js';
import { loadTrackCache, openTrackStore, saveTrackCache, trackIdsInUse } from '../../../src/server/matching/trackStore.js';
import type { SpotifyTrack } from '../../../src/shared/types.js';

const DAY = 86_400_000;
const NOW = new Date('2026-12-13T12:00:00Z');
const track = (id: string, over: Partial<SpotifyTrack> = {}): SpotifyTrack => ({
  id, uri: `spotify:track:${id}`, name: id, artists: ['A'], album: 'B', albumArtUrl: null, durationMs: 1, explicit: false, ...over,
});

let db: Db;
let settings: Settings;
beforeEach(() => {
  db = makeTestDb().db;
  settings = createSettings(db);
});

const match = (songId: string, trackId: string | null, snapshot?: object) =>
  db
    .insert(songMatches)
    .values({
      id: crypto.randomUUID(), pcoSongId: songId, pcoArrangementId: '', source: 'auto', spotifyTrackId: trackId,
      ...(snapshot ? { songSnapshotJson: JSON.stringify(snapshot) } : {}), updatedAt: NOW,
    })
    .run();

describe('track store', () => {
  it('starts empty and keeps what was saved across a reload (including a 404 as null)', () => {
    expect(loadTrackCache(settings).size).toBe(0);
    const cache = loadTrackCache(settings);
    cache.set('a', { track: track('a'), checkedAt: NOW.getTime() });
    cache.set('gone', { track: null, checkedAt: NOW.getTime() });
    saveTrackCache(db, cache, NOW);
    const again = loadTrackCache(createSettings(db));
    expect(again.get('a')).toEqual({ track: track('a'), checkedAt: NOW.getTime() });
    expect(again.get('gone')).toEqual({ track: null, checkedAt: NOW.getTime() });
  });

  it('saving writes no audit row and leaves the settings default alone when unchanged', () => {
    const { cache, save } = openTrackStore(db, settings, () => NOW);
    save();
    cache.set('a', { track: track('a'), checkedAt: NOW.getTime() });
    save();
    expect(loadTrackCache(settings).has('a')).toBe(true);
    expect(db.$client.prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'settings.changed'").get()).toEqual({ n: 0 });
  });

  it('an unreadable stored value loads as empty', () => {
    db.$client.prepare("INSERT INTO settings (key, value_json) VALUES ('trackCache', ?)").run('{"a":{"track":5}}');
    const quiet = createSettings(db, { warn: () => {} });
    expect(loadTrackCache(quiet).size).toBe(0);
  });

  it('prune keeps referenced entries and anything checked in the last 30 days, drops the rest', () => {
    match('s1', 'used');
    match('s2', null, { songId: 's2', links: [{ url: 'https://open.spotify.com/track/linked?si=1', kind: 'spotify', source: 'song' }] });
    const cache = loadTrackCache(settings);
    const old = NOW.getTime() - 40 * DAY;
    cache.set('used', { track: track('used'), checkedAt: old });
    cache.set('linked', { track: track('linked'), checkedAt: old });
    cache.set('recent', { track: track('recent'), checkedAt: NOW.getTime() - 29 * DAY });
    cache.set('stale', { track: track('stale'), checkedAt: old });
    saveTrackCache(db, cache, NOW);
    expect([...loadTrackCache(settings).keys()].sort()).toEqual(['linked', 'recent', 'used']);
    expect(cache.has('stale')).toBe(false); // the live map is pruned too
  });

  it('caps at 3000 entries, dropping the oldest checkedAt', () => {
    const cache = loadTrackCache(settings);
    for (let i = 0; i < 3005; i++) cache.set(`t${i}`, { track: track(`t${i}`), checkedAt: NOW.getTime() - (3005 - i) * 1000 });
    saveTrackCache(db, cache, NOW);
    const kept = loadTrackCache(settings);
    expect(kept.size).toBe(3000);
    expect(kept.has('t0')).toBe(false);
    expect(kept.has('t4')).toBe(false);
    expect(kept.has('t5')).toBe(true);
    expect(kept.has('t3004')).toBe(true);
  });

  it('trackIdsInUse lists distinct track ids on match rows', () => {
    match('s1', 'x');
    match('s2', 'x');
    match('s3', 'y');
    match('s4', null);
    expect(trackIdsInUse(db).sort()).toEqual(['x', 'y']);
  });
});
