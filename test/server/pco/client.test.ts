import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { setupServer } from 'msw/node';
import { createPcoHttp, type JsonApiResource } from '../../../src/server/pco/http.js';
import { createPcoClient, classifyLink } from '../../../src/server/pco/client.js';
import { createPcoMock } from '../../mocks/pco.js';

const mock = createPcoMock();
const server = setupServer(...mock.handlers);
const client = createPcoClient(createPcoHttp({ appId: 'a', secret: 'b' }));
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => mock.reset());
afterAll(() => server.close());

const range = { from: new Date('2025-12-01T00:00:00Z'), to: new Date('2025-12-31T00:00:00Z') };

describe('PcoClient', () => {
  it('reads organization and service types', async () => {
    expect(await client.getOrganization()).toEqual({ id: '1', name: 'Riverside Example Church', timeZone: 'America/Chicago' });
    expect(await client.listServiceTypes()).toEqual([
      { id: '100', name: 'Sunday Morning' },
      { id: '101', name: 'Wednesday Night' },
    ]);
  });

  it('plan with 2 times: first start is the service start, last end is the service end; songCount counts songs', async () => {
    const plan = await client.getPlan('100', '5002');
    expect(plan).toEqual({
      id: '5002',
      serviceTypeId: '100',
      title: 'Advent 2',
      firstTimeStart: new Date('2025-12-14T15:30:00Z'),
      lastTimeEnd: new Date('2025-12-14T17:00:00Z'),
      songCount: 3,
    });
  });

  it('uses the later service time end and ignores non-service times', async () => {
    mock.state.planTimes['5002'] = [
      ...mock.state.planTimes['5002']!,
      { type: 'PlanTime', id: '7003', attributes: { time_type: 'service', starts_at: '2025-12-14T18:00:00Z', ends_at: '2025-12-14T19:30:00Z' } },
    ];
    const plan = await client.getPlan('100', '5002');
    expect(plan.firstTimeStart).toEqual(new Date('2025-12-14T15:30:00Z'));
    expect(plan.lastTimeEnd).toEqual(new Date('2025-12-14T19:30:00Z'));
  });

  it('falls back to sort_date when there are no service times', async () => {
    const plan = await client.getPlan('100', '5003');
    expect(plan.firstTimeStart).toEqual(new Date('2025-12-21T15:00:00Z'));
    expect(plan.lastTimeEnd).toEqual(new Date('2025-12-21T15:00:00Z'));
    expect(plan.title).toBeNull();
    expect(plan.songCount).toBe(0);
  });

  it('listPlans filters to the range and sorts ascending', async () => {
    const plans = await client.listPlans('100', { from: new Date('2025-12-10T00:00:00Z'), to: new Date('2025-12-20T00:00:00Z') });
    expect(plans.map((p) => p.id)).toEqual(['5002']);
    const all = await client.listPlans('100', range);
    expect(all.map((p) => p.id)).toEqual(['5001', '5002', '5003']);
  });

  it('listPlans pages through results', async () => {
    const many: JsonApiResource[] = Array.from({ length: 120 }, (_, i) => ({
      type: 'Plan',
      id: String(8000 + i),
      attributes: { title: `P${i}`, sort_date: new Date(Date.UTC(2025, 11, 1 + (i % 28), 10 + Math.floor(i / 28))).toISOString() },
    }));
    mock.state.plans['101'] = many;
    const plans = await client.listPlans('101', range);
    expect(plans).toHaveLength(120);
    expect(plans[0]!.firstTimeStart.getTime()).toBeLessThanOrEqual(plans[119]!.firstTimeStart.getTime());
  });

  it('listPlans requests filter=after with from minus one day', async () => {
    mock.state.requests.length = 0;
    await client.listPlans('100', range);
    const planReq = mock.state.requests.map((u) => new URL(u)).find((u) => u.pathname.endsWith('/service_types/100/plans'))!;
    expect(planReq.searchParams.get('filter')).toBe('after');
    expect(planReq.searchParams.get('after')).toBe('2025-11-30T00:00:00.000Z');
  });

  it('listPlans finds all in-range plans regardless of server ordering and excludes out-of-range', async () => {
    mock.state.plans['101'] = ['2025-12-02', '2025-12-30', '2026-03-01', '2025-11-29'].map((d, i) => ({
      type: 'Plan',
      id: String(9000 + i),
      attributes: { title: d, sort_date: `${d}T15:00:00Z` },
    }));
    const plans = await client.listPlans('101', range);
    expect(plans.map((p) => p.title)).toEqual(['2025-12-02', '2025-12-30']);
  });

  it('getPlanSongs follows pages and merges included resources split across them', async () => {
    const filler: JsonApiResource[] = Array.from({ length: 99 }, (_, i) => ({
      type: 'Item', id: String(100 + i), attributes: { sequence: 10 + i, title: 'h', item_type: 'header' },
    }));
    const rel = (type: string, id: string) => ({ data: { type, id } });
    mock.state.items['5002'] = [
      { type: 'Item', id: '1', attributes: { sequence: 1, item_type: 'song' }, relationships: { song: rel('Song', '300'), arrangement: rel('Arrangement', '400'), key: rel('Key', '500') } },
      ...filler,
      { type: 'Item', id: '2', attributes: { sequence: 200, item_type: 'song' }, relationships: { song: rel('Song', '301'), arrangement: { data: null }, key: { data: null } } },
    ];
    const songs = await client.getPlanSongs('100', '5002');
    expect(songs.map((s) => [s.itemId, s.title])).toEqual([['1', 'O Come, O Come, Emmanuel'], ['2', 'Joy to the World']]);
    expect(songs[0]!.key).toBe('Em');
  });

  it('getPlanSongs returns songs in sequence order with arrangement fields; headers/items excluded', async () => {
    const songs = await client.getPlanSongs('100', '5002');
    expect(songs.map((s) => s.itemId)).toEqual(['9002', '9004', '9005']);
    expect(songs.map((s) => s.sequence)).toEqual([2, 4, 5]);
    expect(songs[0]).toMatchObject({
      songId: '300',
      arrangementId: '400',
      title: 'O Come, O Come, Emmanuel',
      author: 'John Mason Neale',
      ccli: '1234567',
      arrangementName: 'Example Arrangement',
      key: 'Em',
      bpm: 72,
    });
  });

  it('collects arrangement links first, then song links', async () => {
    const [first] = await client.getPlanSongs('100', '5002');
    expect(first!.links).toEqual([
      { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', kind: 'youtube', source: 'arrangement' },
      { url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', kind: 'spotify', source: 'song' },
    ]);
  });

  it('spotify link on an arrangement is classified spotify with source arrangement', async () => {
    mock.state.attachments.arrangement['300/400'] = [
      { type: 'Attachment', id: '1', attributes: { url: 'https://open.spotify.com/track/abc', linked_url: null } },
    ];
    const [first] = await client.getPlanSongs('100', '5002');
    expect(first!.links[0]).toEqual({ url: 'https://open.spotify.com/track/abc', kind: 'spotify', source: 'arrangement' });
  });

  it('item with no arrangement has arrangementId null and no key/bpm', async () => {
    const songs = await client.getPlanSongs('100', '5002');
    expect(songs[1]).toMatchObject({ songId: '301', arrangementId: null, arrangementName: null, key: null, bpm: null, author: null, ccli: null });
  });

  it('skips song items with no song relationship', async () => {
    mock.state.items['5002'] = [
      ...mock.state.items['5002']!,
      { type: 'Item', id: '9099', attributes: { sequence: 6, title: 'Orphan', item_type: 'song' } },
    ];
    expect((await client.getPlanSongs('100', '5002')).map((s) => s.itemId)).toEqual(['9002', '9004', '9005']);
  });

  it('de-duplicates identical URLs', async () => {
    mock.state.attachments.arrangement['300/400'] = [
      { type: 'Attachment', id: '1', attributes: { url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC' } },
    ];
    const [first] = await client.getPlanSongs('100', '5002');
    expect(first!.links).toEqual([{ url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', kind: 'spotify', source: 'arrangement' }]);
  });

  it('only issues GET requests', async () => {
    await client.getPlanSongs('100', '5002');
    mock.assertNoWrites();
  });
});

describe('classifyLink', () => {
  it.each([
    ['https://open.spotify.com/track/1', 'spotify'],
    ['spotify:track:1', 'spotify'],
    ['https://youtu.be/x', 'youtube'],
    ['https://m.youtube.com/watch?v=x', 'youtube'],
    ['https://music.apple.com/us/album/x', 'apple_music'],
    ['https://example.com/a.mp3', 'other'],
    ['not a url', 'other'],
  ])('%s -> %s', (url, kind) => expect(classifyLink(url)).toBe(kind));
});
