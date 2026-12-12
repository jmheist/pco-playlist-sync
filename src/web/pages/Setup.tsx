import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, friendlyError, type Connections, type Mapping, type SetupStatus, type SpotifyStart } from '../api';
import { Brand } from '../components/Brand';
import { Footer } from '../components/Footer';
import { browser } from '../browser';
import { CopyText } from '../components/CopyText';
import { ConfirmAction } from '../components/ConfirmAction';
import { MappingForm } from '../components/MappingForm';
import { EditMapping, useMappingMutation } from './Playlists';
import { PasswordFields, passwordProblem } from '../components/PasswordFields';

type StepId = 'owner' | 'pco' | 'spotify-app' | 'spotify-signin' | 'playlists' | 'done';

const STEPS: { id: Exclude<StepId, 'done'>; title: string }[] = [
  { id: 'owner', title: 'Owner account' },
  { id: 'pco', title: 'Planning Center' },
  { id: 'spotify-app', title: 'Spotify app' },
  { id: 'spotify-signin', title: 'Spotify sign-in' },
  { id: 'playlists', title: 'Playlists' },
];

const PREMIUM_NOTE = 'The Spotify account must have Premium (Spotify requirement for developer apps).';

const SPOTIFY_ERRORS: Record<string, string> = {
  denied: 'You declined access on Spotify, so nothing was connected. Sign in again and choose Agree.',
  unavailable: 'Spotify isn’t responding right now. Try signing in again in a minute.',
  failed: 'Spotify sign-in didn’t finish. Check the client ID, secret and redirect URI, then sign in again.',
};

const SPOTIFY_ERROR_FALLBACK = 'Spotify sign-in didn’t finish. Sign in to Spotify again.';

/** Friendly text for /setup?spotifyError=<code>. Unknown codes get the generic text; the raw value is never shown. */
export function spotifyErrorMessage(code: string): string {
  return Object.hasOwn(SPOTIFY_ERRORS, code) ? SPOTIFY_ERRORS[code]! : SPOTIFY_ERROR_FALLBACK;
}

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
          <p>The playlists sync every hour. You can add more and check on them from the dashboard.</p>
          <p>
            <Link className="button primary" to="/">
              Go to the dashboard
            </Link>
          </p>
        </>
      );
  }
}

function ErrorText({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {friendlyError(error)}
    </p>
  );
}

function OwnerStep({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const create = useMutation({ mutationFn: () => api.createOwner(email.trim(), password), onSuccess: onDone });

  function submit(e: FormEvent) {
    e.preventDefault();
    const p = passwordProblem(password, confirm);
    setProblem(p);
    if (!p) create.mutate();
  }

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
    </form>
  );
}

function PcoStep({ conns, onDone }: { conns: Connections | undefined; onDone: () => void }) {
  const [appId, setAppId] = useState('');
  const [secret, setSecret] = useState('');
  const save = useMutation({ mutationFn: () => api.setPco(appId.trim(), secret.trim()), onSuccess: onDone });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <form onSubmit={submit} noValidate>
      <h2>Planning Center</h2>
      {conns?.pco.connected && !conns.pco.needsReconnect && (
        <p className="ok">Connected{conns.pco.orgName ? ` to ${conns.pco.orgName}` : ''}. Enter new credentials only to change them.</p>
      )}
      {conns?.pco.needsReconnect && <p className="warn">The saved Planning Center credentials no longer work. Enter them again.</p>}
      <p>
        Open{' '}
        {conns?.pco.tokenPageUrl ? (
          <a href={conns.pco.tokenPageUrl} target="_blank" rel="noopener noreferrer">
            Planning Center’s developer page
          </a>
        ) : (
          'Planning Center’s developer page'
        )}
        , create a token under <strong>Personal Access Tokens</strong>, and paste its client ID and secret here. The token’s version
        settings don’t matter: the app always asks for the version it was built for. It only ever reads from Planning Center. Replacing the
        token later keeps all your playlists and their links.
      </p>
      <div className="field">
        <label htmlFor="pco-app">Client ID</label>
        <input id="pco-app" autoComplete="off" spellCheck={false} value={appId} onChange={(e) => setAppId(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="pco-secret">Secret</label>
        <input id="pco-secret" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
      </div>
      {save.isError && <ErrorText error={save.error} />}
      <div className="actions">
        <button type="submit" className="primary" disabled={save.isPending || !appId.trim() || !secret.trim()}>
          {save.isPending ? 'Testing…' : 'Test and save'}
        </button>
      </div>
    </form>
  );
}

function SpotifyAppStep({ conns, onDone }: { conns: Connections | undefined; onDone: () => void }) {
  const redirectUri = conns?.spotify.redirectUri;
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const save = useMutation({ mutationFn: () => api.setSpotifyApp(clientId.trim(), clientSecret.trim()), onSuccess: onDone });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <form onSubmit={submit} noValidate>
      <h2>Spotify app</h2>
      <p className="note">{PREMIUM_NOTE}</p>
      <ol className="instructions">
        <li>
          Open the{' '}
          <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener noreferrer">
            Spotify developer dashboard
          </a>
          , signed in with the account that will own the playlists, and choose <strong>Create app</strong>.
        </li>
        <li>
          <strong>App name</strong> and <strong>App description</strong>: anything you like, for example “Church Playlists” and “Builds
          playlists from Planning Center”. Leave <strong>Website</strong> blank.
        </li>
        <li>
          {redirectUri ? (
            <>
              <strong>Redirect URI</strong>: paste <CopyText text={redirectUri} /> exactly, then choose <strong>Add</strong>.
            </>
          ) : (
            <>
              <strong>Redirect URI</strong>: paste the address shown on the next step exactly, then choose <strong>Add</strong>.
            </>
          )}
        </li>
        <li>
          If the form asks which APIs or SDKs you’ll use, choose <strong>Web API</strong>. Tick the box agreeing to Spotify’s terms and
          choose <strong>Save</strong>.
        </li>
        <li>
          On the app’s page, open <strong>Settings</strong>. Copy the <strong>Client ID</strong>, then choose{' '}
          <strong>View client secret</strong> and copy the <strong>Client secret</strong>. Paste both below.
        </li>
      </ol>
      <div className="field">
        <label htmlFor="sp-id">Client ID</label>
        <input id="sp-id" autoComplete="off" spellCheck={false} value={clientId} onChange={(e) => setClientId(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="sp-secret">Client secret</label>
        <input id="sp-secret" type="password" autoComplete="off" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
      </div>
      {save.isError && <ErrorText error={save.error} />}
      <div className="actions">
        <button type="submit" className="primary" disabled={save.isPending || !clientId.trim() || !clientSecret.trim()}>
          {save.isPending ? 'Saving…' : 'Save app details'}
        </button>
      </div>
    </form>
  );
}

function SpotifySignInStep({ conns, clearError, onDone }: { conns: Connections | undefined; clearError: () => void; onDone: () => void }) {
  const id = useId();
  const [flow, setFlow] = useState<SpotifyStart | null>(null);
  const [landed, setLanded] = useState('');

  const start = useMutation({
    mutationFn: api.startSpotify,
    onSuccess: (s) => {
      clearError();
      if (s.mode === 'direct') browser.goTo(s.authorizeUrl);
      else setFlow(s);
    },
  });
  const complete = useMutation({
    mutationFn: () => api.completeSpotify(landed.trim()),
    onSuccess: () => {
      clearError();
      onDone();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    complete.mutate();
  };

  return (
    <div>
      <h2>Spotify sign-in</h2>
      {conns?.spotify.needsReconnect && <p className="warn">The Spotify sign-in has stopped working. Sign in again.</p>}
      <p>Sign in with the Spotify account that owns the playlists. The app asks to read and edit your playlists.</p>
      <p className="note">{PREMIUM_NOTE}</p>
      {!flow && conns?.spotify.redirectUri && (
        <p>
          Spotify sends you back to <CopyText text={conns.spotify.redirectUri} />. It must be listed in the Spotify app’s redirect URIs.
        </p>
      )}

      {!flow && (
        <div className="actions">
          <button type="button" className="primary" onClick={() => start.mutate()} disabled={start.isPending}>
            {start.isPending ? 'Starting…' : 'Sign in to Spotify'}
          </button>
        </div>
      )}
      {start.isError && <ErrorText error={start.error} />}

      {flow && (
        <form onSubmit={submit} noValidate>
          <ol className="instructions">
            <li>
              Check that the Spotify app’s redirect URIs include exactly: <CopyText text={flow.redirectUri} />
            </li>
            <li>
              <button type="button" className="secondary" onClick={() => browser.openInNewTab(flow.authorizeUrl)}>
                Open Spotify sign-in
              </button>
              . Spotify shows <strong>Allow Spotify to connect to</strong> with your app’s name and the account it will use. If that isn’t
              the account that should own the playlists, choose <strong>Not you?</strong> and switch. Then choose <strong>Agree</strong>.
              Spotify sends that tab to an address that won’t load. That’s expected.
            </li>
            <li>
              Copy the whole address from that tab’s address bar and paste it here.
              <div className="field">
                <label htmlFor={`${id}-landed`}>Paste the address you landed on</label>
                <input
                  id={`${id}-landed`}
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={`${flow.redirectUri}?code=…`}
                  value={landed}
                  onChange={(e) => setLanded(e.target.value)}
                />
              </div>
            </li>
          </ol>
          {complete.isError && <ErrorText error={complete.error} />}
          <div className="actions">
            <button type="submit" className="primary" disabled={complete.isPending || !landed.trim()}>
              {complete.isPending ? 'Finishing…' : 'Finish sign-in'}
            </button>
            <button type="button" className="link" onClick={() => setFlow(null)}>
              Start again
            </button>
          </div>
        </form>
      )}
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
  const finish = useMutation({ mutationFn: api.completeSetup, onSuccess: onDone });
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
        {finish.isError && <ErrorText error={finish.error} />}
        <button type="button" className={count > 0 ? 'primary' : 'secondary'} onClick={() => finish.mutate()} disabled={finish.isPending}>
          {finish.isPending ? 'Finishing…' : 'Finish setup'}
        </button>
      </div>
    </div>
  );
}
