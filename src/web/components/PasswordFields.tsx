import { useId } from 'react';

/** Matches the server's rule (src/server/auth/users.ts). */
export const MIN_PASSWORD_LENGTH = 10;

/** A reason the new password can't be used yet, or null. */
export function passwordProblem(password: string, confirm: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters for the password.`;
  if (password !== confirm) return 'The two passwords don’t match.';
  return null;
}

interface Props {
  password: string;
  confirm: string;
  onPassword: (v: string) => void;
  onConfirm: (v: string) => void;
  /** Label of the first field (default "Password"). */
  label?: string;
}

/** New password plus confirmation. */
export function PasswordFields({ password, confirm, onPassword, onConfirm, label = 'Password' }: Props) {
  const id = useId();
  return (
    <>
      <div className="field">
        <label htmlFor={`${id}-pw`}>{label}</label>
        <input
          id={`${id}-pw`}
          type="password"
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          aria-describedby={`${id}-hint`}
          value={password}
          onChange={(e) => onPassword(e.target.value)}
        />
        <p id={`${id}-hint`} className="muted field-note">
          At least {MIN_PASSWORD_LENGTH} characters. A short sentence works well.
        </p>
      </div>
      <div className="field">
        <label htmlFor={`${id}-confirm`}>Confirm password</label>
        <input
          id={`${id}-confirm`}
          type="password"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => onConfirm(e.target.value)}
        />
      </div>
    </>
  );
}
