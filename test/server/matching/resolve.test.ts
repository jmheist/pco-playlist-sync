import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeTestDb } from '../../helpers/db.js';
import { createSettings } from '../../../src/server/settings/settings.js';
import {
  chooseMatch,
  ExplicitTrackError,
  listNeedsReview,
  parseSpotifyTrackId,
  resolveSong,
  type ResolveCtx,
} from '../../../src/server/matching/resolve.js';
import { clearHintTitleCache, fetchHintTitles } from '../../../src/server/matching/videoTitles.js';
import { auditLog, songMatches } from '../../../src/server/db/schema.js';
import { SpotifyUnavailableError } from '../../../src/server/spotify/auth.js';
import type { SpotifyClient } from '../../../src/server/spotify/client.js';
import type { PlanSong, SongLink, SpotifyTrack } from '../../../src/shared/types.js';

const track = (id: string, over: Partial<SpotifyTrack> = {}): SpotifyTrack => ({
  id, uri: `spotify:track:${id}`, name: 'Goodness of God', artists: ['Jenn Johnson'], album: 'A',
  albumArtUrl: null, durationMs: 1, explicit: false, ...over,
});
const song = (over: Partial<PlanSong> = {}): PlanSong => ({
  itemId: 'i1', sequence: 1, songId: 's1', arrangementId: 'a1', title: 'Goodness of God',
  author: 'Jenn Johnson', ccli: null, arrangementName: null, key: null, bpm: null, links: [], ...over,
});
const spLink = (id: string, source: SongLink['source'] = 'song'): SongLink => ({
  url: `https://open.spotify.com/track/${id}?si=abc`, kind: 'spotify', source,
});

let catalog: Map<string, SpotifyTrack>;
let searchResults: SpotifyTrack[];
let spotify: SpotifyClient;
let search: ReturnType<typeof vi.fn>;
let getTracks: ReturnType<typeof vi.fn>;
let ctx: ResolveCtx;

beforeEach(() => {
  clearHintTitleCache();
  catalog = new Map();
  searchResults = [];
  search = vi.fn(async () => searchResults);
  getTracks = vi.fn(async (ids: string[]) => ids.map((i) => catalog.get(i)).filter((t): t is SpotifyTrack => !!t));
  spotify = { search, getTracks } as unknown as SpotifyClient;
  const { db } = makeTestDb();
  ctx = { db, spotify, settings: createSettings(db), trackCache: new Map() };
});

const addCat = (...ts: SpotifyTrack[]) => ts.forEach((t) => catalog.set(t.id, t));
const choose = (arr: string | null, id: string, link: string | null = null) =>
  chooseMatch(ctx, { kind: 'system' }, 's1', arr, id, link);
const rows = () => ctx.db.select().from(songMatches).all();

describe('parseSpotifyTrackId', () => {
  it('parses urls and uris, ignores other links', () => {
    expect(parseSpotifyTrackId('https://open.spotify.com/track/abc123?si=x')).toBe('abc123');
    expect(parseSpotifyTrackId('https://open.spotify.com/intl-de/track/abc123')).toBe('abc123');
    expect(parseSpotifyTrackId('spotify:track:abc123')).toBe('abc123');
    expect(parseSpotifyTrackId('https://open.spotify.com/album/abc123')).toBeNull();
    expect(parseSpotifyTrackId('https://open.spotify.com/playlist/abc123')).toBeNull();
  });
});

describe('resolveSong', () => {
  it('manual beats a PCO link (link unchanged since choice)', async () => {
    addCat(track('man'), track('lnk'));
    await choose('a1', 'man', 'lnk');
    const r = await resolveSong(ctx, song({ links: [spLink('lnk')] }));
    expect(r).toMatchObject({ source: 'manual', needsReview: null });
    expect(r.track?.id).toBe('man');
  });

  it('a changed PCO link overrides manual and flags pco_link_changed', async () => {
    addCat(track('man'), track('old'), track('new'));
    await choose('a1', 'man', 'old');
    const r = await resolveSong(ctx, song({ links: [spLink('new')] }));
    expect(r).toMatchObject({ source: 'pco_link', needsReview: 'pco_link_changed' });
    expect(r.track?.id).toBe('new');
    const [item] = listNeedsReview(ctx.db);
    expect(item).toMatchObject({ reason: 'pco_link_changed', songId: 's1', arrangementId: 'a1', usedBy: [] });
    expect(item!.candidates.map((t) => t.id)).toEqual(['new', 'man']);
    // choosing again clears the flag
    await choose('a1', 'new', 'new');
    expect(listNeedsReview(ctx.db)).toEqual([]);
  });

  it('a manual choice made with no link is overridden when a link appears', async () => {
    addCat(track('man'), track('new'));
    await choose('a1', 'man', null);
    const r = await resolveSong(ctx, song({ links: [spLink('new')] }));
    expect(r.needsReview).toBe('pco_link_changed');
  });

  it('uses the link track (arrangement link before song link) with no review', async () => {
    addCat(track('arr'), track('sng'));
    const r = await resolveSong(ctx, song({ links: [spLink('sng', 'song'), spLink('arr', 'arrangement')] }));
    expect(r).toMatchObject({ source: 'pco_link', needsReview: null });
    expect(r.track?.id).toBe('arr');
    expect(search).not.toHaveBeenCalled();
  });

  it('skips an explicit PCO link, flags explicit and falls through to search', async () => {
    addCat(track('lnk', { explicit: true }));
    searchResults = [track('good')];
    const r = await resolveSong(ctx, song({ links: [spLink('lnk')] }));
    expect(r.track?.id).toBe('good');
    expect(r.needsReview).toBe('explicit');
    expect(listNeedsReview(ctx.db)[0]?.reason).toBe('explicit');
  });

  it('reuses a stored auto match without searching and does not refetch cached tracks', async () => {
    searchResults = [track('good')];
    await resolveSong(ctx, song());
    expect(search).toHaveBeenCalledTimes(1);
    addCat(track('good'));
    const r = await resolveSong(ctx, song());
    expect(r).toMatchObject({ source: 'auto', needsReview: null });
    expect(r.track?.id).toBe('good');
    expect(search).toHaveBeenCalledTimes(1);
    expect(getTracks).not.toHaveBeenCalled(); // search filled the per-run cache
  });

  describe('a choice made for another arrangement of the song', () => {
    const arrB = (over: Partial<PlanSong> = {}) => song({ arrangementId: 'b1', arrangementName: 'Acoustic', ...over });
    const chooseOn = async (arr: string, id: string, name: string | null) => {
      await choose(arr, id);
      const row = rows().find((r) => r.pcoArrangementId === arr)!;
      ctx.db.update(songMatches).set({ songSnapshotJson: JSON.stringify(song({ arrangementId: arr, arrangementName: name })) }).where(eq(songMatches.id, row.id)).run();
    };

    it('suggests it first, flags other_arrangement and uses it meanwhile', async () => {
      addCat(track('mineA', { name: 'Goodness of God (Live)' }));
      searchResults = [track('found')];
      await chooseOn('a1', 'mineA', 'Kings Kaleidoscope');
      const r = await resolveSong(ctx, arrB());
      expect(r).toMatchObject({ source: 'auto', needsReview: 'other_arrangement' });
      expect(r.track?.id).toBe('mineA');
      const item = listNeedsReview(ctx.db).find((i) => i.arrangementId === 'b1')!;
      expect(item.reason).toBe('other_arrangement');
      expect(item.candidates[0]!.id).toBe('mineA');
      expect(item.candidates.map((t) => t.id)).toContain('found');
      expect(item.current?.id).toBe('mineA');
      expect(item.otherArrangementName).toBe('Kings Kaleidoscope');
      // A is untouched
      expect(rows().find((x) => x.pcoArrangementId === 'a1')).toMatchObject({ source: 'manual', spotifyTrackId: 'mineA' });
    });

    it('still suggests when the arrangement already has a confident auto row', async () => {
      addCat(track('mineA'));
      searchResults = [track('found')];
      await resolveSong(ctx, arrB());
      expect(rows().find((x) => x.pcoArrangementId === 'b1')).toMatchObject({ source: 'auto', needsReview: false });
      await chooseOn('a1', 'mineA', null);
      const r = await resolveSong(ctx, arrB());
      expect(r).toMatchObject({ needsReview: 'other_arrangement' });
      expect(r.track?.id).toBe('mineA');
      expect(listNeedsReview(ctx.db).find((i) => i.arrangementId === 'b1')?.otherArrangementName).toBeNull();
    });

    it('takes the most recently updated of several choices', async () => {
      addCat(track('old'), track('new'));
      searchResults = [track('found')];
      await chooseOn('a1', 'old', 'One');
      await chooseOn('a2', 'new', 'Two');
      ctx.db.update(songMatches).set({ updatedAt: new Date(1000) }).where(eq(songMatches.pcoArrangementId, 'a1')).run();
      const r = await resolveSong(ctx, arrB());
      expect(r.track?.id).toBe('new');
      expect(listNeedsReview(ctx.db).find((i) => i.arrangementId === 'b1')?.otherArrangementName).toBe('Two');
    });

    it('ignores an explicit suggested track', async () => {
      addCat(track('mineA'));
      await chooseOn('a1', 'mineA', 'X');
      addCat(track('mineA', { explicit: true }));
      ctx.trackCache.clear();
      searchResults = [track('found')];
      const r = await resolveSong(ctx, arrB());
      expect(r.track?.id).toBe('found');
      expect(r.needsReview).not.toBe('other_arrangement');
    });

    it('ignores a suggested track that is no longer on Spotify', async () => {
      addCat(track('mineA'));
      await chooseOn('a1', 'mineA', 'X');
      catalog.delete('mineA');
      ctx.trackCache.clear();
      searchResults = [track('found')];
      const r = await resolveSong(ctx, arrB());
      expect(r.track?.id).toBe('found');
      expect(r.needsReview).not.toBe('other_arrangement');
    });

    it('a PCO link on this arrangement wins with no suggestion', async () => {
      addCat(track('mineA'), track('lnk'));
      await chooseOn('a1', 'mineA', 'X');
      const r = await resolveSong(ctx, arrB({ links: [spLink('lnk', 'arrangement')] }));
      expect(r).toMatchObject({ source: 'pco_link', needsReview: null });
      expect(r.track?.id).toBe('lnk');
    });

    it('a manual choice on this arrangement wins', async () => {
      addCat(track('mineA'), track('mineB'));
      await chooseOn('a1', 'mineA', 'X');
      await choose('b1', 'mineB');
      const r = await resolveSong(ctx, arrB());
      expect(r).toMatchObject({ source: 'manual', needsReview: null });
      expect(r.track?.id).toBe('mineB');
    });

    it('a song-level manual choice still wins', async () => {
      addCat(track('mineA'), track('songLevel'));
      await chooseOn('a1', 'mineA', 'X');
      await choose(null, 'songLevel');
      const r = await resolveSong(ctx, arrB());
      expect(r).toMatchObject({ source: 'manual', needsReview: null });
      expect(r.track?.id).toBe('songLevel');
    });

    it('confirming saves a manual choice for this arrangement and clears the review', async () => {
      addCat(track('mineA'));
      searchResults = [track('found')];
      await chooseOn('a1', 'mineA', 'X');
      await resolveSong(ctx, arrB());
      await choose('b1', 'mineA');
      expect(listNeedsReview(ctx.db).filter((i) => i.arrangementId === 'b1')).toEqual([]);
      expect((await resolveSong(ctx, arrB())).source).toBe('manual');
    });
  });

  describe('All Glory Be To Christ (arrangement name = artist)', () => {
    const agbtc = song({
      songId: '11144597', arrangementId: 'a9', title: 'All Glory Be To Christ', author: 'Dustin Kensrue',
      arrangementName: 'Kings Kaleidoscope', bpm: 94,
    });
    const kk = track('kk', { name: 'All Glory Be to Christ', artists: ['Kings Kaleidoscope'], album: 'Joy Has Dawned', durationMs: 246000 });

    it('is matched without review', async () => {
      searchResults = [kk];
      const r = await resolveSong(ctx, agbtc);
      expect(r).toMatchObject({ source: 'auto', needsReview: null });
      expect(r.track?.id).toBe('kk');
      expect(rows()[0]!.confidence).toBeGreaterThanOrEqual(0.95);
    });

    it('refuses an explicit Kings Kaleidoscope version', async () => {
      searchResults = [{ ...kk, explicit: true }];
      const r = await resolveSong(ctx, agbtc);
      expect(r.track).toBeNull();
      expect(r.needsReview).toBe('no_match');
    });

    it('an auto row already in review leaves review at the next sync', async () => {
      const { songMatches: sm } = await import('../../../src/server/db/schema.js');
      ctx.db.insert(sm).values({
        id: 'r1', pcoSongId: '11144597', pcoArrangementId: 'a9', source: 'auto', spotifyTrackId: 'kk',
        confidence: 0.7, needsReview: true, reviewReason: 'low_confidence', candidatesJson: JSON.stringify([kk]),
        songSnapshotJson: JSON.stringify(agbtc), updatedBy: 'system', updatedAt: new Date(),
      }).run();
      addCat(kk);
      searchResults = [kk];
      const r = await resolveSong(ctx, agbtc);
      expect(search).not.toHaveBeenCalled();
      expect(r).toMatchObject({ source: 'auto', needsReview: null });
      expect(rows()[0]).toMatchObject({ needsReview: false, reviewReason: null });
      expect(listNeedsReview(ctx.db)).toEqual([]);
    });

    it('never returns a re-scored stored candidate that is now explicit', async () => {
      const { songMatches: sm } = await import('../../../src/server/db/schema.js');
      ctx.db.insert(sm).values({
        id: 'r3', pcoSongId: '11144597', pcoArrangementId: 'a9', source: 'auto', spotifyTrackId: 'kk',
        confidence: 0.7, needsReview: true, reviewReason: 'low_confidence', candidatesJson: JSON.stringify([kk]),
        songSnapshotJson: JSON.stringify(agbtc), updatedBy: 'system', updatedAt: new Date(),
      }).run();
      addCat({ ...kk, explicit: true }); // stored copy says clean; Spotify now says explicit
      searchResults = [];
      const r = await resolveSong(ctx, agbtc);
      expect(r.track?.id).not.toBe('kk');
      expect(r.track).toBeNull();
      expect(ctx.trackCache.get('kk')?.track?.explicit).not.toBe(false);
    });

    const seedReview = async (snapshot: object, cands: SpotifyTrack[]) => {
      const { songMatches: sm } = await import('../../../src/server/db/schema.js');
      const bad = track('bad', { name: 'Other Song', artists: ['Nobody'] });
      addCat(bad, ...cands);
      ctx.db.insert(sm).values({
        id: 'r2', pcoSongId: '11144597', pcoArrangementId: 'a9', source: 'auto', spotifyTrackId: 'bad',
        confidence: 0.2, needsReview: true, reviewReason: 'low_confidence', candidatesJson: JSON.stringify([bad, ...cands]),
        songSnapshotJson: JSON.stringify(snapshot), updatedBy: 'system', updatedAt: new Date(),
      }).run();
    };

    it('a row from an older matcher that still fails is searched once, then reused', async () => {
      await seedReview(agbtc, []); // no matcherVersion
      searchResults = [track('meh', { name: 'Unrelated', artists: ['Nobody'] })];
      await resolveSong(ctx, agbtc);
      expect(search).toHaveBeenCalled();
      search.mockClear();
      const r = await resolveSong(ctx, agbtc);
      expect(search).not.toHaveBeenCalled();
      expect(r.needsReview).toBe('low_confidence');
    });

    it('a changed song is searched again; an unchanged one keeps its candidates untouched', async () => {
      const { MATCHER_VERSION } = await import('../../../src/server/matching/resolve.js');
      await seedReview({ ...agbtc, matcherVersion: MATCHER_VERSION }, []);
      const before = rows()[0]!.candidatesJson;
      await resolveSong(ctx, agbtc);
      expect(search).not.toHaveBeenCalled();
      expect(rows()[0]!.candidatesJson).toBe(before);
      await resolveSong(ctx, { ...agbtc, arrangementName: 'Other' });
      expect(search).toHaveBeenCalled();
    });

    it('never replaces a manual choice', async () => {
      addCat(track('man', { name: 'Something', artists: ['X'] }), kk);
      await chooseMatch(ctx, { kind: 'system' }, '11144597', 'a9', 'man');
      searchResults = [kk];
      const r = await resolveSong(ctx, agbtc);
      expect(r).toMatchObject({ source: 'manual', needsReview: null });
      expect(r.track?.id).toBe('man');
    });
  });

  it('a stored auto match that has become explicit is not returned', async () => {
    searchResults = [track('good')];
    await resolveSong(ctx, song());
    ctx.trackCache.clear();
    addCat(track('good', { explicit: true }));
    searchResults = [track('better')];
    const r = await resolveSong(ctx, song());
    expect(r.track?.id).toBe('better');
    expect(r.needsReview).toBe('explicit');
  });

  it('a stored manual match that is explicit is not returned', async () => {
    addCat(track('man'));
    await choose('a1', 'man');
    ctx.trackCache.clear();
    addCat(track('man', { explicit: true }));
    searchResults = [track('good')];
    const r = await resolveSong(ctx, song());
    expect(r.track?.id).toBe('good');
    expect(r.needsReview).toBe('explicit');
    expect(rows().find((x) => x.source === 'manual')?.spotifyTrackId).toBe('man'); // manual choice kept
    expect(listNeedsReview(ctx.db)).toEqual([expect.objectContaining({ songId: 's1', arrangementId: 'a1', reason: 'explicit' })]);
  });

  it('prefers an arrangement match over a song-level match', async () => {
    addCat(track('arrM'), track('songM'));
    await choose(null, 'songM');
    await choose('a1', 'arrM');
    expect((await resolveSong(ctx, song())).track?.id).toBe('arrM');
    expect((await resolveSong(ctx, song({ arrangementId: 'other' }))).track?.id).toBe('songM');
    expect((await resolveSong(ctx, song({ arrangementId: null }))).track?.id).toBe('songM');
  });

  it('stores auto matches with candidates, confidence and a song snapshot', async () => {
    searchResults = [track('good'), track('x', { name: 'Other Thing', artists: ['Nobody'] })];
    await resolveSong(ctx, song({ arrangementId: null }));
    const [row] = rows();
    expect(row).toMatchObject({ pcoArrangementId: '', source: 'auto', spotifyTrackId: 'good', needsReview: false, updatedBy: 'system' });
    expect(JSON.parse(row!.candidatesJson!)).toHaveLength(2);
    expect(JSON.parse(row!.songSnapshotJson!).title).toBe('Goodness of God');
  });

  it('flags low confidence and lists it for review with candidates and snapshot', async () => {
    searchResults = [track('meh', { name: 'Totally Different', artists: ['Nobody'] })];
    const r = await resolveSong(ctx, song());
    expect(r.needsReview).toBe('low_confidence');
    const [item] = listNeedsReview(ctx.db);
    expect(item).toMatchObject({ reason: 'low_confidence', current: { id: 'meh' } });
    expect(item!.song.title).toBe('Goodness of God');
  });

  it('no results gives track null / no_match, and explicit-only results are never returned', async () => {
    searchResults = [track('e', { explicit: true })];
    const r = await resolveSong(ctx, song());
    expect(r).toEqual({ track: null, source: 'auto', needsReview: 'no_match' });
    expect(rows()[0]!.spotifyTrackId).toBeNull();
  });

  it('a song with no match is not searched again on the next sync unless it changes', async () => {
    searchResults = [];
    expect((await resolveSong(ctx, song())).needsReview).toBe('no_match');
    search.mockClear();
    expect(await resolveSong(ctx, song())).toEqual({ track: null, source: 'auto', needsReview: 'no_match' });
    expect(search).not.toHaveBeenCalled();
    // A change in Planning Center (here the title) searches again.
    searchResults = [track('good')];
    const r = await resolveSong(ctx, song({ title: 'Goodness of God (Live)' }));
    expect(search).toHaveBeenCalled();
    expect(r.track?.id).toBe('good');
  });

  it('stops searching once a confident query is found, otherwise tries every query', async () => {
    searchResults = [track('good')];
    await resolveSong(ctx, song());
    expect(search).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledWith(expect.stringContaining('track:"Goodness of God"'), 10);
    search.mockClear();
    searchResults = [];
    await resolveSong(ctx, song({ songId: 's2' }));
    expect(search).toHaveBeenCalledTimes(2);
  });

  it('YouTube hint titles feed the queries', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ title: 'Goodness Of God (Live) Official' }))) as unknown as typeof fetch;
    ctx.fetch = fetchFn;
    searchResults = [];
    await resolveSong(ctx, song({ links: [{ url: 'https://youtu.be/xyz', kind: 'youtube', source: 'song' }] }));
    const queries = search.mock.calls.map((c) => c[0] as string);
    expect(queries).toContain('"Goodness Of God (Live) Official"');
  });

  it('Spotify outages propagate', async () => {
    search.mockRejectedValue(new SpotifyUnavailableError('down'));
    await expect(resolveSong(ctx, song())).rejects.toBeInstanceOf(SpotifyUnavailableError);
  });
});

describe('chooseMatch', () => {
  it('throws for explicit tracks and stores nothing', async () => {
    addCat(track('e', { explicit: true }));
    await expect(choose('a1', 'e')).rejects.toBeInstanceOf(ExplicitTrackError);
    expect(rows()).toEqual([]);
  });

  it('throws for unknown tracks', async () => {
    await expect(choose('a1', 'nope')).rejects.toThrow(/not found/);
  });

  it('stores a manual match with the link, clears review, audits', async () => {
    addCat(track('man'));
    searchResults = [track('meh', { name: 'Totally Different', artists: ['Nobody'] })];
    await resolveSong(ctx, song());
    expect(listNeedsReview(ctx.db)).toHaveLength(1);
    await chooseMatch(ctx, { kind: 'user', userId: 'u1' }, 's1', 'a1', 'https://open.spotify.com/track/man', 'lnk');
    expect(listNeedsReview(ctx.db)).toEqual([]);
    expect(rows()[0]).toMatchObject({ source: 'manual', spotifyTrackId: 'man', pcoLinkAtChoice: 'lnk', needsReview: false, reviewReason: null, updatedBy: 'u1' });
    expect(ctx.db.select().from(auditLog).where(eq(auditLog.action, 'match.chosen')).all()).toHaveLength(1);
  });
});

describe('the track cache', () => {
  const DAY = 86_400_000;
  const T0 = new Date('2026-12-13T12:00:00Z');
  const at = (t: SpotifyTrack | null, checkedAt: number) => ({ track: t, checkedAt });

  it('a sync uses a cached track whatever its age and never asks Spotify for it', async () => {
    ctx.trackCache.set('lnk', at(track('lnk'), T0.getTime() - 400 * DAY));
    const r = await resolveSong(ctx, song({ links: [spLink('lnk')] }));
    expect(r.track?.id).toBe('lnk');
    expect(getTracks).not.toHaveBeenCalled();
  });

  it('marks the tracks a sync serves with usedAt, but not search candidates', async () => {
    const withClock = { ...ctx, now: () => T0 };
    ctx.trackCache.set('lnk', at(track('lnk'), T0.getTime() - 3 * DAY));
    ctx.trackCache.set('cand', at(track('cand'), T0.getTime() - 3 * DAY));
    await resolveSong(withClock, song({ links: [spLink('lnk')] }));
    expect(ctx.trackCache.get('lnk')?.usedAt).toBe(T0.getTime());
    expect(ctx.trackCache.get('cand')?.usedAt).toBeUndefined();
  });

  it('asks Spotify for an id that is not cached and records it with the time checked', async () => {
    addCat(track('lnk'));
    const withClock = { ...ctx, now: () => T0 };
    await resolveSong(withClock, song({ links: [spLink('lnk')] }));
    expect(getTracks).toHaveBeenCalledTimes(1);
    expect(ctx.trackCache.get('lnk')).toEqual({ ...at(track('lnk'), T0.getTime()), usedAt: T0.getTime() });
  });

  it('records a 404 as null and does not ask again', async () => {
    searchResults = [track('good')];
    const withClock = { ...ctx, now: () => T0 };
    await resolveSong(withClock, song({ links: [spLink('gone')] }));
    expect(ctx.trackCache.get('gone')).toEqual({ ...at(null, T0.getTime()), usedAt: T0.getTime() });
    getTracks.mockClear();
    await resolveSong(withClock, song({ links: [spLink('gone')] }));
    expect(getTracks).not.toHaveBeenCalled();
  });

  it('records search results with the time checked', async () => {
    searchResults = [track('good')];
    await resolveSong({ ...ctx, now: () => T0 }, song());
    expect(ctx.trackCache.get('good')).toEqual(at(track('good'), T0.getTime()));
  });

  it('a cached entry that is explicit is never used, for a link, a manual or an auto match', async () => {
    searchResults = [track('good')];
    ctx.trackCache.set('lnk', at(track('lnk', { explicit: true }), T0.getTime()));
    const viaLink = await resolveSong(ctx, song({ links: [spLink('lnk')] }));
    expect(viaLink.track?.id).toBe('good');
    expect(viaLink.needsReview).toBe('explicit');

    ctx.trackCache.set('man', at(track('man', { explicit: true }), T0.getTime()));
    addCat(track('good'));
    await choose('a1', 'good');
    rows().forEach((r) => ctx.db.update(songMatches).set({ spotifyTrackId: 'man' }).where(eq(songMatches.id, r.id)).run());
    const viaManual = await resolveSong(ctx, song({ songId: 's1' }));
    expect(viaManual.track?.id).not.toBe('man');
    expect(viaManual.needsReview).toBe('explicit');
  });

  it('a cached entry whose explicit flag is not false (unknown) counts as not clean', async () => {
    searchResults = [];
    ctx.trackCache.set('lnk', at({ ...track('lnk'), explicit: undefined as unknown as boolean }, T0.getTime()));
    const r = await resolveSong(ctx, song({ links: [spLink('lnk')] }));
    expect(r.track).toBeNull();
  });

  it('chooseMatch always asks Spotify, even when the track is cached, and updates the cache', async () => {
    addCat(track('man'));
    ctx.trackCache.set('man', at(track('man', { name: 'Stale' }), T0.getTime() - DAY));
    await chooseMatch({ ...ctx, now: () => T0 }, { kind: 'system' }, 's1', 'a1', 'man');
    expect(getTracks).toHaveBeenCalledTimes(1);
    expect(ctx.trackCache.get('man')).toEqual(at(track('man'), T0.getTime()));
  });

  it('chooseMatch refuses a track that is clean in the cache but explicit at Spotify now', async () => {
    addCat(track('man', { explicit: true }));
    ctx.trackCache.set('man', at(track('man'), T0.getTime()));
    await expect(choose('a1', 'man')).rejects.toBeInstanceOf(ExplicitTrackError);
    expect(rows()).toEqual([]);
    expect(ctx.trackCache.get('man')?.track?.explicit).toBe(true);
  });
});

describe('fetchHintTitles', () => {
  const yt = (u: string): SongLink => ({ url: u, kind: 'youtube', source: 'song' });
  it('only queries YouTube links via oEmbed, caches, and ignores errors', async () => {
    const fetchFn = vi.fn(async (url: string | URL | Request) =>
      String(url).includes('bad') ? new Response('no', { status: 404 }) : new Response(JSON.stringify({ title: 'T' })),
    ) as unknown as typeof fetch;
    const links = [yt('https://youtu.be/ok'), yt('https://youtu.be/bad'), { url: 'https://x.test', kind: 'other' as const, source: 'song' as const }];
    expect(await fetchHintTitles(links, fetchFn)).toEqual(['T']);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(String((fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0])).toBe(
      `https://www.youtube.com/oembed?url=${encodeURIComponent('https://youtu.be/ok')}&format=json`,
    );
    await fetchHintTitles(links, fetchFn);
    expect(fetchFn).toHaveBeenCalledTimes(3); // ok cached, bad retried
  });

  it('expires the cache after 24 h and swallows network errors', async () => {
    vi.useFakeTimers();
    try {
      const fetchFn = vi.fn(async () => new Response(JSON.stringify({ title: 'T' }))) as unknown as typeof fetch;
      await fetchHintTitles([yt('https://youtu.be/a')], fetchFn);
      vi.setSystemTime(Date.now() + 25 * 3600_000);
      await fetchHintTitles([yt('https://youtu.be/a')], fetchFn);
      expect(fetchFn).toHaveBeenCalledTimes(2);
      const boom = vi.fn(async () => { throw new Error('net'); }) as unknown as typeof fetch;
      expect(await fetchHintTitles([yt('https://youtu.be/z')], boom)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
