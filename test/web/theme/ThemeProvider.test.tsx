import { act, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { builtinTheme } from '../../../src/shared/theme/builtins';
import { ThemeProvider, useTheme } from '../../../src/web/theme/ThemeProvider';
import { mockApi, reply, renderWithProviders } from '../helpers';

const root = document.documentElement;

function Probe() {
  const t = useTheme();
  return (
    <button onClick={() => t.setColorMode('dark')}>
      {t.entry?.id ?? 'none'}/{t.mode}/{t.colorMode}
    </button>
  );
}

beforeEach(() => {
  localStorage.clear();
  root.removeAttribute('style');
  root.removeAttribute('data-mode');
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
});

const ui = (
  <ThemeProvider>
    <Probe />
  </ThemeProvider>
);

describe('ThemeProvider', () => {
  it('applies the served theme and caches it', async () => {
    mockApi({ 'GET /api/theme': builtinTheme('cornerstone')! });
    renderWithProviders(ui);
    await waitFor(() => expect(root.style.getPropertyValue('--bar')).toBe('#0d0d0d'));
    expect(root.dataset.mode).toBe('light');
    const cached = JSON.parse(localStorage.getItem('pps.theme.v1')!);
    expect(cached.v).toBe(1);
    expect(cached.vars.dark['--paper']).toBe('#0b0b0b');
  });

  it('changes nothing when the request fails', async () => {
    root.style.setProperty('--paper', '#123456');
    mockApi({ 'GET /api/theme': reply(404, { code: 'not_found', error: 'x' }) });
    renderWithProviders(ui);
    await screen.findByText('none/light/system');
    expect(root.style.getPropertyValue('--paper')).toBe('#123456');
  });

  it('switches to dark at once and stores the choice', async () => {
    mockApi({ 'GET /api/theme': builtinTheme('cornerstone')! });
    renderWithProviders(ui);
    const btn = await screen.findByText('cornerstone/light/system');
    act(() => btn.click());
    await waitFor(() => expect(root.style.getPropertyValue('--paper')).toBe('#0b0b0b'));
    expect(localStorage.getItem('pps.colorMode')).toBe('dark');
    expect(root.dataset.mode).toBe('dark');
  });
});

describe('loadThemeFonts', () => {
  it('loads each font once, italic only for the heading', async () => {
    vi.resetModules(); // a fresh module-level "already loaded" set
    const { loadThemeFonts } = await import('../../../src/web/theme/fonts');
    const mk = () => ({ normal: vi.fn(async () => {}), italic: vi.fn(async () => {}) });
    const loaders = { newsreader: mk(), inter: mk(), montserrat: mk() } as never;
    await loadThemeFonts({ heading: 'newsreader', headingItalic: true, body: 'inter', label: 'montserrat' }, loaders);
    await loadThemeFonts({ heading: 'newsreader', headingItalic: true, body: 'inter', label: 'inter' }, loaders);
    const l = loaders as Record<string, { normal: ReturnType<typeof vi.fn>; italic: ReturnType<typeof vi.fn> }>;
    expect(l.newsreader!.normal).toHaveBeenCalledTimes(1);
    expect(l.newsreader!.italic).toHaveBeenCalledTimes(1);
    expect(l.inter!.normal).toHaveBeenCalledTimes(1);
    expect(l.montserrat!.normal).toHaveBeenCalledTimes(1);
    expect(l.inter!.italic).not.toHaveBeenCalled();
  });
});
