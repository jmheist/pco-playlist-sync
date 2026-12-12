import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Fragment, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router';
import { AUDIT_ACTIONS } from '../../shared/types';
import { api, friendlyError, type AuditEntry, type AuditFilters, type SyncRun } from '../api';
import { PageHeader } from '../components/PageHeader';
import { formatDateTime, plural } from '../format';

const TRIGGERS: Record<string, string> = { schedule: 'Scheduled', manual: 'Manual', api: 'API key' };
const STATUSES: Record<string, string> = { ok: 'OK', partial: 'Some failed', error: 'Failed', running: 'Running' };
const RESULTS: Record<string, string> = { updated: 'Updated', unchanged: 'No change', skipped: 'Skipped', error: 'Failed' };


const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))) : []);
const statusClass = (s: string) => (s === 'ok' ? 'tag tag-ok' : s === 'running' ? 'tag' : 'tag tag-warn');

function duration(run: SyncRun): string {
  if (!run.finishedAt) return '';
  const s = Math.max(0, Math.round((new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime()) / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

function TrackList({ label, ids }: { label: string; ids: string[] }) {
  if (!ids.length) return null;
  return (
    <details className="tracklist">
      <summary>{label}</summary>
      <ul>
        {ids.map((id, i) => (
          <li key={`${id}-${i}`}>
            <code>{id}</code>
          </li>
        ))}
      </ul>
    </details>
  );
}

function RunDetail({ id }: { id: string }) {
  const run = useQuery({ queryKey: ['sync-run', id], queryFn: () => api.syncRun(id) });
  if (run.isPending) return <p className="muted">Loading…</p>;
  if (run.isError) {
    return (
      <p className="error" role="alert">
        {friendlyError(run.error)}
      </p>
    );
  }
  if (run.data.items.length === 0) return <p className="muted">No playlists were synced in this run.</p>;
  return (
    <ul className="run-items">
      {run.data.items.map((it) => {
        const added = strings(it.added);
        const removed = strings(it.removed);
        return (
          <li key={it.id}>
            <strong>{it.mappingName ?? 'A deleted playlist mapping'}</strong> <span className="muted">· {RESULTS[it.result] ?? it.result}</span>
            <span className="small">
              {' '}
              · {added.length} added, {removed.length} removed
            </span>
            {it.error && <p className="error small">{it.error}</p>}
            <TrackList label={`Added (${added.length})`} ids={added} />
            <TrackList label={`Removed (${removed.length})`} ids={removed} />
          </li>
        );
      })}
    </ul>
  );
}

function SyncRuns() {
  const runs = useQuery({ queryKey: ['sync-runs'], queryFn: () => api.syncRuns(50) });
  const [open, setOpen] = useState<string | null>(null);
  if (runs.isPending) return <p className="muted">Loading…</p>;
  if (runs.isError) {
    return (
      <p className="error" role="alert">
        {friendlyError(runs.error)}
      </p>
    );
  }
  if (runs.data.length === 0) return <p className="muted">No syncs yet.</p>;
  return (
    <div className="table-wrap">
      <table className="table" aria-label="Sync runs">
        <thead>
          <tr>
            <th scope="col">Started</th>
            <th scope="col">How</th>
            <th scope="col">Result</th>
            <th scope="col">Took</th>
            <th scope="col">
              <span className="visually-hidden">Details</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {runs.data.map((r) => (
            <Fragment key={r.id}>
              <tr>
                <td>{formatDateTime(r.startedAt)}</td>
                <td>{TRIGGERS[r.trigger] ?? r.trigger}</td>
                <td>
                  <span className={statusClass(r.status)}>{STATUSES[r.status] ?? r.status}</span>
                </td>
                <td>{duration(r)}</td>
                <td>
                  <button
                    type="button"
                    className="link"
                    aria-expanded={open === r.id}
                    aria-controls={`run-${r.id}`}
                    onClick={() => setOpen(open === r.id ? null : r.id)}
                  >
                    {open === r.id ? 'Hide details' : 'Details'}
                  </button>
                </td>
              </tr>
              {open === r.id && (
                <tr className="detail-row">
                  <td colSpan={5} id={`run-${r.id}`}>
                    <RunDetail id={r.id} />
                    {r.errors !== null && r.errors !== undefined && <pre className="json small">{JSON.stringify(r.errors, null, 2)}</pre>}
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface FilterForm {
  action: string;
  actorUserId: string;
  from: string;
  to: string;
  text: string;
}
const EMPTY: FilterForm = { action: '', actorUserId: '', from: '', to: '', text: '' };

/** Form values → API filters. Dates are whole local days. */
function toFilters(f: FilterForm): AuditFilters {
  const out: AuditFilters = {};
  if (f.action) out.action = f.action;
  if (f.actorUserId) out.actorUserId = f.actorUserId;
  if (f.text.trim()) out.text = f.text.trim();
  if (f.from) out.from = new Date(`${f.from}T00:00:00`).toISOString();
  if (f.to) out.to = new Date(`${f.to}T23:59:59.999`).toISOString();
  return out;
}

function changeText(e: AuditEntry): string | null {
  if (e.before == null && e.after == null) return null;
  return JSON.stringify({ before: e.before ?? null, after: e.after ?? null }, null, 2);
}

function AuditLog() {
  const id = useId();
  const users = useQuery({ queryKey: ['users'], queryFn: api.users });
  const [form, setForm] = useState<FilterForm>(EMPTY);
  const [filters, setFilters] = useState<AuditFilters>({});
  const audit = useInfiniteQuery({
    queryKey: ['audit', filters],
    queryFn: ({ pageParam }) => api.audit({ ...filters, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
  const emails = new Map((users.data ?? []).map((u) => [u.id, u.email]));
  const who = (e: AuditEntry) =>
    e.actor.kind === 'user' ? (emails.get(e.actor.userId) ?? 'A removed user') : e.actor.kind === 'api_key' ? 'API key' : 'System';
  const set = (k: keyof FilterForm, v: string) => setForm({ ...form, [k]: v });
  const apply = (e: FormEvent) => {
    e.preventDefault();
    setFilters(toFilters(form));
  };
  const entries = audit.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <form className="filters" onSubmit={apply}>
        <div className="field">
          <label htmlFor={`${id}-action`}>Action</label>
          <select id={`${id}-action`} value={form.action} onChange={(e) => set('action', e.target.value)}>
            <option value="">Any action</option>
            {[...AUDIT_ACTIONS].sort().map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-who`}>Who</label>
          <select id={`${id}-who`} value={form.actorUserId} onChange={(e) => set('actorUserId', e.target.value)}>
            <option value="">Anyone</option>
            {users.data?.map((u) => (
              <option key={u.id} value={u.id}>
                {u.email}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-from`}>From</label>
          <input id={`${id}-from`} type="date" value={form.from} onChange={(e) => set('from', e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-to`}>To</label>
          <input id={`${id}-to`} type="date" value={form.to} onChange={(e) => set('to', e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-text`}>Contains</label>
          <input id={`${id}-text`} type="search" value={form.text} onChange={(e) => set('text', e.target.value)} />
        </div>
        <div className="actions filters-actions">
          <button type="submit" className="secondary">
            Apply filters
          </button>
          <button
            type="button"
            className="link"
            onClick={() => {
              setForm(EMPTY);
              setFilters({});
            }}
          >
            Clear
          </button>
          <a className="button secondary" href={api.auditCsvUrl(filters)} download>
            Export CSV
          </a>
        </div>
      </form>
      {audit.isPending && <p className="muted">Loading…</p>}
      {audit.isError && (
        <p className="error" role="alert">
          {friendlyError(audit.error)}
        </p>
      )}
      {audit.isSuccess && entries.length === 0 && <p className="muted">No entries match.</p>}
      {entries.length > 0 && (
        <div className="table-wrap">
          <table className="table" aria-label="Audit log">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Who</th>
                <th scope="col">Action</th>
                <th scope="col">Target</th>
                <th scope="col">Change</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => {
                const change = changeText(e);
                return (
                  <tr key={e.id}>
                    <td>{formatDateTime(e.createdAt)}</td>
                    <td>{who(e)}</td>
                    <td>
                      <code>{e.action}</code>
                    </td>
                    <td className="small">{[e.targetType, e.targetId].filter(Boolean).join(' ')}</td>
                    <td>
                      {change && (
                        <details>
                          <summary>Show</summary>
                          <pre className="json small">{change}</pre>
                        </details>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {audit.hasNextPage && (
        <div className="actions">
          <button type="button" className="secondary" onClick={() => void audit.fetchNextPage()} disabled={audit.isFetchingNextPage}>
            {audit.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}
      {audit.isSuccess && <p className="muted small">{plural(entries.length, 'entry', 'entries')} shown.</p>}
    </>
  );
}

const TABS = [
  { key: 'runs', label: 'Sync runs' },
  { key: 'audit', label: 'Audit log' },
] as const;

export function Logs() {
  const [params, setParams] = useSearchParams();
  const base = useId();
  const current = params.get('tab') === 'audit' ? 'audit' : 'runs';
  const index = TABS.findIndex((t) => t.key === current);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const select = (i: number, focus = false) => {
    const key = TABS[i]!.key;
    setParams(key === 'runs' ? {} : { tab: key }, { replace: true });
    if (focus) tabRefs.current[i]?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const last = TABS.length - 1;
    const next =
      e.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
      : e.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
      : e.key === 'Home' ? 0
      : e.key === 'End' ? last
      : null;
    if (next === null) return;
    e.preventDefault();
    select(next, true);
  };

  return (
    <>
      <PageHeader kicker="Activity" title="Logs" />
      <div className="tabs" role="tablist" aria-label="Logs">
        {TABS.map((t, i) => (
          <button
            key={t.key}
            ref={(el) => {
              tabRefs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${t.key}`}
            aria-selected={i === index}
            aria-controls={`${base}-panel`}
            tabIndex={i === index ? 0 : -1}
            className="tab"
            onClick={() => select(i)}
            onKeyDown={onKeyDown}
          >
            {t.label}
          </button>
        ))}
      </div>
      <section className="panel" role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-tab-${current}`}>
        {current === 'runs' ? (
          <SyncRuns />
        ) : (
          <>
            <p className="muted">Everything people, API keys and the app itself have changed. Entries are kept for the time set in Settings.</p>
            <AuditLog />
          </>
        )}
      </section>
    </>
  );
}
