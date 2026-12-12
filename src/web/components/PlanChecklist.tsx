import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { api, friendlyError, type Plan, type PlanRefLite } from '../api';
import { planRefLabel } from '../format';
import { planLabel } from './MappingForm';

export const MAX_PLANS = 20;
const DAY_MS = 86_400_000;
const DAYS_BACK = 28;
const DAYS_AHEAD = 90;

/** Plans from 28 days ago to 90 days ahead, so a plan just past or far off can still be chosen. Cached per service type and day. */
export function usePlanWindow(serviceTypeId: string, enabled = true) {
  const today = new Date().toISOString().slice(0, 10);
  const range = useMemo(() => {
    const start = new Date(`${today}T00:00:00.000Z`).getTime();
    return { from: new Date(start - DAYS_BACK * DAY_MS).toISOString(), to: new Date(start + DAYS_AHEAD * DAY_MS).toISOString() };
  }, [today]);
  return useQuery({
    queryKey: ['plans', serviceTypeId, 'window', today],
    queryFn: () => api.plans(serviceTypeId, range),
    enabled: enabled && serviceTypeId !== '',
  });
}

const UNLOADED_LABEL = 'A plan that couldn’t be loaded right now';

interface Row {
  id: string;
  label: string;
  sort: string;
}

interface Props {
  id: string;
  serviceTypeId: string;
  value: string[];
  onChange: (value: string[]) => void;
  /** Plans already chosen: still listed when outside the window. */
  keepIds?: string[];
  /** Labels for keepIds (Mapping.plans). */
  keepPlans?: PlanRefLite[];
}

/** Several plans of one service type, as checkboxes in date order. `value` keeps the order they were ticked in. */
export function PlanChecklist({ id, serviceTypeId, value, onChange, keepIds = [], keepPlans = [] }: Props) {
  const plans = usePlanWindow(serviceTypeId);
  const rows: Row[] = (plans.data ?? []).map((p: Plan) => ({ id: p.id, label: planLabel(p), sort: p.firstTimeStart }));
  for (const k of keepPlans) {
    if (keepIds.includes(k.id) && !rows.some((r) => r.id === k.id)) rows.push({ id: k.id, label: planRefLabel(k), sort: k.date });
  }
  // Chosen plans with no label (their Planning Center lookup failed) stay in the list so they can still be unchecked.
  for (const k of keepIds) {
    if (!rows.some((r) => r.id === k)) rows.push({ id: k, label: UNLOADED_LABEL, sort: '\uffff' });
  }
  rows.sort((a, b) => a.sort.localeCompare(b.sort));
  const full = value.length >= MAX_PLANS;
  const toggle = (planId: string, on: boolean) => onChange(on ? [...value, planId] : value.filter((v) => v !== planId));

  return (
    <fieldset className="plan-checklist" aria-describedby={full ? `${id}-limit` : undefined}>
      <legend>Plans</legend>
      {plans.isPending && <p className="muted">Loading plans…</p>}
      {plans.isError && (
        <p className="error" role="alert">
          {friendlyError(plans.error)}
        </p>
      )}
      {plans.isSuccess && rows.length === 0 && <p className="muted">No plans in the next 90 days for this service type.</p>}
      {rows.map((r) => {
        const checked = value.includes(r.id);
        return (
          <label key={r.id} className="check">
            <input type="checkbox" checked={checked} disabled={!checked && full} onChange={(e) => toggle(r.id, e.target.checked)} />
            {r.label}
          </label>
        );
      })}
      {full && (
        <p id={`${id}-limit`} className="muted field-note">
          You can choose up to 20 plans.
        </p>
      )}
    </fieldset>
  );
}
