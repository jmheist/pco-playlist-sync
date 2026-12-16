/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { builtinTheme } from '../../src/shared/theme/builtins';
import { App } from '../../src/web/App';
import { PageHeader } from '../../src/web/components/PageHeader';
import { Playlists } from '../../src/web/pages/Playlists';
import { ThemeProvider } from '../../src/web/theme/ThemeProvider';
import { mapping } from './fixtures';
import { mockApi, renderWithProviders, reply } from './helpers';

const done = {
  needsOwner: false,
  pcoConnected: true,
  spotifyConnected: true,
  setupComplete: true,
};
const me = { id: 'u1', email: 'lead@example.org', role: 'owner' };

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-mode');
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

const signedIn = (theme: 'default' | 'cornerstone' = 'default', extra: Record<string, unknown> = {}) =>
  mockApi({
    'GET /api/setup/status': done,
    'GET /api/auth/me': me,
    'GET /api/review/count': { count: 0 },
    'GET /api/theme': builtinTheme(theme)!,
    'GET /api/health': { status: 'ok', version: '1.2.3' },
    'GET /api/mappings': [],
    ...extra,
  });

const app = (route = '/') =>
  renderWithProviders(
    <ThemeProvider>
      <App />
    </ThemeProvider>,
    { route },
  );

describe('PageHeader', () => {
  it('renders the kicker, the heading, the lede and the action', () => {
    renderWithProviders(<PageHeader kicker="Overview" title="Dashboard" lede="A lede." action={<button>Go</button>} />);
    expect(screen.getByText('Overview')).toHaveClass('kicker');
    expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
    expect(screen.getByText('A lede.')).toHaveClass('lede');
    expect(screen.getByRole('button', { name: 'Go' })).toBeInTheDocument();
  });
});

describe('Playlists header', () => {
  it('counts the playlists in the kicker', async () => {
    mockApi({
      'GET /api/mappings': [mapping(), mapping({ id: 'm2', name: 'Other' })],
      'GET /api/settings': {},
    });
    renderWithProviders(<Playlists />);
    expect(await screen.findByText('Spotify · 2 playlists')).toBeInTheDocument();
    expect(screen.getAllByText('Setlist · Sunday Morning', { selector: '.kicker' })).toHaveLength(2);
  });
});

describe('Footer', () => {
  it('shows the version and both links, opening in a new tab', async () => {
    signedIn();
    app();
    const footer = (await screen.findByText('PCO Playlist Sync 1.2.3')).closest('footer')!;
    const report = within(footer).getByRole('link', {
      name: 'Report a problem or suggest an idea',
    });
    expect(report).toHaveAttribute('href', 'https://github.com/jmheist/pco-playlist-sync/issues/new/choose');
    expect(report).toHaveAttribute('target', '_blank');
    expect(report).toHaveAttribute('rel', 'noopener noreferrer');
    const help = within(footer).getByRole('link', { name: 'Help' });
    expect(help).toHaveAttribute('href', 'https://github.com/jmheist/pco-playlist-sync#readme');
    expect(help).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('switches to dark and remembers it', async () => {
    signedIn();
    app();
    const select = await screen.findByLabelText('Light or dark');
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Match my computer', 'Light', 'Dark']);
    await userEvent.selectOptions(select, 'Dark');
    await waitFor(() => expect(document.documentElement.dataset.mode).toBe('dark'));
    expect(localStorage.getItem('pps.colorMode')).toBe('dark');
  });

  it('is on the sign-in page too', async () => {
    mockApi({
      'GET /api/setup/status': done,
      'GET /api/auth/me': reply(401, { code: 'unauthorized', error: 'x' }),
      'GET /api/health': { status: 'ok', version: '1.2.3' },
    });
    app('/login');
    expect(await screen.findByRole('link', { name: 'Help' })).toBeInTheDocument();
    expect(screen.getByLabelText('Light or dark')).toBeInTheDocument();
  });
});

describe('Top bar', () => {
  it('names the app for the Default theme', async () => {
    signedIn('default');
    app();
    await waitFor(() => expect(document.querySelector('.topbar .brand-name')).toHaveTextContent('PCO Playlist Sync'));
  });

  it('names the theme for Cornerstone', async () => {
    signedIn('cornerstone');
    app();
    await waitFor(() => expect(document.querySelector('.topbar .brand-name')).toHaveTextContent('Cornerstone Worship'));
  });

  it('marks the current page in the menu', async () => {
    signedIn();
    app('/');
    const link = await screen.findByRole('link', { name: 'Playlists' });
    await waitFor(() => expect(link).toHaveAttribute('aria-current', 'page'));
  });
});

describe('Top bar focus ring', () => {
  const css = readFileSync('src/web/styles.css', 'utf8');
  it('is drawn inside the nav links, because the scrolling list would clip an outside ring', () => {
    const rule = /\.nav a:focus-visible\s*\{([^}]*)\}/.exec(css);
    expect(rule).not.toBeNull();
    expect(rule![1]).toMatch(/inset/);
    expect(rule![1]).toContain('var(--rule)');
  });
  it('leaves room beside the link text for the ring', () => {
    expect(/\.nav a\s*\{[^}]*padding:\s*[\d.]+rem 0\.5rem/.test(css)).toBe(true);
  });
});

describe('Footer: diagnostics link', () => {
  it('prefills the issue body when diagnostics are available', async () => {
    signedIn('default', { 'GET /api/diagnostics': { text: 'v1 details' } });
    app();
    const link = await screen.findByRole('link', { name: 'Report a problem or suggest an idea' });
    await waitFor(() => expect(link.getAttribute('href')).toContain('issues/new?body='));
    expect(link.getAttribute('href')).toBe(`https://github.com/jmheist/pco-playlist-sync/issues/new?body=${encodeURIComponent('v1 details')}`);
  });

  it('keeps the plain link on a 401', async () => {
    signedIn('default', { 'GET /api/diagnostics': reply(401, { code: 'unauthorized', error: 'x' }) });
    app();
    const link = await screen.findByRole('link', { name: 'Report a problem or suggest an idea' });
    await new Promise((r) => setTimeout(r, 50));
    expect(link).toHaveAttribute('href', 'https://github.com/jmheist/pco-playlist-sync/issues/new/choose');
  });
});
