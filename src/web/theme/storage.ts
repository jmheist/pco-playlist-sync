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

export function readThemeCache(): ThemeCache | null {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as ThemeCache;
    return c && c.v === 1 && c.vars?.light && c.vars?.dark ? c : null;
  } catch {
    return null;
  }
}
