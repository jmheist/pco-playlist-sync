import { useState, type KeyboardEvent } from 'react';
import { normalizeSkipWords } from '../../shared/planSkip';

interface Props {
  id: string;
  label: string;
  help: string;
  value: string[];
  onChange: (value: string[]) => void;
  /** A problem from saving (the server's message), shown like the field's own. */
  error?: string;
}

/** A list of words as removable chips. Enter or a comma adds the typed word; the words are cleaned the way the server cleans them. */
export function SkipWordsField({ id, label, help, value, onChange, error: saveError }: Props) {
  const [draft, setDraft] = useState('');
  const [typedError, setError] = useState<string | null>(null);
  const error = typedError ?? saveError ?? null;

  /** Adds the typed text (it may hold several comma-separated words). Returns false when it was refused. */
  const commit = (text: string): boolean => {
    const parts = text.split(',');
    if (parts.every((p) => p.trim() === '')) {
      setDraft('');
      return true;
    }
    try {
      onChange(normalizeSkipWords([...value, ...parts]));
      setDraft('');
      setError(null);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'These words can’t be saved.');
      return false;
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      // Enter must not submit the surrounding form, even when the box is empty.
      e.preventDefault();
      commit(draft);
    } else if (e.key === 'Backspace' && draft === '' && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };

  const describedBy = `${id}-help${error ? ` ${id}-err` : ''}`;
  return (
    <div className="field skip-words">
      <label htmlFor={id}>{label}</label>
      {value.length > 0 && (
        <ul className="chips" aria-label={`${label} (added words)`}>
          {value.map((w) => (
            <li key={w} className="chip">
              <span>{w}</span>
              <button type="button" className="chip-remove" aria-label={`Remove ${w}`} onClick={() => onChange(value.filter((x) => x !== w))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        id={id}
        type="text"
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setError(null);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => draft.trim() !== '' && commit(draft)}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        autoComplete="off"
      />
      <p id={`${id}-help`} className="muted field-note">
        {help}
      </p>
      {error && (
        <p id={`${id}-err`} className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
