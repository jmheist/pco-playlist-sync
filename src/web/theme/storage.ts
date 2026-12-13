export type ColorMode = 'system' | 'light' | 'dark';

export interface ThemeCache {
  v: 1;
  vars: { light: Record<string, string>; dark: Record<string, string> };
  favicon: { light: string | null; dark: string | null };
}

const MODE_KEY = 'pps.colorMode';
const THEME_KEY = 'pps.theme.v1';

export function readColorMode(): ColorMode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

export function writeColorMode(m: ColorMode): void {
  try {
    localStorage.setItem(MODE_KEY, m);
  } catch {
    /* private browsing or storage full: the choice lasts until reload */
  }
}

export function effectiveMode(m: ColorMode, prefersDark: boolean): 'light' | 'dark' {
  return m === 'system' ? (prefersDark ? 'dark' : 'light') : m;
}

export function writeThemeCache(c: ThemeCache): void {
  try {
    localStorage.setItem(THEME_KEY, JSON.stringify(c));
  } catch {
    /* ignore */
  }
}

const VAR_NAME = /^--[a-z0-9-]+$/;
const VAR_VALUE = /^[A-Za-z0-9 #.,'%-]{1,200}$/;
export const FAVICON_OK = /^data:image\/(png|svg\+xml|jpeg|webp|gif)[;,]/;

function cleanVars(v: unknown): Record<string, string> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) if (VAR_NAME.test(k) && typeof val === 'string' && VAR_VALUE.test(val)) out[k] = val;
  return out;
}

const cleanIcon = (i: unknown): string | null => (typeof i === 'string' && FAVICON_OK.test(i) ? i : null);

/** Keeps only safe entries of a cached theme; null when the structure is wrong. The boot script in index.html applies the same rules. */
export function sanitizeThemeCache(raw: unknown): ThemeCache | null {
  const c = raw as Partial<ThemeCache> | null;
  if (!c || typeof c !== 'object' || c.v !== 1) return null;
  const light = cleanVars(c.vars?.light);
  const dark = cleanVars(c.vars?.dark);
  if (!light || !dark) return null;
  return { v: 1, vars: { light, dark }, favicon: { light: cleanIcon(c.favicon?.light), dark: cleanIcon(c.favicon?.dark) } };
}

export function readThemeCache(): ThemeCache | null {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    return raw ? sanitizeThemeCache(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}
