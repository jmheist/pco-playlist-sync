import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { api, friendlyError } from '../api';
import { PcoStep, SpotifyAppStep, SpotifySignInStep, spotifyErrorMessage } from '../components/ConnectionForms';

type SpotifyForm = 'app' | 'signin' | null;

/** The Connections tab of Settings: change the Planning Center keys, the Spotify app keys, or sign in to Spotify again. */
export function Connections() {
  const qc = useQueryClient();
  const conns = useQuery({ queryKey: ['connections'], queryFn: api.connections });
  const [params, setParams] = useSearchParams();
  const spotifyError = params.get('spotifyError');
  const [pcoOpen, setPcoOpen] = useState(false);
  const [pcoSaved, setPcoSaved] = useState<string | null>(null);
  const [spotifyForm, setSpotifyForm] = useState<SpotifyForm>(null);

  // Drop only the error; the tab stays selected.
  const clearSpotifyError = () => {
    if (params.has('spotifyError')) {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('spotifyError');
          return next;
        },
        { replace: true },
      );
    }
  };
  const refresh = () => void qc.invalidateQueries({ queryKey: ['connections'] });

  if (conns.isPending) return <p className="muted">Loading…</p>;
  if (conns.isError) {
    return (
      <p className="error" role="alert">
        {friendlyError(conns.error)}
      </p>
    );
  }
  const { pco, spotify } = conns.data;

  return (
    <>
      <section className="settings-group">
        <h2>Planning Center</h2>
        {pco.needsReconnect ? (
          <p className="warn">The saved Planning Center credentials no longer work. Enter them again.</p>
        ) : pcoSaved ? (
          <p className="ok" role="status">
            {pcoSaved}
          </p>
        ) : pco.connected ? (
          <p>Connected{pco.orgName ? ` to ${pco.orgName}` : ''}.</p>
        ) : (
          <p className="muted">Not connected.</p>
        )}
        {pcoOpen ? (
          <>
            <PcoStep
              conns={conns.data}
              onDone={(r) => {
                setPcoOpen(false);
                setPcoSaved(`Saved. Connected to ${r.orgName}.`);
                refresh();
              }}
            />
            <div className="actions">
              <button type="button" className="link" onClick={() => setPcoOpen(false)}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <div className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setPcoSaved(null);
                setPcoOpen(true);
              }}
            >
              Change keys
            </button>
          </div>
        )}
      </section>

      <section className="settings-group">
        <h2>Spotify</h2>
        {spotifyError !== null && (
          <p className="error" role="alert">
            {spotifyErrorMessage(spotifyError)}
          </p>
        )}
        {spotify.clientId && <p>App client ID: {spotify.clientId}</p>}
        {spotify.needsReconnect ? (
          <p className="warn">The Spotify sign-in has stopped working. Sign in again.</p>
        ) : spotify.connected ? (
          <p>Signed in as {spotify.displayName ?? 'your Spotify account'}.</p>
        ) : (
          <p className="muted">Not signed in.</p>
        )}
        {spotifyForm !== null && (
          <>
            {spotifyForm === 'app' && (
              <SpotifyAppStep
                conns={conns.data}
                onDone={(r) => {
                  refresh();
                  setSpotifyForm(r.connected ? null : 'signin');
                }}
              />
            )}
            {spotifyForm === 'signin' && (
              <SpotifySignInStep
                conns={conns.data}
                returnTo="settings"
                clearError={clearSpotifyError}
                onDone={() => {
                  setSpotifyForm(null);
                  refresh();
                }}
              />
            )}
            <div className="actions">
              <button type="button" className="link" onClick={() => setSpotifyForm(null)}>
                Cancel
              </button>
            </div>
          </>
        )}
        {spotifyForm === null && (
          <div className="actions">
            <button type="button" className="secondary" onClick={() => setSpotifyForm('app')}>
              Change app keys
            </button>
            <button type="button" className="secondary" onClick={() => setSpotifyForm('signin')}>
              Sign in again
            </button>
          </div>
        )}
      </section>
    </>
  );
}
