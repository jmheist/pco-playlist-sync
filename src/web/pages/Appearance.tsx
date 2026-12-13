import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { BUILTIN_THEMES } from '../../shared/theme/builtins';
import { MAX_CUSTOM_THEMES } from '../../shared/theme/schema';
import { resolveTheme, type ThemeEntry } from '../../shared/theme/model';
import { api, ApiError, friendlyError } from '../api';
import { ConfirmAction } from '../components/ConfirmAction';
import type { ColorMode } from '../theme/storage';
import { downloadText, exportFileName, exportThemeJson, readThemeFile } from '../theme/themeFile';
import { useTheme } from '../theme/ThemeProvider';
import { blankTheme, ThemeEditor } from './ThemeEditor';

const MODES: { value: ColorMode; label: string }[] = [
  { value: 'system', label: 'Match my computer' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const LIMIT_TEXT = friendlyError(new ApiError(409, 'too_many_themes', ''));

function Preview({ entry }: { entry: ThemeEntry }) {
  const r = resolveTheme(entry.theme);
  return (
    <div className="theme-preview" aria-hidden="true">
      <span style={{ background: r.light.page }} />
      <span style={{ background: r.light.accentLine }} />
      <span style={{ background: r.dark.page }} />
    </div>
  );
}

/** The Appearance tab of Settings: the theme picker, theme creator, and light or dark. */
export function Appearance() {
  const qc = useQueryClient();
  const { colorMode, setColorMode } = useTheme();
  const themes = useQuery({ queryKey: ['themes'], queryFn: api.themes });
  const fileInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  // null: closed; 'new': creating; otherwise the custom theme being edited.
  const [editor, setEditor] = useState<ThemeEntry | 'new' | null>(null);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['themes'] });
    void qc.invalidateQueries({ queryKey: ['theme'] });
  };
  const start = () => {
    setError(null);
    setNotice('');
  };
  const onError = (e: unknown) => setError(friendlyError(e));
  const done = (text: string) => {
    setNotice(text);
    refresh();
  };
  const activate = useMutation({
    mutationFn: api.activateTheme,
    onMutate: start,
    onSuccess: (t) => done(`Theme in use: ${t.theme.name}.`),
    onError,
  });
  const remove = useMutation({ mutationFn: api.deleteTheme, onMutate: start, onSuccess: () => done('Theme deleted.'), onError });
  const importer = useMutation({
    mutationFn: async (f: File) => api.importTheme(await readThemeFile(f)),
    onMutate: start,
    onSuccess: () => done('Theme imported.'),
    onError,
  });

  const list = themes.data?.themes ?? [];
  const activeId = themes.data?.activeId;
  const full = list.filter((t) => !t.builtIn).length >= MAX_CUSTOM_THEMES;
  const busy = activate.isPending || remove.isPending || importer.isPending;

  return (
    <>
      <p className="muted">
        The theme applies to everyone who signs in, and to the sign-in page. Each person can still choose light or dark for themselves.
      </p>
      <p className="visually-hidden" role="status">
        {notice}
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <section className="settings-group" aria-labelledby="appearance-theme">
        <h2 id="appearance-theme">Theme</h2>
        {themes.isError && (
          <p className="error" role="alert">
            {friendlyError(themes.error)}
          </p>
        )}
        <ul className="theme-cards">
          {list.map((t) => {
            const inUse = t.id === activeId;
            // Built-in themes carry no label; your own say "Yours".
            const meta = [t.builtIn ? null : 'Yours', inUse ? 'in use' : null].filter(Boolean).join(' · ');
            return (
              <li key={t.id} aria-current={inUse ? 'true' : undefined} className={inUse ? 'card theme-card theme-card-active' : 'card theme-card'}>
                <Preview entry={t} />
                <h3 className="theme-name">{t.theme.name}</h3>
                {meta && <p className="theme-meta">{meta.charAt(0).toUpperCase() + meta.slice(1)}</p>}
                <div className="card-actions">
                  {!inUse && (
                    <button type="button" className="primary" disabled={busy} onClick={() => activate.mutate(t.id)}>
                      Use this theme
                    </button>
                  )}
                  {!t.builtIn && (
                    <button type="button" className="secondary" onClick={() => setEditor(t)}>
                      Edit
                    </button>
                  )}
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => downloadText(exportFileName(t.theme.name), exportThemeJson(t.theme))}
                  >
                    Export
                  </button>
                  {!t.builtIn && (
                    <ConfirmAction
                      label="Delete"
                      ariaLabel={`Delete ${t.theme.name}`}
                      question="Delete this theme? If it’s in use, everyone sees the Default theme instead."
                      confirmLabel="Yes, delete"
                      danger
                      busy={busy}
                      onConfirm={() => remove.mutate(t.id)}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="theme-tools">
          <button type="button" className="secondary" disabled={full} onClick={() => setEditor('new')}>
            Create a theme
          </button>
          <button type="button" className="secondary" disabled={full || busy} onClick={() => fileInput.current?.click()}>
            Import a theme file…
          </button>
          <input
            ref={fileInput}
            type="file"
            hidden
            accept=".json,application/json"
            aria-label="Import a theme file…"
            disabled={full || busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) importer.mutate(f);
            }}
          />
        </div>
        {full && <p className="note">{LIMIT_TEXT}</p>}
      </section>

      {editor && (
        <ThemeEditor
          key={editor === 'new' ? 'new' : editor.id}
          initial={editor === 'new' ? blankTheme(BUILTIN_THEMES[0]!.theme) : editor.theme}
          id={editor === 'new' ? null : editor.id}
          onDone={(message) => {
            setEditor(null);
            if (message) done(message);
          }}
        />
      )}

      <section className="settings-group" aria-labelledby="appearance-mode">
        <h2 id="appearance-mode">Light or dark</h2>
        <fieldset className="mode-choice">
          <legend className="visually-hidden">Light or dark</legend>
          {MODES.map((m) => (
            <label key={m.value}>
              <input type="radio" name="color-mode" checked={colorMode === m.value} onChange={() => setColorMode(m.value)} />
              {m.label}
            </label>
          ))}
        </fieldset>
        <p className="muted">Only for this browser.</p>
      </section>
    </>
  );
}
