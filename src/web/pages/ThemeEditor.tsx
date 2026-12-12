import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type CSSProperties } from 'react';
import { isHex } from '../../shared/theme/colors';
import { FONT_IDS, FONTS, type FontId } from '../../shared/theme/fonts';
import {
  contrastWarnings,
  darkPaletteFrom,
  resolveTheme,
  TOKEN_NAMES,
  type Corners,
  type Palette,
  type ThemeData,
  type TokenName,
} from '../../shared/theme/model';
import { MAX_LOGO_BYTES, MAX_THEME_NAME } from '../../shared/theme/schema';
import { api, friendlyError } from '../api';
import { cssVarsFor } from '../theme/cssVars';
import { loadThemeFonts } from '../theme/fonts';
import { downloadText, exportFileName, exportThemeJson } from '../theme/themeFile';

export interface ThemeEditorProps {
  /** The theme to start from. */
  initial: ThemeData;
  /** The saved theme being edited, or null for a new one. */
  id: string | null;
  /** Close the editor, after saving or to cancel. `message` is announced when something was saved. */
  onDone: (message?: string) => void;
}

const TOKEN_LABELS: Record<TokenName, string> = {
  page: 'Page',
  surface: 'Cards',
  text: 'Text',
  muted: 'Muted text',
  line: 'Lines',
  topBar: 'Top bar',
  topBarText: 'Top bar text',
  accentLine: 'Accent line',
  kicker: 'Kicker',
  primary: 'Primary button',
  primaryText: 'Primary button text',
  buttonOutline: 'Button outline',
};

const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
const LOGO_TYPE_ERROR = 'Choose a PNG, JPEG, WebP or SVG image.';
const LOGO_SIZE_ERROR = 'That image is over 256 KB. Choose a smaller one.';
const LOGO_READ_ERROR = 'Couldn’t read that file. Try another.';
const HEX_ERROR = 'Use a colour like #1f6b57.';

type Mode = 'light' | 'dark';

/** A colour picker beside a hex field. A hex that isn't a full `#rrggbb` shows an error and isn't applied. */
function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
}) {
  const uid = useId();
  const [text, setText] = useState(value);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    setText(value);
    setBad(false);
  }, [value]);
  const change = (s: string) => {
    setText(s);
    const t = s.trim();
    if (isHex(t)) {
      setBad(false);
      onChange(t.toLowerCase());
    } else {
      setBad(true);
    }
  };
  return (
    <div className="field color-field">
      <label htmlFor={`${uid}-hex`}>{label}</label>
      <div className="color-pair">
        <input
          type="color"
          aria-label={`${label} colour picker`}
          value={value}
          onChange={(e) => onChange(e.target.value.toLowerCase())}
        />
        <input
          id={`${uid}-hex`}
          type="text"
          value={text}
          spellCheck={false}
          autoComplete="off"
          maxLength={7}
          aria-invalid={bad || undefined}
          aria-describedby={bad ? `${uid}-err` : undefined}
          onChange={(e) => change(e.target.value)}
        />
      </div>
      {bad && (
        <p className="field-error" id={`${uid}-err`}>
          {HEX_ERROR}
        </p>
      )}
    </div>
  );
}

function LogoField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | null;
  onChange: (v: string | null) => void;
}) {
  const uid = useId();
  const [error, setError] = useState<string | null>(null);
  const pick = (file: File | undefined) => {
    if (!file) return;
    if (!LOGO_TYPES.includes(file.type) || file.size === 0) return setError(LOGO_TYPE_ERROR);
    if (file.size > MAX_LOGO_BYTES) return setError(LOGO_SIZE_ERROR);
    setError(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') onChange(reader.result);
    };
    reader.onerror = () => setError(LOGO_READ_ERROR);
    reader.readAsDataURL(file);
  };
  return (
    <div className="field logo-field">
      <label htmlFor={`${uid}-f`}>
        {label}
      </label>
      <input
        id={`${uid}-f`}
        type="file"
        accept={LOGO_TYPES.join(',')}
        aria-describedby={error ? `${uid}-err` : undefined}
        onChange={(e) => {
          pick(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      {error && (
        <p className="field-error" id={`${uid}-err`}>
          {error}
        </p>
      )}
      {value && (
        <div className="logo-set">
          <img src={value} alt={`${label}: chosen image`} />
          <button type="button" className="secondary" onClick={() => {
              setError(null);
              onChange(null);
            }}>
            Remove
          </button>
        </div>
      )}
    </div>
  );
}

/** The starting draft for a brand-new theme: Default's look, named "My theme", with nothing overridden. */
export function blankTheme(defaultTheme: ThemeData): ThemeData {
  return {
    ...defaultTheme,
    name: 'My theme',
    logo: { light: null, dark: null },
    colors: { light: { ...defaultTheme.colors.light, overrides: {} }, dark: null },
  };
}

export function ThemeEditor({ initial, id, onDone }: ThemeEditorProps) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<ThemeData>(initial);
  const [previewMode, setPreviewMode] = useState<Mode>('light');
  const [savedId, setSavedId] = useState<string | null>(id);
  const [error, setError] = useState<string | null>(null);
  const uid = useId();

  const resolved = resolveTheme(draft);
  const warnings = contrastWarnings(resolved);
  const darkOwn = draft.colors.dark !== null;

  useEffect(() => {
    void loadThemeFonts(draft.fonts);
  }, [draft.fonts]);

  const setPalette = (mode: Mode, fn: (p: Palette) => Palette) =>
    setDraft((d) => {
      const cur = mode === 'light' ? d.colors.light : (d.colors.dark ?? darkPaletteFrom(d.colors.light));
      return { ...d, colors: { ...d.colors, [mode]: fn(cur) } };
    });
  const setBase = (mode: Mode, key: 'background' | 'text' | 'accent', v: string) =>
    setPalette(mode, (p) => ({ ...p, [key]: v }));
  const setOverride = (mode: Mode, token: TokenName, v: string | null) =>
    setPalette(mode, (p) => {
      const overrides = { ...p.overrides };
      if (v === null) delete overrides[token];
      else overrides[token] = v;
      return { ...p, overrides };
    });
  const setFont = (key: 'heading' | 'body' | 'label', v: FontId) =>
    setDraft((d) => ({ ...d, fonts: { ...d.fonts, [key]: v } }));

  const toSave = (): ThemeData => ({ ...draft, name: draft.name.trim() });
  const finish = () => {
    void qc.invalidateQueries({ queryKey: ['themes'] });
    void qc.invalidateQueries({ queryKey: ['theme'] });
  };
  const save = useMutation({
    mutationFn: async (use: boolean) => {
      const data = toSave();
      const entry = savedId ? await api.updateTheme(savedId, data) : await api.createTheme(data);
      setSavedId(entry.id);
      if (use) await api.activateTheme(entry.id);
      return use;
    },
    onMutate: () => setError(null),
    onSuccess: (use) => {
      finish();
      onDone(use ? 'Theme saved and in use.' : 'Theme saved.');
    },
    onError: (e) => {
      setError(friendlyError(e));
      finish();
    },
  });

  const name = draft.name.trim();
  const shown = resolved[previewMode];
  const previewStyle = cssVarsFor(shown, draft) as CSSProperties;
  const light = draft.colors.light;
  const dark = draft.colors.dark;

  const tokenGrid = (mode: Mode) => (
    <div className="token-grid">
      {TOKEN_NAMES.map((t) => {
        const own = (mode === 'light' ? light : dark)?.overrides[t];
        return (
          <div className="token-row" key={t}>
            <input
              type="color"
              aria-label={`${TOKEN_LABELS[t]} (${mode})`}
              value={resolved[mode][t]}
              onChange={(e) => setOverride(mode, t, e.target.value.toLowerCase())}
            />
            <span aria-hidden="true">{TOKEN_LABELS[t]}</span>
            <button
              type="button"
              className="link"
              aria-label={`Reset ${TOKEN_LABELS[t]} (${mode})`}
              disabled={own === undefined}
              onClick={() => setOverride(mode, t, null)}
            >
              Reset
            </button>
          </div>
        );
      })}
    </div>
  );

  return (
    <section className="panel theme-editor" aria-labelledby={`${uid}-h`}>
      <h2 id={`${uid}-h`}>{id === null ? 'New theme' : `Edit “${initial.name}”`}</h2>

      <div className="field">
        <label htmlFor={`${uid}-name`}>Name</label>
        <input
          id={`${uid}-name`}
          type="text"
          value={draft.name}
          maxLength={MAX_THEME_NAME}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        />
      </div>

      <fieldset>
        <legend>Logo</legend>
        <LogoField
          label="Logo for light backgrounds"
          value={draft.logo.light}
          onChange={(v) => setDraft({ ...draft, logo: { ...draft.logo, light: v } })}
        />
        <LogoField
          label="Logo for dark backgrounds (optional)"
          value={draft.logo.dark}
          onChange={(v) => setDraft({ ...draft, logo: { ...draft.logo, dark: v } })}
        />
        <p className="muted field-note">PNG, JPEG, WebP or SVG, up to 256 KB.</p>
      </fieldset>

      <fieldset>
        <legend>Colours</legend>
        <div className="color-fields">
          <ColorField label="Background" value={light.background} onChange={(v) => setBase('light', 'background', v)} />
          <ColorField label="Text" value={light.text} onChange={(v) => setBase('light', 'text', v)} />
          <ColorField label="Accent" value={light.accent} onChange={(v) => setBase('light', 'accent', v)} />
        </div>
        <p className="muted field-note">The rest (cards, lines, buttons, the dark version) is worked out from these three.</p>
      </fieldset>

      <details className="fine-tune">
        <summary>Fine-tune every colour</summary>
        <label className="check">
          <input
            type="checkbox"
            checked={!darkOwn}
            onChange={(e) =>
              setDraft((d) => ({
                ...d,
                colors: { ...d.colors, dark: e.target.checked ? null : darkPaletteFrom(d.colors.light) },
              }))
            }
          />
          Work out the dark version for me
        </label>
        <h3>Light version</h3>
        {tokenGrid('light')}
        {dark && (
          <>
            <h3>Dark version</h3>
            <div className="color-fields">
              <ColorField label="Dark background" value={dark.background} onChange={(v) => setBase('dark', 'background', v)} />
              <ColorField label="Dark text" value={dark.text} onChange={(v) => setBase('dark', 'text', v)} />
              <ColorField label="Dark accent" value={dark.accent} onChange={(v) => setBase('dark', 'accent', v)} />
            </div>
            {tokenGrid('dark')}
          </>
        )}
      </details>

      <fieldset>
        <legend>Fonts</legend>
        {(
          [
            ['heading', 'Heading font'],
            ['body', 'Text font'],
            ['label', 'Label font'],
          ] as const
        ).map(([key, label]) => (
          <div className="field" key={key}>
            <label htmlFor={`${uid}-${key}`}>{label}</label>
            <select id={`${uid}-${key}`} value={draft.fonts[key]} onChange={(e) => setFont(key, e.target.value as FontId)}>
              {FONT_IDS.map((f) => (
                <option key={f} value={f}>
                  {FONTS[f].label}
                </option>
              ))}
            </select>
          </div>
        ))}
        <label className="check">
          <input
            type="checkbox"
            checked={draft.fonts.headingItalic}
            onChange={(e) => setDraft({ ...draft, fonts: { ...draft.fonts, headingItalic: e.target.checked } })}
          />
          Italic headings
        </label>
      </fieldset>

      <fieldset>
        <legend>Corners</legend>
        <div className="mode-choice corner-choice">
          {(
            [
              ['square', 'Square'],
              ['soft', 'Soft'],
              ['round', 'Round'],
            ] as [Corners, string][]
          ).map(([v, label]) => (
            <label key={v}>
              <input type="radio" name={`${uid}-corners`} checked={draft.corners === v} onChange={() => setDraft({ ...draft, corners: v })} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      <div role="status" className={warnings.length > 0 ? 'warnbox' : undefined}>
        {warnings.length > 0 && (
          <ul>
            {warnings.map((w) => (
              <li key={`${w.mode}-${w.id}`}>{w.message}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="preview-head">
        <h3>Preview</h3>
        <div className="mode-choice preview-toggle" role="group" aria-label="Preview colours">
          {(['light', 'dark'] as const).map((m) => (
            <button
              key={m}
              type="button"
              className="secondary"
              aria-pressed={previewMode === m}
              onClick={() => setPreviewMode(m)}
            >
              {m === 'light' ? 'Light' : 'Dark'}
            </button>
          ))}
        </div>
      </div>
      <div className="theme-sample" data-mode={previewMode} data-testid="theme-sample" aria-hidden="true" inert style={previewStyle}>
        <p className="kicker">Settings</p>
        <h1>Playlists</h1>
        <hr />
        <div className="card">
          <p className="kicker">Sunday</p>
          <h3>Morning service</h3>
          <span className="tag tag-ok">Up to date</span>
          <div className="card-actions">
            <button type="button" className="primary" tabIndex={-1}>
              Sync
            </button>
            <button type="button" className="secondary" tabIndex={-1}>
              Review
            </button>
          </div>
        </div>
      </div>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="primary" disabled={name === '' || save.isPending} onClick={() => save.mutate(false)}>
          Save theme
        </button>
        <button type="button" className="secondary" disabled={name === '' || save.isPending} onClick={() => save.mutate(true)}>
          Use this theme
        </button>
        <button type="button" className="secondary" disabled={name === ''} onClick={() => downloadText(exportFileName(draft.name), exportThemeJson(toSave()))}>
          Export
        </button>
        <button type="button" className="secondary" disabled={save.isPending} onClick={() => onDone()}>
          Cancel
        </button>
      </div>
    </section>
  );
}
