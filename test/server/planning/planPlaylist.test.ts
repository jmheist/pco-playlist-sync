import { describe, expect, it } from 'vitest';
import type { PlanSummary } from '../../../src/shared/types.js';
import { decidePlanPlaylist } from '../../../src/server/planning/planPlaylist.js';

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
