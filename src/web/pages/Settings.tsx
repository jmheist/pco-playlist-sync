import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router';
import { api, ApiError, friendlyError, type Backup, type Settings as SettingsData } from '../api';
import { PageHeader } from '../components/PageHeader';
import { ReportingNotice } from '../components/ReportingNotice';
import { Appearance } from './Appearance';
import { Connections } from './Connections';
import { Logs } from './Logs';
import { Users } from './Users';
import { browser } from '../browser';
import { ConfirmAction } from '../components/ConfirmAction';
import { USAGE_DOCS_URL } from '../components/Footer';
import { CopyText } from '../components/CopyText';
import { Tabs } from '../components/Tabs';
import { SkipWordsField } from '../components/SkipWordsField';
import { PasswordFields, passwordProblem } from '../components/PasswordFields';
import { formatDate, formatDateTime, httpUrl } from '../format';

type Editable = 'syncIntervalMinutes' | 'matchThreshold' | 'closeCallMargin' | 'logRetentionDays' | 'updateChannel';
type Form = Record<Editable, string> & { skipWords: string[] };

const NUMBER_FIELDS: { key: Exclude<Editable, 'updateChannel'>; label: string; hint: string; min: number; max: number; step: number }[] = [
  { key: 'syncIntervalMinutes', label: 'Sync every (minutes)', hint: '15 to 1440. The default is 60.', min: 15, max: 1440, step: 1 },
  {
    key: 'matchThreshold',
    label: 'Match confidence threshold',
    hint: '0 to 1. Automatic matches scoring below this go to Needs review. The default is 0.75.',
    min: 0,
    max: 1,
    step: 0.01,
  },
  {
    key: 'closeCallMargin',
    label: 'Close-call margin',
    hint: '0 to 1. When the top two matches are this close, the song goes to Needs review. The default is 0.05.',
    min: 0,
    max: 1,
    step: 0.01,
  },
  { key: 'logRetentionDays', label: 'Keep logs for (days)', hint: '1 to 3650. The default is 365.', min: 1, max: 3650, step: 1 },
];

const toForm = (s: SettingsData): Form => ({
  syncIntervalMinutes: String(s.syncIntervalMinutes),
  matchThreshold: String(s.matchThreshold),
  closeCallMargin: String(s.closeCallMargin),
  logRetentionDays: String(s.logRetentionDays),
  updateChannel: s.updateChannel,
  skipWords: s.skipWords ?? [],
});

/** Field errors from a zod 400 ({ issues: [{ path, message }] }); '' holds errors not tied to one field. */
function issuesOf(e: unknown): Record<string, string> | null {
  if (!(e instanceof ApiError) || e.code !== 'invalid_request' || !Array.isArray(e.body.issues)) return null;
  const out: Record<string, string> = {};
  for (const i of e.body.issues as { path?: unknown; message?: unknown }[]) {
    const path = typeof i.path === 'string' ? i.path : '';
    if (typeof i.message === 'string' && !(path in out)) out[path] = i.message;
  }
  return out;
}

function GeneralSettings() {
  const id = useId();
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: api.settings });
  const [form, setForm] = useState<Form | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const values = form ?? (settings.data ? toForm(settings.data) : null);

  const save = useMutation({
    mutationFn: api.updateSettings,
    onSuccess: (s) => {
      qc.setQueryData(['settings'], s);
      setForm(null);
      setErrors({});
      setSaved(true);
      void qc.invalidateQueries({ queryKey: ['updates'] });
    },
    onError: (e) =>
      setErrors(
        e instanceof ApiError && e.code === 'skip_words_invalid' ? { skipWords: friendlyError(e) } : (issuesOf(e) ?? { '': friendlyError(e) }),
      ),
  });

  if (settings.isPending) return <p className="muted">Loading…</p>;
  if (settings.isError || !values) {
    return (
      <p className="error" role="alert">
        {friendlyError(settings.error)}
      </p>
    );
  }
  const current = toForm(settings.data);

  const set = (k: Editable, v: string) => {
    setSaved(false);
    setForm({ ...values, [k]: v });
  };
  const setWords = (words: string[]) => {
    setSaved(false);
    setForm({ ...values, skipWords: words });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const patch: Partial<Omit<SettingsData, 'setupComplete'>> = {};
    const local: Record<string, string> = {};
    for (const f of NUMBER_FIELDS) {
      if (values[f.key] === current[f.key]) continue;
      const n = Number(values[f.key]);
      if (values[f.key].trim() === '' || !Number.isFinite(n)) local[f.key] = 'Enter a number.';
      else patch[f.key] = n;
    }
    if (values.updateChannel !== current.updateChannel) patch.updateChannel = values.updateChannel as SettingsData['updateChannel'];
    if (values.skipWords.join('\n') !== current.skipWords.join('\n')) patch.skipWords = values.skipWords;
    setErrors(local);
    if (Object.keys(local).length) return;
    if (Object.keys(patch).length === 0) {
      setSaved(true);
      return;
    }
    save.mutate(patch);
  };

  return (
    <form onSubmit={submit} noValidate>
      {NUMBER_FIELDS.map((f) => (
        <div className="field" key={f.key}>
          <label htmlFor={`${id}-${f.key}`}>{f.label}</label>
          <input
            id={`${id}-${f.key}`}
            type="number"
            inputMode="decimal"
            min={f.min}
            max={f.max}
            step={f.step}
            value={values[f.key]}
            onChange={(e) => set(f.key, e.target.value)}
            aria-invalid={errors[f.key] ? true : undefined}
            aria-describedby={`${id}-${f.key}-hint${errors[f.key] ? ` ${id}-${f.key}-err` : ''}`}
          />
          <p id={`${id}-${f.key}-hint`} className="muted field-note">
            {f.hint}
          </p>
          {errors[f.key] && (
            <p id={`${id}-${f.key}-err`} className="field-error">
              {errors[f.key]}
            </p>
          )}
        </div>
      ))}
      <div className="field">
        <label htmlFor={`${id}-channel`}>Update channel</label>
        <select id={`${id}-channel`} value={values.updateChannel} onChange={(e) => set('updateChannel', e.target.value)}>
          <option value="stable">Stable (recommended)</option>
          <option value="beta">Beta (new features first)</option>
        </select>
        {errors.updateChannel && <p className="field-error">{errors.updateChannel}</p>}
      </div>
      <SkipWordsField
        id="skip-words"
        label="Skip plans in every playlist whose title contains"
        help="Applies to every setlist and songbook. To skip words in just one playlist, add them on that playlist's Edit form."
        value={values.skipWords}
        onChange={setWords}
        error={errors.skipWords}
      />
      <p className="muted small">Planning Center time zone: {settings.data.orgTimeZone} (taken from Planning Center).</p>
      {errors[''] && (
        <p className="error" role="alert">
          {errors['']}
        </p>
      )}
      {saved && (
        <p className="ok" role="status">
          Settings saved.
        </p>
      )}
      <div className="actions">
        <button type="submit" className="primary" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save settings'}
        </button>
      </div>
    </form>
  );
}

function ApiKeys() {
  const id = useId();
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: ['api-keys'], queryFn: api.apiKeys });
  const [name, setName] = useState('');
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null);
  const create = useMutation({
    mutationFn: () => api.createApiKey(name.trim()),
    onSuccess: (k) => {
      setCreated({ name: k.name, key: k.key });
      setName('');
      void qc.invalidateQueries({ queryKey: ['api-keys'] });
    },
  });
  const revoke = useMutation({
    mutationFn: api.revokeApiKey,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['api-keys'] }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate();
  };
  return (
    <>
      <div className="muted">
        <p>
          An API key lets a Stream Deck (through Bitfocus Companion) or a script work the app without signing in. With a
          key it can:
        </p>
        <ul>
          <li>see whether each playlist is up to date</li>
          <li>refresh one playlist, or all of them</li>
        </ul>
        <p>
          A key can’t change settings, users or playlists, and it can’t see the logs. Give each device its own key, so
          you can revoke one without affecting the others.{' '}
          <a href="https://github.com/jmheist/pco-playlist-sync/blob/dev/docs/companion-api.md" target="_blank" rel="noreferrer">
            How to use a key
          </a>
        </p>
      </div>
      {created && (
        <div className="reveal" role="status">
          <p>
            <strong>Copy the key for “{created.name}” now.</strong> It is shown only once; the app keeps only a fingerprint of it.
          </p>
          <CopyText text={created.key} />
          <div className="actions">
            <button type="button" className="secondary" onClick={() => setCreated(null)}>
              I’ve copied it
            </button>
          </div>
        </div>
      )}
      <form onSubmit={submit} className="search-row">
        <div className="field">
          <label htmlFor={`${id}-name`}>Key name</label>
          <input id={`${id}-name`} type="text" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="Companion" />
        </div>
        <button type="submit" className="secondary" disabled={!name.trim() || create.isPending}>
          Create key
        </button>
      </form>
      {(create.isError || revoke.isError) && (
        <p className="error" role="alert">
          {friendlyError(create.error ?? revoke.error)}
        </p>
      )}
      {keys.isError && (
        <p className="error" role="alert">
          {friendlyError(keys.error)}
        </p>
      )}
      {keys.isSuccess && keys.data.length === 0 && <p className="muted">No API keys yet.</p>}
      {keys.isSuccess && keys.data.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Key</th>
                <th scope="col">Created</th>
                <th scope="col">Last used</th>
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {keys.data.map((k) => (
                <tr key={k.id} className={k.revokedAt ? 'is-muted' : undefined}>
                  <td>{k.name}</td>
                  <td>
                    <code>{k.prefix}…</code>
                  </td>
                  <td>{formatDate(k.createdAt)}</td>
                  <td>{formatDateTime(k.lastUsedAt)}</td>
                  <td>
                    {k.revokedAt ? (
                      <span className="muted small">Revoked {formatDate(k.revokedAt)}</span>
                    ) : (
                      <ConfirmAction
                        label="Revoke"
                        ariaLabel={`Revoke ${k.name}`}
                        question="Anything using this key stops working."
                        confirmLabel="Yes, revoke"
                        onConfirm={() => revoke.mutate(k.id)}
                        busy={revoke.isPending}
                        danger
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** Test seam: how often to check whether the app is back after a restore. */
export const restartPolling = { intervalMs: 2000, maxAttempts: 150 };

/** After a restore: polls /api/health until the restarted app answers, then reloads the page. */
function Restarting({ file }: { file: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    let stopped = false;
    let wentDown = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      attempts++;
      try {
        await api.health();
        // Back up (or never seen down because the restart was quicker than one poll).
        if (wentDown || attempts > 5) {
          browser.reload();
          return;
        }
      } catch {
        wentDown = true;
      }
      if (attempts >= restartPolling.maxAttempts) setSlow(true);
      if (!stopped) timer = setTimeout(() => void tick(), restartPolling.intervalMs);
    };
    timer = setTimeout(() => void tick(), restartPolling.intervalMs);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
  return (
    <div className="note" role="status">
      <p>
        <strong>Restarting…</strong> Restoring {file}. The page reloads when the app is back.
      </p>
      {slow && <p className="small">This is taking longer than expected. Reload the page in a minute; check the server logs if it doesn’t come back.</p>}
    </div>
  );
}

function RestoreConfirm({
  backup,
  fromFile = false,
  onCancel,
  onStarted,
}: {
  backup: Backup;
  /** An uploaded file: there is no made-at date to quote. */
  fromFile?: boolean;
  onCancel: () => void;
  onStarted: () => void;
}) {
  const id = useId();
  const [ok, setOk] = useState(false);
  const restore = useMutation({ mutationFn: () => api.restoreBackup(backup.file), onSuccess: onStarted });
  return (
    <div className="danger-zone">
      <p>
        <strong>{fromFile ? 'Restore the uploaded file?' : `Restore ${backup.file}?`}</strong> The app saves a safety backup of the current data
        first, then restarts on this backup.{' '}
        {fromFile ? 'Everything changed since the file was made is lost.' : `Changes made since ${formatDateTime(backup.createdAt)} are lost.`}
      </p>
      <label className="check" htmlFor={`${id}-ok`}>
        <input id={`${id}-ok`} type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />I understand restoring replaces all current data
        with this backup
      </label>
      {restore.isError && (
        <p className="error" role="alert">
          {friendlyError(restore.error)}
        </p>
      )}
      <div className="actions">
        <button type="button" className="primary danger" disabled={!ok || restore.isPending} onClick={() => restore.mutate()}>
          Restore this backup
        </button>
        <button type="button" className="link" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

const size = (b: number) => (b >= 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

function Backups({ isOwner }: { isOwner: boolean }) {
  const qc = useQueryClient();
  const backups = useQuery({ queryKey: ['backups'], queryFn: api.backups });
  const [asking, setAsking] = useState<string | null>(null);
  const [restarting, setRestarting] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: (f: File) => api.uploadBackup(f),
    onMutate: () => setUploaded(null),
    onSuccess: (r) => {
      setUploaded(r.file);
      void qc.invalidateQueries({ queryKey: ['backups'] }); // the filed upload now shows in the list
    },
  });
  if (restarting) return <Restarting file={restarting} />;
  return (
    <>
      <p className="muted">The app makes a backup before every upgrade. {isOwner ? '' : 'Only the owner can restore one.'}</p>
      {isOwner && (
        <div>
          <div className="actions">
            <a className="button secondary" href={api.backupDownloadUrl} download>
              Download backup
            </a>
            <button type="button" className="secondary" disabled={upload.isPending} onClick={() => fileInput.current?.click()}>
              {upload.isPending ? 'Uploading…' : 'Restore from a file…'}
            </button>
            <input
              ref={fileInput}
              type="file"
              hidden
              aria-label="Restore from a file…"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) {
                  upload.reset(); // a new upload starts without the last one's error
                  upload.mutate(f);
                }
              }}
            />
          </div>
          <p className="muted small">
            The file holds your playlists, song choices, settings and users. It doesn’t include the Planning Center or Spotify keys; you’ll reconnect
            those after restoring.
          </p>
          {upload.isError && (
            <p className="error" role="alert">
              {friendlyError(upload.error)}
            </p>
          )}
        </div>
      )}
      {backups.isError && (
        <p className="error" role="alert">
          {friendlyError(backups.error)}
        </p>
      )}
      {backups.isSuccess && backups.data.length === 0 && <p className="muted">No backups yet.</p>}
      {backups.isSuccess && backups.data.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">File</th>
                <th scope="col">Made</th>
                <th scope="col">App version</th>
                <th scope="col">Size</th>
                {isOwner && (
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {backups.data.map((b) => (
                <tr key={b.file}>
                  <td>
                    <code>{b.file}</code>
                  </td>
                  <td>{formatDateTime(b.createdAt)}</td>
                  <td>{b.appVersion ?? 'Unknown'}</td>
                  <td>{size(b.sizeBytes)}</td>
                  {isOwner && (
                    <td>
                      <button type="button" className="secondary" aria-label={`Restore ${b.file}`} onClick={() => setAsking(b.file)}>
                        Restore
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {isOwner && uploaded && (
        <RestoreConfirm
          key={uploaded}
          backup={{ file: uploaded, appVersion: null, schemaVersion: 0, createdAt: '', sizeBytes: 0 }}
          fromFile
          onCancel={() => setUploaded(null)}
          onStarted={() => setRestarting(uploaded)}
        />
      )}
      {isOwner && asking && backups.data?.some((b) => b.file === asking) && (
        <RestoreConfirm
          key={asking}
          backup={backups.data.find((b) => b.file === asking)!}
          onCancel={() => setAsking(null)}
          onStarted={() => setRestarting(asking)}
        />
      )}
    </>
  );
}

/** The switch for anonymous usage counts, with the exact last report on request. Opened at #usage-reporting. */
function UsageReporting() {
  const qc = useQueryClient();
  const { hash } = useLocation();
  const reporting = useQuery({ queryKey: ['reporting'], queryFn: api.reporting });
  const [showLast, setShowLast] = useState(false);
  const save = useMutation({
    mutationFn: api.setReporting,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['reporting'] }),
  });
  const loaded = reporting.isSuccess;
  useEffect(() => {
    if (loaded && hash === '#usage-reporting') document.getElementById('usage-reporting')?.scrollIntoView?.({ block: 'start' });
  }, [loaded, hash]);
  const r = reporting.data;
  return (
    <section className="settings-group" id="usage-reporting">
      <h2>Usage reporting</h2>
      {reporting.isError && <p className="muted">Couldn’t load this setting right now.</p>}
      {r?.forcedOff && <p className="muted">Usage reporting is turned off for this install (REPORTING=off).</p>}
      {r && !r.forcedOff && (
        <>
          <div className="field">
            <label className="check">
              <input
                type="checkbox"
                role="switch"
                checked={r.enabled}
                disabled={save.isPending}
                onChange={(e) => save.mutate({ enabled: e.target.checked })}
              />
              Send anonymous usage counts
            </label>
          </div>
          <p className="muted">
            Once a day this app sends counts like how many playlists you have and which errors happened, so the developer can see
            how it’s used and what to fix. Never names, songs, plans or your church.{' '}
            <a href={USAGE_DOCS_URL} target="_blank" rel="noopener noreferrer">
              What’s sent?
            </a>
          </p>
          {save.isError && (
            <p className="error" role="alert">
              {friendlyError(save.error)}
            </p>
          )}
          <button type="button" className="link" aria-expanded={showLast} onClick={() => setShowLast(!showLast)}>
            Show the last report
          </button>
          {showLast &&
            (r.lastBody ? (
              <>
                <p className="muted small">Sent {r.lastSentAt ? new Date(r.lastSentAt).toLocaleString() : ''}</p>
                <pre className="json small">{JSON.stringify(r.lastBody, null, 2)}</pre>
              </>
            ) : (
              <p className="muted">Nothing has been sent yet.</p>
            ))}
        </>
      )}
    </section>
  );
}

function Version() {
  const updates = useQuery({ queryKey: ['updates'], queryFn: api.updates });
  if (updates.isPending) return <p className="muted">Checking for updates…</p>;
  if (updates.isError) return <p className="muted">Couldn’t check for updates right now.</p>;
  const { current, channel, update } = updates.data;
  const notes = httpUrl(update?.notesUrl);
  return (
    <>
      <dl className="facts">
        <div>
          <dt>Version</dt>
          <dd>{current}</dd>
        </div>
        <div>
          <dt>Channel</dt>
          <dd>{channel === 'beta' ? 'Beta' : 'Stable'}</dd>
        </div>
      </dl>
      {update?.newer ? (
        <p className="note">
          Version {update.latest} is available.{' '}
          {notes && (
            <a href={notes} target="_blank" rel="noopener noreferrer">
              Release notes
            </a>
          )}
        </p>
      ) : (
        <p className="muted">You’re on the latest version.</p>
      )}
    </>
  );
}

/** Change your own password. The server keeps this session and signs you out everywhere else. */
function ChangePassword() {
  const id = useId();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const change = useMutation({
    mutationFn: () => api.changePassword(current, password),
    onSuccess: () => {
      setCurrent('');
      setPassword('');
      setConfirm('');
      setDone(true);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setDone(false);
    const p = current ? passwordProblem(password, confirm) : 'Enter your current password.';
    setProblem(p);
    if (!p) change.mutate();
  };
  const error = problem ?? (change.isError ? friendlyError(change.error) : null);
  return (
    <form onSubmit={submit} noValidate>
      <p className="muted">Changing your password signs you out on every other device.</p>
      <div className="field">
        <label htmlFor={`${id}-current`}>Current password</label>
        <input
          id={`${id}-current`}
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
        />
      </div>
      <PasswordFields label="New password" password={password} confirm={confirm} onPassword={setPassword} onConfirm={setConfirm} />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {done && (
        <p className="ok" role="status">
          Password changed. Other devices have been signed out.
        </p>
      )}
      <div className="actions">
        <button type="submit" className="secondary" disabled={change.isPending}>
          Change password
        </button>
      </div>
    </form>
  );
}

/** Opened at /settings#skip-words: bring that field into view and focus it once the form has loaded. */
function useFocusSkipWords() {
  const { hash } = useLocation();
  const loaded = useQuery({ queryKey: ['settings'], queryFn: api.settings }).isSuccess;
  useEffect(() => {
    if (!loaded || hash !== '#skip-words') return;
    const el = document.getElementById('skip-words');
    el?.scrollIntoView?.({ block: 'center' });
    el?.focus();
  }, [loaded, hash]);
}

const TABS = [
  { key: 'sync', label: 'Sync' },
  { key: 'connections', label: 'Connections' },
  { key: 'people', label: 'People' },
  { key: 'appearance', label: 'Appearance' },
  { key: 'backups', label: 'Backups and version' },
  { key: 'logs', label: 'Logs' },
];

/** Tabs that were merged into another: their old addresses open the tab that holds them now. */
const MOVED_TABS: Record<string, string> = { keys: 'connections', password: 'people', users: 'people' };

export function Settings() {
  useFocusSkipWords();
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const [params] = useSearchParams();
  const moved = MOVED_TABS[params.get('tab') ?? ''];
  if (moved) {
    const next = new URLSearchParams(params);
    next.set('tab', moved);
    return <Navigate to={`/settings?${next.toString()}`} replace />;
  }
  return (
    <>
      <PageHeader kicker="Admin" title="Settings" />
      <ReportingNotice />
      <Tabs label="Settings" tabs={TABS} keepMounted dropOnLeave={{ connections: ['spotifyError'], logs: ['log'] }}>
        {(current) => {
          switch (current) {
            case 'connections':
              return (
                <>
                  <Connections />
                  <section className="settings-group">
                    <h2>API keys</h2>
                    <ApiKeys />
                  </section>
                </>
              );
            case 'people':
              return (
                <>
                  <section className="settings-group">
                    <Users />
                  </section>
                  <section className="settings-group">
                    <h2>Change your password</h2>
                    <ChangePassword />
                  </section>
                </>
              );
            case 'logs':
              return <Logs />;
            case 'appearance':
              return <Appearance />;
            case 'backups':
              return (
                <>
                  <section className="settings-group">
                    <h2>Backups</h2>
                    <Backups isOwner={me.data?.role === 'owner'} />
                  </section>
                  <UsageReporting />
                  <section className="settings-group">
                    <h2>Version and updates</h2>
                    <Version />
                  </section>
                </>
              );
            default:
              return (
                <>
                  <h2>Sync and matching</h2>
                  <GeneralSettings />
                </>
              );
          }
        }}
      </Tabs>
    </>
  );
}
