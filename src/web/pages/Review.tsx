import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import type { PlanSong, ReviewReason, SpotifyTrack } from '../../shared/types';
import { api, ApiError, friendlyError, type ReviewItem } from '../api';
import { PageHeader } from '../components/PageHeader';
import { CandidateCard } from '../components/CandidateCard';
import { httpUrl, plural } from '../format';

const REASONS: Record<ReviewReason, string> = {
  low_confidence: 'The best match is a low-confidence guess.',
  close_call: 'It’s a close call between the top matches.',
  no_match: 'No match was found on Spotify, so the song is left off.',
  explicit: 'The only version found is explicit, so the song is left off.',
  pco_link_changed: 'The Spotify link in Planning Center changed since a match was chosen.',
};

const LINK_KINDS: Record<string, string> = { spotify: 'Spotify', youtube: 'YouTube', apple_music: 'Apple Music', other: 'Link' };

type Key = { songId: string; arrangementId: string | null };
const sameKey = (a: Key, b: Key) => a.songId === b.songId && a.arrangementId === b.arrangementId;

/** Router state a "Change match" link may carry: the song's PCO title and author for the heading. */
export interface FocusState {
  title?: string | null;
  author?: string | null;
}

/** Saves a choice; the review list drops the song at once and the playlists that use it re-sync on the server. */
function useChoose(onDone: (msg: string) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ key, trackId }: { key: Key; trackId: string }) => api.chooseTrack(key.songId, key.arrangementId, trackId),
    onSuccess: (res, { key }) => {
      qc.setQueryData<ReviewItem[]>(['review'], (old) => old?.filter((i) => !sameKey(i, key)));
      void qc.invalidateQueries({ queryKey: ['review'] });
      void qc.invalidateQueries({ queryKey: ['review-count'] });
      void qc.invalidateQueries({ queryKey: ['mappings'] });
      void qc.invalidateQueries({ queryKey: ['mapping-songs'] });
      const updated = res.syncs.filter((s) => s.result === 'updated').length;
      const failed = res.syncs.filter((s) => s.result === 'error').length;
      let msg = 'Match saved.';
      if (updated) msg += ` ${plural(updated, 'playlist')} updated.`;
      if (failed) msg += ` ${plural(failed, 'playlist')} couldn’t sync; check the dashboard.`;
      onDone(msg);
    },
  });
}

function SongDetails({ song, fallbackTitle }: { song: PlanSong | null; fallbackTitle: string }) {
  if (!song) return <h2 className="review-title">{fallbackTitle}</h2>;
  const rows: [string, string | number | null][] = [
    ['Author', song.author],
    ['CCLI', song.ccli],
    ['Arrangement', song.arrangementName],
    ['Key', song.key],
    ['BPM', song.bpm],
  ];
  return (
    <>
      <h2 className="review-title">{song.title}</h2>
      <dl className="facts">
        {rows
          .filter(([, v]) => v !== null && v !== '')
          .map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
      </dl>
      {song.links.length > 0 && (
        <ul className="song-links">
          {song.links.map((l, i) => {
            const href = httpUrl(l.url);
            const label = `${LINK_KINDS[l.kind] ?? 'Link'} (${l.source === 'arrangement' ? 'arrangement' : 'song'})`;
            return (
              <li key={`${l.url}-${i}`}>
                {href ? (
                  <a href={href} target="_blank" rel="noopener noreferrer">
                    {label}
                  </a>
                ) : (
                  <>
                    <span className="muted">{label}: </span>
                    <code>{l.url}</code>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function Candidates({
  label,
  tracks,
  currentId,
  onUse,
  busy,
}: {
  label: string;
  tracks: SpotifyTrack[];
  currentId?: string | null;
  onUse: (t: SpotifyTrack) => void;
  busy: boolean;
}) {
  return (
    <ul className="candidates" aria-label={label}>
      {tracks.map((t) => (
        <li key={t.id}>
          <CandidateCard track={t} current={t.id === currentId} busy={busy} onUse={() => onUse(t)} />
        </li>
      ))}
    </ul>
  );
}

/** Manual Spotify search for one song. */
function SearchBox({ songKey, onUse, busy }: { songKey: Key; onUse: (t: SpotifyTrack) => void; busy: boolean }) {
  const id = useId();
  const [text, setText] = useState('');
  const [q, setQ] = useState<string | null>(null);
  const results = useQuery({
    queryKey: ['review-search', songKey.songId, songKey.arrangementId, q],
    queryFn: () => api.reviewSearch(songKey.songId, songKey.arrangementId, q!),
    enabled: q !== null,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) setQ(text.trim());
  };
  return (
    <div className="review-search">
      <form onSubmit={submit} className="search-row">
        <div className="field">
          <label htmlFor={`${id}-q`}>Search Spotify</label>
          <input id={`${id}-q`} type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Title, artist or a Spotify link" />
        </div>
        <button type="submit" className="secondary" disabled={!text.trim()}>
          Search
        </button>
      </form>
      {results.isFetching && <p className="muted">Searching…</p>}
      {results.isError && (
        <p className="error" role="alert">
          {friendlyError(results.error)}
        </p>
      )}
      {results.isSuccess && results.data.length === 0 && <p className="muted">No clean (non-explicit) tracks found for “{q}”.</p>}
      {results.isSuccess && results.data.length > 0 && (
        <Candidates label={`Search results for ${q}`} tracks={results.data} onUse={onUse} busy={busy} />
      )}
    </div>
  );
}

function ReviewRow({ item, onSaved }: { item: ReviewItem; onSaved: (msg: string) => void }) {
  const choose = useChoose(onSaved);
  const use = (t: SpotifyTrack) => choose.mutate({ key: item, trackId: t.id });
  return (
    <article className="review-item">
      <div className="review-song">
        <SongDetails song={item.song} fallbackTitle={item.song.title} />
        <p className="review-reason">{REASONS[item.reason]}</p>
        {item.usedBy.length > 0 && <p className="muted small">Used by {item.usedBy.map((u) => u.name).join(', ')}</p>}
      </div>
      <div className="review-picks">
        {item.candidates.length > 0 ? (
          <Candidates label={`Spotify candidates for ${item.song.title}`} tracks={item.candidates} currentId={item.current?.id} onUse={use} busy={choose.isPending} />
        ) : (
          <p className="muted">No candidates. Search below.</p>
        )}
        {choose.isError && (
          <p className="error" role="alert">
            {friendlyError(choose.error)}
          </p>
        )}
        <SearchBox songKey={item} onUse={use} busy={choose.isPending} />
      </div>
    </article>
  );
}

/** One song from ?songId=: its review item if it has one, else a fresh search (to change a confident match). */
function FocusedSong({ songKey, items, onSaved }: { songKey: Key; items: ReviewItem[]; onSaved: (msg: string) => void }) {
  const location = useLocation();
  const state = (location.state ?? {}) as FocusState;
  const item = items.find((i) => sameKey(i, songKey));
  const [saved, setSaved] = useState(false);
  const choose = useChoose((msg) => {
    setSaved(true);
    onSaved(msg);
  });
  const suggestions = useQuery({
    queryKey: ['review-search', songKey.songId, songKey.arrangementId, null],
    queryFn: () => api.reviewSearch(songKey.songId, songKey.arrangementId),
    enabled: !item,
  });
  if (item && !saved) return <ReviewRow item={item} onSaved={onSaved} />;
  const use = (t: SpotifyTrack) => choose.mutate({ key: songKey, trackId: t.id });
  const noQuery = suggestions.error instanceof ApiError && suggestions.error.code === 'query_required';
  return (
    <article className="review-item">
      <div className="review-song">
        <h2 className="review-title">{state.title ?? 'This song'}</h2>
        {state.author && <p className="muted">{state.author}</p>}
        <p className="muted small">Choose another Spotify track. The choice is saved for this arrangement and every playlist using it re-syncs.</p>
      </div>
      <div className="review-picks">
        {suggestions.isPending && !item && <p className="muted">Finding suggestions…</p>}
        {suggestions.isError && !noQuery && (
          <p className="error" role="alert">
            {friendlyError(suggestions.error)}
          </p>
        )}
        {suggestions.isSuccess && suggestions.data.length > 0 && (
          <Candidates label="Spotify suggestions" tracks={suggestions.data} onUse={use} busy={choose.isPending} />
        )}
        {(noQuery || (suggestions.isSuccess && suggestions.data.length === 0)) && <p className="muted">No suggestions. Search below.</p>}
        {choose.isError && (
          <p className="error" role="alert">
            {friendlyError(choose.error)}
          </p>
        )}
        <SearchBox songKey={songKey} onUse={use} busy={choose.isPending} />
      </div>
    </article>
  );
}

export function Review() {
  const [params] = useSearchParams();
  const songId = params.get('songId');
  const focus: Key | null = songId ? { songId, arrangementId: params.get('arrangementId') || null } : null;
  const review = useQuery({ queryKey: ['review'], queryFn: api.review });
  const [message, setMessage] = useState('');

  return (
    <>
      <PageHeader
        kicker="Songs"
        title={focus ? 'Change match' : 'Needs review'}
        lede={
          focus
            ? undefined
            : 'Check these songs and pick the right Spotify track. A choice is saved for the arrangement and the playlists that use it update straight away.'
        }
      />
      {focus ? (
        <p>
          <Link to="/review">See all songs that need review</Link>
        </p>
      ) : null}
      <p role="status" className={message ? 'ok' : 'visually-hidden'}>
        {message}
      </p>
      {review.isPending && <p className="muted">Loading…</p>}
      {review.isError && (
        <p className="error" role="alert">
          {friendlyError(review.error)}
        </p>
      )}
      {review.isSuccess &&
        (focus ? (
          <FocusedSong key={`${focus.songId}:${focus.arrangementId ?? ''}`} songKey={focus} items={review.data} onSaved={setMessage} />
        ) : review.data.length === 0 ? (
          <p className="empty">Nothing needs review. Every song has a confident match.</p>
        ) : (
          review.data.map((item) => <ReviewRow key={`${item.songId}:${item.arrangementId ?? ''}`} item={item} onSaved={setMessage} />)
        ))}
    </>
  );
}
