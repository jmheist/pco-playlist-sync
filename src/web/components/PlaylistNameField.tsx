import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import {
  hasPlaceholders,
  MAX_PLAYLIST_NAME,
  nameProblem,
  PLACEHOLDERS,
  renderName,
  stripPlaceholders,
  type NamePlan,
} from '../../shared/playlistName';
import type { PlaylistType } from '../../shared/types';
import type { Plan } from '../api';

/** True when the name can be saved for this kind of playlist. */
export const nameReady = (name: string, type: PlaylistType, planCount = 1): boolean =>
  name.trim() !== '' && nameProblem(name, type, planCount) === null;

/** The plan facts a preview needs, from a plan as the API lists it (local day in this browser's time zone). */
export function namePlanOf(p: Plan): NamePlan {
  const d = new Date(p.firstTimeStart);
  const pad = (n: number) => String(n).padStart(2, '0');
  return { title: p.title, date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` };
}

/** The plan a setlist will most likely follow next: the earliest one that hasn't ended. */
export function nextPlanOf(plans: Plan[] | undefined, now = Date.now()): Plan | undefined {
  return [...(plans ?? [])]
    .filter((p) => new Date(p.lastTimeEnd).getTime() > now)
    .sort((a, b) => new Date(a.firstTimeStart).getTime() - new Date(b.firstTimeStart).getTime())[0];
}

/**
 * Enter in a form whose playlist name has a problem: instead of a silent no-op (the save button is disabled),
 * move the cursor to the name so its message is read out.
 */
export function focusNameProblemOnEnter(e: KeyboardEvent<HTMLFormElement>): void {
  if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return;
  const bad = e.currentTarget.querySelector<HTMLInputElement>('input[data-name-field][aria-invalid="true"]');
  if (!bad) return;
  e.preventDefault();
  bad.focus();
}

interface Props {
  id: string;
  label: string;
  value: string;
  onChange: (name: string) => void;
  type: PlaylistType;
  /** The plan the placeholders would be filled from right now, if known. */
  previewPlan: NamePlan | null;
  /** Plans playlists: how many plans are followed (several plans can't use {plan-title}). */
  planCount?: number;
  note?: ReactNode;
}

/** A playlist name with {plan-title}/{plan-date} help, a live preview and an inline problem message. */
export function PlaylistNameField({ id, label, value, onChange, type, previewPlan, planCount = 1, note }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const problem = nameProblem(value, type, planCount);
  const several = type === 'plan' && planCount >= 2;
  const chips = several ? PLACEHOLDERS.filter((p) => p === 'plan-date') : PLACEHOLDERS;
  const empty = value.trim() === '';
  const usesPlaceholders = hasPlaceholders(value);

  /** Puts a placeholder at the cursor (or the end) and keeps the cursor just after it. */
  function insert(placeholder: string) {
    const el = input.current;
    const token = `{${placeholder}}`;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const next = (value.slice(0, start) + token + value.slice(end)).slice(0, MAX_PLAYLIST_NAME);
    onChange(next);
    requestAnimationFrame(() => {
      el?.focus();
      const at = Math.min(start + token.length, next.length);
      el?.setSelectionRange(at, at);
    });
  }

  const describedBy = [problem ? `${id}-problem` : null, note ? `${id}-note` : null, !problem && type !== 'songbook' ? `${id}-help` : null]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="field name-field">
      <label htmlFor={id}>{label}</label>
      <input
        ref={input}
        id={id}
        type="text"
        maxLength={MAX_PLAYLIST_NAME}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={empty || problem !== null}
        aria-describedby={describedBy || undefined}
        data-name-field=""
      />
      {problem && (
        <div className="error name-problem" id={`${id}-problem`} role="alert">
          <span aria-hidden="true">⚠ </span>
          {problem.message}
          {usesPlaceholders && (
            <>
              {' '}
              <button type="button" className="link" onClick={() => onChange(stripPlaceholders(value))}>
                Remove placeholders
              </button>
            </>
          )}
        </div>
      )}
      {!problem && type !== 'songbook' && (
        <div className="muted field-note name-help" id={`${id}-help`}>
          <p>
            You can use{' '}
            {chips.map((p, i) => (
              <span key={p}>
                {i > 0 && ' and '}
                <button type="button" className="placeholder-chip" onClick={() => insert(p)} aria-label={`Insert {${p}}`}>
                  {`{${p}}`}
                </button>
              </span>
            ))}{' '}
            {several
              ? 'in the name. It becomes the dates of the plans, such as Feb 5 – 7.'
              : type === 'plan'
                ? 'in the name.'
                : 'in the name. They’re filled in from the plan this playlist is following.'}
          </p>
          {usesPlaceholders && (
            <p className="name-preview" aria-live="polite">
              {previewPlan ? (
                <>
                  Now: <strong>{renderName(value, previewPlan)}</strong>
                </>
              ) : (
                'Filled in from the plan once there is one.'
              )}
            </p>
          )}
        </div>
      )}
      {note && (
        <p className="muted field-note" id={`${id}-note`}>
          {note}
        </p>
      )}
    </div>
  );
}
