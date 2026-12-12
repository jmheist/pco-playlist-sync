import { describe, expect, it } from 'vitest';
import type { PlanSummary } from '../../../src/shared/types.js';
import { decidePlanPlaylist, decidePlansPlaylist } from '../../../src/server/planning/planPlaylist.js';

function plan(songCount: number): PlanSummary {
  return {
    id: 'p',
    serviceTypeId: 'st',
    title: null,
    firstTimeStart: new Date('2026-12-13T15:00:00Z'),
    lastTimeEnd: new Date('2026-12-13T18:00:00Z'),
    songCount,
  };
}

describe('decidePlanPlaylist', () => {
  const before = new Date('2026-12-10T00:00:00Z');
  it('future with songs → sync', () => {
    expect(decidePlanPlaylist(plan(3), before)).toEqual({ kind: 'sync' });
  });
  it('future with 0 songs → keep_empty', () => {
    expect(decidePlanPlaylist(plan(0), before)).toEqual({ kind: 'keep_empty' });
  });
  it('ended → freeze', () => {
    expect(decidePlanPlaylist(plan(3), new Date('2026-12-13T18:00:00Z'))).toEqual({ kind: 'freeze' });
    expect(decidePlanPlaylist(plan(0), new Date('2026-12-14T00:00:00Z'))).toEqual({ kind: 'freeze' });
  });
});

describe('decidePlansPlaylist', () => {
  const at = (id: string, start: string, end: string, songCount = 2): PlanSummary => ({
    id, serviceTypeId: 'st', title: null, firstTimeStart: new Date(start), lastTimeEnd: new Date(end), songCount,
  });
  const p1 = at('p1', '2026-12-13T15:00:00Z', '2026-12-13T18:00:00Z');
  const p2 = at('p2', '2026-12-20T15:00:00Z', '2026-12-20T18:00:00Z');
  it('empty list → keep_empty', () => {
    expect(decidePlansPlaylist([], new Date('2026-12-10T00:00:00Z'))).toEqual({ kind: 'keep_empty' });
  });
  it('first ended, second not → sync', () => {
    expect(decidePlansPlaylist([p1, p2], new Date('2026-12-14T00:00:00Z'))).toEqual({ kind: 'sync' });
  });
  it('all ended → freeze', () => {
    expect(decidePlansPlaylist([p1, p2], new Date('2026-12-21T00:00:00Z'))).toEqual({ kind: 'freeze' });
  });
  it('every plan empty → keep_empty', () => {
    expect(decidePlansPlaylist([{ ...p1, songCount: 0 }, { ...p2, songCount: 0 }], new Date('2026-12-10T00:00:00Z'))).toEqual({ kind: 'keep_empty' });
  });
});
