import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { skipReason, type SkipInput } from '../../shared/planSkip';
import { api, friendlyError, type Mapping, type Plan } from '../api';
import { upcomingPlans } from '../format';
import { useMappingMutation } from '../pages/Playlists';
import { planLabel } from './MappingForm';

const DAY_MS = 86_400_000;
const SETLIST_ROWS = 6;

const MAX_RANGE_DAYS = 400;

/** Plans of a songbook's window (weeks back to weeks ahead of now). A window past the server's range limit is fetched as a past and a future request. */
function useWindow(m: Mapping, enabled: boolean) {
  const today = new Date().toISOString().slice(0, 10);
  return useQuery({
    queryKey: ['plans', m.serviceTypeId, 'songbook', m.weeksBack, m.weeksAhead, today],
    queryFn: async () => {
      const now = Date.now();
      const from = now - m.weeksBack * 7 * DAY_MS;
      const to = now + m.weeksAhead * 7 * DAY_MS;
      const iso = (t: number) => new Date(t).toISOString();
      const ranges =
        to - from > MAX_RANGE_DAYS * DAY_MS
          ? [
              { from: iso(from), to: iso(now) },
              { from: iso(now), to: iso(to) },
            ]
          : [{ from: iso(from), to: iso(to) }];
      const parts = await Promise.all(ranges.map((r) => api.plans(m.serviceTypeId!, r)));
      return [...new Map(parts.flat().map((p) => [p.id, p])).values()];
    },
    enabled: enabled && m.serviceTypeId !== null,
  });
}

function useSetlistPlans(m: Mapping, enabled: boolean) {
  return useQuery({
    queryKey: ['plans', m.serviceTypeId],
    queryFn: () => api.plans(m.serviceTypeId!),
    enabled: enabled && m.serviceTypeId !== null,
  });
}

/** The plans a setlist or songbook looks at, and whether each is skipped; skips are made and undone here. `globalWords` is undefined until Settings have loaded: rows then show dates and titles only. */
export function PlanList({ m, globalWords, onEdit }: { m: Mapping; globalWords: string[] | undefined; onEdit?: () => void }) {
  const setlist = m.type === 'setlist';
  const setlistPlans = useSetlistPlans(m, setlist);
  const windowPlans = useWindow(m, !setlist);
  const query = setlist ? setlistPlans : windowPlans;
  const skip = useMappingMutation((planId: string) => api.skipPlan(m.id, planId));
  const unskip = useMappingMutation((planId: string) => api.unskipPlan(m.id, planId));

  const input: SkipInput = { skippedPlanIds: m.skippedPlanIds, playlistWords: m.skipWords, globalWords: globalWords ?? [], pinnedPlanId: m.pinnedPlanId };
  const rows: Plan[] = query.data
    ? setlist
      ? upcomingPlans(query.data).slice(0, SETLIST_ROWS)
      : [...query.data].sort((a, b) => a.firstTimeStart.localeCompare(b.firstTimeStart))
    : [];
  const ready = globalWords !== undefined;
  const nextId = ready && setlist && m.pinnedPlanId === null ? rows.find((p) => skipReason(p, input) === null)?.id : undefined;
  const first = rows[0];
  const next = nextId ? rows.find((p) => p.id === nextId) : undefined;
  const skippingFirst = ready && setlist && m.pinnedPlanId === null && first !== undefined && next !== undefined && next.id !== first.id;
  const busy = skip.isPending || unskip.isPending;
  const error = query.isError ? query.error : (skip.error ?? unskip.error);

  return (
    <section className="plan-list" aria-label={`Plans for ${m.name}`}>
      <h3 className="plan-list-head">{setlist ? 'Upcoming plans' : 'Plans in the window'}</h3>
      {skippingFirst && (
        <p className="muted small">
          Skipping {planLabel(first)}, so this setlist follows {planLabel(next)}.
        </p>
      )}
      {query.isPending && query.fetchStatus !== 'idle' && <p className="muted small">Loading plans…</p>}
      {query.isSuccess && rows.length === 0 && <p className="muted small">No plans to show.</p>}
      {rows.length > 0 && (
        <ul className="plan-rows">
          {rows.map((p) => {
            const label = planLabel(p);
            const reason = skipReason(p, input);
            return (
              <li key={p.id} className="plan-row">
                <span className="plan-row-label">{label}</span>
                <span className="plan-row-status">
                  {!ready ? null : p.id === m.pinnedPlanId ? (
                    <>
                      <span className="tag">Pinned</span>
                      <button type="button" className="secondary" aria-label={`Skip ${label}`} disabled={busy} onClick={() => skip.mutate(p.id)}>
                        Skip
                      </button>
                    </>
                  ) : reason?.kind === 'plan' ? (
                    <>
                      <span className="tag tag-muted">Skipped</span>
                      <button type="button" className="link" aria-label={`Un-skip ${label}`} disabled={busy} onClick={() => unskip.mutate(p.id)}>
                        Un-skip
                      </button>
                    </>
                  ) : reason?.kind === 'word' ? (
                    reason.scope === 'all' ? (
                      <Link to="/settings#skip-words" className="tag tag-muted">{`Skipped: title contains '${reason.word}' (all playlists)`}</Link>
                    ) : (
                      <button type="button" className="link tag tag-muted" onClick={onEdit}>{`Skipped: title contains '${reason.word}' (this playlist)`}</button>
                    )
                  ) : (
                    <>
                      {p.id === nextId && <span className="tag tag-ok">Next</span>}
                      <button type="button" className="secondary" aria-label={`Skip ${label}`} disabled={busy} onClick={() => skip.mutate(p.id)}>
                        Skip
                      </button>
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {error !== null && error !== undefined && (
        <p className="error" role="alert">
          {friendlyError(error)}
        </p>
      )}
    </section>
  );
}
