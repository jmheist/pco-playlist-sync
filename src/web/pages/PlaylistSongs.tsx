import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import type { MatchSource } from '../../shared/types';
import { api, friendlyError, type Mapping, type MappingSong } from '../api';
import { PageHeader } from '../components/PageHeader';
import { plural, SPOTIFY_ID } from '../format';
import { TYPE_LABELS } from '../mappingText';
import type { FocusState } from './Review';

const SOURCES: Record<MatchSource, string> = { manual: 'Chosen by hand', pco_link: 'Planning Center link', auto: 'Automatic' };

function SongRow({ s }: { s: MappingSong }) {
  const title = s.title ?? 'Untitled song';
  const q = new URLSearchParams({ songId: s.songId });
  if (s.arrangementId) q.set('arrangementId', s.arrangementId);
  const focus: FocusState = { title: s.title, author: s.author };
  return (
    <li className="song-row">
      <div className="song-pco">
        <span className="song-title">{title}</span>
        {s.author && <span className="muted small">{s.author}</span>}
      </div>
      <div className="song-match">
        {s.track ? (
          <span>
            {s.track.name} <span className="muted">· {s.track.artists.join(', ')}</span>
          </span>
        ) : s.trackId && SPOTIFY_ID.test(s.trackId) ? (
          <a href={`https://open.spotify.com/track/${s.trackId}`} target="_blank" rel="noopener noreferrer">
            Open on Spotify
          </a>
        ) : (
          <span className="muted">No match; left off the playlist</span>
        )}
        <span className="song-tags">
          {s.source && <span className="tag">{SOURCES[s.source]}</span>}
          {s.reviewReason && <span className="tag tag-warn">Needs review</span>}
        </span>
      </div>
      <Link to={`/review?${q.toString()}`} state={focus} aria-label={`Change match for ${title}`}>
        Change match
      </Link>
    </li>
  );
}

function SongList({ m }: { m: Mapping }) {
  const songs = useQuery({ queryKey: ['mapping-songs', m.id], queryFn: () => api.mappingSongs(m.id) });
  if (songs.isPending) return <p className="muted">Loading songs…</p>;
  if (songs.isError) {
    return (
      <p className="error" role="alert">
        {friendlyError(songs.error)}
      </p>
    );
  }
  if (songs.data.songs.length === 0) return <p className="muted">No songs yet. They appear after the first sync that finds songs.</p>;
  return (
    <ul className="songs" aria-label={`Songs on ${m.name}`}>
      {songs.data.songs.map((s) => (
        <SongRow key={`${s.songId}:${s.arrangementId ?? ''}`} s={s} />
      ))}
    </ul>
  );
}

/** One playlist's songs from Planning Center and the Spotify track each one matched (/playlists/:id/songs). */
export function PlaylistSongs() {
  const { id = '' } = useParams();
  const mappings = useQuery({ queryKey: ['mappings'], queryFn: api.mappings });
  const m = mappings.data?.find((x) => x.id === id);
  if (mappings.isPending) return <p className="muted">Loading…</p>;
  if (mappings.isError) {
    return (
      <p className="error" role="alert">
        {friendlyError(mappings.error)}
      </p>
    );
  }
  if (!m) {
    return (
      <>
        <PageHeader kicker="Songs" title="Playlist not found" />
        <p>
          There’s no playlist at this address. It may have been deleted. <Link to="/">Go to your playlists</Link>
        </p>
      </>
    );
  }
  return (
    <>
      <PageHeader
        kicker={`${TYPE_LABELS[m.type]} · ${m.trackCount === null ? 'Not synced yet' : plural(m.trackCount, 'track')}`}
        title={m.name}
        lede="The songs from Planning Center and the Spotify track each one matched."
        action={
          <Link className="button secondary" to={`/#mapping-${m.id}`}>
            Back to Playlists
          </Link>
        }
      />
      <SongList m={m} />
    </>
  );
}
