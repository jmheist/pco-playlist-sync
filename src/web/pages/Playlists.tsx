import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router';
import type { MatchSource } from '../../shared/types';
import { api, ApiError, friendlyError, type Mapping, type MappingSong, type UpdateMapping } from '../api';
import { PageHeader } from '../components/PageHeader';
import { ConfirmAction } from '../components/ConfirmAction';
import { MappingForm, planLabel, type MappingFormInitial } from '../components/MappingForm';
import { PlanChecklist, usePlanWindow } from '../components/PlanChecklist';
import { PlanList, useSetlistPlans, useWindow } from '../components/PlanList';
import { plansSummary, setlistSummary, songbookSummary } from '../planSummary';
import { SkipWordsField } from '../components/SkipWordsField';
import { MAX_PLAYLIST_NAME, namePlanFrom } from '../../shared/playlistName';
import { focusNameProblemOnEnter, namePlanOf, nameReady, nextPlanOf, PlaylistNameField } from '../components/PlaylistNameField';
import { descriptionReady, PlaylistDescriptionField } from '../components/PlaylistDescriptionField';
import { PlaylistPicker, pickerReady, toPlaylistChoice, type PickerValue } from '../components/PlaylistPicker';
import type { SkipInput } from '../../shared/planSkip';
import { formatDateTime, planRefLabel, planRefTime, plural, SPOTIFY_ID, upcomingPlans } from '../format';
import { sourceText, stateText, TYPE_LABELS } from '../mappingText';
import { Attention, Banners, resultText } from '../components/PlaylistStatus';
import type { FocusState } from './Review';

const SOURCES: Record<MatchSource, string> = { manual: 'Chosen by hand', pco_link: 'Planning Center link', auto: 'Automatic' };
const weeksValid = (s: string) => /^\d{1,2}$/.test(s) && Number(s) <= 52;

/** Upcoming plans of a setlist's service type (PCO read, cached per service type). */
function useUpcoming(m: Mapping, enabled: boolean) {
  const plans = useQuery({
    queryKey: ['plans', m.serviceTypeId],
    queryFn: () => api.plans(m.serviceTypeId!),
    enabled: enabled && m.serviceTypeId !== null,
  });
  return { ...plans, upcoming: plans.data ? upcomingPlans(plans.data) : [] };
}

export function useMappingMutation<T>(fn: (v: T) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['mappings'] });
      void qc.invalidateQueries({ queryKey: ['mapping-songs'] });
      void qc.invalidateQueries({ queryKey: ['review-count'] });
    },
  });
}

function PinControl({ m }: { m: Mapping }) {
  const id = useId();
  const plans = useUpcoming(m, true);
  const pin = useMappingMutation((planId: string | null) => api.pinPlan(m.id, planId));
  const pinnedListed = m.pinnedPlanId === null || plans.upcoming.some((p) => p.id === m.pinnedPlanId);
  return (
    <div className="field pin">
      <label htmlFor={`${id}-pin`}>Follow</label>
      <select
        id={`${id}-pin`}
        value={pin.isPending ? (pin.variables ?? '') : (m.pinnedPlanId ?? '')}
        onChange={(e) => pin.mutate(e.target.value || null)}
        disabled={pin.isPending || !plans.isSuccess}
        aria-describedby={`${id}-pin-note`}
      >
        <option value="">The next plan (rolls on after each service)</option>
        {!pinnedListed && <option value={m.pinnedPlanId!}>The pinned plan</option>}
        {plans.upcoming.map((p) => (
          <option key={p.id} value={p.id}>
            Pinned: {planLabel(p)}
          </option>
        ))}
      </select>
      <p id={`${id}-pin-note`} className="muted field-note">
        A pinned plan stays until its last service ends, then the setlist rolls on again.
      </p>
      {plans.isError && (
        <p className="error" role="alert">
          {friendlyError(plans.error)}
        </p>
      )}
      {pin.isError && (
        <p className="error" role="alert">
          {friendlyError(pin.error)}
        </p>
      )}
    </div>
  );
}

/** Duplicate plans on one day: the admin picks the one the setlist follows (it acts as a pin). The plans are the ones the last sync offered. */
function ChoosePlan({ m }: { m: Mapping }) {
  const choose = useMappingMutation((planId: string) => api.choosePlan(m.id, planId));
  const candidates = m.candidatePlans ?? [];
  return (
    <div className="choose-plan" role="group" aria-label={`Choose a plan for ${m.name}`}>
      <p>
        <strong>Choose a plan.</strong> More than one plan falls on the same day. The playlist keeps its songs until you pick the one it
        should follow.
      </p>
      {candidates.length === 0 && <p className="muted">Refresh this playlist to see the plans to choose from.</p>}
      <div className="choose-plan-options">
        {candidates.map((p) => {
          const time = planRefTime(p);
          return (
            <button key={p.id} type="button" className="secondary" onClick={() => choose.mutate(p.id)} disabled={choose.isPending}>
              {planRefLabel(p)}
              {time && <span className="muted">&nbsp;· {time}</span>}
            </button>
          );
        })}
      </div>
      {choose.isError && (
        <p className="error" role="alert">
          {friendlyError(choose.error)}
        </p>
      )}
    </div>
  );
}

export function EditMapping({ m, onDone }: { m: Mapping; onDone: () => void }) {
  const id = useId();
  const typedName = m.nameTemplate ?? m.name;
  const [name, setName] = useState(typedName);
  const typedDescription = m.description ?? '';
  const [description, setDescription] = useState(typedDescription);
  const [enabled, setEnabled] = useState(m.enabled);
  const [isPublic, setPublic] = useState(m.public);
  const [weeksBack, setWeeksBack] = useState(String(m.weeksBack));
  const [weeksAhead, setWeeksAhead] = useState(String(m.weeksAhead));
  const [swap, setSwap] = useState(false);
  const [playlist, setPlaylist] = useState<PickerValue>(null);
  const [error, setError] = useState<string | null>(null);
  const save = useMappingMutation((body: UpdateMapping) => api.updateMapping(m.id, body));
  const songbook = m.type === 'songbook';
  const isPlan = m.type === 'plan';
  const [serviceTypeId, setServiceTypeId] = useState(m.serviceTypeId ?? '');
  // The plans the playlist follows: every chosen plan except ones Planning Center says are gone. Plans whose lookup
  // failed stay selected (shown unlabelled). Saving a changed set sends exactly these ticks, so gone plans drop then.
  const foundIds = followedPlanIds(m);
  const [planIds, setPlanIds] = useState<string[]>(foundIds);
  const [skipWords, setSkipWords] = useState<string[]>(m.skipWords);
  const hasSkipWords = m.type !== 'plan';
  const stChanged = serviceTypeId !== (m.serviceTypeId ?? '');
  const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const planChanged = isPlan && !sameSet(planIds, foundIds);
  const globalSkipWords = useQuery({ queryKey: ['settings'], queryFn: api.settings, enabled: hasSkipWords });
  const serviceTypes = useQuery({ queryKey: ['service-types'], queryFn: api.serviceTypes });
  // Plans of the chosen service type: to pick a plan playlist's plan, and for the name's preview.
  const plans = useQuery({
    queryKey: ['plans', serviceTypeId],
    queryFn: () => api.plans(serviceTypeId),
    enabled: m.type === 'setlist' && serviceTypeId !== '',
  });
  const windowPlans = usePlanWindow(serviceTypeId, isPlan);
  const followed = isPlan
    ? undefined
    : (plans.data?.find((p) => p.id === (stChanged ? '' : m.currentPlanId)) ?? (m.type === 'setlist' ? nextPlanOf(plans.data) : undefined));
  const previewPlan = isPlan
    ? namePlanFrom((windowPlans.data ?? []).filter((p) => planIds.includes(p.id)).map(namePlanOf))
    : followed
      ? namePlanOf(followed)
      : null;
  // The name and plan-count rule applies only to what the user changed: a stored name that is no longer valid for
  // its plans (as the server also allows) must not block saving something else.
  const nameChecked = name.trim() !== typedName || planChanged;
  const planCount = isPlan && nameChecked ? planIds.length : 1;
  const pickerPlanCount = isPlan ? planIds.length : 1; // a new playlist's name is always checked

  const body: UpdateMapping = {};
  if (name.trim() !== typedName) body.name = name.trim();
  if (description.trim() !== typedDescription.trim()) body.description = description.trim() === '' ? null : description.trim();
  if (stChanged) body.serviceTypeId = serviceTypeId;
  if (isPlan && (planChanged || stChanged) && planIds.length > 0) body.planIds = planIds;
  if (hasSkipWords && skipWords.join('\n') !== m.skipWords.join('\n')) body.skipWords = skipWords;
  if (enabled !== m.enabled) body.enabled = enabled;
  if (isPublic !== m.public) body.public = isPublic;
  if (songbook && weeksValid(weeksBack) && Number(weeksBack) !== m.weeksBack) body.weeksBack = Number(weeksBack);
  if (songbook && weeksValid(weeksAhead) && Number(weeksAhead) !== m.weeksAhead) body.weeksAhead = Number(weeksAhead);
  if (swap && playlist) {
    body.playlist = toPlaylistChoice(playlist, name.trim() || m.name);
    body.confirmReplace = playlist.kind === 'existing' && playlist.confirmed;
  }
  const ready =
    (!nameChecked || nameReady(name, m.type, planCount)) &&
    (description.trim() === typedDescription.trim() || descriptionReady(description, m.type)) &&
    serviceTypeId !== '' &&
    (!isPlan || planIds.length > 0) &&
    (!songbook || (weeksValid(weeksBack) && weeksValid(weeksAhead))) &&
    (!swap || playlist === null || pickerReady(playlist, name.trim() || m.name, m.type, pickerPlanCount)) &&
    !save.isPending;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    if (Object.keys(body).length === 0) {
      onDone();
      return;
    }
    setError(null);
    save.mutate(body, {
      onSuccess: onDone,
      onError: (err) => {
        setError(friendlyError(err));
        if (err instanceof ApiError && err.code === 'confirm_replace_required' && playlist?.kind === 'existing') {
          const n = typeof err.body.trackCount === 'number' ? err.body.trackCount : Math.max(playlist.trackCount, 1);
          setPlaylist({ ...playlist, trackCount: n, confirmed: false });
        }
      },
    });
  };

  return (
    <form className="edit-mapping" onSubmit={submit} onKeyDown={focusNameProblemOnEnter} noValidate>
      <PlaylistNameField
        id={`${id}-name`}
        label="Name"
        value={name}
        onChange={setName}
        type={m.type}
        previewPlan={previewPlan}
        planCount={planCount}
        note="Also renames the playlist on Spotify."
      />
      <PlaylistDescriptionField
        id={`${id}-description`}
        value={description}
        onChange={setDescription}
        type={m.type}
        clearing={typedDescription !== '' && description.trim() === ''}
      />
      <div className="field">
        <label htmlFor={`${id}-st`}>Service type in Planning Center</label>
        <select
          id={`${id}-st`}
          value={serviceTypeId}
          onChange={(e) => {
            setServiceTypeId(e.target.value);
            setPlanIds(e.target.value === m.serviceTypeId ? foundIds : []);
          }}
          disabled={!serviceTypes.isSuccess}
        >
          {!serviceTypes.isSuccess && <option value={serviceTypeId}>{m.serviceTypeName ?? 'Loading…'}</option>}
          {serviceTypes.data?.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </div>
      {isPlan && serviceTypeId !== '' && (
        <PlanChecklist
          id={`${id}-plans`}
          serviceTypeId={serviceTypeId}
          value={planIds}
          onChange={setPlanIds}
          keepIds={stChanged ? undefined : foundIds}
          keepPlans={m.plans}
        />
      )}
      {(stChanged || planChanged) && (
        <p className="note">
          The playlist will follow {isPlan ? (planIds.length === 1 ? 'the new plan' : 'the new plans') : 'the new service type'} from the next sync, which runs when you save.
          {m.type === 'setlist' ? ' Its pin and same-day plan choices are cleared.' : ''} The Spotify playlist stays the same.
        </p>
      )}
      <label className="check">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        Keep this playlist in sync
      </label>
      <label className="check">
        <input type="checkbox" checked={isPublic} onChange={(e) => setPublic(e.target.checked)} />
        Public playlist (anyone with the link can find it on Spotify)
      </label>
      {songbook && (
        <div className="field-row">
          <div className="field">
            <label htmlFor={`${id}-back`}>Weeks back</label>
            <input
              id={`${id}-back`}
              type="number"
              min={0}
              max={52}
              value={weeksBack}
              onChange={(e) => setWeeksBack(e.target.value)}
              aria-invalid={!weeksValid(weeksBack)}
            />
          </div>
          <div className="field">
            <label htmlFor={`${id}-ahead`}>Weeks ahead</label>
            <input
              id={`${id}-ahead`}
              type="number"
              min={0}
              max={52}
              value={weeksAhead}
              onChange={(e) => setWeeksAhead(e.target.value)}
              aria-invalid={!weeksValid(weeksAhead)}
            />
          </div>
          <p className="muted field-note">Songs from services in this window, 0 to 52 weeks each way.</p>
        </div>
      )}
      {swap ? (
        <>
          <PlaylistPicker
            value={playlist}
            onChange={setPlaylist}
            suggestedName={name.trim() || m.name}
            selfMappingId={m.id}
            type={m.type}
            previewPlan={previewPlan}
            planCount={pickerPlanCount}
          />
          <p className="muted small">The current playlist stays on Spotify as it is.</p>
        </>
      ) : (
        <p>
          <button type="button" className="link" onClick={() => setSwap(true)}>
            Use a different Spotify playlist
          </button>
        </p>
      )}
      {hasSkipWords && (
        <fieldset className="edit-plans">
          <legend>Plans</legend>
          <p className="muted small">Changes here take effect right away.</p>
          {m.type === 'setlist' && m.state !== 'frozen' && <PinControl m={m} />}
          <PlanList m={m} globalWords={globalSkipWords.data?.skipWords} />
          <SkipWordsField
            id={`${id}-skip`}
            label="Skip plans whose title contains"
            help="Only this playlist. To skip words like 'Funeral' or 'Wedding' in every playlist, add them in Settings."
            value={skipWords}
            onChange={setSkipWords}
          />
        </fieldset>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="primary" disabled={!ready}>
          {save.isPending ? 'Saving…' : 'Save changes'}
        </button>
        <button type="button" className="link" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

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

/** A mapping's chosen plans minus the ones Planning Center says no longer exist. */
function followedPlanIds(m: Mapping): string[] {
  return m.planIds.filter((id) => !m.missingPlanIds.includes(id));
}

/** The add form's starting values for a copy of a playlist: same settings, a new Spotify playlist. */
export function duplicateOf(m: Mapping): MappingFormInitial {
  return {
    type: m.type,
    serviceTypeId: m.serviceTypeId ?? '',
    planIds: followedPlanIds(m),
    plans: m.plans,
    weeksBack: m.weeksBack,
    weeksAhead: m.weeksAhead,
    name: `${m.nameTemplate ?? m.name} (copy)`.slice(0, MAX_PLAYLIST_NAME),
    description: m.description ?? '',
    isPublic: m.public,
  };
}

/** One line on the card: what a setlist follows next, how big a songbook is, or which plans a Plans playlist has. */
function PlanSummary({ m, globalWords }: { m: Mapping; globalWords: string[] | undefined }) {
  const setlist = m.type === 'setlist';
  const setlistPlans = useSetlistPlans(m, setlist && m.state !== 'frozen');
  const windowPlans = useWindow(m, m.type === 'songbook' && m.state !== 'frozen');
  const input: SkipInput = { skippedPlanIds: m.skippedPlanIds, playlistWords: m.skipWords, globalWords: globalWords ?? [], pinnedPlanId: m.pinnedPlanId };
  let text = '';
  if (m.type === 'plan') text = plansSummary(m.plans);
  else if (globalWords !== undefined) {
    if (setlist && setlistPlans.data) text = setlistSummary({ upcoming: upcomingPlans(setlistPlans.data).slice(0, 6), input });
    if (m.type === 'songbook' && windowPlans.data) text = songbookSummary({ plans: windowPlans.data, input });
  }
  return (
    <>
      {text && <p className="plan-summary">{text}</p>}
      {m.type === 'plan' && m.missingPlanCount > 0 && (
        <p className="muted small">
          {m.missingPlanCount === 1 ? '1 plan is' : `${m.missingPlanCount} plans are`} no longer in Planning Center
        </p>
      )}
    </>
  );
}

function MappingPanel({ m, onDuplicate }: { m: Mapping; onDuplicate: (m: Mapping) => void }) {
  const qc = useQueryClient();
  const [view, setView] = useState<'none' | 'edit' | 'songs'>('none');
  const [more, setMore] = useState(false);
  const del = useMappingMutation(() => api.deleteMapping(m.id));
  const refresh = useMutation({
    mutationFn: () => api.syncMapping(m.id),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['mappings'] });
      void qc.invalidateQueries({ queryKey: ['mapping-songs'] });
      void qc.invalidateQueries({ queryKey: ['review-count'] });
    },
  });
  const state = stateText(m);
  const settings = useQuery({ queryKey: ['settings'], queryFn: api.settings, enabled: m.type !== 'plan' });
  const toggle = (v: 'edit' | 'songs') => setView(view === v ? 'none' : v);
  const moreId = `more-${m.id}`;
  return (
    <article className={view === 'none' ? 'card' : 'card card-open'} id={`mapping-${m.id}`} aria-labelledby={`pl-${m.id}`}>
      <header className="card-head">
        <div>
          <p className="kicker">
            {TYPE_LABELS[m.type]} · {m.serviceTypeName ?? 'Unknown service type'}
          </p>
          <h2 id={`pl-${m.id}`} className="card-title">
            {m.name}
          </h2>
        </div>
        <span className={`tag tag-${state.tone}`}>{state.label}</span>
      </header>
      <dl className="facts">
        <div>
          <dt>From</dt>
          <dd>{sourceText(m)}</dd>
        </div>
        <div>
          <dt>Visibility</dt>
          <dd>{m.public ? 'Public' : 'Private'}</dd>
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
      <PlanSummary m={m} globalWords={settings.data?.skipWords} />
      {m.state === 'frozen' && (
        <p className="muted small">This plan is over, so the playlist no longer changes. It stays on Spotify; delete the mapping when you no longer need it.</p>
      )}
      {m.attentionReason === 'choose_plan' && <ChoosePlan m={m} />}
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
      {del.isError && (
        <p className="error" role="alert">
          {friendlyError(del.error)}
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
        <button type="button" className="secondary" aria-expanded={view === 'songs'} aria-label={`Songs on ${m.name}`} onClick={() => toggle('songs')}>
          Songs
        </button>
        <button type="button" className="secondary" aria-expanded={view === 'edit'} aria-label={`Edit ${m.name}`} onClick={() => toggle('edit')}>
          Edit
        </button>
        <button
          type="button"
          className="link"
          aria-expanded={more}
          aria-controls={moreId}
          aria-label={`More for ${m.name}`}
          onClick={() => setMore(!more)}
        >
          More
        </button>
      </div>
      {more && (
        <div className="card-actions" id={moreId}>
          <button type="button" className="secondary" aria-label={`Duplicate ${m.name}`} onClick={() => onDuplicate(m)}>
            Duplicate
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
        </div>
      )}
      {view === 'edit' && <EditMapping key={m.updatedAt} m={m} onDone={() => setView('none')} />}
      {view === 'songs' && <SongList m={m} />}
    </article>
  );
}

/** The home page: every playlist, how its last sync went, and everything you can do with it. */
export function Playlists() {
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
      void qc.invalidateQueries({ queryKey: ['mapping-songs'] });
      void qc.invalidateQueries({ queryKey: ['review-count'] });
    },
  });
  const [adding, setAdding] = useState(false);
  const [copyOf, setCopyOf] = useState<Mapping | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const duplicate = (m: Mapping) => {
    setCopyOf(m);
    setAdding(true);
    setMessage(null);
    requestAnimationFrame(() => document.getElementById('add-h')?.scrollIntoView?.({ block: 'start' }));
  };
  const close = () => {
    setAdding(false);
    setCopyOf(null);
  };
  const { hash } = useLocation();
  const loaded = mappings.isSuccess;

  // Links to one playlist (#mapping-<id>) land on its card once the list is there.
  useEffect(() => {
    if (loaded && hash.startsWith('#mapping-')) document.getElementById(hash.slice(1))?.scrollIntoView?.({ block: 'start' });
  }, [loaded, hash]);

  return (
    <>
      <PageHeader
        kicker={mappings.isSuccess ? `Spotify · ${plural(mappings.data.length, 'playlist')}` : 'Spotify'}
        title="Playlists"
        lede="Each playlist follows a Planning Center service type or plan. The app owns these playlists: tracks added by hand on Spotify are removed at the next change."
        action={
          <div className="actions">
            <button type="button" className="secondary" onClick={() => all.mutate()} disabled={all.isPending || !mappings.data?.length}>
              {all.isPending ? 'Refreshing all…' : 'Refresh all'}
            </button>
            <button type="button" className={adding ? 'secondary' : 'primary'} aria-expanded={adding} onClick={() => (adding ? close() : setAdding(true))}>
              {adding ? 'Close' : 'Add a playlist'}
            </button>
          </div>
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
      {message && (
        <p className="ok" role="status">
          {message}
        </p>
      )}
      {adding && (
        <section className="panel" aria-labelledby="add-h">
          <h2 id="add-h" tabIndex={-1}>
            {copyOf ? `Duplicate “${copyOf.name}”` : 'Add a playlist'}
          </h2>
          {copyOf && (
            <p className="muted">
              Same settings, saved as a new Spotify playlist. Change anything you like first; “{copyOf.name}” isn’t touched.
            </p>
          )}
          <MappingForm
            key={copyOf?.id ?? 'new'}
            initial={copyOf ? duplicateOf(copyOf) : undefined}
            onSaved={(r) => {
              close();
              setMessage(`${r.mapping.name} was added.`);
            }}
          />
        </section>
      )}
      {mappings.isPending && <p className="muted">Loading…</p>}
      {mappings.isError && (
        <p className="error" role="alert">
          {friendlyError(mappings.error)}
        </p>
      )}
      {mappings.isSuccess && mappings.data.length === 0 && !adding && <p className="empty">No playlists yet. Add one to start syncing.</p>}
      {mappings.isSuccess && (
        <div className="cards cards-wide">
          {mappings.data.map((m) => (
            <MappingPanel key={m.id} m={m} onDuplicate={duplicate} />
          ))}
        </div>
      )}
    </>
  );
}
