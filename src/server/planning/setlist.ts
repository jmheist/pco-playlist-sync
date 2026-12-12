import type { PlanSummary } from '../../shared/types.js';

export interface SetlistInput {
  plans: PlanSummary[]; // future-ish plans of the service type, ascending
  now: Date;
  timeZone: string;
  pinnedPlanId: string | null;
  chosenPlanIdForDuplicates: string | null;
  currentPlanId: string | null; // plan whose songs are on the playlist now
}

export type SetlistDecision =
  | { kind: 'use'; planId: string; releasePin: boolean }
  | { kind: 'keep'; reason: 'choose_plan'; candidatePlanIds: string[]; releasePin?: true }
  | { kind: 'keep'; reason: 'waiting_for_songs'; waitingForPlanId: string; releasePin?: true }
  | { kind: 'keep'; reason: 'no_upcoming'; releasePin?: true };

/** Calendar day YYYY-MM-DD of `date` in `timeZone`. */
export function localDay(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function byStartThenId(a: PlanSummary, b: PlanSummary): number {
  const diff = a.firstTimeStart.getTime() - b.firstTimeStart.getTime();
  if (diff !== 0) return diff;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function decideSetlist(input: SetlistInput): SetlistDecision {
  const { now, timeZone, pinnedPlanId, chosenPlanIdForDuplicates, currentPlanId } = input;
  const plans = [...input.plans].sort(byStartThenId);
  const nowMs = now.getTime();
  let releasePin = false;

  const withRelease = <T extends SetlistDecision>(d: T): T =>
    releasePin && d.kind === 'keep' ? { ...d, releasePin: true } : d;

  let chosen: PlanSummary | undefined;

  // Rule 1: pin.
  if (pinnedPlanId !== null) {
    const pinned = plans.find((p) => p.id === pinnedPlanId);
    // A pinned plan missing from the future-ish list has ended (or vanished): release it.
    if (pinned && pinned.lastTimeEnd.getTime() > nowMs) chosen = pinned;
    else releasePin = true;
  }

  if (!chosen) {
    // Rule 2: candidates.
    const candidates = plans.filter((p) => p.lastTimeEnd.getTime() > nowMs);
    const earliest = candidates[0];
    if (!earliest) return withRelease({ kind: 'keep', reason: 'no_upcoming' });

    // Rule 3: duplicates on the same local day as the earliest candidate.
    const day = localDay(earliest.firstTimeStart, timeZone);
    const group = candidates.filter((p) => localDay(p.firstTimeStart, timeZone) === day);
    if (group.length > 1) {
      chosen = group.find((p) => p.id === chosenPlanIdForDuplicates);
      if (!chosen) {
        return withRelease({
          kind: 'keep',
          reason: 'choose_plan',
          candidatePlanIds: group.map((p) => p.id),
        });
      }
    } else {
      chosen = earliest;
    }
  }

  // Rule 4: empty plan waits, unless it is already the current plan.
  if (chosen.songCount === 0 && currentPlanId !== chosen.id) {
    return withRelease({ kind: 'keep', reason: 'waiting_for_songs', waitingForPlanId: chosen.id });
  }

  // Rule 5.
  return { kind: 'use', planId: chosen.id, releasePin };
}
