import { beforeEach, describe, expect, it } from 'vitest';
import { makeTestDb } from '../../helpers/db.js';
import { createSettings, type Settings } from '../../../src/server/settings/settings.js';
import { songMatches } from '../../../src/server/db/schema.js';
import type { Db } from '../../../src/server/db/client.js';
import { idsInUse, loadTrackCache, openTrackStore, saveTrackCache, trackIdsInUse } from '../../../src/server/matching/trackStore.js';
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

  it('saving merges with what is stored: the newer check of each id wins, so no write is lost', () => {
    const sync = openTrackStore(db, settings, () => NOW); // loaded before the click
    sync.cache.set('a', { track: track('a'), checkedAt: NOW.getTime() - 1000 });
    sync.cache.set('mine', { track: track('mine'), checkedAt: NOW.getTime() });
    const click = openTrackStore(db, settings, () => NOW);
    click.cache.set('a', { track: track('a', { explicit: true }), checkedAt: NOW.getTime() });
    click.cache.set('theirs', { track: track('theirs'), checkedAt: NOW.getTime() });
    click.save();
    sync.save(); // older explicit:false for 'a' must not replace the fresh explicit one
    const stored = loadTrackCache(settings);
    expect(stored.get('a')?.track?.explicit).toBe(true);
    expect(stored.has('mine')).toBe(true);
    expect(stored.has('theirs')).toBe(true);
    expect(sync.cache.get('a')?.track?.explicit).toBe(true); // the live map takes the merged result too
  });

  it('on a tie the entry that is not clean wins; usedAt keeps the larger value', () => {
    const one = openTrackStore(db, settings, () => NOW);
    one.cache.set('a', { track: track('a', { explicit: true }), checkedAt: NOW.getTime(), usedAt: NOW.getTime() - 5000 });
    one.save();
    const two = openTrackStore(db, settings, () => NOW);
    two.cache.set('a', { track: track('a'), checkedAt: NOW.getTime(), usedAt: NOW.getTime() });
    // two loaded before one saved? simulate by saving a stale map
    two.save();
    const a = loadTrackCache(settings).get('a')!;
    expect(a.track?.explicit).toBe(true);
    expect(a.usedAt).toBe(NOW.getTime());
  });

  it('prune keeps entries served to a sync in the last 14 days; trackIdsInUse is unchanged', () => {
    const cache = loadTrackCache(settings);
    const old = NOW.getTime() - 40 * DAY;
    cache.set('served', { track: track('served'), checkedAt: old, usedAt: NOW.getTime() - 13 * DAY });
    cache.set('longago', { track: track('longago'), checkedAt: old, usedAt: NOW.getTime() - 15 * DAY });
    saveTrackCache(db, cache, NOW);
    expect([...loadTrackCache(settings).keys()]).toEqual(['served']);
  });

  it('idsInUse adds ids served to a sync in the last 14 days to the matched ones', () => {
    match('s1', 'matched');
    const cache = loadTrackCache(settings);
    cache.set('served', { track: track('served'), checkedAt: 0, usedAt: NOW.getTime() - DAY });
    cache.set('stale', { track: track('stale'), checkedAt: 0, usedAt: NOW.getTime() - 20 * DAY });
    cache.set('candidate', { track: track('candidate'), checkedAt: 0 });
    expect(idsInUse(db, cache, NOW.getTime()).sort()).toEqual(['matched', 'served']);
  });
});
