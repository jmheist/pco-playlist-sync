import { skipReason, type SkipInput } from '../shared/planSkip';
import type { Plan, PlanRefLite } from './api';
import { plural } from './format';

const OPTIONS: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' };

/** "Sun 13 Dec". A YYYY-MM-DD string is a plan day (already in the organization's zone) and is formatted in UTC; a Date or ISO time is shown in the viewer's zone. */
export function shortDay(d: Date | string): string {
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) return new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { ...OPTIONS, timeZone: 'UTC' });
  return new Date(d).toLocaleDateString(undefined, OPTIONS);
}

const skippedCount = (plans: Plan[], input: SkipInput) => plans.filter((p) => skipReason(p, input) !== null).length;

/** One line for a setlist card: the plan it follows next, and how many of the listed plans are skipped. */
export function setlistSummary({ upcoming, input }: { upcoming: Plan[]; input: SkipInput }): string {
  const pinned = input.pinnedPlanId === null ? undefined : upcoming.find((p) => p.id === input.pinnedPlanId);
  const next = pinned ?? upcoming.find((p) => skipReason(p, input) === null);
  const skipped = skippedCount(upcoming, input);
  let line = next ? `Next: ${shortDay(next.firstTimeStart)}${next.title ? ` · ${next.title}` : ''}${pinned ? ' · Pinned' : ''}` : 'No upcoming plans';
  if (skipped > 0) line += ` · ${plural(skipped, 'plan')} skipped`;
  return line;
}

/** One line for a songbook card. */
export function songbookSummary({ plans, input }: { plans: Plan[]; input: SkipInput }): string {
  const k = skippedCount(plans, input);
  return `${plural(plans.length - k, 'plan')} in this songbook${k > 0 ? ` · ${k} skipped` : ''}`;
}

/** One line for a Plans playlist card: how many plans, and their dates. */
export function plansSummary(plans: PlanRefLite[]): string {
  if (plans.length === 0) return '';
  const dates = plans.map((p) => p.date).sort();
  const first = shortDay(dates[0]!);
  const last = shortDay(dates[dates.length - 1]!);
  return `${plural(plans.length, 'plan')} · ${first === last ? first : `${first} – ${last}`}`;
}
