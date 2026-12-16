import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Connections } from '../../src/web/pages/Connections';
import { mockApi, renderWithProviders, reply } from './helpers';

const conns = {
  pco: { connected: true, orgName: 'Cornerstone Church', needsReconnect: false, versionUnsupported: false, tokenPageUrl: 'https://api.planningcenteronline.com/oauth/applications', appId: 'pco-app-456' },
  spotify: {
    appConfigured: true,
    connected: true,
    displayName: 'Worship Team',
    clientId: 'client-id-123',
    needsReconnect: false,
    premiumRequired: false,
    redirectUri: 'http://127.0.0.1:3000/api/connections/spotify/callback',
    mode: 'paste',
  },
};

describe('Connections tab', () => {
  it('shows each app ID the same way, the org, the account, and no secret', async () => {
    mockApi({ 'GET /api/connections': conns });
    renderWithProviders(<Connections />, { route: '/settings?tab=connections' });
    expect(await screen.findByText('Connected to Cornerstone Church.')).toBeInTheDocument();
    expect(screen.getByText('Application ID: pco-app-456')).toBeInTheDocument();
    expect(screen.getByText('Client ID: client-id-123')).toBeInTheDocument();
    expect(screen.getByText(/Worship Team/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Planning Center' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Spotify' })).toBeInTheDocument();
    expect(screen.queryByText(/secret/i)).not.toBeInTheDocument();
  });

  it('never shows a saved secret, even with the forms open', async () => {
    const withSecret = { ...conns, spotify: { ...conns.spotify, clientSecret: 'TOPSECRET-VALUE' }, pco: { ...conns.pco, secret: 'TOPSECRET-VALUE' } };
    mockApi({ 'GET /api/connections': withSecret });
    const { container } = renderWithProviders(<Connections />, { route: '/settings?tab=connections' });
    await userEvent.click(await screen.findByRole('button', { name: 'Change keys' }));
    await userEvent.click(screen.getByRole('button', { name: 'Change app keys' }));
    expect(container.innerHTML).not.toContain('TOPSECRET-VALUE');
    for (const input of container.querySelectorAll('input')) expect((input as HTMLInputElement).value).toBe('');
  });

  it('has one heading per section, no duplicate status text, and warns about a new client ID', async () => {
    mockApi({ 'GET /api/connections': conns });
    renderWithProviders(<Connections />, { route: '/settings?tab=connections' });
    await userEvent.click(await screen.findByRole('button', { name: 'Change keys' }));
    await userEvent.click(screen.getByRole('button', { name: 'Change app keys' }));
    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Planning Center', 'Spotify']);
    expect(screen.getAllByText(/Connected to Cornerstone Church/)).toHaveLength(1);
    expect(screen.getByText('Saving a different client ID signs you out of Spotify until you sign in again.')).toBeInTheDocument();
  });

  it('warns when Planning Center has retired its API version', async () => {
    mockApi({ 'GET /api/connections': { ...conns, pco: { ...conns.pco, versionUnsupported: true } } });
    renderWithProviders(<Connections />, { route: '/settings?tab=connections' });
    expect(await screen.findByRole('alert')).toHaveTextContent(/retired the version of its API/);
  });

  it('prefers the saved message over a stale reconnect warning', async () => {
    mockApi({
      'GET /api/connections': { ...conns, pco: { ...conns.pco, needsReconnect: true } },
      'PUT /api/connections/pco': { connected: true, orgName: 'Cornerstone Church', timeZone: 'America/Chicago' },
    });
    renderWithProviders(<Connections />, { route: '/settings?tab=connections' });
    await userEvent.click(await screen.findByRole('button', { name: 'Change keys' }));
    await userEvent.type(screen.getByLabelText('Client ID'), 'a');
    await userEvent.type(screen.getByLabelText('Secret'), 'b');
    await userEvent.click(screen.getByRole('button', { name: 'Test and save' }));
    expect(await screen.findByText('Saved. Connected to Cornerstone Church.')).toBeInTheDocument();
    expect(screen.queryByText(/no longer work/)).not.toBeInTheDocument();
  });

  it('changes the Planning Center keys', async () => {
    const calls = mockApi({
      'GET /api/connections': conns,
      'PUT /api/connections/pco': { connected: true, orgName: 'Cornerstone Church', timeZone: 'America/Chicago' },
    });
    renderWithProviders(<Connections />, { route: '/settings?tab=connections' });
    await userEvent.click(await screen.findByRole('button', { name: 'Change keys' }));
    await userEvent.type(screen.getByLabelText('Client ID'), '  app-1 ');
    await userEvent.type(screen.getByLabelText('Secret'), ' sec-1  ');
    await userEvent.click(screen.getByRole('button', { name: 'Test and save' }));
    expect(await screen.findByText('Saved. Connected to Cornerstone Church.')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ appId: 'app-1', secret: 'sec-1' });
    expect(screen.queryByRole('button', { name: 'Test and save' })).not.toBeInTheDocument();
  });

  it('opens the sign-in right after new app keys when Spotify is signed out', async () => {
    const calls = mockApi({
      'GET /api/connections': conns,
      'PUT /api/connections/spotify/app': { appConfigured: true, connected: false },
    });
    renderWithProviders(<Connections />, { route: '/settings?tab=connections' });
    await userEvent.click(await screen.findByRole('button', { name: 'Change app keys' }));
    await userEvent.type(screen.getByLabelText('Client ID'), 'new-id');
    await userEvent.type(screen.getByLabelText('Client secret'), 'new-secret');
    await userEvent.click(screen.getByRole('button', { name: 'Save app details' }));
    expect(await screen.findByRole('button', { name: 'Sign in to Spotify' })).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ clientId: 'new-id', clientSecret: 'new-secret' });
  });

  it('signs in again and asks to come back to Settings', async () => {
    const calls = mockApi({
      'GET /api/connections': conns,
      'POST /api/connections/spotify/start': { authorizeUrl: 'https://accounts.spotify.com/authorize?x=1', redirectUri: conns.spotify.redirectUri, mode: 'paste' },
    });
    renderWithProviders(<Connections />, { route: '/settings?tab=connections' });
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in again' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign in to Spotify' }));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/connections/spotify/start')?.body).toEqual({ returnTo: 'settings' }));
  });

  it('shows the server message when a different Spotify account is used', async () => {
    mockApi({
      'GET /api/connections': conns,
      'POST /api/connections/spotify/start': { authorizeUrl: 'https://accounts.spotify.com/authorize?x=1', redirectUri: conns.spotify.redirectUri, mode: 'paste' },
      'POST /api/connections/spotify/complete': reply(409, { code: 'spotify_account_mismatch', error: 'That is a different Spotify account.' }),
    });
    renderWithProviders(<Connections />, { route: '/settings?tab=connections' });
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in again' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign in to Spotify' }));
    await userEvent.type(await screen.findByLabelText('Paste the address you landed on'), 'http://127.0.0.1:3000/cb?code=abc');
    await userEvent.click(screen.getByRole('button', { name: 'Finish sign-in' }));
    expect(await screen.findByText('That is a different Spotify account.')).toBeInTheDocument();
  });

  it('shows the account message for ?spotifyError=account', async () => {
    mockApi({ 'GET /api/connections': conns });
    renderWithProviders(<Connections />, { route: '/settings?tab=connections&spotifyError=account' });
    expect(await screen.findByRole('alert')).toHaveTextContent('That was a different Spotify account.');
  });

  it('cancels each form without sending anything', async () => {
    const calls = mockApi({
      'GET /api/connections': conns,
      'POST /api/connections/spotify/start': { authorizeUrl: 'https://accounts.spotify.com/authorize?x=1', redirectUri: conns.spotify.redirectUri, mode: 'paste' },
    });
    renderWithProviders(<Connections />, { route: '/settings?tab=connections' });
    await userEvent.click(await screen.findByRole('button', { name: 'Change keys' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel Planning Center change' }));
    expect(screen.queryByRole('button', { name: 'Test and save' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Change app keys' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel Spotify change' }));
    expect(screen.queryByRole('button', { name: 'Save app details' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel Spotify change' }));
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change keys' })).toBeInTheDocument();
    // Cancel also works on the paste-the-address step.
    await userEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign in to Spotify' }));
    await userEvent.click(await screen.findByLabelText('Paste the address you landed on'));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel Spotify change' }));
    expect(screen.getByRole('button', { name: 'Change app keys' })).toBeInTheDocument();
    expect(calls.filter((c) => c.method !== 'GET').map((c) => c.path)).toEqual(['/api/connections/spotify/start']);
  });
});
