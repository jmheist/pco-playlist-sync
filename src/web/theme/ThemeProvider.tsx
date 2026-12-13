import { useQuery } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '../api';
import { resolveTheme, type ThemeEntry } from '../../shared/theme/model';
import { cssVarsFor } from './cssVars';
import { loadThemeFonts } from './fonts';
import { APP_MARK_FAVICON, faviconFor } from './Logo';
import { effectiveMode, readColorMode, writeColorMode, writeThemeCache, type ColorMode } from './storage';

interface ThemeContext {
  entry: ThemeEntry | null;
  mode: 'light' | 'dark';
  colorMode: ColorMode;
  setColorMode: (m: ColorMode) => void;
}

const Ctx = createContext<ThemeContext>({ entry: null, mode: 'light', colorMode: 'system', setColorMode: () => {} });
export const useTheme = (): ThemeContext => useContext(Ctx);

const DARK_QUERY = '(prefers-color-scheme: dark)';
const systemDark = (): boolean => (typeof matchMedia === 'function' ? matchMedia(DARK_QUERY).matches : false);

function setFavicon(href: string): void {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  link.href = href;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { data: entry } = useQuery({ queryKey: ['theme'], queryFn: api.theme, staleTime: 60_000 });
  const [colorMode, setMode] = useState<ColorMode>(readColorMode);
  const [prefersDark, setPrefersDark] = useState(systemDark);
  const mode = effectiveMode(colorMode, prefersDark);

  useEffect(() => {
    if (colorMode !== 'system' || typeof matchMedia !== 'function') return;
    const mq = matchMedia(DARK_QUERY);
    const on = () => setPrefersDark(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [colorMode]);

  const resolved = useMemo(() => {
    if (!entry) return null;
    const r = resolveTheme(entry.theme);
    return {
      tokens: r,
      vars: { light: cssVarsFor(r.light, entry.theme), dark: cssVarsFor(r.dark, entry.theme) },
      favicon: {
        light: faviconFor(entry, r.light.page) ?? APP_MARK_FAVICON,
        dark: faviconFor(entry, r.dark.page) ?? APP_MARK_FAVICON,
      },
    };
  }, [entry]);

  // The theme itself: fonts and the cache for the next page load's boot script.
  useEffect(() => {
    if (!entry || !resolved) return;
    void loadThemeFonts(entry.theme.fonts);
    writeThemeCache({ v: 1, vars: resolved.vars, favicon: resolved.favicon });
  }, [entry, resolved]);

  // The look for the current mode.
  useEffect(() => {
    if (!resolved) return;
    const root = document.documentElement;
    for (const [k, v] of Object.entries(resolved.vars[mode])) root.style.setProperty(k, v);
    root.dataset.mode = mode;
    root.style.colorScheme = mode;
    setFavicon(resolved.favicon[mode]);
  }, [resolved, mode]);

  const setColorMode = useCallback((m: ColorMode) => {
    writeColorMode(m);
    setMode(m);
    setPrefersDark(systemDark());
  }, []);

  const value = useMemo(() => ({ entry: entry ?? null, mode, colorMode, setColorMode }), [entry, mode, colorMode, setColorMode]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
