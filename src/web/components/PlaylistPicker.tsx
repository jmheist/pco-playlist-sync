import { useQuery } from '@tanstack/react-query';
import { useId, useMemo, useState } from 'react';
import type { NamePlan } from '../../shared/playlistName';
import type { PlaylistType } from '../../shared/types';
import { api, friendlyError, type OwnPlaylist, type PlaylistChoice } from '../api';
import { nameReady, PlaylistNameField } from './PlaylistNameField';

export type PickerValue =
  | { kind: 'existing'; id: string; trackCount: number; confirmed: boolean }
  /** name null = use the suggested name. */
  | { kind: 'create'; name: string | null; isPublic: boolean }
  | null;

/** The name shown (and sent) for a new playlist. */
const createName = (v: { name: string | null }, suggestedName: string) => (v.name ?? suggestedName).trim();

/** True when the choice can be saved: a new playlist needs a valid name, one with tracks needs the replace confirmation. */
export function pickerReady(v: PickerValue, suggestedName: string, type: PlaylistType, planCount = 1): boolean {
  if (!v) return false;
  if (v.kind === 'create') return nameReady(createName(v, suggestedName), type, planCount);
  return v.trackCount === 0 || v.confirmed;
}

/** The API choice. A new playlist is sent with exactly the name shown in the form. */
export function toPlaylistChoice(v: Exclude<PickerValue, null>, suggestedName: string): PlaylistChoice {
  if (v.kind === 'existing') return { existingId: v.id };
  return { create: { name: createName(v, suggestedName), public: v.isPublic } };
}

export function replaceText(n: number): string {
  return n === 1
    ? 'This will replace the 1 track currently on this playlist.'
    : `This will replace the ${n} tracks currently on this playlist.`;
}

interface Props {
  value: PickerValue;
  onChange: (v: PickerValue) => void;
  /** Name offered for a new playlist (editable). */
  suggestedName: string;
  /** When editing a mapping, its own playlist is not "in use". */
  selfMappingId?: string;
  /** The kind of playlist, for which name placeholders are allowed. */
  type: PlaylistType;
  /** The plan a new playlist's name placeholders would be filled from now. */
  previewPlan: NamePlan | null;
  /** Plans playlists: how many plans are followed. */
  planCount?: number;
}

const tracks = (n: number) => (n === 1 ? '1 track' : `${n} tracks`);

/** Choose one of the connected account's own playlists, or a new one. Playlists used by other mappings are shown but can't be picked. */
export function PlaylistPicker({ value, onChange, suggestedName, selfMappingId, type, previewPlan, planCount = 1 }: Props) {
  const group = useId();
  const [search, setSearch] = useState('');
  const playlists = useQuery({ queryKey: ['spotify-playlists'], queryFn: api.spotifyPlaylists });
  const mappings = useQuery({ queryKey: ['mappings'], queryFn: api.mappings });

  const usedBy = useMemo(() => new Map((mappings.data ?? []).map((m) => [m.id, m.name])), [mappings.data]);
  const filtered = useMemo(() => {
    const q = search.trim().toLocaleLowerCase();
    const all = playlists.data ?? [];
    return q ? all.filter((p) => p.name.toLocaleLowerCase().includes(q)) : all;
  }, [playlists.data, search]);

  const inUse = (p: OwnPlaylist) => p.inUseByMappingId !== null && p.inUseByMappingId !== selfMappingId;
  const pick = (p: OwnPlaylist) => onChange({ kind: 'existing', id: p.id, trackCount: p.trackCount, confirmed: false });

  return (
    <fieldset className="picker">
      <legend>Spotify playlist</legend>

      <label className="picker-option picker-create">
        <input
          type="radio"
          name={group}
          checked={value?.kind === 'create'}
          onChange={() => onChange({ kind: 'create', name: null, isPublic: false })}
        />
        <span className="picker-cover picker-cover-new" aria-hidden="true">
          +
        </span>
        <span className="picker-text">
          <span className="picker-name">Create a new playlist</span>
          <span className="picker-meta">Made on Spotify when you save</span>
        </span>
      </label>

      {value?.kind === 'create' && (
        <div className="picker-detail">
          <PlaylistNameField
            id={`${group}-name`}
            label="Playlist name"
            value={value.name ?? suggestedName}
            onChange={(name) => onChange({ ...value, name })}
            type={type}
            previewPlan={previewPlan}
            planCount={planCount}
          />
          <label className="check">
            <input type="checkbox" checked={value.isPublic} onChange={(e) => onChange({ ...value, isPublic: e.target.checked })} />
            Public playlist (anyone with the link can find it on Spotify)
          </label>
        </div>
      )}

      <div className="field picker-search">
        <label htmlFor={`${group}-search`}>Search your playlists</label>
        <input id={`${group}-search`} type="search" value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" />
      </div>

      {playlists.isPending && <p className="muted">Loading playlists…</p>}
      {playlists.isError && (
        <p className="error" role="alert">
          {friendlyError(playlists.error)}
        </p>
      )}
      {playlists.isSuccess && filtered.length === 0 && (
        <p className="muted">{search.trim() ? `No playlists match “${search.trim()}”.` : 'This Spotify account has no playlists yet.'}</p>
      )}

      <ul className="picker-list">
        {filtered.map((p) => {
          const used = inUse(p);
          const selected = value?.kind === 'existing' && value.id === p.id;
          return (
            <li key={p.id}>
              <label className={`picker-option${used ? ' is-used' : ''}`}>
                <input type="radio" name={group} checked={selected} disabled={used} onChange={() => pick(p)} />
                {p.imageUrl ? (
                  <img className="picker-cover" src={p.imageUrl} alt="" width={44} height={44} loading="lazy" />
                ) : (
                  <span className="picker-cover" aria-hidden="true" />
                )}
                <span className="picker-text">
                  <span className="picker-name">{p.name}</span>
                  <span className="picker-meta">
                    {tracks(p.trackCount)}, {p.public ? 'public' : 'private'}
                  </span>
                  {used && <span className="picker-used">Used by {usedBy.get(p.inUseByMappingId!) ?? 'another playlist mapping'}</span>}
                </span>
              </label>
            </li>
          );
        })}
      </ul>

      {value?.kind === 'existing' && value.trackCount > 0 && (
        <div className="picker-detail picker-replace">
          <p>{replaceText(value.trackCount)}</p>
          <label className="check">
            <input type="checkbox" checked={value.confirmed} onChange={(e) => onChange({ ...value, confirmed: e.target.checked })} />
            Replace the tracks on this playlist
          </label>
        </div>
      )}
    </fieldset>
  );
}
