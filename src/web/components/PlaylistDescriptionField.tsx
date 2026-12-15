import { useRef } from 'react';
import { descriptionProblem, MAX_PLAYLIST_DESCRIPTION } from '../../shared/playlistDescription';
import { PLACEHOLDERS } from '../../shared/playlistName';
import type { PlaylistType } from '../../shared/types';

/** What a playlist's Spotify description is when none is set (the server writes the same line). */
export const DEFAULT_DESCRIPTION = 'Updated automatically from Planning Center by PCO Playlist Sync.';

/** True when the description can be saved for this kind of playlist. Blank means the default line. */
export const descriptionReady = (text: string, type: PlaylistType): boolean => descriptionProblem(text, type) === null;

interface Props {
  id: string;
  value: string;
  onChange: (text: string) => void;
  type: PlaylistType;
  /** Edit only: the playlist had a description and the box is now empty. */
  clearing?: boolean;
}

/** An optional playlist description with {plan-title}/{plan-date} help, a character count and an inline problem message. */
export function PlaylistDescriptionField({ id, value, onChange, type, clearing = false }: Props) {
  const input = useRef<HTMLTextAreaElement>(null);
  const problem = descriptionProblem(value, type);

  /** Puts a placeholder at the cursor (or the end) and keeps the cursor just after it. */
  function insert(placeholder: string) {
    const el = input.current;
    const token = `{${placeholder}}`;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    onChange(value.slice(0, start) + token + value.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  }

  const describedBy = [`${id}-count`, problem ? `${id}-problem` : null, !problem ? `${id}-help` : null].filter(Boolean).join(' ');

  return (
    <div className="field description-field">
      <label htmlFor={id}>Description</label>
      <textarea
        ref={input}
        id={id}
        rows={3}
        value={value}
        placeholder={DEFAULT_DESCRIPTION}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={problem !== null}
        aria-describedby={describedBy}
      />
      <div className={`muted field-note description-count${value.length > MAX_PLAYLIST_DESCRIPTION ? ' is-over' : ''}`} id={`${id}-count`}>
        {value.length} / {MAX_PLAYLIST_DESCRIPTION}
      </div>
      {problem && (
        <div className="error name-problem" id={`${id}-problem`} role="alert">
          <span aria-hidden="true">⚠ </span>
          {problem}
        </div>
      )}
      {!problem && (
        <div className="muted field-note name-help" id={`${id}-help`}>
          <p>
            Optional. Shown on Spotify under the playlist name; leave it empty for the default line.
            {type !== 'songbook' && (
              <>
                {' '}
                You can use{' '}
                {PLACEHOLDERS.map((p, i) => (
                  <span key={p}>
                    {i > 0 && ' and '}
                    <button type="button" className="placeholder-chip" onClick={() => insert(p)} aria-label={`Insert {${p}}`}>
                      {`{${p}}`}
                    </button>
                  </span>
                ))}{' '}
                here too.
              </>
            )}
          </p>
          {clearing && <p>The default line will be used for new playlists. The text already on Spotify stays as it is.</p>}
        </div>
      )}
    </div>
  );
}
