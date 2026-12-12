import type { PlanSummary } from '../../shared/types.js';

export type PlanPlaylistDecision = { kind: 'sync' } | { kind: 'keep_empty' } | { kind: 'freeze' };

export function decidePlanPlaylist(plan: PlanSummary, now: Date): PlanPlaylistDecision {
  if (now.getTime() >= plan.lastTimeEnd.getTime()) return { kind: 'freeze' };
  if (plan.songCount === 0) return { kind: 'keep_empty' };
  return { kind: 'sync' };
}
