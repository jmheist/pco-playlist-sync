import { describe, expect, it } from 'vitest';
import { plansSummary, setlistSummary, shortDay, songbookSummary } from '../../src/web/planSummary';
import type { Plan } from '../../src/web/api';

const plan = (id: string, title: string | null, start: string): Plan => ({
  id,
  serviceTypeId: 'st1',
  title,
  firstTimeStart: start,
  lastTimeEnd: new Date(new Date(start).getTime() + 2 * 3_600_000).toISOString(),
  songCount: 4,
});
const input = (extra = {}) => ({ skippedPlanIds: [] as string[], playlistWords: [] as string[], globalWords: [] as string[], pinnedPlanId: null, ...extra });
const members = plan('a', "Member's Event", '2099-12-20T15:00:00.000Z');
const advent = plan('b', 'Advent 4', '2099-12-27T15:00:00.000Z');

describe('shortDay', () => {
  it('formats a YYYY-MM-DD in UTC and a Date in the viewer zone, with the same options', () => {
    const opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' };
    expect(shortDay('2026-12-13')).toBe(new Date('2026-12-13T00:00:00Z').toLocaleDateString(undefined, { ...opts, timeZone: 'UTC' }));
    const d = new Date('2026-12-13T15:00:00Z');
    expect(shortDay(d)).toBe(d.toLocaleDateString(undefined, opts));
    expect(shortDay(d.toISOString())).toBe(shortDay(d));
  });
});

describe('setlistSummary', () => {
  it('names the next unskipped plan and counts skipped ones', () => {
    expect(setlistSummary({ upcoming: [members, advent], input: input({ globalWords: ['member'] }) })).toBe(
      `Next: ${shortDay(advent.firstTimeStart)} · Advent 4 · 1 plan skipped`,
    );
  });
  it('omits the title when there is none', () => {
    expect(setlistSummary({ upcoming: [plan('c', null, '2099-12-27T15:00:00.000Z')], input: input() })).toBe(`Next: ${shortDay('2099-12-27T15:00:00.000Z')}`);
  });
  it('says Pinned when the pinned plan is next', () => {
    expect(setlistSummary({ upcoming: [members, advent], input: input({ pinnedPlanId: 'b' }) })).toBe(
      `Next: ${shortDay(advent.firstTimeStart)} · Advent 4 · Pinned`,
    );
  });
  it('says there are no upcoming plans when all are skipped', () => {
    expect(setlistSummary({ upcoming: [members, advent], input: input({ skippedPlanIds: ['a', 'b'] }) })).toBe('No upcoming plans · 2 plans skipped');
  });
  it('says No upcoming plans for an empty list', () => {
    expect(setlistSummary({ upcoming: [], input: input() })).toBe('No upcoming plans');
  });
});

describe('songbookSummary', () => {
  it('counts plans and skipped ones', () => {
    const plans = Array.from({ length: 14 }, (_, i) => plan(`p${i}`, `Plan ${i}`, '2099-12-27T15:00:00.000Z'));
    expect(songbookSummary({ plans, input: input({ skippedPlanIds: ['p0', 'p1'] }) })).toBe('12 plans in this songbook · 2 skipped');
    expect(songbookSummary({ plans: plans.slice(0, 1), input: input() })).toBe('1 plan in this songbook');
  });
});

describe('plansSummary', () => {
  const ref = (date: string) => ({ id: date, title: null, date });
  it('gives the count and the date range', () => {
    const refs = ['2026-12-06', '2026-12-13', '2026-12-20', '2026-12-27'].map(ref);
    expect(plansSummary(refs)).toBe(`4 plans · ${shortDay('2026-12-06')} – ${shortDay('2026-12-27')}`);
  });
  it('gives one date for one plan or equal dates, and nothing for none', () => {
    expect(plansSummary([ref('2026-12-06')])).toBe(`1 plan · ${shortDay('2026-12-06')}`);
    expect(plansSummary([ref('2026-12-06'), ref('2026-12-06')])).toBe(`2 plans · ${shortDay('2026-12-06')}`);
    expect(plansSummary([])).toBe('');
  });
});
