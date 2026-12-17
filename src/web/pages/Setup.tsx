import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { browser } from '../browser';
import { api, friendlyError, type Connections, type Mapping, type SetupStatus } from '../api';
import { Brand } from '../components/Brand';
import { Footer, USAGE_DOCS_URL } from '../components/Footer';
import { ConfirmAction } from '../components/ConfirmAction';
import { MappingForm } from '../components/MappingForm';
import { restartPolling } from './Settings';
import { EditMapping, useMappingMutation } from './Playlists';
import { PasswordFields, passwordProblem } from '../components/PasswordFields';
import { ErrorText, PcoStep, SpotifyAppStep, SpotifySignInStep, spotifyErrorMessage } from '../components/ConnectionForms';

export { spotifyErrorMessage } from '../components/ConnectionForms';

type StepId = 'owner' | 'pco' | 'spotify-app' | 'spotify-signin' | 'playlists' | 'done';

const STEPS: { id: Exclude<StepId, 'done'>; title: string }[] = [
  { id: 'owner', title: 'Owner account' },
  { id: 'pco', title: 'Planning Center' },
  { id: 'spotify-app', title: 'Spotify app' },
  { id: 'spotify-signin', title: 'Spotify sign-in' },
  { id: 'playlists', title: 'Playlists' },
];

/** Which steps are done, from /setup/status plus (once signed in) /connections. */
export function completedSteps(status: SetupStatus, conns: Connections | undefined): Set<StepId> {
  const done = new Set<StepId>();
  if (!status.needsOwner) done.add('owner');
  if (status.pcoConnected && !conns?.pco.needsReconnect) done.add('pco');
  if (status.spotifyConnected || conns?.spotify.appConfigured) done.add('spotify-app');
  if (status.spotifyConnected && !conns?.spotify.needsReconnect) done.add('spotify-signin');
  if (status.setupComplete) done.add('playlists');
  return done;
}

export function Setup() {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ['setup-status'], queryFn: api.setupStatus });
  const hasOwner = status.data !== undefined && !status.data.needsOwner;
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: hasOwner });
  const conns = useQuery({ queryKey: ['connections'], queryFn: api.connections, enabled: me.isSuccess });
  const [override, setOverride] = useState<StepId | null>(null);
  const [params, setParams] = useSearchParams();
  const spotifyError = params.get('spotifyError');
  const clearSpotifyError = () => {
    if (spotifyError !== null) setParams({}, { replace: true });
  };

  const refresh = () => {
    setOverride(null);
    void qc.invalidateQueries({ queryKey: ['setup-status'] });
    void qc.invalidateQueries({ queryKey: ['connections'] });
  };

  let body: ReactNode;
  let done = new Set<StepId>();
  let current: StepId = 'owner';
  if (status.isError) {
    body = <ErrorText error={status.error} />;
  } else if (!status.data || (hasOwner && (me.isPending || conns.isPending) && !me.isError)) {
    body = <p className="muted">Loading…</p>;
  } else if (hasOwner && me.isError) {
    body = (
      <p>
        Setup has an owner already. <Link to="/login?next=/setup">Sign in</Link> to continue.
      </p>
    );
  } else {
    done = completedSteps(status.data, conns.data);
    const first = STEPS.find((s) => !done.has(s.id))?.id ?? 'done';
    current = override && override !== 'owner' ? override : first;
    body = (
      <StepPanel
        step={current}
        conns={conns.data}
        clearSpotifyError={clearSpotifyError}
        onDone={async () => {
          if (current === 'owner') await qc.invalidateQueries({ queryKey: ['me'] });
          refresh();
        }}
      />
    );
  }

  return (
    <div className="setup-page">
      <div className="setup">
        <header className="setup-head">
          <Brand on="page" as="kicker" />
          <h1 className="setup-title">Set up</h1>
          <p className="lede">Connect Planning Center and Spotify, then choose which services become playlists.</p>
        </header>
        <div className="setup-body">
          <nav aria-label="Setup steps">
            <ol className="steps">
              {STEPS.map((s, i) => {
                const isDone = done.has(s.id);
                const isCurrent = s.id === current;
                const canRevisit = isDone && !isCurrent && s.id !== 'owner' && me.isSuccess;
                return (
                  <li key={s.id} className={`step${isDone ? ' is-done' : ''}${isCurrent ? ' is-current' : ''}`}>
                    <span className="step-num" aria-hidden="true">
                      {i + 1}
                    </span>
                    {canRevisit ? (
                      <button type="button" className="link step-name" onClick={() => setOverride(s.id)}>
                        {s.title}
                      </button>
                    ) : (
                      <span className="step-name" aria-current={isCurrent ? 'step' : undefined}>
                        {s.title}
                      </span>
                    )}
                    <span className="step-state">{isDone ? 'Done' : isCurrent ? 'Now' : ''}</span>
                  </li>
                );
              })}
            </ol>
          </nav>
          <section className="setup-panel">
            {spotifyError !== null && (
              <p className="error" role="alert">
                {spotifyErrorMessage(spotifyError)}
              </p>
            )}
            {body}
          </section>
        </div>
      </div>
      <Footer />
    </div>
  );
}

interface StepProps {
  step: StepId;
  conns: Connections | undefined;
  clearSpotifyError: () => void;
  onDone: () => void;
}

function StepPanel({ step, conns, clearSpotifyError, onDone }: StepProps) {
  switch (step) {
    case 'owner':
      return <OwnerStep onDone={onDone} />;
    case 'pco':
      return <PcoStep conns={conns} onDone={onDone} />;
    case 'spotify-app':
      return <SpotifyAppStep conns={conns} onDone={onDone} />;
    case 'spotify-signin':
      return <SpotifySignInStep conns={conns} clearError={clearSpotifyError} onDone={onDone} />;
    case 'playlists':
      return <PlaylistsStep onDone={onDone} />;
    case 'done':
      return (
        <>
          <h2>Setup is complete</h2>
          <p>The playlists sync every hour. You can add more and check on them from the Playlists page.</p>
          <p>
            <Link className="button primary" to="/">
              Go to your playlists
            </Link>
          </p>
        </>
      );
  }
}

function OwnerStep({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const create = useMutation({ mutationFn: () => api.createOwner(email.trim(), password), onSuccess: onDone });
  const restore = useMutation({ mutationFn: (f: File) => api.setupRestore(f) });
  const fileInput = useRef<HTMLInputElement>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    const p = passwordProblem(password, confirm);
    setProblem(p);
    if (!p) create.mutate();
  }

  if (restore.isSuccess) return <RestoringFromFile />;

  return (
    <form onSubmit={submit} noValidate>
      <h2>Create the owner account</h2>
      <p>The owner can invite other admins and is the only one who can remove them. You’ll be signed in straight away.</p>
      <div className="field">
        <label htmlFor="owner-email">Email</label>
        <input id="owner-email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <PasswordFields password={password} confirm={confirm} onPassword={setPassword} onConfirm={setConfirm} />
      {(problem || create.isError) && (
        <p className="error" role="alert">
          {problem ?? friendlyError(create.error)}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="primary" disabled={create.isPending || !email.trim()}>
          {create.isPending ? 'Creating…' : 'Create owner account'}
        </button>
      </div>
      <p className="small">
        <button type="button" className="link" disabled={restore.isPending} onClick={() => fileInput.current?.click()}>
          {restore.isPending ? 'Uploading the backup…' : 'Moving from another install? Restore a backup'}
        </button>
        <input
          ref={fileInput}
          type="file"
          hidden
          aria-label="Moving from another install? Restore a backup"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) restore.mutate(f);
          }}
        />
      </p>
      {restore.isError && (
        <p className="error" role="alert">
          {friendlyError(restore.error)}
        </p>
      )}
    </form>
  );
}

/** After a first-run restore: waits for the app to restart, then goes to the sign-in page. */
function RestoringFromFile() {
  useEffect(() => {
    let stopped = false;
    let wentDown = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      attempts++;
      try {
        await api.health();
        if (wentDown || attempts > 5) {
          browser.goTo('/login');
          return;
        }
      } catch {
        wentDown = true;
      }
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
        <strong>Restoring…</strong> The app restarts, then sign in with your old email and password. This page goes to sign-in when the app is back.
      </p>
    </div>
  );
}

const TYPE_LABEL = { setlist: 'Setlist', songbook: 'Songbook', plan: 'Plans' } as const;

/** One playlist added during setup, with the same Edit and Delete as on the Playlists page. */
function SetupPlaylistItem({ m }: { m: Mapping }) {
  const [editing, setEditing] = useState(false);
  const del = useMappingMutation(() => api.deleteMapping(m.id));
  return (
    <li>
      <div className="setup-mapping">
        <span>
          <span className="mapping-name">{m.name}</span>{' '}
          <span className="muted">
            {TYPE_LABEL[m.type]}
            {m.serviceTypeName ? ` of ${m.serviceTypeName}` : ''}
          </span>
        </span>
        <span className="setup-mapping-actions">
          <button
            type="button"
            className="secondary"
            aria-expanded={editing}
            aria-label={`Edit ${m.name}`}
            onClick={() => setEditing(!editing)}
          >
            Edit
          </button>
          <ConfirmAction
            label="Delete"
            ariaLabel={`Delete ${m.name}`}
            question="Stop syncing and delete this mapping? The playlist stays on Spotify."
            confirmLabel="Yes, delete"
            onConfirm={() => del.mutate(undefined)}
            busy={del.isPending}
            danger
          />
        </span>
      </div>
      {del.isError && (
        <p className="error" role="alert">
          {friendlyError(del.error)}
        </p>
      )}
      {editing && <EditMapping key={m.updatedAt} m={m} onDone={() => setEditing(false)} />}
    </li>
  );
}

function PlaylistsStep({ onDone }: { onDone: () => void }) {
  const mappings = useQuery({ queryKey: ['mappings'], queryFn: api.mappings });
  const [saved, setSaved] = useState<string | null>(null);
  const reporting = useQuery({ queryKey: ['reporting'], queryFn: api.reporting, retry: false });
  const [sendCounts, setSendCounts] = useState(true);
  const showReporting = reporting.isSuccess && !reporting.data.forcedOff;
  const qc = useQueryClient();
  const finish = useMutation({
    mutationFn: () => api.completeSetup(showReporting ? { reportingEnabled: sendCounts } : undefined),
    onSuccess: () => {
      // Finishing counts as seeing the reporting notice; don't let the Playlists page show it from the cached answer.
      void qc.invalidateQueries({ queryKey: ['reporting'] });
      onDone();
    },
  });
  const count = mappings.data?.length ?? 0;
  return (
    <div>
      <h2>Playlists</h2>
      <p>
        {count > 0
          ? 'Add another playlist below, or finish setup. You can add, change or remove playlists any time later on the Playlists page.'
          : 'Start by building one playlist: pick a Planning Center service type and what the playlist should follow. Once it’s saved you can add more here, or finish setup and add them later on the Playlists page.'}
      </p>
      {count > 0 && (
        <ul className="mapping-list">
          {mappings.data!.map((m) => (
            <SetupPlaylistItem key={m.id} m={m} />
          ))}
        </ul>
      )}
      {saved && (
        <p className="ok" role="status">
          {saved}
        </p>
      )}
      <h3>{count > 0 ? 'Add another playlist' : 'Build your first playlist'}</h3>
      <MappingForm
        onSaved={(r) => {
          const problem = r.sync?.result === 'error' ? ` The first sync failed: ${r.sync.error ?? 'see the logs'}.` : '';
          setSaved(`Saved “${r.mapping.name}”.${problem} Add another below, or choose Finish setup.`);
        }}
      />
      <div className="finish">
        {count === 0 && <p className="muted">You can also finish now and build playlists later.</p>}
        {showReporting && (
          <p>
            <label>
              <input type="checkbox" checked={sendCounts} onChange={(e) => setSendCounts(e.target.checked)} />
              Send anonymous usage counts to help improve the app
            </label>{' '}
            <a href={USAGE_DOCS_URL} target="_blank" rel="noopener noreferrer">
              What’s sent?
            </a>
          </p>
        )}
        {finish.isError && <ErrorText error={finish.error} />}
        <button type="button" className={count > 0 ? 'primary' : 'secondary'} onClick={() => finish.mutate(undefined)} disabled={finish.isPending || reporting.isPending}>
          {finish.isPending ? 'Finishing…' : 'Finish setup'}
        </button>
      </div>
    </div>
  );
}
