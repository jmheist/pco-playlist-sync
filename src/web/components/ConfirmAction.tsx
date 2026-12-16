import { useState, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

interface Props {
  /** Visible button text, e.g. "Remove". */
  label: string;
  /** Accessible name when the visible text needs context, e.g. "Remove keys@example.org". */
  ariaLabel?: string;
  /** The question shown before acting. */
  question: ReactNode;
  /** Text of the confirming button, e.g. "Yes, remove". */
  confirmLabel: string;
  onConfirm: () => void;
  busy?: boolean;
  danger?: boolean;
  /** Show this icon instead of the label; the label becomes the tooltip. */
  icon?: IconName;
}

/** A button that asks once, inline, before doing something hard to undo. */
export function ConfirmAction({ label, ariaLabel, question, confirmLabel, onConfirm, busy = false, danger = false, icon }: Props) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    const cls = `${danger ? 'secondary danger' : 'secondary'}${icon ? ' icon-button' : ''}`;
    return (
      <button type="button" className={cls} aria-label={ariaLabel ?? (icon ? label : undefined)} title={icon ? label : undefined} onClick={() => setAsking(true)}>
        {icon ? <Icon name={icon} /> : label}
      </button>
    );
  }
  return (
    <span className="confirm" role="group" aria-label={ariaLabel ?? label}>
      <span className="confirm-question">{question}</span>
      <button
        type="button"
        className={danger ? 'primary danger' : 'primary'}
        disabled={busy}
        onClick={() => {
          onConfirm();
          setAsking(false);
        }}
      >
        {confirmLabel}
      </button>
      <button type="button" className="link" onClick={() => setAsking(false)}>
        Cancel
      </button>
    </span>
  );
}
