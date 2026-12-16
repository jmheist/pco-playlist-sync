import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { api, friendlyError, type Mapping, type MappingResult } from '../api';
import { PageHeader } from '../components/PageHeader';
import { formatDateTime, httpUrl, plural, SPOTIFY_ID } from '../format';
import { showingPlanName, sourceText, stateText, TYPE_LABELS, waitingPlanName } from '../mappingText';

function resultText(r: MappingResult): string {
  if (r.result === 'error') return `Sync failed: ${r.error ?? 'unknown error'}`;
  if (r.result === 'skipped') return 'Skipped (see the note above).';
  if (r.result === 'unchanged') return 'Already up to date.';
  return `Updated: ${r.added.length} added, ${r.removed.length} removed.`;
}

function Attention({ m }: { m: Mapping }) {
  const qc = useQueryClient();
  const waitingFor = waitingPlanName(m);
  const showing = showingPlanName(m);
  const recreate = useMutation({
    mutationFn: () => api.recreatePlaylist(m.id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['mappings'] }),
  });
  if (m.state !== 'needs_attention' || !m.attentionReason) return null;
  switch (m.attentionReason) {
    case 'waiting_for_songs':
      return (
        <p className="muted small">
          {showing ? `Playing the songs from ${showing}` : 'Keeping the current songs'} until{' '}
          {waitingFor ? `the songs for ${waitingFor} are` : 'the next plan’s songs are'} added in Planning Center.
        </p>
      );
    case 'choose_plan':
      return (
        <p className="attention">
          <Link to={`/playlists#mapping-${m.id}`}>Choose a plan</Link>
          <span className="muted"> Two plans fall on the same day.</span>
        </p>
      );
    case 'playlist_missing':
      return (
        <div className="attention">
          <p>Playlist missing on Spotify — re-create?</p>
          <button type="button" className="secondary" onClick={() => recreate.mutate()} disabled={recreate.isPending}>
            {recreate.isPending ? 'Re-creating…' : 'Re-create playlist'}
          </button>
          {recreate.isError && (
            <p className="error" role="alert">
              {friendlyError(recreate.error)}
            </p>
          )}
        </div>
      );
    case 'no_upcoming':
      return <p className="attention">No upcoming plan in Planning Center. The playlist keeps its songs.</p>;
    case 'connection_broken':
      return <p className="attention">Waiting for the Spotify sign-in to be fixed.</p>;
    case 'sync_error':
      return <p className="attention">The last sync failed. Try Refresh, or see Logs.</p>;
  }
}

function MappingCard({ m }: { m: Mapping }) {
  const qc = useQueryClient();
  const refresh = useMutation({
    mutationFn: () => api.syncMapping(m.id),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['mappings'] }),
  });
  const state = stateText(m);
  return (
    <article className="card" aria-labelledby={`card-${m.id}`}>
      <header className="card-head">
        <div>
          <p className="kicker">
            {TYPE_LABELS[m.type]} · {m.serviceTypeName ?? 'Unknown service type'}
          </p>
          <h2 id={`card-${m.id}`} className="card-title">
            {m.name}
          </h2>
        </div>
        <span className={`tag tag-${state.tone}`}>{state.label}</span>
      </header>
      <dl className="facts">
        <div>
          <dt>Kind</dt>
          <dd>{TYPE_LABELS[m.type]}</dd>
        </div>
        <div>
          <dt>From</dt>
          <dd>{sourceText(m)}</dd>
        </div>
        <div>
          <dt>Last sync</dt>
          <dd>{formatDateTime(m.lastSyncedAt)}</dd>
        </div>
        <div>
          <dt>Tracks</dt>
          <dd>{m.trackCount === null ? 'Not synced yet' : plural(m.trackCount, 'track')}</dd>
        </div>
      </dl>
      <Attention m={m} />
      {refresh.data && (
        <p className={refresh.data.result === 'error' ? 'error small' : 'muted small'} role="status">
          {resultText(refresh.data)}
        </p>
      )}
      {refresh.isError && (
        <p className="error" role="alert">
          {friendlyError(refresh.error)}
        </p>
      )}
      <div className="card-actions">
        <button
          type="button"
          className="secondary"
          onClick={() => refresh.mutate()}
          disabled={refresh.isPending || m.state === 'frozen'}
          aria-label={`Refresh ${m.name}`}
        >
          {refresh.isPending ? 'Refreshing…' : 'Refresh'}
        </button>
        {SPOTIFY_ID.test(m.spotifyPlaylistId) && (
          <a
            className="button secondary"
            href={`https://open.spotify.com/playlist/${m.spotifyPlaylistId}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open in Spotify<span className="visually-hidden">: {m.name}</span>
          </a>
        )}
      </div>
    </article>
  );
}

function Banners({ mappings }: { mappings: Mapping[] }) {
  const conns = useQuery({ queryKey: ['connections'], queryFn: api.connections });
  const updates = useQuery({ queryKey: ['updates'], queryFn: api.updates, staleTime: 60 * 60_000 });
  const review = useQuery({ queryKey: ['review-count'], queryFn: api.reviewCount });
  const spotifyBroken = conns.data?.spotify.needsReconnect || mappings.some((m) => m.attentionReason === 'connection_broken');
  const update = updates.data?.update;
  const notes = httpUrl(update?.notesUrl);
  const reviewCount = review.data?.count ?? 0;
  return (
    <>
      {spotifyBroken && (
        <div className="banner banner-error" role="alert">
          <p>The Spotify sign-in has stopped working, so playlists aren’t being updated.</p>
          <Link to="/setup" className="button primary">
            Reconnect Spotify
          </Link>
        </div>
      )}
      {conns.data?.pco.needsReconnect && (
        <div className="banner banner-error" role="alert">
          <p>
            The saved Planning Center credentials no longer work, so playlists aren’t being updated. Enter a new token; your
            playlists and their links to Planning Center stay as they are.
          </p>
          <Link to="/setup" className="button primary">
            Reconnect Planning Center
          </Link>
        </div>
      )}
      {conns.data?.pco.versionUnsupported && (
        <div className="banner banner-error" role="alert">
          <p>
            Planning Center has retired the version of its API this release uses, so playlists aren’t being updated. Update
            the app: in its folder, run <code>docker compose pull && docker compose up -d</code>. You don’t need a new
            Planning Center token, and nothing needs to be set up again.
          </p>
        </div>
      )}
      {reviewCount > 0 && (
        <div className="banner banner-warn">
          <p>Some automatic matches need a person to check them.</p>
          <Link to="/review" className="button secondary">
            {reviewCount === 1 ? '1 song needs review' : `${reviewCount} songs need review`}
          </Link>
        </div>
      )}
      {update?.newer && (
        <div className="banner banner-note">
          <p>
            Version {update.latest} is available (you have {updates.data!.current}).
          </p>
          {notes && (
            <a href={notes} target="_blank" rel="noopener noreferrer">
              Release notes
            </a>
          )}
        </div>
      )}
    </>
  );
}

export function Dashboard() {
  const qc = useQueryClient();
  const mappings = useQuery({ queryKey: ['mappings'], queryFn: api.mappings });
  const [summary, setSummary] = useState<string | null>(null);
  const all = useMutation({
    mutationFn: api.syncAll,
    onSuccess: (run) => {
      const updated = run.results.filter((r) => r.result === 'updated').length;
      const failed = run.results.filter((r) => r.result === 'error').length;
      setSummary(`Synced ${plural(run.results.length, 'playlist')}: ${updated} updated${failed ? `, ${failed} failed` : ''}.`);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['mappings'] });
      void qc.invalidateQueries({ queryKey: ['review-count'] });
    },
  });

  return (
    <>
      <PageHeader
        kicker="Overview"
        title="Dashboard"
        action={
          <button type="button" className="primary" onClick={() => all.mutate()} disabled={all.isPending || !mappings.data?.length}>
            {all.isPending ? 'Refreshing all…' : 'Refresh all'}
          </button>
        }
      />
      {summary && (
        <p className="ok" role="status">
          {summary}
        </p>
      )}
      {all.isError && (
        <p className="error" role="alert">
          {friendlyError(all.error)}
        </p>
      )}
      <Banners mappings={mappings.data ?? []} />
      {mappings.isPending && <p className="muted">Loading…</p>}
      {mappings.isError && (
        <p className="error" role="alert">
          {friendlyError(mappings.error)}
        </p>
      )}
      {mappings.isSuccess && mappings.data.length === 0 && (
        <p className="empty">
          No playlists yet. <Link to="/playlists">Add one</Link> to start syncing.
        </p>
      )}
      {mappings.isSuccess && mappings.data.length > 0 && (
        <div className="cards cards-wide">
          {mappings.data.map((m) => (
            <MappingCard key={m.id} m={m} />
          ))}
        </div>
      )}
    </>
  );
}
