import { describe, expect, it } from 'vitest';
import type { PlanSummary } from '../../../src/shared/types.js';
import { decideSetlist, type SetlistInput } from '../../../src/server/planning/setlist.js';

const CHI = 'America/Chicago';

function plan(id: string, start: string, end: string, songCount = 5): PlanSummary {
  return {
    id,
    serviceTypeId: 'st1',
    title: null,
    firstTimeStart: new Date(start),
    lastTimeEnd: new Date(end),
    songCount,
  };
}

// Sundays in Chicago (CST, UTC-6): 11:00-12:00 local = 17:00-18:00Z
const wk1 = plan('p1', '2026-12-06T15:00:00Z', '2026-12-06T18:00:00Z');
const wk2 = plan('p2', '2026-12-13T15:00:00Z', '2026-12-13T18:00:00Z');

function input(over: Partial<SetlistInput> = {}): SetlistInput {
  return {
    plans: [wk1, wk2],
    now: new Date('2026-12-06T16:00:00Z'),
    timeZone: CHI,
    pinnedPlanId: null,
    chosenPlanIdForDuplicates: null,
    currentPlanId: null,
    ...over,
  };
}

describe('decideSetlist', () => {
  it('rolls after last service time ends', () => {
    // 12:01 local = 18:01Z
    const d = decideSetlist(input({ now: new Date('2026-12-06T18:01:00Z'), currentPlanId: 'p1' }));
    expect(d).toEqual({ kind: 'use', planId: 'p2', releasePin: false });
  });

  it('stays on current plan during service', () => {
    // 11:30 local = 17:30Z
    const d = decideSetlist(input({ now: new Date('2026-12-06T17:30:00Z'), currentPlanId: 'p1' }));
    expect(d).toEqual({ kind: 'use', planId: 'p1', releasePin: false });
  });

  it('pin wins over rolling', () => {
    const d = decideSetlist(input({ pinnedPlanId: 'p2' }));
    expect(d).toEqual({ kind: 'use', planId: 'p2', releasePin: false });
  });

  it('pin auto-releases after pinned plan ends', () => {
    const d = decideSetlist(
      input({ pinnedPlanId: 'p1', now: new Date('2026-12-06T18:01:00Z'), currentPlanId: 'p1' }),
    );
    expect(d).toEqual({ kind: 'use', planId: 'p2', releasePin: true });
  });

  it('released pin carries releasePin on keep decisions too', () => {
    const d = decideSetlist(
      input({ plans: [wk1], pinnedPlanId: 'p1', now: new Date('2026-12-06T18:01:00Z') }),
    );
    expect(d).toEqual({ kind: 'keep', reason: 'no_upcoming', releasePin: true });
  });

  it('pin missing from the plan list is released', () => {
    expect(decideSetlist(input({ pinnedPlanId: 'gone' }))).toEqual({
      kind: 'use',
      planId: 'p1',
      releasePin: true,
    });
    expect(decideSetlist(input({ plans: [], pinnedPlanId: 'gone' }))).toEqual({
      kind: 'keep',
      reason: 'no_upcoming',
      releasePin: true,
    });
  });

  it('pinned plan with no songs waits unless already current', () => {
    const empty = plan('p2', wk2.firstTimeStart.toISOString(), wk2.lastTimeEnd.toISOString(), 0);
    expect(decideSetlist(input({ plans: [wk1, empty], pinnedPlanId: 'p2', currentPlanId: 'p1' }))).toEqual({
      kind: 'keep',
      reason: 'waiting_for_songs',
      waitingForPlanId: 'p2',
    });
    expect(decideSetlist(input({ plans: [wk1, empty], pinnedPlanId: 'p2', currentPlanId: 'p2' }))).toEqual({
      kind: 'use',
      planId: 'p2',
      releasePin: false,
    });
  });

  it('pin skips the duplicate check', () => {
    const a = plan('a', '2026-12-13T15:00:00Z', '2026-12-13T16:00:00Z');
    const b = plan('b', '2026-12-13T17:00:00Z', '2026-12-13T18:00:00Z');
    expect(decideSetlist(input({ plans: [a, b], pinnedPlanId: 'b' }))).toEqual({
      kind: 'use',
      planId: 'b',
      releasePin: false,
    });
  });

  describe('duplicates', () => {
    const a = plan('a', '2026-12-13T15:00:00Z', '2026-12-13T16:00:00Z');
    const b = plan('b', '2026-12-13T23:00:00Z', '2026-12-14T00:00:00Z');

    it('two plans same local day → choose_plan with both ids', () => {
      expect(decideSetlist(input({ plans: [a, b] }))).toEqual({
        kind: 'keep',
        reason: 'choose_plan',
        candidatePlanIds: ['a', 'b'],
      });
    });

    it('chosen duplicate is used', () => {
      expect(decideSetlist(input({ plans: [a, b], chosenPlanIdForDuplicates: 'b' }))).toEqual({
        kind: 'use',
        planId: 'b',
        releasePin: false,
      });
    });

    it('chosen id not in the group → choose_plan', () => {
      expect(decideSetlist(input({ plans: [a, b], chosenPlanIdForDuplicates: 'zzz' }))).toMatchObject({
        kind: 'keep',
        reason: 'choose_plan',
      });
    });
  });

  it('plans on different days are not duplicates', () => {
    const d = decideSetlist(input({ now: new Date('2026-12-01T00:00:00Z') }));
    expect(d).toEqual({ kind: 'use', planId: 'p1', releasePin: false });
  });

  it('duplicate check uses org time zone', () => {
    // 23:30Z and 00:30Z(+1d): same day in Chicago (17:30 / 18:30 CST), different days in London
    const a = plan('a', '2026-12-13T23:30:00Z', '2026-12-14T00:15:00Z');
    const b = plan('b', '2026-12-14T00:30:00Z', '2026-12-14T01:15:00Z');
    const now = new Date('2026-12-10T00:00:00Z');
    expect(decideSetlist(input({ plans: [a, b], now, timeZone: 'America/Chicago' }))).toEqual({
      kind: 'keep',
      reason: 'choose_plan',
      candidatePlanIds: ['a', 'b'],
    });
    expect(decideSetlist(input({ plans: [a, b], now, timeZone: 'Europe/London' }))).toEqual({
      kind: 'use',
      planId: 'a',
      releasePin: false,
    });
  });

  it('DST weekend rollover uses absolute instants', () => {
    // US spring forward 2027-03-14 at 08:00Z (2am CST -> 3am CDT).
    // 03-07 service: 11:00-12:00 CST (UTC-6) = 17:00-18:00Z.
    // 03-14 service: 11:00-12:00 CDT (UTC-5) = 16:00-17:00Z.
    const before = plan('before', '2027-03-07T17:00:00Z', '2027-03-07T18:00:00Z');
    const after = plan('after', '2027-03-14T16:00:00Z', '2027-03-14T17:00:00Z');
    const base = { plans: [before, after], currentPlanId: 'before' };
    expect(decideSetlist(input({ ...base, now: new Date('2027-03-07T17:59:00Z') }))).toMatchObject({
      kind: 'use',
      planId: 'before',
    });
    expect(decideSetlist(input({ ...base, now: new Date('2027-03-07T18:01:00Z') }))).toMatchObject({
      kind: 'use',
      planId: 'after',
    });
  });

  it('duplicate detection applies DST offset for the plan instant', () => {
    const after = plan('after', '2027-03-14T16:00:00Z', '2027-03-14T17:00:00Z');
    // 03-15 05:30Z is 00:30 CDT on 03-15 (a fixed UTC-6 would wrongly say 23:30 on 03-14).
    const nextDay = plan('nextDay', '2027-03-15T05:30:00Z', '2027-03-15T06:30:00Z');
    expect(
      decideSetlist(input({ plans: [after, nextDay], now: new Date('2027-03-14T00:00:00Z') })),
    ).toEqual({ kind: 'use', planId: 'after', releasePin: false });
    // 03-14 05:30Z is 23:30 CST on 03-13 (a fixed UTC-5 would wrongly say 00:30 on 03-14).
    const prevDay = plan('prevDay', '2027-03-14T05:30:00Z', '2027-03-14T06:30:00Z');
    expect(
      decideSetlist(input({ plans: [prevDay, after], now: new Date('2027-03-13T00:00:00Z') })),
    ).toEqual({ kind: 'use', planId: 'prevDay', releasePin: false });
    // 03-14 06:30Z is 00:30 CST on 03-14: same local day as the 03-14 service.
    const sameDay = plan('sameDay', '2027-03-14T06:30:00Z', '2027-03-14T07:30:00Z');
    expect(
      decideSetlist(input({ plans: [sameDay, after], now: new Date('2027-03-13T00:00:00Z') })),
    ).toMatchObject({ kind: 'keep', reason: 'choose_plan', candidatePlanIds: ['sameDay', 'after'] });
  });

  it('rolls exactly at lastTimeEnd', () => {
    const d = decideSetlist(input({ now: wk1.lastTimeEnd, currentPlanId: 'p1' }));
    expect(d).toEqual({ kind: 'use', planId: 'p2', releasePin: false });
  });

  it('pin is released when the pinned plan ends exactly now', () => {
    const d = decideSetlist(input({ pinnedPlanId: 'p1', now: wk1.lastTimeEnd, currentPlanId: 'p1' }));
    expect(d).toEqual({ kind: 'use', planId: 'p2', releasePin: true });
  });

  it('next plan empty keeps previous (waiting_for_songs)', () => {
    const empty = plan('p2', wk2.firstTimeStart.toISOString(), wk2.lastTimeEnd.toISOString(), 0);
    const d = decideSetlist(
      input({ plans: [wk1, empty], now: new Date('2026-12-06T18:01:00Z'), currentPlanId: 'p1' }),
    );
    expect(d).toEqual({ kind: 'keep', reason: 'waiting_for_songs', waitingForPlanId: 'p2' });
  });

  it('empty plan with no current plan waits too', () => {
    const empty = plan('p2', wk2.firstTimeStart.toISOString(), wk2.lastTimeEnd.toISOString(), 0);
    const d = decideSetlist(input({ plans: [empty], currentPlanId: null }));
    expect(d).toMatchObject({ kind: 'keep', reason: 'waiting_for_songs', waitingForPlanId: 'p2' });
  });

  it('chosen plan that is current with 0 songs is used', () => {
    const empty = plan('p2', wk2.firstTimeStart.toISOString(), wk2.lastTimeEnd.toISOString(), 0);
    const d = decideSetlist(input({ plans: [empty], currentPlanId: 'p2' }));
    expect(d).toEqual({ kind: 'use', planId: 'p2', releasePin: false });
  });

  it('no future plans → no_upcoming', () => {
    expect(decideSetlist(input({ plans: [wk1], now: new Date('2026-12-07T00:00:00Z') }))).toEqual({
      kind: 'keep',
      reason: 'no_upcoming',
    });
    expect(decideSetlist(input({ plans: [] }))).toEqual({ kind: 'keep', reason: 'no_upcoming' });
  });

  it('sorts unsorted input defensively', () => {
    const d = decideSetlist(input({ plans: [wk2, wk1], now: new Date('2026-12-01T00:00:00Z') }));
    expect(d).toMatchObject({ kind: 'use', planId: 'p1' });
  });
});
