import { describe, expect, it } from 'vitest';
import type { PlanSummary } from '../../../src/shared/types.js';
import {
  orderSongbookTracks,
  songbookPlans,
  songbookRange,
} from '../../../src/server/planning/songbook.js';

const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
const now = new Date('2026-12-11T12:00:00Z');

function plan(id: string, start: Date): PlanSummary {
  return {
    id,
    serviceTypeId: 'st1',
    title: null,
    firstTimeStart: start,
    lastTimeEnd: new Date(start.getTime() + 3600_000),
    songCount: 4,
  };
}
const at = (offsetMs: number) => new Date(now.getTime() + offsetMs);

describe('songbookRange', () => {
  it('spans exact 7x24h weeks back and ahead', () => {
    const { from, to } = songbookRange(now, 8, 4);
    expect(from.getTime()).toBe(now.getTime() - 8 * WEEK);
    expect(to.getTime()).toBe(now.getTime() + 4 * WEEK);
  });

  it('allows zero weeks', () => {
    const { from, to } = songbookRange(now, 0, 0);
    expect(from.getTime()).toBe(now.getTime());
    expect(to.getTime()).toBe(now.getTime());
  });

  it.each([
    [-1, 4],
    [8, -1],
    [1.5, 4],
    [8, 0.5],
    [Number.NaN, 4],
    [8, Number.POSITIVE_INFINITY],
  ])('rejects invalid weeks (%s, %s)', (b, a) => {
    expect(() => songbookRange(now, b, a)).toThrow(RangeError);
  });
});

describe('songbookPlans', () => {
  it('includes a plan exactly 8 weeks back and excludes 8 weeks + 1 day back', () => {
    const exact = plan('exact', at(-8 * WEEK));
    const tooOld = plan('old', at(-8 * WEEK - DAY));
    const result = songbookPlans([tooOld, exact], now, 8, 4);
    expect(result.map((p) => p.id)).toEqual(['exact']);
  });

  it('includes a plan exactly 4 weeks ahead and excludes 4 weeks + 1 day ahead', () => {
    const exact = plan('exact', at(4 * WEEK));
    const tooFar = plan('far', at(4 * WEEK + DAY));
    expect(songbookPlans([tooFar, exact], now, 8, 4).map((p) => p.id)).toEqual(['exact']);
  });

  it('sorts newest first', () => {
    const a = plan('a', at(-2 * WEEK));
    const b = plan('b', at(WEEK));
    const c = plan('c', at(-5 * WEEK));
    expect(songbookPlans([a, c, b], now, 8, 4).map((p) => p.id)).toEqual(['b', 'a', 'c']);
  });

  it('breaks ties by id descending', () => {
    const t = at(-WEEK);
    const result = songbookPlans([plan('1', t), plan('3', t), plan('2', t)], now, 8, 4);
    expect(result.map((p) => p.id)).toEqual(['3', '2', '1']);
  });

  it('does not mutate the input', () => {
    const input = [plan('a', at(-2 * WEEK)), plan('b', at(WEEK))];
    const copy = [...input];
    songbookPlans(input, now, 8, 4);
    expect(input).toEqual(copy);
  });

  it('rejects invalid weeks', () => {
    expect(() => songbookPlans([], now, -1, 4)).toThrow(RangeError);
  });
});

describe('orderSongbookTracks', () => {
  it('concatenates in plan order keeping each plan track order', () => {
    expect(
      orderSongbookTracks([
        { planId: 'new', trackIds: ['t3', 't1'] },
        { planId: 'old', trackIds: ['t2'] },
      ]),
    ).toEqual(['t3', 't1', 't2']);
  });

  it('lists a duplicate once at its first (newest) position', () => {
    expect(
      orderSongbookTracks([
        { planId: 'new', trackIds: ['a', 'b'] },
        { planId: 'old', trackIds: ['c', 'a', 'd'] },
      ]),
    ).toEqual(['a', 'b', 'c', 'd']);
  });

  it('dedupes within a single plan (reprise)', () => {
    expect(orderSongbookTracks([{ planId: 'p', trackIds: ['a', 'b', 'a'] }])).toEqual(['a', 'b']);
  });

  it('skips nulls', () => {
    expect(orderSongbookTracks([{ planId: 'p', trackIds: [null, 'a', null, 'b'] }])).toEqual([
      'a',
      'b',
    ]);
  });

  it('returns empty for no plans', () => {
    expect(orderSongbookTracks([])).toEqual([]);
  });
});
