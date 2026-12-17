import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Playlists } from '../../src/web/pages/Playlists';
import { mapping } from './fixtures';
import { mockApi, renderWithProviders, type Handler } from './helpers';

const conns = (spotify: Partial<{ needsReconnect: boolean }> = {}) => ({
  pco: { connected: true, orgName: 'Grace Church', needsReconnect: false },
  spotify: {
    appConfigured: true,
    connected: true,
    displayName: 'worship',
    needsReconnect: false,
    premiumRequired: false,
    redirectUri: 'http://127.0.0.1:8888/callback',
    mode: 'paste',
    ...spotify,
  },
});
const noUpdate = { current: '1.2.0', channel: 'stable', update: null };

function base(extra: Record<string, unknown> = {}) {
  return mockApi({
    'GET /api/mappings': [mapping()],
    'GET /api/connections': conns(),
    'GET /api/updates': noUpdate,
    'GET /api/review/count': { count: 0 },
    ...extra,
  } as Record<string, Handler | object>);
}

const card = async (name: string) => (await screen.findByRole('heading', { level: 2, name })).closest('article')!;
const choosyCardLabel = () => screen.getByRole('heading', { level: 2, name: 'Choosy' }).closest('article')!;

describe('Playlists page: status, refresh and banners', () => {
  it('shows a card per mapping with type, source, state, last sync and track count', async () => {
    base({
      'GET /api/mappings': [mapping(), mapping({ id: 'm2', type: 'songbook', name: 'Learning', trackCount: 31, lastSyncedAt: null })],
    });
    renderWithProviders(<Playlists />);
    const c = await card('Sunday Morning – Setlist');
    expect(within(c).getByText('Setlist · Sunday Morning')).toBeInTheDocument();
    expect(within(c).getByText('Up to date')).toBeInTheDocument();
    expect(within(c).getByText('6 tracks')).toBeInTheDocument();
    const d = await card('Learning');
    expect(within(d).getByText('31 tracks')).toBeInTheDocument();
    expect(within(d).getByText('Never')).toBeInTheDocument();
  });

  it('links each card heading to its playlist on Spotify, in a new tab', async () => {
    base({ 'GET /api/mappings': [mapping({ spotifyPlaylistId: '37i9dQZF1DXcBWIGoYBM5M' })] });
    renderWithProviders(<Playlists />);
    const c = await card('Sunday Morning – Setlist');
    const link = within(screen.getByRole('heading', { level: 2, name: 'Sunday Morning – Setlist' })).getByRole('link', {
      name: 'Open Sunday Morning – Setlist in Spotify',
    });
    expect(within(c).getAllByRole('link', { name: /Spotify/ })).toEqual([link]); // no separate Open in Spotify button
    expect(link).toHaveAttribute('href', 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('leaves the link out for a playlist id that is not a Spotify id', async () => {
    base({ 'GET /api/mappings': [mapping({ spotifyPlaylistId: 'javascript:alert(1)' })] });
    renderWithProviders(<Playlists />);
    expect(within(await card('Sunday Morning – Setlist')).queryByRole('link', { name: /Spotify/ })).toBeNull();
  });

  it('refreshes one mapping and all of them', async () => {
    const calls = base({
      'POST /api/sync/mappings/m1': { mappingId: 'm1', name: 'Sunday Morning – Setlist', result: 'updated', state: 'ok', attentionReason: null, added: ['a'], removed: [] },
      'POST /api/sync/all': {
        runId: 'r1',
        trigger: 'manual',
        status: 'ok',
        startedAt: '2026-12-09T12:00:00.000Z',
        finishedAt: '2026-12-09T12:00:02.000Z',
        results: [{ mappingId: 'm1', name: 'x', result: 'unchanged', state: 'ok', attentionReason: null, added: [], removed: [] }],
      },
    });
    renderWithProviders(<Playlists />);
    const c = await card('Sunday Morning – Setlist');
    const refresh = within(c).getByRole('button', { name: 'Refresh Sunday Morning – Setlist' });
    expect(refresh).toHaveAttribute('title', 'Refresh');
    const edit = within(c).getByRole('button', { name: 'Edit Sunday Morning – Setlist' });
    expect(edit).toHaveAttribute('title', 'Edit');
    expect(refresh.textContent).toBe(''); // icon buttons
    expect(edit.textContent).toBe('');
    await userEvent.click(refresh);
    expect(await within(c).findByText(/1 added, 0 removed/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Refresh all' }));
    expect(await screen.findByText(/Synced 1 playlist/)).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual(['/api/sync/mappings/m1', '/api/sync/all']);
  });

  it('explains what needs attention, naming the plan the server says it waits on', async () => {
    const calls = base({
      'GET /api/mappings': [
        mapping({
          id: 'w',
          name: 'Waiting one',
          state: 'needs_attention',
          attentionReason: 'waiting_for_songs',
          attentionPlan: { id: 'p9', title: 'Christmas Eve', date: '2099-12-24', time: '2099-12-24T23:00:00.000Z' },
        }),
        mapping({ id: 'c', name: 'Choosy', state: 'needs_attention', attentionReason: 'choose_plan' }),
        mapping({ id: 'x', name: 'Gone', state: 'needs_attention', attentionReason: 'playlist_missing' }),
      ],
      'POST /api/mappings/x/recreate-playlist': { mapping: mapping({ id: 'x', name: 'Gone' }), sync: null },
    });
    renderWithProviders(<Playlists />);
    const waiting = await card('Waiting one');
    // Normal between services, not a problem: a calm status, and the playlist keeps its songs.
    expect(within(waiting).getByText('Waiting for songs')).toHaveClass('tag-muted');
    expect(within(waiting).queryByText('Needs attention')).toBeNull();
    expect(within(waiting).getByText('Keeping the current songs until the songs for Christmas Eve are added in Planning Center.')).toBeInTheDocument();
    expect(within(choosyCardLabel()).getByText('Needs attention')).toBeInTheDocument();
    const choosy = await card('Choosy');
    expect(within(choosy).getByRole('group', { name: 'Choose a plan for Choosy' })).toBeInTheDocument();
    const gone = await card('Gone');
    expect(within(gone).getByText('Playlist missing on Spotify — re-create?')).toBeInTheDocument();
    await userEvent.click(within(gone).getByRole('button', { name: 'Re-create playlist' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/mappings/x/recreate-playlist')).toBe(true));
  });

  it('names the past plan a waiting setlist is playing', async () => {
    base({
      'GET /api/mappings': [
        mapping({
          id: 'w',
          name: 'Events',
          state: 'needs_attention',
          attentionReason: 'waiting_for_songs',
          attentionPlan: {
            id: 'p9',
            title: 'Night of Worship',
            date: '2099-01-17',
            time: '2099-01-18T00:30:00.000Z',
            showing: { id: 'p8', title: 'Night of Prayer', date: '2098-12-13', time: '2098-12-13T23:00:00.000Z' },
          },
        }),
      ],
    });
    renderWithProviders(<Playlists />);
    const c = await card('Events');
    expect(within(c).getByText('Waiting for songs')).toBeInTheDocument();
    expect(
      within(c).getByText('Playing the songs from Night of Prayer until the songs for Night of Worship are added in Planning Center.'),
    ).toBeInTheDocument();
  });

  it('shows a reconnect banner when the Spotify sign-in is broken', async () => {
    base({ 'GET /api/connections': conns({ needsReconnect: true }) });
    renderWithProviders(<Playlists />);
    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent(/Spotify/);
    expect(within(banner).getByRole('link', { name: /Reconnect Spotify/ })).toHaveAttribute('href', '/setup');
  });

  it('shows a reconnect banner when the saved Planning Center credentials no longer work', async () => {
    const c = conns();
    base({ 'GET /api/connections': { ...c, pco: { connected: false, orgName: null, needsReconnect: true } } });
    renderWithProviders(<Playlists />);
    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent(/saved Planning Center credentials no longer work/);
    expect(within(banner).getByRole('link', { name: /Reconnect Planning Center/ })).toHaveAttribute('href', '/setup');
  });

  it('tells people to update the app, not to reconnect, when Planning Center retired the API version', async () => {
    const c = conns();
    base({ 'GET /api/connections': { ...c, pco: { connected: true, orgName: 'Grace Church', needsReconnect: false, versionUnsupported: true } } });
    renderWithProviders(<Playlists />);
    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent(/retired the version of its API/);
    expect(banner).toHaveTextContent('docker compose pull && docker compose up -d');
    expect(banner).toHaveTextContent(/don’t need a new Planning Center token/);
    expect(within(banner).queryByRole('link', { name: /Reconnect/ })).not.toBeInTheDocument();
  });

  it('shows an update banner only when an update exists', async () => {
    base();
    const { unmount } = renderWithProviders(<Playlists />);
    await card('Sunday Morning – Setlist');
    expect(screen.queryByText(/is available/)).not.toBeInTheDocument();
    unmount();
    base({ 'GET /api/updates': { ...noUpdate, update: { latest: '1.3.0', newer: true, notesUrl: 'https://github.com/x/y/releases/tag/v1.3.0' } } });
    renderWithProviders(<Playlists />);
    expect(await screen.findByText(/Version 1\.3\.0 is available/)).toBeInTheDocument();
  });

  it('points to the review screen when songs need review', async () => {
    base({ 'GET /api/review/count': { count: 2 } });
    renderWithProviders(<Playlists />);
    expect(await screen.findByRole('link', { name: /2 songs need review/ })).toHaveAttribute('href', '/review');
  });
});

describe('Playlists page: usage reporting notice', () => {
  const state = (o: Record<string, unknown> = {}) => ({ enabled: true, noticeSeen: false, forcedOff: false, lastSentAt: null, lastBody: null, ...o });
  const NOTICE = /sends anonymous usage counts once a day/;

  it('shows the notice with a link to the Settings section', async () => {
    base({ 'GET /api/reporting': state() });
    renderWithProviders(<Playlists />);
    expect(await screen.findByText(NOTICE)).toHaveTextContent('No names, songs or plans are sent.');
    expect(screen.getByRole('link', { name: 'What’s sent?' })).toHaveAttribute('href', '/settings?tab=backups#usage-reporting');
  });

  it('is hidden once seen, and when forced off', async () => {
    base({ 'GET /api/reporting': state({ noticeSeen: true }) });
    const first = renderWithProviders(<Playlists />);
    await screen.findByText('Sunday Morning – Setlist');
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    first.unmount();
    base({ 'GET /api/reporting': state({ forcedOff: true }) });
    renderWithProviders(<Playlists />);
    await screen.findByText('Sunday Morning – Setlist');
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it('OK marks the notice seen', async () => {
    const calls = base({ 'GET /api/reporting': state(), 'PATCH /api/reporting': state({ noticeSeen: true }) });
    renderWithProviders(<Playlists />);
    await screen.findByText(NOTICE);
    await userEvent.click(screen.getByRole('button', { name: 'OK' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ noticeSeen: true }));
  });

  it('Turn off disables reporting and marks the notice seen', async () => {
    const calls = base({ 'GET /api/reporting': state(), 'PATCH /api/reporting': state({ enabled: false, noticeSeen: true }) });
    renderWithProviders(<Playlists />);
    await screen.findByText(NOTICE);
    await userEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ enabled: false, noticeSeen: true }));
  });
});
