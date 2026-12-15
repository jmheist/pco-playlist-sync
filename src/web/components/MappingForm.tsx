import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import type { PlaylistType } from '../../shared/types';
import { api, ApiError, friendlyError, type CreateMapping, type MappingWithSync, type Plan, type PlanRefLite } from '../api';
import { namePlanFrom } from '../../shared/playlistName';
import { focusNameProblemOnEnter, namePlanOf, nextPlanOf } from './PlaylistNameField';
import { PlanChecklist, usePlanWindow } from './PlanChecklist';
import { descriptionReady, PlaylistDescriptionField } from './PlaylistDescriptionField';
import { PlaylistPicker, pickerReady, toPlaylistChoice, type PickerValue } from './PlaylistPicker';

const TYPES: { value: PlaylistType; label: string; hint: string }[] = [
  { value: 'setlist', label: 'Setlist', hint: 'The songs of the next service, in order. Moves on after each service.' },
  { value: 'songbook', label: 'Songbook', hint: 'Every song from recent and upcoming services, for learning the repertoire.' },
  { value: 'plan', label: 'Plans', hint: 'The songs of one or more plans, such as a special service or a retreat weekend.' },
];

const DEFAULT_WEEKS_BACK = 8;
const DEFAULT_WEEKS_AHEAD = 4;

export function planLabel(p: Plan): string {
  const day = new Date(p.firstTimeStart).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  return p.title ? `${day}: ${p.title}` : day;
}

const weeksValid = (s: string) => /^\d{1,2}$/.test(s) && Number(s) <= 52;

/** Starting values, for duplicating a playlist. The copy always gets a new Spotify playlist. */
export interface MappingFormInitial {
  type: PlaylistType;
  serviceTypeId: string;
  planIds: string[];
  /** The original's plans still in Planning Center, to label ones outside the checklist's window. */
  plans?: PlanRefLite[];
  weeksBack: number;
  weeksAhead: number;
  name: string;
  /** The description as typed (blank = the default line). */
  description?: string;
  isPublic: boolean;
}

interface Props {
  onSaved?: (result: MappingWithSync) => void;
  initial?: MappingFormInitial;
}

/** Adds a mapping: what to follow in Planning Center and which Spotify playlist to keep in step with it. */
export function MappingForm({ onSaved, initial }: Props) {
  const id = useId();
  const qc = useQueryClient();
  const [type, setType] = useState<PlaylistType>(initial?.type ?? 'setlist');
  const [serviceTypeId, setServiceTypeId] = useState(initial?.serviceTypeId ?? '');
  const [planIds, setPlanIds] = useState<string[]>(initial?.planIds ?? []);
  const [weeksBack, setWeeksBack] = useState(String(initial?.weeksBack ?? DEFAULT_WEEKS_BACK));
  const [weeksAhead, setWeeksAhead] = useState(String(initial?.weeksAhead ?? DEFAULT_WEEKS_AHEAD));
  const [playlist, setPlaylist] = useState<PickerValue>(
    initial ? { kind: 'create', name: initial.name, isPublic: initial.isPublic } : null,
  );
  const [description, setDescription] = useState(initial?.description ?? '');
  const [error, setError] = useState<string | null>(null);

  const serviceTypes = useQuery({ queryKey: ['service-types'], queryFn: api.serviceTypes });
  const plans = useQuery({
    queryKey: ['plans', serviceTypeId],
    queryFn: () => api.plans(serviceTypeId),
    enabled: type === 'setlist' && serviceTypeId !== '', // to preview the setlist's name
  });
  const windowPlans = usePlanWindow(serviceTypeId, type === 'plan'); // the Plans checklist shares this query

  const st = serviceTypes.data?.find((t) => t.id === serviceTypeId);
  const plan = planIds.length === 1 ? windowPlans.data?.find((p) => p.id === planIds[0]) : undefined;
  const tickedPlans = (windowPlans.data ?? []).filter((p) => planIds.includes(p.id));
  const namePlan =
    type === 'plan'
      ? namePlanFrom(tickedPlans.map(namePlanOf))
      : type === 'setlist'
        ? (() => {
            const next = nextPlanOf(plans.data);
            return next ? namePlanOf(next) : null;
          })()
        : null;
  const planCount = type === 'plan' ? planIds.length : 1;
  const suggestedName = !st
    ? ''
    : type === 'setlist'
      ? `${st.name} – Setlist`
      : type === 'songbook'
        ? `${st.name} – Songbook`
        : planIds.length > 1
          ? `${st.name} – Plans`
          : (plan?.title ?? (plan ? `${st.name} – ${planLabel(plan)}` : st.name));

  const save = useMutation({
    mutationFn: (body: CreateMapping) => api.createMapping(body),
    onSuccess: (result) => {
      void qc.invalidateQueries({ queryKey: ['mappings'] });
      void qc.invalidateQueries({ queryKey: ['spotify-playlists'] });
      void qc.invalidateQueries({ queryKey: ['review-count'] });
      setPlaylist(null);
      setPlanIds([]);
      setDescription('');
      setError(null);
      onSaved?.(result);
    },
    onError: (e) => {
      setError(friendlyError(e));
      if (!(e instanceof ApiError)) return;
      if (e.code === 'confirm_replace_required' && playlist?.kind === 'existing') {
        const n = typeof e.body.trackCount === 'number' ? e.body.trackCount : Math.max(playlist.trackCount, 1);
        setPlaylist({ ...playlist, trackCount: n, confirmed: false });
      }
      if (e.code === 'playlist_in_use') {
        setPlaylist(null);
        void qc.invalidateQueries({ queryKey: ['spotify-playlists'] });
        void qc.invalidateQueries({ queryKey: ['mappings'] });
      }
    },
  });

  const songbook = type === 'songbook';
  const ready =
    serviceTypeId !== '' &&
    (type !== 'plan' || planIds.length > 0) &&
    (!songbook || (weeksValid(weeksBack) && weeksValid(weeksAhead))) &&
    pickerReady(playlist, suggestedName, type, planCount) &&
    descriptionReady(description, type) &&
    !save.isPending;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || !playlist) return;
    setError(null);
    save.mutate({
      type,
      serviceTypeId,
      ...(type === 'plan' ? { planIds } : {}),
      playlist: toPlaylistChoice(playlist, suggestedName),
      ...(description.trim() !== '' ? { description: description.trim() } : {}),
      ...(songbook ? { weeksBack: Number(weeksBack), weeksAhead: Number(weeksAhead) } : {}),
      confirmReplace: playlist.kind === 'existing' && playlist.confirmed,
    });
  }

  return (
    <form className="mapping-form" onSubmit={submit} onKeyDown={focusNameProblemOnEnter} noValidate>
      <fieldset className="choice-group">
        <legend>Kind of playlist</legend>
        {TYPES.map((t) => (
          <label key={t.value} className={`choice${type === t.value ? ' is-selected' : ''}`}>
            <input
              type="radio"
              name={`${id}-type`}
              value={t.value}
              checked={type === t.value}
              onChange={() => {
                setType(t.value);
                setPlanIds([]);
              }}
            />
            <span>
              <strong>{t.label}</strong>
              <span className="choice-hint">{t.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="field">
        <label htmlFor={`${id}-st`}>Service type in Planning Center</label>
        <select
          id={`${id}-st`}
          value={serviceTypeId}
          onChange={(e) => {
            setServiceTypeId(e.target.value);
            setPlanIds(e.target.value === initial?.serviceTypeId ? (initial?.planIds ?? []) : []);
          }}
          disabled={!serviceTypes.isSuccess}
        >
          <option value="">{serviceTypes.isPending ? 'Loading…' : 'Choose a service type'}</option>
          {serviceTypes.data?.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        {serviceTypes.isError && (
          <p className="error" role="alert">
            {friendlyError(serviceTypes.error)}
          </p>
        )}
      </div>

      {type === 'plan' && serviceTypeId !== '' && (
        <PlanChecklist
          id={`${id}-plans`}
          serviceTypeId={serviceTypeId}
          value={planIds}
          onChange={setPlanIds}
          keepIds={serviceTypeId === initial?.serviceTypeId ? initial?.planIds : undefined}
          keepPlans={initial?.plans}
        />
      )}

      {songbook && (
        <div className="field-row">
          <div className="field">
            <label htmlFor={`${id}-back`}>Weeks back</label>
            <input
              id={`${id}-back`}
              type="number"
              inputMode="numeric"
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
              inputMode="numeric"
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

      <PlaylistPicker
        value={playlist}
        onChange={setPlaylist}
        suggestedName={suggestedName}
        type={type}
        previewPlan={namePlan}
        planCount={planCount}
      />

      <PlaylistDescriptionField id={`${id}-description`} value={description} onChange={setDescription} type={type} />

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      <div className="actions">
        <button type="submit" className="primary" disabled={!ready}>
          {save.isPending ? 'Saving…' : 'Save playlist'}
        </button>
      </div>
    </form>
  );
}
