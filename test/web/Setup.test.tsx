import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from '../../src/web/browser';
import { restartPolling } from '../../src/web/pages/Settings';
import { Setup } from '../../src/web/pages/Setup';
import { mapping } from './fixtures';
import { mockApi, renderWithProviders, reply } from './helpers';

const me = { id: 'u1', email: 'lead@example.org', role: 'owner' };
const status = (s: Partial<Record<'needsOwner' | 'pcoConnected' | 'spotifyConnected' | 'setupComplete', boolean>>) => ({
  needsOwner: false,
  pcoConnected: false,
  spotifyConnected: false,
  setupComplete: false,
  ...s,
});
const connections = (appConfigured: boolean, connected = false, redirectUri = 'http://127.0.0.1:8888/callback') => ({
  pco: { connected: true, orgName: 'Grace Church', needsReconnect: false, tokenPageUrl: 'https://pco.example/oauth/applications' },
  spotify: {
    appConfigured,
    connected,
    displayName: null,
    needsReconnect: false,
    premiumRequired: true,
    redirectUri,
    mode: redirectUri.startsWith('https://') ? 'direct' : 'paste',
  },
});

beforeEach(() => {
  restartPolling.intervalMs = 5;
  vi.spyOn(browser, 'openInNewTab').mockImplementation(() => {});
  vi.spyOn(browser, 'goTo').mockImplementation(() => {});
});

describe('Setup wizard', () => {
  it('starts with the owner account when there is none', async () => {
    mockApi({ 'GET /api/setup/status': status({ needsOwner: true }) });
    renderWithProviders(<Setup />, { route: '/setup' });
    expect(await screen.findByRole('heading', { name: 'Create the owner account' })).toBeInTheDocument();
  });

  it('restores a backup from the first step, then waits for the restart and goes to sign-in', async () => {
    const goTo = vi.spyOn(browser, 'goTo').mockImplementation(() => {});
    const calls = mockApi({
      'GET /api/setup/status': status({ needsOwner: true }),
      'POST /api/setup/restore': reply(202, { restarting: true }),
      'GET /api/health': { status: 'ok', version: '1.2.0' },
    });
    renderWithProviders(<Setup />, { route: '/setup' });
    await screen.findByRole('heading', { name: 'Create the owner account' });
    const file = new File(['SQLite format 3\0'], 'old.db');
    await userEvent.upload(screen.getByLabelText('Moving from another install? Restore a backup'), file);
    expect(await screen.findByText(/sign in with your old email and password/)).toBeInTheDocument();
    const up = calls.find((c) => c.path === '/api/setup/restore')!;
    expect(up.headers['content-type']).toBe('application/octet-stream');
    expect(up.rawBody).toBe(file);
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('/login'), { timeout: 4000 });
  });

  it('shows the server message when the restore file is refused', async () => {
    mockApi({
      'GET /api/setup/status': status({ needsOwner: true }),
      'POST /api/setup/restore': reply(400, { code: 'not_a_backup', error: 'That file is not a backup from this app.' }),
    });
    renderWithProviders(<Setup />, { route: '/setup' });
    await screen.findByRole('heading', { name: 'Create the owner account' });
    await userEvent.upload(screen.getByLabelText('Moving from another install? Restore a backup'), new File(['x'], 'x.db'));
    expect(await screen.findByRole('alert')).toHaveTextContent('That file is not a backup from this app.');
  });

  it('skips completed steps: Planning Center connected → Spotify app', async () => {
    mockApi({
      'GET /api/setup/status': status({ pcoConnected: true }),
      'GET /api/auth/me': me,
      'GET /api/connections': connections(false),
    });
    renderWithProviders(<Setup />, { route: '/setup' });
    expect(await screen.findByRole('heading', { name: 'Spotify app' })).toBeInTheDocument();
    // Both steps have a "Client ID" field; the Planning Center one must be gone.
    expect(document.getElementById('pco-app')).toBeNull();
    expect(document.getElementById('sp-id')).not.toBeNull();
    expect(screen.getByText(/must have Premium/)).toBeInTheDocument();
  });

  it('shows the redirect URI the server reports (e.g. from PUBLIC_URL) on the Spotify app step', async () => {
    mockApi({
      'GET /api/setup/status': status({ pcoConnected: true }),
      'GET /api/auth/me': me,
      'GET /api/connections': connections(false, false, 'https://sync.example.org/callback'),
    });
    renderWithProviders(<Setup />, { route: '/setup' });
    expect(await screen.findByText('https://sync.example.org/callback')).toBeInTheDocument();
  });

  it('reopens a completed step from the step list', async () => {
    mockApi({
      'GET /api/setup/status': status({ pcoConnected: true }),
      'GET /api/auth/me': me,
      'GET /api/connections': connections(false),
    });
    renderWithProviders(<Setup />, { route: '/setup' });
    await screen.findByRole('heading', { name: 'Spotify app' });
    const steps = screen.getByRole('navigation', { name: 'Setup steps' });
    await userEvent.click(within(steps).getByRole('button', { name: 'Planning Center' }));
    expect(screen.getByRole('heading', { name: 'Planning Center' })).toBeInTheDocument();
    expect(screen.getByText(/Connected to Grace Church/)).toBeInTheDocument();
    expect(screen.getByLabelText('Client ID')).toBeInTheDocument();
  });

  it('reopens the Planning Center step when the saved credentials no longer work (e.g. secret.key changed)', async () => {
    const c = connections(false);
    mockApi({
      'GET /api/setup/status': status({ setupComplete: true }),
      'GET /api/auth/me': me,
      'GET /api/connections': { ...c, pco: { connected: false, orgName: null, needsReconnect: true }, spotify: { ...c.spotify, needsReconnect: true } },
    });
    renderWithProviders(<Setup />, { route: '/setup' });
    expect(await screen.findByRole('heading', { name: 'Planning Center' })).toBeInTheDocument();
    expect(screen.getByText(/saved Planning Center credentials no longer work/)).toBeInTheDocument();
    expect(screen.getByLabelText('Client ID')).toBeInTheDocument();
  });

  it('skips to playlists when both are connected', async () => {
    mockApi({
      'GET /api/setup/status': status({ pcoConnected: true, spotifyConnected: true }),
      'GET /api/auth/me': me,
      'GET /api/connections': connections(true, true),
      'GET /api/mappings': [],
      'GET /api/pco/service-types': [],
      'GET /api/spotify/playlists': [],
    });
    renderWithProviders(<Setup />, { route: '/setup' });
    expect(await screen.findByRole('heading', { name: 'Playlists' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Build your first playlist' })).toBeInTheDocument();
    expect(screen.getByText(/Start by building one playlist/)).toBeInTheDocument();
  });

  it('playlists added during setup can be edited and deleted there', async () => {
    const calls = mockApi({
      'GET /api/setup/status': status({ pcoConnected: true, spotifyConnected: true }),
      'GET /api/auth/me': me,
      'GET /api/connections': connections(true, true),
      'GET /api/mappings': [mapping()],
      'GET /api/pco/service-types': [{ id: 'st1', name: 'Sunday Morning' }],
      'GET /api/pco/service-types/st1/plans': [],
      'GET /api/spotify/playlists': [],
      'DELETE /api/mappings/m1': reply(204, null),
    });
    renderWithProviders(<Setup />, { route: '/setup' });
    expect(await screen.findByRole('heading', { name: 'Add another playlist' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Sunday Morning – Setlist' }));
    expect(screen.getByLabelText('Name')).toHaveValue('Sunday Morning – Setlist');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Delete Sunday Morning – Setlist' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'DELETE')?.path).toBe('/api/mappings/m1'));
  });

  it('paste mode: shows the redirect URI, opens Spotify, then submits the pasted address', async () => {
    const calls = mockApi({
      'GET /api/setup/status': status({ pcoConnected: true }),
      'GET /api/auth/me': me,
      'GET /api/connections': connections(true),
      'POST /api/connections/spotify/start': {
        authorizeUrl: 'https://accounts.spotify.com/authorize?x=1',
        redirectUri: 'http://127.0.0.1:8888/callback',
        mode: 'paste',
      },
      'POST /api/connections/spotify/complete': { connected: true, displayName: 'Worship Team' },
    });
    renderWithProviders(<Setup />, { route: '/setup' });
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in to Spotify' }));
    expect(await screen.findByText('http://127.0.0.1:8888/callback')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open Spotify sign-in' }));
    expect(browser.openInNewTab).toHaveBeenCalledWith('https://accounts.spotify.com/authorize?x=1');
    const landed = 'http://127.0.0.1:8888/callback?code=abc&state=xyz';
    await userEvent.type(screen.getByLabelText('Paste the address you landed on'), landed);
    await userEvent.click(screen.getByRole('button', { name: 'Finish sign-in' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/connections/spotify/complete')).toBe(true));
    const post = calls.find((c) => c.path === '/api/connections/spotify/complete')!;
    expect(post.body).toEqual({ callbackUrl: landed });
    expect(post.headers['content-type']).toBe('application/json');
  });

  it('direct mode navigates to Spotify', async () => {
    mockApi({
      'GET /api/setup/status': status({ pcoConnected: true }),
      'GET /api/auth/me': me,
      'GET /api/connections': connections(true),
      'POST /api/connections/spotify/start': {
        authorizeUrl: 'https://accounts.spotify.com/authorize?y=2',
        redirectUri: 'https://sync.example.org/callback',
        mode: 'direct',
      },
    });
    renderWithProviders(<Setup />, { route: '/setup' });
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in to Spotify' }));
    await waitFor(() => expect(browser.goTo).toHaveBeenCalledWith('https://accounts.spotify.com/authorize?y=2'));
  });

  it('shows a friendly message for ?spotifyError, as text', async () => {
    mockApi({
      'GET /api/setup/status': status({ pcoConnected: true }),
      'GET /api/auth/me': me,
      'GET /api/connections': connections(true),
    });
    renderWithProviders(<Setup />, { route: '/setup?spotifyError=denied' });
    expect(await screen.findByRole('alert')).toHaveTextContent(/declined/);
  });

  it('shows the ?spotifyError message on whichever step is current', async () => {
    mockApi({
      'GET /api/setup/status': status({ pcoConnected: true }),
      'GET /api/auth/me': me,
      'GET /api/connections': connections(false),
    });
    renderWithProviders(<Setup />, { route: '/setup?spotifyError=unavailable' });
    await screen.findByRole('heading', { name: 'Spotify app' });
    expect(screen.getByRole('alert')).toHaveTextContent(/isn’t responding/);
  });

  it('shows a generic message for an unknown ?spotifyError code, never the raw value', async () => {
    mockApi({
      'GET /api/setup/status': status({ pcoConnected: true }),
      'GET /api/auth/me': me,
      'GET /api/connections': connections(true),
    });
    renderWithProviders(<Setup />, { route: '/setup?spotifyError=%3Cb%3Ehi%3C%2Fb%3E' });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Spotify sign-in didn’t finish. Sign in to Spotify again.');
    expect(alert).not.toHaveTextContent('hi');
    expect(alert.querySelector('b')).toBeNull();
  });

  it('tests and saves Planning Center credentials', async () => {
    const calls = mockApi({
      'GET /api/setup/status': status({}),
      'GET /api/auth/me': me,
      'GET /api/connections': connections(false),
      'PUT /api/connections/pco': reply(400, { code: 'pco_auth_failed', error: 'x' }),
    });
    renderWithProviders(<Setup />, { route: '/setup' });
    await userEvent.type(await screen.findByLabelText('Client ID'), 'app');
    await userEvent.type(screen.getByLabelText('Secret'), 'sec');
    await userEvent.click(screen.getByRole('button', { name: 'Test and save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Planning Center didn’t accept/);
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ appId: 'app', secret: 'sec' });
  });

  it('links to the token page the server reports, in a new tab', async () => {
    mockApi({ 'GET /api/setup/status': status({}), 'GET /api/auth/me': me, 'GET /api/connections': connections(false) });
    renderWithProviders(<Setup />, { route: '/setup' });
    const link = await screen.findByRole('link', { name: 'Planning Center’s developer page' });
    expect(link).toHaveAttribute('href', 'https://pco.example/oauth/applications');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });
});

describe('Setup: usage reporting choice', () => {
  const rep = (forcedOff = false) => ({ enabled: true, noticeSeen: false, forcedOff, lastSentAt: null, lastBody: null });
  const routes = (forcedOff = false) => ({
    'GET /api/setup/status': status({ pcoConnected: true, spotifyConnected: true }),
    'GET /api/auth/me': me,
    'GET /api/connections': connections(true, true),
    'GET /api/mappings': [mapping()],
    'GET /api/pco/service-types': [],
    'GET /api/spotify/playlists': [],
    'GET /api/reporting': rep(forcedOff),
    'POST /api/setup/complete': { setupComplete: true },
  });

  it('is checked by default and sends true on Finish', async () => {
    const calls = mockApi(routes());
    renderWithProviders(<Setup />, { route: '/setup' });
    const box = await screen.findByRole('checkbox', { name: 'Send anonymous usage counts to help improve the app' });
    expect(box).toBeChecked();
    expect(screen.getByRole('link', { name: 'What’s sent?' })).toHaveAttribute('target', '_blank');
    await userEvent.click(screen.getByRole('button', { name: 'Finish setup' }));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/setup/complete')?.body).toEqual({ reportingEnabled: true }));
  });

  it('unchecking sends false on Finish', async () => {
    const calls = mockApi(routes());
    renderWithProviders(<Setup />, { route: '/setup' });
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Send anonymous usage counts to help improve the app' }));
    await userEvent.click(screen.getByRole('button', { name: 'Finish setup' }));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/setup/complete')?.body).toEqual({ reportingEnabled: false }));
  });

  it('is hidden when forced off, and Finish sends no body', async () => {
    const calls = mockApi(routes(true));
    renderWithProviders(<Setup />, { route: '/setup' });
    const finish = await screen.findByRole('button', { name: 'Finish setup' });
    await waitFor(() => expect(calls.some((c) => c.path === '/api/reporting')).toBe(true));
    await waitFor(() => expect(finish).toBeEnabled());
    expect(screen.queryByRole('checkbox', { name: /anonymous usage counts/ })).not.toBeInTheDocument();
    await userEvent.click(finish);
    await waitFor(() => expect(calls.some((c) => c.path === '/api/setup/complete')).toBe(true));
    expect(calls.find((c) => c.path === '/api/setup/complete')?.body).toEqual({}); // the client sends {} for no choice
  });

  it('Finish waits for the reporting answer, and sends no body if it failed', async () => {
    const calls = mockApi({ ...routes(), 'GET /api/reporting': (() => ({ __status: 500, body: { code: 'x', error: 'x' } })) as never });
    renderWithProviders(<Setup />, { route: '/setup' });
    const finish = await screen.findByRole('button', { name: 'Finish setup' });
    await waitFor(() => expect(finish).toBeEnabled());
    await userEvent.click(finish);
    await waitFor(() => expect(calls.some((c) => c.path === '/api/setup/complete')).toBe(true));
    expect(calls.find((c) => c.path === '/api/setup/complete')?.body).toEqual({}); // the client sends {} for no choice
  });

  it('Finish stays disabled while the reporting answer is pending', async () => {
    const calls = mockApi(routes());
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => (String(input).startsWith('/api/reporting') ? new Promise(() => {}) : inner(input, init)));
    renderWithProviders(<Setup />, { route: '/setup' });
    const finish = await screen.findByRole('button', { name: 'Finish setup' });
    await userEvent.click(finish);
    expect(finish).toBeDisabled();
    expect(calls.some((c) => c.path === '/api/setup/complete')).toBe(false);
  });
});
