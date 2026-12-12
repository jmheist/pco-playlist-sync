import type { ThemeEntry } from '../../shared/theme/model';

export interface ThemeEditorProps {
  /** The custom theme being edited, or null when creating a new one. */
  editing: ThemeEntry | null;
  /** Close the editor (after saving, or to cancel). */
  onClose: () => void;
}

/** Placeholder: Task 8 replaces this with the theme creator. */
export function ThemeEditor({ onClose }: ThemeEditorProps) {
  return (
    <section className="panel" aria-label="Theme creator">
      <p>The theme creator is coming soon.</p>
      <button type="button" className="secondary" onClick={onClose}>
        Close
      </button>
    </section>
  );
}
