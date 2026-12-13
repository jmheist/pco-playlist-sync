import { useId, useState } from 'react';
import type { SpotifyTrack } from '../../shared/types';
import { SPOTIFY_ID } from '../format';

/** 245000 → "4:05". */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}


/** Only https images (Spotify's CDN) are shown. */
const safeImage = (url: string | null): string | null => (url && url.startsWith('https://') ? url : null);

interface Props {
  track: SpotifyTrack;
  onUse: () => void;
  /** Disables the button while any choice for this song is being saved. */
  busy?: boolean;
  /** Marks the track the playlist uses now. */
  current?: boolean;
  /** Replaces "Used now" on the current track (e.g. a choice made for another arrangement). */
  currentLabel?: string;
}

/** One Spotify track to choose: art, title, artist, album, length, an on-demand player and "Use this". */
export function CandidateCard({ track, onUse, busy = false, current = false, currentLabel = 'Used now' }: Props) {
  const id = useId();
  const [preview, setPreview] = useState(false);
  const art = safeImage(track.albumArtUrl);
  const canPreview = SPOTIFY_ID.test(track.id);
  return (
    <div className={`candidate${current ? ' is-current' : ''}`}>
      <div className="candidate-main">
        {art ? (
          <img className="candidate-art" src={art} alt="" width={56} height={56} loading="lazy" />
        ) : (
          <span className="candidate-art" aria-hidden="true" />
        )}
        <div className="candidate-text">
          <h3 id={`${id}-title`} className="candidate-title">
            {track.name}
          </h3>
          <p className="candidate-meta">{track.artists.join(', ')}</p>
          <p className="candidate-meta muted">
            {track.album} · {formatDuration(track.durationMs)}
          </p>
          {current && <p className="candidate-current">{currentLabel}</p>}
        </div>
      </div>
      {preview && canPreview && (
        <iframe
          className="candidate-player"
          title={`Spotify player: ${track.name}`}
          src={`https://open.spotify.com/embed/track/${track.id}`}
          loading="lazy"
          width="100%"
          height="80"
          allow="encrypted-media"
        />
      )}
      <div className="candidate-actions">
        <button type="button" className="primary" onClick={onUse} disabled={busy} aria-describedby={`${id}-title`}>
          Use this
        </button>
        {canPreview && !preview && (
          <button type="button" className="link" onClick={() => setPreview(true)} aria-describedby={`${id}-title`}>
            Preview
          </button>
        )}
      </div>
    </div>
  );
}
