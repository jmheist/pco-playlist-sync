import type { PlanSummary } from '../../shared/types.js';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function assertWeeks(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be an integer >= 0, got ${value}`);
  }
}

/** Inclusive window of exact 7x24h weeks around `now` (no calendar/DST adjustment). */
export function songbookRange(
  now: Date,
  weeksBack: number,
  weeksAhead: number,
): { from: Date; to: Date } {
  assertWeeks('weeksBack', weeksBack);
  assertWeeks('weeksAhead', weeksAhead);
  return {
    from: new Date(now.getTime() - weeksBack * WEEK_MS),
    to: new Date(now.getTime() + weeksAhead * WEEK_MS),
  };
}

/** Plans whose firstTimeStart is within the window, newest first (ties: id descending). */
export function songbookPlans(
  plans: PlanSummary[],
  now: Date,
  weeksBack: number,
  weeksAhead: number,
): PlanSummary[] {
  const { from, to } = songbookRange(now, weeksBack, weeksAhead);
  const lo = from.getTime();
  const hi = to.getTime();
  return plans
    .filter((p) => {
      const t = p.firstTimeStart.getTime();
      return t >= lo && t <= hi;
    })
    .sort((a, b) => {
      const diff = b.firstTimeStart.getTime() - a.firstTimeStart.getTime();
      if (diff !== 0) return diff;
      return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
    });
}

/** Concatenate tracks plan by plan, skipping nulls; first appearance wins. */
export function orderSongbookTracks(
  plansNewestFirst: { planId: string; trackIds: (string | null)[] }[],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const plan of plansNewestFirst) {
    for (const id of plan.trackIds) {
      if (id === null || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}
