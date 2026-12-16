// What each playlist card says about its last sync, and the app-wide banners above the cards.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, friendlyError, type Mapping, type MappingResult } from '../api';
import { httpUrl } from '../format';
import { showingPlanName, waitingPlanName } from '../mappingText';

export function resultText(r: MappingResult): string {
  if (r.result === 'error') return `Sync failed: ${r.error ?? 'unknown error'}`;
  if (r.result === 'skipped') return 'Skipped (see the note above).';
  if (r.result === 'unchanged') return 'Already up to date.';
  return `Updated: ${r.added.length} added, ${r.removed.length} removed.`;
}

export function Attention({ m }: { m: Mapping }) {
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
      return null; // the card shows the choice itself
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
      return <p className="attention">The last sync failed. Try Refresh, or see Settings → Logs.</p>;
  }
}

/** The one-time notice about anonymous usage counts. Self-contained so it can sit anywhere in Banners. */
function ReportingNotice() {
  const qc = useQueryClient();
  const reporting = useQuery({ queryKey: ['reporting'], queryFn: api.reporting });
  const save = useMutation({
    mutationFn: api.setReporting,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['reporting'] }),
  });
  if (!reporting.data || reporting.data.forcedOff || reporting.data.noticeSeen) return null;
  return (
    <div className="banner banner-note">
      <p>
        This version sends anonymous usage counts once a day to help improve the app. No names, songs or plans are sent.{' '}
        <Link to="/settings?tab=backups#usage-reporting">What’s sent?</Link>
      </p>
      <span className="actions">
        <button type="button" className="secondary" disabled={save.isPending} onClick={() => save.mutate({ noticeSeen: true })}>
          OK
        </button>
        <button type="button" className="secondary" disabled={save.isPending} onClick={() => save.mutate({ enabled: false, noticeSeen: true })}>
          Turn off
        </button>
      </span>
    </div>
  );
}

export function Banners({ mappings }: { mappings: Mapping[] }) {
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
      <ReportingNotice />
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
