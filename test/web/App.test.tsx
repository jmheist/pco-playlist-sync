import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from '../../src/web/App';
import { mapping } from './fixtures';
import { mockApi, renderWithProviders, reply } from './helpers';

const done = { needsOwner: false, pcoConnected: true, spotifyConnected: true, setupComplete: true };
const me = { id: 'u1', email: 'lead@example.org', role: 'owner' };

function Loc() {
  const l = useLocation();
  return <output data-testid="loc">{l.pathname + l.search + l.hash}</output>;
}

describe('App shell', () => {
  it('sends a signed-out visitor to /login', async () => {
    mockApi({ 'GET /api/setup/status': done, 'GET /api/auth/me': reply(401, { code: 'unauthorized', error: 'x' }) });
    renderWithProviders(<App />, { route: '/playlists' });
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('sends everyone to the owner step when there is no owner yet', async () => {
    mockApi({ 'GET /api/setup/status': { ...done, needsOwner: true, setupComplete: false } });
    renderWithProviders(<App />, { route: '/' });
    expect(await screen.findByRole('heading', { name: 'Create the owner account' })).toBeInTheDocument();
  });

  it('shows the nav with the needs-review count', async () => {
    mockApi({ 'GET /api/setup/status': done, 'GET /api/auth/me': me, 'GET /api/review/count': { count: 3 } });
    renderWithProviders(<App />, { route: '/' });
    const link = await screen.findByRole('link', { name: /Needs review/ });
    await waitFor(() => expect(link).toHaveTextContent('3'));
  });

  it('has Playlists, Needs review and Settings in the menu (Logs and Users are tabs of Settings)', async () => {
    mockApi({ 'GET /api/setup/status': done, 'GET /api/auth/me': me, 'GET /api/review/count': { count: 0 } });
    renderWithProviders(<App />, { route: '/' });
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(Array.from(nav.querySelectorAll('a')).map((a) => a.textContent)).toEqual(['Playlists', 'Needs review', 'Settings']);
  });

  it('opens a playlist\u2019s songs at /playlists/:id/songs', async () => {
    mockApi({
      'GET /api/setup/status': done,
      'GET /api/auth/me': me,
      'GET /api/review/count': { count: 0 },
      'GET /api/mappings': [mapping()],
      'GET /api/mappings/m1/songs': { songs: [] },
    });
    renderWithProviders(<App />, { route: '/playlists/m1/songs' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Sunday Morning – Setlist' })).toBeInTheDocument();
    expect(await screen.findByText(/No songs yet/)).toBeInTheDocument();
  });

  it.each([
    ['/logs', '/settings?tab=logs'],
    ['/logs?tab=audit', '/settings?tab=logs&log=audit'],
    ['/users', '/settings?tab=people'],
    ['/playlists', '/'],
    ['/playlists#mapping-m1', '/#mapping-m1'],
  ])('sends the old address %s to %s', async (from, to) => {
    mockApi({ 'GET /api/setup/status': done, 'GET /api/auth/me': me, 'GET /api/review/count': { count: 0 } });
    renderWithProviders(
      <>
        <App />
        <Loc />
      </>,
      { route: from },
    );
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toBe(to));
  });

  it('signs in and goes to the page asked for', async () => {
    let signedIn = false;
    const calls = mockApi({
      'GET /api/setup/status': done,
      'GET /api/auth/me': () => (signedIn ? me : reply(401, { code: 'unauthorized', error: 'x' })),
      'POST /api/auth/login': () => {
        signedIn = true;
        return me;
      },
      'GET /api/review/count': { count: 0 },
    });
    renderWithProviders(<App />, { route: '/logs' });
    await userEvent.type(await screen.findByLabelText('Email'), 'lead@example.org');
    await userEvent.type(screen.getByLabelText('Password'), 'correct horse');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Logs' })).toBeInTheDocument();
    expect(calls.find((c) => c.path === '/api/auth/login')!.body).toEqual({ email: 'lead@example.org', password: 'correct horse' });
  });

  it('shows a friendly message for wrong credentials', async () => {
    mockApi({
      'GET /api/setup/status': done,
      'GET /api/auth/me': reply(401, { code: 'unauthorized', error: 'x' }),
      'POST /api/auth/login': reply(401, { code: 'invalid_credentials', error: 'x' }),
    });
    renderWithProviders(<App />, { route: '/login' });
    await userEvent.type(await screen.findByLabelText('Email'), 'a@b.c');
    await userEvent.type(screen.getByLabelText('Password'), 'nope');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect.');
  });

  it('accepts an invite', async () => {
    const calls = mockApi({
      'GET /api/invites/tok123': { valid: true },
      'POST /api/invites/tok123/accept': reply(201, { id: 'u2', email: 'new@example.org', role: 'admin' }),
      'GET /api/setup/status': done,
      'GET /api/auth/me': { id: 'u2', email: 'new@example.org', role: 'admin' },
      'GET /api/review/count': { count: 0 },
    });
    renderWithProviders(<App />, { route: '/invite/tok123' });
    await userEvent.type(await screen.findByLabelText('Email'), 'new@example.org');
    await userEvent.type(screen.getByLabelText('Password'), 'long enough pw');
    await userEvent.type(screen.getByLabelText('Confirm password'), 'long enough pw');
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Playlists' })).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ email: 'new@example.org', password: 'long enough pw' });
  });

  it('explains an expired invite', async () => {
    mockApi({ 'GET /api/invites/old': { valid: false } });
    renderWithProviders(<App />, { route: '/invite/old' });
    expect(await screen.findByText(/invite link has expired or was already used/)).toBeInTheDocument();
  });
});
