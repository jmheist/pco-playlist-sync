import type { PlanSummary } from '../../shared/types.js';

export type PlanPlaylistDecision = { kind: 'sync' } | { kind: 'keep_empty' } | { kind: 'freeze' };

/** A Plans playlist freezes once its last plan has ended; it never goes empty, so no songs anywhere keeps it as is. */
export function decidePlansPlaylist(plans: PlanSummary[], now: Date): PlanPlaylistDecision {
  if (plans.length === 0) return { kind: 'keep_empty' };
  const lastEnd = Math.max(...plans.map((p) => p.lastTimeEnd.getTime()));
  if (now.getTime() >= lastEnd) return { kind: 'freeze' };
  if (plans.every((p) => p.songCount === 0)) return { kind: 'keep_empty' };
  return { kind: 'sync' };
}

export function decidePlanPlaylist(plan: PlanSummary, now: Date): PlanPlaylistDecision {
  return decidePlansPlaylist([plan], now);
}
