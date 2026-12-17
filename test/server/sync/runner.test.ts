import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { makeTestDb } from '../../helpers/db.js';
import { createPcoMock, PCO_MOCK_BASE } from '../../mocks/pco.js';
import { createSpotifyMock } from '../../mocks/spotify.js';
import { createPcoClient } from '../../../src/server/pco/client.js';
import { createPcoHttp, type JsonApiResource } from '../../../src/server/pco/http.js';
import { createSpotifyClient, type SpotifyClient } from '../../../src/server/spotify/client.js';
import { createSpotifyAuth } from '../../../src/server/spotify/auth.js';
import { createSecretStore } from '../../../src/server/secrets/crypto.js';
import { createSettings } from '../../../src/server/settings/settings.js';
import { queryAudit } from '../../../src/server/audit/audit.js';
import { chooseMatch, listNeedsReview } from '../../../src/server/matching/resolve.js';
import { mappingPlanChoice, mappingSkip, mappings, songMatches, syncRunItems, syncRuns } from '../../../src/server/db/schema.js';
import type { Db } from '../../../src/server/db/client.js';
import { syncAll, syncMapping, type SyncCtx } from '../../../src/server/sync/runner.js';
import { loadTrackCache, openTrackStore } from '../../../src/server/matching/trackStore.js';
import { SpotifyUnavailableError } from '../../../src/server/spotify/auth.js';
import type { SpotifyTrack } from '../../../src/shared/types.js';

const pco = createPcoMock();
const sp = createSpotifyMock();
const server = setupServer(...pco.handlers, ...sp.handlers);
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  try {
    pco.assertNoWrites();
    sp.assertNoExplicitWrites();
  } finally {
    pco.reset(); // keeps violations, so the global guards in test/setup.ts still see them
    sp.reset();
  }
});
afterAll(() => server.close());

const ST = '100';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const SYSTEM = { kind: 'system' } as const;

let db: Db;
let clock: Date;
let ctx: SyncCtx;

const pcoClient = createPcoClient(createPcoHttp({ appId: 'a', secret: 'b' }));
const plainSpotify = () => createSpotifyClient({ getAccessToken: async () => 'tok', sleep: async () => {} });

function makeCtx(spotify: SpotifyClient = plainSpotify()): SyncCtx {
  const settings = createSettings(db);
  settings.set('orgTimeZone', 'America/Chicago', SYSTEM);
  return { db, spotify, settings, trackCache: new Map(), pco: pcoClient, now: () => clock };
}

beforeEach(() => {
  db = makeTestDb().db;
  pco.clearPco();
  clock = new Date('2026-12-09T12:00:00Z'); // Wednesday
  ctx = makeCtx();
});

// ---- PCO / Spotify builders ----
const track = (id: string, explicit = false): SpotifyTrack => ({
  id, uri: `spotify:track:${id}`, name: `Song ${id}`, artists: ['Band'], album: 'Album', albumArtUrl: null, durationMs: 1, explicit,
});
const tid = (songId: string) => `t${songId}`;
const uri = (songId: string) => `spotify:track:${tid(songId)}`;

/** Adds a PCO song; `linked` songs carry a Spotify link to a clean catalog track `t<id>`. */
function ensureSong(songId: string, linked = true) {
  if (pco.state.songs.some((s) => s.id === songId)) return;
  pco.state.songs.push({ type: 'Song', id: songId, attributes: { title: `Song ${songId}`, author: null, ccli_number: null } });
  if (linked) {
    pco.state.attachments.song[songId] = [
      { type: 'Attachment', id: `att-${songId}`, attributes: { linked_url: `https://open.spotify.com/track/${tid(songId)}` } },
    ];
    sp.state.catalog.push(track(tid(songId)));
  }
}

/** Adds a plan with one 90-minute service time starting at `start`. */
function addPlan(id: string, start: Date, songIds: string[], opts: { st?: string; linked?: boolean } = {}) {
  const st = opts.st ?? ST;
  (pco.state.plans[st] ??= []).push({ type: 'Plan', id, attributes: { title: `Plan ${id}`, sort_date: start.toISOString() } });
  pco.state.planTimes[id] = [
    {
      type: 'PlanTime', id: `pt-${id}`,
      attributes: { time_type: 'service', starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 1.5 * HOUR).toISOString() },
    },
  ];
  setPlanSongs(id, songIds, opts.linked);
}

function setPlanSongs(planId: string, songIds: string[], linked = true) {
  pco.state.items[planId] = songIds.map((sid, i): JsonApiResource => {
    ensureSong(sid, linked);
    return {
      type: 'Item', id: `${planId}-i${i}`,
      attributes: { sequence: i + 1, title: `Song ${sid}`, item_type: 'song' },
      relationships: { song: { data: { type: 'Song', id: sid } }, arrangement: { data: null } },
    };
  });
}

let created = 0;
function addMapping(over: Partial<typeof mappings.$inferInsert> & { id: string; type: 'setlist' | 'songbook' | 'plan' }) {
  const playlistId = over.spotifyPlaylistId ?? `pl-${over.id}`;
  db.insert(mappings)
    .values({
      name: over.id, serviceTypeId: ST, spotifyPlaylistId: playlistId,
      createdAt: new Date(Date.UTC(2026, 0, 1) + created++ * 1000), ...over,
    })
    .run();
  return playlistId;
}
function addPlaylist(id: string, uris: string[] = []) {
  for (const u of uris) if (!sp.state.catalog.some((c) => c.uri === u)) sp.state.catalog.push(track(u.split(':')[2]!));
  sp.state.playlists.set(id, { ownerId: sp.state.me.id, name: id, public: false, trackUris: [...uris], snapshotId: 'snap-0' });
}
const tracksOf = (playlistId: string) => sp.state.playlists.get(playlistId)!.trackUris;
const writes = () => sp.state.requests.filter((r) => /^(PUT|POST) .*\/v1\/playlists\/[^/]+\/items/.test(r));
const mapping = (id: string) => db.select().from(mappings).where(eq(mappings.id, id)).get()!;
const items = (mappingId: string) => db.select().from(syncRunItems).where(eq(syncRunItems.mappingId, mappingId)).all();
const audits = (action: string) => queryAudit(db, { action, limit: 100 }).items;

const SUN1 = new Date('2026-12-06T15:00:00Z'); // ended before `clock`
const SUN2 = new Date('2026-12-13T15:00:00Z');
const SUN3 = new Date('2026-12-20T15:00:00Z');

describe('setlist', () => {
  it('syncs the next plan in order; a second run with no PCO change does not write', async () => {
    addPlan('p1', SUN1, ['1', '2']);
    addPlan('p2', SUN2, ['3', '4', '5']);
    addPlan('p3', SUN3, ['6']);
    addMapping({ id: 'm', type: 'setlist' });
    addPlaylist('pl-m', ['spotify:track:manual-extra']);

    const summary = await syncAll(ctx, 'manual', SYSTEM);
    expect(summary.status).toBe('ok');
    expect(tracksOf('pl-m')).toEqual([uri('3'), uri('4'), uri('5')]);
    expect(mapping('m')).toMatchObject({ state: 'ok', attentionReason: null, currentPlanId: 'p2', lastSyncedAt: clock });
    const changed = audits('playlist.changed');
    expect(changed).toHaveLength(1);
    expect(changed[0]!.after).toMatchObject({ added: [tid('3'), tid('4'), tid('5')], removed: ['manual-extra'] });
    expect(audits('sync.run')).toHaveLength(1);
    expect(db.select().from(syncRuns).all()).toEqual([expect.objectContaining({ status: 'ok', trigger: 'manual' })]);
    expect(items('m')).toEqual([expect.objectContaining({ result: 'updated' })]);

    const before = writes().length;
    expect(before).toBe(1);
    const second = await syncAll(ctx, 'schedule', SYSTEM);
    expect(writes()).toHaveLength(before);
    expect(second.results[0]).toMatchObject({ mappingId: 'm', result: 'unchanged' });
    expect(audits('playlist.changed')).toHaveLength(1);
  });

  it('keeps the previous tracks while the next plan has no songs, then switches', async () => {
    addPlan('p2', SUN2, ['3', '4']);
    addPlan('p3', SUN3, []);
    addMapping({ id: 'm', type: 'setlist' });
    addPlaylist('pl-m');
    await syncAll(ctx, 'manual', SYSTEM);
    expect(tracksOf('pl-m')).toEqual([uri('3'), uri('4')]);

    clock = new Date(SUN2.getTime() + 2 * HOUR); // p2 has ended
    const n = writes().length;
    const r = await syncAll(ctx, 'schedule', SYSTEM);
    expect(writes()).toHaveLength(n);
    expect(tracksOf('pl-m')).toEqual([uri('3'), uri('4')]);
    expect(mapping('m')).toMatchObject({ state: 'needs_attention', attentionReason: 'waiting_for_songs', currentPlanId: 'p2' });
    expect(r.results[0]).toMatchObject({ result: 'skipped', attentionReason: 'waiting_for_songs' });
    expect(items('m').at(-1)).toMatchObject({ result: 'skipped', addedJson: '[]', removedJson: '[]' });

    setPlanSongs('p3', ['7']);
    await syncAll(ctx, 'schedule', SYSTEM);
    expect(tracksOf('pl-m')).toEqual([uri('7')]);
    expect(mapping('m')).toMatchObject({ state: 'ok', attentionReason: null, currentPlanId: 'p3' });
  });

  describe('while the next plan has no songs', () => {
    const SUN0 = new Date('2026-11-29T15:00:00Z');

    it("plays the last past plan's songs, not a later plan's, then switches once the next plan has songs", async () => {
      addPlan('p1', SUN1, ['1', '2']); // ended
      addPlan('p2', SUN2, []); // next, empty
      addPlan('p3', SUN3, ['6']);
      // The playlist holds p3's songs (it followed p3 before p2 was added in Planning Center).
      addMapping({ id: 'm', type: 'setlist', currentPlanId: 'p3' });
      addPlaylist('pl-m', [uri('6')]);

      const r = await syncAll(ctx, 'schedule', SYSTEM);
      expect(tracksOf('pl-m')).toEqual([uri('1'), uri('2')]);
      expect(mapping('m')).toMatchObject({ state: 'needs_attention', attentionReason: 'waiting_for_songs', currentPlanId: 'p1' });
      expect(JSON.parse(mapping('m').attentionPlanJson!)).toMatchObject({ id: 'p2', showing: { id: 'p1', title: 'Plan p1', date: '2026-12-06' } });
      expect(r.results[0]).toMatchObject({ result: 'updated', state: 'needs_attention', attentionReason: 'waiting_for_songs', waitingForPlanId: 'p2' });
      expect(audits('playlist.changed').at(-1)!.after).toMatchObject({ planIds: ['p1'] });

      // Nothing new: no Spotify writes, still showing p1.
      const n = writes().length;
      const again = await syncAll(ctx, 'schedule', SYSTEM);
      expect(writes()).toHaveLength(n);
      expect(again.results[0]).toMatchObject({ result: 'skipped', attentionReason: 'waiting_for_songs' });
      expect(JSON.parse(mapping('m').attentionPlanJson!)).toMatchObject({ id: 'p2', showing: { id: 'p1' } });

      setPlanSongs('p2', ['7']);
      await syncAll(ctx, 'schedule', SYSTEM);
      expect(tracksOf('pl-m')).toEqual([uri('7')]);
      expect(mapping('m')).toMatchObject({ state: 'ok', attentionReason: null, currentPlanId: 'p2', attentionPlanJson: null });
    });

    it('passes over skipped plans and past plans with no songs', async () => {
      addPlan('p0', SUN0, ['0']);
      addPlan('p1', SUN1, []); // ended, no songs
      addPlan('px', new Date(SUN1.getTime() + DAY), ['9']); // ended, skipped by word
      pco.state.plans[ST]!.find((p) => p.id === 'px')!.attributes.title = "Member's Night";
      ctx.settings.set('skipWords', ["member's"], SYSTEM);
      addPlan('p2', SUN2, []);
      addMapping({ id: 'm', type: 'setlist', currentPlanId: null });
      addPlaylist('pl-m');
      await syncAll(ctx, 'schedule', SYSTEM);
      expect(tracksOf('pl-m')).toEqual([uri('0')]);
      expect(mapping('m')).toMatchObject({ attentionReason: 'waiting_for_songs', currentPlanId: 'p0' });
    });

    it('tries an older past plan when the last one has no clean tracks', async () => {
      addPlan('p0', SUN0, ['0']);
      addPlan('p1', SUN1, ['u'], { linked: false });
      addPlan('p2', SUN2, []);
      addMapping({ id: 'm', type: 'setlist' });
      addPlaylist('pl-m');
      await syncAll(ctx, 'schedule', SYSTEM);
      expect(tracksOf('pl-m')).toEqual([uri('0')]);
      expect(mapping('m')).toMatchObject({ currentPlanId: 'p0' });
    });

    it('looks back 3 weeks first, and 90 days only when those weeks have no songs', async () => {
      addPlan('p0', SUN0, ['0']);
      addPlan('p1', SUN1, ['1']);
      addPlan('p2', SUN2, []);
      addMapping({ id: 'm', type: 'setlist', currentPlanId: 'p3' });
      addPlaylist('pl-m');
      await syncAll(ctx, 'schedule', SYSTEM);
      const afters = pco.state.requests
        .filter((u) => /\/service_types\/100\/plans\?/.test(u))
        .map((u) => new URL(u).searchParams.get('after'));
      // The next-plan list, then the 21-day look-back (p1 found, so no 90-day one); listPlans adds a day of slack.
      expect(afters).toEqual([new Date(clock.getTime() - 2 * DAY).toISOString(), new Date(clock.getTime() - 22 * DAY).toISOString()]);
      expect(tracksOf('pl-m')).toEqual([uri('1')]);
    });

    it('names the playlist after the past plan it plays, and releases an ended pin', async () => {
      addPlan('p1', SUN1, ['1']);
      addPlan('p2', SUN2, []);
      addMapping({ id: 'm', type: 'setlist', currentPlanId: 'p3', pinnedPlanId: 'gone', nameTemplate: '{plan-title} – Setlist' });
      addPlaylist('pl-m');
      await syncAll(ctx, 'schedule', SYSTEM);
      expect(mapping('m')).toMatchObject({ name: 'Plan p1 – Setlist', pinnedPlanId: null, currentPlanId: 'p1' });
      expect(sp.state.playlists.get('pl-m')!.name).toBe('Plan p1 – Setlist');

      setPlanSongs('p2', ['7']);
      await syncAll(ctx, 'schedule', SYSTEM);
      expect(mapping('m')).toMatchObject({ name: 'Plan p2 – Setlist', currentPlanId: 'p2', state: 'ok' });
    });

    it('keeps the playlist as it is when no recent past plan has songs', async () => {
      addPlan('old', new Date(SUN1.getTime() - 100 * DAY), ['0']); // beyond the 90-day look-back
      addPlan('p2', SUN2, []);
      addMapping({ id: 'm', type: 'setlist', currentPlanId: 'p3' });
      addPlaylist('pl-m', [uri('6')]);
      ensureSong('6');
      const r = await syncAll(ctx, 'schedule', SYSTEM);
      expect(writes()).toHaveLength(0);
      expect(tracksOf('pl-m')).toEqual([uri('6')]);
      expect(r.results[0]).toMatchObject({ result: 'skipped', attentionReason: 'waiting_for_songs' });
      expect(JSON.parse(mapping('m').attentionPlanJson!)).not.toHaveProperty('showing');
    });
  });

  it('keeps the playlist when the current plan is emptied midweek', async () => {
    addPlan('p2', SUN2, ['3', '4']);
    addMapping({ id: 'm', type: 'setlist' });
    addPlaylist('pl-m');
    await syncAll(ctx, 'manual', SYSTEM);
    setPlanSongs('p2', []);
    const n = writes().length;
    await syncAll(ctx, 'schedule', SYSTEM);
    expect(writes()).toHaveLength(n);
    expect(tracksOf('pl-m')).toEqual([uri('3'), uri('4')]);
    expect(mapping('m')).toMatchObject({ state: 'needs_attention', attentionReason: 'waiting_for_songs', currentPlanId: 'p2' });
  });

  it("keeps last week's songs while the next plan's songs are all unmatched, then switches once one matches", async () => {
    addPlan('p2', SUN2, ['3', '4']);
    addPlan('p3', SUN3, ['u'], { linked: false });
    addMapping({ id: 'm', type: 'setlist' });
    addPlaylist('pl-m');
    await syncAll(ctx, 'manual', SYSTEM);

    clock = new Date(SUN2.getTime() + 2 * HOUR);
    const n = writes().length;
    await syncAll(ctx, 'schedule', SYSTEM);
    expect(writes()).toHaveLength(n);
    expect(tracksOf('pl-m')).toEqual([uri('3'), uri('4')]);
    expect(mapping('m')).toMatchObject({ state: 'needs_attention', attentionReason: 'waiting_for_songs', currentPlanId: 'p2' });
    expect(listNeedsReview(db).find((r) => r.songId === 'u')).toMatchObject({ reason: 'no_match', usedBy: [{ mappingId: 'm', name: 'm' }] });

    pco.state.attachments.song['u'] = [
      { type: 'Attachment', id: 'att-u', attributes: { linked_url: `https://open.spotify.com/track/${tid('u')}` } },
    ];
    sp.state.catalog.push(track(tid('u')));
    await syncAll(ctx, 'schedule', SYSTEM);
    expect(tracksOf('pl-m')).toEqual([uri('u')]);
    expect(mapping('m')).toMatchObject({ state: 'ok', attentionReason: null, currentPlanId: 'p3' });
  });

  it('marks choose_plan for same-day duplicates without a choice, and uses the stored choice', async () => {
    addPlan('a', SUN2, ['1']);
    addPlan('b', new Date(SUN2.getTime() + 2 * HOUR), ['2']);
    addMapping({ id: 'm', type: 'setlist' });
    addPlaylist('pl-m', [uri('9')]);
    const r = await syncAll(ctx, 'manual', SYSTEM);
    expect(r.results[0]).toMatchObject({ result: 'skipped', attentionReason: 'choose_plan', candidatePlanIds: ['a', 'b'] });
    expect(tracksOf('pl-m')).toEqual([uri('9')]);
    expect(mapping('m')).toMatchObject({ state: 'needs_attention', attentionReason: 'choose_plan' });

    db.insert(mappingPlanChoice).values({ mappingId: 'm', planDate: '2026-12-13', chosenPlanId: 'b' }).run();
    await syncAll(ctx, 'manual', SYSTEM);
    expect(tracksOf('pl-m')).toEqual([uri('2')]);
    expect(mapping('m')).toMatchObject({ state: 'ok', attentionReason: null, currentPlanId: 'b' });
  });

  it('releases an ended pin (audited as system) and rolls to the next plan', async () => {
    addPlan('p2', SUN2, ['3']);
    addMapping({ id: 'm', type: 'setlist', pinnedPlanId: 'p1-gone' });
    addPlaylist('pl-m');
    await syncAll(ctx, 'manual', { kind: 'user', userId: 'u1' });
    expect(mapping('m')).toMatchObject({ pinnedPlanId: null, currentPlanId: 'p2', state: 'ok' });
    const pinned = audits('mapping.pinned');
    expect(pinned).toHaveLength(1);
    expect(pinned[0]).toMatchObject({ actor: { kind: 'system' }, targetId: 'm', before: { pinnedPlanId: 'p1-gone' }, after: { pinnedPlanId: null } });
  });

  it('queries plans from one day back to 90 days ahead', async () => {
    addMapping({ id: 'm', type: 'setlist' });
    addPlaylist('pl-m');
    await syncAll(ctx, 'manual', SYSTEM);
    const list = pco.state.requests.find((u) => /\/service_types\/100\/plans\?/.test(u))!;
    // listPlans subtracts one more day of slack for `filter=after`.
    expect(new URL(list).searchParams.get('after')).toBe(new Date(clock.getTime() - 2 * DAY).toISOString());
    expect(mapping('m')).toMatchObject({ state: 'needs_attention', attentionReason: 'no_upcoming' });
  });
});

describe('songbook', () => {
  it('adds new songs, removes aged-out ones, newest plan first, and logs the diff', async () => {
    addPlan('old', new Date(clock.getTime() - 6 * WEEK), ['9', '1']);
    addPlan('recent', new Date(clock.getTime() - 1 * WEEK), ['1', '2']);
    addPlan('next', SUN2, ['3', '1']);
    addMapping({ id: 'sb', type: 'songbook' });
    addPlaylist('pl-sb');
    await syncAll(ctx, 'manual', SYSTEM);
    expect(tracksOf('pl-sb')).toEqual([uri('3'), uri('1'), uri('2'), uri('9')]);

    clock = new Date(clock.getTime() + 3 * WEEK); // "old" is now 9 weeks back
    addPlan('later', new Date(clock.getTime() + 2 * DAY), ['4']);
    await syncAll(ctx, 'schedule', SYSTEM);
    expect(tracksOf('pl-sb')).toEqual([uri('4'), uri('3'), uri('1'), uri('2')]);
    const last = items('sb').at(-1)!;
    expect(last.result).toBe('updated');
    expect(JSON.parse(last.addedJson!)).toEqual([tid('4')]);
    expect(JSON.parse(last.removedJson!)).toEqual([tid('9')]);
    expect(audits('playlist.changed')[0]!.after).toMatchObject({ added: [tid('4')], removed: [tid('9')] });
    expect(mapping('sb')).toMatchObject({ state: 'ok', currentPlanId: null });
  });

  it('writes a 250-song songbook in chunks of 100', { timeout: 30_000 }, async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `s${i}`);
    addPlan('big', SUN2, ids);
    addMapping({ id: 'sb', type: 'songbook' });
    addPlaylist('pl-sb');
    await syncAll(ctx, 'manual', SYSTEM);
    expect(tracksOf('pl-sb')).toEqual(ids.map(uri));
    expect(writes().map((w) => w.split(' ')[0])).toEqual(['PUT', 'POST', 'POST']);
  });
});

describe('skipping plans', () => {
  const retitle = (id: string, title: string) => {
    pco.state.plans[ST]!.find((p) => p.id === id)!.attributes.title = title;
  };
  const skip = (mappingId: string, planId: string) =>
    db.insert(mappingSkip).values({ mappingId, planId, skippedBy: null, skippedAt: clock }).run();

  it('a setlist moves off a plan whose title has a global skip word', async () => {
    addPlan('p1', SUN2, ['1', '2']);
    addPlan('p2', SUN3, ['3']);
    retitle('p1', "Member's Event");
    ctx.settings.set('skipWords', ["member's"], SYSTEM);
    addMapping({ id: 'm', type: 'setlist', currentPlanId: 'p1' });
    addPlaylist('pl-m', [uri('1'), uri('2')]);
    await syncAll(ctx, 'manual', SYSTEM);
    expect(tracksOf('pl-m')).toEqual([uri('3')]);
    expect(mapping('m')).toMatchObject({ state: 'ok', currentPlanId: 'p2' });
  });

  it('a pinned plan stays even when it would be skipped', async () => {
    addPlan('p1', SUN2, ['1', '2']);
    addPlan('p2', SUN3, ['3']);
    retitle('p1', "Member's Event");
    ctx.settings.set('skipWords', ["member's"], SYSTEM);
    addMapping({ id: 'm', type: 'setlist', currentPlanId: 'p1', pinnedPlanId: 'p1' });
    addPlaylist('pl-m', [uri('1'), uri('2')]);
    await syncAll(ctx, 'manual', SYSTEM);
    expect(tracksOf('pl-m')).toEqual([uri('1'), uri('2')]);
    expect(mapping('m')).toMatchObject({ currentPlanId: 'p1', pinnedPlanId: 'p1' });
  });

  it('skipping the only upcoming plan keeps the tracks (no_upcoming)', async () => {
    addPlan('p1', SUN2, ['1', '2']);
    addMapping({ id: 'm', type: 'setlist', currentPlanId: 'p1' });
    skip('m', 'p1');
    addPlaylist('pl-m', [uri('1'), uri('2')]);
    const r = await syncAll(ctx, 'manual', SYSTEM);
    expect(r.results[0]).toMatchObject({ result: 'skipped', attentionReason: 'no_upcoming' });
    expect(tracksOf('pl-m')).toEqual([uri('1'), uri('2')]);
    expect(writes()).toEqual([]);
  });

  it('two plans on one day with one skipped need no choice', async () => {
    addPlan('a', SUN2, ['1']);
    addPlan('b', new Date(SUN2.getTime() + 4 * HOUR), ['2']);
    addMapping({ id: 'm', type: 'setlist' });
    skip('m', 'a');
    addPlaylist('pl-m');
    const r = await syncAll(ctx, 'manual', SYSTEM);
    expect(r.results[0]!.attentionReason).not.toBe('choose_plan');
    expect(tracksOf('pl-m')).toEqual([uri('2')]);
    expect(mapping('m')).toMatchObject({ state: 'ok', currentPlanId: 'b' });
  });

  it('a songbook leaves out plans matching its own skip words', async () => {
    addPlan('keep', SUN2, ['1']);
    addPlan('fun', new Date(SUN2.getTime() - DAY), ['2']);
    retitle('fun', 'Funeral – Smith');
    addMapping({ id: 'sb', type: 'songbook', skipWordsJson: JSON.stringify(['funeral']) });
    addPlaylist('pl-sb');
    await syncAll(ctx, 'manual', SYSTEM);
    expect(tracksOf('pl-sb')).toEqual([uri('1')]);
  });
});

describe('plan playlist', () => {
  it('syncs until the plan ends, then freezes and is skipped afterwards', async () => {
    addPlan('easter', SUN2, ['1', '2']);
    addMapping({ id: 'pp', type: 'plan', planId: 'easter' });
    addPlaylist('pl-pp');
    await syncAll(ctx, 'manual', SYSTEM);
    expect(tracksOf('pl-pp')).toEqual([uri('1'), uri('2')]);
    expect(mapping('pp')).toMatchObject({ state: 'ok', currentPlanId: 'easter' });

    clock = new Date(SUN2.getTime() + 2 * HOUR);
    setPlanSongs('easter', ['3']);
    const n = writes().length;
    await syncAll(ctx, 'schedule', SYSTEM);
    expect(mapping('pp')).toMatchObject({ state: 'frozen', attentionReason: null });
    expect(tracksOf('pl-pp')).toEqual([uri('1'), uri('2')]);
    expect(writes()).toHaveLength(n);

    const pcoCalls = pco.state.requests.length;
    const itemCount = items('pp').length;
    const r = await syncAll(ctx, 'schedule', SYSTEM);
    expect(r.results).toEqual([]);
    expect(pco.state.requests).toHaveLength(pcoCalls);
    expect(items('pp')).toHaveLength(itemCount);
    expect(await syncMapping(ctx, 'pp', 'manual', SYSTEM)).toMatchObject({ result: 'skipped', state: 'frozen' });
    expect(pco.state.requests).toHaveLength(pcoCalls);
  });

  it('a plan whose songs all fail to resolve keeps its playlist', async () => {
    addPlan('night', SUN2, ['u1', 'u2'], { linked: false });
    addMapping({ id: 'pp', type: 'plan', planId: 'night' });
    addPlaylist('pl-pp', [uri('5')]);
    await syncAll(ctx, 'manual', SYSTEM);
    expect(writes()).toEqual([]);
    expect(tracksOf('pl-pp')).toEqual([uri('5')]);
    expect(mapping('pp')).toMatchObject({ state: 'needs_attention', attentionReason: 'waiting_for_songs', currentPlanId: null });
  });

  it('an empty plan never empties its playlist', async () => {
    addPlan('night', SUN2, []);
    addMapping({ id: 'pp', type: 'plan', planId: 'night' });
    addPlaylist('pl-pp', [uri('5')]);
    await syncAll(ctx, 'manual', SYSTEM);
    expect(tracksOf('pl-pp')).toEqual([uri('5')]);
    expect(mapping('pp')).toMatchObject({ state: 'needs_attention', attentionReason: 'waiting_for_songs' });
  });
});

describe('plans playlist (several plans)', () => {
  const PLANS_JSON = JSON.stringify(['p2', 'p1']);
  const NONE = "None of this playlist's plans are in Planning Center any more.";

  it('orders plans by date, keeps repeats and names from the earliest plan', async () => {
    addPlan('p2', SUN3, ['3', '1']);
    addPlan('p1', SUN2, ['1', '2']);
    addMapping({ id: 'pp', type: 'plan', planId: 'p2', planIdsJson: PLANS_JSON, nameTemplate: '{plan-title}' });
    addPlaylist('pl-pp');
    await syncAll(ctx, 'manual', SYSTEM);
    expect(tracksOf('pl-pp')).toEqual([uri('1'), uri('2'), uri('3'), uri('1')]);
    expect(mapping('pp')).toMatchObject({ state: 'ok', currentPlanId: 'p1', name: 'Plan p1' });
  });

  it('renames a stored {plan-title} – {plan-date} name with the first title and a date range', async () => {
    addPlan('p2', SUN3, ['3']);
    addPlan('p1', SUN2, ['1']);
    addMapping({ id: 'pp', type: 'plan', planId: 'p2', planIdsJson: PLANS_JSON, nameTemplate: '{plan-title} – {plan-date}' });
    addPlaylist('pl-pp');
    await syncAll(ctx, 'manual', SYSTEM);
    expect(mapping('pp')).toMatchObject({ state: 'ok', name: 'Plan p1 – Dec 13 – 20' });
  });

  it('still syncs when one plan was deleted in Planning Center', async () => {
    addPlan('p2', SUN3, ['3']);
    addPlan('p1', SUN2, ['1']);
    addMapping({ id: 'pp', type: 'plan', planId: 'p2', planIdsJson: PLANS_JSON });
    addPlaylist('pl-pp');
    pco.state.plans[ST] = pco.state.plans[ST]!.filter((p) => p.id !== 'p1');
    await syncAll(ctx, 'manual', SYSTEM);
    expect(tracksOf('pl-pp')).toEqual([uri('3')]);
    expect(mapping('pp')).toMatchObject({ state: 'ok', currentPlanId: 'p2' });
  });

  it('needs attention and leaves the playlist alone when every plan was deleted', async () => {
    addMapping({ id: 'pp', type: 'plan', planId: 'p2', planIdsJson: PLANS_JSON });
    addPlaylist('pl-pp', [uri('5')]);
    await syncAll(ctx, 'manual', SYSTEM);
    expect(mapping('pp')).toMatchObject({ state: 'needs_attention', attentionReason: 'sync_error' });
    expect(items('pp')[0]!.error).toBe(NONE);
    expect(tracksOf('pl-pp')).toEqual([uri('5')]);
    expect(writes()).toEqual([]);
  });
});

describe('explicit guard', () => {
  it('a stored manual match that became explicit is never written and the song is flagged', async () => {
    ensureSong('1', false);
    ensureSong('x', false);
    addPlan('p2', SUN2, ['c', '1', 'x']); // 'c' is a clean linked song, so a write happens
    sp.state.catalog.push({ ...track('man'), name: 'Manual pick' });
    await chooseMatch({ db, spotify: ctx.spotify }, SYSTEM, 'x', null, 'man');
    sp.state.catalog = sp.state.catalog.map((t) => (t.id === 'man' ? { ...t, explicit: true } : t));
    addMapping({ id: 'm', type: 'setlist' });
    addPlaylist('pl-m');

    await syncAll(ctx, 'manual', SYSTEM);
    expect(writes()).toHaveLength(1);
    expect(tracksOf('pl-m')).not.toContain('spotify:track:man');
    expect(tracksOf('pl-m')).toEqual([uri('c')]);
    const review = listNeedsReview(db);
    const flagged = review.find((r) => r.songId === 'x');
    expect(flagged).toMatchObject({ reason: 'explicit', usedBy: [{ mappingId: 'm', name: 'm' }] });
    // the unmatched song is skipped and stays flagged too
    expect(review.find((r) => r.songId === '1')).toMatchObject({ reason: 'no_match', usedBy: [{ mappingId: 'm', name: 'm' }] });
  });
});

describe('Review Focus', () => {
  it('RF1: refresh fails mid-run -> no writes after the failure, all mappings connection_broken, audited', async () => {
    const secrets = createSecretStore(db, randomBytes(32));
    secrets.set('spotify.clientId', 'cid');
    secrets.set('spotify.refreshToken', 'refresh-0');
    secrets.set('spotify.accessToken', 'access-0');
    secrets.set('spotify.accessTokenExpiresAt', String(Date.now() + 10 * HOUR));
    sp.state.validToken = 'access-0';
    const auth = createSpotifyAuth({ db, secrets });
    const spotify = createSpotifyClient({
      getAccessToken: auth.getAccessToken,
      forceRefresh: auth.forceRefresh,
      sleep: async () => {},
      fetch: async (input, init) => {
        const res = await fetch(input, init);
        if (init?.method === 'PUT' && String(input).endsWith('/items')) {
          sp.state.validToken = 'revoked'; // sign-in revoked right after the first write
          sp.state.failRefresh = true;
        }
        return res;
      },
    });
    ctx = makeCtx(spotify);
    addPlan('p2', SUN2, ['1', '2']);
    for (const id of ['m1', 'm2', 'm3']) {
      addMapping({ id, type: 'setlist' });
      addPlaylist(`pl-${id}`);
    }
    const summary = await syncAll(ctx, 'schedule', SYSTEM);

    expect(writes()).toHaveLength(1);
    expect(tracksOf('pl-m1')).toEqual([uri('1'), uri('2')]);
    expect(tracksOf('pl-m2')).toEqual([]);
    expect(tracksOf('pl-m3')).toEqual([]);
    const failedAt = sp.state.requests.findIndex((r) => r.includes('/v1/playlists/pl-m2'));
    expect(sp.state.requests.slice(failedAt).filter((r) => !r.startsWith('GET'))).toEqual([]);
    expect(sp.state.requests.some((r) => r.includes('pl-m3'))).toBe(false);
    for (const id of ['m1', 'm2', 'm3']) {
      expect(mapping(id)).toMatchObject({ state: 'needs_attention', attentionReason: 'connection_broken' });
    }
    expect(audits('connection.spotify_broken')).toHaveLength(1);
    expect(summary.status).toBe('error');
    expect(db.select().from(syncRuns).get()).toMatchObject({ status: 'error' });
    expect(audits('sync.run')).toHaveLength(1);
  });

  it('RF2: a deleted Spotify playlist marks only that mapping playlist_missing; others still sync', async () => {
    addPlan('p2', SUN2, ['1', '2']);
    addMapping({ id: 'gone', type: 'setlist' }); // its playlist is not on Spotify
    addMapping({ id: 'fine', type: 'setlist' });
    addPlaylist('pl-fine');
    const summary = await syncAll(ctx, 'schedule', SYSTEM);
    expect(mapping('gone')).toMatchObject({ state: 'needs_attention', attentionReason: 'playlist_missing' });
    expect(mapping('fine')).toMatchObject({ state: 'ok', attentionReason: null });
    expect(tracksOf('pl-fine')).toEqual([uri('1'), uri('2')]);
    expect(summary.status).toBe('partial');
    expect(items('gone')).toEqual([expect.objectContaining({ result: 'error', errorKind: 'playlist_missing' })]);
    expect(items('fine')[0]!.errorKind).toBeNull();

    addPlaylist('pl-gone'); // recreated: recovers on the next sync
    await syncAll(ctx, 'schedule', SYSTEM);
    expect(mapping('gone')).toMatchObject({ state: 'ok', attentionReason: null });
  });

  it('RF3: a song at positions 2 and 5 appears twice in the setlist and once in the songbook', async () => {
    addPlan('p2', SUN2, ['a', 'X', 'b', 'c', 'X']);
    addMapping({ id: 'set', type: 'setlist' });
    addMapping({ id: 'book', type: 'songbook' });
    addPlaylist('pl-set');
    addPlaylist('pl-book');
    await syncAll(ctx, 'manual', SYSTEM);
    expect(tracksOf('pl-set')).toEqual([uri('a'), uri('X'), uri('b'), uri('c'), uri('X')]);
    expect(tracksOf('pl-book')).toEqual([uri('a'), uri('X'), uri('b'), uri('c')]);
  });
});

describe('errors and recovery', () => {
  it('Spotify rate limiting fails the mappings with sync_error without asking Spotify again until the wait is over, then recovers', async () => {
    let t = 1_000_000;
    ctx = makeCtx(createSpotifyClient({ getAccessToken: async () => 'tok', sleep: async () => {}, now: () => t }));
    addPlan('p2', SUN2, ['1']);
    addPlan('other', SUN2, ['2'], { st: '200' });
    addMapping({ id: 'm1', type: 'setlist' });
    addMapping({ id: 'm2', type: 'setlist', serviceTypeId: '200' });
    addPlaylist('pl-m1');
    addPlaylist('pl-m2');
    sp.state.rateLimitNext = 4; // m1's first Spotify call exhausts its 429 retries
    const r = await syncAll(ctx, 'schedule', SYSTEM);
    expect(mapping('m1')).toMatchObject({ state: 'needs_attention', attentionReason: 'sync_error' });
    // m2 fails at once too: Spotify asked for a wait, so no request goes out until it is over.
    expect(mapping('m2')).toMatchObject({ state: 'needs_attention', attentionReason: 'sync_error' });
    expect(r.status).toBe('error');
    expect(items('m1')[0]!.error).toMatch(/rate limit/i);
    expect(sp.state.rateLimitNext).toBe(0);

    t += 5_000; // the wait is over
    await syncAll(ctx, 'schedule', SYSTEM);
    expect(mapping('m2')).toMatchObject({ state: 'ok' });
    expect(tracksOf('pl-m2')).toEqual([uri('2')]);
    expect(mapping('m1')).toMatchObject({ state: 'ok', attentionReason: null });
    expect(tracksOf('pl-m1')).toEqual([uri('1')]);
  });

  it('a PCO auth failure stops the run and marks mappings sync_error without touching Spotify', async () => {
    server.use(http.get(`${PCO_MOCK_BASE}/services/v2/service_types/:st/plans`, () => new HttpResponse(null, { status: 401 })));
    addMapping({ id: 'm1', type: 'setlist' });
    addMapping({ id: 'm2', type: 'songbook' });
    addPlaylist('pl-m1');
    addPlaylist('pl-m2');
    const r = await syncAll(ctx, 'schedule', SYSTEM);
    expect(r.status).toBe('error');
    expect(mapping('m1')).toMatchObject({ state: 'needs_attention', attentionReason: 'sync_error' });
    expect(mapping('m2')).toMatchObject({ state: 'needs_attention', attentionReason: 'sync_error' });
    expect(items('m2')).toEqual([]); // never attempted
    expect(sp.state.requests).toEqual([]);
  });

  it('stores the error kind on a failed item (Spotify 502 -> spotify_unavailable)', async () => {
    addPlan('p2', SUN2, ['1']);
    addMapping({ id: 'm1', type: 'setlist' });
    addPlaylist('pl-m1');
    server.use(http.get('https://api.spotify.com/*', () => new HttpResponse(null, { status: 502 })));
    await syncAll(ctx, 'schedule', SYSTEM);
    expect(items('m1')).toEqual([expect.objectContaining({ result: 'error', errorKind: 'spotify_unavailable' })]);
  });

  it('disabled mappings are not synced', async () => {
    addPlan('p2', SUN2, ['1']);
    addMapping({ id: 'm', type: 'setlist', enabled: false });
    addPlaylist('pl-m');
    expect((await syncAll(ctx, 'manual', SYSTEM)).results).toEqual([]);
    expect(tracksOf('pl-m')).toEqual([]);
  });
});

describe('mutex', () => {
  it('concurrent syncAll calls run once', async () => {
    addPlan('p2', SUN2, ['1']);
    addMapping({ id: 'm', type: 'setlist' });
    addPlaylist('pl-m');
    const a = syncAll(ctx, 'manual', SYSTEM);
    const b = syncAll(ctx, 'api', SYSTEM);
    expect(b).toBe(a);
    await Promise.all([a, b]);
    expect(db.select().from(syncRuns).all()).toHaveLength(1);
    expect(writes()).toHaveLength(1);
  });

  it('syncMapping queues behind a running syncAll', async () => {
    addPlan('p2', SUN2, ['1']);
    addMapping({ id: 'm', type: 'setlist' });
    addPlaylist('pl-m');
    const all = syncAll(ctx, 'schedule', SYSTEM);
    const one = syncMapping(ctx, 'm', 'manual', { kind: 'user', userId: 'u1' });
    const [, single] = await Promise.all([all, one]);
    expect(single).toMatchObject({ mappingId: 'm', result: 'unchanged' });
    expect(writes()).toHaveLength(1);
    expect(db.select().from(syncRuns).all()).toHaveLength(2);
  });
});

describe('track checks', () => {
  const sleeps = vi.fn(async (_ms: number) => {});
  const logs = vi.fn((_m: string) => {});
  const trackIdOf = (r: string) => r.split('/v1/tracks/')[1]!.split('?')[0]!;
  const lookups = () => sp.state.requests.filter((r) => r.includes('/v1/tracks/')).map(trackIdOf);
  const searches = () => sp.state.requests.filter((r) => r.includes('/v1/search'));
  const refreshDate = () => createSettings(db).get('trackRefreshDate');
  const at = (iso: string) => {
    clock = new Date(iso);
  };

  /** A ctx wired like services.syncCtx(): the track map comes from the stored cache and is saved at the end of a run. */
  function storeCtx(over: Partial<SyncCtx> = {}): SyncCtx {
    const base = makeCtx();
    const store = openTrackStore(db, base.settings, () => clock);
    return { ...base, trackCache: store.cache, saveTracks: store.save, sleep: sleeps, log: logs, ...over };
  }

  /** Songs with a stored manual match each to their (clean) track, in one setlist playlist. */
  function useTracks(ids: string[]) {
    addPlan('p2', SUN2, ids);
    addMapping({ id: 'm', type: 'setlist' });
    addPlaylist('pl-m');
    for (const id of ids) {
      db.insert(songMatches)
        .values({ id: `row-${id}`, pcoSongId: id, pcoArrangementId: '', source: 'manual', spotifyTrackId: tid(id), pcoLinkAtChoice: tid(id), updatedAt: clock })
        .run();
    }
  }
  /** Rewrites checkedAt of stored entries (keyed by track id). */
  const setChecked = (checked: Record<string, number>) => {
    const c = loadTrackCache(createSettings(db));
    for (const [id, when] of Object.entries(checked)) c.set(id, { ...c.get(id)!, checkedAt: when });
    db.$client
      .prepare("INSERT INTO settings (key, value_json) VALUES ('trackCache', ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json")
      .run(JSON.stringify(Object.fromEntries(c)));
  };

  beforeEach(() => {
    sleeps.mockClear();
    logs.mockClear();
  });

  describe('daytime syncs', () => {
    beforeEach(() => {
      createSettings(db).set('trackRefreshDate', '2026-12-09', SYSTEM); // today's overnight check is already done
    });

    it('a second scheduled sync with no Planning Center change makes no track lookups', async () => {
      addPlan('p2', SUN2, ['1', '2']);
      addMapping({ id: 'm', type: 'setlist' });
      addPlaylist('pl-m');
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      expect(lookups().sort()).toEqual([tid('1'), tid('2')]);

      const seen = sp.state.requests.length;
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      const later = sp.state.requests.slice(seen);
      expect(later.length).toBeGreaterThan(0); // the playlist is still read
      expect(later.every((r) => r.includes('/v1/playlists/'))).toBe(true);
      expect(lookups()).toHaveLength(2);
      expect(searches()).toHaveLength(0);
    });

    it('a new song is looked up straight away; the known ones are not', async () => {
      addPlan('p2', SUN2, ['1', '2']);
      addMapping({ id: 'm', type: 'setlist' });
      addPlaylist('pl-m');
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      setPlanSongs('p2', ['1', '2', '3']);
      sp.state.requests.length = 0;
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      expect(lookups()).toEqual([tid('3')]);
      expect(tracksOf('pl-m')).toEqual([uri('1'), uri('2'), uri('3')]);
    });

    it('a new song with no link is searched straight away', async () => {
      addPlan('p2', SUN2, ['1']);
      addMapping({ id: 'm', type: 'setlist' });
      addPlaylist('pl-m');
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      expect(searches()).toHaveLength(0);
      ensureSong('n', false);
      sp.state.catalog.push({ ...track('found'), name: 'Song n', artists: ['Band'] });
      setPlanSongs('p2', ['1', 'n'], false);
      pco.state.attachments.song['1'] = [
        { type: 'Attachment', id: 'att-1', attributes: { linked_url: `https://open.spotify.com/track/${tid('1')}` } },
      ];
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      expect(searches().length).toBeGreaterThan(0);
    });

    it('survives a restart: a new ctx reuses the stored tracks', async () => {
      addPlan('p2', SUN2, ['1', '2']);
      addMapping({ id: 'm', type: 'setlist' });
      addPlaylist('pl-m');
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      const fresh = storeCtx();
      expect([...fresh.trackCache.keys()].sort()).toEqual([tid('1'), tid('2')]);
      sp.state.requests.length = 0;
      await syncAll(fresh, 'schedule', SYSTEM);
      expect(lookups()).toEqual([]);
    });
  });

  describe('overnight check', () => {
    const IDS = ['1', '2', '3'];

    it('runs once a day, after 03:00 org time, for scheduled runs only', async () => {
      useTracks(IDS);
      await syncAll(storeCtx(), 'manual', SYSTEM); // fills the cache
      expect(lookups()).toHaveLength(3);

      at('2026-12-10T08:30:00Z'); // 02:30 in Chicago
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      expect(lookups()).toHaveLength(3);
      expect(refreshDate()).toBeNull();

      at('2026-12-10T09:30:00Z'); // 03:30
      await syncAll(storeCtx(), 'manual', SYSTEM);
      expect(lookups()).toHaveLength(3); // a person's sync does not run it
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      expect(lookups()).toHaveLength(6);
      expect(refreshDate()).toBe('2026-12-10'); // set although fewer than 150 were checked

      at('2026-12-10T10:30:00Z');
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      expect(lookups()).toHaveLength(6);

      at('2026-12-11T09:30:00Z'); // next local day
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      expect(lookups()).toHaveLength(9);
      expect(refreshDate()).toBe('2026-12-11');
    });

    it('goes by the org-local day, not the UTC day', async () => {
      useTracks(IDS);
      await syncAll(storeCtx(), 'manual', SYSTEM);
      at('2026-12-11T05:00:00Z'); // 23:00 on Dec 10 in Chicago
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      expect(refreshDate()).toBe('2026-12-10');
      at('2026-12-11T08:00:00Z'); // 02:00 on Dec 11 in Chicago: too early
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      expect(refreshDate()).toBe('2026-12-10');
    });

    it('re-checks the oldest first, stops at 150, spaces the requests, and records the new time', async () => {
      const ids = Array.from({ length: 160 }, (_, i) => `s${i}`);
      useTracks(ids);
      await syncAll(storeCtx(), 'manual', SYSTEM);
      const base = clock.getTime() - 10 * DAY;
      const checked = Object.fromEntries(ids.map((id, i) => [tid(id), base + ((i * 37) % 160) * 1000]));
      setChecked(checked);
      const expected = Object.keys(checked).sort((a, b) => checked[a]! - checked[b]!).slice(0, 150);

      at('2026-12-10T10:00:00Z');
      sp.state.requests.length = 0;
      sleeps.mockClear();
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      expect(lookups()).toEqual(expected);
      expect(sleeps).toHaveBeenCalledTimes(149);
      expect(sleeps.mock.calls.every((c) => c[0] === 1000)).toBe(true);
      const cache = loadTrackCache(createSettings(db));
      expect(cache.get(expected[0]!)!.checkedAt).toBe(clock.getTime());
      const left = Object.keys(checked).filter((id) => !expected.includes(id));
      expect(left).toHaveLength(10);
      expect(cache.get(left[0]!)!.checkedAt).toBe(checked[left[0]!]);
      expect(refreshDate()).toBe('2026-12-10');
    });

    it('stops on a rate limit, keeps what it checked, leaves the date unset, and the sync still runs', async () => {
      const ids = ['1', '2', '3', '4', '5'];
      useTracks(ids);
      await syncAll(storeCtx(), 'manual', SYSTEM);
      const old = clock.getTime() - 5 * DAY;
      setChecked(Object.fromEntries(ids.map((id, i) => [tid(id), old + i * 1000])));

      at('2026-12-10T10:00:00Z');
      const real = plainSpotify();
      let n = 0;
      const limited: SpotifyClient = {
        ...real,
        getTracks: async (found) => {
          if (++n > 2) throw new SpotifyUnavailableError('rate limited', { retryAfterMs: 3_600_000 });
          return real.getTracks(found);
        },
      };
      const summary = await syncAll(storeCtx({ spotify: limited }), 'schedule', SYSTEM);
      expect(summary.status).toBe('ok');
      expect(summary.results[0]).toMatchObject({ result: 'unchanged' });
      expect(refreshDate()).toBeNull();
      const cache = loadTrackCache(createSettings(db));
      expect(cache.get(tid('1'))!.checkedAt).toBe(clock.getTime());
      expect(cache.get(tid('2'))!.checkedAt).toBe(clock.getTime());
      expect(cache.get(tid('3'))!.checkedAt).toBe(old + 2000);

      at('2026-12-10T11:00:00Z'); // next hour: carries on with the oldest left
      sp.state.requests.length = 0;
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      expect(lookups()).toEqual([tid('3'), tid('4'), tid('5')]);
      expect(refreshDate()).toBe('2026-12-10');
    });

    it('also re-checks tracks a sync served through a Planning Center link, but not search candidates', async () => {
      addPlan('p2', SUN2, ['1']); // linked song: no match row
      addMapping({ id: 'm', type: 'setlist' });
      addPlaylist('pl-m');
      await syncAll(storeCtx(), 'manual', SYSTEM);
      const cache = loadTrackCache(createSettings(db));
      expect(cache.get(tid('1'))?.usedAt).toBe(clock.getTime());
      setChecked({ [tid('1')]: clock.getTime() - 5 * DAY });
      db.$client
        .prepare("UPDATE settings SET value_json = json_insert(value_json, '$.cand', json(?)) WHERE key = 'trackCache'")
        .run(JSON.stringify({ track: track('cand'), checkedAt: 1 }));
      sp.state.catalog.push(track('cand'));

      at('2026-12-10T10:00:00Z');
      sp.state.requests.length = 0;
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      expect(lookups()).toEqual([tid('1')]);
    });

    it('the 150 cap is for the night: what earlier runs refreshed today counts against it', async () => {
      const ids = Array.from({ length: 160 }, (_, i) => `s${i}`);
      useTracks(ids);
      await syncAll(storeCtx(), 'manual', SYSTEM);
      at('2026-12-10T10:00:00Z');
      const base = clock.getTime() - 10 * DAY;
      const checked = Object.fromEntries(ids.map((id, i) => [tid(id), i < 100 ? clock.getTime() - 1000 : base + i * 1000]));
      setChecked(checked);
      sp.state.requests.length = 0;
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      expect(lookups()).toEqual(ids.slice(100, 150).map(tid)); // 150 - 100 already done today
      expect(refreshDate()).toBe('2026-12-10');
    });

    it('a 404 during the check keeps the cached good track and its old checkedAt', async () => {
      useTracks(IDS);
      await syncAll(storeCtx(), 'manual', SYSTEM);
      const old = clock.getTime() - 5 * DAY;
      setChecked(Object.fromEntries(IDS.map((id) => [tid(id), old])));
      const real = plainSpotify();
      const gone: SpotifyClient = { ...real, getTracks: async (found) => (found[0] === tid('2') ? [] : real.getTracks(found)) }; // Spotify answers 404 for t2
      at('2026-12-10T10:00:00Z');
      await syncAll(storeCtx({ spotify: gone }), 'schedule', SYSTEM);
      const cache = loadTrackCache(createSettings(db));
      expect(cache.get(tid('2'))).toMatchObject({ checkedAt: old, track: { id: tid('2') } });
      expect(cache.get(tid('1'))!.checkedAt).toBe(clock.getTime());
    });

    it('a track that turned explicit is updated, no longer used, and the song is flagged', async () => {
      ensureSong('x', false);
      addPlan('p2', SUN2, ['c', 'x']);
      sp.state.catalog.push({ ...track('man'), name: 'Manual pick' });
      db.insert(songMatches)
        .values({ id: 'row-x', pcoSongId: 'x', pcoArrangementId: '', source: 'manual', spotifyTrackId: 'man', updatedAt: clock })
        .run();
      addMapping({ id: 'm', type: 'setlist' });
      addPlaylist('pl-m');
      createSettings(db).set('trackRefreshDate', '2026-12-09', SYSTEM);
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      expect(tracksOf('pl-m')).toEqual([uri('c'), 'spotify:track:man']);

      sp.state.catalog = sp.state.catalog.map((t) => (t.id === 'man' ? { ...t, explicit: true } : t));
      at('2026-12-10T10:00:00Z');
      await syncAll(storeCtx(), 'schedule', SYSTEM);
      expect(loadTrackCache(createSettings(db)).get('man')!.track!.explicit).toBe(true);
      expect(tracksOf('pl-m')).toEqual([uri('c')]);
      expect(listNeedsReview(db).find((r) => r.songId === 'x')).toMatchObject({ reason: 'explicit' });
    });
  });

  describe('request counting', () => {
    it('puts spotifyRequests in the sync.run audit entry and logs one line', async () => {
      addPlan('p2', SUN2, ['1', '2']);
      addMapping({ id: 'm', type: 'setlist' });
      addPlaylist('pl-m');
      createSettings(db).set('trackRefreshDate', '2026-12-09', SYSTEM);
      const before = sp.state.requests.length;
      const summary = await syncAll(storeCtx(), 'schedule', SYSTEM);
      const made = sp.state.requests.length - before;
      expect(made).toBeGreaterThan(0);
      const entry = audits('sync.run').find((a) => a.targetId === summary.runId)!;
      expect(entry.after).toMatchObject({ spotifyRequests: made });
      expect(logs).toHaveBeenCalledWith(`Sync finished: ${made} Spotify requests`);
    });
  });
});
