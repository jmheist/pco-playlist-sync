import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import type { PlaylistType } from '../../shared/types';
import { api, ApiError, friendlyError, type CreateMapping, type MappingWithSync, type Plan } from '../api';
import { focusNameProblemOnEnter, namePlanOf, nextPlanOf } from './PlaylistNameField';
import { PlaylistPicker, pickerReady, toPlaylistChoice, type PickerValue } from './PlaylistPicker';

const TYPES: { value: PlaylistType; label: string; hint: string }[] = [
  { value: 'setlist', label: 'Setlist', hint: 'The songs of the next service, in order. Moves on after each service.' },
  { value: 'songbook', label: 'Songbook', hint: 'Every song from recent and upcoming services, for learning the repertoire.' },
  { value: 'plan', label: 'One plan', hint: 'The songs of one specific plan, such as a special service.' },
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
  planId: string | null;
  weeksBack: number;
  weeksAhead: number;
  name: string;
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
  const [planId, setPlanId] = useState(initial?.planId ?? '');
  const [weeksBack, setWeeksBack] = useState(String(initial?.weeksBack ?? DEFAULT_WEEKS_BACK));
  const [weeksAhead, setWeeksAhead] = useState(String(initial?.weeksAhead ?? DEFAULT_WEEKS_AHEAD));
  const [playlist, setPlaylist] = useState<PickerValue>(
    initial ? { kind: 'create', name: initial.name, isPublic: initial.isPublic } : null,
  );
  const [error, setError] = useState<string | null>(null);

  const serviceTypes = useQuery({ queryKey: ['service-types'], queryFn: api.serviceTypes });
  const plans = useQuery({
    queryKey: ['plans', serviceTypeId],
    queryFn: () => api.plans(serviceTypeId),
    enabled: type !== 'songbook' && serviceTypeId !== '', // plan: to choose one; setlist: to preview its name
  });

  const st = serviceTypes.data?.find((t) => t.id === serviceTypeId);
  const plan = plans.data?.find((p) => p.id === planId);
  const namePlan = type === 'plan' ? plan : type === 'setlist' ? nextPlanOf(plans.data) : undefined;
  const suggestedName = !st
    ? ''
    : type === 'setlist'
      ? `${st.name} – Setlist`
      : type === 'songbook'
        ? `${st.name} – Songbook`
        : (plan?.title ?? (plan ? `${st.name} – ${planLabel(plan)}` : st.name));

  const save = useMutation({
    mutationFn: (body: CreateMapping) => api.createMapping(body),
    onSuccess: (result) => {
      void qc.invalidateQueries({ queryKey: ['mappings'] });
      void qc.invalidateQueries({ queryKey: ['spotify-playlists'] });
      void qc.invalidateQueries({ queryKey: ['review-count'] });
      setPlaylist(null);
      setPlanId('');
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
    (type !== 'plan' || planId !== '') &&
    (!songbook || (weeksValid(weeksBack) && weeksValid(weeksAhead))) &&
    pickerReady(playlist, suggestedName, type) &&
    !save.isPending;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || !playlist) return;
    setError(null);
    save.mutate({
      type,
      serviceTypeId,
      ...(type === 'plan' ? { planId } : {}),
      playlist: toPlaylistChoice(playlist, suggestedName),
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
                setPlanId('');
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
            setPlanId('');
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
        <div className="field">
          <label htmlFor={`${id}-plan`}>Plan</label>
          <select id={`${id}-plan`} value={planId} onChange={(e) => setPlanId(e.target.value)} disabled={!plans.isSuccess}>
            <option value="">{plans.isPending ? 'Loading plans…' : 'Choose a plan'}</option>
            {/* Duplicating a plan playlist whose plan is over: keep offering that plan. */}
            {initial?.planId && planId === initial.planId && serviceTypeId === initial.serviceTypeId && plans.isSuccess &&
              !plans.data.some((p) => p.id === initial.planId) && <option value={initial.planId}>The original’s plan</option>}
            {plans.data?.map((p) => (
              <option key={p.id} value={p.id}>
                {planLabel(p)}
              </option>
            ))}
          </select>
          {plans.isSuccess && plans.data.length === 0 && <p className="muted">No plans in the next 90 days for this service type.</p>}
          {plans.isError && (
            <p className="error" role="alert">
              {friendlyError(plans.error)}
            </p>
          )}
        </div>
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
        previewPlan={namePlan ? namePlanOf(namePlan) : null}
      />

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
