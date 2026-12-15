import { useMutation } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { api, friendlyError, type Connections, type SpotifyStart } from '../api';
import { browser } from '../browser';
import { CopyText } from './CopyText';

export const PREMIUM_NOTE = 'The Spotify account must have Premium (Spotify requirement for developer apps).';

const SPOTIFY_ERRORS: Record<string, string> = {
  denied: 'You declined access on Spotify, so nothing was connected. Sign in again and choose Agree.',
  unavailable: 'Spotify isn’t responding right now. Try signing in again in a minute.',
  account:
    'That was a different Spotify account. Your playlists belong to the one you signed in with before, so nothing was changed. Sign in with that account.',
  failed: 'Spotify sign-in didn’t finish. Check the client ID, secret and redirect URI, then sign in again.',
};

const SPOTIFY_ERROR_FALLBACK = 'Spotify sign-in didn’t finish. Sign in to Spotify again.';

/** Friendly text for ?spotifyError=<code>. Unknown codes get the generic text; the raw value is never shown. */
export function spotifyErrorMessage(code: string): string {
  return Object.hasOwn(SPOTIFY_ERRORS, code) ? SPOTIFY_ERRORS[code]! : SPOTIFY_ERROR_FALLBACK;
}

export function ErrorText({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {friendlyError(error)}
    </p>
  );
}

export function PcoStep({
  conns,
  onDone,
  embedded = false,
}: {
  conns: Connections | undefined;
  onDone: (result: { orgName: string }) => void;
  /** Inside a panel that already has the heading and status lines. */
  embedded?: boolean;
}) {
  const [appId, setAppId] = useState('');
  const [secret, setSecret] = useState('');
  const save = useMutation({ mutationFn: () => api.setPco(appId.trim(), secret.trim()), onSuccess: (r) => onDone(r) });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <form onSubmit={submit} noValidate>
      {!embedded && <h2>Planning Center</h2>}
      {!embedded && conns?.pco.connected && !conns.pco.needsReconnect && (
        <p className="ok">Connected{conns.pco.orgName ? ` to ${conns.pco.orgName}` : ''}. Enter new credentials only to change them.</p>
      )}
      {!embedded && conns?.pco.needsReconnect && (
        <p className="warn">The saved Planning Center credentials no longer work. Enter them again.</p>
      )}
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

export function SpotifyAppStep({
  conns,
  onDone,
  embedded = false,
}: {
  conns: Connections | undefined;
  onDone: (result: { connected: boolean }) => void;
  embedded?: boolean;
}) {
  const redirectUri = conns?.spotify.redirectUri;
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const save = useMutation({ mutationFn: () => api.setSpotifyApp(clientId.trim(), clientSecret.trim()), onSuccess: (r) => onDone(r) });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <form onSubmit={submit} noValidate>
      {!embedded && <h2>Spotify app</h2>}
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

export function SpotifySignInStep({
  conns,
  clearError,
  onDone,
  returnTo,
  embedded = false,
}: {
  conns: Connections | undefined;
  clearError: () => void;
  onDone: () => void;
  returnTo?: 'setup' | 'settings';
  embedded?: boolean;
}) {
  const id = useId();
  const [flow, setFlow] = useState<SpotifyStart | null>(null);
  const [landed, setLanded] = useState('');

  const start = useMutation({
    mutationFn: () => api.startSpotify(returnTo),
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
      {!embedded && <h2>Spotify sign-in</h2>}
      {!embedded && conns?.spotify.needsReconnect && <p className="warn">The Spotify sign-in has stopped working. Sign in again.</p>}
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
